import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  IsDateString,
  ValidateNested,
} from 'class-validator';
import { Type, Transform } from 'class-transformer';
import { Gender } from '../constants/employee.constant';
import { TrimString } from '../../../common/decorators/trim-string.decorator';

export class EmergencyContactDto {
  @ApiProperty({ description: 'Contact person full name', example: 'Jane Doe' })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  name!: string;

  @ApiProperty({ description: 'Relationship with employee', example: 'Spouse' })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  relationship!: string;

  @ApiProperty({
    description: 'Emergency contact phone number',
    example: '+91 9876543211',
  })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  @Matches(/^\+?[0-9\s-]{7,20}$/, {
    message:
      'Emergency contact phone number must contain between 7 and 20 digits',
  })
  phoneNumber!: string;
}

export class CompleteEmployeeProfileDto {
  @ApiProperty({
    description: 'Date of birth of the employee (YYYY-MM-DD)',
    example: '1995-05-15',
  })
  @IsNotEmpty()
  @IsDateString()
  dateOfBirth!: string;

  @ApiProperty({
    description: 'Gender of the employee',
    enum: Gender,
    example: Gender.MALE,
  })
  @IsNotEmpty()
  @IsEnum(Gender)
  gender!: Gender;

  @ApiProperty({
    description: 'Primary contact phone number',
    example: '+91 9876543210',
    maxLength: 20,
  })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  @MaxLength(20)
  @Matches(/^\+?[0-9\s-]{7,20}$/, {
    message: 'Phone number must contain between 7 and 20 digits',
  })
  phoneNumber!: string;

  @ApiProperty({
    description: 'Residential address',
    example: '123 Main Street, Sector 4, Bangalore, Karnataka 560001',
    maxLength: 500,
  })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  @MaxLength(500)
  address!: string;

  @ApiPropertyOptional({
    type: EmergencyContactDto,
    description: 'Emergency contact details',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => EmergencyContactDto)
  emergencyContact?: EmergencyContactDto;

  @ApiPropertyOptional({
    type: [String],
    description: 'Skills',
    example: ['TypeScript', 'NestJS'],
  })
  @IsOptional()
  @IsString({ each: true })
  @Transform(({ value }) =>
    Array.isArray(value)
      ? Array.from(
          new Set(
            value
              .filter((v: unknown): v is string => typeof v === 'string')
              .map((s: string) => s.trim())
              .filter(Boolean),
          ),
        )
      : (value as unknown),
  )
  skills?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'Certifications',
    example: ['AWS Certified Solutions Architect'],
  })
  @IsOptional()
  @IsString({ each: true })
  @Transform(({ value }) =>
    Array.isArray(value)
      ? Array.from(
          new Set(
            value
              .filter((v: unknown): v is string => typeof v === 'string')
              .map((c: string) => c.trim())
              .filter(Boolean),
          ),
        )
      : (value as unknown),
  )
  certifications?: string[];
}
