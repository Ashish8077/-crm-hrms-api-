import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import {
  AttendanceLean,
  AttendanceRepository,
  MonthlyAttendanceSummary,
} from '../repositories/attendance.repository';
import {
  AttendanceRegularizationLean,
  AttendanceRegularizationRepository,
} from '../repositories/attendance-regularization.repository';
import {
  EmployeeLean,
  EmployeeRepository,
} from '../../employees/repositories/employee.repository';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { Branch } from '../../branches/schemas/branch.schema';
import {
  BRANCH_VERIFICATION_CONSTANTS,
  OfficeVerificationMode,
  resolveBranchVerificationMode,
} from '../../branches/constants/branch.constant';
import {
  ActiveEmploymentStatuses,
  EmploymentStatus,
} from '../../employees/constants/employee.constant';
import { ShiftService } from './shift.service';
import { WorkModeRequestService } from './work-mode-request.service';
import {
  AttendanceFinalizationService,
  FinalizationMetrics,
} from './attendance-finalization.service';
import { WeeklyOffService } from '../../work-schedules/services/weekly-off.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import {
  ATTENDANCE_CONSTANTS,
  AttendanceSource,
  AttendanceStatus,
  BreakType,
  RegularizationStatus,
  RegularizationType,
  WorkMode,
  mapRequestTypeToWorkMode,
} from '../constants/attendance.constant';
import { LeaveRequestRepository } from '../../leaves/repositories/leave-request.repository';
import { HolidayRepository } from '../../leaves/repositories/holiday.repository';
import { PayrollPeriodRepository } from '../../payroll-periods/repositories/payroll-period.repository';
import {
  HalfDaySession,
  LeaveRequestStatus,
  isMandatoryHolidayType,
} from '../../leaves/constants/leaves.constant';
import {
  AttendanceCalculationUtil,
  BreakCompletionValidationFailureReason,
  ShiftCalculationParams,
  ShiftWindow,
} from '../utils/attendance-calculation.util';
import { normalizeClientIp } from '../../../common/utils/ip-validation.util';
import {
  AttendanceIpResolution,
  EmployeeAttendanceIpAction,
  OfficeAttendanceIpDecision,
  evaluateOfficeAttendanceIpPolicy,
} from '../utils/attendance-ip-policy.util';
import {
  BreakSession,
  GeoLocation,
  ShiftSnapshot,
} from '../schemas/attendance.schema';
import { CheckInDto, GeoLocationDto } from '../dto/check-in.dto';
import { AdminManualAttendanceDto } from '../dto/admin-manual-attendance.dto';
import { CheckOutDto } from '../dto/check-out.dto';
import { StartBreakDto } from '../dto/start-break.dto';
import { EndBreakDto } from '../dto/end-break.dto';
import { CreateRegularizationDto } from '../dto/create-regularization.dto';
import { ReviewRegularizationDto } from '../dto/review-regularization.dto';
import { RejectRegularizationDto } from '../dto/reject-regularization.dto';
import { ListAttendanceQueryDto } from '../dto/list-attendance-query.dto';
import { AttendanceCalendarQueryDto } from '../dto/attendance-calendar-query.dto';
import { AttendanceSummaryQueryDto } from '../dto/attendance-summary-query.dto';
import { ListRegularizationQueryDto } from '../dto/list-regularization-query.dto';
import { RecoverMissedFinalizationDto } from '../dto/recover-missed-finalization.dto';
import {
  ResolveAttendanceBreakDto,
  ResolveAttendanceRecordDto,
} from '../dto/resolve-attendance-record.dto';
import {
  AttendanceMapper,
  AttendanceOffDayContextResponse,
  AttendanceOffDayType,
  AttendanceResponse,
  ShiftSnapshotSource,
  TodayAttendanceStatusResponse,
} from '../mappers/attendance.mapper';
import {
  AttendanceRegularizationMapper,
  AttendanceRegularizationResponse,
} from '../mappers/attendance-regularization.mapper';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { ClientMetadata } from '../../../common/types/client-metadata.type';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';
import {
  AuthorizationService,
  hasGlobalAttendanceResolutionAuthority,
} from '../../authorization/authorization.service';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { ManagerTeamAttendanceCategory } from '../../dashboard/dto/manager-team-attendance-query.dto';
import type {
  ManagerTeamAttendanceActiveBreakDto,
  ManagerTeamAttendanceItemDto,
  ManagerTeamAttendanceRowCategory,
  ManagerTeamAttendanceShiftDto,
  ManagerTeamAttendanceStatesDto,
} from '../../dashboard/dto/manager-dashboard-response.dto';
import { CrmNotificationsService } from '../../dashboard/services/crm-notifications.service';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';

export interface EvaluatedTeamEmployeeAttendance {
  emp: EmployeeLean;
  empIdStr: string;
  timezone: string;
  empDate: string;
  shift: ShiftSnapshotSource | null;
  rec: AttendanceLean | null;
  states: ManagerTeamAttendanceStatesDto;
  rowCategory: ManagerTeamAttendanceRowCategory;
}

/**
 * Per-request memoization cache for a single `(now, targetDate)` summary batch.
 * Never reuse across requests because `now`, `targetDate`, or shift snapshots may differ.
 */
interface ShiftSummaryEvaluationCache {
  shiftContextCache: Map<
    string,
    Map<
      ShiftSnapshotSource | null,
      { empDate: string; shiftGraceReached: boolean }
    >
  >;
  dateStringCache: Map<string, Map<number, string>>;
}

@Injectable()
export class AttendanceService {
  private readonly logger = new Logger(AttendanceService.name);

  constructor(
    private readonly attendanceRepository: AttendanceRepository,
    private readonly regularizationRepository: AttendanceRegularizationRepository,
    private readonly employeeRepository: EmployeeRepository,
    private readonly branchRepository: BranchRepository,
    private readonly shiftService: ShiftService,
    private readonly auditLogsService: AuditLogsService,
    private readonly authorizationService: AuthorizationService,
    @InjectConnection() private readonly connection: Connection,
    @Optional() private readonly weeklyOffService?: WeeklyOffService,
    @Optional()
    @Inject(forwardRef(() => LeaveRequestRepository))
    private readonly leaveRequestRepository?: LeaveRequestRepository,
    @Optional()
    @Inject(forwardRef(() => HolidayRepository))
    private readonly holidayRepository?: HolidayRepository,
    @Optional()
    private readonly workModeRequestService?: WorkModeRequestService,
    @Optional()
    private readonly configService?: ConfigService,
    @Optional()
    @Inject(forwardRef(() => PayrollPeriodRepository))
    private readonly payrollPeriodRepository?: PayrollPeriodRepository,
    @Optional()
    private readonly crmNotificationsService?: CrmNotificationsService,
    @Optional()
    private readonly attendanceFinalizationService?: AttendanceFinalizationService,
  ) {}

  private buildShiftCalculationParams(
    shift: ShiftSnapshotSource,
  ): ShiftCalculationParams & { breakDurationMinutes?: number } {
    return {
      startTime: shift.startTime,
      endTime: shift.endTime,
      isOvernight: shift.isOvernight,
      gracePeriodMinutes: shift.gracePeriodMinutes,
      breakDurationMinutes: shift.breakDurationMinutes,
      minWorkMinutesForFullDay: shift.minWorkMinutesForFullDay,
      minWorkMinutesForHalfDay: shift.minWorkMinutesForHalfDay,
      overtimeThresholdMinutes: shift.overtimeThresholdMinutes,
    };
  }

  private parsePunchTimestampWithOvernight(
    rawTimestamp: string,
    attendanceDate: string,
    timeZone: string,
    isOvernight: boolean,
    anchorCheckInTime?: Date,
  ): Date | null {
    const parsed = AttendanceCalculationUtil.parsePunchTimestamp(
      rawTimestamp,
      attendanceDate,
      timeZone,
    );
    if (!parsed) {
      return null;
    }

    const isTimeOnly = /^\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?$/i.test(
      rawTimestamp.trim(),
    );

    if (
      isOvernight &&
      isTimeOnly &&
      anchorCheckInTime &&
      parsed.getTime() <= anchorCheckInTime.getTime()
    ) {
      return AttendanceCalculationUtil.parsePunchTimestamp(
        rawTimestamp,
        AttendanceCalculationUtil.getNextDateString(attendanceDate),
        timeZone,
      );
    }

    return parsed;
  }

