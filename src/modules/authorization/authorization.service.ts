import { Injectable, Logger } from '@nestjs/common';
import { ClientSession, Types } from 'mongoose';
import { UserRepository } from '../users/repositories/user.repository';
import { RoleRepository } from '../roles/repositories/role.repository';
import { PermissionRepository } from '../permissions/repositories/permission.repository';
import { UserStatus } from '../users/constants/user-status.constant';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { HttpStatus } from '@nestjs/common';
import { SystemRole } from '../roles/constants/role.constant';
import {
  CRM_MODULES,
  CRM_PERMISSION_KEYS,
  HRMS_MODULES,
  PermissionKeys,
} from '../permissions/constants/permission.constant';

export const HR_ADMIN_ROLE_KEYS: ReadonlySet<string> = new Set<string>([
  'super-admin',
  'admin',
  'hr',
  'hr-manager',
  'hr_manager',
  'hr-executive',
  'hr_executive',
]);

/**
 * Evaluates whether the caller has explicit organization-wide authority to resolve
 * attendance records across branches:
 * - Exclusively the protected `super-admin` system role (holding wildcard `*`), OR
 * - Explicit active `attendance.resolve_all` permission (Super Admin delegatable only).
 * Role keys (`admin`, `hr`, `hr-manager`, `hr_manager`, etc.) are NEVER trusted for global scope.
 */
export function hasGlobalAttendanceResolutionAuthority(authCtx: {
  roles: ReadonlyArray<{ id?: string; key: string; name?: string }>;
  permissions: ReadonlyArray<string>;
}): boolean {
  const isProtectedSuperAdmin =
    authCtx.roles.some(
      (role) => role.key === (SystemRole.SUPER_ADMIN as string),
    ) && authCtx.permissions.includes('*');
  if (isProtectedSuperAdmin) {
    return true;
  }
  return authCtx.permissions.includes(PermissionKeys.ATTENDANCE_RESOLVE_ALL);
}

export const HR_ADMIN_UNAMBIGUOUS_PERMISSIONS: ReadonlySet<string> =
  new Set<string>([
    PermissionKeys.EMPLOYEES_CREATE,
    PermissionKeys.EMPLOYEES_EDIT,
    PermissionKeys.EMPLOYEES_DELETE,
    PermissionKeys.USERS_VIEW,
    PermissionKeys.WORK_SCHEDULES_VIEW,
    PermissionKeys.SALARY_STRUCTURES_VIEW,
    PermissionKeys.SALARY_COMPONENTS_VIEW,
    PermissionKeys.EMPLOYEE_SALARIES_VIEW,
    PermissionKeys.PAYROLL_PERIODS_VIEW,
    PermissionKeys.PAYROLL_SETTINGS_VIEW,
    PermissionKeys.PAYROLL_CALCULATIONS_VIEW,
    PermissionKeys.PAYROLL_REPORTS_VIEW,
    PermissionKeys.LEAVE_BALANCES_ALLOCATE,
    PermissionKeys.LEAVE_TYPES_CREATE,
  ]);

export function evaluateHrDirectoryAccess(input: {
  roleKeys: Iterable<string>;
  permissions: ReadonlySet<string>;
  hasCrmAccess: boolean;
}): boolean {
  if (input.permissions.has('*')) {
    return true;
  }
  for (const key of input.roleKeys) {
    if (HR_ADMIN_ROLE_KEYS.has(key.toLowerCase())) {
      return true;
    }
  }
  for (const perm of input.permissions) {
    if (HR_ADMIN_UNAMBIGUOUS_PERMISSIONS.has(perm)) {
      return true;
    }
  }
  return (
    !input.hasCrmAccess && input.permissions.has(PermissionKeys.EMPLOYEES_VIEW)
  );
}
import {
  getRequestAuthStore,
  RequestAuthStore,
} from './authorization-request-context';

export interface UserModuleAccess {
  hasCrmAccess: boolean;
  hasHrmsAccess: boolean;
  defaultRoute: '/crm' | '/hrms' | null;
}

export interface UserRoleSummary {
  id: string;
  key: string;
  name: string;
}

export interface UserAuthContext {
  roles: UserRoleSummary[];
  permissions: string[];
  access: UserModuleAccess;
}

