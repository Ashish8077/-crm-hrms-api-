/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-assignment */
jest.mock('@nestjs/schedule', () => ({
  Cron: () => () => {},
  CronExpression: {
    EVERY_DAY_AT_8AM: '0 8 * * *',
  },
}));

import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { AttendanceFinalizationService } from './attendance-finalization.service';
import { AttendanceFinalizationScheduler } from '../schedulers/attendance-finalization.scheduler';
import {
  AttendanceRepository,
  AttendanceLean,
} from '../repositories/attendance.repository';
import {
  EmployeeRepository,
  EmployeeLean,
} from '../../employees/repositories/employee.repository';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { ShiftService } from './shift.service';
import { ShiftLean } from '../repositories/shift.repository';
import { WeeklyOffService } from '../../work-schedules/services/weekly-off.service';
import {
  HolidayLean,
  HolidayRepository,
} from '../../leaves/repositories/holiday.repository';
import {
  LeaveRequestLean,
  LeaveRequestRepository,
} from '../../leaves/repositories/leave-request.repository';
import {
  AttendanceSource,
  AttendanceStatus,
} from '../constants/attendance.constant';
import {
  HalfDaySession,
  HolidayType,
  LeaveRequestStatus,
} from '../../leaves/constants/leaves.constant';
import { EmploymentStatus } from '../../employees/constants/employee.constant';
import { PayrollPeriodRepository } from '../../payroll-periods/repositories/payroll-period.repository';
import { PayrollPeriodStatus } from '../../payroll-periods/constants/payroll-period.constant';
import { PayrollPeriodLean } from '../../payroll-periods/schemas/payroll-period.schema';
import { Branch } from '../../branches/schemas/branch.schema';

