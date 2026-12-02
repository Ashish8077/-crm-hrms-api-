import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  IsDateString,
  ValidateNested,
} from 'class-validator';
import {
  ActivityEntityType,
  ActivityOutcome,
  ActivityType,
  CallDirection,
  CallStatus,
  FollowUpStatus,
  MeetingStatus,
  MeetingType,
} from '../../../common/schemas/crm-activity.schema';

export class ExternalAttendeeDto {
  @ApiProperty({ example: 'Rajesh Sharma' })
  @IsString()
  @IsNotEmpty()
  name!: string;

  @ApiPropertyOptional({ example: 'rajesh@acmecorp.com' })
  @IsString()
  @IsOptional()
  email?: string;

  @ApiPropertyOptional({ example: 'Acme Corp' })
  @IsString()
  @IsOptional()
  company?: string;
}

export class LogActivityDto {
  @ApiProperty({ enum: ActivityEntityType, example: ActivityEntityType.LEAD })
  @IsEnum(ActivityEntityType)
  @IsNotEmpty()
  entityType!: ActivityEntityType;

  @ApiProperty({
    example: '507f1f77bcf86cd799439011',
    description: 'Target CRM entity ID (Lead, Contact, Company, Deal, or Task)',
  })
  @IsMongoId()
  @IsNotEmpty()
  entityId!: string;

  @ApiProperty({ enum: ActivityType, example: ActivityType.CALL })
  @IsEnum(ActivityType)
  @IsNotEmpty()
  type!: ActivityType;

  @ApiProperty({ example: 'Initial Discovery Call' })
  @IsString()
  @IsNotEmpty()
  subject!: string;

  @ApiPropertyOptional({
    example:
      'Discussed cloud migration timeline and security compliance questions.',
  })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiPropertyOptional({ example: '2026-11-01T14:30:00.000Z' })
  @IsDateString()
  @IsOptional()
  activityDate?: string;

  @ApiPropertyOptional({ example: 30, minimum: 0 })
  @IsNumber()
  @Min(0)
  @IsOptional()
  durationMinutes?: number;

  @ApiPropertyOptional({
    enum: ActivityOutcome,
    example: ActivityOutcome.CONNECTED,
  })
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

  @ApiPropertyOptional({ example: '+91 98765 43210' })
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

  @ApiPropertyOptional({ example: 'Asia/Kolkata' })
  @IsString()
  @IsOptional()
  timezone?: string;

  @ApiPropertyOptional({ example: 'Conference Room B / Client Office' })
  @IsString()
  @IsOptional()
  location?: string;

  @ApiPropertyOptional({ example: 'https://meet.example.com/demo-123' })
  @IsString()
  @IsOptional()
  meetingLink?: string;

  @ApiPropertyOptional()
  @IsMongoId()
  @IsOptional()
  organizerId?: string;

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
