/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument */
import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { ShiftController } from './shift.controller';
import { ShiftService } from './services/shift.service';
import { AttendanceController } from './attendance.controller';
import { PermissionsGuard } from '../authorization/guards/permissions.guard';
import { AuthorizationService } from '../authorization/authorization.service';
import { AppError } from '../../common/errors/app-error';
import {
  REQUIRE_ANY_PERMISSION_KEY,
  REQUIRE_PERMISSIONS_KEY,
} from '../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';

describe('ShiftController', () => {
  let controller: ShiftController;
  let shiftService: jest.Mocked<ShiftService>;

  const userId = new Types.ObjectId();
  const mockRequest = {
    user: { userId },
    ip: '127.0.0.1',
    headers: { 'user-agent': 'Jest' },
  } as unknown as AuthenticatedRequest;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ShiftController],
      providers: [
        {
          provide: ShiftService,
          useValue: {
            create: jest.fn(),
            list: jest.fn(),
            getById: jest.fn(),
            update: jest.fn(),
            delete: jest.fn(),
            assignShift: jest.fn(),
          },
        },
      ],
    }).compile();

    controller = module.get<ShiftController>(ShiftController);
    shiftService = module.get(ShiftService);
  });

  describe('createShift', () => {
    it('should call shiftService.create and wrap response', async () => {
      const mockResult = { id: '1', name: 'General' } as any;
      shiftService.create.mockResolvedValue(mockResult);

      const result = await controller.createShift(
        {
          name: 'General',
          code: 'GEN',
          startTime: '09:00',
          endTime: '18:00',
        },
        mockRequest,
      );

      expect(shiftService.create).toHaveBeenCalled();
      expect(result).toEqual({ success: true, data: mockResult });
    });
  });

  describe('listShifts', () => {
    it('should call shiftService.list and wrap response', async () => {
      const mockShifts = [{ id: '1', name: 'General', code: 'GEN' } as any];
      shiftService.list.mockResolvedValue(mockShifts);

      const result = await controller.listShifts({}, mockRequest);

      expect(shiftService.list).toHaveBeenCalledWith(undefined, userId);
      expect(result).toEqual({ success: true, data: mockShifts });
    });
  });

  describe('getShiftById', () => {
    it('should call shiftService.getById and wrap response', async () => {
      const mockShift = { id: '1', name: 'General' } as any;
      shiftService.getById.mockResolvedValue(mockShift);

      const id = new Types.ObjectId();
      const result = await controller.getShiftById(id, mockRequest);

      expect(shiftService.getById).toHaveBeenCalledWith(id, userId);
      expect(result).toEqual({ success: true, data: mockShift });
    });
  });

  describe('updateShift', () => {
    it('should call shiftService.update and wrap response', async () => {
      const mockShift = { id: '1', name: 'General Updated' } as any;
      shiftService.update.mockResolvedValue(mockShift);

      const id = new Types.ObjectId();
      const result = await controller.updateShift(
        id,
        { name: 'General Updated' },
        mockRequest,
      );

      expect(shiftService.update).toHaveBeenCalled();
      expect(result).toEqual({ success: true, data: mockShift });
    });
  });

  describe('deleteShift', () => {
    it('should call shiftService.delete and return success message', async () => {
      shiftService.delete.mockResolvedValue(undefined);

      const id = new Types.ObjectId();
      const result = await controller.deleteShift(id, mockRequest);

      expect(shiftService.delete).toHaveBeenCalled();
      expect(result).toEqual({
        success: true,
        message: 'Shift successfully deleted',
      });
    });
  });

  describe('assignShift', () => {
    it('should assign shift to employee and return assignment message', async () => {
      shiftService.assignShift.mockResolvedValue(undefined);

      const result = await controller.assignShift(
        { employeeId: 'emp123', shiftId: 'shift123' },
        mockRequest,
      );

      expect(shiftService.assignShift).toHaveBeenCalled();
      expect(result).toEqual({
        success: true,
        message: 'Shift successfully assigned to employee',
      });
    });

    it('should unassign shift from employee when shiftId is null', async () => {
      shiftService.assignShift.mockResolvedValue(undefined);

      const result = await controller.assignShift(
        { employeeId: 'emp123', shiftId: null },
        mockRequest,
      );

      expect(shiftService.assignShift).toHaveBeenCalled();
      expect(result).toEqual({
        success: true,
        message: 'Shift successfully unassigned from employee',
      });
    });
  });

  describe('RBAC permissions metadata', () => {
    it('requires ATTENDANCE_EDIT for shift mutations and ATTENDANCE_VIEW for reads (never ESS ATTENDANCE_CREATE)', () => {
      const reflector = new Reflector();
      expect(
        reflector.get<string[]>(
          REQUIRE_PERMISSIONS_KEY,
          ShiftController.prototype.createShift,
        ),
      ).toEqual([PermissionKeys.ATTENDANCE_EDIT]);
      expect(
        reflector.get<string[]>(
          REQUIRE_PERMISSIONS_KEY,
          ShiftController.prototype.updateShift,
        ),
      ).toEqual([PermissionKeys.ATTENDANCE_EDIT]);
      expect(
        reflector.get<string[]>(
          REQUIRE_PERMISSIONS_KEY,
          ShiftController.prototype.deleteShift,
        ),
      ).toEqual([PermissionKeys.ATTENDANCE_EDIT]);
      expect(
        reflector.get<string[]>(
          REQUIRE_PERMISSIONS_KEY,
          ShiftController.prototype.assignShift,
        ),
      ).toEqual([PermissionKeys.ATTENDANCE_EDIT]);
      expect(
        reflector.get<string[]>(
          REQUIRE_ANY_PERMISSION_KEY,
          ShiftController.prototype.listShifts,
        ),
      ).toEqual([
        PermissionKeys.ATTENDANCE_VIEW,
        PermissionKeys.ATTENDANCE_EDIT,
      ]);
      expect(
        reflector.get<string[]>(
          REQUIRE_ANY_PERMISSION_KEY,
          ShiftController.prototype.getShiftById,
        ),
      ).toEqual([
        PermissionKeys.ATTENDANCE_VIEW,
        PermissionKeys.ATTENDANCE_EDIT,
      ]);
    });

    it('blocks standard Employee (ATTENDANCE_CREATE only) via PermissionsGuard on all shift, roster, and manual attendance routes while allowing granular HR permissions', async () => {
      const reflector = new Reflector();
      const employeeRoleId = new Types.ObjectId();
      const hrViewerRoleId = new Types.ObjectId();
      const hrEditOnlyRoleId = new Types.ObjectId();
      const hrEditorRoleId = new Types.ObjectId();

      const permMap = new Map<string, string[]>([
        [employeeRoleId.toString(), [PermissionKeys.ATTENDANCE_CREATE]],
        [hrViewerRoleId.toString(), [PermissionKeys.ATTENDANCE_VIEW]],
        [hrEditOnlyRoleId.toString(), [PermissionKeys.ATTENDANCE_EDIT]],
        [
          hrEditorRoleId.toString(),
          [PermissionKeys.ATTENDANCE_VIEW, PermissionKeys.ATTENDANCE_EDIT],
        ],
      ]);

      const mockAuthService = {
        hasPermissions: jest.fn(
          (roleIds: Types.ObjectId[], required: string[]) => {
            const held = new Set(
              roleIds.flatMap((id) => permMap.get(id.toString()) ?? []),
            );
            return Promise.resolve(required.every((p) => held.has(p)));
          },
        ),
        hasAnyPermission: jest.fn(
          (roleIds: Types.ObjectId[], anyOf: string[]) => {
            const held = new Set(
              roleIds.flatMap((id) => permMap.get(id.toString()) ?? []),
            );
            return Promise.resolve(anyOf.some((p) => held.has(p)));
          },
        ),
      } as unknown as AuthorizationService;

      const guard = new PermissionsGuard(reflector, mockAuthService);
      const makeCtx = (
        targetClass: unknown,
        handler: unknown,
        roleIds: Types.ObjectId[],
      ) =>
        ({
          getHandler: () => handler,
          getClass: () => targetClass,
          switchToHttp: () => ({
            getRequest: () => ({ user: { userId, roleIds } }),
          }),
        }) as unknown as import('@nestjs/common').ExecutionContext;

      const adminHandlers: Array<{ cls: unknown; fn: unknown; name: string }> =
        [
          {
            cls: ShiftController,
            fn: ShiftController.prototype.listShifts,
            name: 'listShifts',
          },
          {
            cls: ShiftController,
            fn: ShiftController.prototype.getShiftById,
            name: 'getShiftById',
          },
          {
            cls: ShiftController,
            fn: ShiftController.prototype.createShift,
            name: 'createShift',
          },
          {
            cls: ShiftController,
            fn: ShiftController.prototype.updateShift,
            name: 'updateShift',
          },
          {
            cls: ShiftController,
            fn: ShiftController.prototype.deleteShift,
            name: 'deleteShift',
          },
          {
            cls: ShiftController,
            fn: ShiftController.prototype.assignShift,
            name: 'assignShift',
          },
          {
            cls: AttendanceController,
            fn: AttendanceController.prototype.recordManualAttendance,
            name: 'recordManualAttendance',
          },
          {
            cls: AttendanceController,
            fn: AttendanceController.prototype.listReports,
            name: 'listReports',
          },
        ];

      // 1. Standard Employee (ATTENDANCE_CREATE only) gets 403 Forbidden on ALL HR/shift/manual endpoints
      for (const h of adminHandlers) {
        await expect(
          guard.canActivate(makeCtx(h.cls, h.fn, [employeeRoleId])),
        ).rejects.toThrow(AppError);
      }

      // 2. Standard Employee still passes ESS attendance endpoints
      for (const fn of [
        AttendanceController.prototype.checkIn,
        AttendanceController.prototype.checkOut,
        AttendanceController.prototype.startBreak,
        AttendanceController.prototype.endBreak,
        AttendanceController.prototype.getTodayStatus,
        AttendanceController.prototype.getCalendar,
        AttendanceController.prototype.getSummary,
        AttendanceController.prototype.createRegularization,
        AttendanceController.prototype.listRegularizations,
      ]) {
        await expect(
          guard.canActivate(
            makeCtx(AttendanceController, fn, [employeeRoleId]),
          ),
        ).resolves.toBe(true);
      }

      // 3. HR Viewer (ATTENDANCE_VIEW only) can view shifts & reports, but gets 403 on shift mutations/assign/manual
      await expect(
        guard.canActivate(
          makeCtx(ShiftController, ShiftController.prototype.listShifts, [
            hrViewerRoleId,
          ]),
        ),
      ).resolves.toBe(true);
      await expect(
        guard.canActivate(
          makeCtx(
            AttendanceController,
            AttendanceController.prototype.listReports,
            [hrViewerRoleId],
          ),
        ),
      ).resolves.toBe(true);
      for (const h of [
        ShiftController.prototype.createShift,
        ShiftController.prototype.updateShift,
        ShiftController.prototype.deleteShift,
        ShiftController.prototype.assignShift,
      ]) {
        await expect(
          guard.canActivate(makeCtx(ShiftController, h, [hrViewerRoleId])),
        ).rejects.toThrow(AppError);
      }
      await expect(
        guard.canActivate(
          makeCtx(
            AttendanceController,
            AttendanceController.prototype.recordManualAttendance,
            [hrViewerRoleId],
          ),
        ),
      ).rejects.toThrow(AppError);

      // 4. HR Editor (ATTENDANCE_VIEW + ATTENDANCE_EDIT) passes shift mutations, assign, and manual attendance
      for (const h of adminHandlers) {
        await expect(
          guard.canActivate(makeCtx(h.cls, h.fn, [hrEditorRoleId])),
        ).resolves.toBe(true);
      }

      // 5. Role with ATTENDANCE_EDIT (without ATTENDANCE_VIEW) can read shifts, mutate shifts, assign shifts, and record manual attendance
      for (const h of [
        { cls: ShiftController, fn: ShiftController.prototype.listShifts },
        { cls: ShiftController, fn: ShiftController.prototype.getShiftById },
        { cls: ShiftController, fn: ShiftController.prototype.createShift },
        { cls: ShiftController, fn: ShiftController.prototype.updateShift },
        { cls: ShiftController, fn: ShiftController.prototype.deleteShift },
        { cls: ShiftController, fn: ShiftController.prototype.assignShift },
        {
          cls: AttendanceController,
          fn: AttendanceController.prototype.recordManualAttendance,
        },
      ]) {
        await expect(
          guard.canActivate(makeCtx(h.cls, h.fn, [hrEditOnlyRoleId])),
        ).resolves.toBe(true);
      }
      await expect(
        guard.canActivate(
          makeCtx(
            AttendanceController,
            AttendanceController.prototype.listReports,
            [hrEditOnlyRoleId],
          ),
        ),
      ).rejects.toThrow(AppError);
    });
  });
});
