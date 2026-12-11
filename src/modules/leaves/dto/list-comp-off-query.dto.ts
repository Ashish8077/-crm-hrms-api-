import { IsEnum, IsIn, IsMongoId, IsOptional } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationQueryDto } from '../../../common/pagination/dto/pagination-query.dto';
import { CompOffStatus } from '../constants/leaves.constant';

export const COMP_OFF_LIST_SCOPES = ['team', 'org'] as const;
export type CompOffListScope = (typeof COMP_OFF_LIST_SCOPES)[number];

export class ListCompOffQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Filter by specific employee ID (Manager/HR)',
    example: '60d5ecb8b5c9c32b8c8d4e11',
  })
  @IsOptional()
  @IsMongoId()
  employeeId?: string;

  @ApiPropertyOptional({
    description: 'Filter by comp-off claim status',
    enum: CompOffStatus,
  })
  @IsOptional()
  @IsEnum(CompOffStatus)
  status?: CompOffStatus;

  @ApiPropertyOptional({
    description:
      'Explicit scope: "team" enforces direct-report-only filtering (excluding self); "org" requests organization-wide HR records.',
    enum: COMP_OFF_LIST_SCOPES,
  })
  @IsOptional()
  @IsIn(COMP_OFF_LIST_SCOPES)
  scope?: CompOffListScope;
}
