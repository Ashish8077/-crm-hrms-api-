import { Types } from 'mongoose';
import {
  Task,
  TaskAiMetadata,
  TaskLean,
  TaskRelatedEntityType,
} from '../schemas/task.schema';
import { TaskStatus } from '../constants/task-status.constant';
import { TaskPriority } from '../constants/task-priority.constant';
import {
  RecurrenceEndType,
  RecurrenceFrequency,
  TaskType,
} from '../constants/task.constant';

export interface UserSummaryResponse {
  id: string;
  name?: string;
  email?: string;
}

export interface TaskChecklistItemResponse {
  itemId: string;
  title: string;
  isCompleted: boolean;
  completedAt: Date | null;
  completedBy: string | null;
}

export interface TaskCommentResponse {
  commentId: string;
  authorId: string;
  body: string;
  mentions: string[];
  createdAt: Date;
  updatedAt: Date | null;
}

export interface TaskAttachmentResponse {
  attachmentId: string;
  fileName: string;
  fileUrl: string;
  mimeType: string | null;
  fileSize: number | null;
  uploadedBy: string;
  uploadedAt: Date;
}

export interface TaskRecurrenceResponse {
  enabled: boolean;
  frequency: RecurrenceFrequency;
  interval: number;
  endType: RecurrenceEndType;
  endDate: Date | null;
  maxOccurrences: number | null;
  seriesId: string | null;
  occurrenceNumber: number;
  parentSeriesTaskId: string | null;
}

