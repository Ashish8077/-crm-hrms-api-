import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { DataScopeService } from '../../dashboard/services/data-scope.service';
import { EmployeeRepository } from '../../employees/repositories/employee.repository';
import {
  RecurrenceEndType,
  RecurrenceFrequency,
  TaskType,
} from '../constants/task.constant';
import {
  CreateTaskTemplateDto,
  UpdateTaskTemplateDto,
} from '../dto/task-enterprise.dto';
import { TaskRepository } from '../repositories/task.repository';
import {
  TaskTemplate,
  TaskTemplateDocument,
  TaskTemplateScope,
} from '../schemas/task-template.schema';
import { TaskRecurrenceConfig } from '../schemas/task.schema';
import { TaskPriority } from '../constants/task-priority.constant';

export interface TaskTemplateResponse {
  id: string;
  name: string;
  description: string | null;
  taskType: string;
  defaultPriority: TaskPriority;
  dueInDays: number;
  defaultDueTime: string | null;
  estimatedDurationMinutes: number | null;
  reminderOffsetMinutes: number | null;
  defaultTags: string[];
  checklistItems: Array<{ title: string }>;
  scope: TaskTemplateScope;
  teamId: string | null;
  isActive: boolean;
  createdBy: string;
  createdAt?: Date;
  updatedAt?: Date;
}

@Injectable()
export class TaskCollaborationService {
  constructor(
    @InjectModel(TaskTemplate.name)
    private readonly taskTemplateModel: Model<TaskTemplateDocument>,
    private readonly taskRepository: TaskRepository,
    private readonly employeeRepository: EmployeeRepository,
    private readonly auditLogsService: AuditLogsService,
    private readonly dataScopeService: DataScopeService,
  ) {}

  private toTemplateResponse(
    doc: TaskTemplate & { _id: Types.ObjectId },
  ): TaskTemplateResponse {
    return {
      id: doc._id.toString(),
      name: doc.name,
      description: doc.description ?? null,
      taskType: doc.taskType ?? TaskType.GENERAL,
      defaultPriority: doc.defaultPriority ?? TaskPriority.MEDIUM,
      dueInDays: doc.dueInDays ?? 1,
      defaultDueTime: doc.defaultDueTime ?? null,
      estimatedDurationMinutes: doc.estimatedDurationMinutes ?? 30,
      reminderOffsetMinutes: doc.reminderOffsetMinutes ?? 15,
      defaultTags: doc.defaultTags ?? [],
      checklistItems: doc.checklistItems ?? [],
      scope: doc.scope ?? TaskTemplateScope.ORGANIZATION,
      teamId: doc.teamId ? doc.teamId.toString() : null,
      isActive: doc.isActive ?? true,
      createdBy: doc.createdBy.toString(),
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  }

  async listTemplates(
    user: AuthenticatedUser,
    includeInactive = false,
  ): Promise<TaskTemplateResponse[]> {
    const scope = await this.dataScopeService.resolveCallerDataScope(user);
    const employee = await this.employeeRepository.findByUserId(user.userId);

    const visibilityOr: Record<string, unknown>[] = [
      { scope: TaskTemplateScope.ORGANIZATION },
      { createdBy: user.userId },
    ];
    if (employee?.teamId) {
      visibilityOr.push({
        scope: TaskTemplateScope.TEAM,
        teamId: employee.teamId,
      });
    }
    if (scope.scopeLevel === 'ORGANIZATION') {
      visibilityOr.push({ scope: TaskTemplateScope.TEAM });
    }

    const query: Record<string, unknown> = {
      deletedAt: null,
      $or: visibilityOr,
    };
    if (!includeInactive) {
      query.isActive = true;
    }

    const rows = await this.taskTemplateModel
      .find(query)
      .sort({ name: 1, createdAt: -1 })
      .lean<Array<TaskTemplate & { _id: Types.ObjectId }>>()
      .exec();

    return rows.map((row) => this.toTemplateResponse(row));
  }

  async createTemplate(
    dto: CreateTaskTemplateDto,
    user: AuthenticatedUser,
  ): Promise<TaskTemplateResponse> {
    const scope = await this.dataScopeService.resolveCallerDataScope(user);
    const employee = await this.employeeRepository.findByUserId(user.userId);

    const targetScope = dto.scope ?? TaskTemplateScope.PERSONAL;
    if (
      targetScope === TaskTemplateScope.TEAM &&
      (!scope.canViewFinancial || scope.scopeLevel === 'SELF')
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only CRM management roles can publish team-wide task templates',
        HttpStatus.FORBIDDEN,
      );
    }

    if (
      targetScope === TaskTemplateScope.ORGANIZATION &&
      (!scope.canViewFinancial ||
        (scope.scopeLevel !== 'ORGANIZATION' &&
          scope.scopeLevel !== 'SALES_ORGANIZATION' &&
          scope.scopeLevel !== 'SALES_DEPARTMENT'))
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only Sales Head, Business Head, or Admin roles can publish organization-wide task templates',
        HttpStatus.FORBIDDEN,
      );
    }

