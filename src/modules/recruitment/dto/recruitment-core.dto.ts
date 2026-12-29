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
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/dto/pagination-query.dto';
import {
  RecruitmentClientStatus,
  RecruitmentJobStatus,
  RecruitmentPriority,
  RecruitmentTaskStatus,
  WorkModePreference,
} from '../constants/recruitment.constant';

function TrimOptionalString() {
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

function OptionalNumberTransform() {
  return Transform(({ value }: { value: unknown }) => {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const n = Number(value);
    return Number.isNaN(n) ? value : n;
  });
}

export class UpdateRecruitmentSettingsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  callRateLimitMaxCalls?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(60)
  @Max(3600)
  callRateLimitWindowSeconds?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(30)
  @Max(3600)
  callRateLimitCooldownSeconds?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  internalFollowupSlaHours?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(1440)
  followupReminderMinutesBefore?: number;

  @IsOptional()
  @IsBoolean()
  escalationEnabled?: boolean;

  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  displayTimezone?: string;
}

export class CreateRecruitmentClientDto {
  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(160)
  name?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  industry?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(300)
  website?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsMongoId()
  companyId?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  spocName?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsEmail()
  spocEmail?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(32)
  spocPhone?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(32)
  alternatePhone?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(160)
  location?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(500)
  address?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  city?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  state?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  country?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @IsOptional()
  @IsEnum(RecruitmentClientStatus)
  status?: RecruitmentClientStatus;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  internalNotes?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsMongoId()
  ownerHrManagerId?: string | null;

  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  teamUserIds?: string[];
}

export class UpdateRecruitmentClientDto {
  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(160)
  name?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  industry?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(300)
  website?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsMongoId()
  companyId?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  spocName?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsEmail()
  spocEmail?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(32)
  spocPhone?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(32)
  alternatePhone?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(160)
  location?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(500)
  address?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  city?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  state?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  country?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @IsOptional()
  @IsEnum(RecruitmentClientStatus)
  status?: RecruitmentClientStatus;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(2000)
  notes?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  internalNotes?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsMongoId()
  ownerHrManagerId?: string | null;

  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  teamUserIds?: string[];
}

export class JobScreeningQuestionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  questionId!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(500)
  prompt!: string;

  @IsOptional()
  @IsBoolean()
  required?: boolean;
}

export class CreateRecruitmentJobDto {
  @IsMongoId()
  clientId!: string;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(160)
  title?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  department?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(80)
  jobType?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(80)
  employmentType?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(160)
  location?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(2000)
  summary?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(10000)
  description?: string | null;

  @IsOptional()
  @OptionalNumberTransform()
  @IsNumber()
  @Min(0)
  @Max(60)
  experienceMin?: number | null;

  @IsOptional()
  @OptionalNumberTransform()
  @IsNumber()
  @Min(0)
  @Max(60)
  experienceMax?: number | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  skills?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  preferredSkills?: string[];

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(250)
  requiredQualification?: string | null;

  @IsOptional()
  @OptionalNumberTransform()
  @IsNumber()
  @Min(0)
  ctcMin?: number | null;

  @IsOptional()
  @OptionalNumberTransform()
  @IsNumber()
  @Min(0)
  ctcMax?: number | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(8)
  currency?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(40)
  salaryPeriod?: string | null;

  @IsOptional()
  @OptionalNumberTransform()
  @IsInt()
  @Min(0)
  @Max(10000)
  openingsCount?: number | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  noticePeriodPreference?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(160)
  preferredCandidateLocation?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(2000)
  otherRequirements?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  keyResponsibilities?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  technicalSkillsDetails?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(2000)
  requiredExperienceDetails?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(2000)
  interviewProcess?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  interviewRounds?: string[];

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(300)
  workSchedule?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(2000)
  benefits?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsDateString()
  hiringStartDate?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsDateString()
  expectedCompletionDate?: string | null;

  @IsOptional()
  @IsEnum(RecruitmentPriority)
  priority?: RecruitmentPriority;

  @IsOptional()
  @IsEnum(WorkModePreference)
  workMode?: WorkModePreference | null;

  @IsOptional()
  @IsEnum(RecruitmentJobStatus)
  status?: RecruitmentJobStatus;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  instructions?: string | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => JobScreeningQuestionDto)
  screeningQuestions?: JobScreeningQuestionDto[];

  @IsOptional()
  @TrimOptionalString()
  @IsMongoId()
  assignedHrManagerId?: string | null;
}