@Injectable()
export class AuthorizationService {
  private readonly logger = new Logger(AuthorizationService.name);

  constructor(
    private readonly userRepository: UserRepository,
    private readonly roleRepository: RoleRepository,
    private readonly permissionRepository: PermissionRepository,
  ) {}

  private toRoleIdsCacheKey(roleIds: Types.ObjectId[]): string {
    return Array.from(new Set(roleIds.map((id) => id.toString())))
      .sort()
      .join(',');
  }

  private async verifyPermissionKeysExistInRequest(
    uniqueKeys: string[],
    mode: 'all' | 'any',
    store: RequestAuthStore,
  ): Promise<boolean> {
    const uncachedKeys: string[] = [];
    for (const key of uniqueKeys) {
      if (!store.activePermissionKeysCache.has(key)) {
        uncachedKeys.push(key);
      }
    }

    if (uncachedKeys.length > 0) {
      const lookupPromise = this.permissionRepository
        .findActiveByKeys(uncachedKeys)
        .then((found) => new Set(found.map((p) => p.key)));

      for (const key of uncachedKeys) {
        store.activePermissionKeysCache.set(
          key,
          lookupPromise.then((foundSet) => foundSet.has(key)),
        );
      }
    }

    const results = await Promise.all(
      uniqueKeys.map(
        (key) =>
          store.activePermissionKeysCache.get(key) ?? Promise.resolve(false),
      ),
    );
    return mode === 'all' ? results.every(Boolean) : results.some(Boolean);
  }

  /**
   * Evaluates if the user's roles grant all required permissions in batch.
   */
  async hasPermissions(
    roleIds: Types.ObjectId[],
    requiredPermissionKeys: string[],
  ): Promise<boolean> {
    if (!requiredPermissionKeys?.length) {
      return true;
    }

    if (!roleIds?.length) {
      return false;
    }

    // Deduplicate input keys and role IDs to ensure clean DB queries
    const uniquePermissionKeys = Array.from(new Set(requiredPermissionKeys));
    if (!uniquePermissionKeys.length) {
      return true;
    }

    const store = getRequestAuthStore();
    if (store) {
      const authCtx = await this.resolveUserAuthContext(roleIds);
      if (!authCtx.roles.length) {
        return false;
      }
      if (authCtx.permissions.includes('*')) {
        return this.verifyPermissionKeysExistInRequest(
          uniquePermissionKeys,
          'all',
          store,
        );
      }
      const grantedSet = new Set(authCtx.permissions);
      return uniquePermissionKeys.every((key) => grantedSet.has(key));
    }

    const uniqueRoleIds = Array.from(
      new Set(roleIds.map((id) => id.toString())),
    ).map((idStr) => new Types.ObjectId(idStr));

    // Execute exactly 1 batch Permission query and 1 batch Role query concurrently
    const [activePermissions, activeRoles] = await Promise.all([
      this.permissionRepository.findActiveByKeys(uniquePermissionKeys),
      this.roleRepository.findActiveByIds(uniqueRoleIds),
    ]);

    // If any required permission is inactive or not found in DB, deny access
    if (activePermissions.length !== uniquePermissionKeys.length) {
      const foundKeys = new Set(activePermissions.map((p) => p.key));
      const missingKeys = uniquePermissionKeys.filter((k) => !foundKeys.has(k));
      this.logger.warn(
        `Permission key(s) not found or inactive: ${missingKeys.join(', ')}`,
      );
      return false;
    }

    // If user has no active roles, deny access
    if (!activeRoles.length) {
      return false;
    }

    // Implicit bypass for SUPER_ADMIN
    const isSuperAdmin = activeRoles.some(
      (role) => role.key === (SystemRole.SUPER_ADMIN as string),
    );
    if (isSuperAdmin) {
      return true;
    }

    // Collect all permission IDs granted by user's active roles for O(1) in-memory lookup
    const grantedPermissionIdSet = new Set<string>();
    for (const role of activeRoles) {
      if (role.permissionIds) {
        for (const permissionId of role.permissionIds) {
          grantedPermissionIdSet.add(permissionId.toString());
        }
      }
    }

    // Enforce ALL semantics: every required active permission must be in grantedPermissionIdSet
    return activePermissions.every((permission) =>
      grantedPermissionIdSet.has(permission._id.toString()),
    );
  }

