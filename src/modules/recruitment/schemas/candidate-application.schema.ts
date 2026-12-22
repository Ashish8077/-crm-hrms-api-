import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  ApplicationStage,
  CallOutcomeStatus,
  CandidateInterest,
  CandidateSource,
  InterviewRound,
  ManagerResponseStatus,
  NoticePeriodType,
  ScreeningResult,
  ShortlistDecision,
  WorkModePreference,
} from '../constants/recruitment.constant';

export interface ApplicationAssignmentHistoryEntry {
  fromExecutiveId: Types.ObjectId | null;
  toExecutiveId: Types.ObjectId | null;
  assignedBy: Types.ObjectId;
  assignedAt: Date;
  reason?: string | null;
}

export interface ApplicationStageHistoryEntry {
  fromStage: ApplicationStage | null;
  toStage: ApplicationStage;
  changedBy: Types.ObjectId;
  changedAt: Date;
  remarks?: string | null;
}

export interface ScreeningAnswerEntry {
  questionId: string;
  prompt: string;
  answer: string;
}

export interface ApplicationScreeningDetails {
  technicalSkills?: string | null;
  relevantExperience?: number | null;
  projectExperience?: string | null;
  communicationAssessment?: string | null;
  jobMatch?: string | null;
  candidateInterest?: CandidateInterest | null;
  screeningNotes?: string | null;
  screeningResult: ScreeningResult;
  notSuitableReason?: string | null;
  questionAnswers: ScreeningAnswerEntry[];
  completedAt?: Date | null;
  completedBy?: Types.ObjectId | null;
  submittedAt?: Date | null;
  reviewedBy?: Types.ObjectId | null;
  reviewedAt?: Date | null;
  reviewRemarks?: string | null;
}

export interface ApplicationShortlistDetails {
  decision: ShortlistDecision;
  notes?: string | null;
  matchingSkills: string[];
  relevantExperience?: number | null;
  expectedInterviewRound?: InterviewRound | null;
  recommendedBy?: Types.ObjectId | null;
  recommendedAt?: Date | null;
  submittedAt?: Date | null;
  reviewedBy?: Types.ObjectId | null;
  reviewedAt?: Date | null;
  reviewRemarks?: string | null;
}

export interface ApplicationResumeVersion {
  versionNumber: number;
  storageKey: string;
  originalFileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: Types.ObjectId;
  uploadedAt: Date;
  isCurrent: boolean;
}

export type CandidateApplicationDocument =
  HydratedDocument<CandidateApplication>;
export type CandidateApplicationLean = CandidateApplication & {
  _id: Types.ObjectId;
};

