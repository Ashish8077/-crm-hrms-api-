import 'reflect-metadata';
import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import {
  AuthorizationService,
  evaluateHrDirectoryAccess,
} from '../../authorization/authorization.service';
import { EmployeesService } from '../employees.service';
import { EmployeesController } from '../employees.controller';
import { EmployeeRepository } from '../repositories/employee.repository';
import { EmployeeStatusHistoryRepository } from '../repositories/employee-status-history.repository';
import { DepartmentRepository } from '../../departments/repositories/department.repository';
import { DesignationRepository } from '../../designations/repositories/designation.repository';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { TeamRepository } from '../../teams/repositories/team.repository';
import { UserRepository } from '../../users/repositories/user.repository';
import { RoleRepository } from '../../roles/repositories/role.repository';
import { PermissionRepository } from '../../permissions/repositories/permission.repository';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { InvitationTokenRepository } from '../repositories/invitation-token.repository';
import { InvitationEmailService } from '../services/invitation-email.service';
import { EmployeeDocumentsService } from '../employee-documents.service';
import { EmployeeOnboardingService } from '../services/employee-onboarding.service';
import { EmployeeTransferHistoryRepository } from '../repositories/employee-transfer-history.repository';
import { SessionRepository } from '../../auth/repositories/session.repository';
import { RedisService } from '../../../common/redis/redis.service';
import { DataScopeService } from '../../dashboard/services/data-scope.service';
import { DashboardCacheService } from '../../dashboard/services/dashboard-cache.service';
import { EmployeeLookupPurpose } from '../dto/lookup-employees-query.dto';
import {
  PermissionKeys,
  PermissionModule,
} from '../../permissions/constants/permission.constant';
import { SystemRole } from '../../roles/constants/role.constant';
import { ErrorCode } from '../../../common/errors/error-codes';
import { DEFAULT_SALES_ROLES } from '../../../database/seed/seeds/role.seed';
import { TasksController } from '../../tasks/tasks.controller';
import { ActivitiesController } from '../../activities/activities.controller';
import { DealsController } from '../../deals/deals.controller';
import { LeadsController } from '../../leads/leads.controller';
import { ContactsController } from '../../contacts/contacts.controller';
import { CompaniesController } from '../../companies/companies.controller';
import { ProductsController } from '../../products/products.controller';
import { REQUIRE_PERMISSIONS_KEY } from '../../../common/decorators/require-permissions.decorator';