  /**
   * Evaluates if the user's roles grant AT LEAST ONE of the candidate permission keys (OR semantics).
   * Returns false if no active permission exists or if the user holds none of them.
   */
  async hasAnyPermission(
    roleIds: Types.ObjectId[],
    candidatePermissionKeys: string[],
  ): Promise<boolean> {
    if (!candidatePermissionKeys?.length) {
      return true;
    }

    if (!roleIds?.length) {
      return false;
    }

    const uniqueKeys = Array.from(new Set(candidatePermissionKeys));
    const store = getRequestAuthStore();
    if (store) {
      const authCtx = await this.resolveUserAuthContext(roleIds);
      if (!authCtx.roles.length) {
        return false;
      }
      if (authCtx.permissions.includes('*')) {
        return this.verifyPermissionKeysExistInRequest(
          uniqueKeys,
          'any',
          store,
        );
      }
      const grantedSet = new Set(authCtx.permissions);
      return uniqueKeys.some((key) => grantedSet.has(key));
    }

    const uniqueRoleIds = Array.from(
      new Set(roleIds.map((id) => id.toString())),
    ).map((idStr) => new Types.ObjectId(idStr));

    const [activePermissions, activeRoles] = await Promise.all([
      this.permissionRepository.findActiveByKeys(uniqueKeys),
      this.roleRepository.findActiveByIds(uniqueRoleIds),
    ]);

    if (!activePermissions.length || !activeRoles.length) {
      return false;
    }

    const isSuperAdmin = activeRoles.some(
      (role) => role.key === (SystemRole.SUPER_ADMIN as string),
    );
    if (isSuperAdmin) {
      return true;
    }

    const grantedPermissionIdSet = new Set<string>();
    for (const role of activeRoles) {
      if (role.permissionIds) {
        for (const permissionId of role.permissionIds) {
          grantedPermissionIdSet.add(permissionId.toString());
        }
      }
    }

    return activePermissions.some((permission) =>
      grantedPermissionIdSet.has(permission._id.toString()),
    );
  }

  /**
   * Returns whether the actor is an active Super Admin and the complete set of permission IDs
   * held across all their active roles. Used to enforce delegation limits (no privilege escalation).
   */
  async getActorAuthority(
    userId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<{ isSuperAdmin: boolean; heldPermissionIds: Set<string> }> {
    const user = await this.userRepository.findById(userId, session);
    if (!user || user.status !== UserStatus.ACTIVE || user.deletedAt) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Actor not found or inactive',
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (!user.roleIds?.length) {
      return { isSuperAdmin: false, heldPermissionIds: new Set<string>() };
    }

    const activeRoles = await this.roleRepository.findActiveByIds(
      user.roleIds,
      session,
    );
    const isSuperAdmin = activeRoles.some(
      (r) => r.key === (SystemRole.SUPER_ADMIN as string),
    );
    const heldPermissionIds = new Set<string>();
    for (const role of activeRoles) {
      for (const permId of role.permissionIds || []) {
        heldPermissionIds.add(permId.toString());
      }
    }

    return { isSuperAdmin, heldPermissionIds };
  }

  /**
   * Evaluates if a user (by userId) or a list of roles (by roleIds) has the required permission.
   */
  async hasPermission(
    userOrRoleIds: Types.ObjectId | Types.ObjectId[],
    requiredPermissionKey: string,
  ): Promise<boolean> {
    if (Array.isArray(userOrRoleIds)) {
      return this.hasPermissions(userOrRoleIds, [requiredPermissionKey]);
    }

    const store = getRequestAuthStore();
    const userIdStr = userOrRoleIds.toString();
    const cachedRoleIds = store?.userRoleIdsByUserId.get(userIdStr);
    if (cachedRoleIds) {
      if (!cachedRoleIds.length) {
        return false;
      }
      return this.hasPermissions(cachedRoleIds, [requiredPermissionKey]);
    }

    const user = await this.userRepository.findById(userOrRoleIds);
    if (
      !user ||
      user.status !== UserStatus.ACTIVE ||
      user.deletedAt ||
      !user.roleIds?.length
    ) {
      if (store) {
        store.userRoleIdsByUserId.set(userIdStr, []);
      }
      return false;
    }

    if (store) {
      store.userRoleIdsByUserId.set(userIdStr, user.roleIds);
    }

    return this.hasPermissions(user.roleIds, [requiredPermissionKey]);
  }

  /**
   * Asserts that a user is an active Super Admin.
   * Business Rule: ONLY an active Super Admin can assign roles.
   */
  async assertIsActiveSuperAdmin(
    userId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
    const user = await this.userRepository.findById(userId, session);
    if (!user || user.status !== UserStatus.ACTIVE || user.deletedAt) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Actor not found or inactive',
        HttpStatus.UNAUTHORIZED,
      );
    }

