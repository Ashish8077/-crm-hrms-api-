import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { SalesOrder, SalesOrderDocument } from '../schemas/sales-order.schema';
import { DataScope } from '../../dashboard/types/data-scope.types';
import { buildOwnerScopeFilter } from '../../dashboard/services/hierarchy-scope.helper';
import {
  calculateSkip,
  buildPaginationMeta,
} from '../../../common/pagination/pagination.util';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { escapeRegExp } from '../../../common/utils/regex.util';

export type SalesOrderLean = SalesOrder & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
};

export interface ListSalesOrdersFilter {
  page?: number;
  limit?: number;
  status?: string;
  companyId?: string;
  dealId?: string;
  ownerId?: string;
  search?: string;
  startDate?: string;
  endDate?: string;
}

@Injectable()
export class SalesOrderRepository {
  constructor(
    @InjectModel(SalesOrder.name)
    private readonly orderModel: Model<SalesOrderDocument>,
  ) {}

  async create(
    data: Partial<SalesOrder>,
    session?: ClientSession,
  ): Promise<SalesOrderLean> {
    const docs = await this.orderModel.create([data], { session });
    return docs[0].toObject();
  }

  async createSalesOrder(
    data: Partial<SalesOrder>,
    session?: ClientSession,
  ): Promise<SalesOrderLean> {
    return this.create(data, session);
  }

  async findScopedById(
    id: Types.ObjectId,
    scope: DataScope,
    session?: ClientSession,
  ): Promise<SalesOrderLean | null> {
    const query = this.orderModel
      .findOne({
        _id: id,
        deletedAt: null,
        ...buildOwnerScopeFilter(scope),
      })
      .populate('companyId', 'name')
      .populate('contactId', 'firstName lastName email phone')
      .populate('dealId', 'title stage status amount')
      .populate('quotationId', 'quoteNumber status')
      .populate('ownerId', 'email firstName lastName');
    if (session) query.session(session);
    return query.lean<SalesOrderLean>().exec();
  }

  async findByQuotationId(
    quotationId: Types.ObjectId,
    scope: DataScope,
    session?: ClientSession,
  ): Promise<SalesOrderLean | null> {
    const query = this.orderModel.findOne({
      quotationId,
      deletedAt: null,
      ...buildOwnerScopeFilter(scope),
    });
    if (session) query.session(session);
    return query.lean<SalesOrderLean>().exec();
  }

  private buildListFilter(
    scope: DataScope,
    query: ListSalesOrdersFilter,
  ): Record<string, unknown> {
    const andClauses: Record<string, unknown>[] = [
      { deletedAt: null },
      buildOwnerScopeFilter(scope),
    ];

    if (query.status) {
      andClauses.push({ status: query.status });
    }
    if (query.companyId && Types.ObjectId.isValid(query.companyId)) {
      andClauses.push({ companyId: new Types.ObjectId(query.companyId) });
    }
    if (query.dealId && Types.ObjectId.isValid(query.dealId)) {
      andClauses.push({ dealId: new Types.ObjectId(query.dealId) });
    }
    if (query.ownerId && Types.ObjectId.isValid(query.ownerId)) {
      andClauses.push({ ownerId: new Types.ObjectId(query.ownerId) });
    }
    if (query.startDate || query.endDate) {
      const range: { $gte?: Date; $lte?: Date } = {};
      if (query.startDate) range.$gte = new Date(query.startDate);
      if (query.endDate) range.$lte = new Date(query.endDate);
      andClauses.push({ createdAt: range });
    }
    if (query.search?.trim()) {
      const escaped = escapeRegExp(query.search.trim());
      andClauses.push({
        $or: [
          { orderNumber: { $regex: escaped, $options: 'i' } },
          { notes: { $regex: escaped, $options: 'i' } },
          { orderNotes: { $regex: escaped, $options: 'i' } },
        ],
      });
    }

    return andClauses.length === 1 ? andClauses[0] : { $and: andClauses };
  }

  async findList(
    scope: DataScope,
    query: ListSalesOrdersFilter,
  ): Promise<PaginatedResult<SalesOrderLean>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = calculateSkip(page, limit);
    const filter = this.buildListFilter(scope, query);

    const [data, totalItems] = await Promise.all([
      this.orderModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('companyId', 'name')
        .populate('contactId', 'firstName lastName email')
        .populate('dealId', 'title stage status')
        .populate('quotationId', 'quoteNumber')
        .populate('ownerId', 'email firstName lastName')
        .lean<SalesOrderLean[]>()
        .exec(),
      this.orderModel.countDocuments(filter),
    ]);

    return {
      data,
      meta: buildPaginationMeta(totalItems, page, limit),
    };
  }

  async findForExport(
    scope: DataScope,
    query: ListSalesOrdersFilter,
    limit = 2000,
  ): Promise<SalesOrderLean[]> {
    const filter = this.buildListFilter(scope, query);
    return this.orderModel
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .populate('companyId', 'name')
      .populate('contactId', 'firstName lastName email')
      .populate('dealId', 'title')
      .populate('quotationId', 'quoteNumber')
      .populate('ownerId', 'email firstName lastName')
      .lean<SalesOrderLean[]>()
      .exec();
  }

  async updateStatus(
    id: Types.ObjectId,
    scope: DataScope,
    updateData: Record<string, unknown>,
    session?: ClientSession,
  ): Promise<SalesOrderLean | null> {
    const query = this.orderModel.findOneAndUpdate(
      { _id: id, deletedAt: null, ...buildOwnerScopeFilter(scope) },
      { $set: updateData },
      { returnDocument: 'after', runValidators: true },
    );
    if (session) query.session(session);
    return query.lean<SalesOrderLean>().exec();
  }
}
