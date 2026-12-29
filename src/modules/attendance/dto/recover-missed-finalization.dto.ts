import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ATTENDANCE_CONSTANTS } from '../constants/attendance.constant';

export class RecoverMissedFinalizationDto {
  @ApiProperty({
    description: 'Inclusive recovery start date (YYYY-MM-DD)',
    example: '2026-12-20',
  })
  @IsNotEmpty()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate must be in YYYY-MM-DD format',
  })
  startDate!: string;

  @ApiProperty({
    description: 'Inclusive recovery end date (YYYY-MM-DD)',
    example: '2026-12-25',
  })
  @IsNotEmpty()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate must be in YYYY-MM-DD format',
  })
  endDate!: string;

  @ApiPropertyOptional({
    description:
      'Target branch ID (at least one of branchId or employeeIds is required)',
  })
  @IsOptional()
  @IsMongoId()
  branchId?: string;

  @ApiPropertyOptional({
    description: 'Explicit list of employee IDs (max 200)',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(ATTENDANCE_CONSTANTS.MAX_FINALIZATION_RECOVERY_EMPLOYEES)
  @IsMongoId({ each: true })
  employeeIds?: string[];

  @ApiProperty({
    description:
      'Audit reason for running missed cron absence finalization recovery',
    example:
      'Recover missed daily absence finalization during Dec 20-25 cron outage',
    minLength: 5,
    maxLength: 300,
  })
  @IsNotEmpty()
  @IsString()
  @MinLength(5)
  @MaxLength(300)
  @Transform(({ value }: { value: unknown }): unknown =>
    typeof value === 'string'
      ? value
          .replace(/<[^>]*>/g, '')
          .trim()
          .slice(0, 300)
      : value,
  )
  reason!: string;
}
