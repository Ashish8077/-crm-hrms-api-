import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  applyAndApproveChunkWithManifest,
  assertSafeSeedEnvironment,
  BalanceSnapshot,
  createEmptyManifest,
  enumerateCalendarDates,
  executeManifestCleanup,
  getManifestFilePath,
  groupContiguousDates,
  loadManifest,
  parseSeedCliArgs,
  PayrollSeedManifest,
  planScenarioDates,
  saveManifest,
} from './payroll-test-data-emp0030.helpers';

const fakeId = (hex: string) => ({
  toHexString: () => hex,
});

describe('payroll-test-data-emp0030.helpers', () => {
  it('blocks production NODE_ENV and production-like database names', () => {
    expect(() =>
      assertSafeSeedEnvironment({
        nodeEnv: 'production',
        databaseName: 'crm_hrms_dev',
        options: { mode: 'seed', confirmed: true, runOrgWorkflow: false },
      }),
    ).toThrow(/NODE_ENV/);

    expect(() =>
      assertSafeSeedEnvironment({
        nodeEnv: 'development',
        databaseName: 'crm_hrms_prod',
        options: { mode: 'seed', confirmed: true, runOrgWorkflow: false },
      }),
    ).toThrow(/protected database/i);

    expect(() =>
      assertSafeSeedEnvironment({
        nodeEnv: 'test',
        databaseName: 'crm_hrms_dev',
        options: { mode: 'seed', confirmed: true, runOrgWorkflow: false },
      }),
    ).toThrow(/NODE_ENV/);

    expect(() =>
      assertSafeSeedEnvironment({
        nodeEnv: 'development',
        databaseName: 'company_live_cluster',
        options: { mode: 'seed', confirmed: true, runOrgWorkflow: false },
      }),
    ).toThrow(/protected database/i);

    expect(() =>
      assertSafeSeedEnvironment({
        nodeEnv: 'development',
        databaseName: 'crm_hrms_staging',
        options: { mode: 'seed', confirmed: true, runOrgWorkflow: false },
      }),
    ).toThrow(/crm_hrms_dev/i);
  });

  it('requires explicit --confirm for seed and cleanup, while allowing --dry-run without --confirm', () => {
    const unconfirmedSeed = parseSeedCliArgs([]);
    expect(() =>
      assertSafeSeedEnvironment({
        nodeEnv: 'development',
        databaseName: 'crm_hrms_dev',
        options: unconfirmedSeed,
      }),
    ).toThrow(/Explicit confirmation is required/);

    const unconfirmedCleanup = parseSeedCliArgs(['--cleanup']);
    expect(() =>
      assertSafeSeedEnvironment({
        nodeEnv: 'development',
        databaseName: 'crm_hrms_dev',
        options: unconfirmedCleanup,
      }),
    ).toThrow(/Explicit confirmation is required/);

    const dryRun = parseSeedCliArgs(['--dry-run']);
    expect(() =>
      assertSafeSeedEnvironment({
        nodeEnv: 'development',
        databaseName: 'crm_hrms_dev',
        options: dryRun,
      }),
    ).not.toThrow();

    const confirmed = parseSeedCliArgs(['--confirm']);
    expect(() =>
      assertSafeSeedEnvironment({
        nodeEnv: 'development',
        databaseName: 'crm_hrms_dev',
        options: confirmed,
      }),
    ).not.toThrow();
  });

  it('respects Dec 6 joining date, existing attendance/leave records, weekly offs, and chunks by maxConsecutiveDays', () => {
    const sundays = new Set([
      '2026-12-06',
      '2026-12-13',
      '2026-12-20',
      '2026-12-27',
    ]);
    const existingAttendanceDates = new Set([
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
    ]);
    const existingLeaveDates = new Set([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
    ]);

    const plan = planScenarioDates({
      joiningDateStr: '2026-12-06',
      weeklyOffDates: sundays,
      holidayDates: new Set(),
      existingAttendanceDates,
      existingLeaveDates,
      paidMaxConsecutiveDays: 5,
      unpaidMaxConsecutiveDays: 5,
    });

    expect(plan.preJoiningSkipped).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
    ]);
    expect(plan.weeklyOffOrHolidaySkipped).toEqual([
      '2026-12-06',
      '2026-12-13',
      '2026-12-20',
      '2026-12-27',
    ]);
    expect(plan.existingAttendanceSkipped).toEqual([
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
    ]);
    expect(plan.existingLeaveSkipped).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
    ]);
    expect(plan.paidLeaveChunksToCreate).toEqual([
      {
        startDate: '2026-12-19',
        endDate: '2026-12-19',
        dates: ['2026-12-19'],
      },
    ]);
    // Dec 21-26 is 6 working days; chunked cleanly to 5 + 1 when maxConsecutiveDays=5
    expect(plan.unpaidLeaveChunksToCreate).toEqual([
      {
        startDate: '2026-12-21',
        endDate: '2026-12-25',
        dates: [
          '2026-12-21',
          '2026-12-22',
          '2026-12-23',
          '2026-12-24',
          '2026-12-25',
        ],
      },
      {
        startDate: '2026-12-26',
        endDate: '2026-12-26',
        dates: ['2026-12-26'],
      },
    ]);
    expect(plan.presentAttendanceToCreate).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
    ]);
  });

  it('produces zero mutations on re-run once all working days are covered (idempotent)', () => {
    const sundays = new Set([
      '2026-12-06',
      '2026-12-13',
      '2026-12-20',
      '2026-12-27',
    ]);
    const allDates = enumerateCalendarDates('2026-12-06', '2026-12-31');
    const attendance = new Set(
      allDates.filter((d) => !sundays.has(d) && d <= '2026-12-13'),
    );
    const leaves = new Set(
      allDates.filter(
        (d) => !sundays.has(d) && d >= '2026-12-14' && d <= '2026-12-26',
      ),
    );
    for (const d of ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']) {
      attendance.add(d);
    }

    const plan = planScenarioDates({
      joiningDateStr: '2026-12-06',
      weeklyOffDates: sundays,
      holidayDates: new Set(),
      existingAttendanceDates: attendance,
      existingLeaveDates: leaves,
    });

    expect(plan.presentAttendanceToCreate).toEqual([]);
    expect(plan.paidLeaveChunksToCreate).toEqual([]);
    expect(plan.unpaidLeaveChunksToCreate).toEqual([]);
    expect(groupContiguousDates([])).toEqual([]);
    expect(
      getManifestFilePath('/repo', 'crm_hrms_dev').endsWith(
        'payroll-test-emp0030-crm_hrms_dev.manifest.json',
      ),
    ).toBe(true);
    expect(
      createEmptyManifest({
        databaseName: 'crm_hrms_dev',
        employeeId: 'e1',
        periodId: 'p1',
      }).employeeCode,
    ).toBe('EMP-0030');
  });

  it('includes December 1-5 working days when dateOfJoining is 2026-12-01 and protects against duplicates', () => {
    const sundays = new Set([
      '2026-12-06',
      '2026-12-13',
      '2026-12-20',
      '2026-12-27',
    ]);
    const existingAttendanceDates = new Set([
      '2026-12-03',
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
    ]);
    const existingLeaveDates = new Set([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
    ]);

    const plan = planScenarioDates({
      joiningDateStr: '2026-12-01',
      weeklyOffDates: sundays,
      holidayDates: new Set(),
      existingAttendanceDates,
      existingLeaveDates,
      paidMaxConsecutiveDays: 5,
      unpaidMaxConsecutiveDays: 5,
    });

    expect(plan.preJoiningSkipped).toEqual([]);
    expect(plan.existingAttendanceSkipped).toContain('2026-12-03');
    expect(plan.presentAttendanceToCreate).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-04',
      '2026-12-05',
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
    ]);
    expect(plan.paidLeaveChunksToCreate).toEqual([
      {
        startDate: '2026-12-19',
        endDate: '2026-12-19',
        dates: ['2026-12-19'],
      },
    ]);
    expect(plan.unpaidLeaveChunksToCreate.flatMap((c) => c.dates)).toEqual([
      '2026-12-21',
      '2026-12-22',
      '2026-12-23',
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
    ]);
  });

  it('persists manifest immediately after applyLeave before approveLeave fails and cleans up the PENDING request idempotently', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'emp0030-seed-test-'));
    const manifestPath = path.join(tmpDir, 'manifest.json');

    try {
      const balanceState: BalanceSnapshot = {
        _id: fakeId('bal1'),
        allocatedDays: 12,
        usedDays: 5,
        pendingDays: 0,
        availableBalance: 7,
      };
      const dbRequests = new Map<string, { status: string }>();
      const dbTransactions = new Map<string, { referenceId: string }>();
      const manifest = createEmptyManifest({
        databaseName: 'crm_hrms_dev',
        employeeId: 'emp1',
        periodId: 'period1',
      });

      const persistSnapshots: PayrollSeedManifest[] = [];
      let approveAttemptedAfterPersist = false;

      await expect(
        applyAndApproveChunkWithManifest({
          employeeUserId: fakeId('user1'),
          actorUserId: fakeId('actor1'),
          leaveTypeId: fakeId('lt1'),
          leaveTypeCode: 'CL',
          targetYear: 2026,
          label: 'Paid Leave',
          chunk: {
            startDate: '2026-12-19',
            endDate: '2026-12-19',
            dates: ['2026-12-19'],
          },
          marker: '[TEST_SEED:EMP-0030:PR-2026-12]',
          clientMeta: { ipAddress: '127.0.0.1', userAgent: 'jest' },
          manifest,
          persistManifest: () => {
            saveManifest(manifestPath, manifest);
            persistSnapshots.push(
              JSON.parse(JSON.stringify(manifest)) as PayrollSeedManifest,
            );
          },
          findBalance: () => Promise.resolve({ ...balanceState }),
          applyLeave: () => {
            dbRequests.set('req-pending-1', { status: 'PENDING' });
            dbTransactions.set('tx-res-1', { referenceId: 'req-pending-1' });
            balanceState.pendingDays += 1;
            balanceState.availableBalance -= 1;
            return Promise.resolve({ _id: fakeId('req-pending-1') });
          },
          approveLeave: () => {
            // Manifest must ALREADY be persisted on disk before approveLeave executes
            const onDisk = loadManifest(manifestPath);
            approveAttemptedAfterPersist =
              onDisk?.createdLeaveRequestIds.includes('req-pending-1') ?? false;
            return Promise.reject(new Error('Simulated approval failure'));
          },
          findLinkedTransactions: () =>
            Promise.resolve([{ _id: fakeId('tx-res-1') }]),
          findLinkedAttendances: () => Promise.resolve([]),
        }),
      ).rejects.toThrow('Simulated approval failure');

      expect(approveAttemptedAfterPersist).toBe(true);
      expect(persistSnapshots).toHaveLength(1);
      const persistedAfterApply = loadManifest(manifestPath);
      expect(persistedAfterApply).not.toBeNull();
      expect(persistedAfterApply?.createdLeaveRequestIds).toEqual([
        'req-pending-1',
      ]);
      expect(persistedAfterApply?.createdLeaveTransactionIds).toEqual([
        'tx-res-1',
      ]);
      expect(persistedAfterApply?.balanceMutations).toEqual([
        {
          balanceId: 'bal1',
          leaveTypeId: 'lt1',
          leaveTypeCode: 'CL',
          year: 2026,
          createdNewDocument: false,
          deltaAllocatedDays: 0,
          deltaUsedDays: 0,
          deltaPendingDays: 1,
          deltaAvailableBalance: -1,
        },
      ]);

      // Clean up the orphaned PENDING request from the persisted manifest
      const restoreCalls: Array<{
        id: string;
        inc: {
          allocatedDays: number;
          usedDays: number;
          pendingDays: number;
          availableBalance: number;
        };
      }> = [];

      const runCleanupCall = (targetManifest: PayrollSeedManifest) =>
        executeManifestCleanup<unknown, string>({
          manifest: targetManifest,
          toObjectId: (id) => id,
          runInTransaction: async (fn) => {
            await fn('mock-session');
          },
          deletePayslipsByIds: () => Promise.resolve({ deletedCount: 0 }),
          deletePayrollRecordsByIds: () => Promise.resolve({ deletedCount: 0 }),
          deleteAttendanceByIds: () => Promise.resolve({ deletedCount: 0 }),
          deleteLeaveTransactionsByIds: (ids) => {
            let deletedCount = 0;
            for (const id of ids) {
              if (dbTransactions.delete(id)) deletedCount++;
            }
            return Promise.resolve({ deletedCount });
          },
          deleteLeaveRequestsByIds: (ids) => {
            let deletedCount = 0;
            for (const id of ids) {
              if (dbRequests.delete(id)) deletedCount++;
            }
            return Promise.resolve({ deletedCount });
          },
          deleteLeaveBalanceById: () => Promise.resolve({ deletedCount: 0 }),
          restoreLeaveBalanceById: (id, inc) => {
            restoreCalls.push({ id, inc });
            balanceState.allocatedDays += inc.allocatedDays;
            balanceState.usedDays += inc.usedDays;
            balanceState.pendingDays += inc.pendingDays;
            balanceState.availableBalance += inc.availableBalance;
            return Promise.resolve({ modifiedCount: 1 });
          },
          removeManifestFile: () => {
            if (fs.existsSync(manifestPath)) {
              fs.unlinkSync(manifestPath);
            }
          },
        });

      const firstCounts = await runCleanupCall(persistedAfterApply!);
      expect(firstCounts.deletedLeaveRequests).toBe(1);
      expect(firstCounts.deletedLeaveTransactions).toBe(1);
      expect(firstCounts.restoredBalances).toBe(1);
      expect(dbRequests.size).toBe(0);
      expect(dbTransactions.size).toBe(0);
      expect(balanceState).toMatchObject({
        allocatedDays: 12,
        usedDays: 5,
        pendingDays: 0,
        availableBalance: 7,
      });
      expect(fs.existsSync(manifestPath)).toBe(false);

      // Re-running cleanup even with the same manifest object must not restore balances twice
      const rerunCounts = await runCleanupCall(persistedAfterApply!);
      expect(rerunCounts.restoredBalances).toBe(0);
      expect(restoreCalls).toHaveLength(1);
      expect(balanceState).toMatchObject({
        allocatedDays: 12,
        usedDays: 5,
        pendingDays: 0,
        availableBalance: 7,
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('tracks full apply+approve flow in manifest and restores exact balance on cleanup', async () => {
    const balanceState: BalanceSnapshot = {
      _id: fakeId('bal-cl'),
      allocatedDays: 12,
      usedDays: 5,
      pendingDays: 0,
      availableBalance: 7,
    };
    const dbRequests = new Map<string, { status: string }>();
    const dbTransactions = new Map<string, { type: string }>();
    const dbAttendances = new Map<string, { status: string }>();

    const manifest = createEmptyManifest({
      databaseName: 'crm_hrms_dev',
      employeeId: 'emp1',
      periodId: 'period1',
    });

    await applyAndApproveChunkWithManifest({
      employeeUserId: fakeId('user1'),
      actorUserId: fakeId('actor1'),
      leaveTypeId: fakeId('lt-cl'),
      leaveTypeCode: 'CL',
      targetYear: 2026,
      label: 'Paid Leave',
      chunk: {
        startDate: '2026-12-19',
        endDate: '2026-12-19',
        dates: ['2026-12-19'],
      },
      marker: '[TEST_SEED:EMP-0030:PR-2026-12]',
      clientMeta: { ipAddress: '127.0.0.1', userAgent: 'jest' },
      manifest,
      persistManifest: () => undefined,
      findBalance: () => Promise.resolve({ ...balanceState }),
      applyLeave: () => {
        dbRequests.set('req-1', { status: 'PENDING' });
        dbTransactions.set('tx-res-1', { type: 'RESERVATION' });
        balanceState.pendingDays += 1;
        balanceState.availableBalance -= 1;
        return Promise.resolve({ _id: fakeId('req-1') });
      },
      approveLeave: () => {
        dbRequests.set('req-1', { status: 'APPROVED' });
        dbTransactions.set('tx-debit-1', { type: 'APPROVAL_DEBIT' });
        dbAttendances.set('att-onleave-1', { status: 'ON_LEAVE' });
        balanceState.pendingDays -= 1;
        balanceState.usedDays += 1;
        return Promise.resolve();
      },
      findLinkedTransactions: () =>
        Promise.resolve(
          Array.from(dbTransactions.keys()).map((id) => ({ _id: fakeId(id) })),
        ),
      findLinkedAttendances: () =>
        Promise.resolve(
          Array.from(dbAttendances.keys()).map((id) => ({ _id: fakeId(id) })),
        ),
    });

    expect(manifest.createdLeaveRequestIds).toEqual(['req-1']);
    expect(manifest.createdLeaveTransactionIds).toEqual([
      'tx-res-1',
      'tx-debit-1',
    ]);
    expect(manifest.createdAttendanceIds).toEqual(['att-onleave-1']);
    expect(balanceState).toMatchObject({
      allocatedDays: 12,
      usedDays: 6,
      pendingDays: 0,
      availableBalance: 6,
    });

    let manifestRemoved = false;
    const cleanupCounts = await executeManifestCleanup<unknown, string>({
      manifest,
      toObjectId: (id) => id,
      runInTransaction: async (fn) => {
        await fn('mock-session');
      },
      deletePayslipsByIds: () => Promise.resolve({ deletedCount: 0 }),
      deletePayrollRecordsByIds: () => Promise.resolve({ deletedCount: 0 }),
      deleteAttendanceByIds: (ids) => {
        let deletedCount = 0;
        for (const id of ids) {
          if (dbAttendances.delete(id)) deletedCount++;
        }
        return Promise.resolve({ deletedCount });
      },
      deleteLeaveTransactionsByIds: (ids) => {
        let deletedCount = 0;
        for (const id of ids) {
          if (dbTransactions.delete(id)) deletedCount++;
        }
        return Promise.resolve({ deletedCount });
      },
      deleteLeaveRequestsByIds: (ids) => {
        let deletedCount = 0;
        for (const id of ids) {
          if (dbRequests.delete(id)) deletedCount++;
        }
        return Promise.resolve({ deletedCount });
      },
      deleteLeaveBalanceById: () => Promise.resolve({ deletedCount: 0 }),
      restoreLeaveBalanceById: (_id, inc) => {
        balanceState.allocatedDays += inc.allocatedDays;
        balanceState.usedDays += inc.usedDays;
        balanceState.pendingDays += inc.pendingDays;
        balanceState.availableBalance += inc.availableBalance;
        return Promise.resolve({ modifiedCount: 1 });
      },
      removeManifestFile: () => {
        manifestRemoved = true;
      },
    });

    expect(cleanupCounts).toMatchObject({
      deletedAttendance: 1,
      deletedLeaveRequests: 1,
      deletedLeaveTransactions: 2,
      restoredBalances: 2,
    });
    expect(manifestRemoved).toBe(true);
    expect(dbAttendances.size).toBe(0);
    expect(dbRequests.size).toBe(0);
    expect(dbTransactions.size).toBe(0);
    expect(balanceState).toMatchObject({
      allocatedDays: 12,
      usedDays: 5,
      pendingDays: 0,
      availableBalance: 7,
    });
  });
});
