import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Types } from 'mongoose';
import { ResolveAttendanceRecordDto } from './resolve-attendance-record.dto';
import {
  ATTENDANCE_CONSTANTS,
  BreakType,
  WorkMode,
} from '../constants/attendance.constant';

describe('ResolveAttendanceRecordDto', () => {
  it('accepts valid resolution payload and sanitizes HTML tags from reason and break notes', async () => {
    const valid = plainToInstance(ResolveAttendanceRecordDto, {
      checkInTime: '2026-12-10T09:30:00+05:30',
      checkOutTime: '2026-12-10T18:30:00+05:30',
      workMode: WorkMode.WORK_FROM_HOME,
      branchId: new Types.ObjectId().toString(),
      breaks: [
        {
          startTime: '2026-12-10T13:00:00+05:30',
          endTime: '2026-12-10T13:30:00+05:30',
          type: BreakType.LUNCH,
          note: '  <b>Lunch break</b> offline  ',
        },
      ],
      reason: '  <i>Verified biometric log</i> for missed Dec 10 punch  ',
    });

    expect(valid.reason).toBe('Verified biometric log for missed Dec 10 punch');
    expect(valid.breaks?.[0]?.note).toBe('Lunch break offline');
    expect(await validate(valid)).toHaveLength(0);
  });

  it('rejects missing required fields, too-short sanitized reason, invalid workMode, and invalid branchId', async () => {
    const missing = plainToInstance(ResolveAttendanceRecordDto, {
      reason: '<span>hi</span>',
    });
    const missingErrors = await validate(missing);
    expect(missingErrors.map((e) => e.property)).toEqual(
      expect.arrayContaining(['checkInTime', 'checkOutTime', 'reason']),
    );

    const invalidOptionals = plainToInstance(ResolveAttendanceRecordDto, {
      checkInTime: '09:00',
      checkOutTime: '18:00',
      workMode: 'INVALID_MODE',
      branchId: 'not-a-mongo-id',
      reason: 'Valid reason text',
    });
    const optionalErrors = await validate(invalidOptionals);
    expect(optionalErrors.map((e) => e.property)).toEqual(
      expect.arrayContaining(['workMode', 'branchId']),
    );
  });

  it('rejects more than MAX_BREAKS_PER_DAY break entries or malformed break entries', async () => {
    const tooManyBreaks = plainToInstance(ResolveAttendanceRecordDto, {
      checkInTime: '09:00',
      checkOutTime: '18:00',
      breaks: Array.from(
        { length: ATTENDANCE_CONSTANTS.MAX_BREAKS_PER_DAY + 1 },
        () => ({
          startTime: '13:00',
          endTime: '13:15',
          type: BreakType.PERSONAL,
        }),
      ),
      reason: 'Valid resolution reason',
    });
    const errors = await validate(tooManyBreaks);
    expect(errors.some((e) => e.property === 'breaks')).toBe(true);

    const badBreakItem = plainToInstance(ResolveAttendanceRecordDto, {
      checkInTime: '09:00',
      checkOutTime: '18:00',
      breaks: [
        {
          startTime: '',
          endTime: '13:15',
          type: 'BAD_TYPE',
        },
      ],
      reason: 'Valid resolution reason',
    });
    const nestedErrors = await validate(badBreakItem);
    expect(nestedErrors.some((e) => e.property === 'breaks')).toBe(true);
  });
});
