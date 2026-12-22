import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  CallOutcomeStatus,
  CandidateInterest,
} from '../constants/recruitment.constant';

export type RecruitmentCallAttemptDocument =
  HydratedDocument<RecruitmentCallAttempt>;
export type RecruitmentCallAttemptLean = RecruitmentCallAttempt & {
  _id: Types.ObjectId;
};

@Schema({
  collection: 'recruitment_call_attempts',
  timestamps: true,
  versionKey: false,
})
export class RecruitmentCallAttempt {
  @Prop({ type: String, required: true, trim: true, unique: true })
  callAttemptCode!: string;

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

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  executiveId!: Types.ObjectId;

  @Prop({
    type: String,
    enum: Object.values(CallOutcomeStatus),
    required: true,
    index: true,
  })
  callStatus!: CallOutcomeStatus;

  @Prop({
    type: String,
    enum: Object.values(CandidateInterest),
    default: CandidateInterest.NOT_APPLICABLE,
  })
  candidateInterest!: CandidateInterest;

  @Prop({ type: String, trim: true, default: null })
  remarks?: string | null;

  @Prop({ type: String, trim: true, default: null })
  rejectionReason?: string | null;

  @Prop({ type: String, trim: true, default: null })
  nextAction?: string | null;

  @Prop({ type: Date, default: null })
  followUpDateTime?: Date | null;

  @Prop({
    type: Types.ObjectId,
    ref: 'RecruitmentCandidateFollowup',
    default: null,
  })
  followUpId?: Types.ObjectId | null;

  @Prop({ type: String, trim: true, required: false })
  idempotencyKey?: string;

  // Automatic backend-generated audit fields (never client-supplied)
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: Date, required: true })
  timestamp!: Date;

  @Prop({ type: Date, required: true, index: true })
  submittedAt!: Date;

  createdAt?: Date;
  updatedAt?: Date;
}

export const RecruitmentCallAttemptSchema = SchemaFactory.createForClass(
  RecruitmentCallAttempt,
);

RecruitmentCallAttemptSchema.index(
  { executiveId: 1, submittedAt: -1 },
  { name: 'idx_rec_calls_exec_submitted' },
);
RecruitmentCallAttemptSchema.index(
  { applicationId: 1, submittedAt: -1 },
  { name: 'idx_rec_calls_app_submitted' },
);
RecruitmentCallAttemptSchema.index(
  { executiveId: 1, idempotencyKey: 1 },
  {
    name: 'uq_rec_calls_exec_idempotency',
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  },
);