    const [created] = await this.taskTemplateModel.create([
      {
        name: dto.name.trim(),
        description: dto.description?.trim() ?? null,
        taskType: dto.taskType ?? TaskType.GENERAL,
        defaultPriority: dto.defaultPriority ?? TaskPriority.MEDIUM,
        dueInDays: dto.dueInDays ?? 1,
        defaultDueTime: dto.defaultDueTime?.trim() ?? null,
        estimatedDurationMinutes: dto.estimatedDurationMinutes ?? 30,
        reminderOffsetMinutes: dto.reminderOffsetMinutes ?? 15,
        defaultTags: dto.defaultTags ?? [],
        checklistItems: (dto.checklistItems ?? []).map((item) => ({
          title: item.title.trim(),
        })),
        scope: targetScope,
        teamId:
          targetScope === TaskTemplateScope.TEAM
            ? (employee?.teamId ?? null)
            : null,
        isActive: true,
        createdBy: user.userId,
      },
    ]);

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.TASK_TEMPLATE_CREATED,
      targetModel: AuditTargetModel.TASK_TEMPLATE,
      targetId: created._id,
      details: { name: created.name, scope: created.scope },
      ipAddress: null,
      userAgent: null,
    });

    return this.toTemplateResponse(created.toObject());
  }

  async updateTemplate(
    id: string,
    dto: UpdateTaskTemplateDto,
    user: AuthenticatedUser,
  ): Promise<TaskTemplateResponse> {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid template ID format',
        HttpStatus.BAD_REQUEST,
      );
    }

    const templateId = new Types.ObjectId(id);
    const existing = await this.taskTemplateModel
      .findOne({ _id: templateId, deletedAt: null })
      .lean<TaskTemplate & { _id: Types.ObjectId }>()
      .exec();

    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Task template not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const scope = await this.dataScopeService.resolveCallerDataScope(user);
    const isOwner = existing.createdBy.toString() === user.userId.toString();
    const canManageOrg =
      scope.canViewFinancial &&
      (scope.scopeLevel === 'ORGANIZATION' ||
        scope.scopeLevel === 'SALES_ORGANIZATION');
    const canManageSubtree =
      scope.canViewFinancial &&
      (scope.scopeLevel === 'SALES_DEPARTMENT' ||
        scope.scopeLevel === 'TEAM') &&
      scope.ownerIds.some((id) => id.equals(existing.createdBy));
    if (!isOwner && !canManageOrg && !canManageSubtree) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You do not have permission to update this task template',
        HttpStatus.FORBIDDEN,
      );
    }

    const setPayload: Record<string, unknown> = { updatedBy: user.userId };
    if (dto.name !== undefined) setPayload.name = dto.name.trim();
    if (dto.description !== undefined)
      setPayload.description = dto.description?.trim() ?? null;
    if (dto.taskType !== undefined) setPayload.taskType = dto.taskType;
    if (dto.defaultPriority !== undefined)
      setPayload.defaultPriority = dto.defaultPriority;
    if (dto.dueInDays !== undefined) setPayload.dueInDays = dto.dueInDays;
    if (dto.defaultDueTime !== undefined)
      setPayload.defaultDueTime = dto.defaultDueTime?.trim() ?? null;
    if (dto.estimatedDurationMinutes !== undefined)
      setPayload.estimatedDurationMinutes = dto.estimatedDurationMinutes;
    if (dto.reminderOffsetMinutes !== undefined)
      setPayload.reminderOffsetMinutes = dto.reminderOffsetMinutes;
    if (dto.defaultTags !== undefined) setPayload.defaultTags = dto.defaultTags;
    if (dto.checklistItems !== undefined) {
      setPayload.checklistItems = dto.checklistItems.map((c) => ({
        title: c.title.trim(),
      }));
    }
    if (dto.isActive !== undefined) setPayload.isActive = dto.isActive;

    const updated = await this.taskTemplateModel
      .findOneAndUpdate(
        { _id: templateId, deletedAt: null },
        { $set: setPayload },
        { new: true, runValidators: true },
      )
      .lean<TaskTemplate & { _id: Types.ObjectId }>()
      .exec();

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.TASK_TEMPLATE_UPDATED,
      targetModel: AuditTargetModel.TASK_TEMPLATE,
      targetId: templateId,
      details: setPayload,
      ipAddress: null,
      userAgent: null,
    });

    return this.toTemplateResponse(updated!);
  }

  async deleteTemplate(
    id: string,
    user: AuthenticatedUser,
  ): Promise<{ success: boolean }> {
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid template ID format',
        HttpStatus.BAD_REQUEST,
      );
    }

    const templateId = new Types.ObjectId(id);
    const existing = await this.taskTemplateModel
      .findOne({ _id: templateId, deletedAt: null })
      .lean<TaskTemplate & { _id: Types.ObjectId }>()
      .exec();

    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Task template not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const scope = await this.dataScopeService.resolveCallerDataScope(user);
    const isOwner = existing.createdBy.toString() === user.userId.toString();
    const canManageOrg =
      scope.canViewFinancial &&
      (scope.scopeLevel === 'ORGANIZATION' ||
        scope.scopeLevel === 'SALES_ORGANIZATION');
    const canManageSubtree =
      scope.canViewFinancial &&
      (scope.scopeLevel === 'SALES_DEPARTMENT' ||
        scope.scopeLevel === 'TEAM') &&
      scope.ownerIds.some((id) => id.equals(existing.createdBy));
    if (!isOwner && !canManageOrg && !canManageSubtree) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You do not have permission to delete this task template',
        HttpStatus.FORBIDDEN,
      );
    }

    await this.taskTemplateModel
      .updateOne(
        { _id: templateId, deletedAt: null },
        {
          $set: {
            deletedAt: new Date(),
            isActive: false,
            updatedBy: user.userId,
          },
        },
      )
      .exec();

    await this.auditLogsService.createAuditLog({
      actorId: user.userId,
      action: AuditAction.TASK_TEMPLATE_DELETED,
      targetModel: AuditTargetModel.TASK_TEMPLATE,
      targetId: templateId,
      details: { name: existing.name },
      ipAddress: null,
      userAgent: null,
    });

    return { success: true };
  }

  /**
   * Prevents self-links and circular graphs in task dependencies via bounded BFS.
   */
  async assertNoDependencyCycle(
    taskId: Types.ObjectId,
    proposedDependencies: Types.ObjectId[],
  ): Promise<void> {
    const taskIdStr = taskId.toString();
    const queue: Types.ObjectId[] = [];
    const visited = new Set<string>([taskIdStr]);

    for (const depId of proposedDependencies) {
      if (depId.toString() === taskIdStr) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'A task cannot depend on itself',
          HttpStatus.BAD_REQUEST,
        );
      }
      queue.push(depId);
    }

    let steps = 0;
    const maxGraphNodes = 100;

    while (queue.length > 0 && steps < maxGraphNodes) {
      steps += 1;
      const current = queue.shift()!;
      const currentStr = current.toString();
      if (visited.has(currentStr)) {
        continue;
      }
      visited.add(currentStr);

      const node = await this.taskRepository.findDependencyGraphIds(current);
      if (!node) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          `Dependency task ${currentStr} not found`,
          HttpStatus.NOT_FOUND,
        );
      }

      for (const nextDep of node.dependsOnTaskIds ?? []) {
        if (nextDep.toString() === taskIdStr) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Circular task dependency detected',
            HttpStatus.BAD_REQUEST,
          );
        }
        if (!visited.has(nextDep.toString())) {
          queue.push(nextDep);
        }
      }
    }
  }

  /**
   * Computes next dueDate cleanly while preventing unbounded infinite recurrence loops.
   */
  computeNextRecurrenceDueDate(
    currentDueDate: Date,
    config?: TaskRecurrenceConfig | null,
  ): { nextDueDate: Date; nextOccurrence: number } | null {
    if (!config || !config.enabled) return null;

    const currentOcc = config.occurrenceNumber ?? 1;
    const cappedMax = Math.min(config.maxOccurrences ?? 52, 52);

    if (
      config.endType === RecurrenceEndType.AFTER_OCCURRENCES &&
      currentOcc >= cappedMax
    ) {
      return null;
    }

    if (config.endType === RecurrenceEndType.NEVER && currentOcc >= 52) {
      // Safety ceiling per chain to avoid runaway task creation without human renewal
      return null;
    }

    const interval = Math.max(1, Math.min(config.interval ?? 1, 90));
    const nextDue = new Date(currentDueDate);

    switch (config.frequency) {
      case RecurrenceFrequency.DAILY:
        nextDue.setUTCDate(nextDue.getUTCDate() + interval);
        break;
      case RecurrenceFrequency.WEEKLY:
        nextDue.setUTCDate(nextDue.getUTCDate() + interval * 7);
        break;
      case RecurrenceFrequency.MONTHLY:
        nextDue.setUTCMonth(nextDue.getUTCMonth() + interval);
        break;
      default:
        return null;
    }

    if (
      config.endType === RecurrenceEndType.ON_DATE &&
      config.endDate &&
      nextDue > new Date(config.endDate)
    ) {
      return null;
    }

    return { nextDueDate: nextDue, nextOccurrence: currentOcc + 1 };
  }
}
