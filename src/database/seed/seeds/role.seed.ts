import { Logger } from '@nestjs/common';
import { Model, Types, AnyBulkWriteOperation } from 'mongoose';
import { Role } from '../../../modules/roles/schemas/role.schema';
import { Permission } from '../../../modules/permissions/schemas/permission.schema';
import { SystemRole } from '../../../modules/roles/constants/role.constant';

interface SystemRoleDefinition {
  key: SystemRole;
  name: string;
  description: string;
  permissionKeys: string[] | 'ALL';
}

const SYSTEM_ROLES: SystemRoleDefinition[] = [
  {
    key: SystemRole.SUPER_ADMIN,
    name: 'Super Admin',
    description: 'System administrator with full access',
    permissionKeys: 'ALL',
  },
];

/**
 * Default configurable baseline roles for the 3-level Sales hierarchy.
 * Seeded with `isSystemRole: false` and `$setOnInsert` so Super Admin can
 * dynamically customize them at runtime without being overwritten by seeds.
 */
const DEFAULT_SALES_ROLES: SystemRoleDefinition[] = [
  {
    key: SystemRole.SALES_EXECUTIVE,
    name: 'Sales Executive',
    description:
      'Sales representative with SELF data scope for personal leads, activities, follow-ups, and performance',
    permissionKeys: [
      'leads.view',
      'leads.create',
      'leads.edit',
      'sales.reports.view',
      'sales.performance.view',
      'sales.targets.view',
      'contacts.view',
      'contacts.create',
      'contacts.edit',
      'companies.view',
      'companies.create',
      'companies.edit',
      'deals.view',
      'deals.create',
      'deals.edit',
      'tasks.view',
      'tasks.create',
      'tasks.edit',
      'activities.view',
      'activities.create',
      'activities.edit',
      'products.view',
      'products.analytics.view',
      'quotations.view',
      'quotations.create',
      'quotations.edit',
      'departments.view',
      'designations.view',
      'branches.view',
      'teams.view',
    ],
  },
  {
    key: SystemRole.SALES_MANAGER,
    name: 'Sales Manager',
    description:
      'Team-scoped sales manager overseeing reporting sales executives, lead assignments, and team targets',
    permissionKeys: [
      'leads.view',
      'leads.create',
      'leads.edit',
      'leads.assign',
      'leads.transfer',
      'leads.bulk_assign',
      'leads.import',
      'leads.export',
      'sales.reports.view',
      'sales.performance.view',
      'sales.targets.view',
      'sales.targets.manage',
      'contacts.view',
      'contacts.create',
      'contacts.edit',
      'contacts.assign',
      'contacts.export',
      'companies.view',
      'companies.create',
      'companies.edit',
      'companies.assign',
      'companies.export',
      'deals.view',
      'deals.create',
      'deals.edit',
      'deals.assign',
      'deals.approve',
      'deals.export',
      'tasks.view',
      'tasks.create',
      'tasks.edit',
      'tasks.assign',
      'tasks.export',
      'activities.view',
      'activities.create',
      'activities.edit',
      'activities.export',
      'products.view',
      'products.discount.approve',
      'products.analytics.view',
      'quotations.view',
      'quotations.create',
      'quotations.edit',
      'quotations.approve',
      'quotations.export',
      'departments.view',
      'designations.view',
      'branches.view',
      'teams.view',
    ],
  },
  {
    key: SystemRole.SALES_HEAD,
    name: 'Sales Head',
    description:
      'Department-scoped sales leadership overseeing all sales managers, executives, pipeline, and targets',
    permissionKeys: [
      'leads.view',
      'leads.create',
      'leads.edit',
      'leads.delete',
      'leads.assign',
      'leads.transfer',
      'leads.bulk_assign',
      'leads.import',
      'leads.export',
      'leads.restore',
      'sales.reports.view',
      'sales.performance.view',
      'sales.targets.view',
      'sales.targets.manage',
      'contacts.view',
      'contacts.create',
      'contacts.edit',
      'contacts.delete',
      'contacts.assign',
      'contacts.export',
      'companies.view',
      'companies.create',
      'companies.edit',
      'companies.delete',
      'companies.assign',
      'companies.export',
      'deals.view',
      'deals.create',
      'deals.edit',
      'deals.delete',
      'deals.assign',
      'deals.approve',
      'deals.export',
      'tasks.view',
      'tasks.create',
      'tasks.edit',
      'tasks.delete',
      'tasks.assign',
      'tasks.export',
      'tasks.manage',
      'activities.view',
      'activities.create',
      'activities.edit',
      'activities.delete',
      'activities.export',
      'products.view',
      'products.create',
      'products.edit',
      'products.delete',
      'products.export',
      'products.floor_price.view',
      'products.pricing.manage',
      'products.discount.approve',
      'products.analytics.view',
      'quotations.view',
      'quotations.create',
      'quotations.edit',
      'quotations.delete',
      'quotations.approve',
      'quotations.export',
      'departments.view',
      'designations.view',
      'branches.view',
      'teams.view',
    ],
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

    // 4. Execute system role ops
    if (bulkOps.length > 0) {
      await this.roleModel.bulkWrite(bulkOps);
    }

    // 5. Seed baseline customizable Sales hierarchy roles only when their catalog exists
    // Uses $setOnInsert so Super Admin runtime edits are never overwritten by seeds.
    const salesOps: AnyBulkWriteOperation<Role>[] = [];
    for (const roleDef of DEFAULT_SALES_ROLES) {
      const keys =
        roleDef.permissionKeys === 'ALL' ? [] : roleDef.permissionKeys;
      const resolvedIds: Types.ObjectId[] = [];
      let allPresent = true;

      for (const key of keys) {
        const permId = permissionMap.get(key);
        if (!permId) {
          allPresent = false;
          break;
        }
        resolvedIds.push(permId);
      }

      if (!allPresent || resolvedIds.length === 0) {
        continue;
      }

      salesOps.push({
        updateOne: {
          filter: { key: roleDef.key },
          update: {
            $setOnInsert: {
              key: roleDef.key,
              name: roleDef.name,
              description: roleDef.description,
              isSystemRole: false,
              isActive: true,
              permissionIds: resolvedIds,
            },
          },
          upsert: true,
        },
      });
    }

    if (salesOps.length > 0) {
      await this.roleModel.bulkWrite(salesOps);
    }

    this.logger.log(
      `Roles seeded successfully. System roles processed: ${SYSTEM_ROLES.length}, Baseline sales roles checked: ${salesOps.length}`,
    );
  }
}
