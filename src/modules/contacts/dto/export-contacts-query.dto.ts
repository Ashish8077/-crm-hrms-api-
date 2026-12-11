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
import { ContactStatus } from '../constants/contact-status.constant';
import { DecisionRole } from '../constants/decision-role.constant';
import { CONTACT_SORTABLE_FIELDS } from './list-contacts-query.dto';

export class ExportContactsQueryDto {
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
    description: 'Filter contacts without a linked company',
  })
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' || value === true ? true : undefined,
  )
  @IsBoolean()
  @IsOptional()
  unlinkedOnly?: boolean;

  @ApiPropertyOptional({ description: 'Filter unassigned contacts only' })
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' || value === true ? true : undefined,
  )
  @IsBoolean()
  @IsOptional()
  unassignedOnly?: boolean;

  @ApiPropertyOptional({ description: 'Filter primary contacts only' })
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
