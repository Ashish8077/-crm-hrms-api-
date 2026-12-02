import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsEnum,
  IsMongoId,
  IsIn,
  IsBoolean,
  IsInt,
  Min,
  Max,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { CompanyIndustry } from '../constants/company-industry.constant';
import { CompanyType } from '../constants/company-type.constant';
import { CompanyStatus } from '../constants/company-status.constant';
import { CompanyTier } from '../constants/company-tier.constant';
import { COMPANY_SORTABLE_FIELDS } from './list-companies-query.dto';

export class ExportCompaniesQueryDto {
  @ApiPropertyOptional({
    description:
      'Search term across name, domain, email, phone, and registration number',
  })
  @IsString()
  @IsOptional()
  search?: string;

  @ApiPropertyOptional({ enum: CompanyStatus })
  @IsEnum(CompanyStatus)
  @IsOptional()
  status?: CompanyStatus;

  @ApiPropertyOptional({ enum: CompanyIndustry })
  @IsEnum(CompanyIndustry)
  @IsOptional()
  industry?: CompanyIndustry;

  @ApiPropertyOptional({ enum: CompanyType })
  @IsEnum(CompanyType)
  @IsOptional()
  type?: CompanyType;

  @ApiPropertyOptional({ enum: CompanyTier })
  @IsEnum(CompanyTier)
  @IsOptional()
  tier?: CompanyTier;

  @ApiPropertyOptional({ description: 'Filter by account manager user ID' })
  @IsMongoId()
  @IsOptional()
  ownerId?: string;

  @ApiPropertyOptional({ description: 'Filter by specific tag' })
  @IsString()
  @IsOptional()
  tag?: string;

  @ApiPropertyOptional({ description: 'Filter unassigned companies only' })
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' || value === true ? true : undefined,
  )
  @IsBoolean()
  @IsOptional()
  unassignedOnly?: boolean;

  @ApiPropertyOptional({
    description: 'Sort field',
    enum: COMPANY_SORTABLE_FIELDS,
    default: 'createdAt',
  })
  @IsIn(COMPANY_SORTABLE_FIELDS)
  @IsOptional()
  sortBy?: (typeof COMPANY_SORTABLE_FIELDS)[number] = 'createdAt';

  @ApiPropertyOptional({
    description: 'Sort direction',
    enum: ['asc', 'desc'],
    default: 'desc',
  })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';

  @ApiPropertyOptional({
    description: 'Maximum rows to export (bounded at 10000)',
    default: 10000,
    minimum: 1,
    maximum: 10000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  limit?: number = 10000;

  @ApiPropertyOptional({
    description: 'Export output format',
    enum: ['csv', 'json'],
    default: 'csv',
  })
  @IsOptional()
  @IsIn(['csv', 'json'])
  format?: 'csv' | 'json' = 'csv';
}
