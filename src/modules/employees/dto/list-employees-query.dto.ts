import {
  IsDateString,
  IsEnum,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationQueryDto } from '../../../common/pagination/dto/pagination-query.dto';
import {
  EmploymentStatus,
  EmploymentType,
} from '../constants/employee.constant';
import { OnboardingStatus } from '../constants/onboarding.constant';

export const EMPLOYEE_SORTABLE_FIELDS = [
  'firstName',
  'employeeCode',
  'dateOfJoining',
  'createdAt',
] as const;

export type EmployeeSortField = (typeof EMPLOYEE_SORTABLE_FIELDS)[number];

export class ListEmployeesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Search by name, work email, or code' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ description: 'Filter by department' })
  @IsOptional()
  @IsMongoId()
  departmentId?: string;

  @ApiPropertyOptional({ description: 'Filter by team' })
  @IsOptional()
  @IsMongoId()
  teamId?: string;

  @ApiPropertyOptional({ description: 'Filter by branch' })
  @IsOptional()
  @IsMongoId()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Filter by designation' })
  @IsOptional()
  @IsMongoId()
  designationId?: string;

  @ApiPropertyOptional({
    description: 'Filter by reporting manager employee ID',
  })
  @IsOptional()
  @IsMongoId()
  reportingManagerId?: string;

  @ApiPropertyOptional({
    description: 'Filter by employment type',
    enum: EmploymentType,
  })
  @IsOptional()
  @IsEnum(EmploymentType)
  employmentType?: EmploymentType;

  @ApiPropertyOptional({
    description: 'Filter by employment status',
    enum: EmploymentStatus,
  })
  @IsOptional()
  @IsEnum(EmploymentStatus)
  employmentStatus?: EmploymentStatus;

  @ApiPropertyOptional({
    description: 'Filter by onboarding status',
    enum: OnboardingStatus,
  })
  @IsOptional()
  @IsEnum(OnboardingStatus)
  onboardingStatus?: OnboardingStatus;

  @ApiPropertyOptional({
    description: 'Filter employees joining on or after ISO date/datetime',
  })
  @IsOptional()
  @IsDateString()
  joiningDateFrom?: string;

  @ApiPropertyOptional({
    description: 'Filter employees joining on or before ISO date/datetime',
  })
  @IsOptional()
  @IsDateString()
  joiningDateTo?: string;

  @ApiPropertyOptional({
    description: 'Whitelisted sort field',
    enum: EMPLOYEE_SORTABLE_FIELDS,
    default: 'firstName',
  })
  @IsOptional()
  @IsIn(EMPLOYEE_SORTABLE_FIELDS)
  sortBy?: EmployeeSortField = 'firstName';

  @ApiPropertyOptional({
    description: 'Sort direction',
    enum: ['asc', 'desc'],
    default: 'asc',
  })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'asc';
}
