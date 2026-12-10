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
 * Employment statuses allowed to access read-only ESS identity, documents,
 * salary assignment, and dashboard metadata when the caller holds HRMS access.
 * Rejects unsupported/inactive states such as 'inactive' or 'suspended'.
 */
export const EssSelfServiceAllowedStatuses = [
  ...ActiveEmploymentStatuses,
  EmploymentStatus.RESIGNED,
  EmploymentStatus.TERMINATED,
  EmploymentStatus.PENDING_APPROVAL,
];
