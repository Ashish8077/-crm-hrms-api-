import {
  ATTENDANCE_CONSTANTS,
  AttendanceStatus,
} from '../constants/attendance.constant';
import { isIpAllowed as checkIpAllowed } from '../../../common/utils/ip-validation.util';
import {
  WeeklyOffCalculationUtil,
  WeeklyOffRuleItem,
} from '../../work-schedules/utils/weekly-off-calculation.util';

export interface ShiftCalculationParams {
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  isOvernight: boolean;
  gracePeriodMinutes: number;
  minWorkMinutesForFullDay: number;
  minWorkMinutesForHalfDay: number;
  overtimeThresholdMinutes: number;
}

export type AttendanceBreakPolicy =
  'ACTUAL_RECORDED_ONLY' | 'SHIFT_BASELINE_FLOOR';

export interface EvaluateShiftCompletionParams {
  checkInTime: Date;
  checkOutTime: Date;
  shiftWindow: ShiftWindow;
  shiftParams: ShiftCalculationParams & { breakDurationMinutes?: number };
  breaks?: Array<{
    startTime: Date;
    endTime: Date | null;
    durationMinutes?: number | null;
  }>;
  recordedBreakMinutes?: number;
  breakPolicy: AttendanceBreakPolicy;
}

export interface EvaluatedShiftCompletionMetrics {
  totalGrossMinutes: number;
  totalGrossSeconds: number;
  totalBreakMinutes: number;
  totalBreakSeconds: number;
  effectiveBreakMinutes: number;
  effectiveBreakSeconds: number;
  actualWorkMinutes: number;
  actualWorkSeconds: number;
  totalWorkMinutes: number;
  totalWorkSeconds: number;
  overtimeMinutes: number;
  isEarlyDeparture: boolean;
  earlyDepartureMinutes: number;
  status: AttendanceStatus;
}

export interface ShiftWindow {
  shiftStart: Date;
  shiftEnd: Date;
  gracePeriodEnd: Date;
}

export type BreakCompletionValidationFailureReason =
  | 'MULTIPLE_OPEN_BREAKS'
  | 'CHECKOUT_BEFORE_BREAK_START'
  | 'INVALID_BREAK_INTERVAL'
  | 'OVERLAPPING_BREAKS';

export type BreakCompletionResult<T> =
  | { ok: true; breaks: T[]; hadOpenBreak: boolean }
  | { ok: false; reason: BreakCompletionValidationFailureReason };

export class AttendanceCalculationUtil {
  private static readonly dateFormatterCache = new Map<
    string,
    Intl.DateTimeFormat
  >();

  private static readonly offsetFormatterCache = new Map<
    string,
    Intl.DateTimeFormat
  >();

