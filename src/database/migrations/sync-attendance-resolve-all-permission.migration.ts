import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AppModule } from '../../app.module';
import {
  PERMISSION_DESCRIPTIONS,
  PermissionAction,
  PermissionKeys,
  PermissionModule,
} from '../../modules/permissions/constants/permission.constant';
import { Permission } from '../../modules/permissions/schemas/permission.schema';
import { SystemRole } from '../../modules/roles/constants/role.constant';
import { Role } from '../../modules/roles/schemas/role.schema';
import { User } from '../../modules/users/schemas/user.schema';

const LEGACY_GLOBAL_CANDIDATE_KEYS: readonly string[] = [
  'admin',
  'hr',
  'hr-manager',
  'hr_manager',
];

export interface AttendanceResolveAllRoleAuditEntry {
  roleId: string;
  key: string;
  name: string;
  isSystemRole: boolean;
  isDefault: boolean;
  isActive: boolean;
  hasAttendanceEdit: boolean;
  hasAttendanceResolveAll: boolean;
  assignedActiveUserCount: number;
}

export interface SyncAttendanceResolveAllOptions {
  dryRun?: boolean;
  confirmGrant?: boolean;
  approvedRoleIds?: string[];
  approvedRoleKeys?: string[];
  syncSuperAdmin?: boolean;
}

export interface SyncAttendanceResolveAllResult {
  dryRun: boolean;
  permissionUpserted: boolean;
  permissionId: string | null;
  legacyRolesAudit: AttendanceResolveAllRoleAuditEntry[];
  attendanceEditRolesAudit: AttendanceResolveAllRoleAuditEntry[];
  attendanceResolveAllRolesAudit: AttendanceResolveAllRoleAuditEntry[];
  rolesGranted: string[];
  skippedTargets: Array<{ target: string; reason: string }>;
}

/**
 * Auditable, idempotent migration for `attendance.resolve_all`.
 *
 * Security guarantees:
 * - Defaults to `dryRun = true`.
 * - NEVER auto-grants `attendance.resolve_all` to legacy `admin`, `hr`, `hr-manager`, or `hr_manager` roles.
 * - Requires explicit `confirmGrant = true` plus explicit `approvedRoleIds` or `approvedRoleKeys`
 *   before granting `attendance.resolve_all` to any non-SuperAdmin role.
 * - Refuses to grant `attendance.resolve_all` to inactive or default employee (`isDefault: true`) roles.
 */
export class SyncAttendanceResolveAllPermissionMigration {
  private readonly logger = new Logger(
    SyncAttendanceResolveAllPermissionMigration.name,
  );

  constructor(
    private readonly permissionModel: Model<Permission>,
    private readonly roleModel: Model<Role>,
    private readonly userModel: Model<User>,
  ) {}

  async run(
    options: SyncAttendanceResolveAllOptions = {},
  ): Promise<SyncAttendanceResolveAllResult> {
    const dryRun = options.dryRun !== false;
    const confirmGrant = options.confirmGrant === true;
    const approvedIds = new Set(
      (options.approvedRoleIds ?? []).map((id) => id.trim()).filter(Boolean),
    );
    const approvedKeys = new Set(
      (options.approvedRoleKeys ?? [])
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean),
    );

    const hasExplicitGrantTargets =
      approvedIds.size > 0 || approvedKeys.size > 0;
    if (!dryRun && hasExplicitGrantTargets && !confirmGrant) {
      throw new Error(
        'Refusing to grant attendance.resolve_all without explicit confirmGrant=true confirmation.',
      );
    }

    const permPayload = {
      module: PermissionModule.ATTENDANCE,
      action: PermissionAction.RESOLVE_ALL,
      key: PermissionKeys.ATTENDANCE_RESOLVE_ALL,
      description:
        PERMISSION_DESCRIPTIONS[PermissionKeys.ATTENDANCE_RESOLVE_ALL],
      isActive: true,
    };

    const existingResolveAllPerm = await this.permissionModel
      .findOne({ key: PermissionKeys.ATTENDANCE_RESOLVE_ALL })
      .lean()
      .exec();

    let permissionUpserted = false;
    let resolveAllPermId: Types.ObjectId | null =
      existingResolveAllPerm?._id ?? null;

    if (!existingResolveAllPerm) {
      permissionUpserted = true;
      if (!dryRun) {
        await this.permissionModel.updateOne(
          { key: PermissionKeys.ATTENDANCE_RESOLVE_ALL },
          { $setOnInsert: permPayload },
          { upsert: true },
        );
        const inserted = await this.permissionModel
          .findOne({ key: PermissionKeys.ATTENDANCE_RESOLVE_ALL })
          .lean()
          .exec();
        resolveAllPermId = inserted?._id ?? null;
      }
    }

    const attEditPerm = await this.permissionModel
      .findOne({ key: PermissionKeys.ATTENDANCE_EDIT })
      .lean()
      .exec();

    const allRoles = await this.roleModel
      .find({})
      .select('_id key name isSystemRole isDefault isActive permissionIds')
      .lean()
      .exec();

    const activeUsers = await this.userModel
      .find({ deletedAt: null })
      .select('_id roleIds')
      .lean()
      .exec();

