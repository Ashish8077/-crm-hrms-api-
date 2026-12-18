import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationQueryDto } from '../../../common/pagination/dto/pagination-query.dto';
import { EmploymentStatus } from '../constants/employee.constant';

export enum EmployeeLookupPurpose {
  DIRECTORY = 'directory',
  LINKING = 'linking',
  ATTENDANCE = 'attendance',
  LEAVES = 'leaves',
  PAYROLL = 'payroll',
  SALES_HIERARCHY = 'sales_hierarchy',
}

export class LookupEmployeesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Number of records per page for employee lookup',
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

  @ApiPropertyOptional({
    description: 'Search by employee name, employee code, or work email',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description:
      'Filter by one or more employment statuses (comma-separated or repeated params)',
    enum: EmploymentStatus,
    isArray: true,
    example: [
      EmploymentStatus.ACTIVE,
      EmploymentStatus.PROBATION,
      EmploymentStatus.NOTICE_PERIOD,
    ],
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }): unknown[] | undefined => {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    const items: unknown[] = Array.isArray(value)
      ? (value as unknown[])
      : typeof value === 'string'
        ? value.split(',')
        : [value];
    const normalized = Array.from(
      new Set(
        items
          .map((item): unknown =>
            typeof item === 'string' ? item.trim() : item,
          )
          .filter((item) => item !== '' && item !== undefined && item !== null),
      ),
    );
    return normalized.length > 0 ? normalized : undefined;
  })
  @IsArray()
  @IsEnum(EmploymentStatus, { each: true })
  employmentStatuses?: EmploymentStatus[];

  @ApiPropertyOptional({
    description: 'Exclude a specific employee ID (e.g. self-reporting manager)',
  })
  @IsOptional()
  @IsMongoId()
  excludeEmployeeId?: string;

  @ApiPropertyOptional({
    description: 'Optional department filter for scoped employee selectors',
  })
  @IsOptional()
  @IsMongoId()
  departmentId?: string;

  @ApiPropertyOptional({
    description:
      'Filter to employees not yet linked to a user account (unlinked only)',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  unlinkedOnly?: boolean;

  @ApiPropertyOptional({
    description:
      'Caller workflow purpose determining least-privilege permissions, team scoping, and projected fields',
    enum: EmployeeLookupPurpose,
    default: EmployeeLookupPurpose.DIRECTORY,
  })
  @IsOptional()
  @IsEnum(EmployeeLookupPurpose)
  purpose?: EmployeeLookupPurpose = EmployeeLookupPurpose.DIRECTORY;
}
