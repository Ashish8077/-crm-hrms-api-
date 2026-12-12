import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { ATTENDANCE_CONSTANTS } from '../../attendance/constants/attendance.constant';
import { AttendanceRegularizationRepository } from '../../attendance/repositories/attendance-regularization.repository';
import { AttendanceRepository } from '../../attendance/repositories/attendance.repository';
import { AttendanceCalculationUtil } from '../../attendance/utils/attendance-calculation.util';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import {
  EmployeeRepository,
  PayrollAttendanceEmployeeProjection,
} from '../../employees/repositories/employee.repository';
import {
  PayrollPeriodEligibilityResult,
  evaluateEmployeePayrollPeriodEligibility,
} from '../../employees/utils/payroll-eligibility.util';
import { HolidayRepository } from '../../leaves/repositories/holiday.repository';
import { LeaveRequestRepository } from '../../leaves/repositories/leave-request.repository';
import { LeaveCalculationUtil } from '../../leaves/utils/leave-calculation.util';
import { WeeklyOffConfigRepository } from '../../work-schedules/repositories/weekly-off-config.repository';
import { PayrollAttendanceSummaryQueryDto } from '../dto/payroll-attendance-summary-query.dto';
import {
  EmployeePayrollAttendanceSummaryDto,
  PayrollAttendanceFinalizationStateDto,
  PayrollAttendancePeriodInfoDto,
  PayrollPeriodAttendanceSummaryResponseDto,
} from '../dto/payroll-attendance-summary-response.dto';
import { PayrollPeriodRepository } from '../repositories/payroll-period.repository';
import { roundPayrollDays } from '../utils/payroll-calendar.util';
import {
  PayrollLeaveAttendanceResolution,
  PayrollLeaveAttendanceResolverService,
} from './payroll-leave-attendance-resolver.service';

interface EligibleEmployeeTenure {
  employee: PayrollAttendanceEmployeeProjection;
  decision: Extract<PayrollPeriodEligibilityResult, { eligible: true }>;
  branchIdStr: string;
  branchTimezone: string;
}

const MS_PER_DAY = 86_400_000;

@Injectable()
export class PayrollAttendanceSummaryService {
  private readonly fallbackResolver: PayrollLeaveAttendanceResolverService;

  constructor(
    private readonly payrollPeriodRepository: PayrollPeriodRepository,
    private readonly employeeRepository: EmployeeRepository,
    private readonly branchRepository: BranchRepository,
    private readonly attendanceRepository: AttendanceRepository,
    private readonly attendanceRegularizationRepository: AttendanceRegularizationRepository,
    private readonly leaveRequestRepository: LeaveRequestRepository,
    private readonly holidayRepository: HolidayRepository,
    private readonly weeklyOffConfigRepository: WeeklyOffConfigRepository,
    @Optional()
    private readonly payrollLeaveAttendanceResolver?: PayrollLeaveAttendanceResolverService,
  ) {
    this.fallbackResolver = new PayrollLeaveAttendanceResolverService(
      this.branchRepository,
      this.attendanceRepository,
      this.attendanceRegularizationRepository,
      this.leaveRequestRepository,
      this.holidayRepository,
      this.weeklyOffConfigRepository,
    );
  }

