import { Logger } from '@nestjs/common';
import { Model, Types, AnyBulkWriteOperation } from 'mongoose';
import { Role } from '../../../modules/roles/schemas/role.schema';
import { Permission } from '../../../modules/permissions/schemas/permission.schema';
import { SystemRole } from '../../../modules/roles/constants/role.constant';
import { PermissionKeys } from '../../../modules/permissions/constants/permission.constant';

export interface SystemRoleDefinition {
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

/**
 * Default configurable baseline roles for the 3-level Sales hierarchy.
 * Seeded with `isSystemRole: false` and `$setOnInsert` so Super Admin can
 * dynamically customize them at runtime without being overwritten by seeds.
 */
export const DEFAULT_SALES_ROLES: SystemRoleDefinition[] = [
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
      'sales_orders.view',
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
      'sales_orders.view',
      'sales_orders.edit',
      'sales_orders.export',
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
      'sales_orders.view',
      'sales_orders.edit',
      'sales_orders.export',
      'departments.view',
      'designations.view',
      'branches.view',
      'teams.view',
    ],
  },
  {
    key: SystemRole.BUSINESS_HEAD,
    name: 'Business Head',
    description:
      'Sales Organization leadership overseeing all Sales Heads, Sales Managers, Executives, pipeline, quotations, and targets',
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
      'reports.view',
      'reports.export',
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
      'products.cost.view',
      'products.margin.view',
      'products.floor_price.view',
      'products.pricing.manage',
      'products.discount.approve',
      'products.price.override',
      'products.analytics.view',
      'quotations.view',
      'quotations.create',
      'quotations.edit',
      'quotations.delete',
      'quotations.approve',
      'quotations.export',
      'sales_orders.view',
      'sales_orders.edit',
      'sales_orders.export',
      'employees.view',
      'employees.transfer',
      'departments.view',
      'designations.view',
      'branches.view',
      'teams.view',
    ],
  },
];

