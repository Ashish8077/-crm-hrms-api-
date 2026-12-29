import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import {
  CompOffRepository,
  CompOffRecordLean,
  resolveCompOffRemainingDays,
} from '../repositories/comp-off-record.repository';
import { LeaveTypeRepository } from '../repositories/leave-type.repository';
import { LeaveBalanceRepository } from '../repositories/leave-balance.repository';
import { LeaveTransactionRepository } from '../repositories/leave-transaction.repository';
import {
  EmployeeRepository,
  EmployeeLean,
} from '../../employees/repositories/employee.repository';
import { attachEmployeeSummaries } from '../../employees/utils/employee-summary.util';
import { AttendanceRepository } from '../../attendance/repositories/attendance.repository';
import { WeeklyOffService } from '../../work-schedules/services/weekly-off.service';
import { HolidayRepository } from '../repositories/holiday.repository';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuthorizationService } from '../../authorization/authorization.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import {
  CompOffStatus,
  LEAVES_CONSTANTS,
  LeaveTransactionType,
  isMandatoryHolidayType,
} from '../constants/leaves.constant';
import { AttendanceStatus } from '../../attendance/constants/attendance.constant';
import {
  ActiveEmploymentStatuses,
  EmploymentStatus,
} from '../../employees/constants/employee.constant';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { LeaveCalculationUtil } from '../utils/leave-calculation.util';
import { AttendanceCalculationUtil } from '../../attendance/utils/attendance-calculation.util';
import { ClaimCompOffDto } from '../dto/claim-comp-off.dto';
import { ReviewCompOffDto } from '../dto/review-comp-off.dto';
import { ListCompOffQueryDto } from '../dto/list-comp-off-query.dto';
import { UpdateCompOffConfigDto } from '../dto/update-comp-off-config.dto';
import { CompOffConfigurationRepository } from '../repositories/comp-off-configuration.repository';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { ATTENDANCE_CONSTANTS } from '../../attendance/constants/attendance.constant';
import { CrmNotificationsService } from '../../dashboard/services/crm-notifications.service';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';

export interface CompOffConfigurationResponse {
  id: string | null;
  validityDays: number;
  minimumQualifyingMinutes: number;
  fullDayThresholdMinutes: number;
  isDefault: boolean;
  leaveTypeHalfDayEnabled: boolean;
  leaveTypeExists: boolean;
  updatedBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ClientMetadata {
  ipAddress: string | null;
  userAgent: string | null;
}

@Injectable()
export class CompOffService {
  private readonly logger = new Logger(CompOffService.name);

  constructor(
    private readonly compOffRepo: CompOffRepository,
    private readonly leaveTypeRepo: LeaveTypeRepository,
    private readonly leaveBalanceRepo: LeaveBalanceRepository,
    private readonly leaveTransactionRepo: LeaveTransactionRepository,
    private readonly employeeRepo: EmployeeRepository,
    private readonly attendanceRepo: AttendanceRepository,
    private readonly holidayRepo: HolidayRepository,
    private readonly auditLogsService: AuditLogsService,
    private readonly authorizationService: AuthorizationService,
    @InjectConnection() private readonly connection: Connection,
    @Optional() private readonly weeklyOffService?: WeeklyOffService,
    @Optional()
    private readonly compOffConfigRepo?: CompOffConfigurationRepository,
    @Optional()
    private readonly branchRepo?: BranchRepository,
    @Optional()
    private readonly crmNotificationsService?: CrmNotificationsService,
  ) {}

  private getDefaultConfigurationValues() {
    return {
      validityDays: LEAVES_CONSTANTS.DEFAULT_COMP_OFF_VALIDITY_DAYS,
      minimumQualifyingMinutes:
        LEAVES_CONSTANTS.DEFAULT_COMP_OFF_MIN_QUALIFYING_MINUTES,
      fullDayThresholdMinutes:
        LEAVES_CONSTANTS.DEFAULT_COMP_OFF_FULL_DAY_THRESHOLD_MINUTES,
    };
  }

  private async getActiveDirectReports(
    managerEmployeeId: Types.ObjectId,
  ): Promise<EmployeeLean[]> {
    const directReports =
      (typeof this.employeeRepo.findActiveByReportingManager === 'function'
        ? await this.employeeRepo.findActiveByReportingManager(
            managerEmployeeId,
          )
        : await this.employeeRepo.findByReportingManager(managerEmployeeId)) ??
      [];

    const managerIdStr = managerEmployeeId.toString();
    return directReports.filter(
      (emp) =>
        !emp.deletedAt &&
        emp._id.toString() !== managerIdStr &&
        ActiveEmploymentStatuses.includes(emp.employmentStatus),
    );
  }

  private async getEffectiveConfigurationValues(session?: ClientSession) {
    const defaults = this.getDefaultConfigurationValues();
    if (!this.compOffConfigRepo) {
      return defaults;
    }
    const existing = await this.compOffConfigRepo.findActive(session);
    if (!existing) {
      return defaults;
    }
    return {
      validityDays: existing.validityDays,
      minimumQualifyingMinutes: existing.minimumQualifyingMinutes,
      fullDayThresholdMinutes: existing.fullDayThresholdMinutes,
    };
  }

