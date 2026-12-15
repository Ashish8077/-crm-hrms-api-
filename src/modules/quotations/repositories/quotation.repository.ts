import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { Quotation, QuotationDocument } from '../schemas/quotation.schema';
import { QuotationStatus } from '../constants/quotation-status.constant';
import { ListQuotationsQueryDto } from '../dto/list-quotations-query.dto';
import {
  calculateSkip,
  buildPaginationMeta,
} from '../../../common/pagination/pagination.util';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { escapeRegExp } from '../../../common/utils/regex.util';
import {
  DataScope,
  buildCrmRecordScopeCondition,
  isOwnerIdAllowedInScope,
} from '../../dashboard/types/data-scope.types';

function isDataScope(value: unknown): value is DataScope {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    'scopeLevel' in (value as Record<string, unknown>) &&
    'ownerIds' in (value as Record<string, unknown>)
  );
}

export type QuotationLean = Quotation & { _id: Types.ObjectId };

export interface QuotationSummaryResult {
  byStatus: Array<{ _id: string; count: number; totalValueMinor: number }>;
  byApprovalStatus: Array<{ _id: string; count: number }>;
  pipelineMetrics: Array<{
    _id: null;
    totalQuotations: number;
    totalPipelineMinor: number;
    averageDiscountMinor: number | null;
  }>;
}

const QUOTE_ALLOWED_SORT_FIELDS = new Set<string>([
  'createdAt',
  'updatedAt',
  'quoteDate',
  'expiryDate',
  'grandTotalMinor',
  'quoteNumber',
  'status',
]);

@Injectable()
export class QuotationRepository {
  constructor(
    @InjectModel(Quotation.name)
    private readonly quotationModel: Model<QuotationDocument>,
  ) {}

  async create(
    data: Partial<Quotation>,
    session?: ClientSession,
  ): Promise<QuotationLean> {
    const docs = await this.quotationModel.create([data], { session });
    return docs[0].toObject();
  }

  async findScopedById(
    id: Types.ObjectId,
    scope?: DataScope,
    session?: ClientSession,
  ): Promise<QuotationLean | null> {
    const scopeFilter = scope ? buildCrmRecordScopeCondition(scope) : {};
    const query = this.quotationModel.findOne({
      _id: id,
      deletedAt: null,
      ...scopeFilter,
    });
    if (session) query.session(session);
    return query.lean<QuotationLean>().exec();
  }

  async findScopedByIdPopulated(
    id: Types.ObjectId,
    scope?: DataScope,
    session?: ClientSession,
  ): Promise<QuotationLean | null> {
    const scopeFilter = scope ? buildCrmRecordScopeCondition(scope) : {};
    const query = this.quotationModel
      .findOne({ _id: id, deletedAt: null, ...scopeFilter })
      .populate('companyId', 'name')
      .populate('contactId', 'firstName lastName email phone')
      .populate('dealId', 'title stage status amount')
      .populate('leadId', 'firstName lastName company')
      .populate('ownerId', 'email firstName lastName')
      .populate('approvalRequestedBy', 'email')
      .populate('convertedBy', 'email');
    if (session) query.session(session);
    return query.lean<QuotationLean>().exec();
  }

  async findById(
    id: Types.ObjectId,
    scope?: DataScope,
    session?: ClientSession,
  ): Promise<QuotationLean | null> {
    return this.findScopedByIdPopulated(id, scope, session);
  }

  /**
   * Background worker lookup (email outbox PDF rendering, cron lifecycle).
   * Do NOT call from authenticated HTTP request handlers.
   */
  async findByIdForBackgroundJob(
    id: Types.ObjectId,
  ): Promise<QuotationLean | null> {
    return this.quotationModel
      .findOne({ _id: id, deletedAt: null })
      .populate('companyId', 'name')
      .populate('contactId', 'firstName lastName email phone')
      .populate('ownerId', 'email firstName lastName')
      .lean<QuotationLean>()
      .exec();
  }

  async findByPortalTokenHash(
    portalTokenHash: string,
  ): Promise<QuotationLean | null> {
    return this.quotationModel
      .findOne({ portalTokenHash, deletedAt: null })
      .populate('contactId', 'firstName lastName email phone')
      .populate('ownerId', 'email')
      .lean<QuotationLean>()
      .exec();
  }

