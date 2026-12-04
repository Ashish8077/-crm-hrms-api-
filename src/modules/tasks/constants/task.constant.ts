export const TASK_MAX_BULK_ASSIGN = 50;
export const TASK_CALENDAR_MAX_DAYS = 90;
export const TASK_CANCEL_MIN_REASON_LEN = 3;
export const TASK_REOPEN_MIN_REASON_LEN = 5;
export const TASK_UPCOMING_DAYS = 7;

export enum TaskType {
  GENERAL = 'GENERAL',
  FOLLOW_UP = 'FOLLOW_UP',
  CALL = 'CALL',
  MEETING = 'MEETING',
  EMAIL = 'EMAIL',
  DEMO = 'DEMO',
  PROPOSAL = 'PROPOSAL',
}

export enum TaskQueueScope {
  MY = 'MY',
  TEAM = 'TEAM',
  DEPARTMENT = 'DEPARTMENT',
  TODAY = 'TODAY',
  UPCOMING = 'UPCOMING',
  OVERDUE = 'OVERDUE',
  HIGH_PRIORITY = 'HIGH_PRIORITY',
  UNASSIGNED = 'UNASSIGNED',
  COMPLETED = 'COMPLETED',
  DEFERRED = 'DEFERRED',
}

export enum RecurrenceFrequency {
  DAILY = 'DAILY',
  WEEKLY = 'WEEKLY',
  MONTHLY = 'MONTHLY',
}

export enum RecurrenceEndType {
  NEVER = 'NEVER',
  ON_DATE = 'ON_DATE',
  AFTER_OCCURRENCES = 'AFTER_OCCURRENCES',
}
