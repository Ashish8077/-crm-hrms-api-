import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, ClientSession } from 'mongoose';
import { Employee } from '../schemas/employee.schema';
import { ListEmployeesQueryDto } from '../dto/list-employees-query.dto';
import { LookupEmployeesQueryDto } from '../dto/lookup-employees-query.dto';
import {
  EmployeeLookupProjection,
  EmployeeMapper,
  EmployeeSummaryProjection,
  UserLinkedEmployeeSummaryProjection,
} from '../mappers/employee.mapper';
import type {
  EmployeeSummaryDto,
  UserLinkedEmployeeSummaryDto,
} from '../dto/employee-lookup-response.dto';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { escapeRegExp } from '../../../common/utils/regex.util';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';
import {
  ActiveEmploymentStatuses,
  EmploymentStatus,
  EmploymentType,
  normalizeEmployeeCode,
} from '../constants/employee.constant';
import {
  InvitationTokenStatus,
  OnboardingStatus,
} from '../constants/onboarding.constant';

export type EmployeeLean = Employee & { _id: Types.ObjectId };

export interface PayrollAttendanceEmployeeProjection {
  _id: Types.ObjectId;
  employeeCode: string;
  firstName: string;
  lastName: string;
  dateOfJoining: Date;
  lastWorkingDate?: Date | null;
  terminationDate?: Date | null;
  employmentStatus: EmploymentStatus;
  branchId: Types.ObjectId;
  departmentId: Types.ObjectId;
  designationId: Types.ObjectId;
}

export interface ManagerTeamRosterProjection {
  _id: Types.ObjectId;
  employeeCode: string;
  firstName: string;
  lastName: string;
  workEmail: string;
  departmentId?: Types.ObjectId | null;
  designationId?: Types.ObjectId | null;
  branchId?: Types.ObjectId | null;
  teamId?: Types.ObjectId | null;
  employmentStatus: EmploymentStatus;
  employmentType: EmploymentType;
  dateOfJoining: Date;
}

export interface ManagerTeamProfileProjection extends ManagerTeamRosterProjection {
  shiftId?: Types.ObjectId | null;
  isRemoteAllowed?: boolean;
}

export interface TodayAttendanceEligibleEmployeeProjection {
  _id: Types.ObjectId;
  branchId?: Types.ObjectId | null;
  shiftId?: Types.ObjectId | null;
  employmentStatus: EmploymentStatus;
  dateOfJoining: Date;
  lastWorkingDate?: Date | null;
  terminationDate?: Date | null;
  resignationDate?: Date | null;
}

@Injectable()
export class EmployeeRepository {
  constructor(
    @InjectModel(Employee.name)
    private readonly employeeModel: Model<Employee>,
  ) {}

  async create(
    data: Partial<Employee>,
    session?: ClientSession,
  ): Promise<EmployeeLean> {
    const created = new this.employeeModel(data);
    const saved = await created.save({ session });
    return saved.toObject();
  }

