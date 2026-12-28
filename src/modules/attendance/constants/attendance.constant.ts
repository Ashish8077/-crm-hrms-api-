// 1. WHERE the employee is working (Controls Geofence vs IP vs WFH approval checks)
export enum WorkMode {
  OFFICE = 'OFFICE',
  WORK_FROM_HOME = 'WORK_FROM_HOME',
  ON_DUTY = 'ON_DUTY', // Field work / Client site visit
}

// 2. HOW the attendance was logged (Controls IP vs GPS vs Manual audit rules)
export enum AttendanceSource {
  WEB = 'WEB',
  MOBILE = 'MOBILE',
  BIOMETRIC = 'BIOMETRIC',
  REGULARIZED = 'REGULARIZED',
  ADMIN_MANUAL = 'ADMIN_MANUAL',
  SYSTEM = 'SYSTEM',
}

export { AttendanceSource as PunchSource };

// 3. WHAT the daily status is for payroll (Calculated by server)
export enum AttendanceStatus {
  CHECKED_IN = 'CHECKED_IN',
  ON_BREAK = 'ON_BREAK',
  PRESENT = 'PRESENT',
  /**
   * Legacy status preserved for backward compatibility with historical DB records,
   * reports, and payroll summaries. New punches classify as PRESENT / HALF_DAY /
   * INCOMPLETE and record punctuality via `isLate` + `lateMinutes`.
   */
  LATE = 'LATE',
  HALF_DAY = 'HALF_DAY',
  ABSENT = 'ABSENT',
  ON_LEAVE = 'ON_LEAVE',
  WEEK_OFF = 'WEEK_OFF',
  HOLIDAY = 'HOLIDAY',
  INCOMPLETE = 'INCOMPLETE',
  REGULARIZED = 'REGULARIZED',
}

export enum BreakType {
  LUNCH = 'LUNCH',
  TEA = 'TEA',
  PERSONAL = 'PERSONAL',
  OTHER = 'OTHER',
}

export enum RegularizationStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
}

export enum RegularizationType {
  TIME_CORRECTION = 'TIME_CORRECTION',
  FORGOT_PUNCH = 'FORGOT_PUNCH',
  ON_DUTY = 'ON_DUTY',
}

export const ATTENDANCE_CONSTANTS = {
  DEFAULT_TIMEZONE: 'Asia/Kolkata',

  // Shift string lengths
  SHIFT_NAME_MIN_LENGTH: 2,
  SHIFT_NAME_MAX_LENGTH: 100,
  SHIFT_CODE_MIN_LENGTH: 2,
  SHIFT_CODE_MAX_LENGTH: 20,

  // Late arrival
  DEFAULT_GRACE_PERIOD_MINUTES: 15,
  MIN_GRACE_PERIOD_MINUTES: 0,
  MAX_GRACE_PERIOD_MINUTES: 60,

  // Attendance classification
  DEFAULT_FULL_DAY_MINUTES: 480, // 8 hours
  MIN_FULL_DAY_MINUTES: 60, // 1 hour
  MAX_FULL_DAY_MINUTES: 720, // 12 hours

  DEFAULT_HALF_DAY_MINUTES: 240, // 4 hours
  MIN_HALF_DAY_MINUTES: 30, // 30 minutes
  MAX_HALF_DAY_MINUTES: 480, // 8 hours

  DEFAULT_BREAK_DURATION_MINUTES: 60, // 1 hour
  MIN_BREAK_DURATION_MINUTES: 0,
  MAX_BREAK_DURATION_MINUTES: 180, // 3 hours

  // Overtime
  DEFAULT_OVERTIME_THRESHOLD_MINUTES: 480, // 8 hours
  MIN_OVERTIME_THRESHOLD_MINUTES: 0,
  MAX_OVERTIME_THRESHOLD_MINUTES: 720, // 12 hours

  MAX_BREAKS_PER_DAY: 3,

  // Multi-punch cooldown guard (anti-double-tap)
  PUNCH_COOLDOWN_SECONDS: 60,

  // Maximum post-shift-end window (in minutes) during which an overnight check-in
  // may still anchor to the previous calendar shift date (never exceeding midpoint to next shift).
  OVERNIGHT_POST_SHIFT_ANCHOR_BUFFER_MINUTES: 120,

  // Maximum post-shift-end window (in minutes) an open CHECKED_IN / ON_BREAK session remains
  // eligible for normal checkout before expiring into INCOMPLETE (never exceeding midpoint to next shift).
  MAX_POST_SHIFT_CHECKOUT_WINDOW_MINUTES: 360,

  // Maximum elapsed hours between check-in and check-out for a single attendance record.
  MAX_PUNCH_SPAN_HOURS: 24,

  // Attendance Regularization Guards (SLA / Payroll Lockout Window)
  REGULARIZATION_MAX_PAST_DAYS: 7,

  // Bounded Missed-Cron Absence Finalization Recovery Guards
  MAX_FINALIZATION_RECOVERY_DAYS: 31,
  MAX_FINALIZATION_RECOVERY_LOOKBACK_DAYS: 90,
  MAX_FINALIZATION_RECOVERY_EMPLOYEES: 200,
  FINALIZATION_BATCH_SIZE: 100,

  // HR Single-Record Attendance Resolution
  HR_RESOLUTION_SOURCE: 'HR_SINGLE_RECORD_RESOLUTION',
  HR_RESOLUTION_REASON_MIN_LENGTH: 5,
  HR_RESOLUTION_REASON_MAX_LENGTH: 300,
  HR_RESOLUTION_BREAK_NOTE_MAX_LENGTH: 200,
} as const;

export enum WorkModeRequestType {
  WFH = 'WFH',
  ON_DUTY = 'ON_DUTY',
}

export enum WorkModeRequestStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
}

export const WORK_MODE_REQUEST_CONSTANTS = {
  MAX_DATE_RANGE_DAYS: 60,
  REASON_MIN_LENGTH: 5,
  REASON_MAX_LENGTH: 500,
  PURPOSE_MIN_LENGTH: 3,
  PURPOSE_MAX_LENGTH: 200,
  DESTINATION_MIN_LENGTH: 2,
  DESTINATION_MAX_LENGTH: 200,
  ATTACHMENT_URL_MAX_LENGTH: 500,
  REMARKS_MAX_LENGTH: 500,
  REJECTION_REASON_MIN_LENGTH: 5,
} as const;

export function mapRequestTypeToWorkMode(
  requestType: WorkModeRequestType,
): WorkMode {
  return requestType === WorkModeRequestType.ON_DUTY
    ? WorkMode.ON_DUTY
    : WorkMode.WORK_FROM_HOME;
}

export function mapWorkModeToRequestType(
  workMode?: WorkMode,
): WorkModeRequestType | null {
  if (workMode === WorkMode.WORK_FROM_HOME) return WorkModeRequestType.WFH;
  if (workMode === WorkMode.ON_DUTY) return WorkModeRequestType.ON_DUTY;
  return null;
}
