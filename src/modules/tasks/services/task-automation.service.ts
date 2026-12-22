import {
  HttpStatus,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomUUID } from 'crypto';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { RedisService } from '../../../common/redis/redis.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { DataScopeService } from '../../dashboard/services/data-scope.service';
import { DASHBOARD_DEALS_EPOCH_KEY } from '../../dashboard/constants/dashboard-cache.constant';
import { EmployeeRepository } from '../../employees/repositories/employee.repository';
import { ActiveEmploymentStatuses } from '../../employees/constants/employee.constant';
import { RoleRepository } from '../../roles/repositories/role.repository';
import { SystemRole } from '../../roles/constants/role.constant';
import { UserRepository } from '../../users/repositories/user.repository';
import { UserStatus } from '../../users/constants/user-status.constant';
import { TaskPriority } from '../constants/task-priority.constant';
import { TaskStatus } from '../constants/task-status.constant';
import { TaskType } from '../constants/task.constant';
import {
  CreateWorkflowRuleDto,
  UpdateNotificationPreferenceDto,
  UpdateWorkflowRuleDto,
} from '../dto/task-enterprise.dto';
import { TaskRepository } from '../repositories/task.repository';
import {
  ActivityNotification,
  ActivityNotificationDocument,
  NotificationCategory,
  NotificationChannel,
  NotificationDeliveryStatus,
} from '../schemas/activity-notification.schema';
import {
  ActivityWorkflowRule,
  ActivityWorkflowRuleDocument,
  EscalationTargetRole,
  WorkflowTriggerEvent,
} from '../schemas/activity-workflow-rule.schema';
import {
  NotificationPreference,
  NotificationPreferenceDocument,
} from '../schemas/notification-preference.schema';
import { TaskRelatedEntityType } from '../schemas/task.schema';

@Injectable()
export class TaskAutomationService implements OnModuleInit {
  private readonly logger = new Logger(TaskAutomationService.name);
  private readonly reminderLockKey = 'crm:tasks:durable-reminder-cron:lock';
  private readonly instanceWorkerId = `worker-${process.pid}-${randomUUID().slice(0, 6)}`;

