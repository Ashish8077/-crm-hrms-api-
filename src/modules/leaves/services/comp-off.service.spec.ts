/* eslint-disable @typescript-eslint/unbound-method */
import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { getConnectionToken } from '@nestjs/mongoose';
import { CompOffService } from './comp-off.service';
import { CompOffConfigurationRepository } from '../repositories/comp-off-configuration.repository';
import type { CompOffConfigurationLean } from '../schemas/comp-off-configuration.schema';
import {
  CompOffRepository,
  CompOffRecordLean,
} from '../repositories/comp-off-record.repository';
import {
  LeaveTypeRepository,
  LeaveTypeLean,
} from '../repositories/leave-type.repository';
import {
  LeaveBalanceRepository,
  LeaveBalanceLean,
} from '../repositories/leave-balance.repository';
import {
  LeaveTransactionRepository,
  LeaveTransactionLean,
} from '../repositories/leave-transaction.repository';
import {
  EmployeeRepository,
  EmployeeLean,
} from '../../employees/repositories/employee.repository';
import {
  AttendanceRepository,
  AttendanceLean,
} from '../../attendance/repositories/attendance.repository';
import {
  HolidayRepository,
  HolidayLean,
} from '../repositories/holiday.repository';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuthorizationService } from '../../authorization/authorization.service';
import { WeeklyOffService } from '../../work-schedules/services/weekly-off.service';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import {
  CompOffStatus,
  HolidayType,
  LeaveTransactionType,
} from '../constants/leaves.constant';
import { AuditAction } from '../../audit-logs/constants/audit-log.constant';
import {
  EmploymentStatus,
  EmploymentType,
} from '../../employees/constants/employee.constant';
import {
  AttendanceStatus,
  WorkMode,
} from '../../attendance/constants/attendance.constant';

