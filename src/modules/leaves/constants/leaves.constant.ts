export enum LeaveRequestStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
  CANCELLATION_REQUESTED = 'CANCELLATION_REQUESTED',
}

export enum ReconcileCancellationAction {
  APPROVE = 'APPROVE',
  REJECT = 'REJECT',
}

export enum HalfDaySession {
  FIRST_HALF = 'FIRST_HALF',
  SECOND_HALF = 'SECOND_HALF',
}

export enum LeaveTransactionType {
  ALLOCATION = 'ALLOCATION',
  RESERVATION = 'RESERVATION',
  RESERVATION_RELEASE = 'RESERVATION_RELEASE',
  APPROVAL_DEBIT = 'APPROVAL_DEBIT',
  CANCELLATION_CREDIT = 'CANCELLATION_CREDIT',
  MANUAL_CREDIT = 'MANUAL_CREDIT',
  MANUAL_DEBIT = 'MANUAL_DEBIT',
  CARRY_FORWARD = 'CARRY_FORWARD',
  EXPIRY = 'EXPIRY',
  COMP_OFF_CREDIT = 'COMP_OFF_CREDIT',
}

export enum CompOffStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  REDEEMED = 'REDEEMED',
  EXPIRED = 'EXPIRED',
}

export enum HolidayType {
  PUBLIC = 'PUBLIC',
  REGIONAL = 'REGIONAL',
  COMPANY = 'COMPANY',
  OPTIONAL = 'OPTIONAL',
}

export const MANDATORY_HOLIDAY_TYPES: readonly HolidayType[] = [
  HolidayType.PUBLIC,
  HolidayType.REGIONAL,
  HolidayType.COMPANY,
];

/**
 * Returns true for mandatory holiday types (PUBLIC, REGIONAL, COMPANY).
 * OPTIONAL holidays are excluded from automatic off-day behavior because
 * employee-level holiday selection is not supported.
 * Minimal legacy test fixtures that omit `type` default to mandatory (PUBLIC).
 */
export function isMandatoryHolidayType(
  type?: HolidayType | string | null,
): boolean {
  if (type === undefined || type === null) {
    return true;
  }
  return MANDATORY_HOLIDAY_TYPES.includes(type as HolidayType);
}

export const LEAVES_CONSTANTS = {
  DEFAULT_COMP_OFF_VALIDITY_DAYS: 90,
  COMP_OFF_CONFIG_SINGLETON_KEY: 'DEFAULT',
  DEFAULT_COMP_OFF_MIN_QUALIFYING_MINUTES: 1,
  DEFAULT_COMP_OFF_FULL_DAY_THRESHOLD_MINUTES: 240,
  COMP_OFF_VALIDITY_DAYS_MIN: 1,
  COMP_OFF_VALIDITY_DAYS_MAX: 365,
  COMP_OFF_MINUTES_MIN: 1,
  COMP_OFF_MINUTES_MAX: 1440,
  DEFAULT_LEAVE_YEAR_START_MONTH: 1, // January
  MAX_REASON_LENGTH: 500,
  MAX_REMARKS_LENGTH: 500,
  MIN_REASON_LENGTH: 5,
  MAX_CONSECUTIVE_DAYS_LIMIT: 90,
  PAYROLL_LOCKOUT_MAX_PAST_DAYS: 30,
} as const;
