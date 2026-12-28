import {
  assertStrictDevSeedEnvironment,
  computeHalfDayEndTime,
  DECEMBER_2026_SCENARIO_CATALOG,
  planEmployeeDecember1To7Scenario,
} from './payroll-test-data-all-dev.helpers';

describe('payroll-test-data-all-dev helpers', () => {
  it('enforces NODE_ENV=development, crm_hrms_dev database, and --confirm for writes', () => {
    expect(() =>
      assertStrictDevSeedEnvironment({
        nodeEnv: 'production',
        databaseName: 'crm_hrms_dev',
        options: { mode: 'seed', confirmed: true },
      }),
    ).toThrow(/development/);

    expect(() =>
      assertStrictDevSeedEnvironment({
        nodeEnv: 'test',
        databaseName: 'crm_hrms_dev',
        options: { mode: 'seed', confirmed: true },
      }),
    ).toThrow(/development/);

    expect(() =>
      assertStrictDevSeedEnvironment({
        nodeEnv: 'development',
        databaseName: 'crm_hrms_prod',
        options: { mode: 'seed', confirmed: true },
      }),
    ).toThrow(/protected database/i);

    expect(() =>
      assertStrictDevSeedEnvironment({
        nodeEnv: 'development',
        databaseName: 'crm_hrms_dev',
        options: { mode: 'seed', confirmed: false },
      }),
    ).toThrow(/--confirm/);

    expect(() =>
      assertStrictDevSeedEnvironment({
        nodeEnv: 'development',
        databaseName: 'crm_hrms_dev',
        options: { mode: 'dry-run', confirmed: false },
      }),
    ).not.toThrow();
  });

  it('computes valid half-day end times inside [minWorkMinutesForHalfDay, minWorkMinutesForFullDay - 1]', () => {
    const gen001 = computeHalfDayEndTime({
      startTime: '09:00',
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
    });
    expect(gen001).toEqual({ checkOutTime: '13:30', plannedMinutes: 270 });

    const gen01 = computeHalfDayEndTime({
      startTime: '10:00',
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 45,
    });
    expect(gen01).toEqual({ checkOutTime: '14:30', plannedMinutes: 270 });
  });

  it('reuses Dec 5 ABSENT, excludes Dec 6 weekly off, creates no future attendance, and leaves EMP-0030 untouched', () => {
    const weeklyOffs = new Set(['2026-12-06']);
    const holidays = new Set<string>();
    const existingDec5 = new Set(['2026-12-05']);

    const plan16 = planEmployeeDecember1To7Scenario({
      employeeCode: 'EMP-0016',
      joiningDateStr: '2024-01-01',
      maxAllowedDateStr: '2026-12-07',
      weeklyOffDates: weeklyOffs,
      holidayDates: holidays,
      existingAttendanceDates: existingDec5,
      existingLeaveDates: new Set(),
      hasLinkedUser: false,
    });
    expect(plan16.presentToCreate).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-07',
    ]);
    expect(plan16.absentToCreate).toEqual([]);
    expect(plan16.leaveChunksToCreate).toEqual([]);
    expect(plan16.existingAttendanceReused).toEqual(['2026-12-05']);
    expect(plan16.weeklyOffDatesSkipped).toEqual(['2026-12-06']);

    const plan14 = planEmployeeDecember1To7Scenario({
      employeeCode: 'EMP-0014',
      joiningDateStr: '2026-11-27',
      maxAllowedDateStr: '2026-12-07',
      weeklyOffDates: weeklyOffs,
      holidayDates: holidays,
      existingAttendanceDates: existingDec5,
      existingLeaveDates: new Set(),
      hasLinkedUser: true,
    });
    expect(plan14.presentToCreate).toEqual(['2026-12-01', '2026-12-07']);
    expect(plan14.halfDayToCreate).toEqual(['2026-12-02']);
    expect(plan14.absentToCreate).toEqual([]);
    expect(plan14.leaveChunksToCreate.map((c) => c.dates)).toEqual([
      ['2026-12-03'],
      ['2026-12-04'],
    ]);

    const plan30 = planEmployeeDecember1To7Scenario({
      employeeCode: 'EMP-0030',
      joiningDateStr: '2026-12-01',
      maxAllowedDateStr: '2026-12-07',
      weeklyOffDates: weeklyOffs,
      holidayDates: holidays,
      existingAttendanceDates: new Set(['2026-12-01', '2026-12-02']),
      existingLeaveDates: new Set(['2026-12-14']),
      hasLinkedUser: true,
    });
    expect(plan30.presentToCreate).toEqual([]);
    expect(plan30.absentToCreate).toEqual([]);
    expect(plan30.halfDayToCreate).toEqual([]);
    expect(plan30.leaveChunksToCreate).toEqual([]);
  });

  it('keeps EMP-0016 and EMP-0017 strictly attendance-only', () => {
    expect(DECEMBER_2026_SCENARIO_CATALOG['EMP-0016'].leaveSpecs).toEqual([]);
    expect(DECEMBER_2026_SCENARIO_CATALOG['EMP-0017'].leaveSpecs).toEqual([]);
  });
});
