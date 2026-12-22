import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import { AttendanceCalculationUtil } from '../utils/attendance-calculation.util';
import {
  WORK_MODE_REQUEST_CONSTANTS,
  WorkMode,
  WorkModeRequestStatus,
  WorkModeRequestType,
  mapWorkModeToRequestType,
} from '../constants/attendance.constant';
import {
  WorkModeRequestLean,
  WorkModeRequestRepository,
} from '../repositories/work-mode-request.repository';
import {
  WorkModeRequestMapper,
  WorkModeRequestResponse,
} from '../mappers/work-mode-request.mapper';
import {
  CancelWorkModeRequestDto,
  CreateWorkModeRequestDto,
  ListWorkModeRequestQueryDto,
  RejectWorkModeRequestDto,
  ReviewWorkModeRequestDto,
} from '../dto/work-mode-request.dto';
import {
  EmployeeLean,
  EmployeeRepository,
} from '../../employees/repositories/employee.repository';
import {
  ActiveEmploymentStatuses,
  EmploymentStatus,
} from '../../employees/constants/employee.constant';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { AuthorizationService } from '../../authorization/authorization.service';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { ClientMetadata } from '../../../common/types/client-metadata.type';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';
import { CrmNotificationsService } from '../../dashboard/services/crm-notifications.service';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function parseIsoCalendarDayUtc(dateStr: string): Date | null {
  if (!ISO_DATE_REGEX.test(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
  if (
    utc.getUTCFullYear() !== y ||
    utc.getUTCMonth() + 1 !== m ||
    utc.getUTCDate() !== d
  ) {
    return null;
  }
  return utc;
}

@Injectable()
export class WorkModeRequestService {
  constructor(
    private readonly workModeRequestRepository: WorkModeRequestRepository,
    private readonly employeeRepository: EmployeeRepository,
    private readonly branchRepository: BranchRepository,
    private readonly authorizationService: AuthorizationService,
    private readonly auditLogsService: AuditLogsService,
    @InjectConnection() private readonly connection: Connection,
    @Optional()
    private readonly crmNotificationsService?: CrmNotificationsService,
  ) {}

  private async resolveEmployeeTimezone(
    employee: EmployeeLean,
  ): Promise<string> {
    if (employee.branchId) {
      const branch = await this.branchRepository.findById(employee.branchId);
      if (branch?.timezone) return branch.timezone;
    }
    return undefined as unknown as string;
  }

  private resolveEffectiveExitDateStr(
    employee: EmployeeLean,
    branchTimezone?: string,
  ): string | null {
    const emp = employee as {
      employmentStatus?: EmploymentStatus;
      lastWorkingDate?: Date;
      resignationDate?: Date;
      terminationDate?: Date;
    };

    let effectiveEndDate: Date | undefined;
    if (emp.employmentStatus === EmploymentStatus.TERMINATED) {
      effectiveEndDate =
        emp.lastWorkingDate && emp.terminationDate
          ? emp.lastWorkingDate < emp.terminationDate
            ? emp.lastWorkingDate
            : emp.terminationDate
          : (emp.terminationDate ?? emp.lastWorkingDate ?? emp.resignationDate);
    } else if (
      emp.employmentStatus === EmploymentStatus.RESIGNED ||
      emp.employmentStatus === EmploymentStatus.NOTICE_PERIOD
    ) {
      effectiveEndDate =
        emp.lastWorkingDate ?? emp.resignationDate ?? emp.terminationDate;
    } else {
      effectiveEndDate =
        emp.lastWorkingDate ?? emp.terminationDate ?? emp.resignationDate;
    }

    if (!effectiveEndDate) return null;
    return AttendanceCalculationUtil.getAttendanceDateString(
      effectiveEndDate,
      branchTimezone,
    );
  }

  private async getEligibleApplicant(
    actorId: Types.ObjectId,
  ): Promise<{ employee: EmployeeLean; timezone?: string }> {
    const employee = await this.employeeRepository.findByUserId(actorId);
    if (!employee) {
      const deletedEmployee =
        typeof this.employeeRepository.findSoftDeletedByUserId === 'function'
          ? await this.employeeRepository.findSoftDeletedByUserId(actorId)
          : null;
      if (deletedEmployee) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Operational HRMS access is not permitted because your linked employee record has been deleted.',
          HttpStatus.FORBIDDEN,
        );
      }
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee profile not found for authenticated user',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!ActiveEmploymentStatuses.includes(employee.employmentStatus)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Employees with status '${employee.employmentStatus}' cannot submit WFH or On Duty requests`,
        HttpStatus.FORBIDDEN,
      );
    }

    const timezone = await this.resolveEmployeeTimezone(employee);
    return { employee, timezone };
  }

  private validateDateRange(
    startDate: string,
    endDate: string,
    employee: EmployeeLean,
    timezone?: string,
  ): number {
    const startUtc = parseIsoCalendarDayUtc(startDate);
    const endUtc = parseIsoCalendarDayUtc(endDate);

    if (!startUtc || !endUtc) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid calendar date in startDate or endDate',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (startDate > endDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'startDate must not be later than endDate',
        HttpStatus.BAD_REQUEST,
      );
    }

    const totalDays =
      Math.round(
        (endUtc.getTime() - startUtc.getTime()) / (24 * 60 * 60 * 1000),
      ) + 1;
    if (totalDays > WORK_MODE_REQUEST_CONSTANTS.MAX_DATE_RANGE_DAYS) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Date range cannot exceed ${WORK_MODE_REQUEST_CONSTANTS.MAX_DATE_RANGE_DAYS} days`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (employee.dateOfJoining) {
      const joiningDateStr = AttendanceCalculationUtil.getAttendanceDateString(
        employee.dateOfJoining,
        timezone,
      );
      if (startDate < joiningDateStr) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Cannot apply prior to date of joining (${joiningDateStr})`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    const effectiveEndStr = this.resolveEffectiveExitDateStr(
      employee,
      timezone,
    );
    if (effectiveEndStr && endDate > effectiveEndStr) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot apply beyond separation or last working date (${effectiveEndStr})`,
        HttpStatus.BAD_REQUEST,
      );
    }

    return totalDays;
  }

  private async fetchEmployeeSummaryMap(
    records: ReadonlyArray<{ employeeId: Types.ObjectId }>,
  ) {
    if (
      records.length === 0 ||
      typeof this.employeeRepository.findSummariesByIds !== 'function'
    ) {
      return undefined;
    }
    return this.employeeRepository.findSummariesByIds(
      records.map((r) => r.employeeId),
    );
  }

  private async authorizeDecision(
    actorId: Types.ObjectId,
    targetEmployeeId: Types.ObjectId,
    action: 'approve' | 'reject',
  ): Promise<{
    approverEmployee: EmployeeLean | null;
    requestedEmployee: EmployeeLean;
    isReportingManager: boolean;
  }> {
    const approverEmployee =
      await this.employeeRepository.findByUserId(actorId);

    if (!approverEmployee) {
      const deletedEmployee =
        typeof this.employeeRepository.findSoftDeletedByUserId === 'function'
          ? await this.employeeRepository.findSoftDeletedByUserId(actorId)
          : null;
      if (deletedEmployee) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Operational HRMS access is not permitted because your linked employee record has been deleted.',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    if (
      approverEmployee &&
      targetEmployeeId.toString() === approverEmployee._id.toString()
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        action === 'approve'
          ? 'Self-approval of WFH or On Duty requests is strictly prohibited'
          : 'Self-rejection of WFH or On Duty requests is strictly prohibited',
        HttpStatus.FORBIDDEN,
      );
    }

    const requestedEmployee =
      await this.employeeRepository.findById(targetEmployeeId);
    if (!requestedEmployee) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee associated with request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const isApproverOperational =
      !approverEmployee ||
      ActiveEmploymentStatuses.includes(approverEmployee.employmentStatus);
    const isTargetOperational = ActiveEmploymentStatuses.includes(
      requestedEmployee.employmentStatus,
    );

    const isReportingManager = Boolean(
      approverEmployee &&
      isApproverOperational &&
      isTargetOperational &&
      requestedEmployee.reportingManagerId &&
      requestedEmployee.reportingManagerId.toString() ===
        approverEmployee._id.toString(),
    );

    const hasApprovePermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.ATTENDANCE_APPROVE,
    );

    if (
      !isReportingManager &&
      !(isApproverOperational && hasApprovePermission)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You are not authorized to approve or reject this WFH / On Duty request',
        HttpStatus.FORBIDDEN,
      );
    }

    return {
      approverEmployee,
      requestedEmployee,
      isReportingManager,
    };
  }

  private async getActiveDirectReports(
    managerEmployeeId: Types.ObjectId,
  ): Promise<EmployeeLean[]> {
    const directReports =
      typeof this.employeeRepository.findActiveByReportingManager === 'function'
        ? await this.employeeRepository.findActiveByReportingManager(
            managerEmployeeId,
          )
        : typeof this.employeeRepository.findByReportingManager === 'function'
          ? await this.employeeRepository.findByReportingManager(
              managerEmployeeId,
            )
          : [];

    const managerIdStr = managerEmployeeId.toString();
    return directReports.filter(
      (emp) =>
        !emp.deletedAt &&
        emp._id.toString() !== managerIdStr &&
        ActiveEmploymentStatuses.includes(emp.employmentStatus),
    );
  }

  /**
   * Used by AttendanceService.checkIn to enforce approved WFH or ON_DUTY requests.
   */
  async findApprovedRequestForAttendance(
    employeeId: Types.ObjectId | string,
    attendanceDate: string,
    workMode: WorkMode,
  ): Promise<WorkModeRequestLean | null> {
    const requestType = mapWorkModeToRequestType(workMode);
    if (!requestType) return null;
    return this.workModeRequestRepository.findApprovedForEmployeeAndDate(
      employeeId,
      attendanceDate,
      requestType,
    );
  }

  /**
   * Used by AttendanceService.getTodayStatus to show employee's active approved mode for today.
   */
  async findAnyApprovedRemoteForAttendanceDate(
    employeeId: Types.ObjectId | string,
    attendanceDate: string,
  ): Promise<WorkModeRequestLean | null> {
    return this.workModeRequestRepository.findApprovedForEmployeeAndDate(
      employeeId,
      attendanceDate,
    );
  }

  async createRequest(
    actorId: Types.ObjectId,
    dto: CreateWorkModeRequestDto,
    metadata: ClientMetadata,
  ): Promise<WorkModeRequestResponse> {
    const { employee, timezone } = await this.getEligibleApplicant(actorId);
    const startDate = dto.startDate.trim();
    const endDate = (dto.endDate ?? dto.startDate).trim();
    const totalDays = this.validateDateRange(
      startDate,
      endDate,
      employee,
      timezone,
    );

    if (dto.requestType === WorkModeRequestType.ON_DUTY) {
      if (!dto.purpose?.trim() || !dto.destination?.trim()) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Purpose and destination are required for On Duty requests',
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    const session = await this.connection.startSession();
    let created!: WorkModeRequestLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const overlapping =
          await this.workModeRequestRepository.findOverlappingRequest(
            employee._id,
            startDate,
            endDate,
            [WorkModeRequestStatus.PENDING, WorkModeRequestStatus.APPROVED],
            undefined,
            s,
          );

        if (overlapping) {
          const isSameType = overlapping.requestType === dto.requestType;
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            isSameType
              ? `Duplicate or overlapping ${dto.requestType} request already exists for dates ${overlapping.startDate} to ${overlapping.endDate} (${overlapping.status})`
              : `Conflicting ${overlapping.requestType} request (${overlapping.status}) already exists for dates ${overlapping.startDate} to ${overlapping.endDate}`,
            HttpStatus.CONFLICT,
          );
        }

        const now = new Date();
        created = await this.workModeRequestRepository.create(
          {
            employeeId: employee._id,
            reportingManagerId: employee.reportingManagerId ?? null,
            requestType: dto.requestType,
            startDate,
            endDate,
            totalDays,
            reason: dto.reason.trim(),
            purpose:
              dto.requestType === WorkModeRequestType.ON_DUTY
                ? (dto.purpose?.trim() ?? null)
                : null,
            destination:
              dto.requestType === WorkModeRequestType.ON_DUTY
                ? (dto.destination?.trim() ?? null)
                : null,
            attachmentUrl: dto.attachmentUrl?.trim() || null,
            status: WorkModeRequestStatus.PENDING,
            appliedAt: now,
            approvalHistory: [
              {
                actorId,
                fromStatus: WorkModeRequestStatus.PENDING,
                toStatus: WorkModeRequestStatus.PENDING,
                remarks: 'Request submitted',
                timestamp: now,
                isOverride: false,
              },
            ],
            deletedAt: null,
            deletedBy: null,
          },
          s,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.WORK_MODE_REQUEST_CREATED,
            targetId: created._id,
            targetModel: AuditTargetModel.ATTENDANCE_WORK_MODE_REQUEST,
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
            details: {
              employeeId: employee._id,
              requestType: dto.requestType,
              startDate,
              endDate,
              totalDays,
            },
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    if (this.crmNotificationsService) {
      const approvers =
        await this.crmNotificationsService.resolveManagerAndApproverUserIds({
          reportingManagerEmployeeId: employee.reportingManagerId,
          fallbackPermissionKeys: [PermissionKeys.ATTENDANCE_APPROVE],
        });
      await this.crmNotificationsService.notifyManyUsersSafe(approvers, {
        actorUserId: actorId,
        category: NotificationCategory.ATTENDANCE_WORK_MODE,
        title: `${dto.requestType} Request (${startDate} to ${endDate})`,
        message: `${dto.requestType} request (${totalDays} day(s)) submitted for approval.`,
        entityType: 'WorkModeRequest',
        entityId: created._id,
        idempotencyKey: `att:wm:req:${created._id.toString()}`,
      });
    }

    const empMap = await this.fetchEmployeeSummaryMap([created]);
    return WorkModeRequestMapper.toResponse(
      created,
      empMap?.get(created.employeeId.toString()),
    );
  }

  async listMyRequests(
    actorId: Types.ObjectId,
    query: ListWorkModeRequestQueryDto,
  ): Promise<PaginatedResult<WorkModeRequestResponse>> {
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'startDate must not be later than endDate',
        HttpStatus.BAD_REQUEST,
      );
    }

    const employee = await this.employeeRepository.findByUserId(actorId);
    if (!employee) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee profile not found for authenticated user',
        HttpStatus.NOT_FOUND,
      );
    }

    const filter: Record<string, unknown> = { employeeId: employee._id };
    if (query.requestType) filter.requestType = query.requestType;
    if (query.status) filter.status = query.status;
    if (query.startDate) filter.endDate = { $gte: query.startDate };
    if (query.endDate) filter.startDate = { $lte: query.endDate };

    const result = await this.workModeRequestRepository.findList(
      filter,
      query.page || 1,
      query.limit || 20,
    );

    const empMap = await this.fetchEmployeeSummaryMap(result.data);
    return {
      data: WorkModeRequestMapper.toResponseList(result.data, empMap),
      meta: result.meta,
    };
  }

  async getPendingApprovals(
    actorId: Types.ObjectId,
    query: ListWorkModeRequestQueryDto,
  ): Promise<PaginatedResult<WorkModeRequestResponse>> {
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'startDate must not be later than endDate',
        HttpStatus.BAD_REQUEST,
      );
    }

    const currentEmployee = await this.employeeRepository.findByUserId(actorId);
    if (!currentEmployee) {
      const deletedEmployee =
        typeof this.employeeRepository.findSoftDeletedByUserId === 'function'
          ? await this.employeeRepository.findSoftDeletedByUserId(actorId)
          : null;
      if (deletedEmployee) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Operational HRMS access is not permitted because your linked employee record has been deleted.',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    const hasApprovePermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.ATTENDANCE_APPROVE,
    );
    const hasViewPermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.ATTENDANCE_VIEW,
    );
    const hasBroadAccess = hasApprovePermission || hasViewPermission;
    const page = query.page || 1;
    const limit = query.limit || 20;
    const isOperational =
      !currentEmployee ||
      ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus);

    if (!isOperational) {
      return {
        data: [],
        meta: buildPaginationMeta(0, page, limit),
      };
    }

    const filter: Record<string, unknown> = {
      status: WorkModeRequestStatus.PENDING,
    };

    if (query.scope === 'org') {
      if (!hasBroadAccess) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permission to view organization pending approvals',
          HttpStatus.FORBIDDEN,
        );
      }
      if (query.employeeId) {
        filter.employeeId = new Types.ObjectId(query.employeeId);
      } else if (currentEmployee) {
        // Exclude own requests from HR approval inbox (self-approval is forbidden)
        filter.employeeId = { $ne: currentEmployee._id };
      }
    } else if (query.scope === 'team' || !hasBroadAccess) {
      if (!currentEmployee) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permission to view pending approvals',
          HttpStatus.FORBIDDEN,
        );
      }

      const directReports = await this.getActiveDirectReports(
        currentEmployee._id,
      );
      const directReportIds = directReports.map((emp) => emp._id);
      if (directReportIds.length === 0) {
        return {
          data: [],
          meta: buildPaginationMeta(0, page, limit),
        };
      }

      if (query.employeeId) {
        const isDirectReport = directReportIds.some(
          (id) => id.toString() === query.employeeId,
        );
        if (!isDirectReport) {
          return {
            data: [],
            meta: buildPaginationMeta(0, page, limit),
          };
        }
        filter.employeeId = new Types.ObjectId(query.employeeId);
      } else {
        filter.employeeId = { $in: directReportIds };
      }
    } else {
      if (query.employeeId) {
        filter.employeeId = new Types.ObjectId(query.employeeId);
      } else if (currentEmployee) {
        // Exclude own requests from HR approval inbox (self-approval is forbidden)
        filter.employeeId = { $ne: currentEmployee._id };
      }
    }

    if (query.requestType) filter.requestType = query.requestType;
    if (query.startDate) filter.endDate = { $gte: query.startDate };
    if (query.endDate) filter.startDate = { $lte: query.endDate };

    const result = await this.workModeRequestRepository.findList(
      filter,
      page,
      limit,
    );

    const empMap = await this.fetchEmployeeSummaryMap(result.data);
    return {
      data: WorkModeRequestMapper.toResponseList(result.data, empMap),
      meta: result.meta,
    };
  }

  async listRequests(
    actorId: Types.ObjectId,
    query: ListWorkModeRequestQueryDto,
  ): Promise<PaginatedResult<WorkModeRequestResponse>> {
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'startDate must not be later than endDate',
        HttpStatus.BAD_REQUEST,
      );
    }

    const currentEmployee = await this.employeeRepository.findByUserId(actorId);
    const hasApprovePermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.ATTENDANCE_APPROVE,
    );
    const hasViewPermission = await this.authorizationService.hasPermission(
      actorId,
      PermissionKeys.ATTENDANCE_VIEW,
    );
    const hasBroadAccess = hasApprovePermission || hasViewPermission;
    const page = query.page || 1;
    const limit = query.limit || 20;

    const filter: Record<string, unknown> = {};

    if (query.scope === 'org') {
      if (!hasBroadAccess) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permission to view organization WFH / On Duty requests',
          HttpStatus.FORBIDDEN,
        );
      }
      if (query.employeeId) {
        filter.employeeId = new Types.ObjectId(query.employeeId);
      }
    } else if (query.scope === 'team') {
      if (
        !currentEmployee ||
        !ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus)
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Active linked employee profile required to view team WFH / On Duty requests',
          HttpStatus.FORBIDDEN,
        );
      }

      const directReports = await this.getActiveDirectReports(
        currentEmployee._id,
      );
      const directReportIds = directReports.map((emp) => emp._id);

      if (query.employeeId) {
        const isDirectReport = directReportIds.some(
          (id) => id.toString() === query.employeeId,
        );
        if (!isDirectReport) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permission to view employee WFH / On Duty requests',
            HttpStatus.FORBIDDEN,
          );
        }
        filter.employeeId = new Types.ObjectId(query.employeeId);
      } else {
        if (directReportIds.length === 0) {
          return {
            data: [],
            meta: buildPaginationMeta(0, page, limit),
          };
        }
        filter.employeeId = { $in: directReportIds };
      }
    } else if (query.employeeId) {
      const targetEmployeeId = new Types.ObjectId(query.employeeId);
      const isSelf =
        currentEmployee?._id.toString() === targetEmployeeId.toString();

      if (!isSelf && !hasBroadAccess) {
        const targetEmployee =
          await this.employeeRepository.findById(targetEmployeeId);
        if (!targetEmployee) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Target employee not found',
            HttpStatus.NOT_FOUND,
          );
        }

        const isReportingManager = Boolean(
          currentEmployee &&
          ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus) &&
          ActiveEmploymentStatuses.includes(targetEmployee.employmentStatus) &&
          targetEmployee.reportingManagerId &&
          targetEmployee.reportingManagerId.toString() ===
            currentEmployee._id.toString(),
        );

        if (!isReportingManager) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permission to view employee WFH / On Duty requests',
            HttpStatus.FORBIDDEN,
          );
        }
      }

      filter.employeeId = targetEmployeeId;
    } else if (!hasBroadAccess) {
      if (!currentEmployee) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Employee profile not found for authenticated user',
          HttpStatus.NOT_FOUND,
        );
      }

      const directReports = await this.getActiveDirectReports(
        currentEmployee._id,
      );
      const allowedIds = [
        currentEmployee._id,
        ...directReports.map((emp) => emp._id),
      ];
      filter.employeeId = { $in: allowedIds };
    }

    if (query.requestType) filter.requestType = query.requestType;
    if (query.status) filter.status = query.status;
    if (query.startDate) filter.endDate = { $gte: query.startDate };
    if (query.endDate) filter.startDate = { $lte: query.endDate };

    const result = await this.workModeRequestRepository.findList(
      filter,
      page,
      limit,
    );

    const empMap = await this.fetchEmployeeSummaryMap(result.data);
    return {
      data: WorkModeRequestMapper.toResponseList(result.data, empMap),
      meta: result.meta,
    };
  }

  async getRequestById(
    actorId: Types.ObjectId,
    id: Types.ObjectId,
  ): Promise<WorkModeRequestResponse> {
    const request = await this.workModeRequestRepository.findById(id);
    if (!request) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Work mode request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const hasBroadAccess =
      (await this.authorizationService.hasPermission(
        actorId,
        PermissionKeys.ATTENDANCE_APPROVE,
      )) ||
      (await this.authorizationService.hasPermission(
        actorId,
        PermissionKeys.ATTENDANCE_VIEW,
      ));

    if (!hasBroadAccess) {
      const currentEmployee =
        await this.employeeRepository.findByUserId(actorId);
      const targetEmployee = await this.employeeRepository.findById(
        request.employeeId,
      );
      const isSelf =
        currentEmployee?._id.toString() === request.employeeId.toString();
      const isReportingManager = Boolean(
        currentEmployee &&
        ActiveEmploymentStatuses.includes(currentEmployee.employmentStatus) &&
        targetEmployee &&
        ActiveEmploymentStatuses.includes(targetEmployee.employmentStatus) &&
        targetEmployee.reportingManagerId &&
        targetEmployee.reportingManagerId.toString() ===
          currentEmployee._id.toString(),
      );

      if (!isSelf && !isReportingManager) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permission to view this work mode request',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    const empMap = await this.fetchEmployeeSummaryMap([request]);
    return WorkModeRequestMapper.toResponse(
      request,
      empMap?.get(request.employeeId.toString()),
    );
  }

  async approveRequest(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    dto: ReviewWorkModeRequestDto,
    metadata: ClientMetadata,
  ): Promise<WorkModeRequestResponse> {
    const existing = await this.workModeRequestRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Work mode request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (existing.status !== WorkModeRequestStatus.PENDING) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Cannot process. Request is already ${existing.status}`,
        HttpStatus.CONFLICT,
      );
    }

    const { isReportingManager } = await this.authorizeDecision(
      actorId,
      existing.employeeId,
      'approve',
    );

    const remarks = ReviewWorkModeRequestDto.resolveRemarks(dto);
    const now = new Date();
    const session = await this.connection.startSession();
    let updated: WorkModeRequestLean | null = null;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const overlappingApproved =
          await this.workModeRequestRepository.findOverlappingRequest(
            existing.employeeId,
            existing.startDate,
            existing.endDate,
            [WorkModeRequestStatus.APPROVED],
            id,
            s,
          );

        if (overlappingApproved) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            `Conflicting approved ${overlappingApproved.requestType} request already covers dates ${overlappingApproved.startDate} to ${overlappingApproved.endDate}`,
            HttpStatus.CONFLICT,
          );
        }

        updated = await this.workModeRequestRepository.updateStatusAtomic(
          id,
          WorkModeRequestStatus.PENDING,
          WorkModeRequestStatus.APPROVED,
          actorId,
          now,
          {
            actorId,
            fromStatus: WorkModeRequestStatus.PENDING,
            toStatus: WorkModeRequestStatus.APPROVED,
            ...(remarks ? { remarks } : {}),
            timestamp: now,
            isOverride: !isReportingManager,
          },
          {
            reviewRemarks: remarks ?? null,
          },
          s,
        );

        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Cannot process. Request state changed concurrently or is no longer pending',
            HttpStatus.CONFLICT,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.WORK_MODE_REQUEST_APPROVED,
            targetId: id,
            targetModel: AuditTargetModel.ATTENDANCE_WORK_MODE_REQUEST,
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
            details: {
              employeeId: existing.employeeId,
              requestType: existing.requestType,
              startDate: existing.startDate,
              endDate: existing.endDate,
              reviewRemarks: remarks ?? null,
              isOverride: !isReportingManager,
            },
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    if (this.crmNotificationsService) {
      const empUsers =
        await this.crmNotificationsService.resolveEmployeeUserIds([
          existing.employeeId,
        ]);
      const empUserId = empUsers.get(existing.employeeId.toString());
      if (empUserId) {
        await this.crmNotificationsService.notifyUserSafe({
          recipientUserId: empUserId,
          actorUserId: actorId,
          category: NotificationCategory.ATTENDANCE_WORK_MODE,
          title: `${existing.requestType} Request Approved`,
          message: `Your ${existing.requestType} request (${existing.startDate} to ${existing.endDate}) was approved.`,
          entityType: 'WorkModeRequest',
          entityId: updated!._id,
          idempotencyKey: `att:wm:app:${updated!._id.toString()}`,
        });
      }
    }

    const empMap = await this.fetchEmployeeSummaryMap([updated!]);
    return WorkModeRequestMapper.toResponse(
      updated!,
      empMap?.get(updated!.employeeId.toString()),
    );
  }

  async rejectRequest(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    dto: RejectWorkModeRequestDto,
    metadata: ClientMetadata,
  ): Promise<WorkModeRequestResponse> {
    const existing = await this.workModeRequestRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Work mode request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (existing.status !== WorkModeRequestStatus.PENDING) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Cannot process. Request is already ${existing.status}`,
        HttpStatus.CONFLICT,
      );
    }

    const reason = dto.reason?.trim();
    if (
      !reason ||
      reason.length < WORK_MODE_REQUEST_CONSTANTS.REJECTION_REASON_MIN_LENGTH
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Rejection reason must be at least ${WORK_MODE_REQUEST_CONSTANTS.REJECTION_REASON_MIN_LENGTH} characters`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const { isReportingManager } = await this.authorizeDecision(
      actorId,
      existing.employeeId,
      'reject',
    );

    const now = new Date();
    const session = await this.connection.startSession();
    let updated: WorkModeRequestLean | null = null;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        updated = await this.workModeRequestRepository.updateStatusAtomic(
          id,
          WorkModeRequestStatus.PENDING,
          WorkModeRequestStatus.REJECTED,
          actorId,
          now,
          {
            actorId,
            fromStatus: WorkModeRequestStatus.PENDING,
            toStatus: WorkModeRequestStatus.REJECTED,
            remarks: reason,
            timestamp: now,
            isOverride: !isReportingManager,
          },
          {
            rejectionReason: reason,
            reviewRemarks: reason,
          },
          s,
        );

        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Cannot process. Request state changed concurrently or is no longer pending',
            HttpStatus.CONFLICT,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.WORK_MODE_REQUEST_REJECTED,
            targetId: id,
            targetModel: AuditTargetModel.ATTENDANCE_WORK_MODE_REQUEST,
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
            details: {
              employeeId: existing.employeeId,
              requestType: existing.requestType,
              startDate: existing.startDate,
              endDate: existing.endDate,
              rejectionReason: reason,
              isOverride: !isReportingManager,
            },
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    if (this.crmNotificationsService) {
      const empUsers =
        await this.crmNotificationsService.resolveEmployeeUserIds([
          existing.employeeId,
        ]);
      const empUserId = empUsers.get(existing.employeeId.toString());
      if (empUserId) {
        await this.crmNotificationsService.notifyUserSafe({
          recipientUserId: empUserId,
          actorUserId: actorId,
          category: NotificationCategory.ATTENDANCE_WORK_MODE,
          title: `${existing.requestType} Request Rejected`,
          message: `Your ${existing.requestType} request (${existing.startDate} to ${existing.endDate}) was rejected.`,
          entityType: 'WorkModeRequest',
          entityId: updated!._id,
          idempotencyKey: `att:wm:rej:${updated!._id.toString()}`,
        });
      }
    }

    const empMap = await this.fetchEmployeeSummaryMap([updated!]);
    return WorkModeRequestMapper.toResponse(
      updated!,
      empMap?.get(updated!.employeeId.toString()),
    );
  }

  async cancelRequest(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    dto: CancelWorkModeRequestDto,
    metadata: ClientMetadata,
  ): Promise<WorkModeRequestResponse> {
    const existing = await this.workModeRequestRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Work mode request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const employee = await this.employeeRepository.findByUserId(actorId);
    if (
      !employee ||
      existing.employeeId.toString() !== employee._id.toString()
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You can only cancel your own WFH / On Duty requests',
        HttpStatus.FORBIDDEN,
      );
    }

    if (existing.status !== WorkModeRequestStatus.PENDING) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Only pending requests can be cancelled. Current status is ${existing.status}`,
        HttpStatus.CONFLICT,
      );
    }

    const remarks = dto.reason?.trim() || 'Cancelled by employee';
    const now = new Date();
    const session = await this.connection.startSession();
    let updated: WorkModeRequestLean | null = null;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        updated = await this.workModeRequestRepository.updateStatusAtomic(
          id,
          WorkModeRequestStatus.PENDING,
          WorkModeRequestStatus.CANCELLED,
          actorId,
          now,
          {
            actorId,
            fromStatus: WorkModeRequestStatus.PENDING,
            toStatus: WorkModeRequestStatus.CANCELLED,
            remarks,
            timestamp: now,
            isOverride: false,
          },
          {
            reviewRemarks: remarks,
          },
          s,
        );

        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Cannot cancel. Request state changed concurrently or is no longer pending',
            HttpStatus.CONFLICT,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.WORK_MODE_REQUEST_CANCELLED,
            targetId: id,
            targetModel: AuditTargetModel.ATTENDANCE_WORK_MODE_REQUEST,
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
            details: {
              employeeId: existing.employeeId,
              requestType: existing.requestType,
              startDate: existing.startDate,
              endDate: existing.endDate,
              reason: remarks,
            },
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    if (this.crmNotificationsService && existing.reportingManagerId) {
      const recipients =
        await this.crmNotificationsService.resolveManagerAndApproverUserIds({
          reportingManagerEmployeeId: existing.reportingManagerId,
        });
      await this.crmNotificationsService.notifyManyUsersSafe(recipients, {
        actorUserId: actorId,
        category: NotificationCategory.ATTENDANCE_WORK_MODE,
        title: `${existing.requestType} Request Cancelled`,
        message: `A pending ${existing.requestType} request (${existing.startDate} to ${existing.endDate}) was cancelled.`,
        entityType: 'WorkModeRequest',
        entityId: updated!._id,
        idempotencyKey: `att:wm:cancel:${updated!._id.toString()}`,
      });
    }

    const empMap = await this.fetchEmployeeSummaryMap([updated!]);
    return WorkModeRequestMapper.toResponse(
      updated!,
      empMap?.get(updated!.employeeId.toString()),
    );
  }
}
