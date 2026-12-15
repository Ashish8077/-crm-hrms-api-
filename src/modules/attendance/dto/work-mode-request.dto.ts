import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  WORK_MODE_REQUEST_CONSTANTS,
  WorkModeRequestStatus,
  WorkModeRequestType,
} from '../constants/attendance.constant';

const sanitizeText = (value: unknown, maxLength: number): unknown =>
  typeof value === 'string'
    ? value
        .replace(/<[^>]*>/g, '')
        .trim()
        .slice(0, maxLength)
    : value;

export class CreateWorkModeRequestDto {
  @ApiProperty({
    description: 'Request type (WFH or ON_DUTY)',
    enum: WorkModeRequestType,
    example: WorkModeRequestType.WFH,
  })
  @IsEnum(WorkModeRequestType)
  requestType!: WorkModeRequestType;

  @ApiProperty({
    description: 'Start date (YYYY-MM-DD)',
    example: '2026-12-10',
  })
  @IsNotEmpty({ message: 'startDate is required' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate must be in YYYY-MM-DD format',
  })
  startDate!: string;

  @ApiPropertyOptional({
    description:
      'End date (YYYY-MM-DD); defaults to startDate for single-day requests',
    example: '2026-12-10',
  })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate must be in YYYY-MM-DD format',
  })
  endDate?: string;

  @ApiProperty({
    description: 'Reason for WFH or On Duty request',
    example: 'Deep focus architecture sprint work from home.',
  })
  @IsNotEmpty({ message: 'Reason is required' })
  @IsString()
  @MinLength(WORK_MODE_REQUEST_CONSTANTS.REASON_MIN_LENGTH, {
    message: `Reason must be at least ${WORK_MODE_REQUEST_CONSTANTS.REASON_MIN_LENGTH} characters long`,
  })
  @MaxLength(WORK_MODE_REQUEST_CONSTANTS.REASON_MAX_LENGTH, {
    message: `Reason cannot exceed ${WORK_MODE_REQUEST_CONSTANTS.REASON_MAX_LENGTH} characters`,
  })
  @Transform(({ value }: { value: unknown }) =>
    sanitizeText(value, WORK_MODE_REQUEST_CONSTANTS.REASON_MAX_LENGTH),
  )
  reason!: string;

  @ApiPropertyOptional({
    description: 'Purpose of On Duty assignment (required for ON_DUTY)',
    example: 'Client infrastructure deployment',
  })
  @ValidateIf(
    (o: CreateWorkModeRequestDto) =>
      o.requestType === WorkModeRequestType.ON_DUTY,
  )
  @IsNotEmpty({ message: 'Purpose is required for On Duty requests' })
  @IsString()
  @MinLength(WORK_MODE_REQUEST_CONSTANTS.PURPOSE_MIN_LENGTH, {
    message: `Purpose must be at least ${WORK_MODE_REQUEST_CONSTANTS.PURPOSE_MIN_LENGTH} characters long`,
  })
  @MaxLength(WORK_MODE_REQUEST_CONSTANTS.PURPOSE_MAX_LENGTH)
  @Transform(({ value }: { value: unknown }) =>
    sanitizeText(value, WORK_MODE_REQUEST_CONSTANTS.PURPOSE_MAX_LENGTH),
  )
  purpose?: string;

  @ApiPropertyOptional({
    description:
      'Destination or client site for On Duty assignment (required for ON_DUTY)',
    example: 'Acme Corp HQ, Bengaluru',
  })
  @ValidateIf(
    (o: CreateWorkModeRequestDto) =>
      o.requestType === WorkModeRequestType.ON_DUTY,
  )
  @IsNotEmpty({ message: 'Destination is required for On Duty requests' })
  @IsString()
  @MinLength(WORK_MODE_REQUEST_CONSTANTS.DESTINATION_MIN_LENGTH, {
    message: `Destination must be at least ${WORK_MODE_REQUEST_CONSTANTS.DESTINATION_MIN_LENGTH} characters long`,
  })
  @MaxLength(WORK_MODE_REQUEST_CONSTANTS.DESTINATION_MAX_LENGTH)
  @Transform(({ value }: { value: unknown }) =>
    sanitizeText(value, WORK_MODE_REQUEST_CONSTANTS.DESTINATION_MAX_LENGTH),
  )
  destination?: string;

  @ApiPropertyOptional({
    description: 'Optional supporting document URL',
    example: 'https://storage.company.com/docs/client-visit-letter.pdf',
  })
  @IsOptional()
  @IsString()
  @MaxLength(WORK_MODE_REQUEST_CONSTANTS.ATTACHMENT_URL_MAX_LENGTH)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  attachmentUrl?: string;
}

