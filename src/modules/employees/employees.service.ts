import {
  Injectable,
  HttpStatus,
  Logger,
  Optional,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Types, Connection, ClientSession } from 'mongoose';
import { EmployeeRepository } from './repositories/employee.repository';
import { EmployeeStatusHistoryRepository } from './repositories/employee-status-history.repository';
import { DepartmentRepository } from '../departments/repositories/department.repository';
import { DesignationRepository } from '../designations/repositories/designation.repository';
import { BranchRepository } from '../branches/repositories/branch.repository';
import { TeamRepository } from '../teams/repositories/team.repository';
import { UserRepository } from '../users/repositories/user.repository';
import { RoleRepository } from '../roles/repositories/role.repository';
import { PermissionRepository } from '../permissions/repositories/permission.repository';
import {
  AuthorizationService,
  evaluateHrDirectoryAccess,
} from '../authorization/authorization.service';
import type { AuthenticatedUser } from '../auth/types/auth-request.type';
import {
  CRM_MODULES,
  HRMS_OFFBOARDING_MODULES,
  PermissionKeys,
} from '../permissions/constants/permission.constant';
import { SystemRole } from '../roles/constants/role.constant';
import {
  AuditLogsService,
  CreateAuditLogParams,
} from '../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant';
import {
  ActiveEmploymentStatuses,
  EMPLOYEE_CODE_MAX_LENGTH,
  EMPLOYEE_CODE_REGEX,
  EMPLOYEE_CODE_VALIDATION_MESSAGE,
  EmploymentStatus,
  EssSelfServiceAllowedStatuses,
  normalizeEmployeeCode,
} from './constants/employee.constant';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { UpdateEmploymentStatusDto } from './dto/update-employment-status.dto';
import { ListEmployeesQueryDto } from './dto/list-employees-query.dto';
import {
  EmployeeLookupPurpose,
  LookupEmployeesQueryDto,
} from './dto/lookup-employees-query.dto';
import { EmployeeLookupItemDto } from './dto/employee-lookup-response.dto';
import { buildPaginationMeta } from '../../common/pagination/pagination.util';
import { GetEmployeeStatusHistoryQueryDto } from './dto/get-employee-status-history-query.dto';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { EmployeeMapper, EmployeeResponse } from './mappers/employee.mapper';
import { getChangedFields } from '../../common/utils/change-detection.util';
import { ClientMetadata } from '../../common/types/client-metadata.type';
import { PaginatedResult } from '../../common/pagination/types/pagination.types';
import { InvitationTokenRepository } from './repositories/invitation-token.repository';
import { InvitationEmailService } from './services/invitation-email.service';
import { TokenUtil } from '../../common/utils/crypto/token.util';
import {
  InvitationTokenStatus,
  OnboardingStatus,
  INVITATION_TOKEN_EXPIRY_DAYS,
} from './constants/onboarding.constant';
import {
  InviteEmployeeResponseDto,
  RevokeInviteResponseDto,
} from './dto/invite-employee-response.dto';
import { OwnEmployeeProfileResponseDto } from './dto/own-employee-profile-response.dto';
import { SubmitBankDetailsDto } from './dto/submit-bank-details.dto';
import { MaskedBankDetailsResponseDto } from './dto/onboarding-details-response.dto';
import { maskAccountNumber } from '../../common/utils/masking.util';
import {
  normalizeBankDetailsInput,
  toMaskedBankDetailsResponse,
} from './utils/bank-details.util';
import { SessionRepository } from '../auth/repositories/session.repository';
import { EmployeeTransferHistoryRepository } from './repositories/employee-transfer-history.repository';
import { TransferEmployeeDto } from './dto/transfer-employee.dto';
import { ReassignDirectReportsDto } from './dto/reassign-direct-reports.dto';
import { UserStatus } from '../users/constants/user-status.constant';
import { RedisService } from '../../common/redis/redis.service';
import { DASHBOARD_DEALS_EPOCH_KEY } from '../dashboard/constants/dashboard-cache.constant';
import { DataScopeService } from '../dashboard/services/data-scope.service';
import { DashboardCacheService } from '../dashboard/services/dashboard-cache.service';
import {
  type DataScope,
  isUnrestrictedOrgScope,
} from '../dashboard/types/data-scope.types';
import { PayrollPeriodRepository } from '../payroll-periods/repositories/payroll-period.repository';
import { PayrollPeriodStatus } from '../payroll-periods/constants/payroll-period.constant';
import { ATTENDANCE_CONSTANTS } from '../attendance/constants/attendance.constant';
import { AttendanceCalculationUtil } from '../attendance/utils/attendance-calculation.util';
import { evaluateEmployeePayrollPeriodEligibility } from './utils/payroll-eligibility.util';

const SALES_ROLE_RANK: Readonly<Record<string, number>> = {
  [SystemRole.SALES_EXECUTIVE]: 1,
  [SystemRole.SALES_MANAGER]: 2,
  [SystemRole.SALES_HEAD]: 3,
  [SystemRole.BUSINESS_HEAD]: 4,
};

@Injectable()
export class EmployeesService {
  private readonly logger = new Logger(EmployeesService.name);

  constructor(
    private readonly employeeRepository: EmployeeRepository,
    private readonly employeeStatusHistoryRepository: EmployeeStatusHistoryRepository,
    private readonly departmentRepository: DepartmentRepository,
    private readonly designationRepository: DesignationRepository,
    private readonly branchRepository: BranchRepository,
    private readonly teamRepository: TeamRepository,
    private readonly userRepository: UserRepository,
    private readonly roleRepository: RoleRepository,
    private readonly permissionRepository: PermissionRepository,
    private readonly auditLogsService: AuditLogsService,
    private readonly invitationTokenRepository: InvitationTokenRepository,
    private readonly invitationEmailService: InvitationEmailService,
    @InjectConnection() private readonly connection: Connection,
    @Optional()
    private readonly authorizationService?: AuthorizationService,
    @Optional()
    private readonly sessionRepository?: SessionRepository,
    @Optional()
    private readonly employeeTransferHistoryRepository?: EmployeeTransferHistoryRepository,
    @Optional()
    private readonly redisService?: RedisService,
    @Optional()
    private readonly dataScopeService?: DataScopeService,
    @Optional()
    private readonly dashboardCacheService?: DashboardCacheService,
    @Optional()
    @Inject(forwardRef(() => PayrollPeriodRepository))
    private readonly payrollPeriodRepository?: PayrollPeriodRepository,
  ) {}

  private async bumpAnalyticsEpoch(): Promise<void> {
    if (this.dashboardCacheService) {
      await this.dashboardCacheService.bumpDealsEpoch();
      return;
    }
    if (!this.redisService) return;
    try {
      await this.redisService.incr(DASHBOARD_DEALS_EPOCH_KEY);
    } catch {
      // Fail-open analytics cache epoch invalidation
    }
  }

  private async resolveHierarchyScope(
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<DataScope | null> {
    if (!this.dataScopeService) {
      return null;
    }
    let actorRoleIds = metadata.actorRoleIds;
    if (!actorRoleIds) {
      const actorUser = await this.userRepository.findById(actorId);
      actorRoleIds = actorUser?.roleIds ?? [];
    }
    return this.dataScopeService.resolveCallerDataScope({
      userId: actorId,
      roleIds: actorRoleIds,
      sessionId: new Types.ObjectId(),
    });
  }

  private async isEmployeeReportingUnderScopeUsers(
    employee: {
      userId?: Types.ObjectId | null;
      reportingManagerId?: Types.ObjectId | null;
    },
    allowedUserIds: Set<string>,
  ): Promise<boolean> {
    if (employee.userId && allowedUserIds.has(employee.userId.toString())) {
      return true;
    }
    let currentMgrId = employee.reportingManagerId ?? null;
    const visited = new Set<string>();
    for (let depth = 0; depth < 20 && currentMgrId; depth++) {
      const mgrIdStr = currentMgrId.toString();
      if (visited.has(mgrIdStr)) {
        break;
      }
      visited.add(mgrIdStr);
      const mgr = await this.employeeRepository.findById(currentMgrId);
      if (!mgr || mgr.deletedAt) {
        break;
      }
      if (mgr.userId && allowedUserIds.has(mgr.userId.toString())) {
        return true;
      }
      currentMgrId = mgr.reportingManagerId ?? null;
    }
    return false;
  }

  private async resolveSalesProfile(
    userId?: Types.ObjectId | null,
    overrideRoleIds?: Types.ObjectId[],
  ): Promise<{
    isUserActive: boolean;
    maxSalesRank: number | null;
    roleKeys: Set<string>;
    roleIds: Types.ObjectId[];
  }> {
    let isUserActive = true;
    let roleIds: Types.ObjectId[] = overrideRoleIds ? [...overrideRoleIds] : [];

    if (!overrideRoleIds && userId) {
      const user = await this.userRepository.findById(userId);
      if (user === null) {
        isUserActive = false;
      } else if (user !== undefined) {
        isUserActive = user.status === UserStatus.ACTIVE;
        roleIds = user.roleIds ?? [];
      }
    }

    if (roleIds.length === 0) {
      return {
        isUserActive,
        maxSalesRank: null,
        roleKeys: new Set<string>(),
        roleIds: [],
      };
    }

    const roles =
      typeof this.roleRepository?.findByIds === 'function'
        ? await this.roleRepository.findByIds(roleIds)
        : undefined;
    const roleList = Array.isArray(roles) ? roles : [];
    const roleKeys = new Set<string>();
    let maxSalesRank: number | null = null;

    for (const role of roleList) {
      const key = role.key?.toLowerCase();
      if (!key) continue;
      roleKeys.add(key);
      const rank = SALES_ROLE_RANK[key];
      if (
        rank !== undefined &&
        (maxSalesRank === null || rank > maxSalesRank)
      ) {
        maxSalesRank = rank;
      }
    }

    return { isUserActive, maxSalesRank, roleKeys, roleIds };
  }

  private async assertBranchTransferAllowedByPayroll(
    employeeBefore: {
      employeeCode: string;
      branchId: Types.ObjectId;
      deletedAt?: Date | null;
      employmentStatus: EmploymentStatus;
      dateOfJoining?: Date | null;
      lastWorkingDate?: Date | null;
      terminationDate?: Date | null;
    },
    session: ClientSession,
  ): Promise<void> {
    if (!this.payrollPeriodRepository) {
      return;
    }

    const now = new Date();
    // Pad by -2 days in UTC so we avoid an extra branch DB lookup when no candidate periods exist
    const paddedDateStr = new Date(now.getTime() - 2 * 86_400_000)
      .toISOString()
      .slice(0, 10);

    const [candidateLockedPeriods, candidateCompletedPeriods] =
      await Promise.all([
        typeof this.payrollPeriodRepository
          .findLockedPeriodsForEmployeeMutation === 'function'
          ? this.payrollPeriodRepository.findLockedPeriodsForEmployeeMutation(
              paddedDateStr,
              session,
            )
          : typeof this.payrollPeriodRepository.findLockedOverlappingPeriod ===
              'function'
            ? (async () => {
                const utcToday = now.toISOString().slice(0, 10);
                const single =
                  await this.payrollPeriodRepository!.findLockedOverlappingPeriod(
                    utcToday,
                    utcToday,
                    session,
                  );
                return single ? [single] : [];
              })()
            : Promise.resolve([]),
        typeof this.payrollPeriodRepository.findCompletedPeriods === 'function'
          ? this.payrollPeriodRepository.findCompletedPeriods(session)
          : Promise.resolve([]),
      ]);

    if (
      candidateLockedPeriods.length === 0 &&
      candidateCompletedPeriods.length === 0
    ) {
      return;
    }

    const currentBranch = employeeBefore.branchId
      ? await this.branchRepository.findById(employeeBefore.branchId, session)
      : null;
    const branchTimezone =
      currentBranch?.timezone?.trim() || ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;
    const transferDateStr = AttendanceCalculationUtil.getAttendanceDateString(
      now,
      branchTimezone,
    );

    for (const period of candidateLockedPeriods) {
      const periodStartStr = period.startDate.toISOString().slice(0, 10);
      const periodEndStr = period.endDate.toISOString().slice(0, 10);
      // Skip FINALIZED periods whose endDate precedes transferDateStr in the employee's branch timezone
      if (
        period.status !== PayrollPeriodStatus.APPROVED &&
        periodEndStr < transferDateStr
      ) {
        continue;
      }
      const decision = evaluateEmployeePayrollPeriodEligibility(
        employeeBefore,
        periodStartStr,
        periodEndStr,
        branchTimezone,
      );
      if (decision.eligible) {
        throw new AppError(
          ErrorCode.CONCURRENT_MODIFICATION,
          `Cannot change branch for employee '${employeeBefore.employeeCode}': branch transfer overlaps ${period.status} payroll period '${period.periodCode}' (${periodStartStr} to ${periodEndStr}). Branch transfers are blocked while an affected payroll period is ${period.status}.`,
          HttpStatus.CONFLICT,
        );
      }
    }

    if (
      typeof this.payrollPeriodRepository.lockCompletedPeriodById === 'function'
    ) {
      for (const period of candidateCompletedPeriods) {
        const periodStartStr = period.startDate.toISOString().slice(0, 10);
        const periodEndStr = period.endDate.toISOString().slice(0, 10);
        const decision = evaluateEmployeePayrollPeriodEligibility(
          employeeBefore,
          periodStartStr,
          periodEndStr,
          branchTimezone,
        );
        if (decision.eligible) {
          const locked =
            await this.payrollPeriodRepository.lockCompletedPeriodById(
              period._id,
              session,
            );
          if (!locked) {
            throw new AppError(
              ErrorCode.CONCURRENT_MODIFICATION,
              `Cannot change branch for employee '${employeeBefore.employeeCode}': payroll period '${period.periodCode}' was modified concurrently. Please retry.`,
              HttpStatus.CONFLICT,
            );
          }
        }
      }
    }
  }

  private async lockOrFindActive<T extends { isActive: boolean }>(
    repo: {
      findById: (
        id: Types.ObjectId,
        session?: ClientSession,
      ) => Promise<T | null>;
      lockActiveById?: (
        id: Types.ObjectId,
        session: ClientSession,
      ) => Promise<T | null>;
    },
    id: Types.ObjectId,
    session?: ClientSession,
  ): Promise<T | null> {
    if (session && typeof repo.lockActiveById === 'function') {
      return repo.lockActiveById(id, session);
    }
    return repo.findById(id, session);
  }

  private async validateRelationships(
    departmentId: Types.ObjectId,
    designationId: Types.ObjectId,
    branchId: Types.ObjectId,
    teamId?: Types.ObjectId | null,
    reportingManagerId?: Types.ObjectId | null,
    employeeId?: Types.ObjectId,
    options?: {
      employeeUserId?: Types.ObjectId | null;
      employeeRoleIds?: Types.ObjectId[];
      checkDepartment?: boolean;
      checkDesignation?: boolean;
      checkBranch?: boolean;
      checkTeam?: boolean;
      checkTeamDepartmentMatch?: boolean;
      checkManager?: boolean;
      session?: ClientSession;
    },
  ): Promise<void> {
    const checkDepartment = options?.checkDepartment ?? true;
    const checkDesignation = options?.checkDesignation ?? true;
    const checkBranch = options?.checkBranch ?? true;
    const checkTeam = options?.checkTeam ?? true;
    const checkTeamDepartmentMatch =
      options?.checkTeamDepartmentMatch ?? checkTeam;
    const checkManager = options?.checkManager ?? true;
    const session = options?.session;

    if (checkDepartment) {
      const department = await this.lockOrFindActive(
        this.departmentRepository,
        departmentId,
        session,
      );
      if (!department || !department.isActive) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Department not found or inactive',
          HttpStatus.NOT_FOUND,
        );
      }
    }

