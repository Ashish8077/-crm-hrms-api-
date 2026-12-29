import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { randomUUID } from 'crypto';
import type { Response } from 'express';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { PaginatedResult } from '../../common/pagination/types/pagination.types';
import { buildCsvDocument } from '../../common/utils/csv-export.util';
import { CrmActivityRepository } from '../../common/repositories/crm-activity.repository';
import {
  ActivityType,
  CrmActivity,
  CrmActivityDocument,
} from '../../common/schemas/crm-activity.schema';
import { DataScopeService } from '../dashboard/services/data-scope.service';
import {
  DataScope,
  isOwnerIdAllowedInScope,
  isUnrestrictedOrgScope,
} from '../dashboard/types/data-scope.types';
import { DASHBOARD_DEALS_EPOCH_KEY } from '../dashboard/constants/dashboard-cache.constant';
import { RedisService } from '../../common/redis/redis.service';
import { isEntityWithinDataScope } from '../dashboard/services/hierarchy-scope.helper';
import { AuthorizationService } from '../authorization/authorization.service';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import { PaginationQueryDto } from '../../common/pagination/dto/pagination-query.dto';
import { buildPaginationMeta } from '../../common/pagination/pagination.util';
import {
  AuditAction,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuthenticatedUser } from '../auth/types/auth-request.type';
