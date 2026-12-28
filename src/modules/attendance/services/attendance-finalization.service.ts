import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { Types } from 'mongoose';
import {
  AttendanceRepository,
  AttendanceLean,
  CreateAbsentRecordResult,
} from '../repositories/attendance.repository';
import {
  EmployeeRepository,
  EmployeeLean,
} from '../../employees/repositories/employee.repository';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { ShiftService } from './shift.service';
import { WeeklyOffService } from '../../work-schedules/services/weekly-off.service';
import { HolidayRepository } from '../../leaves/repositories/holiday.repository';
import { LeaveRequestRepository } from '../../leaves/repositories/leave-request.repository';
import { PayrollPeriodRepository } from '../../payroll-periods/repositories/payroll-period.repository';
import {
  ATTENDANCE_CONSTANTS,
  AttendanceSource,
  AttendanceStatus,
  WorkMode,
} from '../constants/attendance.constant';
import {
  LeaveRequestStatus,
  isMandatoryHolidayType,
} from '../../leaves/constants/leaves.constant';
import {
  ActiveEmploymentStatuses,
  EmploymentStatus,
} from '../../employees/constants/employee.constant';
import { AttendanceCalculationUtil } from '../utils/attendance-calculation.util';
import { AttendanceMapper } from '../mappers/attendance.mapper';
import { Branch } from '../../branches/schemas/branch.schema';

export interface FinalizationMetrics {
  totalEmployeesEvaluated: number;
  absentCreatedCount: number;
  alreadyRecordedCount: number;
  excludedLeaveCount: number;
  excludedWeeklyOffCount: number;
  excludedHolidayCount: number;
  excludedTenureCount: number;
  shiftNotEndedCount: number;
  expiredSessionsClosedCount?: number;
  excludedLockedPayrollCount?: number;
  errorCount: number;
  errors: Array<{ employeeId: string; date: string; error: string }>;
  durationMs: number;
  evaluatedDates: string[];
}

export interface FinalizationOptions {
  targetDate?: string; // YYYY-MM-DD
  startDate?: string; // Inclusive range start YYYY-MM-DD
  endDate?: string; // Inclusive range end YYYY-MM-DD
  lookbackDays?: number; // default 2 (evaluates recent days up to today)
  branchId?: Types.ObjectId | string;
  employeeId?: Types.ObjectId | string;
  employeeIds?: Array<Types.ObjectId | string>;
  batchSize?: number;
}

@Injectable()
export class AttendanceFinalizationService {
  private readonly logger = new Logger(AttendanceFinalizationService.name);

  constructor(
    private readonly attendanceRepo: AttendanceRepository,
    private readonly employeeRepo: EmployeeRepository,
    private readonly branchRepo: BranchRepository,
    private readonly shiftService: ShiftService,
    @Optional() private readonly weeklyOffService?: WeeklyOffService,
    @Optional()
    @Inject(forwardRef(() => HolidayRepository))
    private readonly holidayRepo?: HolidayRepository,
    @Optional()
    @Inject(forwardRef(() => LeaveRequestRepository))
    private readonly leaveRequestRepo?: LeaveRequestRepository,
    @Optional()
    @Inject(forwardRef(() => PayrollPeriodRepository))
    private readonly payrollPeriodRepo?: PayrollPeriodRepository,
  ) {}

  /**
   * Resolves the authoritative effective employment end date taking into account
   * status-specific lifecycle fields without assuming a fixed precedence.
   */
  private getAuthoritativeEffectiveEndDate(
    employee: EmployeeLean,
  ): Date | undefined {
    const emp = employee as {
      employmentStatus?: EmploymentStatus;
      lastWorkingDate?: Date;
      resignationDate?: Date;
      terminationDate?: Date;
    };

    if (emp.employmentStatus === EmploymentStatus.TERMINATED) {
      if (emp.lastWorkingDate && emp.terminationDate) {
        return emp.lastWorkingDate < emp.terminationDate
          ? emp.lastWorkingDate
          : emp.terminationDate;
      }
      return emp.terminationDate ?? emp.lastWorkingDate ?? emp.resignationDate;
    }

    if (
      emp.employmentStatus === EmploymentStatus.RESIGNED ||
      emp.employmentStatus === EmploymentStatus.NOTICE_PERIOD
    ) {
      return emp.lastWorkingDate ?? emp.resignationDate ?? emp.terminationDate;
    }

    return emp.lastWorkingDate ?? emp.terminationDate ?? emp.resignationDate;
  }

