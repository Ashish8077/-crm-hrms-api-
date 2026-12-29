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
import { WeeklyOffConfigRepository } from '../repositories/weekly-off-config.repository';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { PayrollPeriodRepository } from '../../payroll-periods/repositories/payroll-period.repository';
import { AttendanceRepository } from '../../attendance/repositories/attendance.repository';
import { EmployeeRepository } from '../../employees/repositories/employee.repository';
import { ATTENDANCE_CONSTANTS } from '../../attendance/constants/attendance.constant';
import { AttendanceCalculationUtil } from '../../attendance/utils/attendance-calculation.util';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { CreateWeeklyOffConfigDto } from '../dto/create-weekly-off-config.dto';
import { UpdateWeeklyOffConfigDto } from '../dto/update-weekly-off-config.dto';
import { ListWeeklyOffQueryDto } from '../dto/list-weekly-off-query.dto';
import { WeeklyOffDayDto } from '../dto/weekly-off-day.dto';
import {
  WeeklyOffConfigLean,
  WeeklyOffConfigMapper,
  WeeklyOffConfigResponse,
} from '../mappers/weekly-off-config.mapper';
import { WeeklyOffCalculationUtil } from '../utils/weekly-off-calculation.util';
import { WEEKLY_OFF_CONSTANTS } from '../constants/weekly-off.constant';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { ClientMetadata } from '../../../common/types/client-metadata.type';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';

export interface EffectiveWeeklyOffResult {
  isWeeklyOff: boolean;
  date: string;
  source: 'BRANCH_OVERRIDE' | 'COMPANY_DEFAULT' | 'SYSTEM_DEFAULT';
  configuration: WeeklyOffConfigResponse | null;
}

@Injectable()
export class WeeklyOffService {
  private readonly logger = new Logger(WeeklyOffService.name);

  constructor(
    private readonly weeklyOffRepository: WeeklyOffConfigRepository,
    private readonly branchRepository: BranchRepository,
    private readonly auditLogsService: AuditLogsService,
    @InjectConnection() private readonly connection: Connection,
    @Optional()
    @Inject(forwardRef(() => PayrollPeriodRepository))
    private readonly payrollPeriodRepo?: PayrollPeriodRepository,
    @Optional()
    @Inject(forwardRef(() => AttendanceRepository))
    private readonly attendanceRepo?: AttendanceRepository,
    @Optional()
    private readonly employeeRepo?: EmployeeRepository,
  ) {}

  private validateDayRules(days: WeeklyOffDayDto[]): void {
    if (!days || days.length === 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'At least one weekly off day rule must be specified',
        HttpStatus.BAD_REQUEST,
      );
    }

