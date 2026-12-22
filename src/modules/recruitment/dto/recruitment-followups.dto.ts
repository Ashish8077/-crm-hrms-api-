import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  InternalFollowupCategory,
  InternalFollowupStatus,
  ManagerFollowupCategory,
  ManagerFollowupStatus,
  ManagerResponseStatus,
  RecruitmentPriority,
} from '../constants/recruitment.constant';

export class CreateInternalFollowupRequestDto {
  @IsMongoId()
  applicationId!: string;

  @IsOptional()
  @IsMongoId()
  interviewId?: string;

  @IsEnum(InternalFollowupCategory)
  requestCategory!: InternalFollowupCategory;

  @IsOptional()
  @IsEnum(RecruitmentPriority)
  priority?: RecruitmentPriority;

  @IsString()
  @MinLength(5)
  @MaxLength(2000)
  requestMessage!: string;

  @IsOptional()
  @IsDateString()
  requestedDueDate?: string;

  @IsOptional()
  @IsMongoId()
  assignedHrManagerId?: string;
}

export class AcknowledgeInternalFollowupDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;

  @IsOptional()
  @IsDateString()
  revisedDueDate?: string;

  @IsOptional()
  @IsEnum(InternalFollowupStatus)
  status?: InternalFollowupStatus;
}

export class AddInternalFollowupMessageDto {
  @IsString()
  @MinLength(2)
  @MaxLength(2000)
  message!: string;

  @IsOptional()
  @IsBoolean()
  isInternalNote?: boolean;
}

export class RequestMoreInfoInternalFollowupDto {
  @IsString()
  @MinLength(5)
  @MaxLength(1000)
  missingInfoNote!: string;
}

export class RespondInternalFollowupDto {
  @IsEnum(ManagerResponseStatus)
  responseStatus!: ManagerResponseStatus;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  clientFeedback?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  rejectionReason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  interviewFeedback?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  offerDetails?: string;

  @IsOptional()
  @IsDateString()
  expectedNextUpdateDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  managerRemarks?: string;

  @IsOptional()
  @IsBoolean()
  isVerifiedClientUpdate?: boolean;

  @IsOptional()
  @IsBoolean()
  resolveImmediately?: boolean;
}

export class ReassignInternalFollowupDto {
  @IsMongoId()
  assignedHrManagerId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ReopenInternalFollowupDto {
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;

  @IsOptional()
  @IsDateString()
  requestedDueDate?: string;
}

export class CloseInternalFollowupDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  resolutionNote?: string;
}

export class CreateManagerFollowupAssignmentDto {
  @IsMongoId()
  applicationId!: string;

  @IsOptional()
  @IsMongoId()
  taskId?: string;

  @IsMongoId()
  assignedExecutiveId!: string;

  @IsEnum(ManagerFollowupCategory)
  category!: ManagerFollowupCategory;

  @IsString()
  @MinLength(5)
  @MaxLength(2000)
  instructions!: string;

  @IsOptional()
  @IsEnum(RecruitmentPriority)
  priority?: RecruitmentPriority;

  @IsDateString()
  dueAt!: string;
}

export class UpdateManagerFollowupStatusDto {
  @IsEnum(ManagerFollowupStatus)
  status!: ManagerFollowupStatus;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  remarks?: string;
}

export class CompleteManagerFollowupDto {
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  completionRemarks!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  nextAction?: string;
}

export class ReopenManagerFollowupDto {
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;

  @IsOptional()
  @IsDateString()
  dueAt?: string;
}

export class ReassignManagerFollowupDto {
  @IsMongoId()
  assignedExecutiveId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