@Schema({
  collection: 'recruitment_applications',
  timestamps: true,
  versionKey: false,
})
export class CandidateApplication {
  @Prop({ type: String, required: true, trim: true, unique: true })
  applicationCode!: string;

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
    type: Types.ObjectId,
    ref: 'RecruitmentTask',
    default: null,
    index: true,
  })
  taskId?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  assignedHrManagerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null, index: true })
  assignedExecutiveId?: Types.ObjectId | null;

  @Prop({
    type: String,
    enum: Object.values(CandidateSource),
    default: CandidateSource.EXECUTIVE_SOURCED,
    index: true,
  })
  source!: CandidateSource;

  @Prop({
    type: Types.ObjectId,
    ref: 'RecruitmentImportBatch',
    default: null,
    index: true,
  })
  importBatchId?: Types.ObjectId | null;

  @Prop({
    type: String,
    enum: Object.values(ApplicationStage),
    default: ApplicationStage.NEW,
    index: true,
  })
  stage!: ApplicationStage;

  // Job-specific compensation & availability
  @Prop({ type: Number, default: null, min: 0 })
  currentCtc?: number | null;

  @Prop({ type: Number, default: null, min: 0 })
  expectedCtc?: number | null;

  @Prop({ type: Boolean, default: true })
  negotiable!: boolean;

  @Prop({ type: Number, default: null, min: 0 })
  noticePeriodDays?: number | null;

  @Prop({
    type: String,
    enum: Object.values(NoticePeriodType),
    default: null,
  })
  noticePeriodType?: NoticePeriodType | null;

  @Prop({ type: Date, default: null })
  lastWorkingDate?: Date | null;

  @Prop({ type: Boolean, default: false })
  relocation!: boolean;

  @Prop({
    type: String,
    enum: Object.values(WorkModePreference),
    default: null,
  })
  preferredWorkMode?: WorkModePreference | null;

  @Prop({ type: String, trim: true, default: null })
  reasonForJobChange?: string | null;

  @Prop({ type: String, trim: true, default: null })
  remarks?: string | null;

  // Calling summary (Last Contacted updated ONLY upon valid CallAttempt submission)
  @Prop({
    type: String,
    enum: Object.values(CallOutcomeStatus),
    default: null,
  })
  latestCallStatus?: CallOutcomeStatus | null;

  @Prop({
    type: String,
    enum: Object.values(CandidateInterest),
    default: null,
  })
  candidateInterest?: CandidateInterest | null;

  @Prop({ type: String, trim: true, default: null })
  latestCallRemarks?: string | null;

  @Prop({ type: Number, default: 0, min: 0 })
  callAttemptsCount!: number;

  @Prop({ type: Date, default: null, index: true })
  lastContactedAt?: Date | null;

  // Screening
  @Prop({
    type: {
      technicalSkills: { type: String, default: null },
      relevantExperience: { type: Number, default: null },
      projectExperience: { type: String, default: null },
      communicationAssessment: { type: String, default: null },
      jobMatch: { type: String, default: null },
      candidateInterest: { type: String, default: null },
      screeningNotes: { type: String, default: null },
      screeningResult: { type: String, default: ScreeningResult.PENDING },
      notSuitableReason: { type: String, default: null },
      questionAnswers: { type: Array, default: [] },
      completedAt: { type: Date, default: null },
      completedBy: { type: Types.ObjectId, default: null },
      submittedAt: { type: Date, default: null },
      reviewedBy: { type: Types.ObjectId, default: null },
      reviewedAt: { type: Date, default: null },
      reviewRemarks: { type: String, default: null },
    },
    default: () => ({
      screeningResult: ScreeningResult.PENDING,
      questionAnswers: [],
    }),
  })
  screening!: ApplicationScreeningDetails;

  // Shortlist Recommendation & Decision
  @Prop({
    type: {
      decision: { type: String, default: ShortlistDecision.PENDING },
      notes: { type: String, default: null },
      matchingSkills: { type: [String], default: [] },
      relevantExperience: { type: Number, default: null },
      expectedInterviewRound: { type: String, default: null },
      recommendedBy: { type: Types.ObjectId, default: null },
      recommendedAt: { type: Date, default: null },
      submittedAt: { type: Date, default: null },
      reviewedBy: { type: Types.ObjectId, default: null },
      reviewedAt: { type: Date, default: null },
      reviewRemarks: { type: String, default: null },
    },
    default: () => ({
      decision: ShortlistDecision.PENDING,
      matchingSkills: [],
    }),
  })
  shortlistRecommendation!: ApplicationShortlistDetails;

  // Manager / Client Verified Selection Decision
  @Prop({
    type: String,
    enum: Object.values(ManagerResponseStatus),
    default: null,
  })
  selectionStatus?: ManagerResponseStatus | null;

  @Prop({ type: String, trim: true, default: null })
  clientFeedback?: string | null;

  @Prop({ type: String, trim: true, default: null })
  rejectionReason?: string | null;

  @Prop({ type: String, trim: true, default: null })
  offerDetails?: string | null;

  @Prop({ type: Boolean, default: false })
  isVerifiedClientUpdate!: boolean;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  managerVerifiedDecisionBy?: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  managerVerifiedDecisionAt?: Date | null;

  // Private S3 resume versions (no public URLs)
  @Prop({
    type: [
      {
        versionNumber: { type: Number, required: true },
        storageKey: { type: String, required: true },
        originalFileName: { type: String, required: true },
        mimeType: { type: String, required: true },
        sizeBytes: { type: Number, required: true },
        uploadedBy: { type: Types.ObjectId, required: true },
        uploadedAt: { type: Date, required: true },
        isCurrent: { type: Boolean, default: true },
      },
    ],
    default: [],
  })
  resumeVersions!: ApplicationResumeVersion[];

  @Prop({ type: Array, default: [] })
  assignmentHistory!: ApplicationAssignmentHistoryEntry[];

  @Prop({ type: Array, default: [] })
  stageHistory!: ApplicationStageHistoryEntry[];

  @Prop({ type: Date, required: true })
  submittedAt!: Date;

  @Prop({ type: Date, default: null })
  timestamp?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  updatedBy?: Types.ObjectId | null;

  @Prop({ type: Date, default: null, index: true })
  deletedAt?: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const CandidateApplicationSchema =
  SchemaFactory.createForClass(CandidateApplication);

CandidateApplicationSchema.index(
  { candidateId: 1, jobId: 1 },
  {
    name: 'uq_rec_app_candidate_job_active',
    unique: true,
    partialFilterExpression: { deletedAt: null },
  },
);

CandidateApplicationSchema.index(
  { assignedExecutiveId: 1, stage: 1, deletedAt: 1 },
  { name: 'idx_rec_app_exec_stage_del' },
);
CandidateApplicationSchema.index(
  { assignedHrManagerId: 1, stage: 1, deletedAt: 1 },
  { name: 'idx_rec_app_mgr_stage_del' },
);
CandidateApplicationSchema.index(
  { taskId: 1, deletedAt: 1 },
  { name: 'idx_rec_app_task_del' },
);
