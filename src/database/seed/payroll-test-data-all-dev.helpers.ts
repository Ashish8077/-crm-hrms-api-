import * as fs from 'fs';
import * as path from 'path';

export const ALL_DEV_SEED_MARKER = '[TEST_SEED:ALL_DEV:PR-2026-12]';
export const TARGET_YEAR = 2026;
export const TARGET_SEED_START = '2026-12-01';
export const TARGET_SEED_END = '2026-12-07';

export type SeedRunMode = 'seed' | 'cleanup' | 'dry-run';

export interface ParsedAllDevSeedArgs {
  mode: SeedRunMode;
  confirmed: boolean;
  actorEmail?: string;
}

export type ScenarioCategory =
  | 'NORMAL_ATTENDANCE'
  | 'FULL_ABSENCE'
  | 'HALF_DAY_ATTENDANCE'
  | 'APPROVED_PAID_LEAVE'
  | 'APPROVED_UNPAID_LEAVE'
  | 'MIXED_ATTENDANCE_AND_LEAVE'
  | 'REFERENCE_UNTOUCHED';

export interface LeaveSeedSpec {
  dates: string[];
  isPaid: boolean;
  preferredCodes: string[];
  label: string;
}

export interface EmployeeScenarioDefinition {
  employeeCode: string;
  category: ScenarioCategory;
  description: string;
  attendanceOnly: boolean;
  presentDates: string[];
  absentDates: string[];
  halfDayDates: string[];
  leaveSpecs: LeaveSeedSpec[];
}

export interface PlannedLeaveChunk {
  startDate: string;
  endDate: string;
  dates: string[];
  isPaid: boolean;
  preferredCodes: string[];
  label: string;
}

export interface EmployeeScenarioPlan {
  employeeCode: string;
  category: ScenarioCategory;
  description: string;
  weeklyOffDatesSkipped: string[];
  holidayDatesSkipped: string[];
  futureDatesSkipped: string[];
  preJoiningDatesSkipped: string[];
  existingAttendanceReused: string[];
  existingLeaveReused: string[];
  presentToCreate: string[];
  absentToCreate: string[];
  halfDayToCreate: string[];
  leaveChunksToCreate: PlannedLeaveChunk[];
}

export interface AllDevBalanceMutation {
  balanceId: string;
  employeeId: string;
  leaveTypeId: string;
  leaveTypeCode: string;
  year: number;
  createdNewDocument: boolean;
  deltaAllocatedDays: number;
  deltaUsedDays: number;
  deltaPendingDays: number;
  deltaAvailableBalance: number;
  reverted?: boolean;
}

export interface AllDevPayrollSeedManifest {
  version: number;
  marker: string;
  databaseName: string;
  updatedAt: string;
  createdAttendanceIds: string[];
  createdLeaveRequestIds: string[];
  createdLeaveTransactionIds: string[];
  balanceMutations: AllDevBalanceMutation[];
}

export function parseAllDevSeedArgs(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): ParsedAllDevSeedArgs {
  const isCleanup = argv.includes('--cleanup');
  const isDryRun = argv.includes('--dry-run');
  const hasConfirmFlag = argv.includes('--confirm');
  const hasConfirmEnv = env.CONFIRM_PAYROLL_TEST_SEED === 'YES';

  const actorArg = argv.find((a) => a.startsWith('--actor-email='));
  const actorEmail = actorArg
    ? actorArg.slice('--actor-email='.length).trim() || undefined
    : undefined;

  return {
    mode: isCleanup ? 'cleanup' : isDryRun ? 'dry-run' : 'seed',
    confirmed: hasConfirmFlag || hasConfirmEnv,
    actorEmail,
  };
}