    const seenDays = new Set<number>();
    for (const d of days) {
      if (seenDays.has(d.dayOfWeek)) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Duplicate dayOfWeek (${d.dayOfWeek}) specified in weekly off rules. Combine occurrences into a single entry.`,
          HttpStatus.BAD_REQUEST,
        );
      }
      seenDays.add(d.dayOfWeek);

      if (d.occurrences) {
        for (const occ of d.occurrences) {
          if (!Number.isInteger(occ) || occ < 1 || occ > 5) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              `Invalid occurrence (${occ}) in weekly off rule for day ${d.dayOfWeek}. Must be between 1 and 5.`,
              HttpStatus.BAD_REQUEST,
            );
          }
        }
      }
    }
  }

  private async validateBranch(
    branchId?: string | Types.ObjectId | null,
  ): Promise<Types.ObjectId | null> {
    if (!branchId || branchId === 'null' || branchId === 'company') {
      return null;
    }

    const objectId =
      typeof branchId === 'string' ? new Types.ObjectId(branchId) : branchId;

    const branch = await this.branchRepository.findById(objectId);
    if (!branch || branch.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Specified branch does not exist',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!branch.isActive) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot assign weekly off configuration to an inactive branch',
        HttpStatus.BAD_REQUEST,
      );
    }

    return objectId;
  }

  private shiftCalendarDate(dateStr: string, deltaDays: number): string {
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
    return dt.toISOString().slice(0, 10);
  }

  private areDayRulesEqual(
    a?: Array<{ dayOfWeek: number; occurrences?: number[] }> | null,
    b?: Array<{ dayOfWeek: number; occurrences?: number[] }> | null,
  ): boolean {
    const listA = a ?? [];
    const listB = b ?? [];
    if (listA.length !== listB.length) return false;
    const norm = (
      items: Array<{ dayOfWeek: number; occurrences?: number[] }>,
    ) =>
      [...items]
        .sort((x, y) => x.dayOfWeek - y.dayOfWeek)
        .map((item) => ({
          dayOfWeek: item.dayOfWeek,
          occurrences: [...(item.occurrences ?? [1, 2, 3, 4, 5])].sort(
            (x, y) => x - y,
          ),
        }));
    const na = norm(listA);
    const nb = norm(listB);
    return na.every(
      (item, idx) =>
        item.dayOfWeek === nb[idx].dayOfWeek &&
        item.occurrences.length === nb[idx].occurrences.length &&
        item.occurrences.every((v, i) => v === nb[idx].occurrences[i]),
    );
  }

  /**
   * Computes the minimal affected date ranges [startDate, endDate] where a weekly-off
   * update actually alters effective behavior, avoiding false lock blocks on closed historical ranges.
   */
  private computeAffectedUpdateRanges(
    existing: WeeklyOffConfigLean,
    next: {
      days: Array<{ dayOfWeek: number; occurrences: number[] }>;
      effectiveFrom: string;
      effectiveTo: string | null;
      isActive: boolean;
    },
  ): Array<[string, string]> {
    if (!existing.isActive && !next.isActive) {
      return [];
    }

    const oldFrom = existing.effectiveFrom;
    const oldEnd = existing.effectiveTo ?? '9999-12-31';
    const newFrom = next.effectiveFrom;
    const newEnd = next.effectiveTo ?? '9999-12-31';

    if (
      existing.isActive !== next.isActive ||
      !this.areDayRulesEqual(existing.days, next.days)
    ) {
      return [
        [oldFrom, oldEnd],
        [newFrom, newEnd],
      ];
    }

    const ranges: Array<[string, string]> = [];
    if (newFrom > oldFrom) {
      const removedEnd = this.shiftCalendarDate(newFrom, -1);
      if (oldFrom <= removedEnd) {
        ranges.push([oldFrom, removedEnd]);
      }
    } else if (newFrom < oldFrom) {
      const addedEnd = this.shiftCalendarDate(oldFrom, -1);
      if (newFrom <= addedEnd) {
        ranges.push([newFrom, addedEnd]);
      }
    }

    if (newEnd < oldEnd) {
      const removedStart = this.shiftCalendarDate(newEnd, 1);
      if (removedStart <= oldEnd) {
        ranges.push([removedStart, oldEnd]);
      }
    } else if (newEnd > oldEnd) {
      const addedStart = this.shiftCalendarDate(oldEnd, 1);
      if (addedStart <= newEnd) {
        ranges.push([addedStart, newEnd]);
      }
    }

    return ranges;
  }

  private async assertNoLockedPayrollForRanges(
    ranges: Array<[string, string]>,
    actionDescription: string,
    session?: ClientSession,
  ): Promise<void> {
    if (
      ranges.length === 0 ||
      !this.payrollPeriodRepo ||
      typeof this.payrollPeriodRepo.findLockedOverlappingPeriod !== 'function'
    ) {
      return;
    }

    for (const [startDate, endDate] of ranges) {
      const lockedPeriod =
        await this.payrollPeriodRepo.findLockedOverlappingPeriod(
          startDate,
          endDate,
          session,
        );
      if (lockedPeriod) {
        throw new AppError(
          ErrorCode.CONCURRENT_MODIFICATION,
          `Cannot ${actionDescription}: affected effective dates (${startDate} to ${endDate === '9999-12-31' ? 'ongoing' : endDate}) overlap locked payroll period '${lockedPeriod.periodCode}' (${lockedPeriod.status}).`,
          HttpStatus.CONFLICT,
        );
      }
    }
  }

  private async resolvePriorEffectiveIsWeeklyOff(
    date: string,
    branchId: Types.ObjectId | null,
    excludeId?: Types.ObjectId,
  ): Promise<boolean> {
    if (branchId) {
      const branchCfg = await this.weeklyOffRepository.findEffectiveConfig(
        date,
        branchId,
      );
      if (
        branchCfg &&
        (!excludeId || branchCfg._id.toString() !== excludeId.toString())
      ) {
        return WeeklyOffCalculationUtil.isDateWeeklyOff(date, branchCfg.days);
      }
    }

    const companyCfg = await this.weeklyOffRepository.findEffectiveConfig(
      date,
      null,
    );
    if (
      companyCfg &&
      (!excludeId || companyCfg._id.toString() !== excludeId.toString())
    ) {
      return WeeklyOffCalculationUtil.isDateWeeklyOff(date, companyCfg.days);
    }

    return WeeklyOffCalculationUtil.isDateWeeklyOff(
      date,
      WEEKLY_OFF_CONSTANTS.DEFAULT_WEEKLY_OFF_DAYS,
    );
  }

  private async assertNoHistoricalAttendanceConflict(
    ranges: Array<[string, string]>,
    branchId: Types.ObjectId | null,
    evaluateDateChanged: (date: string) => Promise<boolean>,
    actionDescription: string,
    session?: ClientSession,
  ): Promise<void> {
    if (
      ranges.length === 0 ||
      !this.attendanceRepo ||
      typeof this.attendanceRepo.findFinalizedDatesInRange !== 'function'
    ) {
      return;
    }

    let timezone: string = ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;
    if (branchId) {
      const branch = await this.branchRepository.findById(branchId, session);
      if (branch?.timezone) {
        timezone = branch.timezone;
      }
    }
    const todayStr = AttendanceCalculationUtil.getAttendanceDateString(
      new Date(),
      timezone,
    );

    const historicalRanges = ranges
      .map(([start, end]): [string, string] => [
        start,
        end < todayStr ? end : todayStr,
      ])
      .filter(([start, end]) => start <= end);

    if (historicalRanges.length === 0) {
      return;
    }

    let employeeIds: Types.ObjectId[] | undefined;
    if (
      branchId &&
      this.employeeRepo &&
      typeof this.employeeRepo.findIdsByFilter === 'function'
    ) {
      employeeIds = await this.employeeRepo.findIdsByFilter({
        branchId: branchId.toString(),
      });
      if (employeeIds.length === 0) {
        return;
      }
    }

    for (const [startDate, endDate] of historicalRanges) {
      const finalizedDates =
        await this.attendanceRepo.findFinalizedDatesInRange(
          startDate,
          endDate,
          employeeIds,
          session,
        );
      for (const dateStr of finalizedDates) {
        if (await evaluateDateChanged(dateStr)) {
          throw new AppError(
            ErrorCode.CONCURRENT_MODIFICATION,
            `Cannot ${actionDescription}: finalized historical attendance already exists on ${dateStr} where the weekly off status would change. Reconcile affected attendance records instead of retroactively altering finalized dates.`,
            HttpStatus.CONFLICT,
          );
        }
      }
    }
  }

  async create(
    dto: CreateWeeklyOffConfigDto,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<WeeklyOffConfigResponse> {
    this.validateDayRules(dto.days);

    if (dto.effectiveTo && dto.effectiveTo < dto.effectiveFrom) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'effectiveTo cannot be earlier than effectiveFrom',
        HttpStatus.BAD_REQUEST,
      );
    }

    const branchObjectId = await this.validateBranch(dto.branchId);
    const isActive = dto.isActive ?? true;

    // Check conflict if activating
    if (isActive) {
      const conflict = await this.weeklyOffRepository.findOverlappingConfig({
        branchId: branchObjectId,
        effectiveFrom: dto.effectiveFrom,
        effectiveTo: dto.effectiveTo ?? null,
      });

      if (conflict) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `An active weekly off configuration '${conflict.name}' already overlaps with effective dates [${conflict.effectiveFrom} to ${conflict.effectiveTo ?? 'ongoing'}] for this scope.`,
          HttpStatus.CONFLICT,
        );
      }
    }

    const normalizedDays = dto.days.map((d) => ({
      dayOfWeek: d.dayOfWeek,
      occurrences:
        d.occurrences && d.occurrences.length > 0
          ? Array.from(new Set(d.occurrences)).sort((a, b) => a - b)
          : [1, 2, 3, 4, 5],
    }));

    let created: WeeklyOffConfigLean;
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        if (isActive) {
          const affectedRanges: Array<[string, string]> = [
            [dto.effectiveFrom, dto.effectiveTo ?? '9999-12-31'],
          ];
          await this.assertNoLockedPayrollForRanges(
            affectedRanges,
            'create weekly off configuration',
            session,
          );
          await this.assertNoHistoricalAttendanceConflict(
            affectedRanges,
            branchObjectId,
            async (dStr) => {
              const priorOff = await this.resolvePriorEffectiveIsWeeklyOff(
                dStr,
                branchObjectId,
              );
              const nextOff = WeeklyOffCalculationUtil.isDateWeeklyOff(
                dStr,
                normalizedDays,
              );
              return priorOff !== nextOff;
            },
            'create weekly off configuration',
            session,
          );

          const conflict = await this.weeklyOffRepository.findOverlappingConfig(
            {
              branchId: branchObjectId,
              effectiveFrom: dto.effectiveFrom,
              effectiveTo: dto.effectiveTo ?? null,
              session,
            },
          );

          if (conflict) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              `An active weekly off configuration '${conflict.name}' already overlaps with effective dates [${conflict.effectiveFrom} to ${conflict.effectiveTo ?? 'ongoing'}] for this scope.`,
              HttpStatus.CONFLICT,
            );
          }
        }

        created = await this.weeklyOffRepository.create(
          {
            name: dto.name.trim(),
            description: dto.description?.trim() ?? null,
            branchId: branchObjectId,
            days: normalizedDays,
            effectiveFrom: dto.effectiveFrom,
            effectiveTo: dto.effectiveTo ?? null,
            isActive,
            createdBy: actorId,
            updatedBy: actorId,
          },
          session,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.WEEKLY_OFF_CONFIG_CREATED,
            targetId: created._id,
            targetModel: AuditTargetModel.WEEKLY_OFF_CONFIG,
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
            details: {
              name: created.name,
              branchId: branchObjectId
                ? branchObjectId.toString()
                : 'company-wide',
              effectiveFrom: created.effectiveFrom,
              effectiveTo: created.effectiveTo,
              isActive: created.isActive,
            },
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }

    return WeeklyOffConfigMapper.toResponse(created!);
  }

  async list(
    query: ListWeeklyOffQueryDto,
  ): Promise<PaginatedResult<WeeklyOffConfigResponse>> {
    let branchFilter: Types.ObjectId | null | 'company' | undefined = undefined;

    if (query.branchId !== undefined) {
      if (
        query.branchId === 'null' ||
        query.branchId === 'company' ||
        query.branchId === ''
      ) {
        branchFilter = 'company';
      } else if (Types.ObjectId.isValid(query.branchId)) {
        branchFilter = new Types.ObjectId(query.branchId);
      } else {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Invalid branchId filter format',
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    const paginated = await this.weeklyOffRepository.findPaginated({
      branchId: branchFilter,
      isActive: query.isActive,
      page: query.page,
      limit: query.limit,
    });

    return WeeklyOffConfigMapper.toPaginatedResponse(paginated);
  }

  async getById(id: Types.ObjectId | string): Promise<WeeklyOffConfigResponse> {
    const config = await this.weeklyOffRepository.findById(id);
    if (!config) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Weekly off configuration not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return WeeklyOffConfigMapper.toResponse(config);
  }

  async update(
    id: Types.ObjectId | string,
    dto: UpdateWeeklyOffConfigDto,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<WeeklyOffConfigResponse> {
    const existing = await this.weeklyOffRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Weekly off configuration not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (dto.days) {
      this.validateDayRules(dto.days);
    }

    const effectiveFrom = dto.effectiveFrom ?? existing.effectiveFrom;
    const effectiveTo =
      dto.effectiveTo !== undefined ? dto.effectiveTo : existing.effectiveTo;

    if (effectiveTo && effectiveTo < effectiveFrom) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'effectiveTo cannot be earlier than effectiveFrom',
        HttpStatus.BAD_REQUEST,
      );
    }

    const targetIsActive =
      dto.isActive !== undefined ? dto.isActive : existing.isActive;

    if (targetIsActive) {
      const conflict = await this.weeklyOffRepository.findOverlappingConfig({
        branchId: existing.branchId,
        effectiveFrom,
        effectiveTo: effectiveTo ?? null,
        excludeId: existing._id,
      });

      if (conflict) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `An active weekly off configuration '${conflict.name}' already overlaps with effective dates [${conflict.effectiveFrom} to ${conflict.effectiveTo ?? 'ongoing'}] for this scope.`,
          HttpStatus.CONFLICT,
        );
      }
    }

    const updatePayload: Partial<WeeklyOffConfigLean> = {
      updatedBy: actorId,
    };

    if (dto.name !== undefined) {
      updatePayload.name = dto.name.trim();
    }
    if (dto.description !== undefined) {
      updatePayload.description = dto.description?.trim() ?? null;
    }
    if (dto.days !== undefined) {
      updatePayload.days = dto.days.map((d) => ({
        dayOfWeek: d.dayOfWeek,
        occurrences:
          d.occurrences && d.occurrences.length > 0
            ? Array.from(new Set(d.occurrences)).sort((a, b) => a - b)
            : [1, 2, 3, 4, 5],
      }));
    }
    if (dto.effectiveFrom !== undefined) {
      updatePayload.effectiveFrom = dto.effectiveFrom;
    }
    if (dto.effectiveTo !== undefined) {
      updatePayload.effectiveTo = dto.effectiveTo;
    }
    if (dto.isActive !== undefined) {
      updatePayload.isActive = dto.isActive;
    }

    let updated: WeeklyOffConfigLean;
    const nextDays = updatePayload.days ?? existing.days;
    const affectedRanges = this.computeAffectedUpdateRanges(existing, {
      days: nextDays,
      effectiveFrom,
      effectiveTo: effectiveTo ?? null,
      isActive: targetIsActive,
    });

    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.assertNoLockedPayrollForRanges(
          affectedRanges,
          'update weekly off configuration',
          session,
        );
        await this.assertNoHistoricalAttendanceConflict(
          affectedRanges,
          existing.branchId,
          async (dStr) => {
            const oldInWindow =
              existing.isActive &&
              dStr >= existing.effectiveFrom &&
              (existing.effectiveTo === null || dStr <= existing.effectiveTo);
            const newInWindow =
              targetIsActive &&
              dStr >= effectiveFrom &&
              (!effectiveTo || dStr <= effectiveTo);
            const oldOff = oldInWindow
              ? WeeklyOffCalculationUtil.isDateWeeklyOff(dStr, existing.days)
              : await this.resolvePriorEffectiveIsWeeklyOff(
                  dStr,
                  existing.branchId,
                  existing._id,
                );
            const newOff = newInWindow
              ? WeeklyOffCalculationUtil.isDateWeeklyOff(dStr, nextDays)
              : await this.resolvePriorEffectiveIsWeeklyOff(
                  dStr,
                  existing.branchId,
                  existing._id,
                );
            return oldOff !== newOff;
          },
          'update weekly off configuration',
          session,
        );

        if (targetIsActive) {
          const conflict = await this.weeklyOffRepository.findOverlappingConfig(
            {
              branchId: existing.branchId,
              effectiveFrom,
              effectiveTo: effectiveTo ?? null,
              excludeId: existing._id,
              session,
            },
          );

          if (conflict) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              `An active weekly off configuration '${conflict.name}' already overlaps with effective dates [${conflict.effectiveFrom} to ${conflict.effectiveTo ?? 'ongoing'}] for this scope.`,
              HttpStatus.CONFLICT,
            );
          }
        }

        updated = (await this.weeklyOffRepository.update(
          existing._id,
          updatePayload,
          session,
        ))!;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.WEEKLY_OFF_CONFIG_UPDATED,
            targetId: existing._id,
            targetModel: AuditTargetModel.WEEKLY_OFF_CONFIG,
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
            details: {
              previous: {
                name: existing.name,
                effectiveFrom: existing.effectiveFrom,
                effectiveTo: existing.effectiveTo,
                isActive: existing.isActive,
              },
              updated: {
                name: updated.name,
                effectiveFrom: updated.effectiveFrom,
                effectiveTo: updated.effectiveTo,
                isActive: updated.isActive,
              },
            },
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }

    return WeeklyOffConfigMapper.toResponse(updated!);
  }

  async updateStatus(
    id: Types.ObjectId | string,
    isActive: boolean,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<WeeklyOffConfigResponse> {
    const existing = await this.weeklyOffRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Weekly off configuration not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (existing.isActive === isActive) {
      return WeeklyOffConfigMapper.toResponse(existing);
    }

    if (isActive && existing.branchId) {
      await this.validateBranch(existing.branchId);
    }

    if (isActive) {
      const conflict = await this.weeklyOffRepository.findOverlappingConfig({
        branchId: existing.branchId,
        effectiveFrom: existing.effectiveFrom,
        effectiveTo: existing.effectiveTo ?? null,
        excludeId: existing._id,
      });

      if (conflict) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Cannot activate configuration: overlaps with active configuration '${conflict.name}' [${conflict.effectiveFrom} to ${conflict.effectiveTo ?? 'ongoing'}].`,
          HttpStatus.CONFLICT,
        );
      }
    }

    let updated: WeeklyOffConfigLean;
    const affectedRanges: Array<[string, string]> = [
      [existing.effectiveFrom, existing.effectiveTo ?? '9999-12-31'],
    ];
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.assertNoLockedPayrollForRanges(
          affectedRanges,
          `${isActive ? 'activate' : 'deactivate'} weekly off configuration`,
          session,
        );
        await this.assertNoHistoricalAttendanceConflict(
          affectedRanges,
          existing.branchId,
          async (dStr) => {
            const fallbackOff = await this.resolvePriorEffectiveIsWeeklyOff(
              dStr,
              existing.branchId,
              existing._id,
            );
            const activeOff = WeeklyOffCalculationUtil.isDateWeeklyOff(
              dStr,
              existing.days,
            );
            return fallbackOff !== activeOff;
          },
          `${isActive ? 'activate' : 'deactivate'} weekly off configuration`,
          session,
        );

        if (isActive) {
          const conflict = await this.weeklyOffRepository.findOverlappingConfig(
            {
              branchId: existing.branchId,
              effectiveFrom: existing.effectiveFrom,
              effectiveTo: existing.effectiveTo ?? null,
              excludeId: existing._id,
              session,
            },
          );

          if (conflict) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              `Cannot activate configuration: overlaps with active configuration '${conflict.name}' [${conflict.effectiveFrom} to ${conflict.effectiveTo ?? 'ongoing'}].`,
              HttpStatus.CONFLICT,
            );
          }
        }

        updated = (await this.weeklyOffRepository.update(
          existing._id,
          { isActive, updatedBy: actorId },
          session,
        ))!;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.WEEKLY_OFF_CONFIG_STATUS_CHANGED,
            targetId: existing._id,
            targetModel: AuditTargetModel.WEEKLY_OFF_CONFIG,
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
            details: {
              name: existing.name,
              previousStatus: existing.isActive,
              newStatus: isActive,
            },
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }

    return WeeklyOffConfigMapper.toResponse(updated!);
  }

  async delete(
    id: Types.ObjectId | string,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<void> {
    const existing = await this.weeklyOffRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Weekly off configuration not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const affectedRanges: Array<[string, string]> = existing.isActive
      ? [[existing.effectiveFrom, existing.effectiveTo ?? '9999-12-31']]
      : [];

    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.assertNoLockedPayrollForRanges(
          affectedRanges,
          'delete weekly off configuration',
          session,
        );
        await this.assertNoHistoricalAttendanceConflict(
          affectedRanges,
          existing.branchId,
          async (dStr) => {
            const fallbackOff = await this.resolvePriorEffectiveIsWeeklyOff(
              dStr,
              existing.branchId,
              existing._id,
            );
            const activeOff = WeeklyOffCalculationUtil.isDateWeeklyOff(
              dStr,
              existing.days,
            );
            return fallbackOff !== activeOff;
          },
          'delete weekly off configuration',
          session,
        );

        await this.weeklyOffRepository.softDelete(
          existing._id,
          actorId,
          session,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.WEEKLY_OFF_CONFIG_DELETED,
            targetId: existing._id,
            targetModel: AuditTargetModel.WEEKLY_OFF_CONFIG,
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
            details: {
              name: existing.name,
              branchId: existing.branchId
                ? existing.branchId.toString()
                : 'company-wide',
            },
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }
  }

  async getEffectiveConfig(
    date: string,
    branchId?: Types.ObjectId | string | null,
  ): Promise<EffectiveWeeklyOffResult> {
    let branchObjectId: Types.ObjectId | null = null;
    if (branchId && Types.ObjectId.isValid(branchId.toString())) {
      branchObjectId =
        typeof branchId === 'string' ? new Types.ObjectId(branchId) : branchId;
    }

    // 1. Check branch-level override
    if (branchObjectId) {
      const branchConfig = await this.weeklyOffRepository.findEffectiveConfig(
        date,
        branchObjectId,
      );
      if (branchConfig) {
        const isOff = WeeklyOffCalculationUtil.isDateWeeklyOff(
          date,
          branchConfig.days,
        );
        return {
          isWeeklyOff: isOff,
          date,
          source: 'BRANCH_OVERRIDE',
          configuration: WeeklyOffConfigMapper.toResponse(branchConfig),
        };
      }
    }

    // 2. Check company-wide default
    const companyConfig = await this.weeklyOffRepository.findEffectiveConfig(
      date,
      null,
    );
    if (companyConfig) {
      const isOff = WeeklyOffCalculationUtil.isDateWeeklyOff(
        date,
        companyConfig.days,
      );
      return {
        isWeeklyOff: isOff,
        date,
        source: 'COMPANY_DEFAULT',
        configuration: WeeklyOffConfigMapper.toResponse(companyConfig),
      };
    }

    // 3. Fallback to system default (Every Sunday)
    const isOff = WeeklyOffCalculationUtil.isDateWeeklyOff(
      date,
      WEEKLY_OFF_CONSTANTS.DEFAULT_WEEKLY_OFF_DAYS,
    );
    return {
      isWeeklyOff: isOff,
      date,
      source: 'SYSTEM_DEFAULT',
      configuration: null,
    };
  }

  async isWeeklyOff(
    date: string,
    branchId?: Types.ObjectId | string | null,
  ): Promise<boolean> {
    const result = await this.getEffectiveConfig(date, branchId);
    return result.isWeeklyOff;
  }

  /**
   * Evaluates weekly-off status across multiple `(branchId, dateStr)` pairs using a
   * single batched repository query and resolving branch override -> company default ->
   * system default in memory identically to `getEffectiveConfig`.
   */
  async evaluateWeeklyOffsForBranchDates(
    branchDates: ReadonlyArray<{
      key: string;
      branchId?: Types.ObjectId | string | null;
      dateStr: string;
    }>,
  ): Promise<Map<string, boolean>> {
    const result = new Map<string, boolean>();
    if (branchDates.length === 0) {
      return result;
    }

    let minDate = branchDates[0].dateStr;
    let maxDate = branchDates[0].dateStr;
    for (const entry of branchDates) {
      if (entry.dateStr < minDate) minDate = entry.dateStr;
      if (entry.dateStr > maxDate) maxDate = entry.dateStr;
    }

    const activeConfigs =
      await this.weeklyOffRepository.findActiveEffectiveInRange(
        minDate,
        maxDate,
      );

    const companyConfigs: WeeklyOffConfigLean[] = [];
    const branchConfigsById = new Map<string, WeeklyOffConfigLean[]>();
    for (const cfg of activeConfigs) {
      if (!cfg.branchId) {
        companyConfigs.push(cfg);
      } else {
        const bIdStr = cfg.branchId.toString();
        const existingList = branchConfigsById.get(bIdStr);
        if (existingList) {
          existingList.push(cfg);
        } else {
          branchConfigsById.set(bIdStr, [cfg]);
        }
      }
    }

    const findMatchedConfig = (
      configs: WeeklyOffConfigLean[] | undefined,
      dateStr: string,
    ): WeeklyOffConfigLean | undefined =>
      configs?.find(
        (cfg) =>
          cfg.effectiveFrom <= dateStr &&
          (cfg.effectiveTo === null ||
            cfg.effectiveTo === undefined ||
            cfg.effectiveTo >= dateStr),
      );

    for (const entry of branchDates) {
      const normalizedBranchId =
        entry.branchId && Types.ObjectId.isValid(entry.branchId.toString())
          ? entry.branchId.toString()
          : null;

      const matchedBranchCfg = normalizedBranchId
        ? findMatchedConfig(
            branchConfigsById.get(normalizedBranchId),
            entry.dateStr,
          )
        : undefined;
      const matchedCompanyCfg = matchedBranchCfg
        ? undefined
        : findMatchedConfig(companyConfigs, entry.dateStr);

      const rules =
        matchedBranchCfg?.days ??
        matchedCompanyCfg?.days ??
        WEEKLY_OFF_CONSTANTS.DEFAULT_WEEKLY_OFF_DAYS;

      result.set(
        entry.key,
        WeeklyOffCalculationUtil.isDateWeeklyOff(entry.dateStr, rules),
      );
    }

    return result;
  }

  /**
   * Evaluates all calendar dates in a date range [startDate, endDate] and returns
   * a Set of dates (YYYY-MM-DD) that are configured weekly offs for the specified branch.
   * Uses a single batch repository query and resolves branch -> company -> system fallback in memory.
   */
  async getWeeklyOffDatesForRange(
    startDate: string,
    endDate: string,
    branchId?: Types.ObjectId | string | null,
  ): Promise<Set<string>> {
    const weeklyOffDates = new Set<string>();
    const dates = this.enumerateDateRange(startDate, endDate);
    if (dates.length === 0) {
      return weeklyOffDates;
    }

    let branchObjectId: Types.ObjectId | null = null;
    if (branchId && Types.ObjectId.isValid(branchId.toString())) {
      branchObjectId =
        typeof branchId === 'string' ? new Types.ObjectId(branchId) : branchId;
    }

    const activeConfigs =
      await this.weeklyOffRepository.findActiveEffectiveInRange(
        startDate,
        endDate,
      );

    const branchConfigs: WeeklyOffConfigLean[] = [];
    const companyConfigs: WeeklyOffConfigLean[] = [];
    const branchIdStr = branchObjectId?.toString() ?? null;

    for (const cfg of activeConfigs) {
      if (!cfg.branchId) {
        companyConfigs.push(cfg);
      } else if (branchIdStr && cfg.branchId.toString() === branchIdStr) {
        branchConfigs.push(cfg);
      }
    }

    for (const dStr of dates) {
      const matchedBranchCfg = branchConfigs.find(
        (cfg) =>
          cfg.effectiveFrom <= dStr &&
          (cfg.effectiveTo === null ||
            cfg.effectiveTo === undefined ||
            cfg.effectiveTo >= dStr),
      );
      const matchedCompanyCfg = matchedBranchCfg
        ? undefined
        : companyConfigs.find(
            (cfg) =>
              cfg.effectiveFrom <= dStr &&
              (cfg.effectiveTo === null ||
                cfg.effectiveTo === undefined ||
                cfg.effectiveTo >= dStr),
          );

      const rules =
        matchedBranchCfg?.days ??
        matchedCompanyCfg?.days ??
        WEEKLY_OFF_CONSTANTS.DEFAULT_WEEKLY_OFF_DAYS;

      if (WeeklyOffCalculationUtil.isDateWeeklyOff(dStr, rules)) {
        weeklyOffDates.add(dStr);
      }
    }

    return weeklyOffDates;
  }

  private enumerateDateRange(startDate: string, endDate: string): string[] {
    const [sY, sM, sD] = startDate.split('-').map(Number);
    const [eY, eM, eD] = endDate.split('-').map(Number);
    const cur = new Date(Date.UTC(sY, sM - 1, sD));
    const end = new Date(Date.UTC(eY, eM - 1, eD));
    const result: string[] = [];

    while (cur <= end) {
      result.push(cur.toISOString().slice(0, 10));
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    return result;
  }
}
