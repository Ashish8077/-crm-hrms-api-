import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/dto/pagination-query.dto';
import { DiscountApprovalRequestStatus } from '../schemas/discount-approval.schema';

export class CreateDiscountApprovalDto {
  @ApiProperty({ example: '6ae049328c03f23ab96ce05c' })
  @IsMongoId()
  @IsNotEmpty()
  productId!: string;

  @ApiProperty({ example: 10, minimum: 1 })
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  quantity!: number;

  @ApiProperty({ example: 18, minimum: 0.01, maximum: 100 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.01)
  @Max(100)
  requestedDiscountPercent!: number;

  @ApiProperty({
    example: 'Strategic annual multi-seat commitment from enterprise account',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  requestReason!: string;

  @ApiPropertyOptional({ example: '6ae049328c03f23ab96ce05d' })
  @IsMongoId()
  @IsOptional()
  dealId?: string;

  @ApiPropertyOptional({ example: '6ae049328c03f23ab96ce05e' })
  @IsMongoId()
  @IsOptional()
  quotationId?: string;

  @ApiPropertyOptional({ example: '6ae049328c03f23ab96ce05f' })
  @IsMongoId()
  @IsOptional()
  companyId?: string;

  @ApiPropertyOptional({ example: '6ae049328c03f23ab96ce060' })
  @IsMongoId()
  @IsOptional()
  assignedApproverId?: string;

  @ApiPropertyOptional({ example: 7, minimum: 1, maximum: 90, default: 7 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  @IsOptional()
  expiryDays?: number;
}

export enum ReviewDiscountAction {
  APPROVE = 'APPROVE',
  REJECT = 'REJECT',
}

export class ReviewDiscountApprovalDto {
  @ApiProperty({
    enum: ReviewDiscountAction,
    example: ReviewDiscountAction.APPROVE,
  })
  @IsEnum(ReviewDiscountAction)
  action!: ReviewDiscountAction;

  @ApiPropertyOptional({ example: 'Approved for Q4 enterprise closure target' })
  @IsString()
  @MaxLength(1000)
  @IsOptional()
  comment?: string;
}

export class EscalateDiscountApprovalDto {
  @ApiPropertyOptional({ example: '6ae049328c03f23ab96ce061' })
  @IsMongoId()
  @IsOptional()
  escalateToUserId?: string;

  @ApiProperty({
    example:
      'Discount exceeds team manager authority, escalating to Sales Head',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class ListDiscountApprovalsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: DiscountApprovalRequestStatus })
  @IsEnum(DiscountApprovalRequestStatus)
  @IsOptional()
  status?: DiscountApprovalRequestStatus;

  @ApiPropertyOptional()
  @IsMongoId()
  @IsOptional()
  productId?: string;

  @ApiPropertyOptional()
  @IsMongoId()
  @IsOptional()
  dealId?: string;

  @ApiPropertyOptional()
  @IsMongoId()
  @IsOptional()
  quotationId?: string;
}
