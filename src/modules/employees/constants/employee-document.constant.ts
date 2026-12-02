export enum EmployeeDocumentCategory {
  ID_PROOF = 'ID_PROOF',
  RESUME = 'RESUME',
  ADDRESS_PROOF = 'ADDRESS_PROOF',
  EDUCATION_CERTIFICATE = 'EDUCATION_CERTIFICATE',
  EXPERIENCE_LETTER = 'EXPERIENCE_LETTER',
  OFFER_LETTER = 'OFFER_LETTER',
  CERTIFICATE = 'CERTIFICATE',
  CONTRACT = 'CONTRACT',
  SALARY_SLIP = 'SALARY_SLIP',
  TAX_DOCUMENT = 'TAX_DOCUMENT',
  OTHER = 'OTHER',
}

/**
 * Explicit allowlist of document categories visible to employees in Employee Self-Service (ESS).
 * Internal notes, HR-only investigations, miscellaneous documents (OTHER), and payslips (SALARY_SLIP,
 * which are governed by the dedicated payslips module) are strictly excluded from ESS visibility.
 */
export const ESS_VISIBLE_DOCUMENT_CATEGORIES: ReadonlyArray<EmployeeDocumentCategory> =
  [
    EmployeeDocumentCategory.ID_PROOF,
    EmployeeDocumentCategory.RESUME,
    EmployeeDocumentCategory.ADDRESS_PROOF,
    EmployeeDocumentCategory.EDUCATION_CERTIFICATE,
    EmployeeDocumentCategory.EXPERIENCE_LETTER,
    EmployeeDocumentCategory.OFFER_LETTER,
    EmployeeDocumentCategory.CONTRACT,
    EmployeeDocumentCategory.CERTIFICATE,
    EmployeeDocumentCategory.TAX_DOCUMENT,
  ];

export const ALLOWED_EMPLOYEE_DOCUMENT_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
] as const;

export type AllowedEmployeeDocumentMimeType =
  (typeof ALLOWED_EMPLOYEE_DOCUMENT_MIME_TYPES)[number];

export const MAX_DOCUMENT_FILE_SIZE = 10 * 1024 * 1024; // 10MB

export const EMPLOYEE_DOCUMENTS_STORAGE_PREFIX = 'hrms/employees';

/**
 * Builds the standardized S3 folder prefix for new employee document uploads.
 */
export function buildEmployeeDocumentsStorageFolder(
  employeeId: string,
): string {
  return `${EMPLOYEE_DOCUMENTS_STORAGE_PREFIX}/${employeeId}/documents`;
}
