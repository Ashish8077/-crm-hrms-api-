import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { TaskStatus } from '../constants/task-status.constant';
import { TaskPriority } from '../constants/task-priority.constant';
import {
  RecurrenceEndType,
  RecurrenceFrequency,
  TaskType,
} from '../constants/task.constant';

export interface TaskChecklistItem {
  itemId: string;
  title: string;
  isCompleted: boolean;
  completedAt?: Date | null;
  completedBy?: Types.ObjectId | null;
}

export interface TaskCommentItem {
  commentId: string;
  authorId: Types.ObjectId;
  body: string;
  mentions?: Types.ObjectId[];
  createdAt: Date;
  updatedAt?: Date | null;
}

export interface TaskAttachmentItem {
  attachmentId: string;
  fileName: string;
  fileUrl: string;
  mimeType?: string | null;
  fileSize?: number | null;
  uploadedBy: Types.ObjectId;
  uploadedAt: Date;
}

export interface TaskRecurrenceConfig {
  enabled: boolean;
  frequency: RecurrenceFrequency;
  interval: number;
  endType: RecurrenceEndType;
  endDate?: Date | null;
  maxOccurrences?: number | null;
  seriesId?: string | null;
  occurrenceNumber?: number;
  parentSeriesTaskId?: Types.ObjectId | null;
}

export interface TaskStatusHistoryEntry {
  fromStatus: TaskStatus | null;
  toStatus: TaskStatus;
  changedBy: Types.ObjectId;
  changedAt: Date;
  reason?: string | null;
}

export interface TaskAssignmentHistoryEntry {
  fromUserId: Types.ObjectId | null;
  toUserId: Types.ObjectId;
  assignedBy: Types.ObjectId;
  assignedAt: Date;
  reason?: string | null;
}

export interface TaskAiMetadata {
  summary?: string | null;
  suggestedNextAction?: string | null;
  priorityScore?: number | null;
  readinessStatus?: 'NONE' | 'PENDING' | 'READY';
  updatedAt?: Date | null;
}

export type TaskDocument = HydratedDocument<Task>;
export type TaskLean = Task & { _id: Types.ObjectId };

export enum TaskRelatedEntityType {
  LEAD = 'Lead',
  CONTACT = 'Contact',
  COMPANY = 'Company',
  DEAL = 'Deal',
}

@Schema({ collection: 'tasks', timestamps: true, versionKey: false })
export class Task {
  @Prop({ type: String, required: true, trim: true })
  title!: string;

  @Prop({ type: String, trim: true, default: null })
  description?: string | null;

  // status is covered by compound indexes; no standalone single-field index
  @Prop({
    type: String,
    enum: Object.values(TaskStatus),
    default: TaskStatus.PENDING,
  })
  status!: TaskStatus;

  // Single-field index: priority-filtered dashboard lookups
  @Prop({
    type: String,
    enum: Object.values(TaskPriority),
    default: TaskPriority.MEDIUM,
    index: true,
  })
  priority!: TaskPriority;

  // Single-field index: creator-scoped auditing
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  createdBy!: Types.ObjectId;

  // Assignment & Ownership (covered by compound indexes)
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  assignedTo!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Team', default: null })
  teamId?: Types.ObjectId | null;

  // Schedule & Dates
  @Prop({ type: Date, default: null })
  startDate?: Date | null;

  @Prop({ type: Date, required: true })
  dueDate!: Date;

  @Prop({ type: Date, default: null })
  completedAt?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  completedBy?: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  cancelledAt?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  cancelledBy?: Types.ObjectId | null;

  @Prop({ type: String, trim: true, default: null })
  cancelReason?: string | null;

  // Polymorphic CRM Association (Strictly Paired — both or neither)
  @Prop({
    type: String,
    enum: Object.values(TaskRelatedEntityType),
    default: null,
  })
  relatedToType?: TaskRelatedEntityType | null;

  @Prop({ type: Types.ObjectId, default: null })
  relatedToId?: Types.ObjectId | null;

  // In-Database Reminder State
  @Prop({ type: Date, default: null })
  reminderAt?: Date | null;

  @Prop({ type: Boolean, default: false })
  isReminderSent!: boolean;

  // Reserved for P2 BullMQ Worker Queue
  @Prop({ type: Date, default: null })
  reminderClaimedAt?: Date | null;

  // Reserved for P2 BullMQ Worker Queue
  @Prop({ type: String, default: null })
  reminderClaimedBy?: string | null;

  @Prop({ type: Date, default: null })
  snoozedUntil?: Date | null;

  @Prop({ type: [String], default: [] })
  tags!: string[];

  // Enterprise Task Type & Time Controls
  @Prop({
    type: String,
    enum: Object.values(TaskType),
    default: TaskType.GENERAL,
    index: true,
  })
  taskType?: TaskType;

  @Prop({ type: String, trim: true, default: null })
  dueTime?: string | null;

  @Prop({ type: Number, default: null, min: 0 })
  estimatedDurationMinutes?: number | null;

  @Prop({ type: String, trim: true, default: null })
  completionNotes?: string | null;

