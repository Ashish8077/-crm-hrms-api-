import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  RecruitmentPriority,
  RecruitmentTaskStatus,
} from '../constants/recruitment.constant';

export interface RecruitmentTaskAssignmentHistory {
  fromExecutiveIds: Types.ObjectId[];
  toExecutiveIds: Types.ObjectId[];
  assignedBy: Types.ObjectId;
  assignedAt: Date;
  reason?: string | null;
}

export interface RecruitmentTaskStatusHistory {
  fromStatus: RecruitmentTaskStatus | null;
  toStatus: RecruitmentTaskStatus;
  changedBy: Types.ObjectId;
  changedAt: Date;
  reason?: string | null;
}

export interface RecruitmentTaskAttachment {
  attachmentId: string;
  storageKey: string;
  originalFileName: string;
  mimeType: string;
  sizeBytes: number;
  description?: string | null;
  uploadedBy: Types.ObjectId;
  uploadedAt: Date;
}

export type RecruitmentTaskDocument = HydratedDocument<RecruitmentTask>;
export type RecruitmentTaskLean = RecruitmentTask & { _id: Types.ObjectId };

@Schema({
  collection: 'recruitment_tasks',
  timestamps: true,
  versionKey: false,
})
export class RecruitmentTask {
  @Prop({ type: String, required: true, trim: true, unique: true })
  taskCode!: string;

  @Prop({
    type: Types.ObjectId,
    ref: 'RecruitmentClient',
    required: true,
    index: true,
  })
  clientId!: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'RecruitmentJob',
    required: true,
    index: true,
  })
  jobId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  hrManagerId!: Types.ObjectId;

  @Prop({ type: [Types.ObjectId], ref: 'User', default: [], index: true })
  assignedExecutiveIds!: Types.ObjectId[];

  @Prop({ type: [Types.ObjectId], ref: 'User', default: [] })
  acceptedByExecutiveIds!: Types.ObjectId[];

  @Prop({ type: Number, required: true, min: 1 })
  candidateTarget!: number;

  @Prop({ type: Date, required: true, index: true })
  deadline!: Date;

  @Prop({
    type: String,
    enum: Object.values(RecruitmentPriority),
    default: RecruitmentPriority.MEDIUM,
  })
  priority!: RecruitmentPriority;

  @Prop({ type: String, trim: true, default: null })
  title?: string | null;

  @Prop({ type: String, trim: true, default: null })
  description?: string | null;

  @Prop({ type: String, trim: true, default: null })
  instructions?: string | null;

  @Prop({
    type: [
      {
        attachmentId: { type: String, required: true },
        storageKey: { type: String, required: true },
        originalFileName: { type: String, required: true },
        mimeType: { type: String, required: true },
        sizeBytes: { type: Number, required: true },
        description: { type: String, default: null },
        uploadedBy: { type: Types.ObjectId, required: true },
        uploadedAt: { type: Date, required: true },
      },
    ],
    default: [],
  })
  attachments!: RecruitmentTaskAttachment[];

  @Prop({
    type: String,
    enum: Object.values(RecruitmentTaskStatus),
    default: RecruitmentTaskStatus.DRAFT,
    index: true,
  })
  status!: RecruitmentTaskStatus;

  @Prop({
    type: [
      {
        fromExecutiveIds: { type: [Types.ObjectId], default: [] },
        toExecutiveIds: { type: [Types.ObjectId], default: [] },
        assignedBy: { type: Types.ObjectId, required: true },
        assignedAt: { type: Date, required: true },
        reason: { type: String, default: null },
      },
    ],
    default: [],
  })
  assignmentHistory!: RecruitmentTaskAssignmentHistory[];

  @Prop({
    type: [
      {
        fromStatus: { type: String, default: null },
        toStatus: { type: String, required: true },
        changedBy: { type: Types.ObjectId, required: true },
        changedAt: { type: Date, required: true },
        reason: { type: String, default: null },
      },
    ],
    default: [],
  })
  statusHistory!: RecruitmentTaskStatusHistory[];

  @Prop({ type: Date, default: null })
  submittedAt?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  updatedBy?: Types.ObjectId | null;

  @Prop({ type: Date, default: null, index: true })
  deletedAt?: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const RecruitmentTaskSchema =
  SchemaFactory.createForClass(RecruitmentTask);

RecruitmentTaskSchema.index(
  { hrManagerId: 1, status: 1, deletedAt: 1 },
  { name: 'idx_rec_tasks_mgr_status_del' },
);
RecruitmentTaskSchema.index(
  { assignedExecutiveIds: 1, status: 1, deletedAt: 1 },
  { name: 'idx_rec_tasks_exec_status_del' },
);