    let isActorSuperAdmin = false;
    if (user.roleIds && user.roleIds.length > 0) {
      const actorRoles = await this.roleRepository.findActiveByIds(
        user.roleIds,
        session,
      );
      isActorSuperAdmin = actorRoles.some(
        (r) => r.key === (SystemRole.SUPER_ADMIN as string),
      );
    }

    if (!isActorSuperAdmin) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only Super Admins can assign roles',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  /**
   * Resolves a user's effective CRM and HRMS module access summary and default route
   * based on active roles and active permissions.
   *
   * Business Rules:
   * - CRM permissions grant CRM access.
   * - HRMS permissions grant HRMS access.
   * - Shared org permissions alone (departments, teams, users, etc.) grant neither CRM nor HRMS.
   * - Super Admin receives both CRM and HRMS access.
   * - defaultRoute:
   *     CRM only  -> '/crm'
   *     HRMS only -> '/hrms'
   *     Both      -> null
   *     Neither   -> null
   */
  async resolveUserModuleAccess(
    roleIds: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<UserModuleAccess> {
    const { access } = await this.resolveUserAuthContext(roleIds, session);
    return access;
  }

  /**
   * Resolves a user's active role summaries, permissions, and CRM/HRMS module access
   * from an authenticated user ID, reusing the per-request user role cache when available.
   */
  async resolveUserAuthContextByUserId(
    userId: Types.ObjectId,
  ): Promise<UserAuthContext> {
    const emptyContext: UserAuthContext = {
      roles: [],
      permissions: [],
      access: {
        hasCrmAccess: false,
        hasHrmsAccess: false,
        defaultRoute: null,
      },
    };

    const store = getRequestAuthStore();
    const userIdStr = userId.toString();
    const cachedRoleIds = store?.userRoleIdsByUserId.get(userIdStr);
    if (cachedRoleIds) {
      if (!cachedRoleIds.length) {
        return emptyContext;
      }
      return this.resolveUserAuthContext(cachedRoleIds);
    }

    const user = await this.userRepository.findById(userId);
    if (
      !user ||
      user.status !== UserStatus.ACTIVE ||
      user.deletedAt ||
      !user.roleIds?.length
    ) {
      if (store) {
        store.userRoleIdsByUserId.set(userIdStr, []);
      }
      return emptyContext;
    }

    if (store) {
      store.userRoleIdsByUserId.set(userIdStr, user.roleIds);
    }

    return this.resolveUserAuthContext(user.roleIds);
  }

  /**
   * Resolves CRM and HRMS module access for an authenticated user ID,
   * reusing the per-request user role cache when available.
   */
  async resolveUserModuleAccessByUserId(
    userId: Types.ObjectId,
  ): Promise<UserModuleAccess> {
    const { access } = await this.resolveUserAuthContextByUserId(userId);
    return access;
  }

  /**
   * Resolves a user's active role summaries, effective permission keys, and
   * CRM/HRMS module access summary in a single pass with zero extra queries.
   */
  async resolveUserAuthContext(
    roleIds: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<UserAuthContext> {
    const emptyAccess: UserModuleAccess = {
      hasCrmAccess: false,
      hasHrmsAccess: false,
      defaultRoute: null,
    };

    if (!roleIds || roleIds.length === 0) {
      return { roles: [], permissions: [], access: emptyAccess };
    }

    const store = !session ? getRequestAuthStore() : undefined;
    if (store) {
      const cacheKey = this.toRoleIdsCacheKey(roleIds);
      const cached = store.authContextByRoleIdsKey.get(cacheKey);
      if (cached) {
        return cached;
      }
      const pending = this.computeUserAuthContext(roleIds, session).catch(
        (err) => {
          store.authContextByRoleIdsKey.delete(cacheKey);
          throw err;
        },
      );
      store.authContextByRoleIdsKey.set(cacheKey, pending);
      return pending;
    }

    return this.computeUserAuthContext(roleIds, session);
  }

  private async computeUserAuthContext(
    roleIds: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<UserAuthContext> {
    const emptyAccess: UserModuleAccess = {
      hasCrmAccess: false,
      hasHrmsAccess: false,
      defaultRoute: null,
    };

    const uniqueRoleIds = Array.from(
      new Set(roleIds.map((id) => id.toString())),
    ).map((idStr) => new Types.ObjectId(idStr));

    if (uniqueRoleIds.length === 0) {
      return { roles: [], permissions: [], access: emptyAccess };
    }

    // 1. Fetch user's active roles
    const activeRoles = await this.roleRepository.findActiveByIds(
      uniqueRoleIds,
      session,
    );

    if (!activeRoles || activeRoles.length === 0) {
      return { roles: [], permissions: [], access: emptyAccess };
    }

    const roles: UserRoleSummary[] = activeRoles.map((role) => ({
      id: role._id.toString(),
      key: role.key,
      name: role.name,
    }));

    // 2. Super Admin receives full access to both suites and wildcard permissions
    const isSuperAdmin = activeRoles.some(
      (role) => role.key === (SystemRole.SUPER_ADMIN as string),
    );
    if (isSuperAdmin) {
      return {
        roles,
        permissions: ['*'],
        access: {
          hasCrmAccess: true,
          hasHrmsAccess: true,
          defaultRoute: null,
        },
      };
    }

    // 3. Collect all permission IDs from active roles
    const permissionIdStrings = new Set<string>();
    for (const role of activeRoles) {
      if (role.permissionIds && role.permissionIds.length > 0) {
        for (const permId of role.permissionIds) {
          permissionIdStrings.add(permId.toString());
        }
      }
    }

    if (permissionIdStrings.size === 0) {
      return { roles, permissions: [], access: emptyAccess };
    }

    // 4. Query only active permissions granted to these roles
    const permissionObjectIds = Array.from(permissionIdStrings).map(
      (idStr) => new Types.ObjectId(idStr),
    );
    const activePermissions = await this.permissionRepository.findActiveByIds(
      permissionObjectIds,
      session,
    );

    let hasCrmAccess = false;
    let hasNonEmployeeDirectoryHrmsAccess = false;
    let hasAnyHrmsModuleAccess = false;
    const permissionKeys = new Set<string>();

    for (const perm of activePermissions) {
      if (perm.key) {
        permissionKeys.add(perm.key);
      }
      if (
        !hasCrmAccess &&
        (CRM_MODULES.has(perm.module) || CRM_PERMISSION_KEYS.has(perm.key))
      ) {
        hasCrmAccess = true;
      }
      if (HRMS_MODULES.has(perm.module)) {
        hasAnyHrmsModuleAccess = true;
        if (
          perm.key !== PermissionKeys.EMPLOYEES_VIEW &&
          perm.key !== PermissionKeys.EMPLOYEES_TRANSFER
        ) {
          hasNonEmployeeDirectoryHrmsAccess = true;
        }
      }
    }

    const hasHrAdminRoleKey = roles.some((role) =>
      HR_ADMIN_ROLE_KEYS.has(role.key.toLowerCase()),
    );
    const hasHrmsAccess = hasCrmAccess
      ? hasNonEmployeeDirectoryHrmsAccess || hasHrAdminRoleKey
      : hasAnyHrmsModuleAccess;

    // 5. Determine default route
    let defaultRoute: '/crm' | '/hrms' | null = null;
    if (hasCrmAccess && !hasHrmsAccess) {
      defaultRoute = '/crm';
    } else if (!hasCrmAccess && hasHrmsAccess) {
      defaultRoute = '/hrms';
    }

    return {
      roles,
      permissions: Array.from(permissionKeys),
      access: {
        hasCrmAccess,
        hasHrmsAccess,
        defaultRoute,
      },
    };
  }
}
