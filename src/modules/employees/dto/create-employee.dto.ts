import {
  IsBoolean,
  IsDate,
  IsEmail,
  IsEnum,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TrimString } from '../../../common/decorators/trim-string.decorator';
import { EmploymentType } from '../constants/employee.constant';

export class CreateEmployeeDto {
  @ApiProperty({ description: 'First Name', example: 'John' })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  firstName!: string;

  @ApiProperty({ description: 'Last Name', example: 'Doe' })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  lastName!: string;

  @ApiProperty({
    description: 'Work email address',
    example: 'john.doe@company.com',
  })
  @IsNotEmpty()
  @IsEmail()
  @TrimString()
  workEmail!: string;

  @ApiProperty({ description: 'Date of joining' })
  @IsNotEmpty()
  @Type(() => Date)
  @IsDate()
  dateOfJoining!: Date;

  @ApiProperty({ description: 'Department ID' })
  @IsNotEmpty()
  @IsMongoId()
  departmentId!: string;

  @ApiProperty({ description: 'Designation ID' })
  @IsNotEmpty()
  @IsMongoId()
  designationId!: string;

  @ApiProperty({ description: 'Branch ID' })
  @IsNotEmpty()
  @IsMongoId()
  branchId!: string;

  @ApiPropertyOptional({ description: 'Team ID' })
  @IsOptional()
  @IsMongoId()
  teamId?: string;

  @ApiPropertyOptional({ description: 'Reporting Manager (Employee ID)' })
  @IsOptional()
  @IsMongoId()
  reportingManagerId?: string;

  @ApiProperty({ enum: EmploymentType, description: 'Employment Type' })
  @IsNotEmpty()
  @IsEnum(EmploymentType)
  employmentType!: EmploymentType;

  @ApiPropertyOptional({
    description:
      'Whether the employee is authorized to punch in remotely (WORK_FROM_HOME / ON_DUTY)',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  isRemoteAllowed?: boolean;
}