  private resolveBreaksForHrResolution(
    dtoBreaks: ResolveAttendanceBreakDto[] | undefined,
    existingBreaks: BreakSession[] | undefined,
    attendanceDate: string,
    timeZone: string,
    checkInTime: Date,
    checkOutTime: Date,
    isOvernight: boolean,
  ): BreakSession[] {
    if (dtoBreaks === undefined) {
      const { breaks } = this.finalizeAttendanceBreaksOrThrow(
        existingBreaks ?? [],
        checkOutTime,
      );
      for (const b of breaks) {
        const endMs = b.endTime ? b.endTime.getTime() : checkOutTime.getTime();
        if (
          b.startTime.getTime() < checkInTime.getTime() ||
          endMs > checkOutTime.getTime()
        ) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Existing break intervals fall outside the corrected checkInTime and checkOutTime window. Supply updated breaks to resolve this record.',
            HttpStatus.BAD_REQUEST,
          );
        }
      }
      return breaks;
    }

    if (dtoBreaks.length > ATTENDANCE_CONSTANTS.MAX_BREAKS_PER_DAY) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot record more than ${ATTENDANCE_CONSTANTS.MAX_BREAKS_PER_DAY} breaks per attendance record.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const parsedBreaks: BreakSession[] = dtoBreaks.map((entry, idx) => {
      const startTime = this.parsePunchTimestampWithOvernight(
        entry.startTime,
        attendanceDate,
        timeZone,
        isOvernight,
        checkInTime,
      );
      if (!startTime) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `breaks[${idx}].startTime is an invalid date string`,
          HttpStatus.BAD_REQUEST,
        );
      }

      const endTime = this.parsePunchTimestampWithOvernight(
        entry.endTime,
        attendanceDate,
        timeZone,
        isOvernight,
        startTime,
      );
      if (!endTime) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `breaks[${idx}].endTime is an invalid date string`,
          HttpStatus.BAD_REQUEST,
        );
      }

      if (endTime.getTime() <= startTime.getTime()) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `breaks[${idx}].endTime must be after breaks[${idx}].startTime`,
          HttpStatus.BAD_REQUEST,
        );
      }

      if (
        startTime.getTime() < checkInTime.getTime() ||
        endTime.getTime() > checkOutTime.getTime()
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `breaks[${idx}] must fall completely within checkInTime and checkOutTime`,
          HttpStatus.BAD_REQUEST,
        );
      }

      const durationMinutes = Math.floor(
        (endTime.getTime() - startTime.getTime()) / (60 * 1000),
      );

      return {
        startTime,
        endTime,
        durationMinutes,
        type: entry.type ?? BreakType.OTHER,
        ...(entry.note ? { note: entry.note } : {}),
      };
    });

    const { breaks } = this.finalizeAttendanceBreaksOrThrow(
      parsedBreaks,
      checkOutTime,
    );
    return breaks;
  }

  private async assertAttendanceDateNotInLockedPayroll(
    attendanceDate: string,
    actionDescription: string,
    session: ClientSession,
  ): Promise<void> {
    if (!this.payrollPeriodRepository) {
      return;
    }

    if (
      typeof this.payrollPeriodRepository.findLockedOverlappingPeriod ===
      'function'
    ) {
      const lockedPeriod =
        await this.payrollPeriodRepository.findLockedOverlappingPeriod(
          attendanceDate,
          attendanceDate,
          session,
        );
      if (lockedPeriod) {
        throw new AppError(
          ErrorCode.CONCURRENT_MODIFICATION,
          `Cannot ${actionDescription}: attendance date ${attendanceDate} falls within ${lockedPeriod.status} payroll period '${lockedPeriod.periodCode}'. Attendance changes are locked once payroll is approved or finalized.`,
          HttpStatus.CONFLICT,
        );
      }
    }

    if (
      typeof this.payrollPeriodRepository.lockCompletedOverlappingPeriod ===
      'function'
    ) {
      await this.payrollPeriodRepository.lockCompletedOverlappingPeriod(
        attendanceDate,
        attendanceDate,
        session,
      );
    }
  }

  private async resolveApprovedHalfDayLeaveContext(
    employeeId: Types.ObjectId,
    attendanceDate: string,
    attendanceLeaveRequestId: Types.ObjectId | null | undefined,
    session?: ClientSession,
  ): Promise<{
    isApprovedHalfDayLeave: boolean;
    halfDaySession: HalfDaySession | null;
  }> {
    if (attendanceLeaveRequestId) {
      if (!this.leaveRequestRepository) {
        return { isApprovedHalfDayLeave: true, halfDaySession: null };
      }
      const linkedLeave = await this.leaveRequestRepository.findById(
        attendanceLeaveRequestId,
        session,
      );
      if (
        linkedLeave &&
        linkedLeave.status === LeaveRequestStatus.APPROVED &&
        linkedLeave.isHalfDay
      ) {
        return {
          isApprovedHalfDayLeave: true,
          halfDaySession: linkedLeave.halfDaySession ?? null,
        };
      }
    }

    if (
      this.leaveRequestRepository &&
      typeof this.leaveRequestRepository.findOverlappingRequests === 'function'
    ) {
      const overlappingLeaves =
        await this.leaveRequestRepository.findOverlappingRequests(
          employeeId,
          attendanceDate,
          attendanceDate,
          undefined,
          session,
        );
      const approvedHalfDay = overlappingLeaves.find(
        (l) => l.status === LeaveRequestStatus.APPROVED && l.isHalfDay,
      );
      if (approvedHalfDay) {
        return {
          isApprovedHalfDayLeave: true,
          halfDaySession: approvedHalfDay.halfDaySession ?? null,
        };
      }
    }

    return { isApprovedHalfDayLeave: false, halfDaySession: null };
  }

  private resolveCompletionShiftWindow(
    shiftWindow: ShiftWindow,
    halfDaySession: HalfDaySession | null,
  ): ShiftWindow {
    if (halfDaySession !== HalfDaySession.SECOND_HALF) {
      return shiftWindow;
    }
    // Employee has approved SECOND_HALF leave and works the FIRST_HALF (shiftStart -> midpoint).
    const shiftDurationMs =
      shiftWindow.shiftEnd.getTime() - shiftWindow.shiftStart.getTime();
    const shiftMidpoint = new Date(
      shiftWindow.shiftStart.getTime() + shiftDurationMs / 2,
    );
    return {
      ...shiftWindow,
      shiftEnd: shiftMidpoint,
    };
  }

  private finalizeAttendanceBreaksOrThrow(
    breaks: BreakSession[],
    checkOutTime: Date,
  ): { breaks: BreakSession[]; hadOpenBreak: boolean } {
    const result = AttendanceCalculationUtil.finalizeBreaksForCompletion(
      breaks,
      checkOutTime,
    );
    if (result.ok) {
      return { breaks: result.breaks, hadOpenBreak: result.hadOpenBreak };
    }

    const messages: Record<BreakCompletionValidationFailureReason, string> = {
      MULTIPLE_OPEN_BREAKS:
        'Multiple unclosed break sessions exist on this attendance record. Resolve invalid break history before completing attendance.',
      CHECKOUT_BEFORE_BREAK_START:
        'Effective check-out time cannot be earlier than the unclosed break start time.',
      INVALID_BREAK_INTERVAL:
        'Attendance contains an invalid break interval where break end time precedes start time.',
      OVERLAPPING_BREAKS: 'Attendance contains overlapping break intervals.',
    };

    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      messages[result.reason],
      HttpStatus.BAD_REQUEST,
    );
  }

  private async applyApprovedHalfDayLeaveStatusCap(
    candidateStatus: AttendanceStatus,
    employeeId: Types.ObjectId,
    attendanceDate: string,
    attendanceLeaveRequestId: Types.ObjectId | null | undefined,
    session: ClientSession,
  ): Promise<AttendanceStatus> {
    if (candidateStatus !== AttendanceStatus.PRESENT) {
      return candidateStatus;
    }

    const { isApprovedHalfDayLeave } =
      await this.resolveApprovedHalfDayLeaveContext(
        employeeId,
        attendanceDate,
        attendanceLeaveRequestId,
        session,
      );

    return isApprovedHalfDayLeave ? AttendanceStatus.HALF_DAY : candidateStatus;
  }

  /**
   * Resolves the effective IP used ONLY for office IP allowlist verification.
   * Simulation runs strictly in NODE_ENV=development when explicitly enabled via env.
   * Actual detected client IP is preserved separately for persistence and audit logs.
   */
  private resolveAttendanceVerificationIp(
    actualClientIp: string | null,
    actionLabel: EmployeeAttendanceIpAction,
  ): AttendanceIpResolution {
    const normalizedActualIp = normalizeClientIp(actualClientIp);
    const nodeEnv =
      this.configService?.get<string>('app.nodeEnv') ?? process.env.NODE_ENV;
    const simulationEnabled =
      this.configService?.get<boolean>('attendance.ipSimulationEnabled') ===
      true;
    const configuredSimulatedIp = normalizeClientIp(
      this.configService?.get<string | null>('attendance.simulatedIp'),
    );

    if (
      !normalizedActualIp ||
      nodeEnv !== 'development' ||
      !simulationEnabled ||
      !configuredSimulatedIp
    ) {
      return {
        verificationIp: normalizedActualIp,
        actualClientIp: normalizedActualIp,
        isSimulated: false,
        simulatedIp: null,
      };
    }

    this.logger.warn(
      `[DEV ONLY] Attendance ${actionLabel} IP simulation active: actualClientIp=${normalizedActualIp}, simulatedIp=${configuredSimulatedIp}`,
    );

    return {
      verificationIp: configuredSimulatedIp,
      actualClientIp: normalizedActualIp,
      isSimulated: true,
      simulatedIp: configuredSimulatedIp,
    };
  }

  /**
   * Centralized network authorization guard for all employee-initiated attendance punches
   * (`check-in`, `check-out`, `break-start`, `break-end`). Must execute before any DB writes.
   */
  private authorizeEmployeeAttendanceIpPolicy(input: {
    employee: EmployeeLean;
    action: EmployeeAttendanceIpAction;
    workMode: WorkMode;
    branch: Branch | null;
    rawIpAddress: string | null | undefined;
  }): OfficeAttendanceIpDecision {
    const ipResolution = this.resolveAttendanceVerificationIp(
      input.rawIpAddress ?? null,
      input.action,
    );

    try {
      return evaluateOfficeAttendanceIpPolicy({
        action: input.action,
        workMode: input.workMode,
        branch: input.branch,
        ipResolution,
      });
    } catch (err: unknown) {
      if (err instanceof AppError && err.statusCode === HttpStatus.FORBIDDEN) {
        this.logger.warn(
          `Blocked attendance ${input.action} by office IP policy (employeeId=${input.employee._id.toString()})`,
        );
      }
      throw err;
    }
  }

  private async authorizeRegularizationDecision(
    actorId: Types.ObjectId,
    targetEmployeeId: Types.ObjectId,
    action: 'approve' | 'reject',
  ): Promise<EmployeeLean> {
    const approverEmployee =
      await this.employeeRepository.findByUserId(actorId);

    if (!approverEmployee) {
      const deletedEmployee =
        typeof this.employeeRepository.findSoftDeletedByUserId === 'function'
          ? await this.employeeRepository.findSoftDeletedByUserId(actorId)
          : null;
      if (deletedEmployee) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Operational HRMS access is not permitted because your linked employee record has been deleted.',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    if (
      approverEmployee &&
      targetEmployeeId.toString() === approverEmployee._id.toString()
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        action === 'approve'
          ? 'Self-approval of regularization requests is strictly prohibited'
          : 'Self-review of regularization requests is strictly prohibited',
        HttpStatus.FORBIDDEN,
      );
    }

    const requestedEmployee =
      await this.employeeRepository.findById(targetEmployeeId);
    if (!requestedEmployee || requestedEmployee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        action === 'approve'
          ? 'Employee associated with regularization request not found'
          : 'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const isApproverOperational =
      !approverEmployee ||
      ActiveEmploymentStatuses.includes(approverEmployee.employmentStatus);
    const isTargetOperational = ActiveEmploymentStatuses.includes(
      requestedEmployee.employmentStatus,
    );

    const isReportingManager = Boolean(
      approverEmployee &&
      !approverEmployee.deletedAt &&
      ActiveEmploymentStatuses.includes(approverEmployee.employmentStatus) &&
      isTargetOperational &&
      requestedEmployee.reportingManagerId &&
      requestedEmployee.reportingManagerId.toString() ===
        approverEmployee._id.toString(),
    );

    const hasApprovePermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.ATTENDANCE_APPROVE,
    );

    const canApproveByPermission =
      isApproverOperational && hasApprovePermission;

    if (!isReportingManager && !canApproveByPermission) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        action === 'approve'
          ? 'You are not authorized to approve this employee regularization request'
          : 'You are not authorized to reject this employee regularization request',
        HttpStatus.FORBIDDEN,
      );
    }

    return requestedEmployee;
  }

  private async getActiveDirectReports(
    managerEmployeeId: Types.ObjectId,
  ): Promise<EmployeeLean[]> {
    const directReports =
      typeof this.employeeRepository.findActiveByReportingManager === 'function'
        ? await this.employeeRepository.findActiveByReportingManager(
            managerEmployeeId,
          )
        : typeof this.employeeRepository.findByReportingManager === 'function'
          ? await this.employeeRepository.findByReportingManager(
              managerEmployeeId,
            )
          : [];

    const managerIdStr = managerEmployeeId.toString();
    return directReports.filter(
      (emp) =>
        !emp.deletedAt &&
        emp._id.toString() !== managerIdStr &&
        ActiveEmploymentStatuses.includes(emp.employmentStatus),
    );
  }

  /**
   * Helper to resolve the authenticated user's Employee record.
   */
  private async getEmployeeForUser(
    userId: Types.ObjectId,
  ): Promise<EmployeeLean> {
    const employee = await this.employeeRepository.findByUserId(userId);
    if (!employee) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee profile not found for authenticated user',
        HttpStatus.NOT_FOUND,
      );
    }
    return employee;
  }

  /**
   * Shared punch timestamp validation for shift-bound attendance workflows
   * (regularization creation and HR manual attendance entry).
   * Validates timezone trap logging, calendar-date alignment, chronology, max 24h span,
   * optional non-future restriction, and shift-window buffer boundaries.
   */
  private validateShiftWindowPunchTimestamps(params: {
    employeeId: Types.ObjectId;
    attendanceDate: string;
    timeZone: string;
    shift: {
      name?: string;
      code?: string;
      startTime: string;
      endTime: string;
      isOvernight: boolean;
    };
    shiftWindow: { shiftStart: Date; shiftEnd: Date };
    checkInTime: Date;
    checkOutTime: Date | null;
    rawCheckInInput?: string | null;
    rawCheckOutInput?: string | null;
    checkInFieldName: string;
    checkOutFieldName: string;
    disallowFutureTimestamps?: boolean;
    now?: Date;
    logPrefix: string;
    chronologyErrorMessage: string;
    outOfWindowErrorMessage: string;
  }): void {
    const {
      employeeId,
      attendanceDate,
      timeZone,
      shift,
      shiftWindow,
      checkInTime,
      checkOutTime,
      rawCheckInInput,
      rawCheckOutInput,
      checkInFieldName,
      checkOutFieldName,
      disallowFutureTimestamps = false,
      now = new Date(),
      logPrefix,
      chronologyErrorMessage,
      outOfWindowErrorMessage,
    } = params;

    if (
      typeof rawCheckInInput === 'string' &&
      rawCheckInInput.trim().endsWith('Z')
    ) {
      const rawMatch = rawCheckInInput.match(/T(\d{2}):(\d{2})/);
      if (rawMatch && shift.startTime.startsWith(rawMatch[1])) {
        this.logger.warn(
          `[${logPrefix}] Potential timezone trap detected for employee ${employeeId.toString()}: payload timestamp "${rawCheckInInput}" has UTC hour "${rawMatch[1]}" matching shift start "${shift.startTime}", which converts to ${AttendanceCalculationUtil.formatZonedISO(checkInTime, timeZone)} in ${timeZone}. Prefer passing simple time ("${shift.startTime}") or local naive datetime.`,
        );
      }
    }

    if (rawCheckInInput !== undefined && rawCheckInInput !== null) {
      const checkInLocalDate =
        AttendanceCalculationUtil.getAttendanceDateString(
          checkInTime,
          timeZone,
        );
      if (checkInLocalDate !== attendanceDate) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `${checkInFieldName} falls on ${checkInLocalDate} in ${timeZone}, which does not match attendanceDate (${attendanceDate}).`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    if (
      checkOutTime &&
      rawCheckOutInput !== undefined &&
      rawCheckOutInput !== null
    ) {
      const checkOutLocalDate =
        AttendanceCalculationUtil.getAttendanceDateString(
          checkOutTime,
          timeZone,
        );
      const nextDateStr =
        AttendanceCalculationUtil.getNextDateString(attendanceDate);
      const isAllowedCheckOutDate = shift.isOvernight
        ? checkOutLocalDate === attendanceDate ||
          checkOutLocalDate === nextDateStr
        : checkOutLocalDate === attendanceDate;

      if (!isAllowedCheckOutDate) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `${checkOutFieldName} falls on ${checkOutLocalDate} in ${timeZone}, which does not match attendanceDate (${attendanceDate})${shift.isOvernight ? ` or overnight next day (${nextDateStr})` : ''}.`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    if (checkOutTime && checkInTime.getTime() >= checkOutTime.getTime()) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        chronologyErrorMessage,
        HttpStatus.BAD_REQUEST,
      );
    }

    const maxSpanMs =
      ATTENDANCE_CONSTANTS.MAX_PUNCH_SPAN_HOURS * 60 * 60 * 1000;
    if (
      checkOutTime &&
      checkOutTime.getTime() - checkInTime.getTime() > maxSpanMs
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Total duration between check-in and check-out cannot exceed ${ATTENDANCE_CONSTANTS.MAX_PUNCH_SPAN_HOURS} hours`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      disallowFutureTimestamps &&
      (checkInTime.getTime() > now.getTime() ||
        (checkOutTime && checkOutTime.getTime() > now.getTime()))
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Requested punch timestamps cannot be in the future',
        HttpStatus.BAD_REQUEST,
      );
    }

    const bufferMs =
      ATTENDANCE_CONSTANTS.MAX_POST_SHIFT_CHECKOUT_WINDOW_MINUTES * 60 * 1000;
    const allowableWindowStart = new Date(
      shiftWindow.shiftStart.getTime() - bufferMs,
    );
    const allowableWindowEnd = new Date(
      shiftWindow.shiftEnd.getTime() + bufferMs,
    );

    if (
      checkInTime < allowableWindowStart ||
      checkInTime > allowableWindowEnd ||
      (checkOutTime &&
        (checkOutTime < allowableWindowStart ||
          checkOutTime > allowableWindowEnd))
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        outOfWindowErrorMessage,
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  /**
   * Authoritative source of truth for resolving an employee's branch and local timezone.
   * Falls back to ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE if branch or branch timezone is unset.
   */
  private async resolveEmployeeBranchAndTimezone(
    employee: EmployeeLean,
  ): Promise<{ branch: Branch | null; timezone: string }> {
    const branch = employee.branchId
      ? await this.branchRepository.findById(employee.branchId)
      : null;
    const timezone = branch?.timezone || ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;
    return { branch, timezone };
  }

  /**
   * Canonical helper to resolve an employee's local attendance date string (YYYY-MM-DD)
   * in their authoritative branch timezone.
   */
  private async resolveAttendanceDateForEmployee(
    employee: EmployeeLean,
    date: Date = new Date(),
  ): Promise<{
    attendanceDate: string;
    timezone: string;
    branch: Branch | null;
  }> {
    const { branch, timezone } =
      await this.resolveEmployeeBranchAndTimezone(employee);
    const attendanceDate = AttendanceCalculationUtil.getAttendanceDateString(
      date,
      timezone,
    );
    return { attendanceDate, timezone, branch };
  }

  private async isOpenSessionExpired(
    attendance: AttendanceLean | null | undefined,
    branchTimezone: string,
    now: Date,
  ): Promise<boolean> {
    if (
      !attendance ||
      (attendance.status !== AttendanceStatus.CHECKED_IN &&
        attendance.status !== AttendanceStatus.ON_BREAK) ||
      attendance.checkOutTime !== null
    ) {
      return false;
    }

    const expiryCutoff = AttendanceCalculationUtil.getSessionExpiryCutoff(
      attendance.attendanceDate,
      attendance.shiftSnapshot,
      branchTimezone,
    );
    if (now.getTime() < expiryCutoff.getTime()) {
      return false;
    }

    if (
      this.payrollPeriodRepository &&
      typeof this.payrollPeriodRepository.findLockedOverlappingPeriod ===
        'function'
    ) {
      const lockedPeriod =
        await this.payrollPeriodRepository.findLockedOverlappingPeriod(
          attendance.attendanceDate,
          attendance.attendanceDate,
        );
      if (lockedPeriod) {
        return false;
      }
    }

    return true;
  }

  /**
   * Transitions an expired unclosed CHECKED_IN / ON_BREAK session to INCOMPLETE
   * (`checkoutNeedsReview = true`, `checkOutTime = null`, `overtimeMinutes = 0`)
   * without fabricating a checkout timestamp.
   */
  private async expireOpenSessionIfExpired(
    attendance: AttendanceLean | null | undefined,
    branchTimezone: string,
    now: Date,
    actorId?: Types.ObjectId,
    metadata?: ClientMetadata,
  ): Promise<{ expired: boolean; updated: AttendanceLean | null }> {
    const expired = await this.isOpenSessionExpired(
      attendance,
      branchTimezone,
      now,
    );
    if (!expired || !attendance) {
      return { expired: false, updated: attendance ?? null };
    }

    const reason = `Checkout window expired after shift end for ${attendance.attendanceDate}`;
    let updated: AttendanceLean | null = null;
    if (typeof this.attendanceRepository.expireStaleSession === 'function') {
      updated = await this.attendanceRepository.expireStaleSession(
        attendance._id,
        reason,
      );
    } else if (typeof this.attendanceRepository.updateById === 'function') {
      updated = await this.attendanceRepository.updateById(attendance._id, {
        status: AttendanceStatus.INCOMPLETE,
        checkoutNeedsReview: true,
        checkoutReviewReason: reason,
        overtimeMinutes: 0,
      });
    }

    if (updated && actorId) {
      await this.auditLogsService.createAuditLog({
        actorId,
        action: AuditAction.ATTENDANCE_FINALIZED,
        targetId: attendance._id,
        targetModel: AuditTargetModel.ATTENDANCE,
        ipAddress: metadata
          ? (normalizeClientIp(metadata.ipAddress) ?? null)
          : null,
        userAgent: metadata?.userAgent ?? null,
        details: {
          attendanceDate: attendance.attendanceDate,
          previousStatus: attendance.status,
          newStatus: AttendanceStatus.INCOMPLETE,
          checkoutNeedsReview: true,
          reason,
        },
      });
    }

    return { expired: true, updated: updated ?? attendance };
  }

  private sanitizeLocationAddress(address?: string): string | undefined {
    if (typeof address !== 'string') return undefined;
    const cleaned = address
      .replace(/<[^>]*>/g, '')
      .trim()
      .slice(0, 200);
    return cleaned || undefined;
  }

  private isValidCoordinatePair(
    latitude: unknown,
    longitude: unknown,
  ): boolean {
    return (
      typeof latitude === 'number' &&
      Number.isFinite(latitude) &&
      latitude >= -90 &&
      latitude <= 90 &&
      typeof longitude === 'number' &&
      Number.isFinite(longitude) &&
      longitude >= -180 &&
      longitude <= 180
    );
  }

  /**
   * Validates GPS coordinates/accuracy and verifies distance against branch geofence.
   * Fails closed if branch coordinates or radius are missing/invalid.
   */
  private verifyOfficeGpsLocation(
    location: GeoLocationDto | undefined,
    branch: Branch | null,
    isIpMatched: boolean,
    actionLabel: 'punch in' | 'punch out',
  ): GeoLocation {
    const clientLatitude = location?.latitude;
    const clientLongitude = location?.longitude;
    if (
      !location ||
      typeof clientLatitude !== 'number' ||
      typeof clientLongitude !== 'number' ||
      !this.isValidCoordinatePair(clientLatitude, clientLongitude)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Valid GPS coordinates (latitude and longitude) are required to ${actionLabel}.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      typeof location.accuracyMeters !== 'number' ||
      !Number.isFinite(location.accuracyMeters) ||
      location.accuracyMeters < 0
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Valid GPS accuracyMeters is required when GPS verification is active.',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Reject weak/cell-tower GPS locks (prevents false jumps & cheap spoofing)
    if (location.accuracyMeters > 100) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `GPS signal is too weak (accuracy: ${Math.round(location.accuracyMeters)}m). Step near a window and retry.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const branchLatitude = branch?.latitude;
    const branchLongitude = branch?.longitude;
    if (
      !branch ||
      typeof branchLatitude !== 'number' ||
      typeof branchLongitude !== 'number' ||
      !this.isValidCoordinatePair(branchLatitude, branchLongitude)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Branch geofence coordinates are not configured for GPS verification.',
        HttpStatus.FORBIDDEN,
      );
    }

    const allowedRadius =
      branch.radiusMeters ??
      BRANCH_VERIFICATION_CONSTANTS.DEFAULT_RADIUS_METERS;
    if (
      typeof allowedRadius !== 'number' ||
      !Number.isFinite(allowedRadius) ||
      allowedRadius < BRANCH_VERIFICATION_CONSTANTS.MIN_RADIUS_METERS ||
      allowedRadius > BRANCH_VERIFICATION_CONSTANTS.MAX_RADIUS_METERS
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Branch geofence radius is not configured for GPS verification.',
        HttpStatus.FORBIDDEN,
      );
    }

    const distance = AttendanceCalculationUtil.calculateHaversineDistance(
      clientLatitude,
      clientLongitude,
      branchLatitude,
      branchLongitude,
    );

    if (distance > allowedRadius) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `You are ${distance}m away from ${branch.name}. Must be within ${allowedRadius}m to ${actionLabel}.`,
        HttpStatus.FORBIDDEN,
      );
    }

    const address = this.sanitizeLocationAddress(location.address);
    return {
      latitude: clientLatitude,
      longitude: clientLongitude,
      accuracyMeters: location.accuracyMeters,
      ...(address ? { address } : {}),
      isWithinGeofence: true,
      isGeofenceVerified: true,
      isIpVerified: isIpMatched,
      distanceMeters: distance,
    };
  }

  /**
   * Validates optional remote location fields and builds an explicit unverified GeoLocation payload.
   */
  private validateOptionalRemoteLocation(
    location: GeoLocationDto,
  ): GeoLocation {
    const hasLat = location.latitude !== undefined;
    const hasLng = location.longitude !== undefined;
    if (
      (hasLat || hasLng) &&
      !this.isValidCoordinatePair(location.latitude, location.longitude)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'GPS coordinates must include valid latitude (-90 to 90) and longitude (-180 to 180).',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      location.accuracyMeters !== undefined &&
      (typeof location.accuracyMeters !== 'number' ||
        !Number.isFinite(location.accuracyMeters) ||
        location.accuracyMeters < 0)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'accuracyMeters must be a valid non-negative number.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const address = this.sanitizeLocationAddress(location.address);
    return {
      ...(hasLat ? { latitude: location.latitude } : {}),
      ...(hasLng ? { longitude: location.longitude } : {}),
      ...(location.accuracyMeters !== undefined
        ? { accuracyMeters: location.accuracyMeters }
        : {}),
      ...(address ? { address } : {}),
      isWithinGeofence: false,
      isGeofenceVerified: false,
      isIpVerified: false,
      distanceMeters: null,
    };
  }

  private sanitizeOptionalLocationCoords(location?: GeoLocationDto): {
    latitude?: number;
    longitude?: number;
    accuracyMeters?: number;
    address?: string;
  } {
    if (!location) return {};
    const hasValidCoords = this.isValidCoordinatePair(
      location.latitude,
      location.longitude,
    );
    const hasValidAccuracy =
      typeof location.accuracyMeters === 'number' &&
      Number.isFinite(location.accuracyMeters) &&
      location.accuracyMeters >= 0;
    const address = this.sanitizeLocationAddress(location.address);
    return {
      ...(hasValidCoords
        ? {
            latitude: location.latitude,
            longitude: location.longitude,
          }
        : {}),
      ...(hasValidAccuracy ? { accuracyMeters: location.accuracyMeters } : {}),
      ...(address ? { address } : {}),
    };
  }

  /**
   * Evaluates check-out location/network verification metadata.
   * Note: IP_ONLY enforcement already throws 403 Forbidden via authorizeEmployeeAttendanceIpPolicy
   * before checkout execution; GPS_ONLY retains non-blocking HR-review flags.
   */
  private evaluateCheckOutVerification(
    location: GeoLocationDto | undefined,
    workMode: WorkMode,
    branch: Branch | null,
    ipAddress: string | null,
    ipPolicyDecision?: OfficeAttendanceIpDecision,
  ): {
    checkOutLocation?: GeoLocation;
    checkoutNeedsReview: boolean;
    checkoutReviewReason: string | null;
    ipVerificationAudit?: Record<string, unknown>;
  } {
    const safeCoords = this.sanitizeOptionalLocationCoords(location);

    if (workMode !== WorkMode.OFFICE) {
      return {
        ...(location !== undefined
          ? {
              checkOutLocation: {
                ...safeCoords,
                isWithinGeofence: false,
                isGeofenceVerified: false,
                isIpVerified: false,
                distanceMeters: null,
              },
            }
          : {}),
        checkoutNeedsReview: false,
        checkoutReviewReason: null,
      };
    }

    const verificationMode = resolveBranchVerificationMode(branch);

    if (verificationMode === OfficeVerificationMode.IP_ONLY) {
      const ipResolution = this.resolveAttendanceVerificationIp(
        ipAddress,
        'check-out',
      );
      const decision =
        ipPolicyDecision ??
        evaluateOfficeAttendanceIpPolicy({
          action: 'check-out',
          workMode,
          branch,
          ipResolution,
        });

      return {
        checkOutLocation: {
          ...safeCoords,
          isWithinGeofence: false,
          isGeofenceVerified: false,
          isIpVerified: decision.isIpVerified,
          distanceMeters: null,
          ...(decision.isSimulatedIp && decision.simulatedIp
            ? {
                isSimulatedIp: true,
                simulatedIp: decision.simulatedIp,
              }
            : {}),
        },
        checkoutNeedsReview: false,
        checkoutReviewReason: null,
        ...(decision.ipVerificationAudit
          ? { ipVerificationAudit: decision.ipVerificationAudit }
          : {}),
      };
    }

    // GPS_ONLY checkout verification (never blocks checkout)
    const branchLat = branch?.latitude;
    const branchLng = branch?.longitude;
    const allowedRadius =
      branch?.radiusMeters ??
      BRANCH_VERIFICATION_CONSTANTS.DEFAULT_RADIUS_METERS;
    const hasValidBranchGeo =
      Boolean(branch) &&
      typeof branchLat === 'number' &&
      typeof branchLng === 'number' &&
      this.isValidCoordinatePair(branchLat, branchLng) &&
      typeof allowedRadius === 'number' &&
      Number.isFinite(allowedRadius) &&
      allowedRadius >= BRANCH_VERIFICATION_CONSTANTS.MIN_RADIUS_METERS &&
      allowedRadius <= BRANCH_VERIFICATION_CONSTANTS.MAX_RADIUS_METERS;

    if (!hasValidBranchGeo || branchLat == null || branchLng == null) {
      return {
        checkOutLocation: {
          ...safeCoords,
          isWithinGeofence: false,
          isGeofenceVerified: false,
          isIpVerified: false,
          distanceMeters: null,
        },
        checkoutNeedsReview: true,
        checkoutReviewReason: 'BRANCH_COORDS_MISSING',
      };
    }

    const clientLat = location?.latitude;
    const clientLng = location?.longitude;
    if (
      !location ||
      typeof clientLat !== 'number' ||
      typeof clientLng !== 'number' ||
      !this.isValidCoordinatePair(clientLat, clientLng)
    ) {
      return {
        checkOutLocation: {
          ...safeCoords,
          isWithinGeofence: false,
          isGeofenceVerified: false,
          isIpVerified: false,
          distanceMeters: null,
        },
        checkoutNeedsReview: true,
        checkoutReviewReason: 'LOCATION_UNAVAILABLE',
      };
    }

    const distance = AttendanceCalculationUtil.calculateHaversineDistance(
      clientLat,
      clientLng,
      branchLat,
      branchLng,
    );

    const hasAcceptableAccuracy =
      typeof location.accuracyMeters === 'number' &&
      Number.isFinite(location.accuracyMeters) &&
      location.accuracyMeters >= 0 &&
      location.accuracyMeters <= 100;

    if (!hasAcceptableAccuracy) {
      return {
        checkOutLocation: {
          ...safeCoords,
          isWithinGeofence: false,
          isGeofenceVerified: false,
          isIpVerified: false,
          distanceMeters: distance,
        },
        checkoutNeedsReview: true,
        checkoutReviewReason: 'INACCURATE_GPS',
      };
    }

    const isWithinGeofence = distance <= allowedRadius;
    return {
      checkOutLocation: {
        ...safeCoords,
        isWithinGeofence,
        isGeofenceVerified: isWithinGeofence,
        isIpVerified: false,
        distanceMeters: distance,
      },
      checkoutNeedsReview: !isWithinGeofence,
      checkoutReviewReason: isWithinGeofence ? null : 'OUTSIDE_GEOFENCE',
    };
  }

  /**
   * Resolves the authoritative effective employment end date for an employee
   * taking into account status-specific lifecycle fields without assuming a fixed precedence.
   */
  private getAuthoritativeEffectiveEndDate(employee: {
    employmentStatus?: EmploymentStatus;
    lastWorkingDate?: Date | null;
    resignationDate?: Date | null;
    terminationDate?: Date | null;
  }): Date | undefined {
    const emp = employee;

    if (emp.employmentStatus === EmploymentStatus.TERMINATED) {
      // In termination, both terminationDate and lastWorkingDate represent authoritative bounds.
      // An employee cannot work past either their termination date or their last working date.
      if (emp.lastWorkingDate && emp.terminationDate) {
        return emp.lastWorkingDate < emp.terminationDate
          ? emp.lastWorkingDate
          : emp.terminationDate;
      }
      return (
        emp.terminationDate ??
        emp.lastWorkingDate ??
        emp.resignationDate ??
        undefined
      );
    }

    if (
      emp.employmentStatus === EmploymentStatus.RESIGNED ||
      emp.employmentStatus === EmploymentStatus.NOTICE_PERIOD
    ) {
      // In resignation/notice period, lastWorkingDate defines the completion of the notice period.
      // If lastWorkingDate is not explicitly set, fallback to resignationDate, then terminationDate.
      return (
        emp.lastWorkingDate ??
        emp.resignationDate ??
        emp.terminationDate ??
        undefined
      );
    }

    // For any other status (ACTIVE, PROBATION, etc.)
    return (
      emp.lastWorkingDate ??
      emp.terminationDate ??
      emp.resignationDate ??
      undefined
    );
  }

  /**
   * Centralized business rule verifying an employee's employment eligibility
   * for recording attendance operations (check-in, check-out, break start/end, regularization).
   */
  private validateAttendanceEligibility(
    employee: EmployeeLean,
    currentDate: Date | string = new Date(),
    timezone: string = ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
    options?: { isHistoricalAdminEntry?: boolean },
  ): void {
    const attendanceDateStr =
      typeof currentDate === 'string'
        ? currentDate
        : AttendanceCalculationUtil.getAttendanceDateString(
            currentDate,
            timezone,
          );

    // 1. Effective start date: cannot record attendance before dateOfJoining
    if (employee.dateOfJoining) {
      const joiningDateStr = AttendanceCalculationUtil.getAttendanceDateString(
        employee.dateOfJoining,
        timezone,
      );
      if (attendanceDateStr < joiningDateStr) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Employee is not eligible to record attendance before joining date',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    // 2. Effective end date: resolved authoritatively without assuming static field precedence
    const effectiveEndDate = this.getAuthoritativeEffectiveEndDate(employee);

    if (effectiveEndDate) {
      const endDateStr = AttendanceCalculationUtil.getAttendanceDateString(
        effectiveEndDate,
        timezone,
      );
      if (attendanceDateStr > endDateStr) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Employee is not eligible to record attendance after effective end date',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    // 3. Status rule: ACTIVE, PROBATION, NOTICE_PERIOD are allowed; TERMINATED, RESIGNED are rejected
    if (!ActiveEmploymentStatuses.includes(employee.employmentStatus)) {
      const isSeparated =
        employee.employmentStatus === EmploymentStatus.TERMINATED ||
        employee.employmentStatus === EmploymentStatus.RESIGNED;

      if (options?.isHistoricalAdminEntry && isSeparated && effectiveEndDate) {
        // Authorized Admin/HR historical entry within validated legitimate employment period
        // (between dateOfJoining and authoritative effectiveEndDate) for separated employees.
        return;
      }

      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Employee is not eligible to record attendance',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  /**
   * Helper to detect MongoDB unique compound index duplicate key error (code 11000).
   * Covers native driver, MongoServerError, MongoBulkWriteError, and nested transaction causes.
   */
  private isMongoDuplicateKeyError(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) {
      return false;
    }
    const err = error as Record<string, unknown>;
    if (err.code === 11000) {
      return true;
    }
    if (typeof err.message === 'string' && err.message.includes('E11000')) {
      return true;
    }
    if (err.name === 'MongoServerError' && err.code === 11000) {
      return true;
    }
    if (err.name === 'MongoBulkWriteError' && err.code === 11000) {
      return true;
    }
    if (err.cause && typeof err.cause === 'object') {
      const cause = err.cause as Record<string, unknown>;
      if (
        cause.code === 11000 ||
        (typeof cause.message === 'string' && cause.message.includes('E11000'))
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Resolves the authenticated user's Employee record and validates employment eligibility for attendance.
   */
  private async getEligibleEmployeeForAttendance(
    userId: Types.ObjectId,
    currentDate: Date = new Date(),
  ): Promise<EmployeeLean> {
    const employee = await this.getEmployeeForUser(userId);
    const { timezone } = await this.resolveEmployeeBranchAndTimezone(employee);
    this.validateAttendanceEligibility(employee, currentDate, timezone);
    return employee;
  }

  /**
   * Resolves the active attendance session for an employee.
   * If today's attendance record is active (CHECKED_IN or ON_BREAK), returns it.
   * Otherwise, checks for an unclosed active session across midnight (e.g. overnight shift from yesterday).
   * Falls back to today's completed record or null.
   */
  private async resolveActiveOrTodayAttendance(
    employeeId: Types.ObjectId,
    todayDateStr: string,
  ): Promise<AttendanceLean | null> {
    const todayAttendance =
      await this.attendanceRepository.findByEmployeeAndDate(
        employeeId,
        todayDateStr,
      );

    if (
      todayAttendance &&
      (todayAttendance.status === AttendanceStatus.CHECKED_IN ||
        todayAttendance.status === AttendanceStatus.ON_BREAK)
    ) {
      return todayAttendance;
    }

    const activeSession =
      await this.attendanceRepository.findActiveSessionByEmployee(employeeId);
    if (activeSession) {
      return activeSession;
    }

    return todayAttendance;
  }

  /**
   * Employee check-in workflow.
   */
  async checkIn(
    actorId: Types.ObjectId,
    dto: CheckInDto,
    metadata: ClientMetadata,
  ): Promise<AttendanceResponse> {
    const now = new Date();
    const employee = await this.getEligibleEmployeeForAttendance(actorId, now);

    // Layer 1: Authoritative branch timezone and canonical attendance date string
    const {
      attendanceDate: calendarAttendanceDate,
      timezone: branchTimezone,
      branch,
    } = await this.resolveAttendanceDateForEmployee(employee, now);

    const todayRecord = await this.attendanceRepository.findByEmployeeAndDate(
      employee._id,
      calendarAttendanceDate,
    );
    if (todayRecord && todayRecord.checkInTime !== null) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Already checked in for today (${calendarAttendanceDate})`,
        HttpStatus.CONFLICT,
      );
    }

    // Detect active open session; reject immediately if still open, otherwise expire after auth passes
    const activeSession =
      await this.attendanceRepository.findActiveSessionByEmployee(employee._id);
    let pendingExpiredActiveSession: AttendanceLean | null = null;
    if (activeSession) {
      const expired = await this.isOpenSessionExpired(
        activeSession,
        branchTimezone,
        now,
      );
      if (!expired) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `You have an active check-in session in progress from ${activeSession.attendanceDate}. Please check out before checking in again.`,
          HttpStatus.CONFLICT,
        );
      }
      pendingExpiredActiveSession = activeSession;
    }

    // Resolve shift before evaluating overnight anchor so post-midnight check-ins
    // resolve to yesterdayDate before validating today's leave records.
    const shift = await this.shiftService.resolveShift(employee.shiftId, null, {
      employeeId: employee._id,
      attendanceDate: calendarAttendanceDate,
      isAdminOverride: false,
    });

    const shiftParams: ShiftCalculationParams = {
      startTime: shift.startTime,
      endTime: shift.endTime,
      isOvernight: shift.isOvernight,
      gracePeriodMinutes: shift.gracePeriodMinutes,
      minWorkMinutesForFullDay: shift.minWorkMinutesForFullDay,
      minWorkMinutesForHalfDay: shift.minWorkMinutesForHalfDay,
      overtimeThresholdMinutes: shift.overtimeThresholdMinutes,
    };

    let attendanceDate = calendarAttendanceDate;
    let existing = todayRecord;
    let isHalfDayCheckIn = false;
    let halfDaySessionToWork: HalfDaySession | null = null;

    // Normalize legacy attendanceType to workMode once up front
    if (!dto.workMode && dto.attendanceType) {
      dto.workMode =
        dto.attendanceType === 'REGULAR'
          ? WorkMode.OFFICE
          : (dto.attendanceType as WorkMode);
    }

    // Overnight Shift Anchor Resolution:
    // If shift is overnight and `now` falls in yesterday's overnight shift window,
    // attribute post-midnight check-in to yesterday before validating today's records,
    // UNLESS yesterday was a weekly off / mandatory holiday without explicit authorization.
    if (shift && shift.isOvernight) {
      const yesterdayDate = AttendanceCalculationUtil.getPreviousDateString(
        calendarAttendanceDate,
      );
      const yesterdayShiftWindow = AttendanceCalculationUtil.getShiftWindow(
        yesterdayDate,
        shiftParams,
        branchTimezone,
      );
      const todayShiftWindow = AttendanceCalculationUtil.getShiftWindow(
        calendarAttendanceDate,
        shiftParams,
        branchTimezone,
      );

      // Anchor post-midnight punches to yesterday's overnight shift only within a bounded
      // post-shift buffer (never reaching halfway into today's shift cycle).
      const maxAnchorBufferMs =
        ATTENDANCE_CONSTANTS.OVERNIGHT_POST_SHIFT_ANCHOR_BUFFER_MINUTES *
        60 *
        1000;
      const midpointToNextShiftMs = Math.max(
        0,
        Math.floor(
          (todayShiftWindow.shiftStart.getTime() -
            yesterdayShiftWindow.shiftEnd.getTime()) /
            2,
        ),
      );
      const anchorBufferMs = Math.min(maxAnchorBufferMs, midpointToNextShiftMs);
      if (
        now.getTime() >= yesterdayShiftWindow.shiftStart.getTime() &&
        now.getTime() <=
          yesterdayShiftWindow.shiftEnd.getTime() + anchorBufferMs
      ) {
        const yesterdayRecord =
          await this.attendanceRepository.findByEmployeeAndDate(
            employee._id,
            yesterdayDate,
          );
        const yesterdayOffCtx = await this.resolveOffDayContext(
          yesterdayDate,
          employee.branchId,
        );

        if (yesterdayRecord && yesterdayRecord.checkInTime === null) {
          if (
            !yesterdayOffCtx.isOffDay ||
            yesterdayRecord.status === AttendanceStatus.HALF_DAY
          ) {
            attendanceDate = yesterdayDate;
            existing = yesterdayRecord;
          }
        } else if (
          !yesterdayRecord &&
          (!todayRecord || todayRecord.checkInTime === null)
        ) {
          const isRemoteRequestedForYesterday =
            dto.workMode === WorkMode.WORK_FROM_HOME ||
            dto.workMode === WorkMode.ON_DUTY;
          let hasExplicitYesterdayAuthorization = false;
          if (
            yesterdayOffCtx.isOffDay &&
            isRemoteRequestedForYesterday &&
            dto.workMode &&
            this.workModeRequestService
          ) {
            const approvedYesterdayReq =
              await this.workModeRequestService.findApprovedRequestForAttendance(
                employee._id,
                yesterdayDate,
                dto.workMode,
              );
            hasExplicitYesterdayAuthorization = Boolean(approvedYesterdayReq);
          }

          if (!yesterdayOffCtx.isOffDay || hasExplicitYesterdayAuthorization) {
            // Next day having ON_LEAVE / no punch must not block yesterday's overnight shift check-in
            attendanceDate = yesterdayDate;
            existing = null;
          }
        }
      }
    }

    if (existing) {
      if (existing.checkInTime !== null) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Already checked in for today (${attendanceDate})`,
          HttpStatus.CONFLICT,
        );
      }

      if (existing.status === AttendanceStatus.ABSENT) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Cannot check in: attendance for ${attendanceDate} is already finalized as ABSENT. Please submit an Attendance Regularization request if you worked on this date.`,
          HttpStatus.CONFLICT,
        );
      }

      // Record exists with checkInTime === null (e.g. pre-created by approved leave)
      if (existing.leaveRequestId && this.leaveRequestRepository) {
        const leaveRequest = await this.leaveRequestRepository.findById(
          existing.leaveRequestId,
        );

        if (
          leaveRequest &&
          leaveRequest.status === LeaveRequestStatus.APPROVED
        ) {
          if (!leaveRequest.isHalfDay) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              `Cannot check in: You have an approved full-day leave for today (${attendanceDate}). If you reported to work, your leave must first be cancelled via the leave cancellation workflow.`,
              HttpStatus.CONFLICT,
            );
          }
          isHalfDayCheckIn = true;
          halfDaySessionToWork = leaveRequest.halfDaySession;
        } else if (
          leaveRequest &&
          leaveRequest.status !== LeaveRequestStatus.CANCELLED &&
          leaveRequest.status !== LeaveRequestStatus.REJECTED
        ) {
          if (!leaveRequest.isHalfDay) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              `Cannot check in: You have an active leave request for today (${attendanceDate}) in status ${leaveRequest.status}.`,
              HttpStatus.CONFLICT,
            );
          }
          isHalfDayCheckIn = true;
          halfDaySessionToWork = leaveRequest.halfDaySession;
        }
      } else if (existing.status === AttendanceStatus.ON_LEAVE) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Cannot check in: You have an approved full-day leave for today (${attendanceDate}). If you reported to work, your leave must first be cancelled via the leave cancellation workflow.`,
          HttpStatus.CONFLICT,
        );
      } else if (existing.status === AttendanceStatus.HALF_DAY) {
        isHalfDayCheckIn = true;
      }
    }

    // 3. Validate workMode authorization (WFH and ON_DUTY strictly require DB-verified approved request for employee & date)
    const isRemoteRequested =
      dto.workMode === WorkMode.WORK_FROM_HOME ||
      dto.workMode === WorkMode.ON_DUTY;

    let approvedWorkModeRequestId: Types.ObjectId | null = null;

    if (isRemoteRequested && dto.workMode) {
      const approvedRequest = this.workModeRequestService
        ? await this.workModeRequestService.findApprovedRequestForAttendance(
            employee._id,
            attendanceDate,
            dto.workMode,
          )
        : null;

      if (!approvedRequest) {
        const label =
          dto.workMode === WorkMode.WORK_FROM_HOME ? 'WFH' : 'On Duty';
        throw new AppError(
          ErrorCode.FORBIDDEN,
          `Cannot check in as ${label}: No approved ${label} request found for ${attendanceDate}.`,
          HttpStatus.FORBIDDEN,
        );
      }

      approvedWorkModeRequestId = approvedRequest._id;
    }

    // 4. Source telemetry (audit only) & Network/Geofence Verification
    const resolvedSource =
      dto.source === AttendanceSource.MOBILE ||
      Boolean(dto.deviceInfo?.deviceId) ||
      /Mobile|Android|iPhone|iPad/i.test(metadata.userAgent || '')
        ? AttendanceSource.MOBILE
        : AttendanceSource.WEB;

    let geofenceResult:
      | {
          isWithinGeofence: boolean | null;
          isGeofenceVerified: boolean;
          isIpVerified: boolean;
          distanceMeters: number | null;
          isSimulatedIp?: boolean;
          simulatedIp?: string;
        }
      | undefined;
    let simulatedCheckInAuditDetails: Record<string, unknown> | undefined;

    if (!isRemoteRequested) {
      if (!branch) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'No office branch assigned to this employee.',
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }

      const verificationMode = resolveBranchVerificationMode(branch);

      if (verificationMode === OfficeVerificationMode.IP_ONLY) {
        const ipDecision = this.authorizeEmployeeAttendanceIpPolicy({
          employee,
          action: 'check-in',
          workMode: WorkMode.OFFICE,
          branch,
          rawIpAddress: metadata.ipAddress,
        });
        simulatedCheckInAuditDetails = ipDecision.ipVerificationAudit;

        geofenceResult = {
          isWithinGeofence: false,
          isGeofenceVerified: false,
          isIpVerified: ipDecision.isIpVerified,
          distanceMeters: null,
          ...(ipDecision.isSimulatedIp && ipDecision.simulatedIp
            ? {
                isSimulatedIp: true,
                simulatedIp: ipDecision.simulatedIp,
              }
            : {}),
        };
      } else {
        // GPS_ONLY: identical for both WEB and MOBILE requests
        const verifiedOfficeLocation = this.verifyOfficeGpsLocation(
          dto.location,
          branch,
          false,
          'punch in',
        );
        geofenceResult = {
          isWithinGeofence: verifiedOfficeLocation.isWithinGeofence ?? false,
          isGeofenceVerified:
            verifiedOfficeLocation.isGeofenceVerified ?? false,
          isIpVerified: false,
          distanceMeters: verifiedOfficeLocation.distanceMeters ?? null,
        };
      }
    } else {
      if (dto.location !== undefined) {
        this.validateOptionalRemoteLocation(dto.location);
      }
      geofenceResult = {
        isWithinGeofence: false,
        isGeofenceVerified: false,
        isIpVerified: false,
        distanceMeters: null,
      };
    }

    // Only expire previous stale session after all authorization checks pass
    if (pendingExpiredActiveSession) {
      await this.expireOpenSessionIfExpired(
        pendingExpiredActiveSession,
        branchTimezone,
        now,
        actorId,
        metadata,
      );
    }

    // 5. Snapshot shift and compute late marking (skipping scheduled-day late penalties on weekly offs & mandatory holidays)
    const shiftWindow = AttendanceCalculationUtil.getShiftWindow(
      attendanceDate,
      shiftParams,
      branchTimezone,
    );
    const checkInOffDayCtx = await this.resolveOffDayContext(
      attendanceDate,
      employee.branchId,
    );

    let isLate = false;
    let lateMinutes = 0;

    if (checkInOffDayCtx.isOffDay) {
      isLate = false;
      lateMinutes = 0;
    } else if (isHalfDayCheckIn) {
      const shiftDurationMs =
        shiftWindow.shiftEnd.getTime() - shiftWindow.shiftStart.getTime();
      const shiftMidpoint = new Date(
        shiftWindow.shiftStart.getTime() + shiftDurationMs / 2,
      );

      if (halfDaySessionToWork === HalfDaySession.FIRST_HALF) {
        // Leave was for FIRST_HALF -> Employee is expected to work the SECOND_HALF!
        if (now.getTime() < shiftMidpoint.getTime()) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Cannot check in during your approved first-half leave period. You are eligible to check in for the second-half session starting at ${shiftMidpoint.toISOString()}.`,
            HttpStatus.BAD_REQUEST,
          );
        }
        // Punching in for the second-half working session: grace period starts at shiftMidpoint
        const secondHalfWindow: ShiftWindow = {
          shiftStart: shiftMidpoint,
          shiftEnd: shiftWindow.shiftEnd,
          gracePeriodEnd: new Date(
            shiftMidpoint.getTime() + shift.gracePeriodMinutes * 60 * 1000,
          ),
        };
        const lateCalc = AttendanceCalculationUtil.calculateLate(
          now,
          secondHalfWindow,
        );
        isLate = lateCalc.isLate;
        lateMinutes = lateCalc.lateMinutes;
      } else if (halfDaySessionToWork === HalfDaySession.SECOND_HALF) {
        // Leave was for SECOND_HALF -> Employee is expected to work the FIRST_HALF!
        if (now.getTime() >= shiftMidpoint.getTime()) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Cannot check in during your approved second-half leave period. Your working session for the first half ended at ${shiftMidpoint.toISOString()}.`,
            HttpStatus.BAD_REQUEST,
          );
        }
        // Punching in for the first-half working session: standard late from shiftStart
        const lateCalc = AttendanceCalculationUtil.calculateLate(
          now,
          shiftWindow,
        );
        isLate = lateCalc.isLate;
        lateMinutes = lateCalc.lateMinutes;
      } else {
        // Unspecified half-day session:
        if (now.getTime() >= shiftMidpoint.getTime()) {
          const secondHalfWindow: ShiftWindow = {
            shiftStart: shiftMidpoint,
            shiftEnd: shiftWindow.shiftEnd,
            gracePeriodEnd: new Date(
              shiftMidpoint.getTime() + shift.gracePeriodMinutes * 60 * 1000,
            ),
          };
          const lateCalc = AttendanceCalculationUtil.calculateLate(
            now,
            secondHalfWindow,
          );
          isLate = lateCalc.isLate;
          lateMinutes = lateCalc.lateMinutes;
        } else {
          const lateCalc = AttendanceCalculationUtil.calculateLate(
            now,
            shiftWindow,
          );
          isLate = lateCalc.isLate;
          lateMinutes = lateCalc.lateMinutes;
        }
      }
    } else {
      const lateCalc = AttendanceCalculationUtil.calculateLate(
        now,
        shiftWindow,
      );
      isLate = lateCalc.isLate;
      lateMinutes = lateCalc.lateMinutes;
    }

    const session = await this.connection.startSession();
    let saved: AttendanceLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        await this.assertAttendanceDateNotInLockedPayroll(
          attendanceDate,
          'check in',
          s,
        );

        const createData = AttendanceMapper.toCheckInCreateData({
          employeeId: employee._id,
          attendanceDate,
          shift,
          checkInTime: now,
          isLate,
          lateMinutes,
          dto,
          timezone: branchTimezone,
          ipAddress: normalizeClientIp(metadata.ipAddress),
          resolvedSource,
          workModeRequestId: approvedWorkModeRequestId,
          geofenceResult,
        });

        if (existing) {
          const updated =
            await this.attendanceRepository.updateCheckInForExistingLeave(
              existing._id,
              {
                ...createData,
                leaveRequestId: existing.leaveRequestId, // preserve approved leave reference
              },
              s,
            );

          if (!updated) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              `Already checked in for today (${attendanceDate})`,
              HttpStatus.CONFLICT,
            );
          }
          saved = updated;
        } else {
          saved = await this.attendanceRepository.create(createData, s);
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.ATTENDANCE_CHECK_IN,
            targetId: saved._id,
            targetModel: AuditTargetModel.ATTENDANCE,
            ipAddress: normalizeClientIp(metadata.ipAddress),
            userAgent: metadata.userAgent,
            details: {
              attendanceDate,
              workMode: createData.workMode,
              workModeRequestId: approvedWorkModeRequestId,
              isLate,
              lateMinutes,
              isHalfDayLeave: isHalfDayCheckIn,
              leaveRequestId: existing?.leaveRequestId ?? null,
              ...(simulatedCheckInAuditDetails ?? {}),
            },
          },
          s,
        );
      });
    } catch (error: unknown) {
      if (this.isMongoDuplicateKeyError(error)) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Already checked in for today (${attendanceDate})`,
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    } finally {
      await session.endSession();
    }

    if (isLate && this.crmNotificationsService && employee.reportingManagerId) {
      const recipients =
        await this.crmNotificationsService.resolveManagerAndApproverUserIds({
          reportingManagerEmployeeId: employee.reportingManagerId,
        });
      await this.crmNotificationsService.notifyManyUsersSafe(recipients, {
        actorUserId: actorId,
        category: NotificationCategory.ATTENDANCE_UPDATED,
        title: `Late Check-In (${attendanceDate})`,
        message: `An employee recorded a late check-in (${lateMinutes} min) on ${attendanceDate}.`,
        entityType: 'Attendance',
        entityId: saved!._id,
        idempotencyKey: `att:late:${saved!._id.toString()}`,
      });
    }

    return AttendanceMapper.toResponse(saved!);
  }

  /**
   * Admin / HR Manual Attendance Entry workflow.
   * Allows authorized HR/Admin to manually record or backdate attendance.
   * Only in this workflow is an explicit shiftId override accepted and validated against active shifts.
   */
  async recordManualAttendance(
    actorId: Types.ObjectId,
    dto: AdminManualAttendanceDto,
    metadata: ClientMetadata,
  ): Promise<AttendanceResponse> {
    const hasAdminPermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.ATTENDANCE_EDIT,
    );

    if (!hasAdminPermission) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permissions to manually record employee attendance',
        HttpStatus.FORBIDDEN,
      );
    }

    const targetEmployeeId = new Types.ObjectId(dto.employeeId);
    const targetEmployee =
      await this.employeeRepository.findById(targetEmployeeId);
    if (!targetEmployee) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Target employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const { timezone: branchTimezone } =
      await this.resolveEmployeeBranchAndTimezone(targetEmployee);
    this.validateAttendanceEligibility(
      targetEmployee,
      dto.attendanceDate,
      branchTimezone,
      { isHistoricalAdminEntry: true },
    );

    const existing = await this.attendanceRepository.findByEmployeeAndDate(
      targetEmployee._id,
      dto.attendanceDate,
    );
    if (existing) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Attendance record already exists for ${dto.attendanceDate}`,
        HttpStatus.CONFLICT,
      );
    }

    // Step 1: In Admin Manual Entry, explicit shiftId IS accepted and validated
    const shift = await this.shiftService.resolveShift(
      targetEmployee.shiftId,
      dto.shiftId ? new Types.ObjectId(dto.shiftId) : null,
      {
        employeeId: targetEmployee._id,
        attendanceDate: dto.attendanceDate,
        isAdminOverride: true,
      },
    );

    const checkInTime = AttendanceCalculationUtil.parsePunchTimestamp(
      dto.checkInTime,
      dto.attendanceDate,
      branchTimezone,
    );
    if (!checkInTime) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'checkInTime is an invalid date string',
        HttpStatus.BAD_REQUEST,
      );
    }

    const checkOutTime = dto.checkOutTime
      ? this.parsePunchTimestampWithOvernight(
          dto.checkOutTime,
          dto.attendanceDate,
          branchTimezone,
          shift.isOvernight,
          checkInTime,
        )
      : null;
    if (dto.checkOutTime && !checkOutTime) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'checkOutTime is an invalid date string',
        HttpStatus.BAD_REQUEST,
      );
    }

    const shiftParams = this.buildShiftCalculationParams(shift);

    const shiftWindow = AttendanceCalculationUtil.getShiftWindow(
      dto.attendanceDate,
      shiftParams,
      branchTimezone,
    );

    this.validateShiftWindowPunchTimestamps({
      employeeId: targetEmployee._id,
      attendanceDate: dto.attendanceDate,
      timeZone: branchTimezone,
      shift,
      shiftWindow,
      checkInTime,
      checkOutTime,
      rawCheckInInput: dto.checkInTime,
      rawCheckOutInput: dto.checkOutTime ?? null,
      checkInFieldName: 'checkInTime',
      checkOutFieldName: 'checkOutTime',
      disallowFutureTimestamps: false,
      logPrefix: 'AdminManualAttendance',
      chronologyErrorMessage: 'checkInTime must be earlier than checkOutTime',
      outOfWindowErrorMessage: `Entered punch times do not align with resolved shift ${shift.name} (${shift.code}, ${shift.startTime}–${shift.endTime}). Verify the attendance times or select an explicit Shift Override.`,
    });

    const manualOffDayCtx = await this.resolveOffDayContext(
      dto.attendanceDate,
      targetEmployee.branchId,
    );
    const lateCalc = manualOffDayCtx.isOffDay
      ? { isLate: false, lateMinutes: 0 }
      : AttendanceCalculationUtil.calculateLate(checkInTime, shiftWindow);

    let totalBreakMinutes = 0;
    let effectiveBreakMinutes: number | undefined;
    let actualWorkMinutes: number | undefined;
    let totalWorkMinutes = 0;
    let overtimeMinutes = 0;
    let earlyCalc = { isEarlyDeparture: false, earlyDepartureMinutes: 0 };
    let dayStatus = AttendanceStatus.CHECKED_IN;

    if (checkOutTime) {
      const completed =
        AttendanceCalculationUtil.evaluateCompletedAttendanceMetrics({
          checkInTime,
          checkOutTime,
          shiftWindow,
          shiftParams,
          breaks: [],
          recordedBreakMinutes: dto.breakDurationMinutes,
          breakPolicy: 'SHIFT_BASELINE_FLOOR',
        });
      totalBreakMinutes = completed.totalBreakMinutes;
      effectiveBreakMinutes = completed.effectiveBreakMinutes;
      actualWorkMinutes = completed.actualWorkMinutes;
      totalWorkMinutes = completed.totalWorkMinutes;
      overtimeMinutes = completed.overtimeMinutes;
      earlyCalc = {
        isEarlyDeparture: completed.isEarlyDeparture,
        earlyDepartureMinutes: completed.earlyDepartureMinutes,
      };
      dayStatus = completed.status;
    }

    const session = await this.connection.startSession();
    let saved: AttendanceLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        await this.assertAttendanceDateNotInLockedPayroll(
          dto.attendanceDate,
          'record manual attendance',
          s,
        );

        const resolvedWorkMode =
          dto.workMode ??
          (dto.attendanceType === 'WORK_FROM_HOME'
            ? WorkMode.WORK_FROM_HOME
            : dto.attendanceType === 'ON_DUTY'
              ? WorkMode.ON_DUTY
              : WorkMode.OFFICE);

        const createData = AttendanceMapper.toCheckInCreateData({
          employeeId: targetEmployee._id,
          attendanceDate: dto.attendanceDate,
          shift,
          checkInTime,
          isLate: lateCalc.isLate,
          lateMinutes: lateCalc.lateMinutes,
          dto: {
            workMode: resolvedWorkMode,
            source: AttendanceSource.ADMIN_MANUAL,
            notes: dto.notes,
          },
          timezone: branchTimezone,
          ipAddress: metadata.ipAddress,
        });

        if (checkOutTime) {
          createData.checkOutTime = checkOutTime;
          createData.status = dayStatus;
          createData.totalBreakMinutes = totalBreakMinutes;
          if (effectiveBreakMinutes !== undefined) {
            createData.effectiveBreakMinutes = effectiveBreakMinutes;
          }
          if (actualWorkMinutes !== undefined) {
            createData.actualWorkMinutes = actualWorkMinutes;
          }
          createData.totalWorkMinutes = totalWorkMinutes;
          createData.overtimeMinutes = overtimeMinutes;
          createData.isEarlyDeparture = earlyCalc.isEarlyDeparture;
          createData.earlyDepartureMinutes = earlyCalc.earlyDepartureMinutes;
          createData.checkOutSource = AttendanceSource.ADMIN_MANUAL;
        }

        saved = await this.attendanceRepository.create(createData, s);

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.ATTENDANCE_CHECK_IN,
            targetId: saved._id,
            targetModel: AuditTargetModel.ATTENDANCE,
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
            details: {
              attendanceDate: dto.attendanceDate,
              isManualEntry: true,
              isShiftOverride: Boolean(dto.shiftId),
              assignedShiftId: targetEmployee.shiftId?.toString() ?? null,
              shiftId: shift._id.toString(),
              shiftCode: shift.code,
              workMode: resolvedWorkMode,
              ...(dto.notes ? { notes: dto.notes } : {}),
            },
          },
          s,
        );
      });
    } catch (error: unknown) {
      if (this.isMongoDuplicateKeyError(error)) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Attendance already recorded for date (${dto.attendanceDate})`,
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    } finally {
      await session.endSession();
    }

    if (
      this.crmNotificationsService &&
      targetEmployee.userId &&
      !new Types.ObjectId(targetEmployee.userId).equals(actorId)
    ) {
      await this.crmNotificationsService.notifyUserSafe({
        recipientUserId: targetEmployee.userId,
        actorUserId: actorId,
        category: NotificationCategory.ATTENDANCE_UPDATED,
        title: `Attendance Recorded (${dto.attendanceDate})`,
        message: `HR/Admin recorded attendance entry for ${dto.attendanceDate}.`,
        entityType: 'Attendance',
        entityId: saved!._id,
        idempotencyKey: `att:manual:${saved!._id.toString()}`,
      });
    }

    return AttendanceMapper.toResponse(saved!);
  }

  /**
   * Employee check-out workflow.
   */
  async checkOut(
    actorId: Types.ObjectId,
    dto: CheckOutDto,
    metadata: ClientMetadata,
  ): Promise<AttendanceResponse> {
    const now = new Date();
    const employee = await this.getEmployeeForUser(actorId);
    const {
      attendanceDate,
      timezone: branchTimezone,
      branch,
    } = await this.resolveAttendanceDateForEmployee(employee, now);

    const attendance = await this.resolveActiveOrTodayAttendance(
      employee._id,
      attendanceDate,
    );

    const isEmployeeActive = ActiveEmploymentStatuses.includes(
      employee.employmentStatus,
    );

    if (isEmployeeActive) {
      if (!attendance) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `No active attendance check-in found for today (${attendanceDate})`,
          HttpStatus.BAD_REQUEST,
        );
      }

      this.validateAttendanceEligibility(
        employee,
        attendance.attendanceDate,
        branchTimezone,
      );
    } else {
      // Inactive employee (TERMINATED or RESIGNED):
      // Only allowed to check out if closing an existing, legitimate, active session.
      // Critical guards:
      // 1. An active session must actually exist (CHECKED_IN or ON_BREAK).
      // 2. The session must belong to that employee.
      // 3. Employee was eligible when they checked in (on/after joining date and on/before effective end date).
      // 4. Session state must be CHECKED_IN or ON_BREAK (cannot checkout twice or from completed status).
      if (
        !attendance ||
        (attendance.status !== AttendanceStatus.CHECKED_IN &&
          attendance.status !== AttendanceStatus.ON_BREAK)
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Employee is not eligible to record attendance',
          HttpStatus.FORBIDDEN,
        );
      }

      if (attendance.employeeId.toString() !== employee._id.toString()) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Attendance session does not belong to the employee',
          HttpStatus.FORBIDDEN,
        );
      }

      if (employee.dateOfJoining) {
        const joiningDateStr =
          AttendanceCalculationUtil.getAttendanceDateString(
            employee.dateOfJoining,
            branchTimezone,
          );
        if (attendance.attendanceDate < joiningDateStr) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Employee is not eligible to record attendance before joining date',
            HttpStatus.FORBIDDEN,
          );
        }
      }

      const effectiveEndDate = this.getAuthoritativeEffectiveEndDate(employee);
      if (effectiveEndDate) {
        const endDateStr = AttendanceCalculationUtil.getAttendanceDateString(
          effectiveEndDate,
          branchTimezone,
        );
        if (attendance.attendanceDate > endDateStr) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Employee is not eligible to record attendance after effective end date',
            HttpStatus.FORBIDDEN,
          );
        }
      }
    }

    if (
      attendance.status !== AttendanceStatus.CHECKED_IN &&
      attendance.status !== AttendanceStatus.ON_BREAK
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot check out from current status: ${attendance.status}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!attendance.checkInTime) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Attendance check-in time is missing',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Centralized office IP authorization MUST execute before any attendance mutations (including stale session expiry)
    const ipPolicyDecision = this.authorizeEmployeeAttendanceIpPolicy({
      employee,
      action: 'check-out',
      workMode: attendance.workMode,
      branch,
      rawIpAddress: metadata.ipAddress,
    });

    // Guard against expired stale open sessions (prevents accidental 24h checkout & false OT)
    const { expired: sessionExpired } = await this.expireOpenSessionIfExpired(
      attendance,
      branchTimezone,
      now,
      actorId,
      metadata,
    );
    if (sessionExpired) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Attendance session for ${attendance.attendanceDate} expired without a checkout punch and was marked Incomplete for review. Please submit a regularization request.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // Layer 3: Multi-punch cooldown guard (anti-double-tap)
    const cooldownMs = ATTENDANCE_CONSTANTS.PUNCH_COOLDOWN_SECONDS * 1000;
    if (now.getTime() - attendance.checkInTime.getTime() < cooldownMs) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot check out within ${ATTENDANCE_CONSTANTS.PUNCH_COOLDOWN_SECONDS} seconds of checking in. Please wait before checking out.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // Step 1: Validate and Auto-Close Open Breaks First
    const { breaks: updatedBreaks } = this.finalizeAttendanceBreaksOrThrow(
      attendance.breaks || [],
      now,
    );

    const shiftParams: ShiftCalculationParams & {
      breakDurationMinutes?: number;
    } = {
      startTime: attendance.shiftSnapshot.startTime,
      endTime: attendance.shiftSnapshot.endTime,
      isOvernight: attendance.shiftSnapshot.isOvernight,
      gracePeriodMinutes: attendance.shiftSnapshot.gracePeriodMinutes,
      breakDurationMinutes: attendance.shiftSnapshot.breakDurationMinutes,
      minWorkMinutesForFullDay:
        attendance.shiftSnapshot.minWorkMinutesForFullDay,
      minWorkMinutesForHalfDay:
        attendance.shiftSnapshot.minWorkMinutesForHalfDay,
      overtimeThresholdMinutes:
        attendance.shiftSnapshot.overtimeThresholdMinutes,
    };

    // Step 2–5: Shift Window, Early Departure, Net Work, Overtime & Status
    const baseShiftWindow = AttendanceCalculationUtil.getShiftWindow(
      attendance.attendanceDate,
      shiftParams,
      branchTimezone,
    );
    const checkOutOffDayCtx = await this.resolveOffDayContext(
      attendance.attendanceDate,
      employee.branchId,
    );
    const halfDayLeaveCtx = await this.resolveApprovedHalfDayLeaveContext(
      employee._id,
      attendance.attendanceDate,
      attendance.leaveRequestId,
    );
    const effectiveShiftWindow = this.resolveCompletionShiftWindow(
      baseShiftWindow,
      halfDayLeaveCtx.halfDaySession,
    );
    const workCalc =
      AttendanceCalculationUtil.evaluateCompletedAttendanceMetrics({
        checkInTime: attendance.checkInTime,
        checkOutTime: now,
        shiftWindow: effectiveShiftWindow,
        shiftParams,
        breaks: updatedBreaks,
        breakPolicy: 'SHIFT_BASELINE_FLOOR',
      });
    const totalBreakMinutes = workCalc.totalBreakMinutes;
    const earlyCalc = {
      isEarlyDeparture: workCalc.isEarlyDeparture,
      earlyDepartureMinutes: workCalc.earlyDepartureMinutes,
    };
    const dayStatus = workCalc.status;

    const checkOutVerification = this.evaluateCheckOutVerification(
      dto.location,
      attendance.workMode,
      branch,
      normalizeClientIp(metadata.ipAddress),
      ipPolicyDecision,
    );

    const session = await this.connection.startSession();
    let updated: AttendanceLean | null = null;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        await this.assertAttendanceDateNotInLockedPayroll(
          attendance.attendanceDate,
          'check out',
          s,
        );

        // Status safety: If attendance record is covered by an active approved half-day leave, status can never become full-day PRESENT.
        // If leave was cancelled or rejected, it must not downgrade a full working day's attendance to HALF_DAY.
        const finalDayStatus = await this.applyApprovedHalfDayLeaveStatusCap(
          dayStatus,
          employee._id,
          attendance.attendanceDate,
          attendance.leaveRequestId,
          s,
        );

        const updateData = AttendanceMapper.toCheckOutUpdateData({
          checkOutTime: now,
          status: finalDayStatus,
          breaks: updatedBreaks,
          totalBreakMinutes,
          effectiveBreakMinutes: workCalc.effectiveBreakMinutes,
          actualWorkMinutes: workCalc.actualWorkMinutes,
          totalWorkMinutes: workCalc.totalWorkMinutes,
          overtimeMinutes: workCalc.overtimeMinutes,
          ...(checkOutOffDayCtx.isOffDay
            ? { isLate: false, lateMinutes: 0 }
            : {}),
          isEarlyDeparture: earlyCalc.isEarlyDeparture,
          earlyDepartureMinutes: earlyCalc.earlyDepartureMinutes,
          dto,
          checkOutLocation: checkOutVerification.checkOutLocation,
          checkoutNeedsReview: checkOutVerification.checkoutNeedsReview,
          checkoutReviewReason: checkOutVerification.checkoutReviewReason,
          ipAddress: normalizeClientIp(metadata.ipAddress),
        });

        updated = await this.attendanceRepository.checkOutSession(
          attendance._id,
          updateData,
          s,
        );

        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Attendance has already been checked out or active session is no longer valid.',
            HttpStatus.CONFLICT,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.ATTENDANCE_CHECK_OUT,
            targetId: attendance._id,
            targetModel: AuditTargetModel.ATTENDANCE,
            ipAddress: normalizeClientIp(metadata.ipAddress),
            userAgent: metadata.userAgent,
            details: {
              attendanceDate: attendance.attendanceDate,
              totalBreakMinutes,
              effectiveBreakMinutes: workCalc.effectiveBreakMinutes,
              actualWorkMinutes: workCalc.actualWorkMinutes,
              totalWorkMinutes: workCalc.totalWorkMinutes,
              dayStatus,
              checkoutNeedsReview: checkOutVerification.checkoutNeedsReview,
              checkoutReviewReason: checkOutVerification.checkoutReviewReason,
              ...(checkOutVerification.ipVerificationAudit ?? {}),
            },
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    if (
      checkOutVerification.checkoutNeedsReview &&
      this.crmNotificationsService &&
      employee.reportingManagerId
    ) {
      const recipients =
        await this.crmNotificationsService.resolveManagerAndApproverUserIds({
          reportingManagerEmployeeId: employee.reportingManagerId,
          alwaysIncludePermissionKeys: [PermissionKeys.ATTENDANCE_APPROVE],
        });
      await this.crmNotificationsService.notifyManyUsersSafe(recipients, {
        actorUserId: actorId,
        category: NotificationCategory.ATTENDANCE_UPDATED,
        title: `Check-Out Requires Review (${attendance.attendanceDate})`,
        message: `Employee check-out on ${attendance.attendanceDate} was flagged for attendance review.`,
        entityType: 'Attendance',
        entityId: updated!._id,
        idempotencyKey: `att:checkout-review:${updated!._id.toString()}`,
      });
    }

    return AttendanceMapper.toResponse(updated!);
  }

  /**
   * Start break workflow.
   */
  async startBreak(
    actorId: Types.ObjectId,
    dto: StartBreakDto,
    metadata: ClientMetadata,
  ): Promise<AttendanceResponse> {
    const now = new Date();
    const employee = await this.getEligibleEmployeeForAttendance(actorId, now);
    const {
      attendanceDate,
      timezone: branchTimezone,
      branch,
    } = await this.resolveAttendanceDateForEmployee(employee, now);

    const attendance = await this.resolveActiveOrTodayAttendance(
      employee._id,
      attendanceDate,
    );

    if (!attendance) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot start break without active check-in',
        HttpStatus.BAD_REQUEST,
      );
    }

    const ipPolicyDecision = this.authorizeEmployeeAttendanceIpPolicy({
      employee,
      action: 'break-start',
      workMode: attendance.workMode,
      branch,
      rawIpAddress: metadata.ipAddress,
    });

    const { expired: sessionExpired } = await this.expireOpenSessionIfExpired(
      attendance,
      branchTimezone,
      now,
      actorId,
      metadata,
    );
    if (sessionExpired) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Attendance session for ${attendance.attendanceDate} expired without a checkout punch and was marked Incomplete for review. Please submit a regularization request.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (attendance.status === AttendanceStatus.ON_BREAK) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Already on an active break',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (attendance.status !== AttendanceStatus.CHECKED_IN) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot start break from status: ${attendance.status}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      (attendance.breaks || []).length >=
      ATTENDANCE_CONSTANTS.MAX_BREAKS_PER_DAY
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Maximum break limit of ${ATTENDANCE_CONSTANTS.MAX_BREAKS_PER_DAY} reached for today`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const breakSession = AttendanceMapper.toBreakSession(dto, now);

    const session = await this.connection.startSession();
    let updated: AttendanceLean | null = null;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        await this.assertAttendanceDateNotInLockedPayroll(
          attendance.attendanceDate,
          'start break',
          s,
        );

        updated = await this.attendanceRepository.startBreak(
          attendance._id,
          breakSession,
          s,
        );

        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Cannot start break. Either attendance status has changed or break already started.',
            HttpStatus.CONFLICT,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.ATTENDANCE_BREAK_START,
            targetId: attendance._id,
            targetModel: AuditTargetModel.ATTENDANCE,
            ipAddress: normalizeClientIp(metadata.ipAddress),
            userAgent: metadata.userAgent,
            details: {
              breakType: breakSession.type,
              ...(ipPolicyDecision.ipVerificationAudit ?? {}),
            },
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    return AttendanceMapper.toResponse(updated!);
  }

  /**
   * End break workflow.
   */
  async endBreak(
    actorId: Types.ObjectId,
    dto: EndBreakDto,
    metadata: ClientMetadata,
  ): Promise<AttendanceResponse> {
    const now = new Date();
    const employee = await this.getEligibleEmployeeForAttendance(actorId, now);
    const {
      attendanceDate,
      timezone: branchTimezone,
      branch,
    } = await this.resolveAttendanceDateForEmployee(employee, now);

    const attendance = await this.resolveActiveOrTodayAttendance(
      employee._id,
      attendanceDate,
    );

    if (!attendance || attendance.status !== AttendanceStatus.ON_BREAK) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'No active break found to end',
        HttpStatus.BAD_REQUEST,
      );
    }

    const ipPolicyDecision = this.authorizeEmployeeAttendanceIpPolicy({
      employee,
      action: 'break-end',
      workMode: attendance.workMode,
      branch,
      rawIpAddress: metadata.ipAddress,
    });

    const { expired: sessionExpired } = await this.expireOpenSessionIfExpired(
      attendance,
      branchTimezone,
      now,
      actorId,
      metadata,
    );
    if (sessionExpired) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Attendance session for ${attendance.attendanceDate} expired without a checkout punch and was marked Incomplete for review. Please submit a regularization request.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const activeBreak = attendance.breaks.find((b) => !b.endTime);
    if (!activeBreak) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Active break session not found',
        HttpStatus.BAD_REQUEST,
      );
    }

    const { breaks: updatedBreaks } = this.finalizeAttendanceBreaksOrThrow(
      attendance.breaks || [],
      now,
    );
    const closedBreak = updatedBreaks.find(
      (b) => b.startTime.getTime() === activeBreak.startTime.getTime(),
    );
    const breakDuration =
      closedBreak?.durationMinutes ??
      AttendanceCalculationUtil.calculateDurationMinutes(
        activeBreak.startTime,
        now,
      );
    const totalBreakMinutes =
      AttendanceCalculationUtil.calculateTotalBreakMinutes(updatedBreaks);

    const session = await this.connection.startSession();
    let updated: AttendanceLean | null = null;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        await this.assertAttendanceDateNotInLockedPayroll(
          attendance.attendanceDate,
          'end break',
          s,
        );

        updated = await this.attendanceRepository.endActiveBreak(
          attendance._id,
          now,
          breakDuration,
          totalBreakMinutes,
          s,
          dto.note?.trim(),
        );

        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'No active break found to end or break has already ended.',
            HttpStatus.CONFLICT,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.ATTENDANCE_BREAK_END,
            targetId: attendance._id,
            targetModel: AuditTargetModel.ATTENDANCE,
            ipAddress: normalizeClientIp(metadata.ipAddress),
            userAgent: metadata.userAgent,
            details: {
              durationMinutes: breakDuration,
              totalBreakMinutes,
              ...(ipPolicyDecision.ipVerificationAudit ?? {}),
            },
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    return AttendanceMapper.toResponse(updated!);
  }

  /**
   * Today status query.
   */
  async getTodayStatus(
    actorId: Types.ObjectId,
  ): Promise<TodayAttendanceStatusResponse> {
    const now = new Date();
    const employee = await this.getEligibleEmployeeForAttendance(actorId, now);
    const {
      attendanceDate,
      timezone: branchTimezone,
      branch,
    } = await this.resolveAttendanceDateForEmployee(employee, now);

    let attendance = await this.resolveActiveOrTodayAttendance(
      employee._id,
      attendanceDate,
    );
    const { expired: sessionExpired } = await this.expireOpenSessionIfExpired(
      attendance,
      branchTimezone,
      now,
      actorId,
    );
    if (sessionExpired) {
      attendance = await this.attendanceRepository.findByEmployeeAndDate(
        employee._id,
        attendanceDate,
      );
    }

    const officeVerificationMode = branch
      ? resolveBranchVerificationMode(branch)
      : null;

    const isRemoteAllowed = Boolean(employee.isRemoteAllowed);

    if (!this.workModeRequestService) {
      return AttendanceMapper.toTodayStatus(
        attendance,
        officeVerificationMode,
        undefined,
        undefined,
        isRemoteAllowed,
      );
    }

    const approvedRemoteRequest =
      await this.workModeRequestService.findAnyApprovedRemoteForAttendanceDate(
        employee._id,
        attendanceDate,
      );
    const approvedWorkMode = approvedRemoteRequest
      ? mapRequestTypeToWorkMode(approvedRemoteRequest.requestType)
      : null;
    const approvedWorkModeRequest = approvedRemoteRequest
      ? {
          id: approvedRemoteRequest._id.toString(),
          requestType: approvedRemoteRequest.requestType,
          startDate: approvedRemoteRequest.startDate,
          endDate: approvedRemoteRequest.endDate,
          purpose: approvedRemoteRequest.purpose ?? null,
          destination: approvedRemoteRequest.destination ?? null,
        }
      : null;

    return AttendanceMapper.toTodayStatus(
      attendance,
      officeVerificationMode,
      approvedWorkMode,
      approvedWorkModeRequest,
      isRemoteAllowed,
    );
  }

  /**
   * Resolves and authorizes the target employeeId for calendar/summary reads.
   * Supports unlinked HR/Super Admin callers with ATTENDANCE_VIEW when query.employeeId is specified.
   */
  private async resolveTargetEmployeeIdForRead(
    actorId: Types.ObjectId,
    requestedEmployeeId: string | undefined,
    forbiddenMessage: string,
  ): Promise<Types.ObjectId> {
    const currentEmployee = await this.employeeRepository.findByUserId(actorId);

    if (!requestedEmployeeId) {
      if (!currentEmployee) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Employee profile not found for authenticated user',
          HttpStatus.NOT_FOUND,
        );
      }
      return currentEmployee._id;
    }

    if (
      currentEmployee &&
      requestedEmployeeId === currentEmployee._id.toString()
    ) {
      return currentEmployee._id;
    }

    const hasViewPermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.ATTENDANCE_VIEW,
    );

    if (!currentEmployee && !hasViewPermission) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        forbiddenMessage,
        HttpStatus.FORBIDDEN,
      );
    }

    const targetEmployeeId = new Types.ObjectId(requestedEmployeeId);
    const targetEmployee =
      await this.employeeRepository.findById(targetEmployeeId);
    if (!targetEmployee) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Target employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const isManager = Boolean(
      currentEmployee &&
      targetEmployee.reportingManagerId &&
      targetEmployee.reportingManagerId.toString() ===
        currentEmployee._id.toString(),
    );

    if (!isManager && !hasViewPermission) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        forbiddenMessage,
        HttpStatus.FORBIDDEN,
      );
    }

    return targetEmployeeId;
  }

  /**
   * Calendar query with reporting manager and permission authorization checks.
   */
  async getCalendar(
    actorId: Types.ObjectId,
    query: AttendanceCalendarQueryDto,
  ): Promise<AttendanceResponse[]> {
    const targetEmployeeId = await this.resolveTargetEmployeeIdForRead(
      actorId,
      query.employeeId,
      'Insufficient permission to view employee attendance calendar',
    );

    const records = await this.attendanceRepository.findCalendar(
      targetEmployeeId,
      query.startDate,
      query.endDate,
    );

    const offDayContextMap = await this.fetchOffDayContextMap(records);
    return AttendanceMapper.toResponseList(
      records,
      undefined,
      offDayContextMap,
    );
  }

  /**
   * Monthly summary statistics.
   */
  async getMonthlySummary(
    actorId: Types.ObjectId,
    query: AttendanceSummaryQueryDto,
  ): Promise<MonthlyAttendanceSummary> {
    const targetEmployeeId = await this.resolveTargetEmployeeIdForRead(
      actorId,
      query.employeeId,
      'Insufficient permission to view employee attendance summary',
    );

    const monthStr = String(query.month).padStart(2, '0');
    const startDate = `${query.year}-${monthStr}-01`;
    // Find last day of month
    const lastDay = new Date(Date.UTC(query.year, query.month, 0)).getUTCDate();
    const endDate = `${query.year}-${monthStr}-${String(lastDay).padStart(2, '0')}`;

    return this.attendanceRepository.getMonthlySummary(
      targetEmployeeId,
      startDate,
      endDate,
    );
  }

  /**
   * Create attendance regularization request.
   */
  async createRegularization(
    actorId: Types.ObjectId,
    dto: CreateRegularizationDto,
    metadata: ClientMetadata,
  ): Promise<AttendanceRegularizationResponse> {
    const employee = await this.getEligibleEmployeeForAttendance(actorId);
    const now = new Date();
    const { attendanceDate: todayStr, timezone: timeZone } =
      await this.resolveAttendanceDateForEmployee(employee, now);

    // ─── Guard 1: The Future Date Block ───
    if (dto.attendanceDate > todayStr) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot regularize attendance for a future date (${dto.attendanceDate}). Future dates cannot be regularized.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // ─── Guard 2: The Payroll Lockout Window (SLA) ───
    const diffDays = AttendanceCalculationUtil.calculateCalendarDayDifference(
      todayStr,
      dto.attendanceDate,
    );
    const maxPastDays = ATTENDANCE_CONSTANTS.REGULARIZATION_MAX_PAST_DAYS;
    if (diffDays > maxPastDays) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Regularization window expired. Attendance date (${dto.attendanceDate}) is ${diffDays} days in the past, exceeding the maximum allowed window of ${maxPastDays} days due to payroll lockout rules.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // 1. Resolve existing attendance record (if any)
    let attendance: AttendanceLean | null = null;
    if (dto.attendanceId) {
      attendance = await this.attendanceRepository.findById(dto.attendanceId);
      if (
        !attendance ||
        attendance.employeeId.toString() !== employee._id.toString()
      ) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Associated attendance record not found for employee',
          HttpStatus.NOT_FOUND,
        );
      }
      if (attendance.attendanceDate !== dto.attendanceDate) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'attendanceDate does not match the provided attendance record date',
          HttpStatus.BAD_REQUEST,
        );
      }
    } else {
      attendance = await this.attendanceRepository.findByEmployeeAndDate(
        employee._id,
        dto.attendanceDate,
      );
    }

    // ─── Guard 5: Roster & Holiday Check ───
    // Regularization is strictly allowed on scheduled working days, not on Weekly Offs or Company Holidays
    const isWeeklyOff =
      (this.weeklyOffService
        ? await this.weeklyOffService.isWeeklyOff(
            dto.attendanceDate,
            employee.branchId,
          )
        : AttendanceCalculationUtil.isWeeklyOff(dto.attendanceDate)) ||
      attendance?.status === AttendanceStatus.WEEK_OFF;

    // Check holidays via HolidayRepository (authoritative for both branch-specific and org-wide holidays)
    let holidayName: string | null = null;
    let isHoliday = attendance?.status === AttendanceStatus.HOLIDAY;

    if (this.holidayRepository) {
      const applicableHolidays =
        await this.holidayRepository.findApplicableHolidays(
          dto.attendanceDate,
          dto.attendanceDate,
          employee.branchId,
        );

      const mandatoryHoliday = applicableHolidays.find(
        (h) => h.isActive && !h.deletedAt && isMandatoryHolidayType(h.type),
      );

      if (mandatoryHoliday) {
        isHoliday = true;
        holidayName = mandatoryHoliday.name;
      }
    }

    // Check approved leave via LeaveRequestRepository (authoritative even if attendance record is missing)
    let isOnLeave = attendance?.status === AttendanceStatus.ON_LEAVE;
    if (!isOnLeave && this.leaveRequestRepository) {
      const overlappingLeaves =
        await this.leaveRequestRepository.findOverlappingRequests(
          employee._id,
          dto.attendanceDate,
          dto.attendanceDate,
        );
      const approvedFullDay = overlappingLeaves.find(
        (l) => l.status === LeaveRequestStatus.APPROVED && !l.isHalfDay,
      );
      if (approvedFullDay) {
        isOnLeave = true;
      }
    }

    if (isWeeklyOff || isHoliday || isOnLeave) {
      const reasonType = isHoliday
        ? holidayName
          ? `company holiday (${holidayName})`
          : 'company holiday'
        : isOnLeave
          ? 'approved leave'
          : 'weekly off';
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot regularize attendance on a ${reasonType} (${dto.attendanceDate}). Regularization is only permitted on scheduled working days. Please submit a Comp-Off or Overtime request instead.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // ─── Guard 6: The "Double Dip" Prevention ───
    // Prohibit duplicate active/pending regularization requests for the same date
    const existingPending =
      await this.regularizationRepository.findPendingByEmployeeAndDate(
        employee._id,
        dto.attendanceDate,
      );

    if (existingPending) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `A pending regularization request already exists for date ${dto.attendanceDate}. Duplicate requests are not permitted.`,
        HttpStatus.CONFLICT,
      );
    }

    // ─── Guard 7: Existing Status Validation ───
    // If an attendance record exists, verify it actually needs regularization.
    // Full Day PRESENT records cannot be regularized; only ABSENT, INCOMPLETE, HALF_DAY, or missing punch records.
    if (attendance) {
      if (attendance.status === AttendanceStatus.PRESENT) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Attendance for date ${dto.attendanceDate} is already marked as PRESENT (Full Day). Regularization is only applicable for ABSENT, INCOMPLETE, HALF_DAY, or missing punch records.`,
          HttpStatus.BAD_REQUEST,
        );
      }
      if (attendance.status === AttendanceStatus.REGULARIZED) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Attendance for date ${dto.attendanceDate} has already been regularized and approved. Further regularization requests are not allowed.`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    // ─── Resolve Shift Parameters for Window & Validation ───
    let shiftParams: ShiftCalculationParams & {
      breakDurationMinutes?: number;
    };
    let capturedShiftId: Types.ObjectId | null = null;
    let capturedShiftSnapshot: ShiftSnapshot | null = null;
    if (attendance && attendance.shiftSnapshot) {
      capturedShiftId = attendance.shiftId ?? null;
      capturedShiftSnapshot = AttendanceMapper.toShiftSnapshot(
        attendance.shiftSnapshot,
      );
      shiftParams = {
        startTime: attendance.shiftSnapshot.startTime,
        endTime: attendance.shiftSnapshot.endTime,
        isOvernight: attendance.shiftSnapshot.isOvernight,
        gracePeriodMinutes: attendance.shiftSnapshot.gracePeriodMinutes,
        breakDurationMinutes: attendance.shiftSnapshot.breakDurationMinutes,
        minWorkMinutesForFullDay:
          attendance.shiftSnapshot.minWorkMinutesForFullDay,
        minWorkMinutesForHalfDay:
          attendance.shiftSnapshot.minWorkMinutesForHalfDay,
        overtimeThresholdMinutes:
          attendance.shiftSnapshot.overtimeThresholdMinutes,
      };
    } else {
      const resolvedShift = await this.shiftService.resolveShift(
        employee.shiftId,
        null,
        {
          employeeId: employee._id,
          attendanceDate: dto.attendanceDate,
        },
      );
      capturedShiftId = resolvedShift._id;
      capturedShiftSnapshot = AttendanceMapper.toShiftSnapshot(resolvedShift);
      shiftParams = {
        startTime: resolvedShift.startTime,
        endTime: resolvedShift.endTime,
        isOvernight: resolvedShift.isOvernight,
        gracePeriodMinutes: resolvedShift.gracePeriodMinutes,
        breakDurationMinutes: resolvedShift.breakDurationMinutes,
        minWorkMinutesForFullDay: resolvedShift.minWorkMinutesForFullDay,
        minWorkMinutesForHalfDay: resolvedShift.minWorkMinutesForHalfDay,
        overtimeThresholdMinutes: resolvedShift.overtimeThresholdMinutes,
      };
    }

    const shiftWindow = AttendanceCalculationUtil.getShiftWindow(
      dto.attendanceDate,
      shiftParams,
      timeZone,
    );

    // If regularizing for today, scheduled shift must have ended
    if (dto.attendanceDate === todayStr) {
      if (now.getTime() < shiftWindow.shiftEnd.getTime()) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot regularize attendance for today before the scheduled shift has ended',
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    // ─── Resolve Requested Punch Timestamps ───
    const originalCheckInTime = attendance?.checkInTime ?? null;
    const originalCheckOutTime = attendance?.checkOutTime ?? null;

    if (!dto.requestedCheckInTime && !dto.requestedCheckOutTime) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'At least one of requestedCheckInTime or requestedCheckOutTime must be provided',
        HttpStatus.BAD_REQUEST,
      );
    }

    const reqIn = dto.requestedCheckInTime
      ? AttendanceCalculationUtil.parsePunchTimestamp(
          dto.requestedCheckInTime,
          dto.attendanceDate,
          timeZone,
        )
      : null;

    if (dto.requestedCheckInTime && !reqIn) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'requestedCheckInTime is an invalid date string',
        HttpStatus.BAD_REQUEST,
      );
    }

    const effectiveCheckInForOutResolution = reqIn ?? originalCheckInTime;
    const isTimeOnlyCheckOut =
      typeof dto.requestedCheckOutTime === 'string' &&
      /^\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?$/i.test(
        dto.requestedCheckOutTime.trim(),
      );

    // Parse checkout against attendanceDate first; advance to next day only on overnight shifts
    // when time-only checkout is <= check-in (supporting pre-midnight overnight exits like 23:30).
    let reqOut = dto.requestedCheckOutTime
      ? AttendanceCalculationUtil.parsePunchTimestamp(
          dto.requestedCheckOutTime,
          dto.attendanceDate,
          timeZone,
        )
      : null;

    if (dto.requestedCheckOutTime && !reqOut) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'requestedCheckOutTime is an invalid date string',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      shiftParams.isOvernight &&
      reqOut &&
      isTimeOnlyCheckOut &&
      effectiveCheckInForOutResolution &&
      reqOut.getTime() <= effectiveCheckInForOutResolution.getTime()
    ) {
      reqOut = AttendanceCalculationUtil.parsePunchTimestamp(
        dto.requestedCheckOutTime,
        AttendanceCalculationUtil.getNextDateString(dto.attendanceDate),
        timeZone,
      );
    }

    const effectiveCheckIn = reqIn ?? originalCheckInTime;
    const effectiveCheckOut = reqOut ?? originalCheckOutTime;

    if (!effectiveCheckIn) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'No check-in timestamp found. Please provide requestedCheckInTime',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!effectiveCheckOut) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'No check-out timestamp found. Please provide requestedCheckOutTime',
        HttpStatus.BAD_REQUEST,
      );
    }

    this.validateShiftWindowPunchTimestamps({
      employeeId: employee._id,
      attendanceDate: dto.attendanceDate,
      timeZone,
      shift: {
        startTime: shiftParams.startTime,
        endTime: shiftParams.endTime,
        isOvernight: shiftParams.isOvernight,
      },
      shiftWindow,
      checkInTime: effectiveCheckIn,
      checkOutTime: effectiveCheckOut,
      rawCheckInInput: reqIn ? dto.requestedCheckInTime : null,
      rawCheckOutInput: reqOut ? dto.requestedCheckOutTime : null,
      checkInFieldName: 'requestedCheckInTime',
      checkOutFieldName: 'requestedCheckOutTime',
      disallowFutureTimestamps: true,
      now,
      logPrefix: 'AttendanceRegularization',
      chronologyErrorMessage:
        'requestedCheckOutTime must be strictly later than requestedCheckInTime. Check-out time cannot precede or equal check-in time.',
      outOfWindowErrorMessage:
        'Requested punch times fall outside the allowable 24-hour shift window for this attendance date',
    });

    // 8. Database Execution (The Audit Trail)
    const session = await this.connection.startSession();
    let created: AttendanceRegularizationLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        await this.assertAttendanceDateNotInLockedPayroll(
          dto.attendanceDate,
          'submit attendance regularization',
          s,
        );

        const createData = AttendanceRegularizationMapper.toCreateData(
          dto,
          employee._id,
          attendance ? attendance._id : null,
          originalCheckInTime,
          originalCheckOutTime,
          effectiveCheckIn,
          effectiveCheckOut,
          capturedShiftId,
          capturedShiftSnapshot,
        );

        created = await this.regularizationRepository.create(createData, s);

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.ATTENDANCE_REGULARIZATION_REQUESTED,
            targetId: created._id,
            targetModel: AuditTargetModel.ATTENDANCE_REGULARIZATION,
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
            details: {
              attendanceDate: dto.attendanceDate,
              reason: dto.reason,
              type: createData.type,
              requestedCheckInTime: effectiveCheckIn,
              requestedCheckOutTime: effectiveCheckOut,
              originalCheckInTime,
              originalCheckOutTime,
            },
          },
          s,
        );
      });
    } catch (error: unknown) {
      if (this.isMongoDuplicateKeyError(error)) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `A pending regularization request already exists for date ${dto.attendanceDate}`,
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    } finally {
      await session.endSession();
    }

    if (this.crmNotificationsService) {
      const approvers =
        await this.crmNotificationsService.resolveManagerAndApproverUserIds({
          reportingManagerEmployeeId: employee.reportingManagerId,
          alwaysIncludePermissionKeys: [PermissionKeys.ATTENDANCE_APPROVE],
        });
      await this.crmNotificationsService.notifyManyUsersSafe(approvers, {
        actorUserId: actorId,
        category: NotificationCategory.ATTENDANCE_REGULARIZATION,
        title: `Regularization Request (${dto.attendanceDate})`,
        message: `Attendance regularization (${created!.type}) submitted for ${dto.attendanceDate}.`,
        entityType: 'AttendanceRegularization',
        entityId: created!._id,
        idempotencyKey: `att:reg:req:${created!._id.toString()}`,
      });
    }

    return AttendanceRegularizationMapper.toResponse(created!);
  }

  /**
   * List regularization requests.
   */
  async listRegularizations(
    actorId: Types.ObjectId,
    query: ListRegularizationQueryDto,
  ): Promise<PaginatedResult<AttendanceRegularizationResponse>> {
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'startDate must not be later than endDate',
        HttpStatus.BAD_REQUEST,
      );
    }

    const currentEmployee = await this.employeeRepository.findByUserId(actorId);
    if (!currentEmployee) {
      const deletedEmployee =
        typeof this.employeeRepository.findSoftDeletedByUserId === 'function'
          ? await this.employeeRepository.findSoftDeletedByUserId(actorId)
          : null;
      if (deletedEmployee) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Operational HRMS access is not permitted because your linked employee record has been deleted.',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    const hasApprovePermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.ATTENDANCE_APPROVE,
    );
    const hasViewPermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.ATTENDANCE_VIEW,
    );
    const hasBroadAccess = hasApprovePermission || hasViewPermission;
    const page = query.page || 1;
    const limit = query.limit || 20;

    const filter: Record<string, unknown> = {};

    if (query.scope === 'org') {
      if (!hasBroadAccess) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permission to view organization regularization requests',
          HttpStatus.FORBIDDEN,
        );
      }
      if (query.employeeId) {
        filter.employeeId = new Types.ObjectId(query.employeeId);
      }
    } else if (query.scope === 'team') {
      if (
        !currentEmployee ||
        !ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus)
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Active linked employee profile required to view team regularization requests',
          HttpStatus.FORBIDDEN,
        );
      }

      const directReports = await this.getActiveDirectReports(
        currentEmployee._id,
      );
      const directReportIds = directReports.map((emp) => emp._id);

      if (query.employeeId) {
        const isDirectReport = directReportIds.some(
          (id) => id.toString() === query.employeeId,
        );
        if (!isDirectReport) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permission to view employee regularization requests',
            HttpStatus.FORBIDDEN,
          );
        }
        filter.employeeId = new Types.ObjectId(query.employeeId);
      } else {
        if (directReportIds.length === 0) {
          return {
            data: [],
            meta: buildPaginationMeta(0, page, limit),
          };
        }
        filter.employeeId = { $in: directReportIds };
      }
    } else if (query.scope === 'me') {
      if (!currentEmployee) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Employee profile not found for authenticated user',
          HttpStatus.NOT_FOUND,
        );
      }
      if (
        query.employeeId &&
        query.employeeId !== currentEmployee._id.toString()
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permission to view employee regularization requests',
          HttpStatus.FORBIDDEN,
        );
      }
      filter.employeeId = currentEmployee._id;
    } else if (query.employeeId) {
      const targetEmployeeId = new Types.ObjectId(query.employeeId);
      const isSelf =
        currentEmployee?._id.toString() === targetEmployeeId.toString();

      if (!isSelf && !hasBroadAccess) {
        const targetEmployee =
          await this.employeeRepository.findById(targetEmployeeId);
        if (!targetEmployee) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Target employee not found',
            HttpStatus.NOT_FOUND,
          );
        }

        const isReportingManager = Boolean(
          currentEmployee &&
          ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus) &&
          ActiveEmploymentStatuses.includes(targetEmployee.employmentStatus) &&
          targetEmployee.reportingManagerId &&
          targetEmployee.reportingManagerId.toString() ===
            currentEmployee._id.toString(),
        );

        if (!isReportingManager) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permission to view employee regularization requests',
            HttpStatus.FORBIDDEN,
          );
        }
      }

      filter.employeeId = targetEmployeeId;
    } else if (!hasBroadAccess) {
      if (!currentEmployee) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Employee profile not found for authenticated user',
          HttpStatus.NOT_FOUND,
        );
      }
      // Regular employees can only see their own requests
      filter.employeeId = currentEmployee._id;
    }

    if (query.status) {
      filter.status = query.status;
    }

    if (query.startDate || query.endDate) {
      const dateFilter: Record<string, string> = {};
      if (query.startDate) dateFilter.$gte = query.startDate;
      if (query.endDate) dateFilter.$lte = query.endDate;
      filter.attendanceDate = dateFilter;
    }

    const result = await this.regularizationRepository.findList(
      filter,
      page,
      limit,
    );

    const employeeMap = await this.fetchEmployeeSummaryMap(result.data);

    return {
      data: AttendanceRegularizationMapper.toResponseList(
        result.data,
        employeeMap,
      ),
      meta: result.meta,
    };
  }

  private async resolveOffDayContext(
    attendanceDate: string,
    branchId?: Types.ObjectId | null,
  ): Promise<{
    isWeeklyOff: boolean;
    isHoliday: boolean;
    isOffDay: boolean;
    offDayContext?: AttendanceOffDayContextResponse;
  }> {
    const isWeeklyOff =
      this.weeklyOffService &&
      typeof this.weeklyOffService.isWeeklyOff === 'function'
        ? await this.weeklyOffService.isWeeklyOff(attendanceDate, branchId)
        : AttendanceCalculationUtil.isWeeklyOff(attendanceDate);

    let mandatoryHolidays: Array<{
      name: string;
      type?: string | null;
      branchId?: Types.ObjectId | null;
      isActive: boolean;
      deletedAt?: Date | null;
    }> = [];

    if (
      this.holidayRepository &&
      typeof this.holidayRepository.findApplicableHolidays === 'function'
    ) {
      const applicable = await this.holidayRepository.findApplicableHolidays(
        attendanceDate,
        attendanceDate,
        branchId,
      );
      mandatoryHolidays = applicable.filter(
        (h) => h.isActive && !h.deletedAt && isMandatoryHolidayType(h.type),
      );
    }

    const branchHoliday = branchId
      ? mandatoryHolidays.find(
          (h) => h.branchId && h.branchId.toString() === branchId.toString(),
        )
      : undefined;
    const effectiveHoliday = branchHoliday ?? mandatoryHolidays[0] ?? null;
    const isHoliday = Boolean(effectiveHoliday);
    const isOffDay = isWeeklyOff || isHoliday;

    if (!isOffDay) {
      return {
        isWeeklyOff: false,
        isHoliday: false,
        isOffDay: false,
      };
    }

    const offDayType: AttendanceOffDayType =
      isWeeklyOff && isHoliday
        ? 'WEEKLY_OFF_AND_HOLIDAY'
        : isWeeklyOff
          ? 'WEEKLY_OFF'
          : 'HOLIDAY';

    return {
      isWeeklyOff,
      isHoliday,
      isOffDay: true,
      offDayContext: {
        isWeeklyOff,
        isHoliday,
        offDayType,
        ...(effectiveHoliday
          ? {
              holidayName: effectiveHoliday.name,
              holidayType: effectiveHoliday.type ?? null,
            }
          : {}),
      },
    };
  }

  private async fetchOffDayContextMap(
    records: ReadonlyArray<{
      _id: Types.ObjectId;
      employeeId: Types.ObjectId;
      attendanceDate: string;
    }>,
  ): Promise<Map<string, AttendanceOffDayContextResponse> | undefined> {
    if (records.length === 0) {
      return undefined;
    }

    let empBranchMap = new Map<string, Types.ObjectId>();
    if (
      typeof this.employeeRepository.findBranchIdsByEmployeeIds === 'function'
    ) {
      empBranchMap = await this.employeeRepository.findBranchIdsByEmployeeIds(
        records.map((r) => r.employeeId),
      );
    }

    const cache = new Map<string, AttendanceOffDayContextResponse | null>();
    const contextMap = new Map<string, AttendanceOffDayContextResponse>();

    for (const rec of records) {
      const branchId = empBranchMap.get(rec.employeeId.toString()) ?? null;
      const cacheKey = `${branchId ? branchId.toString() : 'default'}:${rec.attendanceDate}`;
      let resolved = cache.get(cacheKey);
      if (resolved === undefined) {
        const ctx = await this.resolveOffDayContext(
          rec.attendanceDate,
          branchId,
        );
        resolved = ctx.offDayContext ?? null;
        cache.set(cacheKey, resolved);
      }
      if (resolved) {
        contextMap.set(rec._id.toString(), resolved);
      }
    }

    return contextMap.size > 0 ? contextMap : undefined;
  }

  private async fetchEmployeeSummaryMap(
    records: ReadonlyArray<{ employeeId: Types.ObjectId }>,
  ) {
    if (
      records.length === 0 ||
      typeof this.employeeRepository.findSummariesByIds !== 'function'
    ) {
      return undefined;
    }
    return this.employeeRepository.findSummariesByIds(
      records.map((r) => r.employeeId),
    );
  }

  /**
   * Approve attendance regularization request.
   * Enforces self-approval restriction, recalculates net hours with high-precision math,
   * updates status (upgraded from INCOMPLETE to PRESENT or HALF_DAY), and links regularizationId.
   */
  async approveRegularization(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    dto: ReviewRegularizationDto,
    metadata: ClientMetadata,
  ): Promise<AttendanceRegularizationResponse> {
    const regularization = await this.regularizationRepository.findById(id);
    if (!regularization) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Regularization request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    // THE STATE LOCK - Prevents double approvals
    if (regularization.status !== RegularizationStatus.PENDING) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Cannot process. Request is already ${regularization.status}`,
        HttpStatus.CONFLICT,
      );
    }

    const requestedEmployee = await this.authorizeRegularizationDecision(
      actorId,
      regularization.employeeId,
      'approve',
    );

    const effectiveRemarks = ReviewRegularizationDto.resolveRemarks(dto);

    const session = await this.connection.startSession();
    let updatedReg: AttendanceRegularizationLean | null = null;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        await this.assertAttendanceDateNotInLockedPayroll(
          regularization.attendanceDate,
          'approve attendance regularization',
          s,
        );

        // 1. Update regularization status to APPROVED (locks PENDING row inside tx)
        updatedReg = await this.regularizationRepository.updateStatus(
          id,
          RegularizationStatus.APPROVED,
          actorId,
          new Date(),
          effectiveRemarks,
          s,
        );

        if (!updatedReg) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Cannot process. Request state changed concurrently or is no longer pending',
            HttpStatus.CONFLICT,
          );
        }

        // 2. Resolve existing attendance, shift, timestamps, and break intervals
        const attendance =
          await this.attendanceRepository.findByEmployeeAndDate(
            regularization.employeeId,
            regularization.attendanceDate,
            s,
          );

        // Snapshot Rule:
        // 1) If an attendance record already exists, use its frozen shiftSnapshot.
        // 2) Else if the regularization captured a submission-time shiftSnapshot, use that snapshot.
        // 3) Else (legacy regularization docs without snapshot), fall back to shift resolution.
        let shiftParams: ShiftCalculationParams & {
          breakDurationMinutes?: number;
        };
        let shift: ShiftSnapshotSource & { _id: Types.ObjectId | string };

        if (attendance && attendance.shiftSnapshot) {
          shift = {
            ...attendance.shiftSnapshot,
            _id: attendance.shiftId,
          };
          shiftParams = {
            startTime: attendance.shiftSnapshot.startTime,
            endTime: attendance.shiftSnapshot.endTime,
            isOvernight: attendance.shiftSnapshot.isOvernight,
            gracePeriodMinutes: attendance.shiftSnapshot.gracePeriodMinutes,
            breakDurationMinutes: attendance.shiftSnapshot.breakDurationMinutes,
            minWorkMinutesForFullDay:
              attendance.shiftSnapshot.minWorkMinutesForFullDay,
            minWorkMinutesForHalfDay:
              attendance.shiftSnapshot.minWorkMinutesForHalfDay,
            overtimeThresholdMinutes:
              attendance.shiftSnapshot.overtimeThresholdMinutes,
          };
        } else if (regularization.shiftSnapshot) {
          const snapshotShiftId =
            regularization.shiftId ??
            requestedEmployee.shiftId ??
            (
              await this.shiftService.resolveShift(
                requestedEmployee.shiftId,
                null,
                {
                  employeeId: requestedEmployee._id,
                  attendanceDate: regularization.attendanceDate,
                  isAdminOverride: true,
                },
              )
            )._id;
          shift = {
            ...regularization.shiftSnapshot,
            _id: snapshotShiftId,
          };
          shiftParams = {
            startTime: regularization.shiftSnapshot.startTime,
            endTime: regularization.shiftSnapshot.endTime,
            isOvernight: regularization.shiftSnapshot.isOvernight,
            gracePeriodMinutes: regularization.shiftSnapshot.gracePeriodMinutes,
            breakDurationMinutes:
              regularization.shiftSnapshot.breakDurationMinutes,
            minWorkMinutesForFullDay:
              regularization.shiftSnapshot.minWorkMinutesForFullDay,
            minWorkMinutesForHalfDay:
              regularization.shiftSnapshot.minWorkMinutesForHalfDay,
            overtimeThresholdMinutes:
              regularization.shiftSnapshot.overtimeThresholdMinutes,
          };
        } else {
          const resolvedShift = await this.shiftService.resolveShift(
            requestedEmployee.shiftId,
            null,
            {
              employeeId: requestedEmployee._id,
              attendanceDate: regularization.attendanceDate,
              isAdminOverride: true,
            },
          );
          shift = resolvedShift;
          shiftParams = {
            startTime: resolvedShift.startTime,
            endTime: resolvedShift.endTime,
            isOvernight: resolvedShift.isOvernight,
            gracePeriodMinutes: resolvedShift.gracePeriodMinutes,
            breakDurationMinutes: resolvedShift.breakDurationMinutes,
            minWorkMinutesForFullDay: resolvedShift.minWorkMinutesForFullDay,
            minWorkMinutesForHalfDay: resolvedShift.minWorkMinutesForHalfDay,
            overtimeThresholdMinutes: resolvedShift.overtimeThresholdMinutes,
          };
        }

        const effectiveCheckIn =
          regularization.requestedCheckInTime ?? attendance?.checkInTime;
        const effectiveCheckOut =
          regularization.requestedCheckOutTime ?? attendance?.checkOutTime;

        if (!effectiveCheckIn || !effectiveCheckOut) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Missing check-in or check-out timestamp for regularization recalculation',
            HttpStatus.BAD_REQUEST,
          );
        }

        const { breaks: resolvedBreaks } = this.finalizeAttendanceBreaksOrThrow(
          attendance?.breaks || [],
          effectiveCheckOut,
        );

        const { timezone: timeZone } =
          await this.resolveEmployeeBranchAndTimezone(requestedEmployee);

        const baseShiftWindow = AttendanceCalculationUtil.getShiftWindow(
          regularization.attendanceDate,
          shiftParams,
          timeZone,
        );
        const halfDayLeaveCtx = await this.resolveApprovedHalfDayLeaveContext(
          regularization.employeeId,
          regularization.attendanceDate,
          attendance?.leaveRequestId,
          s,
        );
        const effectiveShiftWindow = this.resolveCompletionShiftWindow(
          baseShiftWindow,
          halfDayLeaveCtx.halfDaySession,
        );

        const regOffDayCtx = await this.resolveOffDayContext(
          regularization.attendanceDate,
          requestedEmployee.branchId,
        );
        const lateCalc = regOffDayCtx.isOffDay
          ? { isLate: false, lateMinutes: 0 }
          : AttendanceCalculationUtil.calculateLate(
              effectiveCheckIn,
              baseShiftWindow,
            );

        const workCalc =
          AttendanceCalculationUtil.evaluateCompletedAttendanceMetrics({
            checkInTime: effectiveCheckIn,
            checkOutTime: effectiveCheckOut,
            shiftWindow: effectiveShiftWindow,
            shiftParams,
            breaks: resolvedBreaks,
            breakPolicy: 'SHIFT_BASELINE_FLOOR',
          });
        const earlyCalc = {
          isEarlyDeparture: workCalc.isEarlyDeparture,
          earlyDepartureMinutes: workCalc.earlyDepartureMinutes,
        };
        const totalBreakMinutes = workCalc.totalBreakMinutes;
        const calculatedStatus =
          workCalc.status === AttendanceStatus.PRESENT &&
          halfDayLeaveCtx.isApprovedHalfDayLeave
            ? AttendanceStatus.HALF_DAY
            : workCalc.status;

        const regularizedWorkMode =
          regularization.type === RegularizationType.ON_DUTY
            ? WorkMode.ON_DUTY
            : undefined;

        if (attendance) {
          // Update existing attendance record through mapper
          const updateData = AttendanceMapper.toRegularizedUpdateData({
            checkInTime: effectiveCheckIn,
            checkOutTime: effectiveCheckOut,
            status: calculatedStatus,
            workMode: regularizedWorkMode,
            breaks: resolvedBreaks,
            totalBreakMinutes,
            effectiveBreakMinutes: workCalc.effectiveBreakMinutes,
            actualWorkMinutes: workCalc.actualWorkMinutes,
            totalWorkMinutes: workCalc.totalWorkMinutes,
            overtimeMinutes: workCalc.overtimeMinutes,
            isLate: lateCalc.isLate,
            lateMinutes: lateCalc.lateMinutes,
            isEarlyDeparture: earlyCalc.isEarlyDeparture,
            earlyDepartureMinutes: earlyCalc.earlyDepartureMinutes,
            regularizationId: id,
          });

          await this.attendanceRepository.updateById(
            attendance._id,
            updateData,
            s,
          );
        } else {
          // Create new regularized attendance record through mapper
          const createData = AttendanceMapper.toRegularizedCreateData({
            employeeId: regularization.employeeId,
            attendanceDate: regularization.attendanceDate,
            shift,
            checkInTime: effectiveCheckIn,
            checkOutTime: effectiveCheckOut,
            status: calculatedStatus,
            workMode: regularizedWorkMode,
            totalBreakMinutes,
            effectiveBreakMinutes: workCalc.effectiveBreakMinutes,
            actualWorkMinutes: workCalc.actualWorkMinutes,
            totalWorkMinutes: workCalc.totalWorkMinutes,
            overtimeMinutes: workCalc.overtimeMinutes,
            isLate: lateCalc.isLate,
            lateMinutes: lateCalc.lateMinutes,
            isEarlyDeparture: earlyCalc.isEarlyDeparture,
            earlyDepartureMinutes: earlyCalc.earlyDepartureMinutes,
            regularizationId: id,
          });

          await this.attendanceRepository.create(createData, s);
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.ATTENDANCE_REGULARIZATION_APPROVED,
            targetId: id,
            targetModel: AuditTargetModel.ATTENDANCE_REGULARIZATION,
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
            details: {
              attendanceDate: regularization.attendanceDate,
              employeeId: regularization.employeeId,
              status: calculatedStatus,
              totalWorkMinutes: workCalc.totalWorkMinutes,
              reviewRemarks: effectiveRemarks,
            },
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.crmNotificationsService?.notifyUserSafe({
      recipientUserId: requestedEmployee.userId,
      actorUserId: actorId,
      category: NotificationCategory.ATTENDANCE_REGULARIZATION,
      title: `Attendance Regularization Approved (${regularization.attendanceDate})`,
      message: `Your attendance regularization for ${regularization.attendanceDate} was approved.`,
      entityType: 'AttendanceRegularization',
      entityId: updatedReg!._id,
      idempotencyKey: `att:reg:app:${updatedReg!._id.toString()}`,
    });

    return AttendanceRegularizationMapper.toResponse(updatedReg!);
  }

  /**
   * Reject attendance regularization request.
   */
  async rejectRegularization(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    dto: ReviewRegularizationDto | RejectRegularizationDto,
    metadata: ClientMetadata,
  ): Promise<AttendanceRegularizationResponse> {
    const regularization = await this.regularizationRepository.findById(id);
    if (!regularization) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Regularization request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    // THE STATE LOCK - Prevents double reviews
    if (regularization.status !== RegularizationStatus.PENDING) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Cannot process. Request is already ${regularization.status}`,
        HttpStatus.CONFLICT,
      );
    }

    const effectiveRemarks =
      ReviewRegularizationDto.resolveRemarks(dto) ??
      (dto as RejectRegularizationDto).reason;

    if (!effectiveRemarks || !effectiveRemarks.trim()) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Rejection reason is required when rejecting a regularization request',
        HttpStatus.BAD_REQUEST,
      );
    }

    const requestedEmployee = await this.authorizeRegularizationDecision(
      actorId,
      regularization.employeeId,
      'reject',
    );

    const session = await this.connection.startSession();
    let updatedReg: AttendanceRegularizationLean | null = null;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        updatedReg = await this.regularizationRepository.updateStatus(
          id,
          RegularizationStatus.REJECTED,
          actorId,
          new Date(),
          effectiveRemarks,
          s,
        );

        if (!updatedReg) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Cannot process. Request state changed concurrently or is no longer pending',
            HttpStatus.CONFLICT,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.ATTENDANCE_REGULARIZATION_REJECTED,
            targetId: id,
            targetModel: AuditTargetModel.ATTENDANCE_REGULARIZATION,
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
            details: {
              attendanceDate: regularization.attendanceDate,
              employeeId: regularization.employeeId,
              reviewRemarks: effectiveRemarks,
            },
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.crmNotificationsService?.notifyUserSafe({
      recipientUserId: requestedEmployee.userId,
      actorUserId: actorId,
      category: NotificationCategory.ATTENDANCE_REGULARIZATION,
      title: `Attendance Regularization Rejected (${regularization.attendanceDate})`,
      message: `Your attendance regularization for ${regularization.attendanceDate} was rejected.`,
      entityType: 'AttendanceRegularization',
      entityId: updatedReg!._id,
      idempotencyKey: `att:reg:rej:${updatedReg!._id.toString()}`,
    });

    return AttendanceRegularizationMapper.toResponse(updatedReg!);
  }

  /**
   * Reports and general attendance listing.
   * Requires broad `attendance.view` permission and enforces `departmentId` filtering via employee lookup.
   */
  async listReports(
    actorId: Types.ObjectId,
    query: ListAttendanceQueryDto,
  ): Promise<PaginatedResult<AttendanceResponse>> {
    const hasOrgViewPermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.ATTENDANCE_VIEW,
    );
    if (!hasOrgViewPermission) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permissions to view attendance reports',
        HttpStatus.FORBIDDEN,
      );
    }

    const page = query.page || 1;
    const limit = query.limit || 20;
    const filter: Record<string, unknown> = {};

    if (query.departmentId) {
      const deptEmployeeIds = await this.employeeRepository.findIdsByDepartment(
        new Types.ObjectId(query.departmentId),
      );

      if (deptEmployeeIds.length === 0) {
        return {
          data: [],
          meta: buildPaginationMeta(0, page, limit),
        };
      }

      if (query.employeeId) {
        const targetIdStr = new Types.ObjectId(query.employeeId).toString();
        const belongsToDept = deptEmployeeIds.some(
          (id) => id.toString() === targetIdStr,
        );
        if (!belongsToDept) {
          return {
            data: [],
            meta: buildPaginationMeta(0, page, limit),
          };
        }
        filter.employeeId = new Types.ObjectId(query.employeeId);
      } else {
        filter.employeeId = { $in: deptEmployeeIds };
      }
    } else if (query.employeeId) {
      filter.employeeId = new Types.ObjectId(query.employeeId);
    }

    if (query.status) {
      filter.status = query.status;
    }

    const filterWorkMode =
      query.workMode ||
      (query.attendanceType === 'REGULAR'
        ? WorkMode.OFFICE
        : (query.attendanceType as WorkMode));
    if (filterWorkMode) {
      filter.workMode = filterWorkMode;
    }

    if (typeof query.isLate === 'boolean') {
      filter.isLate = query.isLate;
    }

    if (query.startDate || query.endDate) {
      const dateFilter: Record<string, string> = {};
      if (query.startDate) dateFilter.$gte = query.startDate;
      if (query.endDate) dateFilter.$lte = query.endDate;
      filter.attendanceDate = dateFilter;
    }

    const result = await this.attendanceRepository.findList(
      filter,
      page,
      limit,
    );

    const [employeeMap, offDayContextMap] = await Promise.all([
      this.fetchEmployeeSummaryMap(result.data),
      this.fetchOffDayContextMap(result.data),
    ]);

    return {
      data: AttendanceMapper.toResponseList(
        result.data,
        employeeMap,
        offDayContextMap,
      ),
      meta: result.meta,
    };
  }

  /**
   * Resolves timezone strings for all branches referenced by the given employees in minimal queries.
   */
  private async resolveBranchTimezonesForEmployees(
    employees: ReadonlyArray<{ branchId?: Types.ObjectId | null }>,
  ): Promise<Map<string, string>> {
    const timezoneMap = new Map<string, string>([
      ['default', ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE],
    ]);

    const uniqueBranchIds: Types.ObjectId[] = [];
    const seenKeys = new Set<string>();
    for (const emp of employees) {
      if (!emp.branchId) continue;
      const bKey = emp.branchId.toString();
      if (!seenKeys.has(bKey)) {
        seenKeys.add(bKey);
        uniqueBranchIds.push(emp.branchId);
      }
    }

    if (uniqueBranchIds.length === 0) {
      return timezoneMap;
    }

    if (typeof this.branchRepository.findByIds === 'function') {
      const branches = await this.branchRepository.findByIds(uniqueBranchIds);
      if (Array.isArray(branches)) {
        for (const branch of branches) {
          timezoneMap.set(
            branch._id.toString(),
            branch.timezone?.trim() || ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
          );
        }
      }
    }

    // Fallback for any branch not loaded above (or unit test mocks providing only findById)
    const missingBranchIds = uniqueBranchIds.filter(
      (bId) => !timezoneMap.has(bId.toString()),
    );
    if (missingBranchIds.length > 0) {
      await Promise.all(
        missingBranchIds.map(async (bId) => {
          const branch = await this.branchRepository.findById(bId);
          timezoneMap.set(
            bId.toString(),
            branch?.timezone?.trim() || ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
          );
        }),
      );
    }

    return timezoneMap;
  }

  /**
   * Resolves applicable shifts once per distinct employee shift assignment (including default shift fallback).
   */
  private async resolveShiftsForEmployees(
    employees: ReadonlyArray<{ shiftId?: Types.ObjectId | null }>,
  ): Promise<Map<string, ShiftSnapshotSource | null>> {
    const shiftCache = new Map<string, ShiftSnapshotSource | null>();
    const uniqueShiftAssignments = new Map<
      string,
      Types.ObjectId | null | undefined
    >();

    for (const emp of employees) {
      const shiftKey = emp.shiftId ? emp.shiftId.toString() : 'default';
      if (!uniqueShiftAssignments.has(shiftKey)) {
        uniqueShiftAssignments.set(shiftKey, emp.shiftId ?? null);
      }
    }

    await Promise.all(
      Array.from(uniqueShiftAssignments.entries()).map(
        async ([shiftKey, shiftId]) => {
          try {
            const resolved = await this.shiftService.resolveShift(shiftId);
            shiftCache.set(shiftKey, resolved ?? null);
          } catch {
            shiftCache.set(shiftKey, null);
          }
        },
      ),
    );

    return shiftCache;
  }

  private createShiftSummaryEvaluationCache(): ShiftSummaryEvaluationCache {
    return {
      shiftContextCache: new Map(),
      dateStringCache: new Map(),
    };
  }

  /**
   * Evaluates an employee's applicable attendance date, tenure bounds, and whether
   * their local current time has reached shift start + configured grace period.
   */
  private evaluateEmployeeShiftSummaryContext(
    emp: Pick<EmployeeLean, '_id' | 'employmentStatus' | 'dateOfJoining'> & {
      lastWorkingDate?: Date | null;
      terminationDate?: Date | null;
      resignationDate?: Date | null;
    },
    timezone: string,
    shift: ShiftSnapshotSource | null,
    now: Date,
    targetDate?: string,
    evaluationCache?: ShiftSummaryEvaluationCache,
  ): {
    empDate: string;
    isWithinTenure: boolean;
    shiftGraceReached: boolean;
  } {
    const formatCachedDateString = (date: Date): string => {
      const normalized = date instanceof Date ? date : new Date(date);
      if (!evaluationCache) {
        return AttendanceCalculationUtil.getAttendanceDateString(
          normalized,
          timezone,
        );
      }
      let byTimestamp = evaluationCache.dateStringCache.get(timezone);
      if (!byTimestamp) {
        byTimestamp = new Map<number, string>();
        evaluationCache.dateStringCache.set(timezone, byTimestamp);
      }
      const ts = normalized.getTime();
      let formatted = byTimestamp.get(ts);
      if (formatted === undefined) {
        formatted = AttendanceCalculationUtil.getAttendanceDateString(
          normalized,
          timezone,
        );
        byTimestamp.set(ts, formatted);
      }
      return formatted;
    };

    let cachedShiftEval:
      { empDate: string; shiftGraceReached: boolean } | undefined;
    let byShift:
      | Map<
          ShiftSnapshotSource | null,
          { empDate: string; shiftGraceReached: boolean }
        >
      | undefined;
    if (evaluationCache) {
      byShift = evaluationCache.shiftContextCache.get(timezone);
      if (!byShift) {
        byShift = new Map();
        evaluationCache.shiftContextCache.set(timezone, byShift);
      }
      cachedShiftEval = byShift.get(shift);
    }

    if (!cachedShiftEval) {
      const localDate = targetDate ?? formatCachedDateString(now);

      let empDate = localDate;
      let shiftGraceReached = false;

      if (shift) {
        const shiftParams: ShiftCalculationParams = {
          startTime: shift.startTime,
          endTime: shift.endTime,
          isOvernight: shift.isOvernight,
          gracePeriodMinutes: shift.gracePeriodMinutes,
          minWorkMinutesForFullDay: shift.minWorkMinutesForFullDay,
          minWorkMinutesForHalfDay: shift.minWorkMinutesForHalfDay,
          overtimeThresholdMinutes: shift.overtimeThresholdMinutes,
        };

        if (targetDate !== undefined) {
          empDate = targetDate;
          const shiftWindow = AttendanceCalculationUtil.getShiftWindow(
            empDate,
            shiftParams,
            timezone,
          );
          shiftGraceReached =
            now.getTime() >= shiftWindow.gracePeriodEnd.getTime();
        } else if (shift.isOvernight) {
          const prevDate =
            AttendanceCalculationUtil.getPreviousDateString(localDate);
          const prevWindow = AttendanceCalculationUtil.getShiftWindow(
            prevDate,
            shiftParams,
            timezone,
          );

          if (
            now.getTime() >= prevWindow.shiftStart.getTime() &&
            now.getTime() <= prevWindow.shiftEnd.getTime()
          ) {
            empDate = prevDate;
            shiftGraceReached =
              now.getTime() >= prevWindow.gracePeriodEnd.getTime();
          } else {
            empDate = localDate;
            const todayWindow = AttendanceCalculationUtil.getShiftWindow(
              localDate,
              shiftParams,
              timezone,
            );
            shiftGraceReached =
              now.getTime() >= todayWindow.gracePeriodEnd.getTime();
          }
        } else {
          empDate = localDate;
          const todayWindow = AttendanceCalculationUtil.getShiftWindow(
            localDate,
            shiftParams,
            timezone,
          );
          shiftGraceReached =
            now.getTime() >= todayWindow.gracePeriodEnd.getTime();
        }
      }

      cachedShiftEval = { empDate, shiftGraceReached };
      byShift?.set(shift, cachedShiftEval);
    }

    const { empDate, shiftGraceReached } = cachedShiftEval;

    let isWithinTenure = true;
    if (emp.dateOfJoining) {
      const joiningDateStr = formatCachedDateString(emp.dateOfJoining);
      if (empDate < joiningDateStr) {
        isWithinTenure = false;
      }
    }

    if (isWithinTenure) {
      const effectiveEndDate = this.getAuthoritativeEffectiveEndDate(emp);
      if (effectiveEndDate) {
        const endDateStr = formatCachedDateString(effectiveEndDate);
        if (empDate > endDateStr) {
          isWithinTenure = false;
        }
      }
    }

    return { empDate, isWithinTenure, shiftGraceReached };
  }

  /**
   * Aggregates organization-wide daily attendance summary for the HR Dashboard.
   * Resolves branch timezones, shift start + grace period (including overnight shifts),
   * weekly offs, branch holidays, and approved leaves without double counting.
   */
  async getPendingOrgRegularizationCount(): Promise<number> {
    if (
      typeof this.regularizationRepository.countPendingOrgEligible !==
      'function'
    ) {
      return 0;
    }
    return this.regularizationRepository.countPendingOrgEligible();
  }

  async getTodayOrgAttendanceSummary(
    targetDate?: string,
    referenceNow?: Date,
  ): Promise<{
    attendanceDate: string;
    present: number;
    currentlyCheckedIn: number;
    onBreak: number;
    late: number;
    onLeave: number;
    absentFinalized: number;
    notCheckedIn: number;
  }> {
    const now = referenceNow ?? new Date();
    const attendanceDate =
      targetDate ??
      AttendanceCalculationUtil.getAttendanceDateString(
        now,
        ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
      );

    const activeEmployees =
      typeof this.employeeRepository.findEligibleForTodaySummary === 'function'
        ? await this.employeeRepository.findEligibleForTodaySummary()
        : await this.employeeRepository.findEligibleForFinalization();

    const [branchTimezoneMap, shiftMap] = await Promise.all([
      this.resolveBranchTimezonesForEmployees(activeEmployees),
      this.resolveShiftsForEmployees(activeEmployees),
    ]);

    const orgSummaryEvaluationCache = this.createShiftSummaryEvaluationCache();
    const evaluatedEmployees = activeEmployees.map((emp) => {
      const empIdStr = emp._id.toString();
      const bKey = emp.branchId ? emp.branchId.toString() : 'default';
      const timezone =
        branchTimezoneMap.get(bKey) ?? ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;
      const shiftKey = emp.shiftId ? emp.shiftId.toString() : 'default';
      const shift = shiftMap.get(shiftKey) ?? null;

      const context = this.evaluateEmployeeShiftSummaryContext(
        emp,
        timezone,
        shift,
        now,
        targetDate,
        orgSummaryEvaluationCache,
      );

      return {
        emp,
        empIdStr,
        ...context,
      };
    });

    const uniqueDates = new Set<string>([attendanceDate]);
    const expectedDateByEmpId = new Map<string, string>();
    const uniqueBranchDates = new Map<
      string,
      { branchId: Types.ObjectId | null | undefined; dateStr: string }
    >();
    for (const item of evaluatedEmployees) {
      uniqueDates.add(item.empDate);
      expectedDateByEmpId.set(item.empIdStr, item.empDate);
      const bKey = `${item.emp.branchId ? item.emp.branchId.toString() : 'default'}:${item.empDate}`;
      if (!uniqueBranchDates.has(bKey)) {
        uniqueBranchDates.set(bKey, {
          branchId: item.emp.branchId,
          dateStr: item.empDate,
        });
      }
    }

    let currentlyCheckedIn = 0;
    let onBreak = 0;
    let present = 0;
    let late = 0;
    let absentFinalized = 0;
    let onLeave = 0;

    const countedEmployeeIds = new Set<string>();
    const punchedForEmpDate = new Set<string>();
    const leaveMapByDate = new Map<string, Set<string>>();
    let branchNonWorkingCache: Map<string, boolean>;

    const hasBatchStatusMethod =
      typeof this.attendanceRepository.findDailyStatusesByDates === 'function';

    if (hasBatchStatusMethod) {
      const datesToQuery = Array.from(uniqueDates);
      const [attendanceRecords, leaveEntries, resolvedNonWorkingMap] =
        await Promise.all([
          this.attendanceRepository.findDailyStatusesByDates(datesToQuery),
          Promise.all(
            datesToQuery.map(async (d) => {
              const set = this.leaveRequestRepository
                ? await this.leaveRequestRepository.findApprovedLeaveEmployeeIds(
                    d,
                  )
                : new Set<string>();
              return [d, set] as const;
            }),
          ),
          this.resolveBranchNonWorkingMap(uniqueBranchDates),
        ]);

      branchNonWorkingCache = resolvedNonWorkingMap;

      for (const [d, set] of leaveEntries) {
        leaveMapByDate.set(d, set);
      }

      for (const rec of attendanceRecords) {
        const eid = rec.employeeId.toString();
        const expectedDate = expectedDateByEmpId.get(eid);
        if (expectedDate === undefined || rec.attendanceDate !== expectedDate) {
          continue;
        }

        punchedForEmpDate.add(eid);

        if (countedEmployeeIds.has(eid)) {
          continue;
        }

        const isLateRecord =
          rec.status === AttendanceStatus.LATE ||
          ((rec.status === AttendanceStatus.CHECKED_IN ||
            rec.status === AttendanceStatus.ON_BREAK ||
            rec.status === AttendanceStatus.PRESENT ||
            rec.status === AttendanceStatus.HALF_DAY ||
            rec.status === AttendanceStatus.REGULARIZED ||
            rec.status === AttendanceStatus.INCOMPLETE) &&
            rec.isLate === true);

        if (rec.status === AttendanceStatus.CHECKED_IN) {
          currentlyCheckedIn++;
          if (isLateRecord) {
            late++;
          }
          countedEmployeeIds.add(eid);
        } else if (rec.status === AttendanceStatus.ON_BREAK) {
          onBreak++;
          if (isLateRecord) {
            late++;
          }
          countedEmployeeIds.add(eid);
        } else if (
          rec.status === AttendanceStatus.PRESENT ||
          rec.status === AttendanceStatus.LATE ||
          rec.status === AttendanceStatus.HALF_DAY
        ) {
          present++;
          if (isLateRecord) {
            late++;
          }
          countedEmployeeIds.add(eid);
        } else if (rec.status === AttendanceStatus.ABSENT) {
          absentFinalized++;
          countedEmployeeIds.add(eid);
        } else if (
          rec.status === AttendanceStatus.REGULARIZED ||
          rec.status === AttendanceStatus.INCOMPLETE
        ) {
          if (isLateRecord) {
            late++;
          }
          countedEmployeeIds.add(eid);
        }
      }

      for (const item of evaluatedEmployees) {
        const leaveSet = leaveMapByDate.get(item.empDate);
        if (
          leaveSet?.has(item.empIdStr) &&
          !countedEmployeeIds.has(item.empIdStr)
        ) {
          onLeave++;
          countedEmployeeIds.add(item.empIdStr);
        }
      }
    } else {
      const [statusMap, punchedEmployeeIds, onLeaveEmployeeIds] =
        await Promise.all([
          this.attendanceRepository.getDailyStatusCounts(attendanceDate),
          this.attendanceRepository.findPunchedEmployeeIds(attendanceDate),
          this.leaveRequestRepository
            ? this.leaveRequestRepository.findApprovedLeaveEmployeeIds(
                attendanceDate,
              )
            : Promise.resolve(new Set<string>()),
        ]);

      currentlyCheckedIn = statusMap.get(AttendanceStatus.CHECKED_IN) || 0;
      onBreak = statusMap.get(AttendanceStatus.ON_BREAK) || 0;
      late = statusMap.get(AttendanceStatus.LATE) || 0;
      present =
        (statusMap.get(AttendanceStatus.PRESENT) || 0) +
        (statusMap.get(AttendanceStatus.LATE) || 0) +
        (statusMap.get(AttendanceStatus.HALF_DAY) || 0);
      absentFinalized = statusMap.get(AttendanceStatus.ABSENT) || 0;
      onLeave = onLeaveEmployeeIds.size;

      for (const id of punchedEmployeeIds) {
        punchedForEmpDate.add(id);
      }
      for (const id of onLeaveEmployeeIds) {
        countedEmployeeIds.add(id);
      }
      leaveMapByDate.set(attendanceDate, onLeaveEmployeeIds);
      branchNonWorkingCache =
        await this.resolveBranchNonWorkingMap(uniqueBranchDates);
    }

    let notCheckedIn = 0;
    for (const item of evaluatedEmployees) {
      if (!item.isWithinTenure || !item.shiftGraceReached) {
        continue;
      }

      if (
        countedEmployeeIds.has(item.empIdStr) ||
        punchedForEmpDate.has(item.empIdStr)
      ) {
        continue;
      }

      const leaveSet = leaveMapByDate.get(item.empDate);
      if (leaveSet?.has(item.empIdStr)) {
        continue;
      }

      const bKey = `${item.emp.branchId ? item.emp.branchId.toString() : 'default'}:${item.empDate}`;
      if (branchNonWorkingCache.get(bKey)) {
        continue;
      }

      notCheckedIn++;
    }

    return {
      attendanceDate,
      present,
      currentlyCheckedIn,
      onBreak,
      late,
      onLeave,
      absentFinalized,
      notCheckedIn,
    };
  }

  /**
   * Resolves non-working (weekly off or mandatory holiday) flags across distinct
   * `(branchId, dateStr)` pairs in batched parallel queries, avoiding sequential
   * per-branch MongoDB round-trips while falling back cleanly for partial unit-test mocks.
   */
  private async resolveBranchNonWorkingMap(
    uniqueBranchDates: Map<
      string,
      { branchId: Types.ObjectId | null | undefined; dateStr: string }
    >,
  ): Promise<Map<string, boolean>> {
    const result = new Map<string, boolean>();
    if (uniqueBranchDates.size === 0) {
      return result;
    }

    const entries = Array.from(uniqueBranchDates.entries()).map(
      ([key, value]) => ({
        key,
        branchId: value.branchId,
        dateStr: value.dateStr,
      }),
    );

    const weeklyOffService = this.weeklyOffService;
    const weeklyOffPromise: Promise<Map<string, boolean>> = !weeklyOffService
      ? Promise.resolve(
          new Map(
            entries.map((entry) => [
              entry.key,
              AttendanceCalculationUtil.isWeeklyOff(entry.dateStr),
            ]),
          ),
        )
      : typeof weeklyOffService.evaluateWeeklyOffsForBranchDates === 'function'
        ? weeklyOffService.evaluateWeeklyOffsForBranchDates(entries)
        : Promise.all(
            entries.map(
              async (entry) =>
                [
                  entry.key,
                  await weeklyOffService.isWeeklyOff(
                    entry.dateStr,
                    entry.branchId,
                  ),
                ] as const,
            ),
          ).then((pairs) => new Map(pairs));

    const holidayRepo = this.holidayRepository;
    const holidayPromise: Promise<Map<string, boolean>> = !holidayRepo
      ? Promise.resolve(new Map<string, boolean>())
      : typeof holidayRepo.findActiveHolidaysForDates === 'function'
        ? (async () => {
            const uniqueDates = Array.from(
              new Set(entries.map((entry) => entry.dateStr)),
            );
            const holidays =
              await holidayRepo.findActiveHolidaysForDates(uniqueDates);
            const globalMandatoryDates = new Set<string>();
            const branchMandatoryKeys = new Set<string>();
            for (const h of holidays ?? []) {
              if (
                !h.isActive ||
                h.deletedAt ||
                !isMandatoryHolidayType(h.type)
              ) {
                continue;
              }
              if (!h.branchId) {
                globalMandatoryDates.add(h.date);
              } else {
                branchMandatoryKeys.add(`${h.branchId.toString()}:${h.date}`);
              }
            }
            const map = new Map<string, boolean>();
            for (const entry of entries) {
              const validBranchId =
                entry.branchId &&
                Types.ObjectId.isValid(entry.branchId.toString())
                  ? entry.branchId.toString()
                  : null;
              const isHoliday =
                globalMandatoryDates.has(entry.dateStr) ||
                (validBranchId !== null &&
                  branchMandatoryKeys.has(`${validBranchId}:${entry.dateStr}`));
              map.set(entry.key, isHoliday);
            }
            return map;
          })()
        : Promise.all(
            entries.map(async (entry) => {
              const holidays = await holidayRepo.findApplicableHolidays(
                entry.dateStr,
                entry.dateStr,
                entry.branchId,
              );
              const isHoliday = (holidays ?? []).some(
                (h) =>
                  h.isActive && !h.deletedAt && isMandatoryHolidayType(h.type),
              );
              return [entry.key, isHoliday] as const;
            }),
          ).then((pairs) => new Map(pairs));

    const [weeklyOffMap, holidayMap] = await Promise.all([
      weeklyOffPromise,
      holidayPromise,
    ]);

    for (const entry of entries) {
      result.set(
        entry.key,
        Boolean(weeklyOffMap.get(entry.key) || holidayMap.get(entry.key)),
      );
    }

    return result;
  }

  private classifyTeamMemberDailyState(input: {
    isWithinTenure: boolean;
    shiftGraceReached: boolean;
    isNonWorking: boolean;
    onLeaveScheduled: boolean;
    rec: {
      status: AttendanceStatus;
      isLate?: boolean;
      checkInTime?: Date | null;
      leaveRequestId?: Types.ObjectId | null;
    } | null;
  }): {
    states: ManagerTeamAttendanceStatesDto;
    rowCategory: ManagerTeamAttendanceRowCategory;
  } | null {
    const {
      isWithinTenure,
      shiftGraceReached,
      isNonWorking,
      onLeaveScheduled,
      rec,
    } = input;

    if (rec) {
      const isHalfDayUnpunchedLeave =
        rec.status === AttendanceStatus.HALF_DAY &&
        rec.checkInTime === null &&
        rec.leaveRequestId != null;

      const isCheckedInNow = rec.status === AttendanceStatus.CHECKED_IN;
      const isOnBreak = rec.status === AttendanceStatus.ON_BREAK;
      const isPresent =
        isCheckedInNow ||
        isOnBreak ||
        rec.status === AttendanceStatus.PRESENT ||
        rec.status === AttendanceStatus.LATE ||
        rec.status === AttendanceStatus.REGULARIZED ||
        (rec.status === AttendanceStatus.HALF_DAY && !isHalfDayUnpunchedLeave);
      const isOnLeave =
        rec.status === AttendanceStatus.ON_LEAVE || isHalfDayUnpunchedLeave;
      const isIncomplete = rec.status === AttendanceStatus.INCOMPLETE;
      const isAbsent = rec.status === AttendanceStatus.ABSENT;
      const isWeeklyOffOrHoliday =
        rec.status === AttendanceStatus.WEEK_OFF ||
        rec.status === AttendanceStatus.HOLIDAY;
      const isLate =
        rec.status === AttendanceStatus.LATE ||
        (isPresent && rec.isLate === true) ||
        (isIncomplete && rec.isLate === true);

      let rowCategory: ManagerTeamAttendanceRowCategory = 'PRESENT';
      if (isOnLeave) {
        rowCategory = 'ON_LEAVE';
      } else if (isIncomplete) {
        rowCategory = 'INCOMPLETE';
      } else if (isAbsent) {
        rowCategory = 'ABSENT';
      } else if (isWeeklyOffOrHoliday) {
        rowCategory = 'OFF_HOLIDAY';
      }

      return {
        rowCategory,
        states: {
          isPresent,
          isLate,
          isCheckedInNow,
          isOnBreak,
          isOnLeave,
          isNotCheckedIn: false,
          isAbsent,
          isIncomplete,
          isWeeklyOffOrHoliday,
          isBeforeShift: false,
        },
      };
    }

    if (!isWithinTenure) {
      return null;
    }

    if (isNonWorking) {
      return {
        rowCategory: 'OFF_HOLIDAY',
        states: {
          isPresent: false,
          isLate: false,
          isCheckedInNow: false,
          isOnBreak: false,
          isOnLeave: false,
          isNotCheckedIn: false,
          isAbsent: false,
          isIncomplete: false,
          isWeeklyOffOrHoliday: true,
          isBeforeShift: false,
        },
      };
    }

    if (onLeaveScheduled) {
      return {
        rowCategory: 'ON_LEAVE',
        states: {
          isPresent: false,
          isLate: false,
          isCheckedInNow: false,
          isOnBreak: false,
          isOnLeave: true,
          isNotCheckedIn: false,
          isAbsent: false,
          isIncomplete: false,
          isWeeklyOffOrHoliday: false,
          isBeforeShift: false,
        },
      };
    }

    if (shiftGraceReached) {
      return {
        rowCategory: 'NOT_CHECKED_IN',
        states: {
          isPresent: false,
          isLate: false,
          isCheckedInNow: false,
          isOnBreak: false,
          isOnLeave: false,
          isNotCheckedIn: true,
          isAbsent: false,
          isIncomplete: false,
          isWeeklyOffOrHoliday: false,
          isBeforeShift: false,
        },
      };
    }

    return {
      rowCategory: 'BEFORE_SHIFT',
      states: {
        isPresent: false,
        isLate: false,
        isCheckedInNow: false,
        isOnBreak: false,
        isOnLeave: false,
        isNotCheckedIn: false,
        isAbsent: false,
        isIncomplete: false,
        isWeeklyOffOrHoliday: false,
        isBeforeShift: true,
      },
    };
  }

  private async evaluateTeamTodayAttendance(
    managerEmployeeId: Types.ObjectId | string,
    options?: {
      targetDate?: string;
      referenceNow?: Date;
      activeDirectReports?: EmployeeLean[];
      includeDetails?: boolean;
    },
  ): Promise<{
    now: Date;
    attendanceDate: string;
    activeEmployees: EmployeeLean[];
    eligibleTeamMembers: number;
    evaluated: EvaluatedTeamEmployeeAttendance[];
  }> {
    const now = options?.referenceNow ?? new Date();
    const targetDate = options?.targetDate;
    const attendanceDate =
      targetDate ??
      AttendanceCalculationUtil.getAttendanceDateString(
        now,
        ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
      );

    const managerObjId =
      typeof managerEmployeeId === 'string'
        ? new Types.ObjectId(managerEmployeeId)
        : managerEmployeeId;

    const activeEmployees =
      options?.activeDirectReports ??
      (await this.getActiveDirectReports(managerObjId));

    if (activeEmployees.length === 0) {
      return {
        now,
        attendanceDate,
        activeEmployees: [],
        eligibleTeamMembers: 0,
        evaluated: [],
      };
    }

    const [branchTimezoneMap, shiftMap] = await Promise.all([
      this.resolveBranchTimezonesForEmployees(activeEmployees),
      this.resolveShiftsForEmployees(activeEmployees),
    ]);

    const managerSummaryEvaluationCache =
      this.createShiftSummaryEvaluationCache();
    const evaluatedEmployees = activeEmployees.map((emp) => {
      const empIdStr = emp._id.toString();
      const bKey = emp.branchId ? emp.branchId.toString() : 'default';
      const timezone =
        branchTimezoneMap.get(bKey) ?? ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;
      const shiftKey = emp.shiftId ? emp.shiftId.toString() : 'default';
      const shift = shiftMap.get(shiftKey) ?? null;

      const context = this.evaluateEmployeeShiftSummaryContext(
        emp,
        timezone,
        shift,
        now,
        targetDate,
        managerSummaryEvaluationCache,
      );

      return {
        emp,
        empIdStr,
        timezone,
        shift,
        ...context,
      };
    });

    const uniqueDates = new Set<string>();
    const expectedDateByEmpId = new Map<string, string>();
    const uniqueBranchDates = new Map<
      string,
      { branchId: Types.ObjectId | null | undefined; dateStr: string }
    >();

    for (const item of evaluatedEmployees) {
      uniqueDates.add(item.empDate);
      expectedDateByEmpId.set(item.empIdStr, item.empDate);
      const branchDateKey = `${item.emp.branchId ? item.emp.branchId.toString() : 'default'}:${item.empDate}`;
      if (!uniqueBranchDates.has(branchDateKey)) {
        uniqueBranchDates.set(branchDateKey, {
          branchId: item.emp.branchId,
          dateStr: item.empDate,
        });
      }
    }

    const teamEmployeeIds = activeEmployees.map((emp) => emp._id);
    const datesToQuery = Array.from(uniqueDates);

    const leaveRepo = this.leaveRequestRepository;
    const hasDetailsBatchMethod =
      typeof this.attendanceRepository.findTeamDailyDetailsByDates ===
      'function';
    const hasTeamBatchMethod =
      typeof this.attendanceRepository.findTeamDailyStatusesByDates ===
      'function';
    const hasTeamLeaveMethod =
      leaveRepo !== undefined &&
      typeof leaveRepo.findApprovedLeaveEmployeeIdsForEmployees === 'function';

    const attendanceQueryPromise: Promise<
      ReadonlyArray<
        Partial<AttendanceLean> & {
          employeeId: Types.ObjectId;
          attendanceDate: string;
          status: AttendanceStatus;
        }
      >
    > = options?.includeDetails
      ? hasDetailsBatchMethod
        ? this.attendanceRepository.findTeamDailyDetailsByDates(
            teamEmployeeIds,
            datesToQuery,
          )
        : hasTeamBatchMethod
          ? this.attendanceRepository.findTeamDailyStatusesByDates(
              teamEmployeeIds,
              datesToQuery,
            )
          : Promise.resolve([])
      : hasTeamBatchMethod
        ? this.attendanceRepository.findTeamDailyStatusesByDates(
            teamEmployeeIds,
            datesToQuery,
          )
        : Promise.resolve([]);

    const [attendanceRecords, leaveEntries, branchNonWorkingCache] =
      await Promise.all([
        attendanceQueryPromise,
        Promise.all(
          datesToQuery.map(async (d) => {
            const set = hasTeamLeaveMethod
              ? await leaveRepo.findApprovedLeaveEmployeeIdsForEmployees(
                  d,
                  teamEmployeeIds,
                )
              : new Set<string>();
            return [d, set] as const;
          }),
        ),
        this.resolveBranchNonWorkingMap(uniqueBranchDates),
      ]);

    const leaveMapByDate = new Map<string, Set<string>>(leaveEntries);

    const recordByEmpId = new Map<string, AttendanceLean>();
    for (const rec of attendanceRecords) {
      const eid = rec.employeeId.toString();
      const expectedDate = expectedDateByEmpId.get(eid);
      if (expectedDate !== undefined && rec.attendanceDate === expectedDate) {
        recordByEmpId.set(eid, rec as AttendanceLean);
      }
    }

    let eligibleTeamMembers = 0;
    const evaluated: EvaluatedTeamEmployeeAttendance[] = [];

    for (const item of evaluatedEmployees) {
      if (item.isWithinTenure) {
        eligibleTeamMembers++;
      }

      const rec = recordByEmpId.get(item.empIdStr) ?? null;
      const branchDateKey = `${item.emp.branchId ? item.emp.branchId.toString() : 'default'}:${item.empDate}`;
      const isNonWorking = branchNonWorkingCache.get(branchDateKey) ?? false;
      const onLeaveScheduled =
        leaveMapByDate.get(item.empDate)?.has(item.empIdStr) ?? false;

      const classified = this.classifyTeamMemberDailyState({
        isWithinTenure: item.isWithinTenure,
        shiftGraceReached: item.shiftGraceReached,
        isNonWorking,
        onLeaveScheduled,
        rec,
      });

      if (!classified) {
        continue;
      }

      evaluated.push({
        emp: item.emp,
        empIdStr: item.empIdStr,
        timezone: item.timezone,
        empDate: item.empDate,
        shift: item.shift,
        rec,
        states: classified.states,
        rowCategory: classified.rowCategory,
      });
    }

    return {
      now,
      attendanceDate,
      activeEmployees,
      eligibleTeamMembers,
      evaluated,
    };
  }

  /**
   * Aggregates today's attendance summary strictly for a manager's active direct reports.
   * Reuses branch timezone, shift/overnight resolution, weekly-off/holiday memoization,
   * and approved leave exclusions without double counting mutually exclusive daily states.
   */
  async getTeamTodayAttendanceSummary(
    managerEmployeeId: Types.ObjectId | string,
    options?: {
      targetDate?: string;
      referenceNow?: Date;
      activeDirectReports?: EmployeeLean[];
    },
  ): Promise<{
    attendanceDate: string;
    activeTeamMembers: number;
    eligibleTeamMembers: number;
    present: number;
    currentlyCheckedIn: number;
    onBreak: number;
    late: number;
    onLeave: number;
    absent: number;
    incomplete: number;
    notCheckedIn: number;
    weeklyOffOrHoliday: number;
    evaluatedAt: string;
    semantics: {
      presentIncludesLate: boolean;
      lateIsOverlapCount: boolean;
      overlappingMetrics: string[];
      mutuallyExclusiveStates: string[];
    };
  }> {
    const emptySemantics = {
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
    };

    const {
      now,
      attendanceDate,
      activeEmployees,
      eligibleTeamMembers,
      evaluated,
    } = await this.evaluateTeamTodayAttendance(managerEmployeeId, {
      ...options,
      includeDetails: false,
    });

    if (activeEmployees.length === 0) {
      return {
        attendanceDate,
        activeTeamMembers: 0,
        eligibleTeamMembers: 0,
        present: 0,
        currentlyCheckedIn: 0,
        onBreak: 0,
        late: 0,
        onLeave: 0,
        absent: 0,
        incomplete: 0,
        notCheckedIn: 0,
        weeklyOffOrHoliday: 0,
        evaluatedAt: now.toISOString(),
        semantics: emptySemantics,
      };
    }

    let present = 0;
    let currentlyCheckedIn = 0;
    let onBreak = 0;
    let late = 0;
    let onLeave = 0;
    let absent = 0;
    let incomplete = 0;
    let notCheckedIn = 0;
    let weeklyOffOrHoliday = 0;

    for (const entry of evaluated) {
      const { states } = entry;
      if (states.isPresent) present++;
      if (states.isCheckedInNow) currentlyCheckedIn++;
      if (states.isOnBreak) onBreak++;
      if (states.isLate) late++;
      if (states.isOnLeave) onLeave++;
      if (states.isAbsent) absent++;
      if (states.isIncomplete) incomplete++;
      if (states.isNotCheckedIn) notCheckedIn++;
      if (states.isWeeklyOffOrHoliday) weeklyOffOrHoliday++;
    }

    return {
      attendanceDate,
      activeTeamMembers: activeEmployees.length,
      eligibleTeamMembers,
      present,
      currentlyCheckedIn,
      onBreak,
      late,
      onLeave,
      absent,
      incomplete,
      notCheckedIn,
      weeklyOffOrHoliday,
      evaluatedAt: now.toISOString(),
      semantics: emptySemantics,
    };
  }

  private matchesTeamAttendanceCategory(
    entry: EvaluatedTeamEmployeeAttendance,
    category: ManagerTeamAttendanceCategory,
  ): boolean {
    switch (category) {
      case ManagerTeamAttendanceCategory.ALL:
        return true;
      case ManagerTeamAttendanceCategory.PRESENT:
        return entry.states.isPresent;
      case ManagerTeamAttendanceCategory.ARRIVED_LATE:
        return entry.states.isLate;
      case ManagerTeamAttendanceCategory.CHECKED_IN_NOW:
        return entry.states.isCheckedInNow;
      case ManagerTeamAttendanceCategory.ON_BREAK:
        return entry.states.isOnBreak;
      case ManagerTeamAttendanceCategory.ON_LEAVE:
        return entry.states.isOnLeave;
      case ManagerTeamAttendanceCategory.NOT_CHECKED_IN:
        return entry.states.isNotCheckedIn;
      case ManagerTeamAttendanceCategory.ABSENT:
        return entry.states.isAbsent;
      case ManagerTeamAttendanceCategory.INCOMPLETE:
        return entry.states.isIncomplete;
      case ManagerTeamAttendanceCategory.OFF_HOLIDAY:
        return entry.states.isWeeklyOffOrHoliday;
    }
  }

  private buildTeamAttendanceShiftDto(
    rec: AttendanceLean | null,
    resolvedShift: ShiftSnapshotSource | null,
  ): ManagerTeamAttendanceShiftDto | null {
    const src = rec?.shiftSnapshot ?? resolvedShift;
    if (!src) {
      return null;
    }
    return {
      name: src.name,
      code: src.code,
      startTime: src.startTime,
      endTime: src.endTime,
      isOvernight: Boolean(src.isOvernight),
    };
  }

  private resolveActiveBreakDto(
    rec: AttendanceLean | null,
    timezone: string,
    now: Date,
  ): ManagerTeamAttendanceActiveBreakDto | null {
    if (!rec || rec.status !== AttendanceStatus.ON_BREAK) {
      return null;
    }
    const activeBreak = (rec.breaks || []).find(
      (b) =>
        (b.endTime === null || b.endTime === undefined) && Boolean(b.startTime),
    );
    if (!activeBreak) {
      return null;
    }
    const startDate =
      activeBreak.startTime instanceof Date
        ? activeBreak.startTime
        : new Date(activeBreak.startTime);
    if (Number.isNaN(startDate.getTime())) {
      return null;
    }
    const formattedStart = AttendanceCalculationUtil.formatZonedISO(
      startDate,
      timezone,
    );
    if (!formattedStart) {
      return null;
    }
    return {
      startTime: formattedStart,
      type: activeBreak.type,
      elapsedMinutes: AttendanceCalculationUtil.calculateDurationMinutes(
        startDate,
        now,
      ),
    };
  }

  /**
   * Returns paginated, filtered, searchable employee-wise today attendance rows
   * sharing the exact same classification rules as `getTeamTodayAttendanceSummary`.
   */
  async getTeamTodayAttendanceEmployees(
    managerEmployeeId: Types.ObjectId | string,
    query: {
      category?: ManagerTeamAttendanceCategory;
      search?: string;
      page?: number;
      limit?: number;
    },
    options?: {
      targetDate?: string;
      referenceNow?: Date;
      activeDirectReports?: EmployeeLean[];
    },
  ): Promise<{
    items: Array<{
      item: ManagerTeamAttendanceItemDto;
      departmentId: string | null;
      designationId: string | null;
    }>;
    meta: ReturnType<typeof buildPaginationMeta>;
  }> {
    const { now, evaluated } = await this.evaluateTeamTodayAttendance(
      managerEmployeeId,
      {
        ...options,
        includeDetails: true,
      },
    );

    const category = query.category ?? ManagerTeamAttendanceCategory.ALL;
    const normalizedSearch = query.search?.trim().toLowerCase() ?? '';
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));

    const filtered = evaluated.filter((entry) => {
      if (!this.matchesTeamAttendanceCategory(entry, category)) {
        return false;
      }
      if (!normalizedSearch) {
        return true;
      }
      const firstName = (entry.emp.firstName ?? '').trim().toLowerCase();
      const lastName = (entry.emp.lastName ?? '').trim().toLowerCase();
      const fullName = `${firstName} ${lastName}`.trim();
      const employeeCode = (entry.emp.employeeCode ?? '').trim().toLowerCase();
      return (
        firstName.includes(normalizedSearch) ||
        lastName.includes(normalizedSearch) ||
        fullName.includes(normalizedSearch) ||
        employeeCode.includes(normalizedSearch)
      );
    });

    filtered.sort((a, b) => {
      const firstCmp = (a.emp.firstName ?? '').localeCompare(
        b.emp.firstName ?? '',
        undefined,
        { sensitivity: 'base' },
      );
      if (firstCmp !== 0) return firstCmp;
      const lastCmp = (a.emp.lastName ?? '').localeCompare(
        b.emp.lastName ?? '',
        undefined,
        { sensitivity: 'base' },
      );
      if (lastCmp !== 0) return lastCmp;
      const codeCmp = (a.emp.employeeCode ?? '').localeCompare(
        b.emp.employeeCode ?? '',
        undefined,
        { sensitivity: 'base' },
      );
      if (codeCmp !== 0) return codeCmp;
      return a.empIdStr.localeCompare(b.empIdStr);
    });

    const total = filtered.length;
    const meta = buildPaginationMeta(total, page, limit);
    const startIdx = (page - 1) * limit;
    const pageSlice = filtered.slice(startIdx, startIdx + limit);

    const items = pageSlice.map((entry) => {
      const firstName = entry.emp.firstName ?? '';
      const lastName = entry.emp.lastName ?? '';
      const fullName = `${firstName} ${lastName}`.trim();
      const rec = entry.rec;

      const dtoItem: ManagerTeamAttendanceItemDto = {
        employee: {
          id: entry.empIdStr,
          employeeCode: entry.emp.employeeCode,
          firstName,
          lastName,
          fullName,
          department: null,
          designation: null,
        },
        attendanceDate: entry.empDate,
        attendanceStatus: rec?.status ?? null,
        category: entry.rowCategory,
        states: entry.states,
        shift: this.buildTeamAttendanceShiftDto(rec, entry.shift),
        checkInTime: rec?.checkInTime
          ? AttendanceCalculationUtil.formatZonedISO(
              rec.checkInTime,
              entry.timezone,
            )
          : null,
        checkOutTime: rec?.checkOutTime
          ? AttendanceCalculationUtil.formatZonedISO(
              rec.checkOutTime,
              entry.timezone,
            )
          : null,
        lateMinutes: rec?.lateMinutes ?? 0,
        workMode: rec?.workMode ?? null,
        totalBreakMinutes: rec?.totalBreakMinutes ?? 0,
        activeBreak: this.resolveActiveBreakDto(rec, entry.timezone, now),
      };

      return {
        item: dtoItem,
        departmentId: entry.emp.departmentId
          ? entry.emp.departmentId.toString()
          : null,
        designationId: entry.emp.designationId
          ? entry.emp.designationId.toString()
          : null,
      };
    });

    return { items, meta };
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

  /**
   * Batch 4 (P2): Bounded, HR/Admin-authorized recovery for missed absence-finalization runs.
   * Requires explicit date range, strict branch/employee scope, bounded batch size, and audit logging.
   */
  async recoverMissedFinalization(
    actorId: Types.ObjectId,
    dto: RecoverMissedFinalizationDto,
    metadata: ClientMetadata,
  ): Promise<FinalizationMetrics> {
    const hasEditPermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.ATTENDANCE_EDIT,
    );
    if (!hasEditPermission) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permissions to execute attendance finalization recovery.',
        HttpStatus.FORBIDDEN,
      );
    }

    if (!this.attendanceFinalizationService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Attendance finalization service is not available.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    const hasBranchScope = Boolean(dto.branchId);
    const hasEmployeeScope =
      Array.isArray(dto.employeeIds) && dto.employeeIds.length > 0;
    if (!hasBranchScope && !hasEmployeeScope) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Strict scope required: provide at least branchId or employeeIds.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      !this.isValidCalendarDateString(dto.startDate) ||
      !this.isValidCalendarDateString(dto.endDate)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'startDate and endDate must be valid YYYY-MM-DD calendar dates.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (dto.startDate > dto.endDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `startDate (${dto.startDate}) cannot be after endDate (${dto.endDate}).`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const spanDays =
      AttendanceCalculationUtil.calculateCalendarDayDifference(
        dto.endDate,
        dto.startDate,
      ) + 1;
    if (spanDays > ATTENDANCE_CONSTANTS.MAX_FINALIZATION_RECOVERY_DAYS) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Recovery date range (${spanDays} days) exceeds maximum allowed (${ATTENDANCE_CONSTANTS.MAX_FINALIZATION_RECOVERY_DAYS} days).`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const todayUtcStr = AttendanceCalculationUtil.getAttendanceDateString(
      new Date(),
      'UTC',
    );
    const maxEndDateUtc =
      AttendanceCalculationUtil.getNextDateString(todayUtcStr);
    if (dto.endDate > maxEndDateUtc) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `endDate (${dto.endDate}) cannot be in the future beyond ${maxEndDateUtc}.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const ageDays = AttendanceCalculationUtil.calculateCalendarDayDifference(
      todayUtcStr,
      dto.startDate,
    );
    if (
      ageDays > ATTENDANCE_CONSTANTS.MAX_FINALIZATION_RECOVERY_LOOKBACK_DAYS
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `startDate (${dto.startDate}) is ${ageDays} days old, exceeding the maximum allowed recovery lookback window of ${ATTENDANCE_CONSTANTS.MAX_FINALIZATION_RECOVERY_LOOKBACK_DAYS} days.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    let branchObjId: Types.ObjectId | undefined;
    if (dto.branchId) {
      branchObjId = new Types.ObjectId(dto.branchId);
      const branch = await this.branchRepository.findById(branchObjId);
      if (!branch) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Target branch not found.',
          HttpStatus.NOT_FOUND,
        );
      }
    }

    const uniqueEmployeeIds = dto.employeeIds
      ? Array.from(new Set(dto.employeeIds))
      : undefined;
    if (
      uniqueEmployeeIds &&
      uniqueEmployeeIds.length >
        ATTENDANCE_CONSTANTS.MAX_FINALIZATION_RECOVERY_EMPLOYEES
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `employeeIds cannot exceed ${ATTENDANCE_CONSTANTS.MAX_FINALIZATION_RECOVERY_EMPLOYEES} employees per recovery run.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (uniqueEmployeeIds && uniqueEmployeeIds.length > 0) {
      if (typeof this.employeeRepository.findSummariesByIds === 'function') {
        const existingMap =
          await this.employeeRepository.findSummariesByIds(uniqueEmployeeIds);
        if (existingMap.size !== uniqueEmployeeIds.length) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'One or more target employees were not found.',
            HttpStatus.NOT_FOUND,
          );
        }
      }

      if (
        branchObjId &&
        typeof this.employeeRepository.findBranchIdsByEmployeeIds === 'function'
      ) {
        const empBranchMap =
          await this.employeeRepository.findBranchIdsByEmployeeIds(
            uniqueEmployeeIds,
          );
        const crossBranchIds = uniqueEmployeeIds.filter(
          (empIdStr) =>
            empBranchMap.get(empIdStr)?.toString() !== branchObjId.toString(),
        );
        if (crossBranchIds.length > 0) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            `Cross-branch access denied: ${crossBranchIds.length} target employee(s) do not belong to branch ${branchObjId.toString()}.`,
            HttpStatus.FORBIDDEN,
          );
        }
      }
    }

    const metrics = await this.attendanceFinalizationService.finalizeAbsences({
      startDate: dto.startDate,
      endDate: dto.endDate,
      branchId: branchObjId,
      employeeIds: uniqueEmployeeIds,
      batchSize: ATTENDANCE_CONSTANTS.FINALIZATION_BATCH_SIZE,
    });

    const auditTargetId = branchObjId
      ? branchObjId
      : new Types.ObjectId(uniqueEmployeeIds![0]);
    const auditTargetModel = branchObjId
      ? AuditTargetModel.BRANCH
      : AuditTargetModel.ATTENDANCE;

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.ATTENDANCE_FINALIZED,
      targetId: auditTargetId,
      targetModel: auditTargetModel,
      ipAddress: normalizeClientIp(metadata.ipAddress) ?? null,
      userAgent: metadata.userAgent ?? null,
      details: {
        mode: 'MANUAL_CRON_RECOVERY',
        startDate: dto.startDate,
        endDate: dto.endDate,
        branchId: branchObjId?.toString() ?? null,
        employeeIds: uniqueEmployeeIds ?? [],
        reason: dto.reason,
        metrics: {
          totalEmployeesEvaluated: metrics.totalEmployeesEvaluated,
          absentCreatedCount: metrics.absentCreatedCount,
          expiredSessionsClosedCount: metrics.expiredSessionsClosedCount ?? 0,
          alreadyRecordedCount: metrics.alreadyRecordedCount,
          excludedLeaveCount: metrics.excludedLeaveCount,
          excludedWeeklyOffCount: metrics.excludedWeeklyOffCount,
          excludedHolidayCount: metrics.excludedHolidayCount,
          excludedTenureCount: metrics.excludedTenureCount,
          excludedLockedPayrollCount: metrics.excludedLockedPayrollCount ?? 0,
          errorCount: metrics.errorCount,
        },
      },
    });

    return metrics;
  }

  /**
   * Authorized HR single-record resolution for ABSENT and INCOMPLETE attendance records
   * (including records older than the 7-day employee regularization window).
   */
  async resolveAttendanceRecord(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    dto: ResolveAttendanceRecordDto,
    metadata: ClientMetadata,
  ): Promise<AttendanceResponse> {
    const hasEditPermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.ATTENDANCE_EDIT,
    );
    if (!hasEditPermission) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permissions to resolve attendance records',
        HttpStatus.FORBIDDEN,
      );
    }

    const attendance = await this.attendanceRepository.findById(id);
    if (!attendance) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Attendance record not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const targetEmployee = await this.employeeRepository.findById(
      attendance.employeeId,
    );
    if (!targetEmployee) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Target employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const actorEmployee = await this.employeeRepository.findByUserId(actorId);
    const isSelfByUserId =
      targetEmployee.userId?.toString() === actorId.toString();
    const isSelfByEmployeeId =
      actorEmployee?._id.toString() === targetEmployee._id.toString();
    if (isSelfByUserId || isSelfByEmployeeId) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Self-resolution of your own attendance record is not permitted.',
        HttpStatus.FORBIDDEN,
      );
    }

    const actorAuthContext =
      typeof this.authorizationService.resolveUserAuthContextByUserId ===
      'function'
        ? await this.authorizationService.resolveUserAuthContextByUserId(
            actorId,
          )
        : null;
    const canResolveAllBranches = actorAuthContext
      ? hasGlobalAttendanceResolutionAuthority(actorAuthContext)
      : false;

    if (!canResolveAllBranches) {
      const actorHasActiveBranch = Boolean(
        actorEmployee &&
        !actorEmployee.deletedAt &&
        ActiveEmploymentStatuses.includes(actorEmployee.employmentStatus) &&
        actorEmployee.branchId,
      );
      if (!actorHasActiveBranch) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Authorized branch assignment or explicit global attendance resolution permission (attendance.resolve_all) is required to resolve attendance records.',
          HttpStatus.FORBIDDEN,
        );
      }

      if (
        !targetEmployee.branchId ||
        targetEmployee.branchId.toString() !==
          actorEmployee!.branchId.toString()
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Cross-branch access denied: attendance record employee belongs to a different branch than your authorized scope.',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    if (dto.branchId) {
      const requestedBranchId = new Types.ObjectId(dto.branchId);
      const branch = await this.branchRepository.findById(requestedBranchId);
      if (!branch) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Target branch not found',
          HttpStatus.NOT_FOUND,
        );
      }

      if (
        !canResolveAllBranches &&
        actorEmployee?.branchId?.toString() !== requestedBranchId.toString()
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          `Cross-branch access denied: requested branch ${requestedBranchId.toString()} is outside your authorized scope.`,
          HttpStatus.FORBIDDEN,
        );
      }

      if (
        targetEmployee.branchId?.toString() !== requestedBranchId.toString()
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          `Cross-branch access denied: attendance record employee does not belong to branch ${requestedBranchId.toString()}.`,
          HttpStatus.FORBIDDEN,
        );
      }
    }

    const allowedOriginalStatuses: AttendanceStatus[] = [
      AttendanceStatus.ABSENT,
      AttendanceStatus.INCOMPLETE,
    ];
    if (!allowedOriginalStatuses.includes(attendance.status)) {
      throw new AppError(
        ErrorCode.CONCURRENT_MODIFICATION,
        `Only ABSENT or INCOMPLETE attendance records can be resolved via HR resolution. Current status: ${attendance.status}`,
        HttpStatus.CONFLICT,
      );
    }

    const { timezone: branchTimezone } =
      await this.resolveEmployeeBranchAndTimezone(targetEmployee);

    this.validateAttendanceEligibility(
      targetEmployee,
      attendance.attendanceDate,
      branchTimezone,
      { isHistoricalAdminEntry: true },
    );

    const shiftSource: ShiftSnapshotSource =
      attendance.shiftSnapshot ??
      (await this.shiftService.resolveShift(targetEmployee.shiftId, null, {
        employeeId: targetEmployee._id,
        attendanceDate: attendance.attendanceDate,
        isAdminOverride: true,
      }));
    const shiftParams = this.buildShiftCalculationParams(shiftSource);

    const checkInTime = AttendanceCalculationUtil.parsePunchTimestamp(
      dto.checkInTime,
      attendance.attendanceDate,
      branchTimezone,
    );
    if (!checkInTime) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'checkInTime is an invalid date string',
        HttpStatus.BAD_REQUEST,
      );
    }

    const checkOutTime = this.parsePunchTimestampWithOvernight(
      dto.checkOutTime,
      attendance.attendanceDate,
      branchTimezone,
      shiftSource.isOvernight,
      checkInTime,
    );
    if (!checkOutTime) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'checkOutTime is an invalid date string',
        HttpStatus.BAD_REQUEST,
      );
    }

    const baseShiftWindow = AttendanceCalculationUtil.getShiftWindow(
      attendance.attendanceDate,
      shiftParams,
      branchTimezone,
    );

    this.validateShiftWindowPunchTimestamps({
      employeeId: targetEmployee._id,
      attendanceDate: attendance.attendanceDate,
      timeZone: branchTimezone,
      shift: shiftSource,
      shiftWindow: baseShiftWindow,
      checkInTime,
      checkOutTime,
      rawCheckInInput: dto.checkInTime,
      rawCheckOutInput: dto.checkOutTime,
      checkInFieldName: 'checkInTime',
      checkOutFieldName: 'checkOutTime',
      disallowFutureTimestamps: true,
      logPrefix: 'HrAttendanceResolution',
      chronologyErrorMessage: 'checkInTime must be earlier than checkOutTime',
      outOfWindowErrorMessage: `Entered punch times do not align with shift ${shiftSource.name} (${shiftSource.code}, ${shiftSource.startTime}–${shiftSource.endTime}).`,
    });

    const resolvedBreaks = this.resolveBreaksForHrResolution(
      dto.breaks,
      attendance.breaks,
      attendance.attendanceDate,
      branchTimezone,
      checkInTime,
      checkOutTime,
      shiftSource.isOvernight,
    );

    const resolvedWorkMode =
      dto.workMode ?? attendance.workMode ?? WorkMode.OFFICE;
    const hadOriginalCheckIn =
      attendance.status === AttendanceStatus.INCOMPLETE &&
      attendance.checkInTime != null;
    const checkInWasModifiedOrMissing =
      !hadOriginalCheckIn ||
      attendance.checkInTime!.getTime() !== checkInTime.getTime();
    const resolvedCheckInSource = checkInWasModifiedOrMissing
      ? AttendanceSource.ADMIN_MANUAL
      : (attendance.checkInSource ?? AttendanceSource.WEB);
    const resolvedCheckOutSource = AttendanceSource.ADMIN_MANUAL;

    const session = await this.connection.startSession();
    let updatedRecord!: AttendanceLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        await this.assertAttendanceDateNotInLockedPayroll(
          attendance.attendanceDate,
          'resolve attendance record',
          s,
        );

        const halfDayLeaveCtx = await this.resolveApprovedHalfDayLeaveContext(
          attendance.employeeId,
          attendance.attendanceDate,
          attendance.leaveRequestId,
          s,
        );
        const effectiveShiftWindow = this.resolveCompletionShiftWindow(
          baseShiftWindow,
          halfDayLeaveCtx.halfDaySession,
        );

        const resolveOffDayCtx = await this.resolveOffDayContext(
          attendance.attendanceDate,
          targetEmployee.branchId,
        );
        const lateCalc = resolveOffDayCtx.isOffDay
          ? { isLate: false, lateMinutes: 0 }
          : AttendanceCalculationUtil.calculateLate(
              checkInTime,
              baseShiftWindow,
            );
        const workCalc =
          AttendanceCalculationUtil.evaluateCompletedAttendanceMetrics({
            checkInTime,
            checkOutTime,
            shiftWindow: effectiveShiftWindow,
            shiftParams,
            breaks: resolvedBreaks,
            breakPolicy: 'SHIFT_BASELINE_FLOOR',
          });
        const resolvedStatus = await this.applyApprovedHalfDayLeaveStatusCap(
          workCalc.status,
          attendance.employeeId,
          attendance.attendanceDate,
          attendance.leaveRequestId,
          s,
        );

        const resolvedAt = new Date();
        const updateData = AttendanceMapper.toHrResolutionUpdateData({
          checkInTime,
          checkOutTime,
          status: resolvedStatus,
          workMode: resolvedWorkMode,
          breaks: resolvedBreaks,
          totalBreakMinutes: workCalc.totalBreakMinutes,
          effectiveBreakMinutes: workCalc.effectiveBreakMinutes,
          actualWorkMinutes: workCalc.actualWorkMinutes,
          totalWorkMinutes: workCalc.totalWorkMinutes,
          overtimeMinutes: workCalc.overtimeMinutes,
          isLate: lateCalc.isLate,
          lateMinutes: lateCalc.lateMinutes,
          isEarlyDeparture: workCalc.isEarlyDeparture,
          earlyDepartureMinutes: workCalc.earlyDepartureMinutes,
          checkInSource: resolvedCheckInSource,
          checkOutSource: resolvedCheckOutSource,
          resolutionSource: ATTENDANCE_CONSTANTS.HR_RESOLUTION_SOURCE,
          resolutionReason: dto.reason,
          resolvedBy: actorId,
          resolvedAt,
        });

        const updated = await this.attendanceRepository.resolveRecordAtomically(
          id,
          allowedOriginalStatuses,
          updateData,
          s,
        );
        if (!updated) {
          throw new AppError(
            ErrorCode.CONCURRENT_MODIFICATION,
            'Attendance record could not be resolved because it was modified or deleted concurrently.',
            HttpStatus.CONFLICT,
          );
        }

        updatedRecord = updated;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.ATTENDANCE_FINALIZED,
            targetId: attendance._id,
            targetModel: AuditTargetModel.ATTENDANCE,
            ipAddress: normalizeClientIp(metadata.ipAddress) ?? null,
            userAgent: metadata.userAgent ?? null,
            details: {
              resolutionSource: ATTENDANCE_CONSTANTS.HR_RESOLUTION_SOURCE,
              employeeId: attendance.employeeId.toString(),
              branchId: targetEmployee.branchId?.toString() ?? null,
              attendanceDate: attendance.attendanceDate,
              previousStatus: attendance.status,
              newStatus: updated.status,
              reason: dto.reason,
              resolvedAt: resolvedAt.toISOString(),
              before: {
                status: attendance.status,
                workMode: attendance.workMode,
                checkInTime: attendance.checkInTime?.toISOString() ?? null,
                checkOutTime: attendance.checkOutTime?.toISOString() ?? null,
                breaks: (attendance.breaks ?? []).map((b) => ({
                  startTime: b.startTime.toISOString(),
                  endTime: b.endTime ? b.endTime.toISOString() : null,
                  durationMinutes: b.durationMinutes ?? null,
                  type: b.type,
                })),
                totalBreakMinutes: attendance.totalBreakMinutes ?? 0,
                effectiveBreakMinutes: attendance.effectiveBreakMinutes ?? null,
                actualWorkMinutes: attendance.actualWorkMinutes ?? null,
                totalWorkMinutes: attendance.totalWorkMinutes ?? 0,
                isLate: attendance.isLate ?? false,
                lateMinutes: attendance.lateMinutes ?? 0,
                overtimeMinutes: attendance.overtimeMinutes ?? 0,
                isEarlyDeparture: attendance.isEarlyDeparture ?? false,
                earlyDepartureMinutes: attendance.earlyDepartureMinutes ?? 0,
              },
              after: {
                status: updated.status,
                workMode: updated.workMode,
                checkInTime: updated.checkInTime?.toISOString() ?? null,
                checkOutTime: updated.checkOutTime?.toISOString() ?? null,
                breaks: (updated.breaks ?? []).map((b) => ({
                  startTime: b.startTime.toISOString(),
                  endTime: b.endTime ? b.endTime.toISOString() : null,
                  durationMinutes: b.durationMinutes ?? null,
                  type: b.type,
                })),
                totalBreakMinutes: updated.totalBreakMinutes ?? 0,
                effectiveBreakMinutes: updated.effectiveBreakMinutes ?? null,
                actualWorkMinutes: updated.actualWorkMinutes ?? null,
                totalWorkMinutes: updated.totalWorkMinutes ?? 0,
                isLate: updated.isLate ?? false,
                lateMinutes: updated.lateMinutes ?? 0,
                overtimeMinutes: updated.overtimeMinutes ?? 0,
                isEarlyDeparture: updated.isEarlyDeparture ?? false,
                earlyDepartureMinutes: updated.earlyDepartureMinutes ?? 0,
              },
            },
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    const [employeeMap, offDayContextMap] = await Promise.all([
      this.fetchEmployeeSummaryMap([updatedRecord]),
      this.fetchOffDayContextMap([updatedRecord]),
    ]);
    return AttendanceMapper.toResponse(
      updatedRecord,
      employeeMap?.get(updatedRecord.employeeId.toString()),
      offDayContextMap?.get(updatedRecord._id.toString()),
    );
  }
}
