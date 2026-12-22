import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  InterviewMode,
  InterviewResult,
  InterviewRound,
  InterviewStatus,
} from '../constants/recruitment.constant';

export interface InterviewRescheduleEntry {
  previousScheduledAt: Date;
  newScheduledAt: Date;
  reason: string;
  rescheduledBy: Types.ObjectId;
  rescheduledAt: Date;
}

export type RecruitmentInterviewDocument =
  HydratedDocument<RecruitmentInterview>;
export type RecruitmentInterviewLean = RecruitmentInterview & {
  _id: Types.ObjectId;
};

@Schema({
  collection: 'recruitment_interviews',
  timestamps: true,
  versionKey: false,
})
export class RecruitmentInterview {
  @Prop({ type: String, required: true, trim: true, unique: true })
  interviewCode!: string;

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
    type: String,
    enum: Object.values(InterviewRound),
    required: true,
  })
  round!: InterviewRound;

  @Prop({ type: Date, required: true, index: true })
  scheduledAt!: Date;

  @Prop({
    type: String,
    enum: Object.values(InterviewMode),
    required: true,
  })
  mode!: InterviewMode;

  @Prop({ type: String, trim: true, default: null })
  interviewerName?: string | null;

  @Prop({ type: String, trim: true, default: null })
  interviewerEmail?: string | null;

  @Prop({
    type: String,
    enum: Object.values(InterviewStatus),
    default: InterviewStatus.SCHEDULED,
    index: true,
  })
  status!: InterviewStatus;

  @Prop({
    type: String,
    enum: Object.values(InterviewResult),
    default: InterviewResult.PENDING,
  })
  result!: InterviewResult;

  @Prop({ type: String, trim: true, default: null })
  feedback?: string | null;

  @Prop({
    type: String,
    enum: Object.values(InterviewRound),
    default: null,
  })
  nextRoundSuggested?: InterviewRound | null;

  @Prop({ type: Array, default: [] })
  rescheduleHistory!: InterviewRescheduleEntry[];

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  updatedBy?: Types.ObjectId | null;

  @Prop({ type: Date, required: true })
  timestamp!: Date;

  @Prop({ type: Date, required: true })
  submittedAt!: Date;

  @Prop({ type: Date, default: null, index: true })
  deletedAt?: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const RecruitmentInterviewSchema =
  SchemaFactory.createForClass(RecruitmentInterview);

RecruitmentInterviewSchema.index(
  { applicationId: 1, scheduledAt: -1, deletedAt: 1 },
  { name: 'idx_rec_int_app_sched_del' },
);
