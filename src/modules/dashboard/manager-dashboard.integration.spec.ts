/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return */
import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { ManagerDashboardController } from './controllers/manager-dashboard.controller';
import { ManagerDashboardService } from './services/manager-dashboard.service';
import { PermissionsGuard } from '../authorization/guards/permissions.guard';
import { HrmsAccessGuard } from '../employees/guards/hrms-access.guard';
import { AuthorizationService } from '../authorization/authorization.service';
import { EmployeeRepository } from '../employees/repositories/employee.repository';
import { EmployeesService } from '../employees/employees.service';
import { AttendanceService } from '../attendance/services/attendance.service';
import { AttendanceRegularizationRepository } from '../attendance/repositories/attendance-regularization.repository';
import { WorkModeRequestRepository } from '../attendance/repositories/work-mode-request.repository';
import { LeavesService } from '../leaves/services/leaves.service';
import { CompOffService } from '../leaves/services/comp-off.service';
import { ExpensesService } from '../expenses/services/expenses.service';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import { EmploymentStatus } from '../employees/constants/employee.constant';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';

describe('Manager Dashboard Integration & Security (GET /api/v1/dashboard/manager)', () => {
  let controller: ManagerDashboardController;
  let permissionsGuard: PermissionsGuard;
  let hrmsAccessGuard: HrmsAccessGuard;

  const managerUserId = new Types.ObjectId();
  const managerEmpId = new Types.ObjectId();
  const roleId = new Types.ObjectId();

  const mockEmployeeRepo = {
    findByUserId: jest.fn(),
    findSoftDeletedByUserId: jest.fn(),
    findActiveByReportingManager: jest.fn(),
    hasDirectReports: jest.fn(),
    findDirectReportsPaginated: jest.fn(),
    findDistinctDirectReportDepartmentIds: jest.fn(),
    findDirectReportProfileById: jest.fn(),
  };

  const mockAuthorizationService = {
    hasPermissions: jest.fn(),
    hasAnyPermission: jest.fn(),
    resolveUserAuthContext: jest.fn(),
  };

  const mockEmployeesService = {
    getDirectReportOverview: jest.fn(),
  };

  const mockAttendanceService = {
    getTeamTodayAttendanceSummary: jest.fn(),
  };

  const mockRegularizationRepo = {
    countPendingByEmployees: jest.fn(),
  };

  const mockWorkModeRepo = {
    countPendingByEmployees: jest.fn(),
  };

  const mockLeavesService = {
    getPendingTeamLeaveCount: jest.fn(),
  };

  const mockCompOffService = {
    getPendingTeamCompOffCount: jest.fn(),
  };

  const mockExpensesService = {
    getPendingManagerExpenseCount: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ManagerDashboardController],
      providers: [
        ManagerDashboardService,
        Reflector,
        PermissionsGuard,
        HrmsAccessGuard,
        { provide: EmployeeRepository, useValue: mockEmployeeRepo },
        { provide: AuthorizationService, useValue: mockAuthorizationService },
        { provide: EmployeesService, useValue: mockEmployeesService },
        { provide: AttendanceService, useValue: mockAttendanceService },
        {
          provide: AttendanceRegularizationRepository,
          useValue: mockRegularizationRepo,
        },
        { provide: WorkModeRequestRepository, useValue: mockWorkModeRepo },
        { provide: LeavesService, useValue: mockLeavesService },
        { provide: CompOffService, useValue: mockCompOffService },
        { provide: ExpensesService, useValue: mockExpensesService },
      ],
    }).compile();

    controller = module.get<ManagerDashboardController>(
      ManagerDashboardController,
    );
    permissionsGuard = module.get<PermissionsGuard>(PermissionsGuard);
    hrmsAccessGuard = module.get<HrmsAccessGuard>(HrmsAccessGuard);
  });

  const createContext = (handler: any) => {
    const request = {
      user: {
        userId: managerUserId,
        roleIds: [roleId],
        sessionId: new Types.ObjectId(),
      },
    } as unknown as AuthenticatedRequest;

    return {
      request,
      executionContext: {
        getHandler: () => handler,
        getClass: () => ManagerDashboardController,
        switchToHttp: () => ({
          getRequest: () => request,
        }),
      } as any,
    };
  };

  it('permits an ACTIVE manager with manager permissions and active direct reports end-to-end', async () => {
    mockAuthorizationService.hasAnyPermission.mockResolvedValue(true);
    mockEmployeeRepo.findByUserId.mockResolvedValue({
      _id: managerEmpId,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    });
    mockEmployeesService.getDirectReportOverview.mockResolvedValue({
      totalDirectReports: 2,
      activeTeamMembers: 1,
      pendingApprovalEmployees: 1,
      separatedEmployees: 0,
    });
    const reportEmp = { _id: new Types.ObjectId() };
    mockEmployeeRepo.findActiveByReportingManager.mockResolvedValue([
      reportEmp,
    ]);
    mockAuthorizationService.resolveUserAuthContext.mockResolvedValue({
      roles: [],
      permissions: [
        PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
        PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
      ],
      access: {
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      },
    });
    mockAttendanceService.getTeamTodayAttendanceSummary.mockResolvedValue({
      attendanceDate: '2026-12-22',
      activeTeamMembers: 1,
      eligibleTeamMembers: 1,
      present: 1,
      currentlyCheckedIn: 1,
      onBreak: 0,
      late: 0,
      onLeave: 0,
      absent: 0,
      incomplete: 0,
      notCheckedIn: 0,
      weeklyOffOrHoliday: 0,
      evaluatedAt: '2026-12-22T06:00:00.000Z',
      semantics: {
        presentIncludesLate: true,
        lateIsOverlapCount: true,
        overlappingMetrics: ['late', 'currentlyCheckedIn', 'onBreak'],
        mutuallyExclusiveStates: [
          'present',
          'incomplete',
          'absent',
          'onLeave',
          'weeklyOffOrHoliday',
          'notCheckedIn',
        ],
      },
    });
    mockLeavesService.getPendingTeamLeaveCount.mockResolvedValue(2);

    const { request, executionContext } = createContext(controller.getOverview);

    expect(await permissionsGuard.canActivate(executionContext)).toBe(true);
    expect(await hrmsAccessGuard.canActivate(executionContext)).toBe(true);

    const response = await controller.getOverview(request);
    expect(response.success).toBe(true);
    expect(response.data.teamOverview.totalDirectReports).toBe(2);
    expect(response.data.teamOverview.activeTeamMembers).toBe(1);
    expect(response.data.pendingApprovals.leaveRequests).toBe(2);
    expect(response.data.pendingApprovals.expenseApprovals).toBeNull();
  });

  it('rejects pure ESS user (no manager permissions) at PermissionsGuard before reaching service', async () => {
    mockAuthorizationService.hasAnyPermission.mockResolvedValue(false);

    const { executionContext } = createContext(controller.getOverview);

    await expect(
      permissionsGuard.canActivate(executionContext),
    ).rejects.toMatchObject({
      statusCode: HttpStatus.FORBIDDEN,
    });
  });

  it('rejects RESIGNED manager at HrmsAccessGuard before reaching service', async () => {
    mockAuthorizationService.hasAnyPermission.mockResolvedValue(true);
    mockEmployeeRepo.findByUserId.mockResolvedValue({
      _id: managerEmpId,
      employmentStatus: EmploymentStatus.RESIGNED,
      deletedAt: null,
    });

    const { executionContext } = createContext(controller.getOverview);

    await expect(permissionsGuard.canActivate(executionContext)).resolves.toBe(
      true,
    );
    await expect(
      hrmsAccessGuard.canActivate(executionContext),
    ).rejects.toMatchObject({
      statusCode: HttpStatus.FORBIDDEN,
    });
  });

  it('rejects standalone HR user (attendance.approve + ACTIVE) who has 0 direct reports with 403 FORBIDDEN', async () => {
    mockAuthorizationService.hasAnyPermission.mockResolvedValue(true);
    mockEmployeeRepo.findByUserId.mockResolvedValue({
      _id: managerEmpId,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    });
    mockEmployeesService.getDirectReportOverview.mockResolvedValue({
      totalDirectReports: 0,
      activeTeamMembers: 0,
      pendingApprovalEmployees: 0,
      separatedEmployees: 0,
    });
    mockEmployeeRepo.findActiveByReportingManager.mockResolvedValue([]);
    mockAuthorizationService.resolveUserAuthContext.mockResolvedValue({
      roles: [],
      permissions: [PermissionKeys.ATTENDANCE_APPROVE],
      access: {
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      },
    });

    const { request, executionContext } = createContext(controller.getOverview);
    expect(await permissionsGuard.canActivate(executionContext)).toBe(true);
    expect(await hrmsAccessGuard.canActivate(executionContext)).toBe(true);

    await expect(controller.getOverview(request)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
      statusCode: HttpStatus.FORBIDDEN,
    });
  });

  it('rejects leave-approval-only users from GET /dashboard/manager/attendance/today/employees at PermissionsGuard', async () => {
    mockAuthorizationService.hasAnyPermission.mockResolvedValue(false);

    const { executionContext } = createContext(
      controller.getTodayTeamAttendanceEmployees,
    );

    await expect(
      permissionsGuard.canActivate(executionContext),
    ).rejects.toMatchObject({
      statusCode: HttpStatus.FORBIDDEN,
    });
  });

  it('rejects ordinary ESS users from GET /dashboard/manager/team and /team/:employeeId at PermissionsGuard', async () => {
    mockAuthorizationService.hasAnyPermission.mockResolvedValue(false);

    for (const handler of [
      controller.getMyTeam,
      controller.getMyTeamMemberProfile,
    ]) {
      const { executionContext } = createContext(handler);
      await expect(
        permissionsGuard.canActivate(executionContext),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.FORBIDDEN,
      });
    }
  });

  it('allows manager without leave_calendar.view_team (e.g. leave_requests.approve only) to fetch /dashboard/manager/team even with separated-only direct reports', async () => {
    mockAuthorizationService.hasAnyPermission.mockResolvedValue(true);
    mockEmployeeRepo.findByUserId.mockResolvedValue({
      _id: managerEmpId,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    });
    mockEmployeeRepo.hasDirectReports.mockResolvedValue(true);
    mockEmployeeRepo.findDirectReportsPaginated.mockResolvedValue({
      data: [],
      meta: {
        page: 1,
        limit: 25,
        total: 0,
        totalPages: 0,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    });
    mockEmployeeRepo.findDistinctDirectReportDepartmentIds.mockResolvedValue(
      [],
    );

    const { request, executionContext } = createContext(controller.getMyTeam);
    expect(await permissionsGuard.canActivate(executionContext)).toBe(true);
    expect(await hrmsAccessGuard.canActivate(executionContext)).toBe(true);

    const res = await controller.getMyTeam({ page: 1, limit: 25 }, request);
    expect(res.success).toBe(true);
    expect(res.data.items).toEqual([]);
  });
});
