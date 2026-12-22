import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  RecruitmentJobStatus,
  RecruitmentPriority,
  WorkModePreference,
} from '../constants/recruitment.constant';

export interface JobScreeningQuestion {
  questionId: string;
  prompt: string;
  required: boolean;
}

export interface JobJdDocumentVersion {
  versionNumber: number;
  storageKey: string;
  originalFileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedBy: Types.ObjectId;
  uploadedAt: Date;
  isCurrent: boolean;
}

export interface JobOpeningHistoryEntry {
  previousCount: number | null;
  nextCount: number | null;
  changedBy: Types.ObjectId;
  changedAt: Date;
  reason?: string | null;
}

export type RecruitmentJobDocument = HydratedDocument<RecruitmentJob>;
export type RecruitmentJobLean = RecruitmentJob & { _id: Types.ObjectId };

@Schema({
  collection: 'recruitment_jobs',
  timestamps: true,
  versionKey: false,
})
export class RecruitmentJob {
  @Prop({ type: String, required: true, trim: true, unique: true })
  jobCode!: string;

  @Prop({
    type: Types.ObjectId,
    ref: 'RecruitmentClient',
    required: true,
    index: true,
  })
  clientId!: Types.ObjectId;

  @Prop({
    type: String,
    required: false,
    trim: true,
    default: null,
    index: true,
  })
  title?: string | null;

  @Prop({ type: String, trim: true, default: null })
  department?: string | null;

  @Prop({ type: String, trim: true, default: null })
  jobType?: string | null;

  @Prop({ type: String, trim: true, default: null })
  employmentType?: string | null;

  @Prop({ type: String, trim: true, default: null })
  location?: string | null;

  @Prop({ type: String, trim: true, default: null })
  summary?: string | null;

  @Prop({ type: String, trim: true, default: null })
  description?: string | null;

  @Prop({ type: Number, default: null, min: 0 })
  experienceMin?: number | null;

  @Prop({ type: Number, default: null, min: 0 })
  experienceMax?: number | null;

  @Prop({ type: [String], default: [] })
  skills!: string[];

  @Prop({ type: [String], default: [] })
  preferredSkills!: string[];

  @Prop({ type: String, trim: true, default: null })
  requiredQualification?: string | null;

  @Prop({ type: Number, default: null, min: 0 })
  ctcMin?: number | null;

  @Prop({ type: Number, default: null, min: 0 })
  ctcMax?: number | null;

  @Prop({ type: String, trim: true, default: 'INR' })
  currency!: string;

  @Prop({ type: String, trim: true, default: null })
  salaryPeriod?: string | null;

  @Prop({ type: Number, default: null, min: 0 })
  openingsCount?: number | null;

  @Prop({ type: String, trim: true, default: null })
  noticePeriodPreference?: string | null;

  @Prop({ type: String, trim: true, default: null })
  preferredCandidateLocation?: string | null;

  @Prop({ type: String, trim: true, default: null })
  otherRequirements?: string | null;

  @Prop({ type: String, trim: true, default: null })
  keyResponsibilities?: string | null;

  @Prop({ type: String, trim: true, default: null })
  technicalSkillsDetails?: string | null;

  @Prop({ type: String, trim: true, default: null })
  requiredExperienceDetails?: string | null;

  @Prop({ type: String, trim: true, default: null })
  interviewProcess?: string | null;

  @Prop({ type: [String], default: [] })
  interviewRounds!: string[];

  @Prop({ type: String, trim: true, default: null })
  workSchedule?: string | null;

  @Prop({ type: String, trim: true, default: null })
  benefits?: string | null;

  @Prop({ type: Date, default: null })
  hiringStartDate?: Date | null;

  @Prop({ type: Date, default: null, index: true })
  expectedCompletionDate?: Date | null;

  @Prop({
    type: String,
    enum: Object.values(RecruitmentPriority),
    default: RecruitmentPriority.MEDIUM,
  })
  priority!: RecruitmentPriority;

  @Prop({
    type: String,
    enum: Object.values(WorkModePreference),
    default: null,
  })
  workMode?: WorkModePreference | null;

  @Prop({
    type: String,
    enum: Object.values(RecruitmentJobStatus),
    default: RecruitmentJobStatus.DRAFT,
    index: true,
  })
  status!: RecruitmentJobStatus;

  @Prop({ type: String, trim: true, default: null })
  instructions?: string | null;

  @Prop({
    type: [
      {
        questionId: { type: String, required: true },
        prompt: { type: String, required: true },
        required: { type: Boolean, default: false },
      },
    ],
    default: [],
  })
  screeningQuestions!: JobScreeningQuestion[];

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
  jdDocuments!: JobJdDocumentVersion[];

  @Prop({ type: Array, default: [] })
  openingHistory!: JobOpeningHistoryEntry[];

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  assignedHrManagerId!: Types.ObjectId;

  @Prop({ type: Date, default: null })
  submittedAt?: Date | null;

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

export const RecruitmentJobSchema =
  SchemaFactory.createForClass(RecruitmentJob);

RecruitmentJobSchema.index(
  { clientId: 1, status: 1, deletedAt: 1 },
  { name: 'idx_rec_jobs_client_status_del' },
);
RecruitmentJobSchema.index(
  { status: 1, expectedCompletionDate: 1, deletedAt: 1 },
  { name: 'idx_rec_jobs_status_deadline_del' },
);
