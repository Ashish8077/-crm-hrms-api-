import { Logger } from '@nestjs/common';
import { Model } from 'mongoose';
import { Permission } from '../../../modules/permissions/schemas/permission.schema';
import {
  PERMISSION_DESCRIPTIONS,
  PermissionAction,
  PermissionModule,
} from '../../../modules/permissions/constants/permission.constant';

const {
  VIEW,
  CREATE,
  EDIT,
  DELETE,
  EXPORT,
  APPROVE,
  ASSIGN,
  REJECT,
  APPLY,
  ALLOCATE,
  ADJUST,
  CARRY_FORWARD,
  CLAIM,
  REVIEW,
  CANCEL_OWN,
  VIEW_OWN,
  VIEW_TEAM,
  VIEW_ORGANIZATION,
  VIEW_PENDING_APPROVALS,
  VIEW_OWN_TRANSACTIONS,
  VIEW_TEAM_TRANSACTIONS,
  TRANSFER,
  BULK_ASSIGN,
  RESTORE,
  /** Import records from an external source */
  IMPORT,
  MANAGE,
  OVERRIDE,
  RESOLVE_ALL,
  MANAGER_APPROVE,
  HR_APPROVE,
  REIMBURSE,
  UPDATE,
  REASSIGN,
  CANCEL,
  MONITOR,
  CLOSE,
  BULK,
  SUBMIT,
  UPLOAD,
  DOWNLOAD,
  FEEDBACK,
  COMPLETE,
  RESPOND,
  REOPEN,
} = PermissionAction;
const M = PermissionModule;

/**
 * Full module/action-based permission catalog based on the requirement
 * document's modules and supported actions.
 *
 * Each module only gets the actions that are semantically meaningful for it.
 */