  private isValidCalendarDateString(dateStr: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return false;
    }
    const [year, month, day] = dateStr.split('-').map(Number);
    const utc = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
    return (
      !Number.isNaN(utc.getTime()) &&
      utc.getUTCFullYear() === year &&
      utc.getUTCMonth() === month - 1 &&
      utc.getUTCDate() === day
    );
  }

  private enumerateInclusiveDateRange(
    startDate: string,
    endDate: string,
  ): string[] {
    const dates: string[] = [];
    let cursor = startDate;
    while (cursor <= endDate) {
      dates.push(cursor);
      cursor = AttendanceCalculationUtil.getNextDateString(cursor);
    }
    return dates;
  }

  private computeFinalizationMinDate(
    options: FinalizationOptions,
    now: Date,
  ): Date {
    const MS_PER_HOUR = 60 * 60 * 1000;
    let earliestDateStr = options.targetDate ?? options.startDate;

    if (!earliestDateStr) {
      const lookback = Math.max(0, options.lookbackDays ?? 2);
      earliestDateStr = AttendanceCalculationUtil.getAttendanceDateString(
        now,
        'UTC',
      );
      for (let i = 0; i < lookback; i++) {
        earliestDateStr =
          AttendanceCalculationUtil.getPreviousDateString(earliestDateStr);
      }
    }

    // 48-hour buffer before earliest target date handles branch timezone offsets
    // (UTC-12 to UTC+14) and overnight shifts anchored on the separation date
    // without loading historical employees separated in prior months/years.
    return new Date(
      Date.parse(`${earliestDateStr}T00:00:00.000Z`) - 48 * MS_PER_HOUR,
    );
  }

  /**
   * Main production entry point for absence finalization.
   * Runs daily via AttendanceFinalizationScheduler (or programmatically for testing).
   */
  async finalizeAbsences(
    options: FinalizationOptions = {},
  ): Promise<FinalizationMetrics> {
    const startTime = Date.now();
    const now = new Date();

    if (
      (options.startDate && !options.endDate) ||
      (!options.startDate && options.endDate)
    ) {
      throw new BadRequestException(
        'Both startDate and endDate must be provided together.',
      );
    }
    if (options.targetDate && (options.startDate || options.endDate)) {
      throw new BadRequestException(
        'Cannot combine targetDate with startDate/endDate range.',
      );
    }

    let explicitDateRange: string[] | null = null;
    if (options.startDate && options.endDate) {
      if (
        !this.isValidCalendarDateString(options.startDate) ||
        !this.isValidCalendarDateString(options.endDate)
      ) {
        throw new BadRequestException(
          'startDate and endDate must be valid YYYY-MM-DD calendar dates.',
        );
      }
      if (options.startDate > options.endDate) {
        throw new BadRequestException(
          `startDate (${options.startDate}) cannot be after endDate (${options.endDate}).`,
        );
      }
      const rangeDays =
        AttendanceCalculationUtil.calculateCalendarDayDifference(
          options.endDate,
          options.startDate,
        ) + 1;
      if (rangeDays > ATTENDANCE_CONSTANTS.MAX_FINALIZATION_RECOVERY_DAYS) {
        throw new BadRequestException(
          `Finalization date range (${rangeDays} days) cannot exceed ${ATTENDANCE_CONSTANTS.MAX_FINALIZATION_RECOVERY_DAYS} days per run.`,
        );
      }
      explicitDateRange = this.enumerateInclusiveDateRange(
        options.startDate,
        options.endDate,
      );
    } else if (
      options.targetDate &&
      !this.isValidCalendarDateString(options.targetDate)
    ) {
      throw new BadRequestException(
        'targetDate must be a valid YYYY-MM-DD calendar date.',
      );
    }

    const metrics: FinalizationMetrics = {
      totalEmployeesEvaluated: 0,
      absentCreatedCount: 0,
      alreadyRecordedCount: 0,
      excludedLeaveCount: 0,
      excludedWeeklyOffCount: 0,
      excludedHolidayCount: 0,
      excludedTenureCount: 0,
      shiftNotEndedCount: 0,
      expiredSessionsClosedCount: 0,
      excludedLockedPayrollCount: 0,
      errorCount: 0,
      errors: [],
      durationMs: 0,
      evaluatedDates: [],
    };

    const targetBranchId = options.branchId
      ? typeof options.branchId === 'string'
        ? new Types.ObjectId(options.branchId)
        : options.branchId
      : undefined;
    const minDate = this.computeFinalizationMinDate(options, now);

    const normalizedEmployeeIds = options.employeeIds
      ? Array.from(
          new Set(
            options.employeeIds.map((id) =>
              typeof id === 'string' ? id : id.toString(),
            ),
          ),
        ).map((id) => new Types.ObjectId(id))
      : undefined;

    let employees: EmployeeLean[] = [];
    if (
      options.employeeId &&
      (!normalizedEmployeeIds || normalizedEmployeeIds.length === 0)
    ) {
      const emp = await this.employeeRepo.findById(options.employeeId);
      if (
        emp &&
        (!targetBranchId ||
          emp.branchId?.toString() === targetBranchId.toString())
      ) {
        employees = [emp];
      }
    } else if (normalizedEmployeeIds && normalizedEmployeeIds.length > 0) {
      employees = await this.employeeRepo.findEligibleForFinalization(
        targetBranchId,
        minDate,
        undefined,
        normalizedEmployeeIds,
      );
    } else {
      employees = await this.employeeRepo.findEligibleForFinalization(
        targetBranchId,
        minDate,
      );
    }

    if (employees.length === 0) {
      metrics.durationMs = Date.now() - startTime;
      return metrics;
    }

    // Cache branch lookups to minimize DB queries across employees
    const branchCache = new Map<
      string,
      { branch: Branch | null; timezone: string }
    >();
    const getBranchInfo = async (
      bId?: Types.ObjectId | null,
    ): Promise<{ branch: Branch | null; timezone: string }> => {
      const bKey = bId ? bId.toString() : 'default';
      if (branchCache.has(bKey)) {
        return branchCache.get(bKey)!;
      }
      const branch = bId ? await this.branchRepo.findById(bId) : null;
      const timezone =
        branch?.timezone || ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;
      const res = { branch, timezone };
      branchCache.set(bKey, res);
      return res;
    };

    const evaluatedDatesSet = new Set<string>();
    // Memoize weekly-off, mandatory-holiday, and locked payroll period checks
    // per unique (branchId, date) or date to avoid repeated DB queries at 2,000-5,000 employee scale.
    const weeklyOffCache = new Map<string, boolean>();
    const holidayCache = new Map<string, boolean>();
    const lockedPayrollCache = new Map<string, boolean>();

    const batchSize = Math.min(
      ATTENDANCE_CONSTANTS.MAX_FINALIZATION_RECOVERY_EMPLOYEES,
      Math.max(
        1,
        options.batchSize ?? ATTENDANCE_CONSTANTS.FINALIZATION_BATCH_SIZE,
      ),
    );

    // Process employees in bounded sequential chunks
    for (let offset = 0; offset < employees.length; offset += batchSize) {
      const batch = employees.slice(offset, offset + batchSize);
      for (const employee of batch) {
        metrics.totalEmployeesEvaluated++;

        try {
          const { timezone } = await getBranchInfo(employee.branchId);

          let targetDates: string[] = [];
          if (explicitDateRange) {
            targetDates = explicitDateRange;
          } else if (options.targetDate) {
            targetDates = [options.targetDate];
          } else {
            const todayStr = AttendanceCalculationUtil.getAttendanceDateString(
              now,
              timezone,
            );
            const lookback = options.lookbackDays ?? 2;
            let candidate = todayStr;
            for (let i = 0; i < lookback; i++) {
              candidate =
                AttendanceCalculationUtil.getPreviousDateString(candidate);
              targetDates.push(candidate);
            }
            targetDates.push(todayStr);
          }

          for (const dateStr of targetDates) {
            evaluatedDatesSet.add(dateStr);
            await this.evaluateEmployeeDate(
              employee,
              dateStr,
              timezone,
              now,
              metrics,
              weeklyOffCache,
              holidayCache,
              lockedPayrollCache,
            );
          }
        } catch (err: unknown) {
          metrics.errorCount++;
          metrics.errors.push({
            employeeId: employee._id.toString(),
            date:
              options.targetDate ??
              (options.startDate && options.endDate
                ? `${options.startDate}..${options.endDate}`
                : 'DAILY_RUN'),
            error: (err as Error).message,
          });
          this.logger.warn(
            `Error finalizing attendance for employee ${employee._id.toString()}: ${(err as Error).message}`,
          );
        }
      }
    }

    metrics.evaluatedDates = Array.from(evaluatedDatesSet).sort();
    metrics.durationMs = Date.now() - startTime;

    this.logger.log(
      `Absence finalization completed: Evaluated ${metrics.totalEmployeesEvaluated} employees, ` +
        `created ${metrics.absentCreatedCount} ABSENT records, ` +
        `already recorded ${metrics.alreadyRecordedCount}, ` +
        `errors: ${metrics.errorCount} in ${metrics.durationMs}ms`,
    );

    return metrics;
  }

  /**
   * Evaluates a single employee on a single attendance date.
   */
  private async evaluateEmployeeDate(
    employee: EmployeeLean,
    attendanceDate: string,
    timezone: string,
    now: Date,
    metrics: FinalizationMetrics,
    weeklyOffCache: Map<string, boolean>,
    holidayCache: Map<string, boolean>,
    lockedPayrollCache: Map<string, boolean>,
  ): Promise<void> {
    // ─── Guard 0: Status & Lifecycle Eligibility ───
    if (!ActiveEmploymentStatuses.includes(employee.employmentStatus)) {
      const isSeparated =
        employee.employmentStatus === EmploymentStatus.TERMINATED ||
        employee.employmentStatus === EmploymentStatus.RESIGNED;

      // Only separated employees with a valid effectiveEndDate qualify for historical tenure evaluation.
      // PENDING_APPROVAL employees are strictly excluded from absence finalization.
      if (!isSeparated || !this.getAuthoritativeEffectiveEndDate(employee)) {
        metrics.excludedTenureCount++;
        return;
      }
    }

    // ─── Guard 1: Employment Tenure Bounds ───
    if (employee.dateOfJoining) {
      const joiningDateStr = AttendanceCalculationUtil.getAttendanceDateString(
        employee.dateOfJoining,
        timezone,
      );
      if (attendanceDate < joiningDateStr) {
        metrics.excludedTenureCount++;
        return;
      }
    }

    const effectiveEndDate = this.getAuthoritativeEffectiveEndDate(employee);
    if (effectiveEndDate) {
      const endDateStr = AttendanceCalculationUtil.getAttendanceDateString(
        effectiveEndDate,
        timezone,
      );
      if (attendanceDate > endDateStr) {
        metrics.excludedTenureCount++;
        return;
      }
    }

    // ─── Guard 1B: Locked Payroll Period Protection (APPROVED / FINALIZED) ───
    let isLockedPayrollDate = lockedPayrollCache.get(attendanceDate);
    if (isLockedPayrollDate === undefined) {
      const lockedPeriod =
        this.payrollPeriodRepo &&
        typeof this.payrollPeriodRepo.findLockedOverlappingPeriod === 'function'
          ? await this.payrollPeriodRepo.findLockedOverlappingPeriod(
              attendanceDate,
              attendanceDate,
            )
          : null;
      isLockedPayrollDate = Boolean(lockedPeriod);
      lockedPayrollCache.set(attendanceDate, isLockedPayrollDate);
    }
    if (isLockedPayrollDate) {
      metrics.excludedLockedPayrollCount =
        (metrics.excludedLockedPayrollCount ?? 0) + 1;
      return;
    }

    // ─── Guard 2: Shift Window & Grace Period Cutoff (Supports Overnight Shifts) ───
    let shift;
    try {
      shift = await this.shiftService.resolveShift(employee.shiftId);
    } catch {
      metrics.errorCount++;
      metrics.errors.push({
        employeeId: employee._id.toString(),
        date: attendanceDate,
        error: `Could not resolve shift for employee ${employee._id.toString()}`,
      });
      return;
    }

    const shiftWindow = AttendanceCalculationUtil.getShiftWindow(
      attendanceDate,
      shift,
      timezone,
    );

    // Scheduled shift end + configured grace period
    const cutoffTime = new Date(
      shiftWindow.shiftEnd.getTime() +
        (shift.gracePeriodMinutes || 0) * 60 * 1000,
    );

    if (now.getTime() < cutoffTime.getTime()) {
      // Shift or grace period is still in progress; skip
      metrics.shiftNotEndedCount++;
      return;
    }

    // ─── Guard 3: Existing Attendance Record (Never Overwrite; Close Expired Open Sessions) ───
    const existing = await this.attendanceRepo.findByEmployeeAndDate(
      employee._id,
      attendanceDate,
    );

    if (existing) {
      if (
        (existing.status === AttendanceStatus.CHECKED_IN ||
          existing.status === AttendanceStatus.ON_BREAK) &&
        existing.checkOutTime === null
      ) {
        const expiryCutoff = AttendanceCalculationUtil.getSessionExpiryCutoff(
          existing.attendanceDate,
          existing.shiftSnapshot ?? shift,
          timezone,
        );
        if (now.getTime() >= expiryCutoff.getTime()) {
          const reason = `Checkout window expired after shift end for ${existing.attendanceDate}`;
          const expired =
            typeof this.attendanceRepo.expireStaleSession === 'function'
              ? await this.attendanceRepo.expireStaleSession(
                  existing._id,
                  reason,
                )
              : null;
          if (expired) {
            metrics.expiredSessionsClosedCount =
              (metrics.expiredSessionsClosedCount ?? 0) + 1;
          }
        }
      }
      metrics.alreadyRecordedCount++;
      return;
    }

    // ─── Guard 4: Approved Leave Checks (Full-Day and Half-Day Protection) ───
    if (this.leaveRequestRepo) {
      const overlappingLeaves =
        await this.leaveRequestRepo.findOverlappingRequests(
          employee._id,
          attendanceDate,
          attendanceDate,
        );

      const approvedLeave = overlappingLeaves.find(
        (l) => l.status === LeaveRequestStatus.APPROVED,
      );

      if (approvedLeave) {
        // Both full-day and half-day approved leaves are excluded from full-day absence
        metrics.excludedLeaveCount++;
        return;
      }
    }

    // ─── Guard 5: Weekly Off Check (memoized per branch + date) ───
    const branchDateKey = `${employee.branchId ? employee.branchId.toString() : 'default'}:${attendanceDate}`;
    let isWeeklyOff = weeklyOffCache.get(branchDateKey);
    if (isWeeklyOff === undefined) {
      isWeeklyOff = this.weeklyOffService
        ? await this.weeklyOffService.isWeeklyOff(
            attendanceDate,
            employee.branchId,
          )
        : AttendanceCalculationUtil.isWeeklyOff(attendanceDate);
      weeklyOffCache.set(branchDateKey, isWeeklyOff);
    }

    if (isWeeklyOff) {
      metrics.excludedWeeklyOffCount++;
      return;
    }

    // ─── Guard 6: Holiday Check (mandatory holidays only; memoized per branch + date) ───
    // OPTIONAL holidays are excluded because employee-level holiday selection is not supported.
    if (this.holidayRepo) {
      let hasApplicableHoliday = holidayCache.get(branchDateKey);
      if (hasApplicableHoliday === undefined) {
        const holidays = await this.holidayRepo.findApplicableHolidays(
          attendanceDate,
          attendanceDate,
          employee.branchId,
        );

        hasApplicableHoliday = holidays.some(
          (h) => h.isActive && !h.deletedAt && isMandatoryHolidayType(h.type),
        );
        holidayCache.set(branchDateKey, hasApplicableHoliday);
      }

      if (hasApplicableHoliday) {
        metrics.excludedHolidayCount++;
        return;
      }
    }

    // ─── Layer 3: Atomic Creation of ABSENT Record ───
    const absentRecord: Partial<AttendanceLean> = {
      employeeId: employee._id,
      attendanceDate,
      date: new Date(`${attendanceDate}T00:00:00.000Z`),
      shiftId: shift._id,
      shiftSnapshot: AttendanceMapper.toShiftSnapshot(shift),
      status: AttendanceStatus.ABSENT,
      workMode: WorkMode.OFFICE,
      checkInSource: AttendanceSource.SYSTEM,
      checkInTime: null,
      checkOutTime: null,
      breaks: [],
      totalBreakMinutes: 0,
      totalWorkMinutes: 0,
      isLate: false,
      lateMinutes: 0,
      isEarlyDeparture: false,
      earlyDepartureMinutes: 0,
      overtimeMinutes: 0,
      regularizationId: null,
      leaveRequestId: null,
      deletedAt: null,
      deletedBy: null,
    };

    const result: CreateAbsentRecordResult =
      await this.attendanceRepo.createAbsentRecord(absentRecord);
    if (result.created) {
      metrics.absentCreatedCount++;
    } else {
      // Caught duplicate-key race: another punch or worker recorded attendance simultaneously
      metrics.alreadyRecordedCount++;
    }
  }
}