export function assertStrictDevSeedEnvironment(params: {
  nodeEnv?: string;
  databaseName: string;
  options: ParsedAllDevSeedArgs;
}): void {
  const { nodeEnv, databaseName, options } = params;

  if (nodeEnv !== 'development') {
    throw new Error(
      `Refusing to run: NODE_ENV must be 'development' (received '${String(nodeEnv ?? 'undefined')}').`,
    );
  }

  const normalizedDb = databaseName.trim();
  if (normalizedDb !== 'crm_hrms_dev') {
    throw new Error(
      `Refusing to run: target database must be 'crm_hrms_dev' (received '${normalizedDb || 'empty'}').`,
    );
  }

  if (options.mode !== 'dry-run' && !options.confirmed) {
    throw new Error(
      `Explicit confirmation required for '${options.mode}'. Pass '--confirm' or set CONFIRM_PAYROLL_TEST_SEED=YES, or use '--dry-run'.`,
    );
  }
}

export function enumerateCalendarDates(
  startDate: string,
  endDate: string,
): string[] {
  const [sY, sM, sD] = startDate.split('-').map(Number);
  const [eY, eM, eD] = endDate.split('-').map(Number);
  const cursor = new Date(Date.UTC(sY, sM - 1, sD));
  const end = new Date(Date.UTC(eY, eM - 1, eD));
  const result: string[] = [];

  while (cursor <= end) {
    result.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return result;
}

function isNextUtcDay(prevDate: string, nextDate: string): boolean {
  const [y, m, d] = prevDate.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  return next === nextDate;
}

export function groupContiguousDates(sortedDates: string[]): string[][] {
  if (sortedDates.length === 0) return [];
  const groups: string[][] = [];
  let current: string[] = [];

  for (const d of sortedDates) {
    if (current.length === 0) {
      current = [d];
      continue;
    }
    if (isNextUtcDay(current[current.length - 1], d)) {
      current.push(d);
    } else {
      groups.push(current);
      current = [d];
    }
  }
  if (current.length > 0) {
    groups.push(current);
  }
  return groups;
}

/**
 * Computes a checkOut HH:MM string for a half-day entry guaranteed to stay strictly
 * within [minWorkMinutesForHalfDay, minWorkMinutesForFullDay - 1] for manual attendance.
 */
export function computeHalfDayEndTime(shift: {
  startTime: string;
  minWorkMinutesForFullDay: number;
  minWorkMinutesForHalfDay: number;
}): { checkOutTime: string; plannedMinutes: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(shift.startTime.trim());
  if (!match) {
    throw new Error(`Unsupported shift startTime '${shift.startTime}'`);
  }

  const startMinutes = Number(match[1]) * 60 + Number(match[2]);
  const maxAllowedForHalfDay = Math.max(
    shift.minWorkMinutesForHalfDay,
    shift.minWorkMinutesForFullDay - 30,
  );
  const targetDuration = Math.min(
    maxAllowedForHalfDay,
    Math.max(shift.minWorkMinutesForHalfDay, 270),
  );

  if (
    targetDuration < shift.minWorkMinutesForHalfDay ||
    targetDuration >= shift.minWorkMinutesForFullDay
  ) {
    throw new Error(
      `Cannot compute valid half-day duration inside [${shift.minWorkMinutesForHalfDay}, ${shift.minWorkMinutesForFullDay - 1}]`,
    );
  }

  const endTotalMinutes = (startMinutes + targetDuration) % (24 * 60);
  const hh = String(Math.floor(endTotalMinutes / 60)).padStart(2, '0');
  const mm = String(endTotalMinutes % 60).padStart(2, '0');
  return { checkOutTime: `${hh}:${mm}`, plannedMinutes: targetDuration };
}

export const DECEMBER_2026_SCENARIO_CATALOG: Record<
  string,
  EmployeeScenarioDefinition
> = {
  'EMP-0004': {
    employeeCode: 'EMP-0004',
    category: 'FULL_ABSENCE',
    description:
      'Multi-day full absence (Dec 3, 4 ABSENT + reused Dec 5 ABSENT; Dec 1, 2, 7 PRESENT)',
    attendanceOnly: true,
    presentDates: ['2026-12-01', '2026-12-02', '2026-12-07'],
    absentDates: ['2026-12-03', '2026-12-04', '2026-12-05'],
    halfDayDates: [],
    leaveSpecs: [],
  },
  'EMP-0005': {
    employeeCode: 'EMP-0005',
    category: 'APPROVED_PAID_LEAVE',
    description:
      'Approved paid leave CL (Dec 3-4; PRESENT Dec 1, 2, 7; reused Dec 5 ABSENT & Dec 30-Jan 4 CL)',
    attendanceOnly: false,
    presentDates: ['2026-12-01', '2026-12-02', '2026-12-07'],
    absentDates: ['2026-12-05'],
    halfDayDates: [],
    leaveSpecs: [
      {
        dates: ['2026-12-03', '2026-12-04'],
        isPaid: true,
        preferredCodes: ['CL', 'SL', 'PL'],
        label: 'Paid Leave (CL)',
      },
    ],
  },
  'EMP-0006': {
    employeeCode: 'EMP-0006',
    category: 'NORMAL_ATTENDANCE',
    description:
      'Normal attendance across working days (Dec 1, 2, 3, 4, 7 PRESENT; reused Dec 5 ABSENT)',
    attendanceOnly: true,
    presentDates: [
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-07',
    ],
    absentDates: ['2026-12-05'],
    halfDayDates: [],
    leaveSpecs: [],
  },
  'EMP-0007': {
    employeeCode: 'EMP-0007',
    category: 'NORMAL_ATTENDANCE',
    description:
      'Normal attendance across working days (Dec 1, 2, 3, 4, 7 PRESENT; reused Dec 5 ABSENT)',
    attendanceOnly: true,
    presentDates: [
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-07',
    ],
    absentDates: ['2026-12-05'],
    halfDayDates: [],
    leaveSpecs: [],
  },
  'EMP-0008': {
    employeeCode: 'EMP-0008',
    category: 'FULL_ABSENCE',
    description:
      'Multi-day full absence (Dec 3, 4 ABSENT + reused Dec 5 ABSENT; Dec 1, 2, 7 PRESENT)',
    attendanceOnly: true,
    presentDates: ['2026-12-01', '2026-12-02', '2026-12-07'],
    absentDates: ['2026-12-03', '2026-12-04', '2026-12-05'],
    halfDayDates: [],
    leaveSpecs: [],
  },
  'EMP-0009': {
    employeeCode: 'EMP-0009',
    category: 'HALF_DAY_ATTENDANCE',
    description:
      'Half-day attendance (Dec 4, 7 HALF_DAY; Dec 1, 2, 3 PRESENT; reused Dec 5 ABSENT)',
    attendanceOnly: true,
    presentDates: ['2026-12-01', '2026-12-02', '2026-12-03'],
    absentDates: ['2026-12-05'],
    halfDayDates: ['2026-12-04', '2026-12-07'],
    leaveSpecs: [],
  },
  'EMP-0010': {
    employeeCode: 'EMP-0010',
    category: 'APPROVED_PAID_LEAVE',
    description:
      'Approved paid leave CL (Dec 3-4; PRESENT Dec 1, 2, 7; reused Dec 5 ABSENT)',
    attendanceOnly: false,
    presentDates: ['2026-12-01', '2026-12-02', '2026-12-07'],
    absentDates: ['2026-12-05'],
    halfDayDates: [],
    leaveSpecs: [
      {
        dates: ['2026-12-03', '2026-12-04'],
        isPaid: true,
        preferredCodes: ['CL', 'SL', 'PL'],
        label: 'Paid Leave (CL)',
      },
    ],
  },
  'EMP-0011': {
    employeeCode: 'EMP-0011',
    category: 'HALF_DAY_ATTENDANCE',
    description:
      'Half-day attendance on GEN-01 shift (Dec 4, 7 HALF_DAY; Dec 1, 2, 3 PRESENT; reused Dec 5 ABSENT)',
    attendanceOnly: true,
    presentDates: ['2026-12-01', '2026-12-02', '2026-12-03'],
    absentDates: ['2026-12-05'],
    halfDayDates: ['2026-12-04', '2026-12-07'],
    leaveSpecs: [],
  },
  'EMP-0012': {
    employeeCode: 'EMP-0012',
    category: 'HALF_DAY_ATTENDANCE',
    description:
      'Half-day attendance (Dec 4, 7 HALF_DAY; Dec 1, 2, 3 PRESENT; reused Dec 5 ABSENT)',
    attendanceOnly: true,
    presentDates: ['2026-12-01', '2026-12-02', '2026-12-03'],
    absentDates: ['2026-12-05'],
    halfDayDates: ['2026-12-04', '2026-12-07'],
    leaveSpecs: [],
  },
  'EMP-0013': {
    employeeCode: 'EMP-0013',
    category: 'APPROVED_UNPAID_LEAVE',
    description:
      'Approved unpaid leave LWP (Dec 3-4; PRESENT Dec 1, 2, 7; reused Dec 5 ABSENT)',
    attendanceOnly: false,
    presentDates: ['2026-12-01', '2026-12-02', '2026-12-07'],
    absentDates: ['2026-12-05'],
    halfDayDates: [],
    leaveSpecs: [
      {
        dates: ['2026-12-03', '2026-12-04'],
        isPaid: false,
        preferredCodes: ['LWP', 'LOP', 'UL'],
        label: 'Unpaid Leave (LWP)',
      },
    ],
  },
  'EMP-0014': {
    employeeCode: 'EMP-0014',
    category: 'MIXED_ATTENDANCE_AND_LEAVE',
    description:
      'Mixed scenario: Dec 1 PRESENT, Dec 2 HALF_DAY, Dec 3 CL (paid), Dec 4 LWP (unpaid), Dec 5 ABSENT (reused), Dec 7 PRESENT',
    attendanceOnly: false,
    presentDates: ['2026-12-01', '2026-12-07'],
    absentDates: ['2026-12-05'],
    halfDayDates: ['2026-12-02'],
    leaveSpecs: [
      {
        dates: ['2026-12-03'],
        isPaid: true,
        preferredCodes: ['CL', 'SL', 'PL'],
        label: 'Paid Leave (CL)',
      },
      {
        dates: ['2026-12-04'],
        isPaid: false,
        preferredCodes: ['LWP', 'LOP', 'UL'],
        label: 'Unpaid Leave (LWP)',
      },
    ],
  },
  'EMP-0015': {
    employeeCode: 'EMP-0015',
    category: 'MIXED_ATTENDANCE_AND_LEAVE',
    description:
      'Mixed scenario: Dec 1-2 PRESENT, Dec 3 SL (paid), Dec 4 HALF_DAY, Dec 5 ABSENT (reused), Dec 7 LWP (unpaid)',
    attendanceOnly: false,
    presentDates: ['2026-12-01', '2026-12-02'],
    absentDates: ['2026-12-05'],
    halfDayDates: ['2026-12-04'],
    leaveSpecs: [
      {
        dates: ['2026-12-03'],
        isPaid: true,
        preferredCodes: ['SL', 'CL', 'PL'],
        label: 'Paid Leave (SL)',
      },
      {
        dates: ['2026-12-07'],
        isPaid: false,
        preferredCodes: ['LWP', 'LOP', 'UL'],
        label: 'Unpaid Leave (LWP)',
      },
    ],
  },
  'EMP-0016': {
    employeeCode: 'EMP-0016',
    category: 'NORMAL_ATTENDANCE',
    description:
      'Attendance-only (userId: null): Dec 1, 2, 3, 4, 7 PRESENT; reused Dec 5 ABSENT',
    attendanceOnly: true,
    presentDates: [
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-07',
    ],
    absentDates: ['2026-12-05'],
    halfDayDates: [],
    leaveSpecs: [],
  },
  'EMP-0017': {
    employeeCode: 'EMP-0017',
    category: 'FULL_ABSENCE',
    description:
      'Attendance-only (userId: null): Dec 3, 4 ABSENT + reused Dec 5 ABSENT; Dec 1, 2, 7 PRESENT',
    attendanceOnly: true,
    presentDates: ['2026-12-01', '2026-12-02', '2026-12-07'],
    absentDates: ['2026-12-03', '2026-12-04', '2026-12-05'],
    halfDayDates: [],
    leaveSpecs: [],
  },
  'EMP-0020': {
    employeeCode: 'EMP-0020',
    category: 'APPROVED_UNPAID_LEAVE',
    description:
      'Approved unpaid leave LWP (Dec 3-4; PRESENT Dec 1, 2, 7; reused Dec 5 ABSENT)',
    attendanceOnly: false,
    presentDates: ['2026-12-01', '2026-12-02', '2026-12-07'],
    absentDates: ['2026-12-05'],
    halfDayDates: [],
    leaveSpecs: [
      {
        dates: ['2026-12-03', '2026-12-04'],
        isPaid: false,
        preferredCodes: ['LWP', 'LOP', 'UL'],
        label: 'Unpaid Leave (LWP)',
      },
    ],
  },
  'EMP-0030': {
    employeeCode: 'EMP-0030',
    category: 'REFERENCE_UNTOUCHED',
    description:
      'Reference employee untouched (existing Dec 1-31 attendance & CL/LWP leaves reused)',
    attendanceOnly: false,
    presentDates: [],
    absentDates: [],
    halfDayDates: [],
    leaveSpecs: [],
  },
};

export function planEmployeeDecember1To7Scenario(params: {
  employeeCode: string;
  joiningDateStr: string;
  exitDateStr?: string | null;
  maxAllowedDateStr: string;
  weeklyOffDates: ReadonlySet<string>;
  holidayDates: ReadonlySet<string>;
  existingAttendanceDates: ReadonlySet<string>;
  existingLeaveDates: ReadonlySet<string>;
  hasLinkedUser: boolean;
}): EmployeeScenarioPlan {
  const {
    employeeCode,
    joiningDateStr,
    exitDateStr,
    maxAllowedDateStr,
    weeklyOffDates,
    holidayDates,
    existingAttendanceDates,
    existingLeaveDates,
    hasLinkedUser,
  } = params;

  const def = DECEMBER_2026_SCENARIO_CATALOG[employeeCode] ?? {
    employeeCode,
    category: 'NORMAL_ATTENDANCE' as const,
    description: 'Fallback normal attendance across uncovered working days',
    attendanceOnly: true,
    presentDates: enumerateCalendarDates(TARGET_SEED_START, TARGET_SEED_END),
    absentDates: [],
    halfDayDates: [],
    leaveSpecs: [],
  };

  if (def.category === 'REFERENCE_UNTOUCHED') {
    return {
      employeeCode,
      category: def.category,
      description: def.description,
      weeklyOffDatesSkipped: Array.from(weeklyOffDates).sort(),
      holidayDatesSkipped: Array.from(holidayDates).sort(),
      futureDatesSkipped: [],
      preJoiningDatesSkipped: [],
      existingAttendanceReused: Array.from(existingAttendanceDates).sort(),
      existingLeaveReused: Array.from(existingLeaveDates).sort(),
      presentToCreate: [],
      absentToCreate: [],
      halfDayToCreate: [],
      leaveChunksToCreate: [],
    };
  }

  if (!hasLinkedUser && def.leaveSpecs.length > 0) {
    throw new Error(
      `Scenario '${def.category}' for '${employeeCode}' requires a linked userId for LeavesService.applyLeave.`,
    );
  }

  const effectiveMaxDate =
    maxAllowedDateStr < TARGET_SEED_END ? maxAllowedDateStr : TARGET_SEED_END;

  const weeklyOffSkipped = new Set<string>();
  const holidaySkipped = new Set<string>();
  const futureSkipped = new Set<string>();
  const preJoiningSkipped = new Set<string>();
  const existingAttReused = new Set<string>(existingAttendanceDates);
  const existingLeaveReused = new Set<string>(existingLeaveDates);

  const filterDate = (dStr: string): boolean => {
    if (dStr > effectiveMaxDate) {
      futureSkipped.add(dStr);
      return false;
    }
    if (dStr < joiningDateStr || (exitDateStr && dStr > exitDateStr)) {
      preJoiningSkipped.add(dStr);
      return false;
    }
    if (weeklyOffDates.has(dStr)) {
      weeklyOffSkipped.add(dStr);
      return false;
    }
    if (holidayDates.has(dStr)) {
      holidaySkipped.add(dStr);
      return false;
    }
    if (existingAttendanceDates.has(dStr) || existingLeaveDates.has(dStr)) {
      return false;
    }
    return true;
  };

  for (const dStr of enumerateCalendarDates(
    TARGET_SEED_START,
    TARGET_SEED_END,
  )) {
    if (weeklyOffDates.has(dStr)) weeklyOffSkipped.add(dStr);
    if (holidayDates.has(dStr)) holidaySkipped.add(dStr);
  }

  const presentToCreate = def.presentDates.filter(filterDate).sort();
  const absentToCreate = def.absentDates.filter(filterDate).sort();
  const halfDayToCreate = def.halfDayDates.filter(filterDate).sort();

  const leaveChunksToCreate: PlannedLeaveChunk[] = [];
  for (const spec of def.leaveSpecs) {
    const eligibleDates = spec.dates.filter(filterDate).sort();
    for (const grp of groupContiguousDates(eligibleDates)) {
      leaveChunksToCreate.push({
        startDate: grp[0],
        endDate: grp[grp.length - 1],
        dates: grp,
        isPaid: spec.isPaid,
        preferredCodes: spec.preferredCodes,
        label: spec.label,
      });
    }
  }

  return {
    employeeCode,
    category: def.category,
    description: def.description,
    weeklyOffDatesSkipped: Array.from(weeklyOffSkipped).sort(),
    holidayDatesSkipped: Array.from(holidaySkipped).sort(),
    futureDatesSkipped: Array.from(futureSkipped).sort(),
    preJoiningDatesSkipped: Array.from(preJoiningSkipped).sort(),
    existingAttendanceReused: Array.from(existingAttReused).sort(),
    existingLeaveReused: Array.from(existingLeaveReused).sort(),
    presentToCreate,
    absentToCreate,
    halfDayToCreate,
    leaveChunksToCreate,
  };
}

export function getAllDevManifestPath(
  repoRootDir: string,
  databaseName: string,
): string {
  return path.join(
    repoRootDir,
    'tmp',
    `all-dev-payroll-seed-${databaseName}-manifest.json`,
  );
}

export function createEmptyAllDevManifest(
  databaseName: string,
): AllDevPayrollSeedManifest {
  return {
    version: 1,
    marker: ALL_DEV_SEED_MARKER,
    databaseName,
    updatedAt: new Date().toISOString(),
    createdAttendanceIds: [],
    createdLeaveRequestIds: [],
    createdLeaveTransactionIds: [],
    balanceMutations: [],
  };
}

export function loadAllDevManifest(
  filePath: string,
): AllDevPayrollSeedManifest | null {
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw) as AllDevPayrollSeedManifest;
}

export function saveAllDevManifest(
  filePath: string,
  manifest: AllDevPayrollSeedManifest,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  manifest.updatedAt = new Date().toISOString();
  fs.writeFileSync(filePath, JSON.stringify(manifest, null, 2), 'utf8');
}

export function deleteAllDevManifest(filePath: string): void {
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}

export function appendUniqueId(list: string[], id: string): void {
  if (!list.includes(id)) {
    list.push(id);
  }
}
