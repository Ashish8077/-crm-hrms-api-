/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { ManagerDashboardController } from './manager-dashboard.controller';
import { ManagerDashboardService } from '../services/manager-dashboard.service';
import { ManagerTeamAttendanceCategory } from '../dto/manager-team-attendance-query.dto';
import { REQUIRE_ANY_PERMISSION_KEY } from '../../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import type { AuthenticatedRequest } from '../../auth/types/auth-request.type';

describe('ManagerDashboardController', () => {
  let controller: ManagerDashboardController;
  let reflector: Reflector;

  const mockManagerDashboardService = {
    getOverview: jest.fn(),
    getTodayAttendance: jest.fn(),
    getTodayTeamAttendanceEmployees: jest.fn(),
    getMyTeam: jest.fn(),
    getMyTeamMemberProfile: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [ManagerDashboardController],
      providers: [
        Reflector,
        {
          provide: ManagerDashboardService,
          useValue: mockManagerDashboardService,
        },
      ],
    }).compile();

    controller = module.get<ManagerDashboardController>(
      ManagerDashboardController,
    );
    reflector = module.get<Reflector>(Reflector);
  });

  describe('GET /dashboard/manager', () => {
    it('requires manager workspace / team permissions and excludes ATTENDANCE_CREATE', () => {
      const perms = reflector.get<string[]>(
        REQUIRE_ANY_PERMISSION_KEY,
        controller.getOverview,
      );
      expect(perms).toBeDefined();
      expect(perms).toContain(PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM);
      expect(perms).toContain(PermissionKeys.ATTENDANCE_APPROVE);
      expect(perms).toContain(PermissionKeys.EXPENSES_MANAGER_APPROVE);
      expect(perms).not.toContain(PermissionKeys.ATTENDANCE_CREATE);
    });

    it('resolves user exclusively from request.user.userId and wraps data envelope', async () => {
      const userId = new Types.ObjectId();
      const roleIds = [new Types.ObjectId()];
      const mockOverview = {
        teamOverview: {
          totalDirectReports: 3,
          activeTeamMembers: 3,
          pendingApprovalEmployees: 0,
          separatedEmployees: 0,
        },
        todayAttendance: null,
        pendingApprovals: {
          leaveRequests: 1,
          workModeRequests: null,
          regularizations: null,
          compOffRequests: null,
          expenseApprovals: null,
        },
        metadata: {
          generatedAt: '2026-12-22T06:00:00.000Z',
          defaultTimezone: 'Asia/Kolkata',
        },
      };
      mockManagerDashboardService.getOverview.mockResolvedValue(mockOverview);

      const req = {
        user: { userId, roleIds, sessionId: new Types.ObjectId() },
      } as unknown as AuthenticatedRequest;

      const res = await controller.getOverview(req);

      expect(mockManagerDashboardService.getOverview).toHaveBeenCalledWith(
        userId,
        roleIds,
      );
      expect(res).toEqual({ success: true, data: mockOverview });
    });
  });

  describe('GET /dashboard/manager/attendance/today', () => {
    it('requires attendance or team calendar permissions and excludes ATTENDANCE_CREATE', () => {
      const perms = reflector.get<string[]>(
        REQUIRE_ANY_PERMISSION_KEY,
        controller.getTodayAttendance,
      );
      expect(perms).toBeDefined();
      expect(perms).toContain(PermissionKeys.ATTENDANCE_APPROVE);
      expect(perms).toContain(PermissionKeys.ATTENDANCE_VIEW);
      expect(perms).toContain(PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM);
      expect(perms).not.toContain(PermissionKeys.ATTENDANCE_CREATE);
    });

    it('delegates to managerDashboardService.getTodayAttendance', async () => {
      const userId = new Types.ObjectId();
      const summary = { attendanceDate: '2026-12-22', activeTeamMembers: 2 };
      mockManagerDashboardService.getTodayAttendance.mockResolvedValue(summary);

      const req = {
        user: { userId, roleIds: [], sessionId: new Types.ObjectId() },
      } as unknown as AuthenticatedRequest;

      const res = await controller.getTodayAttendance(req);

      expect(
        mockManagerDashboardService.getTodayAttendance,
      ).toHaveBeenCalledWith(userId);
      expect(res).toEqual({ success: true, data: summary });
    });
  });

  describe('GET /dashboard/manager/attendance/today/employees', () => {
    it('requires attendance or team calendar permissions and excludes ATTENDANCE_CREATE / LEAVE_REQUESTS_APPROVE', () => {
      const perms = reflector.get<string[]>(
        REQUIRE_ANY_PERMISSION_KEY,
        controller.getTodayTeamAttendanceEmployees,
      );
      expect(perms).toBeDefined();
      expect(perms).toContain(PermissionKeys.ATTENDANCE_APPROVE);
      expect(perms).toContain(PermissionKeys.ATTENDANCE_VIEW);
      expect(perms).toContain(PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM);
      expect(perms).toContain(PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM);
      expect(perms).not.toContain(PermissionKeys.ATTENDANCE_CREATE);
      expect(perms).not.toContain(PermissionKeys.LEAVE_REQUESTS_APPROVE);
    });

    it('delegates JWT userId and validated query DTO to managerDashboardService', async () => {
      const userId = new Types.ObjectId();
      const query = {
        category: ManagerTeamAttendanceCategory.ON_BREAK,
        search: 'Aarav',
        page: 2,
        limit: 25,
      };
      const expected = {
        items: [],
        meta: {
          page: 2,
          limit: 25,
          total: 0,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: true,
        },
      };
      mockManagerDashboardService.getTodayTeamAttendanceEmployees.mockResolvedValue(
        expected,
      );

      const req = {
        user: { userId, roleIds: [], sessionId: new Types.ObjectId() },
      } as unknown as AuthenticatedRequest;

      const res = await controller.getTodayTeamAttendanceEmployees(query, req);

      expect(
        mockManagerDashboardService.getTodayTeamAttendanceEmployees,
      ).toHaveBeenCalledWith(userId, query);
      expect(res).toEqual({ success: true, data: expected });
    });
  });

  describe('GET /dashboard/manager/team', () => {
    it('requires manager workspace permissions and excludes ATTENDANCE_CREATE', () => {
      const perms = reflector.get<string[]>(
        REQUIRE_ANY_PERMISSION_KEY,
        controller.getMyTeam,
      );
      expect(perms).toBeDefined();
      expect(perms).toContain(PermissionKeys.LEAVE_REQUESTS_APPROVE);
      expect(perms).toContain(PermissionKeys.ATTENDANCE_APPROVE);
      expect(perms).toContain(PermissionKeys.COMP_OFF_VIEW_TEAM);
      expect(perms).not.toContain(PermissionKeys.ATTENDANCE_CREATE);
    });

    it('delegates JWT userId and query DTO to managerDashboardService.getMyTeam', async () => {
      const userId = new Types.ObjectId();
      const query = { search: 'Aarav', page: 1, limit: 25 };
      const expected = {
        items: [],
        availableDepartments: [],
        meta: {
          page: 1,
          limit: 25,
          total: 0,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      };
      mockManagerDashboardService.getMyTeam.mockResolvedValue(expected);

      const req = {
        user: { userId, roleIds: [], sessionId: new Types.ObjectId() },
      } as unknown as AuthenticatedRequest;

      const res = await controller.getMyTeam(query, req);

      expect(mockManagerDashboardService.getMyTeam).toHaveBeenCalledWith(
        userId,
        query,
      );
      expect(res).toEqual({ success: true, data: expected });
    });
  });

  describe('GET /dashboard/manager/team/:employeeId', () => {
    it('requires manager workspace permissions and excludes ATTENDANCE_CREATE', () => {
      const perms = reflector.get<string[]>(
        REQUIRE_ANY_PERMISSION_KEY,
        controller.getMyTeamMemberProfile,
      );
      expect(perms).toBeDefined();
      expect(perms).toContain(PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM);
      expect(perms).toContain(PermissionKeys.ATTENDANCE_APPROVE);
      expect(perms).not.toContain(PermissionKeys.ATTENDANCE_CREATE);
    });

    it('delegates JWT userId and employeeId to managerDashboardService.getMyTeamMemberProfile', async () => {
      const userId = new Types.ObjectId();
      const employeeId = new Types.ObjectId();
      const expected = {
        employeeId: employeeId.toString(),
        employeeCode: 'EMP001',
      };
      mockManagerDashboardService.getMyTeamMemberProfile.mockResolvedValue(
        expected,
      );

      const req = {
        user: { userId, roleIds: [], sessionId: new Types.ObjectId() },
      } as unknown as AuthenticatedRequest;

      const res = await controller.getMyTeamMemberProfile(employeeId, req);

      expect(
        mockManagerDashboardService.getMyTeamMemberProfile,
      ).toHaveBeenCalledWith(userId, employeeId);
      expect(res).toEqual({ success: true, data: expected });
    });
  });
});