    if (checkDesignation) {
      const designation = await this.lockOrFindActive(
        this.designationRepository,
        designationId,
        session,
      );
      if (!designation || !designation.isActive) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Designation not found or inactive',
          HttpStatus.NOT_FOUND,
        );
      }
    }

    if (checkBranch) {
      const branch = await this.lockOrFindActive(
        this.branchRepository,
        branchId,
        session,
      );
      if (!branch || !branch.isActive) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Branch not found or inactive',
          HttpStatus.NOT_FOUND,
        );
      }
    }

    if (teamId && (checkTeam || checkTeamDepartmentMatch)) {
      const team = checkTeam
        ? await this.lockOrFindActive(this.teamRepository, teamId, session)
        : await this.teamRepository.findById(teamId, session);
      if (!team || (checkTeam && !team.isActive)) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Team not found or inactive',
          HttpStatus.NOT_FOUND,
        );
      }
      if (!team.departmentId.equals(departmentId)) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Team does not belong to the selected department',
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    if (checkManager && reportingManagerId) {
      await this.validateReportingManager(reportingManagerId, employeeId, {
        employeeDepartmentId: departmentId,
        employeeUserId: options?.employeeUserId,
        employeeRoleIds: options?.employeeRoleIds,
        session,
      });
    }
  }

  private async validateReportingManager(
    managerId: Types.ObjectId,
    employeeId?: Types.ObjectId,
    options?: {
      employeeDepartmentId?: Types.ObjectId;
      employeeUserId?: Types.ObjectId | null;
      employeeRoleIds?: Types.ObjectId[];
      session?: ClientSession;
    },
  ): Promise<void> {
    const session = options?.session;
    if (employeeId && managerId.equals(employeeId)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Employee cannot report to themselves',
        HttpStatus.BAD_REQUEST,
      );
    }

    const manager = await this.employeeRepository.findById(managerId, session);
    if (
      !manager ||
      manager.deletedAt ||
      !ActiveEmploymentStatuses.includes(manager.employmentStatus)
    ) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Reporting manager not found or inactive',
        HttpStatus.NOT_FOUND,
      );
    }

    const mgrProfile = await this.resolveSalesProfile(manager.userId ?? null);
    if (!mgrProfile.isUserActive) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Reporting manager user account is inactive or locked',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Cycle detection across unlimited hierarchy depth
    if (employeeId) {
      let currentManagerId = manager.reportingManagerId;
      const visited = new Set<string>([
        employeeId.toString(),
        managerId.toString(),
      ]);

      while (currentManagerId) {
        if (currentManagerId.equals(employeeId)) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Circular reporting hierarchy detected',
            HttpStatus.BAD_REQUEST,
          );
        }

        const currentManager = await this.employeeRepository.findById(
          currentManagerId,
          session,
        );
        if (!currentManager) break;

        if (visited.has(currentManager._id.toString())) break;
        visited.add(currentManager._id.toString());

        currentManagerId = currentManager.reportingManagerId;
      }
    }

    // Sales hierarchy rank and department consistency enforcement
    if (options?.employeeUserId || options?.employeeRoleIds) {
      const subProfile = await this.resolveSalesProfile(
        options.employeeUserId ?? null,
        options.employeeRoleIds,
      );
      if (subProfile.maxSalesRank !== null) {
        const mgrIsOrgLeader =
          mgrProfile.roleKeys.has(SystemRole.SUPER_ADMIN) ||
          mgrProfile.roleKeys.has(SystemRole.ADMIN);

        if (mgrIsOrgLeader) {
          // Super Admin / Organization Admin leaders may supervise any sales tier across departments
        } else if (mgrProfile.maxSalesRank !== null) {
          if (mgrProfile.maxSalesRank <= subProfile.maxSalesRank) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              'Reporting manager must hold a higher Sales Hierarchy role than the employee',
              HttpStatus.BAD_REQUEST,
            );
          }
        } else {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Sales hierarchy employees must report to a higher Sales leadership role or Organization Admin',
            HttpStatus.BAD_REQUEST,
          );
        }

        if (
          options.employeeDepartmentId &&
          manager.departmentId &&
          mgrProfile.maxSalesRank !== null &&
          mgrProfile.maxSalesRank < SALES_ROLE_RANK[SystemRole.BUSINESS_HEAD] &&
          !mgrIsOrgLeader &&
          !manager.departmentId.equals(options.employeeDepartmentId)
        ) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Sales reporting manager below Business Head must belong to the same department',
            HttpStatus.BAD_REQUEST,
          );
        }
      }
    }
  }

  private resolveRequiredEmployeeCode(rawCode: unknown): string {
    if (rawCode === undefined || rawCode === null) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Employee code is required',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (typeof rawCode !== 'string') {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Employee code must be a string',
        HttpStatus.BAD_REQUEST,
      );
    }
    const normalized = normalizeEmployeeCode(rawCode);
    if (normalized === '') {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Employee code is required',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (
      normalized.length > EMPLOYEE_CODE_MAX_LENGTH ||
      !EMPLOYEE_CODE_REGEX.test(normalized)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        EMPLOYEE_CODE_VALIDATION_MESSAGE,
        HttpStatus.BAD_REQUEST,
      );
    }
    return normalized;
  }

  private extractMongoDuplicateKeyField(
    err: unknown,
  ): 'employeeCode' | 'workEmail' | null {
    if (!err || typeof err !== 'object') {
      return null;
    }
    const candidate = err as {
      code?: unknown;
      keyPattern?: Record<string, unknown>;
      keyValue?: Record<string, unknown>;
      message?: unknown;
      errorResponse?: {
        code?: unknown;
        keyPattern?: Record<string, unknown>;
        keyValue?: Record<string, unknown>;
        errmsg?: unknown;
      };
      cause?: unknown;
    };
    const isDuplicate =
      candidate.code === 11000 ||
      candidate.errorResponse?.code === 11000 ||
      (typeof candidate.message === 'string' &&
        candidate.message.includes('E11000'));

    if (!isDuplicate) {
      return candidate.cause
        ? this.extractMongoDuplicateKeyField(candidate.cause)
        : null;
    }

    const keyPattern =
      candidate.keyPattern ?? candidate.errorResponse?.keyPattern ?? {};
    const keyValue =
      candidate.keyValue ?? candidate.errorResponse?.keyValue ?? {};
    const msg =
      typeof candidate.message === 'string'
        ? candidate.message
        : typeof candidate.errorResponse?.errmsg === 'string'
          ? candidate.errorResponse.errmsg
          : '';

    if (
      'employeeCode' in keyPattern ||
      'employeeCode' in keyValue ||
      msg.includes('uq_employees_code') ||
      msg.includes('employeeCode')
    ) {
      return 'employeeCode';
    }
    if (
      'workEmail' in keyPattern ||
      'workEmail' in keyValue ||
      msg.includes('uq_employees_work_email_active') ||
      msg.includes('workEmail')
    ) {
      return 'workEmail';
    }
    return null;
  }

  async create(
    dto: CreateEmployeeDto,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<EmployeeResponse> {
    const employeeCode = this.resolveRequiredEmployeeCode(dto.employeeCode);

    const existingEmail = await this.employeeRepository.findByWorkEmail(
      dto.workEmail,
    );
    if (existingEmail) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        'Work email already exists',
        HttpStatus.CONFLICT,
      );
    }

    let result: EmployeeResponse | undefined;
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        await this.validateRelationships(
          new Types.ObjectId(dto.departmentId),
          new Types.ObjectId(dto.designationId),
          new Types.ObjectId(dto.branchId),
          dto.teamId ? new Types.ObjectId(dto.teamId) : null,
          dto.reportingManagerId
            ? new Types.ObjectId(dto.reportingManagerId)
            : null,
          undefined,
          { session: txSession },
        );

        const existingCode = await this.employeeRepository.findByCode(
          employeeCode,
          undefined,
          txSession,
        );
        if (existingCode) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Employee code already exists',
            HttpStatus.CONFLICT,
          );
        }

        const createData = EmployeeMapper.toCreateData(dto);
        createData.employeeCode = employeeCode;
        createData.createdBy = actorId;
        createData.updatedBy = actorId;

        const employee = await this.employeeRepository.create(
          createData,
          txSession,
        );

        const auditLogData = {
          action: AuditAction.EMPLOYEE_CREATED,
          targetModel: AuditTargetModel.EMPLOYEE,
          targetId: employee._id,
          actorId,
          details: { after: EmployeeMapper.toResponse(employee) },
          ipAddress: metadata.ipAddress,
          userAgent: metadata.userAgent,
        };

        await this.auditLogsService.createAuditLog(auditLogData, txSession);

        result = EmployeeMapper.toResponse(employee);
      });
    } catch (err: unknown) {
      const duplicateField = this.extractMongoDuplicateKeyField(err);
      if (duplicateField === 'workEmail') {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Work email already exists',
          HttpStatus.CONFLICT,
        );
      }
      if (duplicateField === 'employeeCode') {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Employee code already exists',
          HttpStatus.CONFLICT,
        );
      }
      throw err;
    } finally {
      await session.endSession();
    }

    if (dto.reportingManagerId || dto.teamId) {
      await this.bumpAnalyticsEpoch();
    }

    return result!;
  }

  private async assertEssSelfServiceAccess(
    userId: Types.ObjectId,
    roleIds?: Types.ObjectId[],
  ): Promise<void> {
    if (!this.authorizationService) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'HRMS authorization service unavailable.',
        HttpStatus.FORBIDDEN,
      );
    }

    const access = roleIds
      ? await this.authorizationService.resolveUserModuleAccess(roleIds)
      : await this.authorizationService.resolveUserModuleAccessByUserId(userId);

    if (!access?.hasHrmsAccess) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'HRMS module access is required for employee self-service.',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  async getOwnProfile(
    userId: Types.ObjectId,
    roleIds?: Types.ObjectId[],
  ): Promise<OwnEmployeeProfileResponseDto> {
    await this.assertEssSelfServiceAccess(userId, roleIds);

    const employee = await this.employeeRepository.findByUserId(userId);
    if (!employee) {
      const deletedEmployee =
        typeof this.employeeRepository.findSoftDeletedByUserId === 'function'
          ? await this.employeeRepository.findSoftDeletedByUserId(userId)
          : null;

      if (deletedEmployee) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Employee self-service access is not permitted because your linked employee record has been deleted.',
          HttpStatus.FORBIDDEN,
        );
      }

      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'No linked employee profile found for user',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!EssSelfServiceAllowedStatuses.includes(employee.employmentStatus)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Employee self-service access is not permitted for employees with employment status '${String(employee.employmentStatus)}'.`,
        HttpStatus.FORBIDDEN,
      );
    }

    const canManageTeam = ActiveEmploymentStatuses.includes(
      employee.employmentStatus,
    );

    const [dept, designation, branch, manager, hasDirectReports] =
      await Promise.all([
        employee.departmentId
          ? this.departmentRepository.findById(employee.departmentId)
          : Promise.resolve(null),
        employee.designationId
          ? this.designationRepository.findById(employee.designationId)
          : Promise.resolve(null),
        employee.branchId
          ? this.branchRepository.findById(employee.branchId)
          : Promise.resolve(null),
        employee.reportingManagerId
          ? this.employeeRepository.findById(employee.reportingManagerId)
          : Promise.resolve(null),
        canManageTeam &&
        typeof this.employeeRepository.hasActiveDirectReports === 'function'
          ? this.employeeRepository.hasActiveDirectReports(employee._id)
          : Promise.resolve(false),
      ]);

    const activeDept = dept && !dept.deletedAt ? dept : null;
    const activeDesignation =
      designation && !designation.deletedAt ? designation : null;
    const activeBranch = branch && !branch.deletedAt ? branch : null;
    const activeManager = manager && !manager.deletedAt ? manager : null;

    return {
      id: employee._id.toString(),
      employeeCode: employee.employeeCode,
      firstName: employee.firstName,
      lastName: employee.lastName,
      workEmail: employee.workEmail,
      phoneNumber: employee.phoneNumber ?? null,
      dateOfBirth: employee.dateOfBirth ?? null,
      gender: employee.gender ?? null,
      address: employee.address ?? null,
      dateOfJoining: employee.dateOfJoining,
      department:
        activeDept && employee.departmentId
          ? { id: employee.departmentId.toString(), name: activeDept.name }
          : null,
      departmentName: activeDept?.name ?? null,
      designation:
        activeDesignation && employee.designationId
          ? {
              id: employee.designationId.toString(),
              name: activeDesignation.name,
            }
          : null,
      designationName: activeDesignation?.name ?? null,
      branch:
        activeBranch && employee.branchId
          ? { id: employee.branchId.toString(), name: activeBranch.name }
          : null,
      branchName: activeBranch?.name ?? null,
      reportingManager:
        activeManager && employee.reportingManagerId
          ? {
              id: employee.reportingManagerId.toString(),
              name: `${activeManager.firstName} ${activeManager.lastName}`.trim(),
            }
          : null,
      reportingManagerName: activeManager
        ? `${activeManager.firstName} ${activeManager.lastName}`.trim()
        : null,
      employmentType: employee.employmentType,
      employmentStatus: employee.employmentStatus,
      isRemoteAllowed: Boolean(employee.isRemoteAllowed),
      hasDirectReports: Boolean(hasDirectReports),
      onboardingStatus: employee.onboardingStatus ?? null,
      emergencyContact: employee.emergencyContact
        ? {
            name: employee.emergencyContact.name,
            relationship: employee.emergencyContact.relationship,
            phoneNumber: employee.emergencyContact.phoneNumber,
          }
        : null,
    };
  }

  /**
   * Returns direct-report headcount breakdown for an authenticated manager employee,
   * distinguishing all non-deleted direct reports from operationally active team members.
   */
  async getDirectReportOverview(
    managerEmployeeId: Types.ObjectId | string,
  ): Promise<{
    totalDirectReports: number;
    activeTeamMembers: number;
    pendingApprovalEmployees: number;
    separatedEmployees: number;
  }> {
    if (typeof this.employeeRepository.getDirectReportOverview === 'function') {
      return this.employeeRepository.getDirectReportOverview(managerEmployeeId);
    }

    const managerIdStr = managerEmployeeId.toString();
    const rows =
      typeof this.employeeRepository.findByReportingManager === 'function'
        ? await this.employeeRepository.findByReportingManager(
            managerEmployeeId,
          )
        : [];

    let totalDirectReports = 0;
    let activeTeamMembers = 0;
    let pendingApprovalEmployees = 0;
    let separatedEmployees = 0;

    for (const emp of rows) {
      if (emp.deletedAt || emp._id.toString() === managerIdStr) continue;
      totalDirectReports += 1;
      if (ActiveEmploymentStatuses.includes(emp.employmentStatus)) {
        activeTeamMembers += 1;
      } else if (emp.employmentStatus === EmploymentStatus.PENDING_APPROVAL) {
        pendingApprovalEmployees += 1;
      } else if (
        emp.employmentStatus === EmploymentStatus.RESIGNED ||
        emp.employmentStatus === EmploymentStatus.TERMINATED
      ) {
        separatedEmployees += 1;
      }
    }

    return {
      totalDirectReports,
      activeTeamMembers,
      pendingApprovalEmployees,
      separatedEmployees,
    };
  }

  async getById(
    id: Types.ObjectId,
    actor?: AuthenticatedUser,
  ): Promise<EmployeeResponse> {
    if (actor) {
      await this.assertHrDirectoryAccessForActor(actor);
    }
    const employee = await this.employeeRepository.findById(id);
    if (!employee) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return EmployeeMapper.toResponse(employee);
  }

  async getBankDetails(
    id: Types.ObjectId,
    actor?: AuthenticatedUser,
  ): Promise<MaskedBankDetailsResponseDto | null> {
    if (actor) {
      await this.assertHrDirectoryAccessForActor(actor);
    }
    const employee = await this.employeeRepository.findById(id);
    if (!employee) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return toMaskedBankDetailsResponse(employee.bankDetails);
  }

  async updateBankDetails(
    id: Types.ObjectId,
    dto: SubmitBankDetailsDto,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<MaskedBankDetailsResponseDto> {
    const employeeBefore = await this.employeeRepository.findById(id);
    if (!employeeBefore) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const bankDetails = normalizeBankDetailsInput(dto);
    const session = await this.connection.startSession();
    let updatedMasked: MaskedBankDetailsResponseDto | null = null;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const updatedEmployee = await this.employeeRepository.updateById(
          id,
          {
            bankDetails,
            'onboardingChecklist.bankDetailsSubmitted': true,
            updatedBy: actorId,
            updatedAt: new Date(),
          },
          txSession,
        );

        if (!updatedEmployee) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Employee not found',
            HttpStatus.NOT_FOUND,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.EMPLOYEE_UPDATED,
            targetModel: AuditTargetModel.EMPLOYEE,
            targetId: updatedEmployee._id,
            details: {
              reason: 'ADMIN_BANK_DETAILS_UPDATED',
              accountHolderName: bankDetails.accountHolderName,
              bankName: bankDetails.bankName,
              branchName: bankDetails.branchName ?? null,
              ifscCode: bankDetails.ifscCode,
              maskedAccountNumber: maskAccountNumber(bankDetails.accountNumber),
              previousBankName: employeeBefore.bankDetails?.bankName ?? null,
              previousMaskedAccountNumber: employeeBefore.bankDetails
                ?.accountNumber
                ? maskAccountNumber(employeeBefore.bankDetails.accountNumber)
                : null,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );

        updatedMasked = toMaskedBankDetailsResponse(
          updatedEmployee.bankDetails,
        );
      });
    } finally {
      await session.endSession();
    }

    if (!updatedMasked) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Failed to update employee bank details',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    return updatedMasked;
  }

  async list(
    query: ListEmployeesQueryDto,
    actor?: AuthenticatedUser,
  ): Promise<PaginatedResult<EmployeeResponse>> {
    if (actor) {
      await this.assertHrDirectoryAccessForActor(actor);
    }
    if (query.joiningDateFrom && query.joiningDateTo) {
      const from = new Date(query.joiningDateFrom);
      const to = new Date(query.joiningDateTo);
      if (
        !Number.isNaN(from.getTime()) &&
        !Number.isNaN(to.getTime()) &&
        from.getTime() > to.getTime()
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'joiningDateFrom cannot be later than joiningDateTo',
          HttpStatus.BAD_REQUEST,
        );
      }
    }
    const result = await this.employeeRepository.findList(query);
    return {
      data: result.data.map((e) => EmployeeMapper.toResponse(e)),
      meta: result.meta,
    };
  }

  async lookup(
    query: LookupEmployeesQueryDto,
  ): Promise<PaginatedResult<EmployeeLookupItemDto>> {
    const result = await this.employeeRepository.findLookup(query);
    return {
      data: result.data.map((e) => EmployeeMapper.toLookupResponse(e)),
      meta: result.meta,
    };
  }

  async assertHrDirectoryAccessForActor(
    actor: AuthenticatedUser,
  ): Promise<void> {
    const access = await this.getActorPermissionSet(
      actor.userId,
      actor.roleIds,
    );
    if (!access.hasHrDirectoryAccess) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'HR employee directory access is restricted to authorized HR personnel',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private async getActorPermissionSet(
    actorId: Types.ObjectId,
    roleIds?: Types.ObjectId[],
  ): Promise<{
    isSuperAdmin: boolean;
    permissions: Set<string>;
    roleKeys: string[];
    roleIds: Types.ObjectId[];
    hasHrDirectoryAccess: boolean;
  }> {
    let effectiveRoleIds = roleIds;
    if (!effectiveRoleIds || effectiveRoleIds.length === 0) {
      const user = await this.userRepository.findById(actorId);
      effectiveRoleIds = user?.roleIds ?? [];
    }

    if (this.authorizationService) {
      const ctx =
        await this.authorizationService.resolveUserAuthContext(
          effectiveRoleIds,
        );
      const isSuperAdmin = ctx.permissions.includes('*');
      const permissions = new Set(ctx.permissions);
      const roleKeys = ctx.roles.map((r) => r.key);
      return {
        isSuperAdmin,
        permissions,
        roleKeys,
        roleIds: effectiveRoleIds,
        hasHrDirectoryAccess:
          isSuperAdmin ||
          evaluateHrDirectoryAccess({
            permissions,
            hasCrmAccess: ctx.access.hasCrmAccess,
          }),
      };
    }

    if (!effectiveRoleIds.length) {
      return {
        isSuperAdmin: false,
        permissions: new Set<string>(),
        roleKeys: [],
        roleIds: [],
        hasHrDirectoryAccess: false,
      };
    }

    const activeRoles =
      await this.roleRepository.findActiveByIds(effectiveRoleIds);
    const roleKeys = activeRoles.map((r) => r.key);
    const isSuperAdmin = activeRoles.some(
      (role) => role.key === (SystemRole.SUPER_ADMIN as string),
    );
    if (isSuperAdmin) {
      return {
        isSuperAdmin: true,
        permissions: new Set<string>(['*']),
        roleKeys,
        roleIds: effectiveRoleIds,
        hasHrDirectoryAccess: true,
      };
    }

    const permissionIds = Array.from(
      new Set(
        activeRoles.flatMap((role) =>
          (role.permissionIds ?? []).map((id) => id.toString()),
        ),
      ),
    ).map((id) => new Types.ObjectId(id));

    if (!permissionIds.length) {
      return {
        isSuperAdmin: false,
        permissions: new Set<string>(),
        roleKeys,
        roleIds: effectiveRoleIds,
        hasHrDirectoryAccess: false,
      };
    }

    const activePermissions =
      await this.permissionRepository.findActiveByIds(permissionIds);
    const permissions = new Set(
      activePermissions
        .map((p) => p.key)
        .filter((k): k is string => Boolean(k)),
    );
    const hasCrmAccess = activePermissions.some((p) =>
      CRM_MODULES.has(p.module),
    );
    return {
      isSuperAdmin: false,
      permissions,
      roleKeys,
      roleIds: effectiveRoleIds,
      hasHrDirectoryAccess: evaluateHrDirectoryAccess({
        permissions,
        hasCrmAccess,
      }),
    };
  }

  /**
   * Least-privilege employee lookup enforcing per-workflow permissions,
   * linking separation, team vs org scope, and field minimization.
   */
  async lookupForActor(
    actorId: Types.ObjectId,
    roleIds: Types.ObjectId[] | undefined,
    query: LookupEmployeesQueryDto,
  ): Promise<PaginatedResult<EmployeeLookupItemDto>> {
    const {
      isSuperAdmin,
      permissions,
      roleIds: effectiveRoleIds,
      hasHrDirectoryAccess,
    } = await this.getActorPermissionSet(actorId, roleIds);
    const has = (key: string) => isSuperAdmin || permissions.has(key);
    const hasAny = (keys: readonly string[]) => keys.some(has);

    const purpose = query.purpose ?? EmployeeLookupPurpose.DIRECTORY;
    const canViewHrEmployees =
      has(PermissionKeys.EMPLOYEES_VIEW) && hasHrDirectoryAccess;
    const canAssignEmployees = has(PermissionKeys.EMPLOYEES_ASSIGN);

    if (query.unlinkedOnly === true && !canAssignEmployees) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permission to list unlinked employees',
        HttpStatus.FORBIDDEN,
      );
    }

    let includeWorkEmail = canViewHrEmployees;
    let reportingManagerId: Types.ObjectId | undefined;
    let allowedUserIds: Types.ObjectId[] | undefined;
    let requiresTeamScope = false;
    let includeShiftId = false;

    switch (purpose) {
      case EmployeeLookupPurpose.DIRECTORY: {
        if (!canViewHrEmployees) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permission for directory employee lookup',
            HttpStatus.FORBIDDEN,
          );
        }
        break;
      }

      case EmployeeLookupPurpose.LINKING: {
        if (!canAssignEmployees) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permission to lookup employees for user linking',
            HttpStatus.FORBIDDEN,
          );
        }
        includeWorkEmail = true;
        break;
      }

      case EmployeeLookupPurpose.ATTENDANCE: {
        const orgAttendancePerms = [
          ...(canViewHrEmployees ? [PermissionKeys.EMPLOYEES_VIEW] : []),
          PermissionKeys.ATTENDANCE_VIEW,
          PermissionKeys.ATTENDANCE_EDIT,
        ];
        const teamAttendancePerms = [PermissionKeys.ATTENDANCE_APPROVE];

        if (!hasAny([...orgAttendancePerms, ...teamAttendancePerms])) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permission for attendance employee lookup',
            HttpStatus.FORBIDDEN,
          );
        }
        requiresTeamScope = !hasAny(orgAttendancePerms);
        includeShiftId = true;
        break;
      }

      case EmployeeLookupPurpose.LEAVES: {
        const orgLeavePerms = [
          ...(canViewHrEmployees ? [PermissionKeys.EMPLOYEES_VIEW] : []),
          PermissionKeys.LEAVE_BALANCES_ALLOCATE,
          PermissionKeys.LEAVE_BALANCES_ADJUST,
          PermissionKeys.LEAVE_BALANCES_CARRY_FORWARD,
          PermissionKeys.LEAVE_REQUESTS_VIEW,
          PermissionKeys.LEAVES_VIEW,
          PermissionKeys.COMP_OFF_VIEW,
          PermissionKeys.LEAVE_CALENDAR_VIEW_ORGANIZATION,
        ];
        const teamLeavePerms = [
          PermissionKeys.LEAVE_BALANCES_VIEW_TEAM,
          PermissionKeys.LEAVE_BALANCES_VIEW_TEAM_TRANSACTIONS,
          PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
          PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
          PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
          PermissionKeys.COMP_OFF_VIEW_TEAM,
        ];

        if (!hasAny([...orgLeavePerms, ...teamLeavePerms])) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permission for leave employee lookup',
            HttpStatus.FORBIDDEN,
          );
        }
        requiresTeamScope = !hasAny(orgLeavePerms);
        break;
      }

      case EmployeeLookupPurpose.PAYROLL: {
        const payrollPerms = [
          ...(canViewHrEmployees ? [PermissionKeys.EMPLOYEES_VIEW] : []),
          PermissionKeys.EMPLOYEE_SALARIES_VIEW,
          PermissionKeys.EMPLOYEE_SALARIES_ASSIGN,
        ];
        if (!hasAny(payrollPerms)) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permission for payroll employee lookup',
            HttpStatus.FORBIDDEN,
          );
        }
        break;
      }

      case EmployeeLookupPurpose.SALES_HIERARCHY: {
        const canTransfer = has(PermissionKeys.EMPLOYEES_TRANSFER);
        if (!canTransfer && !canViewHrEmployees) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permission for sales hierarchy employee lookup',
            HttpStatus.FORBIDDEN,
          );
        }
        includeWorkEmail = false;
        if (!canViewHrEmployees && this.dataScopeService) {
          const scope = await this.resolveHierarchyScope(actorId, {
            ipAddress: null,
            userAgent: null,
            actorRoleIds: effectiveRoleIds,
          });
          if (scope && !isUnrestrictedOrgScope(scope)) {
            allowedUserIds = scope.ownerIds;
          }
        }
        break;
      }
    }

    if (requiresTeamScope) {
      const currentEmployee =
        await this.employeeRepository.findByUserId(actorId);
      if (!currentEmployee) {
        return {
          data: [],
          meta: buildPaginationMeta(0, query.page ?? 1, query.limit ?? 25),
        };
      }
      reportingManagerId = currentEmployee._id;
    }

    const result = await this.employeeRepository.findLookup(query, {
      includeWorkEmail,
      includeShiftId,
      reportingManagerId,
      allowedUserIds,
    });
    return {
      data: result.data.map((e) =>
        EmployeeMapper.toLookupResponse(e, {
          includeWorkEmail,
          includeShiftId,
        }),
      ),
      meta: result.meta,
    };
  }

  async update(
    id: Types.ObjectId,
    dto: UpdateEmployeeDto,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<EmployeeResponse> {
    const session = await this.connection.startSession();
    let result: EmployeeResponse;
    let hierarchyOrStatusChanged = false;

    try {
      await session.withTransaction(async (session: ClientSession) => {
        const employeeBefore = await this.employeeRepository.findById(
          id,
          session,
        );
        if (!employeeBefore) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Employee not found',
            HttpStatus.NOT_FOUND,
          );
        }

        const normalizedWorkEmail = dto.workEmail?.trim().toLowerCase();
        const existingWorkEmail = employeeBefore.workEmail
          ?.trim()
          .toLowerCase();
        if (normalizedWorkEmail && normalizedWorkEmail !== existingWorkEmail) {
          const existingEmail = await this.employeeRepository.findByWorkEmail(
            normalizedWorkEmail,
            id,
            session,
          );
          if (existingEmail) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              'Work email already exists',
              HttpStatus.CONFLICT,
            );
          }
        }

        const normalizedDto = normalizedWorkEmail
          ? { ...dto, workEmail: normalizedWorkEmail }
          : dto;
        const updateData = EmployeeMapper.toUpdateData(normalizedDto);
        const changedFields = getChangedFields(
          updateData,
          employeeBefore as unknown as Record<string, unknown>,
        );

        if (Object.keys(changedFields).length === 0) {
          result = EmployeeMapper.toResponse(employeeBefore);
          return;
        }

        // Validate & lock only relationships that actually changed (plus team-department consistency if either changed)
        const departmentChanged = changedFields.departmentId !== undefined;
        const designationChanged = changedFields.designationId !== undefined;
        const branchChanged = changedFields.branchId !== undefined;
        const teamChanged = changedFields.teamId !== undefined;
        const managerChanged = changedFields.reportingManagerId !== undefined;

        if (branchChanged) {
          await this.assertBranchTransferAllowedByPayroll(
            employeeBefore,
            session,
          );
        }

        if (
          (departmentChanged || teamChanged) &&
          typeof this.employeeRepository.countActiveDirectReports === 'function'
        ) {
          const activeDirectReports =
            await this.employeeRepository.countActiveDirectReports(id, session);
          if (activeDirectReports > 0) {
            throw new AppError(
              ErrorCode.CONCURRENT_MODIFICATION,
              `Cannot change department or team while ${activeDirectReports} active direct report(s) remain assigned. Reassign direct reports first.`,
              HttpStatus.CONFLICT,
            );
          }
        }

        if (
          departmentChanged ||
          designationChanged ||
          branchChanged ||
          teamChanged ||
          managerChanged
        ) {
          const targetDepartmentId =
            (changedFields.departmentId as Types.ObjectId) ||
            employeeBefore.departmentId;
          const targetDesignationId =
            (changedFields.designationId as Types.ObjectId) ||
            employeeBefore.designationId;
          const targetBranchId =
            (changedFields.branchId as Types.ObjectId) ||
            employeeBefore.branchId;
          const targetTeamId = teamChanged
            ? (changedFields.teamId as Types.ObjectId | null)
            : employeeBefore.teamId;
          const targetManagerId = managerChanged
            ? (changedFields.reportingManagerId as Types.ObjectId | null)
            : employeeBefore.reportingManagerId;

          await this.validateRelationships(
            targetDepartmentId,
            targetDesignationId,
            targetBranchId,
            targetTeamId,
            targetManagerId,
            employeeBefore._id,
            {
              employeeUserId: employeeBefore.userId ?? null,
              checkDepartment: departmentChanged,
              checkDesignation: designationChanged,
              checkBranch: branchChanged,
              checkTeam: teamChanged,
              checkTeamDepartmentMatch: teamChanged || departmentChanged,
              checkManager: managerChanged,
              session,
            },
          );
        }

        const shouldInvalidatePendingInvites =
          changedFields.workEmail !== undefined && !employeeBefore.userId;

        if (shouldInvalidatePendingInvites) {
          await this.invitationTokenRepository.revokePendingTokens(id, session);
        }

        const updatePayload: Record<string, unknown> = {
          ...changedFields,
          updatedBy: actorId,
          updatedAt: new Date(),
        };

        if (
          shouldInvalidatePendingInvites &&
          employeeBefore.onboardingStatus === OnboardingStatus.INVITED
        ) {
          updatePayload.onboardingStatus = OnboardingStatus.PENDING_INVITE;
        }

        const employeeAfter = await this.employeeRepository.updateById(
          id,
          updatePayload,
          session,
        );

        if (!employeeAfter) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Employee not found',
            HttpStatus.NOT_FOUND,
          );
        }

        const auditDetails = EmployeeMapper.toUpdateAuditDetails(
          employeeBefore,
          employeeAfter,
        );

        const auditLogData: CreateAuditLogParams = {
          action: AuditAction.EMPLOYEE_UPDATED,
          targetModel: AuditTargetModel.EMPLOYEE,
          targetId: employeeAfter._id,
          actorId,
          details: {
            ...auditDetails,
            changedFields: Object.keys(changedFields),
          },
          ipAddress: metadata.ipAddress,
          userAgent: metadata.userAgent,
        };

        await this.auditLogsService.createAuditLog(auditLogData, session);

        result = EmployeeMapper.toResponse(employeeAfter);
        hierarchyOrStatusChanged =
          changedFields.departmentId !== undefined ||
          changedFields.teamId !== undefined ||
          changedFields.reportingManagerId !== undefined ||
          changedFields.employmentStatus !== undefined;
      });
    } catch (err: unknown) {
      const duplicateField = this.extractMongoDuplicateKeyField(err);
      if (duplicateField === 'workEmail') {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Work email already exists',
          HttpStatus.CONFLICT,
        );
      }
      throw err;
    } finally {
      await session.endSession();
    }

    if (hierarchyOrStatusChanged) {
      await this.bumpAnalyticsEpoch();
    }

    return result!;
  }

  async updateStatus(
    id: Types.ObjectId,
    dto: UpdateEmploymentStatusDto,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<EmployeeResponse> {
    const employeeBefore = await this.employeeRepository.findById(id);
    if (!employeeBefore) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (employeeBefore.employmentStatus === dto.employmentStatus) {
      return EmployeeMapper.toResponse(employeeBefore);
    }

    if (
      employeeBefore.employmentStatus === EmploymentStatus.PENDING_APPROVAL &&
      (dto.employmentStatus === EmploymentStatus.ACTIVE ||
        dto.employmentStatus === EmploymentStatus.PROBATION)
    ) {
      if (
        employeeBefore.onboardingStatus !== OnboardingStatus.COMPLETED ||
        !employeeBefore.onboardingChecklist?.verifiedAt
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot activate employee. Onboarding status must be COMPLETED and HR verification must be completed (verifiedAt) before transitioning from pending_approval to active or probation.',
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    if (dto.employmentStatus === EmploymentStatus.TERMINATED) {
      if (!dto.terminationDate) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Termination date is required when status is TERMINATED',
          HttpStatus.BAD_REQUEST,
        );
      }
      const termDate = new Date(dto.terminationDate);
      if (isNaN(termDate.getTime())) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Invalid termination date',
          HttpStatus.BAD_REQUEST,
        );
      }
      const lwd = dto.lastWorkingDate
        ? new Date(dto.lastWorkingDate)
        : employeeBefore.lastWorkingDate
          ? new Date(employeeBefore.lastWorkingDate)
          : null;
      if (lwd && !isNaN(lwd.getTime()) && lwd > termDate) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Last working date cannot be after termination date',
          HttpStatus.BAD_REQUEST,
        );
      }
    } else if (dto.employmentStatus === EmploymentStatus.RESIGNED) {
      if (!dto.lastWorkingDate) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Last working date is required when status is RESIGNED',
          HttpStatus.BAD_REQUEST,
        );
      }
      const lwd = new Date(dto.lastWorkingDate);
      if (isNaN(lwd.getTime())) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Invalid last working date',
          HttpStatus.BAD_REQUEST,
        );
      }
      const termDate = dto.terminationDate
        ? new Date(dto.terminationDate)
        : employeeBefore.terminationDate
          ? new Date(employeeBefore.terminationDate)
          : null;
      if (termDate && !isNaN(termDate.getTime()) && lwd > termDate) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Last working date cannot be after termination date',
          HttpStatus.BAD_REQUEST,
        );
      }
    } else if (dto.lastWorkingDate && dto.terminationDate) {
      const lwd = new Date(dto.lastWorkingDate);
      const termDate = new Date(dto.terminationDate);
      if (
        !isNaN(lwd.getTime()) &&
        !isNaN(termDate.getTime()) &&
        lwd > termDate
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Last working date cannot be after termination date',
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    const session = await this.connection.startSession();
    let result: EmployeeResponse;
    let shouldBumpEpoch = false;

    try {
      await session.withTransaction(async (session: ClientSession) => {
        const isOffboarding =
          dto.employmentStatus === EmploymentStatus.RESIGNED ||
          dto.employmentStatus === EmploymentStatus.TERMINATED;

        if (
          isOffboarding &&
          typeof this.employeeRepository.countActiveDirectReports === 'function'
        ) {
          const activeDirectReports =
            await this.employeeRepository.countActiveDirectReports(id, session);
          if (activeDirectReports > 0) {
            throw new AppError(
              ErrorCode.CONCURRENT_MODIFICATION,
              `Cannot offboard employee while ${activeDirectReports} active direct report(s) still report to them. Reassign direct reports first.`,
              HttpStatus.CONFLICT,
            );
          }
        }

        const updatePayload: Record<string, unknown> = {
          employmentStatus: dto.employmentStatus,
          updatedBy: actorId,
          updatedAt: new Date(),
        };

        if (dto.lastWorkingDate !== undefined) {
          updatePayload.lastWorkingDate = dto.lastWorkingDate;
        }
        if (dto.terminationDate !== undefined) {
          updatePayload.terminationDate = dto.terminationDate;
        }

        const employeeAfter = await this.employeeRepository.updateById(
          id,
          updatePayload,
          session,
        );

        if (!employeeAfter) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Employee not found',
            HttpStatus.NOT_FOUND,
          );
        }

        await this.employeeStatusHistoryRepository.create(
          {
            employeeId: employeeAfter._id,
            previousStatus: employeeBefore.employmentStatus,
            newStatus: employeeAfter.employmentStatus,
            reason: dto.reason || null,
            changedBy: actorId,
            changedAt: new Date(),
          },
          session,
        );

        const removedHrmsRoleIds: Types.ObjectId[] = [];
        const removedCrmRoleIds: Types.ObjectId[] = [];
        const removedMixedRoleIds: Types.ObjectId[] = [];
        const preservedRoleIds: Types.ObjectId[] = [];
        let revokedSessionsCount = 0;
        let updatedUserStatus: UserStatus | null = null;

        if (isOffboarding && employeeBefore.userId) {
          const user = await this.userRepository.findById(
            employeeBefore.userId,
            session,
          );

          if (user) {
            if (user.roleIds && user.roleIds.length > 0) {
              const roles = await this.roleRepository.findByIds(
                user.roleIds,
                session,
              );

              const allPermissionIds: Types.ObjectId[] = [];
              for (const role of roles) {
                if (role.permissionIds && role.permissionIds.length > 0) {
                  allPermissionIds.push(...role.permissionIds);
                }
              }

              const permissions =
                allPermissionIds.length > 0
                  ? await this.permissionRepository.findByIds(
                      allPermissionIds,
                      session,
                    )
                  : [];

              const permissionMap = new Map<string, string>();
              for (const perm of permissions) {
                permissionMap.set(
                  perm._id.toString(),
                  perm.module.toLowerCase(),
                );
              }

              const removedRoleIds: Types.ObjectId[] = [];
              for (const role of roles) {
                const roleKey = role.key?.toLowerCase();
                if (
                  roleKey === 'super-admin' ||
                  roleKey === String(SystemRole.SUPER_ADMIN)
                ) {
                  preservedRoleIds.push(role._id);
                  continue;
                }

                let hasHrms = false;
                let hasCrm = false;

                if (role.permissionIds && role.permissionIds.length > 0) {
                  for (const permId of role.permissionIds) {
                    const mod = permissionMap.get(permId.toString());
                    if (mod) {
                      if (HRMS_OFFBOARDING_MODULES.has(mod)) {
                        hasHrms = true;
                      }
                      if (CRM_MODULES.has(mod)) {
                        hasCrm = true;
                      }
                    }
                  }
                }

                removedRoleIds.push(role._id);
                if (hasHrms && !hasCrm) {
                  removedHrmsRoleIds.push(role._id);
                } else if (hasCrm && !hasHrms) {
                  removedCrmRoleIds.push(role._id);
                } else {
                  removedMixedRoleIds.push(role._id);
                }
              }

              if (removedRoleIds.length > 0) {
                const removedSet = new Set(
                  removedRoleIds.map((rid) => rid.toString()),
                );
                const remainingRoleIds = user.roleIds.filter(
                  (rid) => !removedSet.has(rid.toString()),
                );
                await this.userRepository.updateRoles(
                  user._id,
                  remainingRoleIds,
                  session,
                );
              }
            }

            // Lock terminated users and deactivate resigned users to block CRM & HRMS access immediately
            const targetUserStatus =
              dto.employmentStatus === EmploymentStatus.TERMINATED
                ? UserStatus.LOCKED
                : UserStatus.INACTIVE;
            updatedUserStatus = targetUserStatus;

            if (
              typeof this.userRepository.updateStatus === 'function' &&
              user.status !== targetUserStatus
            ) {
              await this.userRepository.updateStatus(
                user._id,
                targetUserStatus,
                session,
              );
            }

            if (
              typeof this.userRepository.setActiveBusinessHeadFlag ===
              'function'
            ) {
              await this.userRepository.setActiveBusinessHeadFlag(
                user._id,
                false,
                session,
              );
            }

            if (
              typeof this.sessionRepository?.revokeAllSessionsForUser ===
              'function'
            ) {
              revokedSessionsCount =
                await this.sessionRepository.revokeAllSessionsForUser(
                  user._id,
                  new Date(),
                  session,
                );
            }
          }
          shouldBumpEpoch = true;
        } else if (
          dto.employmentStatus === EmploymentStatus.ACTIVE ||
          dto.employmentStatus === EmploymentStatus.PROBATION
        ) {
          shouldBumpEpoch = true;
        }

        const auditDetails: Record<string, unknown> = {
          from: employeeBefore.employmentStatus,
          to: employeeAfter.employmentStatus,
          reason: dto.reason || null,
        };

        if (isOffboarding && employeeBefore.userId) {
          auditDetails.removedHrmsRoleIds = removedHrmsRoleIds.map((rid) =>
            rid.toString(),
          );
          auditDetails.removedCrmRoleIds = removedCrmRoleIds.map((rid) =>
            rid.toString(),
          );
          auditDetails.removedMixedRoleIds = removedMixedRoleIds.map((rid) =>
            rid.toString(),
          );
          auditDetails.preservedRoleIds = preservedRoleIds.map((rid) =>
            rid.toString(),
          );
          auditDetails.updatedUserStatus = updatedUserStatus;
          auditDetails.revokedSessionsCount = revokedSessionsCount;
        }

        const auditLogData: CreateAuditLogParams = {
          action: AuditAction.EMPLOYEE_STATUS_CHANGED,
          targetModel: AuditTargetModel.EMPLOYEE,
          targetId: employeeAfter._id,
          actorId,
          details: auditDetails,
          ipAddress: metadata.ipAddress,
          userAgent: metadata.userAgent,
        };

        await this.auditLogsService.createAuditLog(auditLogData, session);

        result = EmployeeMapper.toResponse(employeeAfter);
      });
    } finally {
      await session.endSession();
    }

    if (shouldBumpEpoch) {
      await this.bumpAnalyticsEpoch();
    }

    return result!;
  }

  async delete(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<void> {
    const employeeBefore = await this.employeeRepository.findById(id);
    if (!employeeBefore) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const session = await this.connection.startSession();

    try {
      await session.withTransaction(async (session: ClientSession) => {
        if (
          employeeBefore.userId &&
          typeof this.userRepository.findById === 'function'
        ) {
          const linkedUser = await this.userRepository.findById(
            employeeBefore.userId,
            session,
          );
          if (
            linkedUser?.roleIds &&
            linkedUser.roleIds.length > 0 &&
            typeof this.roleRepository?.findByIds === 'function'
          ) {
            const linkedRoles = await this.roleRepository.findByIds(
              linkedUser.roleIds,
              session,
            );
            const isSuperAdmin =
              Array.isArray(linkedRoles) &&
              linkedRoles.some(
                (r) => r.key?.toLowerCase() === String(SystemRole.SUPER_ADMIN),
              );
            if (isSuperAdmin) {
              throw new AppError(
                ErrorCode.FORBIDDEN,
                'Cannot delete employee linked to a Super Admin account',
                HttpStatus.FORBIDDEN,
              );
            }
          }
        }

        if (
          typeof this.employeeRepository.countActiveDirectReports === 'function'
        ) {
          const activeDirectReports =
            await this.employeeRepository.countActiveDirectReports(id, session);
          if (activeDirectReports > 0) {
            throw new AppError(
              ErrorCode.CONCURRENT_MODIFICATION,
              `Cannot delete employee while ${activeDirectReports} active direct report(s) remain assigned. Reassign direct reports first.`,
              HttpStatus.CONFLICT,
            );
          }
        }

        const deletedEmployee = await this.employeeRepository.softDelete(
          id,
          actorId,
          session,
        );

        if (!deletedEmployee) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Employee not found',
            HttpStatus.NOT_FOUND,
          );
        }

        // Revoke any pending onboarding invitation tokens inside the transaction
        const revokedInvitationCount =
          await this.invitationTokenRepository.revokePendingTokens(id, session);
        await this.invitationTokenRepository.expireOldPendingTokens(
          id,
          session,
        );

        if (employeeBefore.userId) {
          if (
            typeof this.userRepository.setActiveBusinessHeadFlag === 'function'
          ) {
            await this.userRepository.setActiveBusinessHeadFlag(
              employeeBefore.userId,
              false,
              session,
            );
          }
          if (
            typeof this.sessionRepository?.revokeAllSessionsForUser ===
            'function'
          ) {
            await this.sessionRepository.revokeAllSessionsForUser(
              employeeBefore.userId,
              new Date(),
              session,
            );
          }
        }

        const auditLogData: CreateAuditLogParams = {
          action: AuditAction.EMPLOYEE_DELETED,
          targetModel: AuditTargetModel.EMPLOYEE,
          targetId: id,
          actorId,
          details: {
            employeeCode: deletedEmployee.employeeCode,
            workEmail: deletedEmployee.workEmail,
            linkedUserId: deletedEmployee.userId?.toString() ?? null,
            revokedInvitationCount,
            activeDirectReportsChecked: true,
          },
          ipAddress: metadata.ipAddress,
          userAgent: metadata.userAgent,
        };

        await this.auditLogsService.createAuditLog(auditLogData, session);
      });
    } finally {
      await session.endSession();
    }

    await this.bumpAnalyticsEpoch();
  }

  async transferEmployee(
    id: Types.ObjectId,
    dto: TransferEmployeeDto,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<EmployeeResponse> {
    const employeeBefore = await this.employeeRepository.findById(id);
    if (!employeeBefore || employeeBefore.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!ActiveEmploymentStatuses.includes(employeeBefore.employmentStatus)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Only active employees can be transferred',
        HttpStatus.BAD_REQUEST,
      );
    }

    const toDepartmentId = dto.toDepartmentId
      ? new Types.ObjectId(dto.toDepartmentId)
      : employeeBefore.departmentId;
    const toDesignationId = dto.toDesignationId
      ? new Types.ObjectId(dto.toDesignationId)
      : employeeBefore.designationId;
    const toBranchId = dto.toBranchId
      ? new Types.ObjectId(dto.toBranchId)
      : employeeBefore.branchId;
    const toTeamId =
      dto.toTeamId !== undefined
        ? dto.toTeamId
          ? new Types.ObjectId(dto.toTeamId)
          : null
        : (employeeBefore.teamId ?? null);
    const toReportingManagerId =
      dto.toReportingManagerId !== undefined
        ? dto.toReportingManagerId
          ? new Types.ObjectId(dto.toReportingManagerId)
          : null
        : (employeeBefore.reportingManagerId ?? null);

    const callerScope = await this.resolveHierarchyScope(actorId, metadata);
    if (callerScope && callerScope.scopeLevel !== 'ORGANIZATION') {
      const allowedUserIds = new Set(
        callerScope.ownerIds.map((uid) => uid.toString()),
      );
      if (
        !employeeBefore.userId ||
        !allowedUserIds.has(employeeBefore.userId.toString())
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Cannot transfer an employee outside your authorized sales organization scope',
          HttpStatus.FORBIDDEN,
        );
      }

      if (dto.toReportingManagerId !== undefined) {
        if (toReportingManagerId === null) {
          if (!employeeBefore.userId.equals(actorId)) {
            throw new AppError(
              ErrorCode.FORBIDDEN,
              'Cannot detach reporting manager outside your authorized scope',
              HttpStatus.FORBIDDEN,
            );
          }
        } else {
          const destManager =
            await this.employeeRepository.findById(toReportingManagerId);
          if (
            !destManager ||
            !destManager.userId ||
            !allowedUserIds.has(destManager.userId.toString())
          ) {
            throw new AppError(
              ErrorCode.FORBIDDEN,
              'Target reporting manager is outside your authorized sales organization scope',
              HttpStatus.FORBIDDEN,
            );
          }
        }
      }
    }

    let uniqueNewRoleIds: Types.ObjectId[] | undefined;
    let currentRoleIds: Types.ObjectId[] = [];
    let currentMaxSalesRank: number | null = null;
    let newMaxSalesRank: number | null = null;
    let assignBusinessHeadRoleId: Types.ObjectId | null = null;
    let targetUserStatus: UserStatus | null = null;

    if (employeeBefore.userId) {
      const currentProfile = await this.resolveSalesProfile(
        employeeBefore.userId,
      );
      currentRoleIds = currentProfile.roleIds;
      currentMaxSalesRank = currentProfile.maxSalesRank;

      if (currentProfile.roleKeys.has(SystemRole.SUPER_ADMIN)) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Cannot transfer or modify a Super Admin user through employee transfer',
          HttpStatus.FORBIDDEN,
        );
      }

      const linkedUser = await this.userRepository.findById(
        employeeBefore.userId,
      );
      targetUserStatus = linkedUser?.status ?? null;
    }

    if (dto.toRoleIds !== undefined) {
      if (!employeeBefore.userId) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot assign roles during transfer because employee has no linked user account',
          HttpStatus.BAD_REQUEST,
        );
      }

      if (actorId.equals(employeeBefore.userId)) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Privilege escalation blocked: cannot modify your own roles through employee transfer',
          HttpStatus.FORBIDDEN,
        );
      }

      if (
        this.authorizationService &&
        typeof this.authorizationService.assertIsActiveSuperAdmin === 'function'
      ) {
        await this.authorizationService.assertIsActiveSuperAdmin(actorId);
      }

      const dedupedMap = new Map<string, Types.ObjectId>();
      for (const rawId of dto.toRoleIds) {
        const oid = new Types.ObjectId(rawId);
        dedupedMap.set(oid.toString(), oid);
      }
      uniqueNewRoleIds = Array.from(dedupedMap.values());

      const activeRoles =
        uniqueNewRoleIds.length > 0 &&
        typeof this.roleRepository.findActiveByIds === 'function'
          ? await this.roleRepository.findActiveByIds(uniqueNewRoleIds)
          : uniqueNewRoleIds.length > 0
            ? await this.roleRepository.findByIds(uniqueNewRoleIds)
            : [];

      if (activeRoles.length !== uniqueNewRoleIds.length) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'One or more target roles are invalid or inactive',
          HttpStatus.BAD_REQUEST,
        );
      }

      for (const role of activeRoles) {
        const roleKey = role.key?.toLowerCase();
        if (roleKey === String(SystemRole.SUPER_ADMIN)) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Super Admin role cannot be assigned through employee transfer',
            HttpStatus.FORBIDDEN,
          );
        }
        if (roleKey === String(SystemRole.BUSINESS_HEAD)) {
          assignBusinessHeadRoleId = role._id;
        }
        const rank = roleKey ? SALES_ROLE_RANK[roleKey] : undefined;
        if (
          rank !== undefined &&
          (newMaxSalesRank === null || rank > newMaxSalesRank)
        ) {
          newMaxSalesRank = rank;
        }
      }
    }

    const departmentChanged = !toDepartmentId.equals(
      employeeBefore.departmentId,
    );
    const prevTeamId = employeeBefore.teamId ?? null;
    const teamChanged =
      (toTeamId === null && prevTeamId !== null) ||
      (toTeamId !== null &&
        (prevTeamId === null || !toTeamId.equals(prevTeamId)));
    const rankDemoted =
      uniqueNewRoleIds !== undefined &&
      currentMaxSalesRank !== null &&
      (newMaxSalesRank === null || newMaxSalesRank < currentMaxSalesRank);

    if (
      (departmentChanged || teamChanged || rankDemoted) &&
      typeof this.employeeRepository.countActiveDirectReports === 'function'
    ) {
      const activeDirectReports =
        await this.employeeRepository.countActiveDirectReports(id);
      if (activeDirectReports > 0) {
        throw new AppError(
          ErrorCode.CONCURRENT_MODIFICATION,
          `Reassign all ${activeDirectReports} active direct report(s) before changing department, changing team, or demoting sales leadership role.`,
          HttpStatus.CONFLICT,
        );
      }
    }

    await this.validateRelationships(
      toDepartmentId,
      toDesignationId,
      toBranchId,
      toTeamId,
      toReportingManagerId,
      employeeBefore._id,
      {
        employeeUserId: employeeBefore.userId ?? null,
        employeeRoleIds: uniqueNewRoleIds,
      },
    );

    const effectiveDate = dto.effectiveDate
      ? new Date(dto.effectiveDate)
      : new Date();
    const ownershipPreserved = dto.preserveHistoricalOwnership ?? true;

    const session = await this.connection.startSession();
    let result: EmployeeResponse;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const branchChanged = !toBranchId.equals(employeeBefore.branchId);
        if (branchChanged) {
          await this.assertBranchTransferAllowedByPayroll(
            employeeBefore,
            txSession,
          );
        }

        if (uniqueNewRoleIds !== undefined && employeeBefore.userId) {
          const shouldBeActiveBh = Boolean(
            assignBusinessHeadRoleId && targetUserStatus === UserStatus.ACTIVE,
          );
          if (
            shouldBeActiveBh &&
            assignBusinessHeadRoleId &&
            typeof this.userRepository.findActiveOtherBusinessHead ===
              'function'
          ) {
            const conflict =
              await this.userRepository.findActiveOtherBusinessHead(
                assignBusinessHeadRoleId,
                employeeBefore.userId,
                txSession,
              );
            if (conflict) {
              throw new AppError(
                ErrorCode.RESOURCE_ALREADY_EXISTS,
                'Only one active Business Head is permitted in the organization.',
                HttpStatus.CONFLICT,
              );
            }
          }

          await this.userRepository.updateRoles(
            employeeBefore.userId,
            uniqueNewRoleIds,
            txSession,
          );

          if (
            typeof this.userRepository.setActiveBusinessHeadFlag === 'function'
          ) {
            await this.userRepository.setActiveBusinessHeadFlag(
              employeeBefore.userId,
              shouldBeActiveBh,
              txSession,
            );
          }

          const oldRoleSet = new Set(
            currentRoleIds.map((rid) => rid.toString()),
          );
          const rolesMutated =
            oldRoleSet.size !== uniqueNewRoleIds.length ||
            uniqueNewRoleIds.some((rid) => !oldRoleSet.has(rid.toString()));
          if (
            rolesMutated &&
            typeof this.sessionRepository?.revokeAllSessionsForUser ===
              'function'
          ) {
            await this.sessionRepository.revokeAllSessionsForUser(
              employeeBefore.userId,
              new Date(),
              txSession,
            );
          }
        }

        const updatePayload: Record<string, unknown> = {
          departmentId: toDepartmentId,
          designationId: toDesignationId,
          branchId: toBranchId,
          teamId: toTeamId,
          reportingManagerId: toReportingManagerId,
          updatedBy: actorId,
          updatedAt: new Date(),
        };

        const employeeAfter = await this.employeeRepository.updateById(
          id,
          updatePayload,
          txSession,
        );
        if (!employeeAfter) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Employee not found',
            HttpStatus.NOT_FOUND,
          );
        }

        const finalRoleIds = uniqueNewRoleIds ?? currentRoleIds;

        if (this.employeeTransferHistoryRepository) {
          await this.employeeTransferHistoryRepository.create(
            {
              employeeId: employeeAfter._id,
              fromDepartmentId: employeeBefore.departmentId ?? null,
              toDepartmentId,
              fromTeamId: employeeBefore.teamId ?? null,
              toTeamId,
              fromBranchId: employeeBefore.branchId ?? null,
              toBranchId,
              fromDesignationId: employeeBefore.designationId ?? null,
              toDesignationId,
              fromReportingManagerId: employeeBefore.reportingManagerId ?? null,
              toReportingManagerId,
              fromRoleIds: currentRoleIds,
              toRoleIds: finalRoleIds,
              effectiveDate,
              reason: dto.reason.trim(),
              transferredBy: actorId,
              ownershipPreserved,
            },
            txSession,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.EMPLOYEE_TRANSFERRED,
            targetModel: AuditTargetModel.EMPLOYEE,
            targetId: employeeAfter._id,
            actorId,
            details: {
              fromDepartmentId: employeeBefore.departmentId?.toString() ?? null,
              toDepartmentId: toDepartmentId.toString(),
              fromTeamId: employeeBefore.teamId?.toString() ?? null,
              toTeamId: toTeamId?.toString() ?? null,
              fromReportingManagerId:
                employeeBefore.reportingManagerId?.toString() ?? null,
              toReportingManagerId: toReportingManagerId?.toString() ?? null,
              fromRoleIds: currentRoleIds.map((r) => r.toString()),
              toRoleIds: finalRoleIds.map((r) => r.toString()),
              effectiveDate: effectiveDate.toISOString(),
              reason: dto.reason.trim(),
              ownershipPreserved,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );

        result = EmployeeMapper.toResponse(employeeAfter);
      });
    } catch (err: unknown) {
      if (
        err &&
        typeof err === 'object' &&
        (err as { code?: unknown }).code === 11000 &&
        typeof (err as { message?: unknown }).message === 'string' &&
        (err as { message: string }).message.includes('isActiveBusinessHead')
      ) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Only one active Business Head is permitted in the organization.',
          HttpStatus.CONFLICT,
        );
      }
      throw err;
    } finally {
      await session.endSession();
    }

    await this.bumpAnalyticsEpoch();
    return result!;
  }

  async reassignDirectReports(
    managerId: Types.ObjectId,
    dto: ReassignDirectReportsDto,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<{ reassignedCount: number; targetManagerId: string }> {
    const fromManager = await this.employeeRepository.findById(managerId);
    if (!fromManager || fromManager.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Source reporting manager not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const targetManagerId = new Types.ObjectId(dto.targetManagerId);
    if (targetManagerId.equals(managerId)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Target reporting manager must differ from current reporting manager',
        HttpStatus.BAD_REQUEST,
      );
    }

    const requestedIds = dto.employeeIds?.length
      ? Array.from(
          new Map(
            dto.employeeIds.map((raw) => {
              const oid = new Types.ObjectId(raw);
              return [oid.toString(), oid] as const;
            }),
          ).values(),
        )
      : undefined;

    const directReports =
      typeof this.employeeRepository.findActiveDirectReports === 'function'
        ? await this.employeeRepository.findActiveDirectReports(
            managerId,
            requestedIds,
          )
        : [];

    if (requestedIds && directReports.length !== requestedIds.length) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'One or more specified employees are not active direct reports of the source manager',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (directReports.length === 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'No active direct reports found to reassign',
        HttpStatus.BAD_REQUEST,
      );
    }

    const callerScope = await this.resolveHierarchyScope(actorId, metadata);
    if (callerScope && callerScope.scopeLevel !== 'ORGANIZATION') {
      const allowedUserIds = new Set(
        callerScope.ownerIds.map((uid) => uid.toString()),
      );
      const fromMgrInScope = await this.isEmployeeReportingUnderScopeUsers(
        fromManager,
        allowedUserIds,
      );
      const reportsInScope = directReports.every(
        (report) =>
          report.userId && allowedUserIds.has(report.userId.toString()),
      );
      if (!fromMgrInScope || !reportsInScope) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Cannot reassign direct reports outside your authorized sales organization scope',
          HttpStatus.FORBIDDEN,
        );
      }
      const targetMgr = await this.employeeRepository.findById(targetManagerId);
      if (
        !targetMgr ||
        !targetMgr.userId ||
        !allowedUserIds.has(targetMgr.userId.toString())
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Target reporting manager is outside your authorized sales organization scope',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    // Validate cycle, active status, user status, and sales rank for every report
    for (const report of directReports) {
      await this.validateReportingManager(targetManagerId, report._id, {
        employeeDepartmentId: report.departmentId,
        employeeUserId: report.userId ?? null,
      });
    }

    const reportIds = directReports.map((r) => r._id);
    const reason = dto.reason?.trim() || 'Reporting manager handover';
    const session = await this.connection.startSession();
    let reassignedCount = 0;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        reassignedCount =
          typeof this.employeeRepository
            .reassignReportingManagerForDirectReports === 'function'
            ? await this.employeeRepository.reassignReportingManagerForDirectReports(
                managerId,
                targetManagerId,
                actorId,
                reportIds,
                txSession,
              )
            : 0;

        if (this.employeeTransferHistoryRepository) {
          for (const report of directReports) {
            await this.employeeTransferHistoryRepository.create(
              {
                employeeId: report._id,
                fromDepartmentId: report.departmentId ?? null,
                toDepartmentId: report.departmentId ?? null,
                fromTeamId: report.teamId ?? null,
                toTeamId: report.teamId ?? null,
                fromBranchId: report.branchId ?? null,
                toBranchId: report.branchId ?? null,
                fromDesignationId: report.designationId ?? null,
                toDesignationId: report.designationId ?? null,
                fromReportingManagerId: managerId,
                toReportingManagerId: targetManagerId,
                fromRoleIds: [],
                toRoleIds: [],
                effectiveDate: new Date(),
                reason,
                transferredBy: actorId,
                ownershipPreserved: true,
              },
              txSession,
            );
          }
        }

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.EMPLOYEE_REPORTS_REASSIGNED,
            targetModel: AuditTargetModel.EMPLOYEE,
            targetId: managerId,
            actorId,
            details: {
              fromManagerId: managerId.toString(),
              toManagerId: targetManagerId.toString(),
              reassignedCount,
              employeeIds: reportIds.map((oid) => oid.toString()),
              reason,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.bumpAnalyticsEpoch();
    return {
      reassignedCount,
      targetManagerId: targetManagerId.toString(),
    };
  }

  async getTransferHistory(
    employeeId: Types.ObjectId,
    actor?: AuthenticatedUser,
  ) {
    const employee = await this.employeeRepository.findById(employeeId);
    if (!employee || employee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }
    if (actor) {
      const access = await this.getActorPermissionSet(
        actor.userId,
        actor.roleIds,
      );
      if (!access.hasHrDirectoryAccess) {
        const canTransfer =
          access.isSuperAdmin ||
          access.permissions.has(PermissionKeys.EMPLOYEES_TRANSFER);
        if (!canTransfer) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permission to view employee transfer history',
            HttpStatus.FORBIDDEN,
          );
        }
        const scope = await this.resolveHierarchyScope(actor.userId, {
          ipAddress: null,
          userAgent: null,
          actorRoleIds: access.roleIds,
        });
        if (scope && !isUnrestrictedOrgScope(scope)) {
          const allowedSet = new Set(scope.ownerIds.map((id) => id.toString()));
          const inSubtree = await this.isEmployeeReportingUnderScopeUsers(
            employee,
            allowedSet,
          );
          if (!inSubtree) {
            throw new AppError(
              ErrorCode.FORBIDDEN,
              'Transfer history is restricted to employees within your authorized reporting hierarchy',
              HttpStatus.FORBIDDEN,
            );
          }
        }
      }
    }
    if (!this.employeeTransferHistoryRepository) {
      return [];
    }
    return this.employeeTransferHistoryRepository.findByEmployeeId(employeeId);
  }

  async getStatusHistory(
    employeeId: Types.ObjectId,
    query: GetEmployeeStatusHistoryQueryDto,
    actor?: AuthenticatedUser,
  ) {
    if (actor) {
      await this.assertHrDirectoryAccessForActor(actor);
    }
    const employee = await this.employeeRepository.findById(employeeId);
    if (!employee) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return this.employeeStatusHistoryRepository.findByEmployeeId(
      employeeId,
      query,
    );
  }

  /**
   * Validates pre-conditions for issuing or resending an onboarding invitation.
   */
  private assertEligibleForInvitation(
    employee: {
      deletedAt?: Date | null;
      workEmail?: string | null;
      userId?: Types.ObjectId | null;
      employmentStatus: EmploymentStatus;
      onboardingStatus?: OnboardingStatus;
    } | null,
    inTransaction = false,
  ): asserts employee is NonNullable<typeof employee> & { workEmail: string } {
    if (!employee || employee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!employee.workEmail || !employee.workEmail.trim()) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Employee does not have a valid work email address',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (employee.userId) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        'Employee is already linked to a user account',
        HttpStatus.CONFLICT,
      );
    }

    if (
      employee.employmentStatus === EmploymentStatus.RESIGNED ||
      employee.employmentStatus === EmploymentStatus.TERMINATED
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        inTransaction
          ? 'Cannot send invitation to an offboarded employee'
          : 'Cannot invite an employee whose employment status is RESIGNED or TERMINATED',
        HttpStatus.FORBIDDEN,
      );
    }

    if (
      employee.onboardingStatus === OnboardingStatus.IN_PROGRESS ||
      employee.onboardingStatus === OnboardingStatus.COMPLETED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot send invitation: employee onboarding is already '${employee.onboardingStatus}'`,
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  /**
   * Phase 3.1: Generates a secure invitation token, updates employee onboarding status,
   * records an audit log atomically in MongoDB, and dispatches an invitation email.
   */
  async inviteEmployee(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<InviteEmployeeResponseDto> {
    return this.issueInvitation(id, actorId, metadata, {
      allowReplaceActive: false,
    });
  }

  /**
   * Atomically revokes any existing pending invitation token and issues a fresh
   * onboarding invitation token and email for the employee.
   */
  async resendInvite(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<InviteEmployeeResponseDto> {
    return this.issueInvitation(id, actorId, metadata, {
      allowReplaceActive: true,
    });
  }

  /**
   * Revokes any pending invitation token for an unlinked employee and reverts
   * onboarding status back to `pending_invite` inside an atomic transaction.
   */
  async revokeInvite(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<RevokeInviteResponseDto> {
    const employee = await this.employeeRepository.findById(id);
    if (!employee || employee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (employee.userId) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        'Employee is already linked to a user account',
        HttpStatus.CONFLICT,
      );
    }

    if (
      employee.onboardingStatus === OnboardingStatus.IN_PROGRESS ||
      employee.onboardingStatus === OnboardingStatus.COMPLETED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot revoke invitation: employee onboarding is already '${employee.onboardingStatus}'`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async (s: ClientSession) => {
        const currentEmployee = await this.employeeRepository.findById(id, s);
        if (!currentEmployee || currentEmployee.deletedAt) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Employee not found',
            HttpStatus.NOT_FOUND,
          );
        }

        if (currentEmployee.userId) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Employee is already linked to a user account',
            HttpStatus.CONFLICT,
          );
        }

        if (
          currentEmployee.onboardingStatus === OnboardingStatus.IN_PROGRESS ||
          currentEmployee.onboardingStatus === OnboardingStatus.COMPLETED
        ) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Cannot revoke invitation: employee onboarding is already '${currentEmployee.onboardingStatus}'`,
            HttpStatus.BAD_REQUEST,
          );
        }

        const revokedCount =
          await this.invitationTokenRepository.revokePendingTokens(id, s);
        await this.invitationTokenRepository.expireOldPendingTokens(id, s);

        if (
          revokedCount === 0 &&
          currentEmployee.onboardingStatus !== OnboardingStatus.INVITED
        ) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'No pending invitation found for this employee',
            HttpStatus.NOT_FOUND,
          );
        }

        const updatedEmployee =
          await this.employeeRepository.updateOnboardingStatusIfEligible(
            id,
            OnboardingStatus.PENDING_INVITE,
            actorId,
            s,
          );
        if (!updatedEmployee) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Employee onboarding status or employment state was concurrently modified',
            HttpStatus.CONFLICT,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.EMPLOYEE_UPDATED,
            targetModel: AuditTargetModel.EMPLOYEE,
            targetId: id,
            actorId,
            details: {
              event: 'invitation_revoked',
              revokedTokenCount: revokedCount,
              previousOnboardingStatus: currentEmployee.onboardingStatus,
              newOnboardingStatus: OnboardingStatus.PENDING_INVITE,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    return {
      employeeId: id.toString(),
      onboardingStatus: OnboardingStatus.PENDING_INVITE,
      invitationStatus: InvitationTokenStatus.REVOKED,
      message: 'Invitation revoked successfully.',
    };
  }

  private async issueInvitation(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
    options: { allowReplaceActive: boolean },
  ): Promise<InviteEmployeeResponseDto> {
    // 1-5. Fetch employee and validate eligibility
    const employee = await this.employeeRepository.findById(id);
    this.assertEligibleForInvitation(employee, false);

    // 6. Check for active pending invitation (expiresAt > now) unless resending
    if (!options.allowReplaceActive) {
      const existingActiveToken =
        await this.invitationTokenRepository.findActivePendingByEmployeeId(id);
      if (existingActiveToken) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'An active invitation already exists for this employee',
          HttpStatus.CONFLICT,
        );
      }
    }

    // 7. Secure token generation (in-memory only; never logged or returned)
    const rawToken = TokenUtil.generateInvitationToken();
    const tokenHash = TokenUtil.hashToken(rawToken);

    const now = new Date();
    const expiresAt = new Date(
      now.getTime() + INVITATION_TOKEN_EXPIRY_DAYS * 24 * 60 * 60 * 1000,
    );
    const email = employee.workEmail.toLowerCase().trim();

    // 8. Atomic transaction: persist InvitationToken, update Employee onboardingStatus, create audit log
    const session = await this.connection.startSession();
    try {
      try {
        await session.withTransaction(async (s: ClientSession) => {
          // Guard against race conditions inside the transaction
          const currentEmployee = await this.employeeRepository.findById(id, s);
          this.assertEligibleForInvitation(currentEmployee, true);

          if (options.allowReplaceActive) {
            await this.invitationTokenRepository.revokePendingTokens(id, s);
          } else {
            const activeTokenInSession =
              await this.invitationTokenRepository.findActivePendingByEmployeeId(
                id,
                s,
              );
            if (activeTokenInSession) {
              throw new AppError(
                ErrorCode.RESOURCE_ALREADY_EXISTS,
                'An active invitation already exists for this employee',
                HttpStatus.CONFLICT,
              );
            }
          }

          // Expire any past-due pending invitations for this employee
          await this.invitationTokenRepository.expireOldPendingTokens(id, s);

          // Persist invitation token (only tokenHash is stored)
          const savedToken = await this.invitationTokenRepository.create(
            {
              employeeId: id,
              email,
              tokenHash,
              status: InvitationTokenStatus.PENDING,
              expiresAt,
              acceptedAt: null,
            },
            s,
          );

          // Conditionally update employee onboarding status to INVITED
          const updatedEmployee =
            await this.employeeRepository.updateOnboardingStatusIfEligible(
              id,
              OnboardingStatus.INVITED,
              actorId,
              s,
            );
          if (!updatedEmployee) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              'Employee onboarding status or employment state was concurrently modified',
              HttpStatus.CONFLICT,
            );
          }

          // Create transaction-aware audit log
          await this.auditLogsService.createAuditLog(
            {
              action: AuditAction.EMPLOYEE_INVITED,
              targetModel: AuditTargetModel.EMPLOYEE,
              targetId: id,
              actorId,
              details: {
                email,
                invitationTokenId: savedToken._id.toString(),
                expiresAt,
                ...(options.allowReplaceActive ? { resend: true } : {}),
              },
              ipAddress: metadata.ipAddress,
              userAgent: metadata.userAgent,
            },
            s,
          );
        });
      } catch (txError: unknown) {
        if (
          (txError as { code?: number })?.code === 11000 ||
          (txError as { message?: string })?.message?.includes('E11000') ||
          (
            txError as { hasErrorLabel?: (label: string) => boolean }
          )?.hasErrorLabel?.('DuplicateKey')
        ) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'An active invitation already exists for this employee',
            HttpStatus.CONFLICT,
          );
        }
        throw txError;
      }
    } finally {
      await session.endSession();
    }

    // 9. Send invitation email AFTER transaction has committed
    let emailSent = false;
    try {
      const recipientName = `${employee.firstName} ${employee.lastName}`.trim();
      emailSent = await this.invitationEmailService.sendInvitationEmail({
        to: email,
        recipientName,
        rawToken,
        expiresAt,
      });
      if (!emailSent) {
        this.logger.warn(
          `Invitation token persisted for employee ${id.toString()} (${email}), but SMTP email delivery was not accepted. Safe to retry via resend.`,
        );
      }
    } catch (emailError) {
      this.logger.error(
        `Failed to send invitation email to ${email} for employee ${id.toString()}: ${(emailError as Error).message}`,
      );
      emailSent = false;
    }

    // 10. Return safe API response (token is NEVER returned or stored in logs)
    return {
      employeeId: id.toString(),
      email,
      onboardingStatus: OnboardingStatus.INVITED,
      invitationStatus: InvitationTokenStatus.PENDING,
      expiresAt,
      emailSent,
      message: emailSent
        ? 'Invitation created and email sent successfully.'
        : 'Invitation created successfully, but the invitation email could not be delivered.',
    };
  }

  /**
   * Retrieves employee counts grouped by employment status for the HR Dashboard.
   */
  async getEmploymentStatusSummary() {
    return this.employeeRepository.getEmploymentStatusSummary();
  }

  /**
   * Retrieves onboarding progress metrics for the HR Dashboard.
   */
  async getOnboardingOverviewSummary() {
    return this.employeeRepository.getOnboardingOverviewSummary();
  }
}
