import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { HrDashboardService } from './hr-dashboard.service';
import { EmployeesService } from '../../employees/employees.service';
import { AttendanceService } from '../../attendance/services/attendance.service';
import { LeavesService } from '../../leaves/services/leaves.service';
import { PayrollPeriodRepository } from '../../payroll-periods/repositories/payroll-period.repository';
import { ExpensesService } from '../../expenses/services/expenses.service';
import {
  PayrollPeriodStatus,
  PayrollProcessingStatus,
} from '../../payroll-periods/constants/payroll-period.constant';

describe('HrDashboardService', () => {
  let service: HrDashboardService;

  const mockEmployeesService = {
    getEmploymentStatusSummary: jest.fn(),
    getOnboardingOverviewSummary: jest.fn(),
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

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HrDashboardService,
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

    service = module.get<HrDashboardService>(HrDashboardService);
  });

  describe('getHrDashboard', () => {
    it('aggregates all 6 HR dashboard domains concurrently via Promise.all', async () => {
      const mockEmployeeOverview = {
        totalEmployees: 100,
        active: 85,
        probation: 10,
        noticePeriod: 3,
        pendingApproval: 2,
        resigned: 5,
        terminated: 2,
      };

      const mockTodayAttendance = {
        attendanceDate: '2026-11-30',
        present: 70,
        currentlyCheckedIn: 60,
        onBreak: 5,
        late: 4,
        onLeave: 8,
        absentFinalized: 2,
        notCheckedIn: 18,
      };

      const mockLeaveOverview = {
        pendingApprovals: 6,
        approvedThisMonth: 25,
        rejectedThisMonth: 2,
      };

      const mockOnboardingOverview = {
        awaitingHrApproval: 3,
        inProgress: 5,
        completed: 12,
        pendingInvite: 1,
      };

      const mockPeriodId = new Types.ObjectId();
      const mockPayrollPeriod = {
        _id: mockPeriodId,
        periodCode: 'PAY-2026-11',
        periodName: 'November 2026 Payroll',
        year: 2026,
        month: 11,
        status: PayrollPeriodStatus.COMPLETED,
        processing: {
          processingStatus: PayrollProcessingStatus.COMPLETED,
          totalEligibleEmployees: 98,
        },
      };

      const mockExpenseOverview = {
        pendingManagerApprovals: 4,
        pendingHrApprovals: 7,
        approved: 15,
        paid: 50,
        totalPendingReimbursementAmount: '87500.50',
        currency: 'INR',
        pendingReimbursementsByCurrency: [
          { currency: 'INR', amount: '87500.50' },
          { currency: 'USD', amount: '500.00' },
        ],
      };

      mockEmployeesService.getEmploymentStatusSummary.mockResolvedValue(
        mockEmployeeOverview,
      );
      mockAttendanceService.getTodayOrgAttendanceSummary.mockResolvedValue(
        mockTodayAttendance,
      );
      mockAttendanceService.getPendingOrgRegularizationCount.mockResolvedValue(
        3,
      );
      mockLeavesService.getLeaveOverviewSummary.mockResolvedValue(
        mockLeaveOverview,
      );
      mockEmployeesService.getOnboardingOverviewSummary.mockResolvedValue(
        mockOnboardingOverview,
      );
      mockPayrollPeriodRepository.findList.mockResolvedValue({
        data: [mockPayrollPeriod],
        meta: { total: 1 },
      });
      mockExpensesService.getOrgExpenseSummary.mockResolvedValue(
        mockExpenseOverview,
      );

      const result = await service.getHrDashboard();

      expect(
        mockEmployeesService.getEmploymentStatusSummary,
      ).toHaveBeenCalledTimes(1);
      expect(
        mockAttendanceService.getTodayOrgAttendanceSummary,
      ).toHaveBeenCalledTimes(1);
      expect(
        mockAttendanceService.getPendingOrgRegularizationCount,
      ).toHaveBeenCalledTimes(1);
      expect(mockLeavesService.getLeaveOverviewSummary).toHaveBeenCalledTimes(
        1,
      );
      expect(
        mockEmployeesService.getOnboardingOverviewSummary,
      ).toHaveBeenCalledTimes(1);
      expect(mockPayrollPeriodRepository.findList).toHaveBeenCalledWith(
        {},
        { page: 1, limit: 1, sortBy: 'startDate', sortOrder: 'desc' },
      );
      expect(mockExpensesService.getOrgExpenseSummary).toHaveBeenCalledTimes(1);

      expect(result).toEqual({
        employeeOverview: mockEmployeeOverview,
        todayAttendance: mockTodayAttendance,
        leaveOverview: mockLeaveOverview,
        onboardingOverview: mockOnboardingOverview,
        payrollOverview: {
          periodId: mockPeriodId.toString(),
          periodCode: 'PAY-2026-11',
          periodName: 'November 2026 Payroll',
          year: 2026,
          month: 11,
          status: PayrollPeriodStatus.COMPLETED,
          processingStatus: PayrollProcessingStatus.COMPLETED,
          totalEligibleEmployees: 98,
        },
        expenseOverview: mockExpenseOverview,
        pendingRegularizations: 3,
      });
    });

    it('returns payrollOverview as null when no payroll period exists', async () => {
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

      const result = await service.getHrDashboard();

      expect(result.payrollOverview).toBeNull();
      expect(result.employeeOverview.totalEmployees).toBe(0);
      expect(result.expenseOverview.totalPendingReimbursementAmount).toBe(
        '0.00',
      );
    });

    it('handles payroll period without processing subdocument by falling back to NOT_STARTED and 0 eligible', async () => {
      const mockPeriodId = new Types.ObjectId();
      const periodWithoutProcessing = {
        _id: mockPeriodId,
        periodCode: 'PAY-2026-12',
        periodName: 'December 2026 Payroll',
        year: 2026,
        month: 12,
        status: PayrollPeriodStatus.DRAFT,
      };

      mockEmployeesService.getEmploymentStatusSummary.mockResolvedValue({
        totalEmployees: 5,
        active: 5,
        probation: 0,
        noticePeriod: 0,
        pendingApproval: 0,
        resigned: 0,
        terminated: 0,
      });
      mockAttendanceService.getTodayOrgAttendanceSummary.mockResolvedValue({
        attendanceDate: '2026-11-30',
        present: 5,
        currentlyCheckedIn: 5,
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
        data: [periodWithoutProcessing],
        meta: { total: 1 },
      });
      mockExpensesService.getOrgExpenseSummary.mockResolvedValue({
        pendingManagerApprovals: 0,
        pendingHrApprovals: 0,
        approved: 0,
        paid: 0,
        totalPendingReimbursementAmount: '0.00',
        currency: 'INR',
      });

      const result = await service.getHrDashboard();

      expect(result.payrollOverview).toEqual({
        periodId: mockPeriodId.toString(),
        periodCode: 'PAY-2026-12',
        periodName: 'December 2026 Payroll',
        year: 2026,
        month: 12,
        status: PayrollPeriodStatus.DRAFT,
        processingStatus: PayrollProcessingStatus.NOT_STARTED,
        totalEligibleEmployees: 0,
      });
    });
  });
});
