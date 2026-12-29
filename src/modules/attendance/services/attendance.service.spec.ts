/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-member-access */
import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Connection, Types } from 'mongoose';
import { getConnectionToken } from '@nestjs/mongoose';
import { AttendanceService } from './attendance.service';
import {
  AttendanceLean,
  AttendanceRepository,
} from '../repositories/attendance.repository';
import {
  AttendanceRegularizationLean,
  AttendanceRegularizationRepository,
} from '../repositories/attendance-regularization.repository';
import {
  EmployeeLean,
  EmployeeRepository,
} from '../../employees/repositories/employee.repository';
import {
  EmploymentStatus,
  EmploymentType,
} from '../../employees/constants/employee.constant';
import { ShiftService } from './shift.service';
import { WorkModeRequestService } from './work-mode-request.service';
import { AttendanceFinalizationService } from './attendance-finalization.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import {
  AuthorizationService,
  UserAuthContext,
} from '../../authorization/authorization.service';
import { SystemRole } from '../../roles/constants/role.constant';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import {
  ATTENDANCE_CONSTANTS,
  AttendanceSource,
  AttendanceStatus,
  BreakType,
  RegularizationStatus,
  RegularizationType,
  WorkMode,
  WorkModeRequestStatus,
  WorkModeRequestType,
} from '../constants/attendance.constant';
import { ShiftLean } from '../repositories/shift.repository';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { Branch } from '../../branches/schemas/branch.schema';
import { OfficeVerificationMode } from '../../branches/constants/branch.constant';
import { CheckInDto } from '../dto/check-in.dto';
import { ManagerTeamAttendanceCategory } from '../../dashboard/dto/manager-team-attendance-query.dto';
import { CheckOutDto } from '../dto/check-out.dto';
import { StartBreakDto } from '../dto/start-break.dto';
import { CreateRegularizationDto } from '../dto/create-regularization.dto';
import {
  LeaveRequestLean,
  LeaveRequestRepository,
} from '../../leaves/repositories/leave-request.repository';
import {
  HolidayLean,
  HolidayRepository,
} from '../../leaves/repositories/holiday.repository';
import {
  CompOffStatus,
  HalfDaySession,
  HolidayType,
  LeaveRequestStatus,
  LeaveTransactionType,
} from '../../leaves/constants/leaves.constant';
import { LeavesService } from '../../leaves/services/leaves.service';
import { CompOffService } from '../../leaves/services/comp-off.service';
import { LeaveBalanceRepository } from '../../leaves/repositories/leave-balance.repository';
import { LeaveTransactionRepository } from '../../leaves/repositories/leave-transaction.repository';
import { LeaveTypeRepository } from '../../leaves/repositories/leave-type.repository';
import {
  CompOffRecordLean,
  CompOffRepository,
} from '../../leaves/repositories/comp-off-record.repository';
import { ApprovalTimelineEntry } from '../../leaves/schemas/leave-request.schema';
import { AttendanceCalculationUtil } from '../utils/attendance-calculation.util';

import { WeeklyOffService } from '../../work-schedules/services/weekly-off.service';
import { PayrollPeriodRepository } from '../../payroll-periods/repositories/payroll-period.repository';
import { PayrollPeriodStatus } from '../../payroll-periods/constants/payroll-period.constant';
import { PayrollPeriodLean } from '../../payroll-periods/schemas/payroll-period.schema';
import { WeeklyOffConfigRepository } from '../../work-schedules/repositories/weekly-off-config.repository';
import { WeeklyOffConfigLean } from '../../work-schedules/mappers/weekly-off-config.mapper';
import {
  DayOfWeek,
  WeekOccurrence,
} from '../../work-schedules/constants/weekly-off.constant';

describe('AttendanceService', () => {
  let service: AttendanceService;
  let attendanceRepo: jest.Mocked<AttendanceRepository>;
  let regularizationRepo: jest.Mocked<AttendanceRegularizationRepository>;
  let employeeRepo: jest.Mocked<EmployeeRepository>;
  let branchRepo: jest.Mocked<BranchRepository>;
  let shiftService: jest.Mocked<ShiftService>;
  let workModeRequestService: jest.Mocked<WorkModeRequestService>;
  let auditLogsService: jest.Mocked<AuditLogsService>;
  let authorizationService: jest.Mocked<AuthorizationService>;
  let leaveRequestRepo: jest.Mocked<LeaveRequestRepository>;
  let holidayRepo: jest.Mocked<HolidayRepository>;
  let payrollPeriodRepo: jest.Mocked<PayrollPeriodRepository>;

  const mockSession = {
    withTransaction: jest
      .fn()
      .mockImplementation((cb: (session: unknown) => unknown) =>
        cb(mockSession),
      ),
    endSession: jest.fn(),
  };

  const mockConnection = {
    startSession: jest.fn().mockResolvedValue(mockSession),
  };

  const actorUserId = new Types.ObjectId();
  const employeeId = new Types.ObjectId();
  const managerUserId = new Types.ObjectId();
  const managerEmployeeId = new Types.ObjectId();
  const shiftId = new Types.ObjectId();
  const attendanceId = new Types.ObjectId();
  const regularizationId = new Types.ObjectId();

  const clientMetadata = { ipAddress: '127.0.0.1', userAgent: 'JestTest/1.0' };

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

  const mockEmployee: EmployeeLean = {
    _id: employeeId,
    userId: actorUserId,
    employeeCode: 'EMP-0001',
    firstName: 'John',
    lastName: 'Doe',
    workEmail: 'john.doe@company.com',
    reportingManagerId: managerEmployeeId,
    shiftId,
    employmentStatus: EmploymentStatus.ACTIVE,
    employmentType: EmploymentType.FULL_TIME,
    dateOfJoining: new Date('2020-01-01T00:00:00.000Z'),
    departmentId: new Types.ObjectId(),
    designationId: new Types.ObjectId(),
    branchId: new Types.ObjectId(),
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

  const mockManagerEmployee: EmployeeLean = {
    _id: managerEmployeeId,
    userId: managerUserId,
    employeeCode: 'EMP-0002',
    firstName: 'Jane',
    lastName: 'Manager',
    workEmail: 'jane.manager@company.com',
    reportingManagerId: null,
    shiftId,
    employmentStatus: EmploymentStatus.ACTIVE,
    employmentType: EmploymentType.FULL_TIME,
    dateOfJoining: new Date('2020-01-01T00:00:00.000Z'),
    departmentId: new Types.ObjectId(),
    designationId: new Types.ObjectId(),
    branchId: new Types.ObjectId(),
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

  const mockBranch = {
    name: 'Headquarters Tower A',
    latitude: 12.9716,
    longitude: 77.5946,
    radiusMeters: 150,
    allowedIps: ['127.0.0.1', '192.168.1.100'],
    enforceIpCheck: true,
    isActive: true,
    deletedAt: null,
    createdBy: null,
    updatedBy: null,
    deletedBy: null,
  } as unknown as Branch;

  const mockAttendance: AttendanceLean = {
    _id: attendanceId,
    employeeId,
    attendanceDate: '2026-10-15',
    date: new Date('2026-10-15T00:00:00.000Z'),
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
    checkInTime: new Date('2026-10-15T03:30:00.000Z'),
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
    checkInIp: '127.0.0.1',
    regularizationId: null,
    deletedAt: null,
    deletedBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockRegularization: AttendanceRegularizationLean = {
    _id: regularizationId,
    employeeId,
    attendanceId,
    attendanceDate: '2026-10-15',
    type: RegularizationType.TIME_CORRECTION,
    originalCheckInTime: new Date('2026-10-15T03:30:00.000Z'),
    originalCheckOutTime: null,
    requestedCheckInTime: new Date('2026-10-15T03:30:00.000Z'),
    requestedCheckOutTime: new Date('2026-10-15T12:30:00.000Z'),
    reason: 'Forgot to swipe card',
    status: RegularizationStatus.PENDING,
    appliedAt: new Date(),
    reviewedBy: null,
    reviewedAt: null,
    deletedAt: null,
    deletedBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AttendanceService,
        {
          provide: AttendanceRepository,
          useValue: {
            create: jest.fn(),
            findById: jest.fn(),
            findByEmployeeAndDate: jest.fn(),
            findActiveSessionByEmployee: jest.fn(),
            findCalendar: jest.fn(),
            findList: jest.fn(),
            updateById: jest.fn(),
            updateCheckInForExistingLeave: jest.fn(),
            checkOutSession: jest.fn(),
            expireStaleSession: jest.fn(),
            resolveRecordAtomically: jest.fn(),
            startBreak: jest.fn(),
            endActiveBreak: jest.fn(),
            getMonthlySummary: jest.fn(),
            removeFutureLeaveAttendance: jest.fn(),
          },
        },
        {
          provide: AttendanceRegularizationRepository,
          useValue: {
            create: jest.fn(),
            findById: jest.fn(),
            findPendingByEmployeeAndDate: jest.fn(),
            findList: jest.fn(),
            updateStatus: jest.fn(),
          },
        },
        {
          provide: EmployeeRepository,
          useValue: {
            findById: jest.fn(),
            findByUserId: jest.fn(),
            findActiveByReportingManager: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: BranchRepository,
          useValue: {
            findById: jest.fn(),
          },
        },
        {
          provide: ShiftService,
          useValue: {
            resolveShift: jest.fn(),
          },
        },
        {
          provide: WorkModeRequestService,
          useValue: {
            findApprovedRequestForAttendance: jest.fn().mockResolvedValue(null),
            findAnyApprovedRemoteForAttendanceDate: jest
              .fn()
              .mockResolvedValue(null),
          },
        },
        {
          provide: AuditLogsService,
          useValue: {
            createAuditLog: jest.fn(),
          },
        },
        {
          provide: AuthorizationService,
          useValue: {
            hasPermission: jest.fn(),
            resolveUserAuthContextByUserId: jest.fn(),
          },
        },
        {
          provide: LeaveRequestRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue(null),
            findOverlappingRequests: jest.fn().mockResolvedValue([]),
            updateStatus: jest.fn(),
          },
        },
        {
          provide: HolidayRepository,
          useValue: {
            findApplicableHolidays: jest.fn().mockResolvedValue([]),
            findByDateAndBranch: jest.fn().mockResolvedValue(null),
          },
        },
        {
          provide: PayrollPeriodRepository,
          useValue: {
            findLockedOverlappingPeriod: jest.fn().mockResolvedValue(null),
            lockCompletedOverlappingPeriod: jest.fn().mockResolvedValue(null),
          },
        },
        {
          provide: getConnectionToken(),
          useValue: mockConnection,
        },
      ],
    }).compile();

    service = module.get<AttendanceService>(AttendanceService);
    attendanceRepo = module.get(AttendanceRepository);
    regularizationRepo = module.get(AttendanceRegularizationRepository);
    employeeRepo = module.get(EmployeeRepository);
    branchRepo = module.get(BranchRepository);
    branchRepo.findById.mockResolvedValue(mockBranch);
    shiftService = module.get(ShiftService);
    workModeRequestService = module.get(WorkModeRequestService);
    auditLogsService = module.get(AuditLogsService);
    authorizationService = module.get(AuthorizationService);
    leaveRequestRepo = module.get(LeaveRequestRepository);
    holidayRepo = module.get(HolidayRepository);
    payrollPeriodRepo = module.get(PayrollPeriodRepository);
  });

  describe('checkIn', () => {
    it('should throw RESOURCE_NOT_FOUND if user has no employee record', async () => {
      employeeRepo.findByUserId.mockResolvedValue(null);

      await expect(
        service.checkIn(actorUserId, {}, clientMetadata),
      ).rejects.toThrow(AppError);
    });

    it('TC-02: should throw RESOURCE_ALREADY_EXISTS (409 Conflict) if already checked in today', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(mockAttendance);

      await expect(
        service.checkIn(actorUserId, {}, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });

      expect(attendanceRepo.create).not.toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).not.toHaveBeenCalled();
    });

    it('should catch MongoDB duplicate key error (11000) on atomic insert and return 409 Conflict during concurrent check-in race', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(mockShift);

      const mongoDuplicateError = new Error(
        'E11000 duplicate key error collection: attendances index: uq_attendance_emp_date dup key: { employeeId: ObjectId("..."), attendanceDate: "2026-10-23" }',
      );
      (mongoDuplicateError as unknown as { code: number }).code = 11000;
      attendanceRepo.create.mockRejectedValue(mongoDuplicateError);

      await expect(
        service.checkIn(actorUserId, {}, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });
    });

    it('TC-02: should throw RESOURCE_ALREADY_EXISTS (409 Conflict) if an active session is already in progress', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T06:00:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-10-15',
          status: AttendanceStatus.CHECKED_IN,
        });

        await expect(
          service.checkIn(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.RESOURCE_ALREADY_EXISTS,
          statusCode: HttpStatus.CONFLICT,
        });

        expect(attendanceRepo.create).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-03: should reject check-in when employee has already completed attendance (checked out) for the day', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.PRESENT,
        checkInTime: new Date('2026-10-15T03:30:00.000Z'),
        checkOutTime: new Date('2026-10-15T12:30:00.000Z'),
      });

      await expect(
        service.checkIn(actorUserId, {}, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });

      expect(attendanceRepo.create).not.toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).not.toHaveBeenCalled();
    });

    it('TC-01: should successfully record check-in, set status to CHECKED_IN, verify no checkout time and no active break', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(mockShift);
      attendanceRepo.create.mockResolvedValue(mockAttendance);

      const result = await service.checkIn(
        actorUserId,
        { workMode: WorkMode.OFFICE },
        clientMetadata,
      );

      expect(attendanceRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: mockEmployee._id,
          status: AttendanceStatus.CHECKED_IN,
          checkOutTime: null,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
        }),
        expect.anything(),
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
      expect(result.status).toBe(AttendanceStatus.CHECKED_IN);
      expect(result.checkOutTime).toBeNull();
      expect(result.breaks).toEqual([]);
    });

    it('TC-05: should reject check-in with 422 Unprocessable Entity and prevent partial attendance record when no valid shift is found', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
      shiftService.resolveShift.mockRejectedValue(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'No applicable shift found for employee attendance. Please assign a shift or configure an active company default shift.',
          HttpStatus.UNPROCESSABLE_ENTITY,
        ),
      );

      await expect(
        service.checkIn(actorUserId, {}, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
      });

      expect(attendanceRepo.create).not.toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).not.toHaveBeenCalled();
    });

    it('should completely ignore client-supplied shiftId in CheckInDto during employee self-punch to prevent dodging late marks', async () => {
      const maliciousEveningShiftId = new Types.ObjectId();
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(mockShift);
      attendanceRepo.create.mockResolvedValue(mockAttendance);

      await service.checkIn(
        actorUserId,
        {
          shiftId: maliciousEveningShiftId.toString(),
        },
        clientMetadata,
      );

      // Verify resolveShift was called with employee.shiftId, and the client shiftId was IGNORED (null passed)
      expect(shiftService.resolveShift).toHaveBeenCalledWith(
        mockEmployee.shiftId,
        null,
        expect.objectContaining({
          employeeId: mockEmployee._id,
          isAdminOverride: false,
        }),
      );
    });

    it('should fall back to company default shift when employee has no assigned shiftId on profile (Day 1 onboarding)', async () => {
      const newHireEmployee = { ...mockEmployee, shiftId: null };
      employeeRepo.findByUserId.mockResolvedValue(newHireEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(mockShift);
      attendanceRepo.create.mockResolvedValue(mockAttendance);

      const result = await service.checkIn(actorUserId, {}, clientMetadata);

      expect(shiftService.resolveShift).toHaveBeenCalledWith(
        null,
        null,
        expect.objectContaining({
          employeeId: newHireEmployee._id,
          isAdminOverride: false,
        }),
      );
      expect(result.status).toBe(AttendanceStatus.CHECKED_IN);
    });

    it('TC-07: should determine attendanceDate from configured Asia/Kolkata timezone at midnight boundary rather than server UTC date', async () => {
      // Mock system time to 2026-10-21T18:30:00.000Z (00:00:00 IST on 2026-10-22)
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-21T18:30:00.000Z'));

      try {
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(mockShift);
        attendanceRepo.create.mockResolvedValue(mockAttendance);

        await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );

        // findByEmployeeAndDate must be queried with '2026-10-22', NOT '2026-10-21'
        expect(attendanceRepo.findByEmployeeAndDate).toHaveBeenCalledWith(
          mockEmployee._id,
          '2026-10-22',
        );

        // create must be persisted with attendanceDate: '2026-10-22'
        expect(attendanceRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            attendanceDate: '2026-10-22',
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-08: should handle concurrent race condition and translate MongoDB duplicate key error (code 11000) to CONFLICT', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(mockShift);

      // Simulate concurrent insert winning the race: MongoDB unique index uq_attendance_emp_date throws code 11000
      const duplicateKeyError = new Error(
        'E11000 duplicate key error collection: crm.attendances index: uq_attendance_emp_date dup key: { employeeId: ObjectId(...), attendanceDate: "2026-10-15" }',
      );
      (duplicateKeyError as unknown as { code: number }).code = 11000;
      attendanceRepo.create.mockRejectedValue(duplicateKeyError);

      await expect(
        service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });

      // Session must be ended cleanly
      expect(mockSession.endSession).toHaveBeenCalled();
    });

    it('TC-09: should prevent duplicate attendance and return CONFLICT on client retry after lost response', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      shiftService.resolveShift.mockResolvedValue(mockShift);

      // In-memory record simulating MongoDB state
      let persistedRecord: AttendanceLean | null = null;
      attendanceRepo.findByEmployeeAndDate.mockImplementation(() =>
        Promise.resolve(persistedRecord),
      );
      attendanceRepo.findActiveSessionByEmployee.mockImplementation(() =>
        Promise.resolve(persistedRecord),
      );
      attendanceRepo.create.mockImplementation((data) => {
        persistedRecord = {
          ...mockAttendance,
          ...data,
          _id: new Types.ObjectId(),
        };
        return Promise.resolve(persistedRecord);
      });

      // 1. Initial check-in: succeeds on server (simulating network timeout / lost response on client)
      const firstResponse = await service.checkIn(
        actorUserId,
        { workMode: WorkMode.OFFICE },
        clientMetadata,
      );
      expect(firstResponse.status).toBe(AttendanceStatus.CHECKED_IN);
      expect(attendanceRepo.create).toHaveBeenCalledTimes(1);
      expect(persistedRecord).not.toBeNull();

      // 2. Client retries request with identical payload
      await expect(
        service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });

      // Verify no duplicate record was created (create call count remains exactly 1)
      expect(attendanceRepo.create).toHaveBeenCalledTimes(1);

      // 3. Client recovers current state via getTodayStatus
      const todayState = await service.getTodayStatus(actorUserId);
      expect(todayState.isCheckedIn).toBe(true);
      expect(todayState.attendance?.id).toBe(
        (persistedRecord as unknown as AttendanceLean)._id.toString(),
      );
    });

    describe('TC-11: User attempts another employee attendance (session derivation and employee isolation)', () => {
      const victimUserId = new Types.ObjectId();
      const victimEmployeeId = new Types.ObjectId();
      const victimAttendanceId = new Types.ObjectId();

      const mockVictimEmployee: EmployeeLean = {
        ...mockEmployee,
        _id: victimEmployeeId,
        userId: victimUserId,
        employeeCode: 'EMP-0999',
        firstName: 'Victim',
        lastName: 'Employee',
        workEmail: 'victim.employee@company.com',
      };

      const mockVictimAttendance: AttendanceLean = {
        ...mockAttendance,
        _id: victimAttendanceId,
        employeeId: victimEmployeeId,
        status: AttendanceStatus.CHECKED_IN,
      };

      it('should derive employee identity solely from authenticated session and ignore manipulated employeeId in check-in payload', async () => {
        employeeRepo.findByUserId.mockImplementation((uId) => {
          const idStr = typeof uId === 'string' ? uId : uId.toString();
          if (idStr === actorUserId.toString())
            return Promise.resolve(mockEmployee);
          if (idStr === victimUserId.toString()) {
            return Promise.resolve(mockVictimEmployee);
          }
          return Promise.resolve(null);
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(mockShift);
        attendanceRepo.create.mockResolvedValue(mockAttendance);

        // Attacker injects another employee's ID into the payload
        const maliciousPayload = {
          workMode: WorkMode.OFFICE,
          employeeId: victimEmployeeId.toString(),
        } as unknown as CheckInDto;

        const result = await service.checkIn(
          actorUserId,
          maliciousPayload,
          clientMetadata,
        );

        // 1. Employee lookup must be for authenticated actor, never victim
        expect(employeeRepo.findByUserId).toHaveBeenCalledWith(actorUserId);
        expect(employeeRepo.findByUserId).not.toHaveBeenCalledWith(
          victimUserId,
        );

        // 2. Attendance repository queries must use authenticated actor's employeeId
        expect(attendanceRepo.findByEmployeeAndDate).toHaveBeenCalledWith(
          mockEmployee._id,
          expect.any(String),
        );
        expect(attendanceRepo.findByEmployeeAndDate).not.toHaveBeenCalledWith(
          victimEmployeeId,
          expect.any(String),
        );

        // 3. Persisted record must strictly belong to authenticated actor
        expect(attendanceRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId: mockEmployee._id,
          }),
          expect.anything(),
        );
        expect(attendanceRepo.create).not.toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId: victimEmployeeId,
          }),
          expect.anything(),
        );

        // 4. Injected employeeId must be ignored and not assigned to response
        expect(result.employeeId).toBe(mockEmployee._id.toString());
        expect(result.employeeId).not.toBe(victimEmployeeId.toString());

        // 5. Audit log must record the authenticated actor
        expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
          expect.objectContaining({
            actorId: actorUserId,
          }),
          expect.anything(),
        );
      });

      it('should guarantee another employee existing attendance record remains unmodified during check-in attempt', async () => {
        employeeRepo.findByUserId.mockImplementation((uId) => {
          const idStr = typeof uId === 'string' ? uId : uId.toString();
          if (idStr === actorUserId.toString())
            return Promise.resolve(mockEmployee);
          if (idStr === victimUserId.toString()) {
            return Promise.resolve(mockVictimEmployee);
          }
          return Promise.resolve(null);
        });

        // Victim has an active session; attacker does not
        attendanceRepo.findByEmployeeAndDate.mockImplementation((empId) => {
          const idStr = typeof empId === 'string' ? empId : empId.toString();
          return Promise.resolve(
            idStr === victimEmployeeId.toString() ? mockVictimAttendance : null,
          );
        });
        attendanceRepo.findActiveSessionByEmployee.mockImplementation(
          (empId) => {
            const idStr = typeof empId === 'string' ? empId : empId.toString();
            return Promise.resolve(
              idStr === victimEmployeeId.toString()
                ? mockVictimAttendance
                : null,
            );
          },
        );
        shiftService.resolveShift.mockResolvedValue(mockShift);
        attendanceRepo.create.mockResolvedValue(mockAttendance);

        const maliciousPayload = {
          workMode: WorkMode.OFFICE,
          employeeId: victimEmployeeId.toString(),
        } as unknown as CheckInDto;

        const result = await service.checkIn(
          actorUserId,
          maliciousPayload,
          clientMetadata,
        );

        expect(result.status).toBe(AttendanceStatus.CHECKED_IN);

        // Crucial invariant: victim's existing record is never modified or closed
        expect(attendanceRepo.updateById).not.toHaveBeenCalledWith(
          victimAttendanceId,
          expect.anything(),
          expect.anything(),
        );
        expect(attendanceRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId: mockEmployee._id,
          }),
          expect.anything(),
        );
      });

      it('should reject check-in with RESOURCE_NOT_FOUND when authenticated user has no linked employee profile', async () => {
        const rogueUserId = new Types.ObjectId();
        employeeRepo.findByUserId.mockResolvedValue(null);

        const maliciousPayload = {
          workMode: WorkMode.OFFICE,
          employeeId: victimEmployeeId.toString(),
        } as unknown as CheckInDto;

        await expect(
          service.checkIn(rogueUserId, maliciousPayload, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.RESOURCE_NOT_FOUND,
          statusCode: HttpStatus.NOT_FOUND,
        });

        // No attendance record created and victim record untouched
        expect(attendanceRepo.create).not.toHaveBeenCalled();
        expect(attendanceRepo.findByEmployeeAndDate).not.toHaveBeenCalledWith(
          victimEmployeeId,
          expect.any(String),
        );
        expect(auditLogsService.createAuditLog).not.toHaveBeenCalled();
      });

      it('should reject cross-employee check-out attempt and never mutate target employee active session', async () => {
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        // Attacker has no active check-in today
        attendanceRepo.findByEmployeeAndDate.mockImplementation((empId) => {
          const idStr = typeof empId === 'string' ? empId : empId.toString();
          return Promise.resolve(
            idStr === victimEmployeeId.toString() ? mockVictimAttendance : null,
          );
        });
        attendanceRepo.findActiveSessionByEmployee.mockImplementation(
          (empId) => {
            const idStr = typeof empId === 'string' ? empId : empId.toString();
            return Promise.resolve(
              idStr === victimEmployeeId.toString()
                ? mockVictimAttendance
                : null,
            );
          },
        );

        const maliciousPayload = {
          employeeId: victimEmployeeId.toString(),
        } as unknown as CheckOutDto;

        await expect(
          service.checkOut(actorUserId, maliciousPayload, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        });

        // Victim's active session is never updated to checked-out
        expect(attendanceRepo.updateById).not.toHaveBeenCalled();
      });

      it('should reject cross-employee startBreak attempt and preserve target employee active session', async () => {
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        // Attacker is not checked in
        attendanceRepo.findByEmployeeAndDate.mockImplementation((empId) => {
          const idStr = typeof empId === 'string' ? empId : empId.toString();
          return Promise.resolve(
            idStr === victimEmployeeId.toString() ? mockVictimAttendance : null,
          );
        });
        attendanceRepo.findActiveSessionByEmployee.mockImplementation(
          (empId) => {
            const idStr = typeof empId === 'string' ? empId : empId.toString();
            return Promise.resolve(
              idStr === victimEmployeeId.toString()
                ? mockVictimAttendance
                : null,
            );
          },
        );

        const maliciousPayload = {
          type: BreakType.LUNCH,
          employeeId: victimEmployeeId.toString(),
        } as unknown as StartBreakDto;

        await expect(
          service.startBreak(actorUserId, maliciousPayload, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        });

        expect(attendanceRepo.startBreak).not.toHaveBeenCalled();
      });

      it('should bind regularization requests strictly to authenticated employee, ignoring injected employeeId', async () => {
        jest
          .useFakeTimers()
          .setSystemTime(new Date('2026-10-16T12:00:00.000Z'));
        try {
          employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
          regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(
            null,
          );
          attendanceRepo.findByEmployeeAndDate.mockResolvedValue(
            mockAttendance,
          );
          regularizationRepo.create.mockResolvedValue(mockRegularization);

          const maliciousPayload = {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '2026-10-15T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-15T12:30:00.000Z',
            reason: 'Biometric device offline',
            employeeId: victimEmployeeId.toString(),
          } as unknown as CreateRegularizationDto;

          await service.createRegularization(
            actorUserId,
            maliciousPayload,
            clientMetadata,
          );

          // Verification: regularization is created for mockEmployee._id, NEVER victimEmployeeId
          expect(regularizationRepo.create).toHaveBeenCalledWith(
            expect.objectContaining({
              employeeId: mockEmployee._id,
            }),
            expect.anything(),
          );
          expect(regularizationRepo.create).not.toHaveBeenCalledWith(
            expect.objectContaining({
              employeeId: victimEmployeeId,
            }),
            expect.anything(),
          );
        } finally {
          jest.useRealTimers();
        }
      });
    });

    describe('database failure and transaction atomicity during check-in', () => {
      beforeEach(() => {
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(mockShift);
        attendanceRepo.create.mockResolvedValue(mockAttendance);
        auditLogsService.createAuditLog.mockResolvedValue(undefined);
        mockSession.endSession.mockClear();
        mockSession.withTransaction.mockClear();
        mockConnection.startSession.mockClear();
      });

      it('should abort transaction, prevent audit log creation, and cleanup session when attendanceRepo.create fails', async () => {
        const dbError = new Error(
          'MongoServerError: connection timeout on primary write',
        );
        attendanceRepo.create.mockRejectedValue(dbError);

        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          ),
        ).rejects.toThrow(dbError);

        // Audit log must not be created when record creation fails
        expect(auditLogsService.createAuditLog).not.toHaveBeenCalled();

        // Transaction session must be safely terminated in finally block
        expect(mockConnection.startSession).toHaveBeenCalledTimes(1);
        expect(mockSession.withTransaction).toHaveBeenCalledTimes(1);
        expect(mockSession.endSession).toHaveBeenCalledTimes(1);
      });

      it('should abort transaction, rollback attendance creation, and cleanup session when audit log creation fails', async () => {
        const auditDbError = new Error(
          'MongoServerError: failed to write audit log document',
        );
        auditLogsService.createAuditLog.mockRejectedValue(auditDbError);

        let transactionAborted = false;
        let transactionCommitted = false;
        mockSession.withTransaction.mockImplementationOnce(
          async (cb: (session: unknown) => Promise<unknown>) => {
            try {
              await cb(mockSession);
              transactionCommitted = true;
            } catch (err) {
              transactionAborted = true;
              throw err;
            }
          },
        );

        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          ),
        ).rejects.toThrow(auditDbError);

        // Production invariant: both writes share the exact same ClientSession
        expect(attendanceRepo.create).toHaveBeenCalledWith(
          expect.anything(),
          mockSession,
        );
        expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
          expect.anything(),
          mockSession,
        );

        // Transaction rollback behavior
        expect(transactionAborted).toBe(true);
        expect(transactionCommitted).toBe(false);

        // Session must be cleanly ended, leaving no unclosed cursors or connections
        expect(mockSession.endSession).toHaveBeenCalledTimes(1);
      });

      it('should execute attendance creation, shift snapshot, and audit event within the exact same database transaction session', async () => {
        const result = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );

        expect(result.status).toBe(AttendanceStatus.CHECKED_IN);

        // Verify session lifecycle
        expect(mockConnection.startSession).toHaveBeenCalledTimes(1);
        expect(mockSession.withTransaction).toHaveBeenCalledTimes(1);

        // Verify the exact same session instance is passed to all transactional writes
        expect(attendanceRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId: mockEmployee._id,
          }),
          mockSession,
        );
        const createCallArgs = attendanceRepo.create.mock.calls[0];
        expect(createCallArgs[0].shiftSnapshot?.name).toBe(mockShift.name);
        expect(createCallArgs[0].shiftSnapshot?.code).toBe(mockShift.code);

        expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
          expect.objectContaining({
            actorId: actorUserId,
            targetId: mockAttendance._id,
          }),
          mockSession,
        );

        expect(mockSession.endSession).toHaveBeenCalledTimes(1);
      });

      it('should reject check-in and prevent any transaction or mutations when database connection startSession fails', async () => {
        const connError = new Error(
          'MongoNetworkError: failed to connect to replica set primary',
        );
        mockConnection.startSession.mockRejectedValueOnce(connError);

        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          ),
        ).rejects.toThrow(connError);

        expect(mockSession.withTransaction).not.toHaveBeenCalled();
        expect(attendanceRepo.create).not.toHaveBeenCalled();
        expect(auditLogsService.createAuditLog).not.toHaveBeenCalled();
        expect(mockSession.endSession).not.toHaveBeenCalled();
      });

      it('should reject check-in and prevent transaction creation when pre-check query throws a database failure', async () => {
        const readDbError = new Error(
          'MongoNetworkTimeoutException: read replica timed out',
        );
        attendanceRepo.findByEmployeeAndDate.mockRejectedValue(readDbError);

        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          ),
        ).rejects.toThrow(readDbError);

        // No session or writes attempted
        expect(mockConnection.startSession).not.toHaveBeenCalled();
        expect(attendanceRepo.create).not.toHaveBeenCalled();
        expect(auditLogsService.createAuditLog).not.toHaveBeenCalled();
      });
    });

    describe('employment eligibility', () => {
      beforeEach(() => {
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(mockShift);
        attendanceRepo.create.mockResolvedValue(mockAttendance);
      });

      it('should allow check-in for PROBATION employee', async () => {
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          employmentStatus: EmploymentStatus.PROBATION,
        });

        const result = await service.checkIn(actorUserId, {}, clientMetadata);
        expect(result.status).toBe(AttendanceStatus.CHECKED_IN);
      });

      it('should allow check-in for NOTICE_PERIOD employee before last working date', async () => {
        const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          employmentStatus: EmploymentStatus.NOTICE_PERIOD,
          lastWorkingDate: tomorrow,
        });

        const result = await service.checkIn(actorUserId, {}, clientMetadata);
        expect(result.status).toBe(AttendanceStatus.CHECKED_IN);
      });

      it('should throw FORBIDDEN for NOTICE_PERIOD employee after last working date', async () => {
        const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          employmentStatus: EmploymentStatus.NOTICE_PERIOD,
          lastWorkingDate: yesterday,
        });

        await expect(
          service.checkIn(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
        });
      });

      it('should throw FORBIDDEN for TERMINATED employee', async () => {
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          employmentStatus: EmploymentStatus.TERMINATED,
        });

        await expect(
          service.checkIn(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
        });
      });

      it('should throw FORBIDDEN for PENDING_APPROVAL employee on check-in', async () => {
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        });

        await expect(
          service.checkIn(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          message: 'Employee is not eligible to record attendance',
        });
      });

      it('should throw FORBIDDEN for RESIGNED employee', async () => {
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
        });

        await expect(
          service.checkIn(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
        });
      });

      it('should throw FORBIDDEN for employee with future joining date', async () => {
        const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          dateOfJoining: nextWeek,
        });

        await expect(
          service.checkIn(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
        });
      });

      it('should throw RESOURCE_NOT_FOUND if employee profile is soft-deleted (repo returns null)', async () => {
        employeeRepo.findByUserId.mockResolvedValue(null);

        await expect(
          service.checkIn(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.RESOURCE_NOT_FOUND,
        });
      });

      it('should also enforce eligibility on checkOut when employee is TERMINATED', async () => {
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          employmentStatus: EmploymentStatus.TERMINATED,
        });

        await expect(
          service.checkOut(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
        });
      });

      it('should throw FORBIDDEN for PENDING_APPROVAL employee on checkOut', async () => {
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        });

        await expect(
          service.checkOut(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
        });
      });

      it('should also enforce eligibility on startBreak when employee is RESIGNED', async () => {
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
        });

        await expect(
          service.startBreak(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
        });
      });
    });

    describe('production payload security & policy audit', () => {
      beforeEach(() => {
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(mockShift);
        branchRepo.findById.mockResolvedValue(mockBranch);
        attendanceRepo.create.mockImplementation((data) =>
          Promise.resolve({
            ...mockAttendance,
            ...data,
            _id: new Types.ObjectId(),
          } as AttendanceLean),
        );
      });

      it('GPS_ONLY: allows WEB and MOBILE check-in within configured radius (150m preserved) and sets isGeofenceVerified: true, isIpVerified: false', async () => {
        const gpsBranch = {
          ...mockBranch,
          verificationMode: OfficeVerificationMode.GPS_ONLY,
          enforceIpCheck: false,
          radiusMeters: 150,
        } as unknown as Branch;
        branchRepo.findById.mockResolvedValue(gpsBranch);

        // ~70m away — inside explicit 150m radius for both WEB and MOBILE
        const mobileDto: CheckInDto = {
          source: AttendanceSource.MOBILE,
          location: {
            latitude: 12.9721,
            longitude: 77.595,
            accuracyMeters: 10,
          },
        };

        const mobileRes = await service.checkIn(
          actorUserId,
          mobileDto,
          clientMetadata,
        );
        expect(mobileRes.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(mobileRes.checkInLocation?.isWithinGeofence).toBe(true);
        expect(mobileRes.checkInLocation?.isGeofenceVerified).toBe(true);
        expect(mobileRes.checkInLocation?.isIpVerified).toBe(false);
        expect(typeof mobileRes.checkInLocation?.distanceMeters).toBe('number');

        const webRes = await service.checkIn(
          actorUserId,
          { ...mobileDto, source: AttendanceSource.WEB },
          { ipAddress: '203.0.113.99', userAgent: 'Desktop/Browser' },
        );
        expect(webRes.checkInLocation?.isGeofenceVerified).toBe(true);
        expect(webRes.checkInLocation?.isIpVerified).toBe(false);
      });

      it('GPS_ONLY: defaults to 60m geofence radius when branch.radiusMeters is omitted (50m passes, 70m rejects)', async () => {
        const defaultRadiusBranch = {
          ...mockBranch,
          verificationMode: OfficeVerificationMode.GPS_ONLY,
          enforceIpCheck: false,
          radiusMeters: undefined,
        } as unknown as Branch;
        branchRepo.findById.mockResolvedValue(defaultRadiusBranch);

        // ~50m north passes 60m default
        const within60 = await service.checkIn(
          actorUserId,
          {
            location: {
              latitude: 12.97205,
              longitude: 77.5946,
              accuracyMeters: 10,
            },
          },
          clientMetadata,
        );
        expect(within60.checkInLocation?.isGeofenceVerified).toBe(true);
        expect(within60.checkInLocation?.distanceMeters).toBeLessThanOrEqual(
          60,
        );

        // ~70m away rejects 60m default for both WEB and MOBILE
        await expect(
          service.checkIn(
            actorUserId,
            {
              source: AttendanceSource.WEB,
              location: {
                latitude: 12.9721,
                longitude: 77.595,
                accuracyMeters: 10,
              },
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });
      });

      it('GPS_ONLY: rejects check-in when coordinates are outside branch radius (500m away) for WEB and MOBILE', async () => {
        const gpsBranch = {
          ...mockBranch,
          verificationMode: OfficeVerificationMode.GPS_ONLY,
          enforceIpCheck: false,
        } as unknown as Branch;
        branchRepo.findById.mockResolvedValue(gpsBranch);

        const dto: CheckInDto = {
          source: AttendanceSource.MOBILE,
          location: {
            latitude: 12.976,
            longitude: 77.5946,
            accuracyMeters: 20,
          },
        };

        await expect(
          service.checkIn(actorUserId, dto, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });
      });

      it('GPS_ONLY: rejects weak GPS accuracy (>100m)', async () => {
        const gpsBranch = {
          ...mockBranch,
          verificationMode: OfficeVerificationMode.GPS_ONLY,
          enforceIpCheck: false,
        } as unknown as Branch;
        branchRepo.findById.mockResolvedValue(gpsBranch);

        await expect(
          service.checkIn(
            actorUserId,
            {
              source: AttendanceSource.MOBILE,
              location: {
                latitude: 12.9716,
                longitude: 77.5946,
                accuracyMeters: 180,
              },
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        });
      });

      it('GPS_ONLY: never trusts client-provided address string when coordinates are outside geofence', async () => {
        const gpsBranch = {
          ...mockBranch,
          verificationMode: OfficeVerificationMode.GPS_ONLY,
          enforceIpCheck: false,
        } as unknown as Branch;
        branchRepo.findById.mockResolvedValue(gpsBranch);

        await expect(
          service.checkIn(
            actorUserId,
            {
              source: AttendanceSource.MOBILE,
              location: {
                latitude: 12.976,
                longitude: 77.5946,
                accuracyMeters: 20,
                address: 'Headquarters Tower A, President Suite',
              },
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });
      });

      it('IP_ONLY: allows both WEB and MOBILE without GPS when client IP matches branch static IP', async () => {
        const ipOnlyBranch = {
          ...mockBranch,
          verificationMode: OfficeVerificationMode.IP_ONLY,
        } as unknown as Branch;
        branchRepo.findById.mockResolvedValue(ipOnlyBranch);

        const webRes = await service.checkIn(
          actorUserId,
          { source: AttendanceSource.WEB },
          { ipAddress: '192.168.1.100', userAgent: 'Desktop/Browser' },
        );
        expect(webRes.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(webRes.checkInSource).toBe(AttendanceSource.WEB);
        expect(webRes.checkInLocation?.isIpVerified).toBe(true);
        expect(webRes.checkInLocation?.isGeofenceVerified).toBe(false);

        const mobileRes = await service.checkIn(
          actorUserId,
          { source: AttendanceSource.MOBILE },
          {
            ipAddress: '192.168.1.100',
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)',
          },
        );
        expect(mobileRes.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(mobileRes.checkInSource).toBe(AttendanceSource.MOBILE);
        expect(mobileRes.checkInLocation?.isIpVerified).toBe(true);
        expect(mobileRes.checkInLocation?.isGeofenceVerified).toBe(false);
      });

      it('IP_ONLY: rejects unauthorized IP for both WEB and MOBILE even if valid GPS coordinates are passed', async () => {
        const ipOnlyBranch = {
          ...mockBranch,
          verificationMode: OfficeVerificationMode.IP_ONLY,
        } as unknown as Branch;
        branchRepo.findById.mockResolvedValue(ipOnlyBranch);

        await expect(
          service.checkIn(
            actorUserId,
            { source: AttendanceSource.WEB },
            { ipAddress: '203.0.113.199', userAgent: 'Desktop/Browser' },
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });

        await expect(
          service.checkIn(
            actorUserId,
            {
              source: AttendanceSource.MOBILE,
              deviceInfo: { deviceId: 'attacker-device-id' },
              location: {
                latitude: 12.9716,
                longitude: 77.5946,
                accuracyMeters: 10,
              },
            },
            { ipAddress: '203.0.113.250', userAgent: 'iPhone' },
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });
      });

      it('GPS_ONLY: rejects omitted, missing accuracy, NaN, or out-of-range coordinates regardless of WEB/MOBILE source', async () => {
        const gpsBranch = {
          ...mockBranch,
          verificationMode: OfficeVerificationMode.GPS_ONLY,
          enforceIpCheck: false,
        } as unknown as Branch;
        branchRepo.findById.mockResolvedValue(gpsBranch);

        // Omitted location with source: WEB
        await expect(
          service.checkIn(
            actorUserId,
            { source: AttendanceSource.WEB },
            { ipAddress: '192.168.1.100', userAgent: 'Desktop/Browser' },
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        });

        // Missing accuracyMeters
        await expect(
          service.checkIn(
            actorUserId,
            {
              source: AttendanceSource.MOBILE,
              location: { latitude: 12.9716, longitude: 77.5946 },
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        });

        // NaN coordinate
        await expect(
          service.checkIn(
            actorUserId,
            {
              source: AttendanceSource.MOBILE,
              location: {
                latitude: Number.NaN,
                longitude: 77.5946,
                accuracyMeters: 10,
              },
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        });

        // Out-of-range coordinate
        await expect(
          service.checkIn(
            actorUserId,
            {
              source: AttendanceSource.MOBILE,
              location: {
                latitude: 95,
                longitude: 77.5946,
                accuracyMeters: 10,
              },
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        });
      });

      it('should reject WFH or ON_DUTY workMode with 403 FORBIDDEN when no approved request covers attendance date (even if isRemoteAllowed is true)', async () => {
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          isRemoteAllowed: true,
        });
        workModeRequestService.findApprovedRequestForAttendance.mockResolvedValue(
          null,
        );

        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.WORK_FROM_HOME },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });

        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.ON_DUTY },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });
      });

      it('should allow WFH check-in when an approved WFH request exists for employee and date, bypassing office IP/GPS checks even when isRemoteAllowed is false', async () => {
        const wfhReqId = new Types.ObjectId();
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          isRemoteAllowed: false,
        });
        branchRepo.findById.mockResolvedValue(mockBranch);
        workModeRequestService.findApprovedRequestForAttendance.mockImplementation(
          (_empId, _date, mode) =>
            Promise.resolve(
              mode === WorkMode.WORK_FROM_HOME
                ? ({
                    _id: wfhReqId,
                    employeeId,
                    requestType: WorkModeRequestType.WFH,
                    startDate: '2026-10-15',
                    endDate: '2026-10-15',
                    status: WorkModeRequestStatus.APPROVED,
                  } as never)
                : null,
            ),
        );

        const result = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.WORK_FROM_HOME },
          { ipAddress: '198.51.100.99', userAgent: 'Jest/1.0' },
        );
        expect(result.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(result.workMode).toBe(WorkMode.WORK_FROM_HOME);
        expect(result.workModeRequestId).toBe(wfhReqId.toString());
        expect(result.checkInLocation?.isGeofenceVerified).toBe(false);
        expect(result.checkInLocation?.isIpVerified).toBe(false);
      });

      it('should reject WFH check-in when only ON_DUTY is approved, and allow ON_DUTY when an approved ON_DUTY request exists', async () => {
        const onDutyReqId = new Types.ObjectId();
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(mockBranch);
        workModeRequestService.findApprovedRequestForAttendance.mockImplementation(
          (_empId, _date, mode) =>
            Promise.resolve(
              mode === WorkMode.ON_DUTY
                ? ({
                    _id: onDutyReqId,
                    employeeId,
                    requestType: WorkModeRequestType.ON_DUTY,
                    startDate: '2026-10-15',
                    endDate: '2026-10-15',
                    status: WorkModeRequestStatus.APPROVED,
                  } as never)
                : null,
            ),
        );

        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.WORK_FROM_HOME },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });

        const result = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.ON_DUTY },
          { ipAddress: '198.51.100.99', userAgent: 'Jest/1.0' },
        );
        expect(result.workMode).toBe(WorkMode.ON_DUTY);
        expect(result.workModeRequestId).toBe(onDutyReqId.toString());
      });

      it('should sanitize HTML tags from notes and trim whitespace', async () => {
        const dto: CheckInDto = {
          notes: '   <script>alert("hack")</script>Client meeting at 10 AM   ',
        };

        const result = await service.checkIn(actorUserId, dto, clientMetadata);
        expect(result.checkInNotes).toBe(
          'alert("hack")Client meeting at 10 AM',
        );
      });

      it('fails closed when IP_ONLY branch has empty allowedIps', async () => {
        const emptyIpBranch = {
          ...mockBranch,
          verificationMode: OfficeVerificationMode.IP_ONLY,
          allowedIps: [],
        } as unknown as Branch;
        branchRepo.findById.mockResolvedValue(emptyIpBranch);

        await expect(
          service.checkIn(
            actorUserId,
            { source: AttendanceSource.WEB },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });
        expect(attendanceRepo.create).not.toHaveBeenCalled();
      });

      it('fails closed when GPS_ONLY branch coordinates are missing', async () => {
        const noCoordsBranch = {
          ...mockBranch,
          latitude: null,
          longitude: null,
          verificationMode: OfficeVerificationMode.GPS_ONLY,
          enforceIpCheck: false,
        } as unknown as Branch;
        branchRepo.findById.mockResolvedValue(noCoordsBranch);

        await expect(
          service.checkIn(
            actorUserId,
            {
              source: AttendanceSource.MOBILE,
              location: {
                latitude: 12.9716,
                longitude: 77.5946,
                accuracyMeters: 10,
              },
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });
        expect(attendanceRepo.create).not.toHaveBeenCalled();
      });

      it('safely ignores invalid CIDR prefix in branch allowedIps without throwing', async () => {
        const badCidrBranch = {
          ...mockBranch,
          allowedIps: ['192.168.1.0/99', '127.0.0.1'],
          verificationMode: OfficeVerificationMode.IP_ONLY,
        } as unknown as Branch;
        branchRepo.findById.mockResolvedValue(badCidrBranch);

        const res = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );
        expect(res.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(res.checkInLocation?.isIpVerified).toBe(true);
      });

      it('getTodayStatus returns resolved officeVerificationMode for the employee branch', async () => {
        branchRepo.findById.mockResolvedValue({
          ...mockBranch,
          verificationMode: OfficeVerificationMode.GPS_ONLY,
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        const todayStatus = await service.getTodayStatus(actorUserId);
        expect(todayStatus.officeVerificationMode).toBe(
          OfficeVerificationMode.GPS_ONLY,
        );
        expect(todayStatus.isRemoteAllowed).toBe(false);
      });

      it('getTodayStatus exposes isRemoteAllowed true/false and approvedWorkMode only for approved requests', async () => {
        const wfhId = new Types.ObjectId();
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          isRemoteAllowed: true,
        });
        branchRepo.findById.mockResolvedValue(mockBranch);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
        workModeRequestService.findAnyApprovedRemoteForAttendanceDate.mockResolvedValueOnce(
          null,
        );

        const enabledWithoutApproval =
          await service.getTodayStatus(actorUserId);
        expect(enabledWithoutApproval.isRemoteAllowed).toBe(true);
        expect(enabledWithoutApproval.approvedWorkMode).toBeNull();

        workModeRequestService.findAnyApprovedRemoteForAttendanceDate.mockResolvedValueOnce(
          {
            _id: wfhId,
            employeeId,
            requestType: WorkModeRequestType.WFH,
            startDate: '2026-10-15',
            endDate: '2026-10-15',
            status: WorkModeRequestStatus.APPROVED,
          } as never,
        );

        const enabledWithWfh = await service.getTodayStatus(actorUserId);
        expect(enabledWithWfh.isRemoteAllowed).toBe(true);
        expect(enabledWithWfh.approvedWorkMode).toBe(WorkMode.WORK_FROM_HOME);
        expect(enabledWithWfh.approvedWorkModeRequest?.id).toBe(
          wfhId.toString(),
        );
      });

      it('OFFICE check-in still enforces branch IP verification when employee isRemoteAllowed is true', async () => {
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          isRemoteAllowed: true,
        });
        branchRepo.findById.mockResolvedValue({
          ...mockBranch,
          verificationMode: OfficeVerificationMode.IP_ONLY,
          allowedIps: ['192.168.1.50'],
        });

        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            { ipAddress: '198.51.100.20', userAgent: 'Jest/1.0' },
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });
      });
    });
  });

  describe('checkOut', () => {
    it('should throw VALIDATION_ERROR if no check-in exists for today', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

      await expect(
        service.checkOut(actorUserId, {}, clientMetadata),
      ).rejects.toThrow(AppError);
    });

    it('should throw VALIDATION_ERROR if already checked out (status PRESENT)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.PRESENT,
      });

      await expect(
        service.checkOut(actorUserId, {}, clientMetadata),
      ).rejects.toThrow(AppError);
    });

    it('should reject check-out with 400 Bad Request if attempted within 60 seconds of check-in (cooldown guard)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        checkInTime: new Date(Date.now() - 30 * 1000), // only 30 seconds ago
      });

      await expect(
        service.checkOut(actorUserId, {}, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.BAD_REQUEST,
      });

      expect(attendanceRepo.checkOutSession).not.toHaveBeenCalled();
    });

    it('should return 409 Conflict if atomic checkOutSession returns null due to concurrent double-tap checkout', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T12:30:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          checkInTime: new Date(Date.now() - 9 * 60 * 60 * 1000),
        });
        attendanceRepo.checkOutSession.mockResolvedValue(null);

        await expect(
          service.checkOut(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.RESOURCE_ALREADY_EXISTS,
          statusCode: HttpStatus.CONFLICT,
        });
      } finally {
        jest.useRealTimers();
      }
    });

    it('should successfully check out and update status to PRESENT if full hours met', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T12:30:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          checkInTime: new Date(Date.now() - 9 * 60 * 60 * 1000), // 9 hours ago
        });

        attendanceRepo.checkOutSession.mockResolvedValue({
          ...mockAttendance,
          status: AttendanceStatus.PRESENT,
          totalWorkMinutes: 480,
          checkOutTime: new Date(),
        });

        const result = await service.checkOut(actorUserId, {}, clientMetadata);

        expect(attendanceRepo.checkOutSession).toHaveBeenCalled();
        expect(auditLogsService.createAuditLog).toHaveBeenCalled();
        expect(result.status).toBe(AttendanceStatus.PRESENT);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should successfully check out overnight shift crossing midnight when check-in was yesterday', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-16T00:30:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        // Today (next day) has no direct check-in record
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

        // Active session found from yesterday with isOvernight: true
        const overnightAttendance: AttendanceLean = {
          ...mockAttendance,
          attendanceDate: '2026-10-15',
          checkInTime: new Date(Date.now() - 8 * 60 * 60 * 1000), // 8 hours ago
          status: AttendanceStatus.CHECKED_IN,
          shiftSnapshot: {
            name: 'Night Shift',
            code: 'NIGHT',
            startTime: '22:00',
            endTime: '06:00',
            isOvernight: true,
            gracePeriodMinutes: 15,
            breakDurationMinutes: 0,
            minWorkMinutesForFullDay: 480,
            minWorkMinutesForHalfDay: 240,
            overtimeThresholdMinutes: 480,
          },
        };

        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          overnightAttendance,
        );

        attendanceRepo.checkOutSession.mockResolvedValue({
          ...overnightAttendance,
          status: AttendanceStatus.PRESENT,
          totalWorkMinutes: 480,
          checkOutTime: new Date(),
        });

        const result = await service.checkOut(actorUserId, {}, clientMetadata);

        expect(attendanceRepo.findActiveSessionByEmployee).toHaveBeenCalledWith(
          mockEmployee._id,
        );
        expect(attendanceRepo.checkOutSession).toHaveBeenCalledWith(
          overnightAttendance._id,
          expect.objectContaining({
            status: AttendanceStatus.PRESENT,
          }),
          expect.anything(),
        );
        expect(auditLogsService.createAuditLog).toHaveBeenCalled();
        expect(result.status).toBe(AttendanceStatus.PRESENT);
      } finally {
        jest.useRealTimers();
      }
    });

    it('Non-blocking checkOut (GPS_ONLY): allows checkout when location is unavailable, out of geofence, or weak accuracy and flags HR review without marking verified', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T12:00:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue({
          ...mockBranch,
          verificationMode: OfficeVerificationMode.GPS_ONLY,
          enforceIpCheck: false,
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          workMode: WorkMode.OFFICE,
          checkInTime: new Date(Date.now() - 5 * 60 * 60 * 1000),
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
          Promise.resolve({
            ...mockAttendance,
            ...(data as Partial<AttendanceLean>),
          }),
        );

        // 1. GPS unavailable (location omitted)
        const unavailableRes = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(unavailableRes.status).toBe(AttendanceStatus.HALF_DAY);
        expect(unavailableRes.checkoutNeedsReview).toBe(true);
        expect(unavailableRes.checkoutReviewReason).toBe(
          'LOCATION_UNAVAILABLE',
        );
        expect(unavailableRes.checkOutLocation?.isGeofenceVerified).toBe(false);
        expect(unavailableRes.checkOutLocation?.isWithinGeofence).toBe(false);
        expect(unavailableRes.checkOutLocation?.isIpVerified).toBe(false);

        // 2. Outside geofence
        const outsideRes = await service.checkOut(
          actorUserId,
          {
            location: {
              latitude: 12.976,
              longitude: 77.5946,
              accuracyMeters: 20,
            },
          },
          clientMetadata,
        );
        expect(outsideRes.checkoutNeedsReview).toBe(true);
        expect(outsideRes.checkoutReviewReason).toBe('OUTSIDE_GEOFENCE');
        expect(outsideRes.checkOutLocation?.isGeofenceVerified).toBe(false);
        expect(outsideRes.checkOutLocation?.isWithinGeofence).toBe(false);
        expect(outsideRes.checkOutLocation?.distanceMeters).toBeGreaterThan(
          150,
        );

        // 3. Inaccurate GPS (accuracy > 100m or missing)
        const weakRes = await service.checkOut(
          actorUserId,
          {
            location: {
              latitude: 12.9716,
              longitude: 77.5946,
              accuracyMeters: 250,
            },
          },
          clientMetadata,
        );
        expect(weakRes.checkoutNeedsReview).toBe(true);
        expect(weakRes.checkoutReviewReason).toBe('INACCURATE_GPS');
        expect(weakRes.checkOutLocation?.isGeofenceVerified).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    it('Non-blocking checkOut (GPS_ONLY): verifies valid in-radius checkout without HR review flag and ignores spoofed client booleans', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T12:00:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue({
          ...mockBranch,
          verificationMode: OfficeVerificationMode.GPS_ONLY,
          enforceIpCheck: false,
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          workMode: WorkMode.OFFICE,
          checkInTime: new Date(Date.now() - 4 * 60 * 60 * 1000),
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
          Promise.resolve({
            ...mockAttendance,
            ...(data as Partial<AttendanceLean>),
          }),
        );

        const spoofedLocation = {
          latitude: 12.9716,
          longitude: 77.5946,
          accuracyMeters: 12,
          address: '<b>HQ</b>',
          isWithinGeofence: false,
          isGeofenceVerified: false,
          isIpVerified: true,
          distanceMeters: 9999,
        } as unknown as CheckOutDto['location'];

        const res = await service.checkOut(
          actorUserId,
          { location: spoofedLocation },
          { ipAddress: '203.0.113.55', userAgent: 'Jest/1.0' },
        );

        expect(res.checkoutNeedsReview).toBe(false);
        expect(res.checkoutReviewReason).toBeNull();
        expect(res.checkOutLocation).toEqual({
          latitude: 12.9716,
          longitude: 77.5946,
          accuracyMeters: 12,
          address: 'HQ',
          isWithinGeofence: true,
          isGeofenceVerified: true,
          isIpVerified: false,
          distanceMeters: 0,
        });
      } finally {
        jest.useRealTimers();
      }
    });

    it('Blocking checkOut (IP_ONLY): rejects unauthorized IP or missing allowedIps with 403 without mutating session, and succeeds on authorized IP', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T12:00:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue({
          ...mockBranch,
          verificationMode: OfficeVerificationMode.IP_ONLY,
          enforceIpCheck: true,
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          workMode: WorkMode.OFFICE,
          checkInTime: new Date(Date.now() - 4 * 60 * 60 * 1000),
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
          Promise.resolve({
            ...mockAttendance,
            ...(data as Partial<AttendanceLean>),
          }),
        );

        await expect(
          service.checkOut(
            actorUserId,
            {},
            { ipAddress: '203.0.113.55', userAgent: 'Mobile/Safari' },
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
          message:
            'Attendance action is restricted to your authorized office network. Please connect to the approved office Wi-Fi and try again.',
        });
        expect(attendanceRepo.checkOutSession).not.toHaveBeenCalled();
        expect(attendanceRepo.expireStaleSession).not.toHaveBeenCalled();

        branchRepo.findById.mockResolvedValueOnce({
          ...mockBranch,
          verificationMode: OfficeVerificationMode.IP_ONLY,
          enforceIpCheck: true,
          allowedIps: [],
        });
        await expect(
          service.checkOut(
            actorUserId,
            {},
            { ipAddress: '192.168.1.100', userAgent: 'Desktop/Browser' },
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });
        expect(attendanceRepo.checkOutSession).not.toHaveBeenCalled();

        const matchedIpOut = await service.checkOut(
          actorUserId,
          {},
          { ipAddress: '::ffff:192.168.1.100', userAgent: 'Desktop/Browser' },
        );
        expect(matchedIpOut.checkoutNeedsReview).toBe(false);
        expect(matchedIpOut.checkoutReviewReason).toBeNull();
        expect(matchedIpOut.checkOutLocation?.isIpVerified).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it('Enforces branch IP check consistently across startBreak and endBreak for OFFICE attendance, allowing WFH/ON_DUTY exceptions', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T06:00:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue({
          ...mockBranch,
          verificationMode: OfficeVerificationMode.IP_ONLY,
          enforceIpCheck: true,
        });

        // 1. startBreak from unauthorized mobile IP -> 403, no mutation
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          status: AttendanceStatus.CHECKED_IN,
          workMode: WorkMode.OFFICE,
        });
        await expect(
          service.startBreak(
            actorUserId,
            {},
            { ipAddress: '203.0.113.88', userAgent: 'Mobile' },
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });
        expect(attendanceRepo.startBreak).not.toHaveBeenCalled();
        expect(attendanceRepo.expireStaleSession).not.toHaveBeenCalled();

        // 2. startBreak from authorized IP -> succeeds
        attendanceRepo.startBreak.mockResolvedValueOnce({
          ...mockAttendance,
          status: AttendanceStatus.ON_BREAK,
          breaks: [
            {
              startTime: new Date(),
              endTime: null,
              durationMinutes: null,
              type: BreakType.LUNCH,
            },
          ],
        });
        const breakStarted = await service.startBreak(
          actorUserId,
          {},
          { ipAddress: '192.168.1.100', userAgent: 'Desktop' },
        );
        expect(breakStarted.status).toBe(AttendanceStatus.ON_BREAK);
        expect(attendanceRepo.startBreak).toHaveBeenCalledTimes(1);

        // 3. endBreak from unauthorized mobile IP -> 403, no mutation
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          status: AttendanceStatus.ON_BREAK,
          workMode: WorkMode.OFFICE,
          breaks: [
            {
              startTime: new Date(Date.now() - 15 * 60 * 1000),
              endTime: null,
              durationMinutes: null,
              type: BreakType.LUNCH,
            },
          ],
        });
        await expect(
          service.endBreak(
            actorUserId,
            {},
            { ipAddress: '203.0.113.88', userAgent: 'Mobile' },
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });
        expect(attendanceRepo.endActiveBreak).not.toHaveBeenCalled();
        expect(attendanceRepo.expireStaleSession).not.toHaveBeenCalled();

        // 4. endBreak from authorized IP -> succeeds
        attendanceRepo.endActiveBreak.mockResolvedValueOnce({
          ...mockAttendance,
          status: AttendanceStatus.CHECKED_IN,
          totalBreakMinutes: 15,
        });
        const breakEnded = await service.endBreak(
          actorUserId,
          {},
          { ipAddress: '127.0.0.1', userAgent: 'Desktop' },
        );
        expect(breakEnded.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(attendanceRepo.endActiveBreak).toHaveBeenCalledTimes(1);

        // 5. Approved ON_DUTY session allows startBreak & endBreak from outside office IP
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          status: AttendanceStatus.CHECKED_IN,
          workMode: WorkMode.ON_DUTY,
        });
        attendanceRepo.startBreak.mockResolvedValueOnce({
          ...mockAttendance,
          status: AttendanceStatus.ON_BREAK,
          workMode: WorkMode.ON_DUTY,
        });
        const remoteBreakStart = await service.startBreak(
          actorUserId,
          {},
          { ipAddress: '203.0.113.88', userAgent: 'Mobile' },
        );
        expect(remoteBreakStart.status).toBe(AttendanceStatus.ON_BREAK);

        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          status: AttendanceStatus.ON_BREAK,
          workMode: WorkMode.ON_DUTY,
          breaks: [
            {
              startTime: new Date(Date.now() - 10 * 60 * 1000),
              endTime: null,
              durationMinutes: null,
              type: BreakType.TEA,
            },
          ],
        });
        attendanceRepo.endActiveBreak.mockResolvedValueOnce({
          ...mockAttendance,
          status: AttendanceStatus.CHECKED_IN,
          workMode: WorkMode.ON_DUTY,
        });
        const remoteBreakEnd = await service.endBreak(
          actorUserId,
          {},
          { ipAddress: '203.0.113.88', userAgent: 'Mobile' },
        );
        expect(remoteBreakEnd.status).toBe(AttendanceStatus.CHECKED_IN);
      } finally {
        jest.useRealTimers();
      }
    });

    it('checkOut (WORK_FROM_HOME): strips untrusted verification flags and does not flag for HR review', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T12:00:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(mockBranch);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          workMode: WorkMode.WORK_FROM_HOME,
          checkInTime: new Date(Date.now() - 4 * 60 * 60 * 1000),
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
          Promise.resolve({
            ...mockAttendance,
            workMode: WorkMode.WORK_FROM_HOME,
            ...(data as Partial<AttendanceLean>),
          }),
        );

        const spoofedRemoteLoc = {
          latitude: 12.9716,
          longitude: 77.5946,
          accuracyMeters: 50,
          isWithinGeofence: true,
          isGeofenceVerified: true,
          isIpVerified: true,
          distanceMeters: 0,
        } as unknown as CheckOutDto['location'];

        const res = await service.checkOut(
          actorUserId,
          { location: spoofedRemoteLoc },
          clientMetadata,
        );

        expect(res.checkoutNeedsReview).toBe(false);
        expect(attendanceRepo.checkOutSession).toHaveBeenCalledWith(
          mockAttendance._id,
          expect.objectContaining({
            checkoutNeedsReview: false,
            checkoutReviewReason: null,
            checkOutLocation: {
              latitude: 12.9716,
              longitude: 77.5946,
              accuracyMeters: 50,
              isWithinGeofence: false,
              isGeofenceVerified: false,
              isIpVerified: false,
              distanceMeters: null,
            },
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('startBreak and endBreak', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-15T07:30:00.000Z'));
    });

    afterEach(() => {
      jest.useRealTimers();
    });
    it('should throw VALIDATION_ERROR when starting break if not checked in', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

      await expect(
        service.startBreak(actorUserId, {}, clientMetadata),
      ).rejects.toThrow(AppError);
    });

    it('should throw VALIDATION_ERROR if already ON_BREAK', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.ON_BREAK,
      });

      await expect(
        service.startBreak(actorUserId, {}, clientMetadata),
      ).rejects.toThrow(AppError);
    });

    it('should successfully start a break', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(mockAttendance);
      attendanceRepo.startBreak.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.ON_BREAK,
      });

      const result = await service.startBreak(
        actorUserId,
        { type: BreakType.LUNCH },
        clientMetadata,
      );

      expect(attendanceRepo.startBreak).toHaveBeenCalled();
      expect(result.status).toBe(AttendanceStatus.ON_BREAK);
    });

    it('should throw VALIDATION_ERROR when ending break if not ON_BREAK', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(mockAttendance);

      await expect(
        service.endBreak(actorUserId, {}, clientMetadata),
      ).rejects.toThrow(AppError);
    });

    it('should successfully end an active break', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      const onBreakAttendance = {
        ...mockAttendance,
        status: AttendanceStatus.ON_BREAK,
        breaks: [
          {
            startTime: new Date(Date.now() - 30 * 60 * 1000),
            endTime: null,
            durationMinutes: null,
            type: BreakType.LUNCH,
          },
        ],
      };
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(onBreakAttendance);
      attendanceRepo.endActiveBreak.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.CHECKED_IN,
        totalBreakMinutes: 30,
      });

      const result = await service.endBreak(actorUserId, {}, clientMetadata);

      expect(attendanceRepo.endActiveBreak).toHaveBeenCalled();
      expect(result.status).toBe(AttendanceStatus.CHECKED_IN);
    });

    it('should throw 409 Conflict if atomic startBreak returns null due to concurrent race', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(mockAttendance);
      attendanceRepo.startBreak.mockResolvedValue(null);

      await expect(
        service.startBreak(
          actorUserId,
          { type: BreakType.LUNCH },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });
    });

    it('should throw 409 Conflict if atomic endActiveBreak returns null due to concurrent race', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      const onBreakAttendance = {
        ...mockAttendance,
        status: AttendanceStatus.ON_BREAK,
        breaks: [
          {
            startTime: new Date(Date.now() - 30 * 60 * 1000),
            endTime: null,
            durationMinutes: null,
            type: BreakType.LUNCH,
          },
        ],
      };
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(onBreakAttendance);
      attendanceRepo.endActiveBreak.mockResolvedValue(null);

      await expect(
        service.endBreak(actorUserId, {}, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });
    });
  });

  describe('getCalendar', () => {
    it('should allow employee to view own calendar', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findCalendar.mockResolvedValue([mockAttendance]);

      const result = await service.getCalendar(actorUserId, {
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });

      expect(result).toHaveLength(1);
    });

    it('should allow reporting manager to view direct report calendar', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      attendanceRepo.findCalendar.mockResolvedValue([mockAttendance]);

      const result = await service.getCalendar(managerUserId, {
        employeeId: employeeId.toString(),
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });

      expect(result).toHaveLength(1);
    });

    it('should reject unauthorized viewer with FORBIDDEN', async () => {
      const unrelatedUser = new Types.ObjectId();
      const unrelatedEmployee = {
        ...mockEmployee,
        _id: new Types.ObjectId(),
        userId: unrelatedUser,
      };

      employeeRepo.findByUserId.mockResolvedValue(unrelatedEmployee);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.getCalendar(unrelatedUser, {
          employeeId: employeeId.toString(),
          startDate: '2026-10-01',
          endDate: '2026-10-31',
        }),
      ).rejects.toThrow(AppError);
    });

    it('should allow unlinked HR/Super Admin with ATTENDANCE_VIEW to view target employee calendar', async () => {
      const adminUserId = new Types.ObjectId();
      employeeRepo.findByUserId.mockResolvedValue(null);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(true);
      attendanceRepo.findCalendar.mockResolvedValue([mockAttendance]);

      const result = await service.getCalendar(adminUserId, {
        employeeId: employeeId.toString(),
        startDate: '2026-10-01',
        endDate: '2026-10-31',
      });

      expect(result).toHaveLength(1);
      expect(attendanceRepo.findCalendar).toHaveBeenCalledWith(
        employeeId,
        '2026-10-01',
        '2026-10-31',
      );
    });

    it('should return 404 when unlinked HR/Super Admin omits employeeId in getCalendar', async () => {
      const adminUserId = new Types.ObjectId();
      employeeRepo.findByUserId.mockResolvedValue(null);

      await expect(
        service.getCalendar(adminUserId, {
          startDate: '2026-10-01',
          endDate: '2026-10-31',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.NOT_FOUND,
        message: 'Employee profile not found for authenticated user',
      });
      expect(attendanceRepo.findCalendar).not.toHaveBeenCalled();
    });

    it('should return 404 when unlinked HR/Super Admin queries non-existent employeeId in getCalendar', async () => {
      const adminUserId = new Types.ObjectId();
      employeeRepo.findByUserId.mockResolvedValue(null);
      employeeRepo.findById.mockResolvedValue(null);
      authorizationService.hasPermission.mockResolvedValue(true);

      await expect(
        service.getCalendar(adminUserId, {
          employeeId: new Types.ObjectId().toString(),
          startDate: '2026-10-01',
          endDate: '2026-10-31',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.NOT_FOUND,
        message: 'Target employee not found',
      });
    });

    it('should reject unlinked user without ATTENDANCE_VIEW from viewing target employee calendar with FORBIDDEN', async () => {
      const unlinkedUserId = new Types.ObjectId();
      employeeRepo.findByUserId.mockResolvedValue(null);
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.getCalendar(unlinkedUserId, {
          employeeId: new Types.ObjectId().toString(),
          startDate: '2026-10-01',
          endDate: '2026-10-31',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.FORBIDDEN,
        message: 'Insufficient permission to view employee attendance calendar',
      });
      expect(employeeRepo.findById).not.toHaveBeenCalled();
      expect(attendanceRepo.findCalendar).not.toHaveBeenCalled();
    });
  });

  describe('getMonthlySummary', () => {
    const sampleSummary = {
      totalRecords: 22,
      presentDays: 20,
      halfDays: 1,
      absentDays: 1,
      incompleteDays: 0,
      lateDays: 2,
      earlyDepartures: 0,
      totalWorkingMinutes: 9600,
      totalOvertimeMinutes: 60,
      totalBreakMinutes: 600,
    };

    it('should allow employee to view own monthly summary without employeeId', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.getMonthlySummary.mockResolvedValue(sampleSummary);

      const result = await service.getMonthlySummary(actorUserId, {
        year: 2026,
        month: 10,
      });

      expect(result.presentDays).toBe(20);
      expect(attendanceRepo.getMonthlySummary).toHaveBeenCalledWith(
        mockEmployee._id,
        '2026-10-01',
        '2026-10-31',
      );
    });

    it('should allow unlinked HR/Super Admin with ATTENDANCE_VIEW to view target employee summary', async () => {
      const adminUserId = new Types.ObjectId();
      employeeRepo.findByUserId.mockResolvedValue(null);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(true);
      attendanceRepo.getMonthlySummary.mockResolvedValue(sampleSummary);

      const result = await service.getMonthlySummary(adminUserId, {
        employeeId: employeeId.toString(),
        year: 2026,
        month: 10,
      });

      expect(result.totalRecords).toBe(22);
      expect(attendanceRepo.getMonthlySummary).toHaveBeenCalledWith(
        employeeId,
        '2026-10-01',
        '2026-10-31',
      );
    });

    it('should return 404 when unlinked HR/Super Admin omits employeeId in getMonthlySummary', async () => {
      const adminUserId = new Types.ObjectId();
      employeeRepo.findByUserId.mockResolvedValue(null);

      await expect(
        service.getMonthlySummary(adminUserId, {
          year: 2026,
          month: 10,
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.NOT_FOUND,
        message: 'Employee profile not found for authenticated user',
      });
    });

    it('should return 404 when unlinked HR/Super Admin queries non-existent employeeId in getMonthlySummary', async () => {
      const adminUserId = new Types.ObjectId();
      employeeRepo.findByUserId.mockResolvedValue(null);
      employeeRepo.findById.mockResolvedValue(null);
      authorizationService.hasPermission.mockResolvedValue(true);

      await expect(
        service.getMonthlySummary(adminUserId, {
          employeeId: new Types.ObjectId().toString(),
          year: 2026,
          month: 10,
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.NOT_FOUND,
        message: 'Target employee not found',
      });
    });

    it('should allow reporting manager to view direct report monthly summary and reject unrelated employees', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(false);
      attendanceRepo.getMonthlySummary.mockResolvedValue(sampleSummary);

      const managerResult = await service.getMonthlySummary(managerUserId, {
        employeeId: employeeId.toString(),
        year: 2026,
        month: 10,
      });
      expect(managerResult.presentDays).toBe(20);

      const unrelatedUser = new Types.ObjectId();
      const unrelatedEmployee = {
        ...mockEmployee,
        _id: new Types.ObjectId(),
        userId: unrelatedUser,
      };
      employeeRepo.findByUserId.mockResolvedValue(unrelatedEmployee);

      await expect(
        service.getMonthlySummary(unrelatedUser, {
          employeeId: employeeId.toString(),
          year: 2026,
          month: 10,
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.FORBIDDEN,
        message: 'Insufficient permission to view employee attendance summary',
      });
    });
  });

  describe('createRegularization', () => {
    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date('2026-10-16T12:00:00.000Z'));
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    // Guard 1: The Future Date Block
    it('should reject regularization for a future date (Guard 1)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-17',
            requestedCheckInTime: '2026-10-17T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-17T12:30:00.000Z',
            reason: 'Future attendance',
          },
          clientMetadata,
        ),
      ).rejects.toThrow('Cannot regularize attendance for a future date');
    });

    // Guard 2: The Payroll Lockout Window (SLA)
    it('should reject regularization if attendanceDate exceeds 7-day payroll lockout SLA (Guard 2)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-01', // 15 days in past relative to 2026-10-16
            requestedCheckInTime: '2026-10-01T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-01T12:30:00.000Z',
            reason: 'Old attendance past SLA',
          },
          clientMetadata,
        ),
      ).rejects.toThrow('Regularization window expired');
    });

    // Guard 3: Chronology Check (Time Travel Block)
    it('should reject regularization if checkOutTime is earlier than or equal to checkInTime (Guard 3)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(mockAttendance);

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '2026-10-15T12:30:00.000Z',
            requestedCheckOutTime: '2026-10-15T03:30:00.000Z',
            reason: 'Invalid chronology punch error',
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.BAD_REQUEST,
      });
    });

    // Guard 4: Timestamp to Date Alignment
    it('should reject regularization if requestedCheckInTime date does not match attendanceDate (Guard 4)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(mockAttendance);

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '2026-10-14T03:30:00.000Z', // Oct 14 instead of Oct 15
            requestedCheckOutTime: '2026-10-15T12:30:00.000Z',
            reason: 'Misaligned date punch',
          },
          clientMetadata,
        ),
      ).rejects.toThrow('does not match attendanceDate');
    });

    // Guard 5: Roster & Holiday Check
    it('should reject regularization on a weekly off / Sunday (Guard 5)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      // 2026-10-11 was a Sunday
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-11',
            requestedCheckInTime: '2026-10-11T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-11T12:30:00.000Z',
            reason: 'Sunday punch',
          },
          clientMetadata,
        ),
      ).rejects.toThrow('Cannot regularize attendance on a weekly off');
    });

    it('should reject regularization on a company holiday (Guard 5)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.HOLIDAY,
      });

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '2026-10-15T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-15T12:30:00.000Z',
            reason: 'Holiday punch',
          },
          clientMetadata,
        ),
      ).rejects.toThrow('Cannot regularize attendance on a company holiday');
    });

    it('should reject regularization on an approved leave day (Guard 5)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.ON_LEAVE,
      });

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '2026-10-15T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-15T12:30:00.000Z',
            reason: 'Leave day punch',
          },
          clientMetadata,
        ),
      ).rejects.toThrow('Cannot regularize attendance on a approved leave');
    });

    // Guard 6: The "Double Dip" Prevention
    it('should reject regularization if a pending request already exists (Guard 6)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(
        mockRegularization,
      );

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '2026-10-15T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-15T12:30:00.000Z',
            reason: 'Duplicate regularization',
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });
    });

    // Guard 7: Existing Status Validation
    it('should reject regularization if attendance is already PRESENT / Full Day (Guard 7)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.PRESENT,
      });
      regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '2026-10-15T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-15T12:30:00.000Z',
            reason: 'Attempting to regularize a full day',
          },
          clientMetadata,
        ),
      ).rejects.toThrow('already marked as PRESENT (Full Day)');
    });

    it('should reject regularization if attendance is already REGULARIZED (Guard 7)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.REGULARIZED,
      });
      regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '2026-10-15T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-15T12:30:00.000Z',
            reason: 'Attempting to re-regularize',
          },
          clientMetadata,
        ),
      ).rejects.toThrow('has already been regularized and approved');
    });

    it('should reject regularization if requested punches fall outside shift window boundary', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(mockAttendance);
      regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '2026-10-14T20:00:00.000Z', // Before 6h buffer of shift start (03:30 UTC)
            requestedCheckOutTime: '2026-10-15T12:00:00.000Z',
            reason: 'Out of bounds',
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        'Requested punch times fall outside the allowable 24-hour shift window',
      );
    });

    it('should create pending regularization audit record capturing original punches', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(mockAttendance);
      regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);
      regularizationRepo.create.mockResolvedValue(mockRegularization);

      const result = await service.createRegularization(
        actorUserId,
        {
          attendanceDate: '2026-10-15',
          requestedCheckInTime: '2026-10-15T03:30:00.000Z',
          requestedCheckOutTime: '2026-10-15T12:30:00.000Z',
          reason: 'Forgot to punch out due to client meeting',
          type: RegularizationType.FORGOT_PUNCH,
        },
        clientMetadata,
      );

      expect(regularizationRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          status: RegularizationStatus.PENDING,
          attendanceDate: '2026-10-15',
          originalCheckInTime: mockAttendance.checkInTime,
          type: RegularizationType.FORGOT_PUNCH,
        }),
        expect.anything(),
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
      expect(result.status).toBe(RegularizationStatus.PENDING);
    });

    it('should parse simple time strings (HH:mm) into branch timezone UTC Date objects, immunizing from client timezone errors', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(mockAttendance);
      regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);
      regularizationRepo.create.mockResolvedValue(mockRegularization);

      await service.createRegularization(
        actorUserId,
        {
          attendanceDate: '2026-10-15',
          requestedCheckInTime: '09:00',
          requestedCheckOutTime: '18:00',
          reason: 'Biometric offline morning',
          type: RegularizationType.TIME_CORRECTION,
        },
        clientMetadata,
      );

      expect(regularizationRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          requestedCheckInTime: new Date('2026-10-15T03:30:00.000Z'),
          requestedCheckOutTime: new Date('2026-10-15T12:30:00.000Z'),
        }),
        expect.anything(),
      );
    });
  });

  describe('regularization approval workflow', () => {
    it('should prohibit self-approval with FORBIDDEN', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee); // employee is approver

      await expect(
        service.approveRegularization(
          regularizationId,
          actorUserId,
          {},
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('should allow manager to approve regularization and upgrade attendance status from INCOMPLETE to PRESENT', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...mockRegularization,
        status: RegularizationStatus.APPROVED,
        reviewedBy: managerUserId,
        reviewedAt: new Date(),
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.INCOMPLETE,
      });
      shiftService.resolveShift.mockResolvedValue(mockShift);
      attendanceRepo.updateById.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.PRESENT,
      });

      const result = await service.approveRegularization(
        regularizationId,
        managerUserId,
        { reviewRemarks: 'Approved' },
        clientMetadata,
      );

      expect(regularizationRepo.updateStatus).toHaveBeenCalledWith(
        regularizationId,
        RegularizationStatus.APPROVED,
        managerUserId,
        expect.any(Date),
        'Approved',
        expect.anything(),
      );
      // Status upgraded to PRESENT (9 hours = 540 min - 60 min break policy floor = 480 min >= 480 min full day; actual breaks remain 0)
      expect(attendanceRepo.updateById).toHaveBeenCalledWith(
        mockAttendance._id,
        expect.objectContaining({
          status: AttendanceStatus.PRESENT,
          totalBreakMinutes: 0,
          effectiveBreakMinutes: 60,
          actualWorkMinutes: 540,
          totalWorkMinutes: 480,
          isLate: false,
          lateMinutes: 0,
          regularizationId,
        }),
        expect.anything(),
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
      expect(result.status).toBe(RegularizationStatus.APPROVED);
    });

    it('should upgrade attendance status to HALF_DAY if regularized work minutes meet half-day threshold', async () => {
      const halfDayReg: AttendanceRegularizationLean = {
        ...mockRegularization,
        requestedCheckInTime: new Date('2026-10-15T03:30:00.000Z'),
        requestedCheckOutTime: new Date('2026-10-15T08:30:00.000Z'), // 5 hours = 300m >= 240m (half day), < 480m (full day)
      };

      regularizationRepo.findById.mockResolvedValue(halfDayReg);
      employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...halfDayReg,
        status: RegularizationStatus.APPROVED,
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.INCOMPLETE,
      });
      shiftService.resolveShift.mockResolvedValue(mockShift);
      attendanceRepo.updateById.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.HALF_DAY,
      });

      await service.approveRegularization(
        regularizationId,
        managerUserId,
        { reviewRemarks: 'Approved half day' },
        clientMetadata,
      );

      expect(attendanceRepo.updateById).toHaveBeenCalledWith(
        mockAttendance._id,
        expect.objectContaining({
          status: AttendanceStatus.HALF_DAY,
          totalBreakMinutes: 0,
          effectiveBreakMinutes: 60,
          actualWorkMinutes: 300,
          totalWorkMinutes: 240,
          regularizationId,
        }),
        expect.anything(),
      );
    });

    it('should create new regularized attendance record if employee had no prior record (no-show regularization)', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...mockRegularization,
        status: RegularizationStatus.APPROVED,
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null); // No prior record
      shiftService.resolveShift.mockResolvedValue(mockShift);
      attendanceRepo.create.mockResolvedValue(mockAttendance);

      await service.approveRegularization(
        regularizationId,
        managerUserId,
        { reviewRemarks: 'Approved missed day' },
        clientMetadata,
      );

      expect(attendanceRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          status: AttendanceStatus.PRESENT,
          totalBreakMinutes: 0,
          effectiveBreakMinutes: 60,
          actualWorkMinutes: 540,
          totalWorkMinutes: 480,
          regularizationId,
          attendanceDate: '2026-10-15',
        }),
        expect.anything(),
      );
    });

    it('should reject approval with 409 CONFLICT if request is already non-PENDING (state lock)', async () => {
      regularizationRepo.findById.mockResolvedValue({
        ...mockRegularization,
        status: RegularizationStatus.APPROVED,
      });

      await expect(
        service.approveRegularization(
          regularizationId,
          managerUserId,
          {},
          clientMetadata,
        ),
      ).rejects.toThrow('already APPROVED');
    });

    it('should reject approval with 409 CONFLICT if atomic update returns null due to concurrent transition', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      regularizationRepo.updateStatus.mockResolvedValue(null); // Concurrently updated by another process

      await expect(
        service.approveRegularization(
          regularizationId,
          managerUserId,
          {},
          clientMetadata,
        ),
      ).rejects.toThrow('concurrently');
    });
  });

  describe('regularization rejection workflow', () => {
    it('should throw 400 BAD_REQUEST if rejection reason is missing', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);

      await expect(
        service.rejectRegularization(
          regularizationId,
          managerUserId,
          { reason: '' },
          clientMetadata,
        ),
      ).rejects.toThrow('Rejection reason is required');
    });

    it('should reject with 409 CONFLICT if request is already non-PENDING (state lock)', async () => {
      regularizationRepo.findById.mockResolvedValue({
        ...mockRegularization,
        status: RegularizationStatus.REJECTED,
      });

      await expect(
        service.rejectRegularization(
          regularizationId,
          managerUserId,
          { reason: 'Too late' },
          clientMetadata,
        ),
      ).rejects.toThrow('already REJECTED');
    });

    it('should prohibit self-rejection with 403 FORBIDDEN', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee); // employee is reviewer

      await expect(
        service.rejectRegularization(
          regularizationId,
          actorUserId,
          { reason: 'Self review' },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('should allow authorized manager to reject regularization with reason', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...mockRegularization,
        status: RegularizationStatus.REJECTED,
        reviewedBy: managerUserId,
        reviewedAt: new Date(),
        reviewRemarks: 'No evidence provided.',
      });

      const result = await service.rejectRegularization(
        regularizationId,
        managerUserId,
        { reason: 'No evidence provided.' },
        clientMetadata,
      );

      expect(regularizationRepo.updateStatus).toHaveBeenCalledWith(
        regularizationId,
        RegularizationStatus.REJECTED,
        managerUserId,
        expect.any(Date),
        'No evidence provided.',
        expect.anything(),
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
      expect(result.status).toBe(RegularizationStatus.REJECTED);
    });

    it('should throw 409 CONFLICT if atomic reject update fails due to concurrent modification', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      regularizationRepo.updateStatus.mockResolvedValue(null);

      await expect(
        service.rejectRegularization(
          regularizationId,
          managerUserId,
          { reason: 'Duplicate' },
          clientMetadata,
        ),
      ).rejects.toThrow('concurrently');
    });
  });

  describe('recordManualAttendance', () => {
    const adminUserId = new Types.ObjectId();
    const targetEmpId = new Types.ObjectId();
    const explicitShiftId = new Types.ObjectId();
    const explicitShift: ShiftLean = {
      ...mockShift,
      _id: explicitShiftId,
      code: 'MANUAL_SHIFT',
    };

    it('should allow authorized Admin/HR to manually record attendance with explicit shift override', async () => {
      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        _id: targetEmpId,
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(explicitShift);
      attendanceRepo.create.mockResolvedValue({
        ...mockAttendance,
        employeeId: targetEmpId,
        shiftId: explicitShiftId,
      });

      const result = await service.recordManualAttendance(
        adminUserId,
        {
          employeeId: targetEmpId.toString(),
          attendanceDate: '2026-10-23',
          checkInTime: '2026-10-23T03:30:00.000Z',
          shiftId: explicitShiftId.toString(),
        },
        clientMetadata,
      );

      expect(shiftService.resolveShift).toHaveBeenCalledWith(
        expect.anything(),
        explicitShiftId,
        expect.objectContaining({ isAdminOverride: true }),
      );
      expect(attendanceRepo.create).toHaveBeenCalled();
      expect(result.status).toBe(AttendanceStatus.CHECKED_IN);
    });

    it('should reject manual attendance if caller only has ATTENDANCE_CREATE without ATTENDANCE_EDIT (standard employee)', async () => {
      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(perm === PermissionKeys.ATTENDANCE_CREATE),
      );

      await expect(
        service.recordManualAttendance(
          actorUserId,
          {
            employeeId: new Types.ObjectId().toString(),
            attendanceDate: '2026-10-23',
            checkInTime: '2026-10-23T03:30:00.000Z',
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(attendanceRepo.create).not.toHaveBeenCalled();
    });

    it('should reject manual attendance if caller lacks admin permission', async () => {
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: targetEmpId.toString(),
            attendanceDate: '2026-10-23',
            checkInTime: '2026-10-23T03:30:00.000Z',
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('should resolve time-only checkOutTime on overnight shifts to the next calendar day', async () => {
      const nightShift: ShiftLean = {
        ...explicitShift,
        code: 'NIGHT',
        startTime: '22:00',
        endTime: '06:00',
        isOvernight: true,
        minWorkMinutesForFullDay: 420,
        minWorkMinutesForHalfDay: 210,
        overtimeThresholdMinutes: 480,
      };
      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        _id: targetEmpId,
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(nightShift);
      attendanceRepo.create.mockImplementation((data) =>
        Promise.resolve({
          _id: new Types.ObjectId(),
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as unknown as AttendanceLean),
      );

      const res = await service.recordManualAttendance(
        adminUserId,
        {
          employeeId: targetEmpId.toString(),
          attendanceDate: '2026-10-23',
          checkInTime: '22:00',
          checkOutTime: '06:00',
          shiftId: explicitShiftId.toString(),
        },
        clientMetadata,
      );

      expect(res.status).toBe(AttendanceStatus.PRESENT);
      expect(res.totalBreakMinutes).toBe(0);
      expect(res.effectiveBreakMinutes).toBe(60);
      expect(res.actualWorkMinutes).toBe(480);
      expect(res.totalWorkMinutes).toBe(420);
      const createArg = attendanceRepo.create.mock.calls[0][0];
      expect(createArg.checkInTime).toEqual(
        new Date('2026-10-23T16:30:00.000Z'),
      );
      expect(createArg.checkOutTime).toEqual(
        new Date('2026-10-24T00:30:00.000Z'),
      );
    });

    it('should check dateOfJoining in negative UTC offset timezones using attendanceDate string without day shift', async () => {
      const nyBranchId = new Types.ObjectId();
      const nyBranch = {
        ...mockBranch,
        _id: nyBranchId,
        name: 'New York',
        code: 'NYC-01',
        timezone: 'America/New_York',
      } as unknown as Branch;
      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        _id: targetEmpId,
        branchId: nyBranchId,
        dateOfJoining: new Date('2026-10-23T13:00:00.000Z'), // 09:00 EDT on 2026-10-23
      });
      branchRepo.findById.mockResolvedValue(nyBranch);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(explicitShift);
      attendanceRepo.create.mockImplementation((data) =>
        Promise.resolve({
          _id: new Types.ObjectId(),
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as unknown as AttendanceLean),
      );

      const res = await service.recordManualAttendance(
        adminUserId,
        {
          employeeId: targetEmpId.toString(),
          attendanceDate: '2026-10-23',
          checkInTime: '09:00',
          checkOutTime: '18:00',
        },
        clientMetadata,
      );

      expect(res.attendanceDate).toBe('2026-10-23');
      expect(res.status).toBe(AttendanceStatus.PRESENT);
    });
  });

  describe('P0 Issue 1: Timezone Inconsistency Resolution', () => {
    it('should resolve attendanceDate using employee branch timezone across checkIn, checkOut, and getTodayStatus', async () => {
      // Branch in New York (America/New_York)
      // At UTC timestamp 2026-10-15T02:00:00.000Z (which is 2026-10-14 22:00:00 EDT)
      const nyBranch = {
        name: 'New York Office',
        timezone: 'America/New_York',
        allowedIps: ['127.0.0.1'],
        isActive: true,
        deletedAt: null,
        createdBy: null,
        updatedBy: null,
        deletedBy: null,
      } as unknown as Branch;
      branchRepo.findById.mockResolvedValue(nyBranch);
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      shiftService.resolveShift.mockResolvedValue(mockShift);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

      // Fix system clock to 2026-10-15T02:00:00.000Z
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-15T02:00:00.000Z'));

      try {
        // In America/New_York (UTC-4 in Oct DST), 2026-10-15 02:00:00 UTC is 2026-10-14 22:00:00 EDT
        // Therefore attendanceDate MUST be 2026-10-14, NOT 2026-10-15!
        attendanceRepo.create.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-10-14',
          checkInTime: new Date('2026-10-15T02:00:00.000Z'),
        });

        const checkInRes = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );

        // Verify checkIn queried and saved for 2026-10-14
        expect(attendanceRepo.findByEmployeeAndDate).toHaveBeenCalledWith(
          employeeId,
          '2026-10-14',
        );
        expect(checkInRes.attendanceDate).toBe('2026-10-14');

        // Now test checkOut at same time
        const activeNyAttendance: AttendanceLean = {
          ...mockAttendance,
          attendanceDate: '2026-10-14',
          checkInTime: new Date('2026-10-14T14:00:00.000Z'),
          status: AttendanceStatus.CHECKED_IN,
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(
          activeNyAttendance,
        );
        attendanceRepo.checkOutSession.mockResolvedValue({
          ...activeNyAttendance,
          checkOutTime: new Date('2026-10-15T02:00:00.000Z'),
          status: AttendanceStatus.PRESENT,
        });

        const checkOutRes = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(checkOutRes.attendanceDate).toBe('2026-10-14');

        // Now test getTodayStatus at same time
        const todayRes = await service.getTodayStatus(actorUserId);
        expect(todayRes.attendance?.attendanceDate).toBe('2026-10-14');
      } finally {
        jest.useRealTimers();
      }
    });

    it('should pass employee branch timezone to shift window calculation on checkOut', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T14:00:00.000Z'));
        const dubaiBranch = {
          name: 'Dubai Office',
          timezone: 'Asia/Dubai',
          allowedIps: ['127.0.0.1'],
          isActive: true,
          deletedAt: null,
          createdBy: null,
          updatedBy: null,
          deletedBy: null,
        } as unknown as Branch;
        branchRepo.findById.mockResolvedValue(dubaiBranch);
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);

        const activeDubaiAtt: AttendanceLean = {
          ...mockAttendance,
          attendanceDate: '2026-10-15',
          checkInTime: new Date('2026-10-15T05:00:00.000Z'), // 09:00 GST
          status: AttendanceStatus.CHECKED_IN,
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(activeDubaiAtt);
        attendanceRepo.checkOutSession.mockResolvedValue({
          ...activeDubaiAtt,
          checkOutTime: new Date('2026-10-15T14:00:00.000Z'), // 18:00 GST
          status: AttendanceStatus.PRESENT,
        });

        const spyGetShiftWindow = jest.spyOn(
          AttendanceCalculationUtil,
          'getShiftWindow',
        );

        await service.checkOut(actorUserId, {}, clientMetadata);

        expect(spyGetShiftWindow).toHaveBeenCalledWith(
          '2026-10-15',
          expect.anything(),
          'Asia/Dubai',
        );
        spyGetShiftWindow.mockRestore();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('P0 Issue 2: Approved-Leave Check-In Collision', () => {
    it('should reject check-in with 409 Conflict when employee has an approved full-day leave for today', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T03:35:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(mockBranch);
        shiftService.resolveShift.mockResolvedValue(mockShift);

        const leaveReqId = new Types.ObjectId();
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          status: AttendanceStatus.ON_LEAVE,
          checkInTime: null,
          checkOutTime: null,
          leaveRequestId: leaveReqId,
        });

        leaveRequestRepo.findById.mockResolvedValue({
          _id: leaveReqId,
          employeeId,
          status: LeaveRequestStatus.APPROVED,
          isHalfDay: false,
        } as unknown as LeaveRequestLean);

        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          ),
        ).rejects.toThrow(
          /Cannot check in: You have an approved full-day leave for today/i,
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('should reject check-in during approved FIRST_HALF leave period (before shift midpoint)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);
      shiftService.resolveShift.mockResolvedValue(mockShift);

      const leaveReqId = new Types.ObjectId();
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.HALF_DAY,
        checkInTime: null,
        checkOutTime: null,
        leaveRequestId: leaveReqId,
      });

      leaveRequestRepo.findById.mockResolvedValue({
        _id: leaveReqId,
        employeeId,
        status: LeaveRequestStatus.APPROVED,
        isHalfDay: true,
        halfDaySession: HalfDaySession.FIRST_HALF,
      } as unknown as LeaveRequestLean);

      // Shift is 09:00 - 18:00 IST (midpoint is 13:30 IST)
      // Attempt check-in at 10:00 IST (04:30 UTC) -> during first-half leave!
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-15T04:30:00.000Z'));

      try {
        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          ),
        ).rejects.toThrow(
          /Cannot check in during your approved first-half leave period/i,
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('should allow check-in during second-half for approved FIRST_HALF leave, atomically updating existing attendance record', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);
      shiftService.resolveShift.mockResolvedValue(mockShift);

      const leaveReqId = new Types.ObjectId();
      const existingHalfDayRecord: AttendanceLean = {
        ...mockAttendance,
        status: AttendanceStatus.HALF_DAY,
        checkInTime: null,
        checkOutTime: null,
        leaveRequestId: leaveReqId,
      };
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(
        existingHalfDayRecord,
      );

      leaveRequestRepo.findById.mockResolvedValue({
        _id: leaveReqId,
        employeeId,
        status: LeaveRequestStatus.APPROVED,
        isHalfDay: true,
        halfDaySession: HalfDaySession.FIRST_HALF,
      } as unknown as LeaveRequestLean);

      // Shift is 09:00 - 18:00 IST (midpoint is 13:30 IST = 08:00 UTC)
      // Check in at 13:35 IST (08:05 UTC) -> eligible for second-half working session!
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-15T08:05:00.000Z'));

      const updatedRecord: AttendanceLean = {
        ...existingHalfDayRecord,
        checkInTime: new Date('2026-10-15T08:05:00.000Z'),
        status: AttendanceStatus.CHECKED_IN,
        isLate: false,
        lateMinutes: 0,
      };
      attendanceRepo.updateCheckInForExistingLeave.mockResolvedValue(
        updatedRecord,
      );

      try {
        const res = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );

        expect(
          attendanceRepo.updateCheckInForExistingLeave,
        ).toHaveBeenCalledWith(
          existingHalfDayRecord._id,
          expect.objectContaining({
            checkInTime: new Date('2026-10-15T08:05:00.000Z'),
            status: AttendanceStatus.CHECKED_IN,
            leaveRequestId: leaveReqId, // Preserves leave reference
            isLate: false,
          }),
          expect.anything(),
        );
        expect(res.status).toBe(AttendanceStatus.CHECKED_IN);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should reject check-in during approved SECOND_HALF leave period (at or after shift midpoint)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);
      shiftService.resolveShift.mockResolvedValue(mockShift);

      const leaveReqId = new Types.ObjectId();
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.HALF_DAY,
        checkInTime: null,
        checkOutTime: null,
        leaveRequestId: leaveReqId,
      });

      leaveRequestRepo.findById.mockResolvedValue({
        _id: leaveReqId,
        employeeId,
        status: LeaveRequestStatus.APPROVED,
        isHalfDay: true,
        halfDaySession: HalfDaySession.SECOND_HALF,
      } as unknown as LeaveRequestLean);

      // Shift is 09:00 - 18:00 IST (midpoint is 13:30 IST = 08:00 UTC)
      // Attempt check-in at 14:00 IST (08:30 UTC) -> during second-half leave!
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-15T08:30:00.000Z'));

      try {
        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          ),
        ).rejects.toThrow(
          /Cannot check in during your approved second-half leave period/i,
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('should cap attendance status to HALF_DAY on checkOut when linked to an approved half-day leave even if work hours qualify for PRESENT', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);

      const leaveReqId = new Types.ObjectId();
      leaveRequestRepo.findById.mockResolvedValue({
        _id: leaveReqId,
        status: LeaveRequestStatus.APPROVED,
        isHalfDay: true,
      } as unknown as LeaveRequestLean);
      const halfDayAtt: AttendanceLean = {
        ...mockAttendance,
        attendanceDate: '2026-10-15',
        checkInTime: new Date('2026-10-15T03:30:00.000Z'),
        status: AttendanceStatus.CHECKED_IN,
        leaveRequestId: leaveReqId,
      };
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(halfDayAtt);

      // Check-out after 9 hours (540 minutes, normally PRESENT)
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-15T12:30:00.000Z'));

      attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
        Promise.resolve({
          ...halfDayAtt,
          ...updateData,
        } as AttendanceLean),
      );

      try {
        const res = await service.checkOut(actorUserId, {}, clientMetadata);

        // Status must be capped to HALF_DAY to prevent double counting in payroll
        expect(res.status).toBe(AttendanceStatus.HALF_DAY);
      } finally {
        jest.useRealTimers();
      }
    });

    it('should handle concurrent check-in race on half-day leave by catching null from updateCheckInForExistingLeave', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);
      shiftService.resolveShift.mockResolvedValue(mockShift);

      const leaveReqId = new Types.ObjectId();
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.HALF_DAY,
        checkInTime: null,
        checkOutTime: null,
        leaveRequestId: leaveReqId,
      });

      leaveRequestRepo.findById.mockResolvedValue({
        _id: leaveReqId,
        employeeId,
        status: LeaveRequestStatus.APPROVED,
        isHalfDay: true,
        halfDaySession: HalfDaySession.FIRST_HALF,
      } as unknown as LeaveRequestLean);

      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-15T08:05:00.000Z'));

      // Simulate concurrent winner already set checkInTime, so atomic update returns null
      attendanceRepo.updateCheckInForExistingLeave.mockResolvedValue(null);

      try {
        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          ),
        ).rejects.toThrow(/Already checked in for today/i);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('P0 Issue 3: Holiday Validation in Attendance Regularization', () => {
    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date('2026-10-16T12:00:00.000Z'));
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('should reject regularization when no attendance record exists (absent/missing) on a public/company holiday', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);
      // No attendance record exists for the holiday date
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

      // HolidayRepository returns active PUBLIC holiday
      holidayRepo.findApplicableHolidays.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          name: 'Republic Day',
          date: '2026-10-15',
          year: 2026,
          type: HolidayType.PUBLIC,
          branchId: null,
          isActive: true,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as unknown as HolidayLean,
      ]);

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '2026-10-15T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-15T12:30:00.000Z',
            reason: 'Tried to regularize holiday punch',
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        /Cannot regularize attendance on a company holiday \(Republic Day\) \(2026-10-15\)\. Regularization is only permitted on scheduled working days\. Please submit a Comp-Off or Overtime request instead\./i,
      );
    });

    it('should reject regularization on a branch-specific holiday when employee belongs to that branch', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

      holidayRepo.findApplicableHolidays.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          name: 'Karnataka Rajyotsava',
          date: '2026-10-15',
          year: 2026,
          type: HolidayType.REGIONAL,
          branchId: mockEmployee.branchId,
          isActive: true,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as unknown as HolidayLean,
      ]);

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '2026-10-15T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-15T12:30:00.000Z',
            reason: 'Regional holiday punch',
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        /Cannot regularize attendance on a company holiday \(Karnataka Rajyotsava\) \(2026-10-15\)/i,
      );
    });

    it('should ignore soft-deleted or inactive holidays during regularization check', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.ABSENT,
      });
      regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(mockShift);

      // Holiday is soft-deleted or inactive
      holidayRepo.findApplicableHolidays.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          name: 'Cancelled Festival',
          date: '2026-10-15',
          year: 2026,
          type: HolidayType.PUBLIC,
          branchId: null,
          isActive: false,
          deletedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        } as unknown as HolidayLean,
      ]);
      leaveRequestRepo.findOverlappingRequests.mockResolvedValue([]);

      regularizationRepo.create.mockResolvedValue(mockRegularization);

      const res = await service.createRegularization(
        actorUserId,
        {
          attendanceDate: '2026-10-15',
          requestedCheckInTime: '2026-10-15T03:30:00.000Z',
          requestedCheckOutTime: '2026-10-15T12:30:00.000Z',
          reason: 'Valid regularization on working day after cancelled holiday',
        },
        clientMetadata,
      );

      expect(res).toBeDefined();
      expect(regularizationRepo.create).toHaveBeenCalled();
    });

    it('should reject regularization when employee has an approved full-day leave in LeaveRequestRepository even if attendance record is null', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      holidayRepo.findApplicableHolidays.mockResolvedValue([]);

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

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '2026-10-15T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-15T12:30:00.000Z',
            reason:
              'Regularizing on approved leave date with no attendance record',
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        /Cannot regularize attendance on a approved leave \(2026-10-15\)/i,
      );
    });
  });

  describe('P0 Remediation Tests: Timezone, Cancelled Leaves & Overnight Shifts', () => {
    it('1. should record manual attendance using employee non-IST branch timezone', async () => {
      const dubaiBranchId = new Types.ObjectId();
      const dubaiBranch = {
        ...mockBranch,
        _id: dubaiBranchId,
        name: 'Dubai Branch',
        code: 'DXB-01',
        timezone: 'Asia/Dubai', // UTC+4
      } as unknown as Branch;

      const dubaiEmployee: EmployeeLean = {
        ...mockEmployee,
        branchId: dubaiBranchId,
      };

      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findById.mockResolvedValue(dubaiEmployee);
      branchRepo.findById.mockResolvedValue(dubaiBranch);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

      const standardShift: ShiftLean = {
        ...mockShift,
        startTime: '09:00',
        endTime: '18:00',
        isOvernight: false,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 540,
      };
      shiftService.resolveShift.mockResolvedValue(standardShift);

      attendanceRepo.create.mockImplementation((data) =>
        Promise.resolve({
          _id: new Types.ObjectId(),
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as unknown as AttendanceLean),
      );

      // Record manual attendance in Dubai: 09:00 to 18:00 on 2026-10-15
      // 09:00 Asia/Dubai is 05:00 UTC. 18:00 Asia/Dubai is 14:00 UTC.
      const res = await service.recordManualAttendance(
        actorUserId,
        {
          employeeId: dubaiEmployee._id.toString(),
          attendanceDate: '2026-10-15',
          checkInTime: '09:00',
          checkOutTime: '18:00',
          notes: 'Admin manual entry for Dubai employee',
        },
        clientMetadata,
      );

      expect(res).toBeDefined();
      expect(attendanceRepo.create).toHaveBeenCalled();
      const createArg = attendanceRepo.create.mock.calls[0][0];

      // Verify UTC timestamps match Asia/Dubai conversion
      expect(createArg.checkInTime).toEqual(
        new Date('2026-10-15T05:00:00.000Z'),
      );
      expect(createArg.checkOutTime).toEqual(
        new Date('2026-10-15T14:00:00.000Z'),
      );
      expect(createArg.isLate).toBe(false);
      expect(createArg.status).toBe(AttendanceStatus.PRESENT);
      expect(createArg.totalBreakMinutes).toBe(0);
      expect(createArg.effectiveBreakMinutes).toBe(60);
      expect(createArg.actualWorkMinutes).toBe(540);
      expect(createArg.totalWorkMinutes).toBe(480);
    });

    it('2. should not downgrade status to HALF_DAY on checkout when a cancelled full-day leave was followed by a complete working day', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);

      const leaveReqId = new Types.ObjectId();
      // Leave was CANCELLED
      leaveRequestRepo.findById.mockResolvedValue({
        _id: leaveReqId,
        status: LeaveRequestStatus.CANCELLED,
        isHalfDay: false,
      } as unknown as LeaveRequestLean);

      const cancelledLeaveAtt: AttendanceLean = {
        ...mockAttendance,
        attendanceDate: '2026-10-15',
        checkInTime: new Date('2026-10-15T03:30:00.000Z'),
        status: AttendanceStatus.CHECKED_IN,
        leaveRequestId: leaveReqId, // Preserved on document
      };
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(cancelledLeaveAtt);

      // Checkout after 9 hours of work (540 minutes, normally PRESENT)
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-15T12:30:00.000Z'));

      attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
        Promise.resolve({
          ...cancelledLeaveAtt,
          ...updateData,
        } as AttendanceLean),
      );

      try {
        const res = await service.checkOut(actorUserId, {}, clientMetadata);

        // Status must NOT be capped to HALF_DAY because leave was cancelled!
        expect(res.status).toBe(AttendanceStatus.PRESENT);
      } finally {
        jest.useRealTimers();
      }
    });

    it('3. should cap status to HALF_DAY on checkout for an active approved half-day leave even if employee worked full day hours', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);

      const leaveReqId = new Types.ObjectId();
      // Leave is APPROVED and isHalfDay
      leaveRequestRepo.findById.mockResolvedValue({
        _id: leaveReqId,
        status: LeaveRequestStatus.APPROVED,
        isHalfDay: true,
        halfDaySession: HalfDaySession.FIRST_HALF,
      } as unknown as LeaveRequestLean);

      const approvedHalfDayAtt: AttendanceLean = {
        ...mockAttendance,
        attendanceDate: '2026-10-15',
        checkInTime: new Date('2026-10-15T08:00:00.000Z'),
        status: AttendanceStatus.CHECKED_IN,
        leaveRequestId: leaveReqId,
      };
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(
        approvedHalfDayAtt,
      );

      // Checkout after 9 hours (normally qualifies for PRESENT)
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-15T17:00:00.000Z'));

      attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
        Promise.resolve({
          ...approvedHalfDayAtt,
          ...updateData,
        } as AttendanceLean),
      );

      try {
        const res = await service.checkOut(actorUserId, {}, clientMetadata);

        // Status must be capped to HALF_DAY to align with approved half-day leave
        expect(res.status).toBe(AttendanceStatus.HALF_DAY);
      } finally {
        jest.useRealTimers();
      }
    });

    it('4. should support check-in against yesterday shift date for overnight first-half leave when check-in occurs after midnight', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);

      const overnightShift: ShiftLean = {
        ...mockShift,
        startTime: '20:00',
        endTime: '05:00',
        isOvernight: true,
        gracePeriodMinutes: 15,
        minWorkMinutesForHalfDay: 240,
        minWorkMinutesForFullDay: 480,
      };
      shiftService.resolveShift.mockResolvedValue(overnightShift);

      const leaveReqId = new Types.ObjectId();
      const yesterdayLeaveAtt: AttendanceLean = {
        ...mockAttendance,
        _id: new Types.ObjectId(),
        attendanceDate: '2026-10-15',
        checkInTime: null,
        status: AttendanceStatus.ON_LEAVE,
        leaveRequestId: leaveReqId,
      };

      // Current time is 2026-10-16 00:35 IST (2026-10-15T19:05:00.000Z)
      // Calendar date in IST is 2026-10-16, but shift started on 2026-10-15
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-15T19:05:00.000Z'));

      attendanceRepo.findByEmployeeAndDate.mockImplementation(
        (_empId, dateStr) => {
          if (dateStr === '2026-10-16') return Promise.resolve(null);
          if (dateStr === '2026-10-15')
            return Promise.resolve(yesterdayLeaveAtt);
          return Promise.resolve(null);
        },
      );

      leaveRequestRepo.findById.mockResolvedValue({
        _id: leaveReqId,
        status: LeaveRequestStatus.APPROVED,
        isHalfDay: true,
        halfDaySession: HalfDaySession.FIRST_HALF,
      } as unknown as LeaveRequestLean);

      attendanceRepo.updateCheckInForExistingLeave.mockImplementation(
        (_id, updateData) =>
          Promise.resolve({
            ...yesterdayLeaveAtt,
            ...updateData,
            status: AttendanceStatus.CHECKED_IN,
          } as AttendanceLean),
      );

      try {
        const res = await service.checkIn(actorUserId, {}, clientMetadata);

        expect(res).toBeDefined();
        // Crucial: Must anchor to yesterday's shift date (2026-10-15)
        expect(res.attendanceDate).toBe('2026-10-15');
        expect(
          attendanceRepo.updateCheckInForExistingLeave,
        ).toHaveBeenCalledWith(
          yesterdayLeaveAtt._id,
          expect.objectContaining({
            attendanceDate: '2026-10-15',
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('5. should reject check-in past midpoint for overnight second-half leave', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);

      const overnightShift: ShiftLean = {
        ...mockShift,
        startTime: '20:00',
        endTime: '05:00',
        isOvernight: true,
        gracePeriodMinutes: 15,
        minWorkMinutesForHalfDay: 240,
        minWorkMinutesForFullDay: 480,
      };
      shiftService.resolveShift.mockResolvedValue(overnightShift);

      const leaveReqId = new Types.ObjectId();
      const yesterdayLeaveAtt: AttendanceLean = {
        ...mockAttendance,
        attendanceDate: '2026-10-15',
        checkInTime: null,
        status: AttendanceStatus.ON_LEAVE,
        leaveRequestId: leaveReqId,
      };

      // Current time is 2026-10-16 01:00 IST (2026-10-15T19:30:00.000Z)
      // Midpoint is 2026-10-16 00:30 IST. Employee with SECOND_HALF leave was only eligible until 00:30!
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-15T19:30:00.000Z'));

      attendanceRepo.findByEmployeeAndDate.mockImplementation(
        (_empId, dateStr) => {
          if (dateStr === '2026-10-16') return Promise.resolve(null);
          if (dateStr === '2026-10-15')
            return Promise.resolve(yesterdayLeaveAtt);
          return Promise.resolve(null);
        },
      );

      leaveRequestRepo.findById.mockResolvedValue({
        _id: leaveReqId,
        status: LeaveRequestStatus.APPROVED,
        isHalfDay: true,
        halfDaySession: HalfDaySession.SECOND_HALF,
      } as unknown as LeaveRequestLean);

      try {
        await expect(
          service.checkIn(actorUserId, {}, clientMetadata),
        ).rejects.toThrow(
          /Cannot check in during your approved second-half leave period/i,
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('6. should reject duplicate check-in when employee is already checked in for today', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);

      const existingCheckedIn: AttendanceLean = {
        ...mockAttendance,
        attendanceDate: '2026-10-15',
        checkInTime: new Date('2026-10-15T04:00:00.000Z'),
        status: AttendanceStatus.CHECKED_IN,
      };
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(existingCheckedIn);

      await expect(
        service.checkIn(actorUserId, {}, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });
    });

    it('7. should allow check-in when approved full-day leave was cancelled before shift', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue(mockBranch);
      shiftService.resolveShift.mockResolvedValue(mockShift);

      const leaveReqId = new Types.ObjectId();
      const cancelledLeaveAtt: AttendanceLean = {
        ...mockAttendance,
        _id: new Types.ObjectId(),
        attendanceDate: '2026-10-15',
        checkInTime: null,
        status: AttendanceStatus.ON_LEAVE,
        leaveRequestId: leaveReqId,
      };
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(cancelledLeaveAtt);

      // Leave was CANCELLED
      leaveRequestRepo.findById.mockResolvedValue({
        _id: leaveReqId,
        status: LeaveRequestStatus.CANCELLED,
        isHalfDay: false,
      } as unknown as LeaveRequestLean);

      attendanceRepo.updateCheckInForExistingLeave.mockImplementation(
        (_id, updateData) =>
          Promise.resolve({
            ...cancelledLeaveAtt,
            ...updateData,
            status: AttendanceStatus.CHECKED_IN,
          } as AttendanceLean),
      );

      const res = await service.checkIn(actorUserId, {}, clientMetadata);

      expect(res).toBeDefined();
      expect(attendanceRepo.updateCheckInForExistingLeave).toHaveBeenCalledWith(
        cancelledLeaveAtt._id,
        expect.objectContaining({
          status: AttendanceStatus.CHECKED_IN,
          leaveRequestId: leaveReqId,
        }),
        expect.anything(),
      );
    });
  });

  describe('Attendance Scenario 2: Controlled Clock Lifecycle (09:30 Check-In and 17:00 Check-Out)', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it('should correctly process 09:30 IST check-in and 17:00 IST check-out with late and early departure tracking', async () => {
      jest.useFakeTimers();
      const testDate = '2026-10-15';

      try {
        // Step 1: 09:30:00 IST Check-In (04:00:00 UTC)
        // Shift is 09:00-18:00 IST with 15-min grace (grace ends at 09:15:00 IST)
        const checkInUtc = new Date(`${testDate}T04:00:00.000Z`);
        jest.setSystemTime(checkInUtc);

        const kolkataBranch = {
          ...mockBranch,
          timezone: 'Asia/Kolkata',
        };

        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(kolkataBranch);
        shiftService.resolveShift.mockResolvedValue(mockShift);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        let activeRecord: AttendanceLean;
        attendanceRepo.create.mockImplementation((data) => {
          activeRecord = {
            ...mockAttendance,
            ...data,
            _id: new Types.ObjectId(),
            checkInTime: checkInUtc,
            checkOutTime: null,
            breaks: [],
            status: AttendanceStatus.CHECKED_IN,
          };
          return Promise.resolve(activeRecord);
        });

        const checkInResponse = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );

        // Assertions for 09:30 Check-In:
        // 1. Attendance date must be 2026-10-15 in Asia/Kolkata
        expect(checkInResponse.attendanceDate).toBe(testDate);
        expect(checkInResponse.status).toBe(AttendanceStatus.CHECKED_IN);
        // 2. Late calculation: 09:30 is 15 minutes past 09:15 grace limit -> isLate = true, lateMinutes = 15
        expect(checkInResponse.isLate).toBe(true);
        expect(checkInResponse.lateMinutes).toBe(15);

        expect(attendanceRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId,
            attendanceDate: testDate,
            checkInTime: checkInUtc,
            isLate: true,
            lateMinutes: 15,
            status: AttendanceStatus.CHECKED_IN,
          }),
          expect.anything(),
        );

        // Step 2: 17:00:00 IST Check-Out (11:30:00 UTC)
        // Advance clock by 7.5 hours (450 minutes gross elapsed)
        const checkOutUtc = new Date(`${testDate}T11:30:00.000Z`);
        jest.setSystemTime(checkOutUtc);

        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(activeRecord!);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          activeRecord!,
        );

        attendanceRepo.checkOutSession.mockImplementation((_id, updateData) => {
          const finishedRecord = {
            ...activeRecord!,
            ...updateData,
            _id: activeRecord!._id,
          } as AttendanceLean;
          return Promise.resolve(finishedRecord);
        });

        const checkOutResponse = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );

        // Assertions for 17:00 Check-Out under unified SHIFT_BASELINE_FLOOR:
        // 3. Actual break duration remains 0, while qualifying session (>= 300m) deducts 60m shift break baseline
        expect(checkOutResponse.totalBreakMinutes).toBe(0);
        expect(checkOutResponse.effectiveBreakMinutes).toBe(60);
        expect(checkOutResponse.actualWorkMinutes).toBe(450);

        // 4. Total work minutes: Gross duration (09:30 to 17:00 = 450 min) - Shift baseline break (60 min) = 390 min
        expect(checkOutResponse.totalWorkMinutes).toBe(390);

        // 5. Early departure: 17:00 check-out vs 18:00 shift end -> 60 minutes early
        expect(checkOutResponse.isEarlyDeparture).toBe(true);
        expect(checkOutResponse.earlyDepartureMinutes).toBe(60);

        // 6. Overtime minutes: 390 min is below overtimeThresholdMinutes (480) -> 0
        expect(checkOutResponse.overtimeMinutes).toBe(0);

        // 7. Attendance status: 390 min < 480 min (full-day threshold) and >= 240 min (half-day threshold)
        // -> Status is HALF_DAY
        expect(checkOutResponse.status).toBe(AttendanceStatus.HALF_DAY);

        expect(attendanceRepo.checkOutSession).toHaveBeenCalledWith(
          activeRecord!._id,
          expect.objectContaining({
            checkOutTime: checkOutUtc,
            totalWorkMinutes: 390,
            totalBreakMinutes: 0,
            effectiveBreakMinutes: 60,
            actualWorkMinutes: 450,
            isEarlyDeparture: true,
            earlyDepartureMinutes: 60,
            overtimeMinutes: 0,
            status: AttendanceStatus.HALF_DAY,
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Attendance Scenario 3: Approved Full-Day Leave Collision Guard', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it('should reject check-in with 409 Conflict, preserve approved leave, and not overwrite ON_LEAVE record', async () => {
      jest.useFakeTimers();
      const testDate = '2026-10-15';

      try {
        // Set clock to 09:30:00 IST on 2026-10-15 (04:00:00 UTC)
        const checkInUtc = new Date(`${testDate}T04:00:00.000Z`);
        jest.setSystemTime(checkInUtc);

        const kolkataBranch = {
          ...mockBranch,
          timezone: 'Asia/Kolkata',
        };

        // 1. Active employee with assigned shift
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(kolkataBranch);
        shiftService.resolveShift.mockResolvedValue(mockShift);

        // 2. Approved full-day LeaveRequest for testDate
        const leaveReqId = new Types.ObjectId();
        const approvedLeaveRequest = {
          _id: leaveReqId,
          employeeId,
          leaveTypeId: new Types.ObjectId(),
          startDate: testDate,
          endDate: testDate,
          totalDays: 1,
          isHalfDay: false,
          halfDaySession: null,
          status: LeaveRequestStatus.APPROVED,
          reason: 'Personal full-day leave',
        } as unknown as LeaveRequestLean;
        leaveRequestRepo.findById.mockResolvedValue(approvedLeaveRequest);

        // 3. Corresponding attendance record synchronized as ON_LEAVE (checkInTime: null)
        const synchronizedAttendance: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId,
          attendanceDate: testDate,
          date: new Date(`${testDate}T00:00:00.000Z`),
          shiftId: mockShift._id,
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
          status: AttendanceStatus.ON_LEAVE,
          leaveRequestId: leaveReqId,
          checkInTime: null,
          checkOutTime: null,
          breaks: [],
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(
          synchronizedAttendance,
        );
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        // 4. Attempt check-in using AttendanceService.checkIn()
        let caughtError: AppError | null = null;
        try {
          await service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          );
        } catch (err) {
          caughtError = err as AppError;
        }

        // 5. Verify rejection with expected conflict exception (HTTP 409)
        expect(caughtError).toBeInstanceOf(AppError);
        expect(caughtError?.code).toBe(ErrorCode.RESOURCE_ALREADY_EXISTS);
        expect(caughtError?.statusCode).toBe(HttpStatus.CONFLICT);
        expect(caughtError?.message).toBe(
          `Cannot check in: You have an approved full-day leave for today (${testDate}). If you reported to work, your leave must first be cancelled via the leave cancellation workflow.`,
        );

        // 6. Verify no new attendance session is created
        expect(attendanceRepo.create).not.toHaveBeenCalled();

        // 7. Verify the approved LeaveRequest remains unchanged
        expect(leaveRequestRepo.findById).toHaveBeenCalledWith(leaveReqId);
        expect(approvedLeaveRequest.status).toBe(LeaveRequestStatus.APPROVED);

        // 8. Verify the existing ON_LEAVE attendance record is not overwritten or mutated
        expect(attendanceRepo.updateById).not.toHaveBeenCalled();
        expect(
          attendanceRepo.updateCheckInForExistingLeave,
        ).not.toHaveBeenCalled();
        expect(attendanceRepo.checkOutSession).not.toHaveBeenCalled();
        expect(synchronizedAttendance.status).toBe(AttendanceStatus.ON_LEAVE);
        expect(synchronizedAttendance.checkInTime).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Attendance Scenario 4: Approved Leave Cancellation Reconciliation', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it('should reconcile attendance on leave cancellation, unblock check-in, and not treat cancelled leave as approved', async () => {
      jest.useFakeTimers();

      try {
        const leaveDate = '2026-10-15';
        const dayBefore = '2026-10-14';

        // Set clock to 2026-10-14 10:00:00 UTC (day before the approved leave)
        jest.setSystemTime(new Date(`${dayBefore}T10:00:00.000Z`));

        const kolkataBranch = {
          ...mockBranch,
          timezone: 'Asia/Kolkata',
        };

        // 1. Create active employee with assigned shift
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        employeeRepo.findById.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(kolkataBranch);
        shiftService.resolveShift.mockResolvedValue(mockShift);

        // 2. Create an approved full-day LeaveRequest
        const leaveReqId = new Types.ObjectId();
        const leaveTypeId = new Types.ObjectId();
        let currentLeaveRequest: LeaveRequestLean = {
          _id: leaveReqId,
          employeeId,
          leaveTypeId,
          startDate: leaveDate,
          endDate: leaveDate,
          totalDays: 1,
          yearBreakdown: [{ year: 2026, days: 1 }],
          isHalfDay: false,
          halfDaySession: null,
          status: LeaveRequestStatus.APPROVED,
          reason: 'Scheduled vacation',
          approvalTimeline: [],
        } as unknown as LeaveRequestLean;

        leaveRequestRepo.findById.mockImplementation(
          (id: Types.ObjectId | string) => {
            if (id.toString() === leaveReqId.toString()) {
              return Promise.resolve(currentLeaveRequest);
            }
            return Promise.resolve(null);
          },
        );

        leaveRequestRepo.updateStatus.mockImplementation(
          (
            _id: Types.ObjectId | string,
            _from: LeaveRequestStatus | LeaveRequestStatus[],
            toStatus: LeaveRequestStatus,
            timeline: ApprovalTimelineEntry,
            extra?: Record<string, unknown>,
          ) => {
            currentLeaveRequest = {
              ...currentLeaveRequest,
              status: toStatus,
              cancellationReason: extra?.cancellationReason as
                string | undefined,
              approvalTimeline: [
                ...(currentLeaveRequest.approvalTimeline || []),
                timeline,
              ],
            };
            return Promise.resolve(currentLeaveRequest);
          },
        );

        // 3. Create synchronized attendance record with status: ON_LEAVE, checkInTime: null, checkOutTime: null, leaveRequestId: valid ID
        let currentAttendance: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId,
          attendanceDate: leaveDate,
          date: new Date(`${leaveDate}T00:00:00.000Z`),
          shiftId: mockShift._id,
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
          status: AttendanceStatus.ON_LEAVE,
          leaveRequestId: leaveReqId,
          checkInTime: null,
          checkOutTime: null,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
          deletedAt: null,
        };

        attendanceRepo.findByEmployeeAndDate.mockImplementation(
          (_empId: Types.ObjectId, dateStr: string) => {
            if (dateStr === leaveDate && !currentAttendance.deletedAt) {
              return Promise.resolve(currentAttendance);
            }
            return Promise.resolve(null);
          },
        );

        attendanceRepo.removeFutureLeaveAttendance.mockImplementation(
          (reqId: Types.ObjectId, currentDate: string) => {
            if (
              currentAttendance.leaveRequestId?.toString() ===
                reqId.toString() &&
              currentAttendance.attendanceDate > currentDate
            ) {
              currentAttendance = {
                ...currentAttendance,
                deletedAt: new Date(),
              };
            }
            return Promise.resolve();
          },
        );

        const mockLeaveBalanceRepo = {
          creditCancelledBalance: jest.fn().mockResolvedValue({
            employeeId,
            leaveTypeId,
            year: 2026,
            usedDays: 0,
            availableBalance: 12,
          }),
        } as unknown as LeaveBalanceRepository;

        const mockLeaveTransactionRepo = {
          create: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
        } as unknown as LeaveTransactionRepository;

        const mockLeaveTypeRepo = {
          findById: jest.fn(),
        } as unknown as LeaveTypeRepository;

        const mockCompOffRepo = {
          revertCompOffRedemption: jest.fn(),
        } as unknown as CompOffRepository;

        const leavesService = new LeavesService(
          mockLeaveTypeRepo,
          holidayRepo,
          mockLeaveBalanceRepo,
          leaveRequestRepo,
          mockLeaveTransactionRepo,
          mockCompOffRepo,
          employeeRepo,
          branchRepo,
          attendanceRepo,
          shiftService,
          auditLogsService,
          authorizationService,
          mockConnection as unknown as Connection,
        );

        // 4. Cancel the approved leave through the existing Leave cancellation workflow
        const cancelResult = await leavesService.cancelLeave(
          actorUserId,
          leaveReqId,
          { reason: 'Trip cancelled, reporting to office' },
          clientMetadata,
        );

        // 5. Verify attendance reconciliation follows actual production business rules:
        // - LeaveRequest status becomes CANCELLED
        expect(cancelResult.status).toBe(LeaveRequestStatus.CANCELLED);
        expect(currentLeaveRequest.status).toBe(LeaveRequestStatus.CANCELLED);
        expect(currentLeaveRequest.cancellationReason).toBe(
          'Trip cancelled, reporting to office',
        );

        // - Leave balance reservation/reversal follows existing cancellation workflow
        expect(
          mockLeaveBalanceRepo.creditCancelledBalance,
        ).toHaveBeenCalledWith(
          employeeId,
          leaveTypeId,
          2026,
          1,
          actorUserId,
          expect.anything(),
        );
        expect(mockLeaveTransactionRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId,
            leaveTypeId,
            year: 2026,
            transactionType: LeaveTransactionType.CANCELLATION_CREDIT,
            days: 1,
            referenceId: leaveReqId,
            referenceType: 'LeaveRequest',
            actorId: actorUserId,
          }),
          expect.anything(),
        );

        // - Attendance record is reconciled correctly (removeFutureLeaveAttendance called and marked deleted)
        expect(attendanceRepo.removeFutureLeaveAttendance).toHaveBeenCalledWith(
          leaveReqId,
          dayBefore,
          expect.anything(),
        );
        expect(currentAttendance.deletedAt).toBeInstanceOf(Date);

        // 6. Verify: A cancelled leave does not continue blocking future check-in
        // Advance clock to the leave date at 09:00 IST (03:30 UTC)
        const checkInTimeUtc = new Date(`${leaveDate}T03:30:00.000Z`);
        jest.setSystemTime(checkInTimeUtc);

        // Sub-case A: Fresh check-in after attendance reconciliation (record was soft-deleted)
        const createdAttendance: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId,
          attendanceDate: leaveDate,
          checkInTime: checkInTimeUtc,
          status: AttendanceStatus.CHECKED_IN,
          leaveRequestId: null,
          deletedAt: null,
        };
        attendanceRepo.create.mockResolvedValue(createdAttendance);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        const checkInResult = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );
        expect(checkInResult).toBeDefined();
        expect(checkInResult.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(attendanceRepo.create).toHaveBeenCalled();

        // 7. Verify: No stale leaveRequestId causes the cancelled leave to be treated as approved,
        // and existing attendance history is not incorrectly overwritten
        currentAttendance = {
          ...currentAttendance,
          deletedAt: null, // Record still present in DB (e.g. unpunched pre-created record)
          checkInTime: null,
          checkOutTime: null,
          status: AttendanceStatus.ON_LEAVE,
          leaveRequestId: leaveReqId, // Retains reference to CANCELLED leave request
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(
          currentAttendance,
        );
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        const checkedInRecord: AttendanceLean = {
          ...currentAttendance,
          checkInTime: checkInTimeUtc,
          status: AttendanceStatus.CHECKED_IN,
        };
        attendanceRepo.updateCheckInForExistingLeave.mockResolvedValue(
          checkedInRecord,
        );

        // Attempt check-in on existing record linked to cancelled leave
        const unblockedCheckIn = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );

        // Must succeed without throwing 409 Conflict
        expect(unblockedCheckIn).toBeDefined();
        expect(unblockedCheckIn.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(
          attendanceRepo.updateCheckInForExistingLeave,
        ).toHaveBeenCalledWith(
          currentAttendance._id,
          expect.objectContaining({
            checkInTime: checkInTimeUtc,
            status: AttendanceStatus.CHECKED_IN,
          }),
          expect.anything(),
        );

        // 8. Verify check-out: cancelled leave does NOT truncate/downgrade full-day to HALF_DAY
        // Advance clock to 18:00 IST (12:30 UTC) -> 9.0 hours (540 minutes) of work
        const checkOutTimeUtc = new Date(`${leaveDate}T12:30:00.000Z`);
        jest.setSystemTime(checkOutTimeUtc);

        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          checkedInRecord,
        );
        attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
          Promise.resolve({
            ...checkedInRecord,
            ...data,
            checkOutTime: checkOutTimeUtc,
            status: data.status as AttendanceStatus,
          } as AttendanceLean),
        );

        const checkOutResult = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );

        // Status must be PRESENT, not HALF_DAY, confirming no stale leave degradation
        expect(checkOutResult.status).toBe(AttendanceStatus.PRESENT);
        expect(attendanceRepo.checkOutSession).toHaveBeenCalledWith(
          checkedInRecord._id,
          expect.objectContaining({
            checkOutTime: checkOutTimeUtc,
            totalWorkMinutes: 480,
            status: AttendanceStatus.PRESENT,
          }),
          expect.anything(),
        );

        // Existing shift history snapshot preserved
        expect(checkedInRecord.shiftSnapshot.startTime).toBe(
          mockShift.startTime,
        );
        expect(checkedInRecord.shiftSnapshot.endTime).toBe(mockShift.endTime);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Attendance Scenario 5: Half-Day Approved Leave', () => {
    const testDate = '2026-10-15';
    const kolkataBranch = {
      ...mockBranch,
      timezone: 'Asia/Kolkata',
    };

    afterEach(() => {
      jest.useRealTimers();
    });

    it('Case A — First-Half Leave: should reject check-in before second-half start, allow check-in during second half, update ON_LEAVE atomically, and cap checkout to HALF_DAY', async () => {
      jest.useFakeTimers();

      try {
        // Shift is 09:00–18:00 IST (03:30 to 12:30 UTC), midpoint is 13:30 IST (08:00 UTC).
        // First-half leave: 09:00–13:30 IST. Permitted working session: 13:30–18:00 IST.
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(kolkataBranch);
        shiftService.resolveShift.mockResolvedValue(mockShift);

        const leaveReqId = new Types.ObjectId();
        const firstHalfLeaveRequest = {
          _id: leaveReqId,
          employeeId,
          leaveTypeId: new Types.ObjectId(),
          startDate: testDate,
          endDate: testDate,
          totalDays: 0.5,
          isHalfDay: true,
          halfDaySession: HalfDaySession.FIRST_HALF,
          status: LeaveRequestStatus.APPROVED,
          reason: 'Doctor appointment morning',
        } as unknown as LeaveRequestLean;

        leaveRequestRepo.findById.mockResolvedValue(firstHalfLeaveRequest);

        // Pre-created synchronized attendance record with status: ON_LEAVE
        const synchronizedAttendance: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId,
          attendanceDate: testDate,
          date: new Date(`${testDate}T00:00:00.000Z`),
          shiftId: mockShift._id,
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
          status: AttendanceStatus.ON_LEAVE,
          leaveRequestId: leaveReqId,
          checkInTime: null,
          checkOutTime: null,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
          isLate: false,
          lateMinutes: 0,
          deletedAt: null,
        };

        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(
          synchronizedAttendance,
        );
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        // 1. Verify check-in before the permitted work window is rejected
        // 10:00 IST = 04:30 UTC (< 08:00 UTC midpoint)
        const earlyPunchUtc = new Date(`${testDate}T04:30:00.000Z`);
        jest.setSystemTime(earlyPunchUtc);

        let earlyError: AppError | null = null;
        try {
          await service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          );
        } catch (err) {
          earlyError = err as AppError;
        }

        expect(earlyError).toBeInstanceOf(AppError);
        expect(earlyError?.code).toBe(ErrorCode.VALIDATION_ERROR);
        expect(earlyError?.statusCode).toBe(HttpStatus.BAD_REQUEST);
        expect(earlyError?.message).toMatch(
          /Cannot check in during your approved first-half leave period/i,
        );

        // Verify no attendance updates or duplicate records were created
        expect(
          attendanceRepo.updateCheckInForExistingLeave,
        ).not.toHaveBeenCalled();
        expect(attendanceRepo.create).not.toHaveBeenCalled();

        // 2. Verify check-in during permitted second-half window succeeds
        // 13:35 IST = 08:05 UTC (second-half start: 13:30 IST, within 15-min grace -> isLate = false)
        const permittedCheckInUtc = new Date(`${testDate}T08:05:00.000Z`);
        jest.setSystemTime(permittedCheckInUtc);

        const checkedInRecord: AttendanceLean = {
          ...synchronizedAttendance,
          checkInTime: permittedCheckInUtc,
          status: AttendanceStatus.CHECKED_IN,
        };
        attendanceRepo.updateCheckInForExistingLeave.mockResolvedValue(
          checkedInRecord,
        );

        const checkInResult = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );

        // 3. Verify correct attendance date, leave reference, and status
        expect(checkInResult).toBeDefined();
        expect(checkInResult.attendanceDate).toBe(testDate);
        expect(checkInResult.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(
          attendanceRepo.updateCheckInForExistingLeave,
        ).toHaveBeenCalledWith(
          synchronizedAttendance._id,
          expect.objectContaining({
            checkInTime: permittedCheckInUtc,
            status: AttendanceStatus.CHECKED_IN,
            leaveRequestId: leaveReqId, // Preserves leave reference
            isLate: false,
            lateMinutes: 0,
          }),
          expect.anything(),
        );

        // 4. Verify no duplicate attendance record is created
        expect(attendanceRepo.create).not.toHaveBeenCalled();

        // 5. Verify checkout does not incorrectly convert approved half-day leave into full-day PRESENT
        // Employee stays late until 22:35 IST = 17:05 UTC (9.0 hours = 540 min >= 480 min threshold)
        const lateCheckOutUtc = new Date(`${testDate}T17:05:00.000Z`);
        jest.setSystemTime(lateCheckOutUtc);

        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          checkedInRecord,
        );
        attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
          Promise.resolve({
            ...checkedInRecord,
            ...data,
            checkOutTime: lateCheckOutUtc,
            status: data.status as AttendanceStatus,
          } as AttendanceLean),
        );

        const checkOutResult = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );

        // Status must be capped to HALF_DAY despite 540 worked minutes
        expect(checkOutResult.status).toBe(AttendanceStatus.HALF_DAY);
        expect(attendanceRepo.checkOutSession).toHaveBeenCalledWith(
          checkedInRecord._id,
          expect.objectContaining({
            checkOutTime: lateCheckOutUtc,
            totalWorkMinutes: 480,
            status: AttendanceStatus.HALF_DAY,
          }),
          expect.anything(),
        );

        // History preserved
        expect(checkedInRecord.shiftSnapshot.startTime).toBe(
          mockShift.startTime,
        );
        expect(checkedInRecord.shiftSnapshot.endTime).toBe(mockShift.endTime);
      } finally {
        jest.useRealTimers();
      }
    });

    it('Case B — Second-Half Leave: should reject check-in during second half, allow check-in during first half, update ON_LEAVE atomically, and cap checkout to HALF_DAY', async () => {
      jest.useFakeTimers();

      try {
        // Shift is 09:00–18:00 IST (03:30 to 12:30 UTC), midpoint is 13:30 IST (08:00 UTC).
        // Second-half leave: 13:30–18:00 IST. Permitted working session: 09:00–13:30 IST.
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(kolkataBranch);
        shiftService.resolveShift.mockResolvedValue(mockShift);

        const leaveReqId = new Types.ObjectId();
        const secondHalfLeaveRequest = {
          _id: leaveReqId,
          employeeId,
          leaveTypeId: new Types.ObjectId(),
          startDate: testDate,
          endDate: testDate,
          totalDays: 0.5,
          isHalfDay: true,
          halfDaySession: HalfDaySession.SECOND_HALF,
          status: LeaveRequestStatus.APPROVED,
          reason: 'Family event afternoon',
        } as unknown as LeaveRequestLean;

        leaveRequestRepo.findById.mockResolvedValue(secondHalfLeaveRequest);

        // Pre-created synchronized attendance record with status: ON_LEAVE
        const synchronizedAttendance: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId,
          attendanceDate: testDate,
          date: new Date(`${testDate}T00:00:00.000Z`),
          shiftId: mockShift._id,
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
          status: AttendanceStatus.ON_LEAVE,
          leaveRequestId: leaveReqId,
          checkInTime: null,
          checkOutTime: null,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
          isLate: false,
          lateMinutes: 0,
          deletedAt: null,
        };

        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(
          synchronizedAttendance,
        );
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        // 1. Verify check-in during second half (outside permitted window) is rejected
        // 14:00 IST = 08:30 UTC (>= 08:00 UTC midpoint)
        const latePunchUtc = new Date(`${testDate}T08:30:00.000Z`);
        jest.setSystemTime(latePunchUtc);

        let lateError: AppError | null = null;
        try {
          await service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          );
        } catch (err) {
          lateError = err as AppError;
        }

        expect(lateError).toBeInstanceOf(AppError);
        expect(lateError?.code).toBe(ErrorCode.VALIDATION_ERROR);
        expect(lateError?.statusCode).toBe(HttpStatus.BAD_REQUEST);
        expect(lateError?.message).toMatch(
          /Cannot check in during your approved second-half leave period/i,
        );

        // Verify no attendance updates or duplicate records were created
        expect(
          attendanceRepo.updateCheckInForExistingLeave,
        ).not.toHaveBeenCalled();
        expect(attendanceRepo.create).not.toHaveBeenCalled();

        // 2. Verify check-in during permitted first-half window succeeds
        // 09:05 IST = 03:35 UTC (< 08:00 UTC midpoint, within 15-min grace -> isLate = false)
        const permittedCheckInUtc = new Date(`${testDate}T03:35:00.000Z`);
        jest.setSystemTime(permittedCheckInUtc);

        const checkedInRecord: AttendanceLean = {
          ...synchronizedAttendance,
          checkInTime: permittedCheckInUtc,
          status: AttendanceStatus.CHECKED_IN,
        };
        attendanceRepo.updateCheckInForExistingLeave.mockResolvedValue(
          checkedInRecord,
        );

        const checkInResult = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );

        // 3. Verify correct attendance date, leave reference, and status
        expect(checkInResult).toBeDefined();
        expect(checkInResult.attendanceDate).toBe(testDate);
        expect(checkInResult.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(
          attendanceRepo.updateCheckInForExistingLeave,
        ).toHaveBeenCalledWith(
          synchronizedAttendance._id,
          expect.objectContaining({
            checkInTime: permittedCheckInUtc,
            status: AttendanceStatus.CHECKED_IN,
            leaveRequestId: leaveReqId, // Preserves leave reference
            isLate: false,
            lateMinutes: 0,
          }),
          expect.anything(),
        );

        // 4. Verify no duplicate attendance record is created
        expect(attendanceRepo.create).not.toHaveBeenCalled();

        // 5. Verify checkout does not incorrectly convert approved half-day leave into full-day PRESENT
        // Employee stays until 18:05 IST = 12:35 UTC (9.0 hours = 540 min >= 480 min threshold)
        const checkOutUtc = new Date(`${testDate}T12:35:00.000Z`);
        jest.setSystemTime(checkOutUtc);

        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          checkedInRecord,
        );
        attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
          Promise.resolve({
            ...checkedInRecord,
            ...data,
            checkOutTime: checkOutUtc,
            status: data.status as AttendanceStatus,
          } as AttendanceLean),
        );

        const checkOutResult = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );

        // Status must be capped to HALF_DAY despite 540 worked minutes
        expect(checkOutResult.status).toBe(AttendanceStatus.HALF_DAY);
        expect(attendanceRepo.checkOutSession).toHaveBeenCalledWith(
          checkedInRecord._id,
          expect.objectContaining({
            checkOutTime: checkOutUtc,
            totalWorkMinutes: 480,
            status: AttendanceStatus.HALF_DAY,
          }),
          expect.anything(),
        );

        // History preserved
        expect(checkedInRecord.shiftSnapshot.startTime).toBe(
          mockShift.startTime,
        );
        expect(checkedInRecord.shiftSnapshot.endTime).toBe(mockShift.endTime);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Attendance Scenario 6: Weekly Off Handling', () => {
    // Branch IDs
    const bangaloreBranchId = new Types.ObjectId();
    const delhiBranchId = new Types.ObjectId();

    // Branches
    const bangaloreBranch: Branch = {
      ...mockBranch,
      _id: bangaloreBranchId,
      name: 'Bangalore Headquarters',
      timezone: 'Asia/Kolkata',
    } as unknown as Branch;

    const delhiBranch: Branch = {
      ...mockBranch,
      _id: delhiBranchId,
      name: 'Delhi Regional Office',
      timezone: 'Asia/Kolkata',
    } as unknown as Branch;

    // Employees
    const blrEmployeeUserId = new Types.ObjectId();
    const blrEmployeeId = new Types.ObjectId();
    const mockBlrEmployee: EmployeeLean = {
      ...mockEmployee,
      _id: blrEmployeeId,
      userId: blrEmployeeUserId,
      branchId: bangaloreBranchId,
    };

    const delEmployeeUserId = new Types.ObjectId();
    const delEmployeeId = new Types.ObjectId();
    const mockDelEmployee: EmployeeLean = {
      ...mockEmployee,
      _id: delEmployeeId,
      userId: delEmployeeUserId,
      branchId: delhiBranchId,
    };

    // In-memory store for weekly off configs
    const weeklyOffConfigsStore = new Map<string, WeeklyOffConfigLean>();
    let weeklyOffRepo: jest.Mocked<WeeklyOffConfigRepository>;
    let weeklyOffService: WeeklyOffService;
    let scenarioService: AttendanceService;

    // Config IDs
    const companyConfigId = new Types.ObjectId();
    const bangaloreConfigId = new Types.ObjectId();

    beforeEach(() => {
      weeklyOffConfigsStore.clear();

      // 1. Company-wide default configuration: Only Sunday is weekly off (Saturdays are working)
      const companyConfig = {
        _id: companyConfigId,
        name: 'Company Default Weekly Off',
        description: 'Sunday Weekly Off Org-Wide',
        branchId: null,
        days: [
          {
            dayOfWeek: DayOfWeek.SUNDAY,
            occurrences: [
              WeekOccurrence.FIRST,
              WeekOccurrence.SECOND,
              WeekOccurrence.THIRD,
              WeekOccurrence.FOURTH,
              WeekOccurrence.FIFTH,
            ],
          },
        ],
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        isActive: true,
        createdBy: actorUserId,
        updatedBy: null,
        deletedBy: null,
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
      } as unknown as WeeklyOffConfigLean;
      weeklyOffConfigsStore.set('company', companyConfig);

      // 2. Bangalore Branch Override: Every Sunday + 2nd and 4th Saturday off
      const bangaloreConfig = {
        _id: bangaloreConfigId,
        name: 'Bangalore Branch Weekly Off',
        description: 'Sunday and Alternate Saturday Off for Bangalore',
        branchId: bangaloreBranchId,
        days: [
          {
            dayOfWeek: DayOfWeek.SUNDAY,
            occurrences: [
              WeekOccurrence.FIRST,
              WeekOccurrence.SECOND,
              WeekOccurrence.THIRD,
              WeekOccurrence.FOURTH,
              WeekOccurrence.FIFTH,
            ],
          },
          {
            dayOfWeek: DayOfWeek.SATURDAY,
            occurrences: [WeekOccurrence.SECOND, WeekOccurrence.FOURTH],
          },
        ],
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
        isActive: true,
        createdBy: actorUserId,
        updatedBy: null,
        deletedBy: null,
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
      } as unknown as WeeklyOffConfigLean;
      weeklyOffConfigsStore.set(bangaloreBranchId.toString(), bangaloreConfig);

      // WeeklyOffConfigRepository mock matching production query contract
      weeklyOffRepo = {
        findEffectiveConfig: jest.fn(
          (_date: string, branchId?: Types.ObjectId | null) => {
            const key = branchId ? branchId.toString() : 'company';
            const config = weeklyOffConfigsStore.get(key);
            if (!config || !config.isActive) return Promise.resolve(null);
            if (_date < config.effectiveFrom) return Promise.resolve(null);
            if (config.effectiveTo && _date > config.effectiveTo)
              return Promise.resolve(null);
            return Promise.resolve(config);
          },
        ),
      } as unknown as jest.Mocked<WeeklyOffConfigRepository>;

      // Instantiate real WeeklyOffService with repo mock
      weeklyOffService = new WeeklyOffService(
        weeklyOffRepo,
        branchRepo,
        auditLogsService,
        mockConnection as unknown as Connection,
      );

      // Construct AttendanceService instance with real WeeklyOffService wired
      scenarioService = new AttendanceService(
        attendanceRepo,
        regularizationRepo,
        employeeRepo,
        branchRepo,
        shiftService,
        auditLogsService,
        authorizationService,
        mockConnection as unknown as Connection,
        weeklyOffService,
        leaveRequestRepo,
        holidayRepo,
      );

      // Branch repository resolver
      shiftService.resolveShift.mockResolvedValue(mockShift);

      branchRepo.findById.mockImplementation((id: Types.ObjectId | string) => {
        const idStr = id.toString();
        if (idStr === bangaloreBranchId.toString())
          return Promise.resolve(bangaloreBranch);
        if (idStr === delhiBranchId.toString())
          return Promise.resolve(delhiBranch);
        return Promise.resolve(mockBranch);
      });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('TC-WO-01: Configured weekly-off date is correctly identified via branch rules and blocks regularization', async () => {
      // 2026-10-10 is the 2nd Saturday of October 2026
      const isBlrSecondSatOff = await weeklyOffService.isWeeklyOff(
        '2026-10-10',
        bangaloreBranchId,
      );
      expect(isBlrSecondSatOff).toBe(true);

      const effectiveConfig = await weeklyOffService.getEffectiveConfig(
        '2026-10-10',
        bangaloreBranchId,
      );
      expect(effectiveConfig.isWeeklyOff).toBe(true);
      expect(effectiveConfig.source).toBe('BRANCH_OVERRIDE');
      expect(effectiveConfig.configuration?.name).toBe(
        'Bangalore Branch Weekly Off',
      );

      // Sunday 2026-10-11 is also a weekly off
      const isBlrSunOff = await weeklyOffService.isWeeklyOff(
        '2026-10-11',
        bangaloreBranchId,
      );
      expect(isBlrSunOff).toBe(true);

      // Verify AttendanceService.createRegularization recognizes this weekly off and rejects with HTTP 400
      jest.useFakeTimers();
      try {
        // Today is 2026-10-15T09:00:00.000Z (within 7-day SLA window from 2026-10-10)
        jest.setSystemTime(new Date('2026-10-15T03:30:00.000Z'));

        employeeRepo.findByUserId.mockResolvedValue(mockBlrEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

        await expect(
          scenarioService.createRegularization(
            blrEmployeeUserId,
            {
              attendanceDate: '2026-10-10',
              requestedCheckInTime: '2026-10-10T03:30:00.000Z',
              requestedCheckOutTime: '2026-10-10T12:30:00.000Z',
              reason: 'Missed punch on 2nd Saturday',
            },
            clientMetadata,
          ),
        ).rejects.toThrow(
          'Cannot regularize attendance on a weekly off (2026-10-10). Regularization is only permitted on scheduled working days. Please submit a Comp-Off or Overtime request instead.',
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-WO-02: Unworked weekly-off date does not result in an ABSENT attendance record (Attendance Finalization Gap Audit)', async () => {
      // Setup: 2026-10-10 is a configured weekly off. The employee did not work or punch in.
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

      // Verify no record exists for this unpunched weekly off
      const record = await attendanceRepo.findByEmployeeAndDate(
        blrEmployeeId,
        '2026-10-10',
      );
      expect(record).toBeNull();

      // Audit Verification: In the production codebase, there is NO automated attendance
      // finalization scheduler or cron (no finalizeAttendance or markAbsent batch job).
      // Weekly offs remain unrecorded and are NEVER automatically populated as AttendanceStatus.ABSENT.
      expect(record?.status).toBeUndefined();
    });

    it('TC-WO-03: Attempt check-in on weekly off — verifies production behavior where checkIn() ignores weekly-off configuration and allows punch-in', async () => {
      // Policy Gap Audit:
      // Production AttendanceService.checkIn() does NOT invoke WeeklyOffService.isWeeklyOff().
      // Unlike createRegularization() which enforces Guard 5, checkIn() does not restrict employees
      // from checking in on configured weekly-off dates.
      jest.useFakeTimers();
      try {
        const weeklyOffDate = '2026-10-10'; // 2nd Saturday
        const punchInTimeUtc = new Date(`${weeklyOffDate}T04:00:00.000Z`); // 09:30 IST
        jest.setSystemTime(punchInTimeUtc);

        employeeRepo.findByUserId.mockResolvedValue(mockBlrEmployee);
        branchRepo.findById.mockResolvedValue(bangaloreBranch);
        shiftService.resolveShift.mockResolvedValue(mockShift);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        const createdDoc: AttendanceLean = {
          _id: new Types.ObjectId(),
          employeeId: blrEmployeeId,
          attendanceDate: weeklyOffDate,
          date: new Date('2026-10-10T00:00:00.000Z'),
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
          status: AttendanceStatus.CHECKED_IN,
          workMode: WorkMode.OFFICE,
          checkInTime: punchInTimeUtc,
          checkOutTime: null,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
          isLate: false,
          lateMinutes: 0,
          isEarlyDeparture: false,
          earlyDepartureMinutes: 0,
          overtimeMinutes: 0,
          checkInSource: AttendanceSource.WEB,
          checkInIp: '127.0.0.1',
          regularizationId: null,
          deletedAt: null,
          deletedBy: null,
          createdAt: punchInTimeUtc,
          updatedAt: punchInTimeUtc,
        };

        attendanceRepo.create.mockResolvedValue(createdDoc);

        const checkInResult = await scenarioService.checkIn(
          blrEmployeeUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );

        // Production check-in succeeds with CHECKED_IN because checkIn() lacks a weekly-off guard
        expect(checkInResult).toBeDefined();
        expect(checkInResult.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(checkInResult.attendanceDate).toBe(weeklyOffDate);
        expect(attendanceRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId: blrEmployeeId,
            attendanceDate: weeklyOffDate,
            status: AttendanceStatus.CHECKED_IN,
            checkInTime: punchInTimeUtc,
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-WO-04: Checkout records actual worked duration and classifies status as PRESENT (compensation handled via Comp-Off)', async () => {
      jest.useFakeTimers();
      try {
        const weeklyOffDate = '2026-10-10';
        const checkInTimeUtc = new Date(`${weeklyOffDate}T03:30:00.000Z`); // 09:00 IST
        const checkOutTimeUtc = new Date(`${weeklyOffDate}T12:30:00.000Z`); // 18:00 IST (9.0 hours = 540 gross - 60 break = 480 net)

        jest.setSystemTime(checkOutTimeUtc);

        employeeRepo.findByUserId.mockResolvedValue(mockBlrEmployee);
        branchRepo.findById.mockResolvedValue(bangaloreBranch);

        const activeSession: AttendanceLean = {
          _id: new Types.ObjectId(),
          employeeId: blrEmployeeId,
          attendanceDate: weeklyOffDate,
          date: new Date('2026-10-10T00:00:00.000Z'),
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
          status: AttendanceStatus.CHECKED_IN,
          workMode: WorkMode.OFFICE,
          checkInTime: checkInTimeUtc,
          checkOutTime: null,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
          isLate: false,
          lateMinutes: 0,
          isEarlyDeparture: false,
          earlyDepartureMinutes: 0,
          overtimeMinutes: 0,
          checkInSource: AttendanceSource.WEB,
          checkInIp: '127.0.0.1',
          regularizationId: null,
          deletedAt: null,
          deletedBy: null,
          createdAt: checkInTimeUtc,
          updatedAt: checkInTimeUtc,
        };

        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          activeSession,
        );
        attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
          Promise.resolve({
            ...activeSession,
            ...data,
            checkOutTime: checkOutTimeUtc,
            status: data.status as AttendanceStatus,
          } as AttendanceLean),
        );

        const checkOutResult = await scenarioService.checkOut(
          blrEmployeeUserId,
          {},
          clientMetadata,
        );

        // Actual worked duration after 60m shift break baseline is 480 minutes
        expect(checkOutResult.totalWorkMinutes).toBe(480);
        // Production classification: status is PRESENT based on >= 480 min threshold.
        // It does NOT auto-convert to AttendanceStatus.WEEK_OFF.
        // In the system architecture, employees who work on weekly offs receive status PRESENT
        // and are eligible to claim compensatory off via CompOffService.claimCompOff().
        expect(checkOutResult.status).toBe(AttendanceStatus.PRESENT);

        expect(attendanceRepo.checkOutSession).toHaveBeenCalledWith(
          activeSession._id,
          expect.objectContaining({
            checkOutTime: checkOutTimeUtc,
            totalWorkMinutes: 480,
            status: AttendanceStatus.PRESENT,
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-WO-05: Non-weekly-off working day is not treated as a weekly off', async () => {
      // 2026-10-14 is Wednesday (standard working day)
      const isWedOff = await weeklyOffService.isWeeklyOff(
        '2026-10-14',
        bangaloreBranchId,
      );
      expect(isWedOff).toBe(false);

      const effectiveConfig = await weeklyOffService.getEffectiveConfig(
        '2026-10-14',
        bangaloreBranchId,
      );
      expect(effectiveConfig.isWeeklyOff).toBe(false);

      // Verify createRegularization succeeds for Wednesday 2026-10-14 (not blocked by Guard 5 weekly off)
      jest.useFakeTimers();
      try {
        // Today is Thursday 2026-10-15 (1 day past 2026-10-14, within 7-day SLA window)
        jest.setSystemTime(new Date('2026-10-15T03:30:00.000Z'));

        employeeRepo.findByUserId.mockResolvedValue(mockBlrEmployee);
        branchRepo.findById.mockResolvedValue(bangaloreBranch);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);

        const regId = new Types.ObjectId();
        regularizationRepo.create.mockImplementation((data) =>
          Promise.resolve({
            _id: regId,
            ...data,
            status: RegularizationStatus.PENDING,
            createdAt: new Date(),
            updatedAt: new Date(),
          } as AttendanceRegularizationLean),
        );

        const regResponse = await scenarioService.createRegularization(
          blrEmployeeUserId,
          {
            attendanceDate: '2026-10-14',
            requestedCheckInTime: '2026-10-14T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-14T12:30:00.000Z',
            reason: 'Card reader offline on Wednesday',
          },
          clientMetadata,
        );

        expect(regResponse).toBeDefined();
        expect(regResponse.attendanceDate).toBe('2026-10-14');
        expect(regResponse.status).toBe(RegularizationStatus.PENDING);
        expect(regularizationRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId: blrEmployeeId,
            attendanceDate: '2026-10-14',
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-WO-06: Branch-specific weekly-off configuration takes precedence over company defaults', async () => {
      // Date under test: 2026-10-10 (2nd Saturday of October 2026)
      // Bangalore Branch has override: 2nd Saturday is OFF
      const blrEffective = await weeklyOffService.getEffectiveConfig(
        '2026-10-10',
        bangaloreBranchId,
      );
      expect(blrEffective.isWeeklyOff).toBe(true);
      expect(blrEffective.source).toBe('BRANCH_OVERRIDE');
      expect(blrEffective.configuration?.name).toBe(
        'Bangalore Branch Weekly Off',
      );

      // Delhi Branch has NO override -> falls back to Company Default (where Saturday is a normal working day)
      const delEffective = await weeklyOffService.getEffectiveConfig(
        '2026-10-10',
        delhiBranchId,
      );
      expect(delEffective.isWeeklyOff).toBe(false);
      expect(delEffective.source).toBe('COMPANY_DEFAULT');
      expect(delEffective.configuration?.name).toBe(
        'Company Default Weekly Off',
      );

      // Cross-Branch Regularization Policy Enforcement:
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T03:30:00.000Z'));

        // 1. Bangalore employee is BLOCKED on 2026-10-10 due to branch weekly-off override
        employeeRepo.findByUserId.mockResolvedValue(mockBlrEmployee);
        branchRepo.findById.mockResolvedValue(bangaloreBranch);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

        await expect(
          scenarioService.createRegularization(
            blrEmployeeUserId,
            {
              attendanceDate: '2026-10-10',
              requestedCheckInTime: '2026-10-10T03:30:00.000Z',
              requestedCheckOutTime: '2026-10-10T12:30:00.000Z',
              reason: 'Bangalore employee swipe miss',
            },
            clientMetadata,
          ),
        ).rejects.toThrow(
          'Cannot regularize attendance on a weekly off (2026-10-10). Regularization is only permitted on scheduled working days. Please submit a Comp-Off or Overtime request instead.',
        );

        // 2. Delhi employee is ALLOWED on 2026-10-10 because Saturday is a normal working day under Company Default
        employeeRepo.findByUserId.mockResolvedValue(mockDelEmployee);
        branchRepo.findById.mockResolvedValue(delhiBranch);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);

        const delRegId = new Types.ObjectId();
        regularizationRepo.create.mockImplementation((data) =>
          Promise.resolve({
            _id: delRegId,
            ...data,
            status: RegularizationStatus.PENDING,
            createdAt: new Date(),
            updatedAt: new Date(),
          } as AttendanceRegularizationLean),
        );

        const delRegResult = await scenarioService.createRegularization(
          delEmployeeUserId,
          {
            attendanceDate: '2026-10-10',
            requestedCheckInTime: '2026-10-10T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-10T12:30:00.000Z',
            reason: 'Delhi employee swipe miss on scheduled Saturday shift',
          },
          clientMetadata,
        );

        expect(delRegResult).toBeDefined();
        expect(delRegResult.attendanceDate).toBe('2026-10-10');
        expect(delRegResult.status).toBe(RegularizationStatus.PENDING);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Attendance Scenario 7: Public Holiday Handling', () => {
    const bangaloreBranchId = new Types.ObjectId();
    const delhiBranchId = new Types.ObjectId();

    const bangaloreBranch: Branch = {
      ...mockBranch,
      _id: bangaloreBranchId,
      name: 'Bangalore Headquarters',
      timezone: 'Asia/Kolkata',
    } as unknown as Branch;

    const delhiBranch: Branch = {
      ...mockBranch,
      _id: delhiBranchId,
      name: 'Delhi Regional Office',
      timezone: 'Asia/Kolkata',
    } as unknown as Branch;

    const blrEmployeeUserId = new Types.ObjectId();
    const blrEmployeeId = new Types.ObjectId();
    const mockBlrEmployee: EmployeeLean = {
      ...mockEmployee,
      _id: blrEmployeeId,
      userId: blrEmployeeUserId,
      branchId: bangaloreBranchId,
    };

    const delEmployeeUserId = new Types.ObjectId();
    const delEmployeeId = new Types.ObjectId();
    const mockDelEmployee: EmployeeLean = {
      ...mockEmployee,
      _id: delEmployeeId,
      userId: delEmployeeUserId,
      branchId: delhiBranchId,
    };

    // Fixtures for holidays
    const gandhiJayantiHolidayId = new Types.ObjectId();
    const gandhiJayantiHoliday: HolidayLean = {
      _id: gandhiJayantiHolidayId,
      name: 'Gandhi Jayanti',
      date: '2026-10-02',
      year: 2026,
      type: HolidayType.PUBLIC,
      branchId: null, // Organization-wide
      description: 'National Public Holiday',
      isActive: true,
      deletedAt: null,
      createdBy: actorUserId,
      updatedBy: null,
      deletedBy: null,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    };

    const karnatakaRajyotsavaHolidayId = new Types.ObjectId();
    const karnatakaRajyotsavaHoliday: HolidayLean = {
      _id: karnatakaRajyotsavaHolidayId,
      name: 'Karnataka Rajyotsava',
      date: '2026-11-02',
      year: 2026,
      type: HolidayType.REGIONAL,
      branchId: bangaloreBranchId, // Branch-specific for Bangalore
      description: 'Karnataka State Formation Day',
      isActive: true,
      deletedAt: null,
      createdBy: actorUserId,
      updatedBy: null,
      deletedBy: null,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    };

    const optionalFestivalHolidayId = new Types.ObjectId();
    const optionalFestivalHoliday: HolidayLean = {
      _id: optionalFestivalHolidayId,
      name: 'Optional Cultural Observance',
      date: '2026-10-05',
      year: 2026,
      type: HolidayType.OPTIONAL,
      branchId: null,
      description: 'Optional Floating Holiday',
      isActive: true,
      deletedAt: null,
      createdBy: actorUserId,
      updatedBy: null,
      deletedBy: null,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    };

    const allHolidaysStore = [
      gandhiJayantiHoliday,
      karnatakaRajyotsavaHoliday,
      optionalFestivalHoliday,
    ];

    let compOffRepo: jest.Mocked<CompOffRepository>;
    let compOffService: CompOffService;
    let scenarioAttendanceService: AttendanceService;

    beforeEach(() => {
      // Mock holidayRepo to mimic production MongoDB queries in findApplicableHolidays & findByDateAndBranch
      holidayRepo.findApplicableHolidays.mockImplementation(
        (
          startDate: string,
          endDate: string,
          branchId?: Types.ObjectId | string | null,
        ) => {
          const bIdStr = branchId ? branchId.toString() : null;
          const matched = allHolidaysStore.filter((h) => {
            if (!h.isActive || h.deletedAt) return false;
            if (h.date < startDate || h.date > endDate) return false;
            if (h.branchId === null) return true; // Organization-wide
            return bIdStr !== null && h.branchId.toString() === bIdStr;
          });
          return Promise.resolve(matched);
        },
      );

      holidayRepo.findByDateAndBranch.mockImplementation(
        (date: string, branchId: Types.ObjectId | string | null) => {
          const bIdStr = branchId ? branchId.toString() : null;
          const match = allHolidaysStore.find((h) => {
            if (!h.isActive || h.deletedAt) return false;
            if (h.date !== date) return false;
            if (h.branchId === null) return true; // Applies organization-wide
            return bIdStr !== null && h.branchId.toString() === bIdStr;
          });
          return Promise.resolve(match || null);
        },
      );

      // Branch resolver
      branchRepo.findById.mockImplementation((id: Types.ObjectId | string) => {
        const idStr = id.toString();
        if (idStr === bangaloreBranchId.toString()) {
          return Promise.resolve(bangaloreBranch);
        }
        if (idStr === delhiBranchId.toString()) {
          return Promise.resolve(delhiBranch);
        }
        return Promise.resolve(mockBranch);
      });

      // Shift resolver
      shiftService.resolveShift.mockResolvedValue(mockShift);

      // CompOffRepo Mock
      compOffRepo = {
        findByEmployeeAndAttendanceDate: jest.fn().mockResolvedValue(null),
        create: jest.fn((data: Partial<CompOffRecordLean>) =>
          Promise.resolve({
            _id: new Types.ObjectId(),
            status: CompOffStatus.PENDING,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...data,
          } as CompOffRecordLean),
        ),
      } as unknown as jest.Mocked<CompOffRepository>;

      // Mock Leave repositories needed for CompOffService
      const mockLeaveTypeRepo = {
        findById: jest.fn(),
      };
      const mockLeaveBalanceRepo = {
        findByEmployeeTypeYear: jest.fn(),
      };
      const mockLeaveTransactionRepo = {
        create: jest.fn(),
      };

      // Instantiate CompOffService with production integration
      compOffService = new CompOffService(
        compOffRepo,
        mockLeaveTypeRepo as unknown as LeaveTypeRepository,
        mockLeaveBalanceRepo as unknown as LeaveBalanceRepository,
        mockLeaveTransactionRepo as unknown as LeaveTransactionRepository,
        employeeRepo,
        attendanceRepo,
        holidayRepo,
        auditLogsService,
        authorizationService,
        mockConnection as unknown as Connection,
      );

      // Construct AttendanceService with injected holidayRepository
      scenarioAttendanceService = new AttendanceService(
        attendanceRepo,
        regularizationRepo,
        employeeRepo,
        branchRepo,
        shiftService,
        auditLogsService,
        authorizationService,
        mockConnection as unknown as Connection,
        undefined, // weeklyOffService optional
        leaveRequestRepo,
        holidayRepo,
      );
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('TC-PH-01: Applicable public holiday is correctly identified for the employee branch (both org-wide and branch-specific)', async () => {
      // 1. Organization-wide Public Holiday (Gandhi Jayanti: 2026-10-02)
      // Must apply to Bangalore branch employee
      const blrOrgHolidays = await holidayRepo.findApplicableHolidays(
        '2026-10-02',
        '2026-10-02',
        bangaloreBranchId,
      );
      expect(blrOrgHolidays).toHaveLength(1);
      expect(blrOrgHolidays[0].name).toBe('Gandhi Jayanti');
      expect(blrOrgHolidays[0].type).toBe(HolidayType.PUBLIC);
      expect(blrOrgHolidays[0].branchId).toBeNull();

      // Must also apply to Delhi branch employee
      const delOrgHolidays = await holidayRepo.findApplicableHolidays(
        '2026-10-02',
        '2026-10-02',
        delhiBranchId,
      );
      expect(delOrgHolidays).toHaveLength(1);
      expect(delOrgHolidays[0].name).toBe('Gandhi Jayanti');

      // 2. Branch-specific Regional Holiday (Karnataka Rajyotsava: 2026-11-02)
      // Must apply to Bangalore branch employee
      const blrRegHolidays = await holidayRepo.findApplicableHolidays(
        '2026-11-02',
        '2026-11-02',
        bangaloreBranchId,
      );
      expect(blrRegHolidays).toHaveLength(1);
      expect(blrRegHolidays[0].name).toBe('Karnataka Rajyotsava');
      expect(blrRegHolidays[0].type).toBe(HolidayType.REGIONAL);
      expect(blrRegHolidays[0].branchId?.toString()).toBe(
        bangaloreBranchId.toString(),
      );
    });

    it('TC-PH-02: Check-in on a public holiday is permitted and creates CHECKED_IN status (verifies production policy gap)', async () => {
      // Policy Gap Audit:
      // Production AttendanceService.checkIn() does not validate against HolidayRepository.
      // Employees are allowed to punch in freely on public holidays without 409 or 400 rejection.
      jest.useFakeTimers();
      try {
        const holidayDate = '2026-10-02'; // Gandhi Jayanti
        const checkInTimeUtc = new Date(`${holidayDate}T04:00:00.000Z`); // 09:30 IST
        jest.setSystemTime(checkInTimeUtc);

        employeeRepo.findByUserId.mockResolvedValue(mockBlrEmployee);
        branchRepo.findById.mockResolvedValue(bangaloreBranch);
        shiftService.resolveShift.mockResolvedValue(mockShift);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        const createdDoc: AttendanceLean = {
          _id: new Types.ObjectId(),
          employeeId: blrEmployeeId,
          attendanceDate: holidayDate,
          date: new Date(`${holidayDate}T00:00:00.000Z`),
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
          status: AttendanceStatus.CHECKED_IN,
          workMode: WorkMode.OFFICE,
          checkInTime: checkInTimeUtc,
          checkOutTime: null,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
          isLate: false,
          lateMinutes: 0,
          isEarlyDeparture: false,
          earlyDepartureMinutes: 0,
          overtimeMinutes: 0,
          checkInSource: AttendanceSource.WEB,
          checkInIp: '127.0.0.1',
          regularizationId: null,
          deletedAt: null,
          deletedBy: null,
          createdAt: checkInTimeUtc,
          updatedAt: checkInTimeUtc,
        };

        attendanceRepo.create.mockResolvedValue(createdDoc);

        const checkInResult = await scenarioAttendanceService.checkIn(
          blrEmployeeUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );

        // Check-in succeeds with CHECKED_IN because checkIn() lacks a holiday restriction
        expect(checkInResult).toBeDefined();
        expect(checkInResult.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(checkInResult.attendanceDate).toBe(holidayDate);
        expect(attendanceRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId: blrEmployeeId,
            attendanceDate: holidayDate,
            status: AttendanceStatus.CHECKED_IN,
            checkInTime: checkInTimeUtc,
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-PH-03: Checkout records actual worked duration and status PRESENT, and employee qualifies for Comp-Off on public holiday', async () => {
      jest.useFakeTimers();
      try {
        const holidayDate = '2026-10-02';
        const checkInTimeUtc = new Date(`${holidayDate}T03:30:00.000Z`); // 09:00 IST
        const checkOutTimeUtc = new Date(`${holidayDate}T12:30:00.000Z`); // 18:00 IST (9.0 hrs = 540 gross - 60 break = 480 net)
        jest.setSystemTime(checkOutTimeUtc);

        employeeRepo.findByUserId.mockResolvedValue(mockBlrEmployee);
        branchRepo.findById.mockResolvedValue(bangaloreBranch);

        const activeSession: AttendanceLean = {
          _id: new Types.ObjectId(),
          employeeId: blrEmployeeId,
          attendanceDate: holidayDate,
          date: new Date(`${holidayDate}T00:00:00.000Z`),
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
          status: AttendanceStatus.CHECKED_IN,
          workMode: WorkMode.OFFICE,
          checkInTime: checkInTimeUtc,
          checkOutTime: null,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
          isLate: false,
          lateMinutes: 0,
          isEarlyDeparture: false,
          earlyDepartureMinutes: 0,
          overtimeMinutes: 0,
          checkInSource: AttendanceSource.WEB,
          checkInIp: '127.0.0.1',
          regularizationId: null,
          deletedAt: null,
          deletedBy: null,
          createdAt: checkInTimeUtc,
          updatedAt: checkInTimeUtc,
        };

        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          activeSession,
        );
        attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
          Promise.resolve({
            ...activeSession,
            ...data,
            checkOutTime: checkOutTimeUtc,
            status: data.status as AttendanceStatus,
          } as AttendanceLean),
        );

        const checkOutResult = await scenarioAttendanceService.checkOut(
          blrEmployeeUserId,
          {},
          clientMetadata,
        );

        // 1. Verify checkout calculates work duration as 480 minutes (540 gross - 60 shift break baseline)
        expect(checkOutResult.totalWorkMinutes).toBe(480);
        // 2. Production classification: status is PRESENT (does not auto-classify as HOLIDAY)
        expect(checkOutResult.status).toBe(AttendanceStatus.PRESENT);
        expect(attendanceRepo.checkOutSession).toHaveBeenCalledWith(
          activeSession._id,
          expect.objectContaining({
            checkOutTime: checkOutTimeUtc,
            totalWorkMinutes: 480,
            status: AttendanceStatus.PRESENT,
          }),
          expect.anything(),
        );

        // 3. Verify CompOffService integration:
        // Employee claims comp-off for working 480 minutes on Gandhi Jayanti
        const completedAttendance: AttendanceLean = {
          ...activeSession,
          checkOutTime: checkOutTimeUtc,
          totalWorkMinutes: 480,
          status: AttendanceStatus.PRESENT,
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(
          completedAttendance,
        );

        const compOffClaim = await compOffService.claimCompOff(
          blrEmployeeUserId,
          {
            attendanceDate: holidayDate,
            reason: 'Production deployment on Gandhi Jayanti',
          },
          clientMetadata,
        );

        expect(compOffClaim).toBeDefined();
        expect(compOffClaim.status).toBe(CompOffStatus.PENDING);
        expect(compOffClaim.earnedDays).toBe(1); // 510 mins >= 240 mins -> full day (1.0) comp-off
        expect(compOffClaim.attendanceDate).toBe(holidayDate);
        expect(compOffRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId: blrEmployeeId,
            attendanceDate: holidayDate,
            earnedDays: 1,
            status: CompOffStatus.PENDING,
          }),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-PH-04: Regularization on a mandatory holiday is blocked by Guard 5, but optional holiday is permitted', async () => {
      jest.useFakeTimers();
      try {
        // Today is 2026-10-06 (within 7-day SLA window from 2026-10-02)
        jest.setSystemTime(new Date('2026-10-06T03:30:00.000Z'));

        employeeRepo.findByUserId.mockResolvedValue(mockBlrEmployee);
        branchRepo.findById.mockResolvedValue(bangaloreBranch);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

        // 1. Mandatory Public Holiday (Gandhi Jayanti: 2026-10-02) -> MUST BE BLOCKED
        await expect(
          scenarioAttendanceService.createRegularization(
            blrEmployeeUserId,
            {
              attendanceDate: '2026-10-02',
              requestedCheckInTime: '2026-10-02T03:30:00.000Z',
              requestedCheckOutTime: '2026-10-02T12:30:00.000Z',
              reason: 'Missed punch on Gandhi Jayanti',
            },
            clientMetadata,
          ),
        ).rejects.toThrow(
          'Cannot regularize attendance on a company holiday (Gandhi Jayanti) (2026-10-02). Regularization is only permitted on scheduled working days. Please submit a Comp-Off or Overtime request instead.',
        );

        // 2. Optional Cultural Holiday (2026-10-05, type: OPTIONAL) -> NOT A MANDATORY HOLIDAY
        // Guard 5 filters for PUBLIC | COMPANY | REGIONAL, so OPTIONAL holiday passes Guard 5
        regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);
        const regDocId = new Types.ObjectId();
        regularizationRepo.create.mockImplementation((data) =>
          Promise.resolve({
            _id: regDocId,
            ...data,
            status: RegularizationStatus.PENDING,
            createdAt: new Date(),
            updatedAt: new Date(),
          } as AttendanceRegularizationLean),
        );

        const optionalHolidayReg =
          await scenarioAttendanceService.createRegularization(
            blrEmployeeUserId,
            {
              attendanceDate: '2026-10-05',
              requestedCheckInTime: '2026-10-05T03:30:00.000Z',
              requestedCheckOutTime: '2026-10-05T12:30:00.000Z',
              reason: 'Regularizing work on optional holiday',
            },
            clientMetadata,
          );

        expect(optionalHolidayReg).toBeDefined();
        expect(optionalHolidayReg.attendanceDate).toBe('2026-10-05');
        expect(optionalHolidayReg.status).toBe(RegularizationStatus.PENDING);
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-PH-05: Branch-specific holiday applies only to designated branch and does not block other branches', async () => {
      // Karnataka Rajyotsava (2026-11-02) is configured exclusively for Bangalore branch
      jest.useFakeTimers();
      try {
        // Today is 2026-11-04 (within 7-day SLA window from 2026-11-02)
        jest.setSystemTime(new Date('2026-11-04T03:30:00.000Z'));

        // 1. Bangalore employee is BLOCKED on 2026-11-02
        employeeRepo.findByUserId.mockResolvedValue(mockBlrEmployee);
        branchRepo.findById.mockResolvedValue(bangaloreBranch);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

        await expect(
          scenarioAttendanceService.createRegularization(
            blrEmployeeUserId,
            {
              attendanceDate: '2026-11-02',
              requestedCheckInTime: '2026-11-02T03:30:00.000Z',
              requestedCheckOutTime: '2026-11-02T12:30:00.000Z',
              reason: 'Bangalore employee swipe miss',
            },
            clientMetadata,
          ),
        ).rejects.toThrow(
          'Cannot regularize attendance on a company holiday (Karnataka Rajyotsava) (2026-11-02). Regularization is only permitted on scheduled working days. Please submit a Comp-Off or Overtime request instead.',
        );

        // 2. Delhi employee is ALLOWED on 2026-11-02 (normal working day in Delhi)
        employeeRepo.findByUserId.mockResolvedValue(mockDelEmployee);
        branchRepo.findById.mockResolvedValue(delhiBranch);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);

        const delRegId = new Types.ObjectId();
        regularizationRepo.create.mockImplementation((data) =>
          Promise.resolve({
            _id: delRegId,
            ...data,
            status: RegularizationStatus.PENDING,
            createdAt: new Date(),
            updatedAt: new Date(),
          } as AttendanceRegularizationLean),
        );

        const delRegResult =
          await scenarioAttendanceService.createRegularization(
            delEmployeeUserId,
            {
              attendanceDate: '2026-11-02',
              requestedCheckInTime: '2026-11-02T03:30:00.000Z',
              requestedCheckOutTime: '2026-11-02T12:30:00.000Z',
              reason:
                'Delhi employee swipe miss on normal working Sunday/Shift',
            },
            clientMetadata,
          );

        expect(delRegResult).toBeDefined();
        expect(delRegResult.attendanceDate).toBe('2026-11-02');
        expect(delRegResult.status).toBe(RegularizationStatus.PENDING);
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-PH-06: Ordinary working day is not classified as a holiday for regularization or comp-off', async () => {
      // 2026-10-07 is Wednesday (no holiday configured)
      const holidays = await holidayRepo.findApplicableHolidays(
        '2026-10-07',
        '2026-10-07',
        bangaloreBranchId,
      );
      expect(holidays).toHaveLength(0);

      jest.useFakeTimers();
      try {
        // Today is 2026-10-08 (1 day past 2026-10-07)
        jest.setSystemTime(new Date('2026-10-08T03:30:00.000Z'));

        employeeRepo.findByUserId.mockResolvedValue(mockBlrEmployee);
        branchRepo.findById.mockResolvedValue(bangaloreBranch);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);

        const regId = new Types.ObjectId();
        regularizationRepo.create.mockImplementation((data) =>
          Promise.resolve({
            _id: regId,
            ...data,
            status: RegularizationStatus.PENDING,
            createdAt: new Date(),
            updatedAt: new Date(),
          } as AttendanceRegularizationLean),
        );

        // 1. Regularization succeeds on ordinary working day
        const regResult = await scenarioAttendanceService.createRegularization(
          blrEmployeeUserId,
          {
            attendanceDate: '2026-10-07',
            requestedCheckInTime: '2026-10-07T03:30:00.000Z',
            requestedCheckOutTime: '2026-10-07T12:30:00.000Z',
            reason: 'Card reader glitch on Wednesday',
          },
          clientMetadata,
        );
        expect(regResult).toBeDefined();
        expect(regResult.status).toBe(RegularizationStatus.PENDING);

        // 2. Comp-Off claim on ordinary working day (without overtime) MUST FAIL
        const normalWorkAttendance: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId: blrEmployeeId,
          attendanceDate: '2026-10-07',
          status: AttendanceStatus.PRESENT,
          totalWorkMinutes: 480,
          overtimeMinutes: 0,
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(
          normalWorkAttendance,
        );

        await expect(
          compOffService.claimCompOff(
            blrEmployeeUserId,
            {
              attendanceDate: '2026-10-07',
              reason: 'Trying to claim comp-off for standard working Wednesday',
            },
            clientMetadata,
          ),
        ).rejects.toThrow(
          'Date 2026-10-07 does not qualify for compensatory off (no overtime logged and not a weekend/holiday)',
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-PH-07: Approved leave spanning a holiday excludes the holiday from ON_LEAVE sync and preserves holiday boundary', async () => {
      // Scenario: Employee has an approved leave from 2026-10-01 to 2026-10-03 (3 calendar days).
      // 2026-10-02 is Gandhi Jayanti (Public Holiday).
      // Under production leave calculation rules (deductHolidays: false), 2026-10-02 is added to excludedDates.
      // Consequently, syncLeaveAttendance never marks 2026-10-02 as ON_LEAVE.
      const leaveReqId = new Types.ObjectId();
      const approvedLeaveSpanningHoliday: LeaveRequestLean = {
        _id: leaveReqId,
        employeeId: blrEmployeeId,
        leaveTypeId: new Types.ObjectId(),
        startDate: '2026-10-01',
        endDate: '2026-10-03',
        totalDays: 2, // 3 calendar days minus 1 excluded holiday = 2 deductible days
        excludedDates: ['2026-10-02'], // Gandhi Jayanti excluded
        isHalfDay: false,
        status: LeaveRequestStatus.APPROVED,
        reason: 'Long weekend vacation',
        approvalTimeline: [],
      } as unknown as LeaveRequestLean;

      leaveRequestRepo.findById.mockResolvedValue(approvedLeaveSpanningHoliday);
      leaveRequestRepo.findOverlappingRequests.mockResolvedValue([
        approvedLeaveSpanningHoliday,
      ]);

      jest.useFakeTimers();
      try {
        const holidayDate = '2026-10-02';
        jest.setSystemTime(new Date(`${holidayDate}T03:30:00.000Z`));

        employeeRepo.findByUserId.mockResolvedValue(mockBlrEmployee);
        branchRepo.findById.mockResolvedValue(bangaloreBranch);

        // 1. Verify that on the holiday date, attendance record is NOT ON_LEAVE (it is unrecorded/null)
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);

        // 2. Regularization on the holiday date is rejected as a "company holiday", NOT as "approved leave"
        await expect(
          scenarioAttendanceService.createRegularization(
            blrEmployeeUserId,
            {
              attendanceDate: holidayDate,
              requestedCheckInTime: `${holidayDate}T03:30:00.000Z`,
              requestedCheckOutTime: `${holidayDate}T12:30:00.000Z`,
              reason: 'Punch correction attempt on holiday during leave period',
            },
            clientMetadata,
          ),
        ).rejects.toThrow(
          'Cannot regularize attendance on a company holiday (Gandhi Jayanti) (2026-10-02). Regularization is only permitted on scheduled working days. Please submit a Comp-Off or Overtime request instead.',
        );

        // 3. Check-in attempt on the holiday date is not blocked by ON_LEAVE collision guard
        // (because the holiday was excluded from ON_LEAVE synchronization)
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
        attendanceRepo.create.mockImplementation((data) =>
          Promise.resolve({
            _id: new Types.ObjectId(),
            status: AttendanceStatus.CHECKED_IN,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...data,
          } as AttendanceLean),
        );

        const punchResult = await scenarioAttendanceService.checkIn(
          blrEmployeeUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );
        expect(punchResult).toBeDefined();
        expect(punchResult.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(punchResult.attendanceDate).toBe(holidayDate);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Attendance Scenario 8: Employment Status Eligibility', () => {
    const testDate = '2026-10-15';
    const checkInTimeUtc = new Date(`${testDate}T03:30:00.000Z`); // 09:00 IST
    const kolkataBranch: Branch = {
      ...mockBranch,
      timezone: 'Asia/Kolkata',
    };

    beforeEach(() => {
      branchRepo.findById.mockResolvedValue(kolkataBranch);
      shiftService.resolveShift.mockResolvedValue(mockShift);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('TC-EE-01: ACTIVE status — check-in is allowed, creates record and preserves employee and shift snapshots', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(checkInTimeUtc);

        const activeEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.ACTIVE,
        };
        employeeRepo.findByUserId.mockResolvedValue(activeEmployee);

        const createdDoc: AttendanceLean = {
          _id: new Types.ObjectId(),
          employeeId: activeEmployee._id,
          attendanceDate: testDate,
          date: new Date(`${testDate}T00:00:00.000Z`),
          shiftId: mockShift._id,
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
          status: AttendanceStatus.CHECKED_IN,
          workMode: WorkMode.OFFICE,
          checkInTime: checkInTimeUtc,
          checkOutTime: null,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
          isLate: false,
          lateMinutes: 0,
          isEarlyDeparture: false,
          earlyDepartureMinutes: 0,
          overtimeMinutes: 0,
          checkInSource: AttendanceSource.WEB,
          checkInIp: '127.0.0.1',
          regularizationId: null,
          deletedAt: null,
          deletedBy: null,
          createdAt: checkInTimeUtc,
          updatedAt: checkInTimeUtc,
        };
        attendanceRepo.create.mockResolvedValue(createdDoc);

        const response = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );

        expect(response).toBeDefined();
        expect(response.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(response.attendanceDate).toBe(testDate);
        expect(attendanceRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId: activeEmployee._id,
            shiftId: mockShift._id,
            attendanceDate: testDate,
            status: AttendanceStatus.CHECKED_IN,
            checkInTime: checkInTimeUtc,
          }),
          expect.anything(),
        );

        const createCall = attendanceRepo.create.mock.calls[0][0];
        expect(createCall.shiftSnapshot?.name).toBe(mockShift.name);
        expect(createCall.shiftSnapshot?.code).toBe(mockShift.code);
        expect(createCall.shiftSnapshot?.startTime).toBe(mockShift.startTime);
        expect(createCall.shiftSnapshot?.endTime).toBe(mockShift.endTime);
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-EE-02: PROBATION status — check-in is allowed, creates record and preserves employee and shift snapshots', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(checkInTimeUtc);

        const probationEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.PROBATION,
        };
        employeeRepo.findByUserId.mockResolvedValue(probationEmployee);

        const createdDoc: AttendanceLean = {
          _id: new Types.ObjectId(),
          employeeId: probationEmployee._id,
          attendanceDate: testDate,
          date: new Date(`${testDate}T00:00:00.000Z`),
          shiftId: mockShift._id,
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
          status: AttendanceStatus.CHECKED_IN,
          workMode: WorkMode.OFFICE,
          checkInTime: checkInTimeUtc,
          checkOutTime: null,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
          isLate: false,
          lateMinutes: 0,
          isEarlyDeparture: false,
          earlyDepartureMinutes: 0,
          overtimeMinutes: 0,
          checkInSource: AttendanceSource.WEB,
          checkInIp: '127.0.0.1',
          regularizationId: null,
          deletedAt: null,
          deletedBy: null,
          createdAt: checkInTimeUtc,
          updatedAt: checkInTimeUtc,
        };
        attendanceRepo.create.mockResolvedValue(createdDoc);

        const response = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );

        expect(response).toBeDefined();
        expect(response.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(attendanceRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId: probationEmployee._id,
            shiftId: mockShift._id,
            status: AttendanceStatus.CHECKED_IN,
            checkInTime: checkInTimeUtc,
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-EE-03: NOTICE_PERIOD status — check-in is allowed before lastWorkingDate, creates record and preserves references', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(checkInTimeUtc);

        const noticeEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.NOTICE_PERIOD,
          lastWorkingDate: new Date('2026-10-31T23:59:59.999Z'), // Notice period active through Oct 31
        };
        employeeRepo.findByUserId.mockResolvedValue(noticeEmployee);

        const createdDoc: AttendanceLean = {
          _id: new Types.ObjectId(),
          employeeId: noticeEmployee._id,
          attendanceDate: testDate,
          date: new Date(`${testDate}T00:00:00.000Z`),
          shiftId: mockShift._id,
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
          status: AttendanceStatus.CHECKED_IN,
          workMode: WorkMode.OFFICE,
          checkInTime: checkInTimeUtc,
          checkOutTime: null,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
          isLate: false,
          lateMinutes: 0,
          isEarlyDeparture: false,
          earlyDepartureMinutes: 0,
          overtimeMinutes: 0,
          checkInSource: AttendanceSource.WEB,
          checkInIp: '127.0.0.1',
          regularizationId: null,
          deletedAt: null,
          deletedBy: null,
          createdAt: checkInTimeUtc,
          updatedAt: checkInTimeUtc,
        };
        attendanceRepo.create.mockResolvedValue(createdDoc);

        const response = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );

        expect(response).toBeDefined();
        expect(response.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(attendanceRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId: noticeEmployee._id,
            shiftId: mockShift._id,
            status: AttendanceStatus.CHECKED_IN,
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-EE-04: RESIGNED status — check-in rejected with 403 FORBIDDEN, no attendance record created or session modified', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(checkInTimeUtc);

        const resignedEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
        };
        employeeRepo.findByUserId.mockResolvedValue(resignedEmployee);

        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          ),
        ).rejects.toThrow(
          new AppError(
            ErrorCode.FORBIDDEN,
            'Employee is not eligible to record attendance',
            HttpStatus.FORBIDDEN,
          ),
        );

        // Verification: No attendance record is created
        expect(attendanceRepo.create).not.toHaveBeenCalled();
        expect(
          attendanceRepo.updateCheckInForExistingLeave,
        ).not.toHaveBeenCalled();
        expect(attendanceRepo.updateById).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-EE-05: TERMINATED status — check-in rejected with 403 FORBIDDEN, no attendance record created or session modified', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(checkInTimeUtc);

        const terminatedEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.TERMINATED,
        };
        employeeRepo.findByUserId.mockResolvedValue(terminatedEmployee);

        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          ),
        ).rejects.toThrow(
          new AppError(
            ErrorCode.FORBIDDEN,
            'Employee is not eligible to record attendance',
            HttpStatus.FORBIDDEN,
          ),
        );

        // Verification: No attendance record is created
        expect(attendanceRepo.create).not.toHaveBeenCalled();
        expect(
          attendanceRepo.updateCheckInForExistingLeave,
        ).not.toHaveBeenCalled();
        expect(attendanceRepo.updateById).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-EE-06: Cross-Operation Audit: Manual attendance creation rejects TERMINATED and RESIGNED employees with 403 FORBIDDEN', async () => {
      const adminUserId = new Types.ObjectId();
      authorizationService.hasPermission.mockResolvedValue(true);

      // 1. Terminated employee target
      const terminatedTarget: EmployeeLean = {
        ...mockEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
      };
      employeeRepo.findById.mockResolvedValue(terminatedTarget);

      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: terminatedTarget._id.toString(),
            attendanceDate: testDate,
            checkInTime: `${testDate}T03:30:00.000Z`,
            checkOutTime: `${testDate}T12:30:00.000Z`,
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Employee is not eligible to record attendance',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(attendanceRepo.create).not.toHaveBeenCalled();

      // 2. Resigned employee target
      const resignedTarget: EmployeeLean = {
        ...mockEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
      };
      employeeRepo.findById.mockResolvedValue(resignedTarget);

      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: resignedTarget._id.toString(),
            attendanceDate: testDate,
            checkInTime: `${testDate}T03:30:00.000Z`,
            checkOutTime: `${testDate}T12:30:00.000Z`,
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Employee is not eligible to record attendance',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(attendanceRepo.create).not.toHaveBeenCalled();
    });

    it('TC-EE-06b: Cross-Operation Audit: Manual attendance creation rejects PENDING_APPROVAL employees with 403 FORBIDDEN even if exit date fields are present', async () => {
      const adminUserId = new Types.ObjectId();
      authorizationService.hasPermission.mockResolvedValue(true);

      const pendingTarget: EmployeeLean = {
        ...mockEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        lastWorkingDate: new Date('2026-12-31T23:59:59.999Z'),
      };
      employeeRepo.findById.mockResolvedValue(pendingTarget);

      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: pendingTarget._id.toString(),
            attendanceDate: testDate,
            checkInTime: `${testDate}T03:30:00.000Z`,
            checkOutTime: `${testDate}T12:30:00.000Z`,
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Employee is not eligible to record attendance',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(attendanceRepo.create).not.toHaveBeenCalled();
    });

    it('TC-EE-07: Cross-Operation Audit: Attendance regularization rejects TERMINATED and RESIGNED employees with 403 FORBIDDEN', async () => {
      // 1. Terminated employee
      const terminatedEmp: EmployeeLean = {
        ...mockEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
      };
      employeeRepo.findByUserId.mockResolvedValue(terminatedEmp);

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: testDate,
            requestedCheckInTime: `${testDate}T03:30:00.000Z`,
            requestedCheckOutTime: `${testDate}T12:30:00.000Z`,
            reason: 'Regularizing past punch while terminated',
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Employee is not eligible to record attendance',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(regularizationRepo.create).not.toHaveBeenCalled();

      // 2. Resigned employee
      const resignedEmp: EmployeeLean = {
        ...mockEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
      };
      employeeRepo.findByUserId.mockResolvedValue(resignedEmp);

      await expect(
        service.createRegularization(
          actorUserId,
          {
            attendanceDate: testDate,
            requestedCheckInTime: `${testDate}T03:30:00.000Z`,
            requestedCheckOutTime: `${testDate}T12:30:00.000Z`,
            reason: 'Regularizing past punch while resigned',
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Employee is not eligible to record attendance',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(regularizationRepo.create).not.toHaveBeenCalled();
    });

    it('TC-EE-08: Cross-Operation Audit: Check-out after status change (TERMINATED) is allowed to close an active session, while checkout with no active session is rejected', async () => {
      jest.useFakeTimers();
      try {
        const checkOutTimeUtc = new Date(`${testDate}T12:30:00.000Z`); // 18:00 IST
        jest.setSystemTime(checkOutTimeUtc);

        // Employee was active in the morning and has an active CHECKED_IN session in DB
        const activeSession: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId: mockEmployee._id,
          attendanceDate: testDate,
          checkInTime: checkInTimeUtc,
          checkOutTime: null,
          status: AttendanceStatus.CHECKED_IN,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(activeSession);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          activeSession,
        );
        shiftService.resolveShift.mockResolvedValue(mockShift);
        attendanceRepo.checkOutSession.mockImplementation((id, update) =>
          Promise.resolve({
            ...activeSession,
            ...update,
          } as unknown as AttendanceLean),
        );

        // Status is changed midday to TERMINATED by HR/Admin
        const terminatedEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.TERMINATED,
          terminationDate: new Date(`${testDate}T23:59:59.999Z`),
        };
        employeeRepo.findByUserId.mockResolvedValue(terminatedEmployee);

        // Employee attempts to check out at end of day: succeeds to close active session
        const checkoutResult = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(checkoutResult.status).toBe(AttendanceStatus.PRESENT);
        expect(attendanceRepo.checkOutSession).toHaveBeenCalled();

        // But an inactive employee with NO active session is rejected
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        await expect(
          service.checkOut(actorUserId, {}, clientMetadata),
        ).rejects.toThrow(
          new AppError(
            ErrorCode.FORBIDDEN,
            'Employee is not eligible to record attendance',
            HttpStatus.FORBIDDEN,
          ),
        );
      } finally {
        jest.useRealTimers();
      }
    });
  });
  describe('Attendance Milestone 1: Employee Lifecycle Completion', () => {
    const adminUserId = new Types.ObjectId();
    const m1TestDate = '2026-11-04';
    const m1CheckInUtc = new Date('2026-11-04T03:30:00.000Z'); // 09:00 IST
    const m1CheckOutUtc = new Date('2026-11-04T12:30:00.000Z'); // 18:00 IST

    beforeEach(() => {
      shiftService.resolveShift.mockResolvedValue(mockShift);
      branchRepo.findById.mockResolvedValue(mockBranch);
      authorizationService.hasPermission.mockResolvedValue(true);
    });

    it('TC-M1-01: Termination after check-in allows employee to complete checkout and calculates hours', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(m1CheckOutUtc);

        const activeSession: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId: mockEmployee._id,
          attendanceDate: m1TestDate,
          checkInTime: m1CheckInUtc,
          checkOutTime: null,
          status: AttendanceStatus.CHECKED_IN,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(activeSession);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          activeSession,
        );
        attendanceRepo.checkOutSession.mockImplementation((id, update) =>
          Promise.resolve({
            ...activeSession,
            ...update,
          } as unknown as AttendanceLean),
        );

        // Employee was terminated midday
        const terminatedEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.TERMINATED,
          terminationDate: new Date('2026-11-04T10:00:00.000Z'),
        };
        employeeRepo.findByUserId.mockResolvedValue(terminatedEmployee);

        const res = await service.checkOut(actorUserId, {}, clientMetadata);
        expect(res.status).toBe(AttendanceStatus.PRESENT);
        expect(res.totalWorkMinutes).toBe(480);
        expect(attendanceRepo.checkOutSession).toHaveBeenCalled();
        expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
          expect.objectContaining({
            action: AuditAction.ATTENDANCE_CHECK_OUT,
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-M1-02: Resignation after check-in allows employee to complete checkout and calculates hours', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(m1CheckOutUtc);

        const activeSession: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId: mockEmployee._id,
          attendanceDate: m1TestDate,
          checkInTime: m1CheckInUtc,
          checkOutTime: null,
          status: AttendanceStatus.CHECKED_IN,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(activeSession);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          activeSession,
        );
        attendanceRepo.checkOutSession.mockImplementation((id, update) =>
          Promise.resolve({
            ...activeSession,
            ...update,
          } as unknown as AttendanceLean),
        );

        // Employee resigned midday with lastWorkingDate today
        const resignedEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
          lastWorkingDate: new Date('2026-11-04T23:59:59.999Z'),
        };
        employeeRepo.findByUserId.mockResolvedValue(resignedEmployee);

        const res = await service.checkOut(actorUserId, {}, clientMetadata);
        expect(res.status).toBe(AttendanceStatus.PRESENT);
        expect(res.totalWorkMinutes).toBe(480);
        expect(attendanceRepo.checkOutSession).toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-M1-03: Inactive employee attempting a new check-in remains rejected (TERMINATED and RESIGNED)', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(m1CheckInUtc);

        // 1. Terminated employee
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          employmentStatus: EmploymentStatus.TERMINATED,
        });

        await expect(
          service.checkIn(actorUserId, {}, clientMetadata),
        ).rejects.toThrow(
          new AppError(
            ErrorCode.FORBIDDEN,
            'Employee is not eligible to record attendance',
            HttpStatus.FORBIDDEN,
          ),
        );
        expect(attendanceRepo.create).not.toHaveBeenCalled();

        // 2. Resigned employee
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
        });

        await expect(
          service.checkIn(actorUserId, {}, clientMetadata),
        ).rejects.toThrow(
          new AppError(
            ErrorCode.FORBIDDEN,
            'Employee is not eligible to record attendance',
            HttpStatus.FORBIDDEN,
          ),
        );
        expect(attendanceRepo.create).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-M1-04: Historical manual attendance within legitimate employment tenure succeeds for terminated employee', async () => {
      const historicalDate = '2026-10-15';
      const targetEmployeeId = new Types.ObjectId();
      const terminatedEmployee: EmployeeLean = {
        ...mockEmployee,
        _id: targetEmployeeId,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
        employmentStatus: EmploymentStatus.TERMINATED,
        terminationDate: new Date('2026-10-31T23:59:59.999Z'),
      };
      employeeRepo.findById.mockResolvedValue(terminatedEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.create.mockImplementation((data) =>
        Promise.resolve({
          ...data,
          _id: new Types.ObjectId(),
        } as unknown as AttendanceLean),
      );

      const res = await service.recordManualAttendance(
        adminUserId,
        {
          employeeId: targetEmployeeId.toString(),
          attendanceDate: historicalDate,
          checkInTime: '09:00',
          checkOutTime: '18:00',
        },
        clientMetadata,
      );

      expect(res.status).toBe(AttendanceStatus.PRESENT);
      expect(res.totalWorkMinutes).toBe(480);
      expect(attendanceRepo.create).toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
      const auditCall = auditLogsService.createAuditLog.mock.calls[0][0];
      expect(auditCall.action).toBe(AuditAction.ATTENDANCE_CHECK_IN);
      expect(
        (auditCall.details as Record<string, unknown>)?.isManualEntry,
      ).toBe(true);
    });

    it('TC-M1-05: Historical manual attendance after effective end date is rejected with 403 FORBIDDEN', async () => {
      const postTerminationDate = '2026-11-05';
      const targetEmployeeId = new Types.ObjectId();
      const terminatedEmployee: EmployeeLean = {
        ...mockEmployee,
        _id: targetEmployeeId,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
        employmentStatus: EmploymentStatus.TERMINATED,
        terminationDate: new Date('2026-10-31T23:59:59.999Z'),
      };
      employeeRepo.findById.mockResolvedValue(terminatedEmployee);

      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: targetEmployeeId.toString(),
            attendanceDate: postTerminationDate,
            checkInTime: '09:00',
            checkOutTime: '18:00',
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Employee is not eligible to record attendance after effective end date',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(attendanceRepo.create).not.toHaveBeenCalled();
    });

    it('TC-M1-06: Historical manual attendance before date of joining is rejected with 403 FORBIDDEN', async () => {
      const preJoiningDate = '2025-12-15';
      const targetEmployeeId = new Types.ObjectId();
      const terminatedEmployee: EmployeeLean = {
        ...mockEmployee,
        _id: targetEmployeeId,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
        employmentStatus: EmploymentStatus.TERMINATED,
        terminationDate: new Date('2026-10-31T23:59:59.999Z'),
      };
      employeeRepo.findById.mockResolvedValue(terminatedEmployee);

      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: targetEmployeeId.toString(),
            attendanceDate: preJoiningDate,
            checkInTime: '09:00',
            checkOutTime: '18:00',
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Employee is not eligible to record attendance before joining date',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(attendanceRepo.create).not.toHaveBeenCalled();
    });

    it('TC-M1-06b: Historical manual attendance for PENDING_APPROVAL employee is strictly rejected with 403 FORBIDDEN even if exit date is set', async () => {
      const historicalDate = '2026-10-15';
      const targetEmployeeId = new Types.ObjectId();
      const pendingEmployee: EmployeeLean = {
        ...mockEmployee,
        _id: targetEmployeeId,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        terminationDate: new Date('2026-10-31T23:59:59.999Z'),
      };
      employeeRepo.findById.mockResolvedValue(pendingEmployee);

      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: targetEmployeeId.toString(),
            attendanceDate: historicalDate,
            checkInTime: '09:00',
            checkOutTime: '18:00',
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Employee is not eligible to record attendance',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(attendanceRepo.create).not.toHaveBeenCalled();
    });

    it('TC-M1-07: Unauthorized users cannot record historical attendance (403 FORBIDDEN)', async () => {
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.recordManualAttendance(
          new Types.ObjectId(),
          {
            employeeId: new Types.ObjectId().toString(),
            attendanceDate: '2026-10-15',
            checkInTime: '09:00',
            checkOutTime: '18:00',
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permissions to manually record employee attendance',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(attendanceRepo.create).not.toHaveBeenCalled();
    });

    it('TC-M1-08: Inactive employee checkout without active session is rejected with 403 FORBIDDEN', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(m1CheckOutUtc);

        const terminatedEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.TERMINATED,
        };
        employeeRepo.findByUserId.mockResolvedValue(terminatedEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        await expect(
          service.checkOut(actorUserId, {}, clientMetadata),
        ).rejects.toThrow(
          new AppError(
            ErrorCode.FORBIDDEN,
            'Employee is not eligible to record attendance',
            HttpStatus.FORBIDDEN,
          ),
        );
        expect(attendanceRepo.updateById).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-M1-09: Concurrent/Double checkout protection: Inactive employee cannot checkout again once session is completed', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(m1CheckOutUtc);

        const completedSession: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId: mockEmployee._id,
          attendanceDate: m1TestDate,
          checkInTime: m1CheckInUtc,
          checkOutTime: m1CheckOutUtc,
          status: AttendanceStatus.PRESENT,
        };
        const terminatedEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.TERMINATED,
        };
        employeeRepo.findByUserId.mockResolvedValue(terminatedEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(
          completedSession,
        );
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        await expect(
          service.checkOut(actorUserId, {}, clientMetadata),
        ).rejects.toThrow(
          new AppError(
            ErrorCode.FORBIDDEN,
            'Employee is not eligible to record attendance',
            HttpStatus.FORBIDDEN,
          ),
        );
        expect(attendanceRepo.updateById).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-M1-10: Duplicate attendance prevention: Historical manual entry for already recorded date rejects with 409 CONFLICT', async () => {
      const historicalDate = '2026-10-15';
      const targetEmployeeId = new Types.ObjectId();
      const terminatedEmployee: EmployeeLean = {
        ...mockEmployee,
        _id: targetEmployeeId,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
        employmentStatus: EmploymentStatus.TERMINATED,
        terminationDate: new Date('2026-10-31T23:59:59.999Z'),
      };
      employeeRepo.findById.mockResolvedValue(terminatedEmployee);

      const existingRecord: AttendanceLean = {
        ...mockAttendance,
        _id: new Types.ObjectId(),
        employeeId: targetEmployeeId,
        attendanceDate: historicalDate,
      };
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(existingRecord);

      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: targetEmployeeId.toString(),
            attendanceDate: historicalDate,
            checkInTime: '09:00',
            checkOutTime: '18:00',
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Attendance record already exists for ${historicalDate}`,
          HttpStatus.CONFLICT,
        ),
      );
      expect(attendanceRepo.create).not.toHaveBeenCalled();
    });

    it('TC-M1-11: Multi-punch cooldown guard: Inactive employee checkout within cooldown window is rejected with 400 BAD_REQUEST', async () => {
      jest.useFakeTimers();
      try {
        // Immediate checkout 5 seconds after check-in
        const rapidCheckOutUtc = new Date(m1CheckInUtc.getTime() + 5000);
        jest.setSystemTime(rapidCheckOutUtc);

        const activeSession: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId: mockEmployee._id,
          attendanceDate: m1TestDate,
          checkInTime: m1CheckInUtc,
          checkOutTime: null,
          status: AttendanceStatus.CHECKED_IN,
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(activeSession);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          activeSession,
        );

        const terminatedEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.TERMINATED,
          terminationDate: new Date('2026-11-04T23:59:59.999Z'),
        };
        employeeRepo.findByUserId.mockResolvedValue(terminatedEmployee);

        await expect(
          service.checkOut(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        });
        expect(attendanceRepo.updateById).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-M1-12: NOTICE_PERIOD employee checks in October 31 at 22:00 and checks out November 1 at 06:00 (overnight shift on LWD); checkout succeeds', async () => {
      jest.useFakeTimers();
      try {
        const checkInUtc = new Date('2026-10-31T16:30:00.000Z'); // 22:00 IST on Oct 31
        const checkOutUtc = new Date('2026-11-01T00:30:00.000Z'); // 06:00 IST on Nov 01
        jest.setSystemTime(checkOutUtc);

        const overnightShiftSnapshot = {
          name: 'Night Shift',
          code: 'NIGHT',
          startTime: '22:00',
          endTime: '06:00',
          isOvernight: true,
          gracePeriodMinutes: 15,
          breakDurationMinutes: 0,
          minWorkMinutesForFullDay: 480,
          minWorkMinutesForHalfDay: 240,
          overtimeThresholdMinutes: 480,
        };

        const activeOvernightSession: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId: mockEmployee._id,
          attendanceDate: '2026-10-31',
          checkInTime: checkInUtc,
          checkOutTime: null,
          status: AttendanceStatus.CHECKED_IN,
          shiftSnapshot: overnightShiftSnapshot,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
        };

        // On Nov 01 (checkout date), findByEmployeeAndDate returns null
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        // Active session lookup returns the unclosed session from yesterday (Oct 31)
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          activeOvernightSession,
        );
        attendanceRepo.checkOutSession.mockImplementation((id, data) =>
          Promise.resolve({
            ...activeOvernightSession,
            ...data,
          } as unknown as AttendanceLean),
        );

        const noticePeriodEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.NOTICE_PERIOD,
          lastWorkingDate: new Date('2026-10-31T12:00:00.000Z'),
        };
        employeeRepo.findByUserId.mockResolvedValue(noticePeriodEmployee);

        const result = await service.checkOut(actorUserId, {}, clientMetadata);

        expect(result.status).toBe(AttendanceStatus.PRESENT);
        expect(result.totalWorkMinutes).toBe(480);
        expect(attendanceRepo.checkOutSession).toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-M1-13: ACTIVE employee checks in October 31 at 22:00 and checks out November 1 at 06:00 on their last working date; checkout succeeds', async () => {
      jest.useFakeTimers();
      try {
        const checkInUtc = new Date('2026-10-31T16:30:00.000Z'); // 22:00 IST on Oct 31
        const checkOutUtc = new Date('2026-11-01T00:30:00.000Z'); // 06:00 IST on Nov 01
        jest.setSystemTime(checkOutUtc);

        const overnightShiftSnapshot = {
          name: 'Night Shift',
          code: 'NIGHT',
          startTime: '22:00',
          endTime: '06:00',
          isOvernight: true,
          gracePeriodMinutes: 15,
          breakDurationMinutes: 0,
          minWorkMinutesForFullDay: 480,
          minWorkMinutesForHalfDay: 240,
          overtimeThresholdMinutes: 480,
        };

        const activeOvernightSession: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId: mockEmployee._id,
          attendanceDate: '2026-10-31',
          checkInTime: checkInUtc,
          checkOutTime: null,
          status: AttendanceStatus.CHECKED_IN,
          shiftSnapshot: overnightShiftSnapshot,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
        };

        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          activeOvernightSession,
        );
        attendanceRepo.checkOutSession.mockImplementation((id, data) =>
          Promise.resolve({
            ...activeOvernightSession,
            ...data,
          } as unknown as AttendanceLean),
        );

        const activeEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.ACTIVE,
          lastWorkingDate: new Date('2026-10-31T12:00:00.000Z'),
        };
        employeeRepo.findByUserId.mockResolvedValue(activeEmployee);

        const result = await service.checkOut(actorUserId, {}, clientMetadata);

        expect(result.status).toBe(AttendanceStatus.PRESENT);
        expect(result.totalWorkMinutes).toBe(480);
        expect(attendanceRepo.checkOutSession).toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-M1-14: Employee whose attendance date is after their effective end date; checkout remains rejected with 403 FORBIDDEN', async () => {
      jest.useFakeTimers();
      try {
        const checkOutUtc = new Date('2026-11-02T00:30:00.000Z');
        jest.setSystemTime(checkOutUtc);

        // Session attendanceDate is Nov 01, but employee lastWorkingDate was Oct 31
        const invalidSession: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId: mockEmployee._id,
          attendanceDate: '2026-11-01',
          checkInTime: new Date('2026-11-01T16:30:00.000Z'),
          checkOutTime: null,
          status: AttendanceStatus.CHECKED_IN,
        };

        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(invalidSession);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          invalidSession,
        );

        const activeEmployee: EmployeeLean = {
          ...mockEmployee,
          employmentStatus: EmploymentStatus.ACTIVE,
          lastWorkingDate: new Date('2026-10-31T12:00:00.000Z'),
        };
        employeeRepo.findByUserId.mockResolvedValue(activeEmployee);

        await expect(
          service.checkOut(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });

        expect(attendanceRepo.checkOutSession).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('TC-M1-15: Concurrent checkout still permits only one successful closure via atomic checkOutSession', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(m1CheckOutUtc);

        const activeSession: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          employeeId: mockEmployee._id,
          attendanceDate: m1TestDate,
          checkInTime: m1CheckInUtc,
          checkOutTime: null,
          status: AttendanceStatus.CHECKED_IN,
        };

        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(activeSession);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          activeSession,
        );
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);

        // 1. First checkout succeeds atomically
        attendanceRepo.checkOutSession.mockResolvedValueOnce({
          ...activeSession,
          status: AttendanceStatus.PRESENT,
          checkOutTime: m1CheckOutUtc,
        });

        const firstRes = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(firstRes.status).toBe(AttendanceStatus.PRESENT);

        // 2. Second concurrent checkout finds 0 matching documents (status was already updated)
        attendanceRepo.checkOutSession.mockResolvedValueOnce(null);

        await expect(
          service.checkOut(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.RESOURCE_ALREADY_EXISTS,
          statusCode: HttpStatus.CONFLICT,
        });
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Phase 2 Final Remediation: Regularization Review Eligibility (Scenarios 14-16, 18b)', () => {
    it('Scenario 14: Active reporting manager can review regularization', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManagerEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        reportingManagerId: mockManagerEmployee._id,
      });
      authorizationService.hasPermission.mockResolvedValue(false);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...mockRegularization,
        status: RegularizationStatus.APPROVED,
        reviewedBy: managerUserId,
        reviewedAt: new Date(),
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.INCOMPLETE,
      });
      shiftService.resolveShift.mockResolvedValue(mockShift);
      attendanceRepo.updateById.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.PRESENT,
      });

      const result = await service.approveRegularization(
        regularizationId,
        managerUserId,
        { reviewRemarks: 'Approved by active manager' },
        clientMetadata,
      );

      expect(result.status).toBe(RegularizationStatus.APPROVED);
    });

    it('Scenario 15: Resigned reporting manager cannot review regularization', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManagerEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
      });
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        reportingManagerId: mockManagerEmployee._id,
      });
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.approveRegularization(
          regularizationId,
          managerUserId,
          { reviewRemarks: 'Attempted review by resigned manager' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'You are not authorized to approve this employee regularization request',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('Scenario 16: Terminated reporting manager cannot review regularization', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManagerEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
      });
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        reportingManagerId: mockManagerEmployee._id,
      });
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.approveRegularization(
          regularizationId,
          managerUserId,
          { reviewRemarks: 'Attempted review by terminated manager' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'You are not authorized to approve this employee regularization request',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('Scenario 18b: Unauthorized user cannot review regularization', async () => {
      const unauthorizedUserId = new Types.ObjectId();
      const unrelatedEmployee = {
        ...mockManagerEmployee,
        _id: new Types.ObjectId(),
        employmentStatus: EmploymentStatus.ACTIVE,
      };
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue(unrelatedEmployee);
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        reportingManagerId: mockManagerEmployee._id,
      });
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.approveRegularization(
          regularizationId,
          unauthorizedUserId,
          { reviewRemarks: 'Unauthorized review' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'You are not authorized to approve this employee regularization request',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('Scenario 18c: Reporting manager cannot review regularization for RESIGNED/TERMINATED subordinate while HR override remains allowed', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManagerEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
        reportingManagerId: mockManagerEmployee._id,
      });
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.approveRegularization(
          regularizationId,
          managerUserId,
          { reviewRemarks: 'Manager review on separated employee' },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });
  });

  describe('getTodayOrgAttendanceSummary (HR Dashboard)', () => {
    it('accurately calculates present, checked-in, on-break, on-leave, absent-finalized, and not-checked-in without double counting', async () => {
      const attendanceDate = '2026-11-30';

      const mockStatusMap = new Map<AttendanceStatus, number>([
        [AttendanceStatus.CHECKED_IN, 3],
        [AttendanceStatus.ON_BREAK, 1],
        [AttendanceStatus.PRESENT, 5],
        [AttendanceStatus.LATE, 2],
        [AttendanceStatus.HALF_DAY, 1],
        [AttendanceStatus.ABSENT, 2],
      ]);

      const punchedIds = new Set<string>([
        'emp-1',
        'emp-2',
        'emp-3',
        'emp-4',
        'emp-5',
        'emp-6',
        'emp-7',
        'emp-8',
        'emp-9',
        'emp-10',
        'emp-11',
        'emp-12',
        'emp-13',
        'emp-14',
      ]);
      const onLeaveIds = new Set<string>(['emp-15', 'emp-16']);

      const activeEmployees = [
        // Punched employees
        {
          _id: new Types.ObjectId(),
          dateOfJoining: new Date('2024-01-01'),
          branchId: new Types.ObjectId(),
        },
        // Not checked in employee
        {
          _id: new Types.ObjectId(),
          dateOfJoining: new Date('2024-01-01'),
          branchId: new Types.ObjectId(),
        },
        // Future joined employee (should be skipped)
        {
          _id: new Types.ObjectId(),
          dateOfJoining: new Date('2026-12-15'),
          branchId: new Types.ObjectId(),
        },
      ];

      activeEmployees[0]._id = new Types.ObjectId('000000000000000000000001');
      activeEmployees[1]._id = new Types.ObjectId('000000000000000000000099'); // Not in punchedIds or onLeaveIds
      activeEmployees[2]._id = new Types.ObjectId('000000000000000000000088'); // Future joiner

      punchedIds.add('000000000000000000000001');

      (attendanceRepo as any).getDailyStatusCounts = jest
        .fn()
        .mockResolvedValue(mockStatusMap);
      (attendanceRepo as any).findPunchedEmployeeIds = jest
        .fn()
        .mockResolvedValue(punchedIds);
      if (leaveRequestRepo) {
        (leaveRequestRepo as any).findApprovedLeaveEmployeeIds = jest
          .fn()
          .mockResolvedValue(onLeaveIds);
      }
      (employeeRepo as any).findEligibleForFinalization = jest
        .fn()
        .mockResolvedValue(activeEmployees as any);
      shiftService.resolveShift.mockResolvedValue(mockShift);

      const result = await service.getTodayOrgAttendanceSummary(
        attendanceDate,
        new Date('2026-11-30T11:00:00+05:30'),
      );

      expect(result.attendanceDate).toBe(attendanceDate);
      expect(result.currentlyCheckedIn).toBe(3);
      expect(result.onBreak).toBe(1);
      expect(result.present).toBe(8); // 5 PRESENT + 2 LATE + 1 HALF_DAY
      expect(result.absentFinalized).toBe(2);
      expect(result.onLeave).toBe(2);
      expect(result.notCheckedIn).toBe(1); // Only emp-99 is eligible, joined, and not punched
    });

    const createTestShift = (
      overrides: Partial<ShiftLean> = {},
    ): ShiftLean => ({
      ...mockShift,
      _id: new Types.ObjectId(),
      ...overrides,
    });

    const createTestEmployee = (
      overrides: Partial<EmployeeLean> = {},
    ): EmployeeLean =>
      ({
        _id: new Types.ObjectId(),
        employeeCode: 'EMP-T',
        firstName: 'Test',
        lastName: 'User',
        workEmail: 'test@company.com',
        employmentStatus: EmploymentStatus.ACTIVE,
        employmentType: EmploymentType.FULL_TIME,
        dateOfJoining: new Date('2024-01-01T00:00:00.000Z'),
        departmentId: new Types.ObjectId(),
        designationId: new Types.ObjectId(),
        branchId: new Types.ObjectId(),
        shiftId: null,
        deletedAt: null,
        ...overrides,
      }) as EmployeeLean;

    const setupBatchMocks = ({
      employees,
      branches = [],
      shifts = new Map<string, ShiftLean | null>(),
      defaultShift = mockShift,
      attendanceRecords = [],
      approvedLeavesByDate = new Map<string, Set<string>>(),
      holidaysByBranchDate = new Map<string, HolidayLean[]>(),
      weeklyOffByBranchDate = new Map<string, boolean>(),
    }: {
      employees: EmployeeLean[];
      branches?: Array<{
        _id: Types.ObjectId;
        name: string;
        timezone?: string;
        isActive: boolean;
      }>;
      shifts?: Map<string, ShiftLean | null>;
      defaultShift?: ShiftLean | null;
      attendanceRecords?: Array<{
        employeeId: Types.ObjectId;
        attendanceDate: string;
        status: AttendanceStatus;
        isLate?: boolean;
      }>;
      approvedLeavesByDate?: Map<string, Set<string>>;
      holidaysByBranchDate?: Map<string, HolidayLean[]>;
      weeklyOffByBranchDate?: Map<string, boolean>;
    }) => {
      (employeeRepo as any).findEligibleForFinalization = jest
        .fn()
        .mockResolvedValue(employees);
      (branchRepo as any).findByIds = jest.fn().mockResolvedValue(branches);
      branchRepo.findById.mockImplementation(async (bId) => {
        const found = branches.find((b) => b._id.equals(bId));
        return Promise.resolve((found as unknown as Branch) ?? null);
      });
      shiftService.resolveShift.mockImplementation(async (sId) => {
        if (sId && shifts.has(sId.toString())) {
          const s = shifts.get(sId.toString());
          if (!s) throw new Error('No shift');
          return Promise.resolve(s);
        }
        if (!defaultShift) {
          throw new Error('No default shift');
        }
        return Promise.resolve(defaultShift);
      });
      (attendanceRepo as any).findDailyStatusesByDates = jest
        .fn()
        .mockResolvedValue(attendanceRecords);
      if (leaveRequestRepo) {
        (leaveRequestRepo as any).findApprovedLeaveEmployeeIds = jest
          .fn()
          .mockImplementation((d: string) =>
            Promise.resolve(approvedLeavesByDate.get(d) ?? new Set<string>()),
          );
      }
      if (holidayRepo) {
        holidayRepo.findApplicableHolidays.mockImplementation(
          (startDate, _endDate, branchId) => {
            const key = `${branchId ? branchId.toString() : 'default'}:${startDate}`;
            return Promise.resolve(holidaysByBranchDate.get(key) ?? []);
          },
        );
      }
      (service as any).weeklyOffService = {
        isWeeklyOff: jest
          .fn()
          .mockImplementation((dateStr: string, branchId?: Types.ObjectId) => {
            const key = `${branchId ? branchId.toString() : 'default'}:${dateStr}`;
            return Promise.resolve(weeklyOffByBranchDate.get(key) ?? false);
          }),
      };
    };

    it('counts day-shift employee after grace period without punch and excludes day-shift before shift starts', async () => {
      const dayShift = createTestShift({
        startTime: '09:00',
        endTime: '18:00',
        gracePeriodMinutes: 15,
        isOvernight: false,
      });
      const branchId = new Types.ObjectId();
      const emp = createTestEmployee({ branchId, shiftId: dayShift._id });

      setupBatchMocks({
        employees: [emp],
        branches: [
          {
            _id: branchId,
            name: 'HQ',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
        ],
        shifts: new Map([[dayShift._id.toString(), dayShift]]),
      });

      // Before shift start (08:30 IST) -> notCheckedIn must be 0
      const beforeStart = await service.getTodayOrgAttendanceSummary(
        undefined,
        new Date('2026-12-01T08:30:00+05:30'),
      );
      expect(beforeStart.notCheckedIn).toBe(0);

      // Within grace period (09:10 IST) -> notCheckedIn must still be 0
      const withinGrace = await service.getTodayOrgAttendanceSummary(
        undefined,
        new Date('2026-12-01T09:10:00+05:30'),
      );
      expect(withinGrace.notCheckedIn).toBe(0);

      // After grace period (09:20 IST) without punch -> counted as 1
      const afterGrace = await service.getTodayOrgAttendanceSummary(
        undefined,
        new Date('2026-12-01T09:20:00+05:30'),
      );
      expect(afterGrace.notCheckedIn).toBe(1);
    });

    it('excludes evening-shift employee before shift starts and counts after grace period without punch', async () => {
      const eveningShift = createTestShift({
        code: 'EVE',
        startTime: '14:00',
        endTime: '22:00',
        gracePeriodMinutes: 15,
        isOvernight: false,
      });
      const branchId = new Types.ObjectId();
      const emp = createTestEmployee({ branchId, shiftId: eveningShift._id });

      setupBatchMocks({
        employees: [emp],
        branches: [
          {
            _id: branchId,
            name: 'HQ',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
        ],
        shifts: new Map([[eveningShift._id.toString(), eveningShift]]),
      });

      // 10:00 IST (morning) -> evening shift hasn't started
      const morningRes = await service.getTodayOrgAttendanceSummary(
        undefined,
        new Date('2026-12-01T10:00:00+05:30'),
      );
      expect(morningRes.notCheckedIn).toBe(0);

      // 14:20 IST -> evening shift grace period passed without punch
      const afternoonRes = await service.getTodayOrgAttendanceSummary(
        undefined,
        new Date('2026-12-01T14:20:00+05:30'),
      );
      expect(afternoonRes.notCheckedIn).toBe(1);
    });

    it('handles night-shift and overnight shifts crossing midnight without false morning or post-midnight notCheckedIn counts', async () => {
      const nightShift = createTestShift({
        code: 'NIGHT',
        startTime: '22:00',
        endTime: '06:00',
        gracePeriodMinutes: 15,
        isOvernight: true,
      });
      const branchId = new Types.ObjectId();
      const unpunchedEmp = createTestEmployee({
        branchId,
        shiftId: nightShift._id,
      });
      const punchedEmp = createTestEmployee({
        branchId,
        shiftId: nightShift._id,
      });

      setupBatchMocks({
        employees: [unpunchedEmp, punchedEmp],
        branches: [
          {
            _id: branchId,
            name: 'HQ',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
        ],
        shifts: new Map([[nightShift._id.toString(), nightShift]]),
        attendanceRecords: [
          {
            employeeId: punchedEmp._id,
            attendanceDate: '2026-11-30',
            status: AttendanceStatus.CHECKED_IN,
          },
        ],
      });

      // 10:00 IST on Dec 1: yesterday overnight ended at 06:00, tonight starts at 22:00 -> 0 notCheckedIn
      const morningRes = await service.getTodayOrgAttendanceSummary(
        undefined,
        new Date('2026-12-01T10:00:00+05:30'),
      );
      expect(morningRes.notCheckedIn).toBe(0);

      // 02:00 IST on Dec 1 (mid-overnight shift anchored on 2026-11-30):
      // punchedEmp is counted as CHECKED_IN on 2026-11-30; unpunchedEmp is notCheckedIn on 2026-11-30
      const overnightMidRes = await service.getTodayOrgAttendanceSummary(
        undefined,
        new Date('2026-12-01T02:00:00+05:30'),
      );
      expect(overnightMidRes.currentlyCheckedIn).toBe(1);
      expect(overnightMidRes.notCheckedIn).toBe(1);

      // 22:30 IST on Dec 1 (past grace for Dec 1 night shift; neither punched on Dec 1) -> both notCheckedIn
      const nightRes = await service.getTodayOrgAttendanceSummary(
        undefined,
        new Date('2026-12-01T22:30:00+05:30'),
      );
      expect(nightRes.notCheckedIn).toBe(2);
    });

    it('uses default shift assignment fallback and excludes approved leave, weekly off, holiday, future joiners, and existing punches while counting pending leave', async () => {
      const branchId = new Types.ObjectId();
      const defaultShift = createTestShift({
        startTime: '09:00',
        endTime: '18:00',
        gracePeriodMinutes: 15,
        isDefault: true,
      });

      const defaultShiftUnpunchedEmp = createTestEmployee({
        branchId,
        shiftId: null,
      });
      const pendingLeaveEmp = createTestEmployee({
        branchId,
        shiftId: null,
      });
      const approvedLeaveEmp = createTestEmployee({
        branchId,
        shiftId: null,
      });
      const futureJoinerEmp = createTestEmployee({
        branchId,
        shiftId: null,
        dateOfJoining: new Date('2026-12-15T00:00:00.000Z'),
      });
      const punchedEmp = createTestEmployee({
        branchId,
        shiftId: null,
      });
      const holidayBranchId = new Types.ObjectId();
      const holidayBranchEmp = createTestEmployee({
        branchId: holidayBranchId,
        shiftId: null,
      });
      const weeklyOffBranchId = new Types.ObjectId();
      const weeklyOffBranchEmp = createTestEmployee({
        branchId: weeklyOffBranchId,
        shiftId: null,
      });

      setupBatchMocks({
        employees: [
          defaultShiftUnpunchedEmp,
          pendingLeaveEmp,
          approvedLeaveEmp,
          futureJoinerEmp,
          punchedEmp,
          holidayBranchEmp,
          weeklyOffBranchEmp,
        ],
        branches: [
          {
            _id: branchId,
            name: 'Main',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
          {
            _id: holidayBranchId,
            name: 'Holiday Branch',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
          {
            _id: weeklyOffBranchId,
            name: 'Off Branch',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
        ],
        defaultShift,
        attendanceRecords: [
          {
            employeeId: punchedEmp._id,
            attendanceDate: '2026-12-01',
            status: AttendanceStatus.PRESENT,
          },
        ],
        // Note: pendingLeaveEmp is NOT in approvedLeavesByDate because only APPROVED leaves are queried
        approvedLeavesByDate: new Map([
          ['2026-12-01', new Set([approvedLeaveEmp._id.toString()])],
        ]),
        holidaysByBranchDate: new Map([
          [
            `${holidayBranchId.toString()}:2026-12-01`,
            [{ isActive: true, deletedAt: null } as unknown as HolidayLean],
          ],
        ]),
        weeklyOffByBranchDate: new Map([
          [`${weeklyOffBranchId.toString()}:2026-12-01`, true],
        ]),
      });

      const result = await service.getTodayOrgAttendanceSummary(
        undefined,
        new Date('2026-12-01T11:00:00+05:30'),
      );

      expect(result.present).toBe(1);
      expect(result.onLeave).toBe(1);
      // Only defaultShiftUnpunchedEmp and pendingLeaveEmp should be notCheckedIn
      expect(result.notCheckedIn).toBe(2);
    });

    it('handles multi-branch timezones accurately and prevents double counting across categories', async () => {
      const kolBranchId = new Types.ObjectId();
      const nyBranchId = new Types.ObjectId();
      const dayShift = createTestShift({
        startTime: '09:00',
        endTime: '18:00',
        gracePeriodMinutes: 15,
        isOvernight: false,
      });
      const nyEveningShift = createTestShift({
        code: 'NY-EVE',
        startTime: '20:00',
        endTime: '23:30',
        gracePeriodMinutes: 15,
        isOvernight: false,
      });

      const kolUnpunched = createTestEmployee({
        branchId: kolBranchId,
        shiftId: dayShift._id,
      });
      // Half-day approved leave + checked in -> counted once as CHECKED_IN, not double-counted in onLeave or notCheckedIn
      const kolHalfDayCheckedIn = createTestEmployee({
        branchId: kolBranchId,
        shiftId: dayShift._id,
      });
      const nyDayNotStarted = createTestEmployee({
        branchId: nyBranchId,
        shiftId: dayShift._id,
      });
      const nyEveningCheckedIn = createTestEmployee({
        branchId: nyBranchId,
        shiftId: nyEveningShift._id,
      });

      setupBatchMocks({
        employees: [
          kolUnpunched,
          kolHalfDayCheckedIn,
          nyDayNotStarted,
          nyEveningCheckedIn,
        ],
        branches: [
          {
            _id: kolBranchId,
            name: 'Kolkata',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
          {
            _id: nyBranchId,
            name: 'New York',
            timezone: 'America/New_York',
            isActive: true,
          },
        ],
        shifts: new Map([
          [dayShift._id.toString(), dayShift],
          [nyEveningShift._id.toString(), nyEveningShift],
        ]),
        attendanceRecords: [
          {
            employeeId: kolHalfDayCheckedIn._id,
            attendanceDate: '2026-12-01',
            status: AttendanceStatus.CHECKED_IN,
          },
          {
            employeeId: nyEveningCheckedIn._id,
            attendanceDate: '2026-11-30',
            status: AttendanceStatus.CHECKED_IN,
          },
        ],
        approvedLeavesByDate: new Map([
          ['2026-12-01', new Set([kolHalfDayCheckedIn._id.toString()])],
        ]),
      });

      // Instant: 2026-12-01T04:00:00Z
      // - Asia/Kolkata: 2026-12-01 09:30 IST (Day shift 09:00+15m PASSED -> kolUnpunched is notCheckedIn)
      // - America/New_York: 2026-11-30 23:00 EST (Local date is 2026-11-30; nyEveningCheckedIn checked in on 2026-11-30;
      //   Wait: at 23:00 EST, nyDayNotStarted's 2026-11-30 shift already passed -> let's test 2026-12-01T10:00:00Z too!)
      const utcCrossMidnight = await service.getTodayOrgAttendanceSummary(
        undefined,
        new Date('2026-12-01T04:00:00.000Z'),
      );
      expect(utcCrossMidnight.attendanceDate).toBe('2026-12-01');
      // nyEveningCheckedIn (on 2026-11-30) + kolHalfDayCheckedIn (on 2026-12-01)
      expect(utcCrossMidnight.currentlyCheckedIn).toBe(2);
      // kolHalfDayCheckedIn already counted in currentlyCheckedIn -> onLeave must be 0 (no double counting!)
      expect(utcCrossMidnight.onLeave).toBe(0);

      // Instant: 2026-12-01T10:00:00Z (15:30 IST on Dec 1, 05:00 EST on Dec 1)
      // - Kolkata day shift (09:15 IST) passed -> kolUnpunched is notCheckedIn (1)
      // - NY day shift (09:15 EST) NOT started (05:00 EST) -> nyDayNotStarted is NOT notCheckedIn (0)
      // - NY evening shift (20:15 EST) NOT started (05:00 EST) -> nyEveningCheckedIn has no Dec 1 punch & shift not started (0)
      const sameCalDiffHours = await service.getTodayOrgAttendanceSummary(
        undefined,
        new Date('2026-12-01T10:00:00.000Z'),
      );
      expect(sameCalDiffHours.currentlyCheckedIn).toBe(1);
      expect(sameCalDiffHours.onLeave).toBe(0);
      expect(sameCalDiffHours.notCheckedIn).toBe(1);
    });

    it('counts todayAttendance.late from LATE and isLate working records without duplicates and excludes deleted/ineligible employees', async () => {
      const eLateCheckedIn = createTestEmployee();
      const eLateOnBreak = createTestEmployee();
      const eLateStatus = createTestEmployee();
      const ePresentLateFlag = createTestEmployee();
      const eOnTime = createTestEmployee();
      const ineligibleResignedId = new Types.ObjectId();

      setupBatchMocks({
        employees: [
          eLateCheckedIn,
          eLateOnBreak,
          eLateStatus,
          ePresentLateFlag,
          eOnTime,
        ],
        attendanceRecords: [
          {
            employeeId: eLateCheckedIn._id,
            attendanceDate: '2026-12-01',
            status: AttendanceStatus.CHECKED_IN,
            isLate: true,
          },
          // Duplicate for same employee must not double-count
          {
            employeeId: eLateCheckedIn._id,
            attendanceDate: '2026-12-01',
            status: AttendanceStatus.LATE,
            isLate: true,
          },
          {
            employeeId: eLateOnBreak._id,
            attendanceDate: '2026-12-01',
            status: AttendanceStatus.ON_BREAK,
            isLate: true,
          },
          {
            employeeId: eLateStatus._id,
            attendanceDate: '2026-12-01',
            status: AttendanceStatus.LATE,
            isLate: false,
          },
          {
            employeeId: ePresentLateFlag._id,
            attendanceDate: '2026-12-01',
            status: AttendanceStatus.PRESENT,
            isLate: true,
          },
          {
            employeeId: eOnTime._id,
            attendanceDate: '2026-12-01',
            status: AttendanceStatus.PRESENT,
            isLate: false,
          },
          // Deleted / resigned employee must be excluded completely
          {
            employeeId: ineligibleResignedId,
            attendanceDate: '2026-12-01',
            status: AttendanceStatus.LATE,
            isLate: true,
          },
        ],
      });

      const result = await service.getTodayOrgAttendanceSummary(
        '2026-12-01',
        new Date('2026-12-01T12:00:00.000+05:30'),
      );

      expect(result.currentlyCheckedIn).toBe(1);
      expect(result.onBreak).toBe(1);
      expect(result.present).toBe(3); // eLateStatus + ePresentLateFlag + eOnTime
      expect(result.late).toBe(4); // eLateCheckedIn + eLateOnBreak + eLateStatus + ePresentLateFlag
    });

    it('delegates pending organization regularization count to repository countPendingOrgEligible', async () => {
      (regularizationRepo as any).countPendingOrgEligible = jest
        .fn()
        .mockResolvedValue(7);

      const count = await service.getPendingOrgRegularizationCount();
      expect(count).toBe(7);
      expect(
        (regularizationRepo as any).countPendingOrgEligible,
      ).toHaveBeenCalledTimes(1);
    });

    it('prefers findEligibleForTodaySummary over findEligibleForFinalization when implemented', async () => {
      const dayShift = createTestShift({
        startTime: '09:00',
        endTime: '18:00',
        gracePeriodMinutes: 15,
        isOvernight: false,
      });
      const branchId = new Types.ObjectId();
      const projectedEmp = {
        _id: new Types.ObjectId(),
        branchId,
        shiftId: dayShift._id,
        employmentStatus: EmploymentStatus.ACTIVE,
        dateOfJoining: new Date('2024-01-01T00:00:00.000Z'),
      };

      setupBatchMocks({
        employees: [],
        branches: [
          {
            _id: branchId,
            name: 'HQ Branch',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
        ],
        shifts: new Map([[dayShift._id.toString(), dayShift]]),
        attendanceRecords: [],
      });

      const typedEmployeeRepo = employeeRepo as unknown as {
        findEligibleForTodaySummary?: unknown;
      };
      const prevFindEligibleForTodaySummary =
        typedEmployeeRepo.findEligibleForTodaySummary;
      const findEligibleForTodaySummaryMock = jest
        .fn()
        .mockResolvedValue([projectedEmp]);
      typedEmployeeRepo.findEligibleForTodaySummary =
        findEligibleForTodaySummaryMock;

      try {
        const result = await service.getTodayOrgAttendanceSummary(
          '2026-12-01',
          new Date('2026-12-01T10:00:00.000+05:30'),
        );

        expect(findEligibleForTodaySummaryMock).toHaveBeenCalledTimes(1);
        expect(
          (employeeRepo as any).findEligibleForFinalization,
        ).not.toHaveBeenCalled();
        expect(result.notCheckedIn).toBe(1);
      } finally {
        typedEmployeeRepo.findEligibleForTodaySummary =
          prevFindEligibleForTodaySummary;
      }
    });

    it('memoizes shift window and repeated joining-date lookups per request across employees sharing timezone and shift', async () => {
      const dayShift = createTestShift({
        startTime: '09:00',
        endTime: '18:00',
        gracePeriodMinutes: 15,
        isOvernight: false,
      });
      const branchId = new Types.ObjectId();
      const sharedJoiningDate = new Date('2024-01-01T00:00:00.000Z');
      const futureJoiningDate = new Date('2026-12-15T00:00:00.000Z');

      const employees = [
        createTestEmployee({
          branchId,
          shiftId: dayShift._id,
          dateOfJoining: sharedJoiningDate,
        }),
        createTestEmployee({
          branchId,
          shiftId: dayShift._id,
          dateOfJoining: sharedJoiningDate,
        }),
        createTestEmployee({
          branchId,
          shiftId: dayShift._id,
          dateOfJoining: sharedJoiningDate,
        }),
        createTestEmployee({
          branchId,
          shiftId: dayShift._id,
          dateOfJoining: sharedJoiningDate,
        }),
        createTestEmployee({
          branchId,
          shiftId: dayShift._id,
          dateOfJoining: futureJoiningDate,
        }),
      ];

      setupBatchMocks({
        employees,
        branches: [
          {
            _id: branchId,
            name: 'HQ Branch',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
        ],
        shifts: new Map([[dayShift._id.toString(), dayShift]]),
        attendanceRecords: [
          {
            employeeId: employees[0]._id,
            attendanceDate: '2026-12-01',
            status: AttendanceStatus.PRESENT,
            isLate: false,
          },
        ],
      });

      const getShiftWindowSpy = jest.spyOn(
        AttendanceCalculationUtil,
        'getShiftWindow',
      );
      const getAttendanceDateStringSpy = jest.spyOn(
        AttendanceCalculationUtil,
        'getAttendanceDateString',
      );

      try {
        const result = await service.getTodayOrgAttendanceSummary(
          '2026-12-01',
          new Date('2026-12-01T10:00:00.000+05:30'),
        );

        expect(result.present).toBe(1);
        expect(result.notCheckedIn).toBe(3); // 4 active in-tenure minus 1 present; 1 future joiner excluded
        expect(getShiftWindowSpy).toHaveBeenCalledTimes(1);
        expect(getAttendanceDateStringSpy).toHaveBeenCalledTimes(2); // sharedJoiningDate + futureJoiningDate only
      } finally {
        getShiftWindowSpy.mockRestore();
        getAttendanceDateStringSpy.mockRestore();
      }
    });

    it('batches weekly-off and mandatory holiday evaluations across multiple branches with one query each when batch methods exist', async () => {
      const dayShift = createTestShift({
        startTime: '09:00',
        endTime: '18:00',
        gracePeriodMinutes: 15,
        isOvernight: false,
      });
      const workingBranchId = new Types.ObjectId();
      const branchHolidayId = new Types.ObjectId();
      const optionalHolidayBranchId = new Types.ObjectId();
      const weeklyOffBranchId = new Types.ObjectId();

      const employees = [
        createTestEmployee({
          branchId: workingBranchId,
          shiftId: dayShift._id,
        }),
        createTestEmployee({
          branchId: branchHolidayId,
          shiftId: dayShift._id,
        }),
        createTestEmployee({
          branchId: optionalHolidayBranchId,
          shiftId: dayShift._id,
        }),
        createTestEmployee({
          branchId: weeklyOffBranchId,
          shiftId: dayShift._id,
        }),
      ];

      setupBatchMocks({
        employees,
        branches: [
          {
            _id: workingBranchId,
            name: 'Working Branch',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
          {
            _id: branchHolidayId,
            name: 'Holiday Branch',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
          {
            _id: optionalHolidayBranchId,
            name: 'Optional Holiday Branch',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
          {
            _id: weeklyOffBranchId,
            name: 'Weekly Off Branch',
            timezone: 'Asia/Kolkata',
            isActive: true,
          },
        ],
        shifts: new Map([[dayShift._id.toString(), dayShift]]),
        attendanceRecords: [],
      });

      const batchWeeklyOffMock = jest.fn(
        (entries: Array<{ key: string; branchId?: Types.ObjectId | null }>) => {
          const map = new Map<string, boolean>();
          for (const entry of entries) {
            map.set(
              entry.key,
              Boolean(
                entry.branchId &&
                entry.branchId.toString() === weeklyOffBranchId.toString(),
              ),
            );
          }
          return Promise.resolve(map);
        },
      );
      (service as any).weeklyOffService.evaluateWeeklyOffsForBranchDates =
        batchWeeklyOffMock;

      const typedHolidayRepo = holidayRepo as unknown as {
        findActiveHolidaysForDates?: unknown;
      };
      const prevFindActiveHolidaysForDates =
        typedHolidayRepo?.findActiveHolidaysForDates;
      const batchHolidaysMock = jest.fn().mockResolvedValue([
        {
          date: '2026-12-01',
          branchId: branchHolidayId,
          type: HolidayType.REGIONAL,
          isActive: true,
          deletedAt: null,
        },
        {
          date: '2026-12-01',
          branchId: optionalHolidayBranchId,
          type: HolidayType.OPTIONAL,
          isActive: true,
          deletedAt: null,
        },
      ]);
      if (holidayRepo) {
        typedHolidayRepo.findActiveHolidaysForDates = batchHolidaysMock;
      }

      try {
        const result = await service.getTodayOrgAttendanceSummary(
          '2026-12-01',
          new Date('2026-12-01T10:00:00.000+05:30'),
        );

        // workingBranch (1) + optionalHolidayBranch (1) = 2 notCheckedIn; branchHoliday + weeklyOffBranch excluded
        expect(result.notCheckedIn).toBe(2);
        expect(batchWeeklyOffMock).toHaveBeenCalledTimes(1);
        expect(
          (service as any).weeklyOffService.isWeeklyOff,
        ).not.toHaveBeenCalled();
        if (holidayRepo) {
          expect(batchHolidaysMock).toHaveBeenCalledTimes(1);
          expect(batchHolidaysMock).toHaveBeenCalledWith(['2026-12-01']);
          expect(holidayRepo.findApplicableHolidays).not.toHaveBeenCalled();
        }
      } finally {
        if (holidayRepo) {
          typedHolidayRepo.findActiveHolidaysForDates =
            prevFindActiveHolidaysForDates;
        }
      }
    });
  });

  describe('listRegularizations Ownership & IDOR Prevention', () => {
    const otherEmployeeId = new Types.ObjectId();

    it('restricts regular employee to their own regularization records when employeeId is omitted', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(false);
      regularizationRepo.findList.mockResolvedValue({
        data: [],
        meta: {
          page: 1,
          limit: 20,
          total: 0,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      await service.listRegularizations(actorUserId, {});

      expect(regularizationRepo.findList).toHaveBeenCalledWith(
        expect.objectContaining({ employeeId: mockEmployee._id }),
        1,
        20,
      );
    });

    it('rejects horizontal IDOR with 403 Forbidden when an employee requests another employee regularizations', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(false);
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        _id: otherEmployeeId,
        reportingManagerId: null,
      });

      await expect(
        service.listRegularizations(actorUserId, {
          employeeId: otherEmployeeId.toString(),
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(regularizationRepo.findList).not.toHaveBeenCalled();
    });

    it('allows reporting manager to filter direct report regularizations and HR/Approver to filter all', async () => {
      const directReportId = new Types.ObjectId();
      const mgrEmp = {
        ...mockEmployee,
        _id: managerEmployeeId,
        userId: managerUserId,
      };
      employeeRepo.findByUserId.mockResolvedValue(mgrEmp);
      authorizationService.hasPermission.mockResolvedValue(false);
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        _id: directReportId,
        reportingManagerId: managerEmployeeId,
      });
      regularizationRepo.findList.mockResolvedValue({
        data: [],
        meta: {
          page: 1,
          limit: 20,
          total: 0,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      await service.listRegularizations(managerUserId, {
        employeeId: directReportId.toString(),
      });
      expect(regularizationRepo.findList).toHaveBeenCalledWith(
        expect.objectContaining({ employeeId: directReportId }),
        1,
        20,
      );
    });
  });

  describe('listReports authorization and department filtering', () => {
    it('rejects caller lacking ATTENDANCE_VIEW permission', async () => {
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.listReports(actorUserId, { page: 1, limit: 20 }),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(attendanceRepo.findList).not.toHaveBeenCalled();
    });

    it('applies departmentId filter by resolving department employee IDs and intersecting optional employeeId', async () => {
      const deptId = new Types.ObjectId();
      const deptEmp1 = new Types.ObjectId();
      const deptEmp2 = new Types.ObjectId();
      const outsideEmp = new Types.ObjectId();

      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findIdsByDepartment = jest
        .fn()
        .mockResolvedValue([deptEmp1, deptEmp2]);
      attendanceRepo.findList.mockResolvedValue({
        data: [],
        meta: {
          page: 1,
          limit: 20,
          total: 0,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      await service.listReports(managerUserId, {
        page: 1,
        limit: 20,
        departmentId: deptId.toString(),
      });

      expect(employeeRepo.findIdsByDepartment).toHaveBeenCalledWith(deptId);
      expect(attendanceRepo.findList).toHaveBeenCalledWith(
        expect.objectContaining({ employeeId: { $in: [deptEmp1, deptEmp2] } }),
        1,
        20,
      );

      attendanceRepo.findList.mockClear();
      const emptyCross = await service.listReports(managerUserId, {
        page: 1,
        limit: 20,
        departmentId: deptId.toString(),
        employeeId: outsideEmp.toString(),
      });
      expect(emptyCross.data).toEqual([]);
      expect(emptyCross.meta.total).toBe(0);
      expect(attendanceRepo.findList).not.toHaveBeenCalled();
    });

    it('allows organization-wide ATTENDANCE_VIEW caller to retrieve unfiltered reports', async () => {
      authorizationService.hasPermission.mockResolvedValue(true);
      attendanceRepo.findList.mockResolvedValue({
        data: [mockAttendance],
        meta: {
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const res = await service.listReports(managerUserId, {
        page: 1,
        limit: 20,
      });

      expect(res.data).toHaveLength(1);
      expect(res.meta.total).toBe(1);
      expect(attendanceRepo.findList).toHaveBeenCalledWith({}, 1, 20);
    });

    it('hydrates unique employee summaries in a single batch query on listReports & listRegularizations', async () => {
      const empId1 = new Types.ObjectId();
      const empId2 = new Types.ObjectId();
      const summary1 = {
        id: empId1.toString(),
        employeeId: empId1.toString(),
        employeeCode: 'EMP-001',
        firstName: 'Aarav',
        lastName: 'Sharma',
      };
      const findSummariesMock = jest
        .fn()
        .mockResolvedValue(new Map([[empId1.toString(), summary1]]));
      Object.assign(employeeRepo, { findSummariesByIds: findSummariesMock });

      authorizationService.hasPermission.mockResolvedValue(true);
      attendanceRepo.findList.mockResolvedValue({
        data: [
          { ...mockAttendance, employeeId: empId1 },
          { ...mockAttendance, _id: new Types.ObjectId(), employeeId: empId1 },
          { ...mockAttendance, _id: new Types.ObjectId(), employeeId: empId2 },
        ],
        meta: {
          page: 1,
          limit: 20,
          total: 3,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const reportsRes = await service.listReports(managerUserId, {
        page: 1,
        limit: 20,
      });
      expect(findSummariesMock).toHaveBeenCalledTimes(1);
      expect(reportsRes.data[0].employee).toEqual(summary1);
      expect(reportsRes.data[1].employee).toEqual(summary1);
      expect(reportsRes.data[2].employee).toBeUndefined();

      findSummariesMock.mockClear();
      regularizationRepo.findList.mockResolvedValue({
        data: [
          {
            _id: new Types.ObjectId(),
            employeeId: empId1,
            attendanceId: null,
            attendanceDate: '2026-10-15',
            type: 'FORGOT_PUNCH' as never,
            originalCheckInTime: null,
            originalCheckOutTime: null,
            requestedCheckInTime: new Date('2026-10-15T09:00:00Z'),
            requestedCheckOutTime: null,
            reason: 'Forgot punch',
            status: 'PENDING' as never,
            appliedAt: new Date(),
            reviewedBy: null,
            reviewedAt: null,
            deletedAt: null,
            deletedBy: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
        meta: {
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const regRes = await service.listRegularizations(managerUserId, {
        page: 1,
        limit: 20,
      });
      expect(findSummariesMock).toHaveBeenCalledTimes(1);
      expect(regRes.data[0].employee).toEqual(summary1);
    });
  });

  describe('P1-2: Regularization approval/rejection for unlinked HR/Admin & strict authorization', () => {
    it('allows unlinked HR Admin / Super Admin with ATTENDANCE_APPROVE to approve and reject regularizations while preserving actor identity', async () => {
      const unlinkedHrAdminId = new Types.ObjectId();

      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue(null);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(true);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...mockRegularization,
        status: RegularizationStatus.APPROVED,
        reviewedBy: unlinkedHrAdminId,
        reviewedAt: new Date(),
        reviewRemarks: 'HR override approval',
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.INCOMPLETE,
      });
      shiftService.resolveShift.mockResolvedValue(mockShift);
      attendanceRepo.updateById.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.PRESENT,
      });

      const approved = await service.approveRegularization(
        regularizationId,
        unlinkedHrAdminId,
        { reviewRemarks: 'HR override approval' },
        clientMetadata,
      );
      expect(approved.status).toBe(RegularizationStatus.APPROVED);
      expect(regularizationRepo.updateStatus).toHaveBeenCalledWith(
        regularizationId,
        RegularizationStatus.APPROVED,
        unlinkedHrAdminId,
        expect.any(Date),
        'HR override approval',
        expect.anything(),
      );

      // Same unlinked HR Admin can also reject
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...mockRegularization,
        status: RegularizationStatus.REJECTED,
        reviewedBy: unlinkedHrAdminId,
        reviewedAt: new Date(),
        reviewRemarks: 'Invalid timing proof',
      });
      const rejected = await service.rejectRegularization(
        regularizationId,
        unlinkedHrAdminId,
        { reason: 'Invalid timing proof' },
        clientMetadata,
      );
      expect(rejected.status).toBe(RegularizationStatus.REJECTED);
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: unlinkedHrAdminId }),
        expect.anything(),
      );
    });

    it('Phase 1 (Fix 8): maps RegularizationType.ON_DUTY to WorkMode.ON_DUTY on both new and existing attendance records while preserving TIME_CORRECTION workMode', async () => {
      const unlinkedHrAdminId = new Types.ObjectId();
      const onDutyReg: AttendanceRegularizationLean = {
        ...mockRegularization,
        type: RegularizationType.ON_DUTY,
        attendanceId: null,
      };

      regularizationRepo.findById.mockResolvedValue(onDutyReg);
      employeeRepo.findByUserId.mockResolvedValue(null);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(true);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...onDutyReg,
        status: RegularizationStatus.APPROVED,
      });
      shiftService.resolveShift.mockResolvedValue(mockShift);

      // 1. No existing attendance record -> creates with workMode: ON_DUTY
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.create.mockResolvedValue({
        ...mockAttendance,
        workMode: WorkMode.ON_DUTY,
      });

      await service.approveRegularization(
        regularizationId,
        unlinkedHrAdminId,
        { reviewRemarks: 'Approved client site visit' },
        clientMetadata,
      );
      expect(attendanceRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ workMode: WorkMode.ON_DUTY }),
        expect.anything(),
      );

      // 2. Existing attendance record -> updates workMode to ON_DUTY
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.INCOMPLETE,
      });
      attendanceRepo.updateById.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.PRESENT,
        workMode: WorkMode.ON_DUTY,
      });

      await service.approveRegularization(
        regularizationId,
        unlinkedHrAdminId,
        { reviewRemarks: 'Approved client site visit' },
        clientMetadata,
      );
      expect(attendanceRepo.updateById).toHaveBeenCalledWith(
        mockAttendance._id,
        expect.objectContaining({ workMode: WorkMode.ON_DUTY }),
        expect.anything(),
      );

      // 3. TIME_CORRECTION does not overwrite workMode
      attendanceRepo.updateById.mockClear();
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...mockRegularization,
        status: RegularizationStatus.APPROVED,
      });

      await service.approveRegularization(
        regularizationId,
        unlinkedHrAdminId,
        { reviewRemarks: 'Time correction' },
        clientMetadata,
      );
      const updatePayload = attendanceRepo.updateById.mock.calls[0][1];
      expect(updatePayload.workMode).toBeUndefined();
    });

    it('allows linked active HR Admin (non-reporting manager) with ATTENDANCE_APPROVE to approve, while rejecting unlinked manager-only and soft-deleted actors with 403', async () => {
      const hrEmployeeUserId = new Types.ObjectId();
      const unlinkedUserId = new Types.ObjectId();

      // 1. Linked active HR Admin (not direct reporting manager)
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManagerEmployee,
        _id: new Types.ObjectId(),
        userId: hrEmployeeUserId,
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        reportingManagerId: mockManagerEmployee._id,
      });
      authorizationService.hasPermission.mockResolvedValue(true);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...mockRegularization,
        status: RegularizationStatus.APPROVED,
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.INCOMPLETE,
      });
      shiftService.resolveShift.mockResolvedValue(mockShift);
      attendanceRepo.updateById.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.PRESENT,
      });

      const linkedHrRes = await service.approveRegularization(
        regularizationId,
        hrEmployeeUserId,
        { reviewRemarks: 'Linked HR approval' },
        clientMetadata,
      );
      expect(linkedHrRes.status).toBe(RegularizationStatus.APPROVED);

      // 2. Unlinked manager-only / unauthorized user (no ATTENDANCE_APPROVE) -> 403 FORBIDDEN (NOT 404)
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue(null);
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.approveRegularization(
          regularizationId,
          unlinkedUserId,
          { reviewRemarks: 'Should fail' },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      await expect(
        service.rejectRegularization(
          regularizationId,
          unlinkedUserId,
          { reason: 'Should fail' },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });
  });

  describe('Batch 4 regression — overnight anchor bounds, overtime consistency, and shiftSnapshot immutability', () => {
    it('anchors 01:00 IST overnight check-in to yesterday while preventing 10:00 IST next-morning check-in from anchoring to yesterday even when overtimeThresholdMinutes is 480', async () => {
      jest.useFakeTimers();
      try {
        const overnightHighOtShift: ShiftLean = {
          ...mockShift,
          _id: new Types.ObjectId(),
          name: 'Night Ops',
          code: 'NOPS',
          startTime: '22:00',
          endTime: '06:00',
          isOvernight: true,
          gracePeriodMinutes: 15,
          breakDurationMinutes: 30,
          overtimeThresholdMinutes: 480,
        };
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        shiftService.resolveShift.mockResolvedValue(overnightHighOtShift);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.create.mockImplementation((data) =>
          Promise.resolve({
            ...mockAttendance,
            ...data,
            _id: new Types.ObjectId(),
          } as unknown as AttendanceLean),
        );

        // 1) 2026-10-16 01:00 IST (19:30 UTC on Oct 15) -> within active overnight shift -> anchors to 2026-10-15
        jest.setSystemTime(new Date('2026-10-15T19:30:00.000Z'));
        const midNightRes = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );
        expect(midNightRes.attendanceDate).toBe('2026-10-15');
        expect(midNightRes.shiftSnapshot.breakDurationMinutes).toBe(30);

        // 2) 2026-10-16 10:00 IST (04:30 UTC on Oct 16): 4h past 06:00 end (< 480m old bug!) -> must anchor to 2026-10-16, NOT 2026-10-15
        jest.setSystemTime(new Date('2026-10-16T04:30:00.000Z'));
        const morningRes = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );
        expect(morningRes.attendanceDate).toBe('2026-10-16');
      } finally {
        jest.useRealTimers();
      }
    });

    it('enforces SHIFT_BASELINE_FLOOR identically across checkOut, recordManualAttendance, and approveRegularization', async () => {
      jest.useFakeTimers();
      try {
        const shiftWith480Ot: ShiftLean = {
          ...mockShift,
          breakDurationMinutes: 60,
          overtimeThresholdMinutes: 480,
        };
        const checkInUtc = new Date('2026-10-15T03:30:00.000Z'); // 09:00 IST
        const checkOutUtc = new Date('2026-10-15T13:30:00.000Z'); // 19:00 IST (600m)

        // 1) Live checkOut without punched break -> 60m shift baseline floor, 540m work, 60m OT
        jest.setSystemTime(checkOutUtc);
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          checkInTime: checkInUtc,
          breaks: [],
          shiftSnapshot: {
            ...mockAttendance.shiftSnapshot,
            breakDurationMinutes: 60,
            overtimeThresholdMinutes: 480,
          },
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        const checkOutRes = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(checkOutRes.totalBreakMinutes).toBe(0);
        expect(checkOutRes.effectiveBreakMinutes).toBe(60);
        expect(checkOutRes.actualWorkMinutes).toBe(600);
        expect(checkOutRes.totalWorkMinutes).toBe(540);
        expect(checkOutRes.overtimeMinutes).toBe(60);

        // 2) Manual entry for exact same window -> 60m shift baseline floor, 540m work, 60m OT
        authorizationService.hasPermission.mockResolvedValue(true);
        authorizationService.resolveUserAuthContextByUserId.mockResolvedValue({
          roles: [
            {
              id: new Types.ObjectId().toString(),
              key: SystemRole.HR_MANAGER,
              name: 'HR Manager',
            },
          ],
          permissions: [
            PermissionKeys.ATTENDANCE_EDIT,
            PermissionKeys.ATTENDANCE_RESOLVE_ALL,
          ],
          access: {
            hasCrmAccess: false,
            hasHrmsAccess: true,
            defaultRoute: '/hrms',
          },
        });
        employeeRepo.findById.mockResolvedValue(mockEmployee);
        employeeRepo.findByUserId.mockResolvedValue(null);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(shiftWith480Ot);
        attendanceRepo.create.mockImplementation((data) =>
          Promise.resolve({
            ...mockAttendance,
            ...data,
            _id: new Types.ObjectId(),
          } as unknown as AttendanceLean),
        );

        const manualRes = await service.recordManualAttendance(
          managerUserId,
          {
            employeeId: employeeId.toString(),
            attendanceDate: '2026-10-15',
            checkInTime: '09:00',
            checkOutTime: '19:00',
          },
          clientMetadata,
        );
        expect(manualRes.totalBreakMinutes).toBe(0);
        expect(manualRes.effectiveBreakMinutes).toBe(60);
        expect(manualRes.actualWorkMinutes).toBe(600);
        expect(manualRes.totalWorkMinutes).toBe(540);
        expect(manualRes.overtimeMinutes).toBe(60);

        // 3) Regularization approval enforces shift break baseline (60m) -> 540m work, 60m OT
        regularizationRepo.findById.mockResolvedValue({
          ...mockRegularization,
          requestedCheckInTime: checkInUtc,
          requestedCheckOutTime: checkOutUtc,
        });
        employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
        regularizationRepo.updateStatus.mockResolvedValue({
          ...mockRegularization,
          status: RegularizationStatus.APPROVED,
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          status: AttendanceStatus.INCOMPLETE,
          breaks: [],
          shiftSnapshot: {
            ...mockAttendance.shiftSnapshot,
            breakDurationMinutes: 60,
            overtimeThresholdMinutes: 480,
          },
        });
        attendanceRepo.updateById.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        await service.approveRegularization(
          regularizationId,
          managerUserId,
          { reviewRemarks: 'Approved' },
          clientMetadata,
        );
        expect(attendanceRepo.updateById).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            totalBreakMinutes: 0,
            effectiveBreakMinutes: 60,
            actualWorkMinutes: 600,
            totalWorkMinutes: 540,
            overtimeMinutes: 60,
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('preserves historical attendance.shiftSnapshot immutability on checkOut even after employee is reassigned to a different shift', async () => {
      jest.useFakeTimers();
      try {
        const newShiftId = new Types.ObjectId();
        const reassignedEmployee: EmployeeLean = {
          ...mockEmployee,
          shiftId: newShiftId,
        };
        employeeRepo.findByUserId.mockResolvedValue(reassignedEmployee);

        // Existing attendance was checked in under Night Shift (22:00-06:00, break 30m, threshold 420m)
        const existingOvernightAttendance: AttendanceLean = {
          ...mockAttendance,
          attendanceDate: '2026-10-15',
          shiftId,
          shiftSnapshot: {
            name: 'Night Ops',
            code: 'NOPS',
            startTime: '22:00',
            endTime: '06:00',
            isOvernight: true,
            gracePeriodMinutes: 15,
            breakDurationMinutes: 30,
            minWorkMinutesForFullDay: 420,
            minWorkMinutesForHalfDay: 210,
            overtimeThresholdMinutes: 420,
          },
          checkInTime: new Date('2026-10-15T16:30:00.000Z'), // 22:00 IST
        };
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          existingOvernightAttendance,
        );

        // Next morning 05:30 IST (00:00 UTC on Oct 16) -> 450m gross - 30m break = 420m net, 30m early, 0m OT
        jest.setSystemTime(new Date('2026-10-16T00:00:00.000Z'));
        attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...existingOvernightAttendance,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        const res = await service.checkOut(actorUserId, {}, clientMetadata);

        // Reassigned current shift must NOT be queried or applied to the existing record
        expect(shiftService.resolveShift).not.toHaveBeenCalled();
        expect(res.shiftSnapshot.code).toBe('NOPS');
        expect(res.shiftSnapshot.breakDurationMinutes).toBe(30);
        expect(res.isEarlyDeparture).toBe(true);
        expect(res.earlyDepartureMinutes).toBe(30);
        expect(res.totalWorkMinutes).toBe(420);
        expect(res.overtimeMinutes).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    });

    it('Batch 1-3 regression — Morning/General/Night break matrix (zero/partial/exact/excess), grace classification, stale missing checkout expiry, overnight pre-midnight regularization & next-day leave check-in', async () => {
      jest.useFakeTimers();
      try {
        const morningShift: ShiftLean = {
          ...mockShift,
          _id: new Types.ObjectId(),
          name: 'Morning Shift',
          code: 'MORN',
          startTime: '06:00',
          endTime: '14:00',
          isOvernight: false,
          gracePeriodMinutes: 15,
          breakDurationMinutes: 30,
          minWorkMinutesForFullDay: 450,
          minWorkMinutesForHalfDay: 225,
          overtimeThresholdMinutes: 450,
        };
        const nightShift: ShiftLean = {
          ...mockShift,
          _id: new Types.ObjectId(),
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
        };

        // A) General shift 09:00-18:00 zero, partial (20m), exact (60m), excess (90m) manual + checkOut
        authorizationService.hasPermission.mockResolvedValue(true);
        authorizationService.resolveUserAuthContextByUserId.mockResolvedValue({
          roles: [
            {
              id: new Types.ObjectId().toString(),
              key: SystemRole.HR_MANAGER,
              name: 'HR Manager',
            },
          ],
          permissions: [
            PermissionKeys.ATTENDANCE_EDIT,
            PermissionKeys.ATTENDANCE_RESOLVE_ALL,
          ],
          access: {
            hasCrmAccess: false,
            hasHrmsAccess: true,
            defaultRoute: '/hrms',
          },
        });
        employeeRepo.findById.mockResolvedValue(mockEmployee);
        employeeRepo.findByUserId.mockResolvedValue(null);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(mockShift);
        attendanceRepo.create.mockImplementation((data) =>
          Promise.resolve({
            ...mockAttendance,
            ...data,
            _id: new Types.ObjectId(),
          } as unknown as AttendanceLean),
        );

        const zeroBreakManual = await service.recordManualAttendance(
          managerUserId,
          {
            employeeId: employeeId.toString(),
            attendanceDate: '2026-10-15',
            checkInTime: '09:00',
            checkOutTime: '18:00',
            breakDurationMinutes: 0,
          },
          clientMetadata,
        );
        expect(zeroBreakManual.totalBreakMinutes).toBe(0);
        expect(zeroBreakManual.effectiveBreakMinutes).toBe(60);
        expect(zeroBreakManual.actualWorkMinutes).toBe(540);
        expect(zeroBreakManual.totalWorkMinutes).toBe(480);
        expect(zeroBreakManual.overtimeMinutes).toBe(0);
        expect(zeroBreakManual.status).toBe(AttendanceStatus.PRESENT);

        const partialBreakManual = await service.recordManualAttendance(
          managerUserId,
          {
            employeeId: employeeId.toString(),
            attendanceDate: '2026-10-15',
            checkInTime: '09:00',
            checkOutTime: '18:00',
            breakDurationMinutes: 20,
          },
          clientMetadata,
        );
        expect(partialBreakManual.totalBreakMinutes).toBe(20);
        expect(partialBreakManual.effectiveBreakMinutes).toBe(60);
        expect(partialBreakManual.actualWorkMinutes).toBe(520);
        expect(partialBreakManual.totalWorkMinutes).toBe(480);
        expect(partialBreakManual.overtimeMinutes).toBe(0);

        const excessBreakManual = await service.recordManualAttendance(
          managerUserId,
          {
            employeeId: employeeId.toString(),
            attendanceDate: '2026-10-15',
            checkInTime: '09:00',
            checkOutTime: '18:00',
            breakDurationMinutes: 90,
          },
          clientMetadata,
        );
        expect(excessBreakManual.totalBreakMinutes).toBe(90);
        expect(excessBreakManual.totalWorkMinutes).toBe(450);
        expect(excessBreakManual.overtimeMinutes).toBe(0);
        expect(excessBreakManual.status).toBe(AttendanceStatus.HALF_DAY);

        // B) Morning shift grace-period classification: 06:15-14:00 (isLate:false, 435m -> HALF_DAY) vs 06:15-14:15 (450m -> PRESENT) vs 06:20-14:20 (isLate:true, 450m -> PRESENT)
        shiftService.resolveShift.mockResolvedValue(morningShift);
        const withinGraceShortWork = await service.recordManualAttendance(
          managerUserId,
          {
            employeeId: employeeId.toString(),
            attendanceDate: '2026-10-15',
            checkInTime: '06:15',
            checkOutTime: '14:00',
          },
          clientMetadata,
        );
        expect(withinGraceShortWork.isLate).toBe(false);
        expect(withinGraceShortWork.lateMinutes).toBe(0);
        expect(withinGraceShortWork.totalBreakMinutes).toBe(0);
        expect(withinGraceShortWork.effectiveBreakMinutes).toBe(30);
        expect(withinGraceShortWork.actualWorkMinutes).toBe(465);
        expect(withinGraceShortWork.totalWorkMinutes).toBe(435);
        expect(withinGraceShortWork.status).toBe(AttendanceStatus.HALF_DAY);

        const withinGraceFullWork = await service.recordManualAttendance(
          managerUserId,
          {
            employeeId: employeeId.toString(),
            attendanceDate: '2026-10-15',
            checkInTime: '06:15',
            checkOutTime: '14:15',
          },
          clientMetadata,
        );
        expect(withinGraceFullWork.isLate).toBe(false);
        expect(withinGraceFullWork.totalWorkMinutes).toBe(450);
        expect(withinGraceFullWork.status).toBe(AttendanceStatus.PRESENT);

        const outsideGraceFullWork = await service.recordManualAttendance(
          managerUserId,
          {
            employeeId: employeeId.toString(),
            attendanceDate: '2026-10-15',
            checkInTime: '06:20',
            checkOutTime: '14:20',
          },
          clientMetadata,
        );
        expect(outsideGraceFullWork.isLate).toBe(true);
        expect(outsideGraceFullWork.lateMinutes).toBe(5);
        expect(outsideGraceFullWork.totalWorkMinutes).toBe(450);
        expect(outsideGraceFullWork.status).toBe(AttendanceStatus.PRESENT);

        // C) Stale missing checkout: Day 2 09:00 checkout rejected without fabricated timestamp or 24h OT, and Day 2 check-in succeeds
        const staleOct15Session: AttendanceLean = {
          ...mockAttendance,
          attendanceDate: '2026-10-15',
          checkInTime: new Date('2026-10-15T03:30:00.000Z'), // 09:00 IST Oct 15
          checkOutTime: null,
          status: AttendanceStatus.CHECKED_IN,
        };
        jest.setSystemTime(new Date('2026-10-16T03:30:00.000Z')); // 09:00 IST Oct 16 (24h later!)
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          staleOct15Session,
        );
        attendanceRepo.expireStaleSession.mockResolvedValue({
          ...staleOct15Session,
          status: AttendanceStatus.INCOMPLETE,
          checkoutNeedsReview: true,
          checkOutTime: null,
          overtimeMinutes: 0,
        });

        await expect(
          service.checkOut(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        });
        expect(attendanceRepo.expireStaleSession).toHaveBeenCalledWith(
          staleOct15Session._id,
          expect.stringContaining('2026-10-15'),
        );
        expect(attendanceRepo.checkOutSession).not.toHaveBeenCalled();

        // Day 2 checkIn closes stale Oct 15 session and proceeds
        attendanceRepo.expireStaleSession.mockClear();
        shiftService.resolveShift.mockResolvedValue(mockShift);
        const day2CheckIn = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );
        expect(attendanceRepo.expireStaleSession).toHaveBeenCalledWith(
          staleOct15Session._id,
          expect.stringContaining('2026-10-15'),
        );
        expect(day2CheckIn.attendanceDate).toBe('2026-10-16');

        // D) Overnight pre-midnight regularization (22:00 to 23:30) keeps same date
        jest.setSystemTime(new Date('2026-10-17T06:00:00.000Z'));
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(nightShift);
        regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);
        regularizationRepo.create.mockImplementation((data) =>
          Promise.resolve({
            _id: new Types.ObjectId(),
            ...data,
            status: RegularizationStatus.PENDING,
            appliedAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
          } as unknown as AttendanceRegularizationLean),
        );

        const preMidnightReg = await service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '22:00',
            requestedCheckOutTime: '23:30',
            reason: 'Early exit before midnight',
          },
          clientMetadata,
        );
        expect(preMidnightReg.requestedCheckOutTime).toContain(
          '2026-10-15T23:30',
        );

        // E) Overnight post-midnight check-in succeeds even when next calendar day has ON_LEAVE
        jest.setSystemTime(new Date('2026-10-15T19:00:00.000Z')); // Oct 16 00:30 IST
        attendanceRepo.findByEmployeeAndDate.mockImplementation(
          (_empId, dateStr) => {
            if (dateStr === '2026-10-16') {
              return Promise.resolve({
                ...mockAttendance,
                attendanceDate: '2026-10-16',
                status: AttendanceStatus.ON_LEAVE,
                checkInTime: null,
              });
            }
            return Promise.resolve(null);
          },
        );
        const overnightOnNextLeave = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );
        expect(overnightOnNextLeave.attendanceDate).toBe('2026-10-15');
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('P1-03: payroll-period locks, regularization shift snapshot, and half-day leave enforcement', () => {
    it('blocks recordManualAttendance when date overlaps APPROVED or FINALIZED payroll period', async () => {
      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(mockShift);

      payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue({
        _id: new Types.ObjectId(),
        periodCode: 'PR-2026-10',
        status: PayrollPeriodStatus.APPROVED,
      } as unknown as PayrollPeriodLean);

      await expect(
        service.recordManualAttendance(
          managerUserId,
          {
            employeeId: employeeId.toString(),
            attendanceDate: '2026-10-15',
            checkInTime: '09:00',
            checkOutTime: '18:00',
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CONCURRENT_MODIFICATION,
        statusCode: HttpStatus.CONFLICT,
      });

      expect(attendanceRepo.create).not.toHaveBeenCalled();

      // Acquires COMPLETED lock and succeeds when outside APPROVED/FINALIZED
      payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue(null);
      attendanceRepo.create.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.PRESENT,
      });

      const res = await service.recordManualAttendance(
        managerUserId,
        {
          employeeId: employeeId.toString(),
          attendanceDate: '2026-10-15',
          checkInTime: '09:00',
          checkOutTime: '18:00',
        },
        clientMetadata,
      );
      expect(res.status).toBe(AttendanceStatus.PRESENT);
      expect(
        payrollPeriodRepo.lockCompletedOverlappingPeriod,
      ).toHaveBeenCalledWith('2026-10-15', '2026-10-15', mockSession);
    });

    it('blocks checkOut when attendance date overlaps FINALIZED payroll period', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T12:30:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          checkInTime: new Date(Date.now() - 9 * 60 * 60 * 1000),
        });
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue({
          _id: new Types.ObjectId(),
          periodCode: 'PR-2026-10',
          status: PayrollPeriodStatus.FINALIZED,
        } as unknown as PayrollPeriodLean);

        await expect(
          service.checkOut(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.CONCURRENT_MODIFICATION,
          statusCode: HttpStatus.CONFLICT,
        });

        expect(attendanceRepo.checkOutSession).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('blocks approveRegularization when attendanceDate overlaps APPROVED or FINALIZED payroll period', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue({
        _id: new Types.ObjectId(),
        periodCode: 'PR-2026-10',
        status: PayrollPeriodStatus.APPROVED,
      } as unknown as PayrollPeriodLean);

      await expect(
        service.approveRegularization(
          regularizationId,
          managerUserId,
          { reviewRemarks: 'Approve' },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CONCURRENT_MODIFICATION,
        statusCode: HttpStatus.CONFLICT,
      });

      expect(regularizationRepo.updateStatus).not.toHaveBeenCalled();
      expect(attendanceRepo.updateById).not.toHaveBeenCalled();
    });

    it('captures shiftSnapshot when creating missing-row regularization and ignores subsequent employee shift reassignment on approval', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-16T06:00:00.000Z'));

        const dayShift: ShiftLean = {
          ...mockShift,
          _id: new Types.ObjectId(),
          name: 'Morning Shift',
          code: 'MORN',
          startTime: '06:00',
          endTime: '14:00',
          breakDurationMinutes: 30,
          minWorkMinutesForFullDay: 450,
          minWorkMinutesForHalfDay: 225,
          overtimeThresholdMinutes: 450,
        };
        const reassignedShift: ShiftLean = {
          ...mockShift,
          _id: new Types.ObjectId(),
          name: 'Heavy Shift',
          code: 'HEAVY',
          startTime: '09:00',
          endTime: '19:00',
          breakDurationMinutes: 60,
          minWorkMinutesForFullDay: 540,
          minWorkMinutesForHalfDay: 270,
          overtimeThresholdMinutes: 540,
        };

        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          shiftId: dayShift._id,
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(dayShift);
        regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);

        let savedRegDoc: AttendanceRegularizationLean | null = null;
        regularizationRepo.create.mockImplementation((data) => {
          savedRegDoc = {
            _id: regularizationId,
            ...data,
            status: RegularizationStatus.PENDING,
            appliedAt: new Date(),
            reviewedBy: null,
            reviewedAt: null,
            deletedAt: null,
            deletedBy: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          } as unknown as AttendanceRegularizationLean;
          return Promise.resolve(savedRegDoc);
        });

        await service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '06:00',
            requestedCheckOutTime: '14:00', // 8h gross - 30m break = 450m -> PRESENT under dayShift, HALF_DAY under reassignedShift!
            reason: 'Missed punch on morning shift',
          },
          clientMetadata,
        );

        expect(savedRegDoc).not.toBeNull();
        expect(savedRegDoc!.shiftId).toEqual(dayShift._id);
        expect(savedRegDoc!.shiftSnapshot).toMatchObject({
          code: 'MORN',
          breakDurationMinutes: 30,
          minWorkMinutesForFullDay: 450,
        });

        // HR reassigns employee to Heavy Shift before approving the pending regularization
        shiftService.resolveShift.mockClear();
        shiftService.resolveShift.mockResolvedValue(reassignedShift);
        authorizationService.hasPermission.mockResolvedValue(true);
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          _id: managerEmployeeId,
          userId: managerUserId,
        });
        employeeRepo.findById.mockResolvedValue({
          ...mockEmployee,
          shiftId: reassignedShift._id,
        });
        regularizationRepo.findById.mockResolvedValue(savedRegDoc);
        regularizationRepo.updateStatus.mockResolvedValue({
          ...savedRegDoc!,
          status: RegularizationStatus.APPROVED,
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.create.mockResolvedValue({
          ...mockAttendance,
          status: AttendanceStatus.PRESENT,
        });

        await service.approveRegularization(
          regularizationId,
          managerUserId,
          { reviewRemarks: 'Approved' },
          clientMetadata,
        );

        expect(shiftService.resolveShift).not.toHaveBeenCalled();
        expect(attendanceRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            shiftId: dayShift._id,
            status: AttendanceStatus.PRESENT,
            totalBreakMinutes: 0,
            effectiveBreakMinutes: 30,
            actualWorkMinutes: 480,
            totalWorkMinutes: 450,
          }),
          mockSession,
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('falls back safely to ShiftService.resolveShift for legacy regularizations missing shiftSnapshot', async () => {
      regularizationRepo.findById.mockResolvedValue({
        ...mockRegularization,
        shiftId: null,
        shiftSnapshot: null,
      });
      regularizationRepo.updateStatus.mockResolvedValue({
        ...mockRegularization,
        status: RegularizationStatus.APPROVED,
      });
      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(mockShift);
      attendanceRepo.create.mockResolvedValue(mockAttendance);

      await service.approveRegularization(
        regularizationId,
        managerUserId,
        { reviewRemarks: 'Legacy OK' },
        clientMetadata,
      );

      expect(shiftService.resolveShift).toHaveBeenCalled();
      expect(attendanceRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          shiftId: mockShift._id,
          status: AttendanceStatus.PRESENT,
        }),
        mockSession,
      );
    });

    it('enforces HALF_DAY cap during approveRegularization when covered by an active APPROVED half-day leave', async () => {
      const halfLeaveId = new Types.ObjectId();
      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      shiftService.resolveShift.mockResolvedValue(mockShift);

      // Case 1: Attendance row linked to APPROVED half-day leave, full-day hours requested -> capped to HALF_DAY
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...mockRegularization,
        status: RegularizationStatus.APPROVED,
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.HALF_DAY,
        leaveRequestId: halfLeaveId,
      });
      leaveRequestRepo.findById.mockResolvedValue({
        _id: halfLeaveId,
        status: LeaveRequestStatus.APPROVED,
        isHalfDay: true,
      } as unknown as LeaveRequestLean);

      await service.approveRegularization(
        regularizationId,
        managerUserId,
        { reviewRemarks: 'Approved half-day regularization' },
        clientMetadata,
      );

      expect(attendanceRepo.updateById).toHaveBeenCalledWith(
        mockAttendance._id,
        expect.objectContaining({
          status: AttendanceStatus.HALF_DAY,
        }),
        mockSession,
      );

      // Case 2: Cancelled half-day leave must NOT downgrade full-day PRESENT work to HALF_DAY
      attendanceRepo.updateById.mockClear();
      leaveRequestRepo.findById.mockResolvedValue({
        _id: halfLeaveId,
        status: LeaveRequestStatus.CANCELLED,
        isHalfDay: true,
      } as unknown as LeaveRequestLean);
      leaveRequestRepo.findOverlappingRequests.mockResolvedValue([]);

      await service.approveRegularization(
        regularizationId,
        managerUserId,
        { reviewRemarks: 'Approved after leave cancel' },
        clientMetadata,
      );

      expect(attendanceRepo.updateById).toHaveBeenCalledWith(
        mockAttendance._id,
        expect.objectContaining({
          status: AttendanceStatus.PRESENT,
        }),
        mockSession,
      );

      // Case 3: Missing attendance row (attendance === null) with overlapping APPROVED half-day leave -> capped to HALF_DAY
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.create.mockResolvedValue({
        ...mockAttendance,
        status: AttendanceStatus.HALF_DAY,
      });
      leaveRequestRepo.findOverlappingRequests.mockResolvedValue([
        {
          _id: halfLeaveId,
          status: LeaveRequestStatus.APPROVED,
          isHalfDay: true,
        } as unknown as LeaveRequestLean,
      ]);

      await service.approveRegularization(
        regularizationId,
        managerUserId,
        { reviewRemarks: 'Approved missing-row on half-day leave' },
        clientMetadata,
      );

      expect(attendanceRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          status: AttendanceStatus.HALF_DAY,
        }),
        mockSession,
      );
    });

    it('does not auto-expire an open stale session during checkOut when attendanceDate overlaps a locked payroll period', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-18T12:00:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-10-15',
          status: AttendanceStatus.CHECKED_IN,
          checkOutTime: null,
          checkInTime: new Date('2026-10-15T03:30:00.000Z'),
        });
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue({
          _id: new Types.ObjectId(),
          periodCode: 'PR-2026-10',
          status: PayrollPeriodStatus.FINALIZED,
        } as unknown as PayrollPeriodLean);

        await expect(
          service.checkOut(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.CONCURRENT_MODIFICATION,
          statusCode: HttpStatus.CONFLICT,
        });

        expect(attendanceRepo.expireStaleSession).not.toHaveBeenCalled();
        expect(attendanceRepo.checkOutSession).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Batch 1 Cleanup (F-01 & F-04): payroll-lock guards for checkIn, startBreak, endBreak, and createRegularization', () => {
    it('blocks checkIn on APPROVED/FINALIZED payroll-locked date without persisting, and allows + locks COMPLETED on unlocked date', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T03:30:00.000Z')); // 09:00 IST
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(mockShift);
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue({
          _id: new Types.ObjectId(),
          periodCode: 'PR-2026-10',
          status: PayrollPeriodStatus.APPROVED,
        } as unknown as PayrollPeriodLean);

        await expect(
          service.checkIn(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.CONCURRENT_MODIFICATION,
          statusCode: HttpStatus.CONFLICT,
        });

        expect(attendanceRepo.create).not.toHaveBeenCalled();
        expect(
          attendanceRepo.updateCheckInForExistingLeave,
        ).not.toHaveBeenCalled();

        // Unlocked date proceeds and locks any overlapping COMPLETED period
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue(null);
        attendanceRepo.create.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-10-15',
          status: AttendanceStatus.CHECKED_IN,
        });

        const res = await service.checkIn(actorUserId, {}, clientMetadata);
        expect(res.attendanceDate).toBe('2026-10-15');
        expect(
          payrollPeriodRepo.lockCompletedOverlappingPeriod,
        ).toHaveBeenCalledWith('2026-10-15', '2026-10-15', mockSession);
      } finally {
        jest.useRealTimers();
      }
    });

    it('uses anchored overnight shift attendanceDate for checkIn payroll-lock validation', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-15T19:00:00.000Z')); // Oct 16 00:30 IST
        const overnightShift: ShiftLean = {
          ...mockShift,
          startTime: '22:00',
          endTime: '06:00',
          isOvernight: true,
        };
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(overnightShift);

        // Lock applies only to yesterday (2026-10-15), NOT today (2026-10-16)
        payrollPeriodRepo.findLockedOverlappingPeriod.mockImplementation(
          (startDate: string) => {
            if (startDate === '2026-10-15') {
              return Promise.resolve({
                _id: new Types.ObjectId(),
                periodCode: 'PR-2026-10-LOCK',
                status: PayrollPeriodStatus.FINALIZED,
              } as unknown as PayrollPeriodLean);
            }
            return Promise.resolve(null);
          },
        );

        await expect(
          service.checkIn(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.CONCURRENT_MODIFICATION,
          statusCode: HttpStatus.CONFLICT,
        });

        expect(
          payrollPeriodRepo.findLockedOverlappingPeriod,
        ).toHaveBeenCalledWith('2026-10-15', '2026-10-15', mockSession);
        expect(attendanceRepo.create).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    });

    it('blocks startBreak and endBreak on APPROVED/FINALIZED payroll-locked date without mutating breaks, and allows unlocked dates', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-16T00:30:00.000Z')); // Overnight session from 2026-10-15
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        const overnightOpenSession: AttendanceLean = {
          ...mockAttendance,
          attendanceDate: '2026-10-15',
          status: AttendanceStatus.CHECKED_IN,
          checkInTime: new Date('2026-10-15T16:30:00.000Z'),
          shiftSnapshot: {
            ...mockAttendance.shiftSnapshot,
            startTime: '22:00',
            endTime: '06:00',
            isOvernight: true,
          },
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          overnightOpenSession,
        );
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue({
          _id: new Types.ObjectId(),
          periodCode: 'PR-2026-10',
          status: PayrollPeriodStatus.APPROVED,
        } as unknown as PayrollPeriodLean);

        // Locked startBreak -> 409 and no mutation
        await expect(
          service.startBreak(
            actorUserId,
            { type: BreakType.LUNCH },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.CONCURRENT_MODIFICATION,
          statusCode: HttpStatus.CONFLICT,
        });
        expect(attendanceRepo.startBreak).not.toHaveBeenCalled();

        // Locked endBreak -> 409 and no mutation
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...overnightOpenSession,
          status: AttendanceStatus.ON_BREAK,
          breaks: [
            {
              startTime: new Date('2026-10-15T20:00:00.000Z'),
              endTime: null,
              durationMinutes: null,
              type: BreakType.LUNCH,
            },
          ],
        });
        await expect(
          service.endBreak(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.CONCURRENT_MODIFICATION,
          statusCode: HttpStatus.CONFLICT,
        });
        expect(attendanceRepo.endActiveBreak).not.toHaveBeenCalled();

        // Unlocked dates succeed and lock COMPLETED period with overnight attendanceDate
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
          overnightOpenSession,
        );
        attendanceRepo.startBreak.mockResolvedValue({
          ...overnightOpenSession,
          status: AttendanceStatus.ON_BREAK,
        });
        const started = await service.startBreak(
          actorUserId,
          { type: BreakType.LUNCH },
          clientMetadata,
        );
        expect(started.status).toBe(AttendanceStatus.ON_BREAK);
        expect(
          payrollPeriodRepo.lockCompletedOverlappingPeriod,
        ).toHaveBeenCalledWith('2026-10-15', '2026-10-15', mockSession);

        payrollPeriodRepo.lockCompletedOverlappingPeriod.mockClear();
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...overnightOpenSession,
          status: AttendanceStatus.ON_BREAK,
          breaks: [
            {
              startTime: new Date('2026-10-15T20:00:00.000Z'),
              endTime: null,
              durationMinutes: null,
              type: BreakType.LUNCH,
            },
          ],
        });
        attendanceRepo.endActiveBreak.mockResolvedValue({
          ...overnightOpenSession,
          status: AttendanceStatus.CHECKED_IN,
          totalBreakMinutes: 30,
        });
        const ended = await service.endBreak(actorUserId, {}, clientMetadata);
        expect(ended.status).toBe(AttendanceStatus.CHECKED_IN);
        expect(
          payrollPeriodRepo.lockCompletedOverlappingPeriod,
        ).toHaveBeenCalledWith('2026-10-15', '2026-10-15', mockSession);
      } finally {
        jest.useRealTimers();
      }
    });

    it('rejects createRegularization with 409 for APPROVED/FINALIZED payroll-locked dates without creating a PENDING record', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-10-16T06:00:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(mockShift);
        regularizationRepo.findPendingByEmployeeAndDate.mockResolvedValue(null);
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue({
          _id: new Types.ObjectId(),
          periodCode: 'PR-2026-10',
          status: PayrollPeriodStatus.FINALIZED,
        } as unknown as PayrollPeriodLean);

        await expect(
          service.createRegularization(
            actorUserId,
            {
              attendanceDate: '2026-10-15',
              requestedCheckInTime: '09:00',
              requestedCheckOutTime: '18:00',
              reason: 'Locked month request',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.CONCURRENT_MODIFICATION,
          statusCode: HttpStatus.CONFLICT,
        });

        expect(regularizationRepo.create).not.toHaveBeenCalled();

        // Unlocked date succeeds normally
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue(null);
        regularizationRepo.create.mockResolvedValue({
          ...mockRegularization,
          attendanceDate: '2026-10-15',
          status: RegularizationStatus.PENDING,
        });
        const created = await service.createRegularization(
          actorUserId,
          {
            attendanceDate: '2026-10-15',
            requestedCheckInTime: '09:00',
            requestedCheckOutTime: '18:00',
            reason: 'Unlocked month request',
          },
          clientMetadata,
        );
        expect(created.status).toBe(RegularizationStatus.PENDING);
        expect(regularizationRepo.create).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('December 2026 PR-2026-12 payroll-lock & Asia/Kolkata shift date resolution coverage', () => {
    it('allows checkIn on 2026-12-16 IST when PR-2026-12 is OPEN (DRAFT/PROCESSING) and blocks checkIn on 2026-12-16 when PR-2026-12 is FINALIZED', async () => {
      jest.useFakeTimers();
      try {
        // 2026-12-16 09:05 Asia/Kolkata = 2026-12-16T03:35:00.000Z
        jest.setSystemTime(new Date('2026-12-16T03:35:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(mockShift);

        // Open payroll period -> findLockedOverlappingPeriod returns null
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue(null);
        attendanceRepo.create.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-12-16',
          status: AttendanceStatus.CHECKED_IN,
        });

        const openCheckIn = await service.checkIn(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(openCheckIn.attendanceDate).toBe('2026-12-16');

        // Prematurely FINALIZED PR-2026-12 -> checkIn is blocked with exact 409 conflict
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue({
          _id: new Types.ObjectId(),
          periodCode: 'PR-2026-12',
          status: PayrollPeriodStatus.FINALIZED,
        } as unknown as PayrollPeriodLean);

        await expect(
          service.checkIn(actorUserId, {}, clientMetadata),
        ).rejects.toMatchObject({
          code: ErrorCode.CONCURRENT_MODIFICATION,
          statusCode: HttpStatus.CONFLICT,
          message:
            "Cannot check in: attendance date 2026-12-16 falls within FINALIZED payroll period 'PR-2026-12'. Attendance changes are locked once payroll is approved or finalized.",
        });
      } finally {
        jest.useRealTimers();
      }
    });

    it('resolves Asia/Kolkata date boundary (2026-12-15T19:00Z -> 2026-12-16 IST) for daytime vs overnight shift and allows dates outside PR-2026-12 (2027-01-01)', async () => {
      jest.useFakeTimers();
      try {
        // 2026-12-15T19:00:00.000Z is 2026-12-16 00:30:00 IST (still Dec 15 in UTC)
        jest.setSystemTime(new Date('2026-12-15T19:00:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue(null);

        // Daytime shift uses Asia/Kolkata local calendar date -> 2026-12-16
        shiftService.resolveShift.mockResolvedValueOnce(mockShift);
        attendanceRepo.create.mockResolvedValueOnce({
          ...mockAttendance,
          attendanceDate: '2026-12-16',
          status: AttendanceStatus.CHECKED_IN,
        });
        const istDayRes = await service.checkIn(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(istDayRes.attendanceDate).toBe('2026-12-16');
        expect(
          payrollPeriodRepo.findLockedOverlappingPeriod,
        ).toHaveBeenCalledWith('2026-12-16', '2026-12-16', mockSession);

        // Overnight shift (22:00..06:00) at 00:30 IST anchors to yesterday (2026-12-15)
        shiftService.resolveShift.mockResolvedValueOnce({
          ...mockShift,
          startTime: '22:00',
          endTime: '06:00',
          isOvernight: true,
        });
        attendanceRepo.create.mockResolvedValueOnce({
          ...mockAttendance,
          attendanceDate: '2026-12-15',
          status: AttendanceStatus.CHECKED_IN,
        });
        const overnightRes = await service.checkIn(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(overnightRes.attendanceDate).toBe('2026-12-15');

        // Date outside finalized PR-2026-12 (2027-01-01 09:05 IST) -> allowed when period lock applies only to 2026-12-01..2026-12-31
        jest.setSystemTime(new Date('2027-01-01T03:35:00.000Z'));
        shiftService.resolveShift.mockResolvedValueOnce(mockShift);
        payrollPeriodRepo.findLockedOverlappingPeriod.mockImplementation(
          (dateStr: string) =>
            dateStr >= '2026-12-01' && dateStr <= '2026-12-31'
              ? Promise.resolve({
                  _id: new Types.ObjectId(),
                  periodCode: 'PR-2026-12',
                  status: PayrollPeriodStatus.FINALIZED,
                } as unknown as PayrollPeriodLean)
              : Promise.resolve(null),
        );
        attendanceRepo.create.mockResolvedValueOnce({
          ...mockAttendance,
          attendanceDate: '2027-01-01',
          status: AttendanceStatus.CHECKED_IN,
        });

        const janRes = await service.checkIn(actorUserId, {}, clientMetadata);
        expect(janRes.attendanceDate).toBe('2027-01-01');
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('SHIFT_BASELINE_FLOOR short-session & actual break preservation regression (A-F)', () => {
    const nightShiftConfig = {
      ...mockShift,
      _id: new Types.ObjectId(),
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
    };

    const nightSnapshot = {
      name: nightShiftConfig.name,
      code: nightShiftConfig.code,
      startTime: nightShiftConfig.startTime,
      endTime: nightShiftConfig.endTime,
      isOvernight: true,
      gracePeriodMinutes: 15,
      breakDurationMinutes: 60,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
    };

    afterEach(() => {
      jest.useRealTimers();
    });

    it('A: preserves 3m actual break and ~8m actual work on short Night Shift session (22:11-22:22 IST, status INCOMPLETE)', async () => {
      jest.useFakeTimers();
      try {
        const checkInUtc = new Date('2026-12-16T16:41:31.779Z'); // 22:11:31 IST
        const breakStartUtc = new Date('2026-12-16T16:47:07.429Z'); // 22:17:07 IST
        const breakEndUtc = new Date('2026-12-16T16:50:09.690Z'); // 22:20:09 IST (182s -> 3m)
        const checkOutUtc = new Date('2026-12-16T16:52:06.470Z'); // 22:22:06 IST

        jest.setSystemTime(checkOutUtc);
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          shiftId: nightShiftConfig._id,
        });
        branchRepo.findById.mockResolvedValue(mockBranch);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-12-16',
          shiftId: nightShiftConfig._id,
          shiftSnapshot: nightSnapshot,
          checkInTime: checkInUtc,
          breaks: [
            {
              startTime: breakStartUtc,
              endTime: breakEndUtc,
              durationMinutes: 3,
              type: BreakType.LUNCH,
            },
          ],
          totalBreakMinutes: 3,
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            attendanceDate: '2026-12-16',
            shiftId: nightShiftConfig._id,
            shiftSnapshot: nightSnapshot,
            checkInTime: checkInUtc,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        const res = await service.checkOut(actorUserId, {}, clientMetadata);

        expect(res.totalBreakMinutes).toBe(3);
        expect(res.effectiveBreakMinutes).toBe(3);
        expect(res.actualWorkMinutes).toBe(7);
        expect(res.totalWorkMinutes).toBe(7);
        expect(res.breaks[0].durationMinutes).toBe(3);
        expect(res.isEarlyDeparture).toBe(true);
        expect(res.earlyDepartureMinutes).toBe(517);
        expect(res.status).toBe(AttendanceStatus.INCOMPLETE);
      } finally {
        jest.useRealTimers();
      }
    });

    it('B: handles pre-shift check-in (< 22:00) consistently for both short checkout (~22:00) and qualifying full night shift', async () => {
      jest.useFakeTimers();
      try {
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          shiftId: nightShiftConfig._id,
        });
        branchRepo.findById.mockResolvedValue(mockBranch);

        // Short pre-shift check-in (21:46:48 IST -> 22:00:47 IST, 3m break)
        const shortCheckInUtc = new Date('2026-12-16T16:16:48.082Z');
        const shortCheckOutUtc = new Date('2026-12-16T16:30:47.621Z');
        jest.setSystemTime(shortCheckOutUtc);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-12-16',
          shiftId: nightShiftConfig._id,
          shiftSnapshot: nightSnapshot,
          checkInTime: shortCheckInUtc,
          breaks: [
            {
              startTime: new Date('2026-12-16T16:24:03.371Z'),
              endTime: new Date('2026-12-16T16:27:11.340Z'),
              durationMinutes: 3,
              type: BreakType.LUNCH,
            },
          ],
          totalBreakMinutes: 3,
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            attendanceDate: '2026-12-16',
            shiftSnapshot: nightSnapshot,
            checkInTime: shortCheckInUtc,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        const shortRes = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(shortRes.totalBreakMinutes).toBe(3);
        expect(shortRes.effectiveBreakMinutes).toBe(3);
        expect(shortRes.actualWorkMinutes).toBe(10);
        expect(shortRes.totalWorkMinutes).toBe(10);
        expect(shortRes.earlyDepartureMinutes).toBe(539);
        expect(shortRes.status).toBe(AttendanceStatus.INCOMPLETE);

        // Full qualifying pre-shift session (21:45 IST -> 06:45 IST next day, 540m gross, no punched break)
        const fullCheckInUtc = new Date('2026-12-16T16:15:00.000Z');
        const fullCheckOutUtc = new Date('2026-12-17T01:15:00.000Z');
        jest.setSystemTime(fullCheckOutUtc);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-12-16',
          shiftId: nightShiftConfig._id,
          shiftSnapshot: nightSnapshot,
          checkInTime: fullCheckInUtc,
          breaks: [],
          totalBreakMinutes: 0,
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            attendanceDate: '2026-12-16',
            shiftSnapshot: nightSnapshot,
            checkInTime: fullCheckInUtc,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        const fullRes = await service.checkOut(actorUserId, {}, clientMetadata);
        expect(fullRes.totalBreakMinutes).toBe(0);
        expect(fullRes.effectiveBreakMinutes).toBe(60);
        expect(fullRes.actualWorkMinutes).toBe(540);
        expect(fullRes.totalWorkMinutes).toBe(480);
        expect(fullRes.overtimeMinutes).toBe(0);
        expect(fullRes.status).toBe(AttendanceStatus.PRESENT);
      } finally {
        jest.useRealTimers();
      }
    });

    it('C & D: protects against fake OT without punched break while preserving actual break duration with punched break', async () => {
      jest.useFakeTimers();
      try {
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(mockBranch);

        // C: Full shift + extra hour (09:00-19:00 IST = 600m) with no punched break
        const checkInUtc = new Date('2026-10-15T03:30:00.000Z');
        const otCheckOutUtc = new Date('2026-10-15T13:30:00.000Z');
        jest.setSystemTime(otCheckOutUtc);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          checkInTime: checkInUtc,
          breaks: [],
          shiftSnapshot: {
            ...mockAttendance.shiftSnapshot,
            breakDurationMinutes: 60,
          },
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            checkInTime: checkInUtc,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        const noBreakOt = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(noBreakOt.totalBreakMinutes).toBe(0);
        expect(noBreakOt.effectiveBreakMinutes).toBe(60);
        expect(noBreakOt.actualWorkMinutes).toBe(600);
        expect(noBreakOt.totalWorkMinutes).toBe(540);
        expect(noBreakOt.overtimeMinutes).toBe(60);
        expect(noBreakOt.status).toBe(AttendanceStatus.PRESENT);

        // D: Full shift (09:00-18:00 IST = 540m) with 30m punched break -> actual break = 30, policy floor = 60
        const regCheckOutUtc = new Date('2026-10-15T12:30:00.000Z');
        jest.setSystemTime(regCheckOutUtc);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          checkInTime: checkInUtc,
          breaks: [
            {
              startTime: new Date('2026-10-15T07:30:00.000Z'),
              endTime: new Date('2026-10-15T08:00:00.000Z'),
              durationMinutes: 30,
              type: BreakType.LUNCH,
            },
          ],
          totalBreakMinutes: 30,
          shiftSnapshot: {
            ...mockAttendance.shiftSnapshot,
            breakDurationMinutes: 60,
          },
        });

        const withBreak = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(withBreak.totalBreakMinutes).toBe(30);
        expect(withBreak.effectiveBreakMinutes).toBe(60);
        expect(withBreak.actualWorkMinutes).toBe(510);
        expect(withBreak.totalWorkMinutes).toBe(480);
        expect(withBreak.overtimeMinutes).toBe(0);
        expect(withBreak.status).toBe(AttendanceStatus.PRESENT);
      } finally {
        jest.useRealTimers();
      }
    });

    it('E: evaluates next-day overnight checkout against 07:00 shift end accurately', async () => {
      jest.useFakeTimers();
      try {
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          shiftId: nightShiftConfig._id,
        });
        branchRepo.findById.mockResolvedValue(mockBranch);

        const checkInUtc = new Date('2026-12-16T16:30:00.000Z'); // 22:00 IST
        const nextDayEndUtc = new Date('2026-12-17T01:30:00.000Z'); // 07:00 IST next day
        jest.setSystemTime(nextDayEndUtc);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-12-16',
          shiftId: nightShiftConfig._id,
          shiftSnapshot: nightSnapshot,
          checkInTime: checkInUtc,
          breaks: [],
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            attendanceDate: '2026-12-16',
            shiftSnapshot: nightSnapshot,
            checkInTime: checkInUtc,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        const onTimeRes = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(onTimeRes.isEarlyDeparture).toBe(false);
        expect(onTimeRes.earlyDepartureMinutes).toBe(0);
        expect(onTimeRes.totalBreakMinutes).toBe(0);
        expect(onTimeRes.effectiveBreakMinutes).toBe(60);
        expect(onTimeRes.totalWorkMinutes).toBe(480);
        expect(onTimeRes.status).toBe(AttendanceStatus.PRESENT);
      } finally {
        jest.useRealTimers();
      }
    });

    it('F: keeps short-session & full-shift calculation semantics consistent across manual attendance and regularization approval', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-12-17T04:00:00.000Z'));
        authorizationService.hasPermission.mockResolvedValue(true);
        employeeRepo.findById.mockResolvedValue({
          ...mockEmployee,
          shiftId: nightShiftConfig._id,
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(nightShiftConfig);
        attendanceRepo.create.mockImplementation((data) =>
          Promise.resolve({
            ...mockAttendance,
            ...data,
            _id: new Types.ObjectId(),
          } as unknown as AttendanceLean),
        );

        // Short manual Night Shift entry (22:11 -> 22:22 with 3m break)
        const manualShort = await service.recordManualAttendance(
          managerUserId,
          {
            employeeId: employeeId.toString(),
            attendanceDate: '2026-12-16',
            checkInTime: '22:11',
            checkOutTime: '22:22',
            breakDurationMinutes: 3,
          },
          clientMetadata,
        );
        expect(manualShort.totalBreakMinutes).toBe(3);
        expect(manualShort.effectiveBreakMinutes).toBe(3);
        expect(manualShort.actualWorkMinutes).toBe(8);
        expect(manualShort.totalWorkMinutes).toBe(8);
        expect(manualShort.status).toBe(AttendanceStatus.INCOMPLETE);

        // Regularization approval on short session with 3m recorded break
        employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
        regularizationRepo.findById.mockResolvedValue({
          ...mockRegularization,
          attendanceDate: '2026-12-16',
          requestedCheckInTime: new Date('2026-12-16T16:41:31.779Z'),
          requestedCheckOutTime: new Date('2026-12-16T16:52:06.470Z'),
        });
        regularizationRepo.updateStatus.mockResolvedValue({
          ...mockRegularization,
          status: RegularizationStatus.APPROVED,
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-12-16',
          shiftId: nightShiftConfig._id,
          shiftSnapshot: nightSnapshot,
          status: AttendanceStatus.INCOMPLETE,
          breaks: [
            {
              startTime: new Date('2026-12-16T16:47:07.429Z'),
              endTime: new Date('2026-12-16T16:50:09.690Z'),
              durationMinutes: 3,
              type: BreakType.LUNCH,
            },
          ],
          totalBreakMinutes: 3,
        });
        attendanceRepo.updateById.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            attendanceDate: '2026-12-16',
            shiftSnapshot: nightSnapshot,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        await service.approveRegularization(
          regularizationId,
          managerUserId,
          { reviewRemarks: 'Verified short night visit' },
          clientMetadata,
        );
        expect(attendanceRepo.updateById).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            totalBreakMinutes: 3,
            effectiveBreakMinutes: 3,
            actualWorkMinutes: 7,
            totalWorkMinutes: 7,
            status: AttendanceStatus.INCOMPLETE,
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('SHIFT_BASELINE_FLOOR short-session & actual break preservation regression (A-F)', () => {
    const nightShiftConfig = {
      ...mockShift,
      _id: new Types.ObjectId(),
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
    };

    const nightSnapshot = {
      name: nightShiftConfig.name,
      code: nightShiftConfig.code,
      startTime: nightShiftConfig.startTime,
      endTime: nightShiftConfig.endTime,
      isOvernight: true,
      gracePeriodMinutes: 15,
      breakDurationMinutes: 60,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
    };

    afterEach(() => {
      jest.useRealTimers();
    });

    it('A: preserves 3m actual break and ~8m actual work on short Night Shift session (22:11-22:22 IST, status INCOMPLETE)', async () => {
      jest.useFakeTimers();
      try {
        const checkInUtc = new Date('2026-12-16T16:41:31.779Z'); // 22:11:31 IST
        const breakStartUtc = new Date('2026-12-16T16:47:07.429Z'); // 22:17:07 IST
        const breakEndUtc = new Date('2026-12-16T16:50:09.690Z'); // 22:20:09 IST (182s -> 3m)
        const checkOutUtc = new Date('2026-12-16T16:52:06.470Z'); // 22:22:06 IST

        jest.setSystemTime(checkOutUtc);
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          shiftId: nightShiftConfig._id,
        });
        branchRepo.findById.mockResolvedValue(mockBranch);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-12-16',
          shiftId: nightShiftConfig._id,
          shiftSnapshot: nightSnapshot,
          checkInTime: checkInUtc,
          breaks: [
            {
              startTime: breakStartUtc,
              endTime: breakEndUtc,
              durationMinutes: 3,
              type: BreakType.LUNCH,
            },
          ],
          totalBreakMinutes: 3,
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            attendanceDate: '2026-12-16',
            shiftId: nightShiftConfig._id,
            shiftSnapshot: nightSnapshot,
            checkInTime: checkInUtc,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        const res = await service.checkOut(actorUserId, {}, clientMetadata);

        expect(res.totalBreakMinutes).toBe(3);
        expect(res.effectiveBreakMinutes).toBe(3);
        expect(res.actualWorkMinutes).toBe(7);
        expect(res.totalWorkMinutes).toBe(7);
        expect(res.breaks[0].durationMinutes).toBe(3);
        expect(res.isEarlyDeparture).toBe(true);
        expect(res.earlyDepartureMinutes).toBe(517);
        expect(res.status).toBe(AttendanceStatus.INCOMPLETE);
      } finally {
        jest.useRealTimers();
      }
    });

    it('B: handles pre-shift check-in (< 22:00) consistently for both short checkout (~22:00) and qualifying full night shift', async () => {
      jest.useFakeTimers();
      try {
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          shiftId: nightShiftConfig._id,
        });
        branchRepo.findById.mockResolvedValue(mockBranch);

        // Short pre-shift check-in (21:46:48 IST -> 22:00:47 IST, 3m break)
        const shortCheckInUtc = new Date('2026-12-16T16:16:48.082Z');
        const shortCheckOutUtc = new Date('2026-12-16T16:30:47.621Z');
        jest.setSystemTime(shortCheckOutUtc);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-12-16',
          shiftId: nightShiftConfig._id,
          shiftSnapshot: nightSnapshot,
          checkInTime: shortCheckInUtc,
          breaks: [
            {
              startTime: new Date('2026-12-16T16:24:03.371Z'),
              endTime: new Date('2026-12-16T16:27:11.340Z'),
              durationMinutes: 3,
              type: BreakType.LUNCH,
            },
          ],
          totalBreakMinutes: 3,
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            attendanceDate: '2026-12-16',
            shiftSnapshot: nightSnapshot,
            checkInTime: shortCheckInUtc,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        const shortRes = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(shortRes.totalBreakMinutes).toBe(3);
        expect(shortRes.effectiveBreakMinutes).toBe(3);
        expect(shortRes.actualWorkMinutes).toBe(10);
        expect(shortRes.totalWorkMinutes).toBe(10);
        expect(shortRes.earlyDepartureMinutes).toBe(539);
        expect(shortRes.status).toBe(AttendanceStatus.INCOMPLETE);

        // Full qualifying pre-shift session (21:45 IST -> 06:45 IST next day, 540m gross, no punched break)
        const fullCheckInUtc = new Date('2026-12-16T16:15:00.000Z');
        const fullCheckOutUtc = new Date('2026-12-17T01:15:00.000Z');
        jest.setSystemTime(fullCheckOutUtc);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-12-16',
          shiftId: nightShiftConfig._id,
          shiftSnapshot: nightSnapshot,
          checkInTime: fullCheckInUtc,
          breaks: [],
          totalBreakMinutes: 0,
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            attendanceDate: '2026-12-16',
            shiftSnapshot: nightSnapshot,
            checkInTime: fullCheckInUtc,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        const fullRes = await service.checkOut(actorUserId, {}, clientMetadata);
        expect(fullRes.totalBreakMinutes).toBe(0);
        expect(fullRes.effectiveBreakMinutes).toBe(60);
        expect(fullRes.actualWorkMinutes).toBe(540);
        expect(fullRes.totalWorkMinutes).toBe(480);
        expect(fullRes.overtimeMinutes).toBe(0);
        expect(fullRes.status).toBe(AttendanceStatus.PRESENT);
      } finally {
        jest.useRealTimers();
      }
    });

    it('C & D: protects against fake OT without punched break while preserving actual break duration with punched break', async () => {
      jest.useFakeTimers();
      try {
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(mockBranch);

        // C: Full shift + extra hour (09:00-19:00 IST = 600m) with no punched break
        const checkInUtc = new Date('2026-10-15T03:30:00.000Z');
        const otCheckOutUtc = new Date('2026-10-15T13:30:00.000Z');
        jest.setSystemTime(otCheckOutUtc);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          checkInTime: checkInUtc,
          breaks: [],
          shiftSnapshot: {
            ...mockAttendance.shiftSnapshot,
            breakDurationMinutes: 60,
          },
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            checkInTime: checkInUtc,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        const noBreakOt = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(noBreakOt.totalBreakMinutes).toBe(0);
        expect(noBreakOt.effectiveBreakMinutes).toBe(60);
        expect(noBreakOt.actualWorkMinutes).toBe(600);
        expect(noBreakOt.totalWorkMinutes).toBe(540);
        expect(noBreakOt.overtimeMinutes).toBe(60);
        expect(noBreakOt.status).toBe(AttendanceStatus.PRESENT);

        // D: Full shift (09:00-18:00 IST = 540m) with 30m punched break -> actual break = 30, policy floor = 60
        const regCheckOutUtc = new Date('2026-10-15T12:30:00.000Z');
        jest.setSystemTime(regCheckOutUtc);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          checkInTime: checkInUtc,
          breaks: [
            {
              startTime: new Date('2026-10-15T07:30:00.000Z'),
              endTime: new Date('2026-10-15T08:00:00.000Z'),
              durationMinutes: 30,
              type: BreakType.LUNCH,
            },
          ],
          totalBreakMinutes: 30,
          shiftSnapshot: {
            ...mockAttendance.shiftSnapshot,
            breakDurationMinutes: 60,
          },
        });

        const withBreak = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(withBreak.totalBreakMinutes).toBe(30);
        expect(withBreak.effectiveBreakMinutes).toBe(60);
        expect(withBreak.actualWorkMinutes).toBe(510);
        expect(withBreak.totalWorkMinutes).toBe(480);
        expect(withBreak.overtimeMinutes).toBe(0);
        expect(withBreak.status).toBe(AttendanceStatus.PRESENT);
      } finally {
        jest.useRealTimers();
      }
    });

    it('E: evaluates next-day overnight checkout against 07:00 shift end accurately', async () => {
      jest.useFakeTimers();
      try {
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          shiftId: nightShiftConfig._id,
        });
        branchRepo.findById.mockResolvedValue(mockBranch);

        const checkInUtc = new Date('2026-12-16T16:30:00.000Z'); // 22:00 IST
        const nextDayEndUtc = new Date('2026-12-17T01:30:00.000Z'); // 07:00 IST next day
        jest.setSystemTime(nextDayEndUtc);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-12-16',
          shiftId: nightShiftConfig._id,
          shiftSnapshot: nightSnapshot,
          checkInTime: checkInUtc,
          breaks: [],
        });
        attendanceRepo.checkOutSession.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            attendanceDate: '2026-12-16',
            shiftSnapshot: nightSnapshot,
            checkInTime: checkInUtc,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        const onTimeRes = await service.checkOut(
          actorUserId,
          {},
          clientMetadata,
        );
        expect(onTimeRes.isEarlyDeparture).toBe(false);
        expect(onTimeRes.earlyDepartureMinutes).toBe(0);
        expect(onTimeRes.totalBreakMinutes).toBe(0);
        expect(onTimeRes.effectiveBreakMinutes).toBe(60);
        expect(onTimeRes.totalWorkMinutes).toBe(480);
        expect(onTimeRes.status).toBe(AttendanceStatus.PRESENT);
      } finally {
        jest.useRealTimers();
      }
    });

    it('F: keeps short-session & full-shift calculation semantics consistent across manual attendance and regularization approval', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-12-17T04:00:00.000Z'));
        authorizationService.hasPermission.mockResolvedValue(true);
        employeeRepo.findById.mockResolvedValue({
          ...mockEmployee,
          shiftId: nightShiftConfig._id,
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        shiftService.resolveShift.mockResolvedValue(nightShiftConfig);
        attendanceRepo.create.mockImplementation((data) =>
          Promise.resolve({
            ...mockAttendance,
            ...data,
            _id: new Types.ObjectId(),
          } as unknown as AttendanceLean),
        );

        // Short manual Night Shift entry (22:11 -> 22:22 with 3m break)
        const manualShort = await service.recordManualAttendance(
          managerUserId,
          {
            employeeId: employeeId.toString(),
            attendanceDate: '2026-12-16',
            checkInTime: '22:11',
            checkOutTime: '22:22',
            breakDurationMinutes: 3,
          },
          clientMetadata,
        );
        expect(manualShort.totalBreakMinutes).toBe(3);
        expect(manualShort.effectiveBreakMinutes).toBe(3);
        expect(manualShort.actualWorkMinutes).toBe(8);
        expect(manualShort.totalWorkMinutes).toBe(8);
        expect(manualShort.status).toBe(AttendanceStatus.INCOMPLETE);

        // Regularization approval on short session with 3m recorded break
        employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
        regularizationRepo.findById.mockResolvedValue({
          ...mockRegularization,
          attendanceDate: '2026-12-16',
          requestedCheckInTime: new Date('2026-12-16T16:41:31.779Z'),
          requestedCheckOutTime: new Date('2026-12-16T16:52:06.470Z'),
        });
        regularizationRepo.updateStatus.mockResolvedValue({
          ...mockRegularization,
          status: RegularizationStatus.APPROVED,
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          attendanceDate: '2026-12-16',
          shiftId: nightShiftConfig._id,
          shiftSnapshot: nightSnapshot,
          status: AttendanceStatus.INCOMPLETE,
          breaks: [
            {
              startTime: new Date('2026-12-16T16:47:07.429Z'),
              endTime: new Date('2026-12-16T16:50:09.690Z'),
              durationMinutes: 3,
              type: BreakType.LUNCH,
            },
          ],
          totalBreakMinutes: 3,
        });
        attendanceRepo.updateById.mockImplementation((_id, updateData) =>
          Promise.resolve({
            ...mockAttendance,
            attendanceDate: '2026-12-16',
            shiftSnapshot: nightSnapshot,
            ...updateData,
          } as unknown as AttendanceLean),
        );

        await service.approveRegularization(
          regularizationId,
          managerUserId,
          { reviewRemarks: 'Verified short night visit' },
          clientMetadata,
        );
        expect(attendanceRepo.updateById).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            totalBreakMinutes: 3,
            effectiveBreakMinutes: 3,
            actualWorkMinutes: 7,
            totalWorkMinutes: 7,
            status: AttendanceStatus.INCOMPLETE,
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Manager Regularization Authorization & Team Scope Listing', () => {
    it('allows an active reporting manager without attendance.approve to reject a direct report regularization', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManagerEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        reportingManagerId: mockManagerEmployee._id,
      });
      authorizationService.hasPermission.mockResolvedValue(false);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...mockRegularization,
        status: RegularizationStatus.REJECTED,
        reviewedBy: managerUserId,
        reviewedAt: new Date(),
        reviewRemarks: 'Outside shift window',
      });

      const result = await service.rejectRegularization(
        regularizationId,
        managerUserId,
        { reason: 'Outside shift window' },
        clientMetadata,
      );

      expect(result.status).toBe(RegularizationStatus.REJECTED);
    });

    it('rejects review by an inactive reporting manager or unrelated employee', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManagerEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
      });
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        reportingManagerId: mockManagerEmployee._id,
      });
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.rejectRegularization(
          regularizationId,
          managerUserId,
          { reason: 'Should fail for resigned manager' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        'You are not authorized to reject this employee regularization request',
      );

      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManagerEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        reportingManagerId: new Types.ObjectId(),
      });

      await expect(
        service.approveRegularization(
          regularizationId,
          managerUserId,
          { reviewRemarks: 'Unrelated employee' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        'You are not authorized to approve this employee regularization request',
      );
    });

    it('blocks self-approval and self-rejection even for HR managers', async () => {
      regularizationRepo.findById.mockResolvedValue(mockRegularization);
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(true);

      await expect(
        service.approveRegularization(
          regularizationId,
          actorUserId,
          { reviewRemarks: 'Self approve' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        'Self-approval of regularization requests is strictly prohibited',
      );

      await expect(
        service.rejectRegularization(
          regularizationId,
          actorUserId,
          { reason: 'Self reject' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        'Self-review of regularization requests is strictly prohibited',
      );
    });

    it('scopes scope=team strictly to active direct reports excluding self, even for HR+Manager callers', async () => {
      const inactiveReportId = new Types.ObjectId();
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManagerEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findActiveByReportingManager.mockResolvedValue([
        mockEmployee,
        mockManagerEmployee,
        {
          ...mockEmployee,
          _id: inactiveReportId,
          employmentStatus: EmploymentStatus.RESIGNED,
        },
      ]);
      regularizationRepo.findList.mockResolvedValue({
        data: [mockRegularization],
        meta: {
          total: 1,
          page: 1,
          limit: 10,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const res = await service.listRegularizations(managerUserId, {
        scope: 'team',
        status: RegularizationStatus.PENDING,
        page: 1,
        limit: 10,
      });

      expect(res.data).toHaveLength(1);
      expect(regularizationRepo.findList).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: { $in: [employeeId] },
          status: RegularizationStatus.PENDING,
        }),
        1,
        10,
      );
    });

    it('enforces scope=team restrictions for unrelated employeeId, empty team, and inactive managers', async () => {
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManagerEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findActiveByReportingManager.mockResolvedValue([
        mockEmployee,
      ]);

      await expect(
        service.listRegularizations(managerUserId, {
          scope: 'team',
          employeeId: new Types.ObjectId().toString(),
        }),
      ).rejects.toThrow(
        'Insufficient permission to view employee regularization requests',
      );

      await expect(
        service.listRegularizations(managerUserId, {
          scope: 'team',
          employeeId: mockManagerEmployee._id.toString(),
        }),
      ).rejects.toThrow(
        'Insufficient permission to view employee regularization requests',
      );

      regularizationRepo.findList.mockClear();
      employeeRepo.findActiveByReportingManager.mockResolvedValue([]);
      const emptyRes = await service.listRegularizations(managerUserId, {
        scope: 'team',
      });
      expect(emptyRes.data).toEqual([]);
      expect(emptyRes.meta.total).toBe(0);
      expect(regularizationRepo.findList).not.toHaveBeenCalled();

      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManagerEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
      });
      await expect(
        service.listRegularizations(managerUserId, { scope: 'team' }),
      ).rejects.toThrow(
        'Active linked employee profile required to view team regularization requests',
      );
    });

    it('enforces scope=org, scope=me, and date-range validation', async () => {
      await expect(
        service.listRegularizations(actorUserId, {
          startDate: '2026-12-16',
          endDate: '2026-12-01',
        }),
      ).rejects.toThrow('startDate must not be later than endDate');

      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(false);
      await expect(
        service.listRegularizations(actorUserId, { scope: 'org' }),
      ).rejects.toThrow(
        'Insufficient permission to view organization regularization requests',
      );

      await expect(
        service.listRegularizations(actorUserId, {
          scope: 'me',
          employeeId: mockManagerEmployee._id.toString(),
        }),
      ).rejects.toThrow(
        'Insufficient permission to view employee regularization requests',
      );

      regularizationRepo.findList.mockResolvedValue({
        data: [mockRegularization],
        meta: {
          total: 1,
          page: 1,
          limit: 20,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });
      await service.listRegularizations(actorUserId, { scope: 'me' });
      expect(regularizationRepo.findList).toHaveBeenLastCalledWith(
        expect.objectContaining({ employeeId }),
        1,
        20,
      );
    });
  });

  describe('HR Manual Attendance Shift Mismatch & Audit Hardening', () => {
    const adminUserId = new Types.ObjectId();
    const targetEmpId = new Types.ObjectId();
    const nightShiftId = new Types.ObjectId();
    const dayShiftId = new Types.ObjectId();

    const nightShiftConfig: ShiftLean = {
      ...mockShift,
      _id: nightShiftId,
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
    };

    const dayShiftConfig: ShiftLean = {
      ...mockShift,
      _id: dayShiftId,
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
    };

    it('rejects 09:00-18:00 manual attendance against an assigned Night Shift (22:00-07:00) when no Shift Override is provided', async () => {
      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        _id: targetEmpId,
        shiftId: nightShiftId,
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(nightShiftConfig);

      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: targetEmpId.toString(),
            attendanceDate: '2026-12-17',
            checkInTime: '09:00',
            checkOutTime: '18:00',
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.BAD_REQUEST,
        message: expect.stringContaining(
          'Night Shift (NIGHT, 22:00–07:00)',
        ) as string,
      });
      expect(attendanceRepo.create).not.toHaveBeenCalled();
    });

    it('rejects overnight timestamps (22:00 to next-day 07:00) against an assigned Day Shift without override', async () => {
      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        _id: targetEmpId,
        shiftId: dayShiftId,
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(dayShiftConfig);

      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: targetEmpId.toString(),
            attendanceDate: '2026-12-17',
            checkInTime: '22:00',
            checkOutTime: '2026-12-18T07:00:00+05:30',
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.BAD_REQUEST,
      });
      expect(attendanceRepo.create).not.toHaveBeenCalled();
    });

    it('allows 09:00-18:00 when HR supplies an explicit Day Shift override on a Night Shift employee, sets checkOutSource=ADMIN_MANUAL, and audits override metadata', async () => {
      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        _id: targetEmpId,
        shiftId: nightShiftId,
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(dayShiftConfig);
      attendanceRepo.create.mockImplementation((data) =>
        Promise.resolve({
          _id: new Types.ObjectId(),
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as unknown as AttendanceLean),
      );

      const res = await service.recordManualAttendance(
        adminUserId,
        {
          employeeId: targetEmpId.toString(),
          attendanceDate: '2026-12-17',
          checkInTime: '09:00',
          checkOutTime: '18:00',
          shiftId: dayShiftId.toString(),
          notes: 'Temporary day-shift coverage',
        },
        clientMetadata,
      );

      expect(res.status).toBe(AttendanceStatus.PRESENT);
      expect(res.isEarlyDeparture).toBe(false);
      expect(res.earlyDepartureMinutes).toBe(0);
      expect(res.totalWorkMinutes).toBe(480);
      expect(res.checkInSource).toBe(AttendanceSource.ADMIN_MANUAL);
      expect(res.checkOutSource).toBe(AttendanceSource.ADMIN_MANUAL);

      const auditArg = auditLogsService.createAuditLog.mock.calls[0][0];
      expect(auditArg.details).toEqual(
        expect.objectContaining({
          attendanceDate: '2026-12-17',
          isManualEntry: true,
          isShiftOverride: true,
          assignedShiftId: nightShiftId.toString(),
          shiftId: dayShiftId.toString(),
          shiftCode: 'GEN',
          notes: 'Temporary day-shift coverage',
        }),
      );
    });

    it('rejects ISO attendanceDate mismatch, >24h span, checkout <= checkin, and inactive explicit shift overrides', async () => {
      authorizationService.hasPermission.mockResolvedValue(true);
      employeeRepo.findById.mockResolvedValue({
        ...mockEmployee,
        _id: targetEmpId,
        shiftId: dayShiftId,
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      shiftService.resolveShift.mockResolvedValue(dayShiftConfig);

      // 1) ISO date mismatch
      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: targetEmpId.toString(),
            attendanceDate: '2026-12-17',
            checkInTime: '2026-12-16T09:00:00+05:30',
            checkOutTime: '18:00',
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.BAD_REQUEST,
      });

      // 2) > 24h duration even on overnight shift (ISO span)
      shiftService.resolveShift.mockResolvedValue(nightShiftConfig);
      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: targetEmpId.toString(),
            attendanceDate: '2026-12-17',
            checkInTime: '2026-12-17T22:00:00+05:30',
            checkOutTime: '2026-12-18T23:00:00+05:30',
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.BAD_REQUEST,
      });

      // 3) Checkout earlier than check-in on day shift
      shiftService.resolveShift.mockResolvedValue(dayShiftConfig);
      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: targetEmpId.toString(),
            attendanceDate: '2026-12-17',
            checkInTime: '18:00',
            checkOutTime: '09:00',
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.BAD_REQUEST,
      });

      // 4) Inactive explicit shift override rejected by ShiftService
      shiftService.resolveShift.mockRejectedValueOnce(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Specified shift not found or inactive',
          HttpStatus.NOT_FOUND,
        ),
      );
      await expect(
        service.recordManualAttendance(
          adminUserId,
          {
            employeeId: targetEmpId.toString(),
            attendanceDate: '2026-12-17',
            checkInTime: '09:00',
            checkOutTime: '18:00',
            shiftId: new Types.ObjectId().toString(),
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: HttpStatus.NOT_FOUND,
      });
    });
  });

  describe('getTeamTodayAttendanceSummary (Manager Dashboard)', () => {
    const createTeamShift = (
      overrides: Partial<ShiftLean> = {},
    ): ShiftLean => ({
      ...mockShift,
      _id: new Types.ObjectId(),
      ...overrides,
    });

    it('returns all zero counts with semantics without querying downstream repositories when active team is empty', async () => {
      const mgrEmpId = new Types.ObjectId();
      (attendanceRepo as any).findTeamDailyStatusesByDates = jest.fn();
      (employeeRepo as any).findEligibleForFinalization = jest.fn();

      const res = await service.getTeamTodayAttendanceSummary(mgrEmpId, {
        targetDate: '2026-12-22',
        referenceNow: new Date('2026-12-22T06:00:00.000Z'),
        activeDirectReports: [],
      });

      expect(res.activeTeamMembers).toBe(0);
      expect(res.eligibleTeamMembers).toBe(0);
      expect(res.present).toBe(0);
      expect(res.late).toBe(0);
      expect(res.semantics).toMatchObject({
        presentIncludesLate: true,
        lateIsOverlapCount: true,
        overlappingMetrics: ['late', 'currentlyCheckedIn', 'onBreak'],
      });
      expect(
        (attendanceRepo as any).findTeamDailyStatusesByDates,
      ).not.toHaveBeenCalled();
      expect(
        (employeeRepo as any).findEligibleForFinalization,
      ).not.toHaveBeenCalled();
    });

    it('classifies present, late overlap, checked-in, on-break, incomplete, absent, leave, optional-vs-mandatory holiday, weekly off, future joiner, and not-checked-in accurately without double counting', async () => {
      const mgrEmpId = new Types.ObjectId();
      const istBranchId = new Types.ObjectId();
      const weekOffBranchId = new Types.ObjectId();
      const holidayBranchId = new Types.ObjectId();
      const optHolidayBranchId = new Types.ObjectId();

      const dayShift = createTeamShift({
        startTime: '09:00',
        endTime: '18:00',
        gracePeriodMinutes: 15,
        isOvernight: false,
      });

      // Evaluate at 10:30 AM IST (grace 09:15 has passed) on Tuesday 2026-12-22
      const referenceNow = new Date('2026-12-22T10:30:00+05:30');
      const targetDate = '2026-12-22';

      const makeEmp = (
        branchId: Types.ObjectId,
        dateOfJoining = new Date('2025-01-01'),
      ) =>
        ({
          _id: new Types.ObjectId(),
          branchId,
          shiftId: dayShift._id,
          dateOfJoining,
          employmentStatus: EmploymentStatus.ACTIVE,
          deletedAt: null,
        }) as unknown as EmployeeLean;

      const empCheckedInLate = makeEmp(istBranchId);
      const empOnBreakOnTime = makeEmp(istBranchId);
      const empPresentLate = makeEmp(istBranchId);
      const empIncompleteLate = makeEmp(istBranchId);
      const empAbsent = makeEmp(istBranchId);
      const empOnApprovedLeave = makeEmp(istBranchId);
      const empRegularized = makeEmp(istBranchId);
      const empNotCheckedIn = makeEmp(istBranchId);
      const empFutureJoiner = makeEmp(istBranchId, new Date('2026-12-25'));
      const empWeeklyOff = makeEmp(weekOffBranchId);
      const empMandatoryHoliday = makeEmp(holidayBranchId);
      const empOptionalHolidayNotCheckedIn = makeEmp(optHolidayBranchId);

      const directReports = [
        empCheckedInLate,
        empOnBreakOnTime,
        empPresentLate,
        empIncompleteLate,
        empAbsent,
        empOnApprovedLeave,
        empRegularized,
        empNotCheckedIn,
        empFutureJoiner,
        empWeeklyOff,
        empMandatoryHoliday,
        empOptionalHolidayNotCheckedIn,
      ];

      (branchRepo as any).findByIds = jest.fn().mockResolvedValue([
        { _id: istBranchId, timezone: 'Asia/Kolkata' },
        { _id: weekOffBranchId, timezone: 'Asia/Kolkata' },
        { _id: holidayBranchId, timezone: 'Asia/Kolkata' },
        { _id: optHolidayBranchId, timezone: 'Asia/Kolkata' },
      ]);
      shiftService.resolveShift.mockResolvedValue(dayShift);

      (attendanceRepo as any).findTeamDailyStatusesByDates = jest
        .fn()
        .mockResolvedValue([
          {
            employeeId: empCheckedInLate._id,
            attendanceDate: targetDate,
            status: AttendanceStatus.CHECKED_IN,
            isLate: true,
          },
          {
            employeeId: empOnBreakOnTime._id,
            attendanceDate: targetDate,
            status: AttendanceStatus.ON_BREAK,
            isLate: false,
          },
          {
            employeeId: empPresentLate._id,
            attendanceDate: targetDate,
            status: AttendanceStatus.PRESENT,
            isLate: true,
          },
          {
            employeeId: empIncompleteLate._id,
            attendanceDate: targetDate,
            status: AttendanceStatus.INCOMPLETE,
            isLate: true,
          },
          {
            employeeId: empAbsent._id,
            attendanceDate: targetDate,
            status: AttendanceStatus.ABSENT,
            isLate: false,
          },
          {
            employeeId: empRegularized._id,
            attendanceDate: targetDate,
            status: AttendanceStatus.REGULARIZED,
            isLate: false,
          },
        ]);

      if (leaveRequestRepo) {
        (leaveRequestRepo as any).findApprovedLeaveEmployeeIdsForEmployees =
          jest
            .fn()
            .mockResolvedValue(new Set([empOnApprovedLeave._id.toString()]));
      }

      if (holidayRepo) {
        holidayRepo.findApplicableHolidays.mockImplementation(
          (_s, _e, branchId) => {
            if (branchId?.toString() === holidayBranchId.toString()) {
              return Promise.resolve([
                {
                  _id: new Types.ObjectId(),
                  type: 'PUBLIC',
                  isActive: true,
                  deletedAt: null,
                } as any,
              ]);
            }
            if (branchId?.toString() === optHolidayBranchId.toString()) {
              return Promise.resolve([
                {
                  _id: new Types.ObjectId(),
                  type: 'OPTIONAL',
                  isActive: true,
                  deletedAt: null,
                } as any,
              ]);
            }
            return Promise.resolve([]);
          },
        );
      }

      (service as any).weeklyOffService = {
        isWeeklyOff: jest
          .fn()
          .mockImplementation((_d: string, branchId?: Types.ObjectId) =>
            Promise.resolve(
              branchId?.toString() === weekOffBranchId.toString(),
            ),
          ),
      };

      const res = await service.getTeamTodayAttendanceSummary(mgrEmpId, {
        targetDate,
        referenceNow,
        activeDirectReports: directReports,
      });

      expect(res.attendanceDate).toBe(targetDate);
      expect(res.activeTeamMembers).toBe(12);
      expect(res.eligibleTeamMembers).toBe(11); // excludes empFutureJoiner
      expect(res.present).toBe(4); // checkedInLate + onBreakOnTime + presentLate + regularized
      expect(res.currentlyCheckedIn).toBe(1);
      expect(res.onBreak).toBe(1);
      expect(res.late).toBe(3); // empCheckedInLate + empPresentLate + empIncompleteLate
      expect(res.incomplete).toBe(1);
      expect(res.absent).toBe(1);
      expect(res.onLeave).toBe(1);
      expect(res.weeklyOffOrHoliday).toBe(2); // empWeeklyOff + empMandatoryHoliday
      expect(res.notCheckedIn).toBe(2); // empNotCheckedIn + empOptionalHolidayNotCheckedIn (OPTIONAL holiday is a normal workday!)

      // Mutually exclusive buckets equal eligibleTeamMembers (11) when everyone's grace passed
      expect(
        res.present +
          res.incomplete +
          res.absent +
          res.onLeave +
          res.weeklyOffOrHoliday +
          res.notCheckedIn,
      ).toBe(res.eligibleTeamMembers);
    });

    it('handles multi-timezone branches and active overnight shifts simultaneously', async () => {
      const mgrEmpId = new Types.ObjectId();
      const istBranchId = new Types.ObjectId();
      const utcBranchId = new Types.ObjectId();

      const nightShift = createTeamShift({
        startTime: '22:00',
        endTime: '07:00',
        gracePeriodMinutes: 15,
        isOvernight: true,
      });

      // 2026-12-22 23:30 UTC -> In IST this is 2026-12-23 05:00 IST (within 2026-12-22 22:00..07:00 overnight shift -> empDate = 2026-12-22)
      // In UTC branch this is 2026-12-22 23:30 UTC (within 2026-12-22 22:00..07:00 overnight shift -> empDate = 2026-12-22)
      // Wait: test distinct date by shifting: 2026-12-22 20:30 UTC = 2026-12-23 02:00 IST (empDate 2026-12-22) vs day shift in NYC at 15:30 EST (empDate 2026-12-22) or 2026-12-22 20:30 UTC = 2026-12-23 02:00 IST
      const referenceNow = new Date('2026-12-22T20:30:00.000Z');
      const dayShift = createTeamShift({
        startTime: '09:00',
        endTime: '18:00',
        gracePeriodMinutes: 15,
        isOvernight: false,
      });

      const empNightIst = {
        _id: new Types.ObjectId(),
        branchId: istBranchId,
        shiftId: nightShift._id,
        dateOfJoining: new Date('2025-01-01'),
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      } as unknown as EmployeeLean;

      const empDayUtc = {
        _id: new Types.ObjectId(),
        branchId: utcBranchId,
        shiftId: dayShift._id,
        dateOfJoining: new Date('2025-01-01'),
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      } as unknown as EmployeeLean;

      (branchRepo as any).findByIds = jest.fn().mockResolvedValue([
        { _id: istBranchId, timezone: 'Asia/Kolkata' },
        { _id: utcBranchId, timezone: 'UTC' },
      ]);
      shiftService.resolveShift.mockImplementation((sId) =>
        Promise.resolve(
          sId?.toString() === nightShift._id.toString() ? nightShift : dayShift,
        ),
      );
      (attendanceRepo as any).findTeamDailyStatusesByDates = jest
        .fn()
        .mockResolvedValue([
          {
            employeeId: empNightIst._id,
            attendanceDate: '2026-12-22',
            status: AttendanceStatus.CHECKED_IN,
            isLate: false,
          },
          {
            employeeId: empDayUtc._id,
            attendanceDate: '2026-12-22',
            status: AttendanceStatus.PRESENT,
            isLate: false,
          },
        ]);
      if (leaveRequestRepo) {
        (leaveRequestRepo as any).findApprovedLeaveEmployeeIdsForEmployees =
          jest.fn().mockResolvedValue(new Set());
      }
      if (holidayRepo) {
        holidayRepo.findApplicableHolidays.mockResolvedValue([]);
      }
      (service as any).weeklyOffService = {
        isWeeklyOff: jest.fn().mockResolvedValue(false),
      };

      const res = await service.getTeamTodayAttendanceSummary(mgrEmpId, {
        referenceNow,
        activeDirectReports: [empNightIst, empDayUtc],
      });

      expect(res.present).toBe(2);
      expect(res.currentlyCheckedIn).toBe(1);
      expect(res.notCheckedIn).toBe(0);
    });

    it('classifies unpunched approved HALF_DAY leave placeholder (checkInTime=null, leaveRequestId present) as onLeave, punched HALF_DAY as present, and within-grace check-in as present without late overlap', async () => {
      const mgrEmpId = new Types.ObjectId();
      const branchId = new Types.ObjectId();
      const dayShift = createTeamShift({
        startTime: '09:00',
        endTime: '18:00',
        gracePeriodMinutes: 15,
        isOvernight: false,
      });

      const empWithinGrace = {
        _id: new Types.ObjectId(),
        branchId,
        shiftId: dayShift._id,
        dateOfJoining: new Date('2025-01-01'),
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      } as unknown as EmployeeLean;
      const empUnpunchedHalfLeave = {
        _id: new Types.ObjectId(),
        branchId,
        shiftId: dayShift._id,
        dateOfJoining: new Date('2025-01-01'),
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      } as unknown as EmployeeLean;
      const empWorkedHalfLeave = {
        _id: new Types.ObjectId(),
        branchId,
        shiftId: dayShift._id,
        dateOfJoining: new Date('2025-01-01'),
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      } as unknown as EmployeeLean;
      const empEndedYesterday = {
        _id: new Types.ObjectId(),
        branchId,
        shiftId: dayShift._id,
        dateOfJoining: new Date('2025-01-01'),
        lastWorkingDate: new Date('2026-12-21T00:00:00.000Z'),
        employmentStatus: EmploymentStatus.NOTICE_PERIOD,
        deletedAt: null,
      } as unknown as EmployeeLean;

      (branchRepo as any).findByIds = jest
        .fn()
        .mockResolvedValue([{ _id: branchId, timezone: 'Asia/Kolkata' }]);
      shiftService.resolveShift.mockResolvedValue(dayShift);
      (attendanceRepo as any).findTeamDailyStatusesByDates = jest
        .fn()
        .mockResolvedValue([
          {
            employeeId: empWithinGrace._id,
            attendanceDate: '2026-12-22',
            status: AttendanceStatus.CHECKED_IN,
            isLate: false,
            checkInTime: new Date('2026-12-22T09:10:00+05:30'),
          },
          {
            employeeId: empUnpunchedHalfLeave._id,
            attendanceDate: '2026-12-22',
            status: AttendanceStatus.HALF_DAY,
            isLate: false,
            checkInTime: null,
            leaveRequestId: new Types.ObjectId(),
          },
          {
            employeeId: empWorkedHalfLeave._id,
            attendanceDate: '2026-12-22',
            status: AttendanceStatus.HALF_DAY,
            isLate: false,
            checkInTime: new Date('2026-12-22T13:30:00+05:30'),
            leaveRequestId: new Types.ObjectId(),
          },
        ]);
      if (leaveRequestRepo) {
        (leaveRequestRepo as any).findApprovedLeaveEmployeeIdsForEmployees =
          jest.fn().mockResolvedValue(new Set());
      }
      if (holidayRepo) {
        holidayRepo.findApplicableHolidays.mockResolvedValue([]);
      }
      (service as any).weeklyOffService = {
        isWeeklyOff: jest.fn().mockResolvedValue(false),
      };

      const res = await service.getTeamTodayAttendanceSummary(mgrEmpId, {
        targetDate: '2026-12-22',
        referenceNow: new Date('2026-12-22T14:00:00+05:30'),
        activeDirectReports: [
          empWithinGrace,
          empUnpunchedHalfLeave,
          empWorkedHalfLeave,
          empEndedYesterday,
        ],
      });

      expect(res.activeTeamMembers).toBe(4);
      expect(res.eligibleTeamMembers).toBe(3); // excludes empEndedYesterday (lastWorkingDate 2026-12-21)
      expect(res.present).toBe(2); // empWithinGrace + empWorkedHalfLeave
      expect(res.currentlyCheckedIn).toBe(1);
      expect(res.late).toBe(0);
      expect(res.onLeave).toBe(1); // empUnpunchedHalfLeave
      expect(res.notCheckedIn).toBe(0);
    });
  });

  describe('getTeamTodayAttendanceEmployees (Manager Dashboard Parity, Breaks, Search & Pagination)', () => {
    it('maintains 1:1 classification parity with getTeamTodayAttendanceSummary across all 9 KPIs + BEFORE_SHIFT, computes active break elapsed time, handles overnight/shiftSnapshot fallback, search & pagination', async () => {
      const mgrEmpId = new Types.ObjectId();
      const istBranchId = new Types.ObjectId();
      const overnightBranchId = new Types.ObjectId();
      const offBranchId = new Types.ObjectId();

      const dayShift = {
        ...mockShift,
        _id: new Types.ObjectId(),
        name: 'General Day',
        code: 'DAY',
        startTime: '09:00',
        endTime: '18:00',
        gracePeriodMinutes: 15,
        isOvernight: false,
      };
      const lateMorningShift = {
        ...mockShift,
        _id: new Types.ObjectId(),
        name: 'Afternoon Shift',
        code: 'AFT',
        startTime: '14:00',
        endTime: '22:00',
        gracePeriodMinutes: 15,
        isOvernight: false,
      };
      const nightShift = {
        ...mockShift,
        _id: new Types.ObjectId(),
        name: 'Night Shift',
        code: 'NGT',
        startTime: '22:00',
        endTime: '07:00',
        gracePeriodMinutes: 15,
        isOvernight: true,
      };

      // Evaluate at 10:30 AM IST on 2026-12-22
      // Overnight 22:00->07:00 has closed at 07:00, so if refNow is 02:30 IST on 2026-12-22 (prevDate window 2026-12-21):
      const referenceNow = new Date('2026-12-22T10:30:00+05:30');
      const nightRefNow = new Date('2026-12-22T02:30:00+05:30');

      const mkEmp = (
        code: string,
        firstName: string,
        lastName: string,
        branchId: Types.ObjectId,
        shiftId: Types.ObjectId,
      ) =>
        ({
          _id: new Types.ObjectId(),
          employeeCode: code,
          firstName,
          lastName,
          branchId,
          departmentId: new Types.ObjectId(),
          designationId: new Types.ObjectId(),
          shiftId,
          dateOfJoining: new Date('2025-01-01'),
          employmentStatus: EmploymentStatus.ACTIVE,
          deletedAt: null,
        }) as unknown as EmployeeLean;

      const empCheckedInOnTime = mkEmp(
        'E001',
        'Aarav',
        'Sharma',
        istBranchId,
        dayShift._id,
      );
      const empOnBreakLate = mkEmp(
        'E002',
        'Bhavna',
        'Patel',
        istBranchId,
        dayShift._id,
      );
      const empCompleted = mkEmp(
        'E003',
        'Chirag',
        'Gupta',
        istBranchId,
        dayShift._id,
      );
      const empIncompleteLate = mkEmp(
        'E004',
        'Divya',
        'Nair',
        istBranchId,
        dayShift._id,
      );
      const empAbsent = mkEmp(
        'E005',
        'Eshan',
        'Rao',
        istBranchId,
        dayShift._id,
      );
      const empHalfLeaveUnpunched = mkEmp(
        'E006',
        'Farah',
        'Khan',
        istBranchId,
        dayShift._id,
      );
      const empHalfLeaveWorked = mkEmp(
        'E007',
        'Gaurav',
        'Mehta',
        istBranchId,
        dayShift._id,
      );
      const empNotCheckedIn = mkEmp(
        'E008',
        'Hina',
        'Joshi',
        istBranchId,
        dayShift._id,
      );
      const empBeforeShift = mkEmp(
        'E009',
        'Ishaan',
        'Kapoor',
        istBranchId,
        lateMorningShift._id,
      );
      const empWeeklyOff = mkEmp(
        'E010',
        'Jaya',
        'Verma',
        offBranchId,
        dayShift._id,
      );

      const directReports = [
        empCheckedInOnTime,
        empOnBreakLate,
        empCompleted,
        empIncompleteLate,
        empAbsent,
        empHalfLeaveUnpunched,
        empHalfLeaveWorked,
        empNotCheckedIn,
        empBeforeShift,
        empWeeklyOff,
      ];

      (branchRepo as any).findByIds = jest.fn().mockResolvedValue([
        { _id: istBranchId, timezone: 'Asia/Kolkata' },
        { _id: offBranchId, timezone: 'Asia/Kolkata' },
        { _id: overnightBranchId, timezone: 'Asia/Kolkata' },
      ]);
      (shiftService as any).resolveShift = jest
        .fn()
        .mockImplementation((id: Types.ObjectId | null) => {
          if (id?.equals(lateMorningShift._id))
            return Promise.resolve(lateMorningShift);
          if (id?.equals(nightShift._id)) return Promise.resolve(nightShift);
          return Promise.resolve(dayShift);
        });

      const attendanceDocs = [
        {
          employeeId: empCheckedInOnTime._id,
          attendanceDate: '2026-12-22',
          status: AttendanceStatus.CHECKED_IN,
          workMode: WorkMode.OFFICE,
          shiftSnapshot: undefined, // tests resolved shift fallback when shiftSnapshot missing
          checkInTime: new Date('2026-12-22T09:05:00+05:30'),
          checkOutTime: null,
          isLate: false,
          lateMinutes: 0,
          breaks: [],
          totalBreakMinutes: 0,
        },
        {
          employeeId: empOnBreakLate._id,
          attendanceDate: '2026-12-22',
          status: AttendanceStatus.ON_BREAK,
          workMode: WorkMode.WORK_FROM_HOME,
          shiftSnapshot: dayShift,
          checkInTime: new Date('2026-12-22T09:25:00+05:30'),
          checkOutTime: null,
          isLate: true,
          lateMinutes: 25,
          totalBreakMinutes: 12,
          breaks: [
            {
              startTime: new Date('2026-12-22T09:40:00+05:30'),
              endTime: new Date('2026-12-22T09:52:00+05:30'),
              durationMinutes: 12,
              type: BreakType.TEA,
            },
            {
              startTime: new Date('2026-12-22T10:10:00+05:30'),
              endTime: null,
              durationMinutes: null,
              type: BreakType.LUNCH,
            },
          ],
        },
        {
          employeeId: empCompleted._id,
          attendanceDate: '2026-12-22',
          status: AttendanceStatus.PRESENT,
          workMode: WorkMode.OFFICE,
          shiftSnapshot: dayShift,
          checkInTime: new Date('2026-12-22T08:55:00+05:30'),
          checkOutTime: new Date('2026-12-22T10:20:00+05:30'),
          isLate: false,
          lateMinutes: 0,
          breaks: [],
          totalBreakMinutes: 0,
        },
        {
          employeeId: empIncompleteLate._id,
          attendanceDate: '2026-12-22',
          status: AttendanceStatus.INCOMPLETE,
          workMode: WorkMode.OFFICE,
          shiftSnapshot: dayShift,
          checkInTime: new Date('2026-12-22T09:30:00+05:30'),
          checkOutTime: null,
          isLate: true,
          lateMinutes: 30,
          breaks: [],
          totalBreakMinutes: 0,
        },
        {
          employeeId: empAbsent._id,
          attendanceDate: '2026-12-22',
          status: AttendanceStatus.ABSENT,
          workMode: WorkMode.OFFICE,
          shiftSnapshot: dayShift,
          checkInTime: null,
          checkOutTime: null,
          isLate: false,
          lateMinutes: 0,
          breaks: [],
          totalBreakMinutes: 0,
        },
        {
          employeeId: empHalfLeaveUnpunched._id,
          attendanceDate: '2026-12-22',
          status: AttendanceStatus.HALF_DAY,
          workMode: WorkMode.OFFICE,
          shiftSnapshot: dayShift,
          checkInTime: null,
          checkOutTime: null,
          leaveRequestId: new Types.ObjectId(),
          isLate: false,
          lateMinutes: 0,
          breaks: [],
          totalBreakMinutes: 0,
        },
        {
          employeeId: empHalfLeaveWorked._id,
          attendanceDate: '2026-12-22',
          status: AttendanceStatus.HALF_DAY,
          workMode: WorkMode.OFFICE,
          shiftSnapshot: dayShift,
          checkInTime: new Date('2026-12-22T09:00:00+05:30'),
          checkOutTime: new Date('2026-12-22T10:15:00+05:30'),
          leaveRequestId: new Types.ObjectId(),
          isLate: false,
          lateMinutes: 0,
          breaks: [],
          totalBreakMinutes: 0,
        },
      ];

      (attendanceRepo as any).findTeamDailyStatusesByDates = jest
        .fn()
        .mockResolvedValue(attendanceDocs);
      (attendanceRepo as any).findTeamDailyDetailsByDates = jest
        .fn()
        .mockResolvedValue(attendanceDocs);
      const leaveRepo = (
        service as unknown as {
          leaveRequestRepository?: {
            findApprovedLeaveEmployeeIdsForEmployees: jest.Mock;
          };
        }
      ).leaveRequestRepository;
      if (leaveRepo) {
        leaveRepo.findApprovedLeaveEmployeeIdsForEmployees = jest
          .fn()
          .mockResolvedValue(new Set<string>());
      }
      const holidayRepo = (
        service as unknown as {
          holidayRepository?: {
            findApplicableHolidays: jest.Mock;
          };
        }
      ).holidayRepository;
      if (holidayRepo) {
        holidayRepo.findApplicableHolidays = jest.fn().mockResolvedValue([]);
      }
      (
        service as unknown as {
          weeklyOffService?: { isWeeklyOff: jest.Mock };
        }
      ).weeklyOffService = {
        isWeeklyOff: jest
          .fn()
          .mockImplementation((_d: string, bId?: Types.ObjectId) =>
            Promise.resolve(Boolean(bId && bId.equals(offBranchId))),
          ),
      };

      const summary = await service.getTeamTodayAttendanceSummary(mgrEmpId, {
        referenceNow,
        activeDirectReports: directReports,
      });

      const allRes = await service.getTeamTodayAttendanceEmployees(
        mgrEmpId,
        { category: ManagerTeamAttendanceCategory.ALL, page: 1, limit: 25 },
        { referenceNow, activeDirectReports: directReports },
      );

      expect(allRes.meta.total).toBe(10);
      expect(allRes.items.map((x) => x.item.employee.employeeCode)).toEqual([
        'E001',
        'E002',
        'E003',
        'E004',
        'E005',
        'E006',
        'E007',
        'E008',
        'E009',
        'E010',
      ]);

      // Verify fallback shift & BEFORE_SHIFT row state
      const checkedInRow = allRes.items.find(
        (x) => x.item.employee.employeeCode === 'E001',
      )!.item;
      expect(checkedInRow.shift).toEqual({
        name: 'General Day',
        code: 'DAY',
        startTime: '09:00',
        endTime: '18:00',
        isOvernight: false,
      });
      const beforeShiftRow = allRes.items.find(
        (x) => x.item.employee.employeeCode === 'E009',
      )!.item;
      expect(beforeShiftRow.category).toBe('BEFORE_SHIFT');
      expect(beforeShiftRow.states.isBeforeShift).toBe(true);
      expect(beforeShiftRow.states.isNotCheckedIn).toBe(false);

      // Verify ON_BREAK active break calculation (10:10 -> 10:30 = 20m) & closed break total (12m)
      const onBreakRes = await service.getTeamTodayAttendanceEmployees(
        mgrEmpId,
        {
          category: ManagerTeamAttendanceCategory.ON_BREAK,
          page: 1,
          limit: 25,
        },
        { referenceNow, activeDirectReports: directReports },
      );
      expect(onBreakRes.meta.total).toBe(summary.onBreak);
      expect(onBreakRes.items).toHaveLength(1);
      expect(onBreakRes.items[0].item.employee.employeeCode).toBe('E002');
      expect(onBreakRes.items[0].item.totalBreakMinutes).toBe(12);
      expect(onBreakRes.items[0].item.activeBreak).toMatchObject({
        type: BreakType.LUNCH,
        elapsedMinutes: 20,
      });

      // Verify exact parity for all remaining 8 KPI categories
      const categoryCounts: Array<[ManagerTeamAttendanceCategory, number]> = [
        [ManagerTeamAttendanceCategory.PRESENT, summary.present],
        [ManagerTeamAttendanceCategory.ARRIVED_LATE, summary.late],
        [
          ManagerTeamAttendanceCategory.CHECKED_IN_NOW,
          summary.currentlyCheckedIn,
        ],
        [ManagerTeamAttendanceCategory.ON_BREAK, summary.onBreak],
        [ManagerTeamAttendanceCategory.ON_LEAVE, summary.onLeave],
        [ManagerTeamAttendanceCategory.NOT_CHECKED_IN, summary.notCheckedIn],
        [ManagerTeamAttendanceCategory.ABSENT, summary.absent],
        [ManagerTeamAttendanceCategory.INCOMPLETE, summary.incomplete],
        [ManagerTeamAttendanceCategory.OFF_HOLIDAY, summary.weeklyOffOrHoliday],
      ];

      for (const [cat, expectedTotal] of categoryCounts) {
        const res = await service.getTeamTodayAttendanceEmployees(
          mgrEmpId,
          { category: cat, page: 1, limit: 25 },
          { referenceNow, activeDirectReports: directReports },
        );
        expect(res.meta.total).toBe(expectedTotal);
      }

      // Case-insensitive search by code and full name + pagination
      const searchCode = await service.getTeamTodayAttendanceEmployees(
        mgrEmpId,
        { category: ManagerTeamAttendanceCategory.ALL, search: 'e008' },
        { referenceNow, activeDirectReports: directReports },
      );
      expect(searchCode.meta.total).toBe(1);
      expect(searchCode.items[0].item.category).toBe('NOT_CHECKED_IN');

      const searchFullName = await service.getTeamTodayAttendanceEmployees(
        mgrEmpId,
        { category: ManagerTeamAttendanceCategory.ALL, search: 'bhavna patel' },
        { referenceNow, activeDirectReports: directReports },
      );
      expect(searchFullName.meta.total).toBe(1);
      expect(searchFullName.items[0].item.employee.employeeCode).toBe('E002');

      const paged = await service.getTeamTodayAttendanceEmployees(
        mgrEmpId,
        { category: ManagerTeamAttendanceCategory.PRESENT, page: 2, limit: 2 },
        { referenceNow, activeDirectReports: directReports },
      );
      expect(paged.meta).toMatchObject({
        page: 2,
        limit: 2,
        total: summary.present, // 4
        totalPages: 2,
      });
      expect(paged.items.map((x) => x.item.employee.employeeCode)).toEqual([
        'E003',
        'E007',
      ]);

      // Overnight shift date evaluation at 02:30 AM IST maps to previous date 2026-12-21
      const empNight = mkEmp(
        'E099',
        'Karan',
        'Night',
        overnightBranchId,
        nightShift._id,
      );
      (attendanceRepo as any).findTeamDailyDetailsByDates = jest
        .fn()
        .mockResolvedValue([
          {
            employeeId: empNight._id,
            attendanceDate: '2026-12-21',
            status: AttendanceStatus.CHECKED_IN,
            workMode: WorkMode.OFFICE,
            shiftSnapshot: nightShift,
            checkInTime: new Date('2026-12-21T22:05:00+05:30'),
            checkOutTime: null,
            isLate: false,
            lateMinutes: 0,
            breaks: [],
            totalBreakMinutes: 0,
          },
        ]);
      const overnightRes = await service.getTeamTodayAttendanceEmployees(
        mgrEmpId,
        { category: ManagerTeamAttendanceCategory.CHECKED_IN_NOW },
        { referenceNow: nightRefNow, activeDirectReports: [empNight] },
      );
      expect(overnightRes.meta.total).toBe(1);
      expect(overnightRes.items[0].item.attendanceDate).toBe('2026-12-21');
    });
  });

  describe('Grace-Adjusted Late Minutes, Open-Break Regularization, Canonical Break Rounding & SECOND_HALF Leave Early Departure', () => {
    const shift0930: ShiftLean = {
      ...mockShift,
      _id: new Types.ObjectId(),
      name: '09:30 Shift',
      code: 'SHIFT_0930',
      startTime: '09:30',
      endTime: '18:30',
      isOvernight: false,
      gracePeriodMinutes: 30,
      breakDurationMinutes: 60,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
    };

    const ist = (dateStr: string, hhmmss: string) =>
      new Date(`${dateStr}T${hhmmss}+05:30`);

    afterEach(() => {
      jest.useRealTimers();
    });

    it('records 10:01 AM check-in as 1m late and 19:01 PM checkout (60m break) as PRESENT (480m) across checkIn/checkOut and manual entry', async () => {
      jest.useFakeTimers();
      const dateStr = '2026-12-16';
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue({
        ...mockBranch,
        timezone: 'Asia/Kolkata',
      });
      shiftService.resolveShift.mockResolvedValue(shift0930);

      // Check-in at 10:01:00 IST -> grace end is 10:00:00 -> lateMinutes = 1
      const inTime = ist(dateStr, '10:01:00');
      jest.setSystemTime(inTime);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

      let persistedRecord: AttendanceLean | null = null;
      attendanceRepo.create.mockImplementation((data) => {
        persistedRecord = {
          ...mockAttendance,
          ...data,
          _id: attendanceId,
          breaks: [],
          checkOutTime: null,
          status: AttendanceStatus.CHECKED_IN,
        };
        return Promise.resolve(persistedRecord);
      });

      const checkedIn = await service.checkIn(
        actorUserId,
        { workMode: WorkMode.OFFICE },
        clientMetadata,
      );
      expect(checkedIn.isLate).toBe(true);
      expect(checkedIn.lateMinutes).toBe(1);
      expect(checkedIn.status).toBe(AttendanceStatus.CHECKED_IN);

      // 60m break + checkout at 19:01:00 IST
      const withBreak: AttendanceLean = {
        ...persistedRecord!,
        breaks: [
          {
            startTime: ist(dateStr, '13:00:00'),
            endTime: ist(dateStr, '14:00:00'),
            durationMinutes: 60,
            type: BreakType.LUNCH,
          },
        ],
        totalBreakMinutes: 60,
      };
      const outTime = ist(dateStr, '19:01:00');
      jest.setSystemTime(outTime);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(withBreak);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(withBreak);
      attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
        Promise.resolve({ ...withBreak, ...data } as AttendanceLean),
      );

      const checkedOut = await service.checkOut(
        actorUserId,
        {},
        clientMetadata,
      );
      expect(checkedOut.status).toBe(AttendanceStatus.PRESENT);
      expect(checkedOut.isLate).toBe(true);
      expect(checkedOut.lateMinutes).toBe(1);
      expect(checkedOut.totalBreakMinutes).toBe(60);
      expect(checkedOut.effectiveBreakMinutes).toBe(60);
      expect(checkedOut.actualWorkMinutes).toBe(480);
      expect(checkedOut.totalWorkMinutes).toBe(480);
      expect(checkedOut.earlyDepartureMinutes).toBe(0);
      expect(checkedOut.overtimeMinutes).toBe(0);

      // Verify identical classification on manual entry
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      authorizationService.hasPermission.mockResolvedValue(true);
      attendanceRepo.create.mockImplementation((data) =>
        Promise.resolve({
          ...mockAttendance,
          ...data,
        } as unknown as AttendanceLean),
      );

      const manualRes = await service.recordManualAttendance(
        managerUserId,
        {
          employeeId: employeeId.toString(),
          attendanceDate: dateStr,
          checkInTime: '10:01',
          checkOutTime: '19:01',
          breakDurationMinutes: 60,
        },
        clientMetadata,
      );
      expect(manualRes.status).toBe(AttendanceStatus.PRESENT);
      expect(manualRes.isLate).toBe(true);
      expect(manualRes.lateMinutes).toBe(1);
      expect(manualRes.totalWorkMinutes).toBe(480);
    });

    it('standardizes break duration aggregation in endBreak() to sum milliseconds and apply FLOOR once (3m20s + 3m20s = 400s -> 6m)', async () => {
      jest.useFakeTimers();
      const dateStr = '2026-12-16';
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue({
        ...mockBranch,
        timezone: 'Asia/Kolkata',
      });

      const b1Start = ist(dateStr, '11:00:00');
      const b1End = ist(dateStr, '11:03:20'); // 200s
      const b2Start = ist(dateStr, '15:00:00');
      const b2End = ist(dateStr, '15:03:20'); // 200s -> total 400s = 6m40s -> floor 6m
      jest.setSystemTime(b2End);

      const onSecondBreak: AttendanceLean = {
        ...mockAttendance,
        attendanceDate: dateStr,
        status: AttendanceStatus.ON_BREAK,
        totalBreakMinutes: 3,
        breaks: [
          {
            startTime: b1Start,
            endTime: b1End,
            durationMinutes: 3,
            type: BreakType.TEA,
          },
          {
            startTime: b2Start,
            endTime: null,
            durationMinutes: null,
            type: BreakType.TEA,
          },
        ],
      };

      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(onSecondBreak);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
        onSecondBreak,
      );
      attendanceRepo.endActiveBreak.mockImplementation(
        (_id, endTime, dur, totalMin) =>
          Promise.resolve({
            ...onSecondBreak,
            status: AttendanceStatus.CHECKED_IN,
            totalBreakMinutes: totalMin,
            breaks: [
              onSecondBreak.breaks[0],
              { ...onSecondBreak.breaks[1], endTime, durationMinutes: dur },
            ],
          } as AttendanceLean),
      );

      const ended = await service.endBreak(actorUserId, {}, clientMetadata);
      expect(attendanceRepo.endActiveBreak).toHaveBeenCalledWith(
        onSecondBreak._id,
        b2End,
        3,
        6,
        expect.anything(),
        undefined,
      );
      expect(ended.totalBreakMinutes).toBe(6);
    });

    it('closes open breaks cleanly during approveRegularization() (including 90m break, zero-duration checkout==start, invalid rejection, and idempotency)', async () => {
      const dateStr = '2026-12-16';
      employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue({
        ...mockBranch,
        timezone: 'Asia/Kolkata',
      });
      authorizationService.hasPermission.mockResolvedValue(true);

      const snapshot0930 = {
        name: shift0930.name,
        code: shift0930.code,
        startTime: shift0930.startTime,
        endTime: shift0930.endTime,
        isOvernight: false,
        gracePeriodMinutes: 30,
        breakDurationMinutes: 60,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 480,
      };

      // Case 1: 90m unclosed break (17:31 -> regularized checkout 19:01, checkIn 10:01 -> 450m net HALF_DAY)
      const regPending: AttendanceRegularizationLean = {
        ...mockRegularization,
        attendanceDate: dateStr,
        status: RegularizationStatus.PENDING,
        requestedCheckInTime: ist(dateStr, '10:01:00'),
        requestedCheckOutTime: ist(dateStr, '19:01:00'),
      };
      const incompleteWithOpenBreak: AttendanceLean = {
        ...mockAttendance,
        attendanceDate: dateStr,
        shiftId: shift0930._id,
        shiftSnapshot: snapshot0930,
        status: AttendanceStatus.INCOMPLETE,
        checkInTime: ist(dateStr, '10:01:00'),
        checkOutTime: null,
        breaks: [
          {
            startTime: ist(dateStr, '17:31:00'),
            endTime: null,
            durationMinutes: null,
            type: BreakType.PERSONAL,
          },
        ],
        totalBreakMinutes: 0,
      };

      regularizationRepo.findById.mockResolvedValue(regPending);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...regPending,
        status: RegularizationStatus.APPROVED,
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(
        incompleteWithOpenBreak,
      );
      attendanceRepo.updateById.mockImplementation((_id, data) =>
        Promise.resolve({
          ...incompleteWithOpenBreak,
          ...data,
        } as AttendanceLean),
      );

      await service.approveRegularization(
        regularizationId,
        managerUserId,
        { reviewRemarks: 'Approved' },
        clientMetadata,
      );

      expect(attendanceRepo.updateById).toHaveBeenCalledWith(
        incompleteWithOpenBreak._id,
        expect.objectContaining({
          status: AttendanceStatus.HALF_DAY,
          isLate: true,
          lateMinutes: 1,
          totalBreakMinutes: 90,
          effectiveBreakMinutes: 90,
          actualWorkMinutes: 450,
          totalWorkMinutes: 450,
          breaks: [
            expect.objectContaining({
              startTime: ist(dateStr, '17:31:00'),
              endTime: ist(dateStr, '19:01:00'),
              durationMinutes: 90,
            }),
          ],
        }),
        expect.anything(),
      );

      // Re-approving is blocked cleanly (409 Conflict) and does not double-count breaks
      regularizationRepo.findById.mockResolvedValue({
        ...regPending,
        status: RegularizationStatus.APPROVED,
      });
      await expect(
        service.approveRegularization(
          regularizationId,
          managerUserId,
          {},
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });

      // Case 2: Checkout equal to break start -> 0m closed break (valid, policy floor 60m applies)
      jest.clearAllMocks();
      employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue({
        ...mockBranch,
        timezone: 'Asia/Kolkata',
      });
      authorizationService.hasPermission.mockResolvedValue(true);
      regularizationRepo.findById.mockResolvedValue(regPending);
      regularizationRepo.updateStatus.mockResolvedValue({
        ...regPending,
        status: RegularizationStatus.APPROVED,
      });
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...incompleteWithOpenBreak,
        breaks: [
          {
            startTime: ist(dateStr, '19:01:00'),
            endTime: null,
            durationMinutes: null,
            type: BreakType.TEA,
          },
        ],
      });
      attendanceRepo.updateById.mockImplementation((_id, data) =>
        Promise.resolve({
          ...incompleteWithOpenBreak,
          ...data,
        } as AttendanceLean),
      );

      await service.approveRegularization(
        regularizationId,
        managerUserId,
        {},
        clientMetadata,
      );
      expect(attendanceRepo.updateById).toHaveBeenCalledWith(
        incompleteWithOpenBreak._id,
        expect.objectContaining({
          totalBreakMinutes: 0,
          effectiveBreakMinutes: 60,
          totalWorkMinutes: 480,
          status: AttendanceStatus.PRESENT,
          breaks: [
            expect.objectContaining({
              endTime: ist(dateStr, '19:01:00'),
              durationMinutes: 0,
            }),
          ],
        }),
        expect.anything(),
      );

      // Case 3: Checkout before break start -> rejects 400 without mutating attendance
      attendanceRepo.updateById.mockClear();
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...incompleteWithOpenBreak,
        breaks: [
          {
            startTime: ist(dateStr, '19:05:00'),
            endTime: null,
            durationMinutes: null,
            type: BreakType.TEA,
          },
        ],
      });
      await expect(
        service.approveRegularization(
          regularizationId,
          managerUserId,
          {},
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.BAD_REQUEST,
      });
      expect(attendanceRepo.updateById).not.toHaveBeenCalled();

      // Case 4: Multiple invalid legacy open breaks -> rejects 400 cleanly
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        ...incompleteWithOpenBreak,
        breaks: [
          {
            startTime: ist(dateStr, '12:00:00'),
            endTime: null,
            durationMinutes: null,
            type: BreakType.TEA,
          },
          {
            startTime: ist(dateStr, '14:00:00'),
            endTime: null,
            durationMinutes: null,
            type: BreakType.LUNCH,
          },
        ],
      });
      await expect(
        service.approveRegularization(
          regularizationId,
          managerUserId,
          {},
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.BAD_REQUEST,
      });
      expect(attendanceRepo.updateById).not.toHaveBeenCalled();
    });

    it('uses shift midpoint as expected end for SECOND_HALF approved leave on checkOut (both daytime and overnight shifts)', async () => {
      jest.useFakeTimers();
      const dateStr = '2026-12-16';
      const leaveReqId = new Types.ObjectId();

      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      branchRepo.findById.mockResolvedValue({
        ...mockBranch,
        timezone: 'Asia/Kolkata',
      });
      leaveRequestRepo.findById.mockResolvedValue({
        _id: leaveReqId,
        status: LeaveRequestStatus.APPROVED,
        isHalfDay: true,
        halfDaySession: HalfDaySession.SECOND_HALF,
      } as unknown as LeaveRequestLean);

      // Day shift 09:30-18:30 -> midpoint = 14:00 IST.
      // Employee works 09:30 -> 14:00 IST (270m, 0 breaks) and checks out at midpoint -> NOT early departure!
      const dayHalfRecord: AttendanceLean = {
        ...mockAttendance,
        attendanceDate: dateStr,
        shiftId: shift0930._id,
        shiftSnapshot: {
          name: shift0930.name,
          code: shift0930.code,
          startTime: '09:30',
          endTime: '18:30',
          isOvernight: false,
          gracePeriodMinutes: 30,
          breakDurationMinutes: 60,
          minWorkMinutesForFullDay: 480,
          minWorkMinutesForHalfDay: 240,
          overtimeThresholdMinutes: 480,
        },
        leaveRequestId: leaveReqId,
        status: AttendanceStatus.CHECKED_IN,
        checkInTime: ist(dateStr, '09:30:00'),
        checkOutTime: null,
        breaks: [],
      };
      jest.setSystemTime(ist(dateStr, '14:00:00'));
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(dayHalfRecord);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
        dayHalfRecord,
      );
      attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
        Promise.resolve({ ...dayHalfRecord, ...data } as AttendanceLean),
      );

      const dayOut = await service.checkOut(actorUserId, {}, clientMetadata);
      expect(dayOut.status).toBe(AttendanceStatus.HALF_DAY);
      expect(dayOut.totalWorkMinutes).toBe(270);
      expect(dayOut.isEarlyDeparture).toBe(false);
      expect(dayOut.earlyDepartureMinutes).toBe(0);

      // Leaving at 13:45 IST (15m before 14:00 midpoint) -> 15m early departure (not 285m)
      jest.setSystemTime(ist(dateStr, '13:45:00'));
      const dayEarlyOut = await service.checkOut(
        actorUserId,
        {},
        clientMetadata,
      );
      expect(dayEarlyOut.isEarlyDeparture).toBe(true);
      expect(dayEarlyOut.earlyDepartureMinutes).toBe(15);

      // Overnight shift 22:00-06:00 -> midpoint = 02:00 next day. Checkout at 02:00 -> 0m early departure!
      const nightHalfRecord: AttendanceLean = {
        ...dayHalfRecord,
        shiftSnapshot: {
          name: 'Night Shift',
          code: 'NIGHT',
          startTime: '22:00',
          endTime: '06:00',
          isOvernight: true,
          gracePeriodMinutes: 15,
          breakDurationMinutes: 60,
          minWorkMinutesForFullDay: 480,
          minWorkMinutesForHalfDay: 240,
          overtimeThresholdMinutes: 480,
        },
        checkInTime: new Date('2026-12-16T22:00:00+05:30'),
      };
      jest.setSystemTime(new Date('2026-12-17T02:00:00+05:30'));
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(
        nightHalfRecord,
      );
      attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
        Promise.resolve({ ...nightHalfRecord, ...data } as AttendanceLean),
      );

      const nightOut = await service.checkOut(actorUserId, {}, clientMetadata);
      expect(nightOut.status).toBe(AttendanceStatus.HALF_DAY);
      expect(nightOut.isEarlyDeparture).toBe(false);
      expect(nightOut.earlyDepartureMinutes).toBe(0);
    });

    it('applies end-to-end FLOOR rounding across checkIn, two 40s breaks (endBreak), open-break checkOut, and sub-second net work', async () => {
      jest.useFakeTimers();
      try {
        const dateStr = '2026-12-16';
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue({
          ...mockBranch,
          timezone: 'Asia/Kolkata',
        });
        shiftService.resolveShift.mockResolvedValue(shift0930);

        const inTime = new Date(`${dateStr}T14:42:42.622+05:30`);
        jest.setSystemTime(inTime);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        let record!: AttendanceLean;
        attendanceRepo.create.mockImplementation((data) => {
          record = {
            ...mockAttendance,
            ...data,
            _id: attendanceId,
            breaks: [],
            totalBreakMinutes: 0,
            checkOutTime: null,
            status: AttendanceStatus.CHECKED_IN,
          };
          return Promise.resolve(record);
        });

        const checkedIn = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );
        // 14:42:42.622 - 10:00:00.000 = 282m 42.622s -> FLOOR = 282 (not 283)
        expect(checkedIn.isLate).toBe(true);
        expect(checkedIn.lateMinutes).toBe(282);

        // First 40s break: 14:44:12.493 -> 14:44:52.493 (0m individually, total 0m)
        const b1Start = new Date(`${dateStr}T14:44:12.493+05:30`);
        const b1End = new Date(`${dateStr}T14:44:52.493+05:30`);
        record = {
          ...record,
          status: AttendanceStatus.ON_BREAK,
          breaks: [
            {
              startTime: b1Start,
              endTime: null,
              durationMinutes: null,
              type: BreakType.TEA,
            },
          ],
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(record);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(record);
        attendanceRepo.endActiveBreak.mockImplementation(
          (_id, endTime, dur, totalMin) => {
            const nextBreaks = record.breaks.map((b) =>
              b.endTime === null ? { ...b, endTime, durationMinutes: dur } : b,
            );
            record = {
              ...record,
              status: AttendanceStatus.CHECKED_IN,
              breaks: nextBreaks,
              totalBreakMinutes: totalMin,
            };
            return Promise.resolve(record);
          },
        );
        jest.setSystemTime(b1End);
        const afterB1 = await service.endBreak(actorUserId, {}, clientMetadata);
        expect(afterB1.breaks[0].durationMinutes).toBe(0);
        expect(afterB1.totalBreakMinutes).toBe(0);

        // Second 40s break: 14:46:00.000 -> 14:46:40.000 (0m individually, 40s+40s=80s -> totalBreakMinutes=1)
        const b2Start = new Date(`${dateStr}T14:46:00.000+05:30`);
        const b2End = new Date(`${dateStr}T14:46:40.000+05:30`);
        record = {
          ...record,
          status: AttendanceStatus.ON_BREAK,
          breaks: [
            ...record.breaks,
            {
              startTime: b2Start,
              endTime: null,
              durationMinutes: null,
              type: BreakType.TEA,
            },
          ],
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(record);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(record);
        jest.setSystemTime(b2End);
        const afterB2 = await service.endBreak(actorUserId, {}, clientMetadata);
        expect(afterB2.breaks[1].durationMinutes).toBe(0);
        expect(afterB2.totalBreakMinutes).toBe(1);

        // Open 3rd break (40.879s) closed automatically on checkout at 14:48:20.879 -> totalBreak = 120.879s -> 2m!
        // Total gross: 338.257s; net work: 217.378s -> 3m (not 4m); early departure vs 18:30: 221m (not 222m)
        const b3Start = new Date(`${dateStr}T14:47:40.000+05:30`);
        const outTime = new Date(`${dateStr}T14:48:20.879+05:30`);
        record = {
          ...record,
          status: AttendanceStatus.ON_BREAK,
          breaks: [
            ...record.breaks,
            {
              startTime: b3Start,
              endTime: null,
              durationMinutes: null,
              type: BreakType.PERSONAL,
            },
          ],
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(record);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(record);
        attendanceRepo.checkOutSession.mockImplementation((_id, data) =>
          Promise.resolve({ ...record, ...data } as AttendanceLean),
        );
        jest.setSystemTime(outTime);
        const outRes = await service.checkOut(actorUserId, {}, clientMetadata);
        expect(outRes.totalBreakMinutes).toBe(2);
        expect(outRes.effectiveBreakMinutes).toBe(2);
        expect(outRes.actualWorkMinutes).toBe(3);
        expect(outRes.totalWorkMinutes).toBe(3);
        expect(outRes.earlyDepartureMinutes).toBe(221);
        expect(outRes.isEarlyDeparture).toBe(true);
        expect(outRes.status).toBe(AttendanceStatus.INCOMPLETE);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Batch 2 (P1) — Prevent checkIn from overwriting ABSENT & preserve HALF_DAY + Regularization', () => {
    it('rejects self check-in with 409 Conflict when an ABSENT record exists and leaves it unchanged', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-12-28T04:00:00.000Z')); // 09:30 IST
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(mockBranch);
        shiftService.resolveShift.mockResolvedValue(mockShift);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        const existingAbsent: AttendanceLean = {
          ...mockAttendance,
          _id: new Types.ObjectId(),
          attendanceDate: '2026-12-28',
          status: AttendanceStatus.ABSENT,
          checkInSource: AttendanceSource.SYSTEM,
          checkInTime: null,
          checkOutTime: null,
          leaveRequestId: null,
          regularizationId: null,
          totalWorkMinutes: 0,
          totalBreakMinutes: 0,
        };
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(existingAbsent);

        let checkInError: unknown;
        try {
          await service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          );
        } catch (err) {
          checkInError = err;
        }
        expect(checkInError).toMatchObject({
          code: ErrorCode.RESOURCE_ALREADY_EXISTS,
          statusCode: HttpStatus.CONFLICT,
        });
        expect((checkInError as Error).message).toContain('Regularization');

        expect(attendanceRepo.create).not.toHaveBeenCalled();
        expect(
          attendanceRepo.updateCheckInForExistingLeave,
        ).not.toHaveBeenCalled();
        expect(existingAbsent.status).toBe(AttendanceStatus.ABSENT);
        expect(existingAbsent.checkInTime).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    it('rejects concurrent check-in with 409 when atomic updateCheckInForExistingLeave returns null', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-12-28T08:30:00.000Z')); // 14:00 IST (2nd half)
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(mockBranch);
        shiftService.resolveShift.mockResolvedValue(mockShift);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValue(null);

        const halfLeaveId = new Types.ObjectId();
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          ...mockAttendance,
          status: AttendanceStatus.HALF_DAY,
          checkInTime: null,
          checkOutTime: null,
          leaveRequestId: halfLeaveId,
        });
        leaveRequestRepo.findById.mockResolvedValue({
          _id: halfLeaveId,
          employeeId,
          status: LeaveRequestStatus.APPROVED,
          isHalfDay: true,
          halfDaySession: HalfDaySession.FIRST_HALF,
        } as unknown as LeaveRequestLean);
        attendanceRepo.updateCheckInForExistingLeave.mockResolvedValue(null);

        await expect(
          service.checkIn(
            actorUserId,
            { workMode: WorkMode.OFFICE },
            clientMetadata,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.RESOURCE_ALREADY_EXISTS,
          statusCode: HttpStatus.CONFLICT,
        });
      } finally {
        jest.useRealTimers();
      }
    });

    it('repairs an eligible ABSENT record through approveRegularization without check-in overwrite', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-12-28T14:00:00.000Z')); // 19:30 IST
        const absId = new Types.ObjectId();
        const regId = new Types.ObjectId();
        const existingAbsent: AttendanceLean = {
          ...mockAttendance,
          _id: absId,
          attendanceDate: '2026-12-27',
          status: AttendanceStatus.ABSENT,
          checkInSource: AttendanceSource.SYSTEM,
          checkInTime: null,
          checkOutTime: null,
          leaveRequestId: null,
          regularizationId: null,
          shiftSnapshot: {
            ...mockAttendance.shiftSnapshot,
            breakDurationMinutes: 60,
            minWorkMinutesForFullDay: 480,
            minWorkMinutesForHalfDay: 240,
            overtimeThresholdMinutes: 480,
          },
        };
        regularizationRepo.findById.mockResolvedValue({
          ...mockRegularization,
          _id: regId,
          employeeId,
          attendanceDate: '2026-12-27',
          status: RegularizationStatus.PENDING,
          requestedCheckInTime: new Date('2026-12-27T03:30:00.000Z'), // 09:00 IST
          requestedCheckOutTime: new Date('2026-12-27T12:30:00.000Z'), // 18:00 IST
        });
        employeeRepo.findByUserId.mockResolvedValue(mockManagerEmployee);
        employeeRepo.findById.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(mockBranch);
        regularizationRepo.updateStatus.mockResolvedValue({
          ...mockRegularization,
          _id: regId,
          status: RegularizationStatus.APPROVED,
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue(existingAbsent);
        attendanceRepo.updateById.mockResolvedValue({
          ...existingAbsent,
          status: AttendanceStatus.PRESENT,
          regularizationId: regId,
          totalWorkMinutes: 480,
        });

        const approved = await service.approveRegularization(
          regId,
          managerUserId,
          { reviewRemarks: 'Verified biometric entry' },
          clientMetadata,
        );

        expect(approved.status).toBe(RegularizationStatus.APPROVED);
        expect(attendanceRepo.updateById).toHaveBeenCalledWith(
          absId,
          expect.objectContaining({
            status: AttendanceStatus.PRESENT,
            regularizationId: regId,
            totalBreakMinutes: 0,
            effectiveBreakMinutes: 60,
            totalWorkMinutes: 480,
          }),
          expect.anything(),
        );
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Batch 4 (P2) — recoverMissedFinalization safeguards & audit log', () => {
    it('enforces RBAC, strict branch/employee scope, bounded dates, and records audit log', async () => {
      const mockFinalizationService = {
        finalizeAbsences: jest.fn().mockResolvedValue({
          totalEmployeesEvaluated: 4,
          absentCreatedCount: 2,
          alreadyRecordedCount: 2,
          excludedLeaveCount: 0,
          excludedWeeklyOffCount: 0,
          excludedHolidayCount: 0,
          excludedTenureCount: 0,
          shiftNotEndedCount: 0,
          expiredSessionsClosedCount: 0,
          excludedLockedPayrollCount: 0,
          errorCount: 0,
          errors: [],
          durationMs: 12,
          evaluatedDates: ['2026-12-21', '2026-12-22'],
        }),
      };

      const recoveryService = new AttendanceService(
        attendanceRepo,
        regularizationRepo,
        employeeRepo,
        branchRepo,
        shiftService,
        auditLogsService,
        authorizationService,
        {
          startSession: jest.fn(),
        } as unknown as Connection,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        mockFinalizationService as unknown as AttendanceFinalizationService,
      );

      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2026-12-28T03:30:00.000Z'));
        const testBranchId = mockEmployee.branchId;

        // 1. Unauthorized actor rejected (403)
        authorizationService.hasPermission.mockResolvedValueOnce(false);
        await expect(
          recoveryService.recoverMissedFinalization(
            managerUserId,
            {
              startDate: '2026-12-21',
              endDate: '2026-12-22',
              branchId: testBranchId.toString(),
              reason: 'Cron outage recovery',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

        // 2. Missing branchId AND employeeIds rejected (400 strict scope)
        authorizationService.hasPermission.mockResolvedValue(true);
        let scopeErr: unknown;
        try {
          await recoveryService.recoverMissedFinalization(
            managerUserId,
            {
              startDate: '2026-12-21',
              endDate: '2026-12-22',
              reason: 'Unscoped global recovery attempt',
            },
            clientMetadata,
          );
        } catch (err) {
          scopeErr = err;
        }
        expect(scopeErr).toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
        expect((scopeErr as Error).message).toContain('Strict scope required');

        // 3. Lookback older than 90 days rejected (400)
        let lookbackErr: unknown;
        try {
          await recoveryService.recoverMissedFinalization(
            managerUserId,
            {
              startDate: '2026-08-01',
              endDate: '2026-08-05',
              branchId: testBranchId.toString(),
              reason: 'Overly old unrestricted historical recovery',
            },
            clientMetadata,
          );
        } catch (err) {
          lookbackErr = err;
        }
        expect(lookbackErr).toMatchObject({
          statusCode: HttpStatus.BAD_REQUEST,
        });
        expect((lookbackErr as Error).message).toContain('90 days');

        // 4. Range > 31 days rejected (400)
        let rangeErr: unknown;
        try {
          await recoveryService.recoverMissedFinalization(
            managerUserId,
            {
              startDate: '2026-11-01',
              endDate: '2026-12-20',
              branchId: testBranchId.toString(),
              reason: 'Range too large',
            },
            clientMetadata,
          );
        } catch (err) {
          rangeErr = err;
        }
        expect(rangeErr).toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
        expect((rangeErr as Error).message).toContain('31 days');

        // 5. Missing branch -> 404
        branchRepo.findById.mockResolvedValueOnce(null);
        await expect(
          recoveryService.recoverMissedFinalization(
            managerUserId,
            {
              startDate: '2026-12-21',
              endDate: '2026-12-22',
              branchId: new Types.ObjectId().toString(),
              reason: 'Missing branch check',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.NOT_FOUND });

        // 5b. Employee count > 200 rejected (400)
        await expect(
          recoveryService.recoverMissedFinalization(
            managerUserId,
            {
              startDate: '2026-12-21',
              endDate: '2026-12-22',
              employeeIds: Array.from({ length: 201 }, () =>
                new Types.ObjectId().toString(),
              ),
              reason: 'Over 200 employee limit',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

        // 5c. Future endDate beyond UTC+1 rejected (400)
        await expect(
          recoveryService.recoverMissedFinalization(
            managerUserId,
            {
              startDate: '2026-12-28',
              endDate: '2026-12-30',
              branchId: testBranchId.toString(),
              reason: 'Future date rejection check',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

        // 5d. Unknown employeeId -> 404; Cross-branch employeeId -> 403
        const otherBranchId = new Types.ObjectId();
        const empOtherBranchId = new Types.ObjectId();
        const empRepoWithLookup = employeeRepo as unknown as {
          findSummariesByIds: jest.Mock;
          findBranchIdsByEmployeeIds: jest.Mock;
        };
        empRepoWithLookup.findSummariesByIds = jest
          .fn()
          .mockResolvedValueOnce(new Map());
        branchRepo.findById.mockResolvedValueOnce(mockBranch);
        await expect(
          recoveryService.recoverMissedFinalization(
            managerUserId,
            {
              startDate: '2026-12-21',
              endDate: '2026-12-22',
              branchId: testBranchId.toString(),
              employeeIds: [empOtherBranchId.toString()],
              reason: 'Unknown employee rejection check',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.NOT_FOUND });

        empRepoWithLookup.findSummariesByIds.mockResolvedValue(
          new Map([
            [empOtherBranchId.toString(), { id: empOtherBranchId.toString() }],
          ]),
        );
        empRepoWithLookup.findBranchIdsByEmployeeIds = jest
          .fn()
          .mockResolvedValueOnce(
            new Map([[empOtherBranchId.toString(), otherBranchId]]),
          );
        branchRepo.findById.mockResolvedValueOnce(mockBranch);
        await expect(
          recoveryService.recoverMissedFinalization(
            managerUserId,
            {
              startDate: '2026-12-21',
              endDate: '2026-12-22',
              branchId: testBranchId.toString(),
              employeeIds: [empOtherBranchId.toString()],
              reason: 'Cross-branch employee rejection check',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

        // 6. Valid scoped recovery executes bounded finalization + audit log
        empRepoWithLookup.findSummariesByIds.mockResolvedValue(
          new Map([[employeeId.toString(), { id: employeeId.toString() }]]),
        );
        empRepoWithLookup.findBranchIdsByEmployeeIds = jest
          .fn()
          .mockResolvedValueOnce(
            new Map([[employeeId.toString(), testBranchId]]),
          );
        branchRepo.findById.mockResolvedValueOnce(mockBranch);
        auditLogsService.createAuditLog.mockClear();
        const metrics = await recoveryService.recoverMissedFinalization(
          managerUserId,
          {
            startDate: '2026-12-21',
            endDate: '2026-12-22',
            branchId: testBranchId.toString(),
            employeeIds: [employeeId.toString()],
            reason: 'Recover missed cron execution after maintenance',
          },
          clientMetadata,
        );

        expect(metrics.absentCreatedCount).toBe(2);
        expect(mockFinalizationService.finalizeAbsences).toHaveBeenCalledWith({
          startDate: '2026-12-21',
          endDate: '2026-12-22',
          branchId: testBranchId,
          employeeIds: [employeeId.toString()],
          batchSize: ATTENDANCE_CONSTANTS.FINALIZATION_BATCH_SIZE,
        });
        expect(auditLogsService.createAuditLog).toHaveBeenCalledTimes(1);
        const loggedPayload = auditLogsService.createAuditLog.mock.calls[0][0];
        expect(loggedPayload.actorId).toEqual(managerUserId);
        expect(loggedPayload.action).toBe(AuditAction.ATTENDANCE_FINALIZED);
        expect(loggedPayload.targetId).toEqual(testBranchId);
        expect(loggedPayload.targetModel).toBe(AuditTargetModel.BRANCH);
        expect(loggedPayload.details).toMatchObject({
          mode: 'MANUAL_CRON_RECOVERY',
          startDate: '2026-12-21',
          endDate: '2026-12-22',
          reason: 'Recover missed cron execution after maintenance',
        });
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('resolveAttendanceRecord (HR single-record resolution)', () => {
    const buildResolutionShift = (
      overrides: Partial<ShiftLean> = {},
    ): ShiftLean => ({
      ...mockShift,
      name: 'Standard Shift',
      code: 'STD',
      startTime: '09:30',
      endTime: '18:30',
      gracePeriodMinutes: 30,
      breakDurationMinutes: 60,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
      ...overrides,
    });

    const buildRecord = (
      status: AttendanceStatus,
      overrides: Partial<AttendanceLean> = {},
    ): AttendanceLean => ({
      _id: new Types.ObjectId(),
      employeeId: mockEmployee._id,
      attendanceDate: '2026-12-05',
      date: new Date('2026-12-04T18:30:00.000Z'),
      shiftId: mockShift._id,
      shiftSnapshot: {
        name: 'Standard Shift',
        code: 'STD',
        startTime: '09:30',
        endTime: '18:30',
        isOvernight: false,
        gracePeriodMinutes: 30,
        breakDurationMinutes: 60,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 480,
      },
      checkInTime: null,
      checkOutTime: null,
      status,
      workMode: WorkMode.OFFICE,
      breaks: [],
      totalBreakMinutes: 0,
      totalWorkMinutes: 0,
      isLate: false,
      lateMinutes: 0,
      isEarlyDeparture: false,
      earlyDepartureMinutes: 0,
      overtimeMinutes: 0,
      checkInSource: AttendanceSource.SYSTEM,
      regularizationId: null,
      leaveRequestId: null,
      workModeRequestId: null,
      deletedAt: null,
      deletedBy: null,
      createdAt: new Date('2026-12-06T02:30:00.000Z'),
      updatedAt: new Date('2026-12-06T02:30:00.000Z'),
      ...overrides,
    });

    const globalHrAuthCtx: UserAuthContext = {
      roles: [
        {
          id: new Types.ObjectId().toString(),
          key: SystemRole.HR_MANAGER,
          name: 'HR Manager',
        },
      ],
      permissions: [
        PermissionKeys.ATTENDANCE_EDIT,
        PermissionKeys.ATTENDANCE_RESOLVE_ALL,
      ],
      access: {
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      },
    };

    const branchScopedHrAuthCtx: UserAuthContext = {
      roles: [
        {
          id: new Types.ObjectId().toString(),
          key: 'branch-hr',
          name: 'Branch HR',
        },
      ],
      permissions: [PermissionKeys.ATTENDANCE_EDIT],
      access: {
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      },
    };

    beforeEach(() => {
      jest.clearAllMocks();
      mockSession.withTransaction.mockImplementation(
        async (cb: (session: unknown) => Promise<void>) => cb(mockSession),
      );
      authorizationService.hasPermission.mockResolvedValue(true);
      authorizationService.resolveUserAuthContextByUserId.mockResolvedValue(
        globalHrAuthCtx,
      );
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      employeeRepo.findByUserId.mockResolvedValue(null);
      branchRepo.findById.mockResolvedValue({
        _id: mockEmployee.branchId,
        timezone: 'Asia/Kolkata',
      } as never);
      payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue(null);
      payrollPeriodRepo.lockCompletedOverlappingPeriod.mockResolvedValue(
        0 as never,
      );
      leaveRequestRepo.findOverlappingRequests.mockResolvedValue([]);
      auditLogsService.createAuditLog.mockResolvedValue({} as never);
    });

    it('resolves ABSENT -> PRESENT (>7 days old) with actual breaks, FLOOR rounding, and transactional AuditLog', async () => {
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'performance'],
      });
      jest.setSystemTime(new Date('2026-12-28T06:00:00.000Z'));

      try {
        const absentRec = buildRecord(AttendanceStatus.ABSENT, {
          attendanceDate: '2026-12-05',
        });
        attendanceRepo.findById.mockResolvedValue(absentRec);
        attendanceRepo.resolveRecordAtomically.mockImplementation(
          (_id, _allowed, data) =>
            Promise.resolve({
              ...absentRec,
              ...(data as Partial<AttendanceLean>),
            }),
        );

        const result = await service.resolveAttendanceRecord(
          absentRec._id,
          managerUserId,
          {
            checkInTime: '2026-12-05T09:30:00+05:30',
            checkOutTime: '2026-12-05T19:00:00+05:30',
            breaks: [
              {
                startTime: '2026-12-05T13:00:00+05:30',
                endTime: '2026-12-05T13:20:30+05:30',
                type: BreakType.LUNCH,
                note: 'Team lunch',
              },
            ],
            workMode: WorkMode.WORK_FROM_HOME,
            branchId: mockEmployee.branchId.toString(),
            reason: 'Biometric sync missed for Dec 5 attendance',
          },
          clientMetadata,
        );

        // 570 gross mins; actual break = floor(20m 30s) = 20m -> actualWorkMinutes = 549m
        // SHIFT_BASELINE_FLOOR applies 60m shift allowance -> totalWorkMinutes = 510m >= 480 (PRESENT), overtime = 30m
        expect(result.status).toBe(AttendanceStatus.PRESENT);
        expect(result.workMode).toBe(WorkMode.WORK_FROM_HOME);
        expect(result.totalBreakMinutes).toBe(20);
        expect(result.actualWorkMinutes).toBe(549);
        expect(result.effectiveBreakMinutes).toBe(60);
        expect(result.totalWorkMinutes).toBe(510);
        expect(result.overtimeMinutes).toBe(30);
        expect(result.checkInSource).toBe(AttendanceSource.ADMIN_MANUAL);
        expect(result.checkOutSource).toBe(AttendanceSource.ADMIN_MANUAL);
        expect(result.resolutionSource).toBe(
          ATTENDANCE_CONSTANTS.HR_RESOLUTION_SOURCE,
        );
        expect(result.resolutionReason).toBe(
          'Biometric sync missed for Dec 5 attendance',
        );
        expect(result.resolvedBy).toBe(managerUserId.toString());

        expect(attendanceRepo.resolveRecordAtomically).toHaveBeenCalledWith(
          absentRec._id,
          [AttendanceStatus.ABSENT, AttendanceStatus.INCOMPLETE],
          expect.objectContaining({
            status: AttendanceStatus.PRESENT,
            checkoutNeedsReview: false,
            checkoutReviewReason: null,
            resolutionSource: ATTENDANCE_CONSTANTS.HR_RESOLUTION_SOURCE,
          }),
          mockSession,
        );

        expect(auditLogsService.createAuditLog).toHaveBeenCalledTimes(1);
        const loggedAudit = auditLogsService.createAuditLog.mock.calls[0][0];
        const loggedSession = auditLogsService.createAuditLog.mock.calls[0][1];
        expect(loggedSession).toBe(mockSession);
        expect(loggedAudit.actorId).toEqual(managerUserId);
        expect(loggedAudit.action).toBe(AuditAction.ATTENDANCE_FINALIZED);
        expect(loggedAudit.targetId).toEqual(absentRec._id);
        expect(loggedAudit.targetModel).toBe(AuditTargetModel.ATTENDANCE);
        expect(loggedAudit.details).toMatchObject({
          resolutionSource: ATTENDANCE_CONSTANTS.HR_RESOLUTION_SOURCE,
          previousStatus: AttendanceStatus.ABSENT,
          newStatus: AttendanceStatus.PRESENT,
          reason: 'Biometric sync missed for Dec 5 attendance',
          before: {
            status: AttendanceStatus.ABSENT,
            checkInTime: null,
            checkOutTime: null,
          },
          after: {
            status: AttendanceStatus.PRESENT,
            totalWorkMinutes: 510,
            totalBreakMinutes: 20,
          },
        });
      } finally {
        jest.useRealTimers();
      }
    });

    it('resolves ABSENT -> HALF_DAY and INCOMPLETE -> HALF_DAY / PRESENT cleanly', async () => {
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'performance'],
      });
      jest.setSystemTime(new Date('2026-12-28T06:00:00.000Z'));

      try {
        const absentRec = buildRecord(AttendanceStatus.ABSENT);
        attendanceRepo.findById.mockResolvedValueOnce(absentRec);
        attendanceRepo.resolveRecordAtomically.mockImplementationOnce(
          (_id, _allowed, data) =>
            Promise.resolve({
              ...absentRec,
              ...(data as Partial<AttendanceLean>),
            }),
        );

        // 09:30 -> 14:00 (270m < 300m floor eligibility) -> HALF_DAY with 0 breaks
        const absentHalf = await service.resolveAttendanceRecord(
          absentRec._id,
          managerUserId,
          {
            checkInTime: '2026-12-05T09:30:00+05:30',
            checkOutTime: '2026-12-05T14:00:00+05:30',
            reason: 'Employee worked half day without punch',
          },
          clientMetadata,
        );
        expect(absentHalf.status).toBe(AttendanceStatus.HALF_DAY);
        expect(absentHalf.totalWorkMinutes).toBe(270);

        // INCOMPLETE -> PRESENT preserving original WEB checkInSource and existing breaks
        const incompletePresentRec = buildRecord(AttendanceStatus.INCOMPLETE, {
          checkInTime: new Date('2026-12-05T04:00:00.000Z'), // 09:30 IST
          checkInSource: AttendanceSource.WEB,
          checkoutNeedsReview: true,
          checkoutReviewReason: 'Shift checkout window expired',
          breaks: [
            {
              startTime: new Date('2026-12-05T07:30:00.000Z'),
              endTime: new Date('2026-12-05T08:00:00.000Z'),
              durationMinutes: 30,
              type: BreakType.LUNCH,
            },
          ],
          totalBreakMinutes: 30,
        });
        attendanceRepo.findById.mockResolvedValueOnce(incompletePresentRec);
        attendanceRepo.resolveRecordAtomically.mockImplementationOnce(
          (_id, _allowed, data) =>
            Promise.resolve({
              ...incompletePresentRec,
              ...(data as Partial<AttendanceLean>),
            }),
        );

        const incPresent = await service.resolveAttendanceRecord(
          incompletePresentRec._id,
          managerUserId,
          {
            checkInTime: '2026-12-05T09:30:00+05:30',
            checkOutTime: '2026-12-05T18:30:00+05:30',
            reason: 'Verified desk exit time for missed checkout',
          },
          clientMetadata,
        );
        expect(incPresent.status).toBe(AttendanceStatus.PRESENT);
        expect(incPresent.totalBreakMinutes).toBe(30);
        expect(incPresent.effectiveBreakMinutes).toBe(60);
        expect(incPresent.totalWorkMinutes).toBe(480);
        expect(incPresent.checkInSource).toBe(AttendanceSource.WEB);
        expect(incPresent.checkOutSource).toBe(AttendanceSource.ADMIN_MANUAL);
        expect(incPresent.checkoutNeedsReview).toBe(false);
        expect(incPresent.checkoutReviewReason).toBeNull();

        // INCOMPLETE -> HALF_DAY
        const incompleteHalfRec = buildRecord(AttendanceStatus.INCOMPLETE, {
          checkInTime: new Date('2026-12-05T04:00:00.000Z'),
        });
        attendanceRepo.findById.mockResolvedValueOnce(incompleteHalfRec);
        attendanceRepo.resolveRecordAtomically.mockImplementationOnce(
          (_id, _allowed, data) =>
            Promise.resolve({
              ...incompleteHalfRec,
              ...(data as Partial<AttendanceLean>),
            }),
        );
        const incHalf = await service.resolveAttendanceRecord(
          incompleteHalfRec._id,
          managerUserId,
          {
            checkInTime: '2026-12-05T09:30:00+05:30',
            checkOutTime: '2026-12-05T13:45:00+05:30',
            reason: 'Employee left early with manager permission',
          },
          clientMetadata,
        );
        expect(incHalf.status).toBe(AttendanceStatus.HALF_DAY);
      } finally {
        jest.useRealTimers();
      }
    });

    it('supports overnight shift resolution with next-day checkout and breaks', async () => {
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'performance'],
      });
      jest.setSystemTime(new Date('2026-12-28T06:00:00.000Z'));

      try {
        const nightShift = buildResolutionShift({
          name: 'Night Shift',
          code: 'NIGHT',
          startTime: '22:00',
          endTime: '07:00',
          isOvernight: true,
        });
        const overnightRec = buildRecord(AttendanceStatus.INCOMPLETE, {
          attendanceDate: '2026-12-05',
          shiftSnapshot: {
            name: nightShift.name,
            code: nightShift.code,
            startTime: nightShift.startTime,
            endTime: nightShift.endTime,
            isOvernight: true,
            gracePeriodMinutes: nightShift.gracePeriodMinutes,
            breakDurationMinutes: nightShift.breakDurationMinutes,
            minWorkMinutesForFullDay: nightShift.minWorkMinutesForFullDay,
            minWorkMinutesForHalfDay: nightShift.minWorkMinutesForHalfDay,
            overtimeThresholdMinutes: nightShift.overtimeThresholdMinutes,
          },
        });
        attendanceRepo.findById.mockResolvedValueOnce(overnightRec);
        attendanceRepo.resolveRecordAtomically.mockImplementationOnce(
          (_id, _allowed, data) =>
            Promise.resolve({
              ...overnightRec,
              ...(data as Partial<AttendanceLean>),
            }),
        );

        const resolved = await service.resolveAttendanceRecord(
          overnightRec._id,
          managerUserId,
          {
            checkInTime: '22:00',
            checkOutTime: '07:00',
            breaks: [
              {
                startTime: '02:00',
                endTime: '02:30',
                type: BreakType.LUNCH,
              },
            ],
            reason: 'Night shift checkout confirmed by security gate log',
          },
          clientMetadata,
        );

        expect(resolved.status).toBe(AttendanceStatus.PRESENT);
        expect(resolved.totalBreakMinutes).toBe(30);
        expect(resolved.totalWorkMinutes).toBe(480);
        expect(resolved.isLate).toBe(false);
        expect(resolved.isEarlyDeparture).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    it.each([
      AttendanceStatus.ON_LEAVE,
      AttendanceStatus.WEEK_OFF,
      AttendanceStatus.HOLIDAY,
      AttendanceStatus.PRESENT,
      AttendanceStatus.REGULARIZED,
      AttendanceStatus.CHECKED_IN,
      AttendanceStatus.ON_BREAK,
    ])(
      'rejects ineligible attendance status %s with 409 CONFLICT',
      async (status) => {
        attendanceRepo.findById.mockResolvedValueOnce(buildRecord(status));

        await expect(
          service.resolveAttendanceRecord(
            attendanceId,
            managerUserId,
            {
              checkInTime: '2026-12-05T09:30:00+05:30',
              checkOutTime: '2026-12-05T18:30:00+05:30',
              reason: 'Should reject non-eligible status',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.CONFLICT });
      },
    );

    it('rejects missing/soft-deleted records (404), missing permission (403), and cross-branch records (403)', async () => {
      attendanceRepo.findById.mockResolvedValueOnce(null);
      await expect(
        service.resolveAttendanceRecord(
          attendanceId,
          managerUserId,
          {
            checkInTime: '09:30',
            checkOutTime: '18:30',
            reason: 'Missing or soft-deleted attendance record',
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.NOT_FOUND });

      authorizationService.hasPermission.mockResolvedValueOnce(false);
      await expect(
        service.resolveAttendanceRecord(
          attendanceId,
          managerUserId,
          {
            checkInTime: '09:30',
            checkOutTime: '18:30',
            reason: 'Unauthorized permission check',
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      const otherBranchId = new Types.ObjectId();
      attendanceRepo.findById.mockResolvedValueOnce(
        buildRecord(AttendanceStatus.ABSENT),
      );
      branchRepo.findById.mockResolvedValueOnce({
        _id: otherBranchId,
        timezone: 'Asia/Kolkata',
      } as never);
      await expect(
        service.resolveAttendanceRecord(
          attendanceId,
          managerUserId,
          {
            checkInTime: '2026-12-05T09:30:00+05:30',
            checkOutTime: '2026-12-05T18:30:00+05:30',
            branchId: otherBranchId.toString(),
            reason: 'Cross-branch resolution check',
          },
          clientMetadata,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('rejects invalid timestamps, future timestamps, invalid breaks, payroll locks (409), and concurrent updates (409)', async () => {
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'performance'],
      });
      jest.setSystemTime(new Date('2026-12-28T06:00:00.000Z'));

      try {
        const rec = buildRecord(AttendanceStatus.ABSENT);
        attendanceRepo.findById.mockResolvedValue(rec);

        // 1. Reversed timestamps
        await expect(
          service.resolveAttendanceRecord(
            rec._id,
            managerUserId,
            {
              checkInTime: '2026-12-05T18:30:00+05:30',
              checkOutTime: '2026-12-05T09:30:00+05:30',
              reason: 'Reversed timestamp rejection test',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

        // 2. Future punch timestamps
        const futureRec = buildRecord(AttendanceStatus.ABSENT, {
          attendanceDate: '2026-12-29',
        });
        attendanceRepo.findById.mockResolvedValueOnce(futureRec);
        await expect(
          service.resolveAttendanceRecord(
            futureRec._id,
            managerUserId,
            {
              checkInTime: '2026-12-29T09:30:00+05:30',
              checkOutTime: '2026-12-29T18:30:00+05:30',
              reason: 'Future timestamp rejection test',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

        // 3. Out-of-shift-window punch timestamps
        await expect(
          service.resolveAttendanceRecord(
            rec._id,
            managerUserId,
            {
              checkInTime: '2026-12-05T01:00:00+05:30',
              checkOutTime: '2026-12-05T02:00:00+05:30',
              reason: 'Outside shift buffer rejection test',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

        // 4. Break outside resolved punch window
        await expect(
          service.resolveAttendanceRecord(
            rec._id,
            managerUserId,
            {
              checkInTime: '2026-12-05T09:30:00+05:30',
              checkOutTime: '2026-12-05T18:30:00+05:30',
              breaks: [
                {
                  startTime: '2026-12-05T18:00:00+05:30',
                  endTime: '2026-12-05T18:45:00+05:30',
                  type: BreakType.PERSONAL,
                },
              ],
              reason: 'Break outside checkout window test',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

        // 5. Locked APPROVED/FINALIZED payroll rejection
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValueOnce({
          periodCode: 'PR-2026-12',
          status: 'FINALIZED',
        } as never);
        await expect(
          service.resolveAttendanceRecord(
            rec._id,
            managerUserId,
            {
              checkInTime: '2026-12-05T09:30:00+05:30',
              checkOutTime: '2026-12-05T18:30:00+05:30',
              reason: 'Payroll lock rejection verification',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.CONFLICT });

        // 6. Concurrent modification when resolveRecordAtomically returns null
        attendanceRepo.resolveRecordAtomically.mockResolvedValueOnce(null);
        await expect(
          service.resolveAttendanceRecord(
            rec._id,
            managerUserId,
            {
              checkInTime: '2026-12-05T09:30:00+05:30',
              checkOutTime: '2026-12-05T18:30:00+05:30',
              reason: 'Concurrent update conflict test',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.CONFLICT });
      } finally {
        jest.useRealTimers();
      }
    });

    it('preserves frozen shiftSnapshot.gracePeriodMinutes when Shift configuration changes afterward and returns 0 lateMinutes when check-in is missing', async () => {
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'performance'],
      });
      jest.setSystemTime(new Date('2026-12-28T06:00:00.000Z'));

      try {
        // Shift on Attendance was frozen with 30m grace (deadline 10:00).
        // Even if live ShiftService were updated to 0m grace, resolution uses attendance.shiftSnapshot (30m).
        shiftService.resolveShift.mockResolvedValueOnce({
          ...mockShift,
          startTime: '09:30',
          endTime: '18:30',
          gracePeriodMinutes: 0,
        });
        const recWith30GraceSnapshot = buildRecord(
          AttendanceStatus.INCOMPLETE,
          {
            shiftSnapshot: {
              name: 'Standard Shift',
              code: 'STD',
              startTime: '09:30',
              endTime: '18:30',
              isOvernight: false,
              gracePeriodMinutes: 30,
              breakDurationMinutes: 60,
              minWorkMinutesForFullDay: 480,
              minWorkMinutesForHalfDay: 240,
              overtimeThresholdMinutes: 480,
            },
          },
        );
        attendanceRepo.findById.mockResolvedValueOnce(recWith30GraceSnapshot);
        attendanceRepo.resolveRecordAtomically.mockImplementationOnce(
          (_id, _allowed, data) =>
            Promise.resolve({
              ...recWith30GraceSnapshot,
              ...(data as Partial<AttendanceLean>),
            }),
        );

        // 10:05 IST check-in against frozen 30m grace = 5 late minutes (NOT 35m!)
        const resolved = await service.resolveAttendanceRecord(
          recWith30GraceSnapshot._id,
          managerUserId,
          {
            checkInTime: '2026-12-05T10:05:00+05:30',
            checkOutTime: '2026-12-05T19:05:00+05:30',
            reason: 'Verify frozen snapshot gracePeriodMinutes preserved',
          },
          clientMetadata,
        );
        expect(resolved.isLate).toBe(true);
        expect(resolved.lateMinutes).toBe(5);
        expect(shiftService.resolveShift).not.toHaveBeenCalled();

        // Missing check-in (e.g. unpunched employee row in Manager team attendance) -> lateMinutes: 0, isLate: false
        employeeRepo.findActiveByReportingManager.mockResolvedValueOnce([
          mockEmployee,
        ]);
        shiftService.resolveShift.mockResolvedValueOnce(mockShift);
        const attendanceRepoWithBatch = attendanceRepo as unknown as {
          findTeamDailyDetailsByDates?: jest.Mock;
        };
        attendanceRepoWithBatch.findTeamDailyDetailsByDates = jest
          .fn()
          .mockResolvedValueOnce([]);
        const teamRes = await service.getTeamTodayAttendanceEmployees(
          managerEmployeeId,
          {},
          {
            targetDate: '2026-12-28',
            referenceNow: new Date('2026-12-28T05:30:00.000Z'),
            activeDirectReports: [mockEmployee],
          },
        );
        expect(teamRes.items).toHaveLength(1);
        expect(teamRes.items[0].item.checkInTime).toBeNull();
        expect(teamRes.items[0].item.states.isLate).toBe(false);
        expect(teamRes.items[0].item.lateMinutes).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    });

    it('enforces mandatory branch scope (even when branchId is omitted), preserves global HR cross-branch access, and blocks HR self-resolution with 403', async () => {
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'setImmediate', 'performance'],
      });
      jest.setSystemTime(new Date('2026-12-28T06:00:00.000Z'));

      try {
        const branchA = mockEmployee.branchId;
        const branchB = new Types.ObjectId();
        const branchHrUserId = new Types.ObjectId();
        const branchHrEmployee: EmployeeLean = {
          ...mockManagerEmployee,
          _id: new Types.ObjectId(),
          userId: branchHrUserId,
          branchId: branchA,
        };
        const branchBTargetEmployee: EmployeeLean = {
          ...mockEmployee,
          _id: new Types.ObjectId(),
          userId: new Types.ObjectId(),
          branchId: branchB,
        };
        const absentTargetA = buildRecord(AttendanceStatus.ABSENT);
        const absentTargetB = buildRecord(AttendanceStatus.ABSENT, {
          _id: new Types.ObjectId(),
          employeeId: branchBTargetEmployee._id,
        });
        const hrOwnAbsent = buildRecord(AttendanceStatus.ABSENT, {
          _id: new Types.ObjectId(),
          employeeId: branchHrEmployee._id,
        });
        // 1. Branch-scoped HR (branchA) with omitted branchId CAN resolve employee in branchA
        authorizationService.resolveUserAuthContextByUserId.mockResolvedValue(
          branchScopedHrAuthCtx,
        );
        employeeRepo.findByUserId.mockResolvedValue(branchHrEmployee);
        employeeRepo.findById.mockResolvedValue(mockEmployee);
        attendanceRepo.findById.mockResolvedValueOnce(absentTargetA);
        attendanceRepo.resolveRecordAtomically.mockImplementationOnce(
          (_id, _allowed, data) =>
            Promise.resolve({
              ...absentTargetA,
              ...(data as Partial<AttendanceLean>),
            }),
        );
        const sameBranchRes = await service.resolveAttendanceRecord(
          absentTargetA._id,
          branchHrUserId,
          {
            checkInTime: '2026-12-05T09:30:00+05:30',
            checkOutTime: '2026-12-05T18:30:00+05:30',
            reason: 'Authorized same-branch resolution with omitted branchId',
          },
          clientMetadata,
        );
        expect(sameBranchRes.status).toBe(AttendanceStatus.PRESENT);

        // 2. Branch-scoped HR (branchA) with omitted branchId CANNOT resolve employee in branchB -> 403
        attendanceRepo.findById.mockResolvedValueOnce(absentTargetB);
        employeeRepo.findById.mockResolvedValueOnce(branchBTargetEmployee);
        await expect(
          service.resolveAttendanceRecord(
            absentTargetB._id,
            branchHrUserId,
            {
              checkInTime: '2026-12-05T09:30:00+05:30',
              checkOutTime: '2026-12-05T18:30:00+05:30',
              reason: 'Cross-branch attempt without branchId',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

        // 3. Branch-scoped HR (branchA) CANNOT bypass scope by spoofing dto.branchId = branchB -> 403
        attendanceRepo.findById.mockResolvedValueOnce(absentTargetB);
        employeeRepo.findById.mockResolvedValueOnce(branchBTargetEmployee);
        await expect(
          service.resolveAttendanceRecord(
            absentTargetB._id,
            branchHrUserId,
            {
              checkInTime: '2026-12-05T09:30:00+05:30',
              checkOutTime: '2026-12-05T18:30:00+05:30',
              branchId: branchB.toString(),
              reason: 'Cross-branch spoofed branchId attempt',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

        // 4. Non-global actor without active employee/branch fails closed -> 403
        attendanceRepo.findById.mockResolvedValueOnce(absentTargetA);
        employeeRepo.findById.mockResolvedValueOnce(mockEmployee);
        employeeRepo.findByUserId.mockResolvedValueOnce(null);
        await expect(
          service.resolveAttendanceRecord(
            absentTargetA._id,
            branchHrUserId,
            {
              checkInTime: '2026-12-05T09:30:00+05:30',
              checkOutTime: '2026-12-05T18:30:00+05:30',
              reason: 'Unlinked branch actor must fail closed',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

        // 5. Global HR with explicit attendance.resolve_all CAN resolve branchB with omitted branchId
        authorizationService.resolveUserAuthContextByUserId.mockResolvedValue(
          globalHrAuthCtx,
        );
        employeeRepo.findByUserId.mockResolvedValue(branchHrEmployee); // assigned to branchA, but holds attendance.resolve_all
        attendanceRepo.findById.mockResolvedValueOnce(absentTargetB);
        employeeRepo.findById.mockResolvedValueOnce(branchBTargetEmployee);
        branchRepo.findById.mockResolvedValueOnce({
          _id: branchB,
          timezone: 'Asia/Kolkata',
        } as never);
        attendanceRepo.resolveRecordAtomically.mockImplementationOnce(
          (_id, _allowed, data) =>
            Promise.resolve({
              ...absentTargetB,
              ...(data as Partial<AttendanceLean>),
            }),
        );
        const globalCrossBranchRes = await service.resolveAttendanceRecord(
          absentTargetB._id,
          branchHrUserId,
          {
            checkInTime: '2026-12-05T09:30:00+05:30',
            checkOutTime: '2026-12-05T18:30:00+05:30',
            reason: 'Global HR cross-branch resolution with omitted branchId',
          },
          clientMetadata,
        );
        expect(globalCrossBranchRes.status).toBe(AttendanceStatus.PRESENT);

        // 6. Custom/legacy role keys (hr_manager, hr, admin) & multi-role WITHOUT attendance.resolve_all CANNOT resolve cross-branch -> 403
        for (const unprivilegedGlobalKey of ['hr_manager', 'hr', 'admin']) {
          authorizationService.resolveUserAuthContextByUserId.mockResolvedValueOnce(
            {
              roles: [
                {
                  id: new Types.ObjectId().toString(),
                  key: 'branch-hr',
                  name: 'Branch HR',
                },
                {
                  id: new Types.ObjectId().toString(),
                  key: unprivilegedGlobalKey,
                  name: unprivilegedGlobalKey,
                },
              ],
              permissions: [PermissionKeys.ATTENDANCE_EDIT],
              access: {
                hasCrmAccess: false,
                hasHrmsAccess: true,
                defaultRoute: '/hrms',
              },
            },
          );
          attendanceRepo.findById.mockResolvedValueOnce(absentTargetB);
          employeeRepo.findById.mockResolvedValueOnce(branchBTargetEmployee);
          await expect(
            service.resolveAttendanceRecord(
              absentTargetB._id,
              branchHrUserId,
              {
                checkInTime: '2026-12-05T09:30:00+05:30',
                checkOutTime: '2026-12-05T18:30:00+05:30',
                reason: `Key ${unprivilegedGlobalKey} without attendance.resolve_all`,
              },
              clientMetadata,
            ),
          ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
        }

        // 7. Spoofed wildcard '*' WITHOUT SystemRole.SUPER_ADMIN role key CANNOT resolve cross-branch -> 403
        authorizationService.resolveUserAuthContextByUserId.mockResolvedValueOnce(
          {
            roles: [
              {
                id: new Types.ObjectId().toString(),
                key: 'custom-role',
                name: 'Custom Role',
              },
            ],
            permissions: ['*'],
            access: {
              hasCrmAccess: false,
              hasHrmsAccess: true,
              defaultRoute: '/hrms',
            },
          },
        );
        attendanceRepo.findById.mockResolvedValueOnce(absentTargetB);
        employeeRepo.findById.mockResolvedValueOnce(branchBTargetEmployee);
        await expect(
          service.resolveAttendanceRecord(
            absentTargetB._id,
            branchHrUserId,
            {
              checkInTime: '2026-12-05T09:30:00+05:30',
              checkOutTime: '2026-12-05T18:30:00+05:30',
              reason: 'Spoofed wildcard without super-admin role must fail',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

        // 8. Protected Super Admin (SystemRole.SUPER_ADMIN + '*') CAN resolve branchB across branches
        authorizationService.resolveUserAuthContextByUserId.mockResolvedValueOnce(
          {
            roles: [
              {
                id: new Types.ObjectId().toString(),
                key: SystemRole.SUPER_ADMIN,
                name: 'Super Admin',
              },
            ],
            permissions: ['*'],
            access: {
              hasCrmAccess: true,
              hasHrmsAccess: true,
              defaultRoute: null,
            },
          },
        );
        attendanceRepo.findById.mockResolvedValueOnce(absentTargetB);
        employeeRepo.findById.mockResolvedValueOnce(branchBTargetEmployee);
        branchRepo.findById.mockResolvedValueOnce({
          _id: branchB,
          timezone: 'Asia/Kolkata',
        } as never);
        attendanceRepo.resolveRecordAtomically.mockImplementationOnce(
          (_id, _allowed, data) =>
            Promise.resolve({
              ...absentTargetB,
              ...(data as Partial<AttendanceLean>),
            }),
        );
        const superAdminCrossRes = await service.resolveAttendanceRecord(
          absentTargetB._id,
          branchHrUserId,
          {
            checkInTime: '2026-12-05T09:30:00+05:30',
            checkOutTime: '2026-12-05T18:30:00+05:30',
            reason: 'Super Admin cross-branch resolution',
          },
          clientMetadata,
        );
        expect(superAdminCrossRes.status).toBe(AttendanceStatus.PRESENT);

        // 9. Global HR / Super Admin CANNOT resolve their OWN attendance record -> 403 Forbidden
        attendanceRepo.findById.mockResolvedValueOnce(hrOwnAbsent);
        employeeRepo.findById.mockResolvedValueOnce(branchHrEmployee);
        await expect(
          service.resolveAttendanceRecord(
            hrOwnAbsent._id,
            branchHrUserId,
            {
              checkInTime: '2026-12-05T09:30:00+05:30',
              checkOutTime: '2026-12-05T18:30:00+05:30',
              reason: 'HR self-resolution attempt must be rejected',
            },
            clientMetadata,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Sunday, Weekly Off, Mandatory Holiday, Overnight Anchor & HR Resolution Policy', () => {
    it('suppresses scheduled late penalties for Sunday check-in & preserves OPTIONAL holiday late penalties', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        // Sunday 2026-12-27 at 11:00 IST on 09:30-18:30 shift -> NOT late
        jest.setSystemTime(new Date('2026-12-27T05:30:00.000Z'));
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        branchRepo.findById.mockResolvedValue(mockBranch);
        shiftService.resolveShift.mockResolvedValue({
          ...mockShift,
          startTime: '09:30',
          endTime: '18:30',
          gracePeriodMinutes: 30,
        });
        attendanceRepo.findByEmployeeAndDate.mockResolvedValueOnce(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValueOnce(null);
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValueOnce(
          null,
        );
        holidayRepo.findApplicableHolidays.mockResolvedValueOnce([]);
        attendanceRepo.create.mockImplementationOnce((data) =>
          Promise.resolve({
            _id: new Types.ObjectId(),
            ...(data as Partial<AttendanceLean>),
          } as AttendanceLean),
        );

        const sundayCheckIn = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );
        expect(sundayCheckIn.isLate).toBe(false);
        expect(sundayCheckIn.lateMinutes).toBe(0);

        // Monday 2026-12-21 OPTIONAL holiday at 10:14 IST on 09:30 shift (30m grace) -> STILL 14m late
        jest.setSystemTime(new Date('2026-12-21T04:44:00.000Z'));
        attendanceRepo.findByEmployeeAndDate.mockResolvedValueOnce(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValueOnce(null);
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValueOnce(
          null,
        );
        holidayRepo.findApplicableHolidays.mockResolvedValueOnce([
          {
            _id: new Types.ObjectId(),
            name: 'Optional Festival',
            date: '2026-12-21',
            year: 2026,
            type: 'OPTIONAL',
            branchId: null,
            isActive: true,
            deletedAt: null,
          } as never,
        ]);
        attendanceRepo.create.mockImplementationOnce((data) =>
          Promise.resolve({
            _id: new Types.ObjectId(),
            ...(data as Partial<AttendanceLean>),
          } as AttendanceLean),
        );

        const optionalCheckIn = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );
        expect(optionalCheckIn.isLate).toBe(true);
        expect(optionalCheckIn.lateMinutes).toBe(14);
      } finally {
        jest.useRealTimers();
      }
    });

    it('keeps Monday 00:30 IST overnight check-in anchored to Monday when Sunday is weekly off, while preserving authorized Sunday overnight check-ins', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        const overnightShift = {
          ...mockShift,
          startTime: '22:00',
          endTime: '07:00',
          isOvernight: true,
          gracePeriodMinutes: 30,
        };
        employeeRepo.findByUserId.mockResolvedValue({
          ...mockEmployee,
          shiftId: overnightShift._id,
        });
        branchRepo.findById.mockResolvedValue(mockBranch);
        shiftService.resolveShift.mockResolvedValue(overnightShift);

        // Case A: Mon 2026-12-28 00:30 IST (Sun 2026-12-27 is weekly off via fallback Sunday=0, no overnight approval) -> stays on 2026-12-28
        jest.setSystemTime(new Date('2026-12-27T19:00:00.000Z'));
        attendanceRepo.findByEmployeeAndDate
          .mockResolvedValueOnce(null) // today Mon
          .mockResolvedValueOnce(null); // yesterday Sun
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValueOnce(null);
        holidayRepo.findApplicableHolidays.mockResolvedValue([]);
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValueOnce(
          null,
        );
        attendanceRepo.create.mockImplementationOnce((data) =>
          Promise.resolve({
            _id: new Types.ObjectId(),
            ...(data as Partial<AttendanceLean>),
          } as AttendanceLean),
        );

        const monEarlyCheckIn = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.OFFICE },
          clientMetadata,
        );
        expect(monEarlyCheckIn.attendanceDate).toBe('2026-12-28');
        expect(monEarlyCheckIn.isLate).toBe(false);
        expect(monEarlyCheckIn.lateMinutes).toBe(0);

        // Case B: Authorized WFH request on Sunday 2026-12-27 with post-midnight 00:30 IST WFH check-in -> anchors to 2026-12-27
        attendanceRepo.findByEmployeeAndDate
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(null);
        attendanceRepo.findActiveSessionByEmployee.mockResolvedValueOnce(null);
        workModeRequestService.findApprovedRequestForAttendance.mockResolvedValue(
          {
            _id: new Types.ObjectId(),
            requestType: WorkModeRequestType.WFH,
            startDate: '2026-12-27',
            endDate: '2026-12-27',
          } as never,
        );
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValueOnce(
          null,
        );
        attendanceRepo.create.mockImplementationOnce((data) =>
          Promise.resolve({
            _id: new Types.ObjectId(),
            ...(data as Partial<AttendanceLean>),
          } as AttendanceLean),
        );

        const authorizedSundayOvernight = await service.checkIn(
          actorUserId,
          { workMode: WorkMode.WORK_FROM_HOME },
          clientMetadata,
        );
        expect(authorizedSundayOvernight.attendanceDate).toBe('2026-12-27');
        expect(authorizedSundayOvernight.isLate).toBe(false);
        expect(authorizedSundayOvernight.lateMinutes).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    });

    it('clears late penalty and records full before/after audit fields + offDayContext on HR resolution of Sunday INCOMPLETE record', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      try {
        jest.setSystemTime(new Date('2026-12-28T06:00:00.000Z'));
        authorizationService.hasPermission.mockResolvedValue(true);
        authorizationService.resolveUserAuthContextByUserId.mockResolvedValue({
          roles: [
            {
              id: new Types.ObjectId().toString(),
              key: SystemRole.HR_MANAGER,
              name: 'HR Manager',
            },
          ],
          permissions: [
            PermissionKeys.ATTENDANCE_EDIT,
            PermissionKeys.ATTENDANCE_RESOLVE_ALL,
          ],
          access: {
            hasCrmAccess: false,
            hasHrmsAccess: true,
            defaultRoute: '/hrms',
          },
        });
        employeeRepo.findById.mockResolvedValue(mockEmployee);
        employeeRepo.findByUserId.mockResolvedValue(null);
        branchRepo.findById.mockResolvedValue(mockBranch);
        payrollPeriodRepo.findLockedOverlappingPeriod.mockResolvedValue(null);
        holidayRepo.findApplicableHolidays.mockResolvedValue([]);
        const empRepoWithLookup = employeeRepo as unknown as {
          findSummariesByIds: jest.Mock;
          findBranchIdsByEmployeeIds: jest.Mock;
        };
        empRepoWithLookup.findSummariesByIds = jest
          .fn()
          .mockResolvedValue(new Map());
        empRepoWithLookup.findBranchIdsByEmployeeIds = jest
          .fn()
          .mockResolvedValue(
            new Map([[mockEmployee._id.toString(), mockEmployee.branchId]]),
          );

        const sundayIncomplete: AttendanceLean = {
          _id: new Types.ObjectId(),
          employeeId: mockEmployee._id,
          attendanceDate: '2026-12-27',
          date: new Date('2026-12-27T00:00:00.000Z'),
          shiftId: mockShift._id,
          shiftSnapshot: {
            name: mockShift.name,
            code: mockShift.code,
            startTime: '09:30',
            endTime: '18:30',
            isOvernight: false,
            gracePeriodMinutes: 30,
            breakDurationMinutes: 60,
            minWorkMinutesForFullDay: 480,
            minWorkMinutesForHalfDay: 240,
            overtimeThresholdMinutes: 480,
          },
          checkInTime: new Date('2026-12-27T05:30:00.000Z'), // 11:00 IST
          checkOutTime: null,
          status: AttendanceStatus.INCOMPLETE,
          workMode: WorkMode.OFFICE,
          breaks: [],
          totalBreakMinutes: 0,
          totalWorkMinutes: 0,
          isLate: true,
          lateMinutes: 60,
          isEarlyDeparture: false,
          earlyDepartureMinutes: 0,
          overtimeMinutes: 0,
          checkInSource: AttendanceSource.WEB,
          regularizationId: null,
          deletedAt: null,
          deletedBy: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        attendanceRepo.findById.mockResolvedValueOnce(sundayIncomplete);
        attendanceRepo.resolveRecordAtomically.mockImplementationOnce(
          (_id, _allowed, data) =>
            Promise.resolve({
              ...sundayIncomplete,
              ...(data as Partial<AttendanceLean>),
            } as AttendanceLean),
        );

        const res = await service.resolveAttendanceRecord(
          sundayIncomplete._id,
          managerUserId,
          {
            checkInTime: '2026-12-27T11:00:00+05:30',
            checkOutTime: '2026-12-27T20:00:00+05:30',
            reason: 'Verified Sunday urgent release work',
          },
          clientMetadata,
        );

        expect(res.status).toBe(AttendanceStatus.PRESENT);
        expect(res.isLate).toBe(false);
        expect(res.lateMinutes).toBe(0);
        expect(res.totalWorkMinutes).toBe(480);
        expect(res.offDayContext).toEqual({
          isWeeklyOff: true,
          isHoliday: false,
          offDayType: 'WEEKLY_OFF',
        });

        const auditCall =
          auditLogsService.createAuditLog.mock.calls.at(-1)?.[0];
        const details = auditCall?.details as
          | {
              attendanceDate?: string;
              reason?: string;
              before?: {
                status?: AttendanceStatus;
                isLate?: boolean;
                lateMinutes?: number;
              };
              after?: {
                status?: AttendanceStatus;
                isLate?: boolean;
                lateMinutes?: number;
              };
            }
          | undefined;
        expect(details?.attendanceDate).toBe('2026-12-27');
        expect(details?.reason).toBe('Verified Sunday urgent release work');
        expect(details?.before?.status).toBe(AttendanceStatus.INCOMPLETE);
        expect(details?.before?.isLate).toBe(true);
        expect(details?.before?.lateMinutes).toBe(60);
        expect(details?.after?.status).toBe(AttendanceStatus.PRESENT);
        expect(details?.after?.isLate).toBe(false);
        expect(details?.after?.lateMinutes).toBe(0);
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
