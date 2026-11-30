import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OnboardingStatus } from '../constants/onboarding.constant';
import { Gender } from '../constants/employee.constant';
import { EmployeeDocumentCategory } from '../constants/employee-document.constant';

export class OnboardingChecklistResponseDto {
  @ApiProperty({ example: true })
  accountActivated!: boolean;

  @ApiProperty({ example: false })
  profileCompleted!: boolean;

  @ApiProperty({ example: false })
  bankDetailsSubmitted!: boolean;

  @ApiProperty({ example: false })
  documentsSubmitted!: boolean;

  @ApiPropertyOptional({ example: null, nullable: true })
  verifiedAt?: Date | null;

  @ApiPropertyOptional({ example: null, nullable: true })
  verifiedBy?: string | null;

  @ApiPropertyOptional({ example: null, nullable: true })
  remarks?: string | null;

  @ApiPropertyOptional({ example: null, nullable: true })
  rejectedAt?: Date | null;

  @ApiPropertyOptional({ example: null, nullable: true })
  rejectedBy?: string | null;

  @ApiPropertyOptional({ example: null, nullable: true })
  rejectionReason?: string | null;

  @ApiPropertyOptional({ example: null, nullable: true })
  resubmittedAt?: Date | null;
}

export class EmergencyContactResponseDto {
  @ApiPropertyOptional({ example: 'Jane Doe' })
  name?: string;

  @ApiPropertyOptional({ example: 'Spouse' })
  relationship?: string;

  @ApiPropertyOptional({ example: '+91 9876543211' })
  phoneNumber?: string;
}

export class OnboardingProfileResponseDto {
  @ApiPropertyOptional({ example: '1995-05-15' })
  dateOfBirth?: Date;

  @ApiPropertyOptional({ enum: Gender, example: Gender.MALE })
  gender?: Gender;

  @ApiPropertyOptional({ example: '+91 9876543210' })
  phoneNumber?: string;

  @ApiPropertyOptional({
    example: '123 Main Street, Sector 4, Bangalore 560001',
  })
  address?: string;

  @ApiProperty({ example: '2026-01-15' })
  dateOfJoining!: Date;

  @ApiProperty({ example: '60d5ecb8b392d7001f3e9a5b' })
  departmentId!: string;

  @ApiProperty({ example: '60d5ecb8b392d7001f3e9a5c' })
  designationId!: string;

  @ApiProperty({ example: '60d5ecb8b392d7001f3e9a5d' })
  branchId!: string;

  @ApiPropertyOptional({ type: EmergencyContactResponseDto, nullable: true })
  emergencyContact?: EmergencyContactResponseDto | null;

  @ApiPropertyOptional({ type: [String], example: ['TypeScript', 'NestJS'] })
  skills?: string[];

  @ApiPropertyOptional({
    type: [String],
    example: ['AWS Certified Solutions Architect'],
  })
  certifications?: string[];
}

export class MaskedBankDetailsResponseDto {
  @ApiPropertyOptional({ example: 'John Doe' })
  accountHolderName?: string;

  @ApiPropertyOptional({ example: 'HDFC Bank' })
  bankName?: string;

  @ApiPropertyOptional({ example: 'HDFC0001234' })
  ifscCode?: string;

  @ApiPropertyOptional({ example: 'Koramangala Branch' })
  branchName?: string;

  @ApiPropertyOptional({
    description: 'Masked account number displaying only last 4 digits',
    example: '********1234',
  })
  accountNumber?: string;
}

export class OnboardingDocumentMetadataResponseDto {
  @ApiProperty({ example: '60d5ecb8b392d7001f3e9a5e' })
  id!: string;

  @ApiProperty({
    enum: EmployeeDocumentCategory,
    example: EmployeeDocumentCategory.ID_PROOF,
  })
  category!: EmployeeDocumentCategory;

  @ApiProperty({ example: 'passport_scan.pdf' })
  originalFileName!: string;

  @ApiProperty({ example: 'application/pdf' })
  mimeType!: string;

  @ApiProperty({ example: 1048576 })
  fileSize!: number;

  @ApiProperty({ example: '2026-11-29T10:00:00.000Z' })
  createdAt!: Date;
}

export class OnboardingDetailsResponseDto {
  @ApiProperty({ example: '60d5ecb8b392d7001f3e9a5a' })
  employeeId!: string;

  @ApiProperty({ example: 'EMP-0001' })
  employeeCode!: string;

  @ApiProperty({ example: 'John' })
  firstName!: string;

  @ApiProperty({ example: 'Doe' })
  lastName!: string;

  @ApiProperty({ example: 'john.doe@company.com' })
  workEmail!: string;

  @ApiProperty({
    enum: OnboardingStatus,
    example: OnboardingStatus.IN_PROGRESS,
  })
  onboardingStatus!: OnboardingStatus;

  @ApiProperty({ type: OnboardingChecklistResponseDto })
  onboardingChecklist!: OnboardingChecklistResponseDto;

  @ApiProperty({
    description: 'List of remaining onboarding sections to be submitted',
    example: ['profile', 'bank_details', 'documents'],
  })
  incompleteSections!: string[];

  @ApiProperty({ type: OnboardingProfileResponseDto })
  profile!: OnboardingProfileResponseDto;

  @ApiPropertyOptional({
    type: MaskedBankDetailsResponseDto,
    nullable: true,
  })
  bankDetails!: MaskedBankDetailsResponseDto | null;

  @ApiProperty({
    type: [OnboardingDocumentMetadataResponseDto],
  })
  documents!: OnboardingDocumentMetadataResponseDto[];
}
