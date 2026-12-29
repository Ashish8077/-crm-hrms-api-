/* eslint-disable @typescript-eslint/unbound-method */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { HttpStatus, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { ErrorCode } from '../../../common/errors/error-codes';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuthorizationService } from '../../authorization/authorization.service';
import { OfficeVerificationMode } from '../../branches/constants/branch.constant';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { Branch } from '../../branches/schemas/branch.schema';
import {
  EmploymentStatus,
  EmploymentType,
} from '../../employees/constants/employee.constant';
import { EmployeeLean } from '../../employees/repositories/employee.repository';
import { EmployeeRepository } from '../../employees/repositories/employee.repository';
import { HolidayRepository } from '../../leaves/repositories/holiday.repository';
import { LeaveRequestRepository } from '../../leaves/repositories/leave-request.repository';
import {
  AttendanceSource,
  AttendanceStatus,
  WorkMode,
} from '../constants/attendance.constant';
import { AttendanceRegularizationRepository } from '../repositories/attendance-regularization.repository';
import {
  AttendanceLean,
  AttendanceRepository,
} from '../repositories/attendance.repository';
import { AttendanceService } from './attendance.service';
import { ShiftLean } from '../repositories/shift.repository';
import { ShiftService } from './shift.service';
import { WorkModeRequestService } from './work-mode-request.service';

