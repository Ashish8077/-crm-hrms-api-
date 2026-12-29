export enum EmploymentType {
  FULL_TIME = 'full_time',
  PART_TIME = 'part_time',
  CONTRACT = 'contract',
  INTERN = 'intern',
}

export enum EmploymentStatus {
  PENDING_APPROVAL = 'pending_approval',
  ACTIVE = 'active',
  PROBATION = 'probation',
  NOTICE_PERIOD = 'notice_period',
  TERMINATED = 'terminated',
  RESIGNED = 'resigned',
}

export enum Gender {
  MALE = 'male',
  FEMALE = 'female',
  OTHER = 'other',
}

export const ActiveEmploymentStatuses = [
  EmploymentStatus.ACTIVE,
  EmploymentStatus.PROBATION,
  EmploymentStatus.NOTICE_PERIOD,
];

/**
 * Centralized operational eligibility predicate for HRMS workflows.
 * Operational team rosters and new manager approvals require ACTIVE, PROBATION,
 * or NOTICE_PERIOD employment statuses.
 */
export function isActiveEmploymentStatus(
  status?: EmploymentStatus | string | null,
): boolean {
  return Boolean(
    status && ActiveEmploymentStatuses.includes(status as EmploymentStatus),
  );
}

/**
 * Employment statuses allowed to access read-only ESS identity, documents,
 * salary assignment, and dashboard metadata when the caller holds HRMS access.
 * Rejects unsupported/inactive states such as 'inactive' or 'suspended'.
 */
export const EMPLOYEE_CODE_MAX_LENGTH = 30;
export const EMPLOYEE_CODE_REGEX = /^[A-Z0-9](?:[A-Z0-9/_.-]{0,28}[A-Z0-9])?$/;
export const EMPLOYEE_CODE_VALIDATION_MESSAGE =
  'Employee code must be 1 to 30 characters, start and end with a letter or number, and only contain letters, numbers, /, -, _, or . without spaces';

export function normalizeEmployeeCode(value: string): string {
  return value.trim().toUpperCase();
}

export const EssSelfServiceAllowedStatuses = [
  ...ActiveEmploymentStatuses,
  EmploymentStatus.RESIGNED,
  EmploymentStatus.TERMINATED,
  EmploymentStatus.PENDING_APPROVAL,
];
