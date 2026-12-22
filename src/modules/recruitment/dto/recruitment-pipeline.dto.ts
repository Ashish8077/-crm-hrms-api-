import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsInt,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  ApplicationStage,
  CallOutcomeStatus,
  CandidateFollowupStatus,
  CandidateInterest,
  CandidateNoteType,
  InterviewMode,
  InterviewResult,
  InterviewRound,
  InterviewStatus,
  NoticePeriodType,
  ScreeningResult,
  ShortlistDecision,
  WorkModePreference,
} from '../constants/recruitment.constant';

function TrimNullable() {
  return Transform(({ value }: { value: unknown }) => {
    if (value === undefined) return undefined;
    if (value === null) return null;
    if (typeof value === 'string') {
      const t = value.trim();
      return t.length > 0 ? t : null;
    }
    return value;
  });
}

export class CreateCandidateApplicationDto {
  // Person-level Candidate Master fields
  @IsOptional()
  @IsMongoId()
  existingCandidateId?: string;

  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(160)
  name?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(32)
  mobile?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(32)
  alternateMobile?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsEmail()
  email?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(160)
  location?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(160)
  preferredLocation?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(160)
  qualification?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  totalExperience?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  relevantExperience?: number | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(160)
  currentCompany?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(160)
  currentDesignation?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  skills?: string[];

  // Job-specific Application fields
  @IsMongoId()
  clientId!: string;

  @IsMongoId()
  jobId!: string;

  @IsOptional()
  @IsMongoId()
  taskId?: string;

  @IsOptional()
  @IsMongoId()
  assignedExecutiveId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  currentCtc?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  expectedCtc?: number | null;

  @IsOptional()
  @IsBoolean()
  negotiable?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  noticePeriodDays?: number | null;

  @IsOptional()
  @IsEnum(NoticePeriodType)
  noticePeriodType?: NoticePeriodType | null;

  @IsOptional()
  @IsDateString()
  lastWorkingDate?: string | null;

  @IsOptional()
  @IsBoolean()
  relocation?: boolean;

  @IsOptional()
  @IsEnum(WorkModePreference)
  preferredWorkMode?: WorkModePreference | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(500)
  reasonForJobChange?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(2000)
  remarks?: string | null;
}

export class UpdateCandidateMasterDto {
  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(160)
  name?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(32)
  mobile?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  alternateMobile?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsEmail()
  email?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  location?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  preferredLocation?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  qualification?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  totalExperience?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  relevantExperience?: number | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  currentCompany?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  currentDesignation?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  skills?: string[];
}

export class UpdateApplicationDetailsDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  currentCtc?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  expectedCtc?: number | null;

  @IsOptional()
  @IsBoolean()
  negotiable?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  noticePeriodDays?: number | null;

  @IsOptional()
  @IsEnum(NoticePeriodType)
  noticePeriodType?: NoticePeriodType | null;

  @IsOptional()
  @IsDateString()
  lastWorkingDate?: string | null;

  @IsOptional()
  @IsBoolean()
  relocation?: boolean;

  @IsOptional()
  @IsEnum(WorkModePreference)
  preferredWorkMode?: WorkModePreference | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  reasonForJobChange?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(2000)
  remarks?: string | null;
}

export class AssignApplicationDto {
  @IsMongoId()
  assignedExecutiveId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class BulkAssignApplicationsDto {
  @IsArray()
  @IsMongoId({ each: true })
  applicationIds!: string[];

  @IsMongoId()
  assignedExecutiveId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class TransitionApplicationStageDto {
  @IsEnum(ApplicationStage)
  stage!: ApplicationStage;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  remarks?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  rejectionReason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  clientFeedback?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  offerDetails?: string;

  @IsOptional()
  @IsBoolean()
  isVerifiedClientUpdate?: boolean;
}

export class SubmitCallAttemptDto {
  @IsEnum(CallOutcomeStatus)
  callStatus!: CallOutcomeStatus;

  @IsOptional()
  @IsEnum(CandidateInterest)
  candidateInterest?: CandidateInterest;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  remarks?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  rejectionReason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  nextAction?: string;

  @IsOptional()
  @IsDateString()
  followUpDateTime?: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(128)
  idempotencyKey?: string;
}

export class ScreeningAnswerInputDto {
  @IsString()
  @MinLength(1)
  questionId!: string;

  @IsString()
  @MinLength(1)
  prompt!: string;

  @IsString()
  answer!: string;
}

export class SubmitScreeningDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  technicalSkills?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  relevantExperience?: number;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  projectExperience?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  communicationAssessment?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  jobMatch?: string;

  @IsOptional()
  @IsEnum(CandidateInterest)
  candidateInterest?: CandidateInterest;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  screeningNotes?: string;

  @IsEnum(ScreeningResult)
  screeningResult!: ScreeningResult;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notSuitableReason?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ScreeningAnswerInputDto)
  questionAnswers?: ScreeningAnswerInputDto[];
}

