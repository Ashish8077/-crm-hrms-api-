import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  InternalFollowupCategory,
  InternalFollowupStatus,
  ManagerResponseStatus,
  RecruitmentPriority,
} from '../constants/recruitment.constant';

export interface InternalFollowupHistoryEntry {
  entryId: string;
  actionType:
    | 'REQUEST_CREATED'
    | 'ACKNOWLEDGED'
    | 'MANAGER_COMMENT'
    | 'MORE_INFO_REQUESTED'
    | 'EXECUTIVE_REPLY'
    | 'RESPONSE_SUBMITTED'
    | 'STATUS_CHANGED'
    | 'REASSIGNED'
    | 'REOPENED'
    | 'RESOLVED_CLOSED'
    | 'ESCALATED'
    | 'CANCELLED';
  actorId: Types.ObjectId;
  actorName?: string | null;
  actorRole?: string | null;
  message: string;
  isInternalNote: boolean;
  statusFrom?: InternalFollowupStatus | null;
  statusTo?: InternalFollowupStatus | null;
  responseStatus?: ManagerResponseStatus | null;
  timestamp: Date;
}

export type InternalFollowupRequestDocument =
  HydratedDocument<InternalFollowupRequest>;
export type InternalFollowupRequestLean = InternalFollowupRequest & {
  _id: Types.ObjectId;
};

@Schema({
  collection: 'recruitment_internal_followup_requests',
  timestamps: true,
  versionKey: false,
})
export class InternalFollowupRequest {
  @Prop({ type: String, required: true, trim: true, unique: true })
  requestCode!: string;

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

  @Prop({
    type: Types.ObjectId,
    ref: 'RecruitmentInterview',
    default: null,
  })
  interviewId?: Types.ObjectId | null;

  @Prop({
    type: String,
    enum: Object.values(InternalFollowupCategory),
    required: true,
    index: true,
  })
  requestCategory!: InternalFollowupCategory;

  @Prop({
    type: String,
    enum: Object.values(RecruitmentPriority),
    default: RecruitmentPriority.MEDIUM,
    index: true,
  })
  priority!: RecruitmentPriority;

  @Prop({ type: String, required: true, trim: true })
  requestMessage!: string;

  @Prop({ type: Date, required: true, index: true })
  requestedDueDate!: Date;

  @Prop({ type: Date, required: true, index: true })
  slaDueAt!: Date;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  assignedHrManagerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  requestedByExecutiveId!: Types.ObjectId;

  @Prop({
    type: String,
    enum: Object.values(InternalFollowupStatus),
    default: InternalFollowupStatus.NEW,
    index: true,
  })
  status!: InternalFollowupStatus;

  @Prop({ type: String, trim: true, default: null })
  missingInfoNote?: string | null;

  @Prop({ type: String, trim: true, default: null })
  reopenedReason?: string | null;

  // Latest Manager Response Snapshot
  @Prop({
    type: String,
    enum: Object.values(ManagerResponseStatus),
    default: null,
  })
  latestResponseStatus?: ManagerResponseStatus | null;

  @Prop({ type: String, trim: true, default: null })
  clientFeedback?: string | null;

  @Prop({ type: String, trim: true, default: null })
  rejectionReason?: string | null;

  @Prop({ type: String, trim: true, default: null })
  interviewFeedback?: string | null;

  @Prop({ type: String, trim: true, default: null })
  offerDetails?: string | null;

  @Prop({ type: Date, default: null })
  expectedNextUpdateDate?: Date | null;

  @Prop({ type: String, trim: true, default: null })
  managerRemarks?: string | null;

  @Prop({ type: Boolean, default: false })
  isVerifiedClientUpdate!: boolean;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  respondedBy?: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  respondedAt?: Date | null;

  @Prop({ type: Date, default: null })
  acknowledgedAt?: Date | null;

  @Prop({ type: Date, default: null })
  closedAt?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  closedBy?: Types.ObjectId | null;

  // Chronological conversation history (internal notes never exposed to candidates)
  @Prop({ type: Array, default: [] })
  history!: InternalFollowupHistoryEntry[];

  // SLA & Reminder metadata (prevent notification spam)
  @Prop({ type: Date, default: null })
  reminderSentAt?: Date | null;

  @Prop({ type: Date, default: null })
  slaBreachedAt?: Date | null;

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

export const InternalFollowupRequestSchema = SchemaFactory.createForClass(
  InternalFollowupRequest,
);

InternalFollowupRequestSchema.index(
  { assignedHrManagerId: 1, status: 1, slaDueAt: 1, deletedAt: 1 },
  { name: 'idx_rec_ifr_mgr_status_sla' },
);
InternalFollowupRequestSchema.index(
  { requestedByExecutiveId: 1, status: 1, createdAt: -1, deletedAt: 1 },
  { name: 'idx_rec_ifr_exec_status_created' },
);