export class UpdateRecruitmentJobDto {
  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(160)
  title?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  department?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(80)
  jobType?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(80)
  employmentType?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(160)
  location?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(2000)
  summary?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(10000)
  description?: string | null;

  @IsOptional()
  @OptionalNumberTransform()
  @IsNumber()
  @Min(0)
  @Max(60)
  experienceMin?: number | null;

  @IsOptional()
  @OptionalNumberTransform()
  @IsNumber()
  @Min(0)
  @Max(60)
  experienceMax?: number | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  skills?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  preferredSkills?: string[];

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(250)
  requiredQualification?: string | null;

  @IsOptional()
  @OptionalNumberTransform()
  @IsNumber()
  @Min(0)
  ctcMin?: number | null;

  @IsOptional()
  @OptionalNumberTransform()
  @IsNumber()
  @Min(0)
  ctcMax?: number | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(8)
  currency?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(40)
  salaryPeriod?: string | null;

  @IsOptional()
  @OptionalNumberTransform()
  @IsInt()
  @Min(0)
  @Max(10000)
  openingsCount?: number | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(120)
  noticePeriodPreference?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(160)
  preferredCandidateLocation?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(2000)
  otherRequirements?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  keyResponsibilities?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  technicalSkillsDetails?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(2000)
  requiredExperienceDetails?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(2000)
  interviewProcess?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  interviewRounds?: string[];

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(300)
  workSchedule?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(2000)
  benefits?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsDateString()
  hiringStartDate?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsDateString()
  expectedCompletionDate?: string | null;

  @IsOptional()
  @IsEnum(RecruitmentPriority)
  priority?: RecruitmentPriority;

  @IsOptional()
  @IsEnum(WorkModePreference)
  workMode?: WorkModePreference | null;

  @IsOptional()
  @IsEnum(RecruitmentJobStatus)
  status?: RecruitmentJobStatus;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  instructions?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(500)
  openingsChangeReason?: string | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => JobScreeningQuestionDto)
  screeningQuestions?: JobScreeningQuestionDto[];

  @IsOptional()
  @TrimOptionalString()
  @IsMongoId()
  assignedHrManagerId?: string | null;
}

export class CreateRecruitmentTaskDto {
  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(200)
  title?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @IsMongoId()
  clientId!: string;

  @IsMongoId()
  jobId!: string;

  @IsOptional()
  @IsMongoId()
  hrManagerId?: string;

  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  assignedExecutiveIds?: string[];

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5000)
  candidateTarget!: number;

  @IsDateString()
  deadline!: string;

  @IsOptional()
  @IsEnum(RecruitmentPriority)
  priority?: RecruitmentPriority;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  instructions?: string | null;

  @IsOptional()
  @IsEnum(RecruitmentTaskStatus)
  status?: RecruitmentTaskStatus;
}

export class UpdateRecruitmentTaskDto {
  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(200)
  title?: string | null;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5000)
  candidateTarget?: number;

  @IsOptional()
  @IsDateString()
  deadline?: string;

  @IsOptional()
  @IsEnum(RecruitmentPriority)
  priority?: RecruitmentPriority;

  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(4000)
  instructions?: string | null;
}

export class AssignRecruitmentTaskDto {
  @IsArray()
  @IsMongoId({ each: true })
  assignedExecutiveIds!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class UpdateRecruitmentTaskStatusDto {
  @IsEnum(RecruitmentTaskStatus)
  status!: RecruitmentTaskStatus;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class UploadTaskAttachmentDto {
  @IsOptional()
  @TrimOptionalString()
  @IsString()
  @MaxLength(500)
  description?: string | null;
}

export class RecruitmentListQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @IsString()
  stage?: string;

  @IsOptional()
  @IsString()
  priority?: string;

  @IsOptional()
  @IsString()
  source?: string;

  @IsOptional()
  @IsString()
  bucket?: string;

  @IsOptional()
  @IsMongoId()
  clientId?: string;

  @IsOptional()
  @IsMongoId()
  jobId?: string;

  @IsOptional()
  @IsMongoId()
  taskId?: string;

  @IsOptional()
  @IsMongoId()
  applicationId?: string;

  @IsOptional()
  @IsMongoId()
  assignedExecutiveId?: string;

  @IsOptional()
  @IsMongoId()
  assignedHrManagerId?: string;

  @IsOptional()
  @IsString()
  eligibleOnly?: string;

  @IsOptional()
  @IsString()
  industry?: string;

  @IsOptional()
  @IsString()
  sortBy?: string;

  @IsOptional()
  @IsString()
  sortOrder?: string;
}
