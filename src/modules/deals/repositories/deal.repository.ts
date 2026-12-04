import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { Deal, DealDocumentType } from '../schemas/deal.schema';
import { DealLean } from '../mappers/deal.mapper';
import { DealNote } from '../schemas/deal-note.schema';
import { DealDocument } from '../schemas/deal-document.schema';
import { DealStageHistory } from '../schemas/deal-stage-history.schema';
import { ListDealsQueryDto } from '../dto/list-deals-query.dto';
import { DealStage, OPEN_STAGES } from '../constants/deal-stage.constant';
import { DealStatus } from '../constants/deal-status.constant';
import {
  DEFAULT_PIPELINE,
  DEFAULT_STAGE_FORECAST_MAP,
  DealApprovalStatus,
  ForecastCategory,
  fromMinorUnits,
  toMinorUnits,
} from '../constants/deal.constant';
import { DataScope } from '../../dashboard/types/data-scope.types';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import {
  calculateSkip,
  buildPaginationMeta,
} from '../../../common/pagination/pagination.util';
import { escapeRegExp } from '../../../common/utils/regex.util';
import { ForecastQueryDto } from '../dto/forecast-query.dto';

export type { DealLean };

export type DealScopeOrOwner = Types.ObjectId | DataScope;

@Injectable()
export class DealRepository {
  constructor(
    @InjectModel(Deal.name)
    private readonly dealModel: Model<DealDocumentType>,
  ) {}

  private buildScopeCondition(
    scoped?: DealScopeOrOwner,
  ): Record<string, unknown> | null {
    if (!scoped) {
      return null;
    }

    if (scoped instanceof Types.ObjectId) {
      return { ownerId: scoped };
    }

    if (scoped.ownerIds.length === 0) {
      return { ownerId: { $in: [] } };
    }

    if (scoped.scopeLevel === 'ORGANIZATION') {
      return {
        $or: [{ ownerId: { $in: scoped.ownerIds } }, { ownerId: null }],
      };
    }

    return {
      $or: [
        { ownerId: { $in: scoped.ownerIds } },
        { ownerId: null, createdBy: { $in: scoped.ownerIds } },
      ],
    };
  }

  async create(
    data: Partial<Deal>,
    session?: ClientSession,
  ): Promise<DealLean> {
    const docs = await this.dealModel.create([data], { session });
    return docs[0].toObject();
  }

  async findById(
    id: Types.ObjectId,
    session?: ClientSession,
  ): Promise<DealLean | null> {
    const query = this.dealModel.findOne({ _id: id, deletedAt: null });
    if (session) query.session(session);
    return query.lean<DealLean>().exec();
  }

  async findByIdPopulated(
    id: Types.ObjectId,
    session?: ClientSession,
  ): Promise<DealLean | null> {
    const query = this.dealModel
      .findOne({ _id: id, deletedAt: null })
      .populate('companyId', 'name')
      .populate('contactId', 'firstName lastName email phone')
      .populate('ownerId', 'email');
    if (session) query.session(session);
    return query.lean<DealLean>().exec();
  }

