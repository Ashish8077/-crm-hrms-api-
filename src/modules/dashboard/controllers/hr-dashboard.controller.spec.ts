/* eslint-disable @typescript-eslint/unbound-method */
import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { HrDashboardController } from './hr-dashboard.controller';
import { HrDashboardService } from '../services/hr-dashboard.service';
import { EmployeesService } from '../../employees/employees.service';
import { REQUIRE_PERMISSIONS_KEY } from '../../../common/decorators/require-permissions.decorator';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import type { AuthenticatedRequest } from '../../auth/types/auth-request.type';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import {
  PayrollPeriodStatus,
  PayrollProcessingStatus,
} from '../../payroll-periods/constants/payroll-period.constant';

describe('HrDashboardController', () => {
  let controller: HrDashboardController;
  let reflector: Reflector;

  const mockHrDashboardService = {
    getHrDashboard: jest.fn(),
  };

  const mockEmployeesService = {
    assertHrDirectoryAccessForActor: jest.fn().mockResolvedValue(undefined),
  };

  const makeRequest = (
    userId: Types.ObjectId = new Types.ObjectId(),
    roleIds: Types.ObjectId[] = [new Types.ObjectId()],
  ): AuthenticatedRequest =>
    ({
      user: {
        userId,
        roleIds,
        sessionId: new Types.ObjectId(),
      },
    }) as unknown as AuthenticatedRequest;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockEmployeesService.assertHrDirectoryAccessForActor.mockResolvedValue(
      undefined,
    );

    const module: TestingModule = await Test.createTestingModule({
      controllers: [HrDashboardController],
      providers: [
        Reflector,
        {
          provide: HrDashboardService,
          useValue: mockHrDashboardService,
        },
        {
          provide: EmployeesService,
          useValue: mockEmployeesService,
        },
      ],
    }).compile();

    controller = module.get<HrDashboardController>(HrDashboardController);
    reflector = module.get<Reflector>(Reflector);
  });

  describe('GET /dashboard/hr', () => {
    it('is decorated with @RequirePermissions(PermissionKeys.EMPLOYEES_VIEW)', () => {
      const permissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        controller.getHrDashboard,
      );
      expect(permissions).toBeDefined();
      expect(permissions).toContain(PermissionKeys.EMPLOYEES_VIEW);
    });

    it('delegates to hrDashboardService.getHrDashboard and wraps response in { success: true, data }', async () => {
      const mockResult = {
        employeeOverview: {
          totalEmployees: 10,
          active: 8,
          probation: 1,
          noticePeriod: 1,
          pendingApproval: 0,
          resigned: 0,
          terminated: 0,
        },
        todayAttendance: {
          attendanceDate: '2026-11-30',
          present: 5,
          currentlyCheckedIn: 2,
          onBreak: 1,
          onLeave: 1,
          absentFinalized: 0,
          notCheckedIn: 1,
        },
        leaveOverview: {
          pendingApprovals: 3,
          approvedThisMonth: 10,
          rejectedThisMonth: 1,
        },
        onboardingOverview: {
          awaitingHrApproval: 1,
          inProgress: 2,
          completed: 5,
          pendingInvite: 1,
        },
        payrollOverview: {
          periodId: '655b1f92a101234567890123',
          periodCode: 'PAY-2026-11',
          periodName: 'November 2026 Payroll',
          year: 2026,
          month: 11,
          status: PayrollPeriodStatus.PROCESSING,
          processingStatus: PayrollProcessingStatus.PROCESSING,
          totalEligibleEmployees: 8,
        },
        expenseOverview: {
          pendingManagerApprovals: 2,
          pendingHrApprovals: 1,
          approved: 4,
          paid: 10,
          totalPendingReimbursementAmount: '5400.00',
          currency: 'INR',
          pendingReimbursementsByCurrency: [
            { currency: 'INR', amount: '5400.00' },
            { currency: 'USD', amount: '120.00' },
          ],
        },
      };

      mockHrDashboardService.getHrDashboard.mockResolvedValue(mockResult);
      const req = makeRequest();

      const response = await controller.getHrDashboard(req);

      expect(
        mockEmployeesService.assertHrDirectoryAccessForActor,
      ).toHaveBeenCalledWith(req.user);
      expect(mockHrDashboardService.getHrDashboard).toHaveBeenCalledTimes(1);
      expect(response).toEqual({
        success: true,
        data: mockResult,
      });
    });

    it('rejects unauthenticated requests with 401 UNAUTHORIZED without calling services', async () => {
      await expect(controller.getHrDashboard(undefined)).rejects.toMatchObject({
        code: ErrorCode.UNAUTHORIZED,
        statusCode: HttpStatus.UNAUTHORIZED,
      });

      expect(
        mockEmployeesService.assertHrDirectoryAccessForActor,
      ).not.toHaveBeenCalled();
      expect(mockHrDashboardService.getHrDashboard).not.toHaveBeenCalled();
    });

    it('propagates 403 FORBIDDEN when assertHrDirectoryAccessForActor rejects caller (e.g. CRM Business Head or attendance.resolve_all-only)', async () => {
      mockEmployeesService.assertHrDirectoryAccessForActor.mockRejectedValue(
        new AppError(
          ErrorCode.FORBIDDEN,
          'HR directory access required',
          HttpStatus.FORBIDDEN,
        ),
      );

      await expect(
        controller.getHrDashboard(makeRequest()),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      expect(mockHrDashboardService.getHrDashboard).not.toHaveBeenCalled();
    });
  });
});
