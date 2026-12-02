import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsNotEmpty } from 'class-validator';
import { EmployeeDocumentCategory } from '../constants/employee-document.constant';
import { ONBOARDING_DOCUMENT_CATEGORIES } from '../constants/onboarding.constant';

export const MANDATORY_ONBOARDING_DOCUMENT_TYPE_VALUES = [
  EmployeeDocumentCategory.ID_PROOF,
] as const;

export type MandatoryOnboardingDocumentType =
  (typeof MANDATORY_ONBOARDING_DOCUMENT_TYPE_VALUES)[number];

export class UploadOnboardingDocumentDto {
  @ApiProperty({
    description:
      'Allowed onboarding document category (e.g. ID_PROOF, RESUME, ADDRESS_PROOF, EDUCATION_CERTIFICATE, EXPERIENCE_LETTER)',
    enum: ONBOARDING_DOCUMENT_CATEGORIES,
    example: EmployeeDocumentCategory.ID_PROOF,
  })
  @IsNotEmpty()
  @IsIn([...ONBOARDING_DOCUMENT_CATEGORIES], {
    message: `Category must be one of: ${ONBOARDING_DOCUMENT_CATEGORIES.join(', ')}`,
  })
  category!: EmployeeDocumentCategory;
}