  buildFilterQuery(
    dto: ListDealsQueryDto,
    scoped?: DealScopeOrOwner,
  ): Record<string, unknown> {
    const andConditions: Record<string, unknown>[] = [{ deletedAt: null }];

    const scopeCond = this.buildScopeCondition(scoped);
    if (scopeCond) {
      andConditions.push(scopeCond);
    }

    if (dto.ownerId) {
      const requestedOwnerId = new Types.ObjectId(dto.ownerId);
      if (scoped && !(scoped instanceof Types.ObjectId)) {
        const isAllowed = scoped.ownerIds.some((id) =>
          id.equals(requestedOwnerId),
        );
        if (!isAllowed) {
          andConditions.push({ ownerId: { $in: [] } });
        } else {
          andConditions.push({ ownerId: requestedOwnerId });
        }
      } else if (scoped instanceof Types.ObjectId) {
        if (!scoped.equals(requestedOwnerId)) {
          andConditions.push({ ownerId: { $in: [] } });
        } else {
          andConditions.push({ ownerId: requestedOwnerId });
        }
      } else {
        andConditions.push({ ownerId: requestedOwnerId });
      }
    }

    if (dto.pipeline) {
      andConditions.push({ pipeline: dto.pipeline });
    }

    if (dto.stage) {
      andConditions.push({ stage: dto.stage });
    }

    if (dto.status) {
      andConditions.push({ status: dto.status });
    }

    if (dto.companyId) {
      andConditions.push({ companyId: new Types.ObjectId(dto.companyId) });
    }

    if (dto.contactId) {
      andConditions.push({ contactId: new Types.ObjectId(dto.contactId) });
    }

    if (dto.priority) {
      andConditions.push({ priority: dto.priority });
    }

    if (dto.forecastCategory) {
      andConditions.push({ forecastCategory: dto.forecastCategory });
    }

    if (dto.approvalStatus) {
      andConditions.push({ approvalStatus: dto.approvalStatus });
    }

    if (dto.strategicAccount !== undefined) {
      andConditions.push({ strategicAccount: dto.strategicAccount });
    }

    if (dto.currency) {
      andConditions.push({ currency: dto.currency.toUpperCase() });
    }

    if (dto.tag) {
      andConditions.push({ tags: dto.tag.trim().toLowerCase() });
    }

    if (dto.minAmount !== undefined || dto.maxAmount !== undefined) {
      const amountFilter: Record<string, number> = {};
      if (dto.minAmount !== undefined) amountFilter.$gte = dto.minAmount;
      if (dto.maxAmount !== undefined) amountFilter.$lte = dto.maxAmount;
      andConditions.push({ amount: amountFilter });
    }

    if (dto.startDate || dto.endDate) {
      const dateFilter: Record<string, Date> = {};
      if (dto.startDate) dateFilter.$gte = new Date(dto.startDate);
      if (dto.endDate) dateFilter.$lte = new Date(dto.endDate);
      andConditions.push({ expectedCloseDate: dateFilter });
    }

    if (dto.overdueOnly) {
      andConditions.push({
        status: DealStatus.OPEN,
        expectedCloseDate: { $lt: new Date() },
      });
    }

    if (dto.closingSoon) {
      const start = new Date();
      start.setUTCHours(0, 0, 0, 0);
      const end = new Date(start.getTime() + 7 * 86400000);
      andConditions.push({
        status: DealStatus.OPEN,
        expectedCloseDate: { $gte: start, $lte: end },
      });
    }

    if (dto.search) {
      const escaped = escapeRegExp(dto.search.trim());
      const searchRegex = new RegExp(escaped, 'i');
      andConditions.push({
        $or: [{ title: searchRegex }, { description: searchRegex }],
      });
    }

    return andConditions.length === 1
      ? andConditions[0]
      : { $and: andConditions };
  }

