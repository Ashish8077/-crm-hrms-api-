import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty } from 'class-validator';
import { EmployeeDocumentCategory } from '../constants/employee-document.constant';

export const MANDATORY_ONBOARDING_DOCUMENT_TYPE_VALUES = [
  EmployeeDocumentCategory.ID_PROOF,
  EmployeeDocumentCategory.RESUME,
] as const;

export type MandatoryOnboardingDocumentType =
  (typeof MANDATORY_ONBOARDING_DOCUMENT_TYPE_VALUES)[number];

export class UploadOnboardingDocumentDto {
  @ApiProperty({
    description: 'Mandatory document category: ID_PROOF or RESUME',
    enum: MANDATORY_ONBOARDING_DOCUMENT_TYPE_VALUES,
    example: EmployeeDocumentCategory.ID_PROOF,
  })
  @IsNotEmpty()
  @IsEnum(MANDATORY_ONBOARDING_DOCUMENT_TYPE_VALUES, {
    message: 'Category must be either ID_PROOF or RESUME for onboarding',
  })
  category!: MandatoryOnboardingDocumentType;
}
