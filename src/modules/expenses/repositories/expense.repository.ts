import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { Decimal, toDecimal } from '../../../common/utils/financial-math.util';
import { ActiveEmploymentStatuses } from '../../employees/constants/employee.constant';
import {
  Employee,
  EmployeeDocument,
} from '../../employees/schemas/employee.schema';
import { decimal128ToString } from '../../payroll-calculations/constants/payroll-calculation.constant';
import {
  EXPENSE_CONSTANTS,
  ExpenseStatus,
} from '../constants/expense.constant';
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
      .find({
        reportingManagerId: managerEmployeeId,
        _id: { $ne: managerEmployeeId },
        employmentStatus: { $in: ActiveEmploymentStatuses },
        deletedAt: null,
      })
      .select('_id')
      .lean<Array<{ _id: Types.ObjectId }>>()
      .exec();
    return rows.map((row) => row._id);
  }

  async countPendingByEmployees(
    employeeIds: Types.ObjectId[],
  ): Promise<number> {
    if (employeeIds.length === 0) return 0;
    return this.expenseModel
      .countDocuments({
        employeeId: { $in: employeeIds },
        status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
        deletedAt: null,
      })
      .exec();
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

  async getEmployeeSummary(employeeId: Types.ObjectId): Promise<{
    pendingCount: number;
    approvedCount: number;
    reimbursedCount: number;
    totalCount: number;
    totalPendingAmount: number;
  }> {
    const rows = await this.expenseModel.aggregate<{
      _id: ExpenseStatus;
      count: number;
      totalAmount: Types.Decimal128 | number | string | null;
    }>([
      { $match: { employeeId, deletedAt: null } },
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
          totalAmount: { $sum: '$amount' },
        },
      },
    ]);

    let pendingCount = 0;
    let approvedCount = 0;
    let reimbursedCount = 0;
    let totalCount = 0;
    let totalPendingAmountDec = toDecimal(0);

    for (const row of rows) {
      totalCount += row.count;
      if (
        row._id === ExpenseStatus.PENDING_MANAGER_APPROVAL ||
        row._id === ExpenseStatus.PENDING_HR_APPROVAL
      ) {
        pendingCount += row.count;
        const rowAmountDec = toDecimal(
          decimal128ToString(row.totalAmount ?? '0'),
        );
        totalPendingAmountDec = totalPendingAmountDec.plus(rowAmountDec);
      } else if (row._id === ExpenseStatus.APPROVED) {
        approvedCount += row.count;
      } else if (row._id === ExpenseStatus.PAID) {
        reimbursedCount += row.count;
      }
    }

    return {
      pendingCount,
      approvedCount,
      reimbursedCount,
      totalCount,
      totalPendingAmount: totalPendingAmountDec
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber(),
    };
  }

  /**
   * Aggregates organization-wide expense metrics for the HR Dashboard.
   * Groups by status and currency in MongoDB and sums Decimal128 reimbursement amounts per currency
   * using Decimal arithmetic (never mixing currencies or falling back to JS floating-point math).
   */
  async getOrgExpenseSummary(): Promise<{
    pendingManagerApprovals: number;
    pendingHrApprovals: number;
    approved: number;
    paid: number;
    totalPendingReimbursementAmount: string;
    currency: string;
    pendingReimbursementsByCurrency: Array<{
      currency: string;
      amount: string;
    }>;
  }> {
    const rows = await this.expenseModel.aggregate<{
      _id: { status: ExpenseStatus; currency?: string | null };
      count: number;
      totalAmount: Types.Decimal128;
    }>([
      { $match: { deletedAt: null } },
      {
        $group: {
          _id: { status: '$status', currency: '$currency' },
          count: { $sum: 1 },
          totalAmount: { $sum: '$amount' },
        },
      },
    ]);

    let pendingManagerApprovals = 0;
    let pendingHrApprovals = 0;
    let approved = 0;
    let paid = 0;
    const pendingByCurrency = new Map<string, Decimal>();

    for (const row of rows) {
      const status = row._id?.status;
      const currency = (row._id?.currency || EXPENSE_CONSTANTS.DEFAULT_CURRENCY)
        .toUpperCase()
        .trim();

      if (status === ExpenseStatus.PENDING_MANAGER_APPROVAL) {
        pendingManagerApprovals += row.count;
        const rowAmountDec = toDecimal(
          decimal128ToString(row.totalAmount ?? '0'),
        );
        const existingDec = pendingByCurrency.get(currency) ?? toDecimal(0);
        pendingByCurrency.set(currency, existingDec.plus(rowAmountDec));
      } else if (status === ExpenseStatus.PENDING_HR_APPROVAL) {
        pendingHrApprovals += row.count;
        const rowAmountDec = toDecimal(
          decimal128ToString(row.totalAmount ?? '0'),
        );
        const existingDec = pendingByCurrency.get(currency) ?? toDecimal(0);
        pendingByCurrency.set(currency, existingDec.plus(rowAmountDec));
      } else if (status === ExpenseStatus.APPROVED) {
        approved += row.count;
      } else if (status === ExpenseStatus.PAID) {
        paid += row.count;
      }
    }

    const defaultCurrency = EXPENSE_CONSTANTS.DEFAULT_CURRENCY;
    const pendingReimbursementsByCurrency = Array.from(
      pendingByCurrency.entries(),
    )
      .sort(([a], [b]) => {
        if (a === defaultCurrency) return -1;
        if (b === defaultCurrency) return 1;
        return a.localeCompare(b);
      })
      .map(([currency, amountDec]) => ({
        currency,
        amount: amountDec
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
          .toFixed(2),
      }));

    const defaultCurrencyPendingDec =
      pendingByCurrency.get(defaultCurrency) ?? toDecimal(0);

    return {
      pendingManagerApprovals,
      pendingHrApprovals,
      approved,
      paid,
      totalPendingReimbursementAmount: defaultCurrencyPendingDec
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toFixed(2),
      currency: defaultCurrency,
      pendingReimbursementsByCurrency,
    };
  }
}
