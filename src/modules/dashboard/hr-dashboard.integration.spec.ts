/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return */
import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { HrDashboardController } from './controllers/hr-dashboard.controller';
import { HrDashboardService } from './services/hr-dashboard.service';
import { EmployeesService } from '../employees/employees.service';
import { AttendanceService } from '../attendance/services/attendance.service';
import { LeavesService } from '../leaves/services/leaves.service';
import { PayrollPeriodRepository } from '../payroll-periods/repositories/payroll-period.repository';
import { ExpensesService } from '../expenses/services/expenses.service';
import { EmployeeRepository } from '../employees/repositories/employee.repository';
import { PermissionsGuard } from '../authorization/guards/permissions.guard';
import { HrmsAccessGuard } from '../employees/guards/hrms-access.guard';
import { AuthorizationService } from '../authorization/authorization.service';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import {
  PayrollPeriodStatus,
  PayrollProcessingStatus,
} from '../payroll-periods/constants/payroll-period.constant';
import { EmploymentStatus } from '../employees/constants/employee.constant';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';

describe('HR Dashboard Integration & Security (GET /api/v1/dashboard/hr)', () => {
  let controller: HrDashboardController;
  let permissionsGuard: PermissionsGuard;
  let hrmsAccessGuard: HrmsAccessGuard;

  const mockUserId = new Types.ObjectId();
  const mockRoleId = new Types.ObjectId();

  const mockEmployeeRepo = {
    findByUserId: jest.fn(),
  };

  const mockAuthorizationService = {
    hasPermissions: jest.fn(),
  };

  const mockEmployeesService = {
    getEmploymentStatusSummary: jest.fn(),
    getOnboardingOverviewSummary: jest.fn(),
    assertHrDirectoryAccessForActor: jest.fn(),
  };

  const mockAttendanceService = {
    getTodayOrgAttendanceSummary: jest.fn(),
    getPendingOrgRegularizationCount: jest.fn(),
  };

  const mockLeavesService = {
    getLeaveOverviewSummary: jest.fn(),
  };

  const mockPayrollPeriodRepository = {
    findList: jest.fn(),
  };

  const mockExpensesService = {
    getOrgExpenseSummary: jest.fn(),
  };

  const mockHrDashboardData = {
    employeeOverview: {
      totalEmployees: 50,
      active: 45,
      probation: 3,
      noticePeriod: 2,
      pendingApproval: 0,
      resigned: 0,
      terminated: 0,
    },
    todayAttendance: {
      attendanceDate: '2026-11-30',
      present: 40,
      currentlyCheckedIn: 35,
      onBreak: 2,
      onLeave: 3,
      absentFinalized: 0,
      notCheckedIn: 5,
      late: 2,
    },
    leaveOverview: {
      pendingApprovals: 2,
      approvedThisMonth: 15,
      rejectedThisMonth: 1,
    },
    onboardingOverview: {
      awaitingHrApproval: 1,
      inProgress: 3,
      completed: 10,
      pendingInvite: 2,
    },
    payrollOverview: {
      periodId: new Types.ObjectId().toString(),
      periodCode: 'PAY-2026-11',
      periodName: 'November 2026 Payroll',
      year: 2026,
      month: 11,
      status: PayrollPeriodStatus.COMPLETED,
      processingStatus: PayrollProcessingStatus.COMPLETED,
      totalEligibleEmployees: 48,
    },
    expenseOverview: {
      pendingManagerApprovals: 3,
      pendingHrApprovals: 2,
      approved: 8,
      paid: 20,
      totalPendingReimbursementAmount: '35000.00',
      currency: 'INR',
      pendingReimbursementsByCurrency: [
        { currency: 'INR', amount: '35000.00' },
        { currency: 'USD', amount: '250.00' },
      ],
    },
    pendingRegularizations: 4,
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockEmployeesService.assertHrDirectoryAccessForActor.mockResolvedValue(
      undefined,
    );

    const module: TestingModule = await Test.createTestingModule({
      controllers: [HrDashboardController],
      providers: [
        HrDashboardService,
        Reflector,
        PermissionsGuard,
        HrmsAccessGuard,
        { provide: EmployeeRepository, useValue: mockEmployeeRepo },
        { provide: AuthorizationService, useValue: mockAuthorizationService },
        { provide: EmployeesService, useValue: mockEmployeesService },
        { provide: AttendanceService, useValue: mockAttendanceService },
        { provide: LeavesService, useValue: mockLeavesService },
        {
          provide: PayrollPeriodRepository,
          useValue: mockPayrollPeriodRepository,
        },
        { provide: ExpensesService, useValue: mockExpensesService },
      ],
    }).compile();

    controller = module.get<HrDashboardController>(HrDashboardController);
    permissionsGuard = module.get<PermissionsGuard>(PermissionsGuard);
    hrmsAccessGuard = module.get<HrmsAccessGuard>(HrmsAccessGuard);
  });

  const createMockRequest = (
    userId: Types.ObjectId = mockUserId,
    roleIds: Types.ObjectId[] = [mockRoleId],
  ): AuthenticatedRequest =>
    ({
      user: {
        userId,
        roleIds,
        sessionId: new Types.ObjectId(),
      },
    }) as unknown as AuthenticatedRequest;

  const createMockContext = (
    userId: Types.ObjectId = mockUserId,
    roleIds: Types.ObjectId[] = [mockRoleId],
    request: AuthenticatedRequest = createMockRequest(userId, roleIds),
  ) => {
    return {
      getHandler: () => controller.getHrDashboard,
      getClass: () => HrDashboardController,
      switchToHttp: () => ({
        getRequest: () => request,
      }),
    } as any;
  };

  describe('Authorization and Guard Enforcement', () => {
    it('allows access for an HR user with employees.view permission and an ACTIVE employee profile', async () => {
      mockAuthorizationService.hasPermissions.mockResolvedValue(true);
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: new Types.ObjectId(),
        employmentStatus: EmploymentStatus.ACTIVE,
      });

      const req = createMockRequest();
      const context = createMockContext(mockUserId, [mockRoleId], req);

      const permAllowed = await permissionsGuard.canActivate(context);
      expect(permAllowed).toBe(true);
      expect(mockAuthorizationService.hasPermissions).toHaveBeenCalledWith(
        [mockRoleId],
        [PermissionKeys.EMPLOYEES_VIEW],
      );

      const hrmsAllowed = await hrmsAccessGuard.canActivate(context);
      expect(hrmsAllowed).toBe(true);

      mockEmployeesService.getEmploymentStatusSummary.mockResolvedValue(
        mockHrDashboardData.employeeOverview,
      );
      mockAttendanceService.getTodayOrgAttendanceSummary.mockResolvedValue(
        mockHrDashboardData.todayAttendance,
      );
      mockAttendanceService.getPendingOrgRegularizationCount.mockResolvedValue(
        mockHrDashboardData.pendingRegularizations,
      );
      mockLeavesService.getLeaveOverviewSummary.mockResolvedValue(
        mockHrDashboardData.leaveOverview,
      );
      mockEmployeesService.getOnboardingOverviewSummary.mockResolvedValue(
        mockHrDashboardData.onboardingOverview,
      );
      mockPayrollPeriodRepository.findList.mockResolvedValue({
        data: [
          {
            _id: new Types.ObjectId(
              mockHrDashboardData.payrollOverview.periodId,
            ),
            periodCode: mockHrDashboardData.payrollOverview.periodCode,
            periodName: mockHrDashboardData.payrollOverview.periodName,
            year: mockHrDashboardData.payrollOverview.year,
            month: mockHrDashboardData.payrollOverview.month,
            status: mockHrDashboardData.payrollOverview.status,
            processing: {
              processingStatus:
                mockHrDashboardData.payrollOverview.processingStatus,
              totalEligibleEmployees:
                mockHrDashboardData.payrollOverview.totalEligibleEmployees,
            },
          },
        ],
        meta: { total: 1 },
      });
      mockExpensesService.getOrgExpenseSummary.mockResolvedValue(
        mockHrDashboardData.expenseOverview,
      );

      const response = await controller.getHrDashboard(req);
      expect(
        mockEmployeesService.assertHrDirectoryAccessForActor,
      ).toHaveBeenCalledWith(req.user);
      expect(response.success).toBe(true);
      expect(response.data.employeeOverview.totalEmployees).toBe(50);
      expect(response.data.expenseOverview.currency).toBe('INR');
    });

    it('rejects unauthenticated requests with 401 UNAUTHORIZED', async () => {
      await expect(controller.getHrDashboard(undefined)).rejects.toMatchObject({
        code: ErrorCode.UNAUTHORIZED,
        statusCode: HttpStatus.UNAUTHORIZED,
      });
      expect(
        mockEmployeesService.assertHrDirectoryAccessForActor,
      ).not.toHaveBeenCalled();
    });

    it('rejects CRM Business Head or attendance.resolve_all-only caller holding employees.view with 403 FORBIDDEN', async () => {
      mockAuthorizationService.hasPermissions.mockResolvedValue(true);
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: new Types.ObjectId(),
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      mockEmployeesService.assertHrDirectoryAccessForActor.mockRejectedValue(
        new AppError(
          ErrorCode.FORBIDDEN,
          'HR directory access required',
          HttpStatus.FORBIDDEN,
        ),
      );

      const req = createMockRequest();
      const context = createMockContext(mockUserId, [mockRoleId], req);
      expect(await permissionsGuard.canActivate(context)).toBe(true);
      expect(await hrmsAccessGuard.canActivate(context)).toBe(true);

      await expect(controller.getHrDashboard(req)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(
        mockEmployeesService.getEmploymentStatusSummary,
      ).not.toHaveBeenCalled();
    });

    it('allows access for a Super Admin user who has no linked employee record (system administrator)', async () => {
      mockAuthorizationService.hasPermissions.mockResolvedValue(true);
      mockEmployeeRepo.findByUserId.mockResolvedValue(null);

      const req = createMockRequest();
      const context = createMockContext(mockUserId, [mockRoleId], req);

      const permAllowed = await permissionsGuard.canActivate(context);
      expect(permAllowed).toBe(true);

      const hrmsAllowed = await hrmsAccessGuard.canActivate(context);
      expect(hrmsAllowed).toBe(true);

      mockEmployeesService.getEmploymentStatusSummary.mockResolvedValue(
        mockHrDashboardData.employeeOverview,
      );
      mockAttendanceService.getTodayOrgAttendanceSummary.mockResolvedValue(
        mockHrDashboardData.todayAttendance,
      );
      mockAttendanceService.getPendingOrgRegularizationCount.mockResolvedValue(
        mockHrDashboardData.pendingRegularizations,
      );
      mockLeavesService.getLeaveOverviewSummary.mockResolvedValue(
        mockHrDashboardData.leaveOverview,
      );
      mockEmployeesService.getOnboardingOverviewSummary.mockResolvedValue(
        mockHrDashboardData.onboardingOverview,
      );
      mockPayrollPeriodRepository.findList.mockResolvedValue({
        data: [],
        meta: { total: 0 },
      });
      mockExpensesService.getOrgExpenseSummary.mockResolvedValue(
        mockHrDashboardData.expenseOverview,
      );

      const response = await controller.getHrDashboard(req);
      expect(response.success).toBe(true);
    });

    it('rejects access with FORBIDDEN if the user lacks employees.view permission', async () => {
      mockAuthorizationService.hasPermissions.mockResolvedValue(false);

      const context = createMockContext();

      await expect(permissionsGuard.canActivate(context)).rejects.toThrow(
        AppError,
      );
      await expect(permissionsGuard.canActivate(context)).rejects.toMatchObject(
        {
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        },
      );
    });

    it('rejects access with FORBIDDEN via HrmsAccessGuard if caller has a TERMINATED employee record', async () => {
      mockAuthorizationService.hasPermissions.mockResolvedValue(true);
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: new Types.ObjectId(),
        employmentStatus: EmploymentStatus.TERMINATED,
      });

      const context = createMockContext();

      await expect(hrmsAccessGuard.canActivate(context)).rejects.toThrow(
        AppError,
      );
      await expect(hrmsAccessGuard.canActivate(context)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('rejects access with FORBIDDEN via HrmsAccessGuard if caller has a RESIGNED employee record', async () => {
      mockAuthorizationService.hasPermissions.mockResolvedValue(true);
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: new Types.ObjectId(),
        employmentStatus: EmploymentStatus.RESIGNED,
      });

      const context = createMockContext();

      await expect(hrmsAccessGuard.canActivate(context)).rejects.toThrow(
        AppError,
      );
      await expect(hrmsAccessGuard.canActivate(context)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });
  });

  describe('Data Integrity & Precision', () => {
    it('returns empty/zero states without errors when no database records exist', async () => {
      mockEmployeesService.getEmploymentStatusSummary.mockResolvedValue({
        totalEmployees: 0,
        active: 0,
        probation: 0,
        noticePeriod: 0,
        pendingApproval: 0,
        resigned: 0,
        terminated: 0,
      });
      mockAttendanceService.getTodayOrgAttendanceSummary.mockResolvedValue({
        attendanceDate: '2026-11-30',
        present: 0,
        currentlyCheckedIn: 0,
        onBreak: 0,
        late: 0,
        onLeave: 0,
        absentFinalized: 0,
        notCheckedIn: 0,
      });
      mockAttendanceService.getPendingOrgRegularizationCount.mockResolvedValue(
        0,
      );
      mockLeavesService.getLeaveOverviewSummary.mockResolvedValue({
        pendingApprovals: 0,
        approvedThisMonth: 0,
        rejectedThisMonth: 0,
      });
      mockEmployeesService.getOnboardingOverviewSummary.mockResolvedValue({
        awaitingHrApproval: 0,
        inProgress: 0,
        completed: 0,
        pendingInvite: 0,
      });
      mockPayrollPeriodRepository.findList.mockResolvedValue({
        data: [],
        meta: { total: 0 },
      });
      mockExpensesService.getOrgExpenseSummary.mockResolvedValue({
        pendingManagerApprovals: 0,
        pendingHrApprovals: 0,
        approved: 0,
        paid: 0,
        totalPendingReimbursementAmount: '0.00',
        currency: 'INR',
      });

      const response = await controller.getHrDashboard(createMockRequest());
      expect(response.success).toBe(true);
      expect(response.data.payrollOverview).toBeNull();
      expect(response.data.employeeOverview.totalEmployees).toBe(0);
      expect(response.data.todayAttendance.late).toBe(0);
      expect(response.data.pendingRegularizations).toBe(0);
      expect(
        response.data.expenseOverview.totalPendingReimbursementAmount,
      ).toBe('0.00');
    });
  });
});
