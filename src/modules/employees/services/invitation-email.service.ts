import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport';
import { INVITATION_TOKEN_EXPIRY_DAYS } from '../constants/onboarding.constant';
import {
  isLoopbackFrontendUrl,
  normalizeFrontendBaseUrl,
} from '../../../common/utils/frontend-url.util';

export interface SendInvitationEmailOptions {
  to: string;
  recipientName: string;
  rawToken: string;
  expiresAt: Date;
}

const SMTP_CONNECTION_TIMEOUT_MS = 10_000;
const SMTP_GREETING_TIMEOUT_MS = 10_000;
const SMTP_SOCKET_TIMEOUT_MS = 15_000;

@Injectable()
export class InvitationEmailService implements OnModuleInit {
  private readonly logger = new Logger(InvitationEmailService.name);
  private transporter: nodemailer.Transporter<SMTPTransport.SentMessageInfo> | null =
    null;
  private configuredUserEmail: string | null = null;

  constructor(private readonly configService: ConfigService) {}

  onModuleInit() {
    this.initTransporter();
    const nodeEnv = this.resolveStringConfig('app.nodeEnv', 'NODE_ENV');
    if (nodeEnv === 'production') {
      const frontendResolution = this.resolveFrontendBaseUrl();
      if (!frontendResolution.baseUrl) {
        this.logger.error(
          `InvitationEmailService: ${frontendResolution.reason}`,
        );
      }
    }
    if (this.transporter && nodeEnv !== 'test') {
      void this.verifyConnection();
    }
  }

  private isProductionEnv(): boolean {
    return this.resolveStringConfig('app.nodeEnv', 'NODE_ENV') === 'production';
  }

  private resolveFrontendBaseUrl(): {
    baseUrl: string | null;
    reason?: string;
  } {
    const isProduction = this.isProductionEnv();
    const explicitRaw = this.resolveStringConfig(
      'app.frontendUrl',
      'FRONTEND_URL',
      'APP_BASE_URL',
    );

    if (explicitRaw) {
      const normalized = normalizeFrontendBaseUrl(explicitRaw);
      if (!normalized) {
        return {
          baseUrl: null,
          reason: `Invalid configured frontend URL "${explicitRaw}".`,
        };
      }
      if (isProduction && isLoopbackFrontendUrl(normalized)) {
        return {
          baseUrl: null,
          reason:
            'Configured frontend URL points to localhost/loopback in production.',
        };
      }
      return { baseUrl: normalized };
    }

    if (isProduction) {
      return {
        baseUrl: null,
        reason:
          'Missing FRONTEND_URL (or APP_BASE_URL) in production; refusing localhost/CORS fallback.',
      };
    }

    const corsRaw = this.resolveStringConfig('app.corsOrigin', 'CORS_ORIGIN')
      ?.split(',')[0]
      ?.trim();
    const corsNormalized = corsRaw ? normalizeFrontendBaseUrl(corsRaw) : null;
    if (corsNormalized) {
      return { baseUrl: corsNormalized };
    }

    return { baseUrl: 'http://localhost:3000' };
  }

  private resolveStringConfig(...keys: string[]): string | undefined {
    for (const key of keys) {
      const fromConfig = this.configService.get<unknown>(key);
      if (typeof fromConfig === 'string' && fromConfig.trim().length > 0) {
        return fromConfig.trim();
      }
      if (/^[A-Z0-9_]+$/.test(key)) {
        const fromEnv = process.env[key];
        if (typeof fromEnv === 'string' && fromEnv.trim().length > 0) {
          return fromEnv.trim();
        }
      }
    }
    return undefined;
  }

  private resolveSmtpPort(): number {
    const candidates: unknown[] = [
      this.configService.get<unknown>('smtp.port'),
      this.configService.get<unknown>('SMTP_PORT'),
      process.env.SMTP_PORT,
    ];
    for (const raw of candidates) {
      if (raw === undefined || raw === null || raw === '') continue;
      const parsed = Number(typeof raw === 'string' ? raw.trim() : raw);
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
        return parsed;
      }
    }
    return 587;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private sanitizeLogText(value: string): string {
    return value
      .replace(/([?&]token=)[^&\s]+/gi, '$1[REDACTED]')
      .replace(/(AUTH\s+\S+\s+)[^\r\n]+/gi, '$1[REDACTED]');
  }