describe('AttendanceService Development IP Simulation', () => {
  const actorUserId = new Types.ObjectId();
  const employeeId = new Types.ObjectId();
  const branchId = new Types.ObjectId();
  const shiftId = new Types.ObjectId();
  const attendanceId = new Types.ObjectId();

  const mockEmployee: EmployeeLean = {
    _id: employeeId,
    userId: actorUserId,
    employeeCode: 'EMP-0001',
    firstName: 'John',
    lastName: 'Doe',
    workEmail: 'john.doe@company.com',
    reportingManagerId: null,
    shiftId,
    employmentStatus: EmploymentStatus.ACTIVE,
    employmentType: EmploymentType.FULL_TIME,
    dateOfJoining: new Date('2020-01-01T00:00:00.000Z'),
    departmentId: new Types.ObjectId(),
    designationId: new Types.ObjectId(),
    branchId,
    teamId: null,
    bankDetails: null,
    emergencyContact: null,
    skills: [],
    certifications: [],
    deletedAt: null,
    createdBy: null,
    updatedBy: null,
    deletedBy: null,
  };

  const mockShift: ShiftLean = {
    _id: shiftId,
    name: 'General Shift',
    code: 'GEN',
    startTime: '09:00',
    endTime: '18:00',
    isOvernight: false,
    gracePeriodMinutes: 15,
    breakDurationMinutes: 60,
    minWorkMinutesForFullDay: 480,
    minWorkMinutesForHalfDay: 240,
    overtimeThresholdMinutes: 480,
    isDefault: true,
    isActive: true,
    deletedAt: null,
    createdBy: actorUserId,
    updatedBy: null,
    deletedBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockBranch = {
    _id: branchId,
    name: 'HQ Office',
    verificationMode: OfficeVerificationMode.IP_ONLY,
    enforceIpCheck: true,
    allowedIps: ['122.161.64.85'],
    isActive: true,
    deletedAt: null,
  } as unknown as Branch;

  const createServiceWithConfig = async (configValues: {
    nodeEnv: string;
    ipSimulationEnabled: boolean;
    simulatedIp: string | null;
  }) => {
    const mockSession = {
      withTransaction: jest
        .fn()
        .mockImplementation((cb: (session: unknown) => unknown) =>
          cb(mockSession),
        ),
      endSession: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AttendanceService,
        {
          provide: ConfigService,
          useValue: new ConfigService({
            app: { nodeEnv: configValues.nodeEnv },
            attendance: {
              ipSimulationEnabled: configValues.ipSimulationEnabled,
              simulatedIp: configValues.simulatedIp,
            },
          }),
        },
        {
          provide: AttendanceRepository,
          useValue: {
            create: jest.fn(),
            findByEmployeeAndDate: jest.fn(),
            findActiveSessionByEmployee: jest.fn(),
            checkOutSession: jest.fn(),
          },
        },
        {
          provide: AttendanceRegularizationRepository,
          useValue: {},
        },
        {
          provide: EmployeeRepository,
          useValue: { findByUserId: jest.fn().mockResolvedValue(mockEmployee) },
        },
        {
          provide: BranchRepository,
          useValue: { findById: jest.fn().mockResolvedValue(mockBranch) },
        },
        {
          provide: ShiftService,
          useValue: { resolveShift: jest.fn().mockResolvedValue(mockShift) },
        },
        {
          provide: WorkModeRequestService,
          useValue: {
            findApprovedRequestForAttendance: jest.fn().mockResolvedValue(null),
          },
        },
        {
          provide: AuditLogsService,
          useValue: { createAuditLog: jest.fn() },
        },
        {
          provide: AuthorizationService,
          useValue: { hasPermission: jest.fn() },
        },
        {
          provide: LeaveRequestRepository,
          useValue: { findById: jest.fn().mockResolvedValue(null) },
        },
        {
          provide: HolidayRepository,
          useValue: { findByDateAndBranch: jest.fn().mockResolvedValue(null) },
        },
        {
          provide: getConnectionToken(),
          useValue: { startSession: jest.fn().mockResolvedValue(mockSession) },
        },
      ],
    }).compile();

    return {
      service: module.get(AttendanceService),
      branchRepo: module.get<jest.Mocked<BranchRepository>>(BranchRepository),
      attendanceRepo:
        module.get<jest.Mocked<AttendanceRepository>>(AttendanceRepository),
      auditLogsService:
        module.get<jest.Mocked<AuditLogsService>>(AuditLogsService),
    };
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rejects unapproved LAN IP when simulation is disabled', async () => {
    const { service, attendanceRepo } = await createServiceWithConfig({
      nodeEnv: 'development',
      ipSimulationEnabled: false,
      simulatedIp: null,
    });
    attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
    attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

    await expect(
      service.checkIn(
        actorUserId,
        { source: AttendanceSource.WEB },
        { ipAddress: '192.168.1.5', userAgent: 'Mozilla/5.0' },
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
      statusCode: HttpStatus.FORBIDDEN,
    });
  });

  it('validates simulated IP in development while keeping actual IP separate in DB and audit metadata', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { service, attendanceRepo, auditLogsService } =
      await createServiceWithConfig({
        nodeEnv: 'development',
        ipSimulationEnabled: true,
        simulatedIp: '122.161.64.85',
      });

    attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
    attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
    attendanceRepo.create.mockImplementation((data) =>
      Promise.resolve({
        ...(data as AttendanceLean),
        _id: attendanceId,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    );

    const checkInResult = await service.checkIn(
      actorUserId,
      { source: AttendanceSource.WEB },
      { ipAddress: '192.168.1.5', userAgent: 'Mozilla/5.0' },
    );

    // Actual IP preserved in DB checkInIp, simulated IP kept separate in checkInLocation
    expect(attendanceRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        checkInIp: '192.168.1.5',
        checkInLocation: expect.objectContaining({
          isIpVerified: true,
          isSimulatedIp: true,
          simulatedIp: '122.161.64.85',
        }),
      }),
      expect.anything(),
    );
    expect(checkInResult.checkInLocation?.isIpVerified).toBe(true);
    expect(checkInResult.checkInLocation?.isSimulatedIp).toBe(true);
    expect(checkInResult.checkInLocation?.simulatedIp).toBe('122.161.64.85');

    expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        ipAddress: '192.168.1.5',
        details: expect.objectContaining({
          ipVerificationMode: 'DEVELOPMENT_SIMULATED',
          actualClientIp: '192.168.1.5',
          simulatedOfficeIp: '122.161.64.85',
        }),
      }),
      expect.anything(),
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[DEV ONLY] Attendance check-in IP simulation'),
    );

    // Check-out preserves separation too
    const todayDateStr = new Date().toISOString().slice(0, 10);
    const activeAttendance: AttendanceLean = {
      _id: attendanceId,
      employeeId,
      attendanceDate: todayDateStr,
      date: new Date(`${todayDateStr}T00:00:00.000Z`),
      shiftId,
      shiftSnapshot: {
        name: mockShift.name,
        code: mockShift.code,
        startTime: mockShift.startTime,
        endTime: mockShift.endTime,
        isOvernight: mockShift.isOvernight,
        gracePeriodMinutes: mockShift.gracePeriodMinutes,
        minWorkMinutesForFullDay: mockShift.minWorkMinutesForFullDay,
        minWorkMinutesForHalfDay: mockShift.minWorkMinutesForHalfDay,
        overtimeThresholdMinutes: mockShift.overtimeThresholdMinutes,
      },
      checkInTime: new Date(Date.now() - 2 * 60 * 60 * 1000),
      checkOutTime: null,
      status: AttendanceStatus.CHECKED_IN,
      workMode: WorkMode.OFFICE,
      breaks: [],
      totalBreakMinutes: 0,
      totalWorkMinutes: 0,
      isLate: false,
      lateMinutes: 0,
      isEarlyDeparture: false,
      earlyDepartureMinutes: 0,
      overtimeMinutes: 0,
      checkInSource: AttendanceSource.WEB,
      checkInIp: '192.168.1.5',
      regularizationId: null,
      deletedAt: null,
      deletedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
      activeAttendance,
    );
    attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
      Promise.resolve({
        ...activeAttendance,
        ...(data as Partial<AttendanceLean>),
      }),
    );

    const checkOutResult = await service.checkOut(
      actorUserId,
      {},
      { ipAddress: '192.168.1.5', userAgent: 'Mozilla/5.0' },
    );

    expect(attendanceRepo.checkOutSession).toHaveBeenCalledWith(
      attendanceId,
      expect.objectContaining({
        checkOutIp: '192.168.1.5',
        checkoutNeedsReview: false,
        checkOutLocation: expect.objectContaining({
          isIpVerified: true,
          isSimulatedIp: true,
          simulatedIp: '122.161.64.85',
        }),
      }),
      expect.anything(),
    );
    expect(checkOutResult.checkoutNeedsReview).toBe(false);
    expect(checkOutResult.checkOutLocation?.isIpVerified).toBe(true);
    expect(checkOutResult.checkOutLocation?.isSimulatedIp).toBe(true);
    expect(checkOutResult.checkOutLocation?.simulatedIp).toBe('122.161.64.85');
    expect(auditLogsService.createAuditLog).toHaveBeenLastCalledWith(
      expect.objectContaining({
        ipAddress: '192.168.1.5',
        details: expect.objectContaining({
          ipVerificationMode: 'DEVELOPMENT_SIMULATED',
          actualClientIp: '192.168.1.5',
          simulatedOfficeIp: '122.161.64.85',
        }),
      }),
      expect.anything(),
    );
  });

  it('rejects unapproved simulated IP through existing office IP allowlist validation', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { service, attendanceRepo } = await createServiceWithConfig({
      nodeEnv: 'development',
      ipSimulationEnabled: true,
      simulatedIp: '203.0.113.99',
    });
    attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
    attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

    await expect(
      service.checkIn(
        actorUserId,
        { source: AttendanceSource.WEB },
        { ipAddress: '192.168.1.5', userAgent: 'Mozilla/5.0' },
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
      statusCode: HttpStatus.FORBIDDEN,
    });
  });

  it('never simulates outside development even if service flags were injected', async () => {
    const { service, attendanceRepo } = await createServiceWithConfig({
      nodeEnv: 'production',
      ipSimulationEnabled: true,
      simulatedIp: '122.161.64.85',
    });
    attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
    attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

    await expect(
      service.checkIn(
        actorUserId,
        { source: AttendanceSource.WEB },
        { ipAddress: '192.168.1.5', userAgent: 'Mozilla/5.0' },
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
      statusCode: HttpStatus.FORBIDDEN,
    });
  });

  it('fails closed across check-in/check-out/breaks when actual client IP cannot be detected even in dev simulation mode', async () => {
    const { service, attendanceRepo } = await createServiceWithConfig({
      nodeEnv: 'development',
      ipSimulationEnabled: true,
      simulatedIp: '122.161.64.85',
    });
    attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
    attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

    for (const missingIp of [null, '', 'not-an-ip']) {
      await expect(
        service.checkIn(
          actorUserId,
          { source: AttendanceSource.WEB },
          { ipAddress: missingIp, userAgent: 'Mozilla/5.0' },
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    }

    const activeCheckedIn = {
      _id: attendanceId,
      employeeId,
      attendanceDate: '2026-12-16',
      status: AttendanceStatus.CHECKED_IN,
      workMode: WorkMode.OFFICE,
      checkInTime: new Date('2026-12-16T04:00:00.000Z'),
      breaks: [],
      shiftSnapshot: {
        name: 'General',
        code: 'GEN',
        startTime: '09:30',
        endTime: '18:30',
        isOvernight: false,
        gracePeriodMinutes: 30,
        breakDurationMinutes: 60,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 480,
      },
    } as unknown as AttendanceLean;

    attendanceRepo.findByEmployeeAndDate.mockResolvedValue(activeCheckedIn);
    attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
      activeCheckedIn,
    );

    await expect(
      service.startBreak(
        actorUserId,
        {},
        { ipAddress: null, userAgent: 'Mozilla/5.0' },
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
      statusCode: HttpStatus.FORBIDDEN,
    });

    await expect(
      service.checkOut(
        actorUserId,
        {},
        { ipAddress: null, userAgent: 'Mozilla/5.0' },
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
      statusCode: HttpStatus.FORBIDDEN,
    });
  });

  it('keeps GPS_ONLY verification independent from dev IP simulation (isIpVerified=false, no simulated IP flag)', async () => {
    const gpsBranch = {
      _id: branchId,
      name: 'Noida GPS Branch',
      timezone: 'Asia/Kolkata',
      verificationMode: OfficeVerificationMode.GPS_ONLY,
      enforceIpCheck: false,
      allowedIps: [],
      latitude: 28.5355,
      longitude: 77.391,
      radiusMeters: 100,
    } as unknown as Branch;

    const { service, branchRepo, attendanceRepo } =
      await createServiceWithConfig({
        nodeEnv: 'development',
        ipSimulationEnabled: true,
        simulatedIp: '122.161.64.85',
      });
    branchRepo.findById.mockResolvedValue(gpsBranch);
    attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
    attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
    attendanceRepo.create.mockImplementation((data) =>
      Promise.resolve({
        ...(data as AttendanceLean),
        _id: attendanceId,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    );

    const res = await service.checkIn(
      actorUserId,
      {
        source: AttendanceSource.MOBILE,
        location: {
          latitude: 28.5355,
          longitude: 77.391,
          accuracyMeters: 12,
        },
      },
      { ipAddress: '192.168.1.5', userAgent: 'Mozilla/5.0' },
    );

    expect(attendanceRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        checkInIp: '192.168.1.5',
      }),
      expect.anything(),
    );
    expect(res.checkInLocation?.isGeofenceVerified).toBe(true);
    expect(res.checkInLocation?.isWithinGeofence).toBe(true);
    expect(res.checkInLocation?.isIpVerified).toBe(false);
    expect(res.checkInLocation?.isSimulatedIp).toBeUndefined();
    expect(res.checkInLocation?.simulatedIp).toBeUndefined();
  });
});