  private static getOffsetFormatter(timeZone: string): Intl.DateTimeFormat {
    let formatter = this.offsetFormatterCache.get(timeZone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        timeZoneName: 'longOffset',
      });
      this.offsetFormatterCache.set(timeZone, formatter);
    }
    return formatter;
  }

  private static getTimeZoneOffsetMs(date: Date, timeZone: string): number {
    const formatter = this.getOffsetFormatter(timeZone);
    const parts = formatter.formatToParts(date);
    const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value;
    const match = tzPart?.match(/GMT([+-])(\d{1,2}):?(\d{2})?/);
    if (!match) return 0;
    const sign = match[1] === '+' ? 1 : -1;
    const offsetHours = Number(match[2] || 0);
    const offsetMinutes = Number(match[3] || 0);
    return sign * (offsetHours * 60 + offsetMinutes) * 60 * 1000;
  }

  /**
   * Formats a Date object to YYYY-MM-DD representation in the given timezone (defaults to Asia/Kolkata).
   */
  static getAttendanceDateString(
    date: Date,
    timeZone: string = ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
  ): string {
    let formatter = this.dateFormatterCache.get(timeZone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
      this.dateFormatterCache.set(timeZone, formatter);
    }
    return formatter.format(date);
  }

  private static readonly zonedIsoFormatterCache = new Map<
    string,
    Intl.DateTimeFormat
  >();

  private static getZonedIsoFormatter(timeZone: string): Intl.DateTimeFormat {
    let formatter = this.zonedIsoFormatterCache.get(timeZone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        fractionalSecondDigits: 3,
        hour12: false,
        timeZoneName: 'longOffset',
      });
      this.zonedIsoFormatterCache.set(timeZone, formatter);
    }
    return formatter;
  }

  /**
   * Formats a Date object or ISO timestamp string into an ISO 8601 string representing
   * the specified timezone's wall-clock time and offset (e.g. 2026-10-21T17:14:52.717+05:30).
   * Discovers the timezone offset dynamically via standard Intl APIs without hardcoded offsets.
   */
  static formatZonedISO(
    date: Date | string | null | undefined,
    timeZone: string = ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
  ): string | null {
    if (!date) return null;
    const d = date instanceof Date ? date : new Date(date);
    if (isNaN(d.getTime())) return null;

    const formatter = this.getZonedIsoFormatter(timeZone);
    const parts = formatter.formatToParts(d);
    const getPart = (type: Intl.DateTimeFormatPartTypes): string | undefined =>
      parts.find((p) => p.type === type)?.value;

    const year = getPart('year');
    const month = getPart('month');
    const day = getPart('day');
    let hour = getPart('hour');
    if (hour === '24') hour = '00';
    const minute = getPart('minute');
    const second = getPart('second');
    const millisecond = getPart('fractionalSecond') || '000';
    const tzName = getPart('timeZoneName') || 'GMT';
    const tzMatch = tzName.match(/GMT([+-]\d{1,2}):?(\d{2})?/);

    let offset = '+00:00';
    if (tzMatch) {
      const sign = tzMatch[1].startsWith('-') ? '-' : '+';
      const h = tzMatch[1].replace(/[+-]/, '').padStart(2, '0');
      const m = (tzMatch[2] || '00').padStart(2, '0');
      offset = `${sign}${h}:${m}`;
    }

    return `${year}-${month}-${day}T${hour}:${minute}:${second}.${millisecond}${offset}`;
  }

  /**
   * Gets normalized Date object (midnight of the attendanceDate in the configured business timezone).
   */
  static getNormalizedDate(
    attendanceDate: string,
    timeZone: string = ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
  ): Date {
    return this.parseZonedDateTime(attendanceDate, '00:00', timeZone);
  }

  /**
   * Computes the next calendar date string (YYYY-MM-DD) for a given date string.
   */
  static getNextDateString(dateString: string): string {
    const [year, month, day] = dateString.split('-').map(Number);
    const nextDate = new Date(Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0));
    return this.getAttendanceDateString(nextDate, 'UTC');
  }

  /**
   * Computes the previous calendar date string (YYYY-MM-DD) for a given date string.
   */
  static getPreviousDateString(dateString: string): string {
    const [year, month, day] = dateString.split('-').map(Number);
    const prevDate = new Date(Date.UTC(year, month - 1, day - 1, 0, 0, 0, 0));
    return this.getAttendanceDateString(prevDate, 'UTC');
  }

  /**
   * Calculates calendar day difference between two YYYY-MM-DD date strings (dateStr1 - dateStr2).
   * E.g., ('2026-10-27', '2026-10-15') returns 12.
   */
  static calculateCalendarDayDifference(
    dateStr1: string,
    dateStr2: string,
  ): number {
    const [y1, m1, d1] = dateStr1.split('-').map(Number);
    const [y2, m2, d2] = dateStr2.split('-').map(Number);
    const utc1 = Date.UTC(y1, m1 - 1, d1);
    const utc2 = Date.UTC(y2, m2 - 1, d2);
    return Math.round((utc1 - utc2) / (1000 * 60 * 60 * 24));
  }

  /**
   * Determines whether a given YYYY-MM-DD date string represents a weekly off.
   * If custom rule items are provided, evaluates using WeeklyOffCalculationUtil.
   * Otherwise falls back to default Sunday (dayOfWeek === 0).
   */
  static isWeeklyOff(dateString: string, rules?: WeeklyOffRuleItem[]): boolean {
    if (rules && rules.length > 0) {
      return WeeklyOffCalculationUtil.isDateWeeklyOff(dateString, rules);
    }
    const [year, month, day] = dateString.split('-').map(Number);
    const dayOfWeek = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    return dayOfWeek === 0; // Default Sunday
  }

  /**
   * Parses a calendar date string (YYYY-MM-DD) and a wall-clock time string (HH:mm)
   * in a given IANA timezone (defaults to Asia/Kolkata) into an absolute UTC Date object.
   * Discovers the exact timezone offset dynamically without hardcoded offsets.
   */
  static parseZonedDateTime(
    dateString: string,
    timeString: string,
    timeZone: string = ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
  ): Date {
    const [year, month, day] = dateString.split('-').map(Number);
    const [hours, minutes] = timeString.split(':').map(Number);
    const naiveUtcMs = Date.UTC(year, month - 1, day, hours, minutes, 0, 0);

    const initialOffset = this.getTimeZoneOffsetMs(
      new Date(naiveUtcMs),
      timeZone,
    );
    const candidate = new Date(naiveUtcMs - initialOffset);
    const refinedOffset = this.getTimeZoneOffsetMs(candidate, timeZone);
    if (refinedOffset !== initialOffset) {
      return new Date(naiveUtcMs - refinedOffset);
    }
    return candidate;
  }

  /**
   * Robust punch timestamp parser.
   * Converts incoming punch timestamps from various client formats into a normalized UTC Date:
   * 1. Simple time string: "09:00" or "09:00:00" -> resolved against attendanceDate in business timeZone (Asia/Kolkata).
   *    Example: "09:00" on "2026-10-15" in Asia/Kolkata (+05:30) becomes 2026-10-15T03:30:00.000Z.
   * 2. Naive local ISO string without timezone or offset: "2026-10-15T09:00:00" -> resolved in business timeZone.
   *    Example: "2026-10-15T09:00:00" in Asia/Kolkata becomes 2026-10-15T03:30:00.000Z.
   * 3. Full ISO string with explicit timezone offset: "2026-10-15T09:00:00+05:30" -> parsed to UTC.
   *    Example: becomes 2026-10-15T03:30:00.000Z.
   * 4. Full UTC ISO timestamp with "Z": "2026-10-15T03:30:00.000Z" -> parsed to UTC.
   */
  static parsePunchTimestamp(
    input: string | Date | null | undefined,
    attendanceDate?: string,
    timeZone: string = ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
  ): Date | null {
    if (!input) return null;
    if (input instanceof Date) return isNaN(input.getTime()) ? null : input;

    const trimmed = input.trim();
    if (!trimmed) return null;

    // Case 1: Simple 24h or 12h time-only string: "09:00", "09:00:00", "09:00 AM", "6:00 PM"
    const timeOnlyMatch = trimmed.match(
      /^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM|am|pm))?$/i,
    );
    if (timeOnlyMatch) {
      const targetDate =
        attendanceDate || this.getAttendanceDateString(new Date(), timeZone);
      let rawHours = parseInt(timeOnlyMatch[1], 10);
      const minutes = timeOnlyMatch[2];
      const meridiem = timeOnlyMatch[4]?.toUpperCase();

      if (meridiem) {
        if (meridiem === 'PM' && rawHours < 12) rawHours += 12;
        if (meridiem === 'AM' && rawHours === 12) rawHours = 0;
      }

      const hours = rawHours.toString().padStart(2, '0');
      return this.parseZonedDateTime(
        targetDate,
        `${hours}:${minutes}`,
        timeZone,
      );
    }

    // Case 2: Naive local ISO datetime without timezone/offset (e.g. "2026-10-15T09:00:00" or "2026-10-15 09:00:00")
    // Notice: NO "Z", NO "+HH:mm", NO "-HH:mm" at the end!
    const naiveIsoMatch = trimmed.match(
      /^(\d{4}-\d{2}-\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/,
    );
    if (naiveIsoMatch) {
      const datePart = naiveIsoMatch[1];
      const hours = naiveIsoMatch[2].padStart(2, '0');
      const minutes = naiveIsoMatch[3];
      return this.parseZonedDateTime(datePart, `${hours}:${minutes}`, timeZone);
    }

    // Case 3: Standard ISO string with offset or UTC Z (e.g. "2026-10-15T09:00:00+05:30" or "2026-10-15T03:30:00.000Z")
    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) {
      return parsed;
    }

    return null;
  }

  /**
   * Computes the absolute Shift start, end, and grace period timestamps for an attendance date.
   * Shift startTime and endTime are interpreted in the business timezone (Asia/Kolkata)
   * and converted to precise UTC timestamps.
   */
  static getShiftWindow(
    attendanceDate: string,
    shift: ShiftCalculationParams,
    timeZone: string = ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
  ): ShiftWindow {
    const shiftStart = this.parseZonedDateTime(
      attendanceDate,
      shift.startTime,
      timeZone,
    );

    let endDateString = attendanceDate;
    if (shift.isOvernight) {
      endDateString = this.getNextDateString(attendanceDate);
    }

    const shiftEnd = this.parseZonedDateTime(
      endDateString,
      shift.endTime,
      timeZone,
    );
    const gracePeriodEnd = new Date(
      shiftStart.getTime() + shift.gracePeriodMinutes * 60 * 1000,
    );

    return {
      shiftStart,
      shiftEnd,
      gracePeriodEnd,
    };
  }

  /**
   * Computes the expiry cutoff timestamp after which an unclosed CHECKED_IN / ON_BREAK
   * session for `attendanceDate` can no longer be checked out normally and transitions
   * to INCOMPLETE (`checkoutNeedsReview = true`).
   * Bounded to min(MAX_POST_SHIFT_CHECKOUT_WINDOW_MINUTES, midpoint to next shift cycle).
   */
  static getSessionExpiryCutoff(
    attendanceDate: string,
    shift: Pick<
      ShiftCalculationParams,
      'startTime' | 'endTime' | 'isOvernight' | 'gracePeriodMinutes'
    >,
    timeZone: string = ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
  ): Date {
    const windowShift: ShiftCalculationParams = {
      ...shift,
      minWorkMinutesForFullDay: 0,
      minWorkMinutesForHalfDay: 0,
      overtimeThresholdMinutes: 0,
    };
    const currentWindow = this.getShiftWindow(
      attendanceDate,
      windowShift,
      timeZone,
    );
    const nextDate = this.getNextDateString(attendanceDate);
    const nextWindow = this.getShiftWindow(nextDate, windowShift, timeZone);

    const maxPostShiftMs =
      ATTENDANCE_CONSTANTS.MAX_POST_SHIFT_CHECKOUT_WINDOW_MINUTES * 60 * 1000;
    const gapToNextShiftMs = Math.max(
      0,
      nextWindow.shiftStart.getTime() - currentWindow.shiftEnd.getTime(),
    );
    const midpointToNextShiftMs = Math.floor(gapToNextShiftMs / 2);
    const allowanceMs = Math.min(maxPostShiftMs, midpointToNextShiftMs);

    return new Date(currentWindow.shiftEnd.getTime() + allowanceMs);
  }

  /**
   * Calculates completed whole minutes between two timestamps using FLOOR rounding.
   */
  static calculateDurationMinutes(start: Date, end: Date): number {
    const diffMs = Math.max(0, end.getTime() - start.getTime());
    return Math.floor(diffMs / (60 * 1000));
  }

  /**
   * Calculates completed whole seconds between two timestamps using FLOOR rounding.
   */
  static calculateDurationSeconds(start: Date, end: Date): number {
    const diffMs = Math.max(0, end.getTime() - start.getTime());
    return Math.floor(diffMs / 1000);
  }

  /**
   * Calculates late marking and late minutes relative to shift grace-period end.
   *
   * Grace-Adjusted Floor Policy (Default, deductGracePeriod = true):
   * - If checkInTime <= gracePeriodEnd: employee is NOT late (`isLate: false, lateMinutes: 0`).
   * - If checkInTime > gracePeriodEnd: employee IS late (`isLate: true`), and `lateMinutes`
   *   counts completed whole minutes beyond `gracePeriodEnd` using `Math.floor`
   *   (e.g. 10:00:30 past 10:00:00 -> `isLate: true, lateMinutes: 0`;
   *   10:01:40 -> `lateMinutes: 1`; 12:30:40 -> `lateMinutes: 150`).
   *
   * Legacy Threshold Model (opt-in via `deductGracePeriod = false`):
   * - Measures rounded minutes from `shiftStart` when `checkInTime > gracePeriodEnd`.
   *
   * @param checkInTime - Actual check-in timestamp
   * @param shiftWindow - Shift window with shiftStart, shiftEnd, gracePeriodEnd
   * @param deductGracePeriod - When true (default), counts floored whole minutes past `gracePeriodEnd`.
   *                            When false, counts rounded minutes from `shiftStart`.
   */
  static calculateLate(
    checkInTime: Date,
    shiftWindow: ShiftWindow,
    deductGracePeriod: boolean = true,
  ): { isLate: boolean; lateMinutes: number } {
    if (checkInTime.getTime() > shiftWindow.gracePeriodEnd.getTime()) {
      if (deductGracePeriod) {
        const diffMs =
          checkInTime.getTime() - shiftWindow.gracePeriodEnd.getTime();
        const lateMinutes = Math.max(0, Math.floor(diffMs / (60 * 1000)));
        return { isLate: true, lateMinutes };
      }
      const diffMs = checkInTime.getTime() - shiftWindow.shiftStart.getTime();
      const lateMinutes = Math.max(0, Math.floor(diffMs / (60 * 1000)));
      return { isLate: true, lateMinutes };
    }
    return { isLate: false, lateMinutes: 0 };
  }

  /**
   * Calculates early departure relative to shift end using FLOOR rounding (completed whole minutes).
   */
  static calculateEarlyDeparture(
    checkOutTime: Date,
    shiftWindow: ShiftWindow,
  ): { isEarlyDeparture: boolean; earlyDepartureMinutes: number } {
    if (checkOutTime.getTime() < shiftWindow.shiftEnd.getTime()) {
      const diffMs = shiftWindow.shiftEnd.getTime() - checkOutTime.getTime();
      const earlyDepartureMinutes = Math.max(
        0,
        Math.floor(diffMs / (60 * 1000)),
      );
      return { isEarlyDeparture: true, earlyDepartureMinutes };
    }
    return { isEarlyDeparture: false, earlyDepartureMinutes: 0 };
  }

  /**
   * Validates break intervals and deterministically closes at most one unclosed break
   * (`endTime === null`) using `checkOutTime`. Idempotent when all breaks are already closed.
   */
  static finalizeBreaksForCompletion<
    T extends {
      startTime: Date;
      endTime: Date | null;
      durationMinutes?: number | null;
    },
  >(breaks: ReadonlyArray<T>, checkOutTime: Date): BreakCompletionResult<T> {
    const openIndices: number[] = [];
    for (let i = 0; i < breaks.length; i++) {
      if (!breaks[i].endTime) {
        openIndices.push(i);
      }
    }

    if (openIndices.length > 1) {
      return { ok: false, reason: 'MULTIPLE_OPEN_BREAKS' };
    }

    const hadOpenBreak = openIndices.length === 1;
    const checkOutMs = checkOutTime.getTime();
    const resolvedBreaks: T[] = breaks.map((entry, idx) => {
      if (!entry.endTime) {
        if (idx === openIndices[0] && checkOutMs < entry.startTime.getTime()) {
          return entry;
        }
        return {
          ...entry,
          endTime: checkOutTime,
          durationMinutes: this.calculateDurationMinutes(
            entry.startTime,
            checkOutTime,
          ),
        };
      }
      return entry;
    });

    if (hadOpenBreak) {
      const openBreak = breaks[openIndices[0]];
      if (checkOutMs < openBreak.startTime.getTime()) {
        return { ok: false, reason: 'CHECKOUT_BEFORE_BREAK_START' };
      }
    }

    for (const entry of resolvedBreaks) {
      if (
        !entry.endTime ||
        isNaN(entry.startTime.getTime()) ||
        isNaN(entry.endTime.getTime()) ||
        entry.endTime.getTime() < entry.startTime.getTime()
      ) {
        return { ok: false, reason: 'INVALID_BREAK_INTERVAL' };
      }
    }

    const sorted = [...resolvedBreaks].sort(
      (a, b) => a.startTime.getTime() - b.startTime.getTime(),
    );
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].startTime.getTime() < sorted[i - 1].endTime!.getTime()) {
        return { ok: false, reason: 'OVERLAPPING_BREAKS' };
      }
    }

    return { ok: true, breaks: resolvedBreaks, hadOpenBreak };
  }

  /**
   * Aggregates all completed break durations in exact milliseconds and converts to
   * whole minutes using FLOOR rounding (`Math.floor(totalBreakMs / 60000)`).
   * Incomplete breaks (`endTime === null`) are excluded.
   */
  static calculateBreakDurations(
    breaks: Array<{
      startTime: Date;
      endTime: Date | null;
      durationMinutes?: number | null;
    }>,
  ): {
    totalBreakMs: number;
    totalBreakSeconds: number;
    totalBreakMinutes: number;
  } {
    let totalBreakMs = 0;
    for (const b of breaks) {
      if (b.endTime) {
        const diffMs = Math.max(0, b.endTime.getTime() - b.startTime.getTime());
        totalBreakMs += diffMs;
      }
    }
    const totalBreakSeconds = Math.floor(totalBreakMs / 1000);
    const totalBreakMinutes = Math.floor(totalBreakMs / (60 * 1000));
    return { totalBreakMs, totalBreakSeconds, totalBreakMinutes };
  }

  /**
   * Calculates total duration in completed whole minutes across all closed breaks using FLOOR rounding.
   */
  static calculateTotalBreakMinutes(
    breaks: Array<{
      startTime: Date;
      endTime: Date | null;
      durationMinutes?: number | null;
    }>,
  ): number {
    return this.calculateBreakDurations(breaks).totalBreakMinutes;
  }

  /**
   * Calculates gross work, net work, and overtime using exact millisecond subtraction
   * and converts to completed whole minutes via FLOOR rounding only at output boundaries.
   */
  static calculateWorkAndOvertime(
    checkInTime: Date,
    checkOutTime: Date,
    totalBreakDuration:
      | number
      | {
          totalBreakMs?: number;
          totalBreakSeconds: number;
          totalBreakMinutes?: number;
        },
    overtimeThresholdMinutes: number,
  ): {
    totalGrossMinutes: number;
    totalGrossSeconds: number;
    totalBreakMinutes: number;
    totalBreakSeconds: number;
    totalWorkMinutes: number;
    totalWorkSeconds: number;
    overtimeMinutes: number;
  } {
    const grossMs = Math.max(0, checkOutTime.getTime() - checkInTime.getTime());
    const totalGrossSeconds = Math.floor(grossMs / 1000);
    const totalGrossMinutes = Math.floor(grossMs / (60 * 1000));

    const totalBreakMs =
      typeof totalBreakDuration === 'object' && totalBreakDuration !== null
        ? typeof totalBreakDuration.totalBreakMs === 'number'
          ? Math.max(0, totalBreakDuration.totalBreakMs)
          : Math.max(0, totalBreakDuration.totalBreakSeconds * 1000)
        : Math.max(0, totalBreakDuration) * 60 * 1000;

    const totalBreakSeconds =
      typeof totalBreakDuration === 'object' && totalBreakDuration !== null
        ? totalBreakDuration.totalBreakSeconds
        : Math.floor(totalBreakMs / 1000);

    const totalBreakMinutes =
      typeof totalBreakDuration === 'object' &&
      totalBreakDuration !== null &&
      typeof totalBreakDuration.totalBreakMinutes === 'number'
        ? totalBreakDuration.totalBreakMinutes
        : Math.floor(totalBreakMs / (60 * 1000));

    // Exact millisecond subtraction before converting to whole minutes with FLOOR
    const totalWorkMs = Math.max(0, grossMs - totalBreakMs);
    const totalWorkSeconds = Math.floor(totalWorkMs / 1000);
    const totalWorkMinutes = Math.floor(totalWorkMs / (60 * 1000));

    const overtimeThresholdMs =
      Math.max(0, overtimeThresholdMinutes) * 60 * 1000;
    const overtimeMinutes =
      totalWorkMs > overtimeThresholdMs
        ? Math.floor((totalWorkMs - overtimeThresholdMs) / (60 * 1000))
        : 0;

    return {
      totalGrossMinutes,
      totalGrossSeconds,
      totalBreakMinutes,
      totalBreakSeconds,
      totalWorkMinutes,
      totalWorkSeconds,
      overtimeMinutes,
    };
  }

  /**
   * Unified attendance completion evaluator used across self check-out, manual entry,
   * and regularization approval.
   *
   * Break policy semantics:
   * - `totalBreakMinutes` always preserves actual recorded break duration and is never
   *   overwritten by the shift break allowance.
   * - `actualWorkMinutes` always reflects gross duration minus actual recorded breaks.
   * - `ACTUAL_RECORDED_ONLY`: `effectiveBreakMinutes` equals actual recorded break duration.
   * - `SHIFT_BASELINE_FLOOR`: for qualifying sessions whose gross span reaches at least
   *   `min(minWorkMinutesForFullDay, minWorkMinutesForHalfDay + shiftBreakMinutes)`,
   *   `effectiveBreakMinutes` applies `max(recorded breaks, shift break baseline)` when computing
   *   policy-adjusted `totalWorkMinutes`, `overtimeMinutes`, and `status`. Short/incomplete
   *   sessions below that shift threshold are not penalized with a full-shift break deduction.
   */
  static evaluateCompletedAttendanceMetrics(
    params: EvaluateShiftCompletionParams,
  ): EvaluatedShiftCompletionMetrics {
    const breakDurations = this.calculateBreakDurations(params.breaks ?? []);
    const recordedBreakMs =
      typeof params.recordedBreakMinutes === 'number'
        ? Math.max(
            breakDurations.totalBreakMs,
            Math.max(0, params.recordedBreakMinutes) * 60 * 1000,
          )
        : breakDurations.totalBreakMs;
    const recordedBreakSeconds = Math.floor(recordedBreakMs / 1000);
    const actualBreakMinutes = Math.floor(recordedBreakMs / (60 * 1000));

    const grossMs = Math.max(
      0,
      params.checkOutTime.getTime() - params.checkInTime.getTime(),
    );
    const actualWorkMs = Math.max(0, grossMs - recordedBreakMs);
    const actualWorkSeconds = Math.floor(actualWorkMs / 1000);
    const actualWorkMinutes = Math.floor(actualWorkMs / (60 * 1000));

    let effectiveBreakDuration:
      | number
      | {
          totalBreakMs: number;
          totalBreakSeconds: number;
          totalBreakMinutes?: number;
        } = {
      totalBreakMs: recordedBreakMs,
      totalBreakSeconds: recordedBreakSeconds,
      totalBreakMinutes: actualBreakMinutes,
    };

    if (params.breakPolicy === 'SHIFT_BASELINE_FLOOR') {
      const shiftBreakMinutes =
        params.shiftParams.breakDurationMinutes ??
        ATTENDANCE_CONSTANTS.DEFAULT_BREAK_DURATION_MINUTES;
      const shiftBreakMs = Math.max(0, shiftBreakMinutes * 60 * 1000);
      const shiftBreakSeconds = Math.floor(shiftBreakMs / 1000);
      const floorEligibilityMinutes = Math.min(
        params.shiftParams.minWorkMinutesForFullDay,
        params.shiftParams.minWorkMinutesForHalfDay + shiftBreakMinutes,
      );
      const floorEligibilityMs = Math.max(
        0,
        floorEligibilityMinutes * 60 * 1000,
      );

      if (grossMs >= floorEligibilityMs && shiftBreakMs > recordedBreakMs) {
        effectiveBreakDuration = {
          totalBreakMs: shiftBreakMs,
          totalBreakSeconds: shiftBreakSeconds,
          totalBreakMinutes: Math.floor(shiftBreakMs / (60 * 1000)),
        };
      }
    }

    const earlyCalc = this.calculateEarlyDeparture(
      params.checkOutTime,
      params.shiftWindow,
    );
    const workCalc = this.calculateWorkAndOvertime(
      params.checkInTime,
      params.checkOutTime,
      effectiveBreakDuration,
      params.shiftParams.overtimeThresholdMinutes,
    );
    const status = this.determineAttendanceStatus(
      workCalc.totalWorkMinutes,
      params.shiftParams,
    );

    return {
      totalGrossMinutes: workCalc.totalGrossMinutes,
      totalGrossSeconds: workCalc.totalGrossSeconds,
      totalBreakMinutes: actualBreakMinutes,
      totalBreakSeconds: recordedBreakSeconds,
      effectiveBreakMinutes: workCalc.totalBreakMinutes,
      effectiveBreakSeconds: workCalc.totalBreakSeconds,
      actualWorkMinutes,
      actualWorkSeconds,
      totalWorkMinutes: workCalc.totalWorkMinutes,
      totalWorkSeconds: workCalc.totalWorkSeconds,
      overtimeMinutes: workCalc.overtimeMinutes,
      isEarlyDeparture: earlyCalc.isEarlyDeparture,
      earlyDepartureMinutes: earlyCalc.earlyDepartureMinutes,
      status,
    };
  }

  /**
   * Determines the attendance status (PRESENT, HALF_DAY, INCOMPLETE) based on threshold hours.
   * Punches exist, but if hours fall short of even a half-day, INCOMPLETE is returned.
   * True ABSENT is reserved for no-shows (e.g., assigned via midnight cron or admin).
   */
  static determineAttendanceStatus(
    totalWorkMinutes: number,
    minWorkMinutesForFullDayOrSnapshot:
      | number
      | { minWorkMinutesForFullDay: number; minWorkMinutesForHalfDay: number },
    minWorkMinutesForHalfDay?: number,
  ): AttendanceStatus {
    const fullDayMinutes =
      typeof minWorkMinutesForFullDayOrSnapshot === 'object' &&
      minWorkMinutesForFullDayOrSnapshot !== null
        ? minWorkMinutesForFullDayOrSnapshot.minWorkMinutesForFullDay
        : minWorkMinutesForFullDayOrSnapshot;

    const halfDayMinutes =
      typeof minWorkMinutesForFullDayOrSnapshot === 'object' &&
      minWorkMinutesForFullDayOrSnapshot !== null
        ? minWorkMinutesForFullDayOrSnapshot.minWorkMinutesForHalfDay
        : (minWorkMinutesForHalfDay ?? 0);

    if (totalWorkMinutes >= fullDayMinutes) {
      return AttendanceStatus.PRESENT;
    }
    if (totalWorkMinutes >= halfDayMinutes) {
      return AttendanceStatus.HALF_DAY;
    }
    // Punches exist, but hours are too low for even a half-day.
    return AttendanceStatus.INCOMPLETE;
  }

  /**
   * Calculates the great-circle distance between two geographic coordinates
   * using the Haversine formula. Returns distance rounded to the nearest meter.
   */
  static calculateHaversineDistance(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ): number {
    const EARTH_RADIUS_METERS = 6371000;
    const toRadians = (deg: number): number => (deg * Math.PI) / 180;

    const dLat = toRadians(lat2 - lat1);
    const dLon = toRadians(lon2 - lon1);

    const lat1Rad = toRadians(lat1);
    const lat2Rad = toRadians(lat2);

    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1Rad) *
        Math.cos(lat2Rad) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);

    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return Math.round(EARTH_RADIUS_METERS * c);
  }

  /**
   * Checks if clientIp matches any of the branch's allowed static IPs or CIDR subnets.
   * Uses Node.js native net.BlockList (zero external dependencies).
   * Supports IPv4, IPv6, IPv4-mapped IPv6 (::ffff:x.x.x.x), and CIDR ranges (e.g. 192.168.1.0/24).
   */
  static isIpAllowed(
    clientIp?: string | null,
    allowedIps: string[] = [],
  ): boolean {
    return checkIpAllowed(clientIp, allowedIps);
  }
}

/**
 * Convenience standalone export for determineAttendanceStatus.
 */
export function determineAttendanceStatus(
  totalWorkMinutes: number,
  shiftSnapshotOrFullDay:
    | number
    | { minWorkMinutesForFullDay: number; minWorkMinutesForHalfDay: number },
  minWorkMinutesForHalfDay?: number,
): AttendanceStatus {
  return AttendanceCalculationUtil.determineAttendanceStatus(
    totalWorkMinutes,
    shiftSnapshotOrFullDay,
    minWorkMinutesForHalfDay,
  );
}