export class ListWorkModeRequestQueryDto {
  @ApiPropertyOptional({ example: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ example: 20, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({ enum: WorkModeRequestType })
  @IsOptional()
  @IsEnum(WorkModeRequestType)
  requestType?: WorkModeRequestType;

  @ApiPropertyOptional({ enum: WorkModeRequestStatus })
  @IsOptional()
  @IsEnum(WorkModeRequestStatus)
  status?: WorkModeRequestStatus;

  @ApiPropertyOptional({ description: 'Filter by employee ObjectId' })
  @IsOptional()
  @IsMongoId()
  employeeId?: string;

  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate must be in YYYY-MM-DD format',
  })
  startDate?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate must be in YYYY-MM-DD format',
  })
  endDate?: string;

  @ApiPropertyOptional({
    description:
      'Explicit scope: team (authenticated manager active direct reports only) or org (HR organization-wide)',
    enum: ['team', 'org'],
  })
  @IsOptional()
  @IsIn(['team', 'org'])
  scope?: 'team' | 'org';
}

export class ReviewWorkModeRequestDto {
  @ApiPropertyOptional({
    description: 'Approval remarks',
    example: 'Approved per sprint schedule.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(WORK_MODE_REQUEST_CONSTANTS.REMARKS_MAX_LENGTH)
  @Transform(({ value }: { value: unknown }) =>
    sanitizeText(value, WORK_MODE_REQUEST_CONSTANTS.REMARKS_MAX_LENGTH),
  )
  remarks?: string;

  @ApiPropertyOptional({ description: 'Alias for approval remarks' })
  @IsOptional()
  @IsString()
  @MaxLength(WORK_MODE_REQUEST_CONSTANTS.REMARKS_MAX_LENGTH)
  @Transform(({ value }: { value: unknown }) =>
    sanitizeText(value, WORK_MODE_REQUEST_CONSTANTS.REMARKS_MAX_LENGTH),
  )
  reviewRemarks?: string;

  static resolveRemarks(dto?: ReviewWorkModeRequestDto): string | undefined {
    const val = dto?.reviewRemarks ?? dto?.remarks;
    return val && val.trim().length > 0 ? val.trim() : undefined;
  }
}

export class RejectWorkModeRequestDto {
  @ApiProperty({
    description: 'Mandatory reason for rejection',
    example: 'Client coverage requires onsite attendance on the selected date.',
  })
  @IsNotEmpty({ message: 'Rejection reason is required' })
  @IsString()
  @MinLength(WORK_MODE_REQUEST_CONSTANTS.REJECTION_REASON_MIN_LENGTH, {
    message: `Reason must be at least ${WORK_MODE_REQUEST_CONSTANTS.REJECTION_REASON_MIN_LENGTH} characters long`,
  })
  @MaxLength(WORK_MODE_REQUEST_CONSTANTS.REMARKS_MAX_LENGTH)
  @Transform(({ value }: { value: unknown }) =>
    sanitizeText(value, WORK_MODE_REQUEST_CONSTANTS.REMARKS_MAX_LENGTH),
  )
  reason!: string;
}

export class CancelWorkModeRequestDto {
  @ApiPropertyOptional({
    description: 'Optional cancellation remarks',
    example: 'Plan changed; will attend office.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(WORK_MODE_REQUEST_CONSTANTS.REMARKS_MAX_LENGTH)
  @Transform(({ value }: { value: unknown }) =>
    sanitizeText(value, WORK_MODE_REQUEST_CONSTANTS.REMARKS_MAX_LENGTH),
  )
  reason?: string;
}
