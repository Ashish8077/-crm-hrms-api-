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
import { AuthorizationService } from '../authorization/authorization.service';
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
  EmploymentStatus,
  EssSelfServiceAllowedStatuses,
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
import { PayrollPeriodRepository } from '../payroll-periods/repositories/payroll-period.repository';
import { PayrollPeriodStatus } from '../payroll-periods/constants/payroll-period.constant';
import { ATTENDANCE_CONSTANTS } from '../attendance/constants/attendance.constant';
import { AttendanceCalculationUtil } from '../attendance/utils/attendance-calculation.util';
import { evaluateEmployeePayrollPeriodEligibility } from './utils/payroll-eligibility.util';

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
    @Inject(forwardRef(() => PayrollPeriodRepository))
    private readonly payrollPeriodRepository?: PayrollPeriodRepository,
  ) {}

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
      await this.validateReportingManager(
        reportingManagerId,
        employeeId,
        session,
      );
    }
  }

  private async validateReportingManager(
    managerId: Types.ObjectId,
    employeeId?: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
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
      !ActiveEmploymentStatuses.includes(manager.employmentStatus)
    ) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Reporting manager not found or inactive',
        HttpStatus.NOT_FOUND,
      );
    }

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
  }

  async create(
    dto: CreateEmployeeDto,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<EmployeeResponse> {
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

    const session = await this.connection.startSession();
    let result: EmployeeResponse;

    try {
      await session.withTransaction(async (session: ClientSession) => {
        await this.validateRelationships(
          new Types.ObjectId(dto.departmentId),
          new Types.ObjectId(dto.designationId),
          new Types.ObjectId(dto.branchId),
          dto.teamId ? new Types.ObjectId(dto.teamId) : null,
          dto.reportingManagerId
            ? new Types.ObjectId(dto.reportingManagerId)
            : null,
          undefined,
          { session },
        );

        const createData = EmployeeMapper.toCreateData(dto);
        createData.employeeCode =
          await this.employeeRepository.getNextEmployeeCode();
        createData.createdBy = actorId;
        createData.updatedBy = actorId;

        const employee = await this.employeeRepository.create(
          createData,
          session,
        );

        const auditLogData = {
          action: AuditAction.EMPLOYEE_CREATED,
          targetModel: AuditTargetModel.EMPLOYEE,
          targetId: employee._id,
          actorId,
          details: { after: EmployeeMapper.toResponse(employee) },
          ipAddress: metadata.ipAddress,
          userAgent: metadata.userAgent,
        }; // Force IDE re-lint

        await this.auditLogsService.createAuditLog(auditLogData, session);

        result = EmployeeMapper.toResponse(employee);
      });
    } finally {
      await session.endSession();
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

  async getById(id: Types.ObjectId): Promise<EmployeeResponse> {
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
  ): Promise<MaskedBankDetailsResponseDto | null> {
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
  ): Promise<PaginatedResult<EmployeeResponse>> {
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

  private async getActorPermissionSet(
    actorId: Types.ObjectId,
    roleIds?: Types.ObjectId[],
  ): Promise<{ isSuperAdmin: boolean; permissions: Set<string> }> {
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
      return {
        isSuperAdmin,
        permissions: new Set(ctx.permissions),
      };
    }

    if (!effectiveRoleIds.length) {
      return { isSuperAdmin: false, permissions: new Set<string>() };
    }

    const activeRoles =
      await this.roleRepository.findActiveByIds(effectiveRoleIds);
    const isSuperAdmin = activeRoles.some(
      (role) => role.key === (SystemRole.SUPER_ADMIN as string),
    );
    if (isSuperAdmin) {
      return { isSuperAdmin: true, permissions: new Set<string>(['*']) };
    }

    const permissionIds = Array.from(
      new Set(
        activeRoles.flatMap((role) =>
          (role.permissionIds ?? []).map((id) => id.toString()),
        ),
      ),
    ).map((id) => new Types.ObjectId(id));

    if (!permissionIds.length) {
      return { isSuperAdmin: false, permissions: new Set<string>() };
    }

    const activePermissions =
      await this.permissionRepository.findActiveByIds(permissionIds);
    return {
      isSuperAdmin: false,
      permissions: new Set(
        activePermissions
          .map((p) => p.key)
          .filter((k): k is string => Boolean(k)),
      ),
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
    const { isSuperAdmin, permissions } = await this.getActorPermissionSet(
      actorId,
      roleIds,
    );
    const has = (key: string) => isSuperAdmin || permissions.has(key);
    const hasAny = (keys: readonly string[]) => keys.some(has);

    const purpose = query.purpose ?? EmployeeLookupPurpose.DIRECTORY;
    const canViewEmployees = has(PermissionKeys.EMPLOYEES_VIEW);
    const canAssignEmployees = has(PermissionKeys.EMPLOYEES_ASSIGN);

    if (query.unlinkedOnly === true && !canAssignEmployees) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permission to list unlinked employees',
        HttpStatus.FORBIDDEN,
      );
    }

    let includeWorkEmail = canViewEmployees;
    let reportingManagerId: Types.ObjectId | undefined;
    let requiresTeamScope = false;

    switch (purpose) {
      case EmployeeLookupPurpose.DIRECTORY: {
        if (!canViewEmployees) {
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
          PermissionKeys.EMPLOYEES_VIEW,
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
        break;
      }

      case EmployeeLookupPurpose.LEAVES: {
        const orgLeavePerms = [
          PermissionKeys.EMPLOYEES_VIEW,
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
          PermissionKeys.EMPLOYEES_VIEW,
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
      reportingManagerId,
    });
    return {
      data: result.data.map((e) =>
        EmployeeMapper.toLookupResponse(e, { includeWorkEmail }),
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

        if (dto.workEmail && dto.workEmail !== employeeBefore.workEmail) {
          const existingEmail = await this.employeeRepository.findByWorkEmail(
            dto.workEmail,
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

        const updateData = EmployeeMapper.toUpdateData(dto);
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
      });
    } finally {
      await session.endSession();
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

    try {
      await session.withTransaction(async (session: ClientSession) => {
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

        const isOffboarding =
          dto.employmentStatus === EmploymentStatus.RESIGNED ||
          dto.employmentStatus === EmploymentStatus.TERMINATED;

        const clearedDirectReportsCount = isOffboarding
          ? typeof this.employeeRepository
              .clearReportingManagerForDirectReports === 'function'
            ? await this.employeeRepository.clearReportingManagerForDirectReports(
                id,
                actorId,
                session,
              )
            : 0
          : 0;

        const removedHrmsRoleIds: Types.ObjectId[] = [];
        const preservedRoleIds: Types.ObjectId[] = [];
        const mixedRoleIds: Types.ObjectId[] = [];

        if (isOffboarding && employeeBefore.userId) {
          const user = await this.userRepository.findById(
            employeeBefore.userId,
            session,
          );

          if (user && user.roleIds && user.roleIds.length > 0) {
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
              permissionMap.set(perm._id.toString(), perm.module.toLowerCase());
            }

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

              if (hasHrms && !hasCrm) {
                removedHrmsRoleIds.push(role._id);
              } else if (hasHrms && hasCrm) {
                mixedRoleIds.push(role._id);
                preservedRoleIds.push(role._id);
              } else {
                preservedRoleIds.push(role._id);
              }
            }

            if (removedHrmsRoleIds.length > 0) {
              const removedSet = new Set(
                removedHrmsRoleIds.map((rid) => rid.toString()),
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

            if (mixedRoleIds.length > 0) {
              this.logger.warn(
                `User ${user._id.toString()} has mixed CRM/HRMS roles that were preserved during offboarding: ${mixedRoleIds.map((rid) => rid.toString()).join(', ')}. Manual administrative review is required.`,
              );
            }
          }
        }

        const auditDetails: Record<string, unknown> = {
          from: employeeBefore.employmentStatus,
          to: employeeAfter.employmentStatus,
          reason: dto.reason || null,
        };

        if (isOffboarding) {
          auditDetails.clearedDirectReportsCount = clearedDirectReportsCount;
        }

        if (isOffboarding && employeeBefore.userId) {
          auditDetails.removedHrmsRoleIds = removedHrmsRoleIds.map((rid) =>
            rid.toString(),
          );
          auditDetails.preservedRoleIds = preservedRoleIds.map((rid) =>
            rid.toString(),
          );
          auditDetails.mixedRoleIds = mixedRoleIds.map((rid) => rid.toString());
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

        // Policy for direct reports: clear reportingManagerId to null on active direct reports
        // so active employees do not keep dangling references to a soft-deleted manager,
        // while preserving subordinate profiles, user links, and CRM access.
        const clearedDirectReportsCount =
          typeof this.employeeRepository
            .clearReportingManagerForDirectReports === 'function'
            ? await this.employeeRepository.clearReportingManagerForDirectReports(
                id,
                actorId,
                session,
              )
            : 0;

        // Keep userId on the soft-deleted Employee document so historical audit links remain intact
        // and HrmsAccessGuard can distinguish soft-deleted employees from unlinked Admin/HR users.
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
            clearedDirectReportsCount,
          },
          ipAddress: metadata.ipAddress,
          userAgent: metadata.userAgent,
        };

        await this.auditLogsService.createAuditLog(auditLogData, session);
      });
    } finally {
      await session.endSession();
    }
  }

  async getStatusHistory(
    employeeId: Types.ObjectId,
    query: GetEmployeeStatusHistoryQueryDto,
  ) {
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
