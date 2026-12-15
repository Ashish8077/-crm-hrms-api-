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
import { DataScope } from '../../dashboard/types/data-scope.types';
import { buildOwnerScopeFilter } from '../../dashboard/services/hierarchy-scope.helper';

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
    scope: DataScope,
    session?: ClientSession,
  ): Promise<QuotationLean | null> {
    const filter = {
      _id: id,
      ...buildOwnerScopeFilter(scope),
    };
    const query = this.quotationModel.findOne(filter);
    if (session) query.session(session);
    return query.lean<QuotationLean>().exec();
  }

  async findScopedByIdPopulated(
    id: Types.ObjectId,
    scope: DataScope,
    session?: ClientSession,
  ): Promise<QuotationLean | null> {
    const filter = {
      _id: id,
      ...buildOwnerScopeFilter(scope),
    };
    const query = this.quotationModel
      .findOne(filter)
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
    scope: DataScope,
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
  ): Promise<PaginatedResult<QuotationLean>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = calculateSkip(page, limit);

    const andClauses: Record<string, unknown>[] = [
      buildOwnerScopeFilter(scope),
    ];

    if (query.companyId) {
      andClauses.push({ companyId: new Types.ObjectId(query.companyId) });
    }
    if (query.status) {
      andClauses.push({ status: query.status });
    }
    if (query.approvalStatus) {
      andClauses.push({ approvalStatus: query.approvalStatus });
    }
    if (query.contactId) {
      andClauses.push({ contactId: new Types.ObjectId(query.contactId) });
    }
    if (query.dealId) {
      andClauses.push({ dealId: new Types.ObjectId(query.dealId) });
    }
    if (query.leadId) {
      andClauses.push({ leadId: new Types.ObjectId(query.leadId) });
    }
    if (query.ownerId) {
      andClauses.push({ ownerId: new Types.ObjectId(query.ownerId) });
    }
    if (query.isLatestRevision !== undefined) {
      andClauses.push({ isLatestRevision: query.isLatestRevision });
    }

    if (query.startDate || query.endDate) {
      const dateRange: { $gte?: Date; $lte?: Date } = {};
      if (query.startDate) dateRange.$gte = new Date(query.startDate);
      if (query.endDate) dateRange.$lte = new Date(query.endDate);
      andClauses.push({ createdAt: dateRange });
    }

    if (query.search) {
      const escaped = escapeRegExp(query.search.trim());
      andClauses.push({
        $or: [
          { quoteNumber: { $regex: escaped, $options: 'i' } },
          { title: { $regex: escaped, $options: 'i' } },
          { notes: { $regex: escaped, $options: 'i' } },
          { termsAndConditions: { $regex: escaped, $options: 'i' } },
        ],
      });
    }

    const filter =
      andClauses.length === 1 ? andClauses[0] : { $and: andClauses };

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
  ): Promise<PaginatedResult<QuotationLean>> {
    return this.findList(scope, query);
  }

  async findExpired(
    scope: DataScope,
    query: ListQuotationsQueryDto,
  ): Promise<PaginatedResult<QuotationLean>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = calculateSkip(page, limit);

    const filter: Record<string, unknown> = {
      $and: [
        buildOwnerScopeFilter(scope),
        {
          $or: [
            { status: QuotationStatus.EXPIRED },
            {
              status: { $in: [QuotationStatus.SENT, QuotationStatus.VIEWED] },
              expiryDate: { $lte: new Date() },
            },
          ],
        },
      ],
    };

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
    scope: DataScope,
  ): Promise<QuotationLean[]> {
    return this.quotationModel
      .find({
        rootQuoteId,
        ...buildOwnerScopeFilter(scope),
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
    scope: DataScope,
  ): Promise<QuotationLean[]> {
    return this.findRevisionChain(rootQuoteId, scope);
  }

  async findSummary(scope: DataScope): Promise<QuotationSummaryResult> {
    const result = await this.quotationModel.aggregate<QuotationSummaryResult>([
      {
        $match: {
          ...buildOwnerScopeFilter(scope),
          isLatestRevision: true,
        },
      },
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

  async getSummary(scope: DataScope): Promise<QuotationSummaryResult> {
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
    scope: DataScope,
    updateData: Record<string, unknown>,
    session?: ClientSession,
  ): Promise<QuotationLean | null> {
    const query = this.quotationModel.findOneAndUpdate(
      { _id: id, ...buildOwnerScopeFilter(scope) },
      { $set: updateData },
      { returnDocument: 'after', runValidators: true },
    );
    if (session) query.session(session);
    return query.lean<QuotationLean>().exec();
  }

  async markConvertedToOrder(
    id: Types.ObjectId,
    scope: DataScope,
    salesOrderId: Types.ObjectId,
    actorId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<QuotationLean | null> {
    const query = this.quotationModel.findOneAndUpdate(
      {
        _id: id,
        ...buildOwnerScopeFilter(scope),
        convertedToOrder: false,
      },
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
    scope: DataScope,
    deletedBy: Types.ObjectId,
    session?: ClientSession,
  ): Promise<QuotationLean | null> {
    const query = this.quotationModel.findOneAndUpdate(
      {
        _id: id,
        ...buildOwnerScopeFilter(scope),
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
