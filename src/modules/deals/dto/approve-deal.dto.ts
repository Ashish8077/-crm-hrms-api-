import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { ForecastCategory } from '../constants/deal.constant';

export enum DealApprovalDecision {
  APPROVE = 'APPROVE',
  REJECT = 'REJECT',
}

export class ApproveDealDto {
  @ApiProperty({
    enum: DealApprovalDecision,
    example: DealApprovalDecision.APPROVE,
  })
  @IsEnum(DealApprovalDecision)
  @IsNotEmpty()
  decision!: DealApprovalDecision;

  @ApiPropertyOptional({
    example: 'Approved commercial terms and commit forecast',
  })
  @IsString()
  @IsOptional()
  @MaxLength(1000)
  note?: string;

  @ApiPropertyOptional({ enum: ForecastCategory })
  @IsEnum(ForecastCategory)
  @IsOptional()
  forecastCategoryOverride?: ForecastCategory;
}
