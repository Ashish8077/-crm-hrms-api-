import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  EmploymentStatus,
  EmploymentType,
  Gender,
} from '../constants/employee.constant';
import { OnboardingStatus } from '../constants/onboarding.constant';

export class OwnEmployeeRelatedEntityDto {
  @ApiProperty({ example: '60d5ec49f1b2c82d8c8e4567' })
  id!: string;

  @ApiProperty({ example: 'Engineering' })
  name!: string;
}

export class OwnEmployeeEmergencyContactDto {
  @ApiPropertyOptional({ example: 'Jane Doe' })
  name?: string;

  @ApiPropertyOptional({ example: 'Spouse' })
  relationship?: string;

  @ApiPropertyOptional({ example: '+91 9876543211' })
  phoneNumber?: string;
}

export class OwnEmployeeProfileResponseDto {
  @ApiProperty({ example: '60d5ec49f1b2c82d8c8e4111' })
  id!: string;

  @ApiProperty({ example: 'EMP-001' })
  employeeCode!: string;

  @ApiProperty({ example: 'John' })
  firstName!: string;

  @ApiProperty({ example: 'Doe' })
  lastName!: string;

  @ApiProperty({ example: 'john.doe@company.com' })
  workEmail!: string;

  @ApiPropertyOptional({ example: '+91 9876543210', nullable: true })
  phoneNumber?: string | null;

  @ApiPropertyOptional({ example: '1990-01-01', nullable: true })
  dateOfBirth?: Date | null;

  @ApiPropertyOptional({ enum: Gender, example: Gender.MALE, nullable: true })
  gender?: Gender | null;

  @ApiPropertyOptional({ example: '123 Main St', nullable: true })
  address?: string | null;

  @ApiProperty({ example: '2024-01-15' })
  dateOfJoining!: Date;

  @ApiPropertyOptional({ type: OwnEmployeeRelatedEntityDto, nullable: true })
  department!: OwnEmployeeRelatedEntityDto | null;

  @ApiPropertyOptional({ example: 'Engineering', nullable: true })
  departmentName!: string | null;

  @ApiPropertyOptional({ type: OwnEmployeeRelatedEntityDto, nullable: true })
  designation!: OwnEmployeeRelatedEntityDto | null;

  @ApiPropertyOptional({ example: 'Senior Software Engineer', nullable: true })
  designationName!: string | null;

  @ApiPropertyOptional({ type: OwnEmployeeRelatedEntityDto, nullable: true })
  branch!: OwnEmployeeRelatedEntityDto | null;

  @ApiPropertyOptional({ example: 'Headquarters', nullable: true })
  branchName!: string | null;

  @ApiPropertyOptional({ type: OwnEmployeeRelatedEntityDto, nullable: true })
  reportingManager!: OwnEmployeeRelatedEntityDto | null;

  @ApiPropertyOptional({ example: 'Alice Smith', nullable: true })
  reportingManagerName!: string | null;

  @ApiProperty({ enum: EmploymentType, example: EmploymentType.FULL_TIME })
  employmentType!: EmploymentType;

  @ApiProperty({ enum: EmploymentStatus, example: EmploymentStatus.ACTIVE })
  employmentStatus!: EmploymentStatus;

  @ApiPropertyOptional({ example: false, default: false })
  isRemoteAllowed?: boolean;

  @ApiProperty({
    example: false,
    description:
      'Whether the employee currently manages at least one active, non-deleted direct report',
  })
  hasDirectReports!: boolean;

  @ApiPropertyOptional({
    enum: OnboardingStatus,
    example: OnboardingStatus.COMPLETED,
    nullable: true,
  })
  onboardingStatus?: OnboardingStatus | null;

  @ApiPropertyOptional({ type: OwnEmployeeEmergencyContactDto, nullable: true })
  emergencyContact?: OwnEmployeeEmergencyContactDto | null;
}
