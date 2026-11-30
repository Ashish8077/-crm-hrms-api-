import { EmployeeDocumentCategory } from './employee-document.constant';

export enum OnboardingStatus {
  PENDING_INVITE = 'pending_invite',
  INVITED = 'invited',
  IN_PROGRESS = 'in_progress',
  COMPLETED = 'completed',
}

export enum InvitationTokenStatus {
  PENDING = 'pending',
  ACCEPTED = 'accepted',
  REVOKED = 'revoked',
  EXPIRED = 'expired',
}

export const INVITATION_TOKEN_EXPIRY_DAYS = 7;

/**
 * Mandatory document categories required for an employee's onboarding
 * document submission milestone to be considered complete.
 * For the MVP, only ID_PROOF is mandatory; all other categories are optional.
 */
export const MANDATORY_ONBOARDING_DOCUMENT_CATEGORIES: ReadonlyArray<EmployeeDocumentCategory> =
  [EmployeeDocumentCategory.ID_PROOF];

/**
 * Eligible document categories permitted within the employee onboarding self-service workflow.
 * Any document outside this whitelist (e.g. OFFER_LETTER, CONTRACT, SALARY_SLIP) is treated
 * as an administrative HR-only document and cannot be accessed via employee self-service APIs.
 */
export const ONBOARDING_DOCUMENT_CATEGORIES: ReadonlyArray<EmployeeDocumentCategory> =
  [
    EmployeeDocumentCategory.ID_PROOF,
    EmployeeDocumentCategory.RESUME,
    EmployeeDocumentCategory.ADDRESS_PROOF,
    EmployeeDocumentCategory.EDUCATION_CERTIFICATE,
    EmployeeDocumentCategory.EXPERIENCE_LETTER,
  ];