  async findById(
    id: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<EmployeeLean | null> {
    const query = this.employeeModel.findOne({ _id: id, deletedAt: null });
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  async findByUserId(
    userId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<EmployeeLean | null> {
    const query = this.employeeModel.findOne({
      userId: typeof userId === 'string' ? new Types.ObjectId(userId) : userId,
      deletedAt: null,
    });
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  async findSoftDeletedByUserId(
    userId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<EmployeeLean | null> {
    const query = this.employeeModel
      .findOne({
        userId:
          typeof userId === 'string' ? new Types.ObjectId(userId) : userId,
        deletedAt: { $ne: null },
      })
      .sort({ deletedAt: -1 });
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  async countByShiftId(
    shiftId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<number> {
    const targetId =
      typeof shiftId === 'string' ? new Types.ObjectId(shiftId) : shiftId;
    const query = this.employeeModel.countDocuments({
      shiftId: targetId,
      employmentStatus: {
        $in: [...ActiveEmploymentStatuses, EmploymentStatus.PENDING_APPROVAL],
      },
      deletedAt: null,
    });
    if (session) {
      query.session(session);
    }
    return query.exec();
  }

  async findByWorkEmail(
    workEmail: string,
    excludeId?: Types.ObjectId,
    session?: ClientSession,
  ): Promise<EmployeeLean | null> {
    const query: Record<string, any> = {
      workEmail: workEmail.toLowerCase(),
      deletedAt: null,
    };

    if (excludeId) {
      query._id = { $ne: excludeId };
    }

    const mongooseQuery = this.employeeModel.findOne(query);
    if (session) {
      mongooseQuery.session(session);
    }
    return mongooseQuery.lean().exec();
  }

  async findByCode(
    employeeCode: string,
    excludeId?: Types.ObjectId,
    session?: ClientSession,
  ): Promise<EmployeeLean | null> {
    const query: Record<string, any> = {
      employeeCode: normalizeEmployeeCode(employeeCode),
    };

    if (excludeId) {
      query._id = { $ne: excludeId };
    }

    const mongooseQuery = this.employeeModel
      .findOne(query)
      .collation({ locale: 'en', strength: 2 });
    if (session) {
      mongooseQuery.session(session);
    }
    return mongooseQuery.lean().exec();
  }

  private buildSearchOrClauses(
    search?: string,
    options?: { includeEmail?: boolean },
  ): Record<string, unknown>[] | null {
    if (!search) return null;
    const trimmed = search.trim();
    if (!trimmed) return null;

    const cleanSearch = escapeRegExp(trimmed);
    const searchRegex = { $regex: cleanSearch, $options: 'i' };
    const orClauses: Record<string, unknown>[] = [
      { firstName: searchRegex },
      { lastName: searchRegex },
      ...(options?.includeEmail !== false ? [{ workEmail: searchRegex }] : []),
      { employeeCode: searchRegex },
    ];
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    if (tokens.length > 1) {
      orClauses.push({
        $and: tokens.slice(0, 4).map((token) => {
          const tokenRegex = { $regex: escapeRegExp(token), $options: 'i' };
          return {
            $or: [{ firstName: tokenRegex }, { lastName: tokenRegex }],
          };
        }),
      });
    }
    return orClauses;
  }

  async findList(
    queryDto: ListEmployeesQueryDto,
  ): Promise<PaginatedResult<EmployeeLean>> {
    const {
      page = 1,
      limit = 20,
      search,
      departmentId,
      teamId,
      branchId,
      designationId,
      reportingManagerId,
      employmentType,
      employmentStatus,
      onboardingStatus,
      joiningDateFrom,
      joiningDateTo,
      sortBy = 'firstName',
      sortOrder = 'asc',
    } = queryDto;

    const query: Record<string, any> = {
      deletedAt: null,
    };

    const searchOrClauses = this.buildSearchOrClauses(search);
    if (searchOrClauses) {
      query.$or = searchOrClauses;
    }

    if (departmentId) {
      query.departmentId = new Types.ObjectId(departmentId);
    }

    if (teamId) {
      query.teamId = new Types.ObjectId(teamId);
    }

    if (branchId) {
      query.branchId = new Types.ObjectId(branchId);
    }

    if (designationId) {
      query.designationId = new Types.ObjectId(designationId);
    }

    if (reportingManagerId) {
      query.reportingManagerId = new Types.ObjectId(reportingManagerId);
    }

    if (employmentType) {
      query.employmentType = employmentType;
    }

    if (employmentStatus) {
      query.employmentStatus = employmentStatus;
    }

    if (onboardingStatus) {
      query.onboardingStatus = onboardingStatus;
    }

    if (joiningDateFrom || joiningDateTo) {
      const dateRange: Record<string, Date> = {};
      if (joiningDateFrom) {
        const fromDate = new Date(joiningDateFrom);
        if (!Number.isNaN(fromDate.getTime())) {
          dateRange.$gte = fromDate;
        }
      }
      if (joiningDateTo) {
        const toDate = new Date(joiningDateTo);
        if (!Number.isNaN(toDate.getTime())) {
          if (/^\d{4}-\d{2}-\d{2}$/.test(joiningDateTo.trim())) {
            toDate.setUTCHours(23, 59, 59, 999);
          }
          dateRange.$lte = toDate;
        }
      }
      if (Object.keys(dateRange).length > 0) {
        query.dateOfJoining = dateRange;
      }
    }

    const sortDir: 1 | -1 = sortOrder === 'desc' ? -1 : 1;
    const sortSpec: Record<string, 1 | -1> =
      sortBy === 'firstName'
        ? { firstName: sortDir, lastName: sortDir, _id: sortDir }
        : sortBy === 'employeeCode'
          ? { employeeCode: sortDir, _id: sortDir }
          : sortBy === 'dateOfJoining'
            ? { dateOfJoining: sortDir, _id: sortDir }
            : { createdAt: sortDir, _id: sortDir };

    const [data, total] = await Promise.all([
      this.employeeModel
        .find(query)
        .select('-bankDetails')
        .sort(sortSpec)
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.employeeModel.countDocuments(query).exec(),
    ]);

    return {
      data,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  /**
   * Lightweight server-side lookup for employee pickers and manager dropdowns.
   * Projects only permitted display/identity fields and reuses the active-name sort order.
   */
  async findLookup(
    queryDto: LookupEmployeesQueryDto,
    policyOptions?: {
      includeWorkEmail?: boolean;
      includeShiftId?: boolean;
      reportingManagerId?: Types.ObjectId;
      allowedUserIds?: Types.ObjectId[];
    },
  ): Promise<PaginatedResult<EmployeeLookupProjection>> {
    const {
      page = 1,
      limit = 25,
      search,
      employmentStatuses,
      excludeEmployeeId,
      departmentId,
      unlinkedOnly,
    } = queryDto;
    const includeWorkEmail = policyOptions?.includeWorkEmail ?? true;

    const query: Record<string, unknown> = {
      deletedAt: null,
    };
    const andClauses: Record<string, unknown>[] = [];

    const searchOrClauses = this.buildSearchOrClauses(search, {
      includeEmail: includeWorkEmail,
    });
    if (searchOrClauses) {
      andClauses.push({ $or: searchOrClauses });
    }

    if (employmentStatuses && employmentStatuses.length > 0) {
      query.employmentStatus = { $in: employmentStatuses };
    }

    if (excludeEmployeeId) {
      query._id = { $ne: new Types.ObjectId(excludeEmployeeId) };
    }

    if (departmentId) {
      query.departmentId = new Types.ObjectId(departmentId);
    }

    if (policyOptions?.reportingManagerId) {
      andClauses.push({
        $or: [
          { reportingManagerId: policyOptions.reportingManagerId },
          { _id: policyOptions.reportingManagerId },
        ],
      });
    }

    if (policyOptions?.allowedUserIds) {
      andClauses.push({
        userId: { $in: policyOptions.allowedUserIds },
      });
    }

    if (unlinkedOnly === true) {
      andClauses.push({
        $or: [{ userId: null }, { userId: { $exists: false } }],
      });
    }

    if (andClauses.length === 1) {
      Object.assign(query, andClauses[0]);
    } else if (andClauses.length > 1) {
      query.$and = andClauses;
    }

    let projection = includeWorkEmail
      ? '_id employeeCode firstName lastName workEmail employmentStatus'
      : '_id employeeCode firstName lastName employmentStatus';
    if (policyOptions?.includeShiftId) {
      projection += ' shiftId';
    }

    const [data, total] = await Promise.all([
      this.employeeModel
        .find(query)
        .select(projection)
        .sort({ firstName: 1, lastName: 1, _id: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean<EmployeeLookupProjection[]>()
        .exec(),
      this.employeeModel.countDocuments(query).exec(),
    ]);

    return {
      data,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  /**
   * Batch resolves minimal active employee display summaries for a set of employee IDs.
   * Executes a single projected `.lean()` query to eliminate table/calendar N+1 lookups.
   */
  async findSummariesByIds(
    employeeIds: ReadonlyArray<Types.ObjectId | string>,
  ): Promise<Map<string, EmployeeSummaryDto>> {
    const seen = new Set<string>();
    const objectIds: Types.ObjectId[] = [];
    for (const rawId of employeeIds) {
      const idStr = rawId?.toString().trim();
      if (idStr && !seen.has(idStr) && Types.ObjectId.isValid(idStr)) {
        seen.add(idStr);
        objectIds.push(new Types.ObjectId(idStr));
      }
    }

    const summaryMap = new Map<string, EmployeeSummaryDto>();
    if (objectIds.length === 0) {
      return summaryMap;
    }

    const docs = await this.employeeModel
      .find({
        _id: { $in: objectIds },
        deletedAt: null,
      })
      .select('_id employeeCode firstName lastName')
      .lean<EmployeeSummaryProjection[]>()
      .exec();

    for (const doc of docs) {
      const summary = EmployeeMapper.toSummaryResponse(doc);
      summaryMap.set(summary.id, summary);
    }

    return summaryMap;
  }

  async findBranchIdsByEmployeeIds(
    employeeIds: ReadonlyArray<Types.ObjectId | string>,
  ): Promise<Map<string, Types.ObjectId>> {
    const seen = new Set<string>();
    const objectIds: Types.ObjectId[] = [];
    for (const rawId of employeeIds) {
      const idStr = rawId?.toString().trim();
      if (idStr && !seen.has(idStr) && Types.ObjectId.isValid(idStr)) {
        seen.add(idStr);
        objectIds.push(new Types.ObjectId(idStr));
      }
    }

    const branchMap = new Map<string, Types.ObjectId>();
    if (objectIds.length === 0) {
      return branchMap;
    }

    const docs = await this.employeeModel
      .find({
        _id: { $in: objectIds },
        deletedAt: null,
      })
      .select('_id branchId')
      .lean<Array<{ _id: Types.ObjectId; branchId?: Types.ObjectId | null }>>()
      .exec();

    for (const doc of docs) {
      if (doc.branchId) {
        branchMap.set(doc._id.toString(), doc.branchId);
      }
    }
    return branchMap;
  }

  /**
   * Batch resolves lightweight active employee summaries keyed by user ID
   * for HR Users, HR Roles, and SuperAdmin Governance views.
   */
  async findSummariesByUserIds(
    userIds: ReadonlyArray<Types.ObjectId | string>,
  ): Promise<Map<string, UserLinkedEmployeeSummaryDto>> {
    const seen = new Set<string>();
    const objectIds: Types.ObjectId[] = [];
    for (const rawId of userIds) {
      const idStr = rawId?.toString().trim();
      if (idStr && !seen.has(idStr) && Types.ObjectId.isValid(idStr)) {
        seen.add(idStr);
        objectIds.push(new Types.ObjectId(idStr));
      }
    }

    const summaryMap = new Map<string, UserLinkedEmployeeSummaryDto>();
    if (objectIds.length === 0) {
      return summaryMap;
    }

    const docs = await this.employeeModel
      .find({
        userId: { $in: objectIds },
        deletedAt: null,
      })
      .select(
        '_id userId employeeCode firstName lastName departmentId designationId employmentStatus',
      )
      .lean<UserLinkedEmployeeSummaryProjection[]>()
      .exec();

    for (const doc of docs) {
      const summary = EmployeeMapper.toUserLinkedSummaryResponse(doc);
      summaryMap.set(summary.userId, summary);
    }

    return summaryMap;
  }

  async updateById(
    id: Types.ObjectId,
    data: Record<string, unknown>,
    session?: ClientSession,
  ): Promise<EmployeeLean | null> {
    const query = this.employeeModel.findOneAndUpdate(
      { _id: id, deletedAt: null },
      { $set: data },
      { new: true, runValidators: true },
    );
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  async softDelete(
    id: Types.ObjectId,
    deletedBy: Types.ObjectId,
    session?: ClientSession,
  ): Promise<EmployeeLean | null> {
    const query = this.employeeModel.findOneAndUpdate(
      { _id: id, deletedAt: null },
      {
        $set: {
          deletedAt: new Date(),
          deletedBy,
        },
      },
      { new: true, runValidators: true },
    );
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  /**
   * Clears `reportingManagerId` for all active (non-deleted) direct reports
   * when their reporting manager is soft-deleted, preventing dangling manager links.
   */
  async clearReportingManagerForDirectReports(
    managerId: Types.ObjectId,
    updatedBy: Types.ObjectId,
    session?: ClientSession,
  ): Promise<number> {
    const query = this.employeeModel.updateMany(
      {
        reportingManagerId: managerId,
        deletedAt: null,
      },
      {
        $set: {
          reportingManagerId: null,
          updatedBy,
          updatedAt: new Date(),
        },
      },
    );
    if (session) {
      query.session(session);
    }
    const result = await query.exec();
    return result.modifiedCount;
  }

  async countActiveDirectReports(
    managerId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<number> {
    const resolvedId =
      typeof managerId === 'string' ? new Types.ObjectId(managerId) : managerId;
    const query = this.employeeModel.countDocuments({
      reportingManagerId: resolvedId,
      deletedAt: null,
      employmentStatus: {
        $in: [...ActiveEmploymentStatuses, EmploymentStatus.PENDING_APPROVAL],
      },
    });
    if (session) {
      query.session(session);
    }
    return query.exec();
  }

  async findActiveDirectReports(
    managerId: Types.ObjectId | string,
    employeeIds?: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<EmployeeLean[]> {
    const resolvedId =
      typeof managerId === 'string' ? new Types.ObjectId(managerId) : managerId;
    const filter: Record<string, unknown> = {
      reportingManagerId: resolvedId,
      deletedAt: null,
      employmentStatus: { $in: ActiveEmploymentStatuses },
    };
    if (employeeIds && employeeIds.length > 0) {
      filter._id = { $in: employeeIds };
    }
    const query = this.employeeModel.find(filter);
    if (session) {
      query.session(session);
    }
    return query.lean<EmployeeLean[]>().exec();
  }

  async reassignReportingManagerForDirectReports(
    fromManagerId: Types.ObjectId,
    toManagerId: Types.ObjectId | null,
    updatedBy: Types.ObjectId,
    employeeIds?: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<number> {
    const filter: Record<string, unknown> = {
      reportingManagerId: fromManagerId,
      deletedAt: null,
      employmentStatus: { $in: ActiveEmploymentStatuses },
    };
    if (employeeIds && employeeIds.length > 0) {
      filter._id = { $in: employeeIds };
    }
    const query = this.employeeModel.updateMany(filter, {
      $set: {
        reportingManagerId: toManagerId,
        updatedBy,
        updatedAt: new Date(),
      },
    });
    if (session) {
      query.session(session);
    }
    const result = await query.exec();
    return result.modifiedCount;
  }

  async findAllByUserIds(
    userIds: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<EmployeeLean[]> {
    if (userIds.length === 0) return [];
    const query = this.employeeModel.find({
      userId: { $in: userIds },
      deletedAt: null,
    });
    if (session) {
      query.session(session);
    }
    return query.lean<EmployeeLean[]>().exec();
  }

  async findByReportingManager(
    managerId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<EmployeeLean[]> {
    const query = this.employeeModel.find({
      reportingManagerId:
        typeof managerId === 'string'
          ? new Types.ObjectId(managerId)
          : managerId,
      deletedAt: null,
    });
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  /**
   * Finds all active, non-deleted direct reports assigned to the given manager
   * via `ix_employees_manager_status_deleted`, excluding self-references.
   */
  async findActiveByReportingManager(
    managerId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<EmployeeLean[]> {
    const targetManagerId =
      typeof managerId === 'string' ? new Types.ObjectId(managerId) : managerId;
    const query = this.employeeModel.find({
      reportingManagerId: targetManagerId,
      _id: { $ne: targetManagerId },
      employmentStatus: { $in: ActiveEmploymentStatuses },
      deletedAt: null,
    });
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  /**
   * Checks via the `ix_employees_manager_status_deleted` compound index whether
   * the given manager employee currently has at least one active direct report.
   */
  async hasActiveDirectReports(
    managerId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<boolean> {
    const targetManagerId =
      typeof managerId === 'string' ? new Types.ObjectId(managerId) : managerId;
    const query = this.employeeModel.exists({
      reportingManagerId: targetManagerId,
      _id: { $ne: targetManagerId },
      employmentStatus: { $in: ActiveEmploymentStatuses },
      deletedAt: null,
    });
    if (session) {
      query.session(session);
    }
    const found = await query.exec();
    return Boolean(found);
  }

  /**
   * Aggregates direct-report counts for a manager across lifecycle statuses
   * in a single indexed query via `ix_employees_manager_status_deleted`.
   * Separates reporting-relationship total (all non-deleted direct reports) from
   * operationally active team members (`ACTIVE` | `PROBATION` | `NOTICE_PERIOD`).
   */
  async getDirectReportOverview(
    managerId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<{
    totalDirectReports: number;
    activeTeamMembers: number;
    pendingApprovalEmployees: number;
    separatedEmployees: number;
  }> {
    const targetManagerId =
      typeof managerId === 'string' ? new Types.ObjectId(managerId) : managerId;

    const aggregate = this.employeeModel.aggregate<{
      _id: EmploymentStatus;
      count: number;
    }>([
      {
        $match: {
          reportingManagerId: targetManagerId,
          _id: { $ne: targetManagerId },
          deletedAt: null,
        },
      },
      {
        $group: {
          _id: '$employmentStatus',
          count: { $sum: 1 },
        },
      },
    ]);
    if (session) {
      aggregate.session(session);
    }
    const rows = await aggregate.exec();

    let totalDirectReports = 0;
    let activeTeamMembers = 0;
    let pendingApprovalEmployees = 0;
    let separatedEmployees = 0;

    for (const row of rows) {
      const count = Number(row.count || 0);
      totalDirectReports += count;
      if (ActiveEmploymentStatuses.includes(row._id)) {
        activeTeamMembers += count;
      } else if (row._id === EmploymentStatus.PENDING_APPROVAL) {
        pendingApprovalEmployees += count;
      } else if (
        row._id === EmploymentStatus.RESIGNED ||
        row._id === EmploymentStatus.TERMINATED
      ) {
        separatedEmployees += count;
      }
    }

    return {
      totalDirectReports,
      activeTeamMembers,
      pendingApprovalEmployees,
      separatedEmployees,
    };
  }

  /**
   * Checks whether the manager has at least one non-deleted direct report
   * regardless of employment status (excluding self-references).
   */
  async hasDirectReports(
    managerId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<boolean> {
    const targetManagerId =
      typeof managerId === 'string' ? new Types.ObjectId(managerId) : managerId;
    const query = this.employeeModel.exists({
      reportingManagerId: targetManagerId,
      _id: { $ne: targetManagerId },
      deletedAt: null,
    });
    if (session) {
      query.session(session);
    }
    const found = await query.exec();
    return Boolean(found);
  }

  /**
   * Returns paginated, allowlisted direct-report roster items strictly scoped
   * to the manager using `ix_employees_manager_status_deleted`.
   */
  async findDirectReportsPaginated(
    managerId: Types.ObjectId | string,
    options: {
      page?: number;
      limit?: number;
      search?: string;
      employmentStatus?: EmploymentStatus;
      departmentId?: string;
    } = {},
  ): Promise<PaginatedResult<ManagerTeamRosterProjection>> {
    const targetManagerId =
      typeof managerId === 'string' ? new Types.ObjectId(managerId) : managerId;
    const page = Math.max(1, options.page ?? 1);
    const limit = Math.min(100, Math.max(1, options.limit ?? 25));

    const query: Record<string, unknown> = {
      reportingManagerId: targetManagerId,
      _id: { $ne: targetManagerId },
      deletedAt: null,
    };

    if (options.employmentStatus) {
      query.employmentStatus = options.employmentStatus;
    }

    if (options.departmentId && Types.ObjectId.isValid(options.departmentId)) {
      query.departmentId = new Types.ObjectId(options.departmentId);
    }

    const searchOrClauses = this.buildSearchOrClauses(options.search, {
      includeEmail: true,
    });
    if (searchOrClauses) {
      query.$or = searchOrClauses;
    }

    const [data, total] = await Promise.all([
      this.employeeModel
        .find(query)
        .select(
          '_id employeeCode firstName lastName workEmail departmentId designationId branchId teamId employmentStatus employmentType dateOfJoining',
        )
        .sort({ firstName: 1, lastName: 1, _id: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean<ManagerTeamRosterProjection[]>()
        .exec(),
      this.employeeModel.countDocuments(query).exec(),
    ]);

    return {
      data,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  /**
   * Returns distinct non-null department ObjectIds referenced by a manager's
   * non-deleted direct reports so roster filter options stay manager-scoped.
   */
  async findDistinctDirectReportDepartmentIds(
    managerId: Types.ObjectId | string,
  ): Promise<Types.ObjectId[]> {
    const targetManagerId =
      typeof managerId === 'string' ? new Types.ObjectId(managerId) : managerId;
    const rawIds = await this.employeeModel
      .distinct('departmentId', {
        reportingManagerId: targetManagerId,
        _id: { $ne: targetManagerId },
        deletedAt: null,
      })
      .exec();

    return rawIds.filter((id): id is Types.ObjectId => Boolean(id));
  }

  /**
   * Fetches an allowlisted operational profile projection strictly if the target
   * is a non-deleted direct report of `managerId` (and not the manager self-record).
   */
  async findDirectReportProfileById(
    managerId: Types.ObjectId | string,
    employeeId: Types.ObjectId | string,
  ): Promise<ManagerTeamProfileProjection | null> {
    const targetManagerId =
      typeof managerId === 'string' ? new Types.ObjectId(managerId) : managerId;
    const targetEmployeeId =
      typeof employeeId === 'string'
        ? new Types.ObjectId(employeeId)
        : employeeId;

    if (targetEmployeeId.equals(targetManagerId)) {
      return null;
    }

    return this.employeeModel
      .findOne({
        _id: targetEmployeeId,
        reportingManagerId: targetManagerId,
        deletedAt: null,
      })
      .select(
        '_id employeeCode firstName lastName workEmail departmentId designationId branchId teamId shiftId employmentStatus employmentType dateOfJoining isRemoteAllowed',
      )
      .lean<ManagerTeamProfileProjection | null>()
      .exec();
  }

  /**
   * Checks via the matching compound `ix_employees_<field>_status_deleted` index
   * whether any active or onboarding (non-deleted, non-offboarded) employee references the target org record.
   */
  async existsActiveReference(
    field: 'departmentId' | 'designationId' | 'branchId' | 'teamId',
    targetId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<boolean> {
    const normalizedId =
      typeof targetId === 'string' ? new Types.ObjectId(targetId) : targetId;
    const query = this.employeeModel.exists({
      [field]: normalizedId,
      employmentStatus: {
        $in: [...ActiveEmploymentStatuses, EmploymentStatus.PENDING_APPROVAL],
      },
      deletedAt: null,
    });
    if (session) {
      query.session(session);
    }
    const found = await query.exec();
    return Boolean(found);
  }

  /**
   * Returns all non-deleted employee IDs matching optional branch/department filters without pagination caps.
   */
  async findIdsByFilter(filter: {
    branchId?: string;
    departmentId?: string;
  }): Promise<Types.ObjectId[]> {
    const query: Record<string, unknown> = {
      deletedAt: null,
    };
    if (filter.branchId) {
      query.branchId = new Types.ObjectId(filter.branchId);
    }
    if (filter.departmentId) {
      query.departmentId = new Types.ObjectId(filter.departmentId);
    }
    const rows = await this.employeeModel
      .find(query)
      .select('_id')
      .lean<Array<{ _id: Types.ObjectId }>>()
      .exec();
    return rows.map((row) => row._id);
  }

  /**
   * Returns all non-deleted employee IDs belonging to a department.
   */
  async findIdsByDepartment(
    departmentId: Types.ObjectId | string,
  ): Promise<Types.ObjectId[]> {
    const targetDeptId =
      typeof departmentId === 'string'
        ? new Types.ObjectId(departmentId)
        : departmentId;
    const rows = await this.employeeModel
      .find({
        departmentId: targetDeptId,
        deletedAt: null,
      })
      .select('_id')
      .lean<Array<{ _id: Types.ObjectId }>>()
      .exec();
    return rows.map((row) => row._id);
  }

  /**
   * Finds all employees eligible for attendance absence finalization.
   * Includes active employees (ACTIVE, PROBATION, NOTICE_PERIOD) as well as recently
   * separated employees whose tenure overlaps the evaluation date window.
   */
  async findEligibleForFinalization(
    branchId?: Types.ObjectId | string,
    minDate?: Date,
    session?: ClientSession,
    employeeIds?: Types.ObjectId[],
  ): Promise<EmployeeLean[]> {
    const query: Record<string, any> = { deletedAt: null };
    if (branchId) {
      query.branchId =
        typeof branchId === 'string' ? new Types.ObjectId(branchId) : branchId;
    }
    if (employeeIds && employeeIds.length > 0) {
      query._id = { $in: employeeIds };
    }
    if (minDate) {
      query.$or = [
        {
          employmentStatus: {
            $in: ActiveEmploymentStatuses,
          },
        },
        { lastWorkingDate: { $gte: minDate } },
        { terminationDate: { $gte: minDate } },
        { resignationDate: { $gte: minDate } },
      ];
    } else {
      query.employmentStatus = {
        $in: ActiveEmploymentStatuses,
      };
    }
    const mongooseQuery = this.employeeModel.find(query);
    if (session) {
      mongooseQuery.session(session);
    }
    return mongooseQuery.lean<EmployeeLean[]>().exec();
  }

  /**
   * Lightweight projected query for org-wide Today's Attendance Summary.
   * Fetches only fields needed for shift, timezone, and tenure evaluation.
   */
  async findEligibleForTodaySummary(): Promise<
    TodayAttendanceEligibleEmployeeProjection[]
  > {
    return this.employeeModel
      .find({
        deletedAt: null,
        employmentStatus: { $in: ActiveEmploymentStatuses },
      })
      .select(
        '_id branchId shiftId employmentStatus dateOfJoining lastWorkingDate terminationDate resignationDate',
      )
      .lean<TodayAttendanceEligibleEmployeeProjection[]>()
      .exec();
  }

  /**
   * Batch read-only projection of employees potentially overlapping a payroll period.
   * Deliberately excludes `resignationDate` fallback so only explicit exit dates
   * (`lastWorkingDate` / `terminationDate`) qualify separated employees.
   */
  async findForPayrollAttendanceSummary(options?: {
    branchId?: Types.ObjectId;
    departmentId?: Types.ObjectId;
    employeeId?: Types.ObjectId;
    minExitDate?: Date;
    maxJoiningDate?: Date;
  }): Promise<PayrollAttendanceEmployeeProjection[]> {
    const query: Record<string, unknown> = { deletedAt: null };

    if (options?.employeeId) {
      query._id = options.employeeId;
    }
    if (options?.branchId) {
      query.branchId = options.branchId;
    }
    if (options?.departmentId) {
      query.departmentId = options.departmentId;
    }
    if (options?.maxJoiningDate) {
      query.dateOfJoining = { $lte: options.maxJoiningDate };
    }
    if (options?.minExitDate) {
      query.$or = [
        {
          employmentStatus: {
            $in: [
              EmploymentStatus.ACTIVE,
              EmploymentStatus.PROBATION,
              EmploymentStatus.NOTICE_PERIOD,
            ],
          },
        },
        { lastWorkingDate: { $gte: options.minExitDate } },
        { terminationDate: { $gte: options.minExitDate } },
      ];
    }

    return this.employeeModel
      .find(query)
      .select(
        '_id employeeCode firstName lastName dateOfJoining lastWorkingDate terminationDate employmentStatus branchId departmentId designationId',
      )
      .sort({ employeeCode: 1, _id: 1 })
      .lean<PayrollAttendanceEmployeeProjection[]>()
      .exec();
  }

  /**
   * Conditionally updates the employee's onboarding status only if the employee
   * remains unlinked to any user, not offboarded (RESIGNED/TERMINATED), and in an eligible onboarding state.
   * Returns null if any precondition fails or the record was concurrently modified.
   */
  async updateOnboardingStatusIfEligible(
    id: Types.ObjectId,
    newStatus: OnboardingStatus,
    updatedBy: Types.ObjectId,
    session?: ClientSession,
  ): Promise<EmployeeLean | null> {
    const query: Record<string, unknown> = {
      _id: id,
      deletedAt: null,
      $or: [{ userId: null }, { userId: { $exists: false } }],
      employmentStatus: {
        $nin: [EmploymentStatus.RESIGNED, EmploymentStatus.TERMINATED],
      },
      onboardingStatus: {
        $in: [OnboardingStatus.PENDING_INVITE, OnboardingStatus.INVITED],
      },
    };

    const mongooseQuery = this.employeeModel.findOneAndUpdate(
      query,
      {
        $set: {
          onboardingStatus: newStatus,
          updatedBy,
        },
      },
      { new: true },
    );

    if (session) {
      mongooseQuery.session(session);
    }

    return mongooseQuery.lean<EmployeeLean>().exec();
  }

  /**
   * Links a user to an employee and activates onboarding:
   * Sets userId, onboardingStatus to IN_PROGRESS, and accountActivated to true.
   * Atomically asserts that employee exists, is not soft-deleted, is not offboarded, and is not already linked.
   * Returns null if any precondition fails or the record was concurrently modified.
   */
  async linkUserAndActivateAccount(
    employeeId: Types.ObjectId,
    userId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<EmployeeLean | null> {
    const query: Record<string, unknown> = {
      _id: employeeId,
      deletedAt: null,
      $or: [{ userId: null }, { userId: { $exists: false } }],
      employmentStatus: {
        $nin: [EmploymentStatus.RESIGNED, EmploymentStatus.TERMINATED],
      },
    };

    const mongooseQuery = this.employeeModel.findOneAndUpdate(
      query,
      {
        $set: {
          userId,
          onboardingStatus: OnboardingStatus.IN_PROGRESS,
          'onboardingChecklist.accountActivated': true,
          updatedBy: userId,
        },
      },
      { new: true, runValidators: true },
    );

    if (session) {
      mongooseQuery.session(session);
    }

    return mongooseQuery.lean<EmployeeLean>().exec();
  }

  /**
   * Atomically approves an employee's onboarding:
   * Sets employmentStatus to ACTIVE or PROBATION, records verifiedAt, verifiedBy, remarks,
   * clears any previous rejection metadata, and asserts that employmentStatus is PENDING_APPROVAL,
   * onboardingStatus is COMPLETED, and the employee is not already verified or soft-deleted.
   * Returns null if preconditions fail (e.g. concurrent modification/approval).
   */
  async approveOnboarding(
    employeeId: Types.ObjectId,
    employmentStatus: EmploymentStatus.ACTIVE | EmploymentStatus.PROBATION,
    verifiedBy: Types.ObjectId,
    remarks: string | null,
    session?: ClientSession,
  ): Promise<EmployeeLean | null> {
    const now = new Date();
    const query: Record<string, unknown> = {
      _id: employeeId,
      deletedAt: null,
      employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      onboardingStatus: OnboardingStatus.COMPLETED,
      'onboardingChecklist.verifiedAt': null,
    };

    const update: Record<string, unknown> = {
      $set: {
        employmentStatus,
        'onboardingChecklist.verifiedAt': now,
        'onboardingChecklist.verifiedBy': verifiedBy,
        'onboardingChecklist.remarks': remarks,
        updatedBy: verifiedBy,
        updatedAt: now,
      },
    };

    const mongooseQuery = this.employeeModel.findOneAndUpdate(query, update, {
      new: true,
      runValidators: true,
    });

    if (session) {
      mongooseQuery.session(session);
    }

    return mongooseQuery.lean<EmployeeLean>().exec();
  }

  /**
   * Atomically rejects an employee's onboarding submission:
   * Records rejectedAt, rejectedBy, rejectionReason, and asserts that
   * employee is in PENDING_APPROVAL status, onboardingStatus is COMPLETED,
   * and the employee has not already been verified/approved.
   * Returns null if preconditions fail.
   */
  async rejectOnboarding(
    employeeId: Types.ObjectId,
    rejectedBy: Types.ObjectId,
    rejectionReason: string,
    session?: ClientSession,
  ): Promise<EmployeeLean | null> {
    const now = new Date();
    const query: Record<string, unknown> = {
      _id: employeeId,
      deletedAt: null,
      employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      onboardingStatus: OnboardingStatus.COMPLETED,
      'onboardingChecklist.verifiedAt': null,
    };

    const update: Record<string, unknown> = {
      $set: {
        'onboardingChecklist.rejectedAt': now,
        'onboardingChecklist.rejectedBy': rejectedBy,
        'onboardingChecklist.rejectionReason': rejectionReason,
        updatedBy: rejectedBy,
        updatedAt: now,
      },
    };

    const mongooseQuery = this.employeeModel.findOneAndUpdate(query, update, {
      new: true,
      runValidators: true,
    });

    if (session) {
      mongooseQuery.session(session);
    }

    return mongooseQuery.lean<EmployeeLean>().exec();
  }

  /**
   * Aggregates employee counts grouped by employmentStatus for the HR Dashboard.
   * Excludes soft-deleted employees and returns 0 for any status with no records.
   */
  async getEmploymentStatusSummary(): Promise<{
    totalEmployees: number;
    active: number;
    probation: number;
    noticePeriod: number;
    pendingApproval: number;
    resigned: number;
    terminated: number;
  }> {
    const rows = await this.employeeModel.aggregate<{
      _id: EmploymentStatus;
      count: number;
    }>([
      { $match: { deletedAt: null } },
      { $group: { _id: '$employmentStatus', count: { $sum: 1 } } },
    ]);

    const counts: Record<EmploymentStatus, number> = {
      [EmploymentStatus.ACTIVE]: 0,
      [EmploymentStatus.PROBATION]: 0,
      [EmploymentStatus.NOTICE_PERIOD]: 0,
      [EmploymentStatus.PENDING_APPROVAL]: 0,
      [EmploymentStatus.RESIGNED]: 0,
      [EmploymentStatus.TERMINATED]: 0,
    };

    let totalEmployees = 0;
    for (const row of rows) {
      if (counts[row._id] !== undefined) {
        counts[row._id] = row.count;
        totalEmployees += row.count;
      }
    }

    return {
      totalEmployees,
      active: counts[EmploymentStatus.ACTIVE],
      probation: counts[EmploymentStatus.PROBATION],
      noticePeriod: counts[EmploymentStatus.NOTICE_PERIOD],
      pendingApproval: counts[EmploymentStatus.PENDING_APPROVAL],
      resigned: counts[EmploymentStatus.RESIGNED],
      terminated: counts[EmploymentStatus.TERMINATED],
    };
  }

  /**
   * Aggregates onboarding lifecycle metrics for the HR Dashboard in one aggregation pass.
   * Counts pendingInvite strictly for non-deleted employees in invitation-eligible status who hold
   * at least one active, unexpired PENDING invitation token in `invitation_tokens` (without double-counting).
   */
  async getOnboardingOverviewSummary(now: Date = new Date()): Promise<{
    awaitingHrApproval: number;
    inProgress: number;
    completed: number;
    pendingInvite: number;
  }> {
    const [statusRows, pendingInviteRows] = await Promise.all([
      this.employeeModel.aggregate<{
        awaitingHrApproval: number;
        inProgress: number;
        completed: number;
      }>([
        { $match: { deletedAt: null } },
        {
          $group: {
            _id: null,
            awaitingHrApproval: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      {
                        $eq: ['$onboardingStatus', OnboardingStatus.COMPLETED],
                      },
                      {
                        $eq: [
                          '$employmentStatus',
                          EmploymentStatus.PENDING_APPROVAL,
                        ],
                      },
                      {
                        $or: [
                          { $eq: ['$onboardingChecklist.verifiedAt', null] },
                          { $not: ['$onboardingChecklist.verifiedAt'] },
                        ],
                      },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
            inProgress: {
              $sum: {
                $cond: [
                  { $eq: ['$onboardingStatus', OnboardingStatus.IN_PROGRESS] },
                  1,
                  0,
                ],
              },
            },
            completed: {
              $sum: {
                $cond: [
                  { $eq: ['$onboardingStatus', OnboardingStatus.COMPLETED] },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ]),
      this.employeeModel.aggregate<{ pendingInvite: number }>([
        {
          $match: {
            deletedAt: null,
            onboardingStatus: {
              $in: [OnboardingStatus.PENDING_INVITE, OnboardingStatus.INVITED],
            },
          },
        },
        {
          $lookup: {
            from: 'invitation_tokens',
            localField: '_id',
            foreignField: 'employeeId',
            pipeline: [
              {
                $match: {
                  status: InvitationTokenStatus.PENDING,
                  expiresAt: { $gt: now },
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: 'activePendingTokens',
          },
        },
        { $match: { 'activePendingTokens.0': { $exists: true } } },
        { $count: 'pendingInvite' },
      ]),
    ]);

    return {
      awaitingHrApproval: statusRows[0]?.awaitingHrApproval || 0,
      inProgress: statusRows[0]?.inProgress || 0,
      completed: statusRows[0]?.completed || 0,
      pendingInvite: pendingInviteRows[0]?.pendingInvite || 0,
    };
  }
}
