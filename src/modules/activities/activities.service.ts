import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import type { Response } from 'express';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { PaginatedResult } from '../../common/pagination/types/pagination.types';
import { buildCsvDocument } from '../../common/utils/csv-export.util';
import { DataScopeService } from '../dashboard/services/data-scope.service';
import { DataScope } from '../dashboard/types/data-scope.types';
import { DASHBOARD_DEALS_EPOCH_KEY } from '../dashboard/constants/dashboard-cache.constant';
import { RedisService } from '../../common/redis/redis.service';
import { isEntityWithinDataScope } from '../dashboard/services/hierarchy-scope.helper';
import { AuthorizationService } from '../authorization/authorization.service';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import { UserStatus } from '../users/constants/user-status.constant';
import {
  CrmActivityLean,
  CrmActivityRepository,
} from '../../common/repositories/crm-activity.repository';
import {
  ActivityEntityType,
  ActivityType,
  CallStatus,
  FollowUpStatus,
  MeetingStatus,
} from '../../common/schemas/crm-activity.schema';
import {
  AuditAction,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuthenticatedUser } from '../auth/types/auth-request.type';
import { CompanyRepository } from '../companies/repositories/company.repository';
import { ContactRepository } from '../contacts/repositories/contact.repository';
import { DealRepository } from '../deals/repositories/deal.repository';
import { EmployeeRepository } from '../employees/repositories/employee.repository';
import { LeadRepository } from '../leads/repositories/lead.repository';
import { RoleRepository } from '../roles/repositories/role.repository';
import { SystemRole } from '../roles/constants/role.constant';
import { UserRepository } from '../users/repositories/user.repository';
import { TaskRelatedEntityType } from '../tasks/schemas/task.schema';
import { TaskRepository } from '../tasks/repositories/task.repository';
import { TasksService } from '../tasks/tasks.service';
import { ACTIVITY_CALENDAR_MAX_DAYS } from './activities.constants';
import { ActivityCalendarQueryDto } from './dto/activity-calendar-query.dto';
import { ListActivitiesQueryDto } from './dto/list-activities-query.dto';
import { LogActivityDto } from './dto/log-activity.dto';
import { RecordActivityOutcomeDto } from './dto/record-activity-outcome.dto';
import { UpdateActivityDto } from './dto/update-activity.dto';
import { ActivityMapper, ActivityResponse } from './mappers/activity.mapper';
import { TaskResponse } from '../tasks/mappers/task.mapper';

@Injectable()
export class ActivitiesService {
  private readonly logger = new Logger(ActivitiesService.name);

