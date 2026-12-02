import {
  Injectable,
  CanActivate,
  ExecutionContext,
  HttpStatus,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthorizationService } from '../authorization.service';
import {
  REQUIRE_PERMISSIONS_KEY,
  REQUIRE_ANY_PERMISSION_KEY,
} from '../../../common/decorators/require-permissions.decorator';
import { AuthenticatedRequest } from '../../auth/types/auth-request.type';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authorizationService: AuthorizationService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const handler = context.getHandler();
    const targetClass = context.getClass();

    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      REQUIRE_PERMISSIONS_KEY,
      [handler, targetClass],
    );

    const anyPermissions =
      (handler
        ? (Reflect.getMetadata(REQUIRE_ANY_PERMISSION_KEY, handler) as
            string[] | undefined)
        : undefined) ??
      (targetClass
        ? (Reflect.getMetadata(REQUIRE_ANY_PERMISSION_KEY, targetClass) as
            string[] | undefined)
        : undefined);

    if (!requiredPermissions?.length && !anyPermissions?.length) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;

    if (!user) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Authentication required',
        HttpStatus.UNAUTHORIZED,
      );
    }

    // Check required permissions in batch (AND semantics)
    if (requiredPermissions?.length) {
      const hasAccess = await this.authorizationService.hasPermissions(
        user.roleIds,
        requiredPermissions,
      );

      if (!hasAccess) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          `Insufficient permission. Required: ${requiredPermissions.join(', ')}`,
          HttpStatus.FORBIDDEN,
        );
      }
    }

    // Check any-of permissions (OR semantics)
    if (anyPermissions?.length) {
      const hasAnyAccess = await this.authorizationService.hasAnyPermission(
        user.roleIds,
        anyPermissions,
      );

      if (!hasAnyAccess) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          `Insufficient permission. Required one of: ${anyPermissions.join(', ')}`,
          HttpStatus.FORBIDDEN,
        );
      }
    }

    return true;
  }
}