export interface TaskResponse {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  createdBy: string;
  creator?: UserSummaryResponse | null;
  assignedTo: string;
  assignee?: UserSummaryResponse | null;
  teamId: string | null;
  startDate: Date | null;
  dueDate: Date;
  completedAt: Date | null;
  completedBy: string | null;
  cancelledAt: Date | null;
  cancelledBy: string | null;
  cancelReason: string | null;
  relatedToType: TaskRelatedEntityType | null;
  relatedToId: string | null;
  reminderAt: Date | null;
  isReminderSent: boolean;
  snoozedUntil: Date | null;
  tags: string[];
  taskType?: TaskType;
  dueTime?: string | null;
  estimatedDurationMinutes?: number | null;
  completionNotes?: string | null;
  checklist?: TaskChecklistItemResponse[];
  comments?: TaskCommentResponse[];
  attachments?: TaskAttachmentResponse[];
  followerIds?: string[];
  parentTaskId?: string | null;
  dependsOnTaskIds?: string[];
  recurrence?: TaskRecurrenceResponse | null;
  templateId?: string | null;
  workflowRuleId?: string | null;
  reminderOffsetMinutes?: number | null;
  reminderChannels?: string[];
  reminderDismissedAt?: Date | null;
  escalationLevel?: number;
  escalatedAt?: Date | null;
  statusHistory?: Array<{
    fromStatus: TaskStatus | null;
    toStatus: TaskStatus;
    changedBy: string;
    changedAt: Date;
    reason: string | null;
  }>;
  assignmentHistory?: Array<{
    fromUserId: string | null;
    toUserId: string;
    assignedBy: string;
    assignedAt: Date;
    reason: string | null;
  }>;
  aiMetadata?: TaskAiMetadata | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export class TaskMapper {
  private static extractId(val: unknown): string | null {
    if (!val) return null;
    if (typeof val === 'object' && '_id' in val) {
      return (val as { _id: Types.ObjectId })._id.toString();
    }
    return (val as Types.ObjectId).toString();
  }

  private static extractUserSummary(val: unknown): UserSummaryResponse | null {
    if (!val || typeof val !== 'object') return null;
    if ('_id' in val) {
      const u = val as {
        _id: Types.ObjectId;
        firstName?: string;
        lastName?: string;
        email?: string;
        name?: string;
      };
      const name =
        u.name ??
        ([u.firstName, u.lastName].filter(Boolean).join(' ') || undefined);
      return {
        id: u._id.toString(),
        name,
        email: u.email,
      };
    }
    return null;
  }

  static toResponse(task: TaskLean | Task): TaskResponse {
    const taskId = (task as TaskLean)._id
      ? (task as TaskLean)._id.toString()
      : (task as unknown as { id: string }).id;

    const createdById = this.extractId(task.createdBy) ?? '';
    const creatorSummary = this.extractUserSummary(task.createdBy);

    const assignedToId = this.extractId(task.assignedTo) ?? '';
    const assigneeSummary = this.extractUserSummary(task.assignedTo);

    const teamIdStr = this.extractId(task.teamId);
    const completedById = this.extractId(task.completedBy);
    const cancelledById = this.extractId(task.cancelledBy);
    const relatedToIdStr = this.extractId(task.relatedToId);

    return {
      id: taskId,
      title: task.title,
      description: task.description ?? null,
      status: task.status,
      priority: task.priority,
      createdBy: createdById,
      creator: creatorSummary,
      assignedTo: assignedToId,
      assignee: assigneeSummary,
      teamId: teamIdStr,
      startDate: task.startDate ?? null,
      dueDate: task.dueDate,
      completedAt: task.completedAt ?? null,
      completedBy: completedById,
      cancelledAt: task.cancelledAt ?? null,
      cancelledBy: cancelledById,
      cancelReason: task.cancelReason ?? null,
      relatedToType: task.relatedToType ?? null,
      relatedToId: relatedToIdStr,
      reminderAt: task.reminderAt ?? null,
      isReminderSent: task.isReminderSent ?? false,
      snoozedUntil: task.snoozedUntil ?? null,
      tags: task.tags ?? [],
      taskType: task.taskType ?? TaskType.GENERAL,
      dueTime: task.dueTime ?? null,
      estimatedDurationMinutes: task.estimatedDurationMinutes ?? null,
      completionNotes: task.completionNotes ?? null,
      checklist: (task.checklist ?? []).map((item) => ({
        itemId: item.itemId,
        title: item.title,
        isCompleted: Boolean(item.isCompleted),
        completedAt: item.completedAt ?? null,
        completedBy: this.extractId(item.completedBy),
      })),
      comments: (task.comments ?? []).map((comment) => ({
        commentId: comment.commentId,
        authorId: this.extractId(comment.authorId) ?? '',
        body: comment.body,
        mentions: (comment.mentions ?? [])
          .map((m) => this.extractId(m))
          .filter((v): v is string => Boolean(v)),
        createdAt: comment.createdAt,
        updatedAt: comment.updatedAt ?? null,
      })),
      attachments: (task.attachments ?? []).map((att) => ({
        attachmentId: att.attachmentId,
        fileName: att.fileName,
        fileUrl: att.fileUrl,
        mimeType: att.mimeType ?? null,
        fileSize: att.fileSize ?? null,
        uploadedBy: this.extractId(att.uploadedBy) ?? '',
        uploadedAt: att.uploadedAt,
      })),
      followerIds: (task.followerIds ?? [])
        .map((id) => this.extractId(id))
        .filter((v): v is string => Boolean(v)),
      parentTaskId: this.extractId(task.parentTaskId),
      dependsOnTaskIds: (task.dependsOnTaskIds ?? [])
        .map((id) => this.extractId(id))
        .filter((v): v is string => Boolean(v)),
      recurrence: task.recurrence
        ? {
            enabled: Boolean(task.recurrence.enabled),
            frequency: task.recurrence.frequency,
            interval: task.recurrence.interval ?? 1,
            endType: task.recurrence.endType ?? RecurrenceEndType.NEVER,
            endDate: task.recurrence.endDate ?? null,
            maxOccurrences: task.recurrence.maxOccurrences ?? null,
            seriesId: task.recurrence.seriesId ?? null,
            occurrenceNumber: task.recurrence.occurrenceNumber ?? 1,
            parentSeriesTaskId: this.extractId(
              task.recurrence.parentSeriesTaskId,
            ),
          }
        : null,
      templateId: this.extractId(task.templateId),
      workflowRuleId: this.extractId(task.workflowRuleId),
      reminderOffsetMinutes: task.reminderOffsetMinutes ?? null,
      reminderChannels: task.reminderChannels ?? ['IN_APP'],
      reminderDismissedAt: task.reminderDismissedAt ?? null,
      escalationLevel: task.escalationLevel ?? 0,
      escalatedAt: task.escalatedAt ?? null,
      statusHistory: (task.statusHistory ?? []).map((entry) => ({
        fromStatus: entry.fromStatus ?? null,
        toStatus: entry.toStatus,
        changedBy: this.extractId(entry.changedBy) ?? '',
        changedAt: entry.changedAt,
        reason: entry.reason ?? null,
      })),
      assignmentHistory: (task.assignmentHistory ?? []).map((entry) => ({
        fromUserId: this.extractId(entry.fromUserId),
        toUserId: this.extractId(entry.toUserId) ?? '',
        assignedBy: this.extractId(entry.assignedBy) ?? '',
        assignedAt: entry.assignedAt,
        reason: entry.reason ?? null,
      })),
      aiMetadata: task.aiMetadata ?? null,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
  }

  static toResponseList(tasks: (TaskLean | Task)[]): TaskResponse[] {
    return tasks.map((task) => this.toResponse(task));
  }
}