  constructor(
    private readonly crmActivityRepository: CrmActivityRepository,
    private readonly tasksService: TasksService,
    private readonly taskRepository: TaskRepository,
    private readonly leadRepository: LeadRepository,
    private readonly contactRepository: ContactRepository,
    private readonly companyRepository: CompanyRepository,
    private readonly dealRepository: DealRepository,
    private readonly userRepository: UserRepository,
    private readonly roleRepository: RoleRepository,
    private readonly employeeRepository: EmployeeRepository,
    private readonly auditLogsService: AuditLogsService,
    @InjectConnection() private readonly connection: Connection,
    @Optional() private readonly dataScopeService?: DataScopeService,
    @Optional() private readonly authorizationService?: AuthorizationService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  private async bumpAnalyticsEpoch(): Promise<void> {
    if (typeof this.redisService?.incr !== 'function') return;
    try {
      await this.redisService.incr(DASHBOARD_DEALS_EPOCH_KEY);
    } catch {
      // Fail-open cache epoch bump
    }
  }

  private async isUserAdmin(userId: Types.ObjectId): Promise<boolean> {
    const user = await this.userRepository.findById(userId);
    if (!user || !user.roleIds?.length) return false;
    const activeRoles = await this.roleRepository.findActiveByIds(user.roleIds);
    return activeRoles.some(
      (r) =>
        r.key === (SystemRole.SUPER_ADMIN as string) ||
        r.key === (SystemRole.ADMIN as string),
    );
  }

  private async isUserManager(userId: Types.ObjectId): Promise<boolean> {
    const user = await this.userRepository.findById(userId);
    if (!user || !user.roleIds?.length) return false;
    const activeRoles = await this.roleRepository.findActiveByIds(user.roleIds);
    const crmManagementRoleKeys = new Set<string>([
      SystemRole.SUPER_ADMIN,
      SystemRole.ADMIN,
      'business-head',
      SystemRole.SALES_HEAD,
      SystemRole.SALES_MANAGER,
    ]);
    return activeRoles.some((r) => crmManagementRoleKeys.has(r.key));
  }

  private async buildAccessFilter(
    user: AuthenticatedUser,
  ): Promise<Record<string, unknown>> {
    if (this.dataScopeService) {
      const scope = await this.dataScopeService.resolveCallerDataScope(user);
      if (scope.ownerIds.length === 0) {
        return { performedBy: { $in: [] } };
      }
      if (scope.scopeLevel === 'ORGANIZATION') {
        return {};
      }
      return { performedBy: { $in: scope.ownerIds } };
    }

    const isAdmin = await this.isUserAdmin(user.userId);
    if (isAdmin) {
      return {};
    }
    return { performedBy: user.userId };
  }

  private async verifyActivityAccess(
    activity: CrmActivityLean,
    user: AuthenticatedUser,
  ): Promise<void> {
    if (this.dataScopeService) {
      const scope = await this.dataScopeService.resolveCallerDataScope(user);
      if (scope.ownerIds.length === 0) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'You do not have access to this activity record',
          HttpStatus.FORBIDDEN,
        );
      }
      if (scope.scopeLevel === 'ORGANIZATION') {
        return;
      }
      if (
        activity.performedBy &&
        scope.ownerIds.some((id) => id.equals(activity.performedBy))
      ) {
        return;
      }
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You do not have access to this activity record',
        HttpStatus.FORBIDDEN,
      );
    }

    const isAdmin = await this.isUserAdmin(user.userId);
    if (isAdmin) return;

    if (activity.performedBy?.toString() === user.userId.toString()) {
      return;
    }

    throw new AppError(
      ErrorCode.FORBIDDEN,
      'You do not have access to this activity record',
      HttpStatus.FORBIDDEN,
    );
  }

  private combineClauses(
    ...clauses: Array<Record<string, unknown> | undefined>
  ): Record<string, unknown> {
    const valid = clauses.filter((c): c is Record<string, unknown> =>
      Boolean(c && Object.keys(c).length > 0),
    );
    if (valid.length === 0) return {};
    if (valid.length === 1) return valid[0];
    return { $and: valid };
  }

  private async normalizeCallerContext(
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<{ actorId: Types.ObjectId; caller: AuthenticatedUser }> {
    if (
      actorOrCaller instanceof Types.ObjectId ||
      typeof actorOrCaller === 'string'
    ) {
      const actorId = new Types.ObjectId(actorOrCaller);
      const userDoc = await this.userRepository.findById(actorId, session);
      return {
        actorId,
        caller: {
          userId: actorId,
          sessionId: actorId,
          roleIds: userDoc?.roleIds ?? [],
        },
      };
    }

    const actorId = new Types.ObjectId(actorOrCaller.userId);
    if (!actorOrCaller.roleIds || actorOrCaller.roleIds.length === 0) {
      const userDoc = await this.userRepository.findById(actorId, session);
      return {
        actorId,
        caller: {
          ...actorOrCaller,
          userId: actorId,
          roleIds: userDoc?.roleIds ?? [],
        },
      };
    }
    return {
      actorId,
      caller: { ...actorOrCaller, userId: actorId },
    };
  }

  private async resolveScopeContext(
    user: AuthenticatedUser,
  ): Promise<{ scope: DataScope } | null> {
    if (!this.dataScopeService) return null;
    const scope = await this.dataScopeService.resolveCallerDataScope(user);
    return { scope };
  }

  private isEntityWithinScope(
    entity: {
      ownerId?: Types.ObjectId | string | null;
      assignedTo?: Types.ObjectId | string | null;
      createdBy?: Types.ObjectId | string | null;
    },
    scope: DataScope,
  ): boolean {
    return isEntityWithinDataScope(entity, scope);
  }

  private async validateActiveScopedUserIds(
    rawIds: Array<string | Types.ObjectId>,
    scope: DataScope | undefined,
    fieldName: string,
  ): Promise<Types.ObjectId[]> {
    const unique: Types.ObjectId[] = [];
    const seen = new Set<string>();
    for (const raw of rawIds) {
      const idStr = raw.toString();
      if (!Types.ObjectId.isValid(idStr)) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Invalid ${fieldName} user ID format`,
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!seen.has(idStr)) {
        seen.add(idStr);
        unique.push(new Types.ObjectId(idStr));
      }
    }

    for (const uid of unique) {
      const userDoc = await this.userRepository.findById(uid);
      if (
        !userDoc ||
        userDoc.deletedAt ||
        (userDoc.status && userDoc.status !== UserStatus.ACTIVE)
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `${fieldName} contains an inactive or non-existent user`,
          HttpStatus.BAD_REQUEST,
        );
      }
      if (
        scope &&
        scope.scopeLevel !== 'ORGANIZATION' &&
        !scope.ownerIds.some((id) => id.equals(uid))
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          `${fieldName} references a user outside your authorized scope`,
          HttpStatus.FORBIDDEN,
        );
      }
    }

    return unique;
  }

  private async validateParentEntity(
    entityType: ActivityEntityType,
    entityId: Types.ObjectId,
    session?: ClientSession,
    scope?: DataScope,
  ): Promise<void> {
    let entityRecord: {
      ownerId?: Types.ObjectId | string | null;
      assignedTo?: Types.ObjectId | string | null;
      createdBy?: Types.ObjectId | string | null;
    } | null = null;

    switch (entityType) {
      case ActivityEntityType.LEAD: {
        entityRecord = await this.leadRepository.findById(entityId, session);
        break;
      }
      case ActivityEntityType.CONTACT: {
        entityRecord = await this.contactRepository.findById(entityId, session);
        break;
      }
      case ActivityEntityType.COMPANY: {
        entityRecord = await this.companyRepository.findById(entityId, session);
        break;
      }
      case ActivityEntityType.DEAL: {
        entityRecord = await this.dealRepository.findById(entityId, session);
        break;
      }
      case ActivityEntityType.TASK: {
        entityRecord = await this.taskRepository.findById(entityId, session);
        break;
      }
      default:
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Invalid entity type: ${String(entityType)}`,
          HttpStatus.BAD_REQUEST,
        );
    }

    if (!entityRecord) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        `Target CRM ${entityType} entity not found`,
        HttpStatus.NOT_FOUND,
      );
    }

    if (scope && !this.isEntityWithinScope(entityRecord, scope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Target CRM ${entityType} entity is outside your authorized data scope`,
        HttpStatus.FORBIDDEN,
      );
    }
  }

  async logActivity(
    dto: LogActivityDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
  ): Promise<ActivityResponse> {
    const { actorId, caller } =
      await this.normalizeCallerContext(actorOrCaller);
    const scopeCtx = await this.resolveScopeContext(caller);
    const entityId = new Types.ObjectId(dto.entityId);

    await this.validateParentEntity(
      dto.entityType,
      entityId,
      undefined,
      scopeCtx?.scope,
    );

    const activityDate = dto.activityDate
      ? new Date(dto.activityDate)
      : new Date();
    const performerEmp = await this.employeeRepository.findByUserId(actorId);

    const resolvedOrganizerId = dto.organizerId
      ? (
          await this.validateActiveScopedUserIds(
            [dto.organizerId],
            scopeCtx?.scope,
            'organizerId',
          )
        )[0]
      : actorId;

    const resolvedAttendeeIds = await this.validateActiveScopedUserIds(
      dto.internalAttendeeIds ?? [],
      scopeCtx?.scope,
      'internalAttendeeIds',
    );

    const activityData = {
      entityType: dto.entityType,
      entityId,
      type: dto.type,
      subject: dto.subject.trim(),
      description: dto.description?.trim() ?? null,
      activityDate,
      durationMinutes: dto.durationMinutes ?? 0,
      outcome: dto.outcome ?? null,
      performedBy: actorId,
      teamId: performerEmp?.teamId ?? null,
      callDirection: dto.callDirection ?? null,
      callStatus: dto.callStatus ?? null,
      phoneNumber: dto.phoneNumber?.trim() ?? null,
      meetingType: dto.meetingType ?? null,
      meetingStatus: dto.meetingStatus ?? null,
      scheduledStartAt: dto.scheduledStartAt
        ? new Date(dto.scheduledStartAt)
        : null,
      scheduledEndAt: dto.scheduledEndAt ? new Date(dto.scheduledEndAt) : null,
      actualStartAt: dto.actualStartAt ? new Date(dto.actualStartAt) : null,
      actualEndAt: dto.actualEndAt ? new Date(dto.actualEndAt) : null,
      timezone: dto.timezone?.trim() ?? null,
      location: dto.location?.trim() ?? null,
      meetingLink: dto.meetingLink?.trim() ?? null,
      organizerId: resolvedOrganizerId,
      internalAttendeeIds: resolvedAttendeeIds,
      externalAttendees: (dto.externalAttendees ?? []).map((ext) => ({
        name: ext.name.trim(),
        email: ext.email?.trim() ?? null,
        company: ext.company?.trim() ?? null,
      })),
      agenda: dto.agenda?.trim() ?? null,
      meetingNotes: dto.meetingNotes?.trim() ?? null,
      followUpDate: dto.followUpDate ? new Date(dto.followUpDate) : null,
      followUpReason: dto.followUpReason?.trim() ?? null,
      followUpStatus: dto.followUpDate
        ? (dto.followUpStatus ?? FollowUpStatus.PENDING)
        : (dto.followUpStatus ?? null),
    };

    const created = await this.crmActivityRepository.create(activityData);

    if (
      dto.entityType === ActivityEntityType.DEAL &&
      typeof this.dealRepository.touchLastActivity === 'function'
    ) {
      await this.dealRepository.touchLastActivity(entityId, activityDate);
    }

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.ACTIVITY_LOGGED,
      targetModel: AuditTargetModel.CRM_ACTIVITY,
      targetId: created._id,
      details: {
        entityType: created.entityType,
        entityId: created.entityId.toString(),
        type: created.type,
        subject: created.subject,
      },
      ipAddress: null,
      userAgent: null,
    });

    await this.bumpAnalyticsEpoch();
    return ActivityMapper.toResponse(created);
  }

  private buildActivityQueryClauses(
    queryDto: ListActivitiesQueryDto,
  ): Record<string, unknown>[] {
    const clauses: Record<string, unknown>[] = [];
    if (queryDto.entityType) clauses.push({ entityType: queryDto.entityType });
    if (queryDto.entityId) {
      clauses.push({ entityId: new Types.ObjectId(queryDto.entityId) });
    }
    if (queryDto.type) clauses.push({ type: queryDto.type });
    if (queryDto.outcome) clauses.push({ outcome: queryDto.outcome });
    if (queryDto.performedBy) {
      clauses.push({ performedBy: new Types.ObjectId(queryDto.performedBy) });
    }
    if (queryDto.callDirection) {
      clauses.push({ callDirection: queryDto.callDirection });
    }
    if (queryDto.callStatus) clauses.push({ callStatus: queryDto.callStatus });
    if (queryDto.meetingType) {
      clauses.push({ meetingType: queryDto.meetingType });
    }
    if (queryDto.meetingStatus) {
      clauses.push({ meetingStatus: queryDto.meetingStatus });
    }
    if (queryDto.followUpStatus) {
      clauses.push({ followUpStatus: queryDto.followUpStatus });
    }

    if (queryDto.dateFrom || queryDto.dateTo) {
      const dateFilter: Record<string, Date> = {};
      if (queryDto.dateFrom) dateFilter.$gte = new Date(queryDto.dateFrom);
      if (queryDto.dateTo) dateFilter.$lte = new Date(queryDto.dateTo);
      clauses.push({ activityDate: dateFilter });
    }

    if (queryDto.queue) {
      const now = new Date();
      switch (queryDto.queue) {
        case 'UPCOMING':
          clauses.push({
            $or: [
              { scheduledStartAt: { $gte: now } },
              { activityDate: { $gte: now } },
              {
                followUpDate: { $gte: now },
                followUpStatus: FollowUpStatus.PENDING,
              },
            ],
          });
          break;
        case 'COMPLETED':
          clauses.push({
            $or: [
              { callStatus: CallStatus.COMPLETED },
              { meetingStatus: MeetingStatus.COMPLETED },
              { followUpStatus: FollowUpStatus.COMPLETED },
              { outcome: { $ne: null } },
            ],
          });
          break;
        case 'OVERDUE':
          clauses.push({
            followUpDate: { $lt: now },
            followUpStatus: {
              $in: [FollowUpStatus.PENDING, FollowUpStatus.MISSED],
            },
          });
          break;
        case 'FOLLOW_UPS':
          clauses.push({ followUpDate: { $ne: null } });
          break;
        case 'MISSED_CALLS':
          clauses.push({
            type: ActivityType.CALL,
            callStatus: CallStatus.MISSED,
          });
          break;
        default:
          break;
      }
    }

    if (queryDto.search) {
      const escaped = queryDto.search
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = { $regex: escaped, $options: 'i' };
      clauses.push({ $or: [{ subject: regex }, { description: regex }] });
    }

    return clauses;
  }

  async findAll(
    queryDto: ListActivitiesQueryDto,
    user: AuthenticatedUser,
  ): Promise<PaginatedResult<ActivityResponse>> {
    const accessFilter = await this.buildAccessFilter(user);
    const queryClauses = this.buildActivityQueryClauses(queryDto);
    const filter = this.combineClauses(accessFilter, ...queryClauses);

    const result = await this.crmActivityRepository.findAll(
      filter,
      queryDto,
      queryDto.sortField,
      queryDto.sortOrder,
    );

    return {
      data: ActivityMapper.toResponseList(result.data),
      meta: result.meta,
    };
  }

  async findCalendar(
    queryDto: ActivityCalendarQueryDto,
    user: AuthenticatedUser,
  ): Promise<ActivityResponse[]> {
    const startDate = new Date(queryDto.startDate);
    const endDate = new Date(queryDto.endDate);

    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid start or end date format',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (startDate > endDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'startDate cannot be after endDate',
        HttpStatus.BAD_REQUEST,
      );
    }

    const diffDays = Math.ceil(
      (endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24),
    );
    if (diffDays > ACTIVITY_CALENDAR_MAX_DAYS) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Calendar window cannot exceed ${ACTIVITY_CALENDAR_MAX_DAYS} days`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const accessFilter = await this.buildAccessFilter(user);
    const extraClauses: Record<string, unknown>[] = [];
    if (queryDto.performedBy) {
      extraClauses.push({
        performedBy: new Types.ObjectId(queryDto.performedBy),
      });
    }
    if (queryDto.type) {
      extraClauses.push({ type: queryDto.type });
    }
    if (queryDto.meetingStatus) {
      extraClauses.push({ meetingStatus: queryDto.meetingStatus });
    }
    if (queryDto.callStatus) {
      extraClauses.push({ callStatus: queryDto.callStatus });
    }

    const filter = this.combineClauses(accessFilter, ...extraClauses);

    const activities = await this.crmActivityRepository.findCalendar(
      filter,
      startDate,
      endDate,
    );

    return ActivityMapper.toResponseList(activities);
  }

  async getSummary(user: AuthenticatedUser): Promise<{
    total: number;
    byType: Record<string, number>;
    byOutcome: Record<string, number>;
  }> {
    const accessFilter = await this.buildAccessFilter(user);
    return this.crmActivityRepository.getSummary(accessFilter);
  }

  async findById(
    id: string,
    user: AuthenticatedUser,
  ): Promise<ActivityResponse> {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid activity ID format',
        HttpStatus.BAD_REQUEST,
      );
    }
    const activityId = new Types.ObjectId(id);
    const activity = await this.crmActivityRepository.findById(activityId);
    if (!activity) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Activity not found',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.verifyActivityAccess(activity, user);
    return ActivityMapper.toResponse(activity);
  }

  async update(
    id: string,
    dto: UpdateActivityDto,
    user: AuthenticatedUser,
  ): Promise<ActivityResponse> {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid activity ID format',
        HttpStatus.BAD_REQUEST,
      );
    }
    const activityId = new Types.ObjectId(id);
    const activity = await this.crmActivityRepository.findById(activityId);
    if (!activity) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Activity not found',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.verifyActivityAccess(activity, user);

    const updatePayload: Record<string, unknown> = {};
    if (dto.type !== undefined) updatePayload.type = dto.type;
    if (dto.subject !== undefined) updatePayload.subject = dto.subject.trim();
    if (dto.description !== undefined)
      updatePayload.description = dto.description?.trim() ?? null;
    if (dto.activityDate !== undefined)
      updatePayload.activityDate = new Date(dto.activityDate);
    if (dto.durationMinutes !== undefined)
      updatePayload.durationMinutes = dto.durationMinutes;
    if (dto.outcome !== undefined) updatePayload.outcome = dto.outcome;
    if (dto.callDirection !== undefined)
      updatePayload.callDirection = dto.callDirection;
    if (dto.callStatus !== undefined) updatePayload.callStatus = dto.callStatus;
    if (dto.phoneNumber !== undefined)
      updatePayload.phoneNumber = dto.phoneNumber?.trim() ?? null;
    if (dto.meetingType !== undefined)
      updatePayload.meetingType = dto.meetingType;
    if (dto.meetingStatus !== undefined)
      updatePayload.meetingStatus = dto.meetingStatus;
    if (dto.scheduledStartAt !== undefined)
      updatePayload.scheduledStartAt = dto.scheduledStartAt
        ? new Date(dto.scheduledStartAt)
        : null;
    if (dto.scheduledEndAt !== undefined)
      updatePayload.scheduledEndAt = dto.scheduledEndAt
        ? new Date(dto.scheduledEndAt)
        : null;
    if (dto.actualStartAt !== undefined)
      updatePayload.actualStartAt = dto.actualStartAt
        ? new Date(dto.actualStartAt)
        : null;
    if (dto.actualEndAt !== undefined)
      updatePayload.actualEndAt = dto.actualEndAt
        ? new Date(dto.actualEndAt)
        : null;
    if (dto.timezone !== undefined)
      updatePayload.timezone = dto.timezone?.trim() ?? null;
    if (dto.location !== undefined)
      updatePayload.location = dto.location?.trim() ?? null;
    if (dto.meetingLink !== undefined)
      updatePayload.meetingLink = dto.meetingLink?.trim() ?? null;
    if (dto.internalAttendeeIds !== undefined) {
      const scopeCtx = await this.resolveScopeContext(user);
      updatePayload.internalAttendeeIds =
        await this.validateActiveScopedUserIds(
          dto.internalAttendeeIds,
          scopeCtx?.scope,
          'internalAttendeeIds',
        );
    }
    if (dto.externalAttendees !== undefined)
      updatePayload.externalAttendees = dto.externalAttendees.map((ext) => ({
        name: ext.name.trim(),
        email: ext.email?.trim() ?? null,
        company: ext.company?.trim() ?? null,
      }));
    if (dto.agenda !== undefined)
      updatePayload.agenda = dto.agenda?.trim() ?? null;
    if (dto.meetingNotes !== undefined)
      updatePayload.meetingNotes = dto.meetingNotes?.trim() ?? null;
    if (dto.followUpDate !== undefined)
      updatePayload.followUpDate = dto.followUpDate
        ? new Date(dto.followUpDate)
        : null;
    if (dto.followUpReason !== undefined)
      updatePayload.followUpReason = dto.followUpReason?.trim() ?? null;
    if (dto.followUpStatus !== undefined)
      updatePayload.followUpStatus = dto.followUpStatus;

    const updated = await this.crmActivityRepository.updateById(
      activityId,
      updatePayload,
    );
    if (!updated) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Activity update failed',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.ACTIVITY_UPDATED,
      targetModel: AuditTargetModel.CRM_ACTIVITY,
      targetId: activityId,
      details: updatePayload,
      ipAddress: null,
      userAgent: null,
    });

    await this.bumpAnalyticsEpoch();
    return ActivityMapper.toResponse(updated);
  }

  async recordOutcome(
    id: string,
    dto: RecordActivityOutcomeDto,
    user: AuthenticatedUser,
  ): Promise<{ activity: ActivityResponse; followUpTask?: TaskResponse }> {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid activity ID format',
        HttpStatus.BAD_REQUEST,
      );
    }
    const activityId = new Types.ObjectId(id);
    const activity = await this.crmActivityRepository.findById(activityId);
    if (!activity) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Activity not found',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.verifyActivityAccess(activity, user);

    if (dto.spawnFollowUpTask) {
      if (activity.spawnedTaskId) {
        throw new AppError(
          ErrorCode.CONCURRENT_MODIFICATION,
          'A follow-up task has already been spawned for this activity',
          HttpStatus.CONFLICT,
        );
      }
      if (!dto.followUpDueDate) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'followUpDueDate is required when spawnFollowUpTask is true',
          HttpStatus.BAD_REQUEST,
        );
      }

      const targetAssigneeId = dto.followUpAssignedTo
        ? dto.followUpAssignedTo
        : activity.performedBy.toString();

      if (this.authorizationService) {
        const requiredPerms = [PermissionKeys.TASKS_CREATE];
        if (targetAssigneeId !== user.userId.toString()) {
          requiredPerms.push(PermissionKeys.TASKS_ASSIGN);
        }
        const permitted = await this.authorizationService.hasPermissions(
          user.roleIds,
          requiredPerms,
        );
        if (!permitted) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'TASKS_CREATE (and TASKS_ASSIGN if reassigning) permission required to spawn a follow-up task',
            HttpStatus.FORBIDDEN,
          );
        }
      } else {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Authorization context unavailable for spawning follow-up task',
          HttpStatus.FORBIDDEN,
        );
      }

      const session = await this.connection.startSession();
      try {
        session.startTransaction();

        const updatePayload: Record<string, unknown> = {
          outcome: dto.outcome,
        };
        if (dto.callStatus) updatePayload.callStatus = dto.callStatus;
        if (dto.meetingStatus) updatePayload.meetingStatus = dto.meetingStatus;
        if (dto.meetingNotes)
          updatePayload.meetingNotes = dto.meetingNotes.trim();
        if (dto.followUpDate)
          updatePayload.followUpDate = new Date(dto.followUpDate);
        if (dto.followUpReason)
          updatePayload.followUpReason = dto.followUpReason.trim();
        if (dto.followUpStatus)
          updatePayload.followUpStatus = dto.followUpStatus;

        if (dto.notes) {
          const prevDesc = activity.description
            ? `${activity.description}\n\n`
            : '';
          updatePayload.description = `${prevDesc}[Outcome Notes]: ${dto.notes.trim()}`;
        }

        const updatedActivity = await this.crmActivityRepository.updateById(
          activityId,
          updatePayload,
          session,
        );

        let relatedToType: TaskRelatedEntityType | undefined;
        let relatedToId: string | undefined;

        if (
          activity.entityType === ActivityEntityType.LEAD ||
          activity.entityType === ActivityEntityType.CONTACT ||
          activity.entityType === ActivityEntityType.COMPANY ||
          activity.entityType === ActivityEntityType.DEAL
        ) {
          relatedToType =
            activity.entityType as unknown as TaskRelatedEntityType;
          relatedToId = activity.entityId.toString();
        }

        const followUpTask = await this.tasksService.create(
          {
            title:
              dto.followUpTitle?.trim() || `Follow-up: ${activity.subject}`,
            description: dto.notes
              ? `Follow-up from activity "${activity.subject}": ${dto.notes.trim()}`
              : `Follow-up spawned from activity "${activity.subject}"`,
            dueDate: dto.followUpDueDate,
            dueTime: dto.followUpDueTime,
            taskType: dto.followUpTaskType,
            assignedTo: targetAssigneeId,
            priority: dto.followUpPriority,
            relatedToType,
            relatedToId,
          },
          user,
          session,
        );

        await this.crmActivityRepository.updateById(
          activityId,
          { spawnedTaskId: new Types.ObjectId(followUpTask.id) },
          session,
        );

        await session.commitTransaction();

        await this.auditLogsService.createAuditLog({
          actorId: user.userId,
          action: AuditAction.ACTIVITY_OUTCOME_RECORDED,
          targetModel: AuditTargetModel.CRM_ACTIVITY,
          targetId: activityId,
          details: {
            outcome: dto.outcome,
            spawnedTaskId: followUpTask.id,
          },
          ipAddress: null,
          userAgent: null,
        });

        await this.bumpAnalyticsEpoch();
        return {
          activity: ActivityMapper.toResponse(updatedActivity!),
          followUpTask,
        };
      } catch (err) {
        await session.abortTransaction();
        throw err;
      } finally {
        await session.endSession();
      }
    } else {
      const updatePayload: Record<string, unknown> = {
        outcome: dto.outcome,
      };
      if (dto.callStatus) updatePayload.callStatus = dto.callStatus;
      if (dto.meetingStatus) updatePayload.meetingStatus = dto.meetingStatus;
      if (dto.meetingNotes)
        updatePayload.meetingNotes = dto.meetingNotes.trim();
      if (dto.followUpDate)
        updatePayload.followUpDate = new Date(dto.followUpDate);
      if (dto.followUpReason)
        updatePayload.followUpReason = dto.followUpReason.trim();
      if (dto.followUpStatus) updatePayload.followUpStatus = dto.followUpStatus;
      if (dto.notes) {
        const prevDesc = activity.description
          ? `${activity.description}\n\n`
          : '';
        updatePayload.description = `${prevDesc}[Outcome Notes]: ${dto.notes.trim()}`;
      }

      const updated = await this.crmActivityRepository.updateById(
        activityId,
        updatePayload,
      );

      await this.auditLogsService.createAuditLog({
        actorId: user.userId,
        action: AuditAction.ACTIVITY_OUTCOME_RECORDED,
        targetModel: AuditTargetModel.CRM_ACTIVITY,
        targetId: activityId,
        details: { outcome: dto.outcome },
        ipAddress: null,
        userAgent: null,
      });

      await this.bumpAnalyticsEpoch();
      return { activity: ActivityMapper.toResponse(updated!) };
    }
  }

  async delete(
    id: string,
    user: AuthenticatedUser,
  ): Promise<{ success: boolean }> {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid activity ID format',
        HttpStatus.BAD_REQUEST,
      );
    }
    const activityId = new Types.ObjectId(id);
    const activity = await this.crmActivityRepository.findById(activityId);
    if (!activity) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Activity not found',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.verifyActivityAccess(activity, user);

    const deleted = await this.crmActivityRepository.softDelete(
      activityId,
      user.userId,
    );
    if (!deleted) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Failed to delete activity',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.ACTIVITY_DELETED,
      targetModel: AuditTargetModel.CRM_ACTIVITY,
      targetId: activityId,
      details: { subject: activity.subject },
      ipAddress: null,
      userAgent: null,
    });

    await this.bumpAnalyticsEpoch();
    return { success: true };
  }

  async checkMeetingConflicts(
    startAtStr: string,
    endAtStr: string,
    user: AuthenticatedUser,
    excludeActivityId?: string,
    targetUserId?: string,
  ): Promise<{ hasConflict: boolean; conflicts: ActivityResponse[] }> {
    const startAt = new Date(startAtStr);
    const endAt = new Date(endAtStr);
    if (
      isNaN(startAt.getTime()) ||
      isNaN(endAt.getTime()) ||
      startAt >= endAt
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Valid startAt and endAt (startAt < endAt) are required',
        HttpStatus.BAD_REQUEST,
      );
    }

    const scopeCtx = await this.resolveScopeContext(user);
    let checkUserId = user.userId;
    let inspectingOtherUser = false;
    if (targetUserId !== undefined && targetUserId.trim() !== '') {
      if (!Types.ObjectId.isValid(targetUserId)) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Invalid targetUserId format',
          HttpStatus.BAD_REQUEST,
        );
      }
      const candidate = new Types.ObjectId(targetUserId);
      if (
        scopeCtx &&
        scopeCtx.scope.scopeLevel !== 'ORGANIZATION' &&
        !scopeCtx.scope.ownerIds.some((id) => id.equals(candidate))
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Cannot inspect meeting availability outside your authorized scope',
          HttpStatus.FORBIDDEN,
        );
      }
      inspectingOtherUser = !candidate.equals(user.userId);
      checkUserId = candidate;
    }

    const excludeId =
      excludeActivityId && Types.ObjectId.isValid(excludeActivityId)
        ? new Types.ObjectId(excludeActivityId)
        : undefined;

    const conflicts = await this.crmActivityRepository.findMeetingConflicts(
      checkUserId,
      startAt,
      endAt,
      excludeId,
    );

    const mappedConflicts = ActivityMapper.toResponseList(conflicts).map(
      (item) =>
        inspectingOtherUser
          ? {
              ...item,
              subject: 'Busy',
              description: null,
              meetingNotes: null,
              agenda: null,
            }
          : item,
    );

    return {
      hasConflict: mappedConflicts.length > 0,
      conflicts: mappedConflicts,
    };
  }

  async findFollowUps(user: AuthenticatedUser): Promise<ActivityResponse[]> {
    const accessFilter = await this.buildAccessFilter(user);
    const rows = await this.crmActivityRepository.findPendingFollowUps(
      accessFilter,
      200,
    );
    return ActivityMapper.toResponseList(rows);
  }

  async findUnifiedEntityTimeline(
    entityType: ActivityEntityType,
    entityId: string,
    queryDto: ListActivitiesQueryDto,
    user: AuthenticatedUser,
  ): Promise<PaginatedResult<ActivityResponse>> {
    if (!Types.ObjectId.isValid(entityId)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid entity ID format',
        HttpStatus.BAD_REQUEST,
      );
    }
    const targetId = new Types.ObjectId(entityId);
    const scopeCtx = await this.resolveScopeContext(user);
    await this.validateParentEntity(
      entityType,
      targetId,
      undefined,
      scopeCtx?.scope,
    );

    const accessFilter = await this.buildAccessFilter(user);
    const extraClauses = this.buildActivityQueryClauses({
      ...queryDto,
      entityType,
      entityId,
    });
    const filter = this.combineClauses(accessFilter, ...extraClauses);

    const result = await this.crmActivityRepository.findAll(
      filter,
      queryDto,
      queryDto.sortField ?? 'activityDate',
      queryDto.sortOrder ?? 'desc',
    );

    return {
      data: ActivityMapper.toResponseList(result.data),
      meta: result.meta,
    };
  }

  async exportActivitiesCsv(
    queryDto: ListActivitiesQueryDto,
    user: AuthenticatedUser,
    res: Response,
  ): Promise<void> {
    const accessFilter = await this.buildAccessFilter(user);
    const queryClauses = this.buildActivityQueryClauses(queryDto);
    const filter = this.combineClauses(accessFilter, ...queryClauses);

    const rowsRaw = await this.crmActivityRepository.findAllForExport(
      filter,
      2000,
    );
    const mapped = ActivityMapper.toResponseList(rowsRaw);

    const headers = [
      { key: 'id', label: 'Activity ID' },
      { key: 'type', label: 'Type' },
      { key: 'entityType', label: 'Entity Type' },
      { key: 'entityId', label: 'Entity ID' },
      { key: 'subject', label: 'Subject' },
      { key: 'outcome', label: 'Outcome' },
      { key: 'performer', label: 'Performed By' },
      { key: 'activityDate', label: 'Activity Date' },
      { key: 'durationMinutes', label: 'Duration (Min)' },
      { key: 'callDirection', label: 'Call Direction' },
      { key: 'callStatus', label: 'Call Status' },
      { key: 'meetingType', label: 'Meeting Type' },
      { key: 'meetingStatus', label: 'Meeting Status' },
      { key: 'followUpDate', label: 'Follow-up Date' },
      { key: 'followUpStatus', label: 'Follow-up Status' },
    ];

    const rows = mapped.map((a) => ({
      id: a.id,
      type: a.type,
      entityType: a.entityType,
      entityId: a.entityId,
      subject: a.subject,
      outcome: a.outcome ?? '',
      performer: a.performer?.email ?? a.performedBy,
      activityDate: a.activityDate
        ? new Date(a.activityDate).toISOString()
        : '',
      durationMinutes: a.durationMinutes,
      callDirection: a.callDirection ?? '',
      callStatus: a.callStatus ?? '',
      meetingType: a.meetingType ?? '',
      meetingStatus: a.meetingStatus ?? '',
      followUpDate: a.followUpDate
        ? new Date(a.followUpDate).toISOString()
        : '',
      followUpStatus: a.followUpStatus ?? '',
    }));

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.ACTIVITY_EXPORTED,
      targetModel: AuditTargetModel.CRM_ACTIVITY,
      targetId: user.userId,
      details: { count: rows.length },
      ipAddress: null,
      userAgent: null,
    });

    const csv = buildCsvDocument(headers, rows);
    const filename = `crm-activities-export-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Row-Count', rows.length.toString());
    res.send(csv);
  }
}
