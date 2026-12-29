import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import {
  ApprovalTimelineEntry,
  LeaveRequest,
  LeaveRequestDocument,
} from '../schemas/leave-request.schema';
import { LeaveRequestStatus } from '../constants/leaves.constant';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';

export type LeaveRequestLean = LeaveRequest & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

@Injectable()
export class LeaveRequestRepository implements OnModuleInit {
  private readonly logger = new Logger(LeaveRequestRepository.name);

  constructor(
    @InjectModel(LeaveRequest.name)
    private readonly leaveRequestModel: Model<LeaveRequestDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.leaveRequestModel.syncIndexes();
      this.logger.log(
        'LeaveRequest indexes synchronized with MongoDB WiredTiger',
      );
    } catch (error) {
      this.logger.warn(
        `Failed to synchronize LeaveRequest indexes: ${(error as Error).message}`,
      );
    }
  }

  async create(
    data: Partial<LeaveRequest> & { _id?: Types.ObjectId },
    session?: ClientSession,
  ): Promise<LeaveRequestLean> {
    const doc = new this.leaveRequestModel(data);
    const saved = await doc.save({ session });
    return saved.toObject() as LeaveRequestLean;
  }

  async findById(
    id: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<LeaveRequestLean | null> {
    const query = this.leaveRequestModel.findOne({
      _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
      deletedAt: null,
    });
    if (session) query.session(session);
    return query.lean<LeaveRequestLean>().exec();
  }

  /**
   * Finds active overlapping leave requests for an employee.
   * Standard interval overlap condition: (startDate <= targetEnd) && (endDate >= targetStart).
   */
  async findOverlappingRequests(
    employeeId: Types.ObjectId | string,
    startDate: string,
    endDate: string,
    excludeId?: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<LeaveRequestLean[]> {
    const eId =
      typeof employeeId === 'string'
        ? new Types.ObjectId(employeeId)
        : employeeId;

    const filter: Record<string, unknown> = {
      employeeId: eId,
      startDate: { $lte: endDate },
      endDate: { $gte: startDate },
      status: {
        $in: [
          LeaveRequestStatus.PENDING,
          LeaveRequestStatus.APPROVED,
          LeaveRequestStatus.CANCELLATION_REQUESTED,
        ],
      },
      deletedAt: null,
    };

    if (excludeId) {
      filter._id = {
        $ne:
          typeof excludeId === 'string'
            ? new Types.ObjectId(excludeId)
            : excludeId,
      };
    }

    const query = this.leaveRequestModel.find(filter);
    if (session) query.session(session);
    return query.lean<LeaveRequestLean[]>().exec();
  }

  async findList(
    filter: Record<string, unknown> = {},
    page: number = 1,
    limit: number = 20,
    sort: Record<string, 1 | -1> = { createdAt: -1 },
  ): Promise<PaginatedResult<LeaveRequestLean>> {
    const cleanFilter = { ...filter, deletedAt: null };
    const skip = (page - 1) * limit;

    const [data, total] = await Promise.all([
      this.leaveRequestModel
        .find(cleanFilter)
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean<LeaveRequestLean[]>()
        .exec(),
      this.leaveRequestModel.countDocuments(cleanFilter).exec(),
    ]);

    return {
      data,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  /**
   * Lightweight uncounted list query for Organization Calendar views where pagination metadata is not needed.
   */
  async findCalendarRequests(
    filter: Record<string, unknown> = {},
    limit: number = 5000,
    sort: Record<string, 1 | -1> = { startDate: 1 },
  ): Promise<LeaveRequestLean[]> {
    return this.leaveRequestModel
      .find({ ...filter, deletedAt: null })
      .sort(sort)
      .limit(limit)
      .lean<LeaveRequestLean[]>()
      .exec();
  }

  async findPendingApprovalsByManager(
    managerEmployeeId: Types.ObjectId | string,
    page: number = 1,
    limit: number = 20,
    filter: Record<string, unknown> = {},
    directReportIds?: Types.ObjectId[],
  ): Promise<PaginatedResult<LeaveRequestLean>> {
    if (Array.isArray(directReportIds)) {
      if (directReportIds.length === 0) {
        return {
          data: [],
          meta: buildPaginationMeta(0, page, limit),
        };
      }

      const scopedFilter: Record<string, unknown> = {
        ...filter,
        status: LeaveRequestStatus.PENDING,
      };
      if (!scopedFilter.employeeId) {
        scopedFilter.employeeId = { $in: directReportIds };
      }

      return this.findList(scopedFilter, page, limit, { createdAt: -1 });
    }

    const mId =
      typeof managerEmployeeId === 'string'
        ? new Types.ObjectId(managerEmployeeId)
        : managerEmployeeId;

    return this.findList(
      {
        ...filter,
        reportingManagerId: mId,
        status: LeaveRequestStatus.PENDING,
      },
      page,
      limit,
      { createdAt: -1 },
    );
  }

  /**
   * Atomic State Transition Guard:
   * Only transitions state if the current status strictly matches `fromStatus`.
   * Prevents race conditions like two managers approving simultaneously,
   * approving an already rejected/cancelled request, etc.
   */
  async updateStatus(
    id: Types.ObjectId | string,
    fromStatus: LeaveRequestStatus | LeaveRequestStatus[],
    toStatus: LeaveRequestStatus,
    timelineEntry: ApprovalTimelineEntry,
    extraFields: Record<string, unknown> = {},
    session?: ClientSession,
  ): Promise<LeaveRequestLean | null> {
    const statusFilter = Array.isArray(fromStatus)
      ? { $in: fromStatus }
      : fromStatus;

    const query = this.leaveRequestModel.findOneAndUpdate(
      {
        _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
        status: statusFilter,
        deletedAt: null,
      },
      {
        $set: {
          status: toStatus,
          ...extraFields,
        },
        $push: {
          approvalTimeline: timelineEntry,
        },
      },
      { new: true, session },
    );

    return query.lean<LeaveRequestLean>().exec();
  }

  async softDelete(
    id: Types.ObjectId | string,
    deletedBy: Types.ObjectId | null,
    session?: ClientSession,
  ): Promise<LeaveRequestLean | null> {
    const query = this.leaveRequestModel.findOneAndUpdate(
      {
        _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
        deletedAt: null,
      },
      {
        $set: {
          deletedAt: new Date(),
          deletedBy,
        },
      },
      { new: true, session },
    );
    return query.lean<LeaveRequestLean>().exec();
  }

  /**
   * Batch query for leave requests overlapping a payroll period across multiple employees.
   * Uses the ix_leave_requests_status_dates index (`status`, `startDate`, `endDate`, `deletedAt`).
   */
  async findOverlappingForEmployees(
    employeeIds: Types.ObjectId[],
    startDate: string,
    endDate: string,
    statuses: LeaveRequestStatus[],
  ): Promise<LeaveRequestLean[]> {
    if (employeeIds.length === 0 || statuses.length === 0) return [];

    return this.leaveRequestModel
      .find({
        status: { $in: statuses },
        startDate: { $lte: endDate },
        endDate: { $gte: startDate },
        deletedAt: null,
        employeeId: { $in: employeeIds },
      })
      .select(
        '_id employeeId leaveTypeId leaveTypeSnapshot startDate endDate totalDays isHalfDay halfDaySession excludedDates status',
      )
      .sort({ employeeId: 1, startDate: 1, _id: 1 })
      .lean<LeaveRequestLean[]>()
      .exec();
  }

  /**
   * Returns a set of string employee IDs who have an approved leave covering the specified date.
   */
  async findApprovedLeaveEmployeeIds(dateStr: string): Promise<Set<string>> {
    const ids = await this.leaveRequestModel.distinct('employeeId', {
      status: LeaveRequestStatus.APPROVED,
      startDate: { $lte: dateStr },
      endDate: { $gte: dateStr },
      deletedAt: null,
    });
    return new Set(ids.map((id: Types.ObjectId) => id.toString()));
  }

  /**
   * Returns active-approved leave employee IDs on `dateStr` scoped to a specific team,
   * respecting excludedDates snapshot exclusions and preserving legacy records where
   * excludedDates is unset.
   */
  async findApprovedLeaveEmployeeIdsForEmployees(
    dateStr: string,
    employeeIds: Types.ObjectId[],
  ): Promise<Set<string>> {
    if (employeeIds.length === 0) {
      return new Set<string>();
    }
    const docs = await this.leaveRequestModel
      .find({
        employeeId: { $in: employeeIds },
        status: LeaveRequestStatus.APPROVED,
        startDate: { $lte: dateStr },
        endDate: { $gte: dateStr },
        excludedDates: { $ne: dateStr },
        deletedAt: null,
      })
      .select('employeeId excludedDates')
      .lean<Array<{ employeeId: Types.ObjectId; excludedDates?: string[] }>>()
      .exec();

    const result = new Set<string>();
    for (const doc of docs) {
      if (!doc.excludedDates?.includes(dateStr)) {
        result.add(doc.employeeId.toString());
      }
    }
    return result;
  }

  async countPendingByEmployees(
    employeeIds: Types.ObjectId[],
  ): Promise<number> {
    if (employeeIds.length === 0) {
      return 0;
    }
    return this.leaveRequestModel
      .countDocuments({
        employeeId: { $in: employeeIds },
        status: LeaveRequestStatus.PENDING,
        deletedAt: null,
      })
      .exec();
  }

  /**
   * Aggregates organization-wide leave overview counts for the HR Dashboard.
   */
  async getLeaveOverviewSummary(now: Date = new Date()): Promise<{
    pendingApprovals: number;
    approvedThisMonth: number;
    rejectedThisMonth: number;
  }> {
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const endOfMonth = new Date(
      now.getFullYear(),
      now.getMonth() + 1,
      0,
      23,
      59,
      59,
      999,
    );

    const [pendingApprovals, approvedThisMonth, rejectedThisMonth] =
      await Promise.all([
        this.leaveRequestModel.countDocuments({
          status: LeaveRequestStatus.PENDING,
          deletedAt: null,
        }),
        this.leaveRequestModel.countDocuments({
          status: LeaveRequestStatus.APPROVED,
          updatedAt: { $gte: startOfMonth, $lte: endOfMonth },
          deletedAt: null,
        }),
        this.leaveRequestModel.countDocuments({
          status: LeaveRequestStatus.REJECTED,
          updatedAt: { $gte: startOfMonth, $lte: endOfMonth },
          deletedAt: null,
        }),
      ]);

    return {
      pendingApprovals,
      approvedThisMonth,
      rejectedThisMonth,
    };
  }

  /**
   * Checks whether any non-deleted leave request references the given leave type.
   */
  async existsByLeaveType(
    leaveTypeId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<boolean> {
    const ltId =
      typeof leaveTypeId === 'string'
        ? new Types.ObjectId(leaveTypeId)
        : leaveTypeId;
    const query = this.leaveRequestModel.exists({
      leaveTypeId: ltId,
      deletedAt: null,
    });
    if (session) query.session(session);
    const found = await query.exec();
    return Boolean(found);
  }
}