  async updatePortalByIdAndTokenHash(
    id: Types.ObjectId,
    portalTokenHash: string,
    updateData: Record<string, unknown>,
    options: {
      requireUnusedAndUnrevoked?: boolean;
      allowedStatuses?: string[];
    } = {},
    session?: ClientSession,
  ): Promise<QuotationLean | null> {
    const filter: Record<string, unknown> = {
      _id: id,
      portalTokenHash,
      deletedAt: null,
    };
    if (options.requireUnusedAndUnrevoked) {
      filter.portalTokenUsed = false;
      filter.portalTokenRevoked = false;
    }
    if (options.allowedStatuses?.length) {
      filter.status = { $in: options.allowedStatuses };
    }

    const query = this.quotationModel.findOneAndUpdate(
      filter,
      { $set: updateData },
      { returnDocument: 'after', runValidators: true },
    );
    if (session) query.session(session);
    return query.lean<QuotationLean>().exec();
  }

  async findList(
    scope: DataScope,
    query: ListQuotationsQueryDto,
  ): Promise<PaginatedResult<QuotationLean>>;
  async findList(
    query: ListQuotationsQueryDto,
    scope?: DataScope,
  ): Promise<PaginatedResult<QuotationLean>>;
  async findList(
    arg1: DataScope | ListQuotationsQueryDto,
    arg2?: DataScope | ListQuotationsQueryDto,
  ): Promise<PaginatedResult<QuotationLean>> {
    const scope = isDataScope(arg1) ? arg1 : (arg2 as DataScope | undefined);
    const query = isDataScope(arg1) ? (arg2 as ListQuotationsQueryDto) : arg1;
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = calculateSkip(page, limit);

    if (query.ownerId && scope) {
      const requestedOwnerId = new Types.ObjectId(query.ownerId);
      if (!isOwnerIdAllowedInScope(requestedOwnerId, scope)) {
        return {
          data: [],
          meta: buildPaginationMeta(0, page, limit),
        };
      }
    }

    const andConditions: Record<string, unknown>[] = [{ deletedAt: null }];
    if (scope) {
      const scopeCondition = buildCrmRecordScopeCondition(scope);
      if (Object.keys(scopeCondition).length > 0) {
        andConditions.push(scopeCondition);
      }
    }

    const userFilter: Record<string, unknown> = {};
    if (query.companyId) {
      userFilter.companyId = new Types.ObjectId(query.companyId);
    }
    if (query.status) {
      userFilter.status = query.status;
    }
    if (query.approvalStatus) {
      userFilter.approvalStatus = query.approvalStatus;
    }
    if (query.contactId) {
      userFilter.contactId = new Types.ObjectId(query.contactId);
    }
    if (query.dealId) {
      userFilter.dealId = new Types.ObjectId(query.dealId);
    }
    if (query.leadId) {
      userFilter.leadId = new Types.ObjectId(query.leadId);
    }
    if (query.ownerId) {
      userFilter.ownerId = new Types.ObjectId(query.ownerId);
    }
    if (query.isLatestRevision !== undefined) {
      userFilter.isLatestRevision = query.isLatestRevision;
    }

    if (query.startDate || query.endDate) {
      const dateRange: { $gte?: Date; $lte?: Date } = {};
      if (query.startDate) dateRange.$gte = new Date(query.startDate);
      if (query.endDate) dateRange.$lte = new Date(query.endDate);
      userFilter.createdAt = dateRange;
    }

    if (query.search) {
      const escaped = escapeRegExp(query.search.trim());
      userFilter.$or = [
        { quoteNumber: { $regex: escaped, $options: 'i' } },
        { title: { $regex: escaped, $options: 'i' } },
        { notes: { $regex: escaped, $options: 'i' } },
        { termsAndConditions: { $regex: escaped, $options: 'i' } },
      ];
    }

    if (Object.keys(userFilter).length > 0) {
      andConditions.push(userFilter);
    }

    const filter =
      andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    const requestedSort = query.sortBy || 'createdAt';
    const sortField = QUOTE_ALLOWED_SORT_FIELDS.has(requestedSort)
      ? requestedSort
      : 'createdAt';
    const sortOrder = query.sortOrder === 'asc' ? 1 : -1;

    const [data, totalItems] = await Promise.all([
      this.quotationModel
        .find(filter)
        .sort({ [sortField]: sortOrder })
        .skip(skip)
        .limit(limit)
        .populate('companyId', 'name')
        .populate('contactId', 'firstName lastName email phone')
        .populate('dealId', 'title stage status amount')
        .populate('ownerId', 'email firstName lastName')
        .lean<QuotationLean[]>()
        .exec(),
      this.quotationModel.countDocuments(filter),
    ]);

    return {
      data,
      meta: buildPaginationMeta(totalItems, page, limit),
    };
  }

