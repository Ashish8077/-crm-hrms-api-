import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import {
  WorkModeApprovalHistoryEntry,
  WorkModeRequest,
  WorkModeRequestDocument,
} from '../schemas/work-mode-request.schema';
import {
  WorkModeRequestStatus,
  WorkModeRequestType,
} from '../constants/attendance.constant';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';

export type WorkModeRequestLean = WorkModeRequest & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

@Injectable()
export class WorkModeRequestRepository {
  constructor(
    @InjectModel(WorkModeRequest.name)
    private readonly workModeRequestModel: Model<WorkModeRequestDocument>,
  ) {}

  async create(
    data: Partial<WorkModeRequest>,
    session?: ClientSession,
  ): Promise<WorkModeRequestLean> {
    const doc = new this.workModeRequestModel(data);
    const saved = await doc.save({ session });
    return saved.toObject() as WorkModeRequestLean;
  }

  async findById(
    id: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<WorkModeRequestLean | null> {
    const query = this.workModeRequestModel.findOne({
      _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
      deletedAt: null,
    });
    if (session) {
      query.session(session);
    }
    return query.lean<WorkModeRequestLean>().exec();
  }

  async findOverlappingRequest(
    employeeId: Types.ObjectId | string,
    startDate: string,
    endDate: string,
    statuses: WorkModeRequestStatus[],
    excludeId?: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<WorkModeRequestLean | null> {
    const filter: Record<string, unknown> = {
      employeeId:
        typeof employeeId === 'string'
          ? new Types.ObjectId(employeeId)
          : employeeId,
      status: { $in: statuses },
      startDate: { $lte: endDate },
      endDate: { $gte: startDate },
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

    const query = this.workModeRequestModel.findOne(filter);
    if (session) {
      query.session(session);
    }
    return query.lean<WorkModeRequestLean>().exec();
  }

  async findApprovedForEmployeeAndDate(
    employeeId: Types.ObjectId | string,
    attendanceDate: string,
    requestType?: WorkModeRequestType,
    session?: ClientSession,
  ): Promise<WorkModeRequestLean | null> {
    const filter: Record<string, unknown> = {
      employeeId:
        typeof employeeId === 'string'
          ? new Types.ObjectId(employeeId)
          : employeeId,
      status: WorkModeRequestStatus.APPROVED,
      startDate: { $lte: attendanceDate },
      endDate: { $gte: attendanceDate },
      deletedAt: null,
    };

    if (requestType) {
      filter.requestType = requestType;
    }

    const query = this.workModeRequestModel
      .findOne(filter)
      .sort({ reviewedAt: -1, createdAt: -1 });
    if (session) {
      query.session(session);
    }
    return query.lean<WorkModeRequestLean>().exec();
  }

  async findList(
    filter: Record<string, unknown>,
    page: number = 1,
    limit: number = 20,
    sort: Record<string, 1 | -1> = { createdAt: -1 },
  ): Promise<PaginatedResult<WorkModeRequestLean>> {
    const cleanFilter = { ...filter, deletedAt: null };
    const skip = (page - 1) * limit;

    const [data, total] = await Promise.all([
      this.workModeRequestModel
        .find(cleanFilter)
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean<WorkModeRequestLean[]>()
        .exec(),
      this.workModeRequestModel.countDocuments(cleanFilter).exec(),
    ]);

    return {
      data,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async updateStatusAtomic(
    id: Types.ObjectId | string,
    expectedStatus: WorkModeRequestStatus,
    newStatus: WorkModeRequestStatus,
    reviewedBy: Types.ObjectId,
    reviewedAt: Date,
    historyEntry: WorkModeApprovalHistoryEntry,
    extraSet: Record<string, unknown> = {},
    session?: ClientSession,
  ): Promise<WorkModeRequestLean | null> {
    const query = this.workModeRequestModel.findOneAndUpdate(
      {
        _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
        status: expectedStatus,
        deletedAt: null,
      },
      {
        $set: {
          status: newStatus,
          reviewedBy,
          reviewedAt,
          ...extraSet,
        },
        $push: {
          approvalHistory: historyEntry,
        },
      },
      { returnDocument: 'after' },
    );

    if (session) {
      query.session(session);
    }

    return query.lean<WorkModeRequestLean>().exec();
  }

  async countPendingByEmployees(
    employeeIds: Types.ObjectId[],
  ): Promise<number> {
    if (employeeIds.length === 0) {
      return 0;
    }
    return this.workModeRequestModel
      .countDocuments({
        employeeId: { $in: employeeIds },
        status: WorkModeRequestStatus.PENDING,
        deletedAt: null,
      })
      .exec();
  }
}