  // Checklists, Collaboration & Subtasks/Dependencies
  @Prop({
    type: [
      {
        itemId: { type: String, required: true },
        title: { type: String, required: true, trim: true },
        isCompleted: { type: Boolean, default: false },
        completedAt: { type: Date, default: null },
        completedBy: { type: Types.ObjectId, ref: 'User', default: null },
        _id: false,
      },
    ],
    default: [],
  })
  checklist?: TaskChecklistItem[];

  @Prop({
    type: [
      {
        commentId: { type: String, required: true },
        authorId: { type: Types.ObjectId, ref: 'User', required: true },
        body: { type: String, required: true, trim: true },
        mentions: { type: [Types.ObjectId], ref: 'User', default: [] },
        createdAt: { type: Date, required: true },
        updatedAt: { type: Date, default: null },
        _id: false,
      },
    ],
    default: [],
  })
  comments?: TaskCommentItem[];

  @Prop({
    type: [
      {
        attachmentId: { type: String, required: true },
        fileName: { type: String, required: true, trim: true },
        fileUrl: { type: String, required: true, trim: true },
        mimeType: { type: String, default: null },
        fileSize: { type: Number, default: null },
        uploadedBy: { type: Types.ObjectId, ref: 'User', required: true },
        uploadedAt: { type: Date, required: true },
        _id: false,
      },
    ],
    default: [],
  })
  attachments?: TaskAttachmentItem[];

  @Prop({ type: [Types.ObjectId], ref: 'User', default: [] })
  followerIds?: Types.ObjectId[];

  @Prop({ type: Types.ObjectId, ref: 'Task', default: null, index: true })
  parentTaskId?: Types.ObjectId | null;

  @Prop({ type: [Types.ObjectId], ref: 'Task', default: [] })
  dependsOnTaskIds?: Types.ObjectId[];

  // Recurring & Template / Automation Provenance
  @Prop({ type: Object, default: null })
  recurrence?: TaskRecurrenceConfig | null;

  @Prop({ type: Types.ObjectId, ref: 'TaskTemplate', default: null })
  templateId?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'ActivityWorkflowRule', default: null })
  workflowRuleId?: Types.ObjectId | null;

  @Prop({ type: String, default: null })
  workflowTriggerKey?: string | null;

  // Durable Reminder & Escalation Controls
  @Prop({ type: Number, default: null, min: 0 })
  reminderOffsetMinutes?: number | null;

  @Prop({ type: [String], default: ['IN_APP'] })
  reminderChannels?: string[];

  @Prop({ type: Date, default: null })
  reminderDismissedAt?: Date | null;

  @Prop({ type: Number, default: 0, min: 0 })
  reminderAttemptCount?: number;

  @Prop({ type: String, default: null })
  reminderLastError?: string | null;

  @Prop({ type: Number, default: 0, min: 0 })
  escalationLevel?: number;

  @Prop({ type: Date, default: null })
  escalatedAt?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  escalatedTo?: Types.ObjectId | null;

  @Prop({ type: [Object], default: [] })
  statusHistory?: TaskStatusHistoryEntry[];

  @Prop({ type: [Object], default: [] })
  assignmentHistory?: TaskAssignmentHistoryEntry[];

  @Prop({ type: Object, default: null })
  aiMetadata?: TaskAiMetadata | null;

  @Prop({ type: Date, default: null })
  deletedAt!: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  deletedBy!: Types.ObjectId | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const TaskSchema = SchemaFactory.createForClass(Task);

// =========================================================================
// Strict MongoDB ESR (Equality, Sort, Range) Compliant Compound Indexes
// =========================================================================

// 1. User Dashboard: Equality(assignedTo, deletedAt, status) -> Range(dueDate)
TaskSchema.index(
  { assignedTo: 1, deletedAt: 1, status: 1, dueDate: 1 },
  { name: 'idx_tasks_user_status_due' },
);

// 2. Team Dashboard: Equality(teamId, deletedAt, status) -> Range(dueDate)
TaskSchema.index(
  { teamId: 1, deletedAt: 1, status: 1, dueDate: 1 },
  { name: 'idx_tasks_team_status_due' },
);

// 3. CRM Entity Sub-resource: Equality(relatedToType, relatedToId, deletedAt) -> Sort(createdAt: -1)
TaskSchema.index(
  { relatedToType: 1, relatedToId: 1, deletedAt: 1, createdAt: -1 },
  { name: 'idx_tasks_related_crm_entity' },
);

// 4. Overdue & Global Due Scans: Equality(deletedAt, status) -> Range(dueDate)
TaskSchema.index(
  { deletedAt: 1, status: 1, dueDate: 1 },
  { name: 'idx_tasks_due_status' },
);

// 5. In-App User Due Reminders: Equality(assignedTo, isReminderSent, deletedAt) -> Range(reminderAt)
TaskSchema.index(
  { assignedTo: 1, isReminderSent: 1, deletedAt: 1, reminderAt: 1 },
  { name: 'idx_tasks_reminder_pending' },
);

// 6. Global Durable Scheduler & Workflow Idempotency
TaskSchema.index(
  { deletedAt: 1, isReminderSent: 1, reminderDismissedAt: 1, reminderAt: 1 },
  { name: 'idx_tasks_durable_reminder_scan' },
);
TaskSchema.index(
  { workflowTriggerKey: 1 },
  { name: 'idx_tasks_workflow_trigger_key', sparse: true },
);
