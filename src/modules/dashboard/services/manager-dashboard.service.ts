import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { isActiveEmploymentStatus } from '../../employees/constants/employee.constant';
import {
  EmployeeLean,
  EmployeeRepository,
} from '../../employees/repositories/employee.repository';
import { EmployeesService } from '../../employees/employees.service';
import { DepartmentRepository } from '../../departments/repositories/department.repository';
import { DesignationRepository } from '../../designations/repositories/designation.repository';
import { AuthorizationService } from '../../authorization/authorization.service';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { ATTENDANCE_CONSTANTS } from '../../attendance/constants/attendance.constant';
import { AttendanceService } from '../../attendance/services/attendance.service';
import { AttendanceRegularizationRepository } from '../../attendance/repositories/attendance-regularization.repository';
import { WorkModeRequestRepository } from '../../attendance/repositories/work-mode-request.repository';
import { LeavesService } from '../../leaves/services/leaves.service';
import { CompOffService } from '../../leaves/services/comp-off.service';
import { ExpensesService } from '../../expenses/services/expenses.service';
import {
  ManagerDashboardResponseDto,
  ManagerTeamAttendanceListResponseDto,
  ManagerTodayAttendanceDto,
} from '../dto/manager-dashboard-response.dto';
import { ManagerTeamAttendanceQueryDto } from '../dto/manager-team-attendance-query.dto';

export interface ManagerDashboardOptions {
  targetDate?: string;
  referenceNow?: Date;
}

@Injectable()
export class ManagerDashboardService {
  constructor(
    private readonly employeeRepository: EmployeeRepository,
    private readonly employeesService: EmployeesService,
    private readonly attendanceService: AttendanceService,
    private readonly regularizationRepository: AttendanceRegularizationRepository,
    private readonly workModeRequestRepository: WorkModeRequestRepository,
    private readonly leavesService: LeavesService,
    private readonly compOffService: CompOffService,
    private readonly expensesService: ExpensesService,
    private readonly authorizationService: AuthorizationService,
    @Optional() private readonly departmentRepository?: DepartmentRepository,
    @Optional() private readonly designationRepository?: DesignationRepository,
  ) {}

  private hasAnyPermission(
    permissions: ReadonlySet<string>,
    required: readonly string[],
  ): boolean {
    if (permissions.has('*')) {
      return true;
    }
    return required.some((perm) => permissions.has(perm));
  }

