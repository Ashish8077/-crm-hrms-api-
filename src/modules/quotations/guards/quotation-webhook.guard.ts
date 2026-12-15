import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';
import type { Request } from 'express';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';

interface WebhookRequest extends Request {
  rawBody?: Buffer;
}

export const VERIFIED_WEBHOOK_REQUESTS = new WeakSet<object>();
export const VERIFIED_WEBHOOK_PAYLOADS = new WeakSet<object>();

const MAX_WEBHOOK_TIMESTAMP_SKEW_MS = 5 * 60 * 1000;
const HEX_SHA256_REGEX = /^[a-f0-9]{64}$/i;

@Injectable()
export class QuotationWebhookGuard implements CanActivate {
  constructor(@Optional() private readonly configService?: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<WebhookRequest>();
    const secret = this.resolveWebhookSecret();

    if (!secret || secret.length < 16) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Quotation email webhook verification is not configured.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const rawSignature = request.headers['x-webhook-signature'];
    if (typeof rawSignature !== 'string' || !rawSignature.trim()) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Missing webhook signature.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const rawTimestamp = request.headers['x-webhook-timestamp'];
    if (rawTimestamp !== undefined) {
      if (
        typeof rawTimestamp !== 'string' ||
        !this.isTimestampFresh(rawTimestamp)
      ) {
        throw new AppError(
          ErrorCode.UNAUTHORIZED,
          'Invalid or expired webhook timestamp.',
          HttpStatus.UNAUTHORIZED,
        );
      }
    }

    const normalizedHex = rawSignature
      .trim()
      .replace(/^sha256=/i, '')
      .toLowerCase();

    if (!HEX_SHA256_REGEX.test(normalizedHex)) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Invalid webhook signature format.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (!Buffer.isBuffer(request.rawBody) || request.rawBody.length === 0) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Raw request body is required for webhook signature verification.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const expectedDigest = createHmac('sha256', secret)
      .update(request.rawBody)
      .digest();
    const providedDigest = Buffer.from(normalizedHex, 'hex');

    if (
      providedDigest.length !== expectedDigest.length ||
      !timingSafeEqual(providedDigest, expectedDigest)
    ) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Invalid webhook signature.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const parsedBody: unknown = request.body;
    if (parsedBody !== null && typeof parsedBody === 'object') {
      VERIFIED_WEBHOOK_PAYLOADS.add(parsedBody);
    }
    VERIFIED_WEBHOOK_REQUESTS.add(request);
    return true;
  }

  private resolveWebhookSecret(): string {
    const configured =
      this.configService?.get<string>('quotations.emailWebhookSecret') ??
      this.configService?.get<string>('QUOTATION_EMAIL_WEBHOOK_SECRET') ??
      process.env.QUOTATION_EMAIL_WEBHOOK_SECRET;
    return typeof configured === 'string' ? configured.trim() : '';
  }

  private isTimestampFresh(rawTimestamp: string): boolean {
    const trimmed = rawTimestamp.trim();
    if (!trimmed) return false;

    let parsedMs: number;
    if (/^\d+$/.test(trimmed)) {
      const numeric = Number(trimmed);
      // Treat 10-digit values as epoch seconds, larger values as epoch ms
      parsedMs = trimmed.length <= 10 ? numeric * 1000 : numeric;
    } else {
      parsedMs = Date.parse(trimmed);
    }

    if (!Number.isFinite(parsedMs)) {
      return false;
    }

    return Math.abs(Date.now() - parsedMs) <= MAX_WEBHOOK_TIMESTAMP_SKEW_MS;
  }
}
