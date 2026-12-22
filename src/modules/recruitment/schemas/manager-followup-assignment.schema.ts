import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  ManagerFollowupCategory,
  ManagerFollowupStatus,
  RecruitmentPriority,
} from '../constants/recruitment.constant';

export interface ManagerFollowupHistoryEntry {
  entryId: string;
  actionType:
    | 'ASSIGNED'
    | 'ACCEPTED'
    | 'IN_PROGRESS'
    | 'ON_HOLD'
    | 'COMPLETED'
    | 'REASSIGNED'
    | 'REOPENED'
    | 'CANCELLED'
    | 'ESCALATED';
  actorId: Types.ObjectId;
  actorName?: string | null;
  remarks?: string | null;
  fromExecutiveId?: Types.ObjectId | null;
  toExecutiveId?: Types.ObjectId | null;
  statusFrom?: ManagerFollowupStatus | null;
  statusTo?: ManagerFollowupStatus | null;
  timestamp: Date;
}

export type ManagerFollowupAssignmentDocument =
  HydratedDocument<ManagerFollowupAssignment>;
export type ManagerFollowupAssignmentLean = ManagerFollowupAssignment & {
  _id: Types.ObjectId;
};

@Schema({
  collection: 'recruitment_followup_assignments',
  timestamps: true,
  versionKey: false,
})
export class ManagerFollowupAssignment {
  @Prop({ type: String, required: true, trim: true, unique: true })
  followupCode!: string;

  @Prop({
    type: Types.ObjectId,
    ref: 'CandidateMaster',
    required: true,
    index: true,
  })
  candidateId!: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'CandidateApplication',
    required: true,
    index: true,
  })
  applicationId!: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'RecruitmentTask',
    default: null,
    index: true,
  })
  taskId?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  assignedExecutiveId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  assignedByManagerId!: Types.ObjectId;

  @Prop({
    type: String,
    enum: Object.values(ManagerFollowupCategory),
    required: true,
  })
  category!: ManagerFollowupCategory;

  @Prop({ type: String, required: true, trim: true })
  instructions!: string;

  @Prop({
    type: String,
    enum: Object.values(RecruitmentPriority),
    default: RecruitmentPriority.MEDIUM,
  })
  priority!: RecruitmentPriority;

  @Prop({ type: Date, required: true, index: true })
  dueAt!: Date;

  @Prop({
    type: String,
    enum: Object.values(ManagerFollowupStatus),
    default: ManagerFollowupStatus.ASSIGNED,
    index: true,
  })
  status!: ManagerFollowupStatus;

  @Prop({ type: String, trim: true, default: null })
  completionRemarks?: string | null;

  @Prop({ type: String, trim: true, default: null })
  nextAction?: string | null;

  @Prop({ type: Date, default: null })
  completedAt?: Date | null;

  @Prop({ type: String, trim: true, default: null })
  reopenedReason?: string | null;

  @Prop({ type: Array, default: [] })
  history!: ManagerFollowupHistoryEntry[];

  @Prop({ type: Date, default: null })
  reminderSentAt?: Date | null;

  @Prop({ type: Date, default: null })
  overdueAlertSentAt?: Date | null;

  @Prop({ type: Date, default: null })
  escalatedAt?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  escalatedToUserId?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: Date, required: true })
  timestamp!: Date;

  @Prop({ type: Date, required: true })
  submittedAt!: Date;

  @Prop({ type: Date, default: null, index: true })
  deletedAt?: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const ManagerFollowupAssignmentSchema = SchemaFactory.createForClass(
  ManagerFollowupAssignment,
);

ManagerFollowupAssignmentSchema.index(
  { assignedExecutiveId: 1, status: 1, dueAt: 1, deletedAt: 1 },
  { name: 'idx_rec_mfa_exec_status_due' },
);
ManagerFollowupAssignmentSchema.index(
  { assignedByManagerId: 1, status: 1, dueAt: 1, deletedAt: 1 },
  { name: 'idx_rec_mfa_mgr_status_due' },
);
