/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { HrDashboardController } from './hr-dashboard.controller';
import { HrDashboardService } from '../services/hr-dashboard.service';
import { REQUIRE_PERMISSIONS_KEY } from '../../../common/decorators/require-permissions.decorator';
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

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [HrDashboardController],
      providers: [
        Reflector,
        {
          provide: HrDashboardService,
          useValue: mockHrDashboardService,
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

      const response = await controller.getHrDashboard();

      expect(mockHrDashboardService.getHrDashboard).toHaveBeenCalledTimes(1);
      expect(response).toEqual({
        success: true,
        data: mockResult,
      });
    });
  });
});
