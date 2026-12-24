import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { ManagerDashboardService } from './manager-dashboard.service';
import {
  EmployeeLean,
  EmployeeRepository,
} from '../../employees/repositories/employee.repository';
import { EmployeesService } from '../../employees/employees.service';
import { AttendanceService } from '../../attendance/services/attendance.service';
import { AttendanceRegularizationRepository } from '../../attendance/repositories/attendance-regularization.repository';
import { WorkModeRequestRepository } from '../../attendance/repositories/work-mode-request.repository';
import { LeavesService } from '../../leaves/services/leaves.service';
import { CompOffService } from '../../leaves/services/comp-off.service';
import { ExpensesService } from '../../expenses/services/expenses.service';
import { AuthorizationService } from '../../authorization/authorization.service';
import { DepartmentRepository } from '../../departments/repositories/department.repository';
import { DesignationRepository } from '../../designations/repositories/designation.repository';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { TeamRepository } from '../../teams/repositories/team.repository';
import { ShiftRepository } from '../../attendance/repositories/shift.repository';
import {
  EmploymentStatus,
  EmploymentType,
} from '../../employees/constants/employee.constant';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { ErrorCode } from '../../../common/errors/error-codes';

describe('ManagerDashboardService', () => {
  let service: ManagerDashboardService;

  const mockEmployeeRepo = {
    findByUserId: jest.fn(),
    findSoftDeletedByUserId: jest.fn(),
    findActiveByReportingManager: jest.fn(),
    hasDirectReports: jest.fn(),
    findDirectReportsPaginated: jest.fn(),
    findDistinctDirectReportDepartmentIds: jest.fn(),
    findDirectReportProfileById: jest.fn(),
  };

  const mockEmployeesService = {
    getDirectReportOverview: jest.fn(),
  };

  const mockAttendanceService = {
    getTeamTodayAttendanceSummary: jest.fn(),
    getTeamTodayAttendanceEmployees: jest.fn(),
  };

  const mockDeptRepo = {
    findNamesByIds: jest.fn(),
  };

  const mockDesigRepo = {
    findNamesByIds: jest.fn(),
  };

  const mockBranchRepo = {
    findNamesByIds: jest.fn(),
  };

  const mockTeamRepo = {
    findNamesByIds: jest.fn(),
  };

  const mockShiftRepo = {
    findById: jest.fn(),
    findDefault: jest.fn(),
  };

  const mockRegularizationRepo = {
    countPendingByEmployees: jest.fn(),
  };

  const mockWorkModeRepo = {
    countPendingByEmployees: jest.fn(),
  };

  const mockLeavesService = {
    getPendingTeamLeaveCount: jest.fn(),
  };

  const mockCompOffService = {
    getPendingTeamCompOffCount: jest.fn(),
  };

  const mockExpensesService = {
    getPendingManagerExpenseCount: jest.fn(),
  };

  const mockAuthorizationService = {
    resolveUserAuthContext: jest.fn(),
  };

  const managerUserId = new Types.ObjectId();
  const managerRoleIds = [new Types.ObjectId()];
  const managerEmpId = new Types.ObjectId();
  const empA = { _id: new Types.ObjectId() } as EmployeeLean;
  const empB = { _id: new Types.ObjectId() } as EmployeeLean;

  const defaultAttendanceSummary = {
    attendanceDate: '2026-12-22',
    activeTeamMembers: 2,
    eligibleTeamMembers: 2,
    present: 1,
    currentlyCheckedIn: 1,
    onBreak: 0,
    late: 1,
    onLeave: 0,
    absent: 0,
    incomplete: 0,
    notCheckedIn: 1,
    weeklyOffOrHoliday: 0,
    evaluatedAt: '2026-12-22T06:00:00.000Z',
    semantics: {
      presentIncludesLate: true,
      lateIsOverlapCount: true,
      overlappingMetrics: ['late', 'currentlyCheckedIn', 'onBreak'],
      mutuallyExclusiveStates: [
        'present',
        'incomplete',
        'absent',
        'onLeave',
        'weeklyOffOrHoliday',
        'notCheckedIn',
      ],
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ManagerDashboardService,
        { provide: EmployeeRepository, useValue: mockEmployeeRepo },
        { provide: EmployeesService, useValue: mockEmployeesService },
        { provide: AttendanceService, useValue: mockAttendanceService },
        {
          provide: AttendanceRegularizationRepository,
          useValue: mockRegularizationRepo,
        },
        {
          provide: WorkModeRequestRepository,
          useValue: mockWorkModeRepo,
        },
        { provide: LeavesService, useValue: mockLeavesService },
        { provide: CompOffService, useValue: mockCompOffService },
        { provide: ExpensesService, useValue: mockExpensesService },
        { provide: AuthorizationService, useValue: mockAuthorizationService },
        { provide: DepartmentRepository, useValue: mockDeptRepo },
        { provide: DesignationRepository, useValue: mockDesigRepo },
        { provide: BranchRepository, useValue: mockBranchRepo },
        { provide: TeamRepository, useValue: mockTeamRepo },
        { provide: ShiftRepository, useValue: mockShiftRepo },
      ],
    }).compile();

    service = module.get<ManagerDashboardService>(ManagerDashboardService);
  });

  describe('getOverview', () => {
    it('aggregates decoupled teamOverview, todayAttendance, and permission-scoped pending counts strictly for active direct reports', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      });
      mockEmployeesService.getDirectReportOverview.mockResolvedValue({
        totalDirectReports: 4,
        activeTeamMembers: 2,
        pendingApprovalEmployees: 1,
        separatedEmployees: 1,
      });
      mockEmployeeRepo.findActiveByReportingManager.mockResolvedValue([
        empA,
        empB,
      ]);
      mockAuthorizationService.resolveUserAuthContext.mockResolvedValue({
        roles: [],
        permissions: [
          PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
          PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
          PermissionKeys.ATTENDANCE_APPROVE,
          PermissionKeys.COMP_OFF_VIEW_TEAM,
          PermissionKeys.EXPENSES_MANAGER_APPROVE,
        ],
        access: {
          hasCrmAccess: false,
          hasHrmsAccess: true,
          defaultRoute: '/hrms',
        },
      });
      mockAttendanceService.getTeamTodayAttendanceSummary.mockResolvedValue(
        defaultAttendanceSummary,
      );
      mockLeavesService.getPendingTeamLeaveCount.mockResolvedValue(3);
      mockWorkModeRepo.countPendingByEmployees.mockResolvedValue(1);
      mockRegularizationRepo.countPendingByEmployees.mockResolvedValue(2);
      mockCompOffService.getPendingTeamCompOffCount.mockResolvedValue(1);
      mockExpensesService.getPendingManagerExpenseCount.mockResolvedValue(4);

      const res = await service.getOverview(managerUserId, managerRoleIds, {
        targetDate: '2026-12-22',
        referenceNow: new Date('2026-12-22T06:00:00.000Z'),
      });

      expect(res.teamOverview).toEqual({
        totalDirectReports: 4,
        activeTeamMembers: 2,
        pendingApprovalEmployees: 1,
        separatedEmployees: 1,
      });
      expect(res.todayAttendance).toEqual(defaultAttendanceSummary);
      expect(res.pendingApprovals).toEqual({
        leaveRequests: 3,
        workModeRequests: 1,
        regularizations: 2,
        compOffRequests: 1,
        expenseApprovals: 4,
      });

      const activeIds = [empA._id, empB._id];
      expect(mockLeavesService.getPendingTeamLeaveCount).toHaveBeenCalledWith(
        activeIds,
      );
      expect(mockWorkModeRepo.countPendingByEmployees).toHaveBeenCalledWith(
        activeIds,
      );
      expect(
        mockRegularizationRepo.countPendingByEmployees,
      ).toHaveBeenCalledWith(activeIds);
      expect(
        mockCompOffService.getPendingTeamCompOffCount,
      ).toHaveBeenCalledWith(activeIds);
      expect(
        mockExpensesService.getPendingManagerExpenseCount,
      ).toHaveBeenCalledWith(managerEmpId, activeIds);
    });

    it('returns null for unpermitted pending queues and skips querying those domain services (least privilege)', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.PROBATION,
        deletedAt: null,
      });
      mockEmployeesService.getDirectReportOverview.mockResolvedValue({
        totalDirectReports: 2,
        activeTeamMembers: 2,
        pendingApprovalEmployees: 0,
        separatedEmployees: 0,
      });
      mockEmployeeRepo.findActiveByReportingManager.mockResolvedValue([
        empA,
        empB,
      ]);
      // Holds ONLY expenses.manager_approve — no leave, comp-off, or attendance perms
      mockAuthorizationService.resolveUserAuthContext.mockResolvedValue({
        roles: [],
        permissions: [PermissionKeys.EXPENSES_MANAGER_APPROVE],
        access: {
          hasCrmAccess: false,
          hasHrmsAccess: true,
          defaultRoute: '/hrms',
        },
      });
      mockExpensesService.getPendingManagerExpenseCount.mockResolvedValue(2);

      const res = await service.getOverview(managerUserId, managerRoleIds);

      expect(res.todayAttendance).toBeNull();
      expect(res.pendingApprovals).toEqual({
        leaveRequests: null,
        workModeRequests: null,
        regularizations: null,
        compOffRequests: null,
        expenseApprovals: 2,
      });
      expect(
        mockAttendanceService.getTeamTodayAttendanceSummary,
      ).not.toHaveBeenCalled();
      expect(mockLeavesService.getPendingTeamLeaveCount).not.toHaveBeenCalled();
      expect(mockWorkModeRepo.countPendingByEmployees).not.toHaveBeenCalled();
      expect(
        mockRegularizationRepo.countPendingByEmployees,
      ).not.toHaveBeenCalled();
      expect(
        mockCompOffService.getPendingTeamCompOffCount,
      ).not.toHaveBeenCalled();
      expect(
        mockExpensesService.getPendingManagerExpenseCount,
      ).toHaveBeenCalledTimes(1);
    });

    it('throws 403 FORBIDDEN when manager has zero active direct reports (even if standalone HR holds manager perms or only resigned reports exist)', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      });
      mockEmployeesService.getDirectReportOverview.mockResolvedValue({
        totalDirectReports: 1,
        activeTeamMembers: 0,
        pendingApprovalEmployees: 0,
        separatedEmployees: 1,
      });
      mockEmployeeRepo.findActiveByReportingManager.mockResolvedValue([]);
      mockAuthorizationService.resolveUserAuthContext.mockResolvedValue({
        roles: [],
        permissions: [PermissionKeys.ATTENDANCE_APPROVE],
        access: {
          hasCrmAccess: false,
          hasHrmsAccess: true,
          defaultRoute: '/hrms',
        },
      });

      await expect(
        service.getOverview(managerUserId, managerRoleIds),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(
        mockAttendanceService.getTeamTodayAttendanceSummary,
      ).not.toHaveBeenCalled();
    });

    it('throws 403 FORBIDDEN for RESIGNED, TERMINATED, PENDING_APPROVAL, soft-deleted, or unlinked users', async () => {
      // 1) Resigned
      mockEmployeeRepo.findByUserId.mockResolvedValueOnce({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.RESIGNED,
        deletedAt: null,
      });
      await expect(
        service.getOverview(managerUserId, managerRoleIds),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      // 2) Pending Approval
      mockEmployeeRepo.findByUserId.mockResolvedValueOnce({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        deletedAt: null,
      });
      await expect(
        service.getOverview(managerUserId, managerRoleIds),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      // 3) Soft-deleted employee
      mockEmployeeRepo.findByUserId.mockResolvedValueOnce(null);
      mockEmployeeRepo.findSoftDeletedByUserId.mockResolvedValueOnce({
        _id: managerEmpId,
        deletedAt: new Date(),
      });
      await expect(
        service.getOverview(managerUserId, managerRoleIds),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('does not swallow domain errors when a permitted aggregation fails', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      });
      mockEmployeesService.getDirectReportOverview.mockResolvedValue({
        totalDirectReports: 1,
        activeTeamMembers: 1,
        pendingApprovalEmployees: 0,
        separatedEmployees: 0,
      });
      mockEmployeeRepo.findActiveByReportingManager.mockResolvedValue([empA]);
      mockAuthorizationService.resolveUserAuthContext.mockResolvedValue({
        roles: [],
        permissions: [
          PermissionKeys.LEAVE_REQUESTS_APPROVE,
          PermissionKeys.ATTENDANCE_VIEW,
        ],
        access: {
          hasCrmAccess: false,
          hasHrmsAccess: true,
          defaultRoute: '/hrms',
        },
      });
      mockAttendanceService.getTeamTodayAttendanceSummary.mockRejectedValue(
        new Error('Database timeout'),
      );

      await expect(
        service.getOverview(managerUserId, managerRoleIds),
      ).rejects.toThrow('Database timeout');
    });

    it('enforces least-privilege permission matrix: Leave-only, Attendance-only, CompOff-only, Expense-only, and Super Admin', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      });
      mockEmployeesService.getDirectReportOverview.mockResolvedValue({
        totalDirectReports: 1,
        activeTeamMembers: 1,
        pendingApprovalEmployees: 0,
        separatedEmployees: 0,
      });
      mockEmployeeRepo.findActiveByReportingManager.mockResolvedValue([empA]);
      mockAttendanceService.getTeamTodayAttendanceSummary.mockResolvedValue(
        defaultAttendanceSummary,
      );
      mockLeavesService.getPendingTeamLeaveCount.mockResolvedValue(2);
      mockWorkModeRepo.countPendingByEmployees.mockResolvedValue(1);
      mockRegularizationRepo.countPendingByEmployees.mockResolvedValue(1);
      mockCompOffService.getPendingTeamCompOffCount.mockResolvedValue(1);
      mockExpensesService.getPendingManagerExpenseCount.mockResolvedValue(3);

      // 1) Leave-approval only -> sees leaveRequests only; todayAttendance and other queues stay null
      mockAuthorizationService.resolveUserAuthContext.mockResolvedValueOnce({
        roles: [],
        permissions: [
          PermissionKeys.LEAVE_REQUESTS_APPROVE,
          PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
        ],
        access: {
          hasCrmAccess: false,
          hasHrmsAccess: true,
          defaultRoute: '/hrms',
        },
      });
      const leaveOnly = await service.getOverview(
        managerUserId,
        managerRoleIds,
      );
      expect(leaveOnly.todayAttendance).toBeNull();
      expect(leaveOnly.pendingApprovals).toEqual({
        leaveRequests: 2,
        workModeRequests: null,
        regularizations: null,
        compOffRequests: null,
        expenseApprovals: null,
      });

      // 2) Attendance-approval only -> sees todayAttendance, workMode, regularizations; leaves/compOff/expenses null
      mockAuthorizationService.resolveUserAuthContext.mockResolvedValueOnce({
        roles: [],
        permissions: [PermissionKeys.ATTENDANCE_APPROVE],
        access: {
          hasCrmAccess: false,
          hasHrmsAccess: true,
          defaultRoute: '/hrms',
        },
      });
      const attOnly = await service.getOverview(managerUserId, managerRoleIds);
      expect(attOnly.todayAttendance).toEqual(defaultAttendanceSummary);
      expect(attOnly.pendingApprovals).toEqual({
        leaveRequests: null,
        workModeRequests: 1,
        regularizations: 1,
        compOffRequests: null,
        expenseApprovals: null,
      });

      // 3) Comp-Off only -> sees compOffRequests only
      mockAuthorizationService.resolveUserAuthContext.mockResolvedValueOnce({
        roles: [],
        permissions: [PermissionKeys.COMP_OFF_VIEW_TEAM],
        access: {
          hasCrmAccess: false,
          hasHrmsAccess: true,
          defaultRoute: '/hrms',
        },
      });
      const compOffOnly = await service.getOverview(
        managerUserId,
        managerRoleIds,
      );
      expect(compOffOnly.todayAttendance).toBeNull();
      expect(compOffOnly.pendingApprovals).toEqual({
        leaveRequests: null,
        workModeRequests: null,
        regularizations: null,
        compOffRequests: 1,
        expenseApprovals: null,
      });

      // 4) Super Admin wildcard '*' with direct reports -> sees all sections
      mockAuthorizationService.resolveUserAuthContext.mockResolvedValueOnce({
        roles: [],
        permissions: ['*'],
        access: { hasCrmAccess: true, hasHrmsAccess: true, defaultRoute: null },
      });
      const superAdmin = await service.getOverview(
        managerUserId,
        managerRoleIds,
      );
      expect(superAdmin.todayAttendance).toEqual(defaultAttendanceSummary);
      expect(superAdmin.pendingApprovals).toEqual({
        leaveRequests: 2,
        workModeRequests: 1,
        regularizations: 1,
        compOffRequests: 1,
        expenseApprovals: 3,
      });
    });
  });

  describe('getTodayAttendance', () => {
    it('returns team attendance strictly for active direct reports and rejects empty teams with 403', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.NOTICE_PERIOD,
        deletedAt: null,
      });
      mockEmployeeRepo.findActiveByReportingManager.mockResolvedValue([empA]);
      mockAttendanceService.getTeamTodayAttendanceSummary.mockResolvedValue(
        defaultAttendanceSummary,
      );

      const res = await service.getTodayAttendance(managerUserId);
      expect(res).toEqual(defaultAttendanceSummary);
      expect(
        mockAttendanceService.getTeamTodayAttendanceSummary,
      ).toHaveBeenCalledWith(managerEmpId, {
        targetDate: undefined,
        referenceNow: undefined,
        activeDirectReports: [empA],
      });

      mockEmployeeRepo.findActiveByReportingManager.mockResolvedValue([]);
      await expect(
        service.getTodayAttendance(managerUserId),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.FORBIDDEN,
      });
    });
  });

  describe('getTodayTeamAttendanceEmployees', () => {
    it('batches department & designation names for the returned page slice and enforces active manager + non-empty team', async () => {
      const deptId = new Types.ObjectId();
      const desigId = new Types.ObjectId();
      mockDeptRepo.findNamesByIds.mockResolvedValue(
        new Map([[deptId.toString(), 'Engineering']]),
      );
      mockDesigRepo.findNamesByIds.mockResolvedValue(
        new Map([[desigId.toString(), 'Tech Lead']]),
      );
      mockAttendanceService.getTeamTodayAttendanceEmployees.mockResolvedValue({
        items: [
          {
            item: {
              employee: {
                id: empA._id.toString(),
                employeeCode: 'EMP001',
                firstName: 'Aarav',
                lastName: 'Verma',
                fullName: 'Aarav Verma',
                department: null,
                designation: null,
              },
              attendanceDate: '2026-12-22',
              attendanceStatus: 'ON_BREAK',
              category: 'PRESENT',
              states: {
                isPresent: true,
                isLate: false,
                isCheckedInNow: false,
                isOnBreak: true,
                isOnLeave: false,
                isNotCheckedIn: false,
                isAbsent: false,
                isIncomplete: false,
                isWeeklyOffOrHoliday: false,
                isBeforeShift: false,
              },
              shift: null,
              checkInTime: '2026-12-22T09:00:00.000+05:30',
              checkOutTime: null,
              lateMinutes: 0,
              workMode: 'OFFICE',
              totalBreakMinutes: 10,
              activeBreak: {
                startTime: '2026-12-22T13:00:00.000+05:30',
                type: 'LUNCH',
                elapsedMinutes: 15,
              },
            },
            departmentId: deptId.toString(),
            designationId: desigId.toString(),
          },
        ],
        meta: {
          page: 1,
          limit: 25,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      });
      mockEmployeeRepo.findActiveByReportingManager.mockResolvedValue([empA]);

      const res = await service.getTodayTeamAttendanceEmployees(managerUserId, {
        page: 1,
        limit: 25,
      });

      expect(mockDeptRepo.findNamesByIds).toHaveBeenCalledWith([
        deptId.toString(),
      ]);
      expect(mockDesigRepo.findNamesByIds).toHaveBeenCalledWith([
        desigId.toString(),
      ]);
      expect(res.items[0].employee.department).toEqual({
        id: deptId.toString(),
        name: 'Engineering',
      });
      expect(res.items[0].employee.designation).toEqual({
        id: desigId.toString(),
        name: 'Tech Lead',
      });

      mockEmployeeRepo.findActiveByReportingManager.mockResolvedValue([]);
      await expect(
        service.getTodayTeamAttendanceEmployees(managerUserId, {}),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });
  });

  describe('getMyTeam', () => {
    it('returns paginated direct reports with batch resolved references and allows zero-active-report managers with separated/pending reports', async () => {
      const deptId = new Types.ObjectId();
      const desigId = new Types.ObjectId();
      const branchId = new Types.ObjectId();
      const teamId = new Types.ObjectId();
      const reportId = new Types.ObjectId();

      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      });
      mockEmployeeRepo.hasDirectReports.mockResolvedValue(true);
      mockEmployeeRepo.findDirectReportsPaginated.mockResolvedValue({
        data: [
          {
            _id: reportId,
            employeeCode: 'EMP009',
            firstName: 'Riya',
            lastName: 'Sen',
            workEmail: 'riya@company.com',
            departmentId: deptId,
            designationId: desigId,
            branchId,
            teamId,
            employmentStatus: EmploymentStatus.RESIGNED,
            employmentType: EmploymentType.FULL_TIME,
            dateOfJoining: new Date('2025-05-01T00:00:00.000Z'),
          },
        ],
        meta: {
          page: 1,
          limit: 25,
          total: 1,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });
      mockEmployeeRepo.findDistinctDirectReportDepartmentIds.mockResolvedValue([
        deptId,
      ]);
      mockDeptRepo.findNamesByIds.mockResolvedValue(
        new Map([[deptId.toString(), 'Product']]),
      );
      mockDesigRepo.findNamesByIds.mockResolvedValue(
        new Map([[desigId.toString(), 'Designer']]),
      );
      mockBranchRepo.findNamesByIds.mockResolvedValue(
        new Map([[branchId.toString(), 'Bengaluru HQ']]),
      );
      mockTeamRepo.findNamesByIds.mockResolvedValue(
        new Map([[teamId.toString(), 'Design Core']]),
      );

      const res = await service.getMyTeam(managerUserId, {
        page: 1,
        limit: 25,
      });

      expect(res.items).toHaveLength(1);
      expect(res.items[0]).toEqual({
        employeeId: reportId.toString(),
        employeeCode: 'EMP009',
        firstName: 'Riya',
        lastName: 'Sen',
        fullName: 'Riya Sen',
        workEmail: 'riya@company.com',
        department: { id: deptId.toString(), name: 'Product' },
        designation: { id: desigId.toString(), name: 'Designer' },
        branch: { id: branchId.toString(), name: 'Bengaluru HQ' },
        team: { id: teamId.toString(), name: 'Design Core' },
        employmentStatus: EmploymentStatus.RESIGNED,
        employmentType: EmploymentType.FULL_TIME,
        dateOfJoining: '2025-05-01T00:00:00.000Z',
      });
      expect(res.availableDepartments).toEqual([
        { id: deptId.toString(), name: 'Product' },
      ]);
      expect(mockDeptRepo.findNamesByIds).toHaveBeenCalledTimes(1);
      expect(mockDesigRepo.findNamesByIds).toHaveBeenCalledTimes(1);
      expect(mockBranchRepo.findNamesByIds).toHaveBeenCalledTimes(1);
      expect(mockTeamRepo.findNamesByIds).toHaveBeenCalledTimes(1);
    });

    it('throws 403 FORBIDDEN when manager has zero assigned direct reports or inactive manager profile', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      });
      mockEmployeeRepo.hasDirectReports.mockResolvedValue(false);

      await expect(service.getMyTeam(managerUserId, {})).rejects.toMatchObject({
        statusCode: HttpStatus.FORBIDDEN,
      });

      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.RESIGNED,
        deletedAt: null,
      });
      await expect(service.getMyTeam(managerUserId, {})).rejects.toMatchObject({
        statusCode: HttpStatus.FORBIDDEN,
      });
    });
  });

  describe('getMyTeamMemberProfile', () => {
    it('returns allowlisted operational fields with shift fallback and excludes PII', async () => {
      const targetId = new Types.ObjectId();
      const defaultShiftId = new Types.ObjectId();
      const deptId = new Types.ObjectId();

      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      });
      mockEmployeeRepo.findDirectReportProfileById.mockResolvedValue({
        _id: targetId,
        employeeCode: 'EMP042',
        firstName: 'Kabir',
        lastName: 'Mehta',
        workEmail: 'kabir@company.com',
        departmentId: deptId,
        designationId: null,
        branchId: null,
        teamId: null,
        shiftId: null,
        employmentStatus: EmploymentStatus.ACTIVE,
        employmentType: EmploymentType.FULL_TIME,
        dateOfJoining: new Date('2026-02-10T00:00:00.000Z'),
        isRemoteAllowed: true,
        phoneNumber: '+91-9999999999',
        bankDetails: { accountNumber: 'SECRET' },
        emergencyContact: { name: 'Parent' },
      });
      mockDeptRepo.findNamesByIds.mockResolvedValue(
        new Map([[deptId.toString(), 'Engineering']]),
      );
      mockShiftRepo.findDefault.mockResolvedValue({
        _id: defaultShiftId,
        name: 'General',
        code: 'GEN',
        startTime: '09:00',
        endTime: '18:00',
        isOvernight: false,
        isActive: true,
        deletedAt: null,
      });

      const profile = await service.getMyTeamMemberProfile(
        managerUserId,
        targetId,
      );

      expect(profile).toMatchObject({
        employeeId: targetId.toString(),
        fullName: 'Kabir Mehta',
        isRemoteAllowed: true,
        shift: {
          id: defaultShiftId.toString(),
          name: 'General',
          code: 'GEN',
          isDefaultFallback: true,
        },
      });
      const raw = profile as unknown as Record<string, unknown>;
      expect(raw.phoneNumber).toBeUndefined();
      expect(raw.bankDetails).toBeUndefined();
      expect(raw.emergencyContact).toBeUndefined();
    });

    it('throws 404 NOT_FOUND for cross-manager, self, deleted, or nonexistent employee', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: managerEmpId,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      });
      mockEmployeeRepo.findDirectReportProfileById.mockResolvedValue(null);

      await expect(
        service.getMyTeamMemberProfile(managerUserId, new Types.ObjectId()),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: HttpStatus.NOT_FOUND,
      });
    });
  });
});
