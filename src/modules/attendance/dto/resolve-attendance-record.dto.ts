import { Type, Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ATTENDANCE_CONSTANTS,
  BreakType,
  WorkMode,
} from '../constants/attendance.constant';

function sanitizePlainText(value: unknown, maxLength: number): unknown {
  return typeof value === 'string'
    ? value
        .replace(/<[^>]*>/g, '')
        .trim()
        .slice(0, maxLength)
    : value;
}

export class ResolveAttendanceBreakDto {
  @ApiProperty({
    description:
      'Break start timestamp (ISO string or HH:mm in branch timezone)',
    example: '2026-12-10T13:00:00+05:30',
  })
  @IsNotEmpty()
  @IsString()
  startTime!: string;

  @ApiProperty({
    description: 'Break end timestamp (ISO string or HH:mm in branch timezone)',
    example: '2026-12-10T13:30:00+05:30',
  })
  @IsNotEmpty()
  @IsString()
  endTime!: string;

  @ApiPropertyOptional({
    description: 'Break type',
    enum: BreakType,
    default: BreakType.OTHER,
  })
  @IsOptional()
  @IsEnum(BreakType)
  type?: BreakType;

  @ApiPropertyOptional({
    description: 'Optional break note (sanitized plain text)',
    maxLength: ATTENDANCE_CONSTANTS.HR_RESOLUTION_BREAK_NOTE_MAX_LENGTH,
  })
  @IsOptional()
  @IsString()
  @MaxLength(ATTENDANCE_CONSTANTS.HR_RESOLUTION_BREAK_NOTE_MAX_LENGTH)
  @Transform(({ value }: { value: unknown }): unknown =>
    sanitizePlainText(
      value,
      ATTENDANCE_CONSTANTS.HR_RESOLUTION_BREAK_NOTE_MAX_LENGTH,
    ),
  )
  note?: string;
}

export class ResolveAttendanceRecordDto {
  @ApiProperty({
    description:
      'Corrected check-in timestamp (ISO string with offset/Z, local naive ISO, or HH:mm)',
    example: '2026-12-10T09:30:00+05:30',
  })
  @IsNotEmpty()
  @IsString()
  checkInTime!: string;

  @ApiProperty({
    description:
      'Corrected check-out timestamp (ISO string with offset/Z, local naive ISO, or HH:mm)',
    example: '2026-12-10T18:30:00+05:30',
  })
  @IsNotEmpty()
  @IsString()
  checkOutTime!: string;

  @ApiPropertyOptional({
    description:
      'Optional actual completed break sessions matching the attendance model. When omitted, existing breaks are retained and finalized against checkOutTime.',
    type: [ResolveAttendanceBreakDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ATTENDANCE_CONSTANTS.MAX_BREAKS_PER_DAY)
  @ValidateNested({ each: true })
  @Type(() => ResolveAttendanceBreakDto)
  breaks?: ResolveAttendanceBreakDto[];

  @ApiPropertyOptional({
    description: 'Optional work mode override',
    enum: WorkMode,
  })
  @IsOptional()
  @IsEnum(WorkMode)
  workMode?: WorkMode;

  @ApiPropertyOptional({
    description:
      'Optional branch ID for explicit branch scope enforcement (rejects cross-branch records with 403)',
  })
  @IsOptional()
  @IsMongoId()
  branchId?: string;

  @ApiProperty({
    description:
      'Mandatory sanitized reason explaining why HR is resolving the ABSENT/INCOMPLETE record',
    example: 'Verified biometric punch log for missed Dec 10 checkout',
    minLength: ATTENDANCE_CONSTANTS.HR_RESOLUTION_REASON_MIN_LENGTH,
    maxLength: ATTENDANCE_CONSTANTS.HR_RESOLUTION_REASON_MAX_LENGTH,
  })
  @IsNotEmpty()
  @IsString()
  @MinLength(ATTENDANCE_CONSTANTS.HR_RESOLUTION_REASON_MIN_LENGTH)
  @MaxLength(ATTENDANCE_CONSTANTS.HR_RESOLUTION_REASON_MAX_LENGTH)
  @Transform(({ value }: { value: unknown }): unknown =>
    sanitizePlainText(
      value,
      ATTENDANCE_CONSTANTS.HR_RESOLUTION_REASON_MAX_LENGTH,
    ),
  )
  reason!: string;
}
