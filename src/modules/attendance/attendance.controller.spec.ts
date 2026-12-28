/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { AttendanceController } from './attendance.controller';
import { AttendanceService } from './services/attendance.service';
import {
  REQUIRE_ANY_PERMISSION_KEY,
  REQUIRE_PERMISSIONS_KEY,
} from '../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import {
  AttendanceSource,
  AttendanceStatus,
  BreakType,
  RegularizationStatus,
  WorkMode,
} from './constants/attendance.constant';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import { CheckInDto } from './dto/check-in.dto';

describe('AttendanceController', () => {
  let controller: AttendanceController;
  let attendanceService: jest.Mocked<AttendanceService>;

  const userId = new Types.ObjectId();
  const mockRequest = {
    user: { userId, sessionId: new Types.ObjectId() },
    ip: '127.0.0.1',
    headers: { 'user-agent': 'JestRunner/1.0' },
  } as unknown as AuthenticatedRequest;

  const mockAttendanceResponse = {
    id: new Types.ObjectId().toString(),
    employeeId: new Types.ObjectId().toString(),
    attendanceDate: '2026-10-15',
    date: new Date('2026-10-15T00:00:00.000Z'),
    shiftId: new Types.ObjectId().toString(),
    shiftSnapshot: {
      name: 'General Shift',
      code: 'GEN',
      startTime: '09:00',
      endTime: '18:00',
      isOvernight: false,
      gracePeriodMinutes: 15,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
    },
    checkInTime: new Date(),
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
    regularizationId: null,
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AttendanceController],
      providers: [
        {
          provide: AttendanceService,
          useValue: {
            checkIn: jest.fn().mockResolvedValue(mockAttendanceResponse),
            recordManualAttendance: jest
              .fn()
              .mockResolvedValue(mockAttendanceResponse),
            checkOut: jest.fn().mockResolvedValue(mockAttendanceResponse),
            startBreak: jest.fn().mockResolvedValue(mockAttendanceResponse),
            endBreak: jest.fn().mockResolvedValue(mockAttendanceResponse),
            getTodayStatus: jest.fn().mockResolvedValue({
              isCheckedIn: true,
              isOnBreak: false,
              attendance: mockAttendanceResponse,
            }),
            getCalendar: jest.fn().mockResolvedValue([mockAttendanceResponse]),
            getMonthlySummary: jest.fn().mockResolvedValue({
              totalRecords: 1,
              presentDays: 1,
              halfDays: 0,
              absentDays: 0,
              incompleteDays: 0,
              lateDays: 0,
              earlyDepartures: 0,
              totalWorkingMinutes: 480,
              totalOvertimeMinutes: 0,
              totalBreakMinutes: 0,
            }),
            createRegularization: jest.fn(),
            listRegularizations: jest.fn(),
            approveRegularization: jest.fn(),
            rejectRegularization: jest.fn(),
            listReports: jest.fn(),
            recoverMissedFinalization: jest.fn(),
            resolveAttendanceRecord: jest.fn(),
          },
        },
      ],
    }).compile();

    controller = module.get<AttendanceController>(AttendanceController);
    attendanceService = module.get(AttendanceService);
  });

  describe('checkIn', () => {
    it('should call attendanceService.checkIn and wrap response', async () => {
      const result = await controller.checkIn(
        { workMode: WorkMode.OFFICE },
        mockRequest,
      );

      expect(attendanceService.checkIn).toHaveBeenCalledWith(
        userId,
        { workMode: WorkMode.OFFICE },
        { ipAddress: '127.0.0.1', userAgent: 'JestRunner/1.0' },
      );
      expect(result).toEqual({ success: true, data: mockAttendanceResponse });
    });

    it('TC-11: should derive employee identity strictly from request.user.userId and ignore any employeeId in request body', async () => {
      const victimEmployeeId = new Types.ObjectId().toString();
      const maliciousBody = {
        workMode: WorkMode.OFFICE,
        employeeId: victimEmployeeId,
      } as unknown as CheckInDto;

      await controller.checkIn(maliciousBody, mockRequest);

      // The controller derives identity from session (request.user.userId) as first param
      expect(attendanceService.checkIn).toHaveBeenCalledWith(
        userId,
        maliciousBody,
        { ipAddress: '127.0.0.1', userAgent: 'JestRunner/1.0' },
      );
      expect(attendanceService.checkIn).not.toHaveBeenCalledWith(
        victimEmployeeId,
        expect.anything(),
        expect.anything(),
      );
    });
  });

  describe('recordManualAttendance', () => {
    it('should call attendanceService.recordManualAttendance and wrap response', async () => {
      const dto = {
        employeeId: new Types.ObjectId().toString(),
        attendanceDate: '2026-10-23',
        checkInTime: '2026-10-23T09:00:00.000Z',
      };
      const result = await controller.recordManualAttendance(dto, mockRequest);

      expect(attendanceService.recordManualAttendance).toHaveBeenCalledWith(
        userId,
        dto,
        { ipAddress: '127.0.0.1', userAgent: 'JestRunner/1.0' },
      );
      expect(result).toEqual({ success: true, data: mockAttendanceResponse });
    });
  });

  describe('checkOut', () => {
    it('should call attendanceService.checkOut and wrap response', async () => {
      const result = await controller.checkOut({}, mockRequest);

      expect(attendanceService.checkOut).toHaveBeenCalled();
      expect(result).toEqual({ success: true, data: mockAttendanceResponse });
    });
  });

  describe('startBreak and endBreak', () => {
    it('should call startBreak with correct arguments', async () => {
      const result = await controller.startBreak(
        { type: BreakType.LUNCH },
        mockRequest,
      );

      expect(attendanceService.startBreak).toHaveBeenCalled();
      expect(result.success).toBe(true);
    });

    it('should call endBreak with correct arguments', async () => {
      const result = await controller.endBreak({}, mockRequest);

      expect(attendanceService.endBreak).toHaveBeenCalled();
      expect(result.success).toBe(true);
    });
  });

  describe('getTodayStatus', () => {
    it('should call getTodayStatus and wrap response', async () => {
      const result = await controller.getTodayStatus(mockRequest);

      expect(attendanceService.getTodayStatus).toHaveBeenCalledWith(userId);
      expect(result.success).toBe(true);
      expect(result.data.isCheckedIn).toBe(true);
    });
  });

  describe('regularization REST endpoints (Option 1 and Option 2)', () => {
    const regId = new Types.ObjectId();
    const mockRegResponse = {
      id: regId.toString(),
      employeeId: new Types.ObjectId().toString(),
      attendanceDate: '2026-10-15',
      status: RegularizationStatus.APPROVED,
    };

    it('should approve regularization via PATCH action (Option 1)', async () => {
      (attendanceService.approveRegularization as jest.Mock).mockResolvedValue(
        mockRegResponse,
      );

      const result = await controller.approveRegularization(
        regId,
        { notes: 'Approved per email confirmation.' },
        mockRequest,
      );

      expect(attendanceService.approveRegularization).toHaveBeenCalledWith(
        regId,
        userId,
        { notes: 'Approved per email confirmation.' },
        { ipAddress: '127.0.0.1', userAgent: 'JestRunner/1.0' },
      );
      expect(result).toEqual({ success: true, data: mockRegResponse });
    });

    it('should reject regularization via PATCH action (Option 1)', async () => {
      (attendanceService.rejectRegularization as jest.Mock).mockResolvedValue({
        ...mockRegResponse,
        status: RegularizationStatus.REJECTED,
      });

      const result = await controller.rejectRegularization(
        regId,
        { reason: 'No evidence provided.' },
        mockRequest,
      );

      expect(attendanceService.rejectRegularization).toHaveBeenCalledWith(
        regId,
        userId,
        { reason: 'No evidence provided.' },
        { ipAddress: '127.0.0.1', userAgent: 'JestRunner/1.0' },
      );
      expect(result.data.status).toBe(RegularizationStatus.REJECTED);
    });

    it('should update regularization status via pure REST PATCH /status (Option 2) for APPROVED', async () => {
      (attendanceService.approveRegularization as jest.Mock).mockResolvedValue(
        mockRegResponse,
      );

      const result = await controller.updateRegularizationStatus(
        regId,
        {
          status: RegularizationStatus.APPROVED,
          comments: 'Approved, generating attendance record.',
        },
        mockRequest,
      );

      expect(attendanceService.approveRegularization).toHaveBeenCalledWith(
        regId,
        userId,
        expect.objectContaining({
          reviewRemarks: 'Approved, generating attendance record.',
          comments: 'Approved, generating attendance record.',
        }),
        { ipAddress: '127.0.0.1', userAgent: 'JestRunner/1.0' },
      );
      expect(result.success).toBe(true);
    });

    it('should update regularization status via pure REST PATCH /status (Option 2) for REJECTED', async () => {
      (attendanceService.rejectRegularization as jest.Mock).mockResolvedValue({
        ...mockRegResponse,
        status: RegularizationStatus.REJECTED,
      });

      const result = await controller.updateRegularizationStatus(
        regId,
        {
          status: RegularizationStatus.REJECTED,
          reason: 'No evidence provided.',
        },
        mockRequest,
      );

      expect(attendanceService.rejectRegularization).toHaveBeenCalledWith(
        regId,
        userId,
        expect.objectContaining({
          reason: 'No evidence provided.',
        }),
        { ipAddress: '127.0.0.1', userAgent: 'JestRunner/1.0' },
      );
      expect(result.success).toBe(true);
    });

    it('should reject pure REST PATCH /status if status is invalid', async () => {
      await expect(
        controller.updateRegularizationStatus(
          regId,
          {
            status: RegularizationStatus.PENDING,
          },
          mockRequest,
        ),
      ).rejects.toThrow('Invalid target status');
    });
  });

  describe('ESS vs HR permission metadata', () => {
    it('allows attendance.create OR attendance.view for own status, calendar, summary, and regularizations while keeping reports restricted to attendance.view', () => {
      for (const method of [
        AttendanceController.prototype.getTodayStatus,
        AttendanceController.prototype.getCalendar,
        AttendanceController.prototype.getSummary,
      ]) {
        const anyPerms = Reflect.getMetadata(
          REQUIRE_ANY_PERMISSION_KEY,
          method,
        ) as string[];
        expect(anyPerms).toEqual([
          PermissionKeys.ATTENDANCE_VIEW,
          PermissionKeys.ATTENDANCE_CREATE,
        ]);
      }

      const listRegPerms = Reflect.getMetadata(
        REQUIRE_ANY_PERMISSION_KEY,
        AttendanceController.prototype.listRegularizations,
      ) as string[];
      expect(listRegPerms).toEqual([
        PermissionKeys.ATTENDANCE_VIEW,
        PermissionKeys.ATTENDANCE_APPROVE,
        PermissionKeys.ATTENDANCE_CREATE,
      ]);

      const reportPerms = Reflect.getMetadata(
        REQUIRE_PERMISSIONS_KEY,
        AttendanceController.prototype.listReports,
      ) as string[];
      expect(reportPerms).toEqual([PermissionKeys.ATTENDANCE_VIEW]);

      for (const method of [
        AttendanceController.prototype.approveRegularization,
        AttendanceController.prototype.rejectRegularization,
        AttendanceController.prototype.updateRegularizationStatus,
      ]) {
        const anyPerms = Reflect.getMetadata(
          REQUIRE_ANY_PERMISSION_KEY,
          method,
        ) as string[];
        expect(anyPerms).toEqual([
          PermissionKeys.ATTENDANCE_APPROVE,
          PermissionKeys.ATTENDANCE_CREATE,
        ]);
        expect(
          Reflect.getMetadata(REQUIRE_PERMISSIONS_KEY, method),
        ).toBeUndefined();
      }

      const manualPerms = Reflect.getMetadata(
        REQUIRE_PERMISSIONS_KEY,
        AttendanceController.prototype.recordManualAttendance,
      ) as string[];
      expect(manualPerms).toEqual([PermissionKeys.ATTENDANCE_EDIT]);
    });

    it('listReports delegates authenticated userId and query to attendanceService', async () => {
      (attendanceService.listReports as jest.Mock).mockResolvedValue({
        data: [],
        meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
      });

      await controller.listReports({ page: 1, limit: 20 }, mockRequest);

      expect(attendanceService.listReports).toHaveBeenCalledWith(
        userId,
        expect.objectContaining({ page: 1, limit: 20 }),
      );
    });

    it('listRegularizations forwards scope=team query cleanly', async () => {
      (attendanceService.listRegularizations as jest.Mock).mockResolvedValue({
        data: [],
        meta: { total: 0, page: 1, limit: 10, totalPages: 0 },
      });

      await controller.listRegularizations(
        {
          scope: 'team',
          status: RegularizationStatus.PENDING,
          page: 1,
          limit: 10,
        },
        mockRequest,
      );

      expect(attendanceService.listRegularizations).toHaveBeenCalledWith(
        userId,
        expect.objectContaining({
          scope: 'team',
          status: RegularizationStatus.PENDING,
          page: 1,
          limit: 10,
        }),
      );
    });
  });

  describe('client IP normalization', () => {
    it('normalizes IPv4-mapped IPv6 and bracketed IPv6 request IPs before calling attendanceService', async () => {
      (attendanceService.checkIn as jest.Mock).mockResolvedValue({
        id: 'att-normalized',
      });

      await controller.checkIn({}, {
        user: { userId },
        ip: '::ffff:192.168.1.50',
        headers: { 'user-agent': 'JestRunner/1.0' },
      } as unknown as AuthenticatedRequest);

      expect(attendanceService.checkIn).toHaveBeenCalledWith(
        userId,
        {},
        { ipAddress: '192.168.1.50', userAgent: 'JestRunner/1.0' },
      );

      await controller.checkOut({}, {
        user: { userId },
        socket: { remoteAddress: '[::1]:43210' },
        headers: { 'user-agent': 'JestRunner/1.0' },
      } as unknown as AuthenticatedRequest);

      expect(attendanceService.checkOut).toHaveBeenCalledWith(
        userId,
        {},
        { ipAddress: '::1', userAgent: 'JestRunner/1.0' },
      );
    });
  });

  describe('recoverMissedFinalization (Batch 4 P2)', () => {
    it('enforces ATTENDANCE_EDIT permission and delegates dto + metadata', async () => {
      const handler =
        AttendanceController.prototype.recoverMissedFinalization.bind(
          controller,
        ) as (...args: unknown[]) => unknown;
      const descriptor = Object.getOwnPropertyDescriptor(
        AttendanceController.prototype,
        'recoverMissedFinalization',
      );
      const perms = Reflect.getMetadata(
        REQUIRE_PERMISSIONS_KEY,
        descriptor!.value as object,
      ) as string[];
      expect(perms).toContain(PermissionKeys.ATTENDANCE_EDIT);

      const mockMetrics = { absentCreatedCount: 3, totalEmployeesEvaluated: 5 };
      (
        attendanceService.recoverMissedFinalization as jest.Mock
      ).mockResolvedValue(mockMetrics);

      const dto = {
        startDate: '2026-12-20',
        endDate: '2026-12-23',
        branchId: new Types.ObjectId().toString(),
        reason: 'Recover missed cron window after VM maintenance',
      };
      const result = await controller.recoverMissedFinalization(
        dto,
        mockRequest,
      );

      expect(handler).toBeDefined();
      expect(attendanceService.recoverMissedFinalization).toHaveBeenCalledWith(
        userId,
        dto,
        { ipAddress: '127.0.0.1', userAgent: 'JestRunner/1.0' },
      );
      expect(result).toEqual({ success: true, data: mockMetrics });
    });
  });

  describe('resolveAttendanceRecord (PATCH /:id/resolve)', () => {
    it('enforces ATTENDANCE_EDIT permission and delegates resolution payload + client metadata', async () => {
      const descriptor = Object.getOwnPropertyDescriptor(
        AttendanceController.prototype,
        'resolveAttendanceRecord',
      );
      const perms = Reflect.getMetadata(
        REQUIRE_PERMISSIONS_KEY,
        descriptor!.value as object,
      ) as string[];
      expect(perms).toContain(PermissionKeys.ATTENDANCE_EDIT);

      const attId = new Types.ObjectId();
      const resolvedResponse = {
        ...mockAttendanceResponse,
        id: attId.toString(),
        status: AttendanceStatus.PRESENT,
      };
      (
        attendanceService.resolveAttendanceRecord as jest.Mock
      ).mockResolvedValue(resolvedResponse);

      const dto = {
        checkInTime: '2026-12-10T09:30:00+05:30',
        checkOutTime: '2026-12-10T18:30:00+05:30',
        workMode: WorkMode.OFFICE,
        reason:
          'Resolved older INCOMPLETE session after biometric verification',
      };

      const result = await controller.resolveAttendanceRecord(
        attId,
        dto,
        mockRequest,
      );

      expect(attendanceService.resolveAttendanceRecord).toHaveBeenCalledWith(
        attId,
        userId,
        dto,
        { ipAddress: '127.0.0.1', userAgent: 'JestRunner/1.0' },
      );
      expect(result).toEqual({ success: true, data: resolvedResponse });
    });
  });

  describe('resolveAttendanceRecord (PATCH /:id/resolve)', () => {
    it('enforces ATTENDANCE_EDIT permission and delegates resolution payload + client metadata', async () => {
      const descriptor = Object.getOwnPropertyDescriptor(
        AttendanceController.prototype,
        'resolveAttendanceRecord',
      );
      const perms = Reflect.getMetadata(
        REQUIRE_PERMISSIONS_KEY,
        descriptor!.value as object,
      ) as string[];
      expect(perms).toContain(PermissionKeys.ATTENDANCE_EDIT);

      const attId = new Types.ObjectId();
      const resolvedResponse = {
        ...mockAttendanceResponse,
        id: attId.toString(),
        status: AttendanceStatus.PRESENT,
      };
      (
        attendanceService.resolveAttendanceRecord as jest.Mock
      ).mockResolvedValue(resolvedResponse);

      const dto = {
        checkInTime: '2026-12-10T09:30:00+05:30',
        checkOutTime: '2026-12-10T18:30:00+05:30',
        workMode: WorkMode.OFFICE,
        reason:
          'Resolved older INCOMPLETE session after biometric verification',
      };

      const result = await controller.resolveAttendanceRecord(
        attId,
        dto,
        mockRequest,
      );

      expect(attendanceService.resolveAttendanceRecord).toHaveBeenCalledWith(
        attId,
        userId,
        dto,
        { ipAddress: '127.0.0.1', userAgent: 'JestRunner/1.0' },
      );
      expect(result).toEqual({ success: true, data: resolvedResponse });
    });
  });
});
