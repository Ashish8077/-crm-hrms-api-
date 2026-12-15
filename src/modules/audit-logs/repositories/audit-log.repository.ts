import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, ClientSession, Types } from 'mongoose';
import { AuditLog, AuditLogDocument } from '../schemas/audit-log.schema';
import { CreateAuditLogParams } from '../audit-logs.service';
import { AuditTargetModel } from '../constants/audit-log.constant';

export interface AuditLogQueryFilter {
  targetModels?: string[];
  targetId?: Types.ObjectId;
  actorId?: Types.ObjectId;
  action?: string;
}

@Injectable()
export class AuditLogRepository {
  constructor(
    @InjectModel(AuditLog.name)
    private readonly auditLogModel: Model<AuditLogDocument>,
  ) {}

  async create(
    data: CreateAuditLogParams,
    session?: ClientSession,
  ): Promise<AuditLogDocument> {
    const auditLog = new this.auditLogModel(data);
    return auditLog.save({ session });
  }

  async createMany(
    items: CreateAuditLogParams[],
    session?: ClientSession,
  ): Promise<void> {
    if (items.length === 0) return;
    await this.auditLogModel.insertMany(items, { session });
  }

  async findByTarget(
    targetModel: AuditTargetModel,
    targetId: Types.ObjectId,
    limit = 100,
  ): Promise<AuditLogDocument[]> {
    return this.auditLogModel
      .find({ targetModel, targetId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean<AuditLogDocument[]>()
      .exec();
  }

  private buildMongoFilter(
    filter: AuditLogQueryFilter,
  ): Record<string, unknown> {
    const mongoFilter: Record<string, unknown> = {};

    if (filter.targetModels?.length) {
      mongoFilter.targetModel = { $in: filter.targetModels };
    }
    if (filter.targetId) {
      mongoFilter.targetId = filter.targetId;
    }
    if (filter.actorId) {
      mongoFilter.actorId = filter.actorId;
    }
    if (filter.action) {
      mongoFilter.action = filter.action;
    }

    return mongoFilter;
  }

  async findPaginated(
    filter: AuditLogQueryFilter,
    skip: number,
    limit: number,
  ): Promise<{ logs: AuditLogDocument[]; total: number }> {
    const mongoFilter = this.buildMongoFilter(filter);

    const [logs, total] = await Promise.all([
      this.auditLogModel
        .find(mongoFilter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean<AuditLogDocument[]>()
        .exec(),
      this.auditLogModel.countDocuments(mongoFilter).exec(),
    ]);

    return { logs, total };
  }

  async findForExport(
    filter: AuditLogQueryFilter,
    limit = 5000,
  ): Promise<AuditLogDocument[]> {
    const mongoFilter = this.buildMongoFilter(filter);

    return this.auditLogModel
      .find(mongoFilter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit)
      .lean<AuditLogDocument[]>()
      .exec();
  }
}