  private formatSmtpError(error: unknown): {
    summary: string;
    stack?: string;
  } {
    if (!error || typeof error !== 'object') {
      return { summary: String(error) };
    }
    const err = error as {
      message?: unknown;
      code?: unknown;
      responseCode?: unknown;
      command?: unknown;
      response?: unknown;
      errno?: unknown;
      syscall?: unknown;
      address?: unknown;
      port?: unknown;
      stack?: unknown;
    };
    const parts: string[] = [];
    if (typeof err.message === 'string' && err.message.trim()) {
      parts.push(this.sanitizeLogText(err.message.trim()));
    }
    if (typeof err.code === 'string' || typeof err.code === 'number') {
      parts.push(`code=${String(err.code)}`);
    }
    if (typeof err.responseCode === 'number') {
      parts.push(`responseCode=${err.responseCode}`);
    }
    if (typeof err.command === 'string' && err.command.trim()) {
      parts.push(`command=${err.command.trim()}`);
    }
    if (typeof err.response === 'string' && err.response.trim()) {
      parts.push(`response="${this.sanitizeLogText(err.response.trim())}"`);
    }
    if (typeof err.errno === 'string' || typeof err.errno === 'number') {
      parts.push(`errno=${String(err.errno)}`);
    }
    if (typeof err.syscall === 'string' && err.syscall.trim()) {
      parts.push(`syscall=${err.syscall.trim()}`);
    }
    if (typeof err.address === 'string' && err.address.trim()) {
      parts.push(
        `target=${err.address.trim()}${
          typeof err.port === 'number' ? `:${err.port}` : ''
        }`,
      );
    }

    return {
      summary: parts.length > 0 ? parts.join(' | ') : 'Unknown SMTP error',
      stack:
        typeof err.stack === 'string'
          ? this.sanitizeLogText(err.stack)
          : undefined,
    };
  }

  private normalizeRecipientList(
    recipients: Array<string | { address: string }> | undefined,
  ): string[] {
    if (!Array.isArray(recipients)) return [];
    return recipients
      .map((entry) =>
        typeof entry === 'string' ? entry : (entry?.address ?? ''),
      )
      .filter((entry) => entry.length > 0);
  }

  private initTransporter() {
    const trimmedHost = this.resolveStringConfig('smtp.host', 'SMTP_HOST');
    const port = this.resolveSmtpPort();
    const trimmedUser = this.resolveStringConfig('smtp.user', 'SMTP_USER');
    const trimmedPass = this.resolveStringConfig('smtp.pass', 'SMTP_PASS');

    if (trimmedHost) {
      const hasUser = Boolean(trimmedUser);
      const hasPass = Boolean(trimmedPass);
      const hasAuth = hasUser && hasPass;

      if (hasUser !== hasPass) {
        this.logger.error(
          'InvitationEmailService: Partial SMTP credentials detected (both SMTP_USER and SMTP_PASS are required for authentication). Initializing without auth.',
        );
      }

      this.configuredUserEmail =
        hasAuth && trimmedUser && trimmedUser.includes('@')
          ? trimmedUser
          : null;

      const transportOptions: SMTPTransport.Options = {
        host: trimmedHost,
        port,
        secure: port === 465,
        connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
        greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
        socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
        ...(port === 465
          ? {
              tls: {
                servername: trimmedHost,
                minVersion: 'TLSv1.2',
              },
            }
          : {}),
        ...(hasAuth && trimmedUser && trimmedPass
          ? {
              auth: {
                user: trimmedUser,
                pass: trimmedPass,
              },
            }
          : {}),
      };

      this.transporter = nodemailer.createTransport(transportOptions);
      this.logger.log(
        `InvitationEmailService initialized with SMTP host: ${trimmedHost}:${port} (secure=${
          port === 465
        }${hasAuth ? ', authenticated' : ', unauthenticated'})`,
      );
    } else {
      this.transporter = null;
      this.configuredUserEmail = null;
      this.logger.warn(
        'InvitationEmailService: Missing SMTP_HOST configuration. Email delivery is disabled.',
      );
    }
  }

  async verifyConnection(): Promise<boolean> {
    if (!this.transporter) {
      this.logger.warn(
        'InvitationEmailService.verifyConnection skipped: mail transporter is not configured.',
      );
      return false;
    }
    if (typeof this.transporter.verify !== 'function') {
      return true;
    }
    try {
      await this.transporter.verify();
      this.logger.log(
        'InvitationEmailService: SMTP connection and authentication verified.',
      );
      return true;
    } catch (error) {
      const { summary, stack } = this.formatSmtpError(error);
      this.logger.error(
        `InvitationEmailService: SMTP verification failed: ${summary}`,
        stack,
      );
      return false;
    }
  }

