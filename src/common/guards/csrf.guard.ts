import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import {
  parseExactHttpOrigin,
  parseExactOriginList,
} from '../utils/cors-origin.util';

@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(private readonly configService: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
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