export const DEFAULT_RECRUITMENT_ROLES: SystemRoleDefinition[] = [
  {
    key: SystemRole.HR_MANAGER,
    name: 'HR Manager',
    description:
      'Team and client-scoped HR Manager overseeing recruitment tasks, candidates, shortlisting, interviews, internal requests, and team follow-ups',
    permissionKeys: [
      ...DEFAULT_EMPLOYEE_PERMISSION_KEYS,
      PermissionKeys.EMPLOYEES_VIEW,
      'departments.view',
      'designations.view',
      'branches.view',
      'teams.view',
      PermissionKeys.RECRUITMENT_CLIENTS_VIEW,
      PermissionKeys.RECRUITMENT_CLIENTS_CREATE,
      PermissionKeys.RECRUITMENT_CLIENTS_UPDATE,
      PermissionKeys.RECRUITMENT_CLIENTS_MANAGE,
      PermissionKeys.RECRUITMENT_JOBS_VIEW,
      PermissionKeys.RECRUITMENT_JOBS_CREATE,
      PermissionKeys.RECRUITMENT_JOBS_UPDATE,
      PermissionKeys.RECRUITMENT_JOBS_CLOSE,
      PermissionKeys.RECRUITMENT_TASKS_VIEW,
      PermissionKeys.RECRUITMENT_TASKS_CREATE,
      PermissionKeys.RECRUITMENT_TASKS_UPDATE,
      PermissionKeys.RECRUITMENT_TASKS_ASSIGN,
      PermissionKeys.RECRUITMENT_TASKS_REASSIGN,
      PermissionKeys.RECRUITMENT_TASKS_CANCEL,
      PermissionKeys.RECRUITMENT_TASKS_MONITOR,
      PermissionKeys.RECRUITMENT_CANDIDATES_VIEW,
      PermissionKeys.RECRUITMENT_CANDIDATES_CREATE,
      PermissionKeys.RECRUITMENT_CANDIDATES_UPDATE,
      PermissionKeys.RECRUITMENT_CANDIDATES_IMPORT,
      PermissionKeys.RECRUITMENT_CANDIDATES_EXPORT,
      PermissionKeys.RECRUITMENT_ASSIGNMENTS_VIEW,
      PermissionKeys.RECRUITMENT_ASSIGNMENTS_CREATE,
      PermissionKeys.RECRUITMENT_ASSIGNMENTS_BULK,
      PermissionKeys.RECRUITMENT_ASSIGNMENTS_REASSIGN,
      PermissionKeys.RECRUITMENT_CALLING_VIEW,
      PermissionKeys.RECRUITMENT_SCREENING_VIEW,
      PermissionKeys.RECRUITMENT_SCREENING_REVIEW,
      PermissionKeys.RECRUITMENT_RESUME_VIEW,
      PermissionKeys.RECRUITMENT_RESUME_UPLOAD,
      PermissionKeys.RECRUITMENT_RESUME_DOWNLOAD,
      PermissionKeys.RECRUITMENT_INTERVIEWS_VIEW,
      PermissionKeys.RECRUITMENT_INTERVIEWS_CREATE,
      PermissionKeys.RECRUITMENT_INTERVIEWS_UPDATE,
      PermissionKeys.RECRUITMENT_INTERVIEWS_FEEDBACK,
      PermissionKeys.RECRUITMENT_FOLLOWUPS_VIEW,
      PermissionKeys.RECRUITMENT_FOLLOWUPS_CREATE,
      PermissionKeys.RECRUITMENT_FOLLOWUPS_UPDATE,
      PermissionKeys.RECRUITMENT_FOLLOWUPS_ASSIGN,
      PermissionKeys.RECRUITMENT_FOLLOWUPS_REASSIGN,
      PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_VIEW,
      PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_RESPOND,
      PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_REASSIGN,
      PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_CLOSE,
      PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_REOPEN,
      PermissionKeys.RECRUITMENT_REPORTS_VIEW,
      PermissionKeys.RECRUITMENT_AUDIT_VIEW,
    ],
  },
  {
    key: SystemRole.HR_EXECUTIVE,
    name: 'HR Executive',
    description:
      'Assigned recruitment executive handling independent sourcing, phone calling, screening, resume uploads, shortlist recommendations, and two-way follow-ups',
    permissionKeys: [
      ...DEFAULT_EMPLOYEE_PERMISSION_KEYS,
      PermissionKeys.RECRUITMENT_CLIENTS_VIEW,
      PermissionKeys.RECRUITMENT_JOBS_VIEW,
      PermissionKeys.RECRUITMENT_TASKS_VIEW,
      PermissionKeys.RECRUITMENT_TASKS_UPDATE,
      PermissionKeys.RECRUITMENT_CANDIDATES_VIEW,
      PermissionKeys.RECRUITMENT_CANDIDATES_CREATE,
      PermissionKeys.RECRUITMENT_CANDIDATES_UPDATE,
      PermissionKeys.RECRUITMENT_ASSIGNMENTS_VIEW,
      PermissionKeys.RECRUITMENT_CALLING_VIEW,
      PermissionKeys.RECRUITMENT_CALLING_SUBMIT,
      PermissionKeys.RECRUITMENT_SCREENING_VIEW,
      PermissionKeys.RECRUITMENT_SCREENING_CREATE,
      PermissionKeys.RECRUITMENT_SCREENING_UPDATE,
      PermissionKeys.RECRUITMENT_RESUME_VIEW,
      PermissionKeys.RECRUITMENT_RESUME_UPLOAD,
      PermissionKeys.RECRUITMENT_RESUME_DOWNLOAD,
      PermissionKeys.RECRUITMENT_INTERVIEWS_VIEW,
      PermissionKeys.RECRUITMENT_INTERVIEWS_CREATE,
      PermissionKeys.RECRUITMENT_INTERVIEWS_UPDATE,
      PermissionKeys.RECRUITMENT_FOLLOWUPS_VIEW,
      PermissionKeys.RECRUITMENT_FOLLOWUPS_CREATE,
      PermissionKeys.RECRUITMENT_FOLLOWUPS_UPDATE,
      PermissionKeys.RECRUITMENT_FOLLOWUPS_COMPLETE,
      PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_VIEW,
      PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_CREATE,
      PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_REOPEN,
      PermissionKeys.RECRUITMENT_AUDIT_VIEW,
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
    for (const roleDef of [
      ...DEFAULT_SALES_ROLES,
      ...DEFAULT_RECRUITMENT_ROLES,
    ]) {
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

    // 5. Provision default active Employee role when none is configured yet
    await this.ensureDefaultEmployeeRole(permissionMap);

    this.logger.log(
      `Roles seeded successfully. System roles processed: ${SYSTEM_ROLES.length}, Baseline sales roles checked: ${salesOps.length}`,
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