  /**
   * Returns active singleton Comp-Off configuration (or default rules if uninitialized, without writing on GET).
   */
  async getConfiguration(): Promise<CompOffConfigurationResponse> {
    const [existing, compOffType] = await Promise.all([
      this.compOffConfigRepo ? this.compOffConfigRepo.findActive() : null,
      this.leaveTypeRepo.findByCode('COMP_OFF'),
    ]);

    const defaults = this.getDefaultConfigurationValues();

    return {
      id: existing ? existing._id.toString() : null,
      validityDays: existing?.validityDays ?? defaults.validityDays,
      minimumQualifyingMinutes:
        existing?.minimumQualifyingMinutes ?? defaults.minimumQualifyingMinutes,
      fullDayThresholdMinutes:
        existing?.fullDayThresholdMinutes ?? defaults.fullDayThresholdMinutes,
      isDefault: !existing,
      leaveTypeHalfDayEnabled: compOffType ? compOffType.allowHalfDay : true,
      leaveTypeExists: Boolean(compOffType),
      updatedBy: existing?.updatedBy ? existing.updatedBy.toString() : null,
      createdAt: existing?.createdAt ? existing.createdAt.toISOString() : null,
      updatedAt: existing?.updatedAt ? existing.updatedAt.toISOString() : null,
    };
  }

  /**
   * Updates singleton Comp-Off policy settings cleanly inside a transaction with full audit trail.
   */
  async updateConfiguration(
    dto: UpdateCompOffConfigDto,
    actorId: Types.ObjectId,
    metadata?: ClientMetadata,
  ): Promise<CompOffConfigurationResponse> {
    if (
      dto.validityDays === undefined &&
      dto.minimumQualifyingMinutes === undefined &&
      dto.fullDayThresholdMinutes === undefined
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'At least one Comp-Off configuration field must be provided',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!this.compOffConfigRepo) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'CompOffConfigurationRepository is not initialized',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    const session = await this.connection.startSession();
    let updatedDoc!: Awaited<
      ReturnType<CompOffConfigurationRepository['upsertSingleton']>
    >;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const previousValues = await this.getEffectiveConfigurationValues(s);

        const nextValidityDays =
          dto.validityDays ?? previousValues.validityDays;
        const nextMinMinutes =
          dto.minimumQualifyingMinutes ??
          previousValues.minimumQualifyingMinutes;
        const nextFullThreshold =
          dto.fullDayThresholdMinutes ?? previousValues.fullDayThresholdMinutes;

        if (nextFullThreshold < nextMinMinutes) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'fullDayThresholdMinutes must be greater than or equal to minimumQualifyingMinutes',
            HttpStatus.BAD_REQUEST,
          );
        }

        updatedDoc = await this.compOffConfigRepo!.upsertSingleton(
          {
            validityDays: nextValidityDays,
            minimumQualifyingMinutes: nextMinMinutes,
            fullDayThresholdMinutes: nextFullThreshold,
            updatedBy: actorId,
          },
          s,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.COMP_OFF_CONFIG_UPDATED,
            targetId: updatedDoc._id,
            targetModel: AuditTargetModel.COMP_OFF_CONFIGURATION,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
            details: {
              previousValues,
              newValues: {
                validityDays: updatedDoc.validityDays,
                minimumQualifyingMinutes: updatedDoc.minimumQualifyingMinutes,
                fullDayThresholdMinutes: updatedDoc.fullDayThresholdMinutes,
              },
              timestamp: updatedDoc.updatedAt.toISOString(),
            },
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    const compOffType = await this.leaveTypeRepo.findByCode('COMP_OFF');
    return {
      id: updatedDoc._id.toString(),
      validityDays: updatedDoc.validityDays,
      minimumQualifyingMinutes: updatedDoc.minimumQualifyingMinutes,
      fullDayThresholdMinutes: updatedDoc.fullDayThresholdMinutes,
      isDefault: false,
      leaveTypeHalfDayEnabled: compOffType ? compOffType.allowHalfDay : true,
      leaveTypeExists: Boolean(compOffType),
      updatedBy: updatedDoc.updatedBy ? updatedDoc.updatedBy.toString() : null,
      createdAt: updatedDoc.createdAt.toISOString(),
      updatedAt: updatedDoc.updatedAt.toISOString(),
    };
  }

