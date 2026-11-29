import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { INVITATION_TOKEN_EXPIRY_DAYS } from '../constants/onboarding.constant';

export interface SendInvitationEmailOptions {
  to: string;
  recipientName: string;
  rawToken: string;
  expiresAt: Date;
}

@Injectable()
export class InvitationEmailService implements OnModuleInit {
  private readonly logger = new Logger(InvitationEmailService.name);
  private transporter: nodemailer.Transporter | null = null;

  constructor(private readonly configService: ConfigService) {}

  onModuleInit() {
    this.initTransporter();
  }

  private initTransporter() {
    const nodeEnv =
      this.configService.get<string>('app.nodeEnv') ||
      this.configService.get<string>('NODE_ENV') ||
      process.env.NODE_ENV ||
      'development';

    const host =
      this.configService.get<string>('smtp.host') ||
      this.configService.get<string>('SMTP_HOST') ||
      process.env.SMTP_HOST;
    const port = Number(
      this.configService.get<number>('smtp.port') ||
        this.configService.get<number>('SMTP_PORT') ||
        process.env.SMTP_PORT ||
        587,
    );
    const user =
      this.configService.get<string>('smtp.user') ||
      this.configService.get<string>('SMTP_USER') ||
      process.env.SMTP_USER;
    const pass =
      this.configService.get<string>('smtp.pass') ||
      this.configService.get<string>('SMTP_PASS') ||
      process.env.SMTP_PASS;

    if (host && user) {
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure: port === 465,
        auth: { user, pass },
      });
      this.logger.log(
        `InvitationEmailService initialized with SMTP host: ${host}:${port}`,
      );
    } else if (nodeEnv !== 'production') {
      // In dev or test environments without SMTP credentials, use jsonTransport fallback
      this.transporter = nodemailer.createTransport({
        jsonTransport: true,
      });
      this.logger.log(
        'InvitationEmailService initialized with JSON fallback transporter for non-production environment',
      );
    } else {
      // In production environment without required SMTP credentials, DO NOT use jsonTransport fallback
      this.transporter = null;
      this.logger.error(
        'InvitationEmailService: Missing SMTP configuration in production environment. Email delivery is disabled.',
      );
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

    const frontendBaseUrl = (
      this.configService.get<string>('FRONTEND_URL') ||
      this.configService.get<string>('app.corsOrigin') ||
      process.env.FRONTEND_URL ||
      process.env.CORS_ORIGIN ||
      'http://localhost:3000'
    ).replace(/\/+$/, '');

    const companyName =
      this.configService.get<string>('APP_NAME') ||
      process.env.APP_NAME ||
      'CRM + HRMS Portal';

    const fromAddress =
      this.configService.get<string>('SMTP_FROM') ||
      process.env.SMTP_FROM ||
      `"${companyName}" <no-reply@company.com>`;

    const invitationLink = `${frontendBaseUrl}/accept-invitation?token=${encodeURIComponent(options.rawToken)}`;
    const expiresFormatted = options.expiresAt.toUTCString();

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
        <h2 style="color: #2c3e50;">Welcome to ${companyName}</h2>
        <p>Hello <strong>${options.recipientName}</strong>,</p>
        <p>You have been invited to join <strong>${companyName}</strong>. Please click the button below to accept your invitation and activate your account:</p>
        <div style="text-align: center; margin: 30px 0;">
          <a href="${invitationLink}" style="background-color: #007bff; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 4px; font-weight: bold; display: inline-block;">
            Accept Invitation &amp; Activate Account
          </a>
        </div>
        <p>Or paste this link into your browser:</p>
        <p style="word-break: break-all; background-color: #f8f9fa; padding: 10px; border: 1px solid #e9ecef; border-radius: 4px; font-size: 13px;">
          <a href="${invitationLink}">${invitationLink}</a>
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
      await this.transporter.sendMail({
        from: fromAddress,
        to: options.to,
        subject,
        text: textContent,
        html: htmlContent,
      });
      this.logger.log(
        `Invitation email successfully sent to ${options.to} for employee ${options.recipientName}`,
      );
      return true;
    } catch (error) {
      this.logger.error(
        `Failed to deliver invitation email to ${options.to}: ${(error as Error).message}`,
      );
      return false;
    }
  }
}
