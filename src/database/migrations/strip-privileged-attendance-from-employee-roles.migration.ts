import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AppModule } from '../../app.module';
import { Role } from '../../modules/roles/schemas/role.schema';
import { Permission } from '../../modules/permissions/schemas/permission.schema';
import { SystemRole } from '../../modules/roles/constants/role.constant';
import { PermissionKeys } from '../../modules/permissions/constants/permission.constant';

export const PRIVILEGED_ATTENDANCE_PERMISSION_KEYS: readonly string[] = [
  PermissionKeys.ATTENDANCE_VIEW,
  PermissionKeys.ATTENDANCE_EDIT,
  PermissionKeys.ATTENDANCE_DELETE,
  PermissionKeys.ATTENDANCE_APPROVE,
  PermissionKeys.ATTENDANCE_EXPORT,
];

export interface StripPrivilegedAttendanceResult {
  inspectedRolesCount: number;
  modifiedRolesCount: number;
  verifiedCleanCount: number;
}

export class StripPrivilegedAttendanceFromEmployeeRolesMigration {
  private readonly logger = new Logger(
    StripPrivilegedAttendanceFromEmployeeRolesMigration.name,
  );

  constructor(
    private readonly roleModel: Model<Role>,
    private readonly permissionModel: Model<Permission>,
  ) {}

  async run(): Promise<StripPrivilegedAttendanceResult> {
    this.logger.log(
      'Starting migration: stripping privileged HR/Admin attendance permissions from default Employee roles...',
    );

    const permissions = await this.permissionModel
      .find({
        key: {
          $in: [
            PermissionKeys.ATTENDANCE_CREATE,
            ...PRIVILEGED_ATTENDANCE_PERMISSION_KEYS,
          ],
        },
      })
      .lean()
      .exec();

    const permByKey = new Map<string, Types.ObjectId>();
    for (const perm of permissions) {
      permByKey.set(perm.key, perm._id);
    }

    const privilegedIds = PRIVILEGED_ATTENDANCE_PERMISSION_KEYS.map((key) =>
      permByKey.get(key),
    ).filter((id): id is Types.ObjectId => Boolean(id));

    const privilegedIdStrings = new Set(
      privilegedIds.map((id) => id.toString()),
    );
    const attendanceCreateId = permByKey.get(PermissionKeys.ATTENDANCE_CREATE);

    const candidateFilter = {
      deletedAt: null,
      $or: [
        { key: SystemRole.EMPLOYEE },
        { key: 'employee-test' },
        { isDefault: true },
      ],
    };

    const candidateRoles = await this.roleModel
      .find(candidateFilter)
      .lean()
      .exec();

    let modifiedRolesCount = 0;

    for (const role of candidateRoles) {
      // Never strip system roles (e.g. Super Admin) or non-employee HR roles
      if (
        role.key === (SystemRole.SUPER_ADMIN as string) ||
        role.isSystemRole
      ) {
        continue;
      }

      const currentIds = (role.permissionIds ?? []).map((id) => id.toString());
      const hasPrivileged = currentIds.some((id) =>
        privilegedIdStrings.has(id),
      );
      const hasCreate = attendanceCreateId
        ? currentIds.includes(attendanceCreateId.toString())
        : true;

      if (!hasPrivileged && hasCreate) {
        continue;
      }

      const nextIds = (role.permissionIds ?? []).filter(
        (id) => !privilegedIdStrings.has(id.toString()),
      );
      if (
        attendanceCreateId &&
        !nextIds.some((id) => id.toString() === attendanceCreateId.toString())
      ) {
        nextIds.push(attendanceCreateId);
      }

      await this.roleModel
        .updateOne({ _id: role._id }, { $set: { permissionIds: nextIds } })
        .exec();

      modifiedRolesCount++;
      this.logger.log(
        `Sanitized role '${role.key}' (${role._id.toString()}): removed privileged attendance permissions while preserving attendance.create.`,
      );
    }

    // Post-migration verification
    const verifyRoles = await this.roleModel
      .find(candidateFilter)
      .lean()
      .exec();

    let verifiedCleanCount = 0;
    for (const role of verifyRoles) {
      if (
        role.key === (SystemRole.SUPER_ADMIN as string) ||
        role.isSystemRole
      ) {
        continue;
      }
      const remaining = (role.permissionIds ?? []).filter((id) =>
        privilegedIdStrings.has(id.toString()),
      );
      if (remaining.length > 0) {
        throw new Error(
          `Verification failed: role '${role.key}' still holds privileged attendance permission(s).`,
        );
      }
      verifiedCleanCount++;
    }

    return {
      inspectedRolesCount: candidateRoles.length,
      modifiedRolesCount,
      verifiedCleanCount,
    };
  }
}

async function bootstrap() {
  const logger = new Logger('MigrationRunner');
  const app = await NestFactory.createApplicationContext(AppModule);

  try {
    const roleModel = app.get<Model<Role>>(getModelToken(Role.name));
    const permissionModel = app.get<Model<Permission>>(
      getModelToken(Permission.name),
    );
    const migration = new StripPrivilegedAttendanceFromEmployeeRolesMigration(
      roleModel,
      permissionModel,
    );
    const summary = await migration.run();
    logger.log(`Migration summary: ${JSON.stringify(summary)}`);
    await app.close();
    process.exit(0);
  } catch (error) {
    logger.error('Migration failed', error);
    await app.close();
    process.exit(1);
  }
}

if (require.main === module) {
  bootstrap().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
