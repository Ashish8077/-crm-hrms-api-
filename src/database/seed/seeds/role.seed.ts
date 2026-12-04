import { Logger } from '@nestjs/common';
import { Model, Types, AnyBulkWriteOperation } from 'mongoose';
import { Role } from '../../../modules/roles/schemas/role.schema';
import { Permission } from '../../../modules/permissions/schemas/permission.schema';
import { SystemRole } from '../../../modules/roles/constants/role.constant';
import { PermissionKeys } from '../../../modules/permissions/constants/permission.constant';

interface SystemRoleDefinition {
  key: SystemRole;
  name: string;
  description: string;
  permissionKeys: string[] | 'ALL';
}

const DEFAULT_EMPLOYEE_PERMISSION_KEYS: readonly string[] = [
  PermissionKeys.ATTENDANCE_CREATE,
  PermissionKeys.LEAVE_TYPES_VIEW,
  PermissionKeys.HOLIDAYS_VIEW,
  PermissionKeys.LEAVE_BALANCES_VIEW_OWN,
  PermissionKeys.LEAVE_BALANCES_VIEW_OWN_TRANSACTIONS,
  PermissionKeys.LEAVE_REQUESTS_APPLY,
  PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
  PermissionKeys.LEAVE_REQUESTS_CANCEL_OWN,
  PermissionKeys.LEAVE_CALENDAR_VIEW_OWN,
  PermissionKeys.COMP_OFF_CLAIM,
  PermissionKeys.COMP_OFF_VIEW_OWN,
  PermissionKeys.EXPENSES_VIEW_OWN,
  PermissionKeys.EXPENSES_CREATE,
  PermissionKeys.PAYSLIPS_VIEW_OWN,
  PermissionKeys.PAYROLL_HISTORY_VIEW_OWN,
];

const SYSTEM_ROLES: SystemRoleDefinition[] = [
  {
    key: SystemRole.SUPER_ADMIN,
    name: 'Super Admin',
    description: 'System administrator with full access',
    permissionKeys: 'ALL',
  },
];

export class RoleSeed {
  private readonly logger = new Logger(RoleSeed.name);

  constructor(
    private readonly roleModel: Model<Role>,
    private readonly permissionModel: Model<Permission>,
  ) {}

  async run(): Promise<void> {
    this.logger.log('Seeding roles...');

    // 1. Fetch all active permissions
    const activePermissions = await this.permissionModel
      .find({ isActive: true })
      .lean()
      .exec();

    const permissionMap = new Map<string, Types.ObjectId>();
    for (const p of activePermissions) {
      // Typescript knows _id exists on documents but lean() drops full hydration types sometimes
      permissionMap.set(p.key, p._id);
    }

    if (activePermissions.length === 0) {
      throw new Error(
        'Cannot seed roles: no active permissions found in the database.',
      );
    }

    // 2. Prevent overriding custom roles
    const systemRoleKeys = SYSTEM_ROLES.map((r) => r.key);
    const conflictingRoles = await this.roleModel
      .find({
        key: { $in: systemRoleKeys },
        isSystemRole: false,
      })
      .lean()
      .exec();

    if (conflictingRoles.length > 0) {
      const conflictKeys = conflictingRoles.map((r) => r.key).join(', ');
      throw new Error(
        `Role seed conflict: Roles with keys [${conflictKeys}] already exist as custom roles (isSystemRole: false). ` +
          `The seed cannot safely override them.`,
      );
    }

    // 3. Prepare bulk operations
    const bulkOps: AnyBulkWriteOperation<Role>[] = [];

    for (const roleDef of SYSTEM_ROLES) {
      let resolvedPermissionIds: Types.ObjectId[] = [];

      if (roleDef.permissionKeys === 'ALL') {
        resolvedPermissionIds = Array.from(permissionMap.values());
      } else {
        for (const key of roleDef.permissionKeys) {
          const id = permissionMap.get(key);
          if (!id) {
            throw new Error(
              `Role seed failed: Permission key '${key}' required by role '${roleDef.key}' is missing or inactive.`,
            );
          }
          resolvedPermissionIds.push(id);
        }
      }

      bulkOps.push({
        updateOne: {
          filter: { key: roleDef.key },
          update: {
            $set: {
              name: roleDef.name,
              description: roleDef.description,
              isSystemRole: true,
              permissionIds: resolvedPermissionIds,
            },
            $setOnInsert: {
              isActive: true,
            },
          },
          upsert: true,
        },
      });
    }

    // 4. Execute
    if (bulkOps.length > 0) {
      await this.roleModel.bulkWrite(bulkOps);
    }

    // 5. Provision default active Employee role when none is configured yet
    await this.ensureDefaultEmployeeRole(permissionMap);

    this.logger.log(
      `Roles seeded successfully. System roles processed: ${SYSTEM_ROLES.length}`,
    );
  }

  private async ensureDefaultEmployeeRole(
    permissionMap: Map<string, Types.ObjectId>,
  ): Promise<void> {
    const existingDefault = await this.roleModel
      .findOne({ isDefault: true })
      .lean()
      .exec();

    if (existingDefault) {
      this.logger.log(
        `Default role '${existingDefault.key}' already exists. Skipping default employee provisioning.`,
      );
      return;
    }

    const existingEmployeeRole = await this.roleModel
      .findOne({ key: SystemRole.EMPLOYEE })
      .lean()
      .exec();

    if (existingEmployeeRole) {
      await this.roleModel
        .updateOne(
          { _id: existingEmployeeRole._id },
          { $set: { isDefault: true, isActive: true } },
        )
        .exec();
      this.logger.log(
        `Marked existing '${SystemRole.EMPLOYEE}' role as active default without modifying custom permissions.`,
      );
      return;
    }

    const defaultPermissionIds = DEFAULT_EMPLOYEE_PERMISSION_KEYS.map((key) =>
      permissionMap.get(key),
    ).filter((id): id is Types.ObjectId => Boolean(id));

    await this.roleModel
      .updateOne(
        { key: SystemRole.EMPLOYEE },
        {
          $setOnInsert: {
            name: 'Employee',
            key: SystemRole.EMPLOYEE,
            description:
              'Default self-service employee role for invited and onboarded staff',
            permissionIds: defaultPermissionIds,
            isSystemRole: false,
            isDefault: true,
            isActive: true,
          },
        },
        { upsert: true },
      )
      .exec();

    this.logger.log(
      `Provisioned default active '${SystemRole.EMPLOYEE}' role with ${defaultPermissionIds.length} self-service permissions.`,
    );
  }
}
