import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

function transformOptionalString({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  return value;
}

function transformOptionalInt(
  { value }: { value: unknown },
  fallback?: number,
): unknown {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return fallback;
    return Number(trimmed);
  }
  if (typeof value === 'number') return value;
  return Number(value);
}

export class ListHolidaysQueryDto {
  @ApiPropertyOptional({ description: 'Page number', default: 1, minimum: 1 })
  @IsOptional()
  @Transform((params) => transformOptionalInt(params, 1))
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Number of records per page',
    default: 20,
    minimum: 1,
    maximum: 100,
  })
  @IsOptional()
  @Transform((params) => transformOptionalInt(params, 20))
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional({
    description: 'Filter holidays by calendar year',
    example: 2026,
  })
  @IsOptional()
  @Transform((params) => transformOptionalInt(params))
  @IsInt()
  @Min(2000)
  @Max(2100)
  year?: number;

  @ApiPropertyOptional({
    description:
      'Filter by specific branch ID (includes org-wide + branch holidays), or "company"/"null" for organization-wide holidays only.',
    example: '60d5ecb8b5c9c32b8c8d4e11',
  })
  @IsOptional()
  @Transform(transformOptionalString)
  @IsString()
  @Matches(/^(company|null|[a-fA-F0-9]{24})$/, {
    message: 'branchId must be a valid MongoDB ObjectId, "company", or "null"',
  })
  branchId?: string;

  @ApiPropertyOptional({
    description: 'Start date filter (YYYY-MM-DD)',
    example: '2026-01-01',
  })
  @IsOptional()
  @Transform(transformOptionalString)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'startDate must be in YYYY-MM-DD format',
  })
  startDate?: string;

  @ApiPropertyOptional({
    description: 'End date filter (YYYY-MM-DD)',
    example: '2026-12-31',
  })
  @IsOptional()
  @Transform(transformOptionalString)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'endDate must be in YYYY-MM-DD format',
  })
  endDate?: string;

  @ApiPropertyOptional({
    description: 'Filter by active status',
    example: true,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (typeof value === 'string') {
      const trimmed = value.trim().toLowerCase();
      if (trimmed === '') return undefined;
      if (trimmed === 'true') return true;
      if (trimmed === 'false') return false;
    }
    return value;
  })
  @IsBoolean()
  isActive?: boolean;
}
