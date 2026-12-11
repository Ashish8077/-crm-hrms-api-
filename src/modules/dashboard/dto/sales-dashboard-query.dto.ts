import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
} from 'class-validator';

export type SalesDashboardPeriodPreset =
  'today' | 'week' | 'month' | 'quarter' | 'year' | 'custom';

export class SalesDashboardQueryDto {
  @ApiPropertyOptional({
    enum: ['today', 'week', 'month', 'quarter', 'year', 'custom'],
    default: 'month',
  })
  @IsIn(['today', 'week', 'month', 'quarter', 'year', 'custom'])
  @IsOptional()
  period?: SalesDashboardPeriodPreset;

  @ApiPropertyOptional({ description: 'Filter start date (ISO 8601)' })
  @IsDateString()
  @IsOptional()
  startDate?: string;

  @ApiPropertyOptional({ description: 'Filter end date (ISO 8601)' })
  @IsDateString()
  @IsOptional()
  endDate?: string;

  @ApiPropertyOptional({ description: 'ISO currency filter (optional)' })
  @IsString()
  @IsOptional()
  currency?: string;

  @ApiPropertyOptional({
    description:
      'Optional owner userId filter within the caller authorized DataScope',
  })
  @IsMongoId()
  @IsOptional()
  ownerId?: string;
}