  /**
   * Helper: Resolves authenticated User ID to Employee profile.
   */
  private async getEmployeeForUser(
    userId: Types.ObjectId,
  ): Promise<EmployeeLean> {
    const employee = await this.employeeRepo.findByUserId(userId);
    if (!employee) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Active employee profile required for this operation',
        HttpStatus.NOT_FOUND,
      );
    }
    return employee;
  }

  /**
   * Employee claims compensatory off for working on a weekend, public holiday, or overtime.
   */
  async claimCompOff(
    userId: Types.ObjectId,
    dto: ClaimCompOffDto,
    metadata?: ClientMetadata,
  ): Promise<CompOffRecordLean> {
    const employee = await this.getEmployeeForUser(userId);

    // Guard: Employment status
    if (
      employee.employmentStatus === EmploymentStatus.TERMINATED ||
      employee.employmentStatus === EmploymentStatus.RESIGNED ||
      employee.employmentStatus === EmploymentStatus.PENDING_APPROVAL
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Employees with status ${employee.employmentStatus} cannot claim comp-off`,
        HttpStatus.FORBIDDEN,
      );
    }

    // Guard: Duplicate claim prevention for the same attendance date
    const existingClaim =
      await this.compOffRepo.findByEmployeeAndAttendanceDate(
        employee._id,
        dto.attendanceDate,
      );
    if (existingClaim) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Comp-off has already been claimed for attendance date ${dto.attendanceDate} with status ${existingClaim.status}`,
        HttpStatus.CONFLICT,
      );
    }

    // Guard: Attendance record validation
    const attendance = await this.attendanceRepo.findByEmployeeAndDate(
      employee._id,
      dto.attendanceDate,
    );
    if (!attendance) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `No attendance record found for date ${dto.attendanceDate}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      attendance.status === AttendanceStatus.ABSENT ||
      attendance.status === AttendanceStatus.ON_LEAVE
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot claim comp-off for date ${dto.attendanceDate} where attendance status is ${attendance.status}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const overtimeMinutes = attendance.overtimeMinutes || 0;
    const workingMinutes = attendance.totalWorkMinutes || 0;

    // Check active, non-deleted mandatory holiday matching employee branch or organization-wide (branchId: null).
    // OPTIONAL holidays are excluded because employee-level holiday selection is not supported.
    const applicableHolidays = (
      await this.holidayRepo.findApplicableHolidays(
        dto.attendanceDate,
        dto.attendanceDate,
        employee.branchId ?? null,
      )
    ).filter(
      (h) => h.isActive && !h.deletedAt && isMandatoryHolidayType(h.type),
    );
    const branchHoliday = employee.branchId
      ? applicableHolidays.find(
          (h) =>
            h.branchId &&
            h.branchId.toString() === employee.branchId.toString(),
        )
      : undefined;
    const holiday = branchHoliday ?? applicableHolidays[0] ?? null;

    // Check if configured weekly off (dynamic branch schedule or fallback to Sunday)
    const isWeeklyOff = this.weeklyOffService
      ? await this.weeklyOffService.isWeeklyOff(
          dto.attendanceDate,
          employee.branchId,
        )
      : LeaveCalculationUtil.isWeekend(dto.attendanceDate, [0]);

    const config = await this.getEffectiveConfigurationValues();

    const isOffDay = Boolean(holiday) || isWeeklyOff;
    let qualifyingMinutes = 0;

    if (isOffDay) {
      if (workingMinutes < config.minimumQualifyingMinutes) {
        const detail =
          workingMinutes <= 0
            ? 'no working minutes logged on weekly off/holiday'
            : `requires at least ${config.minimumQualifyingMinutes} qualifying working minutes on weekly off/holiday`;
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Date ${dto.attendanceDate} does not qualify for compensatory off (${detail})`,
          HttpStatus.BAD_REQUEST,
        );
      }
      qualifyingMinutes = workingMinutes;
    } else {
      if (overtimeMinutes < config.minimumQualifyingMinutes) {
        const detail =
          overtimeMinutes <= 0
            ? 'no overtime logged and not a weekend/holiday'
            : `requires at least ${config.minimumQualifyingMinutes} qualifying overtime minutes`;
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Date ${dto.attendanceDate} does not qualify for compensatory off (${detail})`,
          HttpStatus.BAD_REQUEST,
        );
      }
      qualifyingMinutes = overtimeMinutes;
    }

    // Calculate earned compensatory days from configured threshold:
    // Full day (1.0) if qualifying minutes >= fullDayThresholdMinutes, otherwise half day (0.5)
    const earnedDays =
      qualifyingMinutes >= config.fullDayThresholdMinutes ? 1 : 0.5;

    // Expiry date calculation: attendanceDate + configured validityDays (UTC)
    const [year, month, day] = dto.attendanceDate.split('-').map(Number);
    const expDate = new Date(Date.UTC(year, month - 1, day));
    expDate.setUTCDate(expDate.getUTCDate() + config.validityDays);
    const expiryDateStr = `${expDate.getUTCFullYear()}-${String(
      expDate.getUTCMonth() + 1,
    ).padStart(2, '0')}-${String(expDate.getUTCDate()).padStart(2, '0')}`;

    const compOff = await this.compOffRepo.create({
      employeeId: employee._id,
      attendanceDate: dto.attendanceDate,
      overtimeMinutes: qualifyingMinutes,
      earnedDays,
      redeemedDays: 0,
      remainingDays: earnedDays,
      expiredDays: 0,
      redemptions: [],
      status: CompOffStatus.PENDING,
      expiryDate: expiryDateStr,
      reason: dto.reason,
      createdBy: userId,
    });

    await this.auditLogsService.createAuditLog({
      actorId: userId,
      action: AuditAction.COMP_OFF_ACCRUED,
      targetId: compOff._id,
      targetModel: AuditTargetModel.COMP_OFF_RECORD,
      ipAddress: metadata?.ipAddress ?? null,
      userAgent: metadata?.userAgent ?? null,
      details: {
        employeeId: employee._id.toString(),
        attendanceDate: dto.attendanceDate,
        overtimeMinutes: qualifyingMinutes,
        earnedDays,
        expiryDate: expiryDateStr,
      },
    });

    if (this.crmNotificationsService) {
      const approvers =
        await this.crmNotificationsService.resolveManagerAndApproverUserIds({
          reportingManagerEmployeeId: employee.reportingManagerId,
          fallbackPermissionKeys: [PermissionKeys.COMP_OFF_REVIEW],
        });
      await this.crmNotificationsService.notifyManyUsersSafe(approvers, {
        actorUserId: userId,
        category: NotificationCategory.COMP_OFF_CLAIM,
        title: `Comp-Off Claim Submitted (${dto.attendanceDate})`,
        message: `Comp-off claim for ${earnedDays} day(s) on ${dto.attendanceDate} awaiting review.`,
        entityType: 'CompOffRecord',
        entityId: compOff._id,
        idempotencyKey: `compoff:req:${compOff._id.toString()}`,
      });
    }

    return compOff;
  }

  /**
   * Manager or HR reviews and approves/rejects a pending comp-off claim.
   * If approved, credits leave balance and creates an atomic COMP_OFF_CREDIT ledger transaction.
   */
  async reviewCompOff(
    actorId: Types.ObjectId,
    compOffId: Types.ObjectId,
    dto: ReviewCompOffDto,
    metadata?: ClientMetadata,
  ): Promise<CompOffRecordLean> {
    const compOff = await this.compOffRepo.findById(compOffId);
    if (!compOff) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Comp-off record not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (compOff.status !== CompOffStatus.PENDING) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Comp-off record has already been reviewed with status ${compOff.status}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const currentEmployee = await this.employeeRepo.findByUserId(actorId);

    // Guard: Self-review prohibition
    if (
      currentEmployee &&
      compOff.employeeId.toString() === currentEmployee._id.toString()
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Employees cannot review their own comp-off claims',
        HttpStatus.FORBIDDEN,
      );
    }

    const targetEmployee = await this.employeeRepo.findById(compOff.employeeId);
    if (!targetEmployee || targetEmployee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Target employee profile not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const isActorActive =
      !currentEmployee ||
      (!currentEmployee.deletedAt &&
        ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus));
    const isTargetOperational = ActiveEmploymentStatuses.includes(
      targetEmployee.employmentStatus,
    );

    const isReportingManager = Boolean(
      currentEmployee &&
      isActorActive &&
      isTargetOperational &&
      targetEmployee.reportingManagerId &&
      targetEmployee.reportingManagerId.toString() ===
        currentEmployee._id.toString(),
    );

    const hasOrgOverridePermission =
      isActorActive &&
      ((await this.authorizationService.hasPermission(
        actorId,
        PermissionKeys.LEAVES_APPROVE,
      )) ||
        (await this.authorizationService.hasPermission(
          actorId,
          PermissionKeys.LEAVE_REQUESTS_EDIT,
        )) ||
        (await this.authorizationService.hasPermission(
          actorId,
          PermissionKeys.LEAVES_EDIT,
        )));

    if (!isReportingManager && !hasOrgOverridePermission) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only the assigned reporting manager or authorized HR can review comp-off claims',
        HttpStatus.FORBIDDEN,
      );
    }

    const session = await this.connection.startSession();
    try {
      let reviewedRecord!: CompOffRecordLean;

      await session.withTransaction(async (s: ClientSession) => {
        if (dto.status === 'REJECTED') {
          const rejected = await this.compOffRepo.updateStatus(
            compOffId,
            CompOffStatus.PENDING,
            CompOffStatus.REJECTED,
            {
              reviewedBy: actorId,
              reviewedAt: new Date(),
              reviewRemarks: dto.remarks || null,
              updatedBy: actorId,
            },
            s,
          );

          if (!rejected) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              'Comp-off status transition conflict',
              HttpStatus.CONFLICT,
            );
          }

          reviewedRecord = rejected;

          await this.auditLogsService.createAuditLog(
            {
              actorId,
              action: AuditAction.COMP_OFF_REJECTED,
              targetId: compOffId,
              targetModel: AuditTargetModel.COMP_OFF_RECORD,
              ipAddress: metadata?.ipAddress ?? null,
              userAgent: metadata?.userAgent ?? null,
              details: {
                employeeId: compOff.employeeId.toString(),
                remarks: dto.remarks,
              },
            },
            s,
          );
        } else {
          // Status is APPROVED: credit comp-off days into employee's COMP_OFF leave balance
          const grantedDays = dto.earnedDays ?? compOff.earnedDays;

          // 1. Ensure COMP_OFF LeaveType exists
          let compOffType = await this.leaveTypeRepo.findByCode('COMP_OFF', s);
          if (!compOffType) {
            compOffType = await this.leaveTypeRepo.create(
              {
                name: 'Compensatory Off',
                code: 'COMP_OFF',
                description:
                  'Compensatory off earned by working overtime or holidays',
                isPaid: true,
                annualAllocation: 0,
                allowHalfDay: true,
                allowNegativeBalance: false,
                allowDuringNoticePeriod: false,
                isActive: true,
                createdBy: actorId,
              },
              s,
            );
          }

          // 2. Ensure LeaveBalance ledger exists for this employee, compOffType, and year
          const recordYear = parseInt(compOff.attendanceDate.split('-')[0], 10);
          const initialBalance = await this.leaveBalanceRepo.upsertAllocation(
            compOff.employeeId,
            compOffType._id,
            recordYear,
            0,
            0,
            actorId,
            s,
          );

          // 3. Increment creditedDays and availableBalance atomically
          const updatedBalance = await this.leaveBalanceRepo.manualAdjust(
            compOff.employeeId,
            compOffType._id,
            recordYear,
            'CREDIT',
            grantedDays,
            actorId,
            false,
            s,
          );

          if (!updatedBalance) {
            throw new AppError(
              ErrorCode.INTERNAL_SERVER_ERROR,
              'Failed to credit leave balance ledger for comp-off',
              HttpStatus.INTERNAL_SERVER_ERROR,
            );
          }

          // 4. Create audit-grade LeaveTransaction
          await this.leaveTransactionRepo.create(
            {
              employeeId: compOff.employeeId,
              leaveTypeId: compOffType._id,
              year: recordYear,
              transactionType: LeaveTransactionType.COMP_OFF_CREDIT,
              days: grantedDays,
              previousAvailable: initialBalance.availableBalance,
              newAvailable: updatedBalance.availableBalance,
              referenceId: compOffId,
              referenceType: 'CompOffRecord',
              remarks: dto.remarks || 'Compensatory off approval credit',
              actorId,
            },
            s,
          );

          // 5. Update comp-off status to APPROVED with full remainingDays
          const approved = await this.compOffRepo.updateStatus(
            compOffId,
            CompOffStatus.PENDING,
            CompOffStatus.APPROVED,
            {
              earnedDays: grantedDays,
              redeemedDays: 0,
              remainingDays: grantedDays,
              expiredDays: 0,
              reviewedBy: actorId,
              reviewedAt: new Date(),
              reviewRemarks: dto.remarks || null,
              updatedBy: actorId,
            },
            s,
          );

          if (!approved) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              'Comp-off status transition conflict',
              HttpStatus.CONFLICT,
            );
          }

          reviewedRecord = approved;

          await this.auditLogsService.createAuditLog(
            {
              actorId,
              action: AuditAction.COMP_OFF_APPROVED,
              targetId: compOffId,
              targetModel: AuditTargetModel.COMP_OFF_RECORD,
              ipAddress: metadata?.ipAddress ?? null,
              userAgent: metadata?.userAgent ?? null,
              details: {
                employeeId: compOff.employeeId.toString(),
                grantedDays,
                newAvailableBalance: updatedBalance.availableBalance,
                remarks: dto.remarks,
              },
            },
            s,
          );
        }
      });

      if (this.crmNotificationsService) {
        const empMap =
          await this.crmNotificationsService.resolveEmployeeUserIds([
            compOff.employeeId,
          ]);
        const empUserId = empMap.get(compOff.employeeId.toString());
        if (empUserId) {
          await this.crmNotificationsService.notifyUserSafe({
            recipientUserId: empUserId,
            actorUserId: actorId,
            category: NotificationCategory.COMP_OFF_CLAIM,
            title: `Comp-Off Claim ${dto.status === 'APPROVED' ? 'Approved' : 'Rejected'}`,
            message: `Your comp-off claim for ${compOff.attendanceDate} was ${dto.status === 'APPROVED' ? 'approved' : 'rejected'}.`,
            entityType: 'CompOffRecord',
            entityId: reviewedRecord._id,
            idempotencyKey: `compoff:${dto.status.toLowerCase()}:${reviewedRecord._id.toString()}`,
          });
        }
      }

      return reviewedRecord;
    } finally {
      await session.endSession();
    }
  }

  /**
   * Returns current employee's own comp-off records.
   */
  async getMyCompOff(
    userId: Types.ObjectId,
    query: ListCompOffQueryDto,
  ): Promise<PaginatedResult<CompOffRecordLean>> {
    const employee = await this.getEmployeeForUser(userId);
    const filter: Record<string, unknown> = { employeeId: employee._id };
    if (query.status) filter.status = query.status;

    const result = await this.compOffRepo.findList(
      filter,
      query.page || 1,
      query.limit || 20,
      { createdAt: -1 },
    );

    return {
      ...result,
      data: await attachEmployeeSummaries(result.data, this.employeeRepo),
    };
  }

  /**
   * Manager / HR lists comp-offs with RBAC scoping.
   */
  async listCompOff(
    actorId: Types.ObjectId,
    query: ListCompOffQueryDto,
  ): Promise<PaginatedResult<CompOffRecordLean>> {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const filter: Record<string, unknown> = {};
    if (query.status) filter.status = query.status;

    if (query.scope === 'team') {
      const hasTeamViewPermission =
        await this.authorizationService.hasPermission(
          actorId,
          PermissionKeys.COMP_OFF_VIEW_TEAM,
        );
      if (!hasTeamViewPermission) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permissions to view team comp-off records',
          HttpStatus.FORBIDDEN,
        );
      }

      const currentEmployee = await this.employeeRepo.findByUserId(actorId);
      if (
        !currentEmployee ||
        currentEmployee.deletedAt ||
        !ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus)
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Active linked employee profile required to view team comp-off records',
          HttpStatus.FORBIDDEN,
        );
      }

      if (query.employeeId) {
        const targetEmpId = new Types.ObjectId(query.employeeId);
        const isSelf =
          currentEmployee._id.toString() === targetEmpId.toString();
        const targetEmployee = await this.employeeRepo.findById(targetEmpId);
        const isTargetActive = Boolean(
          targetEmployee &&
          !targetEmployee.deletedAt &&
          ActiveEmploymentStatuses.includes(targetEmployee.employmentStatus),
        );
        const isActiveDirectReport = Boolean(
          isTargetActive &&
          targetEmployee?.reportingManagerId &&
          targetEmployee.reportingManagerId.toString() ===
            currentEmployee._id.toString(),
        );

        if (isSelf || !isActiveDirectReport) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permissions to view comp-off records for this employee',
            HttpStatus.FORBIDDEN,
          );
        }

        filter.employeeId = targetEmpId;
      } else {
        const activeDirectReports = await this.getActiveDirectReports(
          currentEmployee._id,
        );
        const directReportIds = activeDirectReports.map((emp) => emp._id);

        if (directReportIds.length === 0) {
          return {
            data: [],
            meta: buildPaginationMeta(0, page, limit),
          };
        }

        filter.employeeId = { $in: directReportIds };
      }
    } else {
      const hasOrgViewPermission =
        (await this.authorizationService.hasPermission(
          actorId,
          PermissionKeys.COMP_OFF_VIEW,
        )) ||
        (await this.authorizationService.hasPermission(
          actorId,
          PermissionKeys.LEAVES_VIEW,
        ));

      if (query.scope === 'org') {
        if (!hasOrgViewPermission) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permissions to view organization comp-off records',
            HttpStatus.FORBIDDEN,
          );
        }

        if (query.employeeId) {
          filter.employeeId = new Types.ObjectId(query.employeeId);
        }
      } else {
        const currentEmployee = await this.employeeRepo.findByUserId(actorId);

        if (query.employeeId) {
          const targetEmpId = new Types.ObjectId(query.employeeId);
          const isSelf =
            currentEmployee?._id.toString() === targetEmpId.toString();

          const targetEmployee = await this.employeeRepo.findById(targetEmpId);
          const isActorActive = Boolean(
            currentEmployee &&
            !currentEmployee.deletedAt &&
            ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus),
          );
          const isTargetActive = Boolean(
            targetEmployee &&
            !targetEmployee.deletedAt &&
            ActiveEmploymentStatuses.includes(targetEmployee.employmentStatus),
          );
          const isReportingManager = Boolean(
            isActorActive &&
            isTargetActive &&
            targetEmployee?.reportingManagerId &&
            targetEmployee.reportingManagerId.toString() ===
              currentEmployee?._id.toString(),
          );

          if (!isSelf && !isReportingManager && !hasOrgViewPermission) {
            throw new AppError(
              ErrorCode.FORBIDDEN,
              'Insufficient permissions to view comp-off records for this employee',
              HttpStatus.FORBIDDEN,
            );
          }

          filter.employeeId = targetEmpId;
        } else {
          if (hasOrgViewPermission) {
            // HR with organization-wide permission can see all records
          } else if (currentEmployee) {
            // Team manager can see active direct reports + self only (legacy default when scope omitted)
            const isActorActive =
              !currentEmployee.deletedAt &&
              ActiveEmploymentStatuses.includes(
                currentEmployee.employmentStatus,
              );
            const directReports = isActorActive
              ? await this.getActiveDirectReports(currentEmployee._id)
              : [];
            const allowedIds = [
              currentEmployee._id,
              ...directReports.map((r: EmployeeLean) => r._id),
            ];
            filter.employeeId = { $in: allowedIds };
          } else {
            throw new AppError(
              ErrorCode.FORBIDDEN,
              'Insufficient permissions to view comp-off records',
              HttpStatus.FORBIDDEN,
            );
          }
        }
      }
    }

    const result = await this.compOffRepo.findList(filter, page, limit, {
      createdAt: -1,
    });

    return {
      ...result,
      data: await attachEmployeeSummaries(result.data, this.employeeRepo),
    };
  }

  /**
   * Retrieves single comp-off record by ID with authorization checks.
   */
  async getCompOffById(
    actorId: Types.ObjectId,
    compOffId: Types.ObjectId,
  ): Promise<CompOffRecordLean> {
    const compOff = await this.compOffRepo.findById(compOffId);
    if (!compOff) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Comp-off record not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const currentEmployee = await this.employeeRepo.findByUserId(actorId);
    const isSelf =
      currentEmployee &&
      currentEmployee._id.toString() === compOff.employeeId.toString();

    const targetEmployee = await this.employeeRepo.findById(compOff.employeeId);
    const isActorActive = Boolean(
      currentEmployee &&
      !currentEmployee.deletedAt &&
      ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus),
    );
    const isTargetActive = Boolean(
      targetEmployee &&
      !targetEmployee.deletedAt &&
      ActiveEmploymentStatuses.includes(targetEmployee.employmentStatus),
    );
    const isReportingManager = Boolean(
      isActorActive &&
      isTargetActive &&
      targetEmployee?.reportingManagerId &&
      targetEmployee.reportingManagerId.toString() ===
        currentEmployee?._id.toString(),
    );

    const hasOrgViewPermission =
      (await this.authorizationService.hasPermission(
        actorId,
        PermissionKeys.COMP_OFF_VIEW,
      )) ||
      (await this.authorizationService.hasPermission(
        actorId,
        PermissionKeys.LEAVES_VIEW,
      ));

    if (!isSelf && !isReportingManager && !hasOrgViewPermission) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permissions to view this comp-off record',
        HttpStatus.FORBIDDEN,
      );
    }

    return compOff;
  }

  /**
   * Scheduled expiry transition for approved comp-off records whose expiryDate < currentBusinessDate.
   * Atomically transitions APPROVED -> EXPIRED once, computes unredeemed remainingDays in half-day units,
   * and debits LeaveBalance for only the unredeemed expired amount with full EXPIRY ledger traceability.
   */
  async expireApprovedCompOffs(asOfDate?: string): Promise<{
    businessDate: string;
    evaluatedCount: number;
    expiredCount: number;
    skippedCount: number;
    errorCount: number;
  }> {
    const now = new Date();
    const businessDate =
      asOfDate || AttendanceCalculationUtil.getAttendanceDateString(now);
    const queryCutoffDate =
      asOfDate ||
      AttendanceCalculationUtil.getAttendanceDateString(
        now,
        'Pacific/Kiritimati',
      );

    const batchSize = 500;
    const seenIds = new Set<string>();
    const excludeIds: Types.ObjectId[] = [];

    let evaluatedCount = 0;
    let expiredCount = 0;
    let skippedCount = 0;
    let errorCount = 0;

    while (true) {
      const candidates =
        excludeIds.length > 0
          ? await this.compOffRepo.findExpiredApprovedCompOffs(
              queryCutoffDate,
              batchSize,
              excludeIds,
            )
          : await this.compOffRepo.findExpiredApprovedCompOffs(
              queryCutoffDate,
              batchSize,
            );

      const batch = candidates.filter((c) => !seenIds.has(c._id.toString()));
      if (batch.length === 0) {
        break;
      }

      const empBusinessDateMap = new Map<string, string>();
      if (!asOfDate) {
        const empBranchMap =
          typeof this.employeeRepo.findBranchIdsByEmployeeIds === 'function'
            ? await this.employeeRepo.findBranchIdsByEmployeeIds(
                batch.map((c) => c.employeeId),
              )
            : new Map<string, Types.ObjectId>();
        const branchTzMap = new Map<string, string>();
        if (
          empBranchMap.size > 0 &&
          typeof this.branchRepo?.findByIds === 'function'
        ) {
          const branches = await this.branchRepo.findByIds(
            Array.from(empBranchMap.values()),
          );
          for (const branch of branches) {
            branchTzMap.set(
              branch._id.toString(),
              branch.timezone?.trim() || ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
            );
          }
        }
        for (const candidate of batch) {
          const empIdStr = candidate.employeeId.toString();
          if (empBusinessDateMap.has(empIdStr)) continue;
          const bId = empBranchMap.get(empIdStr);
          const tz =
            (bId ? branchTzMap.get(bId.toString()) : undefined) ??
            ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;
          empBusinessDateMap.set(
            empIdStr,
            AttendanceCalculationUtil.getAttendanceDateString(now, tz),
          );
        }
      }

      for (const candidate of batch) {
        seenIds.add(candidate._id.toString());
        excludeIds.push(candidate._id);
        evaluatedCount += 1;

        const candidateBusinessDate =
          asOfDate ??
          empBusinessDateMap.get(candidate.employeeId.toString()) ??
          businessDate;

        if (candidate.expiryDate >= candidateBusinessDate) {
          skippedCount += 1;
          continue;
        }

        const session = await this.connection.startSession();
        try {
          let transitioned = false;

          await session.withTransaction(async (s: ClientSession) => {
            const fresh =
              typeof this.compOffRepo.findById === 'function'
                ? await this.compOffRepo.findById(candidate._id, s)
                : undefined;

            // If record was deleted or modified concurrently (no longer expired APPROVED), skip safely
            if (fresh === null) {
              return;
            }
            const activeCandidate = fresh ?? candidate;
            if (
              activeCandidate.status !== CompOffStatus.APPROVED ||
              activeCandidate.expiryDate >= candidateBusinessDate
            ) {
              return;
            }

            const unredeemedDays = resolveCompOffRemainingDays(activeCandidate);

            const updated = await this.compOffRepo.updateStatus(
              activeCandidate._id,
              CompOffStatus.APPROVED,
              CompOffStatus.EXPIRED,
              {
                remainingDays: 0,
                expiredDays: unredeemedDays,
                expiredAt: new Date(),
                updatedBy: null,
              },
              s,
            );

            if (!updated) {
              return;
            }

            let balanceReconciledDays = 0;
            let reconciliationNote =
              unredeemedDays === 0
                ? 'Fully redeemed comp-off expired with zero remaining days.'
                : 'COMP_OFF balance reconciled.';

            if (unredeemedDays > 0) {
              const compOffType = await this.leaveTypeRepo.findByCode(
                'COMP_OFF',
                s,
              );
              const recordYear = parseInt(
                candidate.attendanceDate.split('-')[0],
                10,
              );

              if (compOffType) {
                let debitedBalance = await this.leaveBalanceRepo.manualAdjust(
                  candidate.employeeId,
                  compOffType._id,
                  recordYear,
                  'DEBIT',
                  unredeemedDays,
                  null,
                  false,
                  s,
                );

                let actualDebit = debitedBalance ? unredeemedDays : 0;

                if (
                  !debitedBalance &&
                  typeof this.leaveBalanceRepo.findByEmployeeTypeYear ===
                    'function'
                ) {
                  const currentBalance =
                    await this.leaveBalanceRepo.findByEmployeeTypeYear(
                      candidate.employeeId,
                      compOffType._id,
                      recordYear,
                      s,
                    );
                  const clampable =
                    currentBalance && currentBalance.availableBalance > 0
                      ? Math.min(
                          unredeemedDays,
                          currentBalance.availableBalance,
                        )
                      : 0;
                  if (clampable > 0) {
                    debitedBalance = await this.leaveBalanceRepo.manualAdjust(
                      candidate.employeeId,
                      compOffType._id,
                      recordYear,
                      'DEBIT',
                      clampable,
                      null,
                      false,
                      s,
                    );
                    if (debitedBalance) {
                      actualDebit = clampable;
                      reconciliationNote = `Clamped COMP_OFF expiry debit (${clampable}d of ${unredeemedDays}d unredeemed) to prevent negative leave balance.`;
                    }
                  } else {
                    reconciliationNote =
                      currentBalance && (currentBalance.pendingDays ?? 0) > 0
                        ? 'Pending COMP_OFF leave reservation holds this credit; expired days will be forfeited if pending request is rejected or cancelled.'
                        : 'Skipped negative debit because available COMP_OFF balance was already 0.';
                  }
                }

                if (debitedBalance && actualDebit > 0) {
                  balanceReconciledDays = actualDebit;
                  await this.leaveTransactionRepo.create(
                    {
                      employeeId: candidate.employeeId,
                      leaveTypeId: compOffType._id,
                      year: recordYear,
                      transactionType: LeaveTransactionType.EXPIRY,
                      days: -actualDebit,
                      previousAvailable:
                        debitedBalance.availableBalance + actualDebit,
                      newAvailable: debitedBalance.availableBalance,
                      referenceId: candidate._id,
                      referenceType: 'CompOffRecord',
                      remarks: `Expired compensatory off (${actualDebit}d lapsed after ${candidate.expiryDate})`,
                      actorId: null,
                    },
                    s,
                  );
                }
              } else {
                reconciliationNote =
                  'Skipped balance debit because COMP_OFF leave type configuration does not exist.';
              }
            }

            await this.auditLogsService.createAuditLog(
              {
                actorId: null,
                action: AuditAction.COMP_OFF_EXPIRED,
                targetId: candidate._id,
                targetModel: AuditTargetModel.COMP_OFF_RECORD,
                ipAddress: null,
                userAgent: 'SystemScheduler/CompOffExpiry',
                details: {
                  employeeId: activeCandidate.employeeId.toString(),
                  attendanceDate: activeCandidate.attendanceDate,
                  expiryDate: activeCandidate.expiryDate,
                  earnedDays: activeCandidate.earnedDays,
                  redeemedDays: activeCandidate.redeemedDays ?? 0,
                  expiredDays: unredeemedDays,
                  balanceReconciledDays,
                  businessDate: candidateBusinessDate,
                  reason: reconciliationNote,
                },
              },
              s,
            );

            transitioned = true;
          });

          if (transitioned) {
            expiredCount += 1;
          } else {
            skippedCount += 1;
          }
        } catch (err: unknown) {
          errorCount += 1;
          this.logger.error(
            `Failed to expire comp-off record ${candidate._id.toString()}: ${err instanceof Error ? err.message : String(err)}`,
          );
        } finally {
          await session.endSession();
        }
      }

      if (candidates.length < batchSize) {
        break;
      }
    }

    return {
      businessDate,
      evaluatedCount,
      expiredCount,
      skippedCount,
      errorCount,
    };
  }

  /**
   * Returns count of PENDING comp-off claims scoped to a manager's active direct reports.
   */
  async getPendingTeamCompOffCount(
    directReportIds: Types.ObjectId[],
  ): Promise<number> {
    return this.compOffRepo.countPendingByEmployees(directReportIds);
  }
}