export const PERMISSION_CATALOG: Record<PermissionModule, PermissionAction[]> =
  {
    // ── Core ──────────────────────────────────────────────────────────
    [M.USERS]: [VIEW, CREATE, EDIT, DELETE, EXPORT, ASSIGN],
    [M.ROLES]: [VIEW, CREATE, EDIT, DELETE],
    [M.PERMISSIONS]: [VIEW],

    // ── Organization ─────────────────────────────────────────────────
    [M.DEPARTMENTS]: [VIEW, CREATE, EDIT, DELETE],
    [M.TEAMS]: [VIEW, CREATE, EDIT, DELETE],
    [M.DESIGNATIONS]: [VIEW, CREATE, EDIT, DELETE],
    [M.BRANCHES]: [VIEW, CREATE, EDIT, DELETE],
    [M.WORK_SCHEDULES]: [VIEW, CREATE, EDIT, DELETE],

    // ── CRM ──────────────────────────────────────────────────────────
    [M.LEADS]: [
      VIEW,
      CREATE,
      EDIT,
      DELETE,
      EXPORT,
      ASSIGN,
      TRANSFER,
      BULK_ASSIGN,
      IMPORT,
      RESTORE,
    ],
    [M.SALES_REPORTS]: [VIEW],
    [M.SALES_PERFORMANCE]: [VIEW],
    [M.SALES_TARGETS]: [VIEW, MANAGE],
    [M.CONTACTS]: [VIEW, CREATE, EDIT, DELETE, EXPORT, ASSIGN],
    [M.COMPANIES]: [VIEW, CREATE, EDIT, DELETE, EXPORT, ASSIGN],
    [M.DEALS]: [VIEW, CREATE, EDIT, DELETE, EXPORT, APPROVE, ASSIGN],
    [M.TASKS]: [VIEW, CREATE, EDIT, DELETE, ASSIGN, EXPORT, MANAGE],
    [M.ACTIVITIES]: [VIEW, CREATE, EDIT, DELETE, EXPORT],
    [M.PRODUCTS]: [VIEW, CREATE, EDIT, DELETE, EXPORT],
    [M.PRODUCTS_COST]: [VIEW],
    [M.PRODUCTS_MARGIN]: [VIEW],
    [M.PRODUCTS_FLOOR_PRICE]: [VIEW],
    [M.PRODUCTS_PRICING]: [MANAGE],
    [M.PRODUCTS_DISCOUNT]: [APPROVE],
    [M.PRODUCTS_PRICE]: [OVERRIDE],
    [M.PRODUCTS_ANALYTICS]: [VIEW],
    [M.QUOTATIONS]: [VIEW, CREATE, EDIT, DELETE, EXPORT, APPROVE],
    [M.SALES_ORDERS]: [VIEW, EDIT, EXPORT],

    // ── HR ───────────────────────────────────────────────────────────
    [M.EMPLOYEES]: [VIEW, CREATE, EDIT, DELETE, EXPORT, ASSIGN, TRANSFER],
    [M.ATTENDANCE]: [VIEW, CREATE, EDIT, DELETE, APPROVE, EXPORT, RESOLVE_ALL],
    [M.LEAVES]: [VIEW, CREATE, EDIT, DELETE, APPROVE, EXPORT],
    [M.LEAVE_TYPES]: [VIEW, CREATE, EDIT, DELETE],
    [M.HOLIDAYS]: [VIEW, CREATE, EDIT, DELETE],
    [M.LEAVE_BALANCES]: [
      VIEW_OWN,
      VIEW_TEAM,
      ALLOCATE,
      ADJUST,
      CARRY_FORWARD,
      VIEW_OWN_TRANSACTIONS,
      VIEW_TEAM_TRANSACTIONS,
    ],
    [M.LEAVE_REQUESTS]: [
      APPLY,
      VIEW_OWN,
      VIEW_PENDING_APPROVALS,
      VIEW_TEAM,
      VIEW,
      APPROVE,
      REJECT,
      CANCEL_OWN,
      EDIT,
    ],
    [M.LEAVE_CALENDAR]: [VIEW_OWN, VIEW_TEAM, VIEW_ORGANIZATION],
    [M.COMP_OFF]: [CLAIM, VIEW_OWN, VIEW_TEAM, VIEW, REVIEW],
    [M.COMP_OFF_CONFIG]: [VIEW, EDIT],
    [M.PERFORMANCE]: [VIEW, CREATE, EDIT, APPROVE, EXPORT],
    [M.EXPENSES]: [
      VIEW,
      VIEW_OWN,
      CREATE,
      EDIT,
      DELETE,
      MANAGER_APPROVE,
      HR_APPROVE,
      REIMBURSE,
    ],
    [M.TRAVEL]: [VIEW, CREATE, EDIT, DELETE, APPROVE, EXPORT],

    // ── Payroll / Tax ────────────────────────────────────────────────
    [M.SALARY]: [VIEW, CREATE, EDIT, EXPORT],
    [M.SALARY_COMPONENTS]: [VIEW, CREATE, EDIT, DELETE],
    [M.SALARY_STRUCTURES]: [VIEW, CREATE, EDIT, DELETE],
    [M.EMPLOYEE_SALARIES]: [VIEW, ASSIGN],
    [M.PAYROLL]: [VIEW, CREATE, EDIT, APPROVE, EXPORT],
    [M.PAYROLL_SETTINGS]: [VIEW, EDIT],
    [M.PAYROLL_CALCULATIONS]: [VIEW, CREATE],
    [M.PAYSLIPS]: [VIEW, VIEW_OWN, CREATE, EXPORT],
    [M.PAYROLL_HISTORY]: [VIEW, VIEW_OWN],
    [M.PAYROLL_REPORTS]: [VIEW, EXPORT],
    [M.TAX]: [VIEW, CREATE, EDIT, APPROVE, EXPORT],

    // ── Recruitment / HR Operations ──────────────────────────────────
    [M.RECRUITMENT]: [VIEW, CREATE, EDIT, DELETE, EXPORT, ASSIGN],
    [M.RECRUITMENT_TASKS]: [
      VIEW,
      CREATE,
      UPDATE,
      ASSIGN,
      REASSIGN,
      CANCEL,
      MONITOR,
    ],
    [M.RECRUITMENT_CLIENTS]: [VIEW, CREATE, UPDATE, MANAGE],
    [M.RECRUITMENT_JOBS]: [VIEW, CREATE, UPDATE, CLOSE],
    [M.RECRUITMENT_CANDIDATES]: [VIEW, CREATE, UPDATE, IMPORT, EXPORT],
    [M.RECRUITMENT_ASSIGNMENTS]: [VIEW, CREATE, BULK, REASSIGN],
    [M.RECRUITMENT_CALLING]: [VIEW, SUBMIT],
    [M.RECRUITMENT_SCREENING]: [VIEW, CREATE, UPDATE, REVIEW],
    [M.RECRUITMENT_RESUME]: [VIEW, UPLOAD, DOWNLOAD],
    [M.RECRUITMENT_INTERVIEWS]: [VIEW, CREATE, UPDATE, FEEDBACK],
    [M.RECRUITMENT_FOLLOWUPS]: [
      VIEW,
      CREATE,
      UPDATE,
      ASSIGN,
      COMPLETE,
      REASSIGN,
    ],
    [M.RECRUITMENT_INTERNAL_FOLLOWUPS]: [
      VIEW,
      CREATE,
      RESPOND,
      REASSIGN,
      CLOSE,
      REOPEN,
    ],
    [M.RECRUITMENT_REPORTS]: [VIEW],
    [M.RECRUITMENT_AUDIT]: [VIEW],
    [M.RECRUITMENT_SETTINGS]: [MANAGE],
    [M.ONBOARDING]: [VIEW, CREATE, EDIT, APPROVE, ASSIGN],
    [M.OFFBOARDING]: [VIEW, CREATE, EDIT, APPROVE, ASSIGN],
    [M.ASSETS]: [VIEW, CREATE, EDIT, DELETE, ASSIGN, EXPORT],
    [M.HELPDESK]: [VIEW, CREATE, EDIT, DELETE, ASSIGN, APPROVE],
    [M.TRAINING]: [VIEW, CREATE, EDIT, DELETE, ASSIGN, EXPORT],

    // ── Shared Core ──────────────────────────────────────────────────
    [M.NOTIFICATIONS]: [VIEW, CREATE],
    [M.INBOX]: [VIEW, CREATE, EDIT],
    [M.FILES]: [VIEW, CREATE, DELETE],
    [M.AUDIT_LOGS]: [VIEW, EXPORT],
    [M.REPORTS]: [VIEW, EXPORT],
  };

