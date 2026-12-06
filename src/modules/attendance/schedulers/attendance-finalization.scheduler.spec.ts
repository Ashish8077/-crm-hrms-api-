/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import {
  CronExpression,
  ScheduleModule,
  SchedulerRegistry,
} from '@nestjs/schedule';
import { ATTENDANCE_CONSTANTS } from '../constants/attendance.constant';
import { AttendanceFinalizationScheduler } from './attendance-finalization.scheduler';
import { AttendanceFinalizationService } from '../services/attendance-finalization.service';

describe('AttendanceFinalizationScheduler', () => {
  let scheduler: AttendanceFinalizationScheduler;
  let finalizationService: jest.Mocked<AttendanceFinalizationService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AttendanceFinalizationScheduler,
        {
          provide: AttendanceFinalizationService,
          useValue: {
            finalizeAbsences: jest.fn().mockResolvedValue({
              totalEmployeesEvaluated: 10,
              absentCreatedCount: 2,
              alreadyRecordedCount: 8,
              excludedLeaveCount: 0,
              excludedWeeklyOffCount: 0,
              excludedHolidayCount: 0,
              excludedTenureCount: 0,
              shiftNotEndedCount: 0,
            }),
          },
        },
      ],
    }).compile();

    scheduler = module.get(AttendanceFinalizationScheduler);
    finalizationService = module.get(AttendanceFinalizationService);
  });

  it('should configure daily 8AM cron in Asia/Kolkata timezone', () => {
    const cronOptions = Reflect.getMetadata(
      'SCHEDULE_CRON_OPTIONS',
      AttendanceFinalizationScheduler.prototype.handleDailyAbsenceFinalization,
    ) as { name?: string; cronTime?: string; timeZone?: string } | undefined;

    expect(cronOptions).toBeDefined();
    expect(cronOptions?.name).toBe('attendance-daily-finalization');
    expect(cronOptions?.cronTime).toBe(CronExpression.EVERY_DAY_AT_8AM);
    expect(cronOptions?.timeZone).toBe(ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE);
  });

  it('should invoke finalizeAbsences during daily cron job', async () => {
    await scheduler.handleDailyAbsenceFinalization();
    expect(finalizationService.finalizeAbsences).toHaveBeenCalledTimes(1);
  });

  it('should catch errors gracefully and log failures safely', async () => {
    const loggerErrorSpy = jest
      .spyOn(
        (scheduler as unknown as { logger: { error: jest.Mock } }).logger,
        'error',
      )
      .mockImplementation();
    finalizationService.finalizeAbsences.mockRejectedValueOnce(
      new Error('Mongo connection lost'),
    );

    await expect(
      scheduler.handleDailyAbsenceFinalization(),
    ).resolves.toBeUndefined();
    expect(loggerErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Mongo connection lost'),
      expect.any(String),
    );
  });

  it('should register exactly one attendance-daily-finalization cron job via ScheduleModule.forRoot()', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ScheduleModule.forRoot()],
      providers: [
        AttendanceFinalizationScheduler,
        {
          provide: AttendanceFinalizationService,
          useValue: {
            finalizeAbsences: jest.fn(),
          },
        },
      ],
    }).compile();

    await moduleRef.init();
    try {
      const registry = moduleRef.get(SchedulerRegistry);
      const cronJobs = registry.getCronJobs();
      expect(cronJobs.size).toBe(1);
      expect(cronJobs.has('attendance-daily-finalization')).toBe(true);
    } finally {
      await moduleRef.close();
    }
  });
});