export class ReviewScreeningDto {
  @IsEnum(ScreeningResult)
  screeningResult!: ScreeningResult;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reviewRemarks?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notSuitableReason?: string;
}

export class RecommendShortlistDto {
  @IsEnum(ShortlistDecision)
  decision!: ShortlistDecision;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  matchingSkills?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  relevantExperience?: number;

  @IsOptional()
  @IsEnum(InterviewRound)
  expectedInterviewRound?: InterviewRound;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reviewRemarks?: string;
}

export class CreateInterviewDto {
  @IsEnum(InterviewRound)
  round!: InterviewRound;

  @IsDateString()
  scheduledAt!: string;

  @IsEnum(InterviewMode)
  mode!: InterviewMode;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  interviewerName?: string;

  @IsOptional()
  @TrimNullable()
  @IsEmail()
  interviewerEmail?: string | null;
}

export class UpdateInterviewDto {
  @IsOptional()
  @IsEnum(InterviewRound)
  round?: InterviewRound;

  @IsOptional()
  @IsDateString()
  scheduledAt?: string;

  @IsOptional()
  @IsEnum(InterviewMode)
  mode?: InterviewMode;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  interviewerName?: string;

  @IsOptional()
  @IsEnum(InterviewStatus)
  status?: InterviewStatus;

  @IsOptional()
  @IsEnum(InterviewResult)
  result?: InterviewResult;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  feedback?: string;

  @IsOptional()
  @IsEnum(InterviewRound)
  nextRoundSuggested?: InterviewRound | null;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  rescheduleReason?: string;
}

export class CreateCandidateFollowupDto {
  @IsDateString()
  scheduledAt!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  nextAction?: string;
}

export class UpdateCandidateFollowupDto {
  @IsOptional()
  @IsEnum(CandidateFollowupStatus)
  status?: CandidateFollowupStatus;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  completionRemarks?: string;

  @IsOptional()
  @IsDateString()
  scheduledAt?: string;

  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  rescheduleReason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  nextAction?: string;

  @IsOptional()
  @IsMongoId()
  ownerId?: string;
}

export class ImportMappedCandidateRowDto {
  @IsString()
  name!: string;

  @IsString()
  mobile!: string;

  @IsOptional()
  @TrimNullable()
  @IsString()
  email?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  location?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  qualification?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  totalExperience?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  relevantExperience?: number | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  currentCompany?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  currentDesignation?: string | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  skills?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  currentCtc?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  expectedCtc?: number | null;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  noticePeriodDays?: number | null;

  @IsOptional()
  @TrimNullable()
  @IsString()
  preferredLocation?: string | null;
}

export class ExecuteImportDto {
  @IsMongoId()
  clientId!: string;

  @IsMongoId()
  jobId!: string;

  @IsOptional()
  @IsMongoId()
  taskId?: string;

  @IsOptional()
  @IsMongoId()
  assignToExecutiveId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName!: string;

  @IsEnum(['CSV', 'XLSX'])
  fileType!: 'CSV' | 'XLSX';

  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(128)
  idempotencyKey?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ImportMappedCandidateRowDto)
  rows!: ImportMappedCandidateRowDto[];
}

export class CreateCandidateNoteDto {
  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(4000)
  note?: string | null;

  @IsOptional()
  @IsEnum(CandidateNoteType)
  noteType?: CandidateNoteType | null;
}

export class UpdateCandidateNoteDto {
  @IsOptional()
  @TrimNullable()
  @IsString()
  @MaxLength(4000)
  note?: string | null;

  @IsOptional()
  @IsEnum(CandidateNoteType)
  noteType?: CandidateNoteType | null;
}
