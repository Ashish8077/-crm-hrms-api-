import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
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

@Injectable()
export class CsrfGuard implements CanActivate {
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

    const allowedOrigins = this.getAllowedOrigins();
    const sourceOrigin = this.extractSourceOrigin(request);

    if (!sourceOrigin || !allowedOrigins.includes(sourceOrigin)) {
      throw new ForbiddenException('CSRF validation failed');
    }

    return true;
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

  private extractSourceOrigin(request: Request): string {
    const originHeader = request.headers.origin;
    const refererHeader = request.headers.referer;

    try {
      if (originHeader !== undefined) {
        if (typeof originHeader !== 'string') {
          throw new ForbiddenException('CSRF validation failed');
        }
        return parseExactHttpOrigin(originHeader, 'Origin');
      }

      if (refererHeader !== undefined) {
        if (typeof refererHeader !== 'string') {
          throw new ForbiddenException('CSRF validation failed');
        }
        const refererUrl = new URL(refererHeader);
        return parseExactHttpOrigin(refererUrl.origin, 'Referer');
      }
    } catch {
      throw new ForbiddenException('CSRF validation failed');
    }

    throw new ForbiddenException('CSRF validation failed');
  }
}
