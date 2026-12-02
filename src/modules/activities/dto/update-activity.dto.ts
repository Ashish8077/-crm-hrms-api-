import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsEnum,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  ActivityOutcome,
  ActivityType,
  CallDirection,
  CallStatus,
  FollowUpStatus,
  MeetingStatus,
  MeetingType,
} from '../../../common/schemas/crm-activity.schema';
import { ExternalAttendeeDto } from './log-activity.dto';

export class UpdateActivityDto {
  @ApiPropertyOptional({ enum: ActivityType })
  @IsEnum(ActivityType)
  @IsOptional()
  type?: ActivityType;

  @ApiPropertyOptional({ example: 'Follow-up Call' })
  @IsString()
  @IsOptional()
  subject?: string;

  @ApiPropertyOptional({ example: 'Updated notes from client call' })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiPropertyOptional({ example: '2026-11-01T15:00:00.000Z' })
  @IsDateString()
  @IsOptional()
  activityDate?: string;

  @ApiPropertyOptional({ example: 45, minimum: 0 })
  @IsNumber()
  @Min(0)
  @IsOptional()
  durationMinutes?: number;

  @ApiPropertyOptional({ enum: ActivityOutcome })
  @IsEnum(ActivityOutcome)
  @IsOptional()
  outcome?: ActivityOutcome;

  @ApiPropertyOptional({ enum: CallDirection })
  @IsEnum(CallDirection)
  @IsOptional()
  callDirection?: CallDirection;

  @ApiPropertyOptional({ enum: CallStatus })
  @IsEnum(CallStatus)
  @IsOptional()
  callStatus?: CallStatus;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  phoneNumber?: string;

  @ApiPropertyOptional({ enum: MeetingType })
  @IsEnum(MeetingType)
  @IsOptional()
  meetingType?: MeetingType;

  @ApiPropertyOptional({ enum: MeetingStatus })
  @IsEnum(MeetingStatus)
  @IsOptional()
  meetingStatus?: MeetingStatus;

  @ApiPropertyOptional()
  @IsDateString()
  @IsOptional()
  scheduledStartAt?: string;

  @ApiPropertyOptional()
  @IsDateString()
  @IsOptional()
  scheduledEndAt?: string;

  @ApiPropertyOptional()
  @IsDateString()
  @IsOptional()
  actualStartAt?: string;

  @ApiPropertyOptional()
  @IsDateString()
  @IsOptional()
  actualEndAt?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  timezone?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  location?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  meetingLink?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsArray()
  @IsMongoId({ each: true })
  @IsOptional()
  internalAttendeeIds?: string[];

  @ApiPropertyOptional({ type: [ExternalAttendeeDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ExternalAttendeeDto)
  @IsOptional()
  externalAttendees?: ExternalAttendeeDto[];

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  agenda?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  meetingNotes?: string;

  @ApiPropertyOptional()
  @IsDateString()
  @IsOptional()
  followUpDate?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  followUpReason?: string;

  @ApiPropertyOptional({ enum: FollowUpStatus })
  @IsEnum(FollowUpStatus)
  @IsOptional()
  followUpStatus?: FollowUpStatus;
}
