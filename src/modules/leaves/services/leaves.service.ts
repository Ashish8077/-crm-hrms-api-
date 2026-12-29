import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import {
  LeaveTypeRepository,
  LeaveTypeLean,
} from '../repositories/leave-type.repository';
import {
  HolidayRepository,
  HolidayLean,
} from '../repositories/holiday.repository';
import {
  LeaveBalanceRepository,
  LeaveBalanceLean,
} from '../repositories/leave-balance.repository';
import {
  LeaveRequestRepository,
  LeaveRequestLean,
} from '../repositories/leave-request.repository';
import {
  LeaveTransactionRepository,
  LeaveTransactionLean,
} from '../repositories/leave-transaction.repository';
import {
  CompOffRepository,
  fromHalfDayUnits,
  resolveCompOffRemainingDays,
  toHalfDayUnits,
} from '../repositories/comp-off-record.repository';
import {
  EmployeeRepository,
  EmployeeLean,
} from '../../employees/repositories/employee.repository';
import type { EmployeeSummaryDto } from '../../employees/dto/employee-lookup-response.dto';
import { attachEmployeeSummaries } from '../../employees/utils/employee-summary.util';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { AttendanceRepository } from '../../attendance/repositories/attendance.repository';
import { AttendanceMapper } from '../../attendance/mappers/attendance.mapper';
import { ShiftService } from '../../attendance/services/shift.service';
import { WeeklyOffService } from '../../work-schedules/services/weekly-off.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuthorizationService } from '../../authorization/authorization.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import {
  HalfDaySession,
  LEAVES_CONSTANTS,
  LeaveRequestStatus,
  LeaveTransactionType,
  ReconcileCancellationAction,
  isMandatoryHolidayType,
} from '../constants/leaves.constant';
import {
  ATTENDANCE_CONSTANTS,
  AttendanceStatus,
} from '../../attendance/constants/attendance.constant';
import {
  EmploymentStatus,
  ActiveEmploymentStatuses,
} from '../../employees/constants/employee.constant';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';
import { LeaveCalculationUtil } from '../utils/leave-calculation.util';
import { AttendanceCalculationUtil } from '../../attendance/utils/attendance-calculation.util';
import { CreateLeaveTypeDto } from '../dto/create-leave-type.dto';
import { UpdateLeaveTypeDto } from '../dto/update-leave-type.dto';
import { ListLeaveTypesQueryDto } from '../dto/list-leave-types-query.dto';
import { CreateHolidayDto } from '../dto/create-holiday.dto';
import { UpdateHolidayDto } from '../dto/update-holiday.dto';
import { ListHolidaysQueryDto } from '../dto/list-holidays-query.dto';
import { AllocateLeaveDto } from '../dto/allocate-leave.dto';
import { AdjustLeaveBalanceDto } from '../dto/adjust-leave-balance.dto';
import { ListLeaveTransactionsQueryDto } from '../dto/list-leave-transactions-query.dto';
import { ApplyLeaveDto } from '../dto/apply-leave.dto';
import { ListLeaveRequestsQueryDto } from '../dto/list-leave-requests-query.dto';
import { ListPendingApprovalsQueryDto } from '../dto/list-pending-approvals-query.dto';
import { ApproveLeaveDto } from '../dto/approve-leave.dto';
import { RejectLeaveDto } from '../dto/reject-leave.dto';
import { CancelLeaveDto } from '../dto/cancel-leave.dto';
import { ReconcileLeaveCancellationDto } from '../dto/reconcile-leave-cancellation.dto';
import { CalendarQueryDto } from '../dto/calendar-query.dto';
import { OrganizationCalendarQueryDto } from '../dto/organization-calendar-query.dto';
import { PayrollPeriodRepository } from '../../payroll-periods/repositories/payroll-period.repository';
import { ProcessCarryForwardDto } from '../dto/process-carry-forward.dto';
import { CrmNotificationsService } from '../../dashboard/services/crm-notifications.service';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';

export interface ClientMetadata {
  ipAddress: string | null;
  userAgent: string | null;
}

@Injectable()
export class LeavesService {
  private readonly logger = new Logger(LeavesService.name);

  constructor(
    private readonly leaveTypeRepo: LeaveTypeRepository,
    private readonly holidayRepo: HolidayRepository,
    private readonly leaveBalanceRepo: LeaveBalanceRepository,
    private readonly leaveRequestRepo: LeaveRequestRepository,
    private readonly leaveTransactionRepo: LeaveTransactionRepository,
    private readonly compOffRepo: CompOffRepository,
    private readonly employeeRepo: EmployeeRepository,
    private readonly branchRepo: BranchRepository,
    private readonly attendanceRepo: AttendanceRepository,
    private readonly shiftService: ShiftService,
    private readonly auditLogsService: AuditLogsService,
    private readonly authorizationService: AuthorizationService,
    @InjectConnection() private readonly connection: Connection,
    @Optional() private readonly weeklyOffService?: WeeklyOffService,
    @Optional() private readonly payrollPeriodRepo?: PayrollPeriodRepository,
    @Optional()
    private readonly crmNotificationsService?: CrmNotificationsService,
  ) {}

  // ===========================================================================
  // 1. LEAVE TYPES MANAGEMENT
  // ===========================================================================

