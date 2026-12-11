import { Injectable, HttpStatus } from '@nestjs/common';
import { Types } from 'mongoose';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { EmployeeRepository } from '../../employees/repositories/employee.repository';
import { EmployeesService } from '../../employees/employees.service';
import { EmployeeSalariesService } from '../../employee-salaries/services/employee-salaries.service';
import { AttendanceService } from '../../attendance/services/attendance.service';
import { LeavesService } from '../../leaves/services/leaves.service';
import { ExpensesService } from '../../expenses/services/expenses.service';
import { PayslipsService } from '../../payslips/services/payslips.service';
import { AuthorizationService } from '../../authorization/authorization.service';
import {
  EmploymentStatus,
  EssSelfServiceAllowedStatuses,
} from '../../employees/constants/employee.constant';
import { OnboardingStatus } from '../../employees/constants/onboarding.constant';
import {
  EmployeeDashboardResponseDto,
  DashboardAttendanceSummaryDto,
  DashboardSalarySummaryDto,
  DashboardOnboardingSummaryDto,
} from '../dto/employee-dashboard-response.dto';

@Injectable()
export class EmployeeDashboardService {
  constructor(
    private readonly employeeRepository: EmployeeRepository,
    private readonly employeesService: EmployeesService,
    private readonly employeeSalariesService: EmployeeSalariesService,
    private readonly attendanceService: AttendanceService,
    private readonly leavesService: LeavesService,
    private readonly expensesService: ExpensesService,
    private readonly payslipsService: PayslipsService,
    private readonly authorizationService: AuthorizationService,
  ) {}

