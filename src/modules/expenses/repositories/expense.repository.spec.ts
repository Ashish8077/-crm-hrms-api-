/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument */
import { Model, Types } from 'mongoose';
import { ExpenseRepository } from './expense.repository';
import { Expense } from '../schemas/expense.schema';
import { ExpenseStatus } from '../constants/expense.constant';
import { ActiveEmploymentStatuses } from '../../employees/constants/employee.constant';

describe('ExpenseRepository - getOrgExpenseSummary (HR Dashboard)', () => {
  let repository: ExpenseRepository;
  let mockExpenseModel: jest.Mocked<Model<Expense>>;
  let mockEmployeeModel: jest.Mocked<any>;

  beforeEach(() => {
    mockExpenseModel = {
      aggregate: jest.fn(),
    } as unknown as jest.Mocked<Model<Expense>>;
    mockEmployeeModel = {} as any;

    repository = new ExpenseRepository(
      mockExpenseModel as any,
      mockEmployeeModel,
    );
  });

  it('aggregates INR-only expenses by status and currency preserving Decimal128 precision and legacy fields', async () => {
    const mockAggRows = [
      {
        _id: {
          status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
          currency: 'INR',
        },
        count: 4,
        totalAmount: Types.Decimal128.fromString('15000.75'),
      },
      {
        _id: { status: ExpenseStatus.PENDING_HR_APPROVAL, currency: 'INR' },
        count: 2,
        totalAmount: Types.Decimal128.fromString('5000.25'),
      },
      {
        _id: { status: ExpenseStatus.APPROVED, currency: 'INR' },
        count: 10,
        totalAmount: Types.Decimal128.fromString('40000.00'),
      },
      {
        _id: { status: ExpenseStatus.PAID, currency: 'INR' },
        count: 25,
        totalAmount: Types.Decimal128.fromString('95000.00'),
      },
    ];

    (mockExpenseModel.aggregate as jest.Mock).mockResolvedValue(mockAggRows);

    const result = await repository.getOrgExpenseSummary();

    expect(mockExpenseModel.aggregate).toHaveBeenCalledWith([
      { $match: { deletedAt: null } },
      {
        $group: {
          _id: { status: '$status', currency: '$currency' },
          count: { $sum: 1 },
          totalAmount: { $sum: '$amount' },
        },
      },
    ]);

    expect(result).toEqual({
      pendingManagerApprovals: 4,
      pendingHrApprovals: 2,
      approved: 10,
      paid: 25,
      totalPendingReimbursementAmount: '20001.00',
      currency: 'INR',
      pendingReimbursementsByCurrency: [
        { currency: 'INR', amount: '20001.00' },
      ],
    });
  });

  it('aggregates USD-only expenses without inflating INR legacy total', async () => {
    const mockAggRows = [
      {
        _id: {
          status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
          currency: 'USD',
        },
        count: 3,
        totalAmount: Types.Decimal128.fromString('1250.50'),
      },
      {
        _id: { status: ExpenseStatus.PENDING_HR_APPROVAL, currency: 'USD' },
        count: 1,
        totalAmount: Types.Decimal128.fromString('249.50'),
      },
    ];

    (mockExpenseModel.aggregate as jest.Mock).mockResolvedValue(mockAggRows);

    const result = await repository.getOrgExpenseSummary();

    expect(result).toEqual({
      pendingManagerApprovals: 3,
      pendingHrApprovals: 1,
      approved: 0,
      paid: 0,
      totalPendingReimbursementAmount: '0.00',
      currency: 'INR',
      pendingReimbursementsByCurrency: [{ currency: 'USD', amount: '1500.00' }],
    });
  });

  it('never mixes currencies across INR, USD, EUR, and GBP while preserving exact Decimal128 arithmetic', async () => {
    const mockAggRows = [
      {
        _id: {
          status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
          currency: 'USD',
        },
        count: 2,
        totalAmount: Types.Decimal128.fromString('300.15'),
      },
      {
        _id: { status: ExpenseStatus.PENDING_HR_APPROVAL, currency: 'USD' },
        count: 1,
        totalAmount: Types.Decimal128.fromString('199.85'),
      },
      {
        _id: {
          status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
          currency: 'INR',
        },
        count: 5,
        totalAmount: Types.Decimal128.fromString('10000000000000.11'),
      },
      {
        _id: { status: ExpenseStatus.PENDING_HR_APPROVAL, currency: 'INR' },
        count: 3,
        totalAmount: Types.Decimal128.fromString('2500.22'),
      },
      {
        _id: {
          status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
          currency: 'EUR',
        },
        count: 2,
        totalAmount: Types.Decimal128.fromString('750.40'),
      },
      {
        _id: { status: ExpenseStatus.PENDING_HR_APPROVAL, currency: 'GBP' },
        count: 1,
        totalAmount: Types.Decimal128.fromString('420.60'),
      },
      {
        _id: { status: ExpenseStatus.APPROVED, currency: 'USD' },
        count: 4,
        totalAmount: Types.Decimal128.fromString('800.00'),
      },
      {
        _id: { status: ExpenseStatus.PAID, currency: 'EUR' },
        count: 6,
        totalAmount: Types.Decimal128.fromString('1200.00'),
      },
    ];

    (mockExpenseModel.aggregate as jest.Mock).mockResolvedValue(mockAggRows);

    const result = await repository.getOrgExpenseSummary();

    expect(result.pendingManagerApprovals).toBe(9);
    expect(result.pendingHrApprovals).toBe(5);
    expect(result.approved).toBe(4);
    expect(result.paid).toBe(6);
    // Legacy fields reflect INR-only pending sum without float precision loss
    expect(typeof result.totalPendingReimbursementAmount).toBe('string');
    expect(typeof result.currency).toBe('string');
    expect(result.totalPendingReimbursementAmount).toBe('10000000002500.33');
    expect(result.currency).toBe('INR');
    // Multi-currency breakdown has INR first, then EUR, GBP, USD alphabetically
    expect(result.pendingReimbursementsByCurrency).toEqual([
      { currency: 'INR', amount: '10000000002500.33' },
      { currency: 'EUR', amount: '750.40' },
      { currency: 'GBP', amount: '420.60' },
      { currency: 'USD', amount: '500.00' },
    ]);
  });

  it('returns zeroed metrics and empty currency breakdown when no expenses exist', async () => {
    (mockExpenseModel.aggregate as jest.Mock).mockResolvedValue([]);

    const result = await repository.getOrgExpenseSummary();

    expect(result).toEqual({
      pendingManagerApprovals: 0,
      pendingHrApprovals: 0,
      approved: 0,
      paid: 0,
      totalPendingReimbursementAmount: '0.00',
      currency: 'INR',
      pendingReimbursementsByCurrency: [],
    });
  });

  it('getEmployeeSummary converts BSON Decimal128 totals cleanly without NaN', async () => {
    (mockExpenseModel.aggregate as jest.Mock).mockResolvedValue([
      {
        _id: ExpenseStatus.PENDING_MANAGER_APPROVAL,
        count: 2,
        totalAmount: Types.Decimal128.fromString('1500.75'),
      },
      {
        _id: ExpenseStatus.PENDING_HR_APPROVAL,
        count: 1,
        totalAmount: Types.Decimal128.fromString('499.25'),
      },
      {
        _id: ExpenseStatus.APPROVED,
        count: 3,
        totalAmount: Types.Decimal128.fromString('3200.00'),
      },
      {
        _id: ExpenseStatus.PAID,
        count: 4,
        totalAmount: Types.Decimal128.fromString('8400.00'),
      },
    ]);

    const result = await repository.getEmployeeSummary(new Types.ObjectId());

    expect(result).toEqual({
      pendingCount: 3,
      approvedCount: 3,
      reimbursedCount: 4,
      totalCount: 10,
      totalPendingAmount: 2000,
    });
  });

  it('findDirectReportEmployeeIds filters active non-deleted direct reports excluding self, and countPendingByEmployees queries indexed status count', async () => {
    const mgrId = new Types.ObjectId();
    const emp1 = new Types.ObjectId();
    const execFind = jest.fn().mockResolvedValue([{ _id: emp1 }]);
    const leanFind = jest.fn().mockReturnValue({ exec: execFind });
    const selectFind = jest.fn().mockReturnValue({ lean: leanFind });
    const findEmpMock = jest.fn().mockReturnValue({ select: selectFind });
    (mockEmployeeModel as unknown as { find: jest.Mock }).find = findEmpMock;

    const ids = await repository.findDirectReportEmployeeIds(mgrId);
    expect(ids).toEqual([emp1]);
    expect(findEmpMock).toHaveBeenCalledWith({
      reportingManagerId: mgrId,
      _id: { $ne: mgrId },
      employmentStatus: { $in: ActiveEmploymentStatuses },
      deletedAt: null,
    });

    const execCount = jest.fn().mockResolvedValue(3);
    (
      mockExpenseModel as unknown as { countDocuments: jest.Mock }
    ).countDocuments = jest.fn().mockReturnValue({ exec: execCount });
    const pendingCount = await repository.countPendingByEmployees([emp1]);
    expect(pendingCount).toBe(3);
    expect(await repository.countPendingByEmployees([])).toBe(0);
  });

  it('findEmployeeDisplayInfoByIds batches unique employee projections for HR directory enrichment', async () => {
    const emp1 = new Types.ObjectId();
    const branch1 = new Types.ObjectId();
    const execFind = jest.fn().mockResolvedValue([
      {
        _id: emp1,
        employeeCode: 'WEB/2026/01',
        firstName: 'Asha',
        lastName: 'Rao',
        branchId: branch1,
      },
    ]);
    const leanFind = jest.fn().mockReturnValue({ exec: execFind });
    const selectFind = jest.fn().mockReturnValue({ lean: leanFind });
    const findEmpMock = jest.fn().mockReturnValue({ select: selectFind });
    (mockEmployeeModel as unknown as { find: jest.Mock }).find = findEmpMock;

    const map = await repository.findEmployeeDisplayInfoByIds([emp1, emp1]);

    expect(findEmpMock).toHaveBeenCalledWith({ _id: { $in: [emp1] } });
    expect(selectFind).toHaveBeenCalledWith(
      '_id employeeCode firstName lastName branchId',
    );
    expect(map.get(emp1.toHexString())).toEqual({
      employeeCode: 'WEB/2026/01',
      employeeName: 'Asha Rao',
      branchId: branch1.toHexString(),
    });
  });

  it('findPaginated applies allowlisted server-side sort specs with deterministic _id tie-breakers', async () => {
    const execFind = jest.fn().mockResolvedValue([]);
    const leanFind = jest.fn().mockReturnValue({ exec: execFind });
    const limitFind = jest.fn().mockReturnValue({ lean: leanFind });
    const skipFind = jest.fn().mockReturnValue({ limit: limitFind });
    const sortFind = jest.fn().mockReturnValue({ skip: skipFind });
    (mockExpenseModel as unknown as { find: jest.Mock }).find = jest
      .fn()
      .mockReturnValue({ sort: sortFind });
    (
      mockExpenseModel as unknown as { countDocuments: jest.Mock }
    ).countDocuments = jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) });

    await repository.findPaginated({}, 2, 20, {
      sortBy: 'amount',
      sortOrder: 'asc',
    });
    expect(sortFind).toHaveBeenCalledWith({
      amount: 1,
      createdAt: -1,
      _id: -1,
    });
    expect(skipFind).toHaveBeenCalledWith(20);
    expect(limitFind).toHaveBeenCalledWith(20);

    await repository.findPaginated({}, 1, 10, {
      sortBy: 'expenseDate',
      sortOrder: 'desc',
    });
    expect(sortFind).toHaveBeenCalledWith({
      expenseDate: -1,
      createdAt: -1,
      _id: -1,
    });
  });

  it('findEmployeeIdsBySearch matches first/last name, employeeCode, and multi-token names while respecting candidate scoping', async () => {
    const emp1 = new Types.ObjectId();
    const scopedCandidate = new Types.ObjectId();
    const execFind = jest.fn().mockResolvedValue([{ _id: emp1 }]);
    const leanFind = jest.fn().mockReturnValue({ exec: execFind });
    const limitFind = jest.fn().mockReturnValue({ lean: leanFind });
    const selectFind = jest.fn().mockReturnValue({ limit: limitFind });
    const findEmpMock = jest.fn().mockReturnValue({ select: selectFind });
    (mockEmployeeModel as unknown as { find: jest.Mock }).find = findEmpMock;

    expect(await repository.findEmployeeIdsBySearch('   ')).toEqual([]);
    expect(await repository.findEmployeeIdsBySearch('Asha', [])).toEqual([]);

    const ids = await repository.findEmployeeIdsBySearch('Asha Rao', [
      scopedCandidate,
    ]);
    expect(ids).toEqual([emp1]);
    expect(findEmpMock).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: { $in: [scopedCandidate] },
        $or: expect.arrayContaining([
          expect.objectContaining({ firstName: expect.any(Object) }),
          expect.objectContaining({ employeeCode: expect.any(Object) }),
          expect.objectContaining({ $and: expect.any(Array) }),
        ]),
      }),
    );
    expect(selectFind).toHaveBeenCalledWith('_id');
    expect(limitFind).toHaveBeenCalledWith(1000);
  });
});