import { CompanyRepository } from '../companies/repositories/company.repository';
import { ContactRepository } from '../contacts/repositories/contact.repository';
import { DealRepository } from '../deals/repositories/deal.repository';
import { Deal, DealDocumentType } from '../deals/schemas/deal.schema';
import { DealStatus } from '../deals/constants/deal-status.constant';
import { EmployeeRepository } from '../employees/repositories/employee.repository';
import { LeadRepository } from '../leads/repositories/lead.repository';
import { RoleRepository } from '../roles/repositories/role.repository';
import { SystemRole } from '../roles/constants/role.constant';
import { UserRepository } from '../users/repositories/user.repository';
import { UserStatus } from '../users/constants/user-status.constant';
import {
  OPEN_TASK_STATUSES,
  TaskStatus,
} from './constants/task-status.constant';
import { TaskPriority } from './constants/task-priority.constant';
import {
  RecurrenceEndType,
  TASK_CALENDAR_MAX_DAYS,
  TASK_CANCEL_MIN_REASON_LEN,
  TASK_MAX_BULK_ASSIGN,
  TASK_REOPEN_MIN_REASON_LEN,
  TASK_UPCOMING_DAYS,
  TaskQueueScope,
  TaskType,
} from './constants/task.constant';
import { TaskMapper, TaskResponse } from './mappers/task.mapper';
import { TaskRepository } from './repositories/task.repository';
import {
  Task,
  TaskDocument,
  TaskLean,
  TaskRelatedEntityType,
} from './schemas/task.schema';
import { AssignTaskDto } from './dto/assign-task.dto';
import { BulkAssignTasksDto } from './dto/bulk-assign-tasks.dto';
import { CancelTaskDto } from './dto/cancel-task.dto';
import { ChangeTaskStatusDto } from './dto/change-task-status.dto';
import { CreateTaskDto } from './dto/create-task.dto';
import { ListTasksQueryDto } from './dto/list-tasks-query.dto';
import { SnoozeTaskDto } from './dto/snooze-task.dto';
import { TaskCalendarQueryDto } from './dto/task-calendar-query.dto';
import { UpdateTaskDto } from './dto/update-task.dto';
import {
  AddTaskAttachmentDto,
  AddTaskCommentDto,
  ChecklistItemInputDto,
  CompleteTaskDto,
  ToggleChecklistItemDto,
  UpdateTaskDependenciesDto,
  UpdateTaskFollowersDto,
} from './dto/task-enterprise.dto';
import { TaskCollaborationService } from './services/task-collaboration.service';
import { TaskAutomationService } from './services/task-automation.service';

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    private readonly taskRepository: TaskRepository,
    private readonly employeeRepository: EmployeeRepository,
    private readonly userRepository: UserRepository,
    private readonly roleRepository: RoleRepository,
    private readonly auditLogsService: AuditLogsService,
    private readonly leadRepository: LeadRepository,
    private readonly contactRepository: ContactRepository,
    private readonly companyRepository: CompanyRepository,
    private readonly dealRepository: DealRepository,
    @InjectConnection() private readonly connection: Connection,
    @Optional() private readonly dataScopeService?: DataScopeService,
    @Optional()
    private readonly taskCollaborationService?: TaskCollaborationService,
    @Optional()
    private readonly taskAutomationService?: TaskAutomationService,
    @Optional()
    private readonly crmActivityRepository?: CrmActivityRepository,
    @Optional()
    @InjectModel(Task.name)
    private readonly taskModel?: Model<TaskDocument>,
    @Optional()
    @InjectModel(CrmActivity.name)
    private readonly activityModel?: Model<CrmActivityDocument>,
    @Optional()
    @InjectModel(Deal.name)
    private readonly dealModel?: Model<DealDocumentType>,
    @Optional()
    private readonly authorizationService?: AuthorizationService,
    @Optional()
    private readonly redisService?: RedisService,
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
  ): Promise<{ scope: DataScope; usesRealScope: boolean } | null> {
    if (!this.dataScopeService) return null;
    const scope = await this.dataScopeService.resolveCallerDataScope(user);
    return { scope, usesRealScope: true };
  }

  private isEntityRecordWithinScope(
    entity: {
      ownerId?: Types.ObjectId | string | null;
      assignedTo?: Types.ObjectId | string | null;
      createdBy?: Types.ObjectId | string | null;
    },
    scope: DataScope,
  ): boolean {
    return isEntityWithinDataScope(entity, scope);
  }

  private async buildAccessFilter(
    user: AuthenticatedUser,
  ): Promise<Record<string, unknown>> {
    if (this.dataScopeService) {
      const scope = await this.dataScopeService.resolveCallerDataScope(user);
      if (isUnrestrictedOrgScope(scope)) {
        return {};
      }
      if (scope.ownerIds.length === 0) {
        return { assignedTo: { $in: [] } };
      }
      return {
        $or: [
          { assignedTo: { $in: scope.ownerIds } },
          { createdBy: { $in: scope.ownerIds } },
          { followerIds: user.userId },
        ],
      };
    }

    const isAdmin = await this.isUserAdmin(user.userId);
    if (isAdmin) {
      return {};
    }

    return {
      $or: [
        { assignedTo: user.userId },
        { createdBy: user.userId },
        { followerIds: user.userId },
      ],
    };
  }

  private async verifyTaskAccess(
    task: TaskLean,
    user: AuthenticatedUser,
  ): Promise<void> {
    if (this.dataScopeService) {
      const scope = await this.dataScopeService.resolveCallerDataScope(user);
      if (isUnrestrictedOrgScope(scope)) {
        return;
      }
      if (scope.ownerIds.length === 0) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'You do not have access to this task',
          HttpStatus.FORBIDDEN,
        );
      }
      if (
        (task.assignedTo &&
          scope.ownerIds.some((id) => id.equals(task.assignedTo))) ||
        (task.createdBy &&
          scope.ownerIds.some((id) => id.equals(task.createdBy))) ||
        (task.followerIds &&
          task.followerIds.some((id) => id.equals(user.userId)))
      ) {
        return;
      }
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You do not have access to this task',
        HttpStatus.FORBIDDEN,
      );
    }

    const isAdmin = await this.isUserAdmin(user.userId);
    if (isAdmin) return;

    if (
      task.assignedTo?.toString() === user.userId.toString() ||
      task.createdBy?.toString() === user.userId.toString() ||
      task.followerIds?.some((id) => id.toString() === user.userId.toString())
    ) {
      return;
    }

    throw new AppError(
      ErrorCode.FORBIDDEN,
      'You do not have access to this task',
      HttpStatus.FORBIDDEN,
    );
  }

  private async validateFollowerIds(
    rawIds: string[] | undefined,
    scope: DataScope | undefined,
    session?: ClientSession,
  ): Promise<Types.ObjectId[]> {
    if (!rawIds || rawIds.length === 0) return [];
    const uniqueIds: Types.ObjectId[] = [];
    const seen = new Set<string>();
    for (const rawId of rawIds) {
      if (!Types.ObjectId.isValid(rawId)) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Invalid follower user ID: ${rawId}`,
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!seen.has(rawId)) {
        seen.add(rawId);
        uniqueIds.push(new Types.ObjectId(rawId));
      }
    }

    for (const followerId of uniqueIds) {
      const userDoc = await this.userRepository.findById(followerId, session);
      if (
        !userDoc ||
        userDoc.deletedAt ||
        userDoc.status !== UserStatus.ACTIVE
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'All follower users must exist and be active',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (
        scope &&
        scope.scopeLevel !== 'ORGANIZATION' &&
        !scope.ownerIds.some((id) => id.equals(followerId))
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Cannot add follower outside your authorized reporting scope',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    return uniqueIds;
  }

  private async validateDependencyIds(
    rawIds: string[] | undefined,
    caller: AuthenticatedUser,
    session?: ClientSession,
  ): Promise<Types.ObjectId[]> {
    if (!rawIds || rawIds.length === 0) return [];
    const uniqueIds: Types.ObjectId[] = [];
    const seen = new Set<string>();
    for (const rawId of rawIds) {
      if (!Types.ObjectId.isValid(rawId)) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Invalid dependency task ID: ${rawId}`,
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!seen.has(rawId)) {
        seen.add(rawId);
        uniqueIds.push(new Types.ObjectId(rawId));
      }
    }

    for (const depId of uniqueIds) {
      const depTask = await this.taskRepository.findById(depId, session);
      if (!depTask) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Dependency task not found',
          HttpStatus.NOT_FOUND,
        );
      }
      await this.verifyTaskAccess(depTask, caller);
    }

    return uniqueIds;
  }

  private async validateAssigneeUser(
    assignedToId: Types.ObjectId,
    session?: ClientSession,
    scope?: DataScope,
  ): Promise<Types.ObjectId | null> {
    const user = await this.userRepository.findById(assignedToId, session);
    if (!user) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Assigned user not found',
        HttpStatus.NOT_FOUND,
      );
    }
    if (user.status !== UserStatus.ACTIVE) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Assigned user is not active',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (scope && !isOwnerIdAllowedInScope(assignedToId, scope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Assigned user is outside your authorized team or department scope',
        HttpStatus.FORBIDDEN,
      );
    }

    const employee = await this.employeeRepository.findByUserId(
      assignedToId,
      session,
    );
    return employee?.teamId ?? null;
  }

  private async validateRelatedEntity(
    relatedToType?: TaskRelatedEntityType | null,
    relatedToId?: Types.ObjectId | null,
    session?: ClientSession,
    scope?: DataScope,
  ): Promise<void> {
    if ((relatedToType && !relatedToId) || (!relatedToType && relatedToId)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'relatedToType and relatedToId must both be provided or both omitted',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!relatedToType || !relatedToId) return;

    let entityRecord: {
      ownerId?: Types.ObjectId | string | null;
      assignedTo?: Types.ObjectId | string | null;
      createdBy?: Types.ObjectId | string | null;
    } | null = null;

    switch (relatedToType) {
      case TaskRelatedEntityType.LEAD: {
        entityRecord = await this.leadRepository.findById(relatedToId, session);
        break;
      }
      case TaskRelatedEntityType.CONTACT: {
        entityRecord = await this.contactRepository.findById(
          relatedToId,
          session,
        );
        break;
      }
      case TaskRelatedEntityType.COMPANY: {
        entityRecord = await this.companyRepository.findById(
          relatedToId,
          session,
        );
        break;
      }
      case TaskRelatedEntityType.DEAL: {
        entityRecord = await this.dealRepository.findById(relatedToId, session);
        break;
      }
      default:
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Invalid related entity type: ${String(relatedToType)}`,
          HttpStatus.BAD_REQUEST,
        );
    }

    if (!entityRecord) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        `Associated ${relatedToType} entity not found`,
        HttpStatus.NOT_FOUND,
      );
    }

    if (scope && !this.isEntityRecordWithinScope(entityRecord, scope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Associated ${relatedToType} entity is outside your authorized data scope`,
        HttpStatus.FORBIDDEN,
      );
    }
  }

  async create(
    dto: CreateTaskDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<TaskResponse> {
    const { actorId, caller } = await this.normalizeCallerContext(
      actorOrCaller,
      session,
    );
    const scopeCtx = await this.resolveScopeContext(caller);
    const assignedToId = new Types.ObjectId(dto.assignedTo);
    if (assignedToId.toString() !== actorId.toString()) {
      const canAssign = this.authorizationService
        ? await this.authorizationService.hasPermissions(caller.roleIds, [
            PermissionKeys.TASKS_ASSIGN,
          ])
        : await this.isUserAdmin(actorId);
      if (!canAssign) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'TASKS_ASSIGN permission is required to assign tasks to other users',
          HttpStatus.FORBIDDEN,
        );
      }
    }
    const relatedToId = dto.relatedToId
      ? new Types.ObjectId(dto.relatedToId)
      : undefined;

    await this.validateRelatedEntity(
      dto.relatedToType,
      relatedToId,
      session,
      scopeCtx?.scope,
    );
    const teamId = await this.validateAssigneeUser(
      assignedToId,
      session,
      scopeCtx?.scope,
    );

    const dueDateObj = new Date(dto.dueDate);
    let computedReminderAt: Date | null = dto.reminderAt
      ? new Date(dto.reminderAt)
      : null;
    if (
      !computedReminderAt &&
      dto.reminderOffsetMinutes !== undefined &&
      dto.reminderOffsetMinutes >= 0
    ) {
      computedReminderAt = new Date(
        dueDateObj.getTime() - dto.reminderOffsetMinutes * 60000,
      );
    }

    const recurrenceConfig = dto.recurrence
      ? {
          enabled: Boolean(dto.recurrence.enabled),
          frequency: dto.recurrence.frequency,
          interval: dto.recurrence.interval ?? 1,
          endType:
            dto.recurrence.endType ?? RecurrenceEndType.AFTER_OCCURRENCES,
          endDate: dto.recurrence.endDate
            ? new Date(dto.recurrence.endDate)
            : null,
          maxOccurrences: dto.recurrence.maxOccurrences ?? null,
          seriesId: dto.recurrence.enabled ? randomUUID() : null,
          occurrenceNumber: 1,
          parentSeriesTaskId: null,
        }
      : null;

    const parentTaskObjectId =
      dto.parentTaskId && Types.ObjectId.isValid(dto.parentTaskId)
        ? new Types.ObjectId(dto.parentTaskId)
        : null;
    if (parentTaskObjectId) {
      const parentTask = await this.taskRepository.findById(
        parentTaskObjectId,
        session,
      );
      if (!parentTask) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Parent task not found',
          HttpStatus.NOT_FOUND,
        );
      }
      await this.verifyTaskAccess(parentTask, caller);
    }

    const dependsOnIds = await this.validateDependencyIds(
      dto.dependsOnTaskIds,
      caller,
      session,
    );
    const followerIds = await this.validateFollowerIds(
      dto.followerIds,
      scopeCtx?.scope,
      session,
    );

    const taskData: Record<string, unknown> = {
      title: dto.title.trim(),
      description: dto.description?.trim() ?? null,
      status: TaskStatus.PENDING,
      priority: dto.priority,
      taskType: dto.taskType ?? TaskType.GENERAL,
      dueTime: dto.dueTime?.trim() ?? null,
      estimatedDurationMinutes: dto.estimatedDurationMinutes ?? null,
      createdBy: actorId,
      assignedTo: assignedToId,
      teamId,
      startDate: dto.startDate ? new Date(dto.startDate) : null,
      dueDate: dueDateObj,
      relatedToType: dto.relatedToType ?? null,
      relatedToId: relatedToId ?? null,
      reminderAt: computedReminderAt,
      reminderOffsetMinutes: dto.reminderOffsetMinutes ?? null,
      reminderChannels: dto.reminderChannels ?? ['IN_APP'],
      isReminderSent: false,
      tags: dto.tags ?? [],
      checklist: (dto.checklist ?? []).map((item) => ({
        itemId: randomUUID(),
        title: item.title.trim(),
        isCompleted: Boolean(item.isCompleted),
        completedAt: item.isCompleted ? new Date() : null,
        completedBy: item.isCompleted ? actorId : null,
      })),
      followerIds,
      parentTaskId: parentTaskObjectId,
      dependsOnTaskIds: dependsOnIds,
      recurrence: recurrenceConfig,
      templateId:
        dto.templateId && Types.ObjectId.isValid(dto.templateId)
          ? new Types.ObjectId(dto.templateId)
          : null,
      statusHistory: [
        {
          fromStatus: null,
          toStatus: TaskStatus.PENDING,
          changedBy: actorId,
          changedAt: new Date(),
          reason: null,
        },
      ],
      assignmentHistory: [
        {
          fromUserId: null,
          toUserId: assignedToId,
          assignedBy: actorId,
          assignedAt: new Date(),
          reason: null,
        },
      ],
    };

    const created = await this.taskRepository.create(taskData, session);

    await this.auditLogsService.createAuditLog(
      {
        actorId,
        action: AuditAction.TASK_CREATED,
        targetModel: AuditTargetModel.TASK,
        targetId: created._id,
        details: {
          title: created.title,
          assignedTo: created.assignedTo.toString(),
          dueDate: created.dueDate,
          taskType: created.taskType ?? TaskType.GENERAL,
        },
        ipAddress: null,
        userAgent: null,
      },
      session,
    );

    if (!session && this.taskAutomationService) {
      await this.taskAutomationService
        .notifyTaskAssigned({
          taskId: created._id,
          taskTitle: created.title,
          newAssigneeId: assignedToId,
          assignedById: actorId,
        })
        .catch(() => undefined);
    }

    await this.bumpAnalyticsEpoch();
    return TaskMapper.toResponse(created);
  }

  private buildQueryClausesFromDto(
    queryDto: ListTasksQueryDto,
  ): Record<string, unknown>[] {
    const clauses: Record<string, unknown>[] = [];
    if (queryDto.status) clauses.push({ status: queryDto.status });
    if (queryDto.priority) clauses.push({ priority: queryDto.priority });
    if (queryDto.taskType) clauses.push({ taskType: queryDto.taskType });
    if (queryDto.tag) clauses.push({ tags: queryDto.tag.trim() });
    if (queryDto.parentTaskId) {
      clauses.push({ parentTaskId: new Types.ObjectId(queryDto.parentTaskId) });
    }
    if (queryDto.assignedTo) {
      clauses.push({ assignedTo: new Types.ObjectId(queryDto.assignedTo) });
    }
    if (queryDto.createdBy) {
      clauses.push({ createdBy: new Types.ObjectId(queryDto.createdBy) });
    }
    if (queryDto.teamId) {
      clauses.push({ teamId: new Types.ObjectId(queryDto.teamId) });
    }
    if (queryDto.relatedToType) {
      clauses.push({ relatedToType: queryDto.relatedToType });
    }
    if (queryDto.relatedToId) {
      clauses.push({ relatedToId: new Types.ObjectId(queryDto.relatedToId) });
    }

    if (queryDto.dueBefore || queryDto.dueAfter) {
      const dueFilter: Record<string, Date> = {};
      if (queryDto.dueBefore) dueFilter.$lte = new Date(queryDto.dueBefore);
      if (queryDto.dueAfter) dueFilter.$gte = new Date(queryDto.dueAfter);
      clauses.push({ dueDate: dueFilter });
    }

    if (queryDto.queue) {
      const now = new Date();
      const startOfToday = new Date(now);
      startOfToday.setUTCHours(0, 0, 0, 0);
      const endOfToday = new Date(now);
      endOfToday.setUTCHours(23, 59, 59, 999);
      const upcomingEnd = new Date(now.getTime() + 7 * 86400000);

      switch (queryDto.queue) {
        case TaskQueueScope.TODAY:
          clauses.push({
            status: { $in: OPEN_TASK_STATUSES },
            dueDate: { $gte: startOfToday, $lte: endOfToday },
          });
          break;
        case TaskQueueScope.UPCOMING:
          clauses.push({
            status: { $in: OPEN_TASK_STATUSES },
            dueDate: { $gte: now, $lte: upcomingEnd },
          });
          break;
        case TaskQueueScope.OVERDUE:
          clauses.push({
            status: { $in: OPEN_TASK_STATUSES },
            dueDate: { $lt: now },
          });
          break;
        case TaskQueueScope.HIGH_PRIORITY:
          clauses.push({
            status: { $in: OPEN_TASK_STATUSES },
            priority: { $in: [TaskPriority.HIGH, TaskPriority.URGENT] },
          });
          break;
        case TaskQueueScope.UNASSIGNED:
          clauses.push({
            $or: [{ assignedTo: null }, { teamId: null }],
          });
          break;
        case TaskQueueScope.COMPLETED:
          clauses.push({ status: TaskStatus.COMPLETED });
          break;
        case TaskQueueScope.DEFERRED:
          clauses.push({ status: TaskStatus.DEFERRED });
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
      clauses.push({ $or: [{ title: regex }, { description: regex }] });
    }
    return clauses;
  }

  async findAll(
    queryDto: ListTasksQueryDto,
    user: AuthenticatedUser,
  ): Promise<PaginatedResult<TaskResponse>> {
    const accessFilter = await this.buildAccessFilter(user);
    const queryClauses = this.buildQueryClausesFromDto(queryDto);
    const filter = this.combineClauses(accessFilter, ...queryClauses);

    const result = await this.taskRepository.findAll(
      filter,
      queryDto,
      queryDto.sortField,
      queryDto.sortOrder,
    );

    return {
      data: TaskMapper.toResponseList(result.data),
      meta: result.meta,
    };
  }

  async findMy(
    queryDto: ListTasksQueryDto,
    user: AuthenticatedUser,
  ): Promise<PaginatedResult<TaskResponse>> {
    const queryClauses = this.buildQueryClausesFromDto(queryDto);
    const filter = this.combineClauses(
      { assignedTo: user.userId },
      ...queryClauses,
    );

    const result = await this.taskRepository.findAll(
      filter,
      queryDto,
      queryDto.sortField,
      queryDto.sortOrder,
    );

    return {
      data: TaskMapper.toResponseList(result.data),
      meta: result.meta,
    };
  }

  async findTeam(
    queryDto: ListTasksQueryDto,
    user: AuthenticatedUser,
  ): Promise<PaginatedResult<TaskResponse>> {
    const accessFilter = await this.buildAccessFilter(user);
    const employee = await this.employeeRepository.findByUserId(user.userId);
    const scope = this.dataScopeService
      ? await this.dataScopeService.resolveCallerDataScope(user)
      : null;

    let teamScopeClause: Record<string, unknown> | null = null;
    if (scope && scope.scopeLevel !== 'SELF' && scope.ownerIds.length > 0) {
      teamScopeClause = employee?.teamId
        ? {
            $or: [
              { assignedTo: { $in: scope.ownerIds } },
              { teamId: employee.teamId },
            ],
          }
        : { assignedTo: { $in: scope.ownerIds } };
    } else if (employee?.teamId) {
      teamScopeClause = { teamId: employee.teamId };
    }

    if (!teamScopeClause) {
      return {
        data: [],
        meta: buildPaginationMeta(0, queryDto.page ?? 1, queryDto.limit ?? 20),
      };
    }

    const queryClauses = this.buildQueryClausesFromDto(queryDto);
    const filter = this.combineClauses(
      accessFilter,
      teamScopeClause,
      ...queryClauses,
    );

    const result = await this.taskRepository.findAll(
      filter,
      queryDto,
      queryDto.sortField,
      queryDto.sortOrder,
    );

    return {
      data: TaskMapper.toResponseList(result.data),
      meta: result.meta,
    };
  }

  async findDepartment(
    queryDto: ListTasksQueryDto,
    user: AuthenticatedUser,
  ): Promise<PaginatedResult<TaskResponse>> {
    const accessFilter = await this.buildAccessFilter(user);
    const queryClauses = this.buildQueryClausesFromDto(queryDto);
    const filter = this.combineClauses(accessFilter, ...queryClauses);

    const result = await this.taskRepository.findAll(
      filter,
      queryDto,
      queryDto.sortField,
      queryDto.sortOrder,
    );

    return {
      data: TaskMapper.toResponseList(result.data),
      meta: result.meta,
    };
  }

  async getAssignableUsers(user: AuthenticatedUser) {
    if (this.dataScopeService) {
      return this.dataScopeService.resolveScopedAssigneeSummaries(user);
    }
    const selfUser = await this.userRepository.findById(user.userId);
    const selfEmp = await this.employeeRepository.findByUserId(user.userId);
    if (!selfUser) return [];
    const name = selfEmp
      ? `${selfEmp.firstName} ${selfEmp.lastName}`.trim()
      : selfUser.email;
    return [
      {
        id: selfUser._id.toString(),
        name,
        email: selfUser.email,
      },
    ];
  }

  async findOverdue(
    user: AuthenticatedUser,
    queryDto: PaginationQueryDto,
  ): Promise<PaginatedResult<TaskResponse>> {
    const accessFilter = await this.buildAccessFilter(user);
    const result = await this.taskRepository.findOverdue(
      accessFilter,
      queryDto,
    );

    return {
      data: TaskMapper.toResponseList(result.data),
      meta: result.meta,
    };
  }

  async findUpcoming(
    user: AuthenticatedUser,
    queryDto: PaginationQueryDto,
  ): Promise<PaginatedResult<TaskResponse>> {
    const accessFilter = await this.buildAccessFilter(user);
    const result = await this.taskRepository.findUpcoming(
      accessFilter,
      queryDto,
      TASK_UPCOMING_DAYS,
    );

    return {
      data: TaskMapper.toResponseList(result.data),
      meta: result.meta,
    };
  }

  async findCalendar(
    queryDto: TaskCalendarQueryDto,
    user: AuthenticatedUser,
  ): Promise<TaskResponse[]> {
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
    if (diffDays > TASK_CALENDAR_MAX_DAYS) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Calendar window cannot exceed ${TASK_CALENDAR_MAX_DAYS} days`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const accessFilter = await this.buildAccessFilter(user);
    const clauses: Record<string, unknown>[] = [];
    if (queryDto.assignedTo) {
      clauses.push({ assignedTo: new Types.ObjectId(queryDto.assignedTo) });
    }
    if (queryDto.status) clauses.push({ status: queryDto.status });
    if (queryDto.priority) clauses.push({ priority: queryDto.priority });
    if (queryDto.taskType) clauses.push({ taskType: queryDto.taskType });

    const filter = this.combineClauses(accessFilter, ...clauses);

    const tasks = await this.taskRepository.findCalendar(
      filter,
      startDate,
      endDate,
    );
    return TaskMapper.toResponseList(tasks);
  }

  async getSummary(user: AuthenticatedUser): Promise<{
    total: number;
    byStatus: Record<string, number>;
    byPriority: Record<string, number>;
    completionRate: number;
    overdueCount: number;
  }> {
    const accessFilter = await this.buildAccessFilter(user);
    return this.taskRepository.getSummary(accessFilter);
  }

  async findDueReminders(user: AuthenticatedUser): Promise<TaskResponse[]> {
    const tasks = await this.taskRepository.findDueReminders(user.userId);
    return TaskMapper.toResponseList(tasks);
  }

  async findById(id: string, user: AuthenticatedUser): Promise<TaskResponse> {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid task ID format',
        HttpStatus.BAD_REQUEST,
      );
    }
    const taskId = new Types.ObjectId(id);
    const task = await this.taskRepository.findById(taskId);
    if (!task) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Task not found',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.verifyTaskAccess(task, user);
    return TaskMapper.toResponse(task);
  }

  async update(
    id: string,
    dto: UpdateTaskDto,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid task ID format',
        HttpStatus.BAD_REQUEST,
      );
    }
    const taskId = new Types.ObjectId(id);
    const task = await this.taskRepository.findById(taskId);
    if (!task) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Task not found',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.verifyTaskAccess(task, user);

    const updatePayload: Record<string, unknown> = {};

    if (dto.title !== undefined) updatePayload.title = dto.title.trim();
    if (dto.description !== undefined)
      updatePayload.description = dto.description?.trim() ?? null;
    if (dto.priority !== undefined) updatePayload.priority = dto.priority;
    if (dto.taskType !== undefined) updatePayload.taskType = dto.taskType;
    if (dto.dueTime !== undefined)
      updatePayload.dueTime = dto.dueTime?.trim() ?? null;
    if (dto.estimatedDurationMinutes !== undefined)
      updatePayload.estimatedDurationMinutes = dto.estimatedDurationMinutes;
    if (dto.completionNotes !== undefined)
      updatePayload.completionNotes = dto.completionNotes?.trim() ?? null;
    if (dto.reminderOffsetMinutes !== undefined)
      updatePayload.reminderOffsetMinutes = dto.reminderOffsetMinutes;
    if (dto.reminderChannels !== undefined)
      updatePayload.reminderChannels = dto.reminderChannels;
    if (dto.startDate !== undefined)
      updatePayload.startDate = dto.startDate ? new Date(dto.startDate) : null;
    if (dto.dueDate !== undefined)
      updatePayload.dueDate = new Date(dto.dueDate);
    if (dto.tags !== undefined) updatePayload.tags = dto.tags;

    // Polymorphic association update check
    const scopeCtx = await this.resolveScopeContext(user);
    const newRelatedType =
      dto.relatedToType !== undefined ? dto.relatedToType : task.relatedToType;
    const newRelatedId =
      dto.relatedToId !== undefined
        ? dto.relatedToId
          ? new Types.ObjectId(dto.relatedToId)
          : null
        : task.relatedToId;

    if (dto.relatedToType !== undefined || dto.relatedToId !== undefined) {
      await this.validateRelatedEntity(
        newRelatedType,
        newRelatedId,
        undefined,
        scopeCtx?.scope,
      );
      updatePayload.relatedToType = newRelatedType ?? null;
      updatePayload.relatedToId = newRelatedId ?? null;
    }

    // Reminder update rule
    if (dto.reminderAt !== undefined) {
      if (dto.reminderAt === null) {
        updatePayload.reminderAt = null;
        updatePayload.isReminderSent = false;
        updatePayload.snoozedUntil = null;
      } else {
        const newReminderDate = new Date(dto.reminderAt);
        updatePayload.reminderAt = newReminderDate;
        if (newReminderDate > new Date()) {
          updatePayload.isReminderSent = false;
          updatePayload.snoozedUntil = null;
        }
      }
    }

    const updated = await this.taskRepository.updateById(taskId, updatePayload);
    if (!updated) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Task not found or update failed',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.TASK_UPDATED,
      targetModel: AuditTargetModel.TASK,
      targetId: taskId,
      details: updatePayload,
      ipAddress: null,
      userAgent: null,
    });

    await this.bumpAnalyticsEpoch();
    return TaskMapper.toResponse(updated);
  }

  async changeStatus(
    id: string,
    dto: ChangeTaskStatusDto,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid task ID format',
        HttpStatus.BAD_REQUEST,
      );
    }
    const taskId = new Types.ObjectId(id);
    const task = await this.taskRepository.findById(taskId);
    if (!task) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Task not found',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.verifyTaskAccess(task, user);

    const now = new Date();
    let validPriorStatuses: TaskStatus[] = [];
    const updatePayload: Record<string, unknown> = {
      status: dto.status,
    };

    switch (dto.status) {
      case TaskStatus.IN_PROGRESS: {
        if (task.status === TaskStatus.COMPLETED) {
          // Reopen transition
          if (
            !dto.reason ||
            dto.reason.trim().length < TASK_REOPEN_MIN_REASON_LEN
          ) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              `Reopening a completed task requires a mandatory reason (minimum ${TASK_REOPEN_MIN_REASON_LEN} characters)`,
              HttpStatus.BAD_REQUEST,
            );
          }
          validPriorStatuses = [TaskStatus.COMPLETED];
          updatePayload.completedAt = null;
          updatePayload.completedBy = null;
          const shouldResetReminder =
            task.reminderAt && new Date(task.reminderAt) > now ? false : true;
          updatePayload.isReminderSent = shouldResetReminder;
        } else {
          validPriorStatuses = [TaskStatus.PENDING, TaskStatus.DEFERRED];
        }
        break;
      }
      case TaskStatus.PENDING: {
        validPriorStatuses = [TaskStatus.IN_PROGRESS, TaskStatus.DEFERRED];
        break;
      }
      case TaskStatus.DEFERRED: {
        validPriorStatuses = [TaskStatus.PENDING, TaskStatus.IN_PROGRESS];
        break;
      }
      case TaskStatus.COMPLETED: {
        validPriorStatuses = [
          TaskStatus.PENDING,
          TaskStatus.IN_PROGRESS,
          TaskStatus.DEFERRED,
        ];
        updatePayload.completedAt = now;
        updatePayload.completedBy = user.userId;
        updatePayload.isReminderSent = true;
        if (dto.reason) {
          updatePayload.completionNotes = dto.reason.trim();
        }
        break;
      }
      case TaskStatus.CANCELLED: {
        if (
          !dto.reason ||
          dto.reason.trim().length < TASK_CANCEL_MIN_REASON_LEN
        ) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Cancellation requires a mandatory reason (minimum ${TASK_CANCEL_MIN_REASON_LEN} characters)`,
            HttpStatus.BAD_REQUEST,
          );
        }
        validPriorStatuses = [
          TaskStatus.PENDING,
          TaskStatus.IN_PROGRESS,
          TaskStatus.DEFERRED,
        ];
        updatePayload.cancelledAt = now;
        updatePayload.cancelledBy = user.userId;
        updatePayload.cancelReason = dto.reason.trim();
        updatePayload.isReminderSent = true;
        break;
      }
      default:
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Invalid target status: ${String(dto.status)}`,
          HttpStatus.BAD_REQUEST,
        );
    }

    const updated = await this.taskRepository.atomicStatusTransition(
      taskId,
      validPriorStatuses,
      updatePayload,
    );

    if (!updated) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot transition task status from ${task.status} to ${dto.status}. Concurrent update detected or invalid state transition.`,
        HttpStatus.CONFLICT,
      );
    }

    if (typeof this.taskRepository.updateRaw === 'function') {
      await this.taskRepository.updateRaw(taskId, {
        $push: {
          statusHistory: {
            fromStatus: task.status,
            toStatus: dto.status,
            changedBy: user.userId,
            changedAt: now,
            reason: dto.reason?.trim() ?? null,
          },
        },
      });
    }

    // Generate next recurring occurrence safely if task completed and recurrence enabled
    if (
      dto.status === TaskStatus.COMPLETED &&
      task.recurrence?.enabled &&
      this.taskCollaborationService
    ) {
      const nextOcc =
        this.taskCollaborationService.computeNextRecurrenceDueDate(
          task.dueDate,
          task.recurrence,
        );
      if (nextOcc) {
        const seriesId = task.recurrence.seriesId ?? task._id.toString();
        const triggerKey = `recur:${seriesId}:${nextOcc.nextOccurrence}`;
        const existingNext =
          await this.taskRepository.findByWorkflowTriggerKey(triggerKey);
        if (!existingNext) {
          const reminderAt =
            task.reminderOffsetMinutes !== null &&
            task.reminderOffsetMinutes !== undefined
              ? new Date(
                  nextOcc.nextDueDate.getTime() -
                    task.reminderOffsetMinutes * 60000,
                )
              : null;
          await this.taskRepository.create({
            title: task.title,
            description: task.description ?? null,
            status: TaskStatus.PENDING,
            priority: task.priority,
            taskType: task.taskType ?? TaskType.GENERAL,
            dueTime: task.dueTime ?? null,
            estimatedDurationMinutes: task.estimatedDurationMinutes ?? null,
            createdBy: user.userId,
            assignedTo: task.assignedTo,
            teamId: task.teamId ?? null,
            dueDate: nextOcc.nextDueDate,
            reminderAt,
            reminderOffsetMinutes: task.reminderOffsetMinutes ?? null,
            isReminderSent: false,
            relatedToType: task.relatedToType ?? null,
            relatedToId: task.relatedToId ?? null,
            tags: task.tags ?? [],
            workflowTriggerKey: triggerKey,
            recurrence: {
              ...task.recurrence,
              seriesId,
              occurrenceNumber: nextOcc.nextOccurrence,
              parentSeriesTaskId:
                task.recurrence.parentSeriesTaskId ?? task._id,
            },
          });
        }
      }
    }

    const action =
      dto.status === TaskStatus.COMPLETED
        ? AuditAction.TASK_COMPLETED
        : dto.status === TaskStatus.CANCELLED
          ? AuditAction.TASK_CANCELLED
          : dto.status === TaskStatus.DEFERRED
            ? AuditAction.TASK_DEFERRED
            : task.status === TaskStatus.COMPLETED
              ? AuditAction.TASK_REOPENED
              : AuditAction.TASK_STATUS_CHANGED;

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action,
      targetModel: AuditTargetModel.TASK,
      targetId: taskId,
      details: {
        fromStatus: task.status,
        toStatus: dto.status,
        reason: dto.reason ?? null,
      },
      ipAddress: null,
      userAgent: null,
    });

    await this.bumpAnalyticsEpoch();
    return TaskMapper.toResponse(updated);
  }

  async assign(
    id: string,
    dto: AssignTaskDto,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid task ID format',
        HttpStatus.BAD_REQUEST,
      );
    }
    const taskId = new Types.ObjectId(id);
    const task = await this.taskRepository.findById(taskId);
    if (!task) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Task not found',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.verifyTaskAccess(task, user);

    const scopeCtx = await this.resolveScopeContext(user);
    const newAssigneeId = new Types.ObjectId(dto.assignedTo);
    const teamId = await this.validateAssigneeUser(
      newAssigneeId,
      undefined,
      scopeCtx?.scope,
    );

    const updated = await this.taskRepository.updateById(taskId, {
      assignedTo: newAssigneeId,
      teamId,
      assignmentHistory: [
        ...(task.assignmentHistory ?? []),
        {
          fromUserId: task.assignedTo ?? null,
          toUserId: newAssigneeId,
          assignedBy: user.userId,
          assignedAt: new Date(),
          reason: dto.reason?.trim() ?? null,
        },
      ],
    });

    if (!updated) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Task update failed',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.TASK_ASSIGNED,
      targetModel: AuditTargetModel.TASK,
      targetId: taskId,
      details: {
        previousAssignee: task.assignedTo.toString(),
        newAssignee: newAssigneeId.toString(),
        teamId: teamId ? teamId.toString() : null,
        reason: dto.reason?.trim() ?? null,
      },
      ipAddress: null,
      userAgent: null,
    });

    if (this.taskAutomationService) {
      await this.taskAutomationService
        .notifyTaskAssigned({
          taskId,
          taskTitle: updated.title,
          newAssigneeId,
          assignedById: user.userId,
          reason: dto.reason,
        })
        .catch(() => undefined);
    }

    await this.bumpAnalyticsEpoch();
    return TaskMapper.toResponse(updated);
  }

  async bulkAssign(
    dto: BulkAssignTasksDto,
    user: AuthenticatedUser,
  ): Promise<{ modifiedCount: number }> {
    if (dto.taskIds.length > TASK_MAX_BULK_ASSIGN) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot bulk assign more than ${TASK_MAX_BULK_ASSIGN} tasks at once`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const uniqueTaskIds = Array.from(
      new Set(
        dto.taskIds
          .filter((id) => Types.ObjectId.isValid(id))
          .map((id) => new Types.ObjectId(id)),
      ),
    );

    if (uniqueTaskIds.length !== dto.taskIds.length) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'One or more task IDs are invalid or duplicated',
        HttpStatus.BAD_REQUEST,
      );
    }

    // 1. Assignee & Team Resolution + DataScope check
    const scopeCtx = await this.resolveScopeContext(user);
    const targetAssigneeId = new Types.ObjectId(dto.assignedTo);
    const targetTeamId = await this.validateAssigneeUser(
      targetAssigneeId,
      undefined,
      scopeCtx?.scope,
    );

    // 2. Batch Authorization Check (Query 2)
    const callerAccessFilter = await this.buildAccessFilter(user);
    const accessibleTasks = await this.taskRepository.findAccessibleByIds(
      uniqueTaskIds,
      callerAccessFilter,
    );

    if (accessibleTasks.length !== uniqueTaskIds.length) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'One or more tasks not found or access denied',
        HttpStatus.NOT_FOUND,
      );
    }

    // 3. Atomic Bulk Update (Query 3)
    const modifiedCount = await this.taskRepository.bulkUpdateAssignee(
      uniqueTaskIds,
      targetAssigneeId,
      targetTeamId,
    );

    if (this.taskModel && modifiedCount > 0) {
      await this.taskModel
        .updateMany(
          { _id: { $in: uniqueTaskIds }, deletedAt: null },
          {
            $push: {
              assignmentHistory: {
                fromUserId: null,
                toUserId: targetAssigneeId,
                assignedBy: user.userId,
                assignedAt: new Date(),
                reason: dto.reason?.trim() ?? null,
              },
            },
          },
        )
        .exec();
    }

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.TASK_ASSIGNED,
      targetModel: AuditTargetModel.TASK,
      targetId: uniqueTaskIds[0],
      details: {
        taskIds: uniqueTaskIds.map((id) => id.toString()),
        newAssignee: targetAssigneeId.toString(),
        teamId: targetTeamId ? targetTeamId.toString() : null,
        count: modifiedCount,
        reason: dto.reason?.trim() ?? null,
      },
      ipAddress: null,
      userAgent: null,
    });

    if (modifiedCount > 0 && this.taskAutomationService) {
      let summaryTitle = `${modifiedCount} Tasks Bulk Assigned`;
      if (
        modifiedCount === 1 &&
        typeof this.taskModel?.findById === 'function'
      ) {
        const singleTask = await this.taskModel
          .findById(uniqueTaskIds[0])
          .select('title')
          .lean()
          .exec()
          .catch(() => null);
        if (singleTask?.title) {
          summaryTitle = singleTask.title;
        }
      }
      await this.taskAutomationService
        .notifyTaskAssigned({
          taskId: uniqueTaskIds[0],
          taskTitle: summaryTitle,
          newAssigneeId: targetAssigneeId,
          assignedById: user.userId,
          reason: dto.reason,
        })
        .catch(() => undefined);
    }

    await this.bumpAnalyticsEpoch();
    return { modifiedCount };
  }

  async complete(
    id: string,
    user: AuthenticatedUser,
    dto?: CompleteTaskDto,
  ): Promise<TaskResponse> {
    return this.changeStatus(
      id,
      { status: TaskStatus.COMPLETED, reason: dto?.completionNotes },
      user,
    );
  }

  async cancel(
    id: string,
    dto: CancelTaskDto,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    return this.changeStatus(
      id,
      { status: TaskStatus.CANCELLED, reason: dto.reason },
      user,
    );
  }

  async snooze(
    id: string,
    dto: SnoozeTaskDto,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid task ID format',
        HttpStatus.BAD_REQUEST,
      );
    }
    const taskId = new Types.ObjectId(id);
    const task = await this.taskRepository.findById(taskId);
    if (!task) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Task not found',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.verifyTaskAccess(task, user);

    const snoozeDate = new Date(dto.snoozedUntil);
    if (isNaN(snoozeDate.getTime()) || snoozeDate <= new Date()) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'snoozedUntil must be a valid future date',
        HttpStatus.BAD_REQUEST,
      );
    }

    const updated = await this.taskRepository.updateById(taskId, {
      reminderAt: snoozeDate,
      snoozedUntil: snoozeDate,
      isReminderSent: false,
    });

    if (!updated) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Failed to snooze reminder',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.TASK_SNOOZED,
      targetModel: AuditTargetModel.TASK,
      targetId: taskId,
      details: { snoozedUntil: snoozeDate },
      ipAddress: null,
      userAgent: null,
    });

    return TaskMapper.toResponse(updated);
  }

  async delete(
    id: string,
    user: AuthenticatedUser,
  ): Promise<{ success: boolean }> {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid task ID format',
        HttpStatus.BAD_REQUEST,
      );
    }
    const taskId = new Types.ObjectId(id);
    const task = await this.taskRepository.findById(taskId);
    if (!task) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Task not found',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.verifyTaskAccess(task, user);

    const deleted = await this.taskRepository.softDelete(taskId, user.userId);
    if (!deleted) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Failed to delete task',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.TASK_DELETED,
      targetModel: AuditTargetModel.TASK,
      targetId: taskId,
      details: { title: task.title },
      ipAddress: null,
      userAgent: null,
    });

    await this.bumpAnalyticsEpoch();
    return { success: true };
  }

  // =========================================================================
  // Enterprise Collaboration: Checklist, Comments, Attachments, Followers,
  // Subtasks, Dependencies, CSV Export & Productivity Analytics
  // =========================================================================

  private async loadAuthorizedTask(
    id: string,
    user: AuthenticatedUser,
  ): Promise<{ taskId: Types.ObjectId; task: TaskLean }> {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid task ID format',
        HttpStatus.BAD_REQUEST,
      );
    }
    const taskId = new Types.ObjectId(id);
    const task = await this.taskRepository.findById(taskId);
    if (!task) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Task not found',
        HttpStatus.NOT_FOUND,
      );
    }
    await this.verifyTaskAccess(task, user);
    return { taskId, task };
  }

  async addChecklistItem(
    id: string,
    dto: ChecklistItemInputDto,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    const { taskId, task } = await this.loadAuthorizedTask(id, user);
    const nextChecklist = [
      ...(task.checklist ?? []),
      {
        itemId: randomUUID(),
        title: dto.title.trim(),
        isCompleted: Boolean(dto.isCompleted),
        completedAt: dto.isCompleted ? new Date() : null,
        completedBy: dto.isCompleted ? user.userId : null,
      },
    ];
    const updated = await this.taskRepository.updateById(taskId, {
      checklist: nextChecklist,
    });
    return TaskMapper.toResponse(updated!);
  }

  async toggleChecklistItem(
    id: string,
    itemId: string,
    dto: ToggleChecklistItemDto,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    const { taskId, task } = await this.loadAuthorizedTask(id, user);
    const existing = task.checklist ?? [];
    if (!existing.some((c) => c.itemId === itemId)) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Checklist item not found',
        HttpStatus.NOT_FOUND,
      );
    }
    const nextChecklist = existing.map((c) =>
      c.itemId === itemId
        ? {
            ...c,
            isCompleted: dto.isCompleted,
            completedAt: dto.isCompleted ? new Date() : null,
            completedBy: dto.isCompleted ? user.userId : null,
          }
        : c,
    );
    const updated = await this.taskRepository.updateById(taskId, {
      checklist: nextChecklist,
    });
    return TaskMapper.toResponse(updated!);
  }

  async removeChecklistItem(
    id: string,
    itemId: string,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    const { taskId, task } = await this.loadAuthorizedTask(id, user);
    const nextChecklist = (task.checklist ?? []).filter(
      (c) => c.itemId !== itemId,
    );
    const updated = await this.taskRepository.updateById(taskId, {
      checklist: nextChecklist,
    });
    return TaskMapper.toResponse(updated!);
  }

  async addComment(
    id: string,
    dto: AddTaskCommentDto,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    const { taskId, task } = await this.loadAuthorizedTask(id, user);
    const mentionIds = (dto.mentions ?? [])
      .filter((m) => Types.ObjectId.isValid(m))
      .map((m) => new Types.ObjectId(m));

    const nextComments = [
      ...(task.comments ?? []),
      {
        commentId: randomUUID(),
        authorId: user.userId,
        body: dto.body.trim(),
        mentions: mentionIds,
        createdAt: new Date(),
        updatedAt: null,
      },
    ];
    const updated = await this.taskRepository.updateById(taskId, {
      comments: nextComments,
    });
    return TaskMapper.toResponse(updated!);
  }

  async removeComment(
    id: string,
    commentId: string,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    const { taskId, task } = await this.loadAuthorizedTask(id, user);
    const target = (task.comments ?? []).find((c) => c.commentId === commentId);
    if (!target) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Comment not found',
        HttpStatus.NOT_FOUND,
      );
    }
    const isAdminOrManager =
      (await this.isUserAdmin(user.userId)) ||
      (await this.isUserManager(user.userId));
    if (
      target.authorId.toString() !== user.userId.toString() &&
      !isAdminOrManager
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only comment author or manager can remove comment',
        HttpStatus.FORBIDDEN,
      );
    }
    const updated = await this.taskRepository.updateById(taskId, {
      comments: (task.comments ?? []).filter((c) => c.commentId !== commentId),
    });
    return TaskMapper.toResponse(updated!);
  }

  async addAttachment(
    id: string,
    dto: AddTaskAttachmentDto,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    const { taskId, task } = await this.loadAuthorizedTask(id, user);
    const nextAttachments = [
      ...(task.attachments ?? []),
      {
        attachmentId: randomUUID(),
        fileName: dto.fileName.trim(),
        fileUrl: dto.fileUrl.trim(),
        mimeType: dto.mimeType ?? null,
        fileSize: dto.fileSize ?? null,
        uploadedBy: user.userId,
        uploadedAt: new Date(),
      },
    ];
    const updated = await this.taskRepository.updateById(taskId, {
      attachments: nextAttachments,
    });
    return TaskMapper.toResponse(updated!);
  }

  async removeAttachment(
    id: string,
    attachmentId: string,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    const { taskId, task } = await this.loadAuthorizedTask(id, user);
    const updated = await this.taskRepository.updateById(taskId, {
      attachments: (task.attachments ?? []).filter(
        (a) => a.attachmentId !== attachmentId,
      ),
    });
    return TaskMapper.toResponse(updated!);
  }

  async updateFollowers(
    id: string,
    dto: UpdateTaskFollowersDto,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    const { taskId } = await this.loadAuthorizedTask(id, user);
    const scopeCtx = await this.resolveScopeContext(user);
    const followerIds = await this.validateFollowerIds(
      dto.followerIds,
      scopeCtx?.scope,
    );
    const updated = await this.taskRepository.updateById(taskId, {
      followerIds,
    });
    return TaskMapper.toResponse(updated!);
  }

  async updateDependencies(
    id: string,
    dto: UpdateTaskDependenciesDto,
    user: AuthenticatedUser,
  ): Promise<TaskResponse> {
    const { taskId } = await this.loadAuthorizedTask(id, user);
    const depIds = await this.validateDependencyIds(dto.dependsOnTaskIds, user);
    if (this.taskCollaborationService && depIds.length > 0) {
      await this.taskCollaborationService.assertNoDependencyCycle(
        taskId,
        depIds,
      );
    }
    const updated = await this.taskRepository.updateById(taskId, {
      dependsOnTaskIds: depIds,
    });
    return TaskMapper.toResponse(updated!);
  }

  async listSubtasks(
    id: string,
    user: AuthenticatedUser,
  ): Promise<TaskResponse[]> {
    const { taskId } = await this.loadAuthorizedTask(id, user);
    const accessFilter = await this.buildAccessFilter(user);
    const subs = await this.taskRepository.findSubtasks(taskId, accessFilter);
    return TaskMapper.toResponseList(subs);
  }

  async exportTasksCsv(
    queryDto: ListTasksQueryDto,
    user: AuthenticatedUser,
    res: Response,
  ): Promise<void> {
    const accessFilter = await this.buildAccessFilter(user);
    const queryClauses = this.buildQueryClausesFromDto(queryDto);
    const filter = this.combineClauses(accessFilter, ...queryClauses);

    const rowsRaw = await this.taskRepository.findAllForExport(filter, 2000);
    const mapped = TaskMapper.toResponseList(rowsRaw);

    const headers = [
      { key: 'id', label: 'Task ID' },
      { key: 'title', label: 'Title' },
      { key: 'taskType', label: 'Task Type' },
      { key: 'status', label: 'Status' },
      { key: 'priority', label: 'Priority' },
      { key: 'assignee', label: 'Assignee' },
      { key: 'creator', label: 'Created By' },
      { key: 'relatedToType', label: 'Related Entity' },
      { key: 'relatedToId', label: 'Related Entity ID' },
      { key: 'dueDate', label: 'Due Date' },
      { key: 'completedAt', label: 'Completed At' },
      { key: 'escalationLevel', label: 'Escalation Level' },
      { key: 'tags', label: 'Tags' },
      { key: 'createdAt', label: 'Created At' },
    ];

    const rows = mapped.map((t) => ({
      id: t.id,
      title: t.title,
      taskType: t.taskType,
      status: t.status,
      priority: t.priority,
      assignee: t.assignee?.email ?? t.assignedTo,
      creator: t.creator?.email ?? t.createdBy,
      relatedToType: t.relatedToType ?? '',
      relatedToId: t.relatedToId ?? '',
      dueDate: t.dueDate ? new Date(t.dueDate).toISOString() : '',
      completedAt: t.completedAt ? new Date(t.completedAt).toISOString() : '',
      escalationLevel: t.escalationLevel,
      tags: (t.tags ?? []).join('; '),
      createdAt: t.createdAt ? new Date(t.createdAt).toISOString() : '',
    }));

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.TASK_EXPORTED,
      targetModel: AuditTargetModel.TASK,
      targetId: user.userId,
      details: { count: rows.length },
      ipAddress: null,
      userAgent: null,
    });

    const csv = buildCsvDocument(headers, rows);
    const filename = `crm-tasks-export-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Row-Count', rows.length.toString());
    res.send(csv);
  }

  async getProductivityDashboard(user: AuthenticatedUser) {
    const scopeCtx = await this.resolveScopeContext(user);
    const rawScope = scopeCtx?.scope;
    const scope =
      rawScope && isUnrestrictedOrgScope(rawScope) && this.dataScopeService
        ? await this.dataScopeService.resolveCallerDataScope(user, {
            includeOrgOwnerIds: true,
          })
        : rawScope;
    const ownerIds = scope?.ownerIds ?? [user.userId];
    const now = new Date();
    const startOfToday = new Date(now);
    startOfToday.setUTCHours(0, 0, 0, 0);
    const endOfToday = new Date(now);
    endOfToday.setUTCHours(23, 59, 59, 999);
    const weekAgo = new Date(now.getTime() - 7 * 86400000);

    const accessFilter = await this.buildAccessFilter(user);
    const summary = await this.taskRepository.getSummary(accessFilter);

    const teamWorkload: Array<{
      userId: string;
      name: string;
      email: string;
      openTasks: number;
      overdueTasks: number;
      completedTasks: number;
      activitiesLast7Days: number;
      callsLogged: number;
      meetingsHeld: number;
    }> = [];

    if (this.taskModel && this.activityModel && ownerIds.length > 0) {
      const [taskRows, actRows, users, employees] = await Promise.all([
        this.taskModel
          .aggregate<{
            _id: Types.ObjectId;
            openTasks: number;
            overdueTasks: number;
            completedTasks: number;
          }>([
            {
              $match: {
                deletedAt: null,
                assignedTo: { $in: ownerIds },
              },
            },
            {
              $group: {
                _id: '$assignedTo',
                openTasks: {
                  $sum: {
                    $cond: [{ $in: ['$status', OPEN_TASK_STATUSES] }, 1, 0],
                  },
                },
                overdueTasks: {
                  $sum: {
                    $cond: [
                      {
                        $and: [
                          { $in: ['$status', OPEN_TASK_STATUSES] },
                          { $lt: ['$dueDate', now] },
                        ],
                      },
                      1,
                      0,
                    ],
                  },
                },
                completedTasks: {
                  $sum: {
                    $cond: [{ $eq: ['$status', TaskStatus.COMPLETED] }, 1, 0],
                  },
                },
              },
            },
          ])
          .exec(),
        this.activityModel
          .aggregate<{
            _id: Types.ObjectId;
            total7d: number;
            calls: number;
            meetings: number;
          }>([
            {
              $match: {
                deletedAt: null,
                performedBy: { $in: ownerIds },
                activityDate: { $gte: weekAgo },
              },
            },
            {
              $group: {
                _id: '$performedBy',
                total7d: { $sum: 1 },
                calls: {
                  $sum: {
                    $cond: [{ $eq: ['$type', ActivityType.CALL] }, 1, 0],
                  },
                },
                meetings: {
                  $sum: {
                    $cond: [{ $eq: ['$type', ActivityType.MEETING] }, 1, 0],
                  },
                },
              },
            },
          ])
          .exec(),
        typeof this.userRepository.findActiveByIds === 'function'
          ? this.userRepository.findActiveByIds(ownerIds)
          : Promise.all(
              ownerIds.map((uid) => this.userRepository.findById(uid)),
            ),
        this.employeeRepository.findAllByUserIds
          ? this.employeeRepository.findAllByUserIds(ownerIds)
          : Promise.resolve([]),
      ]);

      const taskMap = new Map(taskRows.map((r) => [r._id.toString(), r]));
      const actMap = new Map(actRows.map((r) => [r._id.toString(), r]));
      const empMap = new Map(
        employees.map((e) => [e.userId?.toString() ?? '', e]),
      );

      for (const u of users) {
        if (!u) continue;
        const uid = u._id.toString();
        const t = taskMap.get(uid);
        const a = actMap.get(uid);
        const emp = empMap.get(uid);
        const fullName = emp
          ? `${emp.firstName} ${emp.lastName}`.trim()
          : u.email;
        teamWorkload.push({
          userId: uid,
          name: fullName,
          email: u.email,
          openTasks: t?.openTasks ?? 0,
          overdueTasks: t?.overdueTasks ?? 0,
          completedTasks: t?.completedTasks ?? 0,
          activitiesLast7Days: a?.total7d ?? 0,
          callsLogged: a?.calls ?? 0,
          meetingsHeld: a?.meetings ?? 0,
        });
      }
    }

    // Active Deals lacking an open next task or recent activity
    let dealsWithoutNextActivity: Array<{
      id: string;
      title: string;
      stage: string;
      ownerId: string | null;
      lastActivityAt: Date | null;
    }> = [];

    if (this.dealModel && this.taskModel && ownerIds.length > 0) {
      const openDeals = await this.dealModel
        .find({
          deletedAt: null,
          status: DealStatus.OPEN,
          ownerId: { $in: ownerIds },
        })
        .select('_id title stage ownerId lastActivityAt updatedAt')
        .sort({ updatedAt: 1 })
        .limit(30)
        .lean()
        .exec();

      const dealIds = openDeals.map((d) => d._id);
      const openTasksForDeals = await this.taskModel
        .find({
          deletedAt: null,
          relatedToType: TaskRelatedEntityType.DEAL,
          relatedToId: { $in: dealIds },
          status: { $in: OPEN_TASK_STATUSES },
        })
        .select('relatedToId')
        .lean()
        .exec();
      const dealsWithTasks = new Set(
        openTasksForDeals
          .map((t) => t.relatedToId?.toString())
          .filter((v): v is string => Boolean(v)),
      );

      dealsWithoutNextActivity = openDeals
        .filter((d) => !dealsWithTasks.has(d._id.toString()))
        .slice(0, 10)
        .map((d) => ({
          id: d._id.toString(),
          title: d.title,
          stage: d.stage,
          ownerId: d.ownerId ? d.ownerId.toString() : null,
          lastActivityAt:
            (d as { lastActivityAt?: Date | null }).lastActivityAt ?? null,
        }));
    }

    const dueTodayCount = this.taskModel
      ? await this.taskModel
          .countDocuments(
            this.combineClauses(accessFilter, {
              deletedAt: null,
              status: { $in: OPEN_TASK_STATUSES },
              dueDate: { $gte: startOfToday, $lte: endOfToday },
            }),
          )
          .exec()
      : 0;

    return {
      scopeLevel: scope?.scopeLevel ?? 'SELF',
      summary: {
        ...summary,
        dueTodayCount,
      },
      teamWorkload,
      dealsWithoutNextActivity,
    };
  }
}