    const userCountByRoleId = new Map<string, number>();
    for (const user of activeUsers) {
      for (const rid of user.roleIds ?? []) {
        const key = String(rid);
        userCountByRoleId.set(key, (userCountByRoleId.get(key) ?? 0) + 1);
      }
    }

    const toAuditEntry = (
      role: (typeof allRoles)[number],
    ): AttendanceResolveAllRoleAuditEntry => {
      const permIdStrs = new Set(
        (role.permissionIds ?? []).map((pid) => String(pid)),
      );
      return {
        roleId: String(role._id),
        key: role.key,
        name: role.name,
        isSystemRole: Boolean(role.isSystemRole),
        isDefault: Boolean(role.isDefault),
        isActive: Boolean(role.isActive),
        hasAttendanceEdit: attEditPerm
          ? permIdStrs.has(String(attEditPerm._id))
          : false,
        hasAttendanceResolveAll: resolveAllPermId
          ? permIdStrs.has(String(resolveAllPermId))
          : false,
        assignedActiveUserCount: userCountByRoleId.get(String(role._id)) ?? 0,
      };
    };

    const auditedRoles = allRoles.map(toAuditEntry);
    const legacyRolesAudit = auditedRoles.filter((r) =>
      LEGACY_GLOBAL_CANDIDATE_KEYS.includes(r.key.toLowerCase()),
    );
    const attendanceEditRolesAudit = auditedRoles.filter(
      (r) => r.hasAttendanceEdit,
    );
    const attendanceResolveAllRolesAudit = auditedRoles.filter(
      (r) => r.hasAttendanceResolveAll,
    );

    const rolesGranted: string[] = [];
    const skippedTargets: Array<{ target: string; reason: string }> = [];

    if (options.syncSuperAdmin && resolveAllPermId) {
      const superAdminRole = allRoles.find(
        (r) => r.key === (SystemRole.SUPER_ADMIN as string),
      );
      if (superAdminRole) {
        const alreadyHas = (superAdminRole.permissionIds ?? []).some(
          (pid) => String(pid) === String(resolveAllPermId),
        );
        if (!alreadyHas) {
          if (!dryRun) {
            await this.roleModel.updateOne(
              { _id: superAdminRole._id },
              { $addToSet: { permissionIds: resolveAllPermId } },
            );
          }
          rolesGranted.push(superAdminRole.key);
        }
      }
    }

    if (hasExplicitGrantTargets) {
      if (!resolveAllPermId) {
        skippedTargets.push({
          target: '*',
          reason:
            'attendance.resolve_all permission does not yet exist (dryRun=true)',
        });
      } else {
        for (const role of allRoles) {
          const matchesId = approvedIds.has(String(role._id));
          const matchesKey = approvedKeys.has(role.key.toLowerCase());
          if (!matchesId && !matchesKey) {
            continue;
          }
          if (!role.isActive) {
            skippedTargets.push({
              target: role.key,
              reason: 'Role is inactive',
            });
            continue;
          }
          if (role.isDefault) {
            skippedTargets.push({
              target: role.key,
              reason:
                'Refusing to grant attendance.resolve_all to default employee role',
            });
            continue;
          }
          const alreadyHas = (role.permissionIds ?? []).some(
            (pid) => String(pid) === String(resolveAllPermId),
          );
          if (alreadyHas) {
            skippedTargets.push({
              target: role.key,
              reason: 'Role already holds attendance.resolve_all',
            });
            continue;
          }
          if (!dryRun) {
            await this.roleModel.updateOne(
              { _id: role._id },
              { $addToSet: { permissionIds: resolveAllPermId } },
            );
          }
          rolesGranted.push(role.key);
        }
      }
    }

    this.logger.log(
      `[attendance.resolve_all] dryRun=${String(dryRun)} permissionUpserted=${String(permissionUpserted)} legacyCandidates=${legacyRolesAudit.length} attEditRoles=${attendanceEditRolesAudit.length} granted=${rolesGranted.length}`,
    );

    return {
      dryRun,
      permissionUpserted,
      permissionId: resolveAllPermId ? String(resolveAllPermId) : null,
      legacyRolesAudit,
      attendanceEditRolesAudit,
      attendanceResolveAllRolesAudit,
      rolesGranted,
      skippedTargets,
    };
  }
}

function parseArgList(prefix: string): string[] {
  const arg = process.argv.find((a) => a.startsWith(prefix));
  if (!arg) return [];
  return arg
    .slice(prefix.length)
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

async function bootstrap() {
  const apply = process.argv.includes('--apply');
  const confirmGrant = process.argv.includes('--confirm-grant');
  const approvedRoleIds = parseArgList('--grant-role-ids=');
  const approvedRoleKeys = parseArgList('--grant-role-keys=');

  const app = await NestFactory.createApplicationContext(AppModule);
  try {
    const permissionModel = app.get<Model<Permission>>(
      getModelToken(Permission.name),
    );
    const roleModel = app.get<Model<Role>>(getModelToken(Role.name));
    const userModel = app.get<Model<User>>(getModelToken(User.name));
    const migration = new SyncAttendanceResolveAllPermissionMigration(
      permissionModel,
      roleModel,
      userModel,
    );
    const summary = await migration.run({
      dryRun: !apply,
      confirmGrant,
      approvedRoleIds,
      approvedRoleKeys,
      syncSuperAdmin: apply,
    });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  void bootstrap();
}
