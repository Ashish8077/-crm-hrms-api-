import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EmploymentStatus } from '../constants/employee.constant';

export class EmployeeSummaryDto {
  @ApiProperty({ description: 'Employee ID (alias for employeeId)' })
  id: string;

  @ApiProperty({ description: 'Employee ID' })
  employeeId: string;

  @ApiProperty({ description: 'Employee code' })
  employeeCode: string;

  @ApiProperty({ description: 'Employee first name' })
  firstName: string;

  @ApiProperty({ description: 'Employee last name' })
  lastName: string;
}

export class UserLinkedEmployeeSummaryDto extends EmployeeSummaryDto {
  @ApiProperty({ description: 'Linked user ID' })
  userId: string;

  @ApiPropertyOptional({ description: 'Department ID' })
  departmentId?: string;

  @ApiPropertyOptional({ description: 'Designation ID' })
  designationId?: string;

  @ApiProperty({
    description: 'Current employment status',
    enum: EmploymentStatus,
  })
  employmentStatus: EmploymentStatus;

  @ApiPropertyOptional({
    description: 'Assigned shift ID (returned for attendance lookups)',
  })
  shiftId?: string | null;
}

export class EmployeeLookupItemDto {
  @ApiProperty({ description: 'Employee ID (alias for employeeId)' })
  id: string;

  @ApiProperty({ description: 'Employee ID' })
  employeeId: string;

  @ApiProperty({ description: 'Employee code' })
  employeeCode: string;

  @ApiProperty({ description: 'Employee first name' })
  firstName: string;

  @ApiProperty({ description: 'Employee last name' })
  lastName: string;

  @ApiPropertyOptional({
    description:
      'Employee work email (omitted for unrelated module lookups unless permitted)',
  })
  workEmail?: string;

  @ApiProperty({
    description: 'Current employment status',
    enum: EmploymentStatus,
  })
  employmentStatus: EmploymentStatus;

  @ApiPropertyOptional({
    description: 'Assigned shift ID (returned for attendance lookups)',
  })
  shiftId?: string | null;
}