  async createLeaveType(
    actorId: Types.ObjectId,
    dto: CreateLeaveTypeDto,
    metadata?: ClientMetadata,
  ): Promise<LeaveTypeLean> {
    const existing = await this.leaveTypeRepo.findByCode(dto.code);
    if (existing) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Leave type with code '${dto.code.toUpperCase()}' already exists`,
        HttpStatus.CONFLICT,
      );
    }

    const annualAllocation = dto.annualAllocation ?? 0;
    const isCarryForwardEnabled = dto.isCarryForwardEnabled ?? false;
    const maxCarryForwardDays = isCarryForwardEnabled
      ? (dto.maxCarryForwardDays ?? 0)
      : 0;

    if (isCarryForwardEnabled && maxCarryForwardDays > annualAllocation) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `maxCarryForwardDays (${maxCarryForwardDays}) cannot exceed annualAllocation (${annualAllocation})`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const applicableEmploymentStatuses = dto.applicableEmploymentStatuses
      ? Array.from(new Set(dto.applicableEmploymentStatuses))
      : undefined;

    const session = await this.connection.startSession();
    try {
      let created!: LeaveTypeLean;
      await session.withTransaction(async (s: ClientSession) => {
        const createPayload: Partial<LeaveTypeLean> = {
          ...dto,
          code: dto.code.trim().toUpperCase(),
          isPaid: dto.isPaid ?? true,
          annualAllocation,
          allowHalfDay: dto.allowHalfDay ?? true,
          allowNegativeBalance: dto.allowNegativeBalance ?? false,
          allowDuringNoticePeriod: dto.allowDuringNoticePeriod ?? false,
          deductWeekends: dto.deductWeekends ?? false,
          deductHolidays: dto.deductHolidays ?? false,
          requiresAttachment: dto.requiresAttachment ?? false,
          isCarryForwardEnabled,
          maxCarryForwardDays,
          isActive: dto.isActive ?? true,
          createdBy: actorId,
        };
        if (applicableEmploymentStatuses) {
          createPayload.applicableEmploymentStatuses =
            applicableEmploymentStatuses;
        }

        created = await this.leaveTypeRepo.create(createPayload, s);

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.LEAVE_TYPE_CREATED,
            targetId: created._id,
            targetModel: AuditTargetModel.LEAVE_TYPE,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
            details: { code: created.code, name: created.name },
          },
          s,
        );
      });
      return created;
    } finally {
      await session.endSession();
    }
  }

  async listLeaveTypes(
    query: ListLeaveTypesQueryDto,
  ): Promise<PaginatedResult<LeaveTypeLean>> {
    const filter: Record<string, unknown> = {};
    if (typeof query.isActive === 'boolean') filter.isActive = query.isActive;
    if (typeof query.isPaid === 'boolean') filter.isPaid = query.isPaid;

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    return this.leaveTypeRepo.findList(filter, page, limit);
  }

  async getMyApplicableLeaveTypes(
    userId: Types.ObjectId,
  ): Promise<LeaveTypeLean[]> {
    const employee = await this.getEmployeeForUser(userId);

    if (
      employee.employmentStatus === EmploymentStatus.TERMINATED ||
      employee.employmentStatus === EmploymentStatus.RESIGNED ||
      employee.employmentStatus === EmploymentStatus.PENDING_APPROVAL
    ) {
      return [];
    }

    const activeTypes = await this.leaveTypeRepo.findAllActive();
    return activeTypes.filter((leaveType) => {
      if (employee.employmentStatus === EmploymentStatus.NOTICE_PERIOD) {
        return leaveType.allowDuringNoticePeriod;
      }
      return (
        !leaveType.applicableEmploymentStatuses?.length ||
        leaveType.applicableEmploymentStatuses.includes(
          employee.employmentStatus,
        )
      );
    });
  }

  async getLeaveTypeById(id: Types.ObjectId): Promise<LeaveTypeLean> {
    const leaveType = await this.leaveTypeRepo.findById(id);
    if (!leaveType) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Leave type not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return leaveType;
  }

  async updateLeaveType(
    actorId: Types.ObjectId,
    id: Types.ObjectId,
    dto: UpdateLeaveTypeDto,
    metadata?: ClientMetadata,
  ): Promise<LeaveTypeLean> {
    const leaveType = await this.getLeaveTypeById(id);

    if (dto.code && dto.code.trim().toUpperCase() !== leaveType.code) {
      const codeClash = await this.leaveTypeRepo.findByCode(dto.code);
      if (codeClash && codeClash._id.toString() !== id.toString()) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Leave type code '${dto.code.toUpperCase()}' is already taken`,
          HttpStatus.CONFLICT,
        );
      }
    }

    const effectiveCarryForwardEnabled =
      dto.isCarryForwardEnabled !== undefined
        ? dto.isCarryForwardEnabled
        : leaveType.isCarryForwardEnabled;

    const effectiveAnnualAllocation =
      dto.annualAllocation !== undefined
        ? dto.annualAllocation
        : leaveType.annualAllocation;

    const effectiveMaxCarryForwardDays = !effectiveCarryForwardEnabled
      ? 0
      : dto.maxCarryForwardDays !== undefined
        ? dto.maxCarryForwardDays
        : leaveType.maxCarryForwardDays;

    if (
      effectiveCarryForwardEnabled &&
      effectiveMaxCarryForwardDays > effectiveAnnualAllocation
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `maxCarryForwardDays (${effectiveMaxCarryForwardDays}) cannot exceed annualAllocation (${effectiveAnnualAllocation})`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const session = await this.connection.startSession();
    try {
      let updated!: LeaveTypeLean;
      await session.withTransaction(async (s: ClientSession) => {
        const updateData: Partial<LeaveTypeLean> = {
          updatedBy: actorId,
        };

        (Object.keys(dto) as Array<keyof UpdateLeaveTypeDto>).forEach((key) => {
          if (dto[key] !== undefined) {
            (updateData as Record<string, unknown>)[key] = dto[key];
          }
        });

        if (dto.code) {
          updateData.code = dto.code.trim().toUpperCase();
        }

        if (dto.applicableEmploymentStatuses) {
          updateData.applicableEmploymentStatuses = Array.from(
            new Set(dto.applicableEmploymentStatuses),
          );
        }

        if (dto.maxConsecutiveDays === null) {
          updateData.maxConsecutiveDays = undefined;
          (updateData as Record<string, unknown>).maxConsecutiveDays = null;
        }

        if (!effectiveCarryForwardEnabled) {
          // Normalize to 0 when carry-forward is disabled or toggled off
          updateData.maxCarryForwardDays = 0;
        } else if (dto.maxCarryForwardDays !== undefined) {
          updateData.maxCarryForwardDays = dto.maxCarryForwardDays;
        }

        updated = (await this.leaveTypeRepo.updateById(id, updateData, s))!;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.LEAVE_TYPE_UPDATED,
            targetId: id,
            targetModel: AuditTargetModel.LEAVE_TYPE,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
            details: { updatedFields: Object.keys(dto) },
          },
          s,
        );
      });
      return updated;
    } catch (error: unknown) {
      if (this.isMongoDuplicateKeyError(error)) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Leave type with code '${dto.code}' already exists`,
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async updateLeaveTypeStatus(
    actorId: Types.ObjectId,
    id: Types.ObjectId,
    isActive?: boolean,
    metadata?: ClientMetadata,
  ): Promise<LeaveTypeLean> {
    const current = await this.getLeaveTypeById(id);
    const targetStatus =
      typeof isActive === 'boolean' ? isActive : !current.isActive;

    const session = await this.connection.startSession();
    try {
      let updated!: LeaveTypeLean;
      await session.withTransaction(async (s: ClientSession) => {
        updated = (await this.leaveTypeRepo.updateById(
          id,
          { isActive: targetStatus, updatedBy: actorId },
          s,
        ))!;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.LEAVE_TYPE_STATUS_CHANGED,
            targetId: id,
            targetModel: AuditTargetModel.LEAVE_TYPE,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
            details: {
              previousStatus: current.isActive,
              newStatus: targetStatus,
            },
          },
          s,
        );
      });
      return updated;
    } finally {
      await session.endSession();
    }
  }

  async deleteLeaveType(
    actorId: Types.ObjectId,
    id: Types.ObjectId,
    metadata?: ClientMetadata,
  ): Promise<void> {
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async (s: ClientSession) => {
        const leaveType = await this.leaveTypeRepo.findById(id, s);
        if (!leaveType) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Leave type not found',
            HttpStatus.NOT_FOUND,
          );
        }

        const [hasBalances, hasRequests, hasTransactions] = await Promise.all([
          typeof this.leaveBalanceRepo?.existsByLeaveType === 'function'
            ? this.leaveBalanceRepo.existsByLeaveType(id, s)
            : Promise.resolve(false),
          typeof this.leaveRequestRepo?.existsByLeaveType === 'function'
            ? this.leaveRequestRepo.existsByLeaveType(id, s)
            : Promise.resolve(false),
          typeof this.leaveTransactionRepo?.existsByLeaveType === 'function'
            ? this.leaveTransactionRepo.existsByLeaveType(id, s)
            : Promise.resolve(false),
        ]);

        const dependentRefs: string[] = [];
        if (hasBalances) dependentRefs.push('leave balances');
        if (hasRequests) dependentRefs.push('leave requests');
        if (hasTransactions) dependentRefs.push('balance transactions');

        if (dependentRefs.length > 0) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Cannot delete leave type '${leaveType.name}' because it has existing ${dependentRefs.join(', ')}. Deactivate this leave type instead to preserve historical records.`,
            HttpStatus.BAD_REQUEST,
          );
        }

        await this.leaveTypeRepo.softDelete(id, actorId, s);

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.LEAVE_TYPE_DELETED,
            targetId: id,
            targetModel: AuditTargetModel.LEAVE_TYPE,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
            details: { code: leaveType.code, name: leaveType.name },
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }
  }

  // ===========================================================================
  // 2. HOLIDAYS MANAGEMENT
  // ===========================================================================

  private validateHolidayCalendarDate(date: string): number {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'date must be in YYYY-MM-DD format',
        HttpStatus.BAD_REQUEST,
      );
    }

    const [yearStr, monthStr, dayStr] = date.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    const day = Number(dayStr);
    const calendarDate = new Date(Date.UTC(year, month - 1, day));
    if (
      calendarDate.getUTCFullYear() !== year ||
      calendarDate.getUTCMonth() !== month - 1 ||
      calendarDate.getUTCDate() !== day
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Date '${date}' is not a valid calendar date`,
        HttpStatus.BAD_REQUEST,
      );
    }

    return year;
  }

  private async validateBranchForHoliday(
    branchId: string | null | undefined,
  ): Promise<Types.ObjectId | null> {
    if (
      branchId === null ||
      branchId === undefined ||
      branchId === '' ||
      branchId === 'null'
    ) {
      return null;
    }

    if (!Types.ObjectId.isValid(branchId)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Invalid branch ID '${branchId}'`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const branchObjectId = new Types.ObjectId(branchId);
    const branch = await this.branchRepo.findById(branchObjectId);
    if (!branch || branch.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        `Branch with ID '${branchId}' not found`,
        HttpStatus.NOT_FOUND,
      );
    }

    if (branch.isActive === false) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot assign holiday to inactive branch '${branch.name}'`,
        HttpStatus.BAD_REQUEST,
      );
    }

    return branchObjectId;
  }

  private async assertHolidayHistoricalAttendanceCompatible(
    dates: string[],
    branchId: Types.ObjectId | null,
    actionDescription: string,
    session?: ClientSession,
  ): Promise<void> {
    if (
      dates.length === 0 ||
      !this.attendanceRepo ||
      typeof this.attendanceRepo.findFinalizedDatesInRange !== 'function'
    ) {
      return;
    }

    let timezone: string = ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;
    if (branchId) {
      const branch = await this.branchRepo.findById(branchId, session);
      if (branch?.timezone) {
        timezone = branch.timezone;
      }
    }
    const todayStr = AttendanceCalculationUtil.getAttendanceDateString(
      new Date(),
      timezone,
    );
    const historicalDates = Array.from(
      new Set(dates.filter((d) => d <= todayStr)),
    ).sort();
    if (historicalDates.length === 0) {
      return;
    }

    let employeeIds: Types.ObjectId[] | undefined;
    if (branchId && typeof this.employeeRepo?.findIdsByFilter === 'function') {
      employeeIds = await this.employeeRepo.findIdsByFilter({
        branchId: branchId.toString(),
      });
      if (employeeIds.length === 0) {
        return;
      }
    }

    const finalizedDates = await this.attendanceRepo.findFinalizedDatesInRange(
      historicalDates[0],
      historicalDates[historicalDates.length - 1],
      employeeIds,
      session,
    );
    const conflicting = finalizedDates.filter((d) =>
      historicalDates.includes(d),
    );
    if (conflicting.length > 0) {
      throw new AppError(
        ErrorCode.CONCURRENT_MODIFICATION,
        `Cannot ${actionDescription}: finalized historical attendance records already exist for ${conflicting.join(', ')}. Reconcile existing attendance before altering holiday status on finalized dates.`,
        HttpStatus.CONFLICT,
      );
    }
  }

  async createHoliday(
    actorId: Types.ObjectId,
    dto: CreateHolidayDto,
    metadata?: ClientMetadata,
  ): Promise<HolidayLean> {
    const trimmedName = dto.name?.trim();
    if (!trimmedName || trimmedName.length < 2) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Holiday name cannot be empty or whitespace only',
        HttpStatus.BAD_REQUEST,
      );
    }

    const year = this.validateHolidayCalendarDate(dto.date);
    const branchObjectId = await this.validateBranchForHoliday(dto.branchId);

    const existing = await this.holidayRepo.findByDateAndBranch(
      dto.date,
      branchObjectId,
    );
    if (existing) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Holiday already exists for date '${dto.date}' and selected branch scope`,
        HttpStatus.CONFLICT,
      );
    }

    const isEffectiveMandatory =
      dto.isActive !== false && isMandatoryHolidayType(dto.type);

    const session = await this.connection.startSession();
    try {
      let created!: HolidayLean;
      await session.withTransaction(async (s: ClientSession) => {
        await this.assertNoLockedPayrollPeriod(
          dto.date,
          dto.date,
          'create holiday',
          s,
        );
        if (isEffectiveMandatory) {
          await this.assertHolidayHistoricalAttendanceCompatible(
            [dto.date],
            branchObjectId,
            'create holiday',
            s,
          );
        }

        created = await this.holidayRepo.create(
          {
            ...dto,
            name: trimmedName,
            year,
            branchId: branchObjectId,
            createdBy: actorId,
          },
          s,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.HOLIDAY_CREATED,
            targetId: created._id,
            targetModel: AuditTargetModel.HOLIDAY,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
            details: { name: created.name, date: created.date },
          },
          s,
        );
      });
      return created;
    } catch (error: unknown) {
      if (this.isMongoDuplicateKeyError(error)) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Holiday already exists for date '${dto.date}' and selected branch scope`,
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async listHolidays(
    query: ListHolidaysQueryDto,
  ): Promise<PaginatedResult<HolidayLean>> {
    const filter: Record<string, unknown> = {};
    if (query.year) filter.year = query.year;
    if (query.branchId !== undefined) {
      if (
        query.branchId === 'company' ||
        query.branchId === 'null' ||
        query.branchId === ''
      ) {
        filter.branchId = null;
      } else if (Types.ObjectId.isValid(query.branchId)) {
        filter.branchId = {
          $in: [null, new Types.ObjectId(query.branchId)],
        };
      } else {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Invalid branchId filter '${query.branchId}'`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }
    if (query.startDate || query.endDate) {
      const dateFilter: Record<string, string> = {};
      if (query.startDate) dateFilter.$gte = query.startDate;
      if (query.endDate) dateFilter.$lte = query.endDate;
      filter.date = dateFilter;
    }
    if (typeof query.isActive === 'boolean') filter.isActive = query.isActive;

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    return this.holidayRepo.findList(filter, page, limit);
  }

  async getHolidayById(id: Types.ObjectId): Promise<HolidayLean> {
    const holiday = await this.holidayRepo.findById(id);
    if (!holiday) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Holiday not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return holiday;
  }

  async updateHoliday(
    actorId: Types.ObjectId,
    id: Types.ObjectId,
    dto: UpdateHolidayDto,
    metadata?: ClientMetadata,
  ): Promise<HolidayLean> {
    const holiday = await this.getHolidayById(id);

    let targetDate = holiday.date;
    let year = holiday.year;
    if (dto.date !== undefined) {
      year = this.validateHolidayCalendarDate(dto.date);
      targetDate = dto.date;
    }

    let trimmedName: string | undefined = undefined;
    if (dto.name !== undefined) {
      trimmedName = dto.name.trim();
      if (!trimmedName || trimmedName.length < 2) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Holiday name cannot be empty or whitespace only',
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    let targetBranchId: Types.ObjectId | null = holiday.branchId;
    if (dto.branchId !== undefined) {
      targetBranchId = await this.validateBranchForHoliday(dto.branchId);
    }

    if (
      targetDate !== holiday.date ||
      targetBranchId?.toString() !== holiday.branchId?.toString()
    ) {
      const clash = await this.holidayRepo.findByDateAndBranch(
        targetDate,
        targetBranchId,
      );
      if (clash && clash._id.toString() !== id.toString()) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `A holiday already exists for date '${targetDate}' and selected branch scope`,
          HttpStatus.CONFLICT,
        );
      }
    }

    const targetIsActive =
      dto.isActive !== undefined ? dto.isActive : holiday.isActive;
    const targetType = dto.type !== undefined ? dto.type : holiday.type;
    const oldWasEffectiveMandatory =
      holiday.isActive && isMandatoryHolidayType(holiday.type);
    const newIsEffectiveMandatory =
      targetIsActive && isMandatoryHolidayType(targetType);
    const dateChanged = targetDate !== holiday.date;
    const branchChanged =
      (targetBranchId?.toString() ?? null) !==
      (holiday.branchId?.toString() ?? null);
    const mandatoryStatusChanged =
      oldWasEffectiveMandatory !== newIsEffectiveMandatory;

    const session = await this.connection.startSession();
    try {
      let updated!: HolidayLean;
      await session.withTransaction(async (s: ClientSession) => {
        await this.assertNoLockedPayrollPeriod(
          holiday.date,
          holiday.date,
          'update holiday',
          s,
        );
        if (dateChanged) {
          await this.assertNoLockedPayrollPeriod(
            targetDate,
            targetDate,
            'update holiday',
            s,
          );
        }
        if (
          (oldWasEffectiveMandatory || newIsEffectiveMandatory) &&
          (dateChanged || branchChanged || mandatoryStatusChanged)
        ) {
          if (oldWasEffectiveMandatory) {
            await this.assertHolidayHistoricalAttendanceCompatible(
              [holiday.date],
              holiday.branchId,
              'update holiday',
              s,
            );
          }
          if (newIsEffectiveMandatory) {
            await this.assertHolidayHistoricalAttendanceCompatible(
              [targetDate],
              targetBranchId,
              'update holiday',
              s,
            );
          }
        }

        const updateData: Partial<HolidayLean> = {
          ...dto,
          ...(trimmedName !== undefined ? { name: trimmedName } : {}),
          branchId: targetBranchId,
          year,
          updatedBy: actorId,
        };

        updated = (await this.holidayRepo.updateById(id, updateData, s))!;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.HOLIDAY_UPDATED,
            targetId: id,
            targetModel: AuditTargetModel.HOLIDAY,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
          },
          s,
        );
      });
      return updated;
    } catch (error: unknown) {
      if (this.isMongoDuplicateKeyError(error)) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `A holiday already exists for date '${targetDate}' and selected branch scope`,
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async deleteHoliday(
    actorId: Types.ObjectId,
    id: Types.ObjectId,
    metadata?: ClientMetadata,
  ): Promise<void> {
    const holiday = await this.getHolidayById(id);

    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async (s: ClientSession) => {
        await this.assertNoLockedPayrollPeriod(
          holiday.date,
          holiday.date,
          'delete holiday',
          s,
        );
        if (holiday.isActive && isMandatoryHolidayType(holiday.type)) {
          await this.assertHolidayHistoricalAttendanceCompatible(
            [holiday.date],
            holiday.branchId,
            'delete holiday',
            s,
          );
        }

        await this.holidayRepo.softDelete(id, actorId, s);

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.HOLIDAY_DELETED,
            targetId: id,
            targetModel: AuditTargetModel.HOLIDAY,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }
  }

  // ===========================================================================
  // 3. LEAVE BALANCES & ALLOCATIONS
  // ===========================================================================

  async getMyBalances(
    userId: Types.ObjectId,
    year?: number,
  ): Promise<LeaveBalanceLean[]> {
    const employee = await this.getEmployeeForUser(userId);
    const branchTimezone = await this.resolveEmployeeBranchTimezone(
      employee.branchId,
    );
    const currentBranchYear = Number(
      AttendanceCalculationUtil.getAttendanceDateString(
        new Date(),
        branchTimezone,
      ).slice(0, 4),
    );
    const targetYear = year || currentBranchYear;
    const balances = await this.leaveBalanceRepo.findAllByEmployeeAndYear(
      employee._id,
      targetYear,
    );
    return this.mergeCrossYearCompOffBalance(
      employee._id,
      targetYear,
      balances,
      branchTimezone,
    );
  }

  async getLeaveDashboardSummary(
    employeeId: Types.ObjectId,
    year?: number,
  ): Promise<{
    totalAvailableDays: number;
    totalPendingDays: number;
    pendingRequestsCount: number;
    balances: Array<{
      leaveTypeId: string;
      leaveTypeName: string;
      allocated: number;
      carriedForward: number;
      used: number;
      pending: number;
      available: number;
    }>;
  }> {
    const employee =
      typeof this.employeeRepo?.findById === 'function'
        ? await this.employeeRepo.findById(employeeId)
        : null;
    const branchTimezone = await this.resolveEmployeeBranchTimezone(
      employee?.branchId,
    );
    const currentBranchYear = Number(
      AttendanceCalculationUtil.getAttendanceDateString(
        new Date(),
        branchTimezone,
      ).slice(0, 4),
    );
    const targetYear = year || currentBranchYear;

    const [rawBalances, pendingRequests, leaveTypes] = await Promise.all([
      this.leaveBalanceRepo.findAllByEmployeeAndYear(employeeId, targetYear),
      this.leaveRequestRepo.findList(
        { employeeId, status: LeaveRequestStatus.PENDING },
        1,
        1,
      ),
      this.leaveTypeRepo.findAllActive(),
    ]);

    const balances = await this.mergeCrossYearCompOffBalance(
      employeeId,
      targetYear,
      rawBalances,
      branchTimezone,
    );

    const typeMap = new Map(
      leaveTypes.map((t: LeaveTypeLean) => [t._id.toString(), t.name]),
    );

    let totalAvailableDays = 0;
    let totalPendingDays = 0;

    const mappedBalances = balances.map((b: LeaveBalanceLean) => {
      totalAvailableDays += b.availableBalance ?? 0;
      totalPendingDays += b.pendingDays ?? 0;
      const typeIdStr = b.leaveTypeId.toString();
      return {
        leaveTypeId: typeIdStr,
        leaveTypeName: typeMap.get(typeIdStr) ?? 'Unknown',
        allocated: b.allocatedDays ?? 0,
        carriedForward: b.carriedForwardDays ?? 0,
        used: b.usedDays ?? 0,
        pending: b.pendingDays ?? 0,
        available: b.availableBalance ?? 0,
      };
    });

    return {
      totalAvailableDays,
      totalPendingDays,
      pendingRequestsCount: pendingRequests.meta.total,
      balances: mappedBalances,
    };
  }

  async getEmployeeBalances(
    actorId: Types.ObjectId,
    employeeId: Types.ObjectId,
    year?: number,
  ): Promise<LeaveBalanceLean[]> {
    const targetEmployee = await this.employeeRepo.findById(employeeId);
    if (!targetEmployee || targetEmployee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Target employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    // Only explicit organization-wide HR/admin permissions grant unrestricted balance reads.
    // Team-scoped permission (leave_balances.view_team) must remain restricted to direct reports.
    const orgBalanceViewPerms = [
      PermissionKeys.LEAVES_VIEW,
      PermissionKeys.LEAVE_REQUESTS_VIEW,
      PermissionKeys.LEAVE_BALANCES_ALLOCATE,
      PermissionKeys.LEAVE_BALANCES_ADJUST,
      PermissionKeys.LEAVE_BALANCES_CARRY_FORWARD,
      PermissionKeys.EMPLOYEES_VIEW,
    ];

    let isAuthorized = false;
    for (const perm of orgBalanceViewPerms) {
      if (await this.authorizationService.hasPermission(actorId, perm)) {
        isAuthorized = true;
        break;
      }
    }

    if (!isAuthorized) {
      const currentEmployee = await this.employeeRepo.findByUserId(actorId);
      if (currentEmployee) {
        const isSelf = currentEmployee._id.toString() === employeeId.toString();
        const isReportingManager = Boolean(
          targetEmployee.reportingManagerId &&
          targetEmployee.reportingManagerId.toString() ===
            currentEmployee._id.toString(),
        );
        isAuthorized = isSelf || isReportingManager;
      }
    }

    if (!isAuthorized) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permission to view employee leave balance',
        HttpStatus.FORBIDDEN,
      );
    }

    const branchTimezone = await this.resolveEmployeeBranchTimezone(
      targetEmployee.branchId,
    );
    const currentBranchYear = Number(
      AttendanceCalculationUtil.getAttendanceDateString(
        new Date(),
        branchTimezone,
      ).slice(0, 4),
    );
    const targetYear = year || currentBranchYear;
    const balances = await this.leaveBalanceRepo.findAllByEmployeeAndYear(
      employeeId,
      targetYear,
    );
    return this.mergeCrossYearCompOffBalance(
      employeeId,
      targetYear,
      balances,
      branchTimezone,
    );
  }

  async allocateLeave(
    actorId: Types.ObjectId,
    dto: AllocateLeaveDto,
    metadata?: ClientMetadata,
  ): Promise<LeaveBalanceLean[]> {
    const hasAllocatePermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.LEAVE_BALANCES_ALLOCATE,
    );
    if (!hasAllocatePermission) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only authorized HR or Admin can allocate leave balances',
        HttpStatus.FORBIDDEN,
      );
    }

    if (dto.days === undefined || dto.days === null || dto.days <= 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Allocation days must be greater than 0',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (dto.carriedForwardDays !== undefined && dto.carriedForwardDays < 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Carried forward days cannot be negative',
        HttpStatus.BAD_REQUEST,
      );
    }

    const employeeObjectId = new Types.ObjectId(dto.employeeId);
    const employee = await this.employeeRepo.findById(employeeObjectId);
    if (!employee || employee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Target employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const departmentId = employee.departmentId;

    if (!ActiveEmploymentStatuses.includes(employee.employmentStatus)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Cannot allocate leave balance to employee with status '${employee.employmentStatus}'`,
        HttpStatus.FORBIDDEN,
      );
    }

    const leaveTypeId = new Types.ObjectId(dto.leaveTypeId);
    const leaveType = await this.getLeaveTypeById(leaveTypeId);
    if (!leaveType.isActive) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot allocate balance for inactive leave type '${leaveType.name}'`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      leaveType.applicableEmploymentStatuses?.length &&
      !leaveType.applicableEmploymentStatuses.includes(
        employee.employmentStatus,
      )
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Employees on '${employee.employmentStatus}' are not eligible for '${leaveType.name}'`,
        HttpStatus.FORBIDDEN,
      );
    }

    const isProRata = dto.isProRata === true;
    if (isProRata) {
      if (dto.days > leaveType.annualAllocation) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Pro-rata allocation days (${dto.days}) cannot exceed the annual entitlement of ${leaveType.annualAllocation} days for leave type '${leaveType.name}'`,
          HttpStatus.BAD_REQUEST,
        );
      }
    } else if (dto.days !== leaveType.annualAllocation) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Allocation days (${dto.days}) does not match the standard annual entitlement of ${leaveType.annualAllocation} days for leave type '${leaveType.name}'`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const carriedForwardDays = dto.carriedForwardDays ?? 0;

    if (!leaveType.isCarryForwardEnabled && carriedForwardDays > 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot allocate carried forward days because carry-forward is disabled for leave type '${leaveType.name}'`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      leaveType.isCarryForwardEnabled &&
      leaveType.maxCarryForwardDays > 0 &&
      carriedForwardDays > leaveType.maxCarryForwardDays
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Carried forward days (${carriedForwardDays}) exceeds the maximum allowed limit of ${leaveType.maxCarryForwardDays} days for leave type '${leaveType.name}'`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const existingBalance = await this.leaveBalanceRepo.findByEmployeeTypeYear(
      employee._id,
      leaveTypeId,
      dto.year,
    );
    if (existingBalance) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Leave balance already allocated for employee for leave type '${leaveType.name}' in year ${dto.year}. Use balance adjustment API to modify existing balance.`,
        HttpStatus.CONFLICT,
      );
    }

    const session = await this.connection.startSession();
    try {
      let balance!: LeaveBalanceLean;
      await session.withTransaction(async (s: ClientSession) => {
        const existingInTx = await this.leaveBalanceRepo.findByEmployeeTypeYear(
          employee._id,
          leaveTypeId,
          dto.year,
          s,
        );
        if (existingInTx) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            `Leave balance already allocated for employee for leave type '${leaveType.name}' in year ${dto.year}. Use balance adjustment API to modify existing balance.`,
            HttpStatus.CONFLICT,
          );
        }

        balance = await this.leaveBalanceRepo.upsertAllocation(
          employee._id,
          leaveTypeId,
          dto.year,
          dto.days,
          carriedForwardDays,
          actorId,
          s,
        );

        if (carriedForwardDays > 0) {
          await this.leaveTransactionRepo.create(
            {
              employeeId: employee._id,
              leaveTypeId,
              year: dto.year,
              transactionType: LeaveTransactionType.CARRY_FORWARD,
              days: carriedForwardDays,
              previousAvailable: 0,
              newAvailable: carriedForwardDays,
              referenceId: null,
              referenceType: 'CarryForward',
              remarks:
                dto.remarks ||
                `Opening carried forward balance (${carriedForwardDays}d) for year ${dto.year}`,
              actorId,
            },
            s,
          );
        }

        await this.leaveTransactionRepo.create(
          {
            employeeId: employee._id,
            leaveTypeId,
            year: dto.year,
            transactionType: LeaveTransactionType.ALLOCATION,
            days: dto.days,
            previousAvailable: balance.availableBalance - dto.days,
            newAvailable: balance.availableBalance,
            referenceId: null,
            referenceType: 'Allocation',
            remarks:
              dto.remarks ||
              (isProRata
                ? 'Pro-rata annual leave allocation grant'
                : 'Annual leave allocation grant'),
            actorId,
          },
          s,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.LEAVE_BALANCE_ALLOCATED,
            targetId: balance._id,
            targetModel: AuditTargetModel.LEAVE_BALANCE,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
            details: {
              employeeId: employee._id,
              departmentId,
              leaveTypeId,
              year: dto.year,
              allocatedDays: dto.days,
              carriedForwardDays: dto.carriedForwardDays || 0,
            },
          },
          s,
        );
      });

      await this.crmNotificationsService?.notifyUserSafe({
        recipientUserId: employee.userId,
        actorUserId: actorId,
        category: NotificationCategory.LEAVE_BALANCE_UPDATED,
        title: `Leave Allocated (${dto.year})`,
        message: `${dto.days} day(s) of ${leaveType.name} allocated for ${dto.year}.`,
        entityType: 'LeaveBalance',
        entityId: balance._id,
        idempotencyKey: `leave:alloc:${balance._id.toString()}`,
      });

      return [balance];
    } catch (error: unknown) {
      if (this.isMongoDuplicateKeyError(error)) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Leave balance already allocated for employee for leave type '${leaveType.name}' in year ${dto.year}. Use balance adjustment API to modify existing balance.`,
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    } finally {
      await session.endSession();
    }
  }

  async adjustBalance(
    actorId: Types.ObjectId,
    dto: AdjustLeaveBalanceDto,
    metadata?: ClientMetadata,
  ): Promise<LeaveBalanceLean> {
    const hasAdjustPermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.LEAVE_BALANCES_ADJUST,
    );
    if (!hasAdjustPermission) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only authorized HR or Admin can adjust leave balances',
        HttpStatus.FORBIDDEN,
      );
    }

    if (
      !dto.year ||
      !Number.isInteger(dto.year) ||
      dto.year < 2000 ||
      dto.year > 2100
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Year must be a valid integer between 2000 and 2100',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      !dto.reason ||
      typeof dto.reason !== 'string' ||
      dto.reason.trim().length < 5
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Adjustment reason is required and must contain at least 5 characters',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (dto.days <= 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Adjustment days must be greater than 0',
        HttpStatus.BAD_REQUEST,
      );
    }

    const decimalPlaces = (dto.days.toString().split('.')[1] || '').length;
    if (decimalPlaces > 2) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Adjustment days cannot exceed 2 decimal places of precision',
        HttpStatus.BAD_REQUEST,
      );
    }

    const targetEmpId = new Types.ObjectId(dto.employeeId);
    const employee = await this.employeeRepo.findById(targetEmpId);
    if (!employee || employee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!ActiveEmploymentStatuses.includes(employee.employmentStatus)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Cannot adjust leave balance for employee with status '${employee.employmentStatus}'`,
        HttpStatus.FORBIDDEN,
      );
    }

    const targetLeaveTypeId = new Types.ObjectId(dto.leaveTypeId);
    const leaveType = await this.getLeaveTypeById(targetLeaveTypeId);

    if (!leaveType.isActive) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot adjust balance for inactive leave type '${leaveType.name}'`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      leaveType.applicableEmploymentStatuses?.length &&
      !leaveType.applicableEmploymentStatuses.includes(
        employee.employmentStatus,
      )
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Employees on '${employee.employmentStatus}' are not eligible for '${leaveType.name}'`,
        HttpStatus.FORBIDDEN,
      );
    }

    const session = await this.connection.startSession();
    try {
      let updatedBalance!: LeaveBalanceLean;
      await session.withTransaction(async (s: ClientSession) => {
        const existing = await this.leaveBalanceRepo.findByEmployeeTypeYear(
          targetEmpId,
          targetLeaveTypeId,
          dto.year,
          s,
        );
        if (!existing) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            `Leave balance not found for employee for leave type '${leaveType.name}' in year ${dto.year}`,
            HttpStatus.NOT_FOUND,
          );
        }

        const previousAvailable = existing.availableBalance;

        const updated = await this.leaveBalanceRepo.manualAdjust(
          targetEmpId,
          targetLeaveTypeId,
          dto.year,
          dto.adjustmentType,
          dto.days,
          actorId,
          leaveType.allowNegativeBalance,
          s,
        );

        if (!updated) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Insufficient available balance to perform manual debit adjustment',
            HttpStatus.BAD_REQUEST,
          );
        }
        updatedBalance = updated;

        const transType =
          dto.adjustmentType === 'CREDIT'
            ? LeaveTransactionType.MANUAL_CREDIT
            : LeaveTransactionType.MANUAL_DEBIT;

        await this.leaveTransactionRepo.create(
          {
            employeeId: targetEmpId,
            leaveTypeId: targetLeaveTypeId,
            year: dto.year,
            transactionType: transType,
            days: dto.adjustmentType === 'CREDIT' ? dto.days : -dto.days,
            previousAvailable,
            newAvailable: updatedBalance.availableBalance,
            referenceId: null,
            referenceType: 'ManualAdjustment',
            remarks: dto.reason.trim(),
            actorId,
          },
          s,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.LEAVE_BALANCE_ADJUSTED,
            targetId: updatedBalance._id,
            targetModel: AuditTargetModel.LEAVE_BALANCE,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
            details: {
              adjustmentType: dto.adjustmentType,
              days: dto.days,
              reason: dto.reason.trim(),
            },
          },
          s,
        );
      });

      await this.crmNotificationsService?.notifyUserSafe({
        recipientUserId: employee.userId,
        actorUserId: actorId,
        category: NotificationCategory.LEAVE_BALANCE_UPDATED,
        title: `Leave Balance Updated (${dto.year})`,
        message: `Your ${leaveType.name} balance for ${dto.year} was ${dto.adjustmentType === 'CREDIT' ? 'credited' : 'debited'} by ${dto.days} day(s).`,
        entityType: 'LeaveBalance',
        entityId: updatedBalance._id,
        idempotencyKey: `leave:adj:${updatedBalance._id.toString()}:${updatedBalance.updatedAt?.getTime() ?? Date.now()}`,
      });

      return updatedBalance;
    } finally {
      await session.endSession();
    }
  }

  async getTransactions(
    actorId: Types.ObjectId,
    employeeId: Types.ObjectId,
    query: ListLeaveTransactionsQueryDto,
  ): Promise<PaginatedResult<LeaveTransactionLean>> {
    const targetEmployee = await this.employeeRepo.findById(employeeId);
    if (!targetEmployee || targetEmployee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Target employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    // Only explicit organization-wide HR/admin permissions grant unrestricted ledger reads.
    // Team-scoped permissions (leave_balances.view_team / view_team_transactions) remain direct-report scoped.
    const orgTransactionViewPerms = [
      PermissionKeys.LEAVES_VIEW,
      PermissionKeys.LEAVE_REQUESTS_VIEW,
      PermissionKeys.LEAVE_BALANCES_ALLOCATE,
      PermissionKeys.LEAVE_BALANCES_ADJUST,
      PermissionKeys.LEAVE_BALANCES_CARRY_FORWARD,
      PermissionKeys.EMPLOYEES_VIEW,
    ];

    let isAuthorized = false;
    for (const perm of orgTransactionViewPerms) {
      if (await this.authorizationService.hasPermission(actorId, perm)) {
        isAuthorized = true;
        break;
      }
    }

    if (!isAuthorized) {
      const currentEmployee = await this.employeeRepo.findByUserId(actorId);
      if (currentEmployee) {
        const isSelf = currentEmployee._id.toString() === employeeId.toString();
        const isReportingManager = Boolean(
          targetEmployee.reportingManagerId &&
          targetEmployee.reportingManagerId.toString() ===
            currentEmployee._id.toString(),
        );
        isAuthorized = isSelf || isReportingManager;
      }
    }

    if (!isAuthorized) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permission to view employee leave transactions',
        HttpStatus.FORBIDDEN,
      );
    }

    const filter: Record<string, unknown> = { employeeId };
    if (query.leaveTypeId)
      filter.leaveTypeId = new Types.ObjectId(query.leaveTypeId);
    if (query.year) filter.year = query.year;
    if (query.transactionType) filter.transactionType = query.transactionType;

    return this.leaveTransactionRepo.findList(
      filter,
      query.page || 1,
      query.limit || 20,
    );
  }

  async getMyTransactions(
    userId: Types.ObjectId,
    query: ListLeaveTransactionsQueryDto,
  ): Promise<PaginatedResult<LeaveTransactionLean>> {
    const employee = await this.getEmployeeForUser(userId);
    return this.getTransactions(userId, employee._id, query);
  }

  // ===========================================================================
  // 4. LEAVE REQUESTS WORKFLOW (APPLY, APPROVE, REJECT, CANCEL)
  // ===========================================================================

  async applyLeave(
    userId: Types.ObjectId,
    dto: ApplyLeaveDto,
    metadata?: ClientMetadata,
  ): Promise<LeaveRequestLean> {
    // 0. Half-day and session consistency validation
    if (dto.isHalfDay && !dto.halfDaySession) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Half-day session is required for half-day leave',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!dto.isHalfDay && dto.halfDaySession) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'halfDaySession must not be provided when isHalfDay is false',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      dto.isHalfDay &&
      dto.halfDaySession &&
      !Object.values(HalfDaySession).includes(dto.halfDaySession)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'halfDaySession must be either FIRST_HALF or SECOND_HALF',
        HttpStatus.BAD_REQUEST,
      );
    }

    const employee = await this.getEmployeeForUser(userId);

    // 1. Employment status guard
    if (
      employee.employmentStatus === EmploymentStatus.TERMINATED ||
      employee.employmentStatus === EmploymentStatus.RESIGNED ||
      employee.employmentStatus === EmploymentStatus.PENDING_APPROVAL
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Employees with status '${employee.employmentStatus}' cannot apply for leave`,
        HttpStatus.FORBIDDEN,
      );
    }

    // 2. Branch timezone + tenure date bounds (dateOfJoining & lastWorkingDate/terminationDate)
    const branchTimezone = await this.resolveEmployeeBranchTimezone(
      employee.branchId,
    );
    const joiningDateStr = AttendanceCalculationUtil.getAttendanceDateString(
      employee.dateOfJoining,
      branchTimezone,
    );
    if (dto.startDate < joiningDateStr) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot apply for leave prior to date of joining (${joiningDateStr})`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const effectiveEndDateStr = this.resolveEffectiveExitDateStr(
      employee,
      branchTimezone,
    );
    if (effectiveEndDateStr && dto.endDate > effectiveEndDateStr) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot apply for leave beyond separation or last working date (${effectiveEndDateStr})`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // 3. Leave type eligibility
    const leaveType = await this.getLeaveTypeById(
      new Types.ObjectId(dto.leaveTypeId),
    );
    if (!leaveType.isActive) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Leave type '${leaveType.name}' is currently inactive`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // Notice period restriction
    if (
      employee.employmentStatus === EmploymentStatus.NOTICE_PERIOD &&
      !leaveType.allowDuringNoticePeriod
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `'${leaveType.name}' cannot be taken during notice period per company policy`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // Employment status eligibility on leave type
    if (
      employee.employmentStatus !== EmploymentStatus.NOTICE_PERIOD &&
      leaveType.applicableEmploymentStatuses &&
      !leaveType.applicableEmploymentStatuses.includes(
        employee.employmentStatus,
      )
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Employees on '${employee.employmentStatus}' are not eligible for '${leaveType.name}'`,
        HttpStatus.FORBIDDEN,
      );
    }

    // Attachment requirement guard
    if (
      leaveType.requiresAttachment &&
      (!dto.attachmentUrl || !dto.attachmentUrl.trim())
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Supporting attachment is required for '${leaveType.name}'`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // 4. Resolve applicable mandatory holidays for employee's branch (OPTIONAL holidays are excluded)
    const applicableHolidays = await this.holidayRepo.findApplicableHolidays(
      dto.startDate,
      dto.endDate,
      employee.branchId,
    );
    const holidayDates = new Set(
      applicableHolidays
        .filter(
          (h) => h.isActive && !h.deletedAt && isMandatoryHolidayType(h.type),
        )
        .map((h) => h.date),
    );

    // Resolve dynamic weekly-off dates from the centralized organizational policy
    const weeklyOffDates = this.weeklyOffService
      ? await this.weeklyOffService.getWeeklyOffDatesForRange(
          dto.startDate,
          dto.endDate,
          employee.branchId,
        )
      : undefined;

    // 5. Centralized Leave Duration & Year Breakdown Calculation
    const calcResult = LeaveCalculationUtil.calculateLeaveDuration(
      dto.startDate,
      dto.endDate,
      dto.isHalfDay || false,
      {
        deductWeekends: leaveType.deductWeekends,
        deductHolidays: leaveType.deductHolidays,
        allowHalfDay: leaveType.allowHalfDay,
        maxConsecutiveDays: leaveType.maxConsecutiveDays,
      },
      holidayDates,
      weeklyOffDates ?? [0],
    );

    // 6. Atomic Transaction & Concurrency Mutex (Part 4)
    const session = await this.connection.startSession();
    try {
      let createdRequest!: LeaveRequestLean;
      await session.withTransaction(async (s: ClientSession) => {
        // Mutex: Exclusively lock the employee aggregate root to serialize concurrent submissions
        await this.employeeRepo.updateById(
          employee._id,
          { updatedAt: new Date() },
          s,
        );

        // Transactional Overlap Guard: Evaluated within transaction session to eliminate race conditions
        const overlapping = await this.leaveRequestRepo.findOverlappingRequests(
          employee._id,
          dto.startDate,
          dto.endDate,
          undefined,
          s,
        );
        if (overlapping.length > 0) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            `You already have a pending or approved leave request overlapping dates ${dto.startDate} to ${dto.endDate}`,
            HttpStatus.CONFLICT,
          );
        }

        await this.assertNoLockedPayrollPeriod(
          dto.startDate,
          dto.endDate,
          'apply for leave',
          s,
        );

        // Generate LeaveRequest ObjectId upfront so all ledger reservations reference it
        const requestId = new Types.ObjectId();

        let balanceYearSplits = calcResult.yearBreakdown;
        if (leaveType.code === 'COMP_OFF') {
          const todayStr = AttendanceCalculationUtil.getAttendanceDateString(
            new Date(),
            branchTimezone,
          );
          const eligibilityDate =
            dto.startDate > todayStr ? dto.startDate : todayStr;
          const availableCompOffs =
            await this.compOffRepo.findAvailableCompOffs(
              employee._id,
              eligibilityDate,
              s,
            );
          const activeCompOffUnits = availableCompOffs.reduce(
            (sum, co) => sum + toHalfDayUnits(resolveCompOffRemainingDays(co)),
            0,
          );
          const compOffBalances =
            typeof this.leaveBalanceRepo.findByEmployeeAndLeaveTypeAllYears ===
            'function'
              ? await this.leaveBalanceRepo.findByEmployeeAndLeaveTypeAllYears(
                  employee._id,
                  leaveType._id,
                  s,
                )
              : [];
          const existingPendingUnits = compOffBalances.reduce(
            (sum, b) => sum + toHalfDayUnits(Math.max(0, b.pendingDays ?? 0)),
            0,
          );
          const requestedUnits = toHalfDayUnits(calcResult.totalDays);

          if (activeCompOffUnits - existingPendingUnits < requestedUnits) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              `Insufficient non-expired compensatory off balance. Available unreserved credits: ${fromHalfDayUnits(Math.max(0, activeCompOffUnits - existingPendingUnits))} day(s), Requested: ${calcResult.totalDays} day(s).`,
              HttpStatus.BAD_REQUEST,
            );
          }

          const availableYearBalances = compOffBalances
            .filter((b) => toHalfDayUnits(b.availableBalance ?? 0) > 0)
            .sort((a, b) => a.year - b.year);

          if (availableYearBalances.length > 0) {
            const availableUnitsByYear = new Map<number, number>();
            for (const bal of availableYearBalances) {
              availableUnitsByYear.set(
                bal.year,
                (availableUnitsByYear.get(bal.year) ?? 0) +
                  toHalfDayUnits(bal.availableBalance ?? 0),
              );
            }

            let remainingUnitsToAllocate = requestedUnits;
            const allocatedUnitsByYear = new Map<number, number>();

            // Allocate reservation splits in exact FIFO CompOffRecord order so
            // un-swept prior-year expired LeaveBalance rows cannot steal capacity
            // from valid newer credits or desync applyLeave vs approveLeave splits.
            for (const co of availableCompOffs) {
              if (remainingUnitsToAllocate <= 0) break;
              const lotYear = Number(co.attendanceDate.slice(0, 4));
              const lotUnits = toHalfDayUnits(resolveCompOffRemainingDays(co));
              const yearCapUnits = availableUnitsByYear.get(lotYear) ?? 0;
              const takeUnits = Math.min(
                remainingUnitsToAllocate,
                lotUnits,
                yearCapUnits,
              );
              if (takeUnits <= 0) continue;

              allocatedUnitsByYear.set(
                lotYear,
                (allocatedUnitsByYear.get(lotYear) ?? 0) + takeUnits,
              );
              availableUnitsByYear.set(lotYear, yearCapUnits - takeUnits);
              remainingUnitsToAllocate -= takeUnits;
            }

            if (remainingUnitsToAllocate > 0) {
              throw new AppError(
                ErrorCode.VALIDATION_ERROR,
                `Insufficient leave balance across compensatory off ledger years. Requested: ${calcResult.totalDays} days`,
                HttpStatus.BAD_REQUEST,
              );
            }

            balanceYearSplits = Array.from(allocatedUnitsByYear.entries()).map(
              ([year, units]) => ({
                year,
                days: fromHalfDayUnits(units),
              }),
            );
          }
        }

        // Reserve balance for each balance year atomically
        for (const split of balanceYearSplits) {
          let reserved = await this.leaveBalanceRepo.reserveBalance(
            employee._id,
            leaveType._id,
            split.year,
            split.days,
            leaveType.allowNegativeBalance,
            userId,
            s,
          );

          if (!reserved && leaveType.allowNegativeBalance) {
            const existingYearBalance =
              await this.leaveBalanceRepo.findByEmployeeTypeYear(
                employee._id,
                leaveType._id,
                split.year,
                s,
              );
            if (!existingYearBalance) {
              await this.leaveBalanceRepo.upsertAllocation(
                employee._id,
                leaveType._id,
                split.year,
                0,
                0,
                userId,
                s,
              );
              reserved = await this.leaveBalanceRepo.reserveBalance(
                employee._id,
                leaveType._id,
                split.year,
                split.days,
                true,
                userId,
                s,
              );
            }
          }

          if (!reserved) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              `Insufficient leave balance for year ${split.year}. Requested: ${split.days} days`,
              HttpStatus.BAD_REQUEST,
            );
          }

          // Double-entry ledger audit
          await this.leaveTransactionRepo.create(
            {
              employeeId: employee._id,
              leaveTypeId: leaveType._id,
              year: split.year,
              transactionType: LeaveTransactionType.RESERVATION,
              days: -split.days,
              previousAvailable: reserved.availableBalance + split.days,
              newAvailable: reserved.availableBalance,
              referenceId: requestId,
              referenceType: 'LeaveRequest',
              remarks: `Leave application reservation for ${dto.startDate} to ${dto.endDate}`,
              actorId: userId,
            },
            s,
          );
        }

        // Create LeaveRequest
        createdRequest = await this.leaveRequestRepo.create(
          {
            _id: requestId,
            employeeId: employee._id,
            leaveTypeId: leaveType._id,
            leaveTypeSnapshot: {
              name: leaveType.name,
              code: leaveType.code,
              isPaid: leaveType.isPaid,
              allowHalfDay: leaveType.allowHalfDay,
              deductWeekends: leaveType.deductWeekends,
              deductHolidays: leaveType.deductHolidays,
            },
            startDate: dto.startDate,
            endDate: dto.endDate,
            totalDays: calcResult.totalDays,
            isHalfDay: Boolean(dto.isHalfDay),
            halfDaySession: dto.isHalfDay ? dto.halfDaySession! : null,
            yearBreakdown: calcResult.yearBreakdown,
            ...(leaveType.code === 'COMP_OFF'
              ? { balanceYearBreakdown: balanceYearSplits }
              : {}),
            excludedDates: Array.from(
              new Set([
                ...calcResult.excludedWeekendDates,
                ...calcResult.excludedHolidayDates,
              ]),
            ),
            reason: dto.reason,
            attachmentUrl: dto.attachmentUrl,
            reportingManagerId: employee.reportingManagerId,
            status: LeaveRequestStatus.PENDING,
            approvalTimeline: [],
            appliedAt: new Date(),
            createdBy: userId,
          },
          s,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId: userId,
            action: AuditAction.LEAVE_REQUEST_CREATED,
            targetId: createdRequest._id,
            targetModel: AuditTargetModel.LEAVE_REQUEST,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
            details: {
              totalDays: calcResult.totalDays,
              startDate: dto.startDate,
              endDate: dto.endDate,
              yearBreakdown: calcResult.yearBreakdown,
            },
          },
          s,
        );
      });

      if (this.crmNotificationsService) {
        const approvers =
          await this.crmNotificationsService.resolveManagerAndApproverUserIds({
            reportingManagerEmployeeId: employee.reportingManagerId,
            fallbackPermissionKeys: [PermissionKeys.LEAVE_REQUESTS_APPROVE],
          });
        await this.crmNotificationsService.notifyManyUsersSafe(approvers, {
          actorUserId: userId,
          category: NotificationCategory.LEAVE_REQUEST,
          title: `Leave Request (${dto.startDate} to ${dto.endDate})`,
          message: `New leave request (${calcResult.totalDays} day(s)) awaiting review.`,
          entityType: 'LeaveRequest',
          entityId: createdRequest._id,
          idempotencyKey: `leave:req:${createdRequest._id.toString()}`,
        });
      }

      return createdRequest;
    } finally {
      await session.endSession();
    }
  }

  async getMyRequests(
    userId: Types.ObjectId,
    query: ListLeaveRequestsQueryDto,
  ): Promise<PaginatedResult<LeaveRequestLean>> {
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'startDate must not be later than endDate',
        HttpStatus.BAD_REQUEST,
      );
    }

    const employee = await this.getEmployeeForUser(userId);
    const filter: Record<string, unknown> = { employeeId: employee._id };

    if (query.status) filter.status = query.status;
    if (query.leaveTypeId)
      filter.leaveTypeId = new Types.ObjectId(query.leaveTypeId);
    if (query.year) {
      filter['yearBreakdown.year'] = query.year;
    }
    if (query.startDate) {
      filter.endDate = { $gte: query.startDate };
    }
    if (query.endDate) {
      filter.startDate = { $lte: query.endDate };
    }

    const result = await this.leaveRequestRepo.findList(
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

  async listRequests(
    actorId: Types.ObjectId,
    query: ListLeaveRequestsQueryDto,
  ): Promise<PaginatedResult<LeaveRequestLean>> {
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'startDate must not be later than endDate',
        HttpStatus.BAD_REQUEST,
      );
    }

    const page = query.page || 1;
    const limit = query.limit || 20;
    const currentEmployee = await this.employeeRepo.findByUserId(actorId);
    const hasOrgViewPermission =
      (await this.authorizationService.hasPermission(
        actorId,
        PermissionKeys.LEAVE_REQUESTS_VIEW,
      )) ||
      (await this.authorizationService.hasPermission(
        actorId,
        PermissionKeys.LEAVES_VIEW,
      ));

    const filter: Record<string, unknown> = {};

    if (query.scope === 'team') {
      const hasTeamViewPermission =
        await this.authorizationService.hasPermission(
          actorId,
          PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
        );
      if (!hasTeamViewPermission) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permissions to view team leave requests',
          HttpStatus.FORBIDDEN,
        );
      }

      if (
        !currentEmployee ||
        currentEmployee.deletedAt ||
        !ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus)
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Active employee profile required to view team leave requests',
          HttpStatus.FORBIDDEN,
        );
      }

      const directReports = await this.getActiveDirectReports(
        currentEmployee._id,
      );
      const directReportIds = directReports.map((emp) => emp._id);

      if (query.employeeId) {
        const isAllowedReport = directReportIds.some(
          (id) => id.toString() === query.employeeId,
        );
        if (!isAllowedReport) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permissions to view leave requests for this employee',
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
    } else if (query.scope === 'org') {
      if (!hasOrgViewPermission) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permissions to view organization leave requests',
          HttpStatus.FORBIDDEN,
        );
      }
      if (query.employeeId) {
        filter.employeeId = new Types.ObjectId(query.employeeId);
      }
    } else if (query.employeeId) {
      const targetEmpId = new Types.ObjectId(query.employeeId);
      const isSelf = currentEmployee?._id.toString() === targetEmpId.toString();

      const targetEmployee = await this.employeeRepo.findById(targetEmpId);
      const isActiveManager = Boolean(
        currentEmployee &&
        !currentEmployee.deletedAt &&
        ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus),
      );
      const isTargetActive = Boolean(
        targetEmployee &&
        !targetEmployee.deletedAt &&
        ActiveEmploymentStatuses.includes(targetEmployee.employmentStatus),
      );
      const isReportingManager =
        isActiveManager &&
        isTargetActive &&
        targetEmployee?.reportingManagerId &&
        targetEmployee.reportingManagerId.toString() ===
          currentEmployee?._id.toString();

      if (!isSelf && !isReportingManager && !hasOrgViewPermission) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permissions to view leave requests for this employee',
          HttpStatus.FORBIDDEN,
        );
      }

      filter.employeeId = targetEmpId;
    } else {
      if (hasOrgViewPermission) {
        // HR with organization-wide view permission can view all requests
      } else if (currentEmployee) {
        // Team manager (or scoped caller) can only see active direct reports + self;
        // inactive managers only retain visibility of their own historical requests.
        const isActiveManager =
          !currentEmployee.deletedAt &&
          ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus);
        const directReports = isActiveManager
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
          'Insufficient permissions to view leave requests',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    if (query.status) filter.status = query.status;
    if (query.leaveTypeId)
      filter.leaveTypeId = new Types.ObjectId(query.leaveTypeId);
    if (query.year) {
      filter['yearBreakdown.year'] = query.year;
    }
    if (query.startDate) {
      filter.endDate = { $gte: query.startDate };
    }
    if (query.endDate) {
      filter.startDate = { $lte: query.endDate };
    }

    const result = await this.leaveRequestRepo.findList(filter, page, limit, {
      createdAt: -1,
    });

    return {
      ...result,
      data: await attachEmployeeSummaries(result.data, this.employeeRepo),
    };
  }

  async getRequestById(
    actorId: Types.ObjectId,
    requestId: Types.ObjectId,
  ): Promise<LeaveRequestLean> {
    const request = await this.leaveRequestRepo.findById(requestId);
    if (!request) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Leave request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const targetEmployee = await this.employeeRepo.findById(request.employeeId);

    const hasOrgViewPermission =
      (await this.authorizationService.hasPermission(
        actorId,
        PermissionKeys.LEAVE_REQUESTS_VIEW,
      )) ||
      (await this.authorizationService.hasPermission(
        actorId,
        PermissionKeys.LEAVES_VIEW,
      ));

    let isAuthorized = hasOrgViewPermission;

    if (!isAuthorized) {
      const currentEmployee = await this.employeeRepo.findByUserId(actorId);
      if (currentEmployee) {
        const isSelf =
          currentEmployee._id.toString() === request.employeeId.toString();
        const isActiveManager =
          !currentEmployee.deletedAt &&
          ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus);
        const hasTeamViewPermission = isActiveManager
          ? (await this.authorizationService.hasPermission(
              actorId,
              PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
            )) ||
            (request.status === LeaveRequestStatus.PENDING &&
              (await this.authorizationService.hasPermission(
                actorId,
                PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
              )))
          : false;
        const isTargetActive = Boolean(
          targetEmployee &&
          !targetEmployee.deletedAt &&
          ActiveEmploymentStatuses.includes(targetEmployee.employmentStatus),
        );
        const isReportingManager = Boolean(
          isActiveManager &&
          hasTeamViewPermission &&
          isTargetActive &&
          targetEmployee?.reportingManagerId &&
          targetEmployee.reportingManagerId.toString() ===
            currentEmployee._id.toString(),
        );
        isAuthorized = isSelf || isReportingManager;
      }
    }

    if (!isAuthorized) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permission to view this leave request',
        HttpStatus.FORBIDDEN,
      );
    }

    return request;
  }

  async getPendingApprovals(
    userId: Types.ObjectId,
    query: ListPendingApprovalsQueryDto,
  ): Promise<PaginatedResult<LeaveRequestLean>> {
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'startDate must not be later than endDate',
        HttpStatus.BAD_REQUEST,
      );
    }

    const currentEmployee = await this.getEmployeeForUser(userId);
    if (
      currentEmployee.deletedAt ||
      (currentEmployee.employmentStatus !== undefined &&
        !ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus))
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Active linked employee profile required to view pending leave approvals',
        HttpStatus.FORBIDDEN,
      );
    }
    const page = query.page || 1;
    const limit = query.limit || 20;

    const directReports = await this.getActiveDirectReports(
      currentEmployee._id,
    );
    const directReportIds = directReports.map((emp) => emp._id);
    if (directReportIds.length === 0) {
      return {
        data: [],
        meta: buildPaginationMeta(0, page, limit),
      };
    }

    const filter: Record<string, unknown> = {};

    if (query.employeeId) {
      const targetEmpId = query.employeeId;
      const isDirectReport = directReportIds.some(
        (id) => id.toString() === targetEmpId,
      );
      if (!isDirectReport) {
        return {
          data: [],
          meta: buildPaginationMeta(0, page, limit),
        };
      }
      filter.employeeId = new Types.ObjectId(targetEmpId);
    }
    if (query.leaveTypeId) {
      filter.leaveTypeId = new Types.ObjectId(query.leaveTypeId);
    }
    if (query.year) {
      filter['yearBreakdown.year'] = query.year;
    }
    if (query.startDate) {
      filter.endDate = { $gte: query.startDate };
    }
    if (query.endDate) {
      filter.startDate = { $lte: query.endDate };
    }

    const result = await this.leaveRequestRepo.findPendingApprovalsByManager(
      currentEmployee._id,
      page,
      limit,
      filter,
      directReportIds,
    );

    return {
      ...result,
      data: await attachEmployeeSummaries(result.data, this.employeeRepo),
    };
  }

  /**
   * Authorizes pending leave approval/rejection without allowing team-scoped
   * reporting managers to bypass direct-report isolation.
   * Org-wide override requires legacy admin/edit override permissions OR the
   * granular decision permission paired with an explicit org-wide leave HR scope permission.
   */
  private async resolveLeaveDecisionAuthorization(params: {
    actorId: Types.ObjectId;
    currentEmployee: EmployeeLean | null;
    targetEmployee: EmployeeLean;
    actionPermission: string;
  }): Promise<{ isAuthorized: boolean; isReportingManager: boolean }> {
    const { actorId, currentEmployee, targetEmployee, actionPermission } =
      params;

    const isActorActive =
      !currentEmployee ||
      (!currentEmployee.deletedAt &&
        ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus));
    if (!isActorActive) {
      return { isAuthorized: false, isReportingManager: false };
    }

    const isTargetOperational = ActiveEmploymentStatuses.includes(
      targetEmployee.employmentStatus,
    );

    const isReportingManager = Boolean(
      currentEmployee &&
      isTargetOperational &&
      targetEmployee.reportingManagerId &&
      targetEmployee.reportingManagerId.toString() ===
        currentEmployee._id.toString(),
    );

    const hasLegacyOrgOverride =
      (await this.authorizationService.hasPermission(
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
      ));

    if (hasLegacyOrgOverride) {
      return { isAuthorized: true, isReportingManager };
    }

    let hasGranularHrOverride = false;
    const hasGranularAction = await this.authorizationService.hasPermission(
      actorId,
      actionPermission,
    );
    if (hasGranularAction) {
      const orgLeaveHrScopePerms = [
        PermissionKeys.LEAVE_REQUESTS_VIEW,
        PermissionKeys.LEAVES_VIEW,
        PermissionKeys.LEAVE_BALANCES_ALLOCATE,
        PermissionKeys.LEAVE_BALANCES_ADJUST,
        PermissionKeys.LEAVE_BALANCES_CARRY_FORWARD,
        PermissionKeys.LEAVE_CALENDAR_VIEW_ORGANIZATION,
      ];
      for (const perm of orgLeaveHrScopePerms) {
        if (await this.authorizationService.hasPermission(actorId, perm)) {
          hasGranularHrOverride = true;
          break;
        }
      }
    }

    return {
      isAuthorized: isReportingManager || hasGranularHrOverride,
      isReportingManager,
    };
  }

  async approveLeave(
    actorId: Types.ObjectId,
    requestId: Types.ObjectId,
    dto: ApproveLeaveDto,
    metadata?: ClientMetadata,
  ): Promise<LeaveRequestLean> {
    const request = await this.leaveRequestRepo.findById(requestId);
    if (!request) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Leave request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const currentEmployee = await this.employeeRepo.findByUserId(actorId);

    // Guard: Self-approval prohibition
    if (
      currentEmployee &&
      request.employeeId.toString() === currentEmployee._id.toString()
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Employees cannot approve their own leave requests',
        HttpStatus.FORBIDDEN,
      );
    }

    const targetEmployee = await this.employeeRepo.findById(request.employeeId);
    if (!targetEmployee || targetEmployee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee profile not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const { isAuthorized, isReportingManager } =
      await this.resolveLeaveDecisionAuthorization({
        actorId,
        currentEmployee,
        targetEmployee,
        actionPermission: PermissionKeys.LEAVE_REQUESTS_APPROVE,
      });

    if (!isAuthorized) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only the assigned reporting manager or authorized HR can approve leave requests',
        HttpStatus.FORBIDDEN,
      );
    }

    const targetBranchTimezone = await this.resolveEmployeeBranchTimezone(
      targetEmployee.branchId,
    );

    const session = await this.connection.startSession();
    try {
      let updatedRequest!: LeaveRequestLean;
      await session.withTransaction(async (s: ClientSession) => {
        await this.assertNoLockedPayrollPeriod(
          request.startDate,
          request.endDate,
          'approve leave',
          s,
        );

        // Atomic status transition guard (must be PENDING)
        const updated = await this.leaveRequestRepo.updateStatus(
          requestId,
          LeaveRequestStatus.PENDING,
          LeaveRequestStatus.APPROVED,
          {
            approverId: actorId,
            fromStatus: LeaveRequestStatus.PENDING,
            toStatus: LeaveRequestStatus.APPROVED,
            remarks: dto.remarks,
            timestamp: new Date(),
            isOverride: !isReportingManager,
          },
          {},
          s,
        );

        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Cannot approve leave request: request is not in PENDING status',
            HttpStatus.CONFLICT,
          );
        }
        updatedRequest = updated;

        // Debit reserved days into usedDays across each balance year
        const yearSplits = this.resolveBalanceYearSplits(request);

        for (const split of yearSplits) {
          const debited = await this.leaveBalanceRepo.debitApprovedBalance(
            request.employeeId,
            request.leaveTypeId,
            split.year,
            split.days,
            actorId,
            s,
          );

          if (!debited) {
            throw new AppError(
              ErrorCode.INTERNAL_SERVER_ERROR,
              `Failed to debit approved leave balance for year ${split.year}`,
              HttpStatus.INTERNAL_SERVER_ERROR,
            );
          }

          await this.leaveTransactionRepo.create(
            {
              employeeId: request.employeeId,
              leaveTypeId: request.leaveTypeId,
              year: split.year,
              transactionType: LeaveTransactionType.APPROVAL_DEBIT,
              days: -split.days,
              previousAvailable: debited.availableBalance,
              newAvailable: debited.availableBalance,
              referenceId: request._id,
              referenceType: 'LeaveRequest',
              remarks: `Leave approved by ${isReportingManager ? 'Reporting Manager' : 'HR'}`,
              actorId,
            },
            s,
          );
        }

        // Part 12: Comp-Off Remaining-Days FIFO Redemption Tracking
        if (request.leaveTypeSnapshot?.code === 'COMP_OFF') {
          const todayStr = AttendanceCalculationUtil.getAttendanceDateString(
            new Date(),
            targetBranchTimezone,
          );
          const availableCompOffs =
            await this.compOffRepo.findAvailableCompOffs(
              request.employeeId,
              todayStr,
              s,
            );

          let remainingUnitsToRedeem = toHalfDayUnits(request.totalDays);

          for (const co of availableCompOffs) {
            if (remainingUnitsToRedeem <= 0) break;

            const coRemainingUnits = toHalfDayUnits(
              resolveCompOffRemainingDays(co),
            );
            if (coRemainingUnits <= 0) continue;

            const takeUnits = Math.min(
              remainingUnitsToRedeem,
              coRemainingUnits,
            );
            const currentRedeemedUnits = toHalfDayUnits(co.redeemedDays ?? 0);

            const redeemedDoc =
              takeUnits === coRemainingUnits && currentRedeemedUnits === 0
                ? await this.compOffRepo.redeemCompOff(co._id, request._id, s)
                : typeof this.compOffRepo.redeemCompOffDays === 'function'
                  ? await this.compOffRepo.redeemCompOffDays(
                      co._id,
                      request._id,
                      fromHalfDayUnits(takeUnits),
                      s,
                    )
                  : await this.compOffRepo.redeemCompOff(
                      co._id,
                      request._id,
                      s,
                    );

            if (!redeemedDoc) {
              throw new AppError(
                ErrorCode.CONCURRENT_MODIFICATION,
                'Compensatory off credit was modified concurrently or is insufficient. Please retry.',
                HttpStatus.CONFLICT,
              );
            }

            remainingUnitsToRedeem -= takeUnits;
          }

          if (remainingUnitsToRedeem > 0) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              'Insufficient non-expired compensatory off credits remaining to cover this leave request.',
              HttpStatus.BAD_REQUEST,
            );
          }
        }

        // Attendance Module Integration: Sync approved leave days to attendance collection
        const shift = await this.shiftService.resolveShift(
          targetEmployee.shiftId,
          null,
          { employeeId: targetEmployee._id },
        );

        const dateList = LeaveCalculationUtil.enumerateDateStrings(
          request.startDate,
          request.endDate,
        );

        for (const dStr of dateList) {
          // Honor saved excludedDates snapshot (including [] when leave spanned working days only);
          // only recompute dynamically for legacy requests where excludedDates is absent/null.
          if (Array.isArray(request.excludedDates)) {
            if (request.excludedDates.includes(dStr)) {
              continue;
            }
          } else {
            const isWeeklyOff = this.weeklyOffService
              ? await this.weeklyOffService.isWeeklyOff(
                  dStr,
                  targetEmployee.branchId,
                )
              : false;

            if (isWeeklyOff && !request.leaveTypeSnapshot.deductWeekends) {
              continue;
            }

            const applicableHolidays =
              await this.holidayRepo.findApplicableHolidays(
                dStr,
                dStr,
                targetEmployee.branchId,
              );
            const hasMandatoryHoliday = applicableHolidays.some(
              (h) =>
                h.isActive && !h.deletedAt && isMandatoryHolidayType(h.type),
            );

            if (
              hasMandatoryHoliday &&
              !request.leaveTypeSnapshot.deductHolidays
            ) {
              continue;
            }
          }

          const attStatus = request.isHalfDay
            ? AttendanceStatus.HALF_DAY
            : AttendanceStatus.ON_LEAVE;

          await this.attendanceRepo.syncLeaveAttendance(
            targetEmployee._id,
            dStr,
            attStatus,
            shift._id,
            AttendanceMapper.toShiftSnapshot(shift),
            request._id,
            s,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.LEAVE_REQUEST_APPROVED,
            targetId: request._id,
            targetModel: AuditTargetModel.LEAVE_REQUEST,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
            details: {
              approvedBy: actorId,
              isOverride: !isReportingManager,
              remarks: dto.remarks,
            },
          },
          s,
        );
      });

      await this.crmNotificationsService?.notifyUserSafe({
        recipientUserId: targetEmployee.userId,
        actorUserId: actorId,
        category: NotificationCategory.LEAVE_REQUEST,
        title: `Leave Approved (${request.startDate} to ${request.endDate})`,
        message: `Your leave request (${request.startDate} to ${request.endDate}) has been approved.`,
        entityType: 'LeaveRequest',
        entityId: updatedRequest._id,
        idempotencyKey: `leave:app:${updatedRequest._id.toString()}`,
      });

      return updatedRequest;
    } finally {
      await session.endSession();
    }
  }

  async rejectLeave(
    actorId: Types.ObjectId,
    requestId: Types.ObjectId,
    dto: RejectLeaveDto,
    metadata?: ClientMetadata,
  ): Promise<LeaveRequestLean> {
    const request = await this.leaveRequestRepo.findById(requestId);
    if (!request) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Leave request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const currentEmployee = await this.employeeRepo.findByUserId(actorId);

    // Guard: Self-rejection prohibition
    if (
      currentEmployee &&
      request.employeeId.toString() === currentEmployee._id.toString()
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Employees cannot reject their own leave requests',
        HttpStatus.FORBIDDEN,
      );
    }

    const targetEmployee = await this.employeeRepo.findById(request.employeeId);
    if (!targetEmployee || targetEmployee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee profile not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const { isAuthorized, isReportingManager } =
      await this.resolveLeaveDecisionAuthorization({
        actorId,
        currentEmployee,
        targetEmployee,
        actionPermission: PermissionKeys.LEAVE_REQUESTS_REJECT,
      });

    if (!isAuthorized) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only the assigned reporting manager or authorized HR can reject leave requests',
        HttpStatus.FORBIDDEN,
      );
    }

    const session = await this.connection.startSession();
    try {
      let updatedRequest!: LeaveRequestLean;
      await session.withTransaction(async (s: ClientSession) => {
        await this.assertNoLockedPayrollPeriod(
          request.startDate,
          request.endDate,
          'reject leave',
          s,
        );

        const updated = await this.leaveRequestRepo.updateStatus(
          requestId,
          LeaveRequestStatus.PENDING,
          LeaveRequestStatus.REJECTED,
          {
            approverId: actorId,
            fromStatus: LeaveRequestStatus.PENDING,
            toStatus: LeaveRequestStatus.REJECTED,
            remarks: dto.reason,
            timestamp: new Date(),
            isOverride: !isReportingManager,
          },
          { rejectionReason: dto.reason },
          s,
        );

        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Cannot reject leave request: request is not in PENDING status',
            HttpStatus.CONFLICT,
          );
        }
        updatedRequest = updated;

        // Release reservations back to available balance (forfeiting expired COMP_OFF credits)
        const branchTimezone = await this.resolveEmployeeBranchTimezone(
          targetEmployee.branchId,
        );
        const yearSplits = this.resolveBalanceYearSplits(request);
        await this.releasePendingSplitsWithCompOffExpiryCheck(
          request,
          yearSplits,
          actorId,
          `Reservation released due to rejection: ${dto.reason}`,
          s,
          branchTimezone,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.LEAVE_REQUEST_REJECTED,
            targetId: request._id,
            targetModel: AuditTargetModel.LEAVE_REQUEST,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
            details: { reason: dto.reason },
          },
          s,
        );
      });

      await this.crmNotificationsService?.notifyUserSafe({
        recipientUserId: targetEmployee.userId,
        actorUserId: actorId,
        category: NotificationCategory.LEAVE_REQUEST,
        title: `Leave Rejected (${request.startDate} to ${request.endDate})`,
        message: `Your leave request (${request.startDate} to ${request.endDate}) was rejected.`,
        entityType: 'LeaveRequest',
        entityId: updatedRequest._id,
        idempotencyKey: `leave:rej:${updatedRequest._id.toString()}`,
      });

      return updatedRequest;
    } finally {
      await session.endSession();
    }
  }

  async cancelLeave(
    userId: Types.ObjectId,
    requestId: Types.ObjectId,
    dto: CancelLeaveDto,
    metadata?: ClientMetadata,
  ): Promise<LeaveRequestLean> {
    const request = await this.leaveRequestRepo.findById(requestId);
    if (!request) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Leave request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const currentEmployee = await this.employeeRepo.findByUserId(userId);
    const isOwner = Boolean(
      currentEmployee &&
      request.employeeId.toString() === currentEmployee._id.toString(),
    );

    const hasEditPermission =
      (await this.authorizationService.hasPermission(
        userId,
        PermissionKeys.LEAVE_REQUESTS_EDIT,
      )) ||
      (await this.authorizationService.hasPermission(
        userId,
        PermissionKeys.LEAVES_EDIT,
      ));

    if (!isOwner && !hasEditPermission) {
      if (!currentEmployee) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Employee profile not found for authenticated user',
          HttpStatus.NOT_FOUND,
        );
      }
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You can only cancel your own leave requests unless you possess HR edit permissions',
        HttpStatus.FORBIDDEN,
      );
    }

    if (
      !isOwner &&
      hasEditPermission &&
      currentEmployee &&
      (currentEmployee.deletedAt ||
        !ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus))
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Inactive or deleted HR employee accounts cannot cancel leave requests',
        HttpStatus.FORBIDDEN,
      );
    }

    const targetEmployee = isOwner
      ? currentEmployee!
      : await this.employeeRepo.findById(request.employeeId);
    const branchTimezone = await this.resolveEmployeeBranchTimezone(
      targetEmployee?.branchId,
    );
    const todayStr = AttendanceCalculationUtil.getAttendanceDateString(
      new Date(),
      branchTimezone,
    );

    // Case 1: Pending request cancellation
    if (request.status === LeaveRequestStatus.PENDING) {
      const session = await this.connection.startSession();
      try {
        let cancelled!: LeaveRequestLean;
        await session.withTransaction(async (s: ClientSession) => {
          await this.assertNoLockedPayrollPeriod(
            request.startDate,
            request.endDate,
            'cancel leave',
            s,
          );

          const updated = await this.leaveRequestRepo.updateStatus(
            requestId,
            LeaveRequestStatus.PENDING,
            LeaveRequestStatus.CANCELLED,
            {
              approverId: userId,
              fromStatus: LeaveRequestStatus.PENDING,
              toStatus: LeaveRequestStatus.CANCELLED,
              remarks: dto.reason,
              timestamp: new Date(),
              isOverride: !isOwner,
            },
            { cancellationReason: dto.reason },
            s,
          );
          if (!updated) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              'Cannot cancel leave request: request is not in PENDING status',
              HttpStatus.CONFLICT,
            );
          }
          cancelled = updated;

          const pendingYearSplits = this.resolveBalanceYearSplits(request);
          await this.releasePendingSplitsWithCompOffExpiryCheck(
            request,
            pendingYearSplits,
            userId,
            `Reservation released due to cancellation: ${dto.reason}`,
            s,
            branchTimezone,
          );

          await this.auditLogsService.createAuditLog(
            {
              actorId: userId,
              action: AuditAction.LEAVE_REQUEST_CANCELLED,
              targetId: request._id,
              targetModel: AuditTargetModel.LEAVE_REQUEST,
              ipAddress: metadata?.ipAddress ?? null,
              userAgent: metadata?.userAgent ?? null,
              details: {
                reason: dto.reason,
                statusAtCancellation: LeaveRequestStatus.PENDING,
              },
            },
            s,
          );
        });

        if (this.crmNotificationsService) {
          const approvers =
            await this.crmNotificationsService.resolveManagerAndApproverUserIds(
              {
                reportingManagerEmployeeId: request.reportingManagerId,
                fallbackPermissionKeys: [PermissionKeys.LEAVE_REQUESTS_APPROVE],
              },
            );
          const notifyIds = [...approvers];
          if (!isOwner) {
            const empMap =
              await this.crmNotificationsService.resolveEmployeeUserIds([
                request.employeeId,
              ]);
            const empUserId = empMap.get(request.employeeId.toString());
            if (empUserId) notifyIds.push(empUserId);
          }
          await this.crmNotificationsService.notifyManyUsersSafe(notifyIds, {
            actorUserId: userId,
            category: NotificationCategory.LEAVE_REQUEST,
            title: `Leave Request Cancelled (${request.startDate} to ${request.endDate})`,
            message: `Pending leave request (${request.startDate} to ${request.endDate}) was cancelled.`,
            entityType: 'LeaveRequest',
            entityId: cancelled._id,
            idempotencyKey: `leave:cancel:pending:${cancelled._id.toString()}`,
          });
        }

        return cancelled;
      } finally {
        await session.endSession();
      }
    }

    // Case 2: Future Approved request cancellation (startDate > todayStr)
    if (
      request.status === LeaveRequestStatus.APPROVED &&
      request.startDate > todayStr
    ) {
      const session = await this.connection.startSession();
      try {
        let cancelled!: LeaveRequestLean;
        await session.withTransaction(async (s: ClientSession) => {
          await this.assertNoLockedPayrollPeriod(
            request.startDate,
            request.endDate,
            'cancel leave',
            s,
          );

          const updated = await this.leaveRequestRepo.updateStatus(
            requestId,
            LeaveRequestStatus.APPROVED,
            LeaveRequestStatus.CANCELLED,
            {
              approverId: userId,
              fromStatus: LeaveRequestStatus.APPROVED,
              toStatus: LeaveRequestStatus.CANCELLED,
              remarks: dto.reason,
              timestamp: new Date(),
              isOverride: !isOwner,
            },
            { cancellationReason: dto.reason },
            s,
          );
          if (!updated) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              'Cannot cancel leave request: request is not in APPROVED status',
              HttpStatus.CONFLICT,
            );
          }
          cancelled = updated;

          // Restore balance across ledger years (or forfeit expired COMP_OFF lots)
          const approvedYearSplits = this.resolveBalanceYearSplits(request);
          await this.restoreOrForfeitApprovedLeaveBalances({
            request,
            splitsToProcess: approvedYearSplits,
            actorId: userId,
            todayStr,
            isFullCancellation: true,
            totalRefundedDays: request.totalDays,
            creditRemark: `Approved leave cancelled; balance restored: ${dto.reason}`,
            forfeitRemark: `Expired compensatory off credit forfeited upon cancellation: ${dto.reason}`,
            creditErrorCode: ErrorCode.INTERNAL_SERVER_ERROR,
            creditHttpStatus: HttpStatus.INTERNAL_SERVER_ERROR,
            session: s,
          });

          // Clear future attendance records
          await this.attendanceRepo.removeFutureLeaveAttendance(
            request._id,
            todayStr,
            s,
          );

          await this.auditLogsService.createAuditLog(
            {
              actorId: userId,
              action: AuditAction.LEAVE_REQUEST_CANCELLED,
              targetId: request._id,
              targetModel: AuditTargetModel.LEAVE_REQUEST,
              ipAddress: metadata?.ipAddress ?? null,
              userAgent: metadata?.userAgent ?? null,
              details: {
                reason: dto.reason,
                statusAtCancellation: LeaveRequestStatus.APPROVED,
              },
            },
            s,
          );
        });

        if (this.crmNotificationsService) {
          const approvers =
            await this.crmNotificationsService.resolveManagerAndApproverUserIds(
              {
                reportingManagerEmployeeId: request.reportingManagerId,
                fallbackPermissionKeys: [PermissionKeys.LEAVE_REQUESTS_APPROVE],
              },
            );
          const notifyIds = [...approvers];
          if (!isOwner) {
            const empMap =
              await this.crmNotificationsService.resolveEmployeeUserIds([
                request.employeeId,
              ]);
            const empUserId = empMap.get(request.employeeId.toString());
            if (empUserId) notifyIds.push(empUserId);
          }
          await this.crmNotificationsService.notifyManyUsersSafe(notifyIds, {
            actorUserId: userId,
            category: NotificationCategory.LEAVE_REQUEST,
            title: `Approved Leave Cancelled (${request.startDate} to ${request.endDate})`,
            message: `Approved leave (${request.startDate} to ${request.endDate}) was cancelled.`,
            entityType: 'LeaveRequest',
            entityId: cancelled._id,
            idempotencyKey: `leave:cancel:approved:${cancelled._id.toString()}`,
          });
        }

        return cancelled;
      } finally {
        await session.endSession();
      }
    }

    // Case 3: Past / In-progress Approved request cancellation (User Decision #4)
    // Do NOT silently overwrite past attendance to ABSENT. Place in CANCELLATION_REQUESTED
    if (
      request.status === LeaveRequestStatus.APPROVED &&
      request.startDate <= todayStr
    ) {
      const session = await this.connection.startSession();
      try {
        let requested!: LeaveRequestLean;
        await session.withTransaction(async (s: ClientSession) => {
          await this.assertNoLockedPayrollPeriod(
            request.startDate,
            request.endDate,
            'request leave cancellation',
            s,
          );

          const updated = await this.leaveRequestRepo.updateStatus(
            requestId,
            LeaveRequestStatus.APPROVED,
            LeaveRequestStatus.CANCELLATION_REQUESTED,
            {
              approverId: userId,
              fromStatus: LeaveRequestStatus.APPROVED,
              toStatus: LeaveRequestStatus.CANCELLATION_REQUESTED,
              remarks: dto.reason,
              timestamp: new Date(),
              isOverride: !isOwner,
            },
            {
              cancellationReason: dto.reason,
              reconciliationNotes:
                'Awaiting HR attendance reconciliation for past approved leave cancellation.',
            },
            s,
          );
          if (!updated) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              'Cannot request cancellation: request is not in APPROVED status',
              HttpStatus.CONFLICT,
            );
          }
          requested = updated;

          await this.auditLogsService.createAuditLog(
            {
              actorId: userId,
              action: AuditAction.LEAVE_CANCELLATION_REQUESTED,
              targetId: request._id,
              targetModel: AuditTargetModel.LEAVE_REQUEST,
              ipAddress: metadata?.ipAddress ?? null,
              userAgent: metadata?.userAgent ?? null,
              details: {
                reason: dto.reason,
                notes: 'Requires HR authorized reconciliation',
              },
            },
            s,
          );
        });

        if (this.crmNotificationsService) {
          const approvers =
            await this.crmNotificationsService.resolveManagerAndApproverUserIds(
              {
                reportingManagerEmployeeId: request.reportingManagerId,
                alwaysIncludePermissionKeys: [
                  PermissionKeys.LEAVE_BALANCES_ADJUST,
                  PermissionKeys.LEAVE_REQUESTS_APPROVE,
                ],
              },
            );
          await this.crmNotificationsService.notifyManyUsersSafe(approvers, {
            actorUserId: userId,
            category: NotificationCategory.LEAVE_REQUEST,
            title: `Leave Cancellation Reconciliation Required`,
            message: `Leave cancellation requested (${request.startDate} to ${request.endDate}) requires HR reconciliation.`,
            entityType: 'LeaveRequest',
            entityId: requested._id,
            idempotencyKey: `leave:cancel-req:${requested._id.toString()}`,
          });
        }

        return requested;
      } finally {
        await session.endSession();
      }
    }

    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      `Cannot cancel leave request in status '${request.status}'`,
      HttpStatus.BAD_REQUEST,
    );
  }

  // ===========================================================================
  // 5. HR LEAVE CANCELLATION RECONCILIATION WORKFLOW (TIER 3 POLICY)
  // ===========================================================================

  async reconcileLeaveCancellation(
    actorId: Types.ObjectId,
    requestId: Types.ObjectId,
    dto: ReconcileLeaveCancellationDto,
    metadata?: ClientMetadata,
  ): Promise<LeaveRequestLean> {
    const request = await this.leaveRequestRepo.findById(requestId);
    if (!request) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Leave request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    // Guard 1: Must be in CANCELLATION_REQUESTED status
    if (request.status !== LeaveRequestStatus.CANCELLATION_REQUESTED) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot reconcile leave request in status '${request.status}': request must be in 'CANCELLATION_REQUESTED' status`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // Guard 2: Target employee verification
    const targetEmployee = await this.employeeRepo.findById(request.employeeId);
    if (!targetEmployee || targetEmployee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee profile not found',
        HttpStatus.NOT_FOUND,
      );
    }

    // Guard 3: Self-reconciliation prohibition
    const currentEmployee = await this.employeeRepo.findByUserId(actorId);
    if (
      currentEmployee &&
      request.employeeId.toString() === currentEmployee._id.toString()
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Employees cannot reconcile their own leave cancellation requests',
        HttpStatus.FORBIDDEN,
      );
    }

    const isActorActive =
      !currentEmployee ||
      (!currentEmployee.deletedAt &&
        ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus));

    // Guard 4: Authorized HR / Admin permission check
    const hasReconcilePermission =
      isActorActive &&
      ((await this.authorizationService.hasPermission(
        actorId,
        PermissionKeys.LEAVE_REQUESTS_APPROVE,
      )) ||
        (await this.authorizationService.hasPermission(
          actorId,
          PermissionKeys.LEAVE_REQUESTS_EDIT,
        )) ||
        (await this.authorizationService.hasPermission(
          actorId,
          PermissionKeys.LEAVES_EDIT,
        )) ||
        (await this.authorizationService.hasPermission(
          actorId,
          PermissionKeys.LEAVE_BALANCES_ADJUST,
        )));

    if (!hasReconcilePermission) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only authorized HR/admin users can reconcile leave cancellations',
        HttpStatus.FORBIDDEN,
      );
    }

    const branchTimezone = await this.resolveEmployeeBranchTimezone(
      targetEmployee.branchId,
    );
    const todayStr = AttendanceCalculationUtil.getAttendanceDateString(
      new Date(),
      branchTimezone,
    );
    const startUtc = new Date(`${request.startDate}T00:00:00.000Z`).getTime();
    const todayUtc = new Date(`${todayStr}T00:00:00.000Z`).getTime();
    const elapsedDays = Math.floor(
      (todayUtc - startUtc) / (1000 * 60 * 60 * 24),
    );

    // Guard 5: Server-side payroll immutability check (never rely solely on client flag)
    await this.assertNoLockedPayrollPeriod(
      request.startDate,
      request.endDate,
      'reconcile leave cancellation',
    );

    if (dto.isPayrollProcessed === true) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot reconcile leave cancellation: payroll has already been processed for this leave period. Since the Payroll module is not available to automate retro-pay adjustments, historical leave reconciliation is locked to prevent payroll discrepancies.`,
        HttpStatus.CONFLICT,
      );
    }

    if (elapsedDays > LEAVES_CONSTANTS.PAYROLL_LOCKOUT_MAX_PAST_DAYS) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot reconcile leave cancellation: leave start date (${request.startDate}) is ${elapsedDays} days in the past, exceeding the server-side payroll safety window of ${LEAVES_CONSTANTS.PAYROLL_LOCKOUT_MAX_PAST_DAYS} days. Since the Payroll module is not available to automate retro-pay adjustments, historical leave reconciliation is locked to prevent payroll discrepancies.`,
        HttpStatus.CONFLICT,
      );
    }

    // ─────────────────────────────────────────────────────────────────────────
    // ACTION: REJECT CANCELLATION (Reverts status to APPROVED, retains deduction)
    // ─────────────────────────────────────────────────────────────────────────
    if (dto.action === ReconcileCancellationAction.REJECT) {
      const session = await this.connection.startSession();
      try {
        let rejected!: LeaveRequestLean;
        await session.withTransaction(async (s: ClientSession) => {
          const updated = await this.leaveRequestRepo.updateStatus(
            requestId,
            LeaveRequestStatus.CANCELLATION_REQUESTED,
            LeaveRequestStatus.APPROVED,
            {
              approverId: actorId,
              fromStatus: LeaveRequestStatus.CANCELLATION_REQUESTED,
              toStatus: LeaveRequestStatus.APPROVED,
              remarks: dto.remarks,
              timestamp: new Date(),
              isOverride: true,
            },
            {
              cancellationReviewedBy: actorId,
              cancellationReviewedAt: new Date(),
              reconciliationNotes: `Cancellation rejected by HR: ${dto.remarks}. Attendance verification: ${dto.actualAttendanceDetails}. Original leave deduction maintained.`,
            },
            s,
          );

          if (!updated) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              'Cannot reconcile leave request: request is not in CANCELLATION_REQUESTED status',
              HttpStatus.CONFLICT,
            );
          }
          rejected = updated;

          await this.auditLogsService.createAuditLog(
            {
              actorId,
              action: AuditAction.LEAVE_CANCELLATION_RECONCILED,
              targetId: request._id,
              targetModel: AuditTargetModel.LEAVE_REQUEST,
              ipAddress: metadata?.ipAddress ?? null,
              userAgent: metadata?.userAgent ?? null,
              details: {
                action: ReconcileCancellationAction.REJECT,
                remarks: dto.remarks,
                actualAttendanceDetails: dto.actualAttendanceDetails,
                fromStatus: LeaveRequestStatus.CANCELLATION_REQUESTED,
                toStatus: LeaveRequestStatus.APPROVED,
                refundedDays: 0,
              },
            },
            s,
          );
        });

        await this.crmNotificationsService?.notifyUserSafe({
          recipientUserId: targetEmployee.userId,
          actorUserId: actorId,
          category: NotificationCategory.LEAVE_REQUEST,
          title: `Leave Cancellation Rejected (${request.startDate} to ${request.endDate})`,
          message: `Your leave cancellation request (${request.startDate} to ${request.endDate}) was rejected.`,
          entityType: 'LeaveRequest',
          entityId: rejected._id,
          idempotencyKey: `leave:reconcile:reject:${rejected._id.toString()}`,
        });

        return rejected;
      } finally {
        await session.endSession();
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // ACTION: APPROVE CANCELLATION (Refund eligible days, transition to CANCELLED)
    // ─────────────────────────────────────────────────────────────────────────
    const originalSplits =
      request.yearBreakdown && request.yearBreakdown.length > 0
        ? request.yearBreakdown
        : [
            {
              year: Number(request.startDate.slice(0, 4)),
              days: request.totalDays,
            },
          ];

    // Determine refundable splits & verified attendance updates
    let splitsToRefund: Array<{ year: number; days: number }> = [];
    const verifiedAttendanceUpdates: Array<{
      attendanceId: Types.ObjectId;
      status: AttendanceStatus;
    }> = [];
    const verifiedFullWorkedDates: string[] = [];

    if (dto.datesWorked && dto.datesWorked.length > 0) {
      // 1. Resolve excluded dates (with legacy request fallback)
      let excluded = new Set(request.excludedDates || []);

      if (!Array.isArray(request.excludedDates)) {
        const dynamicallyExcluded = new Set<string>();
        for (const d of dto.datesWorked) {
          let isWeeklyOff = false;
          if (this.weeklyOffService) {
            isWeeklyOff = await this.weeklyOffService.isWeeklyOff(
              d,
              targetEmployee.branchId,
            );
          } else {
            const dayOfWeek = new Date(`${d}T00:00:00.000Z`).getUTCDay();
            isWeeklyOff = dayOfWeek === 0;
          }
          if (isWeeklyOff && !request.leaveTypeSnapshot.deductWeekends) {
            dynamicallyExcluded.add(d);
          }

          const holidays = await this.holidayRepo.findApplicableHolidays(
            d,
            d,
            targetEmployee.branchId,
          );
          if (
            holidays.some((h) => isMandatoryHolidayType(h.type)) &&
            !request.leaveTypeSnapshot.deductHolidays
          ) {
            dynamicallyExcluded.add(d);
          }
        }
        excluded = dynamicallyExcluded;
      }

      // 2. Validate date formats, ranges, holidays/weekends, and duplicates
      const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
      const seenDates = new Set<string>();

      for (const d of dto.datesWorked) {
        if (!dateRegex.test(d)) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Invalid date format '${d}' in datesWorked; expected YYYY-MM-DD`,
            HttpStatus.BAD_REQUEST,
          );
        }
        if (d < request.startDate || d > request.endDate) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Date '${d}' in datesWorked is outside the leave range (${request.startDate} to ${request.endDate})`,
            HttpStatus.BAD_REQUEST,
          );
        }
        if (excluded.has(d)) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Date '${d}' in datesWorked was excluded as a holiday or weekly-off in the original request and cannot be refunded`,
            HttpStatus.BAD_REQUEST,
          );
        }
        if (seenDates.has(d)) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Duplicate date '${d}' in datesWorked`,
            HttpStatus.BAD_REQUEST,
          );
        }
        seenDates.add(d);
      }

      // 3. Verify each date against authoritative attendance records and calculate status
      const yearMap = new Map<number, number>();
      for (const d of seenDates) {
        const att = await this.attendanceRepo.findByEmployeeAndDate(
          request.employeeId,
          d,
        );
        if (!att) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `No attendance record found for employee on date ${d}`,
            HttpStatus.BAD_REQUEST,
          );
        }
        if (
          att.leaveRequestId &&
          att.leaveRequestId.toString() !== request._id.toString()
        ) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Attendance record on date ${d} is linked to a different leave request`,
            HttpStatus.BAD_REQUEST,
          );
        }

        let calculatedStatus: AttendanceStatus;
        let dayCount: number;

        if (att.totalWorkMinutes && att.totalWorkMinutes > 0) {
          calculatedStatus =
            AttendanceCalculationUtil.determineAttendanceStatus(
              att.totalWorkMinutes,
              att.shiftSnapshot || {
                minWorkMinutesForFullDay: 480,
                minWorkMinutesForHalfDay: 240,
              },
            );
          dayCount =
            calculatedStatus === AttendanceStatus.HALF_DAY
              ? 0.5
              : request.isHalfDay
                ? 0.5
                : 1;
        } else {
          calculatedStatus = request.isHalfDay
            ? AttendanceStatus.HALF_DAY
            : AttendanceStatus.PRESENT;
          dayCount = request.isHalfDay ? 0.5 : 1;
        }

        verifiedAttendanceUpdates.push({
          attendanceId: att._id,
          status: calculatedStatus,
        });
        if (!request.isHalfDay && dayCount >= 1) {
          verifiedFullWorkedDates.push(d);
        }

        const y = Number(d.slice(0, 4));
        yearMap.set(y, (yearMap.get(y) || 0) + dayCount);
      }

      const totalDaysFromDates = Array.from(yearMap.values()).reduce(
        (sum, v) => sum + v,
        0,
      );

      // 4. Input conflict detection
      if (
        typeof dto.refundedDays === 'number' &&
        Math.abs(dto.refundedDays - totalDaysFromDates) > 0.001
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Mismatched refund inputs: refundedDays (${dto.refundedDays}) does not match the total days calculated from datesWorked (${totalDaysFromDates})`,
          HttpStatus.BAD_REQUEST,
        );
      }

      if (dto.yearBreakdown && dto.yearBreakdown.length > 0) {
        for (const split of dto.yearBreakdown) {
          const expected = yearMap.get(split.year) || 0;
          if (Math.abs(split.days - expected) > 0.001) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              `Mismatched refund inputs: yearBreakdown for year ${split.year} (${split.days} days) does not match datesWorked (${expected} days)`,
              HttpStatus.BAD_REQUEST,
            );
          }
        }
      }

      splitsToRefund = Array.from(yearMap.entries()).map(([year, days]) => ({
        year,
        days,
      }));
    } else {
      // datesWorked is NOT provided
      if (dto.refundedDays === 0) {
        if (dto.yearBreakdown && dto.yearBreakdown.some((s) => s.days > 0)) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Mismatched refund inputs: refundedDays is 0 but yearBreakdown contains positive days',
            HttpStatus.BAD_REQUEST,
          );
        }
        splitsToRefund = originalSplits.map((s) => ({
          year: s.year,
          days: 0,
        }));
      } else if (dto.refundedDays === request.totalDays) {
        // Full refund without datesWorked (e.g. administrative full cancellation)
        if (dto.yearBreakdown && dto.yearBreakdown.length > 0) {
          const sum = dto.yearBreakdown.reduce((acc, y) => acc + y.days, 0);
          if (Math.abs(sum - dto.refundedDays) > 0.001) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              `Mismatched refund inputs: sum of yearBreakdown days (${sum}) does not match refundedDays (${dto.refundedDays})`,
              HttpStatus.BAD_REQUEST,
            );
          }
          splitsToRefund = dto.yearBreakdown.map((s) => ({
            year: s.year,
            days: s.days,
          }));
        } else {
          splitsToRefund = originalSplits;
        }
      } else if (
        typeof dto.refundedDays === 'number' &&
        dto.refundedDays < request.totalDays
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Specific datesWorked must be provided for partial leave cancellation refunds to verify attendance records',
          HttpStatus.BAD_REQUEST,
        );
      } else if (dto.yearBreakdown && dto.yearBreakdown.length > 0) {
        const sum = dto.yearBreakdown.reduce((acc, y) => acc + y.days, 0);
        if (sum < request.totalDays) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Specific datesWorked must be provided for partial leave cancellation refunds to verify attendance records',
            HttpStatus.BAD_REQUEST,
          );
        }
        splitsToRefund = dto.yearBreakdown.map((s) => ({
          year: s.year,
          days: s.days,
        }));
      } else {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Refundable days specification is required when approving cancellation. Provide 'refundedDays', 'yearBreakdown', or 'datesWorked'.`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    // Validate splits against original duration limits
    const originalMap = new Map<number, number>(
      originalSplits.map((s) => [s.year, s.days]),
    );

    let totalRefundedDays = 0;
    for (const split of splitsToRefund) {
      if (split.days < 0) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Refunded days cannot be negative for year ${split.year}`,
          HttpStatus.BAD_REQUEST,
        );
      }
      const originalMax = originalMap.get(split.year);
      if (originalMax === undefined) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Year ${split.year} was not part of the original leave request breakdown`,
          HttpStatus.BAD_REQUEST,
        );
      }
      if (split.days > originalMax) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Refunded days (${split.days}) for year ${split.year} cannot exceed original leave days (${originalMax})`,
          HttpStatus.BAD_REQUEST,
        );
      }
      totalRefundedDays += split.days;
    }

    if (totalRefundedDays > request.totalDays) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Total refunded days (${totalRefundedDays}) cannot exceed original leave total days (${request.totalDays})`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const isFullCancellation =
      request.totalDays > 0 &&
      Math.abs(totalRefundedDays - request.totalDays) <= 0.001;
    const isPartialCancellation =
      totalRefundedDays > 0.001 && !isFullCancellation;
    const nextStatus = isFullCancellation
      ? LeaveRequestStatus.CANCELLED
      : LeaveRequestStatus.APPROVED;

    const refundByYear = new Map<number, number>();
    for (const split of splitsToRefund) {
      refundByYear.set(
        split.year,
        fromHalfDayUnits(
          toHalfDayUnits(refundByYear.get(split.year) || 0) +
            toHalfDayUnits(split.days),
        ),
      );
    }

    const remainingTotalDays = isFullCancellation
      ? 0
      : fromHalfDayUnits(
          Math.max(
            0,
            toHalfDayUnits(request.totalDays) -
              toHalfDayUnits(totalRefundedDays),
          ),
        );

    const remainingYearBreakdown = isFullCancellation
      ? []
      : originalSplits
          .map((split) => ({
            year: split.year,
            days: fromHalfDayUnits(
              Math.max(
                0,
                toHalfDayUnits(split.days) -
                  toHalfDayUnits(refundByYear.get(split.year) || 0),
              ),
            ),
          }))
          .filter((split) => split.days > 0);

    let nextExcludedDates = Array.isArray(request.excludedDates)
      ? [...request.excludedDates]
      : [];
    if (isPartialCancellation && verifiedFullWorkedDates.length > 0) {
      if (!Array.isArray(request.excludedDates)) {
        const allDates = LeaveCalculationUtil.enumerateDateStrings(
          request.startDate,
          request.endDate,
        );
        const applicableHolidays = !request.leaveTypeSnapshot?.deductHolidays
          ? await this.holidayRepo.findApplicableHolidays(
              request.startDate,
              request.endDate,
              targetEmployee.branchId,
            )
          : [];
        const holidayDateSet = new Set(
          applicableHolidays
            .filter((h) => isMandatoryHolidayType(h.type))
            .map((h) => h.date),
        );
        for (const d of allDates) {
          let isWeeklyOff = false;
          if (!request.leaveTypeSnapshot?.deductWeekends) {
            isWeeklyOff = this.weeklyOffService
              ? await this.weeklyOffService.isWeeklyOff(
                  d,
                  targetEmployee.branchId,
                )
              : new Date(`${d}T00:00:00.000Z`).getUTCDay() === 0;
          }
          if (isWeeklyOff || holidayDateSet.has(d)) {
            nextExcludedDates.push(d);
          }
        }
      }
      nextExcludedDates = Array.from(
        new Set([...nextExcludedDates, ...verifiedFullWorkedDates]),
      ).sort();
    }

    const extraUpdateFields: Record<string, unknown> = {
      cancellationReviewedBy: actorId,
      cancellationReviewedAt: new Date(),
      reconciliationNotes: isFullCancellation
        ? `Cancellation approved by HR: ${dto.remarks}. Attendance verification: ${dto.actualAttendanceDetails}. Refunded: ${totalRefundedDays} of ${request.totalDays} days.`
        : isPartialCancellation
          ? `Partial cancellation reconciled by HR: ${dto.remarks}. Attendance verification: ${dto.actualAttendanceDetails}. Refunded: ${totalRefundedDays} day(s); remaining ${remainingTotalDays} day(s) remain APPROVED.`
          : `Cancellation reconciled by HR with 0 refundable days: ${dto.remarks}. Attendance verification: ${dto.actualAttendanceDetails}. Remaining ${remainingTotalDays} day(s) kept APPROVED.`,
    };

    // Allocate refund across balanceYearBreakdown when leave balance year differs from calendar year (e.g. Dec COMP_OFF in Jan)
    const hasCustomBalanceSplits =
      Array.isArray(request.balanceYearBreakdown) &&
      request.balanceYearBreakdown.length > 0;
    let balanceSplitsToRefund = splitsToRefund;
    if (hasCustomBalanceSplits) {
      if (isFullCancellation) {
        balanceSplitsToRefund = request.balanceYearBreakdown!.map((s) => ({
          year: s.year,
          days: s.days,
        }));
      } else if (totalRefundedDays > 0) {
        let remainingToAllocateUnits = toHalfDayUnits(totalRefundedDays);
        const allocatedBalanceRefunds: Array<{ year: number; days: number }> =
          [];
        const sortedDesc = [...request.balanceYearBreakdown!].sort(
          (a, b) => b.year - a.year,
        );
        const remainingBalanceYearBreakdownList: Array<{
          year: number;
          days: number;
        }> = [];
        for (const bs of sortedDesc) {
          const bsUnits = toHalfDayUnits(bs.days);
          const refundUnits = Math.min(remainingToAllocateUnits, bsUnits);
          if (refundUnits > 0) {
            allocatedBalanceRefunds.push({
              year: bs.year,
              days: fromHalfDayUnits(refundUnits),
            });
            remainingToAllocateUnits -= refundUnits;
          }
          const keepUnits = bsUnits - refundUnits;
          if (keepUnits > 0) {
            remainingBalanceYearBreakdownList.push({
              year: bs.year,
              days: fromHalfDayUnits(keepUnits),
            });
          }
        }
        balanceSplitsToRefund = allocatedBalanceRefunds.sort(
          (a, b) => a.year - b.year,
        );
        if (isPartialCancellation) {
          extraUpdateFields.balanceYearBreakdown =
            remainingBalanceYearBreakdownList.sort((a, b) => a.year - b.year);
        }
      } else {
        balanceSplitsToRefund = [];
      }
    }

    if (isPartialCancellation) {
      extraUpdateFields.totalDays = remainingTotalDays;
      extraUpdateFields.yearBreakdown = remainingYearBreakdown;
      extraUpdateFields.excludedDates = nextExcludedDates;
      if (
        request.startDate === request.endDate &&
        !request.isHalfDay &&
        Math.abs(remainingTotalDays - 0.5) <= 0.001
      ) {
        extraUpdateFields.isHalfDay = true;
        extraUpdateFields.halfDaySession = HalfDaySession.FIRST_HALF;
      }
    }

    const session = await this.connection.startSession();
    try {
      let reconciledRequest!: LeaveRequestLean;
      await session.withTransaction(async (s: ClientSession) => {
        // Atomic status transition guard (must be CANCELLATION_REQUESTED)
        const updated = await this.leaveRequestRepo.updateStatus(
          requestId,
          LeaveRequestStatus.CANCELLATION_REQUESTED,
          nextStatus,
          {
            approverId: actorId,
            fromStatus: LeaveRequestStatus.CANCELLATION_REQUESTED,
            toStatus: nextStatus,
            remarks: dto.remarks,
            timestamp: new Date(),
            isOverride: true,
          },
          extraUpdateFields,
          s,
        );

        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Cannot reconcile leave request: request is not in CANCELLATION_REQUESTED status',
            HttpStatus.CONFLICT,
          );
        }
        reconciledRequest = updated;

        // Restore verified balance per balance year (or forfeit expired COMP_OFF lots)
        await this.restoreOrForfeitApprovedLeaveBalances({
          request,
          splitsToProcess: balanceSplitsToRefund,
          actorId,
          todayStr,
          isFullCancellation,
          totalRefundedDays,
          creditRemark: `Reconciled cancellation credit: ${dto.remarks}`,
          forfeitRemark: `Expired compensatory off credit forfeited upon reconciliation: ${dto.remarks}`,
          creditErrorCode: ErrorCode.VALIDATION_ERROR,
          creditHttpStatus: HttpStatus.BAD_REQUEST,
          session: s,
        });

        // Attendance synchronization
        // Only clear remaining future ON_LEAVE rows when the entire request is cancelled
        if (isFullCancellation && request.endDate > todayStr) {
          await this.attendanceRepo.removeFutureLeaveAttendance(
            request._id,
            todayStr,
            s,
          );
        }

        // For verified worked dates, detach leaveRequestId and update status using calculated attendance status
        for (const update of verifiedAttendanceUpdates) {
          await this.attendanceRepo.updateById(
            update.attendanceId,
            {
              leaveRequestId: null,
              status: update.status,
            },
            s,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.LEAVE_CANCELLATION_RECONCILED,
            targetId: request._id,
            targetModel: AuditTargetModel.LEAVE_REQUEST,
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
            details: {
              action: ReconcileCancellationAction.APPROVE,
              remarks: dto.remarks,
              actualAttendanceDetails: dto.actualAttendanceDetails,
              refundedDays: totalRefundedDays,
              yearBreakdown: splitsToRefund,
              remainingTotalDays,
              fromStatus: LeaveRequestStatus.CANCELLATION_REQUESTED,
              toStatus: nextStatus,
            },
          },
          s,
        );
      });

      await this.crmNotificationsService?.notifyUserSafe({
        recipientUserId: targetEmployee.userId,
        actorUserId: actorId,
        category: NotificationCategory.LEAVE_REQUEST,
        title: `Leave Cancellation Reconciled (${request.startDate} to ${request.endDate})`,
        message: `Your leave cancellation request (${request.startDate} to ${request.endDate}) was reconciled (${totalRefundedDays} day(s) refunded).`,
        entityType: 'LeaveRequest',
        entityId: reconciledRequest._id,
        idempotencyKey: `leave:reconcile:approve:${reconciledRequest._id.toString()}`,
      });

      return reconciledRequest;
    } finally {
      await session.endSession();
    }
  }

  // ===========================================================================
  // 6. YEAR-END CARRY-FORWARD PROCESSING (PART 10)
  // ===========================================================================

  async processYearEndCarryForward(
    actorId: Types.ObjectId,
    dto: ProcessCarryForwardDto,
    metadata?: ClientMetadata,
  ): Promise<{
    fromYear: number;
    toYear: number;
    processedEmployees: number;
    totalCarriedForwardDays: number;
  }> {
    if (
      !dto.fromYear ||
      !Number.isInteger(dto.fromYear) ||
      dto.fromYear < 2000 ||
      dto.fromYear > 2100
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'fromYear must be an integer between 2000 and 2100',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      !dto.toYear ||
      !Number.isInteger(dto.toYear) ||
      dto.toYear < 2000 ||
      dto.toYear > 2100
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'toYear must be an integer between 2000 and 2100',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (dto.fromYear >= dto.toYear) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'fromYear must be strictly less than toYear',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (dto.toYear !== dto.fromYear + 1) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'toYear must be consecutive to fromYear (exactly fromYear + 1)',
        HttpStatus.BAD_REQUEST,
      );
    }

    // 1. Resolve ALL leave types with carry forward enabled (paginated >100 safe)
    let leaveTypes: LeaveTypeLean[];
    if (dto.leaveTypeId) {
      const single = await this.getLeaveTypeById(
        new Types.ObjectId(dto.leaveTypeId),
      );
      if (!single.isActive) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Cannot carry forward for inactive leave type '${single.name}'`,
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!single.isCarryForwardEnabled) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Leave type '${single.name}' does not have carry forward enabled`,
          HttpStatus.BAD_REQUEST,
        );
      }
      leaveTypes = [single];
    } else {
      leaveTypes = [];
      let ltPage = 1;
      const ltLimit = 100;
      while (true) {
        const pageRes = await this.leaveTypeRepo.findList(
          { isCarryForwardEnabled: true, isActive: true },
          ltPage,
          ltLimit,
        );
        leaveTypes.push(...pageRes.data);
        if (!pageRes.meta?.hasNextPage || pageRes.data.length < ltLimit) {
          break;
        }
        ltPage += 1;
      }
    }

    if (leaveTypes.length === 0) {
      return {
        fromYear: dto.fromYear,
        toYear: dto.toYear,
        processedEmployees: 0,
        totalCarriedForwardDays: 0,
      };
    }

    // 2. Resolve ALL eligible employees (paginated >1,000 safe)
    const eligibleCarryForwardStatuses: EmploymentStatus[] = [
      EmploymentStatus.ACTIVE,
      EmploymentStatus.PROBATION,
    ];

    let employees: EmployeeLean[];
    if (dto.employeeId) {
      const emp = await this.employeeRepo.findById(
        new Types.ObjectId(dto.employeeId),
      );
      if (!emp || emp.deletedAt) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Employee not found',
          HttpStatus.NOT_FOUND,
        );
      }
      if (!eligibleCarryForwardStatuses.includes(emp.employmentStatus)) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Employee is not eligible for leave carry forward',
          HttpStatus.BAD_REQUEST,
        );
      }
      employees = [emp];
    } else {
      employees = [];
      let empPage = 1;
      const empLimit = 500;
      while (true) {
        const empList = await this.employeeRepo.findList({
          page: empPage,
          limit: empLimit,
        });
        const eligiblePage = empList.data.filter((e) =>
          eligibleCarryForwardStatuses.includes(e.employmentStatus),
        );
        employees.push(...eligiblePage);
        if (!empList.meta?.hasNextPage || empList.data.length < empLimit) {
          break;
        }
        empPage += 1;
      }
    }

    // 3. Check single-target duplicate up front if specific employee and leave type requested
    if (dto.employeeId && dto.leaveTypeId) {
      const existingTx =
        await this.leaveTransactionRepo.findCarryForwardTransaction(
          new Types.ObjectId(dto.employeeId),
          new Types.ObjectId(dto.leaveTypeId),
          dto.toYear,
        );
      if (existingTx) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Carry forward for leave type '${leaveTypes[0].name}' has already been processed for year ${dto.toYear}`,
          HttpStatus.CONFLICT,
        );
      }
    }

    let processedCount = 0;
    let totalCarriedDays = 0;

    for (const emp of employees) {
      for (const lt of leaveTypes) {
        if (!lt.isCarryForwardEnabled) {
          continue;
        }

        // Skip quickly if this employee + leaveType has already received carry forward for toYear
        const existingTx =
          await this.leaveTransactionRepo.findCarryForwardTransaction(
            emp._id,
            lt._id,
            dto.toYear,
          );
        if (existingTx) {
          continue;
        }

        const session = await this.connection.startSession();
        try {
          let carriedInTx = 0;
          await session.withTransaction(async (s: ClientSession) => {
            // Concurrency guard + authoritative transactional balance read inside tx
            const inTxExisting =
              await this.leaveTransactionRepo.findCarryForwardTransaction(
                emp._id,
                lt._id,
                dto.toYear,
                s,
              );
            if (inTxExisting) {
              return;
            }

            const fromBalance =
              await this.leaveBalanceRepo.findByEmployeeTypeYear(
                emp._id,
                lt._id,
                dto.fromYear,
                s,
              );
            if (!fromBalance || fromBalance.availableBalance <= 0) {
              return;
            }

            const remaining = Math.max(0, fromBalance.availableBalance);
            // maxCarryForwardDays === 0 when carry-forward is enabled means unlimited carry-forward
            const cappedCarryForward =
              lt.maxCarryForwardDays > 0
                ? Math.min(remaining, lt.maxCarryForwardDays)
                : remaining;
            if (cappedCarryForward <= 0) {
              return;
            }

            const updatedToBalance =
              await this.leaveBalanceRepo.upsertAllocation(
                emp._id,
                lt._id,
                dto.toYear,
                0,
                cappedCarryForward,
                actorId,
                s,
              );

            await this.leaveTransactionRepo.create(
              {
                employeeId: emp._id,
                leaveTypeId: lt._id,
                year: dto.toYear,
                transactionType: LeaveTransactionType.CARRY_FORWARD,
                days: cappedCarryForward,
                previousAvailable:
                  updatedToBalance.availableBalance - cappedCarryForward,
                newAvailable: updatedToBalance.availableBalance,
                referenceId: null,
                referenceType: 'YearEndCarryForward',
                remarks: `Year-end carry forward of ${cappedCarryForward} days from year ${dto.fromYear}`,
                actorId,
              },
              s,
            );

            await this.auditLogsService.createAuditLog(
              {
                actorId,
                action: AuditAction.LEAVE_BALANCE_ADJUSTED,
                targetId: updatedToBalance._id,
                targetModel: AuditTargetModel.LEAVE_BALANCE,
                ipAddress: metadata?.ipAddress ?? null,
                userAgent: metadata?.userAgent ?? null,
                details: {
                  fromYear: dto.fromYear,
                  toYear: dto.toYear,
                  employeeId: emp._id,
                  leaveTypeId: lt._id,
                  carriedForwardDays: cappedCarryForward,
                },
              },
              s,
            );

            carriedInTx = cappedCarryForward;
          });

          totalCarriedDays += carriedInTx;
        } catch (error: unknown) {
          if (this.isMongoDuplicateKeyError(error)) {
            if (dto.employeeId && dto.leaveTypeId) {
              throw new AppError(
                ErrorCode.RESOURCE_ALREADY_EXISTS,
                `Carry forward for leave type '${lt.name}' has already been processed for year ${dto.toYear}`,
                HttpStatus.CONFLICT,
              );
            }
            const existingAfterRace =
              await this.leaveTransactionRepo.findCarryForwardTransaction(
                emp._id,
                lt._id,
                dto.toYear,
              );
            if (existingAfterRace) {
              continue;
            }
          }
          throw error;
        } finally {
          await session.endSession();
        }
      }
      processedCount++;
    }

    return {
      fromYear: dto.fromYear,
      toYear: dto.toYear,
      processedEmployees: processedCount,
      totalCarriedForwardDays: totalCarriedDays,
    };
  }

  // ===========================================================================
  // 7. CALENDAR & SCHEDULE VISUALIZATION (PART 13)
  // ===========================================================================

  async getMyCalendar(
    userId: Types.ObjectId,
    query: CalendarQueryDto,
  ): Promise<{
    employeeId: Types.ObjectId;
    startDate: string;
    endDate: string;
    leaves: LeaveRequestLean[];
    holidays: HolidayLean[];
  }> {
    if (query.startDate > query.endDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'startDate cannot be after endDate',
        HttpStatus.BAD_REQUEST,
      );
    }
    const employee = await this.getEmployeeForUser(userId);

    const [leaves, holidays] = await Promise.all([
      this.leaveRequestRepo.findOverlappingRequests(
        employee._id,
        query.startDate,
        query.endDate,
      ),
      this.holidayRepo.findApplicableHolidays(
        query.startDate,
        query.endDate,
        employee.branchId,
      ),
    ]);

    return {
      employeeId: employee._id,
      startDate: query.startDate,
      endDate: query.endDate,
      leaves,
      holidays,
    };
  }

  async getTeamCalendar(
    userId: Types.ObjectId,
    query: CalendarQueryDto,
  ): Promise<{
    managerId: Types.ObjectId;
    startDate: string;
    endDate: string;
    teamMembers: Array<{
      _id: Types.ObjectId;
      employeeCode: string;
      firstName: string;
      lastName: string;
    }>;
    leaves: LeaveRequestLean[];
    holidays: HolidayLean[];
  }> {
    if (query.startDate > query.endDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'startDate cannot be after endDate',
        HttpStatus.BAD_REQUEST,
      );
    }
    const manager = await this.getEmployeeForUser(userId);

    const directReports = await this.getActiveDirectReports(manager._id);
    const teamMemberIds = directReports.map((emp) => emp._id);

    const [leavesResult, holidays] = await Promise.all([
      teamMemberIds.length > 0
        ? this.leaveRequestRepo.findList(
            {
              employeeId: { $in: teamMemberIds },
              startDate: { $lte: query.endDate },
              endDate: { $gte: query.startDate },
              status: {
                $in: [
                  LeaveRequestStatus.PENDING,
                  LeaveRequestStatus.APPROVED,
                  LeaveRequestStatus.CANCELLATION_REQUESTED,
                ],
              },
            },
            1,
            500,
          )
        : Promise.resolve({ data: [] }),
      this.holidayRepo.findApplicableHolidays(
        query.startDate,
        query.endDate,
        manager.branchId,
      ),
    ]);

    return {
      managerId: manager._id,
      startDate: query.startDate,
      endDate: query.endDate,
      teamMembers: directReports.map((e) => ({
        _id: e._id,
        employeeCode: e.employeeCode,
        firstName: e.firstName,
        lastName: e.lastName,
      })),
      leaves: await attachEmployeeSummaries(
        leavesResult.data,
        this.employeeRepo,
      ),
      holidays,
    };
  }

  async getOrganizationCalendar(query: OrganizationCalendarQueryDto): Promise<{
    startDate: string;
    endDate: string;
    leaves: Array<LeaveRequestLean & { employee?: EmployeeSummaryDto }>;
    holidays: HolidayLean[];
  }> {
    if (query.startDate > query.endDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'startDate cannot be after endDate',
        HttpStatus.BAD_REQUEST,
      );
    }

    const hasScopeFilter = Boolean(query.branchId || query.departmentId);
    const matchedEmployeeIds = hasScopeFilter
      ? await this.employeeRepo.findIdsByFilter({
          branchId: query.branchId,
          departmentId: query.departmentId,
        })
      : null;

    const calendarFilter: Record<string, unknown> = {
      ...(matchedEmployeeIds
        ? { employeeId: { $in: matchedEmployeeIds } }
        : {}),
      startDate: { $lte: query.endDate },
      endDate: { $gte: query.startDate },
      status: {
        $in: [
          LeaveRequestStatus.PENDING,
          LeaveRequestStatus.APPROVED,
          LeaveRequestStatus.CANCELLATION_REQUESTED,
        ],
      },
    };

    const fetchLeaves = (): Promise<LeaveRequestLean[]> => {
      if (matchedEmployeeIds && matchedEmployeeIds.length === 0) {
        return Promise.resolve([]);
      }
      if (typeof this.leaveRequestRepo.findCalendarRequests === 'function') {
        return this.leaveRequestRepo.findCalendarRequests(calendarFilter, 5000);
      }
      return this.leaveRequestRepo
        .findList(calendarFilter, 1, 5000)
        .then((res) => res.data);
    };

    const [rawLeaves, holidays] = await Promise.all([
      fetchLeaves(),
      this.holidayRepo.findApplicableHolidays(
        query.startDate,
        query.endDate,
        query.branchId ? new Types.ObjectId(query.branchId) : undefined,
      ),
    ]);

    const leavesWithSummaries = await attachEmployeeSummaries(
      rawLeaves,
      this.employeeRepo,
    );

    const leaves =
      !hasScopeFilter &&
      typeof this.employeeRepo.findSummariesByIds === 'function'
        ? leavesWithSummaries.filter((entry) => Boolean(entry.employee))
        : leavesWithSummaries;

    return {
      startDate: query.startDate,
      endDate: query.endDate,
      leaves,
      holidays,
    };
  }

  // ===========================================================================
  // PRIVATE HELPERS
  // ===========================================================================

  private async getEmployeeForUser(
    userId: Types.ObjectId,
  ): Promise<EmployeeLean> {
    const employee = await this.employeeRepo.findByUserId(userId);
    if (!employee) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee profile not found for authenticated user',
        HttpStatus.NOT_FOUND,
      );
    }
    return employee;
  }

  private async getActiveDirectReports(
    managerEmployeeId: Types.ObjectId,
  ): Promise<EmployeeLean[]> {
    const directReports =
      typeof this.employeeRepo.findActiveByReportingManager === 'function'
        ? await this.employeeRepo.findActiveByReportingManager(
            managerEmployeeId,
          )
        : await this.employeeRepo.findByReportingManager(managerEmployeeId);

    const managerIdStr = managerEmployeeId.toString();
    return directReports.filter(
      (emp) =>
        !emp.deletedAt &&
        emp._id.toString() !== managerIdStr &&
        ActiveEmploymentStatuses.includes(emp.employmentStatus),
    );
  }

  /**
   * Helper to detect MongoDB unique compound index duplicate key error (code 11000).
   */
  private isMongoDuplicateKeyError(error: unknown): boolean {
    if (!error || typeof error !== 'object') {
      return false;
    }
    const err = error as {
      code?: number;
      message?: string;
      name?: string;
      cause?: unknown;
    };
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
      const cause = err.cause as { code?: number; message?: string };
      return (
        cause.code === 11000 ||
        (typeof cause.message === 'string' && cause.message.includes('E11000'))
      );
    }
    return false;
  }

  /**
   * Resolves branch timezone or falls back to ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE.
   */
  private async resolveEmployeeBranchTimezone(
    branchId?: Types.ObjectId | null,
  ): Promise<string> {
    if (branchId && typeof this.branchRepo?.findById === 'function') {
      const branch = await this.branchRepo.findById(branchId);
      const tz = (
        branch as { timezone?: string | null } | null
      )?.timezone?.trim();
      if (tz) return tz;
    }
    return ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;
  }

  /**
   * Resolves effective separation/exit date string in the employee's branch timezone.
   */
  private resolveEffectiveExitDateStr(
    employee: EmployeeLean,
    timezone: string,
  ): string | null {
    const emp = employee as EmployeeLean & {
      lastWorkingDate?: Date | null;
      terminationDate?: Date | null;
      resignationDate?: Date | null;
    };
    let effectiveDate: Date | null | undefined;
    if (
      emp.employmentStatus === EmploymentStatus.TERMINATED &&
      emp.lastWorkingDate &&
      emp.terminationDate
    ) {
      effectiveDate =
        emp.lastWorkingDate < emp.terminationDate
          ? emp.lastWorkingDate
          : emp.terminationDate;
    } else {
      effectiveDate =
        emp.lastWorkingDate ?? emp.terminationDate ?? emp.resignationDate;
    }
    if (!effectiveDate) return null;
    return AttendanceCalculationUtil.getAttendanceDateString(
      effectiveDate,
      timezone,
    );
  }

  /**
   * Server-side Payroll Period Immutability Guard:
   * Blocks leave mutations touching an APPROVED or FINALIZED payroll period
   * with 409 Conflict instead of trusting client flags.
   */
  private async assertNoLockedPayrollPeriod(
    startDate: string,
    endDate: string,
    actionDescription: string,
    session?: ClientSession,
  ): Promise<void> {
    if (
      !this.payrollPeriodRepo ||
      typeof this.payrollPeriodRepo.findLockedOverlappingPeriod !== 'function'
    ) {
      return;
    }

    const lockedPeriod =
      await this.payrollPeriodRepo.findLockedOverlappingPeriod(
        startDate,
        endDate,
        session,
      );

    if (lockedPeriod) {
      throw new AppError(
        ErrorCode.CONCURRENT_MODIFICATION,
        `Cannot ${actionDescription}: dates ${startDate} to ${endDate} overlap locked payroll period '${lockedPeriod.periodCode}' (${lockedPeriod.status}).`,
        HttpStatus.CONFLICT,
      );
    }
  }

  /**
   * Resolves which LeaveBalance year splits hold the deduction for a LeaveRequest,
   * supporting cross-year COMP_OFF requests where balanceYearBreakdown differs from calendar yearBreakdown.
   */
  private resolveBalanceYearSplits(
    request: Pick<
      LeaveRequestLean,
      'balanceYearBreakdown' | 'yearBreakdown' | 'startDate' | 'totalDays'
    >,
  ): Array<{ year: number; days: number }> {
    if (
      request.balanceYearBreakdown &&
      request.balanceYearBreakdown.length > 0
    ) {
      return request.balanceYearBreakdown;
    }
    if (request.yearBreakdown && request.yearBreakdown.length > 0) {
      return request.yearBreakdown;
    }
    return [
      {
        year: Number(request.startDate.slice(0, 4)),
        days: request.totalDays,
      },
    ];
  }

  private async mergeCrossYearCompOffBalance(
    employeeId: Types.ObjectId,
    targetYear: number,
    balances: LeaveBalanceLean[],
    branchTimezone: string,
  ): Promise<LeaveBalanceLean[]> {
    if (
      typeof this.leaveTypeRepo?.findByCode !== 'function' ||
      typeof this.compOffRepo?.findAvailableCompOffs !== 'function' ||
      typeof this.leaveBalanceRepo?.findByEmployeeAndLeaveTypeAllYears !==
        'function'
    ) {
      return balances;
    }

    const compOffType = await this.leaveTypeRepo.findByCode('COMP_OFF');
    if (!compOffType) {
      return balances;
    }

    const todayStr = AttendanceCalculationUtil.getAttendanceDateString(
      new Date(),
      branchTimezone,
    );
    const currentBranchYear = Number(todayStr.slice(0, 4));
    if (targetYear !== currentBranchYear) {
      return balances;
    }

    const [activeCompOffsRaw, allCompOffBalancesRaw] = await Promise.all([
      this.compOffRepo.findAvailableCompOffs(employeeId, todayStr),
      this.leaveBalanceRepo.findByEmployeeAndLeaveTypeAllYears(
        employeeId,
        compOffType._id,
      ),
    ]);

    const activeCompOffs = Array.isArray(activeCompOffsRaw)
      ? activeCompOffsRaw
      : [];
    const allCompOffBalances = Array.isArray(allCompOffBalancesRaw)
      ? allCompOffBalancesRaw
      : [];

    if (activeCompOffs.length === 0 && allCompOffBalances.length === 0) {
      return balances;
    }

    const activeRemainingUnits = activeCompOffs.reduce(
      (sum, co) => sum + toHalfDayUnits(resolveCompOffRemainingDays(co)),
      0,
    );
    const priorYearActiveRemainingUnits = activeCompOffs.reduce((sum, co) => {
      const lotYear = Number(co.attendanceDate.slice(0, 4));
      return lotYear < targetYear
        ? sum + toHalfDayUnits(resolveCompOffRemainingDays(co))
        : sum;
    }, 0);
    const totalPendingUnits = allCompOffBalances.reduce(
      (sum, b) => sum + toHalfDayUnits(Math.max(0, b.pendingDays ?? 0)),
      0,
    );

    const compOffTypeIdStr = compOffType._id.toString();
    const targetYearRow =
      balances.find((b) => b.leaveTypeId.toString() === compOffTypeIdStr) ??
      allCompOffBalances.find((b) => b.year === targetYear);

    if (
      !targetYearRow &&
      activeRemainingUnits === 0 &&
      totalPendingUnits === 0
    ) {
      return balances;
    }

    const mergedAvailableBalance = fromHalfDayUnits(
      Math.max(0, activeRemainingUnits - totalPendingUnits),
    );
    const mergedPendingDays = fromHalfDayUnits(totalPendingUnits);
    const mergedCreditedDays = fromHalfDayUnits(
      toHalfDayUnits(targetYearRow?.creditedDays ?? 0) +
        priorYearActiveRemainingUnits,
    );

    const baseRow: LeaveBalanceLean = targetYearRow ?? {
      _id: allCompOffBalances[0]?._id ?? new Types.ObjectId(),
      employeeId,
      leaveTypeId: compOffType._id,
      year: targetYear,
      allocatedDays: 0,
      carriedForwardDays: 0,
      creditedDays: 0,
      debitedDays: 0,
      pendingDays: 0,
      usedDays: 0,
      availableBalance: 0,
      deletedAt: null,
      updatedBy: null,
      createdAt: allCompOffBalances[0]?.createdAt ?? new Date(),
      updatedAt: allCompOffBalances[0]?.updatedAt ?? new Date(),
    };

    const mergedRow: LeaveBalanceLean = {
      ...baseRow,
      year: targetYear,
      creditedDays: mergedCreditedDays,
      pendingDays: mergedPendingDays,
      availableBalance: mergedAvailableBalance,
    };

    const existingIndex = balances.findIndex(
      (b) => b.leaveTypeId.toString() === compOffTypeIdStr,
    );
    if (existingIndex >= 0) {
      const updated = [...balances];
      updated[existingIndex] = mergedRow;
      return updated;
    }

    return [...balances, mergedRow];
  }

  /**
   * Restores unexpired approved leave balances or forfeits expired COMP_OFF credits
   * across cancellation and HR reconciliation without creating phantom availableBalance.
   */
  private async restoreOrForfeitApprovedLeaveBalances(params: {
    request: LeaveRequestLean;
    splitsToProcess: Array<{ year: number; days: number }>;
    actorId: Types.ObjectId;
    todayStr: string;
    isFullCancellation: boolean;
    totalRefundedDays: number;
    creditRemark: string;
    forfeitRemark: string;
    creditErrorCode: ErrorCode;
    creditHttpStatus: HttpStatus;
    session: ClientSession;
  }): Promise<void> {
    const {
      request,
      splitsToProcess,
      actorId,
      todayStr,
      isFullCancellation,
      totalRefundedDays,
      creditRemark,
      forfeitRemark,
      creditErrorCode,
      creditHttpStatus,
      session,
    } = params;

    const isCompOff = request.leaveTypeSnapshot?.code === 'COMP_OFF';

    if (
      isCompOff &&
      totalRefundedDays > 0 &&
      typeof this.compOffRepo?.revertCompOffRedemptionDetailed === 'function' &&
      typeof this.leaveBalanceRepo?.forfeitCancelledUsedBalance === 'function'
    ) {
      const summary = await this.compOffRepo.revertCompOffRedemptionDetailed(
        request._id,
        isFullCancellation ? null : totalRefundedDays,
        session,
        { businessDate: todayStr },
      );

      if (summary.restoredUnits + summary.expiredUnits > 0) {
        const remainingFallbackByYear = new Map<number, number>();
        for (const sp of splitsToProcess) {
          const u = toHalfDayUnits(sp.days);
          if (u > 0) {
            remainingFallbackByYear.set(
              sp.year,
              (remainingFallbackByYear.get(sp.year) ?? 0) + u,
            );
          }
        }

        const consumeFallbackYearUnits = (
          preferredYear: number,
          neededUnits: number,
        ): Array<{ year: number; units: number }> => {
          const allocations: Array<{ year: number; units: number }> = [];
          let rem = neededUnits;
          const prefAvail = remainingFallbackByYear.get(preferredYear) ?? 0;
          if (prefAvail > 0) {
            const take = Math.min(rem, prefAvail);
            allocations.push({ year: preferredYear, units: take });
            remainingFallbackByYear.set(preferredYear, prefAvail - take);
            rem -= take;
          }
          for (const [yr, avail] of remainingFallbackByYear.entries()) {
            if (rem <= 0) break;
            if (avail <= 0) continue;
            const take = Math.min(rem, avail);
            allocations.push({ year: yr, units: take });
            remainingFallbackByYear.set(yr, avail - take);
            rem -= take;
          }
          if (rem > 0) {
            allocations.push({ year: preferredYear, units: rem });
          }
          return allocations;
        };

        for (const [lotYear, units] of summary.restoredByYear.entries()) {
          if (units <= 0) continue;
          const yearAllocations = consumeFallbackYearUnits(lotYear, units);
          for (const alloc of yearAllocations) {
            const days = fromHalfDayUnits(alloc.units);
            const restored = await this.leaveBalanceRepo.creditCancelledBalance(
              request.employeeId,
              request.leaveTypeId,
              alloc.year,
              days,
              actorId,
              session,
            );
            if (!restored) {
              throw new AppError(
                creditErrorCode,
                creditErrorCode === ErrorCode.VALIDATION_ERROR
                  ? `Cannot refund ${days} days for year ${alloc.year}: insufficient used balance to credit`
                  : `Failed to restore cancelled leave balance for year ${alloc.year}`,
                creditHttpStatus,
              );
            }
            await this.leaveTransactionRepo.create(
              {
                employeeId: request.employeeId,
                leaveTypeId: request.leaveTypeId,
                year: alloc.year,
                transactionType: LeaveTransactionType.CANCELLATION_CREDIT,
                days,
                previousAvailable: restored.availableBalance - days,
                newAvailable: restored.availableBalance,
                referenceId: request._id,
                referenceType: 'LeaveRequest',
                remarks: creditRemark,
                actorId,
              },
              session,
            );
          }
        }

        for (const [lotYear, units] of summary.expiredByYear.entries()) {
          if (units <= 0) continue;
          const yearAllocations = consumeFallbackYearUnits(lotYear, units);
          for (const alloc of yearAllocations) {
            const days = fromHalfDayUnits(alloc.units);
            const forfeited =
              await this.leaveBalanceRepo.forfeitCancelledUsedBalance(
                request.employeeId,
                request.leaveTypeId,
                alloc.year,
                days,
                actorId,
                session,
              );
            if (!forfeited) {
              throw new AppError(
                creditErrorCode,
                creditErrorCode === ErrorCode.VALIDATION_ERROR
                  ? `Cannot forfeit ${days} expired comp-off days for year ${alloc.year}: insufficient used balance`
                  : `Failed to forfeit expired cancelled leave balance for year ${alloc.year}`,
                creditHttpStatus,
              );
            }
            await this.leaveTransactionRepo.create(
              {
                employeeId: request.employeeId,
                leaveTypeId: request.leaveTypeId,
                year: alloc.year,
                transactionType: LeaveTransactionType.EXPIRY,
                days: -days,
                previousAvailable: forfeited.availableBalance,
                newAvailable: forfeited.availableBalance,
                referenceId: request._id,
                referenceType: 'LeaveRequest',
                remarks: forfeitRemark,
                actorId,
              },
              session,
            );
          }
        }

        return;
      }
    }

    for (const split of splitsToProcess) {
      if (split.days <= 0) continue;
      const restored = await this.leaveBalanceRepo.creditCancelledBalance(
        request.employeeId,
        request.leaveTypeId,
        split.year,
        split.days,
        actorId,
        session,
      );

      if (!restored) {
        throw new AppError(
          creditErrorCode,
          creditErrorCode === ErrorCode.VALIDATION_ERROR
            ? `Cannot refund ${split.days} days for year ${split.year}: insufficient used balance to credit`
            : `Failed to restore cancelled leave balance for year ${split.year}`,
          creditHttpStatus,
        );
      }

      await this.leaveTransactionRepo.create(
        {
          employeeId: request.employeeId,
          leaveTypeId: request.leaveTypeId,
          year: split.year,
          transactionType: LeaveTransactionType.CANCELLATION_CREDIT,
          days: split.days,
          previousAvailable: restored.availableBalance - split.days,
          newAvailable: restored.availableBalance,
          referenceId: request._id,
          referenceType: 'LeaveRequest',
          remarks: creditRemark,
          actorId,
        },
        session,
      );
    }

    if (isCompOff && totalRefundedDays > 0) {
      if (
        !isFullCancellation &&
        typeof this.compOffRepo.revertPartialCompOffRedemption === 'function'
      ) {
        await this.compOffRepo.revertPartialCompOffRedemption(
          request._id,
          totalRefundedDays,
          session,
        );
      } else {
        await this.compOffRepo.revertCompOffRedemption(request._id, session);
      }
    }
  }

  /**
   * Releases pending LeaveBalance reservations upon rejection or pending cancellation.
   * For COMP_OFF requests, checks active non-expired CompOffRecords so any expired
   * pending credits are forfeited rather than restored into spendable availableBalance.
   */
  private async releasePendingSplitsWithCompOffExpiryCheck(
    request: LeaveRequestLean,
    yearSplits: Array<{ year: number; days: number }>,
    actorId: Types.ObjectId,
    releaseRemark: string,
    session: ClientSession,
    branchTimezone?: string,
  ): Promise<void> {
    let remainingHeadroomUnits: number | null = null;
    if (
      request.leaveTypeSnapshot?.code === 'COMP_OFF' &&
      typeof this.compOffRepo.findAvailableCompOffs === 'function' &&
      typeof this.leaveBalanceRepo.findByEmployeeAndLeaveTypeAllYears ===
        'function' &&
      typeof this.leaveBalanceRepo.forfeitExpiredReservation === 'function'
    ) {
      const resolvedTimezone =
        branchTimezone ??
        (await this.resolveEmployeeBranchTimezone(
          (await this.employeeRepo.findById(request.employeeId))?.branchId,
        ));
      const todayStr = AttendanceCalculationUtil.getAttendanceDateString(
        new Date(),
        resolvedTimezone,
      );
      const activeCompOffs = await this.compOffRepo.findAvailableCompOffs(
        request.employeeId,
        todayStr,
        session,
      );
      const allBalances =
        await this.leaveBalanceRepo.findByEmployeeAndLeaveTypeAllYears(
          request.employeeId,
          request.leaveTypeId,
          session,
        );
      const totalActiveCompOffUnits = activeCompOffs.reduce(
        (sum, co) => sum + toHalfDayUnits(resolveCompOffRemainingDays(co)),
        0,
      );
      const totalCurrentAvailableUnits = allBalances.reduce(
        (sum, b) => sum + toHalfDayUnits(Math.max(0, b.availableBalance ?? 0)),
        0,
      );
      const totalCurrentPendingUnits = allBalances.reduce(
        (sum, b) => sum + toHalfDayUnits(Math.max(0, b.pendingDays ?? 0)),
        0,
      );
      const totalReleasedUnits = yearSplits.reduce(
        (sum, sp) => sum + toHalfDayUnits(sp.days),
        0,
      );
      const remainingPendingAfterUnits = Math.max(
        0,
        totalCurrentPendingUnits - totalReleasedUnits,
      );
      remainingHeadroomUnits = Math.max(
        0,
        totalActiveCompOffUnits -
          remainingPendingAfterUnits -
          totalCurrentAvailableUnits,
      );
    }

    for (const split of yearSplits) {
      const splitUnits = toHalfDayUnits(split.days);
      const creditUnits =
        remainingHeadroomUnits === null
          ? splitUnits
          : Math.min(splitUnits, remainingHeadroomUnits);
      const forfeitUnits = splitUnits - creditUnits;

      if (remainingHeadroomUnits !== null) {
        remainingHeadroomUnits -= creditUnits;
      }

      if (forfeitUnits <= 0) {
        const released = await this.leaveBalanceRepo.releaseReservation(
          request.employeeId,
          request.leaveTypeId,
          split.year,
          split.days,
          actorId,
          session,
        );

        if (!released) {
          throw new AppError(
            ErrorCode.INTERNAL_SERVER_ERROR,
            `Failed to release leave balance reservation for year ${split.year}`,
            HttpStatus.INTERNAL_SERVER_ERROR,
          );
        }

        await this.leaveTransactionRepo.create(
          {
            employeeId: request.employeeId,
            leaveTypeId: request.leaveTypeId,
            year: split.year,
            transactionType: LeaveTransactionType.RESERVATION_RELEASE,
            days: split.days,
            previousAvailable: released.availableBalance - split.days,
            newAvailable: released.availableBalance,
            referenceId: request._id,
            referenceType: 'LeaveRequest',
            remarks: releaseRemark,
            actorId,
          },
          session,
        );
      } else {
        const creditDays = fromHalfDayUnits(creditUnits);
        const forfeitDays = fromHalfDayUnits(forfeitUnits);
        const released = await this.leaveBalanceRepo.forfeitExpiredReservation(
          request.employeeId,
          request.leaveTypeId,
          split.year,
          split.days,
          creditDays,
          forfeitDays,
          actorId,
          session,
        );

        if (!released) {
          throw new AppError(
            ErrorCode.INTERNAL_SERVER_ERROR,
            `Failed to release leave balance reservation for year ${split.year}`,
            HttpStatus.INTERNAL_SERVER_ERROR,
          );
        }

        if (creditDays > 0) {
          await this.leaveTransactionRepo.create(
            {
              employeeId: request.employeeId,
              leaveTypeId: request.leaveTypeId,
              year: split.year,
              transactionType: LeaveTransactionType.RESERVATION_RELEASE,
              days: creditDays,
              previousAvailable: released.availableBalance - creditDays,
              newAvailable: released.availableBalance,
              referenceId: request._id,
              referenceType: 'LeaveRequest',
              remarks: releaseRemark,
              actorId,
            },
            session,
          );
        }

        await this.leaveTransactionRepo.create(
          {
            employeeId: request.employeeId,
            leaveTypeId: request.leaveTypeId,
            year: split.year,
            transactionType: LeaveTransactionType.EXPIRY,
            days: -forfeitDays,
            previousAvailable: released.availableBalance,
            newAvailable: released.availableBalance,
            referenceId: request._id,
            referenceType: 'LeaveRequest',
            remarks:
              'Expired compensatory off credit forfeited upon cancellation or rejection of pending leave request',
            actorId,
          },
          session,
        );
      }
    }
  }

  /**
   * Retrieves organization-wide leave status counts for the HR Dashboard.
   */
  async getLeaveOverviewSummary(now?: Date) {
    return this.leaveRequestRepo.getLeaveOverviewSummary(now);
  }

  /**
   * Returns count of PENDING leave requests scoped to a manager's active direct reports.
   */
  async getPendingTeamLeaveCount(
    directReportIds: Types.ObjectId[],
  ): Promise<number> {
    return this.leaveRequestRepo.countPendingByEmployees(directReportIds);
  }
}