describe('Attendance Absence Finalization Workflow (Simplified)', () => {
  let service: AttendanceFinalizationService;
  let scheduler: AttendanceFinalizationScheduler;

  let attendanceRepo: jest.Mocked<AttendanceRepository>;
  let employeeRepo: jest.Mocked<EmployeeRepository>;
  let branchRepo: jest.Mocked<BranchRepository>;
  let shiftService: jest.Mocked<ShiftService>;
  let weeklyOffService: jest.Mocked<WeeklyOffService>;
  let holidayRepo: jest.Mocked<HolidayRepository>;
  let leaveRequestRepo: jest.Mocked<LeaveRequestRepository>;
  let payrollPeriodRepo: jest.Mocked<PayrollPeriodRepository>;

  const branchId = new Types.ObjectId();
  const employeeId = new Types.ObjectId();
  const shiftId = new Types.ObjectId();

  const mockBranch: Branch = {
    _id: branchId,
    name: 'Bangalore Branch',
    code: 'BLR',
    companyId: new Types.ObjectId(),
    timezone: 'Asia/Kolkata',
    isActive: true,
    deletedAt: null,
  } as unknown as Branch;

  const mockEmployee: EmployeeLean = {
    _id: employeeId,
    employeeCode: 'EMP-001',
    firstName: 'John',
    lastName: 'Doe',
    employmentStatus: EmploymentStatus.ACTIVE,
    branchId,
    shiftId,
    dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
    deletedAt: null,
  } as unknown as EmployeeLean;

  const mockDayShift: ShiftLean = {
    _id: shiftId,
    name: 'Day Shift',
    code: 'DAY',
    startTime: '09:00',
    endTime: '18:00',
    isOvernight: false,
    gracePeriodMinutes: 15,
    minWorkMinutesForFullDay: 480,
    minWorkMinutesForHalfDay: 240,
    overtimeThresholdMinutes: 480,
    isActive: true,
    isDefault: true,
  } as unknown as ShiftLean;

  const mockOvernightShift: ShiftLean = {
    _id: shiftId,
    name: 'Night Shift',
    code: 'NIGHT',
    startTime: '22:00',
    endTime: '06:00',
    isOvernight: true,
    gracePeriodMinutes: 15,
    minWorkMinutesForFullDay: 480,
    minWorkMinutesForHalfDay: 240,
    overtimeThresholdMinutes: 480,
    isActive: true,
    isDefault: false,
  } as unknown as ShiftLean;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AttendanceFinalizationService,
        AttendanceFinalizationScheduler,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn().mockReturnValue(true),
          },
        },
        {
          provide: AttendanceRepository,
          useValue: {
            findByEmployeeAndDate: jest.fn().mockResolvedValue(null),
            expireStaleSession: jest.fn().mockResolvedValue(null),
            createAbsentRecord: jest.fn().mockResolvedValue({
              created: true,
              attendance: { _id: new Types.ObjectId() } as AttendanceLean,
            }),
            isDuplicateKeyError: jest.fn().mockReturnValue(false),
          },
        },
        {
          provide: EmployeeRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue(mockEmployee),
            findEligibleForFinalization: jest
              .fn()
              .mockResolvedValue([mockEmployee]),
          },
        },
        {
          provide: BranchRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue(mockBranch),
          },
        },
        {
          provide: ShiftService,
          useValue: {
            resolveShift: jest.fn().mockResolvedValue(mockDayShift),
          },
        },
        {
          provide: WeeklyOffService,
          useValue: {
            isWeeklyOff: jest.fn().mockResolvedValue(false),
          },
        },
        {
          provide: HolidayRepository,
          useValue: {
            findApplicableHolidays: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: LeaveRequestRepository,
          useValue: {
            findOverlappingRequests: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: PayrollPeriodRepository,
          useValue: {
            findLockedOverlappingPeriod: jest.fn().mockResolvedValue(null),
          },
        },
      ],
    }).compile();

    service = module.get<AttendanceFinalizationService>(
      AttendanceFinalizationService,
    );
    scheduler = module.get<AttendanceFinalizationScheduler>(
      AttendanceFinalizationScheduler,
    );
    attendanceRepo = module.get(AttendanceRepository);
    employeeRepo = module.get(EmployeeRepository);
    branchRepo = module.get(BranchRepository);
    shiftService = module.get(ShiftService);
    weeklyOffService = module.get(WeeklyOffService);
    holidayRepo = module.get(HolidayRepository);
    leaveRequestRepo = module.get(LeaveRequestRepository);
    payrollPeriodRepo = module.get(PayrollPeriodRepository);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('TC-AF-01A: Rejects/skips finalization before scheduled shift end plus grace period (Standard Daytime Shift)', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-15T12:00:00.000Z')); // 17:30 IST

      const metrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
        employeeId,
      });

      expect(metrics.shiftNotEndedCount).toBe(1);
      expect(metrics.absentCreatedCount).toBe(0);
      expect(attendanceRepo.createAbsentRecord).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-01B: Successfully creates ABSENT record after scheduled shift end plus grace period (Standard Daytime Shift)', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-15T13:00:00.000Z')); // 18:30 IST

      const metrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
        employeeId,
      });

      expect(metrics.shiftNotEndedCount).toBe(0);
      expect(metrics.absentCreatedCount).toBe(1);
      expect(attendanceRepo.createAbsentRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId,
          attendanceDate: '2026-10-15',
          status: AttendanceStatus.ABSENT,
          checkInSource: AttendanceSource.SYSTEM,
          totalWorkMinutes: 0,
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-02A: Skips overnight shift during midnight hours while shift is still active', async () => {
    jest.useFakeTimers();
    try {
      shiftService.resolveShift.mockResolvedValue(mockOvernightShift);
      jest.setSystemTime(new Date('2026-10-15T19:30:00.000Z')); // Oct 16 01:00 IST

      const metrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
        employeeId,
      });

      expect(metrics.shiftNotEndedCount).toBe(1);
      expect(metrics.absentCreatedCount).toBe(0);
      expect(attendanceRepo.createAbsentRecord).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-02B: Finalizes overnight shift after morning cutoff (06:15 IST) elapses', async () => {
    jest.useFakeTimers();
    try {
      shiftService.resolveShift.mockResolvedValue(mockOvernightShift);
      jest.setSystemTime(new Date('2026-10-16T01:30:00.000Z')); // Oct 16 07:00 IST

      const metrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
        employeeId,
      });

      expect(metrics.shiftNotEndedCount).toBe(0);
      expect(metrics.absentCreatedCount).toBe(1);
      expect(attendanceRepo.createAbsentRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          attendanceDate: '2026-10-15',
          status: AttendanceStatus.ABSENT,
          shiftSnapshot: expect.objectContaining({
            isOvernight: true,
            startTime: '22:00',
            endTime: '06:00',
          }),
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-03: Respects branch-specific timezone rather than server UTC time', async () => {
    jest.useFakeTimers();
    try {
      const usBranchId = new Types.ObjectId();
      const usBranch = {
        _id: usBranchId,
        name: 'New York Office',
        code: 'NYC',
        timezone: 'America/New_York',
        isActive: true,
        deletedAt: null,
      } as unknown as Branch;

      const usEmployee: EmployeeLean = {
        ...mockEmployee,
        branchId: usBranchId,
      };

      branchRepo.findById.mockResolvedValue(usBranch);
      employeeRepo.findById.mockResolvedValue(usEmployee);

      // At 21:00 UTC (17:00 EDT), New York office shift has NOT ended yet
      jest.setSystemTime(new Date('2026-10-15T21:00:00.000Z'));

      let metrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
        employeeId,
      });

      expect(metrics.shiftNotEndedCount).toBe(1);
      expect(metrics.absentCreatedCount).toBe(0);

      // At 23:00 UTC (19:00 EDT), shift cutoff (18:15 EDT) has passed
      jest.setSystemTime(new Date('2026-10-15T23:00:00.000Z'));

      metrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
        employeeId,
      });

      expect(metrics.shiftNotEndedCount).toBe(0);
      expect(metrics.absentCreatedCount).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-04: Never overwrites an existing attendance record (CHECKED_IN, PRESENT, ON_LEAVE, REGULARIZED)', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-15T14:00:00.000Z'));

      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        _id: new Types.ObjectId(),
        employeeId,
        attendanceDate: '2026-10-15',
        status: AttendanceStatus.CHECKED_IN,
      } as AttendanceLean);

      const metrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
        employeeId,
      });

      expect(metrics.alreadyRecordedCount).toBe(1);
      expect(metrics.absentCreatedCount).toBe(0);
      expect(attendanceRepo.createAbsentRecord).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-05: Excludes approved full-day leave from absence marking', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-15T14:00:00.000Z'));

      leaveRequestRepo.findOverlappingRequests.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          employeeId,
          status: LeaveRequestStatus.APPROVED,
          isHalfDay: false,
          startDate: '2026-10-15',
          endDate: '2026-10-15',
        } as unknown as LeaveRequestLean,
      ]);

      const metrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
        employeeId,
      });

      expect(metrics.excludedLeaveCount).toBe(1);
      expect(metrics.absentCreatedCount).toBe(0);
      expect(attendanceRepo.createAbsentRecord).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-06: Never marks an approved half-day leave as a full-day absence', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-15T14:00:00.000Z'));

      leaveRequestRepo.findOverlappingRequests.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          employeeId,
          status: LeaveRequestStatus.APPROVED,
          isHalfDay: true,
          halfDaySession: HalfDaySession.FIRST_HALF,
          startDate: '2026-10-15',
          endDate: '2026-10-15',
        } as unknown as LeaveRequestLean,
      ]);

      const metrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
        employeeId,
      });

      expect(metrics.excludedLeaveCount).toBe(1);
      expect(metrics.absentCreatedCount).toBe(0);
      expect(attendanceRepo.createAbsentRecord).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-07: Excludes configured weekly offs from absence marking', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-18T14:00:00.000Z'));

      weeklyOffService.isWeeklyOff.mockResolvedValue(true);

      const metrics = await service.finalizeAbsences({
        targetDate: '2026-10-18',
        employeeId,
      });

      expect(metrics.excludedWeeklyOffCount).toBe(1);
      expect(metrics.absentCreatedCount).toBe(0);
      expect(attendanceRepo.createAbsentRecord).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-08: Excludes mandatory holidays (PUBLIC/REGIONAL/COMPANY) but evaluates OPTIONAL holidays as working days', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-02T14:00:00.000Z'));

      // Test 1: Mandatory PUBLIC holiday (Gandhi Jayanti) -> excluded from absence marking
      holidayRepo.findApplicableHolidays.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          name: 'Gandhi Jayanti',
          date: '2026-10-02',
          type: HolidayType.PUBLIC,
          isActive: true,
          deletedAt: null,
        } as unknown as HolidayLean,
      ]);

      let metrics = await service.finalizeAbsences({
        targetDate: '2026-10-02',
        employeeId,
      });

      expect(metrics.excludedHolidayCount).toBe(1);
      expect(metrics.absentCreatedCount).toBe(0);
      expect(attendanceRepo.createAbsentRecord).not.toHaveBeenCalled();

      // Test 2: OPTIONAL holiday -> NOT treated as mandatory holiday when employee selection is not supported
      holidayRepo.findApplicableHolidays.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          name: 'Optional Cultural Festival',
          date: '2026-10-05',
          type: HolidayType.OPTIONAL,
          isActive: true,
          deletedAt: null,
        } as unknown as HolidayLean,
      ]);

      jest.setSystemTime(new Date('2026-10-05T14:00:00.000Z'));

      metrics = await service.finalizeAbsences({
        targetDate: '2026-10-05',
        employeeId,
      });

      expect(metrics.excludedHolidayCount).toBe(0);
      expect(metrics.absentCreatedCount).toBe(1);
      expect(attendanceRepo.createAbsentRecord).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-08B: Memoizes weekly-off and holiday lookups across multiple employees in the same branch and date', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-06T14:00:00.000Z'));

      const otherBranchId = new Types.ObjectId();
      const emp1 = { ...mockEmployee, _id: new Types.ObjectId(), branchId };
      const emp2 = { ...mockEmployee, _id: new Types.ObjectId(), branchId };
      const emp3 = { ...mockEmployee, _id: new Types.ObjectId(), branchId };
      const empOtherBranch = {
        ...mockEmployee,
        _id: new Types.ObjectId(),
        branchId: otherBranchId,
      };

      employeeRepo.findEligibleForFinalization.mockResolvedValue([
        emp1,
        emp2,
        emp3,
        empOtherBranch,
      ]);
      branchRepo.findById.mockResolvedValue(mockBranch);
      weeklyOffService.isWeeklyOff.mockResolvedValue(false);
      holidayRepo.findApplicableHolidays.mockResolvedValue([]);

      const metrics = await service.finalizeAbsences({
        targetDate: '2026-10-06',
      });

      expect(metrics.totalEmployeesEvaluated).toBe(4);
      expect(metrics.absentCreatedCount).toBe(4);
      // 3 employees in branchId + 1 employee in otherBranchId => only 2 unique (branchId, date) lookups
      expect(weeklyOffService.isWeeklyOff).toHaveBeenCalledTimes(2);
      expect(holidayRepo.findApplicableHolidays).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-09: Excludes dates before dateOfJoining and after authoritative effective end date', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-11-15T14:00:00.000Z'));

      const tenuredEmployee = {
        ...mockEmployee,
        dateOfJoining: new Date('2026-06-01T00:00:00.000Z'),
        lastWorkingDate: new Date('2026-10-31T12:00:00.000Z'),
        employmentStatus: EmploymentStatus.NOTICE_PERIOD,
      } as unknown as EmployeeLean;

      employeeRepo.findById.mockResolvedValue(tenuredEmployee);

      let metrics = await service.finalizeAbsences({
        targetDate: '2026-05-15',
        employeeId,
      });
      expect(metrics.excludedTenureCount).toBe(1);
      expect(metrics.absentCreatedCount).toBe(0);

      metrics = await service.finalizeAbsences({
        targetDate: '2026-11-05',
        employeeId,
      });
      expect(metrics.excludedTenureCount).toBe(1);
      expect(metrics.absentCreatedCount).toBe(0);

      metrics = await service.finalizeAbsences({
        targetDate: '2026-08-15',
        employeeId,
      });
      expect(metrics.excludedTenureCount).toBe(0);
      expect(metrics.absentCreatedCount).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-10: Handles duplicate-key races safely via atomic createAbsentRecord without throwing', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-15T14:00:00.000Z'));

      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.createAbsentRecord.mockResolvedValue({ created: false });

      const metrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
        employeeId,
      });

      expect(metrics.absentCreatedCount).toBe(0);
      expect(metrics.alreadyRecordedCount).toBe(1);
      expect(metrics.errorCount).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-11: Employee failure does not abort processing of remaining employees in the batch', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-15T14:00:00.000Z'));

      const shift2Id = new Types.ObjectId();
      const emp1: EmployeeLean = {
        ...mockEmployee,
        _id: new Types.ObjectId(),
        employeeCode: 'EMP-1',
      };
      const emp2: EmployeeLean = {
        ...mockEmployee,
        _id: new Types.ObjectId(),
        shiftId: shift2Id,
        employeeCode: 'EMP-2',
      };
      const emp3: EmployeeLean = {
        ...mockEmployee,
        _id: new Types.ObjectId(),
        employeeCode: 'EMP-3',
      };

      employeeRepo.findEligibleForFinalization.mockResolvedValue([
        emp1,
        emp2,
        emp3,
      ]);

      shiftService.resolveShift.mockImplementation((sId) => {
        if (sId?.toString() === shift2Id.toString()) {
          throw new Error('Database timeout resolving shift');
        }
        return Promise.resolve(mockDayShift);
      });

      const metrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
      });

      expect(metrics.totalEmployeesEvaluated).toBe(3);
      expect(metrics.errorCount).toBe(1);
      expect(metrics.errors[0].employeeId).toBe(emp2._id.toString());
      expect(metrics.absentCreatedCount).toBe(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-12: Daily scheduler triggers finalizeAbsences on schedule', async () => {
    const finalizeSpy = jest
      .spyOn(service, 'finalizeAbsences')
      .mockResolvedValue({
        totalEmployeesEvaluated: 50,
        absentCreatedCount: 5,
        alreadyRecordedCount: 45,
        excludedLeaveCount: 0,
        excludedWeeklyOffCount: 0,
        excludedHolidayCount: 0,
        excludedTenureCount: 0,
        shiftNotEndedCount: 0,
        errorCount: 0,
        errors: [],
        durationMs: 25,
        evaluatedDates: ['2026-10-14', '2026-10-15'],
      });

    await scheduler.handleDailyAbsenceFinalization();

    expect(finalizeSpy).toHaveBeenCalledTimes(1);
  });

  it('TC-AF-13: Scheduler safely catches and logs errors without throwing unhandled exceptions', async () => {
    jest
      .spyOn(service, 'finalizeAbsences')
      .mockRejectedValue(new Error('Unexpected database disconnection'));

    const loggerErrorSpy = jest
      .spyOn(
        (scheduler as unknown as { logger: { error: () => void } }).logger,
        'error',
      )
      .mockImplementation(() => {});

    await expect(
      scheduler.handleDailyAbsenceFinalization(),
    ).resolves.not.toThrow();

    expect(loggerErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Unexpected database disconnection'),
      expect.anything(),
    );
  });

  it('TC-AF-14: PENDING_APPROVAL employees are strictly excluded from absence generation and never marked ABSENT', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-15T14:00:00.000Z'));

      const pendingEmployee: EmployeeLean = {
        ...mockEmployee,
        _id: new Types.ObjectId(),
        employeeCode: 'EMP-PENDING',
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        dateOfJoining: new Date('2026-10-01T00:00:00.000Z'),
      };

      employeeRepo.findEligibleForFinalization.mockResolvedValue([
        pendingEmployee,
      ]);

      const metrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
      });

      expect(metrics.totalEmployeesEvaluated).toBe(1);
      expect(metrics.absentCreatedCount).toBe(0);
      expect(metrics.excludedTenureCount).toBe(1);
      expect(attendanceRepo.createAbsentRecord).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-15: PROBATION and ACTIVE employees are finalized normally for unrecorded shift days', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-15T14:00:00.000Z'));

      const probationEmp: EmployeeLean = {
        ...mockEmployee,
        _id: new Types.ObjectId(),
        employeeCode: 'EMP-PROB',
        employmentStatus: EmploymentStatus.PROBATION,
      };
      const activeEmp: EmployeeLean = {
        ...mockEmployee,
        _id: new Types.ObjectId(),
        employeeCode: 'EMP-ACT',
        employmentStatus: EmploymentStatus.ACTIVE,
      };

      employeeRepo.findEligibleForFinalization.mockResolvedValue([
        probationEmp,
        activeEmp,
      ]);

      const metrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
      });

      expect(metrics.totalEmployeesEvaluated).toBe(2);
      expect(metrics.absentCreatedCount).toBe(2);
      expect(attendanceRepo.createAbsentRecord).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-16: Historical absence finalization preserves legitimate records for TERMINATED and RESIGNED employees within tenure and excludes post-tenure dates', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-11-15T14:00:00.000Z'));

      const terminatedEmp: EmployeeLean = {
        ...mockEmployee,
        _id: new Types.ObjectId(),
        employeeCode: 'EMP-TERM',
        employmentStatus: EmploymentStatus.TERMINATED,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
        terminationDate: new Date('2026-10-31T23:59:59.999Z'),
      };

      // 1. Within employment tenure (2026-10-15) -> creates ABSENT record
      employeeRepo.findEligibleForFinalization.mockResolvedValue([
        terminatedEmp,
      ]);
      const metricsWithinTenure = await service.finalizeAbsences({
        targetDate: '2026-10-15',
      });
      expect(metricsWithinTenure.absentCreatedCount).toBe(1);

      // 2. After termination date (2026-11-05) -> excluded via tenure bounds
      attendanceRepo.createAbsentRecord.mockClear();
      const metricsAfterTenure = await service.finalizeAbsences({
        targetDate: '2026-11-05',
      });
      expect(metricsAfterTenure.absentCreatedCount).toBe(0);
      expect(metricsAfterTenure.excludedTenureCount).toBe(1);
      expect(attendanceRepo.createAbsentRecord).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-17: Finalizing absence preserves custom breakDurationMinutes (30m) on absent shiftSnapshot', async () => {
    jest.useFakeTimers();
    try {
      shiftService.resolveShift.mockResolvedValue({
        ...mockDayShift,
        breakDurationMinutes: 30,
      });
      jest.setSystemTime(new Date('2026-10-15T14:00:00.000Z'));

      await service.finalizeAbsences({
        targetDate: '2026-10-15',
        employeeId,
      });

      expect(attendanceRepo.createAbsentRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          shiftSnapshot: expect.objectContaining({
            breakDurationMinutes: 30,
          }),
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-18: Transitions expired CHECKED_IN / ON_BREAK sessions to INCOMPLETE while keeping active overnight morning overtime sessions open', async () => {
    jest.useFakeTimers();
    try {
      const openDocId = new Types.ObjectId();
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        _id: openDocId,
        employeeId,
        attendanceDate: '2026-10-15',
        status: AttendanceStatus.CHECKED_IN,
        checkOutTime: null,
        shiftSnapshot: {
          name: mockDayShift.name,
          code: mockDayShift.code,
          startTime: '09:00',
          endTime: '18:00',
          isOvernight: false,
          gracePeriodMinutes: 15,
          breakDurationMinutes: 60,
          minWorkMinutesForFullDay: 480,
          minWorkMinutesForHalfDay: 240,
          overtimeThresholdMinutes: 480,
        },
      } as unknown as AttendanceLean);
      attendanceRepo.expireStaleSession.mockResolvedValue({
        _id: openDocId,
        status: AttendanceStatus.INCOMPLETE,
      } as unknown as AttendanceLean);

      // Next morning 08:00 AM IST (02:30Z): Day shift ended at 18:00 + 6h expiry = 00:00 -> EXPIRED
      jest.setSystemTime(new Date('2026-10-16T02:30:00.000Z'));
      const expiredMetrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
        employeeId,
      });
      expect(attendanceRepo.expireStaleSession).toHaveBeenCalledWith(
        openDocId,
        expect.stringContaining('2026-10-15'),
      );
      expect(expiredMetrics.expiredSessionsClosedCount).toBe(1);

      // Overnight shift (22:00-07:00) at 08:00 AM IST next morning: within 6h overtime cutoff (13:00 IST) -> NOT expired
      attendanceRepo.expireStaleSession.mockClear();
      shiftService.resolveShift.mockResolvedValue({
        ...mockOvernightShift,
        endTime: '07:00',
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        _id: openDocId,
        employeeId,
        attendanceDate: '2026-10-15',
        status: AttendanceStatus.CHECKED_IN,
        checkOutTime: null,
        shiftSnapshot: {
          name: 'Night Shift',
          code: 'NIGHT',
          startTime: '22:00',
          endTime: '07:00',
          isOvernight: true,
          gracePeriodMinutes: 15,
          breakDurationMinutes: 60,
          minWorkMinutesForFullDay: 480,
          minWorkMinutesForHalfDay: 240,
          overtimeThresholdMinutes: 480,
        },
      } as unknown as AttendanceLean);

      const activeOvernightMetrics = await service.finalizeAbsences({
        targetDate: '2026-10-15',
        employeeId,
      });
      expect(attendanceRepo.expireStaleSession).not.toHaveBeenCalled();
      expect(activeOvernightMetrics.expiredSessionsClosedCount).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-19 (P1-03): Skips absence creation and stale-session closure on dates overlapping APPROVED or FINALIZED payroll periods', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-10-16T13:00:00.000Z'));

      payrollPeriodRepo.findLockedOverlappingPeriod.mockImplementation(
        (startDate: string) => {
          if (startDate === '2026-10-14') {
            return Promise.resolve({
              _id: new Types.ObjectId(),
              periodCode: 'PR-2026-10-A',
              status: PayrollPeriodStatus.APPROVED,
            } as unknown as PayrollPeriodLean);
          }
          if (startDate === '2026-10-15') {
            return Promise.resolve({
              _id: new Types.ObjectId(),
              periodCode: 'PR-2026-10-F',
              status: PayrollPeriodStatus.FINALIZED,
            } as unknown as PayrollPeriodLean);
          }
          return Promise.resolve(null);
        },
      );

      attendanceRepo.findByEmployeeAndDate.mockImplementation(
        (_empId, dateStr) => {
          if (dateStr === '2026-10-15') {
            return Promise.resolve({
              _id: new Types.ObjectId(),
              employeeId,
              attendanceDate: '2026-10-15',
              status: AttendanceStatus.CHECKED_IN,
              checkOutTime: null,
              shiftSnapshot: {
                name: mockDayShift.name,
                code: mockDayShift.code,
                startTime: '09:00',
                endTime: '18:00',
                isOvernight: false,
                gracePeriodMinutes: 15,
                breakDurationMinutes: 60,
                minWorkMinutesForFullDay: 480,
                minWorkMinutesForHalfDay: 240,
                overtimeThresholdMinutes: 480,
              },
            } as unknown as AttendanceLean);
          }
          return Promise.resolve(null);
        },
      );

      // 2026-10-14 (APPROVED), 2026-10-15 (FINALIZED open session), 2026-10-16 (unlocked -> absent created)
      const metrics = await service.finalizeAbsences({
        lookbackDays: 2,
        employeeId,
      });

      expect(metrics.excludedLockedPayrollCount).toBe(2);
      expect(metrics.absentCreatedCount).toBe(1);
      expect(attendanceRepo.expireStaleSession).not.toHaveBeenCalled();
      expect(attendanceRepo.createAbsentRecord).toHaveBeenCalledTimes(1);
      expect(attendanceRepo.createAbsentRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          attendanceDate: '2026-10-16',
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-20 (Batch 3 P1): Passes minDate lookback to findEligibleForFinalization and finalizes eligible last working day (including overnight shifts) without marking post-separation dates ABSENT', async () => {
    jest.useFakeTimers();
    try {
      // 2026-12-27 08:00 IST = 2026-12-27T02:30:00.000Z
      jest.setSystemTime(new Date('2026-12-27T02:30:00.000Z'));

      const nightShift = {
        ...mockDayShift,
        _id: new Types.ObjectId(),
        startTime: '22:00',
        endTime: '07:00',
        isOvernight: true,
        gracePeriodMinutes: 30,
      };
      shiftService.resolveShift.mockResolvedValue(nightShift);

      const terminatedOnDec26: EmployeeLean = {
        ...mockEmployee,
        _id: new Types.ObjectId(),
        employeeCode: 'EMP-TERM-NIGHT',
        employmentStatus: EmploymentStatus.TERMINATED,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
        lastWorkingDate: new Date('2026-12-26T18:00:00.000Z'), // 2026-12-26 23:30 IST
        terminationDate: new Date('2026-12-26T18:00:00.000Z'),
      };
      employeeRepo.findEligibleForFinalization.mockResolvedValue([
        terminatedOnDec26,
      ]);

      const metrics = await service.finalizeAbsences();

      // Cron evaluates 2026-12-25, 2026-12-26, 2026-12-27 -> earliest 2026-12-25 -> minDate = 2026-12-23T00:00:00.000Z
      expect(employeeRepo.findEligibleForFinalization).toHaveBeenCalledWith(
        undefined,
        new Date('2026-12-23T00:00:00.000Z'),
      );
      expect(metrics.absentCreatedCount).toBe(2);
      expect(metrics.excludedTenureCount).toBe(1);
      expect(attendanceRepo.createAbsentRecord).toHaveBeenCalledWith(
        expect.objectContaining({ attendanceDate: '2026-12-25' }),
      );
      expect(attendanceRepo.createAbsentRecord).toHaveBeenCalledWith(
        expect.objectContaining({ attendanceDate: '2026-12-26' }),
      );
      expect(attendanceRepo.createAbsentRecord).not.toHaveBeenCalledWith(
        expect.objectContaining({ attendanceDate: '2026-12-27' }),
      );

      // Resigned employee with branch timezone boundary (America/New_York UTC-5)
      branchRepo.findById.mockResolvedValue({
        ...mockBranch,
        timezone: 'America/New_York',
      });
      shiftService.resolveShift.mockResolvedValue(mockDayShift);
      attendanceRepo.createAbsentRecord.mockClear();

      const resignedNy: EmployeeLean = {
        ...mockEmployee,
        _id: new Types.ObjectId(),
        employeeCode: 'EMP-RES-NY',
        employmentStatus: EmploymentStatus.RESIGNED,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
        lastWorkingDate: new Date('2026-12-26T22:00:00.000Z'), // Dec 26 17:00 EST -> Dec 26
      };
      employeeRepo.findEligibleForFinalization.mockResolvedValue([resignedNy]);
      // Run at 2026-12-27T13:00:00.000Z = 08:00 EST on Dec 27
      jest.setSystemTime(new Date('2026-12-27T13:00:00.000Z'));

      const nyMetrics = await service.finalizeAbsences({
        branchId,
        targetDate: '2026-12-26',
      });

      expect(employeeRepo.findEligibleForFinalization).toHaveBeenCalledWith(
        branchId,
        new Date('2026-12-24T00:00:00.000Z'),
      );
      expect(nyMetrics.absentCreatedCount).toBe(1);
      expect(attendanceRepo.createAbsentRecord).toHaveBeenCalledWith(
        expect.objectContaining({ attendanceDate: '2026-12-26' }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('TC-AF-21 (Batch 4 P2): Supports bounded explicit recovery date range with employee scope, chunked batching, validation guards, and idempotency', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-12-28T03:30:00.000Z')); // 09:00 IST Dec 28

      // Validation guards
      await expect(
        service.finalizeAbsences({ startDate: '2026-12-20' }),
      ).rejects.toThrow(/Both startDate and endDate/);

      await expect(
        service.finalizeAbsences({
          targetDate: '2026-12-20',
          startDate: '2026-12-20',
          endDate: '2026-12-22',
        }),
      ).rejects.toThrow(/Cannot combine targetDate/);

      await expect(
        service.finalizeAbsences({
          startDate: '2026-12-25',
          endDate: '2026-12-20',
        }),
      ).rejects.toThrow(/cannot be after endDate/);

      await expect(
        service.finalizeAbsences({
          startDate: '2026-11-01',
          endDate: '2026-12-15',
        }),
      ).rejects.toThrow(/cannot exceed 31 days/);

      const emp2Id = new Types.ObjectId();
      const emp2: EmployeeLean = {
        ...mockEmployee,
        _id: emp2Id,
        employeeCode: 'EMP-002',
      };
      employeeRepo.findEligibleForFinalization.mockResolvedValue([
        mockEmployee,
        emp2,
      ]);

      // Dec 24-27 (Dec 27 is Sunday weekly off -> excluded; Dec 24-26 created -> 3 * 2 = 6 absent)
      weeklyOffService.isWeeklyOff.mockImplementation((dateStr) =>
        Promise.resolve(dateStr === '2026-12-27'),
      );
      const firstRun = await service.finalizeAbsences({
        startDate: '2026-12-24',
        endDate: '2026-12-27',
        branchId,
        employeeIds: [employeeId, emp2Id],
        batchSize: 1,
      });

      expect(employeeRepo.findEligibleForFinalization).toHaveBeenCalledWith(
        branchId,
        new Date('2026-12-22T00:00:00.000Z'),
        undefined,
        [employeeId, emp2Id],
      );
      expect(firstRun.evaluatedDates).toEqual([
        '2026-12-24',
        '2026-12-25',
        '2026-12-26',
        '2026-12-27',
      ]);
      expect(firstRun.totalEmployeesEvaluated).toBe(2);
      expect(firstRun.absentCreatedCount).toBe(6);
      expect(firstRun.excludedWeeklyOffCount).toBe(2);

      // Re-run concurrency/idempotency: E11000 duplicate race yields created: false -> 0 duplicates
      attendanceRepo.createAbsentRecord.mockResolvedValue({ created: false });
      const secondRun = await service.finalizeAbsences({
        startDate: '2026-12-24',
        endDate: '2026-12-27',
        branchId,
        employeeIds: [employeeId, emp2Id],
      });
      expect(secondRun.absentCreatedCount).toBe(0);
      expect(secondRun.alreadyRecordedCount).toBe(6);
    } finally {
      jest.useRealTimers();
    }
  });
});
