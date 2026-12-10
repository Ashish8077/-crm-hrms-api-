import { SetMetadata } from '@nestjs/common';

export const REQUIRE_PERMISSIONS_KEY = 'require_permissions';
export const REQUIRE_ANY_PERMISSION_KEY = 'require_any_permission';
export const REQUIRE_HRMS_SELF_SERVICE_KEY = 'require_hrms_self_service';

/**
 * Decorator to enforce ALL listed RBAC permissions on a route (AND semantics).
 * Usage: @RequirePermissions('roles.create', 'users.view')
 */
export const RequirePermissions = (...permissions: string[]) =>
  SetMetadata(REQUIRE_PERMISSIONS_KEY, permissions);

/**
 * Decorator to enforce AT LEAST ONE of the listed RBAC permissions on a route (OR semantics).
 * Useful when both global administrators (e.g. reports.view) and scoped domain roles
 * (e.g. sales.reports.view) legitimately access an endpoint within their DataScope.
 */
export const RequireAnyPermission = (...permissions: string[]) =>
  SetMetadata(REQUIRE_ANY_PERMISSION_KEY, permissions);

/**
 * Decorator to enforce HRMS module access and employee lifecycle checks on
 * employee self-service routes that do not require an administrative permission key.
 */
export const RequireHrmsSelfServiceAccess = () =>
  SetMetadata(REQUIRE_HRMS_SELF_SERVICE_KEY, true);
