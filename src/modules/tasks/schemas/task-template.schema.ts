import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { TaskPriority } from '../constants/task-priority.constant';

export enum TaskTemplateScope {
  ORGANIZATION = 'ORGANIZATION',
  TEAM = 'TEAM',
  PERSONAL = 'PERSONAL',
}

export interface TaskTemplateChecklistItem {
  title: string;
}

export type TaskTemplateDocument = HydratedDocument<TaskTemplate>;

@Schema({
  collection: 'task_templates',
  timestamps: true,
  versionKey: false,
})
export class TaskTemplate {
  @Prop({ type: String, required: true, trim: true })
  name!: string;

  @Prop({ type: String, trim: true, default: null })
  description?: string | null;

  @Prop({ type: String, default: 'GENERAL', trim: true })
  taskType!: string;

  @Prop({
    type: String,
    enum: Object.values(TaskPriority),
    default: TaskPriority.MEDIUM,
  })
  defaultPriority!: TaskPriority;

  @Prop({ type: Number, default: 1, min: 0, max: 365 })
  dueInDays!: number;

  @Prop({ type: String, default: null })
  defaultDueTime?: string | null;

  @Prop({ type: Number, default: 30, min: 0 })
  estimatedDurationMinutes?: number | null;

  @Prop({ type: Number, default: 15, min: 0 })
  reminderOffsetMinutes?: number | null;

  @Prop({ type: [String], default: [] })
  defaultTags!: string[];

  @Prop({
    type: [
      {
        title: { type: String, required: true, trim: true },
        _id: false,
      },
    ],
    default: [],
  })
  checklistItems!: TaskTemplateChecklistItem[];

  @Prop({
    type: String,
    enum: Object.values(TaskTemplateScope),
    default: TaskTemplateScope.ORGANIZATION,
    index: true,
  })
  scope!: TaskTemplateScope;

  @Prop({ type: Types.ObjectId, ref: 'Team', default: null, index: true })
  teamId?: Types.ObjectId | null;

  @Prop({ type: Boolean, default: true, index: true })
  isActive!: boolean;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  updatedBy?: Types.ObjectId | null;

  @Prop({ type: Date, default: null, index: true })
  deletedAt?: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const TaskTemplateSchema = SchemaFactory.createForClass(TaskTemplate);

TaskTemplateSchema.index(
  { isActive: 1, scope: 1, deletedAt: 1 },
  { name: 'idx_task_templates_active_scope' },
);
