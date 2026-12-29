import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { Types } from 'mongoose';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { isActiveEmploymentStatus } from '../../employees/constants/employee.constant';
import {
  EmployeeLean,
  EmployeeRepository,
  ManagerTeamRosterProjection,
} from '../../employees/repositories/employee.repository';
import { EmployeesService } from '../../employees/employees.service';
import { DepartmentRepository } from '../../departments/repositories/department.repository';
import { DesignationRepository } from '../../designations/repositories/designation.repository';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { TeamRepository } from '../../teams/repositories/team.repository';
import { AuthorizationService } from '../../authorization/authorization.service';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { ATTENDANCE_CONSTANTS } from '../../attendance/constants/attendance.constant';
import { AttendanceService } from '../../attendance/services/attendance.service';
import { AttendanceRegularizationRepository } from '../../attendance/repositories/attendance-regularization.repository';
import { WorkModeRequestRepository } from '../../attendance/repositories/work-mode-request.repository';
import {
  ShiftLean,
  ShiftRepository,
} from '../../attendance/repositories/shift.repository';
import { LeavesService } from '../../leaves/services/leaves.service';
import { CompOffService } from '../../leaves/services/comp-off.service';
import { ExpensesService } from '../../expenses/services/expenses.service';
import {
  ManagerDashboardResponseDto,
  ManagerTeamAttendanceListResponseDto,
  ManagerTeamListResponseDto,
  ManagerTeamMemberItemDto,
  ManagerTeamMemberProfileDto,
  ManagerTeamNamedRefDto,
  ManagerTodayAttendanceDto,
} from '../dto/manager-dashboard-response.dto';
import { ManagerTeamAttendanceQueryDto } from '../dto/manager-team-attendance-query.dto';
import { ManagerTeamQueryDto } from '../dto/manager-team-query.dto';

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
    @Optional() private readonly branchRepository?: BranchRepository,
    @Optional() private readonly teamRepository?: TeamRepository,
    @Optional() private readonly shiftRepository?: ShiftRepository,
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

  private toNamedRef(
    id: Types.ObjectId | string | null | undefined,
    nameMap: ReadonlyMap<string, string>,
  ): ManagerTeamNamedRefDto | null {
    if (!id) return null;
    const idStr = id.toString();
    const name = nameMap.get(idStr);
    return name ? { id: idStr, name } : null;
  }

  private async resolveTeamReferenceNameMaps(
    docs: ReadonlyArray<ManagerTeamRosterProjection>,
    extraDepartmentIds: ReadonlyArray<Types.ObjectId | string> = [],
  ) {
    const deptIds: Array<Types.ObjectId | string> = [...extraDepartmentIds];
    const desigIds: Array<Types.ObjectId | string> = [];
    const branchIds: Array<Types.ObjectId | string> = [];
    const teamIds: Array<Types.ObjectId | string> = [];

    for (const doc of docs) {
      if (doc.departmentId) deptIds.push(doc.departmentId);
      if (doc.designationId) desigIds.push(doc.designationId);
      if (doc.branchId) branchIds.push(doc.branchId);
      if (doc.teamId) teamIds.push(doc.teamId);
    }

    const [deptNameMap, desigNameMap, branchNameMap, teamNameMap] =
      await Promise.all([
        deptIds.length > 0 &&
        typeof this.departmentRepository?.findNamesByIds === 'function'
          ? this.departmentRepository.findNamesByIds(deptIds)
          : Promise.resolve(new Map<string, string>()),
        desigIds.length > 0 &&
        typeof this.designationRepository?.findNamesByIds === 'function'
          ? this.designationRepository.findNamesByIds(desigIds)
          : Promise.resolve(new Map<string, string>()),
        branchIds.length > 0 &&
        typeof this.branchRepository?.findNamesByIds === 'function'
          ? this.branchRepository.findNamesByIds(branchIds)
          : Promise.resolve(new Map<string, string>()),
        teamIds.length > 0 &&
        typeof this.teamRepository?.findNamesByIds === 'function'
          ? this.teamRepository.findNamesByIds(teamIds)
          : Promise.resolve(new Map<string, string>()),
      ]);

    return { deptNameMap, desigNameMap, branchNameMap, teamNameMap };
  }

  private toManagerTeamMemberItem(
    doc: ManagerTeamRosterProjection,
    maps: {
      deptNameMap: ReadonlyMap<string, string>;
      desigNameMap: ReadonlyMap<string, string>;
      branchNameMap: ReadonlyMap<string, string>;
      teamNameMap: ReadonlyMap<string, string>;
    },
  ): ManagerTeamMemberItemDto {
    const firstName = doc.firstName.trim();
    const lastName = doc.lastName.trim();
    return {
      employeeId: doc._id.toString(),
      employeeCode: doc.employeeCode,
      firstName,
      lastName,
      fullName: `${firstName} ${lastName}`.trim(),
      workEmail: doc.workEmail,
      department: this.toNamedRef(doc.departmentId, maps.deptNameMap),
      designation: this.toNamedRef(doc.designationId, maps.desigNameMap),
      branch: this.toNamedRef(doc.branchId, maps.branchNameMap),
      team: this.toNamedRef(doc.teamId, maps.teamNameMap),
      employmentStatus: doc.employmentStatus,
      employmentType: doc.employmentType,
      dateOfJoining:
        doc.dateOfJoining instanceof Date
          ? doc.dateOfJoining.toISOString()
          : new Date(doc.dateOfJoining).toISOString(),
    };
  }

  /**
   * Returns paginated, searchable direct reports strictly scoped to the authenticated
   * active manager. Allows access when the manager has at least one direct report even
   * if all direct reports are currently pending or separated.
   */
  async getMyTeam(
    actorUserId: Types.ObjectId,
    query: ManagerTeamQueryDto,
  ): Promise<ManagerTeamListResponseDto> {
    const manager = await this.resolveActiveManagerEmployee(actorUserId);
    const hasReports = await this.employeeRepository.hasDirectReports(
      manager._id,
    );

    if (!hasReports) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Manager team roster access requires at least one assigned direct report.',
        HttpStatus.FORBIDDEN,
      );
    }

    const [rosterResult, distinctDeptIds] = await Promise.all([
      this.employeeRepository.findDirectReportsPaginated(manager._id, {
        page: query.page,
        limit: query.limit,
        search: query.search,
        employmentStatus: query.employmentStatus,
        departmentId: query.departmentId,
      }),
      typeof this.employeeRepository.findDistinctDirectReportDepartmentIds ===
      'function'
        ? this.employeeRepository.findDistinctDirectReportDepartmentIds(
            manager._id,
          )
        : Promise.resolve([]),
    ]);

    const maps = await this.resolveTeamReferenceNameMaps(
      rosterResult.data,
      distinctDeptIds,
    );

    const availableDepartments: ManagerTeamNamedRefDto[] = [];
    const seenDeptIds = new Set<string>();
    for (const deptId of distinctDeptIds) {
      const idStr = deptId.toString();
      if (seenDeptIds.has(idStr)) continue;
      seenDeptIds.add(idStr);
      const name = maps.deptNameMap.get(idStr);
      if (name) {
        availableDepartments.push({ id: idStr, name });
      }
    }
    availableDepartments.sort((a, b) => a.name.localeCompare(b.name));

    return {
      items: rosterResult.data.map((doc) =>
        this.toManagerTeamMemberItem(doc, maps),
      ),
      availableDepartments,
      meta: rosterResult.meta,
    };
  }

  /**
   * Returns an allowlisted non-sensitive operational profile for a direct report
   * of the authenticated active manager. Returns 404 for nonexistent, deleted,
   * self, or cross-manager employee targets.
   */
  async getMyTeamMemberProfile(
    actorUserId: Types.ObjectId,
    targetEmployeeId: Types.ObjectId,
  ): Promise<ManagerTeamMemberProfileDto> {
    const manager = await this.resolveActiveManagerEmployee(actorUserId);
    const profileDoc =
      await this.employeeRepository.findDirectReportProfileById(
        manager._id,
        targetEmployeeId,
      );

    if (!profileDoc) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Team member not found in your direct reports.',
        HttpStatus.NOT_FOUND,
      );
    }

    const resolveShift = async (): Promise<{
      shift: ShiftLean | null;
      isDefaultFallback: boolean;
    }> => {
      if (!this.shiftRepository) {
        return { shift: null, isDefaultFallback: false };
      }
      if (profileDoc.shiftId) {
        const assigned = await this.shiftRepository.findById(
          profileDoc.shiftId,
        );
        if (assigned && !assigned.deletedAt && assigned.isActive) {
          return { shift: assigned, isDefaultFallback: false };
        }
      }
      if (typeof this.shiftRepository.findDefault === 'function') {
        const defaultShift = await this.shiftRepository.findDefault();
        if (defaultShift && !defaultShift.deletedAt && defaultShift.isActive) {
          return { shift: defaultShift, isDefaultFallback: true };
        }
      }
      return { shift: null, isDefaultFallback: false };
    };

    const [maps, resolvedShift] = await Promise.all([
      this.resolveTeamReferenceNameMaps([profileDoc]),
      resolveShift(),
    ]);

    const baseItem = this.toManagerTeamMemberItem(profileDoc, maps);
    return {
      ...baseItem,
      shift: resolvedShift.shift
        ? {
            id: resolvedShift.shift._id.toString(),
            name: resolvedShift.shift.name,
            code: resolvedShift.shift.code,
            startTime: resolvedShift.shift.startTime,
            endTime: resolvedShift.shift.endTime,
            isOvernight: Boolean(resolvedShift.shift.isOvernight),
            isDefaultFallback: resolvedShift.isDefaultFallback,
          }
        : null,
      isRemoteAllowed: Boolean(profileDoc.isRemoteAllowed),
    };
  }
}