export const GRANULAR_LEAVE_PERMISSIONS: Array<{
  module: string;
  action: string;
  key: string;
}> = [
  M.LEAVE_TYPES,
  M.HOLIDAYS,
  M.LEAVE_BALANCES,
  M.LEAVE_REQUESTS,
  M.LEAVE_CALENDAR,
  M.COMP_OFF,
  M.COMP_OFF_CONFIG,
].flatMap((mod) =>
  PERMISSION_CATALOG[mod].map((action) => ({
    module: mod,
    action,
    key: `${mod}.${action}`,
  })),
);

export class PermissionSeed {
  private readonly logger = new Logger(PermissionSeed.name);

  constructor(private readonly permissionModel: Model<Permission>) {}

  async run(): Promise<void> {
    this.logger.log('Seeding permissions...');

    const permissions = this.buildPermissionCatalog();

    for (const p of permissions) {
      await this.permissionModel.updateOne(
        { key: p.key },
        { $setOnInsert: p },
        { upsert: true },
      );
    }

    this.logger.log(
      `Permissions seeded successfully. Total: ${permissions.length}`,
    );
  }

  private buildPermissionCatalog(): Partial<Permission>[] {
    const permissions: Partial<Permission>[] = [];

    for (const [module, actions] of Object.entries(PERMISSION_CATALOG)) {
      for (const action of actions) {
        const key = `${module}.${action}`;
        const description = PERMISSION_DESCRIPTIONS[key];
        permissions.push({
          module,
          action,
          key,
          ...(description ? { description } : {}),
          isActive: true,
        });
      }
    }

    return permissions;
  }
}
