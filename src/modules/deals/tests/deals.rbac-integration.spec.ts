/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-unnecessary-type-assertion */
import { HttpStatus, Logger } from '@nestjs/common';
import { ClientSession, Connection, Types } from 'mongoose';
import type { Response } from 'express';
import { DealsService } from '../deals.service';
import { DealRepository, DealLean } from '../repositories/deal.repository';
import { CompanyRepository } from '../../companies/repositories/company.repository';
import { ContactRepository } from '../../contacts/repositories/contact.repository';
import { UserRepository } from '../../users/repositories/user.repository';
import { RoleRepository } from '../../roles/repositories/role.repository';
import { CrmActivityRepository } from '../../../common/repositories/crm-activity.repository';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { RedisService } from '../../../common/redis/redis.service';
import { DataScopeService } from '../../dashboard/services/data-scope.service';
import { AuthorizationService } from '../../authorization/authorization.service';
import { DashboardCacheService } from '../../dashboard/services/dashboard-cache.service';
import { SalesDashboardAnalyticsService } from '../../dashboard/services/sales-dashboard-analytics.service';
import { LeadsService } from '../../leads/leads.service';
import { LeadStatus } from '../../leads/constants/lead-status.constant';
import { EmploymentStatus } from '../../employees/constants/employee.constant';
import { UserStatus } from '../../users/constants/user-status.constant';
import { SystemRole } from '../../roles/constants/role.constant';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { DealStage } from '../constants/deal-stage.constant';
import { DealStatus } from '../constants/deal-status.constant';
import {
  DealApprovalStatus,
  DealPriority,
  DealSource,
  ForecastCategory,
} from '../constants/deal.constant';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { ErrorCode } from '../../../common/errors/error-codes';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { DealApprovalDecision } from '../dto/approve-deal.dto';
import { QuotationStatus } from '../../quotations/constants/quotation-status.constant';
import { QuotationsService } from '../../quotations/services/quotations.service';
import { ActivityType } from '../../../common/schemas/crm-activity.schema';
import { ActivitiesService } from '../../activities/activities.service';
import { TasksService } from '../../tasks/tasks.service';
import { TaskStatus } from '../../tasks/constants/task-status.constant';
import { ClientMetadata } from '../../../common/types/client-metadata.type';

interface MockSessionShape {
  withTransaction: jest.Mock<
    Promise<unknown>,
    [(s: ClientSession) => Promise<unknown>]
  >;
  endSession: jest.Mock<Promise<void>, []>;
}

