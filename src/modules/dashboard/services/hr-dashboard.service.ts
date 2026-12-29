import { Injectable } from '@nestjs/common';
import { EmployeesService } from '../../employees/employees.service';
import { AttendanceService } from '../../attendance/services/attendance.service';
import { LeavesService } from '../../leaves/services/leaves.service';
import { PayrollPeriodRepository } from '../../payroll-periods/repositories/payroll-period.repository';
import { ExpensesService } from '../../expenses/services/expenses.service';
import {
  HrDashboardResponseDto,
  HrPayrollOverviewDto,
} from '../dto/hr-dashboard-response.dto';
import { PayrollProcessingStatus } from '../../payroll-periods/constants/payroll-period.constant';

@Injectable()
export class HrDashboardService {
  constructor(
    private readonly employeesService: EmployeesService,
    private readonly attendanceService: AttendanceService,
    private readonly leavesService: LeavesService,
    private readonly payrollPeriodRepository: PayrollPeriodRepository,
    private readonly expensesService: ExpensesService,
  ) {}

  /**
   * Aggregates organization-wide HR/Admin dashboard summary across all HRMS domains.
   * Concurrently queries employee, attendance, leave, onboarding, payroll, and expense
   * metrics using Promise.all without duplicating business rules or exposing sensitive salary data.
   */
  async getHrDashboard(): Promise<HrDashboardResponseDto> {
    const [
      employeeOverview,
      todayAttendance,
      leaveOverview,
      onboardingOverview,
      payrollPeriodResult,
      expenseOverview,
      pendingRegularizations,
    ] = await Promise.all([
      this.employeesService.getEmploymentStatusSummary(),
      this.attendanceService.getTodayOrgAttendanceSummary(),
      this.leavesService.getLeaveOverviewSummary(),
      this.employeesService.getOnboardingOverviewSummary(),
      this.payrollPeriodRepository.findList(
        {},
        { page: 1, limit: 1, sortBy: 'startDate', sortOrder: 'desc' },
      ),
      this.expensesService.getOrgExpenseSummary(),
      this.attendanceService.getPendingOrgRegularizationCount(),
    ]);

    let payrollOverview: HrPayrollOverviewDto | null = null;
    if (payrollPeriodResult.data.length > 0) {
      const period = payrollPeriodResult.data[0];
      payrollOverview = {
        periodId: period._id.toString(),
        periodCode: period.periodCode,
        periodName: period.periodName,
        year: period.year,
        month: period.month,
        status: period.status,
        processingStatus:
          period.processing?.processingStatus ??
          PayrollProcessingStatus.NOT_STARTED,
        totalEligibleEmployees: period.processing?.totalEligibleEmployees ?? 0,
      };
    }

    return {
      employeeOverview,
      todayAttendance,
      leaveOverview,
      onboardingOverview,
      payrollOverview,
      expenseOverview,
      pendingRegularizations,
    };
  }
}
