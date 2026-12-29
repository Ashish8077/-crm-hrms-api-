import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { CandidateFollowupStatus } from '../constants/recruitment.constant';

export type RecruitmentCandidateFollowupDocument =
  HydratedDocument<RecruitmentCandidateFollowup>;
export type RecruitmentCandidateFollowupLean = RecruitmentCandidateFollowup & {
  _id: Types.ObjectId;
};

export interface CandidateFollowupHistoryEntry {
  action:
    | 'CREATED'
    | 'RESCHEDULED'
    | 'UPDATED'
    | 'COMPLETED'
    | 'CANCELLED'
    | 'REASSIGNED';
  fromStatus?: CandidateFollowupStatus | null;
  toStatus?: CandidateFollowupStatus | null;
  previousScheduledAt?: Date | null;
  newScheduledAt?: Date | null;
  fromOwnerId?: Types.ObjectId | null;
  toOwnerId?: Types.ObjectId | null;
  remarks?: string | null;
  nextAction?: string | null;
  changedBy: Types.ObjectId;
  changedAt: Date;
}

@Schema({
  collection: 'recruitment_candidate_followups',
  timestamps: true,
  versionKey: false,
})
export class RecruitmentCandidateFollowup {
  @Prop({ type: String, required: true, trim: true, unique: true })
  followupCode!: string;

  @Prop({
    type: Types.ObjectId,
    ref: 'CandidateApplication',
    required: true,
    index: true,
  })
  applicationId!: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'CandidateMaster',
    required: true,
    index: true,
  })
  candidateId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Date, required: true, index: true })
  scheduledAt!: Date;

  @Prop({ type: String, required: true, trim: true })
  reason!: string;

  @Prop({ type: String, trim: true, default: null })
  nextAction?: string | null;

  @Prop({
    type: String,
    enum: Object.values(CandidateFollowupStatus),
    default: CandidateFollowupStatus.PENDING,
    index: true,
  })
  status!: CandidateFollowupStatus;

  @Prop({
    type: Types.ObjectId,
    ref: 'RecruitmentCallAttempt',
    default: null,
  })
  callAttemptId?: Types.ObjectId | null;

  @Prop({ type: String, trim: true, default: null })
  completionRemarks?: string | null;

  @Prop({ type: Date, default: null })
  completedAt?: Date | null;

  @Prop({ type: Date, default: null })
  reminderSentAt?: Date | null;

  @Prop({ type: Date, default: null })
  overdueAlertSentAt?: Date | null;

  @Prop({ type: String, trim: true, default: null })
  rescheduleReason?: string | null;

  @Prop({
    type: [
      {
        action: { type: String, required: true },
        fromStatus: { type: String, default: null },
        toStatus: { type: String, default: null },
        previousScheduledAt: { type: Date, default: null },
        newScheduledAt: { type: Date, default: null },
        fromOwnerId: { type: Types.ObjectId, ref: 'User', default: null },
        toOwnerId: { type: Types.ObjectId, ref: 'User', default: null },
        remarks: { type: String, default: null },
        nextAction: { type: String, default: null },
        changedBy: { type: Types.ObjectId, ref: 'User', required: true },
        changedAt: { type: Date, required: true },
      },
    ],
    default: [],
  })
  history?: CandidateFollowupHistoryEntry[];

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

export const RecruitmentCandidateFollowupSchema = SchemaFactory.createForClass(
  RecruitmentCandidateFollowup,
);

RecruitmentCandidateFollowupSchema.index(
  { ownerId: 1, status: 1, scheduledAt: 1, deletedAt: 1 },
  { name: 'idx_rec_cf_owner_status_sched' },
);
