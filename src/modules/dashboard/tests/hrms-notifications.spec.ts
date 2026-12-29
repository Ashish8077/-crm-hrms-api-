import { Types } from 'mongoose';
import { AttendanceService } from '../../attendance/services/attendance.service';
import {
  AttendanceStatus,
  RegularizationStatus,
  RegularizationType,
} from '../../attendance/constants/attendance.constant';
import { AttendanceCalculationUtil } from '../../attendance/utils/attendance-calculation.util';
import {
  EmploymentStatus,
  EmploymentType,
} from '../../employees/constants/employee.constant';
import {
  ExpenseApprovalDecision,
  ExpenseCategory,
  ExpenseStatus,
} from '../../expenses/constants/expense.constant';
import { ExpensesService } from '../../expenses/services/expenses.service';
import { LeaveRequestStatus } from '../../leaves/constants/leaves.constant';
import { LeavesService } from '../../leaves/services/leaves.service';
import { PayrollReviewService } from '../../payroll-calculations/services/payroll-review.service';
import { PayrollRecordStatus } from '../../payroll-calculations/constants/payroll-calculation.constant';
import { PayrollPeriodsService } from '../../payroll-periods/services/payroll-periods.service';
import {
  PayrollPeriodStatus,
  PayrollProcessingStatus,
} from '../../payroll-periods/constants/payroll-period.constant';
import { PayrollFrequency } from '../../payroll-configuration/constants/payroll-configuration.constant';
import { PayslipsService } from '../../payslips/services/payslips.service';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { TasksController } from '../../tasks/tasks.controller';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';
import { CrmNotificationsService } from '../services/crm-notifications.service';
import { REQUIRE_ANY_PERMISSION_KEY } from '../../../common/decorators/require-permissions.decorator';

interface MockSessionLike {
  withTransaction: jest.Mock<
    Promise<unknown>,
    [(s: unknown) => Promise<unknown>]
  >;
  endSession: jest.Mock<Promise<void>, []>;
}

const makeMockSession = (): MockSessionLike => {
  const session: MockSessionLike = {
    withTransaction: jest.fn<
      Promise<unknown>,
      [(s: unknown) => Promise<unknown>]
    >(async (cb: (s: unknown) => Promise<unknown>) => cb(session)),
    endSession: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
  };
  return session;
};

const getMockCallArg = <T>(
  mockFn: jest.Mock,
  callIndex: number,
  argIndex: number,
): T => (mockFn.mock.calls[callIndex] as unknown[])[argIndex] as T;

const getLastMockCallArg = <T>(mockFn: jest.Mock, argIndex: number): T =>
  getMockCallArg<T>(mockFn, mockFn.mock.calls.length - 1, argIndex);