describe('Employees HR Access Isolation, Sales Hierarchy Transfers & RBAC Guard Metadata', () => {
  const bhUserId = new Types.ObjectId();
  const hrUserId = new Types.ObjectId();
  const mixedUserId = new Types.ObjectId();
  const salesHeadUserId = new Types.ObjectId();
  const outsiderUserId = new Types.ObjectId();

  const bhRoleId = new Types.ObjectId();
  const hrRoleId = new Types.ObjectId();
  const mixedRoleId = new Types.ObjectId();

  const empTargetId = new Types.ObjectId();
  const salesEmpId = new Types.ObjectId();
  const outsiderEmpId = new Types.ObjectId();

  const mockSession = {
    withTransaction: jest
      .fn()
      .mockImplementation(async (cb: (s: unknown) => Promise<unknown>) =>
        cb(mockSession),
      ),
    endSession: jest.fn(),
  };

  let employeesService: EmployeesService;
  let employeesController: EmployeesController;
  let authService: AuthorizationService;
  let roleRepo: { findActiveByIds: jest.Mock; findByIds: jest.Mock };
  let permRepo: {
    findActiveByIds: jest.Mock;
    findByIds: jest.Mock;
    findActiveByKeys: jest.Mock;
  };
  let employeeRepo: {
    findById: jest.Mock;
    findByIds: jest.Mock;
    findList: jest.Mock;
    findLookup: jest.Mock;
    findByUserId: jest.Mock;
  };
  let statusHistoryRepo: { findByEmployeeId: jest.Mock };
  let transferHistoryRepo: { findByEmployeeId: jest.Mock };
  let onboardingService: { getAdminEmployeeOnboarding: jest.Mock };
  let dataScopeService: { resolveCallerDataScope: jest.Mock };

  beforeEach(async () => {
    const bhPerms = [
      PermissionKeys.DEALS_VIEW,
      PermissionKeys.LEADS_VIEW,
      PermissionKeys.EMPLOYEES_VIEW,
      PermissionKeys.EMPLOYEES_TRANSFER,
    ];
    const hrPerms = [
      PermissionKeys.EMPLOYEES_VIEW,
      PermissionKeys.EMPLOYEES_CREATE,
      PermissionKeys.PAYROLL_PERIODS_VIEW,
    ];
    const mixedPerms = [
      PermissionKeys.DEALS_VIEW,
      PermissionKeys.EMPLOYEES_VIEW,
      PermissionKeys.EMPLOYEES_TRANSFER,
      PermissionKeys.EMPLOYEES_EDIT,
    ];

    const permDocs = new Map<
      string,
      { _id: Types.ObjectId; key: string; module: string; isActive: boolean }
    >();
    const toModule = (key: string): string => {
      if (key.startsWith('deals.')) return PermissionModule.DEALS;
      if (key.startsWith('leads.')) return PermissionModule.LEADS;
      if (key.startsWith('employees.')) return PermissionModule.EMPLOYEES;
      if (key.startsWith('payroll.')) return PermissionModule.PAYROLL;
      return PermissionModule.EMPLOYEES;
    };
    for (const key of [...bhPerms, ...hrPerms, ...mixedPerms]) {
      if (!permDocs.has(key)) {
        permDocs.set(key, {
          _id: new Types.ObjectId(),
          key,
          module: toModule(key),
          isActive: true,
        });
      }
    }

    const bhPermIds = bhPerms.map((k) => permDocs.get(k)!._id);
    const hrPermIds = hrPerms.map((k) => permDocs.get(k)!._id);
    const mixedPermIds = mixedPerms.map((k) => permDocs.get(k)!._id);

    const roleById = new Map<
      string,
      {
        _id: Types.ObjectId;
        key: string;
        name: string;
        isActive: boolean;
        permissionIds: Types.ObjectId[];
      }
    >([
      [
        bhRoleId.toString(),
        {
          _id: bhRoleId,
          key: SystemRole.BUSINESS_HEAD,
          name: 'Business Head',
          isActive: true,
          permissionIds: bhPermIds,
        },
      ],
      [
        hrRoleId.toString(),
        {
          _id: hrRoleId,
          key: 'hr',
          name: 'HR',
          isActive: true,
          permissionIds: hrPermIds,
        },
      ],
      [
        mixedRoleId.toString(),
        {
          _id: mixedRoleId,
          key: 'sales-hr-hybrid',
          name: 'Sales & HR Hybrid',
          isActive: true,
          permissionIds: mixedPermIds,
        },
      ],
    ]);

    roleRepo = {
      findActiveByIds: jest
        .fn()
        .mockImplementation((ids: Types.ObjectId[]) =>
          Promise.resolve(
            ids.map((id) => roleById.get(id.toString())).filter(Boolean),
          ),
        ),
      findByIds: jest
        .fn()
        .mockImplementation((ids: Types.ObjectId[]) =>
          Promise.resolve(
            ids.map((id) => roleById.get(id.toString())).filter(Boolean),
          ),
        ),
    };

    const allPermArray = Array.from(permDocs.values());
    permRepo = {
      findActiveByIds: jest.fn().mockImplementation((ids: Types.ObjectId[]) => {
        const idSet = new Set(ids.map((id) => id.toString()));
        return Promise.resolve(
          allPermArray.filter((p) => idSet.has(p._id.toString())),
        );
      }),
      findByIds: jest.fn().mockResolvedValue(allPermArray),
      findActiveByKeys: jest.fn().mockImplementation((keys: string[]) => {
        const keySet = new Set(keys);
        return Promise.resolve(allPermArray.filter((p) => keySet.has(p.key)));
      }),
    };

    employeeRepo = {
      findById: jest.fn().mockImplementation((id: Types.ObjectId) => {
        if (id.equals(salesEmpId)) {
          return Promise.resolve({
            _id: salesEmpId,
            userId: salesHeadUserId,
            firstName: 'Ravi',
            lastName: 'Sharma',
            workEmail: 'ravi@company.com',
            reportingManagerId: null,
            deletedAt: null,
          });
        }
        if (id.equals(outsiderEmpId)) {
          return Promise.resolve({
            _id: outsiderEmpId,
            userId: outsiderUserId,
            firstName: 'Ops',
            lastName: 'Lead',
            workEmail: 'ops@company.com',
            reportingManagerId: null,
            deletedAt: null,
          });
        }
        return Promise.resolve({
          _id: empTargetId,
          userId: hrUserId,
          firstName: 'Asha',
          lastName: 'Patel',
          workEmail: 'asha@company.com',
          bankDetails: { accountHolderName: 'Asha Patel' },
          deletedAt: null,
        });
      }),
      findByIds: jest.fn().mockResolvedValue([]),
      findList: jest.fn().mockResolvedValue({
        data: [],
        meta: {
          page: 1,
          limit: 20,
          total: 0,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      }),
      findLookup: jest.fn().mockResolvedValue({
        data: [
          {
            _id: salesEmpId,
            userId: salesHeadUserId,
            employeeCode: 'EMP-200',
            firstName: 'Ravi',
            lastName: 'Sharma',
            workEmail: 'ravi@company.com',
            employmentStatus: 'ACTIVE',
          },
        ],
        meta: {
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      }),
      findByUserId: jest.fn().mockResolvedValue(null),
    };

    statusHistoryRepo = {
      findByEmployeeId: jest.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 20, total: 0, totalPages: 0 },
      }),
    };

    transferHistoryRepo = {
      findByEmployeeId: jest
        .fn()
        .mockResolvedValue([{ _id: new Types.ObjectId(), note: 'Promoted' }]),
    };

    onboardingService = {
      getAdminEmployeeOnboarding: jest
        .fn()
        .mockResolvedValue({ status: 'COMPLETED' }),
    };

    dataScopeService = {
      resolveCallerDataScope: jest.fn().mockResolvedValue({
        scopeLevel: 'SALES_ORGANIZATION',
        isOrganizationUnrestricted: false,
        ownerIds: [bhUserId, salesHeadUserId],
        callerUserId: bhUserId,
        canViewFinancial: true,
        canAccessHRData: false,
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [EmployeesController],
      providers: [
        AuthorizationService,
        EmployeesService,
        { provide: EmployeeRepository, useValue: employeeRepo },
        {
          provide: EmployeeStatusHistoryRepository,
          useValue: statusHistoryRepo,
        },
        { provide: DepartmentRepository, useValue: { findById: jest.fn() } },
        { provide: DesignationRepository, useValue: { findById: jest.fn() } },
        { provide: BranchRepository, useValue: { findById: jest.fn() } },
        { provide: TeamRepository, useValue: { findById: jest.fn() } },
        { provide: UserRepository, useValue: { findById: jest.fn() } },
        { provide: RoleRepository, useValue: roleRepo },
        { provide: PermissionRepository, useValue: permRepo },
        {
          provide: AuditLogsService,
          useValue: { createAuditLog: jest.fn() },
        },
        {
          provide: InvitationTokenRepository,
          useValue: {
            revokePendingTokens: jest.fn(),
            expireOldPendingTokens: jest.fn(),
          },
        },
        { provide: InvitationEmailService, useValue: {} },
        {
          provide: getConnectionToken(),
          useValue: { startSession: jest.fn().mockResolvedValue(mockSession) },
        },
        { provide: SessionRepository, useValue: {} },
        {
          provide: EmployeeTransferHistoryRepository,
          useValue: transferHistoryRepo,
        },
        { provide: RedisService, useValue: { incr: jest.fn() } },
        { provide: DataScopeService, useValue: dataScopeService },
        {
          provide: DashboardCacheService,
          useValue: { bumpDealsEpoch: jest.fn() },
        },
        { provide: EmployeeOnboardingService, useValue: onboardingService },
        { provide: EmployeeDocumentsService, useValue: {} },
      ],
    }).compile();

    authService = module.get(AuthorizationService);
    employeesService = module.get(EmployeesService);
    employeesController = module.get(EmployeesController);
  });

  describe('Scenario 1: Business Head HR Data Isolation vs HR / Mixed Users', () => {
    it('evaluates Business Head with employees.view + employees.transfer as hasHrmsAccess=false and never trusts role keys alone', async () => {
      const bhCtx = await authService.resolveUserAuthContext([bhRoleId]);
      expect(bhCtx.access.hasCrmAccess).toBe(true);
      expect(bhCtx.access.hasHrmsAccess).toBe(false);
      expect(
        evaluateHrDirectoryAccess({
          permissions: new Set(bhCtx.permissions),
          hasCrmAccess: bhCtx.access.hasCrmAccess,
        }),
      ).toBe(false);

      const hrCtx = await authService.resolveUserAuthContext([hrRoleId]);
      expect(hrCtx.access.hasHrmsAccess).toBe(true);
      expect(
        evaluateHrDirectoryAccess({
          permissions: new Set(hrCtx.permissions),
          hasCrmAccess: hrCtx.access.hasCrmAccess,
        }),
      ).toBe(true);

      const mixedCtx = await authService.resolveUserAuthContext([mixedRoleId]);
      expect(mixedCtx.access.hasCrmAccess).toBe(true);
      expect(mixedCtx.access.hasHrmsAccess).toBe(true);
      expect(
        evaluateHrDirectoryAccess({
          permissions: new Set(mixedCtx.permissions),
          hasCrmAccess: mixedCtx.access.hasCrmAccess,
        }),
      ).toBe(true);

      // Overlapping ESS/Manager perms do NOT unlock HR directory when combined with CRM
      expect(
        evaluateHrDirectoryAccess({
          permissions: new Set([
            PermissionKeys.EMPLOYEES_VIEW,
            PermissionKeys.ATTENDANCE_VIEW,
            PermissionKeys.LEAVE_REQUESTS_APPROVE,
          ]),
          hasCrmAccess: true,
        }),
      ).toBe(false);

      // Role keys like hr-manager do NOT bypass permission checks when combined with CRM and only employees.view
      expect(
        evaluateHrDirectoryAccess({
          permissions: new Set([PermissionKeys.EMPLOYEES_VIEW]),
          hasCrmAccess: true,
        }),
      ).toBe(false);

      // Explicit onboarding.approve or wildcard '*' unlocks HR directory; attendance.resolve_all alone does NOT
      expect(
        evaluateHrDirectoryAccess({
          permissions: new Set([PermissionKeys.ATTENDANCE_RESOLVE_ALL]),
          hasCrmAccess: false,
        }),
      ).toBe(false);
      expect(
        evaluateHrDirectoryAccess({
          permissions: new Set(['*']),
          hasCrmAccess: true,
        }),
      ).toBe(true);
    });

    it('blocks Business Head with 403 FORBIDDEN on all HR employee endpoints and HR lookups, while allowing pure HR & mixed HR+Sales', async () => {
      const bhCaller = {
        userId: bhUserId,
        sessionId: new Types.ObjectId(),
        roleIds: [bhRoleId],
      };

      await expect(
        employeesService.list({ page: 1, limit: 20 }, bhCaller),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      await expect(
        employeesService.getById(empTargetId, bhCaller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      await expect(
        employeesService.getBankDetails(empTargetId, bhCaller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      await expect(
        employeesService.getStatusHistory(
          empTargetId,
          { page: 1, limit: 10 },
          bhCaller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      await expect(
        employeesController.getEmployeeOnboarding(empTargetId, {
          user: bhCaller,
        } as never),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      await expect(
        employeesController.listDocuments(empTargetId, {}, {
          user: bhCaller,
        } as never),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      await expect(
        employeesController.downloadDocument(
          empTargetId,
          new Types.ObjectId(),
          {
            user: bhCaller,
            ip: '127.0.0.1',
            headers: {},
          } as never,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      await expect(
        employeesController.create(
          {} as never,
          {
            user: bhCaller,
            ip: '127.0.0.1',
            headers: {},
          } as never,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      await expect(
        employeesController.update(empTargetId, {}, {
          user: bhCaller,
          ip: '127.0.0.1',
          headers: {},
        } as never),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      await expect(
        employeesController.delete(empTargetId, {
          user: bhCaller,
          ip: '127.0.0.1',
          headers: {},
        } as never),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      await expect(
        employeesController.approveOnboarding(
          empTargetId,
          {} as never,
          {
            user: bhCaller,
            ip: '127.0.0.1',
            headers: {},
          } as never,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      await expect(
        employeesController.rejectOnboarding(
          empTargetId,
          {} as never,
          {
            user: bhCaller,
            ip: '127.0.0.1',
            headers: {},
          } as never,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      await expect(
        employeesController.lookup(
          { page: 1, limit: 20, purpose: EmployeeLookupPurpose.DIRECTORY },
          undefined,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.UNAUTHORIZED });

      for (const purpose of [
        EmployeeLookupPurpose.DIRECTORY,
        EmployeeLookupPurpose.ATTENDANCE,
        EmployeeLookupPurpose.LEAVES,
        EmployeeLookupPurpose.PAYROLL,
      ]) {
        await expect(
          employeesService.lookupForActor(bhUserId, [bhRoleId], {
            page: 1,
            limit: 20,
            purpose,
          }),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      }

      // Control: pure HR and mixed HR+Sales succeed
      const hrRes = await employeesService.list(
        { page: 1, limit: 20 },
        {
          userId: hrUserId,
          sessionId: new Types.ObjectId(),
          roleIds: [hrRoleId],
        },
      );
      expect(hrRes.data).toEqual([]);

      const mixedRes = await employeesService.list(
        { page: 1, limit: 20 },
        {
          userId: mixedUserId,
          sessionId: new Types.ObjectId(),
          roleIds: [mixedRoleId],
        },
      );
      expect(mixedRes.data).toEqual([]);
    });
  });

  describe('Scenario 2: Business Head Authorized Sales Hierarchy Lookups & Transfers', () => {
    it('permits Business Head lookup(SALES_HIERARCHY) with DataScope allowedUserIds and redacts workEmail PII', async () => {
      const lookupRes = await employeesService.lookupForActor(
        bhUserId,
        [bhRoleId],
        {
          page: 1,
          limit: 20,
          purpose: EmployeeLookupPurpose.SALES_HIERARCHY,
        },
      );

      expect(employeeRepo.findLookup).toHaveBeenCalledWith(
        expect.objectContaining({
          purpose: EmployeeLookupPurpose.SALES_HIERARCHY,
        }),
        expect.objectContaining({
          allowedUserIds: [bhUserId, salesHeadUserId],
          includeWorkEmail: false,
        }),
      );
      expect(lookupRes.data[0]?.workEmail).toBeUndefined();
      expect(lookupRes.data[0]?.firstName).toBe('Ravi');
    });

    it('permits Business Head getTransferHistory inside sales subtree and rejects non-sales employees outside subtree', async () => {
      const bhCaller = {
        userId: bhUserId,
        sessionId: new Types.ObjectId(),
        roleIds: [bhRoleId],
      };

      const history = await employeesService.getTransferHistory(
        salesEmpId,
        bhCaller,
      );
      expect(history).toHaveLength(1);

      await expect(
        employeesService.getTransferHistory(outsiderEmpId, bhCaller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });
  });

  describe('Scenarios 6 & 10: Guard Metadata for Task/Activity Exports, Workflow Rules & Audit Logs', () => {
    it('verifies controller @RequirePermissions metadata and seeded sales roles never grant unrestricted audit_logs.view', () => {
      const reflector = new Reflector();
      const getReqPerms = (proto: object, method: string) =>
        reflector.get<string[]>(
          REQUIRE_PERMISSIONS_KEY,
          Object.getOwnPropertyDescriptor(proto, method)
            ?.value as () => unknown,
        );

      expect(
        getReqPerms(ActivitiesController.prototype, 'exportActivitiesCsv'),
      ).toContain(PermissionKeys.ACTIVITIES_EXPORT);

      expect(
        getReqPerms(TasksController.prototype, 'exportTasksCsv'),
      ).toContain(PermissionKeys.TASKS_EXPORT);

      expect(
        getReqPerms(TasksController.prototype, 'createWorkflowRule'),
      ).toContain(PermissionKeys.TASKS_MANAGE);

      expect(getReqPerms(LeadsController.prototype, 'getTimeline')).toContain(
        PermissionKeys.AUDIT_LOGS_VIEW,
      );

      expect(
        getReqPerms(DealsController.prototype, 'getAuditHistory'),
      ).toContain(PermissionKeys.AUDIT_LOGS_VIEW);

      expect(
        getReqPerms(ContactsController.prototype, 'getAuditHistory'),
      ).toContain(PermissionKeys.AUDIT_LOGS_VIEW);

      expect(
        getReqPerms(CompaniesController.prototype, 'getAuditHistory'),
      ).toContain(PermissionKeys.AUDIT_LOGS_VIEW);

      expect(
        getReqPerms(ProductsController.prototype, 'getProductAuditHistory'),
      ).toContain(PermissionKeys.AUDIT_LOGS_VIEW);

      for (const roleSeed of DEFAULT_SALES_ROLES) {
        expect(roleSeed.permissionKeys).not.toContain(
          PermissionKeys.AUDIT_LOGS_VIEW,
        );
      }

      const businessHeadSeed = DEFAULT_SALES_ROLES.find(
        (r) => r.key === SystemRole.BUSINESS_HEAD,
      );
      expect(businessHeadSeed?.permissionKeys).toContain(
        PermissionKeys.EMPLOYEES_VIEW,
      );
      expect(businessHeadSeed?.permissionKeys).toContain(
        PermissionKeys.EMPLOYEES_TRANSFER,
      );
    });
  });
});