describe('CompOffService', () => {
  let service: CompOffService;
  let compOffRepo: jest.Mocked<CompOffRepository>;
  let compOffConfigRepo: jest.Mocked<CompOffConfigurationRepository>;
  let leaveTypeRepo: jest.Mocked<LeaveTypeRepository>;
  let leaveBalanceRepo: jest.Mocked<LeaveBalanceRepository>;
  let leaveTransactionRepo: jest.Mocked<LeaveTransactionRepository>;
  let employeeRepo: jest.Mocked<EmployeeRepository>;
  let attendanceRepo: jest.Mocked<AttendanceRepository>;
  let holidayRepo: jest.Mocked<HolidayRepository>;
  let auditLogsService: jest.Mocked<AuditLogsService>;
  let authorizationService: jest.Mocked<AuthorizationService>;
  let weeklyOffService: jest.Mocked<WeeklyOffService>;
  let branchRepo: jest.Mocked<BranchRepository>;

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
  const managerUserId = new Types.ObjectId();
  const employeeId = new Types.ObjectId();
  const managerEmployeeId = new Types.ObjectId();
  const branchId = new Types.ObjectId();
  const compOffId = new Types.ObjectId();
  const compOffLeaveTypeId = new Types.ObjectId();

  const mockEmployee: EmployeeLean = {
    _id: employeeId,
    userId: actorUserId,
    employeeCode: 'EMP-0001',
    firstName: 'Alice',
    lastName: 'Smith',
    workEmail: 'alice@example.com',
    dateOfJoining: new Date('2026-01-01'),
    departmentId: new Types.ObjectId(),
    designationId: new Types.ObjectId(),
    branchId,
    teamId: null,
    reportingManagerId: managerEmployeeId,
    shiftId: new Types.ObjectId(),
    employmentType: EmploymentType.FULL_TIME,
    employmentStatus: EmploymentStatus.ACTIVE,
    bankDetails: null,
    emergencyContact: null,
    skills: [],
    certifications: [],
    deletedAt: null,
    createdBy: null,
    updatedBy: null,
    deletedBy: null,
  };

  const mockManager: EmployeeLean = {
    _id: managerEmployeeId,
    userId: managerUserId,
    employeeCode: 'EMP-0002',
    firstName: 'Bob',
    lastName: 'Manager',
    workEmail: 'bob@example.com',
    dateOfJoining: new Date('2025-01-01'),
    departmentId: mockEmployee.departmentId,
    designationId: new Types.ObjectId(),
    branchId,
    teamId: null,
    reportingManagerId: null,
    shiftId: new Types.ObjectId(),
    employmentType: EmploymentType.FULL_TIME,
    employmentStatus: EmploymentStatus.ACTIVE,
    bankDetails: null,
    emergencyContact: null,
    skills: [],
    certifications: [],
    deletedAt: null,
    createdBy: null,
    updatedBy: null,
    deletedBy: null,
  };

  const mockCompOffRecord: CompOffRecordLean = {
    _id: compOffId,
    employeeId,
    attendanceDate: '2026-10-25', // Sunday
    overtimeMinutes: 300,
    earnedDays: 1,
    status: CompOffStatus.PENDING,
    expiryDate: '2027-01-23',
    reason: 'Server migration on Sunday',
    deletedAt: null,
    createdBy: actorUserId,
    updatedBy: null,
    deletedBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockCompOffType: LeaveTypeLean = {
    _id: compOffLeaveTypeId,
    name: 'Compensatory Off',
    code: 'COMP_OFF',
    isPaid: true,
    annualAllocation: 0,
    allowHalfDay: true,
    allowNegativeBalance: false,
    allowDuringNoticePeriod: false,
    applicableEmploymentStatuses: [
      EmploymentStatus.ACTIVE,
      EmploymentStatus.PROBATION,
    ],
    deductWeekends: false,
    deductHolidays: false,
    maxConsecutiveDays: 5,
    requiresAttachment: false,
    isCarryForwardEnabled: false,
    maxCarryForwardDays: 0,
    isActive: true,
    deletedAt: null,
    createdBy: null,
    updatedBy: null,
    deletedBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CompOffService,
        {
          provide: CompOffRepository,
          useValue: {
            create: jest.fn(),
            findById: jest.fn(),
            findByEmployeeAndAttendanceDate: jest.fn(),
            findAvailableCompOffs: jest.fn(),
            findExpiredApprovedCompOffs: jest.fn().mockResolvedValue([]),
            findList: jest.fn(),
            updateStatus: jest.fn(),
            redeemCompOff: jest.fn(),
            softDelete: jest.fn(),
          },
        },
        {
          provide: LeaveTypeRepository,
          useValue: {
            create: jest.fn(),
            findByCode: jest.fn(),
          },
        },
        {
          provide: LeaveBalanceRepository,
          useValue: {
            upsertAllocation: jest.fn(),
            manualAdjust: jest.fn(),
          },
        },
        {
          provide: LeaveTransactionRepository,
          useValue: {
            create: jest.fn(),
          },
        },
        {
          provide: EmployeeRepository,
          useValue: {
            findByUserId: jest.fn(),
            findById: jest.fn(),
            findByReportingManager: jest.fn(),
            findBranchIdsByEmployeeIds: jest.fn().mockResolvedValue(new Map()),
          },
        },
        {
          provide: AttendanceRepository,
          useValue: {
            findByEmployeeAndDate: jest.fn(),
          },
        },
        {
          provide: HolidayRepository,
          useValue: {
            findByDateAndBranch: jest.fn().mockResolvedValue(null),
            findApplicableHolidays: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: AuditLogsService,
          useValue: {
            createAuditLog: jest.fn().mockResolvedValue({}),
          },
        },
        {
          provide: AuthorizationService,
          useValue: {
            hasPermission: jest.fn().mockResolvedValue(false),
          },
        },
        {
          provide: BranchRepository,
          useValue: {
            findById: jest.fn(),
            findByIds: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: WeeklyOffService,
          useValue: {
            isWeeklyOff: jest.fn().mockImplementation((dateStr: string) => {
              const [y, m, d] = dateStr.split('-').map(Number);
              return Promise.resolve(
                new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 0,
              );
            }),
          },
        },
        {
          provide: getConnectionToken(),
          useValue: mockConnection,
        },
        {
          provide: CompOffConfigurationRepository,
          useValue: {
            findActive: jest.fn().mockResolvedValue(null),
            upsertSingleton: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<CompOffService>(CompOffService);
    compOffRepo = module.get(CompOffRepository);
    compOffConfigRepo = module.get(CompOffConfigurationRepository);
    leaveTypeRepo = module.get(LeaveTypeRepository);
    leaveBalanceRepo = module.get(LeaveBalanceRepository);
    leaveTransactionRepo = module.get(LeaveTransactionRepository);
    employeeRepo = module.get(EmployeeRepository);
    attendanceRepo = module.get(AttendanceRepository);
    holidayRepo = module.get(HolidayRepository);
    auditLogsService = module.get(AuditLogsService);
    authorizationService = module.get(AuthorizationService);
    weeklyOffService = module.get(WeeklyOffService);
    branchRepo = module.get(BranchRepository);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  // ===========================================================================
  // 1. CLAIM COMP-OFF
  // ===========================================================================

  describe('claimCompOff', () => {
    it('should allow employee to claim comp-off for overtime worked on a weekend', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      compOffRepo.findByEmployeeAndAttendanceDate.mockResolvedValue(null);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        _id: new Types.ObjectId(),
        employeeId,
        attendanceDate: '2026-10-25',
        status: AttendanceStatus.PRESENT,
        workMode: WorkMode.OFFICE,
        overtimeMinutes: 300,
        totalWorkMinutes: 480,
      } as unknown as AttendanceLean);

      compOffRepo.create.mockResolvedValue(mockCompOffRecord);

      const result = await service.claimCompOff(actorUserId, {
        attendanceDate: '2026-10-25',
        reason: 'Server migration on Sunday',
      });

      expect(result).toBeDefined();
      expect(compOffRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId,
          attendanceDate: '2026-10-25',
          earnedDays: 1,
          status: CompOffStatus.PENDING,
        }),
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('should allow employee to claim comp-off for working on a public holiday', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      compOffRepo.findByEmployeeAndAttendanceDate.mockResolvedValue(null);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        _id: new Types.ObjectId(),
        employeeId,
        attendanceDate: '2026-08-15',
        status: AttendanceStatus.PRESENT,
        workMode: WorkMode.OFFICE,
        overtimeMinutes: 0,
        totalWorkMinutes: 480,
      } as unknown as AttendanceLean);
      const mockHoliday: HolidayLean = {
        _id: new Types.ObjectId(),
        name: 'Independence Day',
        date: '2026-08-15',
        year: 2026,
        type: HolidayType.PUBLIC,
        branchId,
        description: 'National holiday',
        isActive: true,
        deletedAt: null,
        createdBy: actorUserId,
        updatedBy: null,
        deletedBy: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      holidayRepo.findApplicableHolidays.mockResolvedValue([mockHoliday]);

      compOffRepo.create.mockResolvedValue(mockCompOffRecord);

      const result = await service.claimCompOff(actorUserId, {
        attendanceDate: '2026-08-15',
        reason: 'Holiday emergency deployment',
      });

      expect(result).toBeDefined();
      expect(holidayRepo.findApplicableHolidays).toHaveBeenCalledWith(
        '2026-08-15',
        '2026-08-15',
        branchId,
      );
    });

    it('should reject duplicate comp-off claim for the same date', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      compOffRepo.findByEmployeeAndAttendanceDate.mockResolvedValue(
        mockCompOffRecord,
      );

      await expect(
        service.claimCompOff(actorUserId, {
          attendanceDate: '2026-10-25',
          reason: 'Duplicate claim attempt',
        }),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Comp-off has already been claimed for attendance date 2026-10-25 with status PENDING',
          HttpStatus.CONFLICT,
        ),
      );
    });

    it('should reject claim if employee employmentStatus is PENDING_APPROVAL', async () => {
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      });

      await expect(
        service.claimCompOff(actorUserId, {
          attendanceDate: '2026-10-25',
          reason: 'Weekend work claim',
        }),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Employees with status pending_approval cannot claim comp-off',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('should reject claim if attendance record is absent or on leave', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      compOffRepo.findByEmployeeAndAttendanceDate.mockResolvedValue(null);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        status: AttendanceStatus.ABSENT,
      } as unknown as AttendanceLean);

      await expect(
        service.claimCompOff(actorUserId, {
          attendanceDate: '2026-10-25',
          reason: 'Claim on absent day',
        }),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot claim comp-off for date 2026-10-25 where attendance status is ABSENT',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('should reject claim if date does not qualify (no overtime and not weekend/holiday)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      compOffRepo.findByEmployeeAndAttendanceDate.mockResolvedValue(null);
      // Tuesday 2026-10-27, no overtime
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        status: AttendanceStatus.PRESENT,
        overtimeMinutes: 0,
        totalWorkMinutes: 480,
      } as unknown as AttendanceLean);

      await expect(
        service.claimCompOff(actorUserId, {
          attendanceDate: '2026-10-27',
          reason: 'Normal working day claim',
        }),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Date 2026-10-27 does not qualify for compensatory off (no overtime logged and not a weekend/holiday)',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });
  });

  // ===========================================================================
  // 2. REVIEW COMP-OFF (APPROVAL / REJECTION)
  // ===========================================================================

  describe('reviewCompOff', () => {
    it('should approve comp-off, credit COMP_OFF leave balance, and create transaction', async () => {
      compOffRepo.findById.mockResolvedValue(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValue(mockManager);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      leaveTypeRepo.findByCode.mockResolvedValue(mockCompOffType);

      const initialBalance: LeaveBalanceLean = {
        _id: new Types.ObjectId(),
        employeeId,
        leaveTypeId: compOffLeaveTypeId,
        year: 2026,
        allocatedDays: 0,
        carriedForwardDays: 0,
        creditedDays: 0,
        debitedDays: 0,
        pendingDays: 0,
        usedDays: 0,
        availableBalance: 0,
        deletedAt: null,
        updatedBy: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const updatedBalance: LeaveBalanceLean = {
        ...initialBalance,
        creditedDays: 1,
        availableBalance: 1,
      };

      leaveBalanceRepo.upsertAllocation.mockResolvedValue(initialBalance);
      leaveBalanceRepo.manualAdjust.mockResolvedValue(updatedBalance);
      const mockTx: LeaveTransactionLean = {
        _id: new Types.ObjectId(),
        employeeId,
        leaveTypeId: compOffLeaveTypeId,
        year: 2026,
        transactionType: LeaveTransactionType.COMP_OFF_CREDIT,
        days: 1,
        previousAvailable: 0,
        newAvailable: 1,
        referenceId: compOffId,
        referenceType: 'CompOffRecord',
        remarks: 'Approved for Sunday deployment',
        actorId: managerUserId,
        createdAt: new Date(),
      };
      leaveTransactionRepo.create.mockResolvedValue(mockTx);

      const approvedRecord: CompOffRecordLean = {
        ...mockCompOffRecord,
        status: CompOffStatus.APPROVED,
        reviewedBy: managerUserId,
        reviewedAt: new Date(),
      };
      compOffRepo.updateStatus.mockResolvedValue(approvedRecord);

      const result = await service.reviewCompOff(managerUserId, compOffId, {
        status: 'APPROVED',
        earnedDays: 1,
        remarks: 'Approved for Sunday deployment',
      });

      expect(result.status).toBe(CompOffStatus.APPROVED);
      expect(authorizationService.hasPermission).toHaveBeenCalledWith(
        managerUserId,
        PermissionKeys.LEAVES_APPROVE,
      );
      expect(leaveBalanceRepo.manualAdjust).toHaveBeenCalledWith(
        employeeId,
        compOffLeaveTypeId,
        2026,
        'CREDIT',
        1,
        managerUserId,
        false,
        expect.anything(),
      );
      expect(leaveTransactionRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          transactionType: LeaveTransactionType.COMP_OFF_CREDIT,
          days: 1,
          previousAvailable: 0,
          newAvailable: 1,
          referenceId: compOffId,
          referenceType: 'CompOffRecord',
        }),
        expect.anything(),
      );
    });

    it('should reject comp-off and update status without crediting balance', async () => {
      compOffRepo.findById.mockResolvedValue(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValue(mockManager);
      employeeRepo.findById.mockResolvedValue(mockEmployee);

      const rejectedRecord: CompOffRecordLean = {
        ...mockCompOffRecord,
        status: CompOffStatus.REJECTED,
        reviewedBy: managerUserId,
        reviewedAt: new Date(),
      };
      compOffRepo.updateStatus.mockResolvedValue(rejectedRecord);

      const result = await service.reviewCompOff(managerUserId, compOffId, {
        status: 'REJECTED',
        remarks: 'Work was not pre-authorized',
      });

      expect(result.status).toBe(CompOffStatus.REJECTED);
      expect(leaveBalanceRepo.manualAdjust).not.toHaveBeenCalled();
      expect(leaveTransactionRepo.create).not.toHaveBeenCalled();
    });

    it('should prohibit self-review of comp-off claims', async () => {
      compOffRepo.findById.mockResolvedValue(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);

      await expect(
        service.reviewCompOff(actorUserId, compOffId, {
          status: 'APPROVED',
        }),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Employees cannot review their own comp-off claims',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('should forbid pending_approval manager from reviewing comp-off claim', async () => {
      compOffRepo.findById.mockResolvedValue(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManager,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      });
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.reviewCompOff(managerUserId, compOffId, {
          status: 'APPROVED',
          earnedDays: 1,
        }),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Only the assigned reporting manager or authorized HR can review comp-off claims',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('should forbid resigned manager from reviewing comp-off claim', async () => {
      compOffRepo.findById.mockResolvedValue(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManager,
        employmentStatus: EmploymentStatus.RESIGNED,
      });
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.reviewCompOff(managerUserId, compOffId, {
          status: 'APPROVED',
          earnedDays: 1,
        }),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Only the assigned reporting manager or authorized HR can review comp-off claims',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('should forbid terminated manager from reviewing comp-off claim', async () => {
      compOffRepo.findById.mockResolvedValue(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManager,
        employmentStatus: EmploymentStatus.TERMINATED,
      });
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.reviewCompOff(managerUserId, compOffId, {
          status: 'APPROVED',
          earnedDays: 1,
        }),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Only the assigned reporting manager or authorized HR can review comp-off claims',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('should allow probation reporting manager to review comp-off claim', async () => {
      compOffRepo.findById.mockResolvedValue(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockManager,
        employmentStatus: EmploymentStatus.PROBATION,
      });
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      leaveTypeRepo.findByCode.mockResolvedValue(mockCompOffType);
      leaveBalanceRepo.upsertAllocation.mockResolvedValue(
        {} as unknown as LeaveBalanceLean,
      );
      leaveBalanceRepo.manualAdjust.mockResolvedValue({
        availableBalance: 1,
      } as unknown as LeaveBalanceLean);
      authorizationService.hasPermission.mockResolvedValue(false);

      const approvedRecord: CompOffRecordLean = {
        ...mockCompOffRecord,
        status: CompOffStatus.APPROVED,
        earnedDays: 1,
        reviewedBy: managerUserId,
        reviewedAt: new Date(),
      };
      compOffRepo.updateStatus.mockResolvedValue(approvedRecord);

      const result = await service.reviewCompOff(managerUserId, compOffId, {
        status: 'APPROVED',
        earnedDays: 1,
        remarks: 'Approved by probation manager',
      });

      expect(result.status).toBe(CompOffStatus.APPROVED);
    });

    it('should preserve persisted 0.5 earnedDays when review omits earnedDays', async () => {
      const halfDayRecord: CompOffRecordLean = {
        ...mockCompOffRecord,
        overtimeMinutes: 120,
        earnedDays: 0.5,
      };
      compOffRepo.findById.mockResolvedValue(halfDayRecord);
      employeeRepo.findByUserId.mockResolvedValue(mockManager);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      leaveTypeRepo.findByCode.mockResolvedValue(mockCompOffType);
      leaveBalanceRepo.upsertAllocation.mockResolvedValue({
        availableBalance: 0,
      } as unknown as LeaveBalanceLean);
      leaveBalanceRepo.manualAdjust.mockResolvedValue({
        availableBalance: 0.5,
      } as unknown as LeaveBalanceLean);
      compOffRepo.updateStatus.mockResolvedValue({
        ...halfDayRecord,
        status: CompOffStatus.APPROVED,
      });

      const result = await service.reviewCompOff(managerUserId, compOffId, {
        status: 'APPROVED',
        remarks: 'Approved omitting earnedDays',
      });

      expect(result.earnedDays).toBe(0.5);
      expect(leaveBalanceRepo.manualAdjust).toHaveBeenCalledWith(
        employeeId,
        compOffLeaveTypeId,
        2026,
        'CREDIT',
        0.5,
        managerUserId,
        false,
        expect.anything(),
      );
    });

    it('should preserve persisted 1 earnedDay when review omits earnedDays', async () => {
      compOffRepo.findById.mockResolvedValue(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValue(mockManager);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      leaveTypeRepo.findByCode.mockResolvedValue(mockCompOffType);
      leaveBalanceRepo.upsertAllocation.mockResolvedValue({
        availableBalance: 0,
      } as unknown as LeaveBalanceLean);
      leaveBalanceRepo.manualAdjust.mockResolvedValue({
        availableBalance: 1,
      } as unknown as LeaveBalanceLean);
      compOffRepo.updateStatus.mockResolvedValue({
        ...mockCompOffRecord,
        status: CompOffStatus.APPROVED,
      });

      const result = await service.reviewCompOff(managerUserId, compOffId, {
        status: 'APPROVED',
      });

      expect(result.earnedDays).toBe(1);
      expect(leaveBalanceRepo.manualAdjust).toHaveBeenCalledWith(
        employeeId,
        compOffLeaveTypeId,
        2026,
        'CREDIT',
        1,
        managerUserId,
        false,
        expect.anything(),
      );
    });

    it('should allow explicit 0.5 earnedDays override and reject repeated review', async () => {
      compOffRepo.findById.mockResolvedValue(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValue(mockManager);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      leaveTypeRepo.findByCode.mockResolvedValue(mockCompOffType);
      leaveBalanceRepo.upsertAllocation.mockResolvedValue({
        availableBalance: 0,
      } as unknown as LeaveBalanceLean);
      leaveBalanceRepo.manualAdjust.mockResolvedValue({
        availableBalance: 0.5,
      } as unknown as LeaveBalanceLean);
      compOffRepo.updateStatus.mockResolvedValue({
        ...mockCompOffRecord,
        status: CompOffStatus.APPROVED,
        earnedDays: 0.5,
      });

      await service.reviewCompOff(managerUserId, compOffId, {
        status: 'APPROVED',
        earnedDays: 0.5,
      });

      expect(leaveBalanceRepo.manualAdjust).toHaveBeenCalledWith(
        employeeId,
        compOffLeaveTypeId,
        2026,
        'CREDIT',
        0.5,
        managerUserId,
        false,
        expect.anything(),
      );

      // Repeated review must reject without duplicate balance credits
      compOffRepo.findById.mockResolvedValue({
        ...mockCompOffRecord,
        status: CompOffStatus.APPROVED,
      });
      await expect(
        service.reviewCompOff(managerUserId, compOffId, {
          status: 'APPROVED',
        }),
      ).rejects.toThrow(AppError);
      expect(leaveBalanceRepo.manualAdjust).toHaveBeenCalledTimes(1);
    });
  });

  // ===========================================================================
  // 3. CALCULATION & HOLIDAY EDGE CASES
  // ===========================================================================

  describe('claimCompOff - calculation and holiday edge cases', () => {
    it.each([
      [30, 0.5],
      [120, 0.5],
      [239, 0.5],
      [240, 1],
      [300, 1],
    ])(
      'normal working day with %i overtime minutes should earn %s comp-off day (not using totalWorkMinutes)',
      async (overtimeMinutes, expectedEarnedDays) => {
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        compOffRepo.findByEmployeeAndAttendanceDate.mockResolvedValue(null);
        weeklyOffService.isWeeklyOff.mockResolvedValue(false);
        holidayRepo.findApplicableHolidays.mockResolvedValue([]);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          status: AttendanceStatus.PRESENT,
          overtimeMinutes,
          totalWorkMinutes: 480 + overtimeMinutes, // always >= 480, must NOT inflate normal-day overtime
        } as unknown as AttendanceLean);

        compOffRepo.create.mockImplementation((payload) =>
          Promise.resolve({
            ...mockCompOffRecord,
            ...payload,
          } as CompOffRecordLean),
        );

        const created = await service.claimCompOff(actorUserId, {
          attendanceDate: '2026-10-27',
          reason: 'Normal day overtime work',
        });

        expect(created.overtimeMinutes).toBe(overtimeMinutes);
        expect(created.earnedDays).toBe(expectedEarnedDays);
      },
    );

    it.each([
      [30, 0.5],
      [120, 0.5],
      [239, 0.5],
      [240, 1],
      [300, 1],
    ])(
      'weekly off with %i working minutes should earn %s comp-off day',
      async (totalWorkMinutes, expectedEarnedDays) => {
        employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
        compOffRepo.findByEmployeeAndAttendanceDate.mockResolvedValue(null);
        weeklyOffService.isWeeklyOff.mockResolvedValue(true);
        holidayRepo.findApplicableHolidays.mockResolvedValue([]);
        attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
          status: AttendanceStatus.PRESENT,
          overtimeMinutes: 0,
          totalWorkMinutes,
        } as unknown as AttendanceLean);

        compOffRepo.create.mockImplementation((payload) =>
          Promise.resolve({
            ...mockCompOffRecord,
            ...payload,
          } as CompOffRecordLean),
        );

        const created = await service.claimCompOff(actorUserId, {
          attendanceDate: '2026-10-25',
          reason: 'Weekly off work',
        });

        expect(created.overtimeMinutes).toBe(totalWorkMinutes);
        expect(created.earnedDays).toBe(expectedEarnedDays);
      },
    );

    it('should reject zero work on a weekly off and missing attendance records', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      compOffRepo.findByEmployeeAndAttendanceDate.mockResolvedValue(null);
      weeklyOffService.isWeeklyOff.mockResolvedValue(true);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        status: AttendanceStatus.PRESENT,
        overtimeMinutes: 0,
        totalWorkMinutes: 0,
      } as unknown as AttendanceLean);

      await expect(
        service.claimCompOff(actorUserId, {
          attendanceDate: '2026-10-25',
          reason: 'Zero working minutes on weekly off',
        }),
      ).rejects.toThrow(AppError);

      attendanceRepo.findByEmployeeAndDate.mockResolvedValue(null);
      await expect(
        service.claimCompOff(actorUserId, {
          attendanceDate: '2026-10-26',
          reason: 'Missing attendance date',
        }),
      ).rejects.toThrow(AppError);
    });

    it('should recognize organization-wide holidays for employees with a branch, employees without a branch, and multiple holiday records cleanly', async () => {
      const orgHoliday: HolidayLean = {
        _id: new Types.ObjectId(),
        name: 'Republic Day',
        date: '2026-01-26',
        year: 2026,
        type: HolidayType.PUBLIC,
        branchId: null,
        isActive: true,
        deletedAt: null,
        createdBy: actorUserId,
        updatedBy: null,
        deletedBy: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const branchHoliday: HolidayLean = {
        ...orgHoliday,
        _id: new Types.ObjectId(),
        name: 'Branch Foundation Day',
        branchId,
      };

      // 1. Employee WITH branch working on org-wide holiday (also multiple holiday docs on same date)
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      compOffRepo.findByEmployeeAndAttendanceDate.mockResolvedValue(null);
      weeklyOffService.isWeeklyOff.mockResolvedValue(false);
      holidayRepo.findApplicableHolidays.mockResolvedValue([
        orgHoliday,
        branchHoliday,
      ]);
      attendanceRepo.findByEmployeeAndDate.mockResolvedValue({
        status: AttendanceStatus.PRESENT,
        overtimeMinutes: 0,
        totalWorkMinutes: 180,
      } as unknown as AttendanceLean);
      compOffRepo.create.mockImplementation((payload) =>
        Promise.resolve({
          ...mockCompOffRecord,
          ...payload,
        } as CompOffRecordLean),
      );

      const branchRes = await service.claimCompOff(actorUserId, {
        attendanceDate: '2026-01-26',
        reason: 'Holiday support with branch',
      });
      expect(branchRes.earnedDays).toBe(0.5);
      expect(compOffRepo.create).toHaveBeenCalledTimes(1);

      // 2. Employee WITHOUT branch working on org-wide holiday
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockEmployee,
        branchId: null as unknown as Types.ObjectId,
      });
      holidayRepo.findApplicableHolidays.mockResolvedValue([orgHoliday]);

      const noBranchRes = await service.claimCompOff(actorUserId, {
        attendanceDate: '2026-01-26',
        reason: 'Holiday support without branch',
      });
      expect(noBranchRes.earnedDays).toBe(0.5);
      expect(holidayRepo.findApplicableHolidays).toHaveBeenLastCalledWith(
        '2026-01-26',
        '2026-01-26',
        null,
      );

      // 3. Inactive/deleted holiday yields [] -> rejected on normal workday without overtime
      holidayRepo.findApplicableHolidays.mockResolvedValue([]);
      await expect(
        service.claimCompOff(actorUserId, {
          attendanceDate: '2026-01-26',
          reason: 'Inactive holiday claim attempt',
        }),
      ).rejects.toThrow(AppError);

      // 4. OPTIONAL holiday does NOT grant non-OT holiday comp-off when employee selection is not supported
      holidayRepo.findApplicableHolidays.mockResolvedValue([
        {
          ...orgHoliday,
          type: HolidayType.OPTIONAL,
        },
      ]);
      await expect(
        service.claimCompOff(actorUserId, {
          attendanceDate: '2026-01-26',
          reason: 'Optional holiday claim without overtime',
        }),
      ).rejects.toThrow(AppError);
    });
  });

  // ===========================================================================
  // 4. EXPIRY PROCESSING
  // ===========================================================================

  describe('expireApprovedCompOffs', () => {
    it('reconciles LeaveBalance and writes EXPIRY LeaveTransaction when unredeemed approved comp-off expires', async () => {
      const expiredRecord: CompOffRecordLean = {
        ...mockCompOffRecord,
        status: CompOffStatus.APPROVED,
        earnedDays: 1,
        redeemedDays: 0,
        remainingDays: 1,
        expiryDate: '2026-05-01',
      };
      compOffRepo.findExpiredApprovedCompOffs.mockResolvedValue([
        expiredRecord,
      ]);
      compOffRepo.updateStatus.mockResolvedValue({
        ...expiredRecord,
        status: CompOffStatus.EXPIRED,
        remainingDays: 0,
        expiredDays: 1,
      });
      leaveTypeRepo.findByCode.mockResolvedValue(mockCompOffType);
      leaveBalanceRepo.manualAdjust.mockResolvedValue({
        _id: new Types.ObjectId(),
        availableBalance: 2,
      } as never);

      const summary = await service.expireApprovedCompOffs('2026-05-02');

      expect(compOffRepo.findExpiredApprovedCompOffs).toHaveBeenCalledWith(
        '2026-05-02',
        500,
      );
      expect(summary).toEqual({
        businessDate: '2026-05-02',
        evaluatedCount: 1,
        expiredCount: 1,
        skippedCount: 0,
        errorCount: 0,
      });
      expect(compOffRepo.updateStatus).toHaveBeenCalledWith(
        expiredRecord._id,
        CompOffStatus.APPROVED,
        CompOffStatus.EXPIRED,
        expect.objectContaining({
          remainingDays: 0,
          expiredDays: 1,
          updatedBy: null,
        }),
        expect.anything(),
      );
      expect(leaveBalanceRepo.manualAdjust).toHaveBeenCalledWith(
        expiredRecord.employeeId,
        mockCompOffType._id,
        2026,
        'DEBIT',
        1,
        null,
        false,
        expect.anything(),
      );
      expect(leaveTransactionRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          transactionType: LeaveTransactionType.EXPIRY,
          days: -1,
          previousAvailable: 3,
          newAvailable: 2,
          referenceId: expiredRecord._id,
          referenceType: 'CompOffRecord',
        }),
        expect.anything(),
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledTimes(1);
      const expiryAuditCall = auditLogsService.createAuditLog.mock.calls[0];
      expect(expiryAuditCall?.[0]).toMatchObject({
        action: AuditAction.COMP_OFF_EXPIRED,
        targetId: expiredRecord._id,
        details: {
          expiredDays: 1,
          balanceReconciledDays: 1,
        },
      });
    });

    it('reconciles ONLY unredeemed remainingDays for partially redeemed comp-off and debits 0 for fully redeemed records', async () => {
      const partialRecord: CompOffRecordLean = {
        ...mockCompOffRecord,
        _id: new Types.ObjectId(),
        status: CompOffStatus.APPROVED,
        earnedDays: 1,
        redeemedDays: 0.5,
        remainingDays: 0.5,
        expiryDate: '2026-05-01',
      };
      const zeroRemainingRecord: CompOffRecordLean = {
        ...mockCompOffRecord,
        _id: new Types.ObjectId(),
        status: CompOffStatus.APPROVED,
        earnedDays: 1,
        redeemedDays: 1,
        remainingDays: 0,
        expiryDate: '2026-05-01',
      };
      compOffRepo.findExpiredApprovedCompOffs.mockResolvedValue([
        partialRecord,
        zeroRemainingRecord,
      ]);
      compOffRepo.updateStatus
        .mockResolvedValueOnce({
          ...partialRecord,
          status: CompOffStatus.EXPIRED,
        })
        .mockResolvedValueOnce({
          ...zeroRemainingRecord,
          status: CompOffStatus.EXPIRED,
        });
      leaveTypeRepo.findByCode.mockResolvedValue(mockCompOffType);
      leaveBalanceRepo.manualAdjust.mockResolvedValue({
        _id: new Types.ObjectId(),
        availableBalance: 0,
      } as never);

      const summary = await service.expireApprovedCompOffs('2026-05-02');
      expect(summary.expiredCount).toBe(2);
      // Only 1 call for partialRecord (0.5d), zero calls for zeroRemainingRecord
      expect(leaveBalanceRepo.manualAdjust).toHaveBeenCalledTimes(1);
      expect(leaveBalanceRepo.manualAdjust).toHaveBeenCalledWith(
        partialRecord.employeeId,
        mockCompOffType._id,
        2026,
        'DEBIT',
        0.5,
        null,
        false,
        expect.anything(),
      );
    });

    it('handles legacy records lacking remainingDays cleanly using earnedDays fallback', async () => {
      const legacyRecord: CompOffRecordLean = {
        ...mockCompOffRecord,
        status: CompOffStatus.APPROVED,
        earnedDays: 0.5,
        expiryDate: '2026-05-01',
      };
      delete legacyRecord.remainingDays;
      compOffRepo.findExpiredApprovedCompOffs.mockResolvedValue([legacyRecord]);
      compOffRepo.updateStatus.mockResolvedValue({
        ...legacyRecord,
        status: CompOffStatus.EXPIRED,
      });
      leaveTypeRepo.findByCode.mockResolvedValue(mockCompOffType);
      leaveBalanceRepo.manualAdjust.mockResolvedValue({
        _id: new Types.ObjectId(),
        availableBalance: 1,
      } as never);

      const res = await service.expireApprovedCompOffs('2026-05-02');
      expect(res.expiredCount).toBe(1);
      expect(leaveBalanceRepo.manualAdjust).toHaveBeenCalledWith(
        legacyRecord.employeeId,
        mockCompOffType._id,
        2026,
        'DEBIT',
        0.5,
        null,
        false,
        expect.anything(),
      );
    });

    it('should leave non-expired and redeemed records untouched and avoid duplicate debits on repeat runs', async () => {
      compOffRepo.findExpiredApprovedCompOffs.mockResolvedValue([]);

      const first = await service.expireApprovedCompOffs('2026-05-02');
      const second = await service.expireApprovedCompOffs('2026-05-02');

      expect(first.expiredCount).toBe(0);
      expect(second.expiredCount).toBe(0);
      expect(compOffRepo.updateStatus).not.toHaveBeenCalled();
      expect(leaveBalanceRepo.manualAdjust).not.toHaveBeenCalled();
    });

    it('should handle concurrent processing safely and allow safe retry after transaction failure', async () => {
      const r1: CompOffRecordLean = {
        ...mockCompOffRecord,
        _id: new Types.ObjectId(),
        status: CompOffStatus.APPROVED,
        expiryDate: '2026-05-01',
      };
      const r2: CompOffRecordLean = {
        ...mockCompOffRecord,
        _id: new Types.ObjectId(),
        status: CompOffStatus.APPROVED,
        expiryDate: '2026-05-01',
      };

      // Concurrent worker already transitioned r1 (updateStatus -> null); r2 succeeds
      compOffRepo.findExpiredApprovedCompOffs.mockResolvedValue([r1, r2]);
      compOffRepo.updateStatus
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...r2, status: CompOffStatus.EXPIRED });

      const concurrentRes = await service.expireApprovedCompOffs('2026-05-02');
      expect(concurrentRes.expiredCount).toBe(1);
      expect(concurrentRes.skippedCount).toBe(1);
      expect(leaveBalanceRepo.manualAdjust).not.toHaveBeenCalled();

      // Transaction failure on r1 -> errorCount = 1, while r2 still transitions cleanly; r1 can retry on next run
      compOffRepo.findExpiredApprovedCompOffs.mockResolvedValue([r1, r2]);
      mockSession.withTransaction.mockRejectedValueOnce(
        new Error('Transient write conflict'),
      );
      compOffRepo.updateStatus.mockResolvedValueOnce({
        ...r2,
        status: CompOffStatus.EXPIRED,
      });

      const failedRun = await service.expireApprovedCompOffs('2026-05-02');
      expect(failedRun.errorCount).toBe(1);
      expect(failedRun.expiredCount).toBe(1);

      compOffRepo.findExpiredApprovedCompOffs.mockResolvedValue([r1]);
      compOffRepo.updateStatus.mockResolvedValueOnce({
        ...r1,
        status: CompOffStatus.EXPIRED,
      });
      const retryRun = await service.expireApprovedCompOffs('2026-05-02');
      expect(retryRun.errorCount).toBe(0);
      expect(retryRun.expiredCount).toBe(1);
    });

    it('paginates across batches exceeding 500 records without dropping tail records', async () => {
      const batch1 = Array.from({ length: 500 }, () => ({
        ...mockCompOffRecord,
        _id: new Types.ObjectId(),
        status: CompOffStatus.APPROVED,
        earnedDays: 1,
        redeemedDays: 0,
        remainingDays: 1,
        expiryDate: '2026-05-01',
      }));
      const tailRecord: CompOffRecordLean = {
        ...mockCompOffRecord,
        _id: new Types.ObjectId(),
        status: CompOffStatus.APPROVED,
        earnedDays: 0.5,
        redeemedDays: 0,
        remainingDays: 0.5,
        expiryDate: '2026-05-01',
      };

      compOffRepo.findExpiredApprovedCompOffs
        .mockResolvedValueOnce(batch1)
        .mockResolvedValueOnce([tailRecord]);
      compOffRepo.updateStatus.mockImplementation((id) =>
        Promise.resolve({
          ...mockCompOffRecord,
          _id: id as Types.ObjectId,
          status: CompOffStatus.EXPIRED,
        }),
      );
      leaveTypeRepo.findByCode.mockResolvedValue(mockCompOffType);
      leaveBalanceRepo.manualAdjust.mockResolvedValue({
        _id: new Types.ObjectId(),
        availableBalance: 1,
      } as never);

      const summary = await service.expireApprovedCompOffs('2026-05-02');
      expect(summary.evaluatedCount).toBe(501);
      expect(summary.expiredCount).toBe(501);
      expect(compOffRepo.findExpiredApprovedCompOffs).toHaveBeenCalledTimes(2);
      expect(compOffRepo.findExpiredApprovedCompOffs).toHaveBeenNthCalledWith(
        1,
        '2026-05-02',
        500,
      );
      expect(compOffRepo.findExpiredApprovedCompOffs).toHaveBeenNthCalledWith(
        2,
        '2026-05-02',
        500,
        expect.arrayContaining([batch1[0]._id]),
      );
    });

    it('re-reads candidate inside transaction so concurrent partial redemption only expires remaining days', async () => {
      const staleSnapshot: CompOffRecordLean = {
        ...mockCompOffRecord,
        _id: new Types.ObjectId(),
        status: CompOffStatus.APPROVED,
        earnedDays: 1,
        redeemedDays: 0,
        remainingDays: 1,
        expiryDate: '2026-05-01',
      };
      const freshInsideTx: CompOffRecordLean = {
        ...staleSnapshot,
        redeemedDays: 0.5,
        remainingDays: 0.5,
      };

      compOffRepo.findExpiredApprovedCompOffs.mockResolvedValue([
        staleSnapshot,
      ]);
      compOffRepo.findById.mockResolvedValueOnce(freshInsideTx);
      compOffRepo.updateStatus.mockResolvedValueOnce({
        ...freshInsideTx,
        status: CompOffStatus.EXPIRED,
        remainingDays: 0,
        expiredDays: 0.5,
      });
      leaveTypeRepo.findByCode.mockResolvedValue(mockCompOffType);
      leaveBalanceRepo.manualAdjust.mockResolvedValue({
        _id: new Types.ObjectId(),
        availableBalance: 0,
      } as never);

      const summary = await service.expireApprovedCompOffs('2026-05-02');
      expect(summary.expiredCount).toBe(1);
      expect(compOffRepo.updateStatus).toHaveBeenCalledWith(
        staleSnapshot._id,
        CompOffStatus.APPROVED,
        CompOffStatus.EXPIRED,
        expect.objectContaining({
          expiredDays: 0.5,
          remainingDays: 0,
        }),
        expect.anything(),
      );
      expect(leaveBalanceRepo.manualAdjust).toHaveBeenCalledWith(
        staleSnapshot.employeeId,
        mockCompOffType._id,
        2026,
        'DEBIT',
        0.5,
        null,
        false,
        expect.anything(),
      );
    });
  });

  describe('Comp-Off Configuration Management', () => {
    const configDoc: CompOffConfigurationLean = {
      _id: new Types.ObjectId(),
      singletonKey: 'DEFAULT',
      validityDays: 45,
      minimumQualifyingMinutes: 120,
      fullDayThresholdMinutes: 300,
      createdBy: managerUserId,
      updatedBy: managerUserId,
      createdAt: new Date('2026-05-01T10:00:00.000Z'),
      updatedAt: new Date('2026-05-02T12:00:00.000Z'),
      __v: 1,
    };

    it('getConfiguration should return defaults without DB write when no config document exists', async () => {
      compOffConfigRepo.findActive.mockResolvedValueOnce(null);
      leaveTypeRepo.findByCode.mockResolvedValueOnce({
        _id: compOffLeaveTypeId,
        code: 'COMP_OFF',
        allowHalfDay: true,
      } as LeaveTypeLean);

      const res = await service.getConfiguration();

      expect(res).toEqual({
        id: null,
        validityDays: 90,
        minimumQualifyingMinutes: 1,
        fullDayThresholdMinutes: 240,
        isDefault: true,
        leaveTypeHalfDayEnabled: true,
        leaveTypeExists: true,
        updatedBy: null,
        createdAt: null,
        updatedAt: null,
      });
      expect(compOffConfigRepo.upsertSingleton).not.toHaveBeenCalled();
    });

    it('updateConfiguration should reject empty payload and invalid threshold combinations', async () => {
      await expect(
        service.updateConfiguration({}, managerUserId),
      ).rejects.toThrow(AppError);

      compOffConfigRepo.findActive.mockResolvedValueOnce(null);
      await expect(
        service.updateConfiguration(
          {
            minimumQualifyingMinutes: 300,
            fullDayThresholdMinutes: 240,
          },
          managerUserId,
        ),
      ).rejects.toThrow(
        'fullDayThresholdMinutes must be greater than or equal to minimumQualifyingMinutes',
      );
      expect(compOffConfigRepo.upsertSingleton).not.toHaveBeenCalled();

      // Existing fullDayThresholdMinutes is 300; updating minimumQualifyingMinutes alone to 360 must also fail
      compOffConfigRepo.findActive.mockResolvedValueOnce(configDoc);
      await expect(
        service.updateConfiguration(
          { minimumQualifyingMinutes: 360 },
          managerUserId,
        ),
      ).rejects.toThrow(AppError);
      expect(compOffConfigRepo.upsertSingleton).not.toHaveBeenCalled();
    });

    it('updateConfiguration should upsert singleton and record audit log with previous and new values', async () => {
      compOffConfigRepo.findActive.mockResolvedValueOnce(null);
      compOffConfigRepo.upsertSingleton.mockResolvedValueOnce(configDoc);
      leaveTypeRepo.findByCode.mockResolvedValueOnce({
        _id: compOffLeaveTypeId,
        code: 'COMP_OFF',
        allowHalfDay: false,
      } as LeaveTypeLean);

      const updated = await service.updateConfiguration(
        {
          validityDays: 45,
          minimumQualifyingMinutes: 120,
          fullDayThresholdMinutes: 300,
        },
        managerUserId,
        { ipAddress: '127.0.0.1', userAgent: 'Jest' },
      );

      expect(updated.id).toBe(configDoc._id.toString());
      expect(updated.isDefault).toBe(false);
      expect(updated.validityDays).toBe(45);
      expect(updated.minimumQualifyingMinutes).toBe(120);
      expect(updated.fullDayThresholdMinutes).toBe(300);
      expect(updated.leaveTypeHalfDayEnabled).toBe(false);
      expect(auditLogsService.createAuditLog).toHaveBeenCalledTimes(1);
      const loggedEvent = auditLogsService.createAuditLog.mock.calls[0][0];
      expect(loggedEvent.actorId).toEqual(managerUserId);
      expect(loggedEvent.action).toBe(AuditAction.COMP_OFF_CONFIG_UPDATED);
      expect(loggedEvent.targetId).toEqual(configDoc._id);
      expect(loggedEvent.details).toMatchObject({
        previousValues: {
          validityDays: 90,
          minimumQualifyingMinutes: 1,
          fullDayThresholdMinutes: 240,
        },
        newValues: {
          validityDays: 45,
          minimumQualifyingMinutes: 120,
          fullDayThresholdMinutes: 300,
        },
      });
    });

    it('claimCompOff should enforce updated minimumQualifyingMinutes, fullDayThresholdMinutes, and validityDays', async () => {
      const customConfig: CompOffConfigurationLean = {
        ...configDoc,
        validityDays: 30,
        minimumQualifyingMinutes: 120,
        fullDayThresholdMinutes: 300,
      };
      employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
      compOffRepo.findByEmployeeAndAttendanceDate.mockResolvedValue(null);
      compOffConfigRepo.findActive.mockResolvedValue(customConfig);

      // Normal working day (2026-10-26 Monday) with overtime = 100 < 120 min -> rejected
      attendanceRepo.findByEmployeeAndDate.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        employeeId,
        attendanceDate: '2026-10-26',
        status: AttendanceStatus.PRESENT,
        workMode: WorkMode.OFFICE,
        totalWorkMinutes: 580,
        overtimeMinutes: 100,
      } as unknown as AttendanceLean);

      await expect(
        service.claimCompOff(actorUserId, {
          attendanceDate: '2026-10-26',
          reason: 'Worked late on release checks',
        }),
      ).rejects.toThrow('requires at least 120 qualifying overtime minutes');

      // Off-day (2026-10-25 Sunday) with 250 totalWorkMinutes (120 <= 250 < 300) -> 0.5 day, expiryDate = +30 days (2026-11-24)
      attendanceRepo.findByEmployeeAndDate.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        employeeId,
        attendanceDate: '2026-10-25',
        status: AttendanceStatus.PRESENT,
        workMode: WorkMode.OFFICE,
        totalWorkMinutes: 250,
        overtimeMinutes: 0,
      } as unknown as AttendanceLean);
      compOffRepo.create.mockImplementationOnce((input) =>
        Promise.resolve({
          ...mockCompOffRecord,
          ...(input as Partial<CompOffRecordLean>),
          _id: new Types.ObjectId(),
        }),
      );

      const halfDayClaim = await service.claimCompOff(actorUserId, {
        attendanceDate: '2026-10-25',
        reason: 'Sunday patch deployment support',
      });

      expect(halfDayClaim.earnedDays).toBe(0.5);
      expect(halfDayClaim.expiryDate).toBe('2026-11-24');

      // Existing approved claim retains its original earnedDays (0.5) & expiryDate even if config changes later
      compOffRepo.findById.mockResolvedValueOnce({
        ...mockCompOffRecord,
        earnedDays: 0.5,
        expiryDate: '2026-11-24',
        status: CompOffStatus.PENDING,
      });
      employeeRepo.findByUserId.mockResolvedValueOnce(mockManager);
      authorizationService.hasPermission.mockResolvedValueOnce(true);
      employeeRepo.findById.mockResolvedValueOnce(mockEmployee);
      leaveTypeRepo.findByCode.mockResolvedValueOnce({
        _id: compOffLeaveTypeId,
        code: 'COMP_OFF',
        name: 'Compensatory Off',
        isActive: true,
        allowHalfDay: true,
      } as LeaveTypeLean);
      leaveBalanceRepo.upsertAllocation.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        availableBalance: 0,
      } as LeaveBalanceLean);
      leaveBalanceRepo.manualAdjust.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        availableBalance: 0.5,
      } as LeaveBalanceLean);
      compOffRepo.updateStatus.mockImplementationOnce((_id, _from, _to, upd) =>
        Promise.resolve({
          ...mockCompOffRecord,
          earnedDays:
            typeof upd?.earnedDays === 'number' ? upd.earnedDays : 0.5,
          expiryDate: '2026-11-24',
          status: CompOffStatus.APPROVED,
        }),
      );

      const reviewed = await service.reviewCompOff(managerUserId, compOffId, {
        status: CompOffStatus.APPROVED,
      });
      expect(reviewed.earnedDays).toBe(0.5);
      expect(reviewed.expiryDate).toBe('2026-11-24');
    });
  });

  describe('getCompOffById ownership and access control', () => {
    it('allows employee owner to view their own comp-off claim without broad view permissions', async () => {
      compOffRepo.findById.mockResolvedValueOnce(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValueOnce(mockEmployee);
      employeeRepo.findById.mockResolvedValueOnce(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(false);

      const res = await service.getCompOffById(actorUserId, compOffId);

      expect(res._id).toEqual(compOffId);
      expect(res.employeeId).toEqual(employeeId);
    });

    it('allows direct reporting manager to view subordinate comp-off claim', async () => {
      compOffRepo.findById.mockResolvedValueOnce(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValueOnce(mockManager);
      employeeRepo.findById.mockResolvedValueOnce(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(false);

      const res = await service.getCompOffById(managerUserId, compOffId);

      expect(res._id).toEqual(compOffId);
    });

    it('throws 403 Forbidden when an unrelated employee without view permission accesses another employee claim', async () => {
      const otherUserId = new Types.ObjectId();
      const otherEmployee = {
        ...mockEmployee,
        _id: new Types.ObjectId(),
        userId: otherUserId,
        reportingManagerId: null,
      };
      compOffRepo.findById.mockResolvedValueOnce(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValueOnce(otherEmployee);
      employeeRepo.findById.mockResolvedValueOnce(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.getCompOffById(otherUserId, compOffId),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permissions to view this comp-off record',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('allows HR/admin with COMP_OFF_VIEW permission to inspect comp-off claim', async () => {
      const hrUserId = new Types.ObjectId();
      compOffRepo.findById.mockResolvedValueOnce(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValueOnce(null);
      employeeRepo.findById.mockResolvedValueOnce(mockEmployee);
      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(perm === PermissionKeys.COMP_OFF_VIEW),
      );

      const res = await service.getCompOffById(hrUserId, compOffId);

      expect(res._id).toEqual(compOffId);
    });

    it('throws 403 Forbidden when an unrelated manager with only COMP_OFF_VIEW_TEAM inspects another employee claim', async () => {
      const otherManagerUserId = new Types.ObjectId();
      const otherManagerEmp = {
        ...mockManager,
        _id: new Types.ObjectId(),
        userId: otherManagerUserId,
      };
      compOffRepo.findById.mockResolvedValueOnce(mockCompOffRecord);
      employeeRepo.findByUserId.mockResolvedValueOnce(otherManagerEmp);
      employeeRepo.findById.mockResolvedValueOnce(mockEmployee);
      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(perm === PermissionKeys.COMP_OFF_VIEW_TEAM),
      );

      await expect(
        service.getCompOffById(otherManagerUserId, compOffId),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permissions to view this comp-off record',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('throws 404 when comp-off record does not exist', async () => {
      compOffRepo.findById.mockResolvedValueOnce(null);

      await expect(
        service.getCompOffById(actorUserId, compOffId),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Comp-off record not found',
          HttpStatus.NOT_FOUND,
        ),
      );
    });
  });

  describe('listCompOff team vs organization scoping', () => {
    const unrelatedEmpId = new Types.ObjectId();
    const unrelatedManagerId = new Types.ObjectId();

    it('restricts manager with ONLY COMP_OFF_VIEW_TEAM to self + direct reports and matching pagination total', async () => {
      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(perm === PermissionKeys.COMP_OFF_VIEW_TEAM),
      );
      employeeRepo.findByUserId.mockResolvedValueOnce(mockManager);
      employeeRepo.findByReportingManager.mockResolvedValueOnce([mockEmployee]);
      compOffRepo.findList.mockResolvedValueOnce({
        data: [mockCompOffRecord],
        meta: {
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const res = await service.listCompOff(managerUserId, {
        page: 1,
        limit: 20,
      });

      expect(compOffRepo.findList).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: { $in: [managerEmployeeId, employeeId] },
        }),
        1,
        20,
        { createdAt: -1 },
      );
      expect(res.data).toHaveLength(1);
      expect(res.meta.total).toBe(1);
    });

    it('blocks manager with ONLY COMP_OFF_VIEW_TEAM from querying unrelated employeeId while allowing direct reports', async () => {
      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(perm === PermissionKeys.COMP_OFF_VIEW_TEAM),
      );
      employeeRepo.findByUserId.mockResolvedValueOnce(mockManager);
      employeeRepo.findById.mockResolvedValueOnce({
        ...mockEmployee,
        _id: unrelatedEmpId,
        reportingManagerId: unrelatedManagerId,
      });

      await expect(
        service.listCompOff(managerUserId, {
          employeeId: unrelatedEmpId.toString(),
        }),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permissions to view comp-off records for this employee',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(compOffRepo.findList).not.toHaveBeenCalled();

      employeeRepo.findByUserId.mockResolvedValueOnce(mockManager);
      employeeRepo.findById.mockResolvedValueOnce(mockEmployee);
      compOffRepo.findList.mockResolvedValueOnce({
        data: [mockCompOffRecord],
        meta: {
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const directRes = await service.listCompOff(managerUserId, {
        employeeId: employeeId.toString(),
      });
      expect(directRes.data).toHaveLength(1);
    });

    it('restricts employee without team/org view to own claims and allows org user with COMP_OFF_VIEW or LEAVES_VIEW', async () => {
      authorizationService.hasPermission.mockResolvedValue(false);
      employeeRepo.findByUserId.mockResolvedValueOnce(mockEmployee);
      employeeRepo.findByReportingManager.mockResolvedValueOnce([]);
      compOffRepo.findList.mockResolvedValueOnce({
        data: [mockCompOffRecord],
        meta: {
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const ownRes = await service.listCompOff(actorUserId, {});
      expect(compOffRepo.findList).toHaveBeenCalledWith(
        expect.objectContaining({ employeeId: { $in: [employeeId] } }),
        1,
        20,
        { createdAt: -1 },
      );
      expect(ownRes.meta.total).toBe(1);

      const hrUserId = new Types.ObjectId();
      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(perm === PermissionKeys.COMP_OFF_VIEW),
      );
      employeeRepo.findByUserId.mockResolvedValueOnce(null);
      compOffRepo.findList.mockResolvedValueOnce({
        data: [mockCompOffRecord],
        meta: {
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const hrRes = await service.listCompOff(hrUserId, { page: 1, limit: 20 });
      expect(compOffRepo.findList).toHaveBeenLastCalledWith({}, 1, 20, {
        createdAt: -1,
      });
      expect(hrRes.meta.total).toBe(1);
    });

    it('hydrates unique employee summaries in 1 batch query on listCompOff', async () => {
      const hrUserId = new Types.ObjectId();
      const summary = {
        id: employeeId.toString(),
        employeeId: employeeId.toString(),
        employeeCode: 'EMP-404',
        firstName: 'Kabir',
        lastName: 'Mehta',
      };
      const findSummariesMock = jest
        .fn()
        .mockResolvedValue(new Map([[employeeId.toString(), summary]]));
      Object.assign(employeeRepo, { findSummariesByIds: findSummariesMock });

      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(perm === PermissionKeys.COMP_OFF_VIEW),
      );
      employeeRepo.findByUserId.mockResolvedValueOnce(null);
      compOffRepo.findList.mockResolvedValueOnce({
        data: [
          mockCompOffRecord,
          { ...mockCompOffRecord, _id: new Types.ObjectId() },
        ],
        meta: {
          page: 1,
          limit: 20,
          total: 2,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const res = await service.listCompOff(hrUserId, { page: 1, limit: 20 });
      expect(findSummariesMock).toHaveBeenCalledTimes(1);
      expect((res.data[0] as { employee?: typeof summary }).employee).toEqual(
        summary,
      );
      expect((res.data[1] as { employee?: typeof summary }).employee).toEqual(
        summary,
      );
    });

    it('scope=team returns direct reports only and excludes manager own employeeId', async () => {
      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(perm === PermissionKeys.COMP_OFF_VIEW_TEAM),
      );
      employeeRepo.findByUserId.mockResolvedValueOnce(mockManager);
      // Even if self appeared in a corrupt lookup, self must be excluded from directReportIds
      employeeRepo.findByReportingManager.mockResolvedValueOnce([
        mockEmployee,
        mockManager,
      ]);
      compOffRepo.findList.mockResolvedValueOnce({
        data: [mockCompOffRecord],
        meta: {
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const res = await service.listCompOff(managerUserId, {
        page: 1,
        limit: 20,
        scope: 'team',
      });

      expect(compOffRepo.findList).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: { $in: [employeeId] },
        }),
        1,
        20,
        { createdAt: -1 },
      );
      expect(res.data).toHaveLength(1);
    });

    it('scope=team returns empty list cleanly when manager has zero direct reports without querying org claims', async () => {
      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(perm === PermissionKeys.COMP_OFF_VIEW_TEAM),
      );
      employeeRepo.findByUserId.mockResolvedValueOnce(mockManager);
      employeeRepo.findByReportingManager.mockResolvedValueOnce([]);

      const res = await service.listCompOff(managerUserId, {
        page: 1,
        limit: 20,
        scope: 'team',
      });

      expect(compOffRepo.findList).not.toHaveBeenCalled();
      expect(res.data).toEqual([]);
      expect(res.meta.total).toBe(0);
    });

    it('scope=team remains restricted to direct reports even when caller also holds org COMP_OFF_VIEW and LEAVES_VIEW', async () => {
      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(
          perm === PermissionKeys.COMP_OFF_VIEW_TEAM ||
            perm === PermissionKeys.COMP_OFF_VIEW ||
            perm === PermissionKeys.LEAVES_VIEW,
        ),
      );
      employeeRepo.findByUserId.mockResolvedValueOnce(mockManager);
      employeeRepo.findByReportingManager.mockResolvedValueOnce([mockEmployee]);
      compOffRepo.findList.mockResolvedValueOnce({
        data: [mockCompOffRecord],
        meta: {
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      await service.listCompOff(managerUserId, {
        page: 1,
        limit: 20,
        scope: 'team',
      });

      expect(compOffRepo.findList).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: { $in: [employeeId] },
        }),
        1,
        20,
        { createdAt: -1 },
      );

      // Even with org perms, scope=team rejects querying own ID or unrelated employeeId
      employeeRepo.findByUserId.mockResolvedValueOnce(mockManager);
      employeeRepo.findById.mockResolvedValueOnce(mockManager);
      await expect(
        service.listCompOff(managerUserId, {
          scope: 'team',
          employeeId: managerEmployeeId.toString(),
        }),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permissions to view comp-off records for this employee',
          HttpStatus.FORBIDDEN,
        ),
      );

      employeeRepo.findByUserId.mockResolvedValueOnce(mockManager);
      employeeRepo.findById.mockResolvedValueOnce({
        ...mockEmployee,
        _id: unrelatedEmpId,
        reportingManagerId: unrelatedManagerId,
      });
      await expect(
        service.listCompOff(managerUserId, {
          scope: 'team',
          employeeId: unrelatedEmpId.toString(),
        }),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permissions to view comp-off records for this employee',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('scope=team rejects caller without COMP_OFF_VIEW_TEAM and scope=org rejects team-only manager', async () => {
      // Caller has org COMP_OFF_VIEW only (lacks COMP_OFF_VIEW_TEAM) -> denied on scope=team
      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(perm === PermissionKeys.COMP_OFF_VIEW),
      );
      await expect(
        service.listCompOff(managerUserId, { scope: 'team' }),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permissions to view team comp-off records',
          HttpStatus.FORBIDDEN,
        ),
      );

      // Team-only manager (COMP_OFF_VIEW_TEAM without COMP_OFF_VIEW/LEAVES_VIEW) -> denied on scope=org
      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(perm === PermissionKeys.COMP_OFF_VIEW_TEAM),
      );
      await expect(
        service.listCompOff(managerUserId, { scope: 'org' }),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permissions to view organization comp-off records',
          HttpStatus.FORBIDDEN,
        ),
      );

      // Authorized HR with COMP_OFF_VIEW succeeds on scope=org
      const hrUserId = new Types.ObjectId();
      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(perm === PermissionKeys.COMP_OFF_VIEW),
      );
      compOffRepo.findList.mockResolvedValueOnce({
        data: [mockCompOffRecord],
        meta: {
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });
      const orgRes = await service.listCompOff(hrUserId, {
        scope: 'org',
        page: 1,
        limit: 20,
      });
      expect(compOffRepo.findList).toHaveBeenLastCalledWith({}, 1, 20, {
        createdAt: -1,
      });
      expect(orgRes.data).toHaveLength(1);
    });
  });

  // ===========================================================================
  // P1-09: BRANCH-LOCAL TIMEZONE EXPIRY & IDEMPOTENCY
  // ===========================================================================

  describe('expireApprovedCompOffs — Branch-local timezone evaluation', () => {
    it('expires Asia/Kolkata lot while skipping America/New_York lot when NY is still on expiryDate', async () => {
      jest.useFakeTimers();
      try {
        // 2027-01-01T02:00:00Z -> Asia/Kolkata = 2027-01-01 07:30 (past 2026-12-31),
        // America/New_York = 2026-12-31 21:00 (still on expiryDate 2026-12-31)
        jest.setSystemTime(new Date('2027-01-01T02:00:00.000Z'));

        const kolkataEmpId = new Types.ObjectId();
        const nyEmpId = new Types.ObjectId();
        const kolkataBranchId = new Types.ObjectId();
        const nyBranchId = new Types.ObjectId();
        const kolkataCoId = new Types.ObjectId();
        const nyCoId = new Types.ObjectId();

        const kolkataCo: CompOffRecordLean = {
          _id: kolkataCoId,
          employeeId: kolkataEmpId,
          attendanceId: new Types.ObjectId(),
          attendanceDate: '2026-10-02',
          workedMinutes: 480,
          earnedDays: 1,
          remainingDays: 1,
          redeemedDays: 0,
          status: CompOffStatus.APPROVED,
          expiryDate: '2026-12-31',
          redemptions: [],
          deletedAt: null,
        } as unknown as CompOffRecordLean;

        const nyCo: CompOffRecordLean = {
          _id: nyCoId,
          employeeId: nyEmpId,
          attendanceId: new Types.ObjectId(),
          attendanceDate: '2026-10-02',
          workedMinutes: 480,
          earnedDays: 1,
          remainingDays: 1,
          redeemedDays: 0,
          status: CompOffStatus.APPROVED,
          expiryDate: '2026-12-31',
          redemptions: [],
          deletedAt: null,
        } as unknown as CompOffRecordLean;

        compOffRepo.findExpiredApprovedCompOffs.mockResolvedValueOnce([
          kolkataCo,
          nyCo,
        ]);
        (
          employeeRepo.findBranchIdsByEmployeeIds as jest.Mock
        ).mockResolvedValueOnce(
          new Map<string, Types.ObjectId | null>([
            [kolkataEmpId.toString(), kolkataBranchId],
            [nyEmpId.toString(), nyBranchId],
          ]),
        );
        (branchRepo.findByIds as jest.Mock).mockResolvedValueOnce([
          { _id: kolkataBranchId, timezone: 'Asia/Kolkata' },
          { _id: nyBranchId, timezone: 'America/New_York' },
        ]);
        compOffRepo.findById.mockResolvedValueOnce(kolkataCo);
        compOffRepo.updateStatus.mockResolvedValueOnce({
          ...kolkataCo,
          status: CompOffStatus.EXPIRED,
        });
        leaveTypeRepo.findByCode.mockResolvedValueOnce({
          _id: compOffLeaveTypeId,
          code: 'COMP_OFF',
        } as LeaveTypeLean);
        leaveBalanceRepo.manualAdjust.mockResolvedValueOnce({
          _id: new Types.ObjectId(),
          availableBalance: 0,
        } as LeaveBalanceLean);
        leaveTransactionRepo.create.mockResolvedValueOnce(
          {} as LeaveTransactionLean,
        );

        const summary = await service.expireApprovedCompOffs();

        // Candidate cutoff upper-bound uses Pacific/Kiritimati (2027-01-01 16:00 -> '2027-01-01')
        expect(compOffRepo.findExpiredApprovedCompOffs).toHaveBeenCalledWith(
          '2027-01-01',
          500,
        );
        expect(summary.expiredCount).toBe(1);
        expect(summary.skippedCount).toBe(1);
        expect(summary.errorCount).toBe(0);
        expect(compOffRepo.updateStatus).toHaveBeenCalledTimes(1);
        expect(compOffRepo.updateStatus).toHaveBeenCalledWith(
          kolkataCoId,
          CompOffStatus.APPROVED,
          CompOffStatus.EXPIRED,
          expect.anything(),
          mockSession,
        );
      } finally {
        jest.useRealTimers();
      }
    });

    it('falls back to DEFAULT_TIMEZONE (Asia/Kolkata) when branch is missing/deleted and stays idempotent on repeat', async () => {
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2027-01-01T02:00:00.000Z'));

        const empId = new Types.ObjectId();
        const coId = new Types.ObjectId();
        const missingBranchCo: CompOffRecordLean = {
          _id: coId,
          employeeId: empId,
          attendanceId: new Types.ObjectId(),
          attendanceDate: '2026-10-02',
          workedMinutes: 480,
          earnedDays: 1,
          remainingDays: 1,
          redeemedDays: 0,
          status: CompOffStatus.APPROVED,
          expiryDate: '2026-12-31',
          redemptions: [],
          deletedAt: null,
        } as unknown as CompOffRecordLean;

        compOffRepo.findExpiredApprovedCompOffs
          .mockResolvedValueOnce([missingBranchCo])
          .mockResolvedValueOnce([]);
        (
          employeeRepo.findBranchIdsByEmployeeIds as jest.Mock
        ).mockResolvedValueOnce(
          new Map<string, Types.ObjectId | null>([[empId.toString(), null]]),
        );
        compOffRepo.findById.mockResolvedValueOnce(missingBranchCo);
        compOffRepo.updateStatus.mockResolvedValueOnce({
          ...missingBranchCo,
          status: CompOffStatus.EXPIRED,
        });
        leaveTypeRepo.findByCode.mockResolvedValueOnce({
          _id: compOffLeaveTypeId,
          code: 'COMP_OFF',
        } as LeaveTypeLean);
        leaveBalanceRepo.manualAdjust.mockResolvedValueOnce({
          _id: new Types.ObjectId(),
          availableBalance: 0,
        } as LeaveBalanceLean);
        leaveTransactionRepo.create.mockResolvedValueOnce(
          {} as LeaveTransactionLean,
        );

        const first = await service.expireApprovedCompOffs();
        const second = await service.expireApprovedCompOffs();

        expect(first).toEqual(
          expect.objectContaining({
            evaluatedCount: 1,
            expiredCount: 1,
            skippedCount: 0,
            errorCount: 0,
          }),
        );
        expect(second).toEqual(
          expect.objectContaining({
            evaluatedCount: 0,
            expiredCount: 0,
            skippedCount: 0,
            errorCount: 0,
          }),
        );
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('Separated / Pending employee policy enforcement (Batch 1)', () => {
    it('excludes RESIGNED, TERMINATED, and PENDING_APPROVAL direct reports from listCompOff scope=team and blocks targeted review by reporting manager', async () => {
      const resignedId = new Types.ObjectId();
      const pendingId = new Types.ObjectId();
      authorizationService.hasPermission.mockImplementation((_id, perm) =>
        Promise.resolve(perm === PermissionKeys.COMP_OFF_VIEW_TEAM),
      );
      employeeRepo.findByUserId.mockResolvedValueOnce(mockManager);
      employeeRepo.findByReportingManager.mockResolvedValueOnce([
        mockEmployee,
        {
          ...mockEmployee,
          _id: resignedId,
          employmentStatus: EmploymentStatus.RESIGNED,
        },
        {
          ...mockEmployee,
          _id: pendingId,
          employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        },
      ]);
      compOffRepo.findList.mockResolvedValueOnce({
        data: [mockCompOffRecord],
        meta: {
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      await service.listCompOff(managerUserId, {
        scope: 'team',
        status: CompOffStatus.PENDING,
        page: 1,
        limit: 10,
      });

      expect(compOffRepo.findList).toHaveBeenCalledWith(
        expect.objectContaining({
          status: CompOffStatus.PENDING,
          employeeId: { $in: [employeeId] },
        }),
        1,
        10,
        { createdAt: -1 },
      );

      // Manager cannot review separated direct report's comp-off claim directly
      compOffRepo.findById.mockResolvedValueOnce({
        ...mockCompOffRecord,
        employeeId: resignedId,
      });
      employeeRepo.findByUserId.mockResolvedValueOnce(mockManager);
      employeeRepo.findById.mockResolvedValueOnce({
        ...mockEmployee,
        _id: resignedId,
        employmentStatus: EmploymentStatus.RESIGNED,
      });
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.reviewCompOff(managerUserId, compOffId, {
          status: 'APPROVED',
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });
  });
});
