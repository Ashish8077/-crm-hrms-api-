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
 */
export const MANDATORY_ONBOARDING_DOCUMENT_CATEGORIES: ReadonlyArray<EmployeeDocumentCategory> =
  [EmployeeDocumentCategory.ID_PROOF, EmployeeDocumentCategory.RESUME];
