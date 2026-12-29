/* eslint-disable @typescript-eslint/unbound-method */
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import {
  CronExpression,
  ScheduleModule,
  SchedulerRegistry,
} from '@nestjs/schedule';
import { ATTENDANCE_CONSTANTS } from '../constants/attendance.constant';
import { AttendanceFinalizationScheduler } from './attendance-finalization.scheduler';
import { AttendanceFinalizationService } from '../services/attendance-finalization.service';

const mockMetrics = {
  totalEmployeesEvaluated: 10,
  absentCreatedCount: 2,
  alreadyRecordedCount: 8,
  excludedLeaveCount: 0,
  excludedWeeklyOffCount: 0,
  excludedHolidayCount: 0,
  excludedTenureCount: 0,
  shiftNotEndedCount: 0,
};

describe('AttendanceFinalizationScheduler', () => {
  let scheduler: AttendanceFinalizationScheduler;
  let finalizationService: jest.Mocked<AttendanceFinalizationService>;
  let configService: { get: jest.Mock };

  beforeEach(async () => {
    configService = {
      get: jest.fn().mockReturnValue(true),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AttendanceFinalizationScheduler,
        {
          provide: ConfigService,
          useValue: configService,
        },
        {
          provide: AttendanceFinalizationService,
          useValue: {
            finalizeAbsences: jest.fn().mockResolvedValue(mockMetrics),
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

  it('should invoke finalizeAbsences during daily cron job when cron is enabled', async () => {
    await scheduler.handleDailyAbsenceFinalization();
    expect(configService.get).toHaveBeenCalledWith(
      'attendance.absenceFinalizationCronEnabled',
    );
    expect(finalizationService.finalizeAbsences).toHaveBeenCalledTimes(1);
  });

  it('should skip finalizeAbsences when ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED config is false', async () => {
    configService.get.mockReturnValue(false);

    await scheduler.handleDailyAbsenceFinalization();

    expect(scheduler.isScheduledCronEnabled()).toBe(false);
    expect(finalizationService.finalizeAbsences).not.toHaveBeenCalled();
  });

  it('should default to disabled in development/test and enabled in production when ConfigService is absent', async () => {
    const origNodeEnv = process.env.NODE_ENV;
    const origOverride =
      process.env.ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED;

    try {
      delete process.env.ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED;
      const standaloneScheduler = new AttendanceFinalizationScheduler(
        finalizationService,
      );

      process.env.NODE_ENV = 'development';
      expect(standaloneScheduler.isScheduledCronEnabled()).toBe(false);
      await standaloneScheduler.handleDailyAbsenceFinalization();
      expect(finalizationService.finalizeAbsences).not.toHaveBeenCalled();

      process.env.NODE_ENV = 'test';
      expect(standaloneScheduler.isScheduledCronEnabled()).toBe(false);
      await standaloneScheduler.handleDailyAbsenceFinalization();
      expect(finalizationService.finalizeAbsences).not.toHaveBeenCalled();

      process.env.NODE_ENV = 'production';
      expect(standaloneScheduler.isScheduledCronEnabled()).toBe(true);
      await standaloneScheduler.handleDailyAbsenceFinalization();
      expect(finalizationService.finalizeAbsences).toHaveBeenCalledTimes(1);

      process.env.NODE_ENV = 'development';
      process.env.ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED = 'true';
      expect(standaloneScheduler.isScheduledCronEnabled()).toBe(true);
      await standaloneScheduler.handleDailyAbsenceFinalization();
      expect(finalizationService.finalizeAbsences).toHaveBeenCalledTimes(2);
    } finally {
      process.env.NODE_ENV = origNodeEnv;
      if (origOverride === undefined) {
        delete process.env.ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED;
      } else {
        process.env.ATTENDANCE_ABSENCE_FINALIZATION_CRON_ENABLED = origOverride;
      }
    }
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
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue(false),
          },
        },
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