  constructor(
    @InjectModel(ActivityWorkflowRule.name)
    private readonly workflowRuleModel: Model<ActivityWorkflowRuleDocument>,
    @InjectModel(ActivityNotification.name)
    private readonly notificationModel: Model<ActivityNotificationDocument>,
    @InjectModel(NotificationPreference.name)
    private readonly prefModel: Model<NotificationPreferenceDocument>,
    private readonly taskRepository: TaskRepository,
    private readonly employeeRepository: EmployeeRepository,
    private readonly userRepository: UserRepository,
    private readonly roleRepository: RoleRepository,
    private readonly auditLogsService: AuditLogsService,
    private readonly dataScopeService: DataScopeService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.seedDefaultWorkflowRulesIfEmpty();
    } catch (err) {
      this.logger.warn(
        `Default workflow rule bootstrap skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async seedDefaultWorkflowRulesIfEmpty(): Promise<void> {
    const existingCount = await this.workflowRuleModel
      .countDocuments({ deletedAt: null })
      .exec();
    if (existingCount > 0) return;

    const systemActorId = new Types.ObjectId('000000000000000000000000');
    await this.workflowRuleModel.insertMany([
      {
        name: 'Deal Proposal Sent — Auto Follow-up Task',
        description:
          'Creates a 2-day follow-up call task automatically when a deal moves to PROPOSAL_SENT.',
        triggerEvent: WorkflowTriggerEvent.DEAL_STAGE_PROPOSAL_SENT,
        isActive: true,
        conditions: { stageFilter: 'PROPOSAL_SENT', dueInDays: 2 },
        actionConfig: {
          taskTitleTemplate: 'Follow up on Proposal: {{dealTitle}}',
          taskType: TaskType.FOLLOW_UP,
          taskPriority: TaskPriority.HIGH,
          notifyInApp: true,
        },
        createdBy: systemActorId,
      },
      {
        name: 'Overdue Task — Escalate to Manager (24h)',
        description:
          'Notifies the assignee manager in-app when a high/open task stays overdue beyond 24 hours.',
        triggerEvent: WorkflowTriggerEvent.TASK_OVERDUE_ESCALATION,
        isActive: true,
        conditions: { escalateAfterHours: 24 },
        actionConfig: {
          escalateToRole: EscalationTargetRole.MANAGER,
          notifyInApp: true,
        },
        createdBy: systemActorId,
      },
      {
        name: 'Owner Reassigned — Instant Assignment Alert',
        description:
          'Sends an immediate in-app alert when a task is assigned or transferred.',
        triggerEvent: WorkflowTriggerEvent.OWNER_REASSIGNED,
        isActive: true,
        conditions: {},
        actionConfig: { notifyInApp: true },
        createdBy: systemActorId,
      },
      {
        name: 'Active Deal Missing Next Activity Alert',
        description:
          'Flags active deals with no scheduled upcoming task or recent activity for 5+ days.',
        triggerEvent: WorkflowTriggerEvent.DEAL_NO_NEXT_ACTIVITY,
        isActive: true,
        conditions: { inactivityDays: 5 },
        actionConfig: { notifyInApp: true },
        createdBy: systemActorId,
      },
    ]);
  }

  // ─────────────────────────────────────────────────────────────────
  // Workflow Rules Management (Super Admin / Sales Head)
  // ─────────────────────────────────────────────────────────────────

  private async assertCanManageRules(user: AuthenticatedUser): Promise<void> {
    const scope = await this.dataScopeService.resolveCallerDataScope(user);
    if (
      !scope.canViewFinancial ||
      (scope.scopeLevel !== 'ORGANIZATION' &&
        scope.scopeLevel !== 'SALES_ORGANIZATION' &&
        scope.scopeLevel !== 'SALES_DEPARTMENT')
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only Super Admin, Business Head, or Sales Head can manage CRM activity workflow rules',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  async listWorkflowRules(user: AuthenticatedUser) {
    await this.dataScopeService.resolveCallerDataScope(user);
    const rules = await this.workflowRuleModel
      .find({ deletedAt: null })
      .sort({ triggerEvent: 1, createdAt: 1 })
      .lean<Array<ActivityWorkflowRule & { _id: Types.ObjectId }>>()
      .exec();

    return rules.map((r) => ({
      id: r._id.toString(),
      name: r.name,
      description: r.description ?? null,
      triggerEvent: r.triggerEvent,
      isActive: r.isActive,
      conditions: r.conditions ?? {},
      actionConfig: r.actionConfig ?? {},
      triggerCount: r.triggerCount ?? 0,
      lastTriggeredAt: r.lastTriggeredAt ?? null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  async createWorkflowRule(
    dto: CreateWorkflowRuleDto,
    user: AuthenticatedUser,
  ) {
    await this.assertCanManageRules(user);
    const [created] = await this.workflowRuleModel.create([
      {
        name: dto.name.trim(),
        description: dto.description?.trim() ?? null,
        triggerEvent: dto.triggerEvent,
        isActive: dto.isActive ?? true,
        conditions: {
          stageFilter: dto.stageFilter ?? null,
          dueInDays: dto.dueInDays ?? 2,
          escalateAfterHours: dto.escalateAfterHours ?? 24,
          inactivityDays: dto.inactivityDays ?? 5,
        },
        actionConfig: {
          taskTitleTemplate:
            dto.taskTitleTemplate?.trim() ?? 'Follow-up required',
          taskType: dto.taskType ?? TaskType.FOLLOW_UP,
          taskPriority: dto.taskPriority ?? TaskPriority.HIGH,
          escalateToRole: dto.escalateToRole ?? EscalationTargetRole.MANAGER,
          notifyInApp: dto.notifyInApp ?? true,
        },
        createdBy: user.userId,
      },
    ]);

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.WORKFLOW_RULE_CREATED,
      targetModel: AuditTargetModel.ACTIVITY_WORKFLOW_RULE,
      targetId: created._id,
      details: { name: created.name, triggerEvent: created.triggerEvent },
      ipAddress: null,
      userAgent: null,
    });

    return {
      id: created._id.toString(),
      name: created.name,
      description: created.description ?? null,
      triggerEvent: created.triggerEvent,
      isActive: created.isActive,
      conditions: created.conditions,
      actionConfig: created.actionConfig,
      triggerCount: created.triggerCount,
      lastTriggeredAt: created.lastTriggeredAt ?? null,
    };
  }

  async updateWorkflowRule(
    id: string,
    dto: UpdateWorkflowRuleDto,
    user: AuthenticatedUser,
  ) {
    await this.assertCanManageRules(user);
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid rule ID',
        HttpStatus.BAD_REQUEST,
      );
    }

    const ruleId = new Types.ObjectId(id);
    const existing = await this.workflowRuleModel
      .findOne({ _id: ruleId, deletedAt: null })
      .lean<ActivityWorkflowRule & { _id: Types.ObjectId }>()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Workflow rule not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const setPayload: Record<string, unknown> = { updatedBy: user.userId };
    if (dto.name !== undefined) setPayload.name = dto.name.trim();
    if (dto.description !== undefined)
      setPayload.description = dto.description?.trim() ?? null;
    if (dto.isActive !== undefined) setPayload.isActive = dto.isActive;
    if (dto.dueInDays !== undefined)
      setPayload['conditions.dueInDays'] = dto.dueInDays;
    if (dto.escalateAfterHours !== undefined)
      setPayload['conditions.escalateAfterHours'] = dto.escalateAfterHours;
    if (dto.inactivityDays !== undefined)
      setPayload['conditions.inactivityDays'] = dto.inactivityDays;
    if (dto.taskTitleTemplate !== undefined)
      setPayload['actionConfig.taskTitleTemplate'] =
        dto.taskTitleTemplate.trim();
    if (dto.taskPriority !== undefined)
      setPayload['actionConfig.taskPriority'] = dto.taskPriority;
    if (dto.escalateToRole !== undefined)
      setPayload['actionConfig.escalateToRole'] = dto.escalateToRole;
    if (dto.notifyInApp !== undefined)
      setPayload['actionConfig.notifyInApp'] = dto.notifyInApp;

    const updated = await this.workflowRuleModel
      .findOneAndUpdate(
        { _id: ruleId, deletedAt: null },
        { $set: setPayload },
        { new: true, runValidators: true },
      )
      .lean<ActivityWorkflowRule & { _id: Types.ObjectId }>()
      .exec();

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.WORKFLOW_RULE_UPDATED,
      targetModel: AuditTargetModel.ACTIVITY_WORKFLOW_RULE,
      targetId: ruleId,
      details: setPayload,
      ipAddress: null,
      userAgent: null,
    });

    return {
      id: updated!._id.toString(),
      name: updated!.name,
      description: updated!.description ?? null,
      triggerEvent: updated!.triggerEvent,
      isActive: updated!.isActive,
      conditions: updated!.conditions,
      actionConfig: updated!.actionConfig,
      triggerCount: updated!.triggerCount,
      lastTriggeredAt: updated!.lastTriggeredAt ?? null,
    };
  }

  // ─────────────────────────────────────────────────────────────────
  // Notification Preferences
  // ─────────────────────────────────────────────────────────────────

  private resolveActorObjectId(user: AuthenticatedUser): Types.ObjectId {
    if (user.userId instanceof Types.ObjectId) {
      return user.userId;
    }
    return new Types.ObjectId(String(user.userId));
  }

  async getNotificationPreferences(user: AuthenticatedUser) {
    const actorId = this.resolveActorObjectId(user);
    const pref = await this.prefModel
      .findOneAndUpdate(
        { userId: actorId },
        {
          $setOnInsert: {
            userId: actorId,
            inAppEnabled: true,
            emailEnabled: false,
            pushEnabled: false,
            defaultReminderOffsetMinutes: 15,
            overdueDigestEnabled: true,
            assignmentAlertsEnabled: true,
            escalationAlertsEnabled: true,
            timezone: 'UTC',
          },
        },
        { upsert: true, new: true },
      )
      .lean<NotificationPreference & { _id: Types.ObjectId }>()
      .exec();

    return {
      userId: pref.userId.toString(),
      inAppEnabled: pref.inAppEnabled,
      emailEnabled: pref.emailEnabled,
      pushEnabled: pref.pushEnabled,
      defaultReminderOffsetMinutes: pref.defaultReminderOffsetMinutes,
      overdueDigestEnabled: pref.overdueDigestEnabled,
      assignmentAlertsEnabled: pref.assignmentAlertsEnabled,
      escalationAlertsEnabled: pref.escalationAlertsEnabled,
      timezone: pref.timezone,
    };
  }

  async updateNotificationPreferences(
    dto: UpdateNotificationPreferenceDto,
    user: AuthenticatedUser,
  ) {
    const actorId = this.resolveActorObjectId(user);
    const update: Record<string, unknown> = {};
    if (dto.inAppEnabled !== undefined) update.inAppEnabled = dto.inAppEnabled;
    if (dto.emailEnabled !== undefined) update.emailEnabled = dto.emailEnabled;
    if (dto.pushEnabled !== undefined) update.pushEnabled = dto.pushEnabled;
    if (dto.defaultReminderOffsetMinutes !== undefined)
      update.defaultReminderOffsetMinutes = dto.defaultReminderOffsetMinutes;
    if (dto.overdueDigestEnabled !== undefined)
      update.overdueDigestEnabled = dto.overdueDigestEnabled;
    if (dto.assignmentAlertsEnabled !== undefined)
      update.assignmentAlertsEnabled = dto.assignmentAlertsEnabled;
    if (dto.escalationAlertsEnabled !== undefined)
      update.escalationAlertsEnabled = dto.escalationAlertsEnabled;
    if (dto.timezone !== undefined) update.timezone = dto.timezone.trim();

    const pref = await this.prefModel
      .findOneAndUpdate(
        { userId: actorId },
        { $set: update, $setOnInsert: { userId: actorId } },
        { upsert: true, new: true, runValidators: true },
      )
      .lean<NotificationPreference & { _id: Types.ObjectId }>()
      .exec();

    return {
      userId: pref.userId.toString(),
      inAppEnabled: pref.inAppEnabled,
      emailEnabled: pref.emailEnabled,
      pushEnabled: pref.pushEnabled,
      defaultReminderOffsetMinutes: pref.defaultReminderOffsetMinutes,
      overdueDigestEnabled: pref.overdueDigestEnabled,
      assignmentAlertsEnabled: pref.assignmentAlertsEnabled,
      escalationAlertsEnabled: pref.escalationAlertsEnabled,
      timezone: pref.timezone,
    };
  }

  // ─────────────────────────────────────────────────────────────────
  // Notifications Feed & Lifecycle
  // ─────────────────────────────────────────────────────────────────

  async listMyNotifications(user: AuthenticatedUser, limit = 30) {
    const actorId = this.resolveActorObjectId(user);
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const [items, unreadCount] = await Promise.all([
      this.notificationModel
        .find({
          userId: actorId,
          deletedAt: null,
          status: {
            $nin: [
              NotificationDeliveryStatus.DISMISSED,
              NotificationDeliveryStatus.PROVIDER_NOT_CONFIGURED,
            ],
          },
        })
        .sort({ createdAt: -1 })
        .limit(safeLimit)
        .lean<Array<ActivityNotification & { _id: Types.ObjectId }>>()
        .exec(),
      this.notificationModel
        .countDocuments({
          userId: actorId,
          deletedAt: null,
          readAt: null,
          status: {
            $in: [
              NotificationDeliveryStatus.DELIVERED,
              NotificationDeliveryStatus.PENDING,
            ],
          },
        })
        .exec(),
    ]);

    return {
      unreadCount,
      items: items.map((n) => ({
        id: n._id.toString(),
        category: n.category,
        channel: n.channel,
        status: n.status,
        title: n.title,
        message: n.message,
        entityType: n.entityType ?? null,
        entityId: n.entityId ? n.entityId.toString() : null,
        scheduledFor: n.scheduledFor ?? null,
        deliveredAt: n.deliveredAt ?? null,
        readAt: n.readAt ?? null,
        snoozedUntil: n.snoozedUntil ?? null,
        createdAt: n.createdAt,
      })),
    };
  }

  async markNotificationRead(id: string, user: AuthenticatedUser) {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid notification ID',
        HttpStatus.BAD_REQUEST,
      );
    }
    const actorId = this.resolveActorObjectId(user);
    const updated = await this.notificationModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(id),
          userId: actorId,
          deletedAt: null,
        },
        {
          $set: {
            readAt: new Date(),
            status: NotificationDeliveryStatus.READ,
          },
        },
        { new: true },
      )
      .lean<ActivityNotification & { _id: Types.ObjectId }>()
      .exec();

    if (!updated) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Notification not found',
        HttpStatus.NOT_FOUND,
      );
    }

    return {
      id: updated._id.toString(),
      status: updated.status,
      readAt: updated.readAt,
    };
  }

  async markAllNotificationsRead(user: AuthenticatedUser) {
    const actorId = this.resolveActorObjectId(user);
    const res = await this.notificationModel
      .updateMany(
        {
          userId: actorId,
          deletedAt: null,
          readAt: null,
          status: {
            $in: [
              NotificationDeliveryStatus.DELIVERED,
              NotificationDeliveryStatus.PENDING,
            ],
          },
        },
        {
          $set: {
            readAt: new Date(),
            status: NotificationDeliveryStatus.READ,
          },
        },
      )
      .exec();
    return { updatedCount: res.modifiedCount };
  }

  async dismissNotification(id: string, user: AuthenticatedUser) {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid notification ID',
        HttpStatus.BAD_REQUEST,
      );
    }
    const actorId = this.resolveActorObjectId(user);
    const updated = await this.notificationModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(id),
          userId: actorId,
          deletedAt: null,
        },
        {
          $set: {
            dismissedAt: new Date(),
            status: NotificationDeliveryStatus.DISMISSED,
          },
        },
        { new: true },
      )
      .lean<ActivityNotification & { _id: Types.ObjectId }>()
      .exec();

    if (!updated) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Notification not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (updated.entityType === 'Task' && updated.entityId) {
      await this.taskRepository.updateById(updated.entityId, {
        reminderDismissedAt: new Date(),
        isReminderSent: true,
      });
    }

    return { id: updated._id.toString(), status: updated.status };
  }

  async createSafeNotification(params: {
    userId: Types.ObjectId;
    category: NotificationCategory;
    title: string;
    message: string;
    channel?: NotificationChannel;
    status?: NotificationDeliveryStatus;
    entityType?: string | null;
    entityId?: Types.ObjectId | null;
    scheduledFor?: Date | null;
    idempotencyKey?: string;
  }): Promise<void> {
    try {
      await this.notificationModel.create({
        userId: params.userId,
        category: params.category,
        channel: params.channel ?? NotificationChannel.IN_APP,
        status: params.status ?? NotificationDeliveryStatus.DELIVERED,
        title: params.title,
        message: params.message,
        entityType: params.entityType ?? null,
        entityId: params.entityId ?? null,
        scheduledFor: params.scheduledFor ?? new Date(),
        deliveredAt:
          params.status === NotificationDeliveryStatus.PROVIDER_NOT_CONFIGURED
            ? null
            : new Date(),
        idempotencyKey: params.idempotencyKey,
      });
    } catch (err: unknown) {
      const errCode =
        typeof err === 'object' && err !== null && 'code' in err
          ? (err as { code?: number }).code
          : undefined;
      if (errCode === 11000) {
        return; // Idempotent duplicate ignored cleanly
      }
      throw err;
    }
  }

  // ─────────────────────────────────────────────────────────────────
  // Durable Reminder & Escalation Scheduler (No setTimeout)
  // ─────────────────────────────────────────────────────────────────

  private async acquireDistributedLock(
    key: string,
    val: string,
    ttlMs: number,
  ): Promise<boolean> {
    if (!this.redisService) return true;
    try {
      const client = (
        this.redisService as unknown as {
          getClient?: () => {
            set: (
              k: string,
              v: string,
              pxMode: string,
              ttl: number,
              nxMode: string,
            ) => Promise<string | null>;
          };
        }
      ).getClient?.();
      if (!client) return true;
      const result = await client.set(key, val, 'PX', ttlMs, 'NX');
      return result === 'OK';
    } catch {
      // Fail closed when Redis is configured but unavailable so duplicate cron workers do not double-fire
      return false;
    }
  }

  @Cron('*/1 * * * *')
  async handleDurableReminderAndEscalationRun(): Promise<{
    remindersProcessed: number;
    escalationsTriggered: number;
  }> {
    const lockVal = `${this.instanceWorkerId}-${Date.now()}`;
    const locked = await this.acquireDistributedLock(
      this.reminderLockKey,
      lockVal,
      55000,
    );
    if (!locked) {
      return { remindersProcessed: 0, escalationsTriggered: 0 };
    }

    const remindersProcessed = await this.processDueTaskReminders();
    const escalationsTriggered = await this.processOverdueEscalations();

    return { remindersProcessed, escalationsTriggered };
  }

  async processDueTaskReminders(): Promise<number> {
    let processed = 0;
    const staleBefore = new Date(Date.now() - 5 * 60 * 1000);

    for (let i = 0; i < 50; i += 1) {
      const task = await this.taskRepository.claimNextDueReminder(
        this.instanceWorkerId,
        staleBefore,
      );
      if (!task) break;

      try {
        const pref = await this.prefModel
          .findOne({ userId: task.assignedTo })
          .lean<NotificationPreference>()
          .exec();

        const inAppAllowed = pref ? pref.inAppEnabled : true;
        const reminderStamp = task.reminderAt
          ? new Date(task.reminderAt).getTime()
          : Date.now();

        if (inAppAllowed) {
          await this.createSafeNotification({
            userId: task.assignedTo,
            category: NotificationCategory.TASK_REMINDER,
            channel: NotificationChannel.IN_APP,
            status: NotificationDeliveryStatus.DELIVERED,
            title: `Reminder: ${task.title}`,
            message: `Due ${new Date(task.dueDate).toLocaleString()} (${task.priority})`,
            entityType: 'Task',
            entityId: task._id,
            scheduledFor: task.reminderAt ?? task.dueDate,
            idempotencyKey: `task_reminder:IN_APP:${task._id.toString()}:${reminderStamp}`,
          });
        }

        if (pref?.emailEnabled || task.reminderChannels?.includes('EMAIL')) {
          await this.createSafeNotification({
            userId: task.assignedTo,
            category: NotificationCategory.TASK_REMINDER,
            channel: NotificationChannel.EMAIL,
            status: NotificationDeliveryStatus.PROVIDER_NOT_CONFIGURED,
            title: `Email Reminder Pending Provider: ${task.title}`,
            message:
              'External SMTP/email provider not configured for automated background delivery.',
            entityType: 'Task',
            entityId: task._id,
            scheduledFor: task.reminderAt ?? task.dueDate,
            idempotencyKey: `task_reminder:EMAIL:${task._id.toString()}:${reminderStamp}`,
          });
        }

        await this.taskRepository.updateById(task._id, {
          isReminderSent: true,
          reminderLastError: null,
        });

        await this.auditLogsService.createAuditLog({
          actorId: task.assignedTo,
          action: AuditAction.REMINDER_DISPATCHED,
          targetModel: AuditTargetModel.TASK,
          targetId: task._id,
          details: {
            channel: inAppAllowed ? 'IN_APP' : 'SKIPPED_BY_PREF',
            workerId: this.instanceWorkerId,
          },
          ipAddress: null,
          userAgent: null,
        });

        processed += 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.taskRepository.updateById(task._id, {
          reminderLastError: msg.slice(0, 500),
          reminderClaimedAt: null,
          reminderClaimedBy: null,
        });
      }
    }

    return processed;
  }

  async processOverdueEscalations(): Promise<number> {
    const activeRules = await this.workflowRuleModel
      .find({
        triggerEvent: WorkflowTriggerEvent.TASK_OVERDUE_ESCALATION,
        isActive: true,
        deletedAt: null,
      })
      .lean<Array<ActivityWorkflowRule & { _id: Types.ObjectId }>>()
      .exec();

    if (activeRules.length === 0) return 0;

    let escalatedCount = 0;

    for (const rule of activeRules) {
      const hours = Math.max(1, rule.conditions?.escalateAfterHours ?? 24);
      const cutoff = new Date(Date.now() - hours * 3600 * 1000);
      const candidates = await this.taskRepository.findUnescalatedOverdueTasks(
        cutoff,
        25,
      );

      for (const task of candidates) {
        const targetManagerUserId = await this.resolveEscalationRecipient(
          task.assignedTo,
          rule.actionConfig?.escalateToRole ?? EscalationTargetRole.MANAGER,
        );
        if (!targetManagerUserId) continue;

        const updated = await this.taskRepository.updateById(task._id, {
          escalationLevel: 1,
          escalatedAt: new Date(),
          escalatedTo: targetManagerUserId,
        });
        if (!updated) continue;

        await this.createSafeNotification({
          userId: targetManagerUserId,
          category: NotificationCategory.TASK_ESCALATED,
          title: `Overdue Task Escalated: ${task.title}`,
          message: `Task is overdue beyond ${hours}h and escalated under rule "${rule.name}".`,
          entityType: 'Task',
          entityId: task._id,
          idempotencyKey: `task_escalation:${rule._id.toString()}:${task._id.toString()}`,
        });

        await this.workflowRuleModel
          .updateOne(
            { _id: rule._id },
            {
              $inc: { triggerCount: 1 },
              $set: { lastTriggeredAt: new Date() },
            },
          )
          .exec();

        escalatedCount += 1;
      }
    }

    return escalatedCount;
  }

  private async isEligibleEscalationUser(
    userId: Types.ObjectId,
  ): Promise<boolean> {
    const user = await this.userRepository.findById(userId);
    if (!user || user.deletedAt || user.status !== UserStatus.ACTIVE) {
      return false;
    }
    return true;
  }

  private async resolveEscalationRecipient(
    assigneeUserId: Types.ObjectId,
    targetRole: EscalationTargetRole,
  ): Promise<Types.ObjectId | null> {
    const startEmp = await this.employeeRepository.findByUserId(assigneeUserId);
    const visitedEmpIds = new Set<string>();
    if (startEmp?._id) {
      visitedEmpIds.add(startEmp._id.toString());
    }

    let nextManagerEmpId = startEmp?.reportingManagerId
      ? new Types.ObjectId(startEmp.reportingManagerId.toString())
      : null;

    if (
      targetRole === EscalationTargetRole.MANAGER ||
      targetRole === EscalationTargetRole.SALES_HEAD
    ) {
      while (nextManagerEmpId) {
        const mgrIdStr = nextManagerEmpId.toString();
        if (visitedEmpIds.has(mgrIdStr)) break;
        visitedEmpIds.add(mgrIdStr);

        const managerEmp =
          await this.employeeRepository.findById(nextManagerEmpId);
        if (!managerEmp) break;

        const empActive =
          !managerEmp.deletedAt &&
          ActiveEmploymentStatuses.includes(managerEmp.employmentStatus);

        if (empActive && managerEmp.userId) {
          const userDoc = await this.userRepository.findById(managerEmp.userId);
          const userActive =
            Boolean(userDoc) &&
            !userDoc!.deletedAt &&
            userDoc!.status === UserStatus.ACTIVE;

          if (userActive && userDoc) {
            if (targetRole === EscalationTargetRole.MANAGER) {
              return userDoc._id;
            }
            const roles = userDoc.roleIds?.length
              ? await this.roleRepository.findActiveByIds(userDoc.roleIds)
              : [];
            const isSalesHeadOrAbove = roles.some(
              (r) =>
                r.key === (SystemRole.SALES_HEAD as string) ||
                r.key === 'business-head' ||
                r.key === (SystemRole.SUPER_ADMIN as string) ||
                r.key === (SystemRole.ADMIN as string),
            );
            if (isSalesHeadOrAbove) {
              return userDoc._id;
            }
          }
        }

        nextManagerEmpId = managerEmp.reportingManagerId
          ? new Types.ObjectId(managerEmp.reportingManagerId.toString())
          : null;
      }
    }

    const fallbackRoleKeys = [SystemRole.SUPER_ADMIN, SystemRole.ADMIN];
    for (const key of fallbackRoleKeys) {
      const role = await this.roleRepository.findByKey(key);
      if (role?._id) {
        const users = await this.userRepository.findByRoleIds([role._id]);
        for (const candidate of users) {
          if (
            candidate?._id &&
            !candidate.deletedAt &&
            candidate.status === UserStatus.ACTIVE
          ) {
            return candidate._id;
          }
        }
      }
    }

    return null;
  }

  // ─────────────────────────────────────────────────────────────────
  // CRM Workflow Automation Hooks (Idempotent & Cycle-Safe)
  // ─────────────────────────────────────────────────────────────────

  async handleDealStageTransition(params: {
    dealId: Types.ObjectId;
    dealTitle: string;
    ownerId: Types.ObjectId | null;
    newStage: string;
    actorId: Types.ObjectId;
  }): Promise<void> {
    if (!params.ownerId) return;

    const rules = await this.workflowRuleModel
      .find({
        triggerEvent: WorkflowTriggerEvent.DEAL_STAGE_PROPOSAL_SENT,
        isActive: true,
        deletedAt: null,
      })
      .lean<Array<ActivityWorkflowRule & { _id: Types.ObjectId }>>()
      .exec();

    for (const rule of rules) {
      const expectedStage = rule.conditions?.stageFilter || 'PROPOSAL_SENT';
      if (params.newStage !== expectedStage) continue;

      const triggerKey = `deal_stage:${rule._id.toString()}:${params.dealId.toString()}:${params.newStage}`;
      const alreadyCreated =
        await this.taskRepository.findByWorkflowTriggerKey(triggerKey);
      if (alreadyCreated) continue;

      const dueDays = Math.max(0, rule.conditions?.dueInDays ?? 2);
      const dueDate = new Date(Date.now() + dueDays * 86400000);
      const reminderAt = new Date(dueDate.getTime() - 15 * 60000);
      const emp = await this.employeeRepository.findByUserId(params.ownerId);

      const templateTitle =
        rule.actionConfig?.taskTitleTemplate ||
        'Follow up on Proposal: {{dealTitle}}';
      const title = templateTitle.replace('{{dealTitle}}', params.dealTitle);

      const createdTask = await this.taskRepository.create({
        title,
        description: `Automated workflow follow-up triggered when deal "${params.dealTitle}" moved to ${params.newStage}.`,
        status: TaskStatus.PENDING,
        priority: rule.actionConfig?.taskPriority ?? TaskPriority.HIGH,
        taskType:
          (rule.actionConfig?.taskType as TaskType) ?? TaskType.FOLLOW_UP,
        createdBy: params.actorId,
        assignedTo: params.ownerId,
        teamId: emp?.teamId ?? null,
        dueDate,
        reminderAt,
        reminderOffsetMinutes: 15,
        isReminderSent: false,
        relatedToType: TaskRelatedEntityType.DEAL,
        relatedToId: params.dealId,
        workflowRuleId: rule._id,
        workflowTriggerKey: triggerKey,
        tags: ['workflow-auto', 'proposal-followup'],
        statusHistory: [
          {
            fromStatus: null,
            toStatus: TaskStatus.PENDING,
            changedBy: params.actorId,
            changedAt: new Date(),
            reason: `Triggered by workflow rule: ${rule.name}`,
          },
        ],
      });

      if (rule.actionConfig?.notifyInApp !== false) {
        await this.createSafeNotification({
          userId: params.ownerId,
          category: NotificationCategory.WORKFLOW_AUTOMATION,
          title: `Workflow Task Created: ${createdTask.title}`,
          message: `Due in ${dueDays} day(s) for deal "${params.dealTitle}".`,
          entityType: 'Task',
          entityId: createdTask._id,
          idempotencyKey: `wf_notif:${triggerKey}`,
        });
      }

      await this.workflowRuleModel
        .updateOne(
          { _id: rule._id },
          { $inc: { triggerCount: 1 }, $set: { lastTriggeredAt: new Date() } },
        )
        .exec();

      await this.auditLogsService.createAuditLog({
        actorId: params.actorId,
        action: AuditAction.WORKFLOW_RULE_EXECUTED,
        targetModel: AuditTargetModel.TASK,
        targetId: createdTask._id,
        details: {
          ruleId: rule._id.toString(),
          triggerEvent: rule.triggerEvent,
          dealId: params.dealId.toString(),
          stage: params.newStage,
        },
        ipAddress: null,
        userAgent: null,
      });

      if (typeof this.redisService?.incr === 'function') {
        await this.redisService
          .incr(DASHBOARD_DEALS_EPOCH_KEY)
          .catch(() => undefined);
      }
    }
  }

  async notifyTaskAssigned(params: {
    taskId: Types.ObjectId;
    taskTitle: string;
    newAssigneeId: Types.ObjectId;
    assignedById: Types.ObjectId;
    reason?: string | null;
  }): Promise<void> {
    if (params.newAssigneeId.equals(params.assignedById)) return;

    const pref = await this.prefModel
      .findOne({ userId: params.newAssigneeId })
      .lean<NotificationPreference>()
      .exec();
    if (pref && !pref.assignmentAlertsEnabled) return;

    await this.createSafeNotification({
      userId: params.newAssigneeId,
      category: NotificationCategory.TASK_ASSIGNED,
      title: `New Task Assigned: ${params.taskTitle}`,
      message: params.reason
        ? `Assigned to you (${params.reason})`
        : 'A CRM task has been assigned to you.',
      entityType: 'Task',
      entityId: params.taskId,
    });
  }
}