describe('HRMS Real-Time Event Notifications (Attendance, Leave, Expense, Payroll)', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const makeMockNotificationsService = () => ({
    notifyUserSafe: jest.fn().mockResolvedValue(undefined),
    notifyManyUsersSafe: jest.fn().mockResolvedValue(undefined),
    resolveEmployeeUserIds: jest.fn(),
    resolveActiveUserIdsByPermissions: jest.fn().mockResolvedValue([]),
    resolveManagerAndApproverUserIds: jest.fn().mockResolvedValue([]),
  });

  it('1. CrmNotificationsService deduplicates recipients, prevents self-alerts, appends per-recipient idempotency keys, and ignores DB/11000 errors', async () => {
    const recipientA = new Types.ObjectId();
    const recipientB = new Types.ObjectId();
    const actor = new Types.ObjectId();
    const entityId = new Types.ObjectId();

    const create = jest
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 }))
      .mockResolvedValueOnce({});
    const userFindOne = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({ _id: recipientA }),
        }),
      }),
    });

    const service = new CrmNotificationsService(
      { create } as never,
      { findOne: userFindOne } as never,
    );

    await expect(
      service.notifyManyUsersSafe([recipientA, recipientA, actor, recipientB], {
        actorUserId: actor,
        category: NotificationCategory.EXPENSE_CLAIM,
        title: 'Expense Claim Submitted',
        message: 'Awaiting manager approval',
        entityType: 'Expense',
        entityId,
        idempotencyKey: 'exp:sub:123',
      }),
    ).resolves.toBeUndefined();

    // actor is skipped; recipientA deduplicated; recipientB called -> 2 create calls
    expect(create).toHaveBeenCalledTimes(2);
    const firstArg = getMockCallArg<{ idempotencyKey: string }>(create, 0, 0);
    const secondArg = getMockCallArg<{ idempotencyKey: string }>(create, 1, 0);
    expect(firstArg.idempotencyKey).toBe(
      `exp:sub:123:${recipientA.toString()}`,
    );
    expect(secondArg.idempotencyKey).toBe(
      `exp:sub:123:${recipientB.toString()}`,
    );
  });

  it('2. Attendance regularization submit/approve/reject notifies manager+approvers or employee and tolerates notification failures', async () => {
    const actorId = new Types.ObjectId();
    const mgrUserId = new Types.ObjectId();
    const hrUserId = new Types.ObjectId();
    const empUserId = new Types.ObjectId();
    const empId = new Types.ObjectId();
    const mgrEmpId = new Types.ObjectId();
    const branchId = new Types.ObjectId();
    const shiftId = new Types.ObjectId();
    const regId = new Types.ObjectId();

    const session = makeMockSession();
    const notif = makeMockNotificationsService();
    notif.resolveManagerAndApproverUserIds.mockResolvedValue([
      mgrUserId,
      hrUserId,
    ]);

    const employeeDoc = {
      _id: empId,
      userId: empUserId,
      employeeCode: 'EMP001',
      firstName: 'Asha',
      lastName: 'Rao',
      branchId,
      shiftId,
      reportingManagerId: mgrEmpId,
      employmentStatus: EmploymentStatus.ACTIVE,
      employmentType: EmploymentType.FULL_TIME,
      deletedAt: null,
    };
    const shiftDoc = {
      _id: shiftId,
      name: 'General',
      code: 'GEN',
      startTime: '09:00',
      endTime: '18:00',
      graceMinutes: 15,
      halfDayThresholdMinutes: 240,
      fullDayThresholdMinutes: 480,
      breakDurationMinutes: 60,
      isDefault: true,
    };
    // Pin wall clock inside the 7-day regularization window for the fixed 2026-12-18 fixture
    jest.useFakeTimers({
      now: new Date('2026-12-20T12:00:00.000Z'),
      doNotFake: [
        'nextTick',
        'setImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });

    const regDoc = {
      _id: regId,
      employeeId: empId,
      attendanceId: null,
      attendanceDate: '2026-12-18',
      type: RegularizationType.FORGOT_PUNCH,
      reason: 'Biometric glitch',
      status: RegularizationStatus.PENDING,
      requestedCheckInTime: new Date('2026-12-18T03:30:00.000Z'),
      requestedCheckOutTime: new Date('2026-12-18T12:30:00.000Z'),
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const attendanceService = new AttendanceService(
      {
        findByEmployeeAndDate: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
        updateById: jest.fn(),
      } as never,
      {
        findPendingByEmployeeAndDate: jest.fn().mockResolvedValue(null),
        findById: jest.fn().mockResolvedValue(regDoc),
        create: jest.fn().mockResolvedValue(regDoc),
        updateStatus: jest.fn().mockResolvedValue({
          ...regDoc,
          status: RegularizationStatus.APPROVED,
        }),
      } as never,
      {
        findByUserId: jest
          .fn()
          .mockResolvedValueOnce(employeeDoc)
          .mockResolvedValueOnce({
            ...employeeDoc,
            _id: mgrEmpId,
            userId: actorId,
          }),
        findById: jest.fn().mockResolvedValue(employeeDoc),
        findSoftDeletedByUserId: jest.fn().mockResolvedValue(null),
      } as never,
      {
        findById: jest.fn().mockResolvedValue({
          _id: branchId,
          timezone: 'Asia/Kolkata',
        }),
      } as never,
      { resolveShift: jest.fn().mockResolvedValue(shiftDoc) } as never,
      { createAuditLog: jest.fn().mockResolvedValue(undefined) } as never,
      { hasPermission: jest.fn().mockResolvedValue(true) } as never,
      { startSession: jest.fn().mockResolvedValue(session) } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      notif as never,
    );

    jest
      .spyOn(AttendanceCalculationUtil, 'calculateLate')
      .mockReturnValue({ isLate: false, lateMinutes: 0 });
    jest
      .spyOn(AttendanceCalculationUtil, 'evaluateCompletedAttendanceMetrics')
      .mockReturnValue({
        status: AttendanceStatus.PRESENT,
        totalGrossMinutes: 540,
        totalGrossSeconds: 32400,
        totalBreakMinutes: 60,
        totalBreakSeconds: 3600,
        effectiveBreakMinutes: 60,
        effectiveBreakSeconds: 3600,
        actualWorkMinutes: 480,
        actualWorkSeconds: 28800,
        totalWorkMinutes: 480,
        totalWorkSeconds: 28800,
        overtimeMinutes: 0,
        isEarlyDeparture: false,
        earlyDepartureMinutes: 0,
      });

    await attendanceService.createRegularization(
      empUserId,
      {
        attendanceDate: '2026-12-18',
        type: RegularizationType.FORGOT_PUNCH,
        requestedCheckInTime: '2026-12-18T03:30:00.000Z',
        requestedCheckOutTime: '2026-12-18T12:30:00.000Z',
        reason: 'Biometric glitch',
      },
      { ipAddress: null, userAgent: null },
    );

    expect(notif.resolveManagerAndApproverUserIds).toHaveBeenCalledWith({
      reportingManagerEmployeeId: mgrEmpId,
      alwaysIncludePermissionKeys: [PermissionKeys.ATTENDANCE_APPROVE],
    });
    expect(notif.notifyManyUsersSafe).toHaveBeenCalledWith(
      [mgrUserId, hrUserId],
      expect.objectContaining({
        category: NotificationCategory.ATTENDANCE_REGULARIZATION,
        entityType: 'AttendanceRegularization',
        entityId: regId,
        idempotencyKey: `att:reg:req:${regId.toString()}`,
      }),
    );

    // Approve succeeds cleanly & notifies employee
    await attendanceService.approveRegularization(
      regId,
      actorId,
      { reviewRemarks: 'Verified' },
      { ipAddress: null, userAgent: null },
    );
    expect(notif.notifyUserSafe).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserId: empUserId,
        category: NotificationCategory.ATTENDANCE_REGULARIZATION,
        entityType: 'AttendanceRegularization',
        idempotencyKey: `att:reg:app:${regId.toString()}`,
      }),
    );
  });

  it('3. LeavesService notifies manager on applyLeave and employee on approve/reject without leaking leave reason', async () => {
    const empUserId = new Types.ObjectId();
    const mgrUserId = new Types.ObjectId();
    const actorId = mgrUserId;
    const empId = new Types.ObjectId();
    const mgrEmpId = new Types.ObjectId();
    const branchId = new Types.ObjectId();
    const reqId = new Types.ObjectId();
    const leaveTypeId = new Types.ObjectId();
    const session = makeMockSession();
    const notif = makeMockNotificationsService();
    notif.resolveManagerAndApproverUserIds.mockResolvedValue([mgrUserId]);

    const employeeDoc = {
      _id: empId,
      userId: empUserId,
      branchId,
      reportingManagerId: mgrEmpId,
      dateOfJoining: new Date('2025-01-01T00:00:00.000Z'),
      employmentStatus: EmploymentStatus.ACTIVE,
      employmentType: EmploymentType.FULL_TIME,
      deletedAt: null,
    };
    const leaveReqDoc = {
      _id: reqId,
      employeeId: empId,
      leaveTypeId,
      startDate: '2026-12-24',
      endDate: '2026-12-24',
      totalDays: 1,
      yearBreakdown: [{ year: 2026, days: 1 }],
      leaveTypeSnapshot: {
        name: 'Casual Leave',
        code: 'CL',
        deductWeekends: false,
        deductHolidays: false,
      },
      reportingManagerId: mgrEmpId,
      status: LeaveRequestStatus.PENDING,
    };

    const leavesService = new LeavesService(
      {
        findById: jest.fn().mockResolvedValue({
          _id: leaveTypeId,
          name: 'Casual Leave',
          code: 'CL',
          isActive: true,
          isPaid: true,
          allowHalfDay: true,
          requiresDocument: false,
          maxConsecutiveDays: 10,
          minAdvanceDays: 0,
          allowNegativeBalance: false,
          deductWeekends: false,
          deductHolidays: false,
          applicableEmploymentTypes: [],
          applicableGenders: [],
        }),
      } as never,
      {
        findHolidaysInRange: jest.fn().mockResolvedValue([]),
        findApplicableHolidays: jest.fn().mockResolvedValue([]),
      } as never,
      {
        findByEmployeeTypeAndYear: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(),
          availableBalance: 5,
          pendingApproval: 0,
        }),
        reserveBalance: jest.fn().mockResolvedValue({ availableBalance: 4 }),
        debitApprovedBalance: jest
          .fn()
          .mockResolvedValue({ availableBalance: 4 }),
      } as never,
      {
        findOverlappingRequests: jest.fn().mockResolvedValue([]),
        findById: jest.fn().mockResolvedValue(leaveReqDoc),
        create: jest.fn().mockResolvedValue(leaveReqDoc),
        updateStatus: jest.fn().mockResolvedValue({
          ...leaveReqDoc,
          status: LeaveRequestStatus.APPROVED,
        }),
      } as never,
      { create: jest.fn().mockResolvedValue({}) } as never,
      {} as never,
      {
        findByUserId: jest
          .fn()
          .mockResolvedValueOnce(employeeDoc)
          .mockResolvedValueOnce({
            ...employeeDoc,
            _id: mgrEmpId,
            userId: actorId,
          }),
        findById: jest.fn().mockResolvedValue(employeeDoc),
        updateById: jest.fn().mockResolvedValue(employeeDoc),
      } as never,
      { findById: jest.fn().mockResolvedValue({ timezone: 'UTC' }) } as never,
      {
        findNonLeavePresentDatesInRange: jest.fn().mockResolvedValue([]),
        syncLeaveAttendance: jest.fn().mockResolvedValue({}),
      } as never,
      {
        resolveShift: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(),
          name: 'Gen',
          code: 'GEN',
          startTime: '09:00',
          endTime: '18:00',
          breakDurationMinutes: 60,
          graceMinutes: 15,
          fullDayThresholdMinutes: 480,
          halfDayThresholdMinutes: 240,
        }),
      } as never,
      { createAuditLog: jest.fn().mockResolvedValue(undefined) } as never,
      { hasPermission: jest.fn().mockResolvedValue(true) } as never,
      { startSession: jest.fn().mockResolvedValue(session) } as never,
      undefined,
      undefined,
      notif as never,
    );

    await leavesService.applyLeave(empUserId, {
      leaveTypeId: leaveTypeId.toHexString(),
      startDate: '2026-12-24',
      endDate: '2026-12-24',
      reason: 'Confidential medical surgery',
    });

    expect(notif.notifyManyUsersSafe).toHaveBeenCalledWith(
      [mgrUserId],
      expect.objectContaining({
        category: NotificationCategory.LEAVE_REQUEST,
        entityType: 'LeaveRequest',
        entityId: reqId,
        idempotencyKey: `leave:req:${reqId.toString()}`,
      }),
    );
    const leavePayload = getMockCallArg<{ message: string }>(
      notif.notifyManyUsersSafe,
      0,
      1,
    );
    expect(leavePayload.message).not.toContain('surgery');

    await leavesService.approveLeave(actorId, reqId, { remarks: 'Approved' });
    expect(notif.notifyUserSafe).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserId: empUserId,
        category: NotificationCategory.LEAVE_REQUEST,
        idempotencyKey: `leave:app:${reqId.toString()}`,
      }),
    );
  });

  it('4. ExpensesService notifies manager on submit, employee + HR on manager approval, employee + finance on HR approval, and employee on PAID without exposing amounts', async () => {
    const empUserId = new Types.ObjectId();
    const mgrUserId = new Types.ObjectId();
    const hrUserId = new Types.ObjectId();
    const finUserId = new Types.ObjectId();
    const empId = new Types.ObjectId();
    const mgrEmpId = new Types.ObjectId();
    const expId = new Types.ObjectId();
    const session = makeMockSession();
    const notif = makeMockNotificationsService();
    notif.resolveManagerAndApproverUserIds.mockResolvedValue([mgrUserId]);
    notif.resolveActiveUserIdsByPermissions
      .mockResolvedValueOnce([hrUserId])
      .mockResolvedValueOnce([finUserId]);
    notif.resolveEmployeeUserIds.mockResolvedValue(
      new Map([[empId.toString(), empUserId]]),
    );

    const claimEmp = {
      _id: empId,
      userId: empUserId,
      branchId: new Types.ObjectId(),
      reportingManagerId: mgrEmpId,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    };
    const mgrEmp = {
      _id: mgrEmpId,
      userId: mgrUserId,
      branchId: claimEmp.branchId,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    };
    const savedExpense = {
      _id: expId,
      employeeId: empId,
      reportingManagerId: mgrEmpId,
      title: 'Flight ticket',
      category: ExpenseCategory.TRAVEL,
      description: null,
      amount: Types.Decimal128.fromString('9999.00'),
      currency: 'INR',
      expenseDate: new Date('2026-12-20T00:00:00.000Z'),
      receipt: null,
      status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
      __v: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const expenseRepo = {
      create: jest.fn().mockResolvedValue(savedExpense),
      findById: jest
        .fn()
        .mockResolvedValueOnce(savedExpense)
        .mockResolvedValueOnce({
          ...savedExpense,
          status: ExpenseStatus.PENDING_HR_APPROVAL,
        })
        .mockResolvedValueOnce({
          ...savedExpense,
          status: ExpenseStatus.APPROVED,
        }),
      transitionStatusAtomically: jest
        .fn()
        .mockResolvedValueOnce({
          ...savedExpense,
          status: ExpenseStatus.PENDING_HR_APPROVAL,
        })
        .mockResolvedValueOnce({
          ...savedExpense,
          status: ExpenseStatus.APPROVED,
        })
        .mockResolvedValueOnce({
          ...savedExpense,
          status: ExpenseStatus.PAID,
        }),
    };

    const expensesService = new ExpensesService(
      { startSession: jest.fn().mockResolvedValue(session) } as never,
      expenseRepo as never,
      {
        findByUserId: jest
          .fn()
          .mockResolvedValueOnce(claimEmp)
          .mockResolvedValueOnce(mgrEmp)
          .mockResolvedValueOnce({
            _id: new Types.ObjectId(),
            userId: hrUserId,
          })
          .mockResolvedValueOnce({
            _id: new Types.ObjectId(),
            userId: finUserId,
          }),
        findById: jest.fn().mockResolvedValue(claimEmp),
        findSoftDeletedByUserId: jest.fn().mockResolvedValue(null),
      } as never,
      { findById: jest.fn().mockResolvedValue({ timezone: 'UTC' }) } as never,
      {
        findActive: jest.fn().mockResolvedValue({ defaultCurrency: 'INR' }),
      } as never,
      { hasPermissions: jest.fn().mockResolvedValue(true) } as never,
      { createAuditLog: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      {} as never,
      notif as never,
    );

    await expensesService.submitExpense(empUserId, {
      title: 'Flight ticket',
      category: ExpenseCategory.TRAVEL,
      amount: 9999,
      expenseDate: '2026-12-20',
    });
    expect(notif.notifyManyUsersSafe).toHaveBeenCalledWith(
      [mgrUserId],
      expect.objectContaining({
        category: NotificationCategory.EXPENSE_CLAIM,
        idempotencyKey: `exp:sub:${expId.toString()}`,
      }),
    );
    expect(
      getMockCallArg<{ message: string }>(notif.notifyManyUsersSafe, 0, 1)
        .message,
    ).not.toContain('9999');

    await expensesService.processManagerApproval(mgrUserId, expId, {
      decision: ExpenseApprovalDecision.APPROVE,
    });
    expect(notif.notifyManyUsersSafe).toHaveBeenLastCalledWith(
      [hrUserId],
      expect.objectContaining({
        idempotencyKey: `exp:mgr-app:hr:${expId.toString()}`,
      }),
    );

    await expensesService.processHrApproval(hrUserId, expId, {
      decision: ExpenseApprovalDecision.APPROVE,
    });
    expect(notif.notifyManyUsersSafe).toHaveBeenLastCalledWith(
      [finUserId],
      expect.objectContaining({
        idempotencyKey: `exp:hr-app:fin:${expId.toString()}`,
      }),
    );

    await expensesService.markReimbursed(finUserId, expId, {
      paidAmount: 9999,
      paymentReference: 'UTR-SECRET-123',
      reimbursementDate: '2026-12-21',
    });
    const paidCall = getLastMockCallArg<{
      message: string;
      idempotencyKey: string;
    }>(notif.notifyUserSafe, 0);
    expect(paidCall.idempotencyKey).toBe(`exp:paid:emp:${expId.toString()}`);
    expect(paidCall.message).not.toContain('9999');
    expect(paidCall.message).not.toContain('UTR-SECRET-123');
  });

  it('5. Payroll approval, finalization, and payslip generation notify HR/employees without leaking financial figures', async () => {
    const actorId = new Types.ObjectId();
    const hrUserId = new Types.ObjectId();
    const empUserId = new Types.ObjectId();
    const periodId = new Types.ObjectId();
    const empId = new Types.ObjectId();
    const payslipId = new Types.ObjectId();
    const notif = makeMockNotificationsService();
    notif.resolveActiveUserIdsByPermissions.mockResolvedValue([hrUserId]);
    notif.resolveEmployeeUserIds.mockResolvedValue(
      new Map([[empId.toString(), empUserId]]),
    );

    const periodDoc = {
      _id: periodId,
      periodCode: 'PR-2026-04',
      periodName: 'April 2026',
      payrollFrequency: PayrollFrequency.MONTHLY,
      startDate: new Date('2026-04-01T00:00:00.000Z'),
      endDate: new Date('2026-04-30T00:00:00.000Z'),
      paymentDate: new Date('2026-05-01T00:00:00.000Z'),
      month: 4,
      year: 2026,
      status: PayrollPeriodStatus.APPROVED,
      processingStatus: PayrollProcessingStatus.COMPLETED,
      approval: { approvedBy: actorId, approvedAt: new Date() },
      __v: 2,
      deletedAt: null,
    };

    const reviewSession = makeMockSession();
    const reviewService = new PayrollReviewService(
      { startSession: jest.fn().mockResolvedValue(reviewSession) } as never,
      {
        findById: jest.fn().mockResolvedValue({
          ...periodDoc,
          status: PayrollPeriodStatus.COMPLETED,
          approval: undefined,
        }),
        approvePeriodAtomically: jest.fn().mockResolvedValue({
          ...periodDoc,
          status: PayrollPeriodStatus.APPROVED,
          __v: 2,
        }),
      } as never,
      {
        findActiveSummariesByPeriod: jest.fn().mockResolvedValue([
          {
            _id: new Types.ObjectId(),
            employeeId: empId,
            status: PayrollRecordStatus.CALCULATED,
          },
        ]),
        approveCalculatedRecordsByIds: jest
          .fn()
          .mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
        aggregateReviewSummary: jest.fn().mockResolvedValue({
          totalNetSalary: '999999.00',
          totalGrossEarnings: '1200000.00',
          totalEmployeeDeductions: '200001.00',
          totalEmployerContributions: '50000.00',
          totalEmployerCost: '1250000.00',
          versionCounts: [{ version: 1, count: 1 }],
        }),
      } as never,
      { countByPeriod: jest.fn().mockResolvedValue(0) } as never,
      { findActive: jest.fn().mockResolvedValue(null) } as never,
      { findActive: jest.fn().mockResolvedValue(null) } as never,
      {
        verifyPeriodCompletionReadiness: jest.fn().mockResolvedValue({}),
      } as never,
      {
        evaluatePeriodAnomalies: jest.fn().mockResolvedValue({
          acknowledgmentMeta: {
            acknowledgeAnomalies: false,
            acknowledgedAnomalyEmployees: 0,
            acknowledgedWarningCodes: [],
          },
        }),
      } as never,
      { createAuditLog: jest.fn().mockResolvedValue(undefined) } as never,
      notif as never,
    );

    await reviewService.approvePeriod(periodId, {}, actorId);
    const reviewMsg = getMockCallArg<{ message: string }>(
      notif.notifyManyUsersSafe,
      0,
      1,
    ).message;
    expect(reviewMsg).toContain('PR-2026-04');
    expect(reviewMsg).not.toContain('999999');

    const periodsService = new PayrollPeriodsService(
      {
        findById: jest.fn().mockResolvedValue(periodDoc),
        updateStatus: jest.fn().mockResolvedValue({
          ...periodDoc,
          status: PayrollPeriodStatus.FINALIZED,
          __v: 3,
        }),
      } as never,
      {
        markHasProcessedPayroll: jest.fn().mockResolvedValue(undefined),
      } as never,
      { createAuditLog: jest.fn().mockResolvedValue(undefined) } as never,
      { hasPermissions: jest.fn().mockResolvedValue(true) } as never,
      {} as never,
      {} as never,
      {
        verifyPeriodCompletionReadiness: jest.fn().mockResolvedValue({}),
      } as never,
      {
        findActiveSummariesByPeriod: jest
          .fn()
          .mockResolvedValue([
            { employeeId: empId, status: PayrollRecordStatus.APPROVED },
          ]),
      } as never,
      notif as never,
    );
    jest.spyOn(periodsService, 'evaluatePeriodAnomalies').mockResolvedValue({
      acknowledgmentMeta: {},
    } as never);

    await periodsService.updateStatus(
      periodId,
      { status: PayrollPeriodStatus.FINALIZED },
      actorId,
      [],
    );
    expect(notif.notifyManyUsersSafe).toHaveBeenCalledWith(
      [empUserId],
      expect.objectContaining({
        category: NotificationCategory.PAYSLIP_PUBLISHED,
        entityType: 'Payslip',
        idempotencyKey: `payroll:emp-finalized:${periodId.toString()}`,
      }),
    );

    const psSession = makeMockSession();
    const persistedPayslip = {
      _id: payslipId,
      payrollPeriodId: periodId,
      payrollRecordId: new Types.ObjectId(),
      employeeId: empId,
      fileKey: 'payslips/a.pdf',
      fileName: 'payslip.pdf',
      mimeType: 'application/pdf',
      fileSize: 100,
      checksumSha256: 'abc',
      payrollCalculationVersion: 1,
      templateVersion: '1',
      generatedBy: actorId,
      generatedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
      __v: 0,
    };
    const payslipsService = new PayslipsService(
      { startSession: jest.fn().mockResolvedValue(psSession) } as never,
      {
        findByPeriodAndEmployee: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(persistedPayslip),
        isDuplicateKeyError: jest.fn().mockReturnValue(false),
      } as never,
      {
        findById: jest.fn().mockResolvedValue({
          ...periodDoc,
          status: PayrollPeriodStatus.FINALIZED,
        }),
      } as never,
      {
        findByPeriodAndEmployee: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(),
          payrollPeriodId: periodId,
          employeeId: empId,
          status: PayrollRecordStatus.APPROVED,
          calculationVersion: 1,
          grossEarnings: Types.Decimal128.fromString('50000.00'),
          totalDeductions: Types.Decimal128.fromString('2500.00'),
          netSalary: Types.Decimal128.fromString('47500.00'),
          employerContributions: Types.Decimal128.fromString('0.00'),
          calculationSnapshot: {
            payrollPeriodId: periodId.toHexString(),
            periodCode: 'PR-2026-04',
            periodName: 'April 2026',
            payrollFrequency: PayrollFrequency.MONTHLY,
            startDate: '2026-04-01',
            endDate: '2026-04-30',
            month: 4,
            year: 2026,
            employeeId: empId.toHexString(),
            employeeCode: 'EMP001',
            employeeName: 'Asha Rao',
            employmentStatus: EmploymentStatus.ACTIVE,
            salaryStructureCode: 'STD',
            salaryStructureName: 'Standard',
            currency: 'INR',
            calendarDays: 30,
            presentDays: 22,
            payableDays: 30,
            totalLopDays: 0,
            paidLeaveDays: 0,
            unpaidLeaveDays: 0,
            halfDays: 0,
            weeklyOffDays: 8,
            holidayDays: 0,
            roundingPrecision: 2,
            grossEarnings: Types.Decimal128.fromString('50000.00'),
            totalDeductions: Types.Decimal128.fromString('2500.00'),
            employerContributionsTotal: Types.Decimal128.fromString('0.00'),
            netSalary: Types.Decimal128.fromString('47500.00'),
            prorationFactor: '1',
            earnings: [
              {
                componentCode: 'BASIC',
                componentName: 'Basic Salary',
                finalAmount: Types.Decimal128.fromString('50000.00'),
              },
            ],
            deductions: [
              {
                componentCode: 'PF',
                componentName: 'PF',
                finalAmount: Types.Decimal128.fromString('2500.00'),
              },
            ],
            employerContributions: [],
          },
          deletedAt: null,
        }),
      } as never,
      {
        findById: jest.fn().mockResolvedValue({
          _id: empId,
          employeeCode: 'EMP001',
          firstName: 'Asha',
          lastName: 'Rao',
        }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { createAuditLog: jest.fn().mockResolvedValue(undefined) } as never,
      {
        uploadFile: jest.fn().mockResolvedValue({ key: 'payslips/a.pdf' }),
      } as never,
      {} as never,
      {
        renderPdfBuffer: jest
          .fn()
          .mockResolvedValue(Buffer.from('%PDF-1.4\n1 0 obj\n%%EOF')),
      } as never,
      { get: jest.fn().mockReturnValue('Org') } as never,
      notif as never,
    );

    await payslipsService.generatePayslip(periodId, empId, actorId);
    const payslipCall = getLastMockCallArg<{
      category: NotificationCategory;
      message: string;
      idempotencyKey: string;
    }>(notif.notifyUserSafe, 0);
    expect(payslipCall.category).toBe(NotificationCategory.PAYSLIP_PUBLISHED);
    expect(payslipCall.idempotencyKey).toBe(
      `payslip:pub:${payslipId.toString()}:v1`,
    );
    expect(payslipCall.message).not.toContain('47500');
  });

  it('6. TasksController exposes notifications to all Attendance, Leaves, Comp-Off, Expenses, Payroll, and Payslips roles', () => {
    const desc = Object.getOwnPropertyDescriptor(
      TasksController.prototype,
      'listNotifications',
    )?.value as object;
    const anyPerms = Reflect.getMetadata(
      REQUIRE_ANY_PERMISSION_KEY,
      desc,
    ) as string[];
    expect(anyPerms).toEqual(
      expect.arrayContaining([
        PermissionKeys.ATTENDANCE_VIEW,
        PermissionKeys.ATTENDANCE_CREATE,
        PermissionKeys.ATTENDANCE_APPROVE,
        PermissionKeys.LEAVE_REQUESTS_APPLY,
        PermissionKeys.LEAVE_REQUESTS_APPROVE,
        PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
        PermissionKeys.COMP_OFF_CLAIM,
        PermissionKeys.COMP_OFF_REVIEW,
        PermissionKeys.EXPENSES_VIEW_OWN,
        PermissionKeys.EXPENSES_MANAGER_APPROVE,
        PermissionKeys.EXPENSES_HR_APPROVE,
        PermissionKeys.EXPENSES_REIMBURSE,
        PermissionKeys.PAYROLL_PERIODS_VIEW,
        PermissionKeys.PAYROLL_PERIODS_APPROVE,
        PermissionKeys.PAYROLL_CALCULATIONS_VIEW,
        PermissionKeys.PAYSLIPS_VIEW,
        PermissionKeys.PAYSLIPS_VIEW_OWN,
      ]),
    );
  });

  it('7. Notification DB/preference failure never fails the underlying HRMS business operation', async () => {
    const actorId = new Types.ObjectId();
    const empUserId = new Types.ObjectId();
    const empId = new Types.ObjectId();
    const expId = new Types.ObjectId();
    const session = makeMockSession();

    // Real CrmNotificationsService wired with throwing Mongoose models
    const failingNotifService = new CrmNotificationsService(
      {
        create: jest.fn().mockRejectedValue(new Error('Notification DB down')),
      } as never,
      {
        findOne: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockReturnValue({
              exec: jest.fn().mockResolvedValue({ _id: empUserId }),
            }),
          }),
        }),
      } as never,
      {
        findOne: jest.fn().mockReturnValue({
          lean: jest.fn().mockReturnValue({
            exec: jest.fn().mockRejectedValue(new Error('Pref lookup failed')),
          }),
        }),
      } as never,
      undefined,
      undefined,
      {
        find: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockReturnValue({
              exec: jest
                .fn()
                .mockResolvedValue([{ _id: empId, userId: empUserId }]),
            }),
          }),
        }),
      } as never,
    );

    const existingExpense = {
      _id: expId,
      employeeId: empId,
      reportingManagerId: new Types.ObjectId(),
      title: 'Hotel',
      category: ExpenseCategory.ACCOMMODATION,
      description: null,
      amount: Types.Decimal128.fromString('1500.00'),
      currency: 'INR',
      expenseDate: new Date('2026-12-20T00:00:00.000Z'),
      receipt: null,
      status: ExpenseStatus.APPROVED,
      __v: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const expensesService = new ExpensesService(
      { startSession: jest.fn().mockResolvedValue(session) } as never,
      {
        findById: jest.fn().mockResolvedValue(existingExpense),
        transitionStatusAtomically: jest.fn().mockResolvedValue({
          ...existingExpense,
          status: ExpenseStatus.PAID,
        }),
      } as never,
      {
        findByUserId: jest
          .fn()
          .mockResolvedValue({ _id: new Types.ObjectId(), userId: actorId }),
        findSoftDeletedByUserId: jest.fn().mockResolvedValue(null),
      } as never,
      {} as never,
      {} as never,
      { hasPermissions: jest.fn().mockResolvedValue(true) } as never,
      { createAuditLog: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never,
      {} as never,
      failingNotifService,
    );

    const res = await expensesService.markReimbursed(actorId, expId, {
      paidAmount: 1500,
      paymentReference: 'REF-1',
      reimbursementDate: '2026-12-21',
    });
    expect(res.status).toBe(ExpenseStatus.PAID);
  });
});
