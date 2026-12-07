import * as fs from 'fs';
import * as path from 'path';

export const EMP0030_TEST_MARKER = '[TEST_SEED:EMP-0030:PR-2026-12]';
export const TARGET_EMPLOYEE_CODE = 'EMP-0030';
export const TARGET_PERIOD_CODE = 'PR-2026-12';
export const TARGET_YEAR = 2026;
export const TARGET_PERIOD_START = '2026-12-01';
export const TARGET_PERIOD_END = '2026-12-31';

export type SeedRunMode = 'seed' | 'cleanup' | 'dry-run';

export interface ParsedSeedCliOptions {
  mode: SeedRunMode;
  confirmed: boolean;
  actorEmail?: string;
  runOrgWorkflow: boolean;
}

export interface DateChunk {
  startDate: string;
  endDate: string;
  dates: string[];
}

export interface BalanceMutationRecord {
  balanceId: string;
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

export interface PayrollSeedManifest {
  version: number;
  marker: string;
  databaseName: string;
  employeeCode: string;
  employeeId: string;
  periodCode: string;
  periodId: string;
  updatedAt: string;
  createdAttendanceIds: string[];
  createdLeaveRequestIds: string[];
  createdLeaveTransactionIds: string[];
  balanceMutations: BalanceMutationRecord[];
  createdPayrollRecordIds: string[];
  createdPayslipIds: string[];
}

export interface ScenarioPlan {
  preJoiningSkipped: string[];
  weeklyOffOrHolidaySkipped: string[];
  existingAttendanceSkipped: string[];
  existingLeaveSkipped: string[];
  presentAttendanceToCreate: string[];
  paidLeaveChunksToCreate: DateChunk[];
  unpaidLeaveChunksToCreate: DateChunk[];
}

export function parseSeedCliArgs(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
): ParsedSeedCliOptions {
  const isCleanup = argv.includes('--cleanup');
  const isDryRun = argv.includes('--dry-run');
  const hasConfirmFlag = argv.includes('--confirm');
  const hasConfirmEnv = env.CONFIRM_PAYROLL_TEST_SEED === 'YES';
  const runOrgWorkflow = argv.includes('--run-org-workflow');

  const actorArg = argv.find((a) => a.startsWith('--actor-email='));
  const actorEmail = actorArg
    ? actorArg.slice('--actor-email='.length).trim() || undefined
    : undefined;

  return {
    mode: isCleanup ? 'cleanup' : isDryRun ? 'dry-run' : 'seed',
    confirmed: hasConfirmFlag || hasConfirmEnv,
    actorEmail,
    runOrgWorkflow,
  };
}

export function assertSafeSeedEnvironment(params: {
  nodeEnv?: string;
  databaseName: string;
  options: ParsedSeedCliOptions;
}): void {
  const { nodeEnv, databaseName, options } = params;

  if (nodeEnv !== 'development' && nodeEnv !== 'test') {
    throw new Error(
      `Refusing to run: NODE_ENV must be 'development' or 'test' (received '${String(nodeEnv ?? 'undefined')}').`,
    );
  }

  const normalizedDb = databaseName.trim().toLowerCase();
  if (!normalizedDb) {
    throw new Error(
      'Refusing to run: resolved MongoDB database name is empty.',
    );
  }
  if (normalizedDb.includes('prod')) {
    throw new Error(
      `Refusing to run against protected database '${databaseName}'. Production databases are strictly forbidden.`,
    );
  }
  if (!/(?:dev|development|test|local|sandbox)/i.test(normalizedDb)) {
    throw new Error(
      `Refusing to run: database '${databaseName}' does not look like a development/test database name.`,
    );
  }

  if (options.mode !== 'dry-run' && !options.confirmed) {
    throw new Error(
      `Explicit confirmation is required before writing or cleaning up data. Re-run with '--confirm' (or set CONFIRM_PAYROLL_TEST_SEED=YES), or pass '--dry-run' to inspect without writing.`,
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

/**
 * Groups sorted dates into contiguous ranges bounded by maxChunkDays (e.g. leaveType.maxConsecutiveDays).
 * Non-working gaps (e.g. a Sunday inside an uncovered range) can still be bridged only when requested explicitly;
 * grouping contiguous working dates avoids accidentally spanning existing attendance or conflicting leaves.
 */
export function groupContiguousDates(
  sortedDates: string[],
  maxChunkDays?: number | null,
): DateChunk[] {
  if (sortedDates.length === 0) return [];
  const limit =
    typeof maxChunkDays === 'number' && maxChunkDays > 0
      ? Math.trunc(maxChunkDays)
      : Infinity;

  const chunks: DateChunk[] = [];
  let bucket: string[] = [];

  for (const dateStr of sortedDates) {
    if (bucket.length === 0) {
      bucket = [dateStr];
      continue;
    }
    const prev = bucket[bucket.length - 1];
    if (isNextUtcDay(prev, dateStr) && bucket.length < limit) {
      bucket.push(dateStr);
    } else {
      chunks.push({
        startDate: bucket[0],
        endDate: bucket[bucket.length - 1],
        dates: bucket,
      });
      bucket = [dateStr];
    }
  }

  if (bucket.length > 0) {
    chunks.push({
      startDate: bucket[0],
      endDate: bucket[bucket.length - 1],
      dates: bucket,
    });
  }

  return chunks;
}

export function planScenarioDates(params: {
  joiningDateStr: string;
  exitDateStr?: string | null;
  weeklyOffDates: ReadonlySet<string>;
  holidayDates: ReadonlySet<string>;
  existingAttendanceDates: ReadonlySet<string>;
  existingLeaveDates: ReadonlySet<string>;
  paidMaxConsecutiveDays?: number | null;
  unpaidMaxConsecutiveDays?: number | null;
}): ScenarioPlan {
  const {
    joiningDateStr,
    exitDateStr,
    weeklyOffDates,
    holidayDates,
    existingAttendanceDates,
    existingLeaveDates,
    paidMaxConsecutiveDays,
    unpaidMaxConsecutiveDays,
  } = params;

  const preJoiningSkipped: string[] = [];
  const weeklyOffOrHolidaySkipped: string[] = [];
  const existingAttendanceSkipped: string[] = [];
  const existingLeaveSkipped: string[] = [];
  const presentAttendanceToCreate: string[] = [];
  const paidLeaveCandidateDates: string[] = [];
  const unpaidLeaveCandidateDates: string[] = [];

  const allDates = enumerateCalendarDates(
    TARGET_PERIOD_START,
    TARGET_PERIOD_END,
  );

  for (const dStr of allDates) {
    if (dStr < joiningDateStr || (exitDateStr && dStr > exitDateStr)) {
      preJoiningSkipped.push(dStr);
      continue;
    }

    if (weeklyOffDates.has(dStr) || holidayDates.has(dStr)) {
      weeklyOffOrHolidaySkipped.push(dStr);
      continue;
    }

    if (existingAttendanceDates.has(dStr)) {
      existingAttendanceSkipped.push(dStr);
      continue;
    }

    if (existingLeaveDates.has(dStr)) {
      existingLeaveSkipped.push(dStr);
      continue;
    }

    if (dStr >= '2026-12-01' && dStr <= '2026-12-12') {
      presentAttendanceToCreate.push(dStr);
    } else if (dStr >= '2026-12-13' && dStr <= '2026-12-19') {
      paidLeaveCandidateDates.push(dStr);
    } else if (dStr >= '2026-12-20' && dStr <= '2026-12-26') {
      unpaidLeaveCandidateDates.push(dStr);
    } else if (dStr >= '2026-12-27' && dStr <= '2026-12-31') {
      presentAttendanceToCreate.push(dStr);
    }
  }

  return {
    preJoiningSkipped,
    weeklyOffOrHolidaySkipped,
    existingAttendanceSkipped,
    existingLeaveSkipped,
    presentAttendanceToCreate,
    paidLeaveChunksToCreate: groupContiguousDates(
      paidLeaveCandidateDates,
      paidMaxConsecutiveDays,
    ),
    unpaidLeaveChunksToCreate: groupContiguousDates(
      unpaidLeaveCandidateDates,
      unpaidMaxConsecutiveDays,
    ),
  };
}

export function getManifestFilePath(
  repoRootDir: string,
  databaseName: string,
): string {
  const safeDb = databaseName.replace(/[^a-zA-Z0-9_-]/g, '_');
  return path.join(
    repoRootDir,
    '.tmp',
    `payroll-test-emp0030-${safeDb}.manifest.json`,
  );
}

export function createEmptyManifest(params: {
  databaseName: string;
  employeeId: string;
  periodId: string;
}): PayrollSeedManifest {
  return {
    version: 1,
    marker: EMP0030_TEST_MARKER,
    databaseName: params.databaseName,
    employeeCode: TARGET_EMPLOYEE_CODE,
    employeeId: params.employeeId,
    periodCode: TARGET_PERIOD_CODE,
    periodId: params.periodId,
    updatedAt: new Date().toISOString(),
    createdAttendanceIds: [],
    createdLeaveRequestIds: [],
    createdLeaveTransactionIds: [],
    balanceMutations: [],
    createdPayrollRecordIds: [],
    createdPayslipIds: [],
  };
}

export function loadManifest(filePath: string): PayrollSeedManifest | null {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw) as PayrollSeedManifest;
}

export function saveManifest(
  filePath: string,
  manifest: PayrollSeedManifest,
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  manifest.updatedAt = new Date().toISOString();
  fs.writeFileSync(filePath, JSON.stringify(manifest, null, 2), 'utf8');
}

export function deleteManifestFile(filePath: string): void {
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}

export function appendUniqueId(list: string[], id: string): void {
  if (!list.includes(id)) {
    list.push(id);
  }
}

export interface IdLike {
  toHexString(): string;
}

export interface BalanceSnapshot {
  _id: IdLike;
  allocatedDays: number;
  usedDays: number;
  pendingDays: number;
  availableBalance: number;
}

export interface ApplyAndApproveChunkDeps<TId extends IdLike = IdLike> {
  employeeUserId: TId;
  actorUserId: TId;
  leaveTypeId: TId;
  leaveTypeCode: string;
  targetYear: number;
  label: string;
  chunk: DateChunk;
  marker: string;
  clientMeta: { ipAddress: string; userAgent: string };
  manifest: PayrollSeedManifest;
  persistManifest: () => void;
  findBalance: () => Promise<BalanceSnapshot | null>;
  applyLeave: (
    userId: TId,
    dto: {
      leaveTypeId: string;
      startDate: string;
      endDate: string;
      isHalfDay: boolean;
      reason: string;
    },
    meta: { ipAddress: string; userAgent: string },
  ) => Promise<{ _id: TId }>;
  approveLeave: (
    actorId: TId,
    requestId: TId,
    dto: { remarks: string },
    meta: { ipAddress: string; userAgent: string },
  ) => Promise<unknown>;
  findLinkedTransactions: (requestId: TId) => Promise<Array<{ _id: IdLike }>>;
  findLinkedAttendances: (requestId: TId) => Promise<Array<{ _id: IdLike }>>;
}

function buildBalanceDeltaMutation(params: {
  before: BalanceSnapshot | null;
  after: BalanceSnapshot | null;
  leaveTypeId: string;
  leaveTypeCode: string;
  year: number;
}): BalanceMutationRecord | null {
  const { before, after, leaveTypeId, leaveTypeCode, year } = params;
  if (!before || !after) {
    return null;
  }

  const deltaAllocatedDays = after.allocatedDays - before.allocatedDays;
  const deltaUsedDays = after.usedDays - before.usedDays;
  const deltaPendingDays = after.pendingDays - before.pendingDays;
  const deltaAvailableBalance =
    after.availableBalance - before.availableBalance;

  if (
    deltaAllocatedDays === 0 &&
    deltaUsedDays === 0 &&
    deltaPendingDays === 0 &&
    deltaAvailableBalance === 0
  ) {
    return null;
  }

  return {
    balanceId: after._id.toHexString(),
    leaveTypeId,
    leaveTypeCode,
    year,
    createdNewDocument: false,
    deltaAllocatedDays,
    deltaUsedDays,
    deltaPendingDays,
    deltaAvailableBalance,
  };
}

/**
 * Applies a leave chunk, immediately persists the manifest with the created
 * PENDING leave request, RESERVATION transaction(s), and pending-balance delta
 * before attempting approval, then persists approval deltas on success.
 */
export async function applyAndApproveChunkWithManifest<
  TId extends IdLike = IdLike,
>(deps: ApplyAndApproveChunkDeps<TId>): Promise<void> {
  const {
    employeeUserId,
    actorUserId,
    leaveTypeId,
    leaveTypeCode,
    targetYear,
    label,
    chunk,
    marker,
    clientMeta,
    manifest,
    persistManifest,
    findBalance,
    applyLeave,
    approveLeave,
    findLinkedTransactions,
    findLinkedAttendances,
  } = deps;

  const leaveTypeIdHex = leaveTypeId.toHexString();
  const balBeforeApply = await findBalance();

  const createdReq = await applyLeave(
    employeeUserId,
    {
      leaveTypeId: leaveTypeIdHex,
      startDate: chunk.startDate,
      endDate: chunk.endDate,
      isHalfDay: false,
      reason: `${marker} ${label} (${chunk.startDate} to ${chunk.endDate})`,
    },
    clientMeta,
  );

  // Persist PENDING leave request, reservation transaction(s), and balance
  // reservation immediately so cleanup can safely revert even if approval fails.
  appendUniqueId(manifest.createdLeaveRequestIds, createdReq._id.toHexString());
  const [applyTxs, balAfterApply] = await Promise.all([
    findLinkedTransactions(createdReq._id),
    findBalance(),
  ]);
  for (const tx of applyTxs) {
    appendUniqueId(manifest.createdLeaveTransactionIds, tx._id.toHexString());
  }
  const applyMutation = buildBalanceDeltaMutation({
    before: balBeforeApply,
    after: balAfterApply,
    leaveTypeId: leaveTypeIdHex,
    leaveTypeCode,
    year: targetYear,
  });
  if (applyMutation) {
    manifest.balanceMutations.push(applyMutation);
  }
  persistManifest();

  await approveLeave(
    actorUserId,
    createdReq._id,
    {
      remarks: `${marker} Approved ${label}`,
    },
    clientMeta,
  );

  const [approveTxs, linkedAtts, balAfterApprove] = await Promise.all([
    findLinkedTransactions(createdReq._id),
    findLinkedAttendances(createdReq._id),
    findBalance(),
  ]);
  for (const tx of approveTxs) {
    appendUniqueId(manifest.createdLeaveTransactionIds, tx._id.toHexString());
  }
  for (const att of linkedAtts) {
    appendUniqueId(manifest.createdAttendanceIds, att._id.toHexString());
  }
  const approveMutation = buildBalanceDeltaMutation({
    before: balAfterApply ?? balBeforeApply,
    after: balAfterApprove,
    leaveTypeId: leaveTypeIdHex,
    leaveTypeCode,
    year: targetYear,
  });
  if (approveMutation) {
    manifest.balanceMutations.push(approveMutation);
  }
  persistManifest();
}

export interface CleanupCounts {
  deletedPayslips: number;
  deletedPayrollRecords: number;
  deletedAttendance: number;
  deletedLeaveRequests: number;
  deletedLeaveTransactions: number;
  deletedBalances: number;
  restoredBalances: number;
}

export interface CleanupDeleteResult {
  deletedCount?: number;
}

export interface CleanupUpdateResult {
  modifiedCount?: number;
}

export interface CleanupManifestDeps<TSession = unknown, TId = unknown> {
  manifest: PayrollSeedManifest;
  toObjectId: (id: string) => TId;
  runInTransaction: (fn: (session: TSession) => Promise<void>) => Promise<void>;
  deletePayslipsByIds: (
    ids: TId[],
    session: TSession,
  ) => Promise<CleanupDeleteResult>;
  deletePayrollRecordsByIds: (
    ids: TId[],
    session: TSession,
  ) => Promise<CleanupDeleteResult>;
  deleteAttendanceByIds: (
    ids: TId[],
    session: TSession,
  ) => Promise<CleanupDeleteResult>;
  deleteLeaveTransactionsByIds: (
    ids: TId[],
    session: TSession,
  ) => Promise<CleanupDeleteResult>;
  deleteLeaveRequestsByIds: (
    ids: TId[],
    session: TSession,
  ) => Promise<CleanupDeleteResult>;
  deleteLeaveBalanceById: (
    id: TId,
    session: TSession,
  ) => Promise<CleanupDeleteResult>;
  restoreLeaveBalanceById: (
    id: TId,
    inc: {
      allocatedDays: number;
      usedDays: number;
      pendingDays: number;
      availableBalance: number;
    },
    session: TSession,
  ) => Promise<CleanupUpdateResult>;
  removeManifestFile: () => void;
}

/**
 * Reverts manifest-tracked documents and balance mutations inside a single
 * transaction. Tracks reverted mutations so re-running cleanup never applies a
 * duplicate balance restoration, and deletes the manifest file only after commit.
 */
export async function executeManifestCleanup<TSession = unknown, TId = unknown>(
  deps: CleanupManifestDeps<TSession, TId>,
): Promise<CleanupCounts> {
  const { manifest, toObjectId } = deps;

  const counts: CleanupCounts = {
    deletedPayslips: 0,
    deletedPayrollRecords: 0,
    deletedAttendance: 0,
    deletedLeaveRequests: 0,
    deletedLeaveTransactions: 0,
    deletedBalances: 0,
    restoredBalances: 0,
  };

  const pendingMutationsToRevert = manifest.balanceMutations
    .map((mut, index) => ({ mut, index }))
    .filter(({ mut }) => !mut.reverted)
    .reverse();

  const revertedIndices: number[] = [];

  await deps.runInTransaction(async (session) => {
    counts.deletedPayslips = 0;
    counts.deletedPayrollRecords = 0;
    counts.deletedAttendance = 0;
    counts.deletedLeaveRequests = 0;
    counts.deletedLeaveTransactions = 0;
    counts.deletedBalances = 0;
    counts.restoredBalances = 0;
    revertedIndices.length = 0;

    if (manifest.createdPayslipIds.length > 0) {
      const res = await deps.deletePayslipsByIds(
        manifest.createdPayslipIds.map(toObjectId),
        session,
      );
      counts.deletedPayslips = res.deletedCount ?? 0;
    }

    if (manifest.createdPayrollRecordIds.length > 0) {
      const res = await deps.deletePayrollRecordsByIds(
        manifest.createdPayrollRecordIds.map(toObjectId),
        session,
      );
      counts.deletedPayrollRecords = res.deletedCount ?? 0;
    }

    if (manifest.createdAttendanceIds.length > 0) {
      const res = await deps.deleteAttendanceByIds(
        manifest.createdAttendanceIds.map(toObjectId),
        session,
      );
      counts.deletedAttendance = res.deletedCount ?? 0;
    }

    if (manifest.createdLeaveTransactionIds.length > 0) {
      const res = await deps.deleteLeaveTransactionsByIds(
        manifest.createdLeaveTransactionIds.map(toObjectId),
        session,
      );
      counts.deletedLeaveTransactions = res.deletedCount ?? 0;
    }

    if (manifest.createdLeaveRequestIds.length > 0) {
      const res = await deps.deleteLeaveRequestsByIds(
        manifest.createdLeaveRequestIds.map(toObjectId),
        session,
      );
      counts.deletedLeaveRequests = res.deletedCount ?? 0;
    }

    for (const { mut, index } of pendingMutationsToRevert) {
      const balId = toObjectId(mut.balanceId);
      if (mut.createdNewDocument) {
        const res = await deps.deleteLeaveBalanceById(balId, session);
        counts.deletedBalances += res.deletedCount ?? 0;
      } else {
        const res = await deps.restoreLeaveBalanceById(
          balId,
          {
            allocatedDays: -mut.deltaAllocatedDays,
            usedDays: -mut.deltaUsedDays,
            pendingDays: -mut.deltaPendingDays,
            availableBalance: -mut.deltaAvailableBalance,
          },
          session,
        );
        counts.restoredBalances += res.modifiedCount ?? 0;
      }
      revertedIndices.push(index);
    }
  });

  for (const index of revertedIndices) {
    manifest.balanceMutations[index].reverted = true;
  }

  deps.removeManifestFile();
  return counts;
}
