/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { CronExpression } from '@nestjs/schedule';
import { ATTENDANCE_CONSTANTS } from '../../attendance/constants/attendance.constant';
import { CompOffExpiryScheduler } from './comp-off-expiry.scheduler';
import { CompOffService } from '../services/comp-off.service';

describe('CompOffExpiryScheduler', () => {
  let scheduler: CompOffExpiryScheduler;
  let compOffService: jest.Mocked<CompOffService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CompOffExpiryScheduler,
        {
          provide: CompOffService,
          useValue: {
            expireApprovedCompOffs: jest.fn().mockResolvedValue({
              businessDate: '2026-12-03',
              evaluatedCount: 2,
              expiredCount: 2,
              skippedCount: 0,
              errorCount: 0,
            }),
          },
        },
      ],
    }).compile();

    scheduler = module.get(CompOffExpiryScheduler);
    compOffService = module.get(CompOffService);
  });

  it('should configure daily midnight cron in Asia/Kolkata timezone', () => {
    const cronOptions = Reflect.getMetadata(
      'SCHEDULE_CRON_OPTIONS',
      CompOffExpiryScheduler.prototype.handleDailyCompOffExpiry,
    ) as { cronTime?: string; timeZone?: string } | undefined;

    expect(cronOptions).toBeDefined();
    expect(cronOptions?.cronTime).toBe(CronExpression.EVERY_DAY_AT_MIDNIGHT);
    expect(cronOptions?.timeZone).toBe('Asia/Kolkata');
    expect(cronOptions?.timeZone).toBe(ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE);
  });

  it('should invoke expireApprovedCompOffs during daily cron job', async () => {
    await scheduler.handleDailyCompOffExpiry();
    expect(compOffService.expireApprovedCompOffs).toHaveBeenCalledTimes(1);
  });

  it('should catch errors gracefully without crashing scheduler', async () => {
    compOffService.expireApprovedCompOffs.mockRejectedValueOnce(
      new Error('Transient database timeout'),
    );

    await expect(scheduler.handleDailyCompOffExpiry()).resolves.toBeUndefined();
  });
});