  private async resolveActiveManagerEmployee(
    actorUserId: Types.ObjectId,
  ): Promise<EmployeeLean> {
    const employee = await this.employeeRepository.findByUserId(actorUserId);
    if (!employee) {
      const deletedEmployee =
        await this.employeeRepository.findSoftDeletedByUserId(actorUserId);
      if (deletedEmployee) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Manager dashboard access is revoked for deleted employee accounts.',
          HttpStatus.FORBIDDEN,
        );
      }

      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Active linked employee profile is required to access the Manager Dashboard.',
        HttpStatus.FORBIDDEN,
      );
    }

    if (
      employee.deletedAt ||
      !isActiveEmploymentStatus(employee.employmentStatus)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Manager dashboard access requires an active employment status.',
        HttpStatus.FORBIDDEN,
      );
    }

    return employee;
  }

  /**
   * Returns aggregated, permission-aware Manager Dashboard overview strictly scoped
   * to the authenticated manager's direct reports.
   */
  async getOverview(
    actorUserId: Types.ObjectId,
    actorRoleIds: Types.ObjectId[] = [],
    options?: ManagerDashboardOptions,
  ): Promise<ManagerDashboardResponseDto> {
    const manager = await this.resolveActiveManagerEmployee(actorUserId);

    const [teamOverview, activeDirectReports, authContext] = await Promise.all([
      this.employeesService.getDirectReportOverview(manager._id),
      this.employeeRepository.findActiveByReportingManager(manager._id),
      this.authorizationService.resolveUserAuthContext(actorRoleIds),
    ]);

    if (
      teamOverview.activeTeamMembers === 0 ||
      activeDirectReports.length === 0
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Manager dashboard access requires at least one active direct report.',
        HttpStatus.FORBIDDEN,
      );
    }

    const permissions = new Set(authContext.permissions);
    const activeDirectReportIds = activeDirectReports.map(
      (emp: EmployeeLean) => emp._id,
    );

    const canViewTodayAttendance = this.hasAnyPermission(permissions, [
      PermissionKeys.ATTENDANCE_APPROVE,
      PermissionKeys.ATTENDANCE_VIEW,
      PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
      PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
    ]);

    const canViewPendingLeaves = this.hasAnyPermission(permissions, [
      PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
      PermissionKeys.LEAVE_REQUESTS_APPROVE,
      PermissionKeys.LEAVE_REQUESTS_REJECT,
      PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
    ]);

    const canViewPendingWorkMode = this.hasAnyPermission(permissions, [
      PermissionKeys.ATTENDANCE_APPROVE,
      PermissionKeys.ATTENDANCE_VIEW,
      PermissionKeys.ATTENDANCE_CREATE,
    ]);

    const canViewPendingRegularizations = this.hasAnyPermission(permissions, [
      PermissionKeys.ATTENDANCE_APPROVE,
      PermissionKeys.ATTENDANCE_VIEW,
      PermissionKeys.ATTENDANCE_CREATE,
    ]);

    const canViewPendingCompOff = this.hasAnyPermission(permissions, [
      PermissionKeys.COMP_OFF_VIEW_TEAM,
      PermissionKeys.COMP_OFF_VIEW,
      PermissionKeys.COMP_OFF_REVIEW,
      PermissionKeys.LEAVES_VIEW,
    ]);

    const canViewPendingExpenses = this.hasAnyPermission(permissions, [
      PermissionKeys.EXPENSES_MANAGER_APPROVE,
    ]);

    const [
      todayAttendance,
      leaveRequests,
      workModeRequests,
      regularizations,
      compOffRequests,
      expenseApprovals,
    ] = await Promise.all([
      canViewTodayAttendance
        ? this.attendanceService.getTeamTodayAttendanceSummary(manager._id, {
            targetDate: options?.targetDate,
            referenceNow: options?.referenceNow,
            activeDirectReports,
          })
        : Promise.resolve(null),
      canViewPendingLeaves
        ? this.leavesService.getPendingTeamLeaveCount(activeDirectReportIds)
        : Promise.resolve(null),
      canViewPendingWorkMode
        ? this.workModeRequestRepository.countPendingByEmployees(
            activeDirectReportIds,
          )
        : Promise.resolve(null),
      canViewPendingRegularizations
        ? this.regularizationRepository.countPendingByEmployees(
            activeDirectReportIds,
          )
        : Promise.resolve(null),
      canViewPendingCompOff
        ? this.compOffService.getPendingTeamCompOffCount(activeDirectReportIds)
        : Promise.resolve(null),
      canViewPendingExpenses
        ? this.expensesService.getPendingManagerExpenseCount(
            manager._id,
            activeDirectReportIds,
          )
        : Promise.resolve(null),
    ]);

    return {
      teamOverview,
      todayAttendance,
      pendingApprovals: {
        leaveRequests,
        workModeRequests,
        regularizations,
        compOffRequests,
        expenseApprovals,
      },
      metadata: {
        generatedAt: (options?.referenceNow ?? new Date()).toISOString(),
        defaultTimezone: ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
      },
    };
  }

  /**
   * Returns only today's attendance summary strictly scoped to the authenticated
   * manager's active direct reports.
   */
  async getTodayAttendance(
    actorUserId: Types.ObjectId,
    options?: ManagerDashboardOptions,
  ): Promise<ManagerTodayAttendanceDto> {
    const manager = await this.resolveActiveManagerEmployee(actorUserId);
    const activeDirectReports =
      await this.employeeRepository.findActiveByReportingManager(manager._id);

    if (activeDirectReports.length === 0) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Manager attendance summary requires at least one active direct report.',
        HttpStatus.FORBIDDEN,
      );
    }

    return this.attendanceService.getTeamTodayAttendanceSummary(manager._id, {
      targetDate: options?.targetDate,
      referenceNow: options?.referenceNow,
      activeDirectReports,
    });
  }

  /**
   * Returns paginated, searchable, category-filtered employee-wise today attendance
   * strictly scoped to the authenticated manager's active direct reports.
   */
  async getTodayTeamAttendanceEmployees(
    actorUserId: Types.ObjectId,
    query: ManagerTeamAttendanceQueryDto,
    options?: ManagerDashboardOptions,
  ): Promise<ManagerTeamAttendanceListResponseDto> {
    const manager = await this.resolveActiveManagerEmployee(actorUserId);
    const activeDirectReports =
      await this.employeeRepository.findActiveByReportingManager(manager._id);

    if (activeDirectReports.length === 0) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Manager attendance details require at least one active direct report.',
        HttpStatus.FORBIDDEN,
      );
    }

    const result = await this.attendanceService.getTeamTodayAttendanceEmployees(
      manager._id,
      query,
      {
        targetDate: options?.targetDate,
        referenceNow: options?.referenceNow,
        activeDirectReports,
      },
    );

    const deptIds = result.items
      .map((entry) => entry.departmentId)
      .filter((id): id is string => Boolean(id));
    const desigIds = result.items
      .map((entry) => entry.designationId)
      .filter((id): id is string => Boolean(id));

    const [deptNameMap, desigNameMap] = await Promise.all([
      deptIds.length > 0 &&
      typeof this.departmentRepository?.findNamesByIds === 'function'
        ? this.departmentRepository.findNamesByIds(deptIds)
        : Promise.resolve(new Map<string, string>()),
      desigIds.length > 0 &&
      typeof this.designationRepository?.findNamesByIds === 'function'
        ? this.designationRepository.findNamesByIds(desigIds)
        : Promise.resolve(new Map<string, string>()),
    ]);

    const items = result.items.map(({ item, departmentId, designationId }) => {
      const deptName = departmentId ? deptNameMap.get(departmentId) : undefined;
      const desigName = designationId
        ? desigNameMap.get(designationId)
        : undefined;

      return {
        ...item,
        employee: {
          ...item.employee,
          department:
            departmentId && deptName
              ? { id: departmentId, name: deptName }
              : null,
          designation:
            designationId && desigName
              ? { id: designationId, name: desigName }
              : null,
        },
      };
    });

    return {
      items,
      meta: result.meta,
    };
  }
}
