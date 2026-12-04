import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsEnum,
  IsMongoId,
  IsIn,
  IsBoolean,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { PaginationQueryDto } from '../../../common/pagination/dto/pagination-query.dto';
import { ContactStatus } from '../constants/contact-status.constant';
import { DecisionRole } from '../constants/decision-role.constant';

export const CONTACT_SORTABLE_FIELDS = [
  'createdAt',
  'updatedAt',
  'firstName',
  'lastName',
  'email',
  'jobTitle',
  'decisionRole',
  'status',
] as const;

export class ListContactsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Search term across name, email, phone, and jobTitle',
  })
  @IsString()
  @IsOptional()
  search?: string;

  @ApiPropertyOptional({ description: 'Filter by linked company ID' })
  @IsMongoId()
  @IsOptional()
  companyId?: string;

  @ApiPropertyOptional({ description: 'Filter by account manager user ID' })
  @IsMongoId()
  @IsOptional()
  ownerId?: string;

  @ApiPropertyOptional({ enum: ContactStatus })
  @IsEnum(ContactStatus)
  @IsOptional()
  status?: ContactStatus;

  @ApiPropertyOptional({ enum: DecisionRole })
  @IsEnum(DecisionRole)
  @IsOptional()
  decisionRole?: DecisionRole;

  @ApiPropertyOptional({ description: 'Filter by specific tag' })
  @IsString()
  @IsOptional()
  tag?: string;

  @ApiPropertyOptional({
    description: 'Filter contacts that have no linked company',
  })
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' || value === true ? true : undefined,
  )
  @IsBoolean()
  @IsOptional()
  unlinkedOnly?: boolean;

  @ApiPropertyOptional({
    description: 'Filter contacts that currently have no assigned owner',
  })
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' || value === true ? true : undefined,
  )
  @IsBoolean()
  @IsOptional()
  unassignedOnly?: boolean;

  @ApiPropertyOptional({
    description: 'Filter primary contacts only',
  })
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean()
  @IsOptional()
  isPrimaryContact?: boolean;

  @ApiPropertyOptional({
    description: 'Sort field',
    enum: CONTACT_SORTABLE_FIELDS,
    default: 'createdAt',
  })
  @IsIn(CONTACT_SORTABLE_FIELDS)
  @IsOptional()
  sortBy?: (typeof CONTACT_SORTABLE_FIELDS)[number] = 'createdAt';

  @ApiPropertyOptional({
    description: 'Sort direction',
    enum: ['asc', 'desc'],
    default: 'desc',
  })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc' = 'desc';
}