  /**
   * Dispatches an onboarding invitation email to the employee.
   * Note: The plaintext token is used strictly in-memory to build the invitation link
   * and is never logged or exposed in audit trails.
   */
  async sendInvitationEmail(
    options: SendInvitationEmailOptions,
  ): Promise<boolean> {
    if (!this.transporter) {
      this.logger.error(
        `Cannot send invitation email to ${options.to}: mail transporter is not configured.`,
      );
      return false;
    }

    const frontendResolution = this.resolveFrontendBaseUrl();
    if (!frontendResolution.baseUrl) {
      this.logger.error(
        `Cannot send invitation email to ${options.to}: ${frontendResolution.reason}`,
      );
      return false;
    }

    const companyName =
      this.resolveStringConfig('APP_NAME') || 'CRM + HRMS Portal';

    const configuredFrom = this.resolveStringConfig('smtp.from', 'SMTP_FROM');
    const fromAddress =
      configuredFrom ||
      (this.configuredUserEmail
        ? `"${companyName}" <${this.configuredUserEmail}>`
        : `"${companyName}" <no-reply@company.com>`);

    if (!configuredFrom) {
      this.logger.warn(
        `InvitationEmailService: SMTP_FROM is not configured; falling back to sender ${fromAddress}.`,
      );
    }

    const inviteUrl = new URL(
      `${frontendResolution.baseUrl}/accept-invitation`,
    );
    inviteUrl.searchParams.set('token', options.rawToken);
    const invitationLink = inviteUrl.toString();
    const safeInvitationLinkHtml = this.escapeHtml(invitationLink);
    const expiresFormatted = options.expiresAt.toUTCString();

    const safeCompanyNameHtml = this.escapeHtml(companyName);
    const safeRecipientNameHtml = this.escapeHtml(options.recipientName);
    const subject = `Invitation to join ${companyName}`;

    const textContent = [
      `Hello ${options.recipientName},`,
      ``,
      `You have been invited to join ${companyName}.`,
      ``,
      `To accept your invitation and activate your account, please visit the following link:`,
      `${invitationLink}`,
      ``,
      `Instructions:`,
      `1. Click the link above or copy and paste it into your browser.`,
      `2. Set up your password and complete your profile.`,
      ``,
      `Security notice: This invitation is single-use and will expire on ${expiresFormatted} (valid for ${INVITATION_TOKEN_EXPIRY_DAYS} days).`,
      ``,
      `If you did not expect this invitation, please ignore this email.`,
    ].join('\n');

    const htmlContent = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
        <h2 style="color: #2c3e50;">Welcome to ${safeCompanyNameHtml}</h2>
        <p>Hello <strong>${safeRecipientNameHtml}</strong>,</p>
        <p>You have been invited to join <strong>${safeCompanyNameHtml}</strong>. Please click the button below to accept your invitation and activate your account:</p>
        <div style="text-align: center; margin: 30px 0;">
          <a href="${safeInvitationLinkHtml}" style="background-color: #007bff; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 4px; font-weight: bold; display: inline-block;">
            Accept Invitation &amp; Activate Account
          </a>
        </div>
        <p>Or paste this link into your browser:</p>
        <p style="word-break: break-all; background-color: #f8f9fa; padding: 10px; border: 1px solid #e9ecef; border-radius: 4px; font-size: 13px;">
          <a href="${safeInvitationLinkHtml}">${safeInvitationLinkHtml}</a>
        </p>
        <h4 style="color: #495057; margin-top: 20px;">Instructions:</h4>
        <ol style="padding-left: 20px;">
          <li>Click the link above to open the secure onboarding portal.</li>
          <li>Set up your secure password and submit your onboarding details.</li>
        </ol>
        <hr style="border: none; border-top: 1px solid #eee; margin: 20px 0;" />
        <p style="font-size: 12px; color: #6c757d;">
          <strong>Security notice:</strong> This invitation is single-use and will expire on <strong>${expiresFormatted}</strong> (valid for ${INVITATION_TOKEN_EXPIRY_DAYS} days).
          If you did not expect this invitation, please disregard this email.
        </p>
      </div>
    `;

    try {
      const info = await this.transporter.sendMail({
        from: fromAddress,
        to: options.to,
        subject,
        text: textContent,
        html: htmlContent,
      });

      const accepted = this.normalizeRecipientList(info?.accepted);
      const rejected = this.normalizeRecipientList(info?.rejected);
      const messageId =
        typeof info?.messageId === 'string' && info.messageId.trim()
          ? info.messageId.trim()
          : 'unknown';
      const smtpResponse =
        typeof info?.response === 'string' && info.response.trim()
          ? this.sanitizeLogText(info.response.trim())
          : 'no-response';

      if (
        rejected.length > 0 ||
        (Array.isArray(info?.accepted) && accepted.length === 0)
      ) {
        this.logger.error(
          `SMTP rejected invitation email for ${options.to} | messageId=${messageId} | accepted=${accepted.length} | rejected=${rejected.join(',') || 'none'} | response="${smtpResponse}"`,
        );
        return false;
      }

      this.logger.log(
        `Invitation email accepted by SMTP server for ${options.to} (recipient: ${options.recipientName}, portalOrigin=${frontendResolution.baseUrl}, messageId=${messageId}, accepted=${accepted.length || 1}, response="${smtpResponse}")`,
      );
      return true;
    } catch (error) {
      const { summary, stack } = this.formatSmtpError(error);
      this.logger.error(
        `Failed to send invitation email to ${options.to}: ${summary}`,
        stack,
      );
      return false;
    }
  }
}
