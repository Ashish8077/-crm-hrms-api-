import {
  AttendanceCalculationUtil,
  ShiftCalculationParams,
} from './attendance-calculation.util';
import { AttendanceStatus, BreakType } from '../constants/attendance.constant';

describe('AttendanceCalculationUtil', () => {
  const standardShift: ShiftCalculationParams = {
    startTime: '09:00',
    endTime: '18:00',
    isOvernight: false,
    gracePeriodMinutes: 15,
    minWorkMinutesForFullDay: 480, // 8 hours
    minWorkMinutesForHalfDay: 240, // 4 hours
    overtimeThresholdMinutes: 480,
  };

  const overnightShift: ShiftCalculationParams = {
    startTime: '22:00',
    endTime: '06:00',
    isOvernight: true,
    gracePeriodMinutes: 15,
    minWorkMinutesForFullDay: 480,
    minWorkMinutesForHalfDay: 240,
    overtimeThresholdMinutes: 480,
  };

  describe('getAttendanceDateString and getNormalizedDate', () => {
    it('should format date using default Asia/Kolkata timezone', () => {
      // 2026-10-15 09:30 AM IST is 04:00 AM UTC
      const date = new Date('2026-10-15T04:00:00.000Z');
      const dateStr = AttendanceCalculationUtil.getAttendanceDateString(date);
      expect(dateStr).toBe('2026-10-15');
    });

    it('should correctly handle midnight/date boundary in Asia/Kolkata', () => {
      // 23:59:59 IST on 2026-10-21 is 18:29:59 UTC
      const beforeMidnight = new Date('2026-10-21T18:29:59.000Z');
      expect(
        AttendanceCalculationUtil.getAttendanceDateString(beforeMidnight),
      ).toBe('2026-10-21');

      // 00:00:00 IST on 2026-10-22 is 18:30:00 UTC
      const atMidnight = new Date('2026-10-21T18:30:00.000Z');
      expect(
        AttendanceCalculationUtil.getAttendanceDateString(atMidnight),
      ).toBe('2026-10-22');
    });

    it('should create normalized midnight Date object in Asia/Kolkata', () => {
      const norm = AttendanceCalculationUtil.getNormalizedDate('2026-10-15');
      expect(norm.toISOString()).toBe('2026-10-14T18:30:00.000Z');
      expect(AttendanceCalculationUtil.formatZonedISO(norm)).toBe(
        '2026-10-15T00:00:00.000+05:30',
      );
    });

    describe('TC-07 — Date/timezone boundary', () => {
      it('should roll over attendance date at exactly 00:00:00 IST, even while server UTC is still previous day', () => {
        // 23:59:59 IST on 2026-10-21 is 18:29:59 UTC
        const beforeMidnight = new Date('2026-10-21T18:29:59.000Z');
        // 00:00:00 IST on 2026-10-22 is 18:30:00 UTC (still 2026-10-21 in UTC!)
        const atMidnight = new Date('2026-10-21T18:30:00.000Z');

        // Verify server UTC date would blindly say 2026-10-21 for both
        expect(beforeMidnight.toISOString().slice(0, 10)).toBe('2026-10-21');
        expect(atMidnight.toISOString().slice(0, 10)).toBe('2026-10-21');

        // Verify configured timezone correctly determines business date
        expect(
          AttendanceCalculationUtil.getAttendanceDateString(beforeMidnight),
        ).toBe('2026-10-21');
        expect(
          AttendanceCalculationUtil.getAttendanceDateString(atMidnight),
        ).toBe('2026-10-22');
      });

      it('should not roll over at 00:00:00 UTC when configured timezone has already rolled over hours earlier', () => {
        // 23:59:59 UTC on 2026-10-21 -> 05:29:59 IST on 2026-10-22
        const utcBeforeMidnight = new Date('2026-10-21T23:59:59.000Z');
        // 00:00:00 UTC on 2026-10-22 -> 05:30:00 IST on 2026-10-22
        const utcAtMidnight = new Date('2026-10-22T00:00:00.000Z');

        // UTC date changes here
        expect(utcBeforeMidnight.toISOString().slice(0, 10)).toBe('2026-10-21');
        expect(utcAtMidnight.toISOString().slice(0, 10)).toBe('2026-10-22');

        // But in Asia/Kolkata, BOTH are already 2026-10-22!
        expect(
          AttendanceCalculationUtil.getAttendanceDateString(utcBeforeMidnight),
        ).toBe('2026-10-22');
        expect(
          AttendanceCalculationUtil.getAttendanceDateString(utcAtMidnight),
        ).toBe('2026-10-22');
      });

      it('should accurately respect any configured organization/employee timezone at boundary', () => {
        // America/New_York (EDT, UTC-4): midnight occurs at 04:00:00 UTC
        const nyBeforeMidnight = new Date('2026-10-22T03:59:59.000Z'); // 23:59:59 EDT
        const nyAtMidnight = new Date('2026-10-22T04:00:00.000Z'); // 00:00:00 EDT

        expect(
          AttendanceCalculationUtil.getAttendanceDateString(
            nyBeforeMidnight,
            'America/New_York',
          ),
        ).toBe('2026-10-21');
        expect(
          AttendanceCalculationUtil.getAttendanceDateString(
            nyAtMidnight,
            'America/New_York',
          ),
        ).toBe('2026-10-22');

        // Asia/Tokyo (JST, UTC+9): midnight occurs at 15:00:00 UTC
        const tokyoBeforeMidnight = new Date('2026-10-21T14:59:59.000Z'); // 23:59:59 JST
        const tokyoAtMidnight = new Date('2026-10-21T15:00:00.000Z'); // 00:00:00 JST

        expect(
          AttendanceCalculationUtil.getAttendanceDateString(
            tokyoBeforeMidnight,
            'Asia/Tokyo',
          ),
        ).toBe('2026-10-21');
        expect(
          AttendanceCalculationUtil.getAttendanceDateString(
            tokyoAtMidnight,
            'Asia/Tokyo',
          ),
        ).toBe('2026-10-22');
      });
    });
  });

  describe('parseZonedDateTime', () => {
    it('should parse 09:00 in Asia/Kolkata into exact UTC timestamp', () => {
      // 09:00 IST is 03:30 UTC
      const date = AttendanceCalculationUtil.parseZonedDateTime(
        '2026-10-15',
        '09:00',
      );
      expect(date.toISOString()).toBe('2026-10-15T03:30:00.000Z');
    });

    it('should parse 22:00 in Asia/Kolkata into exact UTC timestamp', () => {
      // 22:00 IST is 16:30 UTC
      const date = AttendanceCalculationUtil.parseZonedDateTime(
        '2026-10-15',
        '22:00',
      );
      expect(date.toISOString()).toBe('2026-10-15T16:30:00.000Z');
    });
  });

  describe('getNextDateString', () => {
    it('should advance regular day', () => {
      expect(AttendanceCalculationUtil.getNextDateString('2026-10-15')).toBe(
        '2026-10-16',
      );
    });

    it('should advance across month boundary', () => {
      expect(AttendanceCalculationUtil.getNextDateString('2026-10-31')).toBe(
        '2026-11-01',
      );
    });

    it('should advance across year boundary', () => {
      expect(AttendanceCalculationUtil.getNextDateString('2026-12-31')).toBe(
        '2027-01-01',
      );
    });

    it('should correctly handle leap years', () => {
      expect(AttendanceCalculationUtil.getNextDateString('2024-02-28')).toBe(
        '2024-02-29',
      );
      expect(AttendanceCalculationUtil.getNextDateString('2024-02-29')).toBe(
        '2024-03-01',
      );
    });
  });

  describe('getPreviousDateString', () => {
    it('should retreat regular day', () => {
      expect(
        AttendanceCalculationUtil.getPreviousDateString('2026-10-16'),
      ).toBe('2026-10-15');
    });

    it('should retreat across month boundary', () => {
      expect(
        AttendanceCalculationUtil.getPreviousDateString('2026-11-01'),
      ).toBe('2026-10-31');
    });

    it('should retreat across year boundary', () => {
      expect(
        AttendanceCalculationUtil.getPreviousDateString('2027-01-01'),
      ).toBe('2026-12-31');
    });

    it('should correctly handle leap years', () => {
      expect(
        AttendanceCalculationUtil.getPreviousDateString('2024-03-01'),
      ).toBe('2024-02-29');
      expect(
        AttendanceCalculationUtil.getPreviousDateString('2024-02-29'),
      ).toBe('2024-02-28');
    });
  });

  describe('getShiftWindow', () => {
    it('should correctly build same-day shift window for standard shift in Asia/Kolkata', () => {
      const window = AttendanceCalculationUtil.getShiftWindow(
        '2026-10-15',
        standardShift,
      );
      // 09:00 IST -> 03:30 UTC
      expect(window.shiftStart.toISOString()).toBe('2026-10-15T03:30:00.000Z');
      // 18:00 IST -> 12:30 UTC
      expect(window.shiftEnd.toISOString()).toBe('2026-10-15T12:30:00.000Z');
      // 09:15 IST -> 03:45 UTC
      expect(window.gracePeriodEnd.toISOString()).toBe(
        '2026-10-15T03:45:00.000Z',
      );
    });

    it('should correctly build next-day end date for overnight shift in Asia/Kolkata', () => {
      const window = AttendanceCalculationUtil.getShiftWindow(
        '2026-10-15',
        overnightShift,
      );
      // 22:00 IST -> 16:30 UTC on 2026-10-15
      expect(window.shiftStart.toISOString()).toBe('2026-10-15T16:30:00.000Z');
      // 06:00 IST -> 00:30 UTC on 2026-10-16
      expect(window.shiftEnd.toISOString()).toBe('2026-10-16T00:30:00.000Z');
      // 22:15 IST -> 16:45 UTC on 2026-10-15
      expect(window.gracePeriodEnd.toISOString()).toBe(
        '2026-10-15T16:45:00.000Z',
      );

      // Duration: 8 hours
      const durationMs =
        window.shiftEnd.getTime() - window.shiftStart.getTime();
      expect(durationMs / (60 * 60 * 1000)).toBe(8);
    });

    it('should correctly handle overnight shift crossing month boundary', () => {
      const window = AttendanceCalculationUtil.getShiftWindow(
        '2026-10-31',
        overnightShift,
      );
      expect(window.shiftStart.toISOString()).toBe('2026-10-31T16:30:00.000Z');
      expect(window.shiftEnd.toISOString()).toBe('2026-11-01T00:30:00.000Z');
    });

    it('should correctly handle overnight shift crossing year boundary', () => {
      const window = AttendanceCalculationUtil.getShiftWindow(
        '2026-12-31',
        overnightShift,
      );
      expect(window.shiftStart.toISOString()).toBe('2026-12-31T16:30:00.000Z');
      expect(window.shiftEnd.toISOString()).toBe('2027-01-01T00:30:00.000Z');
    });
  });

  describe('calculateLate', () => {
    const window = AttendanceCalculationUtil.getShiftWindow(
      '2026-10-15',
      standardShift,
    );

    it('should not mark late if checked in on time', () => {
      // 08:58 IST -> 03:28 UTC
      const checkIn = new Date('2026-10-15T03:28:00.000Z');
      const result = AttendanceCalculationUtil.calculateLate(checkIn, window);
      expect(result.isLate).toBe(false);
      expect(result.lateMinutes).toBe(0);
    });

    it('should not mark late if checked in exactly at grace period boundary', () => {
      // 09:15:00 IST -> 03:45:00 UTC
      const checkIn = new Date('2026-10-15T03:45:00.000Z');
      const result = AttendanceCalculationUtil.calculateLate(checkIn, window);
      expect(result.isLate).toBe(false);
      expect(result.lateMinutes).toBe(0);
    });

    it('should mark late with 0 completed whole minutes under floor policy when checked in 1 second after grace period boundary', () => {
      // 09:15:01 IST -> 03:45:01 UTC
      // Grace period (09:15:00) exceeded by 1s -> floor policy records 0 completed whole late minutes
      const checkIn = new Date('2026-10-15T03:45:01.000Z');
      const result = AttendanceCalculationUtil.calculateLate(checkIn, window);
      expect(result.isLate).toBe(true);
      expect(result.lateMinutes).toBe(0);
    });

    it('should calculate grace-adjusted late minutes beyond gracePeriodEnd', () => {
      // 09:20:00 IST -> 03:50:00 UTC (5 minutes beyond 09:15 grace end)
      const checkIn = new Date('2026-10-15T03:50:00.000Z');
      const result = AttendanceCalculationUtil.calculateLate(checkIn, window);
      expect(result.isLate).toBe(true);
      expect(result.lateMinutes).toBe(5);
    });

    it('should calculate 154 grace-adjusted floor minutes for 11:49:15 check-in (09:15 grace end)', () => {
      // 11:49:15 IST -> 06:19:15 UTC
      // 11:49:15 - 09:15:00 = 2 hours 34 minutes 15 seconds = 154m 15s -> floor -> 154
      const checkIn = new Date('2026-10-15T06:19:15.000Z');
      const result = AttendanceCalculationUtil.calculateLate(checkIn, window);
      expect(result.isLate).toBe(true);
      expect(result.lateMinutes).toBe(154);
    });

    it('should still support legacy shift-start threshold model when deductGracePeriod is explicitly false', () => {
      // 09:20:00 IST -> 03:50:00 UTC without deducting grace: 09:20 - 09:00 = 20m
      const checkIn = new Date('2026-10-15T03:50:00.000Z');
      const result = AttendanceCalculationUtil.calculateLate(
        checkIn,
        window,
        false,
      );
      expect(result.isLate).toBe(true);
      expect(result.lateMinutes).toBe(20);
    });

    it('should correctly calculate grace-adjusted late minutes for overnight shifts', () => {
      const nightWindow = AttendanceCalculationUtil.getShiftWindow(
        '2026-10-15',
        overnightShift,
      );
      // Shift starts 22:00 IST (16:30 UTC), grace ends 22:15 IST (16:45 UTC)
      // Check in at 22:30 IST (17:00 UTC) -> 15 mins past grace end
      const checkIn = new Date('2026-10-15T17:00:00.000Z');
      const result = AttendanceCalculationUtil.calculateLate(
        checkIn,
        nightWindow,
      );
      expect(result.isLate).toBe(true);
      expect(result.lateMinutes).toBe(15);
    });

    it('should calculate 11 grace-adjusted floor minutes for 10:26:50 check-in (10:00 start, 15m grace)', () => {
      const tenAmShift: ShiftCalculationParams = {
        ...standardShift,
        startTime: '10:00',
        endTime: '19:00',
        gracePeriodMinutes: 15,
      };
      const tenAmWindow = AttendanceCalculationUtil.getShiftWindow(
        '2026-10-27',
        tenAmShift,
      );
      // 10:26:50.574 IST -> 04:56:50.574 UTC
      const checkIn = new Date('2026-10-27T04:56:50.574Z');
      const result = AttendanceCalculationUtil.calculateLate(
        checkIn,
        tenAmWindow,
      );
      expect(result.isLate).toBe(true);
      // 10:26:50.574 - 10:15:00 = 11m 50.574s -> floor -> 11 late minutes
      expect(result.lateMinutes).toBe(11);
    });

    describe('TC-06 — Check-in around shift boundaries', () => {
      // Standard shift: 09:00 - 18:00 IST (03:30 - 12:30 UTC), 15m grace (ends 09:15:00 IST -> 03:45:00 UTC)
      const shiftWin = AttendanceCalculationUtil.getShiftWindow(
        '2026-10-15',
        standardShift,
      );

      it('1. exact shift start (09:00:00 IST / 03:30:00 UTC)', () => {
        const checkIn = new Date('2026-10-15T03:30:00.000Z');
        const result = AttendanceCalculationUtil.calculateLate(
          checkIn,
          shiftWin,
        );
        expect(result.isLate).toBe(false);
        expect(result.lateMinutes).toBe(0);
      });

      it('2. 1 second before shift start (08:59:59 IST / 03:29:59 UTC)', () => {
        const checkIn = new Date('2026-10-15T03:29:59.000Z');
        const result = AttendanceCalculationUtil.calculateLate(
          checkIn,
          shiftWin,
        );
        expect(result.isLate).toBe(false);
        expect(result.lateMinutes).toBe(0);
      });

      it('3. 1 second after shift start (09:00:01 IST / 03:30:01 UTC) - within grace period', () => {
        const checkIn = new Date('2026-10-15T03:30:01.000Z');
        const result = AttendanceCalculationUtil.calculateLate(
          checkIn,
          shiftWin,
        );
        expect(result.isLate).toBe(false);
        expect(result.lateMinutes).toBe(0);
      });

      it('4. maximum allowed late boundary (09:15:00 IST / 03:45:00 UTC)', () => {
        const checkIn = new Date('2026-10-15T03:45:00.000Z');
        const result = AttendanceCalculationUtil.calculateLate(
          checkIn,
          shiftWin,
        );
        expect(result.isLate).toBe(false);
        expect(result.lateMinutes).toBe(0);
      });

      it('5. beyond late boundary (09:15:01 IST / 03:45:01 UTC) - marked late with 0 completed whole minutes under floor policy', () => {
        const checkIn = new Date('2026-10-15T03:45:01.000Z');
        const result = AttendanceCalculationUtil.calculateLate(
          checkIn,
          shiftWin,
        );
        expect(result.isLate).toBe(true);
        expect(result.lateMinutes).toBe(0);
      });

      it('5b. beyond late boundary (09:20:00 IST / 03:50:00 UTC) - 5 minutes late beyond grace end', () => {
        const checkIn = new Date('2026-10-15T03:50:00.000Z');
        const result = AttendanceCalculationUtil.calculateLate(
          checkIn,
          shiftWin,
        );
        expect(result.isLate).toBe(true);
        expect(result.lateMinutes).toBe(5);
      });

      it('should respect dynamic configuration if gracePeriodMinutes is 0', () => {
        const strictShift = { ...standardShift, gracePeriodMinutes: 0 };
        const strictWin = AttendanceCalculationUtil.getShiftWindow(
          '2026-10-15',
          strictShift,
        );

        // Exact start: not late
        expect(
          AttendanceCalculationUtil.calculateLate(
            new Date('2026-10-15T03:30:00.000Z'),
            strictWin,
          ),
        ).toEqual({ isLate: false, lateMinutes: 0 });

        // 1s before start: not late
        expect(
          AttendanceCalculationUtil.calculateLate(
            new Date('2026-10-15T03:29:59.000Z'),
            strictWin,
          ),
        ).toEqual({ isLate: false, lateMinutes: 0 });

        // 1s after start: marked late immediately with 0 completed whole minutes under floor policy
        expect(
          AttendanceCalculationUtil.calculateLate(
            new Date('2026-10-15T03:30:01.000Z'),
            strictWin,
          ),
        ).toEqual({ isLate: true, lateMinutes: 0 });

        // 5m after start: 5 late minutes
        expect(
          AttendanceCalculationUtil.calculateLate(
            new Date('2026-10-15T03:35:00.000Z'),
            strictWin,
          ),
        ).toEqual({ isLate: true, lateMinutes: 5 });
      });
    });
  });

  describe('calculateEarlyDeparture', () => {
    const window = AttendanceCalculationUtil.getShiftWindow(
      '2026-10-15',
      standardShift,
    );

    it('should mark early departure if leaving before shift end', () => {
      // Shift ends 18:00 IST (12:30 UTC). Leaving 17:30 IST (12:00 UTC) -> 30 mins early
      const checkOut = new Date('2026-10-15T12:00:00.000Z');
      const result = AttendanceCalculationUtil.calculateEarlyDeparture(
        checkOut,
        window,
      );
      expect(result.isEarlyDeparture).toBe(true);
      expect(result.earlyDepartureMinutes).toBe(30);
    });

    it('should not mark early departure if leaving at exact shift end', () => {
      // 18:00:00 IST -> 12:30:00 UTC
      const checkOut = new Date('2026-10-15T12:30:00.000Z');
      const result = AttendanceCalculationUtil.calculateEarlyDeparture(
        checkOut,
        window,
      );
      expect(result.isEarlyDeparture).toBe(false);
      expect(result.earlyDepartureMinutes).toBe(0);
    });

    it('should not mark early departure if leaving after shift end', () => {
      // 18:05:00 IST -> 12:35:00 UTC
      const checkOut = new Date('2026-10-15T12:35:00.000Z');
      const result = AttendanceCalculationUtil.calculateEarlyDeparture(
        checkOut,
        window,
      );
      expect(result.isEarlyDeparture).toBe(false);
      expect(result.earlyDepartureMinutes).toBe(0);
    });

    it('should correctly calculate early departure for overnight shift across midnight', () => {
      const nightWindow = AttendanceCalculationUtil.getShiftWindow(
        '2026-10-15',
        overnightShift,
      );
      // Shift ends 06:00 IST on 2026-10-16 (00:30 UTC on 2026-10-16)
      // Leaving 05:45 IST on 2026-10-16 (00:15 UTC on 2026-10-16) -> 15 mins early
      const checkOut = new Date('2026-10-16T00:15:00.000Z');
      const result = AttendanceCalculationUtil.calculateEarlyDeparture(
        checkOut,
        nightWindow,
      );
      expect(result.isEarlyDeparture).toBe(true);
      expect(result.earlyDepartureMinutes).toBe(15);
    });
  });

  describe('calculateTotalBreakMinutes', () => {
    it('should compute total break minutes for multiple sessions', () => {
      const breaks = [
        {
          startTime: new Date('2026-10-15T07:30:00.000Z'), // 13:00 IST
          endTime: new Date('2026-10-15T08:15:00.000Z'), // 13:45 IST
          durationMinutes: 45,
          type: BreakType.LUNCH,
        },
        {
          startTime: new Date('2026-10-15T10:30:00.000Z'), // 16:00 IST
          endTime: new Date('2026-10-15T10:45:00.000Z'), // 16:15 IST
          durationMinutes: 15,
          type: BreakType.TEA,
        },
        {
          startTime: new Date('2026-10-15T11:30:00.000Z'),
          endTime: null,
          durationMinutes: null,
          type: BreakType.PERSONAL,
        },
      ];

      const total =
        AttendanceCalculationUtil.calculateTotalBreakMinutes(breaks);
      expect(total).toBe(60);
    });

    it('should calculate total break minutes using FLOOR rounding for incomplete-minute sessions', () => {
      const breaks = [
        {
          startTime: new Date('2026-10-27T05:05:03.640Z'), // 10:35:03 IST
          endTime: new Date('2026-10-27T05:08:58.562Z'), // 10:38:58 IST (3m 54.922s -> floor -> 3m)
          durationMinutes: null,
          type: BreakType.LUNCH,
        },
      ];

      const total =
        AttendanceCalculationUtil.calculateTotalBreakMinutes(breaks);
      expect(total).toBe(3);
    });
  });

  describe('calculateDurationMinutes and calculateDurationSeconds', () => {
    it('should floor 3 minutes 54.922 seconds to 3 completed minutes', () => {
      // 10:35:03.640 IST -> 05:05:03.640 UTC
      const start = new Date('2026-10-27T05:05:03.640Z');
      // 10:38:58.562 IST -> 05:08:58.562 UTC (3m 54.922s)
      const end = new Date('2026-10-27T05:08:58.562Z');
      const minutes = AttendanceCalculationUtil.calculateDurationMinutes(
        start,
        end,
      );
      expect(minutes).toBe(3);
    });

    it('should floor 3 minutes 10 seconds to 3 completed minutes', () => {
      const start = new Date('2026-10-27T05:00:00.000Z');
      const end = new Date('2026-10-27T05:03:10.000Z');
      const minutes = AttendanceCalculationUtil.calculateDurationMinutes(
        start,
        end,
      );
      expect(minutes).toBe(3);
    });

    it('should floor duration in seconds to completed whole seconds', () => {
      const start = new Date('2026-10-27T05:05:03.640Z');
      const end = new Date('2026-10-27T05:08:58.562Z');
      const seconds = AttendanceCalculationUtil.calculateDurationSeconds(
        start,
        end,
      );
      expect(seconds).toBe(234);
    });
  });

  describe('calculateWorkAndOvertime', () => {
    it('should calculate gross, net, and overtime correctly', () => {
      const checkIn = new Date('2026-10-15T03:30:00.000Z'); // 09:00 IST
      const checkOut = new Date('2026-10-15T14:00:00.000Z'); // 19:30 IST (10.5 hours = 630 min)
      const breakMinutes = 60;
      const otThreshold = 480; // 8 hours

      const calc = AttendanceCalculationUtil.calculateWorkAndOvertime(
        checkIn,
        checkOut,
        breakMinutes,
        otThreshold,
      );

      expect(calc.totalGrossMinutes).toBe(630);
      expect(calc.totalWorkMinutes).toBe(570); // 630 - 60 = 570 min (9.5h)
      expect(calc.overtimeMinutes).toBe(90); // 570 - 480 = 90 min (1.5h OT)
    });

    it('should have 0 overtime if net hours under threshold', () => {
      const checkIn = new Date('2026-10-15T03:30:00.000Z');
      const checkOut = new Date('2026-10-15T11:30:00.000Z'); // 8 hours = 480 min
      const breakMinutes = 60; // net 420 min (7h)

      const calc = AttendanceCalculationUtil.calculateWorkAndOvertime(
        checkIn,
        checkOut,
        breakMinutes,
        480,
      );

      expect(calc.totalWorkMinutes).toBe(420);
      expect(calc.overtimeMinutes).toBe(0);
    });

    it('should use second-level precision to prevent premature decimal truncation across breaks', () => {
      // 09:00:00 IST -> 03:30:00 UTC
      const checkIn = new Date('2026-10-15T03:30:00.000Z');
      // 18:00:20 IST -> 12:30:20 UTC (9h 0m 20s = 32,420 gross seconds)
      const checkOut = new Date('2026-10-15T12:30:20.000Z');
      // Breaks totaling 3620 seconds (60 min 20 sec)
      const breakDurations = { totalBreakSeconds: 3620, totalBreakMinutes: 60 };

      const calc = AttendanceCalculationUtil.calculateWorkAndOvertime(
        checkIn,
        checkOut,
        breakDurations,
        480,
      );

      // Net seconds: 32,420 - 3,620 = 28,800 seconds = exactly 480 minutes!
      expect(calc.totalGrossSeconds).toBe(32420);
      expect(calc.totalBreakSeconds).toBe(3620);
      expect(calc.totalWorkSeconds).toBe(28800);
      expect(calc.totalWorkMinutes).toBe(480);
      expect(calc.overtimeMinutes).toBe(0);
    });
  });

  describe('determineAttendanceStatus', () => {
    it('should return PRESENT when total minutes >= full day threshold', () => {
      const status = AttendanceCalculationUtil.determineAttendanceStatus(
        480,
        480,
        240,
      );
      expect(status).toBe(AttendanceStatus.PRESENT);
    });

    it('should return HALF_DAY when total minutes >= half day but < full day', () => {
      const status = AttendanceCalculationUtil.determineAttendanceStatus(
        300,
        480,
        240,
      );
      expect(status).toBe(AttendanceStatus.HALF_DAY);
    });

    it('should return INCOMPLETE when total minutes < half day threshold (Option B)', () => {
      const status = AttendanceCalculationUtil.determineAttendanceStatus(
        180,
        480,
        240,
      );
      expect(status).toBe(AttendanceStatus.INCOMPLETE);
    });

    it('should support shiftSnapshot object parameter format and standalone function', () => {
      const shiftSnapshot = {
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
      };
      expect(
        AttendanceCalculationUtil.determineAttendanceStatus(480, shiftSnapshot),
      ).toBe(AttendanceStatus.PRESENT);
      expect(
        AttendanceCalculationUtil.determineAttendanceStatus(300, shiftSnapshot),
      ).toBe(AttendanceStatus.HALF_DAY);
      expect(
        AttendanceCalculationUtil.determineAttendanceStatus(20, shiftSnapshot),
      ).toBe(AttendanceStatus.INCOMPLETE);
    });
  });

  describe('calculateHaversineDistance', () => {
    it('should return 0 meters for identical coordinates', () => {
      const distance = AttendanceCalculationUtil.calculateHaversineDistance(
        12.9716,
        77.5946,
        12.9716,
        77.5946,
      );
      expect(distance).toBe(0);
    });

    it('should accurately calculate small distance within 150m geofence radius', () => {
      // Branch at (12.971600, 77.594600)
      // Check-in point ~75m north-east (12.972100, 77.595000)
      const distance = AttendanceCalculationUtil.calculateHaversineDistance(
        12.9716,
        77.5946,
        12.9721,
        77.595,
      );
      // Expected ~71 meters
      expect(distance).toBeGreaterThanOrEqual(65);
      expect(distance).toBeLessThanOrEqual(80);
      expect(distance <= 150).toBe(true);
    });

    it('should accurately detect points outside the 150m geofence radius', () => {
      // Point ~500m away
      const distance = AttendanceCalculationUtil.calculateHaversineDistance(
        12.9716,
        77.5946,
        12.976,
        77.5946,
      );
      expect(distance).toBeGreaterThan(450);
      expect(distance).toBeLessThan(550);
      expect(distance <= 150).toBe(false);
    });

    it('should compute approximate distance between Bangalore and Mumbai (~840km)', () => {
      // Bangalore: 12.9716, 77.5946
      // Mumbai: 19.0760, 72.8777
      const distance = AttendanceCalculationUtil.calculateHaversineDistance(
        12.9716,
        77.5946,
        19.076,
        72.8777,
      );
      // ~840,000 meters
      expect(distance).toBeGreaterThan(830000);
      expect(distance).toBeLessThan(860000);
    });
  });

  describe('isIpAllowed', () => {
    it('should return true when exact static IPv4 matches', () => {
      expect(
        AttendanceCalculationUtil.isIpAllowed('192.168.1.100', [
          '192.168.1.100',
        ]),
      ).toBe(true);
    });

    it('should normalize IPv4-mapped IPv6 address and match', () => {
      expect(
        AttendanceCalculationUtil.isIpAllowed('::ffff:192.168.1.100', [
          '192.168.1.100',
        ]),
      ).toBe(true);
    });

    it('should return true when IP is within a configured CIDR subnet', () => {
      expect(
        AttendanceCalculationUtil.isIpAllowed('192.168.1.45', [
          '192.168.1.0/24',
        ]),
      ).toBe(true);
      expect(
        AttendanceCalculationUtil.isIpAllowed('10.50.12.99', ['10.50.0.0/16']),
      ).toBe(true);
    });

    it('should return false when IP is outside the configured CIDR subnet', () => {
      expect(
        AttendanceCalculationUtil.isIpAllowed('192.168.2.1', [
          '192.168.1.0/24',
        ]),
      ).toBe(false);
      expect(
        AttendanceCalculationUtil.isIpAllowed('203.0.113.5', [
          '192.168.1.0/24',
        ]),
      ).toBe(false);
    });

    it('should match against IPv6 CIDR subnets', () => {
      expect(
        AttendanceCalculationUtil.isIpAllowed('2001:db8::1', ['2001:db8::/32']),
      ).toBe(true);
      expect(
        AttendanceCalculationUtil.isIpAllowed('2001:db9::1', ['2001:db8::/32']),
      ).toBe(false);
    });

    it('should return false for missing, invalid, or empty inputs', () => {
      expect(AttendanceCalculationUtil.isIpAllowed(null, ['192.168.1.1'])).toBe(
        false,
      );
      expect(
        AttendanceCalculationUtil.isIpAllowed(undefined, ['192.168.1.1']),
      ).toBe(false);
      expect(AttendanceCalculationUtil.isIpAllowed('192.168.1.1', [])).toBe(
        false,
      );
      expect(
        AttendanceCalculationUtil.isIpAllowed('not-an-ip', ['192.168.1.1']),
      ).toBe(false);
    });

    it('should safely ignore malformed or out-of-range IPv4/IPv6 CIDR prefixes without throwing', () => {
      expect(() =>
        AttendanceCalculationUtil.isIpAllowed('192.168.1.10', [
          '192.168.1.0/33',
          '192.168.1.0/-1',
          '192.168.1.0/24abc',
          '10.0.0.0/24/1',
          '2001:db8::/129',
        ]),
      ).not.toThrow();

      expect(
        AttendanceCalculationUtil.isIpAllowed('192.168.1.10', [
          '192.168.1.0/33',
          '2001:db8::/129',
          '192.168.1.0/24abc',
        ]),
      ).toBe(false);

      expect(
        AttendanceCalculationUtil.isIpAllowed('192.168.1.10', [
          '192.168.1.0/99',
          '192.168.1.0/24',
        ]),
      ).toBe(true);
    });
  });

  describe('parsePunchTimestamp', () => {
    it('should parse UTC ISO timestamp with Z accurately', () => {
      // 9:00 AM IST expressed in UTC is 03:30:00.000Z
      const result = AttendanceCalculationUtil.parsePunchTimestamp(
        '2026-10-15T03:30:00.000Z',
        '2026-10-15',
      );
      expect(result?.toISOString()).toBe('2026-10-15T03:30:00.000Z');
      expect(AttendanceCalculationUtil.formatZonedISO(result)).toBe(
        '2026-10-15T09:00:00.000+05:30',
      );
    });

    it('should parse ISO timestamp with explicit +05:30 offset accurately', () => {
      const result = AttendanceCalculationUtil.parsePunchTimestamp(
        '2026-10-15T09:00:00+05:30',
        '2026-10-15',
      );
      expect(result?.toISOString()).toBe('2026-10-15T03:30:00.000Z');
    });

    it('should parse naive local datetime string without offset by interpreting in Asia/Kolkata', () => {
      const result = AttendanceCalculationUtil.parsePunchTimestamp(
        '2026-10-15T09:00:00',
        '2026-10-15',
      );
      expect(result?.toISOString()).toBe('2026-10-15T03:30:00.000Z');
      expect(AttendanceCalculationUtil.formatZonedISO(result)).toBe(
        '2026-10-15T09:00:00.000+05:30',
      );
    });

    it('should parse simple time-only string (HH:mm) against attendanceDate in Asia/Kolkata', () => {
      const result = AttendanceCalculationUtil.parsePunchTimestamp(
        '09:00',
        '2026-10-15',
      );
      expect(result?.toISOString()).toBe('2026-10-15T03:30:00.000Z');
      expect(AttendanceCalculationUtil.formatZonedISO(result)).toBe(
        '2026-10-15T09:00:00.000+05:30',
      );
    });

    it('should parse 12-hour time strings with AM/PM against attendanceDate in Asia/Kolkata', () => {
      const morning = AttendanceCalculationUtil.parsePunchTimestamp(
        '09:00 AM',
        '2026-10-15',
      );
      expect(morning?.toISOString()).toBe('2026-10-15T03:30:00.000Z');

      const evening = AttendanceCalculationUtil.parsePunchTimestamp(
        '6:30 PM',
        '2026-10-15',
      );
      expect(evening?.toISOString()).toBe('2026-10-15T13:00:00.000Z');
    });

    it('should return null for invalid date strings', () => {
      expect(
        AttendanceCalculationUtil.parsePunchTimestamp(
          'not-a-valid-date',
          '2026-10-15',
        ),
      ).toBeNull();
      expect(
        AttendanceCalculationUtil.parsePunchTimestamp('', '2026-10-15'),
      ).toBeNull();
      expect(
        AttendanceCalculationUtil.parsePunchTimestamp(null, '2026-10-15'),
      ).toBeNull();
    });
  });

  describe('calculateCalendarDayDifference and isWeeklyOff', () => {
    it('should correctly calculate the difference in calendar days between two dates', () => {
      expect(
        AttendanceCalculationUtil.calculateCalendarDayDifference(
          '2026-10-27',
          '2026-10-15',
        ),
      ).toBe(12);
      expect(
        AttendanceCalculationUtil.calculateCalendarDayDifference(
          '2026-10-15',
          '2026-10-15',
        ),
      ).toBe(0);
      expect(
        AttendanceCalculationUtil.calculateCalendarDayDifference(
          '2026-10-15',
          '2026-10-20',
        ),
      ).toBe(-5);
    });

    it('should identify Sunday as weekly off', () => {
      // 2026-10-25 is a Sunday
      expect(AttendanceCalculationUtil.isWeeklyOff('2026-10-25')).toBe(true);
      // 2026-10-18 is a Sunday
      expect(AttendanceCalculationUtil.isWeeklyOff('2026-10-18')).toBe(true);
      // 2026-10-15 is a Thursday
      expect(AttendanceCalculationUtil.isWeeklyOff('2026-10-15')).toBe(false);
      // 2026-10-27 is a Tuesday
      expect(AttendanceCalculationUtil.isWeeklyOff('2026-10-27')).toBe(false);
    });
  });

  describe('Batch 4 regression — morning shift & unified completion metrics', () => {
    it('evaluates morning shift (06:00-14:00 IST) window, late arrival, and early departure accurately', () => {
      const morningShift: ShiftCalculationParams = {
        startTime: '06:00',
        endTime: '14:00',
        isOvernight: false,
        gracePeriodMinutes: 15,
        minWorkMinutesForFullDay: 450,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 450,
      };
      const win = AttendanceCalculationUtil.getShiftWindow(
        '2026-10-15',
        morningShift,
        'Asia/Kolkata',
      );
      // 06:00 IST = 00:30 UTC; 14:00 IST = 08:30 UTC
      expect(win.shiftStart.toISOString()).toBe('2026-10-15T00:30:00.000Z');
      expect(win.shiftEnd.toISOString()).toBe('2026-10-15T08:30:00.000Z');

      // 06:25 IST (00:55 UTC) -> 10m beyond 06:15 grace end
      const late = AttendanceCalculationUtil.calculateLate(
        new Date('2026-10-15T00:55:00.000Z'),
        win,
      );
      expect(late).toEqual({ isLate: true, lateMinutes: 10 });

      // 13:30 IST (08:00 UTC) -> early departure by 30m
      const early = AttendanceCalculationUtil.calculateEarlyDeparture(
        new Date('2026-10-15T08:00:00.000Z'),
        win,
      );
      expect(early).toEqual({
        isEarlyDeparture: true,
        earlyDepartureMinutes: 30,
      });
    });

    it('keeps overtime consistent across ACTUAL_RECORDED_ONLY and enforces shift baseline under SHIFT_BASELINE_FLOOR', () => {
      const checkIn = new Date('2026-10-15T03:30:00.000Z'); // 09:00 IST
      const checkOut = new Date('2026-10-15T13:30:00.000Z'); // 19:00 IST (600m span)
      const shiftParams = {
        ...standardShift,
        breakDurationMinutes: 60,
        overtimeThresholdMinutes: 480,
      };
      const shiftWindow = AttendanceCalculationUtil.getShiftWindow(
        '2026-10-15',
        shiftParams,
        'Asia/Kolkata',
      );

      const actualPolicy =
        AttendanceCalculationUtil.evaluateCompletedAttendanceMetrics({
          checkInTime: checkIn,
          checkOutTime: checkOut,
          shiftWindow,
          shiftParams,
          breaks: [],
          breakPolicy: 'ACTUAL_RECORDED_ONLY',
        });
      expect(actualPolicy.totalBreakMinutes).toBe(0);
      expect(actualPolicy.totalWorkMinutes).toBe(600);
      expect(actualPolicy.overtimeMinutes).toBe(120);
      expect(actualPolicy.status).toBe(AttendanceStatus.PRESENT);

      const floorPolicy =
        AttendanceCalculationUtil.evaluateCompletedAttendanceMetrics({
          checkInTime: checkIn,
          checkOutTime: checkOut,
          shiftWindow,
          shiftParams,
          breaks: [],
          breakPolicy: 'SHIFT_BASELINE_FLOOR',
        });
      expect(floorPolicy.totalBreakMinutes).toBe(0);
      expect(floorPolicy.effectiveBreakMinutes).toBe(60);
      expect(floorPolicy.actualWorkMinutes).toBe(600);
      expect(floorPolicy.totalWorkMinutes).toBe(540);
      expect(floorPolicy.overtimeMinutes).toBe(60);
    });

    it('applies SHIFT_BASELINE_FLOOR for zero, partial, exact, and excess breaks and computes bounded session expiry cutoffs', () => {
      const checkIn = new Date('2026-10-15T03:30:00.000Z'); // 09:00 IST
      const checkOut = new Date('2026-10-15T12:30:00.000Z'); // 18:00 IST (540m)
      const shiftParams = {
        ...standardShift,
        breakDurationMinutes: 60,
        overtimeThresholdMinutes: 480,
      };
      const shiftWindow = AttendanceCalculationUtil.getShiftWindow(
        '2026-10-15',
        shiftParams,
        'Asia/Kolkata',
      );

      // Partial (20m) -> actual totalBreakMinutes preserved at 20, policy floor 60m deducted -> 480m work, 0m OT
      const partial =
        AttendanceCalculationUtil.evaluateCompletedAttendanceMetrics({
          checkInTime: checkIn,
          checkOutTime: checkOut,
          shiftWindow,
          shiftParams,
          recordedBreakMinutes: 20,
          breakPolicy: 'SHIFT_BASELINE_FLOOR',
        });
      expect(partial.totalBreakMinutes).toBe(20);
      expect(partial.effectiveBreakMinutes).toBe(60);
      expect(partial.actualWorkMinutes).toBe(520);
      expect(partial.totalWorkMinutes).toBe(480);
      expect(partial.overtimeMinutes).toBe(0);

      // Excess (90m) -> deducts 90m -> 450m work, HALF_DAY
      const excess =
        AttendanceCalculationUtil.evaluateCompletedAttendanceMetrics({
          checkInTime: checkIn,
          checkOutTime: checkOut,
          shiftWindow,
          shiftParams,
          recordedBreakMinutes: 90,
          breakPolicy: 'SHIFT_BASELINE_FLOOR',
        });
      expect(excess.totalBreakMinutes).toBe(90);
      expect(excess.effectiveBreakMinutes).toBe(90);
      expect(excess.actualWorkMinutes).toBe(450);
      expect(excess.totalWorkMinutes).toBe(450);
      expect(excess.status).toBe(AttendanceStatus.HALF_DAY);

      // Exact 4h Half-Day without punched break (240m < 300m floor threshold) -> stays HALF_DAY
      const exactHalfDay =
        AttendanceCalculationUtil.evaluateCompletedAttendanceMetrics({
          checkInTime: new Date('2026-10-15T03:30:00.000Z'), // 09:00 IST
          checkOutTime: new Date('2026-10-15T07:30:00.000Z'), // 13:00 IST (240m)
          shiftWindow,
          shiftParams,
          breaks: [],
          breakPolicy: 'SHIFT_BASELINE_FLOOR',
        });
      expect(exactHalfDay.totalBreakMinutes).toBe(0);
      expect(exactHalfDay.effectiveBreakMinutes).toBe(0);
      expect(exactHalfDay.actualWorkMinutes).toBe(240);
      expect(exactHalfDay.totalWorkMinutes).toBe(240);
      expect(exactHalfDay.status).toBe(AttendanceStatus.HALF_DAY);

      // Expiry cutoffs (day & overnight): 18:00 IST + 6h = 00:00 IST next day; 06:00 IST + 6h = 12:00 IST
      const dayCutoff = AttendanceCalculationUtil.getSessionExpiryCutoff(
        '2026-10-15',
        shiftParams,
        'Asia/Kolkata',
      );
      expect(dayCutoff.toISOString()).toBe('2026-10-15T18:30:00.000Z'); // 2026-10-16 00:00 IST

      const nightCutoff = AttendanceCalculationUtil.getSessionExpiryCutoff(
        '2026-10-15',
        overnightShift,
        'Asia/Kolkata',
      );
      expect(nightCutoff.toISOString()).toBe('2026-10-16T06:30:00.000Z'); // 2026-10-16 12:00 IST
    });
  });

  describe('09:30-18:30 (30m grace, 60m break, 480m full, 240m half) Regression Matrix & Break Validation', () => {
    const day0930Shift: ShiftCalculationParams & {
      breakDurationMinutes: number;
    } = {
      startTime: '09:30',
      endTime: '18:30',
      isOvernight: false,
      gracePeriodMinutes: 30,
      breakDurationMinutes: 60,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
    };
    const dateStr = '2026-12-16';
    const shiftWindow = AttendanceCalculationUtil.getShiftWindow(
      dateStr,
      day0930Shift,
      'Asia/Kolkata',
    );
    const ist = (hhmmss: string) => new Date(`${dateStr}T${hhmmss}+05:30`);

    it.each([
      ['09:29:00', false, 0],
      ['09:30:00', false, 0],
      ['09:45:00', false, 0],
      ['09:59:59', false, 0],
      ['10:00:00', false, 0],
      ['10:00:30', true, 0],
      ['10:00:59', true, 0],
      ['10:01:00', true, 1],
      ['10:01:40', true, 1],
      ['10:05:00', true, 5],
      ['10:15:00', true, 15],
      ['10:30:00', true, 30],
      ['10:31:00', true, 31],
      ['11:00:00', true, 60],
      ['12:30:00', true, 150],
      ['12:30:40', true, 150],
    ])(
      'computes grace-adjusted floor lateMinutes for %s check-in -> isLate=%s, lateMinutes=%i',
      (timeStr, expectedIsLate, expectedLateMinutes) => {
        const res = AttendanceCalculationUtil.calculateLate(
          ist(timeStr),
          shiftWindow,
        );
        expect(res).toEqual({
          isLate: expectedIsLate,
          lateMinutes: expectedLateMinutes,
        });
      },
    );

    it.each([
      {
        label: '09:30-18:30, 60m break -> PRESENT, 0m late',
        inTime: '09:30:00',
        outTime: '18:30:00',
        breakMin: 60,
        status: AttendanceStatus.PRESENT,
        isLate: false,
        lateMinutes: 0,
        totalWork: 480,
        effectiveBreak: 60,
        actualWork: 480,
        earlyMin: 0,
        otMin: 0,
      },
      {
        label: '10:00-19:00, 60m break -> PRESENT, not late',
        inTime: '10:00:00',
        outTime: '19:00:00',
        breakMin: 60,
        status: AttendanceStatus.PRESENT,
        isLate: false,
        lateMinutes: 0,
        totalWork: 480,
        effectiveBreak: 60,
        actualWork: 480,
        earlyMin: 0,
        otMin: 0,
      },
      {
        label: '10:01-18:30, 60m break -> HALF_DAY (449m), 1m late',
        inTime: '10:01:00',
        outTime: '18:30:00',
        breakMin: 60,
        status: AttendanceStatus.HALF_DAY,
        isLate: true,
        lateMinutes: 1,
        totalWork: 449,
        effectiveBreak: 60,
        actualWork: 449,
        earlyMin: 0,
        otMin: 0,
      },
      {
        label: '10:01-19:01, 60m break -> PRESENT (480m), 1m late',
        inTime: '10:01:00',
        outTime: '19:01:00',
        breakMin: 60,
        status: AttendanceStatus.PRESENT,
        isLate: true,
        lateMinutes: 1,
        totalWork: 480,
        effectiveBreak: 60,
        actualWork: 480,
        earlyMin: 0,
        otMin: 0,
      },
      {
        label: '10:01-18:01, 60m break -> HALF_DAY (420m), 1m late, 29m early',
        inTime: '10:01:00',
        outTime: '18:01:00',
        breakMin: 60,
        status: AttendanceStatus.HALF_DAY,
        isLate: true,
        lateMinutes: 1,
        totalWork: 420,
        effectiveBreak: 60,
        actualWork: 420,
        earlyMin: 29,
        otMin: 0,
      },
      {
        label:
          '10:01-19:01, 0m break -> PRESENT (480m via 60m policy floor, actualWork 540m), 1m late',
        inTime: '10:01:00',
        outTime: '19:01:00',
        breakMin: 0,
        status: AttendanceStatus.PRESENT,
        isLate: true,
        lateMinutes: 1,
        totalWork: 480,
        effectiveBreak: 60,
        actualWork: 540,
        earlyMin: 0,
        otMin: 0,
      },
      {
        label: '10:01-19:01, 90m break -> HALF_DAY (450m), 1m late',
        inTime: '10:01:00',
        outTime: '19:01:00',
        breakMin: 90,
        status: AttendanceStatus.HALF_DAY,
        isLate: true,
        lateMinutes: 1,
        totalWork: 450,
        effectiveBreak: 90,
        actualWork: 450,
        earlyMin: 0,
        otMin: 0,
      },
    ])('$label', (tc) => {
      const checkInTime = ist(tc.inTime);
      const checkOutTime = ist(tc.outTime);
      const late = AttendanceCalculationUtil.calculateLate(
        checkInTime,
        shiftWindow,
      );
      const metrics =
        AttendanceCalculationUtil.evaluateCompletedAttendanceMetrics({
          checkInTime,
          checkOutTime,
          shiftWindow,
          shiftParams: day0930Shift,
          recordedBreakMinutes: tc.breakMin,
          breakPolicy: 'SHIFT_BASELINE_FLOOR',
        });

      expect(late).toEqual({ isLate: tc.isLate, lateMinutes: tc.lateMinutes });
      expect(metrics.status).toBe(tc.status);
      expect(metrics.totalBreakMinutes).toBe(tc.breakMin);
      expect(metrics.effectiveBreakMinutes).toBe(tc.effectiveBreak);
      expect(metrics.actualWorkMinutes).toBe(tc.actualWork);
      expect(metrics.totalWorkMinutes).toBe(tc.totalWork);
      expect(metrics.earlyDepartureMinutes).toBe(tc.earlyMin);
      expect(metrics.overtimeMinutes).toBe(tc.otMin);
    });

    it('classifies exact work threshold boundaries: 480=PRESENT, 479=HALF_DAY, 240=HALF_DAY, 239=INCOMPLETE', () => {
      expect(
        AttendanceCalculationUtil.determineAttendanceStatus(480, day0930Shift),
      ).toBe(AttendanceStatus.PRESENT);
      expect(
        AttendanceCalculationUtil.determineAttendanceStatus(479, day0930Shift),
      ).toBe(AttendanceStatus.HALF_DAY);
      expect(
        AttendanceCalculationUtil.determineAttendanceStatus(240, day0930Shift),
      ).toBe(AttendanceStatus.HALF_DAY);
      expect(
        AttendanceCalculationUtil.determineAttendanceStatus(239, day0930Shift),
      ).toBe(AttendanceStatus.INCOMPLETE);
    });

    it('aggregates multiple breaks in exact milliseconds before applying FLOOR (3m20s + 3m20s = 6m40s -> 6m)', () => {
      const total = AttendanceCalculationUtil.calculateBreakDurations([
        {
          startTime: new Date('2026-12-16T06:00:00.000Z'),
          endTime: new Date('2026-12-16T06:03:20.000Z'),
          durationMinutes: 3,
        },
        {
          startTime: new Date('2026-12-16T08:00:00.000Z'),
          endTime: new Date('2026-12-16T08:03:20.000Z'),
          durationMinutes: 3,
        },
      ]);
      expect(total.totalBreakSeconds).toBe(400);
      expect(total.totalBreakMinutes).toBe(6);
    });

    it('finalizeBreaksForCompletion handles open, equal, invalid, overlapping, multiple-open, and idempotent re-evaluation', () => {
      const checkout = ist('19:01:00');

      const singleOpen = AttendanceCalculationUtil.finalizeBreaksForCompletion(
        [{ startTime: ist('17:31:00'), endTime: null, durationMinutes: null }],
        checkout,
      );
      expect(singleOpen.ok).toBe(true);
      if (singleOpen.ok) {
        expect(singleOpen.hadOpenBreak).toBe(true);
        expect(singleOpen.breaks[0].endTime).toEqual(checkout);
        expect(singleOpen.breaks[0].durationMinutes).toBe(90);

        const idempotent =
          AttendanceCalculationUtil.finalizeBreaksForCompletion(
            singleOpen.breaks,
            checkout,
          );
        expect(idempotent).toEqual({
          ok: true,
          hadOpenBreak: false,
          breaks: singleOpen.breaks,
        });
      }

      const equalStart = AttendanceCalculationUtil.finalizeBreaksForCompletion(
        [{ startTime: checkout, endTime: null, durationMinutes: null }],
        checkout,
      );
      expect(equalStart.ok).toBe(true);
      if (equalStart.ok) {
        expect(equalStart.breaks[0].durationMinutes).toBe(0);
      }

      expect(
        AttendanceCalculationUtil.finalizeBreaksForCompletion(
          [
            {
              startTime: ist('19:05:00'),
              endTime: null,
              durationMinutes: null,
            },
          ],
          checkout,
        ),
      ).toEqual({ ok: false, reason: 'CHECKOUT_BEFORE_BREAK_START' });

      expect(
        AttendanceCalculationUtil.finalizeBreaksForCompletion(
          [
            {
              startTime: ist('13:00:00'),
              endTime: null,
              durationMinutes: null,
            },
            {
              startTime: ist('15:00:00'),
              endTime: null,
              durationMinutes: null,
            },
          ],
          checkout,
        ),
      ).toEqual({ ok: false, reason: 'MULTIPLE_OPEN_BREAKS' });

      expect(
        AttendanceCalculationUtil.finalizeBreaksForCompletion(
          [
            {
              startTime: ist('13:00:00'),
              endTime: ist('14:00:00'),
              durationMinutes: 60,
            },
            {
              startTime: ist('13:30:00'),
              endTime: ist('14:30:00'),
              durationMinutes: 60,
            },
          ],
          checkout,
        ),
      ).toEqual({ ok: false, reason: 'OVERLAPPING_BREAKS' });

      expect(
        AttendanceCalculationUtil.finalizeBreaksForCompletion(
          [
            {
              startTime: ist('14:00:00'),
              endTime: ist('13:00:00'),
              durationMinutes: 0,
            },
          ],
          checkout,
        ),
      ).toEqual({ ok: false, reason: 'INVALID_BREAK_INTERVAL' });
    });
  });

  describe('Phase 7A — Overnight Shift, Multiple Timezones & DST Floor Late Calculation', () => {
    it('applies floor lateMinutes accurately across midnight on overnight shifts', () => {
      const nightShift: ShiftCalculationParams = {
        startTime: '22:00',
        endTime: '07:00',
        isOvernight: true,
        gracePeriodMinutes: 15,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 480,
      };
      const win = AttendanceCalculationUtil.getShiftWindow(
        '2026-12-16',
        nightShift,
        'Asia/Kolkata',
      );
      // Grace deadline: 2026-12-16 22:15:00+05:30
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-12-16T22:15:00+05:30'),
          win,
        ),
      ).toEqual({ isLate: false, lateMinutes: 0 });
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-12-16T22:15:59+05:30'),
          win,
        ),
      ).toEqual({ isLate: true, lateMinutes: 0 });
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-12-16T22:16:00+05:30'),
          win,
        ),
      ).toEqual({ isLate: true, lateMinutes: 1 });
      // Next day 00:30:45 IST -> 2h15m45s past 22:15 -> floor = 135 (not 136)
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-12-17T00:30:45+05:30'),
          win,
        ),
      ).toEqual({ isLate: true, lateMinutes: 135 });
    });

    it('preserves local grace deadline and floor rounding across timezones and US spring-forward DST', () => {
      const dayShift: ShiftCalculationParams = {
        startTime: '09:30',
        endTime: '18:30',
        isOvernight: false,
        gracePeriodMinutes: 30,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 480,
      };
      // America/New_York spring-forward DST date (2026-03-08: clocks jumped 02:00 EST -> 03:00 EDT; 09:30 is UTC-4)
      const dstWin = AttendanceCalculationUtil.getShiftWindow(
        '2026-03-08',
        dayShift,
        'America/New_York',
      );
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-03-08T10:00:00-04:00'),
          dstWin,
        ),
      ).toEqual({ isLate: false, lateMinutes: 0 });
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-03-08T12:30:40-04:00'),
          dstWin,
        ),
      ).toEqual({ isLate: true, lateMinutes: 150 });

      // UTC branch
      const utcWin = AttendanceCalculationUtil.getShiftWindow(
        '2026-12-16',
        dayShift,
        'UTC',
      );
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-12-16T10:00:59.999Z'),
          utcWin,
        ),
      ).toEqual({ isLate: true, lateMinutes: 0 });
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-12-16T12:30:40.000Z'),
          utcWin,
        ),
      ).toEqual({ isLate: true, lateMinutes: 150 });
    });
  });

  describe('Phase 10 — Complete Attendance FLOOR Rounding Policy Matrix', () => {
    const dayShift: ShiftCalculationParams & { breakDurationMinutes: number } =
      {
        startTime: '09:30',
        endTime: '18:30',
        isOvernight: false,
        gracePeriodMinutes: 30,
        breakDurationMinutes: 60,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 480,
      };
    const dateStr = '2026-12-16';
    const dayWindow = AttendanceCalculationUtil.getShiftWindow(
      dateStr,
      dayShift,
      'Asia/Kolkata',
    );
    const ist = (hhmmss: string) => new Date(`${dateStr}T${hhmmss}+05:30`);

    it.each([
      ['10:00:00.000', false, 0],
      ['10:00:01.000', true, 0],
      ['10:00:30.000', true, 0],
      ['10:00:59.999', true, 0],
      ['10:01:00.000', true, 1],
      ['10:01:59.000', true, 1],
      ['10:02:00.000', true, 2],
      ['12:30:40.000', true, 150],
    ])(
      'Phase 3 Late arrival FLOOR: %s -> isLate=%s, lateMinutes=%i',
      (t, expectedLate, expectedMin) => {
        expect(
          AttendanceCalculationUtil.calculateLate(ist(t), dayWindow),
        ).toEqual({
          isLate: expectedLate,
          lateMinutes: expectedMin,
        });
      },
    );

    it.each([
      ['18:30:00.000', false, 0],
      ['18:29:59.000', true, 0],
      ['18:29:30.000', true, 0],
      ['18:29:01.000', true, 0],
      ['18:29:00.000', true, 1],
      ['14:48:20.879', true, 221],
      ['18:45:30.000', false, 0],
    ])(
      'Phase 4 Early departure FLOOR: %s -> isEarlyDeparture=%s, earlyDepartureMinutes=%i',
      (t, expectedEarly, expectedMin) => {
        expect(
          AttendanceCalculationUtil.calculateEarlyDeparture(ist(t), dayWindow),
        ).toEqual({
          isEarlyDeparture: expectedEarly,
          earlyDepartureMinutes: expectedMin,
        });
      },
    );

    it('Phase 5 Break durations: aggregates exact ms before FLOOR (40s+40s -> 1m; sub-ms boundary 29.6s+29.6s -> 0m; open break ignored; midnight crossing)', () => {
      expect(
        AttendanceCalculationUtil.calculateDurationMinutes(
          ist('11:00:00.000'),
          ist('11:00:30.000'),
        ),
      ).toBe(0);
      expect(
        AttendanceCalculationUtil.calculateDurationMinutes(
          ist('11:00:00.000'),
          ist('11:00:59.999'),
        ),
      ).toBe(0);
      expect(
        AttendanceCalculationUtil.calculateDurationMinutes(
          ist('11:00:00.000'),
          ist('11:01:00.000'),
        ),
      ).toBe(1);
      expect(
        AttendanceCalculationUtil.calculateDurationMinutes(
          ist('11:00:00.000'),
          ist('11:01:30.000'),
        ),
      ).toBe(1);

      // Multiple 40s breaks -> total 80s -> 1 completed minute
      expect(
        AttendanceCalculationUtil.calculateBreakDurations([
          {
            startTime: ist('11:00:00.000'),
            endTime: ist('11:00:40.000'),
            durationMinutes: 0,
          },
          {
            startTime: ist('12:00:00.000'),
            endTime: ist('12:00:40.000'),
            durationMinutes: 0,
          },
          {
            startTime: ist('13:00:00.000'),
            endTime: null, // open break must NOT be included
            durationMinutes: null,
          },
        ]).totalBreakMinutes,
      ).toBe(1);

      // 29.6s + 29.6s = 59.2s -> must NOT round individual seconds up to 30+30=60s (1m)
      expect(
        AttendanceCalculationUtil.calculateBreakDurations([
          {
            startTime: ist('11:00:00.000'),
            endTime: ist('11:00:29.600'),
          },
          {
            startTime: ist('12:00:00.000'),
            endTime: ist('12:00:29.600'),
          },
        ]).totalBreakMinutes,
      ).toBe(0);

      // Break crossing midnight: 23:55:20 -> 00:05:10 next day = 9m 50s -> 9m
      expect(
        AttendanceCalculationUtil.calculateBreakDurations([
          {
            startTime: new Date('2026-12-16T23:55:20+05:30'),
            endTime: new Date('2026-12-17T00:05:10+05:30'),
          },
        ]).totalBreakMinutes,
      ).toBe(9);
    });

    it('Phase 6 & 4 Combined Sub-Second Worked Example (338.257s gross - 222.263s break = 115.994s net)', () => {
      const checkIn = ist('14:42:42.622');
      const breakStart = ist('14:44:12.493');
      const breakEnd = ist('14:47:54.756');
      const checkOut = ist('14:48:20.879');

      const metrics =
        AttendanceCalculationUtil.evaluateCompletedAttendanceMetrics({
          checkInTime: checkIn,
          checkOutTime: checkOut,
          shiftWindow: dayWindow,
          shiftParams: dayShift,
          breaks: [{ startTime: breakStart, endTime: breakEnd }],
          breakPolicy: 'SHIFT_BASELINE_FLOOR',
        });

      expect(metrics.totalBreakMinutes).toBe(3); // 222.263s -> floor 3
      expect(metrics.effectiveBreakMinutes).toBe(3);
      expect(metrics.actualWorkMinutes).toBe(1); // 115.994s -> floor 1
      expect(metrics.totalWorkMinutes).toBe(1);
      expect(metrics.earlyDepartureMinutes).toBe(221); // 18:30:00 - 14:48:20.879 = 221m 39.121s -> 221
      expect(metrics.isEarlyDeparture).toBe(true);
      expect(metrics.overtimeMinutes).toBe(0);
      expect(metrics.status).toBe(AttendanceStatus.INCOMPLETE);
    });

    it('Phase 6 & 8 Working duration & threshold boundaries: prevents 239m59s -> 240m HALF_DAY and 479m59s -> 480m PRESENT', () => {
      const runSimple = (durationMs: number, breakMs = 0) => {
        const start = ist('09:30:00.000');
        const end = new Date(start.getTime() + durationMs + breakMs);
        const breaks =
          breakMs > 0
            ? [
                {
                  startTime: new Date(start.getTime() + 60 * 60 * 1000),
                  endTime: new Date(start.getTime() + 60 * 60 * 1000 + breakMs),
                },
              ]
            : [];
        return AttendanceCalculationUtil.evaluateCompletedAttendanceMetrics({
          checkInTime: start,
          checkOutTime: end,
          shiftWindow: dayWindow,
          shiftParams: dayShift,
          breaks,
          breakPolicy: 'ACTUAL_RECORDED_ONLY',
        });
      };

      expect(runSimple(45_000).totalWorkMinutes).toBe(0);
      expect(runSimple(59_999).totalWorkMinutes).toBe(0);
      expect(runSimple(60_000).totalWorkMinutes).toBe(1);
      expect(runSimple(90_000).totalWorkMinutes).toBe(1);

      // Avoid intermediate second-rounding promotion: 179.6s gross - 59.7s break = 119.9s net -> 1m (not 2m)
      expect(runSimple(119_900, 59_700).totalWorkMinutes).toBe(1);

      const belowHalf = runSimple(239 * 60_000 + 59_999);
      expect(belowHalf.totalWorkMinutes).toBe(239);
      expect(belowHalf.status).toBe(AttendanceStatus.INCOMPLETE);

      const exactHalf = runSimple(240 * 60_000);
      expect(exactHalf.totalWorkMinutes).toBe(240);
      expect(exactHalf.status).toBe(AttendanceStatus.HALF_DAY);

      const belowFull = runSimple(479 * 60_000 + 59_999);
      expect(belowFull.totalWorkMinutes).toBe(479);
      expect(belowFull.status).toBe(AttendanceStatus.HALF_DAY);

      const exactFull = runSimple(480 * 60_000);
      expect(exactFull.totalWorkMinutes).toBe(480);
      expect(exactFull.status).toBe(AttendanceStatus.PRESENT);
    });

    it('Phase 7 Overtime FLOOR: below, exact, +1s, +59s, +60s, +15m45s, and overnight shift OT', () => {
      const checkIn = ist('09:30:00.000');
      const runWithGrossAnd60mBreak = (workPlusBreakMs: number) =>
        AttendanceCalculationUtil.calculateWorkAndOvertime(
          checkIn,
          new Date(checkIn.getTime() + workPlusBreakMs + 60 * 60_000),
          60,
          480,
        );

      expect(
        runWithGrossAnd60mBreak(479 * 60_000 + 59_000).overtimeMinutes,
      ).toBe(0);
      expect(runWithGrossAnd60mBreak(480 * 60_000).overtimeMinutes).toBe(0);
      expect(
        runWithGrossAnd60mBreak(480 * 60_000 + 1_000).overtimeMinutes,
      ).toBe(0);
      expect(
        runWithGrossAnd60mBreak(480 * 60_000 + 59_999).overtimeMinutes,
      ).toBe(0);
      expect(runWithGrossAnd60mBreak(481 * 60_000).overtimeMinutes).toBe(1);
      expect(
        runWithGrossAnd60mBreak(495 * 60_000 + 45_000).overtimeMinutes,
      ).toBe(15);
      expect(
        runWithGrossAnd60mBreak(545 * 60_000 + 50_000).overtimeMinutes,
      ).toBe(65);

      // Overnight shift 22:00-07:00 with 60m SHIFT_BASELINE_FLOOR and checkout 08:15:40 next day -> 615m40s gross - 60m = 555m40s -> 75m OT
      const nightShift: ShiftCalculationParams & {
        breakDurationMinutes: number;
      } = {
        startTime: '22:00',
        endTime: '07:00',
        isOvernight: true,
        gracePeriodMinutes: 15,
        breakDurationMinutes: 60,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 480,
      };
      const nightWindow = AttendanceCalculationUtil.getShiftWindow(
        dateStr,
        nightShift,
        'Asia/Kolkata',
      );
      const nightMetrics =
        AttendanceCalculationUtil.evaluateCompletedAttendanceMetrics({
          checkInTime: new Date('2026-12-16T22:00:00.000+05:30'),
          checkOutTime: new Date('2026-12-17T08:15:40.000+05:30'),
          shiftWindow: nightWindow,
          shiftParams: nightShift,
          breaks: [],
          breakPolicy: 'SHIFT_BASELINE_FLOOR',
        });
      expect(nightMetrics.totalWorkMinutes).toBe(555);
      expect(nightMetrics.overtimeMinutes).toBe(75);
      expect(nightMetrics.status).toBe(AttendanceStatus.PRESENT);
    });
  });

  describe('General Day Shift (09:30–18:30, 30m grace) + Zero Grace + Overnight + Timezone Late Matrix', () => {
    const generalShift: ShiftCalculationParams = {
      startTime: '09:30',
      endTime: '18:30',
      isOvernight: false,
      gracePeriodMinutes: 30,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
    };

    const windowIst = AttendanceCalculationUtil.getShiftWindow(
      '2026-12-16',
      generalShift,
      'Asia/Kolkata',
    );

    it.each([
      ['09:30:00', false, 0],
      ['09:45:00', false, 0],
      ['10:00:00', false, 0],
      ['10:00:30', true, 0],
      ['10:01:00', true, 1],
      ['10:05:00', true, 5],
      ['10:14:00', true, 14],
      ['11:00:00', true, 60],
      ['13:12:00', true, 192],
    ])(
      'computes grace-adjusted FLOOR lateMinutes for %s IST -> isLate=%s, lateMinutes=%i',
      (timeStr, expectedIsLate, expectedMinutes) => {
        const checkIn = new Date(`2026-12-16T${timeStr}+05:30`);
        expect(
          AttendanceCalculationUtil.calculateLate(checkIn, windowIst),
        ).toEqual({
          isLate: expectedIsLate,
          lateMinutes: expectedMinutes,
        });
      },
    );

    it('handles zero grace period (gracePeriodMinutes = 0)', () => {
      const zeroGraceWindow = AttendanceCalculationUtil.getShiftWindow(
        '2026-12-16',
        { ...generalShift, gracePeriodMinutes: 0 },
        'Asia/Kolkata',
      );
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-12-16T09:30:00+05:30'),
          zeroGraceWindow,
        ),
      ).toEqual({ isLate: false, lateMinutes: 0 });
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-12-16T09:31:00+05:30'),
          zeroGraceWindow,
        ),
      ).toEqual({ isLate: true, lateMinutes: 1 });
    });

    it('handles overnight shift (22:00–07:00, 30m grace) across midnight', () => {
      const nightWindow = AttendanceCalculationUtil.getShiftWindow(
        '2026-12-16',
        {
          ...generalShift,
          startTime: '22:00',
          endTime: '07:00',
          isOvernight: true,
        },
        'Asia/Kolkata',
      );
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-12-16T22:30:00+05:30'),
          nightWindow,
        ),
      ).toEqual({ isLate: false, lateMinutes: 0 });
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-12-16T23:30:00+05:30'),
          nightWindow,
        ),
      ).toEqual({ isLate: true, lateMinutes: 60 });
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-12-17T00:15:00+05:30'),
          nightWindow,
        ),
      ).toEqual({ isLate: true, lateMinutes: 105 });
    });

    it('respects branch timezones (America/New_York and UTC)', () => {
      const nyWindow = AttendanceCalculationUtil.getShiftWindow(
        '2026-12-16',
        generalShift,
        'America/New_York',
      );
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-12-16T10:05:00-05:00'),
          nyWindow,
        ),
      ).toEqual({ isLate: true, lateMinutes: 5 });

      const utcWindow = AttendanceCalculationUtil.getShiftWindow(
        '2026-12-16',
        generalShift,
        'UTC',
      );
      expect(
        AttendanceCalculationUtil.calculateLate(
          new Date('2026-12-16T11:00:00.000Z'),
          utcWindow,
        ),
      ).toEqual({ isLate: true, lateMinutes: 60 });
    });
  });
});
