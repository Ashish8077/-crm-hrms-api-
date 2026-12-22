import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/dto/pagination-query.dto';

export enum ManagerTeamAttendanceCategory {
  ALL = 'ALL',
  PRESENT = 'PRESENT',
  ARRIVED_LATE = 'ARRIVED_LATE',
  CHECKED_IN_NOW = 'CHECKED_IN_NOW',
  ON_BREAK = 'ON_BREAK',
  ON_LEAVE = 'ON_LEAVE',
  NOT_CHECKED_IN = 'NOT_CHECKED_IN',
  ABSENT = 'ABSENT',
  INCOMPLETE = 'INCOMPLETE',
  OFF_HOLIDAY = 'OFF_HOLIDAY',
}

export class ManagerTeamAttendanceQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description:
      'Attendance category filter matching Today Team Attendance KPIs',
    enum: ManagerTeamAttendanceCategory,
    default: ManagerTeamAttendanceCategory.ALL,
  })
  @IsOptional()
  @IsEnum(ManagerTeamAttendanceCategory)
  category?: ManagerTeamAttendanceCategory = ManagerTeamAttendanceCategory.ALL;

  @ApiPropertyOptional({
    description: 'Search direct reports by employee name or employee code',
    example: 'EMP001',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    description: 'Number of records per page (default 25, max 100)',
    default: 25,
    minimum: 1,
    maximum: 100,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  override limit?: number = 25;
}
