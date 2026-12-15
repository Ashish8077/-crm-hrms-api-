import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
} from 'class-validator';
import type { SalesDashboardPeriodPreset } from './sales-dashboard-query.dto';

export class ProductsDashboardQueryDto {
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

  @ApiPropertyOptional({ description: 'Filter by product category ID' })
  @IsMongoId()
  @IsOptional()
  categoryId?: string;

  @ApiPropertyOptional({ description: 'Filter by specific product ID' })
  @IsMongoId()
  @IsOptional()
  productId?: string;

  @ApiPropertyOptional({
    description:
      'Optional owner userId filter within caller authorized DataScope',
  })
  @IsMongoId()
  @IsOptional()
  ownerId?: string;

  @ApiPropertyOptional({
    enum: ['SELF', 'SUBTREE'],
    default: 'SUBTREE',
    description:
      'When ownerId is provided, SUBTREE includes authorized reporting subordinates and SELF scopes strictly to ownerId',
  })
  @IsIn(['SELF', 'SUBTREE'])
  @IsOptional()
  scopeMode?: 'SELF' | 'SUBTREE';

  @ApiPropertyOptional({ description: 'ISO currency filter (optional)' })
  @IsString()
  @IsOptional()
  currency?: string;
}