  async findList(
    dto: ListDealsQueryDto,
    scoped?: DealScopeOrOwner,
  ): Promise<PaginatedResult<DealLean>> {
    const query = this.buildFilterQuery(dto, scoped);
    const page = dto.page ?? 1;
    const limit = dto.limit ?? 20;
    const skip = calculateSkip(page, limit);

    const sortOrder = dto.sortOrder === 'asc' ? 1 : -1;
    const sortField = dto.sortBy || 'createdAt';
    const sort: Record<string, 1 | -1> = { [sortField]: sortOrder };

    const [data, total] = await Promise.all([
      this.dealModel
        .find(query)
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .populate('companyId', 'name')
        .populate('contactId', 'firstName lastName email phone')
        .populate('ownerId', 'email')
        .lean<DealLean[]>()
        .exec(),
      this.dealModel.countDocuments(query).exec(),
    ]);

    return {
      data,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async findForExport(
    dto: ListDealsQueryDto,
    scoped?: DealScopeOrOwner,
    maxLimit = 1000,
  ): Promise<DealLean[]> {
    const query = this.buildFilterQuery(dto, scoped);
    const sortOrder = dto.sortOrder === 'asc' ? 1 : -1;
    const sortField = dto.sortBy || 'createdAt';

    return this.dealModel
      .find(query)
      .sort({ [sortField]: sortOrder })
      .limit(maxLimit)
      .populate('companyId', 'name')
      .populate('contactId', 'firstName lastName email phone')
      .populate('ownerId', 'email')
      .lean<DealLean[]>()
      .exec();
  }

  async updateById(
    id: Types.ObjectId,
    data: Record<string, unknown>,
    session?: ClientSession,
  ): Promise<DealLean | null> {
    const query = this.dealModel.findOneAndUpdate(
      { _id: id, deletedAt: null },
      { $set: data },
      { new: true, runValidators: true },
    );
    if (session) query.session(session);
    return query.lean<DealLean>().exec();
  }

  async softDelete(
    id: Types.ObjectId,
    deletedBy: Types.ObjectId,
    session?: ClientSession,
  ): Promise<DealLean | null> {
    const query = this.dealModel.findOneAndUpdate(
      { _id: id, deletedAt: null },
      {
        $set: {
          deletedAt: new Date(),
          deletedBy,
        },
      },
      { new: true },
    );
    if (session) query.session(session);
    return query.lean<DealLean>().exec();
  }

  async updateStage(
    id: Types.ObjectId,
    stage: DealStage,
    probability: number,
    actorId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<DealLean | null> {
    const now = new Date();
    const query = this.dealModel.findOneAndUpdate(
      { _id: id, status: DealStatus.OPEN, deletedAt: null },
      {
        $set: {
          stage,
          probability,
          forecastCategory: DEFAULT_STAGE_FORECAST_MAP[stage],
          lastStageChangedAt: now,
          updatedBy: actorId,
        },
      },
      { new: true, runValidators: true },
    );
    if (session) query.session(session);
    return query.lean<DealLean>().exec();
  }

  async appendStageHistory(
    id: Types.ObjectId,
    entry: Partial<DealStageHistory>,
    nextStep?: string,
    session?: ClientSession,
  ): Promise<void> {
    const update: Record<string, unknown> = {
      $push: {
        stageHistory: {
          _id: new Types.ObjectId(),
          previousStage: entry.previousStage ?? null,
          newStage: entry.newStage,
          previousProbability: entry.previousProbability ?? null,
          newProbability: entry.newProbability,
          changedBy: entry.changedBy,
          changedAt: entry.changedAt ?? new Date(),
          reason: entry.reason ?? null,
        },
      },
    };
    if (nextStep !== undefined) {
      update.$set = { nextStep: nextStep.trim() || null };
    }
    const query = this.dealModel.findOneAndUpdate(
      { _id: id, deletedAt: null },
      update,
      { new: true },
    );
    if (session) query.session(session);
    await query.exec();
  }

  async closeDeal(
    id: Types.ObjectId,
    stage: DealStage.CLOSED_WON | DealStage.CLOSED_LOST,
    status: DealStatus.WON | DealStatus.LOST,
    lostReason: string | null,
    lostCompetitor: string | null,
    actorId: Types.ObjectId,
    session?: ClientSession,
    extra?: {
      lossReasonCategory?: string | null;
      closingQuotationId?: Types.ObjectId | null;
      salesCycleDays?: number | null;
      previousStage?: DealStage | null;
      previousProbability?: number | null;
    },
  ): Promise<DealLean | null> {
    const now = new Date();
    const forecastCategory =
      stage === DealStage.CLOSED_WON
        ? ForecastCategory.CLOSED_WON
        : ForecastCategory.CLOSED_LOST;

    const setFields: Record<string, unknown> = {
      stage,
      status,
      probability: stage === DealStage.CLOSED_WON ? 100 : 0,
      forecastCategory,
      actualCloseDate: now,
      lastStageChangedAt: now,
      lostReason: lostReason ?? null,
      lostCompetitor: lostCompetitor ?? null,
      updatedBy: actorId,
    };
    if (lostCompetitor !== null) {
      setFields.competitor = lostCompetitor;
    }
    if (extra?.lossReasonCategory !== undefined) {
      setFields.lossReasonCategory = extra.lossReasonCategory;
    }
    if (extra?.closingQuotationId !== undefined) {
      setFields.closingQuotationId = extra.closingQuotationId;
    }
    if (extra?.salesCycleDays !== undefined && extra.salesCycleDays !== null) {
      setFields.salesCycleDays = extra.salesCycleDays;
    }

    const pushFields: Record<string, unknown> = {
      closureHistory: {
        _id: new Types.ObjectId(),
        closedAt: now,
        closedBy: actorId,
        closedStatus: status,
        closedStage: stage,
        lostReason: lostReason ?? null,
        lostCompetitor: lostCompetitor ?? null,
        closingQuotationId: extra?.closingQuotationId ?? null,
        reopenedAt: null,
        reopenedBy: null,
        reopenReason: null,
      },
      stageHistory: {
        _id: new Types.ObjectId(),
        previousStage: extra?.previousStage ?? null,
        newStage: stage,
        previousProbability: extra?.previousProbability ?? null,
        newProbability: stage === DealStage.CLOSED_WON ? 100 : 0,
        changedBy: actorId,
        changedAt: now,
        reason:
          lostReason ??
          (extra?.closingQuotationId
            ? 'Closed via accepted quotation'
            : 'Deal closed'),
      },
    };

    const query = this.dealModel.findOneAndUpdate(
      {
        _id: id,
        status: DealStatus.OPEN, // Atomic precondition: MUST be currently OPEN
        deletedAt: null,
      },
      {
        $set: setFields,
        $push: pushFields,
      },
      { new: true, runValidators: true, session },
    );
    return query.lean<DealLean>().exec();
  }

  async reopenDeal(
    id: Types.ObjectId,
    targetStage: DealStage,
    probability: number,
    reopenReason: string,
    actorId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<DealLean | null> {
    const now = new Date();
    const query = this.dealModel.findOneAndUpdate(
      {
        _id: id,
        status: { $in: [DealStatus.WON, DealStatus.LOST] }, // Atomic precondition: MUST be closed
        deletedAt: null,
      },
      {
        $set: {
          stage: targetStage,
          status: DealStatus.OPEN,
          probability,
          forecastCategory: DEFAULT_STAGE_FORECAST_MAP[targetStage],
          actualCloseDate: null,
          salesCycleDays: null,
          lostReason: null,
          lostCompetitor: null,
          lossReasonCategory: null,
          lastStageChangedAt: now,
          updatedBy: actorId,
          'closureHistory.$[elem].reopenedAt': now,
          'closureHistory.$[elem].reopenedBy': actorId,
          'closureHistory.$[elem].reopenReason': reopenReason,
        },
        $push: {
          stageHistory: {
            _id: new Types.ObjectId(),
            previousStage: null,
            newStage: targetStage,
            previousProbability: null,
            newProbability: probability,
            changedBy: actorId,
            changedAt: now,
            reason: `Reopened: ${reopenReason}`,
          },
        },
      },
      {
        arrayFilters: [{ 'elem.reopenedAt': null }],
        new: true,
        runValidators: true,
        session,
      },
    );
    return query.lean<DealLean>().exec();
  }

  async updateOwner(
    id: Types.ObjectId,
    newOwnerId: Types.ObjectId,
    actorId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<DealLean | null> {
    const query = this.dealModel.findOneAndUpdate(
      { _id: id, deletedAt: null },
      { $set: { ownerId: newOwnerId, updatedBy: actorId } },
      { new: true },
    );
    if (session) query.session(session);
    return query.lean<DealLean>().exec();
  }

  async bulkUpdateOwner(
    dealIds: Types.ObjectId[],
    newOwnerId: Types.ObjectId,
    actorId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<number> {
    const query = this.dealModel.updateMany(
      { _id: { $in: dealIds }, deletedAt: null },
      { $set: { ownerId: newOwnerId, updatedBy: actorId } },
    );
    if (session) query.session(session);
    const result = await query.exec();
    return result.modifiedCount;
  }

  async getPipelineKanban(
    pipeline = DEFAULT_PIPELINE,
    scoped?: DealScopeOrOwner,
  ): Promise<
    Array<{
      stage: DealStage;
      count: number;
      totalAmount: number;
      deals: DealLean[];
    }>
  > {
    const andConditions: Record<string, unknown>[] = [
      { pipeline, deletedAt: null },
    ];
    const scopeCond = this.buildScopeCondition(scoped);
    if (scopeCond) {
      andConditions.push(scopeCond);
    }

    const match: Record<string, unknown> =
      andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    const deals = await this.dealModel
      .find(match)
      .sort({ createdAt: -1 })
      .populate('companyId', 'name')
      .populate('contactId', 'firstName lastName email phone')
      .populate('ownerId', 'email')
      .lean<DealLean[]>()
      .exec();

    // Group by all stages to return a consistent Kanban structure
    const stages = Object.values(DealStage);
    return stages.map((stage) => {
      const stageDeals = deals.filter((d) => d.stage === stage);
      const totalAmount = stageDeals.reduce(
        (sum, d) => sum + (d.amount || 0),
        0,
      );
      return {
        stage,
        count: stageDeals.length,
        totalAmount,
        deals: stageDeals,
      };
    });
  }

  async getForecast(
    queryDto: ForecastQueryDto,
    scoped?: DealScopeOrOwner,
  ): Promise<{
    currency: string;
    totalPipeline: number;
    weightedPipeline: number;
    count: number;
    byStage: Array<{
      stage: DealStage;
      count: number;
      totalAmount: number;
      weightedAmount: number;
    }>;
    byForecastCategory?: Array<{
      forecastCategory: ForecastCategory;
      count: number;
      totalAmount: number;
      weightedAmount: number;
    }>;
  }> {
    const currency = (queryDto.currency || 'USD').toUpperCase();
    const andConditions: Record<string, unknown>[] = [
      { status: DealStatus.OPEN, currency, deletedAt: null },
    ];

    if (queryDto.pipeline) {
      andConditions.push({ pipeline: queryDto.pipeline });
    }

    const scopeCond = this.buildScopeCondition(scoped);
    if (scopeCond) {
      andConditions.push(scopeCond);
    }

    if (queryDto.ownerId) {
      const reqOwner = new Types.ObjectId(queryDto.ownerId);
      if (scoped && !(scoped instanceof Types.ObjectId)) {
        const isAllowed = scoped.ownerIds.some((id) => id.equals(reqOwner));
        andConditions.push(
          isAllowed ? { ownerId: reqOwner } : { ownerId: { $in: [] } },
        );
      } else if (scoped instanceof Types.ObjectId) {
        andConditions.push(
          scoped.equals(reqOwner)
            ? { ownerId: reqOwner }
            : { ownerId: { $in: [] } },
        );
      } else {
        andConditions.push({ ownerId: reqOwner });
      }
    }

    if (queryDto.startDate || queryDto.endDate) {
      const dateFilter: Record<string, Date> = {};
      if (queryDto.startDate) dateFilter.$gte = new Date(queryDto.startDate);
      if (queryDto.endDate) dateFilter.$lte = new Date(queryDto.endDate);
      andConditions.push({ expectedCloseDate: dateFilter });
    }

    const match: Record<string, unknown> =
      andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    const deals = await this.dealModel.find(match).lean<DealLean[]>().exec();

    const openStages = OPEN_STAGES;
    let totalPipelineMinor = 0;
    let weightedPipelineMinor = 0;

    const byStage = openStages.map((stage) => {
      const stageDeals = deals.filter((d) => d.stage === stage);
      let stageTotalMinor = 0;
      let stageWeightedMinor = 0;

      for (const deal of stageDeals) {
        const amtMinor = toMinorUnits(deal.amount || 0, currency);
        const wMinor = Math.round(amtMinor * ((deal.probability || 0) / 100));
        stageTotalMinor += amtMinor;
        stageWeightedMinor += wMinor;
      }

      totalPipelineMinor += stageTotalMinor;
      weightedPipelineMinor += stageWeightedMinor;

      return {
        stage,
        count: stageDeals.length,
        totalAmount: fromMinorUnits(stageTotalMinor, currency),
        weightedAmount: fromMinorUnits(stageWeightedMinor, currency),
      };
    });

    const openCategories = [
      ForecastCategory.PIPELINE,
      ForecastCategory.BEST_CASE,
      ForecastCategory.COMMIT,
    ];
    const byForecastCategory = openCategories.map((cat) => {
      const catDeals = deals.filter((d) => {
        const resolved =
          d.forecastCategory ||
          DEFAULT_STAGE_FORECAST_MAP[d.stage] ||
          ForecastCategory.PIPELINE;
        return resolved === cat;
      });
      let catTotalMinor = 0;
      let catWeightedMinor = 0;
      for (const d of catDeals) {
        const amtMinor = toMinorUnits(d.amount || 0, currency);
        const wMinor = Math.round(amtMinor * ((d.probability || 0) / 100));
        catTotalMinor += amtMinor;
        catWeightedMinor += wMinor;
      }
      return {
        forecastCategory: cat,
        count: catDeals.length,
        totalAmount: fromMinorUnits(catTotalMinor, currency),
        weightedAmount: fromMinorUnits(catWeightedMinor, currency),
      };
    });

    return {
      currency,
      totalPipeline: fromMinorUnits(totalPipelineMinor, currency),
      weightedPipeline: fromMinorUnits(weightedPipelineMinor, currency),
      count: deals.length,
      byStage,
      byForecastCategory,
    };
  }

  async addNote(
    dealId: Types.ObjectId,
    note: Partial<DealNote>,
    session?: ClientSession,
  ): Promise<DealLean | null> {
    const query = this.dealModel.findOneAndUpdate(
      { _id: dealId, deletedAt: null },
      { $push: { notes: note } },
      { new: true, session },
    );
    return query.lean<DealLean>().exec();
  }

  async deleteNote(
    dealId: Types.ObjectId,
    noteId: Types.ObjectId,
    actorId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<DealLean | null> {
    const query = this.dealModel.findOneAndUpdate(
      {
        _id: dealId,
        deletedAt: null,
        'notes._id': noteId,
        'notes.deletedAt': null,
      },
      {
        $set: {
          'notes.$.deletedAt': new Date(),
          'notes.$.deletedBy': actorId,
        },
      },
      { new: true, session },
    );
    return query.lean<DealLean>().exec();
  }

  async updateApproval(
    dealId: Types.ObjectId,
    data: {
      approvalStatus: DealApprovalStatus;
      approvedBy: Types.ObjectId;
      approvedAt: Date;
      approvalNote?: string | null;
      forecastCategory?: ForecastCategory;
    },
    session?: ClientSession,
  ): Promise<DealLean | null> {
    const setFields: Record<string, unknown> = {
      approvalStatus: data.approvalStatus,
      approvedBy: data.approvedBy,
      approvedAt: data.approvedAt,
      approvalNote: data.approvalNote ?? null,
      updatedBy: data.approvedBy,
    };
    if (data.forecastCategory) {
      setFields.forecastCategory = data.forecastCategory;
    }

    const query = this.dealModel.findOneAndUpdate(
      { _id: dealId, deletedAt: null },
      { $set: setFields },
      { new: true, runValidators: true },
    );
    if (session) query.session(session);
    return query.lean<DealLean>().exec();
  }

  async addDocument(
    dealId: Types.ObjectId,
    doc: Partial<DealDocument>,
    session?: ClientSession,
  ): Promise<DealLean | null> {
    const query = this.dealModel.findOneAndUpdate(
      { _id: dealId, deletedAt: null },
      {
        $push: {
          documents: {
            _id: new Types.ObjectId(),
            fileName: doc.fileName,
            fileKey: doc.fileKey,
            fileType: doc.fileType ?? null,
            fileSize: doc.fileSize ?? 0,
            uploadedBy: doc.uploadedBy,
            uploadedAt: new Date(),
            deletedAt: null,
            deletedBy: null,
          },
        },
      },
      { new: true, runValidators: true },
    );
    if (session) query.session(session);
    return query.lean<DealLean>().exec();
  }

  async findDocumentById(
    dealId: Types.ObjectId,
    documentId: Types.ObjectId,
  ): Promise<DealDocument | null> {
    const deal = await this.dealModel
      .findOne(
        {
          _id: dealId,
          deletedAt: null,
          'documents._id': documentId,
          'documents.deletedAt': null,
        },
        { 'documents.$': 1 },
      )
      .lean<DealLean>()
      .exec();

    if (!deal || !deal.documents || deal.documents.length === 0) {
      return null;
    }
    return deal.documents[0];
  }

  async softDeleteDocument(
    dealId: Types.ObjectId,
    documentId: Types.ObjectId,
    deletedBy: Types.ObjectId,
    session?: ClientSession,
  ): Promise<DealDocument | null> {
    const doc = await this.findDocumentById(dealId, documentId);
    if (!doc) return null;

    const query = this.dealModel.findOneAndUpdate(
      {
        _id: dealId,
        deletedAt: null,
        'documents._id': documentId,
        'documents.deletedAt': null,
      },
      {
        $set: {
          'documents.$.deletedAt': new Date(),
          'documents.$.deletedBy': deletedBy,
        },
      },
      { new: true, runValidators: true },
    );
    if (session) query.session(session);
    await query.exec();
    return doc;
  }

  async touchLastActivity(
    dealId: Types.ObjectId,
    activityDate: Date,
  ): Promise<void> {
    await this.dealModel
      .updateOne(
        { _id: dealId, deletedAt: null },
        { $set: { lastActivityAt: activityDate } },
      )
      .exec();
  }
}