  async getPeriodAttendanceSummary(
    periodId: Types.ObjectId,
    query: PayrollAttendanceSummaryQueryDto = {},
  ): Promise<PayrollPeriodAttendanceSummaryResponseDto> {
    const now = new Date();
    const period = await this.payrollPeriodRepository.findById(periodId);

    if (!period || period.deletedAt !== null) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        `Payroll period with ID '${periodId.toHexString()}' not found.`,
        HttpStatus.NOT_FOUND,
      );
    }

    const periodStartStr = period.startDate.toISOString().slice(0, 10);
    const periodEndStr = period.endDate.toISOString().slice(0, 10);
    const periodDates = LeaveCalculationUtil.enumerateDateStrings(
      periodStartStr,
      periodEndStr,
    );

    if (periodDates.length === 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Payroll period '${period.periodCode}' has an invalid date range (${periodStartStr} to ${periodEndStr}).`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const periodInfo: PayrollAttendancePeriodInfoDto = {
      id: period._id.toHexString(),
      periodCode: period.periodCode,
      periodName: period.periodName,
      status: period.status,
      payrollFrequency: period.payrollFrequency,
      startDate: periodStartStr,
      endDate: periodEndStr,
      month: period.month,
      year: period.year,
      calendarDays: periodDates.length,
    };

    // Pad MongoDB date filters by +/-1 day so branch timezone boundary evaluations are never missed.
    const paddedMinExitDate = new Date(
      Date.parse(`${periodStartStr}T00:00:00.000Z`) - MS_PER_DAY,
    );
    const paddedMaxJoiningDate = new Date(
      Date.parse(`${periodEndStr}T23:59:59.999Z`) + MS_PER_DAY,
    );

    const candidateEmployees =
      await this.employeeRepository.findForPayrollAttendanceSummary({
        branchId: query.branchId
          ? new Types.ObjectId(query.branchId)
          : undefined,
        departmentId: query.departmentId
          ? new Types.ObjectId(query.departmentId)
          : undefined,
        employeeId: query.employeeId
          ? new Types.ObjectId(query.employeeId)
          : undefined,
        minExitDate: paddedMinExitDate,
        maxJoiningDate: paddedMaxJoiningDate,
      });

    if (candidateEmployees.length === 0) {
      return this.buildEmptyResponse(periodInfo, periodEndStr, now);
    }

    const resolver =
      this.payrollLeaveAttendanceResolver ?? this.fallbackResolver;
    const uniqueBranchIds = this.extractUniqueBranchIds(candidateEmployees);
    const calendarContext = await resolver.preloadCalendarContext({
      periodStartStr,
      periodEndStr,
      branchIds: uniqueBranchIds,
    });

    const eligibleEmployees = this.resolveEligibleEmployees(
      candidateEmployees,
      calendarContext.branchTimezoneMap,
      periodStartStr,
      periodEndStr,
    );

    if (eligibleEmployees.length === 0) {
      return this.buildEmptyResponse(periodInfo, periodEndStr, now);
    }

    const resolutions = await resolver.resolveBatch({
      periodStartStr,
      periodEndStr,
      targets: eligibleEmployees.map((e) => ({
        employee: e.employee,
        tenure: e.decision,
      })),
      now,
      preloadedCalendar: calendarContext,
    });

    const allSummaries: EmployeePayrollAttendanceSummaryDto[] = [];
    let periodEndedAcrossBranches = true;

    for (const tenure of eligibleEmployees) {
      const branchTodayStr = AttendanceCalculationUtil.getAttendanceDateString(
        now,
        tenure.branchTimezone,
      );
      if (branchTodayStr <= periodEndStr) {
        periodEndedAcrossBranches = false;
      }

      const empIdStr = tenure.employee._id.toHexString();
      const resolution = resolutions.get(empIdStr);
      if (!resolution) {
        throw new AppError(
          ErrorCode.INTERNAL_SERVER_ERROR,
          `Failed to resolve payroll attendance summary for employee '${empIdStr}'.`,
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }

      allSummaries.push(
        this.mapResolutionToEmployeeSummary(
          tenure,
          periodStartStr,
          periodEndStr,
          resolution,
        ),
      );
    }

    return this.assemblePeriodResponse(
      periodInfo,
      periodEndedAcrossBranches,
      allSummaries,
      Boolean(query.anomaliesOnly),
    );
  }

  private buildEmptyResponse(
    periodInfo: PayrollAttendancePeriodInfoDto,
    periodEndStr: string,
    now: Date,
  ): PayrollPeriodAttendanceSummaryResponseDto {
    const defaultTodayStr = AttendanceCalculationUtil.getAttendanceDateString(
      now,
      ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
    );
    const periodEnded = defaultTodayStr > periodEndStr;

    return {
      period: periodInfo,
      finalization: {
        attendanceFinalized: periodEnded,
        finalizationBasis: 'DERIVED_FROM_PERIOD_ATTENDANCE_COMPLETENESS',
        periodEnded,
        hasUnresolvedGaps: false,
        unresolvedEmployeeCount: 0,
        totalMissingDays: 0,
        totalIncompleteDays: 0,
        totalDuplicateAttendanceDays: 0,
        totalUnapprovedRegularizedDays: 0,
      },
      summary: {
        totalEligibleEmployees: 0,
        returnedEmployeesCount: 0,
        employeesWithAnomalies: 0,
        totals: {
          totalTenureCalendarDays: 0,
          totalScheduledWorkingDays: 0,
          totalPresentDays: 0,
          totalHalfDays: 0,
          totalAbsentDays: 0,
          totalIncompleteDays: 0,
          totalMissingDays: 0,
          totalPaidLeaveDays: 0,
          totalUnpaidLeaveDays: 0,
          totalPendingCancellationLeaveDays: 0,
          totalHolidayDays: 0,
          totalWeeklyOffDays: 0,
        },
      },
      employees: [],
    };
  }

  private extractUniqueBranchIds(
    employees: PayrollAttendanceEmployeeProjection[],
  ): Types.ObjectId[] {
    const seen = new Map<string, Types.ObjectId>();
    for (const emp of employees) {
      if (emp.branchId) {
        const key = emp.branchId.toHexString();
        if (!seen.has(key)) {
          seen.set(key, emp.branchId);
        }
      }
    }
    return Array.from(seen.values());
  }

  private resolveEligibleEmployees(
    candidates: PayrollAttendanceEmployeeProjection[],
    branchTimezoneMap: Map<string, string>,
    periodStartStr: string,
    periodEndStr: string,
  ): EligibleEmployeeTenure[] {
    const eligible: EligibleEmployeeTenure[] = [];

    for (const employee of candidates) {
      const branchIdStr = employee.branchId
        ? employee.branchId.toHexString()
        : '';
      const branchTimezone =
        branchTimezoneMap.get(branchIdStr) ??
        ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;

      const decision = evaluateEmployeePayrollPeriodEligibility(
        {
          deletedAt: null,
          employmentStatus: employee.employmentStatus,
          dateOfJoining: employee.dateOfJoining,
          lastWorkingDate: employee.lastWorkingDate ?? null,
          terminationDate: employee.terminationDate ?? null,
        },
        periodStartStr,
        periodEndStr,
        branchTimezone,
      );

      if (!decision.eligible) {
        continue;
      }

      eligible.push({
        employee,
        decision,
        branchIdStr,
        branchTimezone,
      });
    }

    return eligible;
  }

  private mapResolutionToEmployeeSummary(
    tenure: EligibleEmployeeTenure,
    periodStartStr: string,
    periodEndStr: string,
    resolution: PayrollLeaveAttendanceResolution,
  ): EmployeePayrollAttendanceSummaryDto {
    const { employee, decision, branchIdStr, branchTimezone } = tenure;

    return {
      employeeId: employee._id.toHexString(),
      employeeCode: employee.employeeCode,
      firstName: employee.firstName,
      lastName: employee.lastName,
      employmentStatus: employee.employmentStatus,
      branchId: branchIdStr,
      branchTimezone,
      departmentId: employee.departmentId.toHexString(),
      designationId: employee.designationId.toHexString(),
      dateOfJoining: decision.dateOfJoiningStr,
      effectiveExitDate: decision.effectiveExitDateStr,
      effectiveStartDate: decision.effectiveStartStr,
      effectiveEndDate: decision.effectiveEndStr,
      isMidPeriodJoiner: decision.dateOfJoiningStr > periodStartStr,
      isMidPeriodLeaver:
        decision.effectiveExitDateStr !== null &&
        decision.effectiveExitDateStr < periodEndStr,
      tenureCalendarDays: resolution.tenureCalendarDays,
      evaluatableCalendarDays: resolution.evaluatableCalendarDays ?? 0,
      weeklyOffDays: resolution.weeklyOffDays,
      holidayDays: resolution.holidayDays,
      scheduledWorkingDays: resolution.eligibleWorkingDays,
      evaluatableWorkingDays: resolution.evaluatableWorkingDays ?? 0,
      futureScheduledWorkingDays: resolution.futureScheduledWorkingDays ?? 0,
      presentDays: resolution.presentDays,
      halfDays: resolution.halfDays,
      absentDays: resolution.absentDays ?? 0,
      incompleteDays: resolution.incompleteDays,
      missingDays: resolution.missingDates.length,
      statusBreakdown: resolution.statusBreakdown ?? {
        present: 0,
        late: 0,
        regularized: 0,
        halfDay: 0,
        absent: 0,
        onLeave: 0,
        incomplete: 0,
        checkedIn: 0,
        onBreak: 0,
        weekOffRecordCount: 0,
        holidayRecordCount: 0,
      },
      totalWorkMinutes: resolution.totalWorkMinutes ?? 0,
      totalBreakMinutes: resolution.totalBreakMinutes ?? 0,
      totalOvertimeMinutes: resolution.totalOvertimeMinutes ?? 0,
      totalLateMinutes: resolution.totalLateMinutes ?? 0,
      totalEarlyDepartureMinutes: resolution.totalEarlyDepartureMinutes ?? 0,
      lateInstanceCount: resolution.lateInstanceCount ?? 0,
      earlyDepartureCount: resolution.earlyDepartureCount ?? 0,
      leaveSummary: {
        paidLeaveDays: resolution.paidLeaveDays,
        unpaidLeaveDays: resolution.unpaidLeaveDays,
        totalLeaveDays: roundPayrollDays(
          resolution.paidLeaveDays + resolution.unpaidLeaveDays,
        ),
        halfDayLeaveCount: resolution.halfDayLeaveCount ?? 0,
        pendingCancellationLeaveDays: resolution.pendingCancellationLeaveDays,
        leaveTypeBreakdown: resolution.leaveTypeBreakdown,
      },
      anomalies: {
        hasAnomalies: resolution.warnings.length > 0,
        duplicateAttendanceDates: resolution.duplicateAttendanceDates,
        unapprovedRegularizedDates: resolution.unapprovedRegularizedDates,
        openSessionDates: resolution.openSessionDates,
        incompleteDates: resolution.incompleteDates,
        missingDates: resolution.missingDates,
        leaveAttendanceMismatchDates: resolution.leaveAttendanceMismatchDates,
        outsideTenureAttendanceDates: resolution.outsideTenureAttendanceDates,
        warnings: resolution.warnings,
      },
    };
  }

  private assemblePeriodResponse(
    periodInfo: PayrollAttendancePeriodInfoDto,
    periodEnded: boolean,
    allSummaries: EmployeePayrollAttendanceSummaryDto[],
    anomaliesOnly: boolean,
  ): PayrollPeriodAttendanceSummaryResponseDto {
    let totalTenureCalendarDays = 0;
    let totalScheduledWorkingDays = 0;
    let totalPresentDays = 0;
    let totalHalfDays = 0;
    let totalAbsentDays = 0;
    let totalIncompleteDays = 0;
    let totalMissingDays = 0;
    let totalPaidLeaveDays = 0;
    let totalUnpaidLeaveDays = 0;
    let totalPendingCancellationLeaveDays = 0;
    let totalHolidayDays = 0;
    let totalWeeklyOffDays = 0;

    let employeesWithAnomalies = 0;
    let unresolvedEmployeeCount = 0;
    let totalDuplicateAttendanceDays = 0;
    let totalUnapprovedRegularizedDays = 0;

    for (const emp of allSummaries) {
      totalTenureCalendarDays += emp.tenureCalendarDays;
      totalScheduledWorkingDays += emp.scheduledWorkingDays;
      totalPresentDays += emp.presentDays;
      totalHalfDays += emp.halfDays;
      totalAbsentDays += emp.absentDays;
      totalIncompleteDays += emp.incompleteDays;
      totalMissingDays += emp.missingDays;
      totalPaidLeaveDays += emp.leaveSummary.paidLeaveDays;
      totalUnpaidLeaveDays += emp.leaveSummary.unpaidLeaveDays;
      totalPendingCancellationLeaveDays +=
        emp.leaveSummary.pendingCancellationLeaveDays;
      totalHolidayDays += emp.holidayDays;
      totalWeeklyOffDays += emp.weeklyOffDays;

      if (emp.anomalies.hasAnomalies) {
        employeesWithAnomalies++;
      }

      const empDupCount = emp.anomalies.duplicateAttendanceDates.length;
      const empUnapprovedRegCount =
        emp.anomalies.unapprovedRegularizedDates.length;
      totalDuplicateAttendanceDays += empDupCount;
      totalUnapprovedRegularizedDays += empUnapprovedRegCount;

      if (
        emp.missingDays > 0 ||
        emp.incompleteDays > 0 ||
        empDupCount > 0 ||
        empUnapprovedRegCount > 0
      ) {
        unresolvedEmployeeCount++;
      }
    }

    const hasUnresolvedGaps =
      totalMissingDays > 0 ||
      totalIncompleteDays > 0 ||
      totalDuplicateAttendanceDays > 0 ||
      totalUnapprovedRegularizedDays > 0;

    const finalization: PayrollAttendanceFinalizationStateDto = {
      attendanceFinalized: periodEnded && !hasUnresolvedGaps,
      finalizationBasis: 'DERIVED_FROM_PERIOD_ATTENDANCE_COMPLETENESS',
      periodEnded,
      hasUnresolvedGaps,
      unresolvedEmployeeCount,
      totalMissingDays,
      totalIncompleteDays,
      totalDuplicateAttendanceDays,
      totalUnapprovedRegularizedDays,
    };

    const returnedEmployees = anomaliesOnly
      ? allSummaries.filter((emp) => emp.anomalies.hasAnomalies)
      : allSummaries;

    return {
      period: periodInfo,
      finalization,
      summary: {
        totalEligibleEmployees: allSummaries.length,
        returnedEmployeesCount: returnedEmployees.length,
        employeesWithAnomalies,
        totals: {
          totalTenureCalendarDays,
          totalScheduledWorkingDays,
          totalPresentDays,
          totalHalfDays,
          totalAbsentDays,
          totalIncompleteDays,
          totalMissingDays,
          totalPaidLeaveDays,
          totalUnpaidLeaveDays,
          totalPendingCancellationLeaveDays,
          totalHolidayDays,
          totalWeeklyOffDays,
        },
      },
      employees: returnedEmployees,
    };
  }
}