const createMockSession = (): MockSessionShape => {
  const mockSession: MockSessionShape = {
    withTransaction: jest.fn(
      async (cb: (s: ClientSession) => Promise<unknown>) =>
        cb(mockSession as unknown as ClientSession),
    ),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
  return mockSession;
};

describe('CRM Deals 5.7 — RBAC, DataScope, Approval, Lead Conversion, Quotation Closure & Sales Dashboard Integration', () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  // ── Shared Actors & Hierarchy Fixtures ────────────────────────────────────
  const superAdminId = new Types.ObjectId();
  const businessHeadId = new Types.ObjectId();
  const salesHeadId = new Types.ObjectId();
  const managerAId = new Types.ObjectId();
  const managerBId = new Types.ObjectId();
  const execA1Id = new Types.ObjectId(); // reports to Manager A
  const execB1Id = new Types.ObjectId(); // reports to Manager B
  const hrManagerId = new Types.ObjectId();
  const employeeId = new Types.ObjectId();

  const superAdminRoleId = new Types.ObjectId();
  const businessHeadRoleId = new Types.ObjectId();
  const salesHeadRoleId = new Types.ObjectId();
  const salesManagerRoleId = new Types.ObjectId();
  const salesExecRoleId = new Types.ObjectId();
  const hrManagerRoleId = new Types.ObjectId();
  const employeeRoleId = new Types.ObjectId();

  const salesDeptId = new Types.ObjectId();

  const businessHeadEmpId = new Types.ObjectId();
  const salesHeadEmpId = new Types.ObjectId();
  const managerAEmpId = new Types.ObjectId();
  const managerBEmpId = new Types.ObjectId();
  const execA1EmpId = new Types.ObjectId();
  const execB1EmpId = new Types.ObjectId();

  const makeCaller = (
    userId: Types.ObjectId,
    roleIds: Types.ObjectId[],
  ): AuthenticatedUser => ({
    userId,
    roleIds,
    sessionId: new Types.ObjectId(),
  });

  const superAdminCaller = makeCaller(superAdminId, [superAdminRoleId]);
  const businessHeadCaller = makeCaller(businessHeadId, [businessHeadRoleId]);
  const salesHeadCaller = makeCaller(salesHeadId, [salesHeadRoleId]);
  const managerACaller = makeCaller(managerAId, [salesManagerRoleId]);
  const execA1Caller = makeCaller(execA1Id, [salesExecRoleId]);
  const hrManagerCaller = makeCaller(hrManagerId, [hrManagerRoleId]);
  const employeeCaller = makeCaller(employeeId, [employeeRoleId]);

  const meta: ClientMetadata = {
    ipAddress: '127.0.0.1',
    userAgent: 'jest-rbac-integration',
  };

  const roleRecords = [
    { _id: superAdminRoleId, key: SystemRole.SUPER_ADMIN, isActive: true },
    { _id: businessHeadRoleId, key: SystemRole.BUSINESS_HEAD, isActive: true },
    { _id: salesHeadRoleId, key: SystemRole.SALES_HEAD, isActive: true },
    { _id: salesManagerRoleId, key: SystemRole.SALES_MANAGER, isActive: true },
    { _id: salesExecRoleId, key: SystemRole.SALES_EXECUTIVE, isActive: true },
    { _id: hrManagerRoleId, key: SystemRole.HR_MANAGER, isActive: true },
    { _id: employeeRoleId, key: SystemRole.EMPLOYEE, isActive: true },
  ];

  const userRecords = [
    {
      _id: superAdminId,
      email: 'superadmin@test.com',
      roleIds: [superAdminRoleId],
      status: UserStatus.ACTIVE,
      deletedAt: null,
    },
    {
      _id: businessHeadId,
      email: 'bh@test.com',
      roleIds: [businessHeadRoleId],
      status: UserStatus.ACTIVE,
      deletedAt: null,
    },
    {
      _id: salesHeadId,
      email: 'head@test.com',
      roleIds: [salesHeadRoleId],
      status: UserStatus.ACTIVE,
      deletedAt: null,
    },
    {
      _id: managerAId,
      email: 'mgr.a@test.com',
      roleIds: [salesManagerRoleId],
      status: UserStatus.ACTIVE,
      deletedAt: null,
    },
    {
      _id: managerBId,
      email: 'mgr.b@test.com',
      roleIds: [salesManagerRoleId],
      status: UserStatus.ACTIVE,
      deletedAt: null,
    },
    {
      _id: execA1Id,
      email: 'exec.a1@test.com',
      roleIds: [salesExecRoleId],
      status: UserStatus.ACTIVE,
      deletedAt: null,
    },
    {
      _id: execB1Id,
      email: 'exec.b1@test.com',
      roleIds: [salesExecRoleId],
      status: UserStatus.ACTIVE,
      deletedAt: null,
    },
    {
      _id: hrManagerId,
      email: 'hr@test.com',
      roleIds: [hrManagerRoleId],
      status: UserStatus.ACTIVE,
      deletedAt: null,
    },
    {
      _id: employeeId,
      email: 'emp@test.com',
      roleIds: [employeeRoleId],
      status: UserStatus.ACTIVE,
      deletedAt: null,
    },
  ];

  const employeeRecords = [
    {
      _id: businessHeadEmpId,
      userId: businessHeadId,
      firstName: 'Vikram',
      lastName: 'BusinessHead',
      workEmail: 'bh@test.com',
      departmentId: salesDeptId,
      reportingManagerId: null,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    },
    {
      _id: salesHeadEmpId,
      userId: salesHeadId,
      firstName: 'Rahul',
      lastName: 'Head',
      workEmail: 'head@test.com',
      departmentId: salesDeptId,
      reportingManagerId: businessHeadEmpId,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    },
    {
      _id: managerAEmpId,
      userId: managerAId,
      firstName: 'Amit',
      lastName: 'ManagerA',
      workEmail: 'mgr.a@test.com',
      departmentId: salesDeptId,
      reportingManagerId: salesHeadEmpId,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    },
    {
      _id: managerBEmpId,
      userId: managerBId,
      firstName: 'Mohit',
      lastName: 'ManagerB',
      workEmail: 'mgr.b@test.com',
      departmentId: salesDeptId,
      reportingManagerId: salesHeadEmpId,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    },
    {
      _id: execA1EmpId,
      userId: execA1Id,
      firstName: 'Ravi',
      lastName: 'ExecA1',
      workEmail: 'exec.a1@test.com',
      departmentId: salesDeptId,
      reportingManagerId: managerAEmpId,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    },
    {
      _id: execB1EmpId,
      userId: execB1Id,
      firstName: 'Ankit',
      lastName: 'ExecB1',
      workEmail: 'exec.b1@test.com',
      departmentId: salesDeptId,
      reportingManagerId: managerBEmpId,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    },
  ];

  const createRealDataScopeService = (): DataScopeService => {
    const roleModel = {
      find: jest.fn(
        (filter?: { _id?: { $in?: Types.ObjectId[] }; key?: unknown }) => {
          let rows = roleRecords;
          if (filter?._id?.$in) {
            const idSet = new Set(filter._id.$in.map((id) => id.toString()));
            rows = rows.filter((r) => idSet.has(r._id.toString()));
          }
          if (
            filter?.key &&
            typeof filter.key === 'object' &&
            '$in' in filter.key
          ) {
            const keys = (filter.key as { $in: string[] }).$in;
            rows = rows.filter((r) => keys.includes(r.key));
          }
          return {
            select: () => ({
              lean: () => ({ exec: jest.fn().mockResolvedValue(rows) }),
            }),
            lean: () => ({ exec: jest.fn().mockResolvedValue(rows) }),
          };
        },
      ),
    };

    const userModel = {
      find: jest.fn(
        (filter?: {
          _id?: { $in?: Types.ObjectId[] };
          roleIds?: { $in?: Types.ObjectId[] };
        }) => {
          let rows = userRecords;
          if (filter?._id?.$in) {
            const idSet = new Set(filter._id.$in.map((id) => id.toString()));
            rows = rows.filter((u) => idSet.has(u._id.toString()));
          }
          if (filter?.roleIds?.$in) {
            const roleSet = new Set(
              filter.roleIds.$in.map((id) => id.toString()),
            );
            rows = rows.filter((u) =>
              u.roleIds.some((rid) => roleSet.has(rid.toString())),
            );
          }
          return {
            select: () => ({
              lean: () => ({ exec: jest.fn().mockResolvedValue(rows) }),
            }),
          };
        },
      ),
    };

    const employeeModel = {
      findOne: jest.fn((filter?: { userId?: Types.ObjectId }) => {
        const match =
          employeeRecords.find(
            (e) => filter?.userId && e.userId.equals(filter.userId),
          ) ?? null;
        return {
          select: () => ({
            lean: () => ({ exec: jest.fn().mockResolvedValue(match) }),
          }),
          lean: () => ({ exec: jest.fn().mockResolvedValue(match) }),
        };
      }),
      find: jest.fn((filter?: Record<string, unknown>) => {
        const matchesValue = (actual: unknown, expected: unknown): boolean => {
          if (expected && typeof expected === 'object' && '$in' in expected) {
            const list = (expected as { $in: unknown[] }).$in;
            return list.some((item) => matchesValue(actual, item));
          }
          if (expected && typeof expected === 'object' && '$ne' in expected) {
            return !matchesValue(actual, (expected as { $ne: unknown }).$ne);
          }
          if (
            actual instanceof Types.ObjectId &&
            expected instanceof Types.ObjectId
          ) {
            return actual.equals(expected);
          }
          return actual === expected;
        };
        const rows = !filter
          ? employeeRecords
          : employeeRecords.filter((rec) =>
              Object.entries(filter).every(([k, v]) =>
                matchesValue((rec as unknown as Record<string, unknown>)[k], v),
              ),
            );
        return {
          select: () => ({
            lean: () => ({ exec: jest.fn().mockResolvedValue(rows) }),
          }),
          lean: () => ({ exec: jest.fn().mockResolvedValue(rows) }),
        };
      }),
    };

    return new DataScopeService(
      roleModel as never,
      userModel as never,
      employeeModel as never,
    );
  };

  const rolePermissionsMap: Record<string, string[]> = {
    [SystemRole.SUPER_ADMIN]: Object.values(PermissionKeys),
    [SystemRole.BUSINESS_HEAD]: Object.values(PermissionKeys).filter(
      (k) =>
        k.startsWith('deals.') ||
        k.startsWith('leads.') ||
        k.startsWith('contacts.') ||
        k.startsWith('companies.') ||
        k.startsWith('quotations.') ||
        k.startsWith('sales_orders.') ||
        k.startsWith('sales.') ||
        k.startsWith('reports.'),
    ),
    [SystemRole.SALES_HEAD]: [
      PermissionKeys.DEALS_VIEW,
      PermissionKeys.DEALS_CREATE,
      PermissionKeys.DEALS_EDIT,
      PermissionKeys.DEALS_DELETE,
      PermissionKeys.DEALS_ASSIGN,
      PermissionKeys.DEALS_APPROVE,
      PermissionKeys.DEALS_EXPORT,
      PermissionKeys.SALES_REPORTS_VIEW,
      PermissionKeys.SALES_TARGETS_MANAGE,
    ],
    [SystemRole.SALES_MANAGER]: [
      PermissionKeys.DEALS_VIEW,
      PermissionKeys.DEALS_CREATE,
      PermissionKeys.DEALS_EDIT,
      PermissionKeys.DEALS_ASSIGN,
      PermissionKeys.DEALS_APPROVE,
      PermissionKeys.DEALS_EXPORT,
      PermissionKeys.SALES_REPORTS_VIEW,
      PermissionKeys.LEADS_EDIT,
      PermissionKeys.COMPANIES_CREATE,
      PermissionKeys.CONTACTS_CREATE,
    ],
    [SystemRole.SALES_EXECUTIVE]: [
      PermissionKeys.DEALS_VIEW,
      PermissionKeys.DEALS_CREATE,
      PermissionKeys.DEALS_EDIT,
      PermissionKeys.LEADS_EDIT,
      PermissionKeys.COMPANIES_CREATE,
      PermissionKeys.CONTACTS_CREATE,
    ],
    [SystemRole.HR_MANAGER]: [PermissionKeys.REPORTS_VIEW],
    [SystemRole.EMPLOYEE]: [],
  };

  const createAuthorizationMock = (): AuthorizationService =>
    ({
      hasPermission: jest.fn(
        async (roleIds: Types.ObjectId[], perm: string) => {
          const matchingRoleKeys = roleRecords
            .filter((r) => roleIds.some((id) => id.equals(r._id)))
            .map((r) => r.key);
          return matchingRoleKeys.some((k) =>
            (rolePermissionsMap[k] || []).includes(perm),
          );
        },
      ),
      isSuperAdmin: jest.fn(async (roleIds: Types.ObjectId[]) =>
        roleIds.some((id) => id.equals(superAdminRoleId)),
      ),
    }) as unknown as AuthorizationService;

  const buildDealDoc = (overrides: Partial<DealLean> = {}): DealLean => ({
    _id: new Types.ObjectId(),
    title: 'Enterprise SaaS Deal',
    description: null,
    pipeline: 'STANDARD',
    stage: DealStage.QUALIFIED,
    status: DealStatus.OPEN,
    amount: 50000,
    currency: 'USD',
    probability: 25,
    expectedCloseDate: new Date(Date.now() + 86400000 * 10),
    actualCloseDate: null,
    companyId: null,
    contactId: null,
    ownerId: execA1Id,
    leadId: null,
    products: [],
    notes: [],
    closureHistory: [],
    lostReason: null,
    lostCompetitor: null,
    tags: [],
    priority: DealPriority.MEDIUM,
    nextStep: 'Schedule architecture review',
    forecastCategory: ForecastCategory.PIPELINE,
    lastActivityAt: new Date(),
    lastStageChangedAt: new Date(),
    source: DealSource.OUTBOUND,
    lossReasonCategory: null,
    competitor: null,
    approvalStatus: DealApprovalStatus.NOT_REQUIRED,
    approvedBy: null,
    approvedAt: null,
    approvalNote: null,
    closingQuotationId: null,
    strategicAccount: false,
    riskLevel: null,
    riskReasons: [],
    salesCycleDays: null,
    stageHistory: [],
    documents: [],
    deletedAt: null,
    createdBy: execA1Id,
    updatedBy: execA1Id,
    deletedBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

  // ── 1. DataScope Hierarchy Matrix ─────────────────────────────────────────
  describe('1. Real DataScope Hierarchy Enforcement across Deals', () => {
    let dealsService: DealsService;
    let dealRepository: jest.Mocked<DealRepository>;
    let auditLogsService: jest.Mocked<AuditLogsService>;
    let dashboardCacheService: { bumpDealsEpoch: jest.Mock };
    let dataScopeService: DataScopeService;

    const dealOwnedByExecA1 = buildDealDoc({
      ownerId: execA1Id,
      title: 'Exec A1 Deal',
    });
    const dealOwnedByExecB1 = buildDealDoc({
      ownerId: execB1Id,
      title: 'Exec B1 Deal',
    });
    const dealOwnedByManagerA = buildDealDoc({
      ownerId: managerAId,
      amount: 150000,
      approvalStatus: DealApprovalStatus.PENDING_APPROVAL,
      title: 'Manager A High-Value Deal',
    });

    beforeEach(() => {
      dataScopeService = createRealDataScopeService();
      dashboardCacheService = {
        bumpDealsEpoch: jest.fn().mockResolvedValue(undefined),
      };

      const mockSession = createMockSession();
      const connection = {
        startSession: jest.fn().mockResolvedValue(mockSession),
      } as unknown as Connection;

      dealRepository = {
        create: jest.fn(),
        findById: jest.fn(async (id: Types.ObjectId) => {
          if (id.equals(dealOwnedByExecA1._id)) return dealOwnedByExecA1;
          if (id.equals(dealOwnedByExecB1._id)) return dealOwnedByExecB1;
          if (id.equals(dealOwnedByManagerA._id)) return dealOwnedByManagerA;
          return null;
        }),
        findByIdPopulated: jest.fn(async (id: Types.ObjectId) => {
          if (id.equals(dealOwnedByExecA1._id)) return dealOwnedByExecA1;
          if (id.equals(dealOwnedByExecB1._id)) return dealOwnedByExecB1;
          if (id.equals(dealOwnedByManagerA._id)) return dealOwnedByManagerA;
          return null;
        }),
        findList: jest.fn().mockResolvedValue({
          data: [],
          meta: {
            total: 0,
            page: 1,
            limit: 20,
            totalPages: 0,
            hasNextPage: false,
            hasPreviousPage: false,
          },
        }),
        findForExport: jest.fn().mockResolvedValue([dealOwnedByExecA1]),
        getPipelineKanban: jest.fn().mockResolvedValue([]),
        getForecast: jest.fn().mockResolvedValue({
          currency: 'USD',
          totalPipeline: 0,
          weightedPipeline: 0,
          count: 0,
          byStage: [],
        }),
        updateById: jest.fn(async (_id, data: Record<string, unknown>) => ({
          ...dealOwnedByExecA1,
          ...data,
        })),
        updateApproval: jest.fn(
          async (
            id,
            approvalPatch: {
              approvalStatus: DealApprovalStatus;
              approvedBy: Types.ObjectId;
              approvedAt: Date;
              approvalNote?: string | null;
            },
          ) => {
            const target = id.equals(dealOwnedByManagerA._id)
              ? dealOwnedByManagerA
              : dealOwnedByExecA1;
            const updated = {
              ...target,
              approvalStatus: approvalPatch.approvalStatus,
              approvedBy: approvalPatch.approvedBy,
              approvedAt: approvalPatch.approvedAt,
              approvalNote: approvalPatch.approvalNote ?? null,
            };
            dealRepository.findByIdPopulated.mockResolvedValueOnce(updated);
            return updated;
          },
        ),
        updateOwner: jest.fn(
          async (id: Types.ObjectId, newOwnerId: Types.ObjectId) => {
            const target = id.equals(dealOwnedByExecB1._id)
              ? dealOwnedByExecB1
              : id.equals(dealOwnedByManagerA._id)
                ? dealOwnedByManagerA
                : dealOwnedByExecA1;
            const updated = {
              ...target,
              ownerId: newOwnerId,
            };
            dealRepository.findByIdPopulated.mockResolvedValueOnce(updated);
            return updated;
          },
        ),
        softDelete: jest.fn().mockResolvedValue(dealOwnedByExecA1),
      } as unknown as jest.Mocked<DealRepository>;

      auditLogsService = {
        createAuditLog: jest.fn().mockResolvedValue(undefined),
        findByTarget: jest.fn().mockResolvedValue([]),
      } as unknown as jest.Mocked<AuditLogsService>;

      dealsService = new DealsService(
        dealRepository,
        { findById: jest.fn() } as unknown as CompanyRepository,
        { findById: jest.fn() } as unknown as ContactRepository,
        {
          findById: jest
            .fn()
            .mockResolvedValue({ _id: execA1Id, status: UserStatus.ACTIVE }),
        } as unknown as UserRepository,
        {
          findActiveByIds: jest
            .fn()
            .mockImplementation((ids: Types.ObjectId[]) =>
              Promise.resolve(
                roleRecords.filter((r) => ids.some((id) => id.equals(r._id))),
              ),
            ),
        } as unknown as RoleRepository,
        auditLogsService,
        {
          del: jest.fn().mockResolvedValue(1),
          get: jest.fn().mockResolvedValue(null),
          set: jest.fn().mockResolvedValue('OK'),
        } as unknown as RedisService,
        {
          findByEntity: jest.fn().mockResolvedValue([]),
        } as unknown as CrmActivityRepository,
        connection,
        dataScopeService,
        createAuthorizationMock(),
        dashboardCacheService as unknown as DashboardCacheService,
      );
    });

    it('Sales Executive A reads own deal, but is blocked with 403 IDOR on Sales Executive B deal', async () => {
      const ownRes = await dealsService.findById(
        dealOwnedByExecA1._id,
        execA1Caller,
      );
      expect(ownRes.id).toBe(dealOwnedByExecA1._id.toString());

      await expect(
        dealsService.findById(dealOwnedByExecB1._id, execA1Caller),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('Sales Manager A accesses Team Exec A1 deal, but is blocked on Sales Manager B Team Exec B1 deal', async () => {
      const teamDeal = await dealsService.findById(
        dealOwnedByExecA1._id,
        managerACaller,
      );
      expect(teamDeal.id).toBe(dealOwnedByExecA1._id.toString());

      await expect(
        dealsService.findById(dealOwnedByExecB1._id, managerACaller),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    });

    it('Sales Head accesses both Team A and Team B deals across Sales Department', async () => {
      const teamADeal = await dealsService.findById(
        dealOwnedByExecA1._id,
        salesHeadCaller,
      );
      const teamBDeal = await dealsService.findById(
        dealOwnedByExecB1._id,
        salesHeadCaller,
      );
      expect(teamADeal.id).toBe(dealOwnedByExecA1._id.toString());
      expect(teamBDeal.id).toBe(dealOwnedByExecB1._id.toString());
    });

    it('HR Manager has financial data blocked while plain Employee cannot access sales deals', async () => {
      await expect(
        dealsService.findById(dealOwnedByExecA1._id, employeeCaller),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

      const hrScope =
        await dataScopeService.resolveCallerDataScope(hrManagerCaller);
      expect(hrScope.canViewFinancial).toBe(false);
    });

    it('High-value deal approval blocks self-approval by Sales Manager A, allows Sales Head approval + audits', async () => {
      await expect(
        dealsService.approveDeal(
          dealOwnedByManagerA._id,
          { decision: DealApprovalDecision.APPROVE, note: 'Self try' },
          managerACaller,
          meta,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

      const approved = await dealsService.approveDeal(
        dealOwnedByManagerA._id,
        {
          decision: DealApprovalDecision.APPROVE,
          note: 'Reviewed strategic terms',
        },
        salesHeadCaller,
        meta,
      );
      expect(approved.approvalStatus).toBe(DealApprovalStatus.APPROVED);
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.DEAL_APPROVED,
          targetModel: AuditTargetModel.DEAL,
        }),
        expect.anything(),
      );
      expect(dashboardCacheService.bumpDealsEpoch).toHaveBeenCalled();
    });

    it('P2.10: enforces role-tiered monetary approval ceilings on DealsService.approveDeal', async () => {
      const midTeamDeal = buildDealDoc({
        ownerId: execA1Id,
        amount: 450000,
        approvalStatus: DealApprovalStatus.PENDING_APPROVAL,
      });
      const overManagerLimitDeal = buildDealDoc({
        ownerId: execA1Id,
        amount: 750000,
        approvalStatus: DealApprovalStatus.PENDING_APPROVAL,
      });
      const megaEnterpriseDeal = buildDealDoc({
        ownerId: execA1Id,
        amount: 3500000,
        approvalStatus: DealApprovalStatus.PENDING_APPROVAL,
      });

      dealRepository.findById.mockResolvedValueOnce(midTeamDeal);
      const mgrApproved = await dealsService.approveDeal(
        midTeamDeal._id,
        { decision: DealApprovalDecision.APPROVE, note: 'Within Tier 1 limit' },
        managerACaller,
        meta,
      );
      expect(mgrApproved.approvalStatus).toBe(DealApprovalStatus.APPROVED);

      dealRepository.findById.mockResolvedValueOnce(overManagerLimitDeal);
      await expect(
        dealsService.approveDeal(
          overManagerLimitDeal._id,
          {
            decision: DealApprovalDecision.APPROVE,
            note: 'Exceeds manager tier',
          },
          managerACaller,
          meta,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      dealRepository.findById.mockResolvedValueOnce(megaEnterpriseDeal);
      await expect(
        dealsService.approveDeal(
          megaEnterpriseDeal._id,
          { decision: DealApprovalDecision.APPROVE, note: 'Exceeds head tier' },
          salesHeadCaller,
          meta,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      dealRepository.findById.mockResolvedValueOnce(megaEnterpriseDeal);
      const bhApproved = await dealsService.approveDeal(
        megaEnterpriseDeal._id,
        {
          decision: DealApprovalDecision.APPROVE,
          note: 'Business Head unlimited tier approval',
        },
        businessHeadCaller,
        meta,
      );
      expect(bhApproved.approvalStatus).toBe(DealApprovalStatus.APPROVED);

      // Exact ceiling boundaries & status transition enforcement
      const boundaryMgrOk = buildDealDoc({
        ownerId: execA1Id,
        amount: 500000,
        approvalStatus: DealApprovalStatus.PENDING_APPROVAL,
      });
      const boundaryMgrOver = buildDealDoc({
        ownerId: execA1Id,
        amount: 500001,
        approvalStatus: DealApprovalStatus.PENDING_APPROVAL,
      });
      const boundaryHeadOk = buildDealDoc({
        ownerId: execA1Id,
        amount: 2500000,
        approvalStatus: DealApprovalStatus.PENDING_APPROVAL,
      });
      const boundaryHeadOver = buildDealDoc({
        ownerId: execA1Id,
        amount: 2500001,
        approvalStatus: DealApprovalStatus.PENDING_APPROVAL,
      });

      dealRepository.findById.mockResolvedValueOnce(boundaryMgrOk);
      await expect(
        dealsService.approveDeal(
          boundaryMgrOk._id,
          { decision: DealApprovalDecision.APPROVE },
          managerACaller,
          meta,
        ),
      ).resolves.toMatchObject({ approvalStatus: DealApprovalStatus.APPROVED });

      dealRepository.findById.mockResolvedValueOnce(boundaryMgrOver);
      await expect(
        dealsService.approveDeal(
          boundaryMgrOver._id,
          { decision: DealApprovalDecision.APPROVE },
          managerACaller,
          meta,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      dealRepository.findById.mockResolvedValueOnce(boundaryHeadOk);
      await expect(
        dealsService.approveDeal(
          boundaryHeadOk._id,
          { decision: DealApprovalDecision.APPROVE },
          salesHeadCaller,
          meta,
        ),
      ).resolves.toMatchObject({ approvalStatus: DealApprovalStatus.APPROVED });

      dealRepository.findById.mockResolvedValueOnce(boundaryHeadOver);
      await expect(
        dealsService.approveDeal(
          boundaryHeadOver._id,
          { decision: DealApprovalDecision.APPROVE },
          salesHeadCaller,
          meta,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      for (const nonPendingStatus of [
        DealApprovalStatus.APPROVED,
        DealApprovalStatus.REJECTED,
        DealApprovalStatus.NOT_REQUIRED,
      ]) {
        dealRepository.findById.mockResolvedValueOnce(
          buildDealDoc({
            ownerId: execA1Id,
            amount: 250000,
            approvalStatus: nonPendingStatus,
          }),
        );
        await expect(
          dealsService.approveDeal(
            dealOwnedByExecA1._id,
            { decision: DealApprovalDecision.APPROVE },
            managerACaller,
            meta,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
      }
    });

    it('Scenario 8: deleteActivity blocks non-author Sales Manager on subordinate activity, while allowing author and admin', async () => {
      const activityId = new Types.ObjectId();
      const crmActivityRepo = {
        findByEntity: jest.fn().mockResolvedValue([]),
        findById: jest.fn().mockResolvedValue({
          _id: activityId,
          entityType: 'Deal',
          entityId: dealOwnedByExecA1._id,
          performedBy: execA1Id,
          deletedAt: null,
        }),
        softDelete: jest.fn().mockResolvedValue(true),
      };

      const activityDealsService = new DealsService(
        dealRepository,
        { findById: jest.fn() } as unknown as CompanyRepository,
        { findById: jest.fn() } as unknown as ContactRepository,
        {
          findById: jest
            .fn()
            .mockResolvedValue({ _id: execA1Id, status: UserStatus.ACTIVE }),
        } as unknown as UserRepository,
        {
          findActiveByIds: jest
            .fn()
            .mockImplementation((ids: Types.ObjectId[]) =>
              Promise.resolve(
                roleRecords.filter((r) => ids.some((id) => id.equals(r._id))),
              ),
            ),
        } as unknown as RoleRepository,
        auditLogsService,
        {
          del: jest.fn().mockResolvedValue(1),
          get: jest.fn().mockResolvedValue(null),
          set: jest.fn().mockResolvedValue('OK'),
        } as unknown as RedisService,
        crmActivityRepo as unknown as CrmActivityRepository,
        {
          startSession: jest.fn().mockResolvedValue(createMockSession()),
        } as unknown as Connection,
        dataScopeService,
        createAuthorizationMock(),
        dashboardCacheService as unknown as DashboardCacheService,
      );

      // Non-author Sales Manager A cannot delete Exec A1's deal activity
      await expect(
        activityDealsService.deleteActivity(
          dealOwnedByExecA1._id,
          activityId,
          managerACaller,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(crmActivityRepo.softDelete).not.toHaveBeenCalled();

      // Author (Exec A1) can delete own activity
      await activityDealsService.deleteActivity(
        dealOwnedByExecA1._id,
        activityId,
        execA1Caller,
      );
      expect(crmActivityRepo.softDelete).toHaveBeenCalledWith(
        activityId,
        execA1Id,
      );

      // Super Admin (ORGANIZATION scope) can delete subordinate activity
      await activityDealsService.deleteActivity(
        dealOwnedByExecA1._id,
        activityId,
        superAdminCaller,
      );
      expect(crmActivityRepo.softDelete).toHaveBeenCalledWith(
        activityId,
        superAdminId,
      );
    });

    it('Sales Head reassigns a team deal across teams with optional reason and blocks out-of-scope target owner', async () => {
      const assigned = await dealsService.assignOwner(
        dealOwnedByExecB1._id,
        {
          ownerId: execA1Id.toString(),
          reason: 'take it carefully',
        },
        salesHeadCaller,
        meta,
      );

      expect(assigned.ownerId).toBe(execA1Id.toString());
      expect(dealRepository.updateOwner).toHaveBeenCalledWith(
        dealOwnedByExecB1._id,
        execA1Id,
        salesHeadId,
        expect.anything(),
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.DEAL_ASSIGNED,
          targetModel: AuditTargetModel.DEAL,
          targetId: dealOwnedByExecB1._id,
          details: expect.objectContaining({
            newOwnerId: execA1Id.toString(),
            reason: 'take it carefully',
            scopeLevel: 'SALES_DEPARTMENT',
          }),
        }),
        expect.anything(),
      );

      await expect(
        dealsService.assignOwner(
          dealOwnedByExecB1._id,
          { ownerId: hrManagerId.toString() },
          salesHeadCaller,
          meta,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    });

    it('CSV Export sanitizes formula injection cells, sets CSV response headers, and logs DEAL_EXPORTED', async () => {
      const formulaDeal = buildDealDoc({
        ownerId: execA1Id,
        title: '=CMD|calc!A0',
      });
      dealRepository.findForExport.mockResolvedValueOnce([formulaDeal]);

      const headersSent: Record<string, string> = {};
      let sentBody = '';
      const res = {
        setHeader: jest.fn((k: string, v: string) => {
          headersSent[k] = v;
        }),
        send: jest.fn((body: string) => {
          sentBody = body;
        }),
      } as unknown as Response;

      await dealsService.exportDealsCsv({}, execA1Caller, meta, res);

      expect(headersSent['Content-Type']).toContain('text/csv');
      expect(headersSent['Content-Disposition']).toMatch(
        /^attachment; filename="deals-export-\d{4}-\d{2}-\d{2}\.csv"$/,
      );
      expect(sentBody).toContain("'=CMD|calc!A0");
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ action: AuditAction.DEAL_EXPORTED }),
      );
    });
  });

  // ── 2. Quotation Acceptance -> Atomic Deal WON Closure ───────────────────
  describe('2. Quotation Acceptance Atomically Closes Linked Deal as CLOSED_WON + WON', () => {
    it('closes OPEN deal with status=WON, stage=CLOSED_WON, probability=100, actualCloseDate & DEAL_CLOSED_WON audit, and is idempotent', async () => {
      const companyId = new Types.ObjectId();
      const quoteId = new Types.ObjectId();
      const dealId = new Types.ObjectId();
      const actorId = new Types.ObjectId();

      const mockQuote = {
        _id: quoteId,
        quoteNumber: 'QT-2026-0099',
        companyId,
        contactId: new Types.ObjectId(),
        ownerId: actorId,
        dealId,
        status: QuotationStatus.SENT,
        approvalStatus: 'NOT_REQUIRED',
        requiredApprovalTiers: [],
        currentApprovalTier: 1,
        quoteDate: new Date(),
        expiryDate: new Date(Date.now() + 86400000),
        items: [],
        subtotalMinor: 100000,
        totalDiscountMinor: 0,
        taxableAmountMinor: 100000,
        cgstAmountMinor: 0,
        sgstAmountMinor: 0,
        igstAmountMinor: 0,
        totalTaxAmountMinor: 0,
        grandTotalMinor: 100000,
        currency: 'USD',
        sellerState: 'DL',
        buyerState: 'DL',
        isInterState: false,
        totalMrrMinor: 0,
        totalArrMinor: 0,
        portalTokenHash: 'hash',
        portalTokenExpiresAt: new Date(Date.now() + 86400000),
        portalTokenUsed: false,
        portalTokenRevoked: false,
        convertedToOrder: false,
        createdBy: actorId,
      };

      const openDeal = buildDealDoc({
        _id: dealId,
        ownerId: actorId,
        approvalStatus: DealApprovalStatus.NOT_REQUIRED,
        status: DealStatus.OPEN,
        stage: DealStage.NEGOTIATION,
      });
      const wonDeal = buildDealDoc({
        _id: dealId,
        ownerId: actorId,
        approvalStatus: DealApprovalStatus.NOT_REQUIRED,
        status: DealStatus.WON,
        stage: DealStage.CLOSED_WON,
        probability: 100,
      });

      const quotationRepoMock = {
        findById: jest.fn().mockResolvedValue(mockQuote),
        updateById: jest.fn().mockResolvedValue({
          ...mockQuote,
          status: QuotationStatus.ACCEPTED,
        }),
      };
      const dealRepoMock = {
        findById: jest
          .fn()
          .mockResolvedValueOnce(openDeal)
          .mockResolvedValueOnce(wonDeal),
        closeDeal: jest.fn().mockResolvedValue(wonDeal),
      };
      const auditMock = {
        createAuditLog: jest.fn().mockResolvedValue(undefined),
      };
      const cacheMock = {
        bumpDealsEpoch: jest.fn().mockResolvedValue(undefined),
      };
      const adminCaller: AuthenticatedUser = {
        userId: actorId,
        sessionId: new Types.ObjectId(),
        roleIds: [],
      };
      const authMock = {
        hasPermissions: jest.fn().mockResolvedValue(true),
      };
      const roleRepoMock = {
        findActiveByIds: jest.fn().mockResolvedValue([]),
      };
      const mockSession = createMockSession();

      const dataScopeMock = {
        resolveCallerDataScope: jest.fn().mockResolvedValue({
          scopeLevel: 'ORGANIZATION',
          isOrganizationUnrestricted: true,
          ownerIds: [],
          callerUserId: actorId,
          canViewFinancial: true,
          isHrRestricted: false,
        }),
      };

      const quotationsService = new QuotationsService(
        {
          startSession: jest.fn().mockResolvedValue(mockSession),
        } as unknown as Connection,
        quotationRepoMock as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        { logActivity: jest.fn().mockResolvedValue(undefined) } as never,
        {} as never,
        {} as never,
        {} as never,
        dealRepoMock as never,
        roleRepoMock as never,
        auditMock as never,
        { del: jest.fn().mockResolvedValue(0) } as never,
        {} as never,
        {} as never,
        {} as never,
        dataScopeMock as never,
        authMock as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        cacheMock as never,
        dataScopeMock as never,
      );

      await quotationsService.updateStatus(
        quoteId,
        { status: QuotationStatus.ACCEPTED },
        adminCaller,
      );

      expect(dealRepoMock.closeDeal).toHaveBeenCalledWith(
        dealId,
        DealStage.CLOSED_WON,
        DealStatus.WON,
        null,
        null,
        actorId,
        mockSession,
        expect.objectContaining({ closingQuotationId: quoteId }),
      );
      expect(auditMock.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.DEAL_CLOSED_WON,
          targetModel: AuditTargetModel.DEAL,
          targetId: dealId,
        }),
        mockSession,
      );
      expect(cacheMock.bumpDealsEpoch).toHaveBeenCalled();

      // Second call hits idempotency guard because deal is already WON
      await quotationsService.updateStatus(
        quoteId,
        { status: QuotationStatus.ACCEPTED },
        adminCaller,
      );
      expect(dealRepoMock.closeDeal).toHaveBeenCalledTimes(1);
    });
  });

  // ── 3. Lead Conversion (Strictly Optional Deal Creation) ─────────────────
  describe('3. LeadsService.convertLead — Optional Deal & Duplicate Prevention', () => {
    const buildLeadsServiceHarness = () => {
      const leadId = new Types.ObjectId();
      const leadDoc = {
        _id: leadId,
        firstName: 'Neha',
        lastName: 'Verma',
        email: 'neha.verma@enterprise.io',
        phone: '+919811122233',
        companyName: 'Enterprise IO',
        jobTitle: 'CTO',
        status: LeadStatus.QUALIFIED ?? 'qualified',
        source: 'website',
        priority: 'high',
        estimatedValue: 75000,
        ownerId: execA1Id,
        notes: [],
        followUps: [],
        documents: [],
        tags: ['cloud'],
        deletedAt: null,
        createdBy: execA1Id,
        updatedBy: execA1Id,
        deletedBy: null,
      };

      const leadRepository = {
        findById: jest.fn().mockResolvedValue(leadDoc),
        updateById: jest.fn(async (id, data: Record<string, unknown>) => ({
          ...leadDoc,
          _id: id,
          ...data,
        })),
      };
      const companyModel = {
        findOne: jest.fn().mockReturnValue({
          session: () => ({
            lean: () => ({ exec: jest.fn().mockResolvedValue(null) }),
          }),
        }),
        create: jest.fn(async (docs: Array<Record<string, unknown>>) => [
          { _id: new Types.ObjectId(), ...docs[0] },
        ]),
      };
      const contactModel = {
        findOne: jest.fn().mockReturnValue({
          session: () => ({
            lean: () => ({ exec: jest.fn().mockResolvedValue(null) }),
          }),
        }),
        create: jest.fn(async (docs: Array<Record<string, unknown>>) => [
          { _id: new Types.ObjectId(), ...docs[0] },
        ]),
        updateOne: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
        }),
      };
      const dealModel = {
        create: jest.fn(async (docs: Array<Record<string, unknown>>) => [
          { _id: new Types.ObjectId(), ...docs[0] },
        ]),
      };
      const auditLogsService = {
        createAuditLog: jest.fn().mockResolvedValue(undefined),
      };
      const cacheService = {
        bumpDealsEpoch: jest.fn().mockResolvedValue(undefined),
      };
      const mockSession = createMockSession();

      const leadsService = new LeadsService(
        leadRepository as never,
        { findById: jest.fn() } as never,
        auditLogsService as never,
        createRealDataScopeService(),
        createAuthorizationMock(),
        {
          startSession: jest.fn().mockResolvedValue(mockSession),
        } as unknown as Connection,
        companyModel as never,
        contactModel as never,
        dealModel as never,
        cacheService as never,
      );

      return {
        leadId,
        leadsService,
        companyModel,
        contactModel,
        dealModel,
        auditLogsService,
        cacheService,
      };
    };

    it('converts lead into Company + Contact WITHOUT creating a Deal when createDeal is omitted/false', async () => {
      const {
        leadId,
        leadsService,
        companyModel,
        contactModel,
        dealModel,
        cacheService,
      } = buildLeadsServiceHarness();

      const res = await leadsService.convertLead(
        leadId,
        { companyMode: 'CREATE', createContact: true, createDeal: false },
        execA1Caller,
      );

      expect(res.company?.created).toBe(true);
      expect(res.contact?.created).toBe(true);
      expect(res.deal).toBeNull();
      expect(companyModel.create).toHaveBeenCalledTimes(1);
      expect(contactModel.create).toHaveBeenCalledTimes(1);
      expect(dealModel.create).not.toHaveBeenCalled();
      // Lead conversion updates lead status to WON and creates Contact/Company,
      // so the shared dashboard cache epoch must advance even without a Deal.
      expect(cacheService.bumpDealsEpoch).toHaveBeenCalledTimes(1);
    });

    it('creates optional Deal when createDeal=true with LEAD_CONVERSION source and bumps cache epoch', async () => {
      const {
        leadId,
        leadsService,
        dealModel,
        auditLogsService,
        cacheService,
      } = buildLeadsServiceHarness();

      const res = await leadsService.convertLead(
        leadId,
        {
          companyMode: 'CREATE',
          createContact: true,
          createDeal: true,
          dealTitle: 'Enterprise IO Expansion',
          dealAmount: 90000,
        },
        execA1Caller,
      );

      expect(res.deal).not.toBeNull();
      expect(res.deal?.title).toBe('Enterprise IO Expansion');
      expect(res.deal?.amount).toBe(90000);
      expect(dealModel.create).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            source: DealSource.LEAD_CONVERSION,
            leadId,
          }),
        ]),
        expect.anything(),
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ action: AuditAction.DEAL_CREATED }),
      );
      expect(cacheService.bumpDealsEpoch).toHaveBeenCalled();
    });
  });

  // ── 4. SalesDashboardAnalyticsService Role Views & HR Masking ────────────
  describe('4. SalesDashboardAnalyticsService — 4 Role Views & Strict Financial Masking', () => {
    const buildDashboardHarness = () => {
      const sampleDeals = [
        buildDealDoc({
          ownerId: execA1Id,
          status: DealStatus.WON,
          stage: DealStage.CLOSED_WON,
          amount: 120000,
          probability: 100,
          actualCloseDate: new Date(),
        }),
        buildDealDoc({
          ownerId: execA1Id,
          status: DealStatus.OPEN,
          stage: DealStage.NEGOTIATION,
          amount: 80000,
          probability: 80,
          forecastCategory: ForecastCategory.COMMIT,
          expectedCloseDate: new Date(Date.now() - 86400000 * 3),
          approvalStatus: DealApprovalStatus.PENDING_APPROVAL,
          nextStep: '',
        }),
        buildDealDoc({
          ownerId: execB1Id,
          status: DealStatus.LOST,
          stage: DealStage.CLOSED_LOST,
          amount: 40000,
          probability: 0,
          lossReasonCategory: 'COMPETITOR',
          competitor: 'AcmeCRM',
        }),
      ];

      const chain = <T>(val: T) => ({
        select: () => ({
          lean: () => ({ exec: jest.fn().mockResolvedValue(val) }),
          sort: () => ({
            limit: () => ({
              lean: () => ({ exec: jest.fn().mockResolvedValue(val) }),
            }),
          }),
        }),
        lean: () => ({ exec: jest.fn().mockResolvedValue(val) }),
      });

      const dealModel = {
        find: jest.fn((filter?: { ownerId?: { $in?: Types.ObjectId[] } }) => {
          const allowed =
            filter?.ownerId?.$in?.map((id) => id.toString()) || [];
          const rows = sampleDeals.filter(
            (d) => d.ownerId && allowed.includes(d.ownerId.toString()),
          );
          return chain(rows);
        }),
        countDocuments: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
      };

      const analytics = new SalesDashboardAnalyticsService(
        dealModel as never,
        { find: jest.fn().mockReturnValue(chain([])) } as never,
        {
          countDocuments: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue(2) }),
        } as never,
        {
          find: jest.fn().mockReturnValue(chain([])),
          aggregate: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
        } as never,
        {
          find: jest
            .fn()
            .mockReturnValue(
              chain([
                { userId: execA1Id, quotaAmount: 200000, currency: 'USD' },
              ]),
            ),
        } as never,
        { find: jest.fn().mockReturnValue(chain(userRecords)) } as never,
        { find: jest.fn().mockReturnValue(chain(employeeRecords)) } as never,
        { find: jest.fn().mockReturnValue(chain(roleRecords)) } as never,
      );

      return { analytics, dataScope: createRealDataScopeService() };
    };

    it('returns PERSONAL, TEAM, DEPARTMENT (with managerComparison), ORGANIZATION, and RESTRICTED (masked HR) views accurately', async () => {
      const { analytics, dataScope } = buildDashboardHarness();

      const execScope = await dataScope.resolveCallerDataScope(execA1Caller);
      const execDash = await analytics.getSalesDashboard(execScope, {
        period: 'month',
      });
      expect(execDash.roleView).toBe('PERSONAL');
      expect(execDash.teamPerformance).toBeUndefined();
      expect(execDash.kpis.closedWonRevenue).toBe(120000);
      expect(execDash.kpis.overdueDealsCount).toBe(1);
      expect(execDash.atRiskDeals.length).toBeGreaterThan(0);

      const mgrScope = await dataScope.resolveCallerDataScope(managerACaller);
      const mgrDash = await analytics.getSalesDashboard(mgrScope, {
        period: 'month',
      });
      expect(mgrDash.roleView).toBe('TEAM');
      expect(mgrDash.teamPerformance?.length).toBeGreaterThanOrEqual(2);
      expect(mgrDash.managerComparison).toBeUndefined();

      const headScope = await dataScope.resolveCallerDataScope(salesHeadCaller);
      const headDash = await analytics.getSalesDashboard(headScope, {
        period: 'month',
      });
      expect(headDash.roleView).toBe('DEPARTMENT');
      expect(headDash.managerComparison?.length).toBeGreaterThanOrEqual(2);
      expect(headDash.lossAnalysis.byCompetitor[0]?.competitor).toBe('AcmeCRM');

      const adminScope =
        await dataScope.resolveCallerDataScope(superAdminCaller);
      const adminDash = await analytics.getSalesDashboard(adminScope, {
        period: 'month',
      });
      expect(adminDash.roleView).toBe('ORGANIZATION');
      expect(adminDash.orgOverview).toBeDefined();

      const hrScope = await dataScope.resolveCallerDataScope(hrManagerCaller);
      const hrDash = await analytics.getSalesDashboard(hrScope, {
        period: 'month',
      });
      expect(hrDash.roleView).toBe('RESTRICTED');
      expect(hrDash.financialDataHidden).toBe(true);
      expect(hrDash.kpis.closedWonRevenue).toBeNull();
      expect(hrDash.kpis.totalPipelineValue).toBeNull();
      expect(hrDash.kpis.weightedPipelineValue).toBeNull();
      expect(hrDash.atRiskDeals.every((d) => d.amount === null)).toBe(true);
    });
  });

  // ── 5. ActivitiesService & TasksService DataScope Enforcement ────────────
  describe('5. ActivitiesService & TasksService DataScope Enforcement', () => {
    it('blocks Sales Executive A from accessing Sales Executive B activities and tasks via DataScope', async () => {
      const dataScopeService = createRealDataScopeService();
      const actId = new Types.ObjectId();
      const taskId = new Types.ObjectId();

      const activityService = new ActivitiesService(
        {
          findById: jest.fn().mockResolvedValue({
            _id: actId,
            entityType: 'Deal',
            entityId: new Types.ObjectId(),
            type: ActivityType.CALL,
            subject: 'Other Rep Call',
            performedBy: execB1Id,
            deletedAt: null,
          }),
        } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        dataScopeService,
      );

      await expect(
        activityService.findById(actId.toString(), execA1Caller),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

      const taskService = new TasksService(
        {
          findById: jest.fn().mockResolvedValue({
            _id: taskId,
            title: 'Other Rep Task',
            assignedTo: execB1Id,
            createdBy: execB1Id,
            status: TaskStatus.PENDING,
            deletedAt: null,
          }),
        } as never,
        { findByUserId: jest.fn().mockResolvedValue(null) } as never,
        {
          findById: jest
            .fn()
            .mockResolvedValue({ _id: execA1Id, roleIds: [salesExecRoleId] }),
        } as never,
        {
          findActiveByIds: jest
            .fn()
            .mockResolvedValue([
              { _id: salesExecRoleId, key: SystemRole.SALES_EXECUTIVE },
            ]),
        } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        dataScopeService,
      );

      await expect(
        taskService.findById(taskId.toString(), execA1Caller),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    });
  });
});
