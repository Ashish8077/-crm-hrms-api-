import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { SKIP_CSRF_KEY } from '../decorators/skip-csrf.decorator';
import {
  parseExactHttpOrigin,
  parseExactOriginList,
} from '../utils/cors-origin.util';
import { SKIP_CSRF_FOR_VERIFIED_WEBHOOK_KEY } from '../decorators/public.decorator';

const QUOTATION_EMAIL_WEBHOOK_PATH_REGEX =
  /^\/(?:api\/(?:v\d+\/)?)?quotes\/webhooks\/email-delivery$/;

@Injectable()
export class CsrfGuard implements CanActivate {
  private readonly logger = new Logger(CsrfGuard.name);

  constructor(
    private readonly configService: ConfigService,
    @Optional() private readonly reflector?: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const skipCsrf = this.reflector?.getAllAndOverride<boolean>(SKIP_CSRF_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skipCsrf) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const method = request.method.toUpperCase();

    // Skip CSRF validation for safe methods
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      return true;
    }

    // Narrow exception: server-to-server quotation email-delivery webhook authenticated by HMAC signature
    if (this.isVerifiedEmailDeliveryWebhook(context, request, method)) {
      return true;
    }

    const allowedOrigins = this.getAllowedOrigins();
    const sourceOrigin = this.extractSourceOrigin(request, allowedOrigins);

    if (!sourceOrigin || !allowedOrigins.includes(sourceOrigin)) {
      this.logCsrfFailure(
        request,
        'origin_not_allowed',
        allowedOrigins,
        sourceOrigin,
      );
      throw new ForbiddenException('CSRF validation failed');
    }

    return true;
  }

  private isVerifiedEmailDeliveryWebhook(
    context: ExecutionContext,
    request: Request,
    method: string,
  ): boolean {
    if (method !== 'POST' || !this.reflector) {
      return false;
    }

    const handler =
      typeof context.getHandler === 'function' ? context.getHandler() : null;
    const targetClass =
      typeof context.getClass === 'function' ? context.getClass() : null;

    if (!handler) {
      return false;
    }

    const hasSkipMetadata =
      this.reflector.getAllAndOverride<boolean>(
        SKIP_CSRF_FOR_VERIFIED_WEBHOOK_KEY,
        targetClass ? [handler, targetClass] : [handler],
      ) === true;

    if (!hasSkipMetadata) {
      return false;
    }

    const routeGuards = Reflect.getMetadata('__guards__', handler) as unknown;
    const hasWebhookGuard =
      Array.isArray(routeGuards) &&
      routeGuards.some(
        (guard) =>
          (guard as { name?: string })?.name === 'QuotationWebhookGuard' ||
          (guard as { constructor?: { name?: string } })?.constructor?.name ===
            'QuotationWebhookGuard',
      );

    if (!hasWebhookGuard) {
      return false;
    }

    const rawPath = request.path || request.originalUrl || request.url || '';
    const normalizedPath = rawPath.split('?')[0].replace(/\/+$/, '');
    return QUOTATION_EMAIL_WEBHOOK_PATH_REGEX.test(normalizedPath);
  }

  private getAllowedOrigins(): string[] {
    const configuredAllowlist = this.configService.get<string[]>(
      'app.corsAllowedOrigins',
    );
    if (Array.isArray(configuredAllowlist) && configuredAllowlist.length > 0) {
      return configuredAllowlist;
    }

    const primaryOrigin =
      this.configService.getOrThrow<string>('app.corsOrigin');
    return parseExactOriginList(primaryOrigin, {
      allowEmpty: false,
      fieldName: 'CORS_ORIGIN',
    });
  }

  private extractSourceOrigin(
    request: Request,
    allowedOrigins: string[],
  ): string {
    const originHeader = request.headers.origin;
    const refererHeader = request.headers.referer;

    try {
      if (originHeader !== undefined) {
        if (typeof originHeader !== 'string') {
          this.logCsrfFailure(request, 'invalid_origin_header', allowedOrigins);
          throw new ForbiddenException('CSRF validation failed');
        }
        return parseExactHttpOrigin(originHeader, 'Origin');
      }

      if (refererHeader !== undefined) {
        if (typeof refererHeader !== 'string') {
          this.logCsrfFailure(
            request,
            'invalid_referer_header',
            allowedOrigins,
          );
          throw new ForbiddenException('CSRF validation failed');
        }
        const refererUrl = new URL(refererHeader);
        return parseExactHttpOrigin(refererUrl.origin, 'Referer');
      }
    } catch (error) {
      if (!(error instanceof ForbiddenException)) {
        this.logCsrfFailure(
          request,
          originHeader !== undefined
            ? 'invalid_origin_header'
            : 'invalid_referer_header',
          allowedOrigins,
        );
      }
      throw new ForbiddenException('CSRF validation failed');
    }

    this.logCsrfFailure(request, 'missing_origin_and_referer', allowedOrigins);
    throw new ForbiddenException('CSRF validation failed');
  }

  private logCsrfFailure(
    request: Request,
    reason:
      | 'missing_origin_and_referer'
      | 'invalid_origin_header'
      | 'invalid_referer_header'
      | 'origin_not_allowed',
    allowedOrigins: string[],
    sourceOrigin?: string,
  ): void {
    this.logger.warn({
      event: 'csrf_validation_failed',
      reason,
      method: request.method,
      path: request.originalUrl || request.url,
      hasOriginHeader: request.headers.origin !== undefined,
      hasRefererHeader: request.headers.referer !== undefined,
      ...(sourceOrigin ? { sourceOrigin } : {}),
      allowedOrigins,
    });
  }
}
