import {
  IsArray,
  IsDate,
  IsEmail,
  IsEnum,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { TrimString } from '../../../common/decorators/trim-string.decorator';
import { LeadSource } from '../constants/lead-source.constant';
import { LeadStatus } from '../constants/lead-status.constant';
import { LeadPriority } from '../constants/lead.constant';
import { CompanyIndustry } from '../../companies/constants/company-industry.constant';
import { AddressDto } from '../../companies/dto/create-company.dto';

export class CreateLeadDto {
  @ApiProperty({ description: 'Lead first name', example: 'John' })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  firstName!: string;

  @ApiProperty({ description: 'Lead last name', example: 'Doe' })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  lastName!: string;

  @ApiProperty({
    description: 'Lead email address',
    example: 'john.doe@example.com',
  })
  @IsNotEmpty()
  @IsEmail()
  @TrimString()
  email!: string;

  @ApiProperty({ description: 'Lead phone number', example: '+1234567890' })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  phone!: string;

  @ApiPropertyOptional({ description: 'Company name', example: 'Acme Corp' })
  @IsOptional()
  @IsString()
  @TrimString()
  companyName?: string;

  @ApiPropertyOptional({
    description: 'Job title / Designation',
    example: 'CTO',
  })
  @IsOptional()
  @IsString()
  @TrimString()
  jobTitle?: string;

  @ApiPropertyOptional({
    description: 'Industry vertical',
    enum: CompanyIndustry,
  })
  @IsOptional()
  @IsEnum(CompanyIndustry)
  industry?: CompanyIndustry;

  @ApiPropertyOptional({
    description: 'Alternate phone number',
    example: '+919876501234',
  })
  @IsOptional()
  @IsString()
  @TrimString()
  alternatePhone?: string;

  @ApiPropertyOptional({
    description: 'Lead acquisition source',
    enum: LeadSource,
    default: LeadSource.OTHER,
  })
  @IsOptional()
  @IsEnum(LeadSource)
  source?: LeadSource;

  @ApiPropertyOptional({
    description: 'Current lead status',
    enum: LeadStatus,
    default: LeadStatus.NEW,
  })
  @IsOptional()
  @IsEnum(LeadStatus)
  status?: LeadStatus;

  @ApiPropertyOptional({
    description: 'Lead priority',
    enum: LeadPriority,
    default: LeadPriority.MEDIUM,
  })
  @IsOptional()
  @IsEnum(LeadPriority)
  priority?: LeadPriority;

  @ApiPropertyOptional({
    description: 'Estimated deal/lead value',
    minimum: 0,
    example: 50000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  estimatedValue?: number;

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
  @Type(() => Date)
  @IsDate()
  nextFollowUpDate?: Date;

  @ApiPropertyOptional({
    description: 'Lead description or initial requirement notes',
    example: 'Interested in enterprise HR + CRM suite for 150 seats.',
  })
  @IsOptional()
  @IsString()
  @TrimString()
  description?: string;

  @ApiPropertyOptional({
    description: 'Lead score (0 to 100)',
    minimum: 0,
    maximum: 100,
    default: 0,
  })
  @IsOptional()
  @Type(() => Number)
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
  @IsMongoId()
  ownerId?: string;
}
