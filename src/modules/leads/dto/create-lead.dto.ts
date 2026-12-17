import {
  IsArray,
  IsDate,
  IsEmail,
  IsEnum,
  IsInt,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { LeadSource } from '../constants/lead-source.constant';
import { LeadStatus } from '../constants/lead-status.constant';
import { LeadPriority } from '../constants/lead.constant';
import { CompanyIndustry } from '../../companies/constants/company-industry.constant';
import { AddressDto } from '../../companies/dto/create-company.dto';

function NormalizeNullableString() {
  return Transform(({ value }: { value: unknown }) => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    }
    return value;
  });
}

function EmptyToUndefined() {
  return Transform(({ value }: { value: unknown }) => {
    if (value === null || value === undefined) return undefined;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    return value;
  });
}

function NormalizeOptionalNumber() {
  return Transform(({ value }: { value: unknown }) => {
    if (value === '' || value === null || value === undefined) return null;
    return typeof value === 'string' ? Number(value) : value;
  });
}

function NormalizeOptionalScore() {
  return Transform(({ value }: { value: unknown }) => {
    if (value === '' || value === null || value === undefined) return undefined;
    return typeof value === 'string' ? Number(value) : value;
  });
}

function NormalizeOptionalDate() {
  return Transform(({ value }: { value: unknown }) => {
    if (value === '' || value === null || value === undefined) return null;
    if (value instanceof Date) return value;
    if (typeof value === 'string' || typeof value === 'number') {
      return new Date(value);
    }
    return value;
  });
}

export class CreateLeadDto {
  @ApiPropertyOptional({ description: 'Lead first name', example: 'John' })
  @IsOptional()
  @NormalizeNullableString()
  @IsString()
  firstName?: string | null;

  @ApiPropertyOptional({ description: 'Lead last name', example: 'Doe' })
  @IsOptional()
  @NormalizeNullableString()
  @IsString()
  lastName?: string | null;

  @ApiPropertyOptional({
    description: 'Lead email address',
    example: 'john.doe@example.com',
  })
  @IsOptional()
  @NormalizeNullableString()
  @IsEmail()
  email?: string | null;

  @ApiPropertyOptional({
    description: 'Lead phone number',
    example: '+1234567890',
  })
  @IsOptional()
  @NormalizeNullableString()
  @IsString()
  phone?: string | null;

  @ApiPropertyOptional({ description: 'Company name', example: 'Acme Corp' })
  @IsOptional()
  @NormalizeNullableString()
  @IsString()
  companyName?: string | null;

  @ApiPropertyOptional({
    description: 'Job title / Designation',
    example: 'CTO',
  })
  @IsOptional()
  @NormalizeNullableString()
  @IsString()
  jobTitle?: string | null;

  @ApiPropertyOptional({
    description: 'Industry vertical',
    enum: CompanyIndustry,
  })
  @IsOptional()
  @NormalizeNullableString()
  @IsEnum(CompanyIndustry)
  industry?: CompanyIndustry | null;

  @ApiPropertyOptional({
    description: 'Alternate phone number',
    example: '+919876501234',
  })
  @IsOptional()
  @NormalizeNullableString()
  @IsString()
  alternatePhone?: string | null;

  @ApiPropertyOptional({
    description: 'Lead website URL',
    example: 'https://example.com',
  })
  @IsOptional()
  @NormalizeNullableString()
  @IsString()
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'websiteUrl must be a valid http(s) URL' },
  )
  @MaxLength(2048)
  websiteUrl?: string | null;

  @ApiPropertyOptional({
    description: 'Lead LinkedIn profile or company URL',
    example: 'https://www.linkedin.com/in/rahul-sharma',
  })
  @IsOptional()
  @NormalizeNullableString()
  @IsString()
  @IsUrl(
    { protocols: ['http', 'https'], require_protocol: true },
    { message: 'linkedinUrl must be a valid http(s) URL' },
  )
  @MaxLength(2048)
  linkedinUrl?: string | null;

  @ApiPropertyOptional({
    description: 'Lead acquisition source',
    enum: LeadSource,
    default: LeadSource.OTHER,
  })
  @IsOptional()
  @EmptyToUndefined()
  @IsEnum(LeadSource)
  source?: LeadSource;

  @ApiPropertyOptional({
    description: 'Current lead status',
    enum: LeadStatus,
    default: LeadStatus.NEW,
  })
  @IsOptional()
  @EmptyToUndefined()
  @IsEnum(LeadStatus)
  status?: LeadStatus;

  @ApiPropertyOptional({
    description: 'Lead priority',
    enum: LeadPriority,
    default: LeadPriority.MEDIUM,
  })
  @IsOptional()
  @EmptyToUndefined()
  @IsEnum(LeadPriority)
  priority?: LeadPriority;

  @ApiPropertyOptional({
    description: 'Estimated deal/lead value',
    minimum: 0,
    example: 50000,
  })
  @IsOptional()
  @NormalizeOptionalNumber()
  @IsNumber()
  @Min(0)
  estimatedValue?: number | null;

  @ApiPropertyOptional({
    description: 'Address details',
    type: AddressDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AddressDto)
  address?: AddressDto;

  @ApiPropertyOptional({
    description: 'Next follow-up scheduled date',
    example: '2026-12-01T10:00:00.000Z',
  })
  @IsOptional()
  @NormalizeOptionalDate()
  @IsDate()
  nextFollowUpDate?: Date | null;

  @ApiPropertyOptional({
    description: 'Lead description or initial requirement notes',
    example: 'Interested in enterprise HR + CRM suite for 150 seats.',
  })
  @IsOptional()
  @NormalizeNullableString()
  @IsString()
  description?: string | null;

  @ApiPropertyOptional({
    description: 'Lead score (0 to 100)',
    minimum: 0,
    maximum: 100,
    default: 0,
  })
  @IsOptional()
  @NormalizeOptionalScore()
  @IsInt()
  @Min(0)
  @Max(100)
  score?: number;

  @ApiPropertyOptional({
    description: 'Tags for categorization',
    example: ['enterprise', 'high-priority'],
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @ApiPropertyOptional({
    description: 'Assigned User ID (Lead Owner)',
    example: '507f1f77bcf86cd799439011',
  })
  @IsOptional()
  @EmptyToUndefined()
  @IsMongoId()
  ownerId?: string;
}
