import {
  IsDate,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EmploymentStatus } from '../constants/employee.constant';
import { TrimString } from '../../../common/decorators/trim-string.decorator';

export class UpdateEmploymentStatusDto {
  @ApiProperty({
    description: 'Employment status of the employee',
    enum: EmploymentStatus,
  })
  @IsNotEmpty()
  @IsEnum(EmploymentStatus)
  employmentStatus!: EmploymentStatus;

  @ApiPropertyOptional({
    description: 'Optional reason for the status change',
  })
  @IsOptional()
  @IsString()
  @TrimString()
  reason?: string;

  @ApiPropertyOptional({
    description:
      'Last working date of the employee (mandatory for RESIGNED, or when preceding termination)',
    example: '2026-12-31T00:00:00.000Z',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  lastWorkingDate?: Date;

  @ApiPropertyOptional({
    description: 'Termination date of the employee (mandatory for TERMINATED)',
    example: '2026-12-31T00:00:00.000Z',
  })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  terminationDate?: Date;
}