  async findAllWithPagination(
    scope: DataScope,
    query: ListQuotationsQueryDto,
  ): Promise<PaginatedResult<QuotationLean>>;
  async findAllWithPagination(
    query: ListQuotationsQueryDto,
    scope?: DataScope,
  ): Promise<PaginatedResult<QuotationLean>>;
  async findAllWithPagination(
    arg1: DataScope | ListQuotationsQueryDto,
    arg2?: DataScope | ListQuotationsQueryDto,
  ): Promise<PaginatedResult<QuotationLean>> {
    const scope = isDataScope(arg1) ? arg1 : (arg2 as DataScope | undefined);
    const query = isDataScope(arg1) ? (arg2 as ListQuotationsQueryDto) : arg1;
    return this.findList(query, scope);
  }

  async findExpired(
    scope: DataScope,
    query: ListQuotationsQueryDto,
  ): Promise<PaginatedResult<QuotationLean>>;
  async findExpired(
    query: ListQuotationsQueryDto,
    scope?: DataScope,
  ): Promise<PaginatedResult<QuotationLean>>;
  async findExpired(
    arg1: DataScope | ListQuotationsQueryDto,
    arg2?: DataScope | ListQuotationsQueryDto,
  ): Promise<PaginatedResult<QuotationLean>> {
    const scope = isDataScope(arg1) ? arg1 : (arg2 as DataScope | undefined);
    const query = isDataScope(arg1) ? (arg2 as ListQuotationsQueryDto) : arg1;
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = calculateSkip(page, limit);

    if (query.ownerId && scope) {
      const requestedOwnerId = new Types.ObjectId(query.ownerId);
      if (!isOwnerIdAllowedInScope(requestedOwnerId, scope)) {
        return {
          data: [],
          meta: buildPaginationMeta(0, page, limit),
        };
      }
    }

    const andConditions: Record<string, unknown>[] = [
      { deletedAt: null },
      {
        $or: [
          { status: QuotationStatus.EXPIRED },
          {
            status: { $in: [QuotationStatus.SENT, QuotationStatus.VIEWED] },
            expiryDate: { $lte: new Date() },
          },
        ],
      },
    ];

    if (scope) {
      const scopeCondition = buildCrmRecordScopeCondition(scope);
      if (Object.keys(scopeCondition).length > 0) {
        andConditions.push(scopeCondition);
      }
    }
    if (query.companyId) {
      andConditions.push({ companyId: new Types.ObjectId(query.companyId) });
    }
    if (query.ownerId) {
      andConditions.push({ ownerId: new Types.ObjectId(query.ownerId) });
    }

    const filter = { $and: andConditions };

    const [data, totalItems] = await Promise.all([
      this.quotationModel
        .find(filter)
        .sort({ expiryDate: -1 })
        .skip(skip)
        .limit(limit)
        .populate('companyId', 'name')
        .populate('contactId', 'firstName lastName email')
        .populate('ownerId', 'email firstName lastName')
        .lean<QuotationLean[]>()
        .exec(),
      this.quotationModel.countDocuments(filter),
    ]);

    return {
      data,
      meta: buildPaginationMeta(totalItems, page, limit),
    };
  }

  async findRevisionChain(
    rootQuoteId: Types.ObjectId,
    scope?: DataScope,
  ): Promise<QuotationLean[]> {
    const scopeFilter = scope ? buildCrmRecordScopeCondition(scope) : {};
    return this.quotationModel
      .find({
        rootQuoteId,
        deletedAt: null,
        ...scopeFilter,
      })
      .sort({ revisionNumber: 1 })
      .populate('companyId', 'name')
      .populate('contactId', 'firstName lastName email')
      .populate('ownerId', 'email firstName lastName')
      .lean<QuotationLean[]>()
      .exec();
  }

  async findRevisionsByRootId(
    rootQuoteId: Types.ObjectId,
    scope?: DataScope,
  ): Promise<QuotationLean[]> {
    return this.findRevisionChain(rootQuoteId, scope);
  }

