import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { TaskPriority } from '../constants/task-priority.constant';

export enum WorkflowTriggerEvent {
  DEAL_STAGE_PROPOSAL_SENT = 'DEAL_STAGE_PROPOSAL_SENT',
  MEETING_COMPLETED = 'MEETING_COMPLETED',
  TASK_OVERDUE_ESCALATION = 'TASK_OVERDUE_ESCALATION',
  DEAL_NO_NEXT_ACTIVITY = 'DEAL_NO_NEXT_ACTIVITY',
  OWNER_REASSIGNED = 'OWNER_REASSIGNED',
}

export enum EscalationTargetRole {
  MANAGER = 'MANAGER',
  SALES_HEAD = 'SALES_HEAD',
  SUPER_ADMIN = 'SUPER_ADMIN',
}

export type ActivityWorkflowRuleDocument =
  HydratedDocument<ActivityWorkflowRule>;

@Schema({
  collection: 'activity_workflow_rules',
  timestamps: true,
  versionKey: false,
})
export class ActivityWorkflowRule {
  @Prop({ type: String, required: true, trim: true })
  name!: string;

  @Prop({ type: String, trim: true, default: null })
  description?: string | null;

  @Prop({
    type: String,
    enum: Object.values(WorkflowTriggerEvent),
    required: true,
    index: true,
  })
  triggerEvent!: WorkflowTriggerEvent;

  @Prop({ type: Boolean, default: true, index: true })
  isActive!: boolean;

  @Prop({
    type: {
      stageFilter: { type: String, default: null },
      dueInDays: { type: Number, default: 2, min: 0, max: 90 },
      escalateAfterHours: { type: Number, default: 24, min: 1, max: 720 },
      inactivityDays: { type: Number, default: 5, min: 1, max: 90 },
    },
    default: () => ({
      dueInDays: 2,
      escalateAfterHours: 24,
      inactivityDays: 5,
    }),
    _id: false,
  })
  conditions!: {
    stageFilter?: string | null;
    dueInDays?: number;
    escalateAfterHours?: number;
    inactivityDays?: number;
  };

  @Prop({
    type: {
      taskTitleTemplate: { type: String, default: 'Follow-up required' },
      taskType: { type: String, default: 'FOLLOW_UP' },
      taskPriority: {
        type: String,
        enum: Object.values(TaskPriority),
        default: TaskPriority.HIGH,
      },
      escalateToRole: {
        type: String,
        enum: Object.values(EscalationTargetRole),
        default: EscalationTargetRole.MANAGER,
      },
      notifyInApp: { type: Boolean, default: true },
    },
    default: () => ({
      taskTitleTemplate: 'Follow-up required',
      taskType: 'FOLLOW_UP',
      taskPriority: TaskPriority.HIGH,
      escalateToRole: EscalationTargetRole.MANAGER,
      notifyInApp: true,
    }),
    _id: false,
  })
  actionConfig!: {
    taskTitleTemplate?: string;
    taskType?: string;
    taskPriority?: TaskPriority;
    escalateToRole?: EscalationTargetRole;
    notifyInApp?: boolean;
  };

  @Prop({ type: Number, default: 0, min: 0 })
  triggerCount!: number;

  @Prop({ type: Date, default: null })
  lastTriggeredAt?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  updatedBy?: Types.ObjectId | null;

  @Prop({ type: Date, default: null, index: true })
  deletedAt?: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const ActivityWorkflowRuleSchema =
  SchemaFactory.createForClass(ActivityWorkflowRule);

ActivityWorkflowRuleSchema.index(
  { triggerEvent: 1, isActive: 1, deletedAt: 1 },
  { name: 'idx_workflow_rules_trigger_active' },
);