  /**
   * Aggregates employee self-service dashboard data across all HRMS & Core domains.
   * Strictly resolves employee identity from the authenticated userId.
   * Concurrently queries independent modules using Promise.all without duplicating business logic.
   * Accurately enforces Universal Employee Identity vs HRMS operational suite access boundaries.
   */
  async getEmployeeDashboard(
    userId: Types.ObjectId,
    roleIds: Types.ObjectId[],
  ): Promise<EmployeeDashboardResponseDto> {
    // 1. Enforce HRMS module access boundary before exposing any ESS profile or salary data
    const userAccess =
      await this.authorizationService.resolveUserModuleAccess(roleIds);
    const hasHrmsAccess = Boolean(userAccess?.hasHrmsAccess);

    if (!hasHrmsAccess) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'HRMS module access is required for employee self-service dashboard.',
        HttpStatus.FORBIDDEN,
      );
    }

    // 2. Resolve employee strictly via authenticated userId
    const employee = await this.employeeRepository.findByUserId(userId);
    if (!employee || employee.deletedAt) {
      const deletedEmployee = employee?.deletedAt
        ? employee
        : typeof this.employeeRepository.findSoftDeletedByUserId === 'function'
          ? await this.employeeRepository.findSoftDeletedByUserId(userId)
          : null;

      if (deletedEmployee) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Employee self-service dashboard access is not permitted because your linked employee record has been deleted.',
          HttpStatus.FORBIDDEN,
        );
      }

      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'No linked employee profile found for user',
        HttpStatus.NOT_FOUND,
      );
    }

    const status = employee.employmentStatus;
    if (!EssSelfServiceAllowedStatuses.includes(status)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Employee self-service dashboard access is not permitted for employees with employment status '${String(status)}'.`,
        HttpStatus.FORBIDDEN,
      );
    }

    // Operational eligibility: ACTIVE, PROBATION, NOTICE_PERIOD with HRMS suite access
    const isOperationalEligible =
      status === EmploymentStatus.ACTIVE ||
      status === EmploymentStatus.PROBATION ||
      status === EmploymentStatus.NOTICE_PERIOD;

    // Separated status: RESIGNED or TERMINATED (historical read access only)
    const isSeparated =
      status === EmploymentStatus.RESIGNED ||
      status === EmploymentStatus.TERMINATED;

    const currentYear = new Date().getFullYear();

    // 3. Concurrently fetch all permitted independent sections
    const [
      profile,
      salaryAssignment,
      todayAttendance,
      leaveSummary,
      expenseSummary,
      latestPayslip,
    ] = await Promise.all([
      this.employeesService.getOwnProfile(userId),

      this.employeeSalariesService.getCurrentSalary(employee._id),

      // Attendance: Operational only
      isOperationalEligible
        ? this.attendanceService.getTodayStatus(userId)
        : Promise.resolve(null),

      // Leave: Operational only
      isOperationalEligible
        ? this.leavesService.getLeaveDashboardSummary(employee._id, currentYear)
        : Promise.resolve(null),

      // Expenses: Operational + Separated employees (historical read-only)
      hasHrmsAccess && (isOperationalEligible || isSeparated)
        ? this.expensesService.getEmployeeExpenseSummary(employee._id)
        : Promise.resolve(null),

      // Payroll: Operational + Separated employees (historical read-only)
      hasHrmsAccess && (isOperationalEligible || isSeparated)
        ? this.payslipsService.getLatestPayslipSummary(employee._id)
        : Promise.resolve(null),
    ]);

    // 4. Map Onboarding summary (only if employee has HRMS access and is not separated)
    let onboardingSummary: DashboardOnboardingSummaryDto | null = null;
    if (hasHrmsAccess && !isSeparated) {
      const checklist = employee.onboardingChecklist;
      const incompleteSections: string[] = [];
      if (!checklist?.profileCompleted) incompleteSections.push('profile');
      if (!checklist?.documentsSubmitted) incompleteSections.push('documents');

      onboardingSummary = {
        onboardingStatus:
          employee.onboardingStatus ?? OnboardingStatus.IN_PROGRESS,
        accountActivated: Boolean(checklist?.accountActivated),
        profileCompleted: Boolean(checklist?.profileCompleted),
        bankDetailsSubmitted: Boolean(checklist?.bankDetailsSubmitted),
        documentsSubmitted: Boolean(checklist?.documentsSubmitted),
        incompleteSections,
      };
    }

    // 5. Map Attendance summary
    let attendanceSummary: DashboardAttendanceSummaryDto | null = null;
    if (todayAttendance) {
      const att = todayAttendance.attendance;
      attendanceSummary = {
        isCheckedIn: todayAttendance.isCheckedIn,
        isOnBreak: todayAttendance.isOnBreak,
        checkInTime: att?.checkInTime ? new Date(att.checkInTime) : null,
        checkOutTime: att?.checkOutTime ? new Date(att.checkOutTime) : null,
        status: att?.status ?? null,
        attendanceDate: att?.attendanceDate ?? null,
        officeVerificationMode: todayAttendance.officeVerificationMode ?? null,
        workMode: att?.workMode ?? null,
        ...(todayAttendance.approvedWorkMode !== undefined
          ? { approvedWorkMode: todayAttendance.approvedWorkMode }
          : {}),
      };
    }

    // 6. Map Salary summary
    let salarySummary: DashboardSalarySummaryDto | null = null;
    if (salaryAssignment) {
      salarySummary = {
        salaryBasis: salaryAssignment.salaryBasis,
        salaryAmount: salaryAssignment.salaryAmount,
        salaryFrequency: salaryAssignment.salaryFrequency,
        effectiveFrom: salaryAssignment.effectiveFrom,
        effectiveTo: salaryAssignment.effectiveTo ?? null,
        status: salaryAssignment.status,
        monthlyGrossSalary:
          salaryAssignment.salarySnapshot?.summary?.monthly?.grossSalary ??
          null,
        monthlyNetSalary:
          salaryAssignment.salarySnapshot?.summary?.monthly
            ?.estimatedNetSalary ?? null,
        monthlyTotalCtc:
          salaryAssignment.salarySnapshot?.summary?.monthly?.totalCtc ?? null,
      };
    }

    return {
      employee: {
        profile,
        employmentStatus: status,
        onboardingStatus: employee.onboardingStatus ?? null,
      },

      attendance: attendanceSummary,
      leave: leaveSummary,
      salary: salarySummary,
      expenses: expenseSummary,
      payroll: latestPayslip,
      onboarding: onboardingSummary,
    };
  }
}