  async findSummary(scope?: DataScope): Promise<QuotationSummaryResult> {
    const scopeFilter = scope ? buildCrmRecordScopeCondition(scope) : {};
    const result = await this.quotationModel.aggregate<QuotationSummaryResult>([
      { $match: { ...scopeFilter, deletedAt: null, isLatestRevision: true } },
      {
        $facet: {
          byStatus: [
            {
              $group: {
                _id: '$status',
                count: { $sum: 1 },
                totalValueMinor: { $sum: '$grandTotalMinor' },
              },
            },
          ],
          byApprovalStatus: [
            {
              $group: {
                _id: '$approvalStatus',
                count: { $sum: 1 },
              },
            },
          ],
          pipelineMetrics: [
            {
              $group: {
                _id: null,
                totalQuotations: { $sum: 1 },
                totalPipelineMinor: { $sum: '$grandTotalMinor' },
                averageDiscountMinor: { $avg: '$totalDiscountMinor' },
              },
            },
          ],
        },
      },
    ]);

    return (
      result[0] || { byStatus: [], byApprovalStatus: [], pipelineMetrics: [] }
    );
  }

  async getSummary(scope?: DataScope): Promise<QuotationSummaryResult> {
    return this.findSummary(scope);
  }

  async findExpiringPendingReminders(
    windowHours = 48,
    limit = 50,
  ): Promise<QuotationLean[]> {
    const now = new Date();
    const threshold = new Date(now.getTime() + windowHours * 3600000);

    return this.quotationModel
      .find({
        status: { $in: [QuotationStatus.SENT, QuotationStatus.VIEWED] },
        reminderSentAt: null,
        expiryDate: { $gt: now, $lte: threshold },
        deletedAt: null,
      })
      .limit(limit)
      .populate('contactId', 'firstName lastName email')
      .lean<QuotationLean[]>()
      .exec();
  }

  async stampReminderSent(id: Types.ObjectId): Promise<void> {
    await this.quotationModel.updateOne(
      { _id: id },
      { $set: { reminderSentAt: new Date() } },
    );
  }

  async batchExpireQuotes(now = new Date()): Promise<number> {
    const result = await this.quotationModel.updateMany(
      {
        status: { $in: [QuotationStatus.SENT, QuotationStatus.VIEWED] },
        expiryDate: { $lte: now },
        deletedAt: null,
      },
      {
        $set: {
          status: QuotationStatus.EXPIRED,
          portalTokenRevoked: true,
        },
      },
    );
    return result.modifiedCount;
  }

  async updateById(
    id: Types.ObjectId,
    scope: DataScope | undefined,
    updateData: Record<string, unknown>,
    session?: ClientSession,
  ): Promise<QuotationLean | null> {
    const scopeFilter = scope ? buildCrmRecordScopeCondition(scope) : {};
    const query = this.quotationModel.findOneAndUpdate(
      { _id: id, deletedAt: null, ...scopeFilter },
      { $set: updateData },
      { returnDocument: 'after', runValidators: true },
    );
    if (session) query.session(session);
    return query.lean<QuotationLean>().exec();
  }

  async markConvertedToOrder(
    id: Types.ObjectId,
    scope: DataScope | undefined,
    salesOrderId: Types.ObjectId,
    actorId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<QuotationLean | null> {
    const scopeFilter = scope ? buildCrmRecordScopeCondition(scope) : {};
    const query = this.quotationModel.findOneAndUpdate(
      { _id: id, convertedToOrder: false, deletedAt: null, ...scopeFilter },
      {
        $set: {
          convertedToOrder: true,
          salesOrderId,
          convertedAt: new Date(),
          convertedBy: actorId,
          updatedBy: actorId,
        },
      },
      { returnDocument: 'after' },
    );
    if (session) query.session(session);
    return query.lean<QuotationLean>().exec();
  }

  async softDelete(
    id: Types.ObjectId,
    scope: DataScope | undefined,
    deletedBy: Types.ObjectId,
    session?: ClientSession,
  ): Promise<QuotationLean | null> {
    const scopeFilter = scope ? buildCrmRecordScopeCondition(scope) : {};
    const query = this.quotationModel.findOneAndUpdate(
      {
        _id: id,
        deletedAt: null,
        ...scopeFilter,
        status: { $nin: [QuotationStatus.ACCEPTED] },
        convertedToOrder: false,
      },
      {
        $set: {
          deletedAt: new Date(),
          deletedBy,
          portalTokenRevoked: true,
        },
      },
      { returnDocument: 'after' },
    );
    if (session) query.session(session);
    return query.lean<QuotationLean>().exec();
  }
}
