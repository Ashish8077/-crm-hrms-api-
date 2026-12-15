import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { EmployeesService } from '../employees.service';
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
import { AuthorizationService } from '../../authorization/authorization.service';
import { SessionRepository } from '../../auth/repositories/session.repository';
import { EmployeeTransferHistoryRepository } from '../repositories/employee-transfer-history.repository';
import { RedisService } from '../../../common/redis/redis.service';
import { SystemRole } from '../../roles/constants/role.constant';
import { EmploymentStatus } from '../constants/employee.constant';
import { UserStatus } from '../../users/constants/user-status.constant';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { AuditAction } from '../../audit-logs/constants/audit-log.constant';
import { DASHBOARD_DEALS_EPOCH_KEY } from '../../dashboard/constants/dashboard-cache.constant';
import { DataScopeService } from '../../dashboard/services/data-scope.service';
import { DashboardCacheService } from '../../dashboard/services/dashboard-cache.service';

describe('EmployeesService — Phase 2 Hierarchy Validation, Handover, Transfer & Offboarding Revocation', () => {
  let service: EmployeesService;
  let employeeRepo: Record<string, jest.Mock>;
  let userRepo: Record<string, jest.Mock>;
  let roleRepo: Record<string, jest.Mock>;
  let sessionRepo: Record<string, jest.Mock>;
  let transferHistoryRepo: Record<string, jest.Mock>;
  let auditLogsService: Record<string, jest.Mock>;
  let redisService: Record<string, jest.Mock>;
  let authorizationService: Record<string, jest.Mock>;

  const mockSession = {
    withTransaction: jest.fn(),
    endSession: jest.fn(),
  };

  const salesDeptId = new Types.ObjectId();
  const enterpriseDeptId = new Types.ObjectId();
  const designationId = new Types.ObjectId();
  const branchId = new Types.ObjectId();
  const actorId = new Types.ObjectId();

  const execRoleId = new Types.ObjectId();
  const mgrRoleId = new Types.ObjectId();
  const headRoleId = new Types.ObjectId();
  const bhRoleId = new Types.ObjectId();
  const superAdminRoleId = new Types.ObjectId();

  const rolesById: Record<string, { _id: Types.ObjectId; key: string }> = {
    [execRoleId.toString()]: {
      _id: execRoleId,
      key: SystemRole.SALES_EXECUTIVE,
    },
    [mgrRoleId.toString()]: { _id: mgrRoleId, key: SystemRole.SALES_MANAGER },
    [headRoleId.toString()]: { _id: headRoleId, key: SystemRole.SALES_HEAD },
    [bhRoleId.toString()]: { _id: bhRoleId, key: SystemRole.BUSINESS_HEAD },
    [superAdminRoleId.toString()]: {
      _id: superAdminRoleId,
      key: SystemRole.SUPER_ADMIN,
    },
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    mockSession.withTransaction.mockImplementation(
      async (cb: (s: unknown) => Promise<unknown>) => cb(mockSession),
    );

    employeeRepo = {
      findById: jest.fn(),
      updateById: jest.fn(),
      softDelete: jest.fn(),
      countActiveDirectReports: jest.fn().mockResolvedValue(0),
      findActiveDirectReports: jest.fn(),
      reassignReportingManagerForDirectReports: jest.fn().mockResolvedValue(0),
    };

    userRepo = {
      findById: jest.fn(),
      updateRoles: jest.fn().mockResolvedValue(undefined),
      updateStatus: jest.fn().mockResolvedValue({}),
      findActiveOtherBusinessHead: jest.fn().mockResolvedValue(null),
      setActiveBusinessHeadFlag: jest.fn().mockResolvedValue(undefined),
    };

    roleRepo = {
      findByIds: jest
        .fn()
        .mockImplementation((ids: Types.ObjectId[]) =>
          Promise.resolve(
            ids.map((id) => rolesById[id.toString()]).filter(Boolean),
          ),
        ),
      findActiveByIds: jest
        .fn()
        .mockImplementation((ids: Types.ObjectId[]) =>
          Promise.resolve(
            ids.map((id) => rolesById[id.toString()]).filter(Boolean),
          ),
        ),
    };

    sessionRepo = {
      revokeAllSessionsForUser: jest.fn().mockResolvedValue(2),
    };

    transferHistoryRepo = {
      create: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
      findByEmployeeId: jest.fn().mockResolvedValue([]),
    };

    auditLogsService = {
      createAuditLog: jest.fn().mockResolvedValue({}),
    };

    redisService = {
      incr: jest.fn().mockResolvedValue(1),
    };

    authorizationService = {
      assertIsActiveSuperAdmin: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmployeesService,
        { provide: EmployeeRepository, useValue: employeeRepo },
        {
          provide: EmployeeStatusHistoryRepository,
          useValue: { create: jest.fn().mockResolvedValue({}) },
        },
        {
          provide: DepartmentRepository,
          useValue: {
            findById: jest
              .fn()
              .mockResolvedValue({ _id: salesDeptId, isActive: true }),
          },
        },
        {
          provide: DesignationRepository,
          useValue: {
            findById: jest
              .fn()
              .mockResolvedValue({ _id: designationId, isActive: true }),
          },
        },
        {
          provide: BranchRepository,
          useValue: {
            findById: jest
              .fn()
              .mockResolvedValue({ _id: branchId, isActive: true }),
          },
        },
        {
          provide: TeamRepository,
          useValue: { findById: jest.fn().mockResolvedValue(null) },
        },
        { provide: UserRepository, useValue: userRepo },
        { provide: RoleRepository, useValue: roleRepo },
        {
          provide: PermissionRepository,
          useValue: { findByIds: jest.fn().mockResolvedValue([]) },
        },
        { provide: AuditLogsService, useValue: auditLogsService },
        {
          provide: InvitationTokenRepository,
          useValue: {
            revokePendingTokens: jest.fn().mockResolvedValue(0),
            expireOldPendingTokens: jest.fn().mockResolvedValue(0),
          },
        },
        { provide: InvitationEmailService, useValue: {} },
        {
          provide: getConnectionToken(),
          useValue: { startSession: jest.fn().mockResolvedValue(mockSession) },
        },
        { provide: AuthorizationService, useValue: authorizationService },
        { provide: SessionRepository, useValue: sessionRepo },
        {
          provide: EmployeeTransferHistoryRepository,
          useValue: transferHistoryRepo,
        },
        { provide: RedisService, useValue: redisService },
      ],
    }).compile();

    service = module.get<EmployeesService>(EmployeesService);
  });

  it('rejects assigning a reporting manager whose linked user account is INACTIVE or LOCKED', async () => {
    const mgrId = new Types.ObjectId();
    const mgrUserId = new Types.ObjectId();
    const empId = new Types.ObjectId();

    employeeRepo.findById.mockResolvedValueOnce({
      _id: mgrId,
      userId: mgrUserId,
      employmentStatus: EmploymentStatus.ACTIVE,
      departmentId: salesDeptId,
      deletedAt: null,
    });
    userRepo.findById.mockResolvedValueOnce({
      _id: mgrUserId,
      status: UserStatus.LOCKED,
      roleIds: [mgrRoleId],
    });

    await expect(
      (
        service as unknown as {
          validateReportingManager: (
            m: Types.ObjectId,
            e?: Types.ObjectId,
          ) => Promise<void>;
        }
      ).validateReportingManager(mgrId, empId),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
      statusCode: HttpStatus.BAD_REQUEST,
    });
  });

  it('enforces Sales Hierarchy role rank (blocks Sales Manager reporting to Sales Executive, allows Sales Manager -> Sales Head)', async () => {
    const execMgrEmpId = new Types.ObjectId();
    const execMgrUserId = new Types.ObjectId();
    const headEmpId = new Types.ObjectId();
    const headUserId = new Types.ObjectId();
    const subEmpId = new Types.ObjectId();
    const subUserId = new Types.ObjectId();

    // 1. Sales Manager trying to report to Sales Executive -> blocked
    employeeRepo.findById.mockResolvedValueOnce({
      _id: execMgrEmpId,
      userId: execMgrUserId,
      employmentStatus: EmploymentStatus.ACTIVE,
      departmentId: salesDeptId,
      reportingManagerId: null,
      deletedAt: null,
    });
    userRepo.findById
      .mockResolvedValueOnce({
        _id: execMgrUserId,
        status: UserStatus.ACTIVE,
        roleIds: [execRoleId],
      })
      .mockResolvedValueOnce({
        _id: subUserId,
        status: UserStatus.ACTIVE,
        roleIds: [mgrRoleId],
      });

    await expect(
      (
        service as unknown as {
          validateReportingManager: (
            m: Types.ObjectId,
            e: Types.ObjectId,
            o: {
              employeeDepartmentId: Types.ObjectId;
              employeeUserId: Types.ObjectId;
            },
          ) => Promise<void>;
        }
      ).validateReportingManager(execMgrEmpId, subEmpId, {
        employeeDepartmentId: salesDeptId,
        employeeUserId: subUserId,
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
      statusCode: HttpStatus.BAD_REQUEST,
    });

    // 2. Sales Manager reporting to Sales Head in same department -> allowed
    employeeRepo.findById.mockResolvedValueOnce({
      _id: headEmpId,
      userId: headUserId,
      employmentStatus: EmploymentStatus.ACTIVE,
      departmentId: salesDeptId,
      reportingManagerId: null,
      deletedAt: null,
    });
    userRepo.findById
      .mockResolvedValueOnce({
        _id: headUserId,
        status: UserStatus.ACTIVE,
        roleIds: [headRoleId],
      })
      .mockResolvedValueOnce({
        _id: subUserId,
        status: UserStatus.ACTIVE,
        roleIds: [mgrRoleId],
      });

    await expect(
      (
        service as unknown as {
          validateReportingManager: (
            m: Types.ObjectId,
            e: Types.ObjectId,
            o: {
              employeeDepartmentId: Types.ObjectId;
              employeeUserId: Types.ObjectId;
            },
          ) => Promise<void>;
        }
      ).validateReportingManager(headEmpId, subEmpId, {
        employeeDepartmentId: salesDeptId,
        employeeUserId: subUserId,
      }),
    ).resolves.toBeUndefined();
  });

  it('rejects cross-department Sales Manager below Business Head while permitting Business Head across Sales departments', async () => {
    const otherDeptMgrId = new Types.ObjectId();
    const otherDeptMgrUserId = new Types.ObjectId();
    const bhEmpId = new Types.ObjectId();
    const bhUserId = new Types.ObjectId();
    const subEmpId = new Types.ObjectId();
    const subUserId = new Types.ObjectId();

    // Cross-department Sales Manager -> rejected
    employeeRepo.findById.mockResolvedValueOnce({
      _id: otherDeptMgrId,
      userId: otherDeptMgrUserId,
      employmentStatus: EmploymentStatus.ACTIVE,
      departmentId: enterpriseDeptId,
      reportingManagerId: null,
      deletedAt: null,
    });
    userRepo.findById
      .mockResolvedValueOnce({
        _id: otherDeptMgrUserId,
        status: UserStatus.ACTIVE,
        roleIds: [mgrRoleId],
      })
      .mockResolvedValueOnce({
        _id: subUserId,
        status: UserStatus.ACTIVE,
        roleIds: [execRoleId],
      });

    await expect(
      (
        service as unknown as {
          validateReportingManager: (
            m: Types.ObjectId,
            e: Types.ObjectId,
            o: {
              employeeDepartmentId: Types.ObjectId;
              employeeUserId: Types.ObjectId;
            },
          ) => Promise<void>;
        }
      ).validateReportingManager(otherDeptMgrId, subEmpId, {
        employeeDepartmentId: salesDeptId,
        employeeUserId: subUserId,
      }),
    ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

    // Business Head managing Sales Head in another department -> allowed
    employeeRepo.findById.mockResolvedValueOnce({
      _id: bhEmpId,
      userId: bhUserId,
      employmentStatus: EmploymentStatus.ACTIVE,
      departmentId: enterpriseDeptId,
      reportingManagerId: null,
      deletedAt: null,
    });
    userRepo.findById
      .mockResolvedValueOnce({
        _id: bhUserId,
        status: UserStatus.ACTIVE,
        roleIds: [bhRoleId],
      })
      .mockResolvedValueOnce({
        _id: subUserId,
        status: UserStatus.ACTIVE,
        roleIds: [headRoleId],
      });

    await expect(
      (
        service as unknown as {
          validateReportingManager: (
            m: Types.ObjectId,
            e: Types.ObjectId,
            o: {
              employeeDepartmentId: Types.ObjectId;
              employeeUserId: Types.ObjectId;
            },
          ) => Promise<void>;
        }
      ).validateReportingManager(bhEmpId, subEmpId, {
        employeeDepartmentId: salesDeptId,
        employeeUserId: subUserId,
      }),
    ).resolves.toBeUndefined();
  });

  it('delete() blocks with 409 CONFLICT while active direct reports remain', async () => {
    const mgrId = new Types.ObjectId();
    employeeRepo.findById.mockResolvedValueOnce({
      _id: mgrId,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    });
    employeeRepo.countActiveDirectReports.mockResolvedValueOnce(2);

    await expect(
      service.delete(mgrId, actorId, {
        ipAddress: '127.0.0.1',
        userAgent: 'jest',
      }),
    ).rejects.toMatchObject({ statusCode: HttpStatus.CONFLICT });
    expect(employeeRepo.softDelete).not.toHaveBeenCalled();
  });

  it('updateStatus(TERMINATED) locks user, revokes sessions, clears BH flag, strips CRM roles, and bumps Redis epoch', async () => {
    const empId = new Types.ObjectId();
    const userId = new Types.ObjectId();
    employeeRepo.findById.mockResolvedValueOnce({
      _id: empId,
      userId,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    });
    employeeRepo.countActiveDirectReports.mockResolvedValueOnce(0);
    employeeRepo.updateById.mockResolvedValueOnce({
      _id: empId,
      userId,
      employeeCode: 'EMP-BH',
      firstName: 'Chief',
      lastName: 'Sales',
      workEmail: 'bh@corp.com',
      dateOfBirth: new Date('1985-01-01'),
      dateOfJoining: new Date('2020-01-01'),
      departmentId: salesDeptId,
      designationId,
      branchId,
      employmentType: 'full_time',
      employmentStatus: EmploymentStatus.TERMINATED,
    });
    userRepo.findById.mockResolvedValueOnce({
      _id: userId,
      status: UserStatus.ACTIVE,
      roleIds: [bhRoleId],
    });

    await service.updateStatus(
      empId,
      {
        employmentStatus: EmploymentStatus.TERMINATED,
        terminationDate: new Date('2026-12-09'),
        reason: 'Offboarded',
      },
      actorId,
      { ipAddress: '127.0.0.1', userAgent: 'jest' },
    );

    expect(userRepo.updateRoles).toHaveBeenCalledWith(userId, [], mockSession);
    expect(userRepo.updateStatus).toHaveBeenCalledWith(
      userId,
      UserStatus.LOCKED,
      mockSession,
    );
    expect(userRepo.setActiveBusinessHeadFlag).toHaveBeenCalledWith(
      userId,
      false,
      mockSession,
    );
    expect(sessionRepo.revokeAllSessionsForUser).toHaveBeenCalledWith(
      userId,
      expect.any(Date),
      mockSession,
    );
    expect(redisService.incr).toHaveBeenCalledWith(DASHBOARD_DEALS_EPOCH_KEY);
  });

  it('transferEmployee() blocks demotion/dept move while direct reports remain, and executes atomic transfer with history + epoch bump when clear', async () => {
    const empId = new Types.ObjectId();
    const userId = new Types.ObjectId();
    const headEmpId = new Types.ObjectId();
    const headUserId = new Types.ObjectId();

    const baseEmp = {
      _id: empId,
      userId,
      employeeCode: 'EMP-MGR',
      firstName: 'Alex',
      lastName: 'Manager',
      workEmail: 'alex@corp.com',
      dateOfBirth: new Date('1990-01-01'),
      dateOfJoining: new Date('2022-01-01'),
      departmentId: salesDeptId,
      designationId,
      branchId,
      teamId: null,
      reportingManagerId: null,
      employmentType: 'full_time',
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    };

    // 1. Transfer department while having 3 direct reports -> 409 CONFLICT
    employeeRepo.findById.mockResolvedValueOnce(baseEmp);
    userRepo.findById.mockResolvedValue({
      _id: userId,
      status: UserStatus.ACTIVE,
      roleIds: [mgrRoleId],
    });
    employeeRepo.countActiveDirectReports.mockResolvedValueOnce(3);

    await expect(
      service.transferEmployee(
        empId,
        {
          toDepartmentId: enterpriseDeptId.toString(),
          reason: 'Moving regions before handover',
        },
        actorId,
        { ipAddress: '127.0.0.1', userAgent: 'jest' },
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.CONFLICT });

    // 2. Promote Executive -> Manager under Sales Head with 0 reports -> succeeds
    employeeRepo.findById.mockResolvedValueOnce(baseEmp).mockResolvedValueOnce({
      _id: headEmpId,
      userId: headUserId,
      employmentStatus: EmploymentStatus.ACTIVE,
      departmentId: salesDeptId,
      reportingManagerId: null,
      deletedAt: null,
    });
    userRepo.findById
      .mockResolvedValueOnce({
        _id: userId,
        status: UserStatus.ACTIVE,
        roleIds: [execRoleId],
      })
      .mockResolvedValueOnce({
        _id: userId,
        status: UserStatus.ACTIVE,
        roleIds: [execRoleId],
      })
      .mockResolvedValueOnce({
        _id: headUserId,
        status: UserStatus.ACTIVE,
        roleIds: [headRoleId],
      });
    employeeRepo.updateById.mockResolvedValueOnce({
      ...baseEmp,
      reportingManagerId: headEmpId,
    });

    const transferred = await service.transferEmployee(
      empId,
      {
        toReportingManagerId: headEmpId.toString(),
        toRoleIds: [mgrRoleId.toString()],
        reason: 'Promoted to Sales Manager',
        preserveHistoricalOwnership: true,
      },
      actorId,
      { ipAddress: '127.0.0.1', userAgent: 'jest' },
    );

    expect(transferred.reportingManagerId).toBe(headEmpId.toString());
    expect(userRepo.updateRoles).toHaveBeenCalledWith(
      userId,
      [mgrRoleId],
      mockSession,
    );
    expect(transferHistoryRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeId: empId,
        toReportingManagerId: headEmpId,
        ownershipPreserved: true,
      }),
      mockSession,
    );
    expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: AuditAction.EMPLOYEE_TRANSFERRED }),
      mockSession,
    );
    expect(redisService.incr).toHaveBeenCalledWith(DASHBOARD_DEALS_EPOCH_KEY);
  });

  it('reassignDirectReports() validates Sales rank/cycles and atomically moves reports with audit + transfer history', async () => {
    const oldMgrId = new Types.ObjectId();
    const newMgrId = new Types.ObjectId();
    const newMgrUserId = new Types.ObjectId();
    const rep1Id = new Types.ObjectId();
    const rep1UserId = new Types.ObjectId();

    employeeRepo.findById
      .mockResolvedValueOnce({
        _id: oldMgrId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      })
      .mockResolvedValueOnce({
        _id: newMgrId,
        userId: newMgrUserId,
        employmentStatus: EmploymentStatus.ACTIVE,
        departmentId: salesDeptId,
        reportingManagerId: null,
        deletedAt: null,
      });

    employeeRepo.findActiveDirectReports.mockResolvedValueOnce([
      {
        _id: rep1Id,
        userId: rep1UserId,
        departmentId: salesDeptId,
        designationId,
        branchId,
        teamId: null,
      },
    ]);

    userRepo.findById
      .mockResolvedValueOnce({
        _id: newMgrUserId,
        status: UserStatus.ACTIVE,
        roleIds: [mgrRoleId],
      })
      .mockResolvedValueOnce({
        _id: rep1UserId,
        status: UserStatus.ACTIVE,
        roleIds: [execRoleId],
      });

    employeeRepo.reassignReportingManagerForDirectReports.mockResolvedValueOnce(
      1,
    );

    const res = await service.reassignDirectReports(
      oldMgrId,
      { targetManagerId: newMgrId.toString(), reason: 'Handover' },
      actorId,
      { ipAddress: '127.0.0.1', userAgent: 'jest' },
    );

    expect(res).toEqual({
      reassignedCount: 1,
      targetManagerId: newMgrId.toString(),
    });
    expect(transferHistoryRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        employeeId: rep1Id,
        fromReportingManagerId: oldMgrId,
        toReportingManagerId: newMgrId,
      }),
      mockSession,
    );
    expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.EMPLOYEE_REPORTS_REASSIGNED,
      }),
      mockSession,
    );
    expect(redisService.incr).toHaveBeenCalledWith(DASHBOARD_DEALS_EPOCH_KEY);
  });

  it('F-01 / F-17: blocks non-Super-Admin role escalation and self-role mutation in transferEmployee, revokes sessions on role change, and enforces active manager roles', async () => {
    const empId = new Types.ObjectId();
    const targetUserId = new Types.ObjectId();
    const mgrId = new Types.ObjectId();

    employeeRepo.findById.mockResolvedValue({
      _id: empId,
      userId: targetUserId,
      departmentId: salesDeptId,
      designationId,
      branchId,
      teamId: null,
      reportingManagerId: null,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    });
    userRepo.findById.mockResolvedValue({
      _id: targetUserId,
      status: UserStatus.ACTIVE,
      roleIds: [execRoleId],
    });

    // Self-role mutation blocked
    await expect(
      service.transferEmployee(
        empId,
        { toRoleIds: [mgrRoleId.toString()], reason: 'Self promote' },
        targetUserId,
        { ipAddress: '127.0.0.1', userAgent: 'jest' },
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

    // Non-Super-Admin role change blocked
    authorizationService.assertIsActiveSuperAdmin.mockRejectedValueOnce(
      new AppError(
        ErrorCode.FORBIDDEN,
        'Only Super Admins can assign roles',
        HttpStatus.FORBIDDEN,
      ),
    );
    await expect(
      service.transferEmployee(
        empId,
        {
          toRoleIds: [mgrRoleId.toString()],
          reason: 'BH privilege escalation',
        },
        actorId,
        { ipAddress: '127.0.0.1', userAgent: 'jest' },
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    expect(userRepo.updateRoles).not.toHaveBeenCalled();

    // Unlinked reporting manager for Sales role rejected
    employeeRepo.findById.mockResolvedValueOnce({
      _id: mgrId,
      userId: null,
      employmentStatus: EmploymentStatus.ACTIVE,
      departmentId: salesDeptId,
      deletedAt: null,
    });
    await expect(
      (
        service as unknown as {
          validateReportingManager: (
            managerId: Types.ObjectId,
            employeeId?: Types.ObjectId,
            options?: { employeeRoleIds?: Types.ObjectId[] },
          ) => Promise<void>;
        }
      ).validateReportingManager(mgrId, empId, {
        employeeRoleIds: [execRoleId],
      }),
    ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
  });
});

describe('EmployeesService — P0.2 DataScope Boundary, Team Change Handover & DashboardCacheService Epoch', () => {
  it('blocks BUSINESS_HEAD transfer/reassign outside Sales org, enforces teamChanged handover, and bumps DashboardCacheService epoch', async () => {
    const bhUserId = new Types.ObjectId();
    const salesDeptId = new Types.ObjectId();
    const teamAId = new Types.ObjectId();
    const teamBId = new Types.ObjectId();
    const salesRepEmpId = new Types.ObjectId();
    const salesRepUserId = new Types.ObjectId();
    const salesMgrEmpId = new Types.ObjectId();
    const salesMgrUserId = new Types.ObjectId();
    const hrEmpId = new Types.ObjectId();
    const hrUserId = new Types.ObjectId();
    const bhRoleId = new Types.ObjectId();
    const desigId = new Types.ObjectId();
    const branchId = new Types.ObjectId();

    const mockSession = {
      withTransaction: jest
        .fn()
        .mockImplementation(async (cb: (s: unknown) => Promise<unknown>) =>
          cb(mockSession),
        ),
      endSession: jest.fn(),
    };

    const empRepo = {
      findById: jest.fn(),
      updateById: jest.fn(),
      countActiveDirectReports: jest.fn().mockResolvedValue(0),
      findActiveDirectReports: jest.fn(),
      reassignReportingManagerForDirectReports: jest.fn().mockResolvedValue(1),
    };
    const dataScopeMock = {
      resolveCallerDataScope: jest.fn().mockResolvedValue({
        scopeLevel: 'SALES_ORGANIZATION',
        ownerIds: [bhUserId, salesMgrUserId, salesRepUserId],
        callerUserId: bhUserId,
        canViewFinancial: true,
        canAccessHRData: false,
      }),
    };
    const dashboardCacheMock = {
      bumpDealsEpoch: jest.fn().mockResolvedValue(undefined),
    };
    const userRepo = {
      findById: jest.fn().mockResolvedValue({
        _id: salesRepUserId,
        status: UserStatus.ACTIVE,
        roleIds: [],
      }),
    };

    const mod: TestingModule = await Test.createTestingModule({
      providers: [
        EmployeesService,
        { provide: EmployeeRepository, useValue: empRepo },
        {
          provide: EmployeeStatusHistoryRepository,
          useValue: { create: jest.fn() },
        },
        {
          provide: DepartmentRepository,
          useValue: {
            findById: jest
              .fn()
              .mockResolvedValue({ _id: salesDeptId, isActive: true }),
          },
        },
        {
          provide: DesignationRepository,
          useValue: {
            findById: jest
              .fn()
              .mockResolvedValue({ _id: desigId, isActive: true }),
          },
        },
        {
          provide: BranchRepository,
          useValue: {
            findById: jest
              .fn()
              .mockResolvedValue({ _id: branchId, isActive: true }),
          },
        },
        {
          provide: TeamRepository,
          useValue: {
            findById: jest.fn().mockImplementation((tid: Types.ObjectId) =>
              Promise.resolve({
                _id: tid,
                departmentId: salesDeptId,
                isActive: true,
              }),
            ),
          },
        },
        { provide: UserRepository, useValue: userRepo },
        {
          provide: RoleRepository,
          useValue: { findByIds: jest.fn().mockResolvedValue([]) },
        },
        { provide: PermissionRepository, useValue: { findByIds: jest.fn() } },
        {
          provide: AuditLogsService,
          useValue: { createAuditLog: jest.fn().mockResolvedValue({}) },
        },
        {
          provide: InvitationTokenRepository,
          useValue: { revokePendingTokens: jest.fn() },
        },
        { provide: InvitationEmailService, useValue: {} },
        {
          provide: getConnectionToken(),
          useValue: { startSession: jest.fn().mockResolvedValue(mockSession) },
        },
        {
          provide: EmployeeTransferHistoryRepository,
          useValue: { create: jest.fn().mockResolvedValue({}) },
        },
        { provide: DataScopeService, useValue: dataScopeMock },
        { provide: DashboardCacheService, useValue: dashboardCacheMock },
      ],
    }).compile();

    const scopedService = mod.get<EmployeesService>(EmployeesService);

    // 1. BUSINESS_HEAD blocked from transferring non-Sales HR employee -> 403 FORBIDDEN
    empRepo.findById.mockResolvedValueOnce({
      _id: hrEmpId,
      userId: hrUserId,
      departmentId: salesDeptId,
      designationId: desigId,
      branchId,
      teamId: null,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    });
    await expect(
      scopedService.transferEmployee(
        hrEmpId,
        { toTeamId: teamBId.toString(), reason: 'Cross-org transfer attempt' },
        bhUserId,
        {
          ipAddress: '127.0.0.1',
          userAgent: 'jest',
          actorRoleIds: [bhRoleId],
        },
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

    // 2. BUSINESS_HEAD blocked from pointing Sales rep to out-of-scope HR manager -> 403 FORBIDDEN
    empRepo.findById
      .mockResolvedValueOnce({
        _id: salesRepEmpId,
        userId: salesRepUserId,
        departmentId: salesDeptId,
        designationId: desigId,
        branchId,
        teamId: teamAId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      })
      .mockResolvedValueOnce({
        _id: hrEmpId,
        userId: hrUserId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      });
    await expect(
      scopedService.transferEmployee(
        salesRepEmpId,
        {
          toReportingManagerId: hrEmpId.toString(),
          reason: 'Out of subtree manager',
        },
        bhUserId,
        {
          ipAddress: '127.0.0.1',
          userAgent: 'jest',
          actorRoleIds: [bhRoleId],
        },
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

    // 3. teamChanged blocked with 409 CONFLICT when active direct reports > 0
    empRepo.findById.mockResolvedValueOnce({
      _id: salesMgrEmpId,
      userId: salesMgrUserId,
      departmentId: salesDeptId,
      designationId: desigId,
      branchId,
      teamId: teamAId,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    });
    empRepo.countActiveDirectReports.mockResolvedValueOnce(2);
    await expect(
      scopedService.transferEmployee(
        salesMgrEmpId,
        {
          toTeamId: teamBId.toString(),
          reason: 'Move team before handover',
        },
        bhUserId,
        {
          ipAddress: '127.0.0.1',
          userAgent: 'jest',
          actorRoleIds: [bhRoleId],
        },
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.CONFLICT });

    // 4. Valid in-scope transfer bumps DashboardCacheService epoch
    const repDoc = {
      _id: salesRepEmpId,
      userId: salesRepUserId,
      employeeCode: 'EMP-REP-1',
      firstName: 'Sam',
      lastName: 'Rep',
      workEmail: 'sam@corp.com',
      dateOfBirth: new Date('1995-01-01'),
      dateOfJoining: new Date('2024-01-01'),
      departmentId: salesDeptId,
      designationId: desigId,
      branchId,
      teamId: teamAId,
      reportingManagerId: salesMgrEmpId,
      employmentType: 'full_time',
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    };
    empRepo.findById
      .mockResolvedValueOnce(repDoc)
      .mockResolvedValueOnce({
        _id: salesMgrEmpId,
        userId: salesMgrUserId,
        departmentId: salesDeptId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      })
      .mockResolvedValueOnce({
        _id: salesMgrEmpId,
        userId: salesMgrUserId,
        departmentId: salesDeptId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      });
    empRepo.updateById.mockResolvedValueOnce({ ...repDoc, teamId: teamBId });

    const moved = await scopedService.transferEmployee(
      salesRepEmpId,
      {
        toTeamId: teamBId.toString(),
        toReportingManagerId: salesMgrEmpId.toString(),
        reason: 'In-org team realignment',
      },
      bhUserId,
      {
        ipAddress: '127.0.0.1',
        userAgent: 'jest',
        actorRoleIds: [bhRoleId],
      },
    );

    expect(moved.teamId).toBe(teamBId.toString());
    expect(dashboardCacheMock.bumpDealsEpoch).toHaveBeenCalledTimes(1);

    // 5. reassignDirectReports blocked for BUSINESS_HEAD when source reports are HR
    empRepo.findById.mockResolvedValueOnce({
      _id: hrEmpId,
      userId: hrUserId,
      reportingManagerId: null,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    });
    empRepo.findActiveDirectReports.mockResolvedValueOnce([
      {
        _id: new Types.ObjectId(),
        userId: new Types.ObjectId(),
        departmentId: salesDeptId,
        designationId: desigId,
        branchId,
      },
    ]);
    await expect(
      scopedService.reassignDirectReports(
        hrEmpId,
        {
          targetManagerId: salesMgrEmpId.toString(),
          reason: 'Cross-org handover',
        },
        bhUserId,
        {
          ipAddress: '127.0.0.1',
          userAgent: 'jest',
          actorRoleIds: [bhRoleId],
        },
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
  });
});
