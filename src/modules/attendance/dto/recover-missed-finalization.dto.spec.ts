import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Types } from 'mongoose';
import { RecoverMissedFinalizationDto } from './recover-missed-finalization.dto';
import { ATTENDANCE_CONSTANTS } from '../constants/attendance.constant';

describe('RecoverMissedFinalizationDto', () => {
  it('sanitizes HTML tags from reason and validates transformed length >= 5', async () => {
    const valid = plainToInstance(RecoverMissedFinalizationDto, {
      startDate: '2026-12-20',
      endDate: '2026-12-22',
      branchId: new Types.ObjectId().toString(),
      reason: '  <b>Cron outage recovery</b> after reboot  ',
    });
    expect(valid.reason).toBe('Cron outage recovery after reboot');
    expect(await validate(valid)).toHaveLength(0);

    const htmlTooShort = plainToInstance(RecoverMissedFinalizationDto, {
      startDate: '2026-12-20',
      endDate: '2026-12-22',
      branchId: new Types.ObjectId().toString(),
      reason: '<script>alert(1)</script>',
    });
    expect(htmlTooShort.reason).toBe('alert(1)');

    const blankAfterStrip = plainToInstance(RecoverMissedFinalizationDto, {
      startDate: '2026-12-20',
      endDate: '2026-12-22',
      branchId: new Types.ObjectId().toString(),
      reason: '<script></script>   hi   ',
    });
    expect(blankAfterStrip.reason).toBe('hi');
    const errors = await validate(blankAfterStrip);
    expect(errors.some((e) => e.property === 'reason')).toBe(true);
  });

  it('rejects >200 employeeIds, invalid Mongo IDs, and malformed YYYY-MM-DD dates', async () => {
    const tooMany = plainToInstance(RecoverMissedFinalizationDto, {
      startDate: '2026-12-20',
      endDate: '2026-12-22',
      employeeIds: Array.from(
        {
          length: ATTENDANCE_CONSTANTS.MAX_FINALIZATION_RECOVERY_EMPLOYEES + 1,
        },
        () => new Types.ObjectId().toString(),
      ),
      reason: 'Valid reason for bulk check',
    });
    const tooManyErrors = await validate(tooMany);
    expect(tooManyErrors.some((e) => e.property === 'employeeIds')).toBe(true);

    const badFields = plainToInstance(RecoverMissedFinalizationDto, {
      startDate: '20-12-2026',
      endDate: 'bad',
      branchId: 'not-an-object-id',
      employeeIds: ['invalid-id'],
      reason: 'Valid reason text',
    });
    const badErrors = await validate(badFields);
    expect(badErrors.map((e) => e.property)).toEqual(
      expect.arrayContaining([
        'startDate',
        'endDate',
        'branchId',
        'employeeIds',
      ]),
    );
  });
});
