import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import {
  Employee,
  EmployeeDocument,
} from '../../employees/schemas/employee.schema';
import { ExpenseStatus } from '../constants/expense.constant';
import {
  Expense,
  ExpenseDocument,
  ExpenseLean,
} from '../schemas/expense.schema';

export interface CreateExpensePersistenceInput {
  employeeId: Types.ObjectId;
  reportingManagerId: Types.ObjectId | null;
  title: string;
  category: Expense['category'];
  description: string | null;
  amount: Types.Decimal128;
  currency: string;
  expenseDate: Date;
  receipt: Expense['receipt'];
  status: ExpenseStatus;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
}

@Injectable()
export class ExpenseRepository {
  constructor(
    @InjectModel(Expense.name)
    private readonly expenseModel: Model<ExpenseDocument>,
    @InjectModel(Employee.name)
    private readonly employeeModel: Model<EmployeeDocument>,
  ) {}

  async create(
    input: CreateExpensePersistenceInput,
    session?: ClientSession,
  ): Promise<ExpenseLean> {
    const doc = new this.expenseModel({
      ...input,
      deletedAt: null,
      deletedBy: null,
    });
    const saved = await doc.save({ session });
    return saved.toObject() as ExpenseLean;
  }

  async findById(
    id: Types.ObjectId,
    session?: ClientSession,
  ): Promise<ExpenseLean | null> {
    const query = this.expenseModel.findOne({ _id: id, deletedAt: null });
    if (session) query.session(session);
    return query.lean<ExpenseLean>().exec();
  }

  async findByIdAndEmployee(
    id: Types.ObjectId,
    employeeId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<ExpenseLean | null> {
    const query = this.expenseModel.findOne({
      _id: id,
      employeeId,
      deletedAt: null,
    });
    if (session) query.session(session);
    return query.lean<ExpenseLean>().exec();
  }

  async findPaginated(
    filter: Record<string, unknown>,
    page: number,
    limit: number,
  ): Promise<PaginatedResult<ExpenseLean>> {
    const safePage = Math.max(1, page);
    const safeLimit = Math.max(1, limit);
    const skip = (safePage - 1) * safeLimit;
    const cleanFilter = { ...filter, deletedAt: null };

    const [data, total] = await Promise.all([
      this.expenseModel
        .find(cleanFilter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(safeLimit)
        .lean<ExpenseLean[]>()
        .exec(),
      this.expenseModel.countDocuments(cleanFilter).exec(),
    ]);

    return {
      data,
      meta: buildPaginationMeta(total, safePage, safeLimit),
    };
  }

  async findDirectReportEmployeeIds(
    managerEmployeeId: Types.ObjectId,
  ): Promise<Types.ObjectId[]> {
    const rows = await this.employeeModel
      .find({ reportingManagerId: managerEmployeeId, deletedAt: null })
      .select('_id')
      .lean<Array<{ _id: Types.ObjectId }>>()
      .exec();
    return rows.map((row) => row._id);
  }

  async updatePendingClaimAtomically(
    id: Types.ObjectId,
    employeeId: Types.ObjectId,
    expectedVersion: number | undefined,
    updateFields: Partial<Expense>,
    session?: ClientSession,
  ): Promise<ExpenseLean | null> {
    const filter: Record<string, unknown> = {
      _id: id,
      employeeId,
      status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
      deletedAt: null,
    };
    if (typeof expectedVersion === 'number') {
      filter.__v = expectedVersion;
    }

    return this.expenseModel
      .findOneAndUpdate(
        filter,
        {
          $set: updateFields,
          $inc: { __v: 1 },
        },
        { returnDocument: 'after', runValidators: true, session },
      )
      .lean<ExpenseLean>()
      .exec();
  }

  async softDeletePendingAtomically(
    id: Types.ObjectId,
    employeeId: Types.ObjectId,
    actorId: Types.ObjectId,
    expectedVersion?: number,
    session?: ClientSession,
  ): Promise<ExpenseLean | null> {
    const filter: Record<string, unknown> = {
      _id: id,
      employeeId,
      status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
      deletedAt: null,
    };
    if (typeof expectedVersion === 'number') {
      filter.__v = expectedVersion;
    }

    return this.expenseModel
      .findOneAndUpdate(
        filter,
        {
          $set: {
            deletedAt: new Date(),
            deletedBy: actorId,
            updatedBy: actorId,
          },
          $inc: { __v: 1 },
        },
        { returnDocument: 'after', session },
      )
      .lean<ExpenseLean>()
      .exec();
  }

  async transitionStatusAtomically(
    params: {
      id: Types.ObjectId;
      fromStatus: ExpenseStatus;
      toStatus: ExpenseStatus;
      expectedVersion?: number;
      setFields: Record<string, unknown>;
    },
    session?: ClientSession,
  ): Promise<ExpenseLean | null> {
    const filter: Record<string, unknown> = {
      _id: params.id,
      status: params.fromStatus,
      deletedAt: null,
    };
    if (typeof params.expectedVersion === 'number') {
      filter.__v = params.expectedVersion;
    }

    return this.expenseModel
      .findOneAndUpdate(
        filter,
        {
          $set: {
            status: params.toStatus,
            ...params.setFields,
          },
          $inc: { __v: 1 },
        },
        { returnDocument: 'after', runValidators: true, session },
      )
      .lean<ExpenseLean>()
      .exec();
  }
}
