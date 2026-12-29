import { HttpStatus, ValidationError, ValidationPipe } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { mapValidationErrors } from '../../common/validation/validation-error.mapper';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant';
import { AuthorizationService } from '../authorization/authorization.service';
import { BranchRepository } from '../branches/repositories/branch.repository';
import { EmploymentStatus } from '../employees/constants/employee.constant';
import {
  EmployeeLean,
  EmployeeRepository,
} from '../employees/repositories/employee.repository';
import { PayrollSettingsRepository } from '../payroll-configuration/repositories/payroll-settings.repository';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import {
  FailedStorageOperation,
  FailedStorageStatus,
  StorageOperationType,
} from '../storage/schemas/failed-storage-operation.schema';
import { StorageService } from '../storage/storage.service';
import {
  ExpenseApprovalDecision,
  ExpenseCategory,
  ExpenseStatus,
} from './constants/expense.constant';
import {
  CreateExpenseDto,
  ExpenseApprovalDecisionDto,
  ReimburseExpenseDto,
  UpdateExpenseDto,
} from './dto/expense.dto';
import { ExpenseRepository } from './repositories/expense.repository';
import { ExpenseLean } from './schemas/expense.schema';
import { ExpensesService } from './services/expenses.service';

describe('ExpensesService (Unit)', () => {
  let service: ExpensesService;

  interface MockClientSession {
    withTransaction: jest.Mock<
      Promise<unknown>,
      [(s: unknown) => Promise<unknown>]
    >;
    endSession: jest.Mock<Promise<void>, []>;
  }

  const mockSession: MockClientSession = {
    withTransaction: jest.fn(async (work: (s: unknown) => Promise<unknown>) =>
      work(mockSession),
    ),
    endSession: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
  };

  const mockConnection = {
    startSession: jest.fn().mockResolvedValue(mockSession),
  };

  const mockExpenseRepo = {
    create: jest.fn(),
    findById: jest.fn(),
    findByIdAndEmployee: jest.fn(),
    findPaginated: jest.fn(),
    findDirectReportEmployeeIds: jest.fn(),
    updatePendingClaimAtomically: jest.fn(),
    softDeletePendingAtomically: jest.fn(),
    transitionStatusAtomically: jest.fn(),
    getOrgExpenseSummary: jest.fn(),
  };

  const mockEmployeeRepo = {
    findById: jest.fn(),
    findByUserId: jest.fn(),
    findSoftDeletedByUserId: jest.fn().mockResolvedValue(null),
  };

  const mockBranchRepo = {
    findById: jest.fn(),
  };

  const mockPayrollSettingsRepo = {
    findActive: jest.fn(),
  };

  const mockAuthorizationService = {
    hasPermissions: jest.fn(),
  };

  const mockAuditLogsService = {
    createAuditLog: jest.fn().mockResolvedValue(undefined),
  };

  const mockStorageService = {
    uploadFile: jest.fn(),
    deleteFile: jest.fn(),
    getSignedDownloadUrl: jest.fn(),
  };

  const mockFailedStorageModel = {
    create: jest.fn().mockResolvedValue(undefined),
  };

  const employeeUserId = new Types.ObjectId();
  const employeeId = new Types.ObjectId();
  const branchId = new Types.ObjectId();
  const managerUserId = new Types.ObjectId();
  const managerEmployeeId = new Types.ObjectId();
  const otherManagerEmployeeId = new Types.ObjectId();
  const hrUserId = new Types.ObjectId();
  const roleIds = [new Types.ObjectId()];

  const activeEmployee: EmployeeLean = {
    _id: employeeId,
    userId: employeeUserId,
    branchId,
    reportingManagerId: managerEmployeeId,
    employmentStatus: EmploymentStatus.ACTIVE,
    dateOfJoining: new Date('2024-01-15T00:00:00.000Z'),
    deletedAt: null,
  } as unknown as EmployeeLean;

  const activeManager: EmployeeLean = {
    _id: managerEmployeeId,
    userId: managerUserId,
    reportingManagerId: null,
    employmentStatus: EmploymentStatus.ACTIVE,
    dateOfJoining: new Date('2023-01-01T00:00:00.000Z'),
    deletedAt: null,
  } as unknown as EmployeeLean;

  const validPdfFile = {
    originalname: 'invoice.pdf',
    mimetype: 'application/pdf',
    size: 16,
    buffer: Buffer.from('%PDF-1.4\n1 0 obj\n', 'ascii'),
  } as Express.Multer.File;

  const baseExpenseDoc = (
    overrides: Partial<ExpenseLean> = {},
  ): ExpenseLean => {
    const now = new Date('2026-11-20T10:00:00.000Z');
    return {
      _id: new Types.ObjectId(),
      employeeId,
      reportingManagerId: managerEmployeeId,
      title: 'Client travel cab',
      category: ExpenseCategory.TRANSPORT,
      description: 'Airport transfer',
      amount: Types.Decimal128.fromString('450.50'),
      currency: 'INR',
      expenseDate: new Date('2026-11-18T00:00:00.000Z'),
      receipt: null,
      status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
      managerApproval: null,
      hrApproval: null,
      rejection: null,
      reimbursement: null,
      deletedAt: null,
      deletedBy: null,
      createdBy: employeeUserId,
      updatedBy: employeeUserId,
      createdAt: now,
      updatedAt: now,
      __v: 0,
      ...overrides,
    };
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockBranchRepo.findById.mockResolvedValue({
      _id: branchId,
      timezone: 'Asia/Kolkata',
    });
    mockPayrollSettingsRepo.findActive.mockResolvedValue({ currency: 'INR' });
    mockSession.withTransaction.mockImplementation(
      async (work: (s: unknown) => Promise<unknown>) => work(mockSession),
    );
    mockAuditLogsService.createAuditLog.mockResolvedValue(undefined);
    mockStorageService.uploadFile.mockResolvedValue({
      key: `hrms/employees/${employeeId.toHexString()}/expenses/receipt-1.pdf`,
    });
    mockStorageService.deleteFile.mockResolvedValue(undefined);
    mockStorageService.getSignedDownloadUrl.mockResolvedValue(
      'https://signed.example.test/receipt-1.pdf',
    );
    mockAuthorizationService.hasPermissions.mockResolvedValue(false);

    const moduleRef = await Test.createTestingModule({
      providers: [
        ExpensesService,
        { provide: getConnectionToken(), useValue: mockConnection },
        { provide: ExpenseRepository, useValue: mockExpenseRepo },
        { provide: EmployeeRepository, useValue: mockEmployeeRepo },
        { provide: BranchRepository, useValue: mockBranchRepo },
        {
          provide: PayrollSettingsRepository,
          useValue: mockPayrollSettingsRepo,
        },
        { provide: AuthorizationService, useValue: mockAuthorizationService },
        { provide: AuditLogsService, useValue: mockAuditLogsService },
        { provide: StorageService, useValue: mockStorageService },
        {
          provide: getModelToken(FailedStorageOperation.name),
          useValue: mockFailedStorageModel,
        },
      ],
    }).compile();

    service = moduleRef.get(ExpensesService);
  });

  describe('DTO ValidationPipe hardening', () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors: ValidationError[]) =>
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Validation failed',
          HttpStatus.BAD_REQUEST,
          mapValidationErrors(errors),
        ),
    });

    it('rejects client-supplied workflow status, employeeId, and reimbursement fields on CreateExpenseDto', async () => {
      await expect(
        pipe.transform(
          {
            title: 'Flight ticket',
            category: ExpenseCategory.TRAVEL,
            amount: 5000,
            expenseDate: '2026-11-20',
            status: ExpenseStatus.APPROVED,
            employeeId: new Types.ObjectId().toHexString(),
            paidBy: new Types.ObjectId().toHexString(),
          },
          { type: 'body', metatype: CreateExpenseDto },
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('accepts optional receipt file property on CreateExpenseDto and UpdateExpenseDto', async () => {
      const createTransformed = (await pipe.transform(
        {
          title: 'Client Lunch Meeting',
          category: ExpenseCategory.MEALS,
          amount: 1250.5,
          currency: 'INR',
          expenseDate: '2026-11-25',
          receipt: undefined,
        },
        { type: 'body', metatype: CreateExpenseDto },
      )) as CreateExpenseDto;
      expect(createTransformed.title).toBe('Client Lunch Meeting');

      const updateTransformed = (await pipe.transform(
        {
          title: 'Updated Meeting',
          receipt: undefined,
        },
        { type: 'body', metatype: UpdateExpenseDto },
      )) as UpdateExpenseDto;
      expect(updateTransformed.title).toBe('Updated Meeting');
    });

    it('rejects client-supplied status/managerApproval on UpdateExpenseDto and requires REJECT reason >= 5 chars', async () => {
      await expect(
        pipe.transform(
          {
            title: 'Updated title',
            status: ExpenseStatus.PAID,
          },
          { type: 'body', metatype: UpdateExpenseDto },
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
      });

      await expect(
        pipe.transform(
          {
            decision: ExpenseApprovalDecision.REJECT,
            reason: 'no',
          },
          { type: 'body', metatype: ExpenseApprovalDecisionDto },
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
      });

      await expect(
        pipe.transform(
          {
            paidAmount: 0,
            reimbursementDate: '2026-11-28',
            paymentReference: 'NEFT-001',
          },
          { type: 'body', metatype: ReimburseExpenseDto },
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
      });

      await expect(
        pipe.transform(
          {
            paidAmount: 450.5,
          },
          { type: 'body', metatype: ReimburseExpenseDto },
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
      });

      await expect(
        pipe.transform(
          {
            paidAmount: 450.5,
            reimbursementDate: '2026-11-28',
            paymentReference: '   ',
          },
          { type: 'body', metatype: ReimburseExpenseDto },
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
      });
    });
  });

  describe('submitExpense', () => {
    it('creates an expense claim in PENDING_MANAGER_APPROVAL with Decimal128, audit log, and sanitized receipt DTO', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue(activeEmployee);
      const savedDoc = baseExpenseDoc({
        receipt: {
          fileKey: `hrms/employees/${employeeId.toHexString()}/expenses/receipt-1.pdf`,
          fileName: 'invoice.pdf',
          mimeType: 'application/pdf',
          fileSize: validPdfFile.buffer.length,
          uploadedAt: new Date('2026-11-20T10:00:00.000Z'),
        },
      });
      mockExpenseRepo.create.mockResolvedValue(savedDoc);

      const res = await service.submitExpense(
        employeeUserId,
        {
          title: '  Client travel cab  ',
          category: ExpenseCategory.TRANSPORT,
          amount: 450.5,
          expenseDate: '2026-11-18',
          description: 'Airport transfer',
        },
        validPdfFile,
        { requestId: 'req-1', ipAddress: '127.0.0.1', userAgent: 'jest' },
      );

      expect(mockStorageService.uploadFile).toHaveBeenCalledWith(
        validPdfFile,
        `hrms/employees/${employeeId.toHexString()}/expenses`,
        ['application/pdf', 'image/jpeg', 'image/png'],
        5 * 1024 * 1024,
        '.pdf',
        'req-1',
      );
      expect(mockExpenseRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId,
          reportingManagerId: managerEmployeeId,
          status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
          currency: 'INR',
        }),
        mockSession,
      );
      expect(mockAuditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: employeeUserId,
          action: AuditAction.EXPENSE_SUBMITTED,
          targetModel: AuditTargetModel.EXPENSE,
        }),
        mockSession,
      );
      expect(res.amount).toBe('450.50');
      expect(res.receipt).toEqual(
        expect.objectContaining({
          fileName: 'invoice.pdf',
          mimeType: 'application/pdf',
        }),
      );
      expect(res.receipt).not.toHaveProperty('fileKey');
    });

    it('rejects receipt with mismatched magic bytes before touching S3', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue(activeEmployee);
      const fakePdf = {
        ...validPdfFile,
        buffer: Buffer.from('MZ-not-a-pdf-payload', 'ascii'),
      } as Express.Multer.File;

      await expect(
        service.submitExpense(
          employeeUserId,
          {
            title: 'Fake receipt test',
            category: ExpenseCategory.MEALS,
            amount: 100,
            expenseDate: '2026-11-18',
          },
          fakePdf,
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
      });

      expect(mockStorageService.uploadFile).not.toHaveBeenCalled();
    });

    it('compensates uploaded receipt via S3 delete and enqueues FailedStorageOperation if cleanup fails', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue(activeEmployee);
      mockExpenseRepo.create.mockRejectedValue(new Error('DB write aborted'));
      mockStorageService.deleteFile.mockRejectedValue(new Error('S3 timeout'));

      await expect(
        service.submitExpense(
          employeeUserId,
          {
            title: 'Dinner expense',
            category: ExpenseCategory.MEALS,
            amount: 200,
            expenseDate: '2026-11-18',
          },
          validPdfFile,
          { requestId: 'req-comp-1', ipAddress: null, userAgent: null },
        ),
      ).rejects.toThrow('DB write aborted');

      expect(mockStorageService.deleteFile).toHaveBeenCalledWith(
        `hrms/employees/${employeeId.toHexString()}/expenses/receipt-1.pdf`,
        'req-comp-1',
      );
      expect(mockFailedStorageModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          fileKey: `hrms/employees/${employeeId.toHexString()}/expenses/receipt-1.pdf`,
          operation: StorageOperationType.DELETE,
          status: FailedStorageStatus.PENDING,
          lastError: 'S3 timeout',
        }),
      );
    });

    it('blocks terminated/resigned employees, future dates, pre-joining dates, and invalid amounts', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        ...activeEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
      });
      await expect(
        service.submitExpense(employeeUserId, {
          title: 'Terminated claim',
          category: ExpenseCategory.OTHER,
          amount: 50,
          expenseDate: '2026-11-18',
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      mockEmployeeRepo.findByUserId.mockResolvedValue(activeEmployee);
      mockExpenseRepo.create.mockReset();
      const tomorrow = '2099-01-01';
      await expect(
        service.submitExpense(employeeUserId, {
          title: 'Future expense',
          category: ExpenseCategory.OTHER,
          amount: 50,
          expenseDate: tomorrow,
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

      await expect(
        service.submitExpense(employeeUserId, {
          title: 'Pre-joining expense',
          category: ExpenseCategory.OTHER,
          amount: 50,
          expenseDate: '2023-12-31',
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

      await expect(
        service.submitExpense(employeeUserId, {
          title: 'Invalid decimals',
          category: ExpenseCategory.OTHER,
          amount: 10.123,
          expenseDate: '2026-11-18',
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

      mockEmployeeRepo.findByUserId.mockResolvedValue({
        ...activeEmployee,
        reportingManagerId: null,
      });
      await expect(
        service.submitExpense(employeeUserId, {
          title: 'No reporting manager',
          category: ExpenseCategory.OTHER,
          amount: 50,
          expenseDate: '2026-11-18',
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
    });
  });

  describe('edit, cancel, and read access', () => {
    it('prevents editing or cancelling after manager approval and blocks cross-employee edits', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue(activeEmployee);

      mockExpenseRepo.findById.mockResolvedValue(
        baseExpenseDoc({ status: ExpenseStatus.PENDING_HR_APPROVAL }),
      );
      await expect(
        service.updateMyExpense(employeeUserId, new Types.ObjectId(), {
          title: 'Late edit',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.CONFLICT,
        code: ErrorCode.CONCURRENT_MODIFICATION,
      });

      await expect(
        service.cancelMyExpense(employeeUserId, new Types.ObjectId()),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.CONFLICT,
        code: ErrorCode.CONCURRENT_MODIFICATION,
      });

      mockExpenseRepo.findById.mockResolvedValue(
        baseExpenseDoc({ employeeId: new Types.ObjectId() }),
      );
      await expect(
        service.updateMyExpense(employeeUserId, new Types.ObjectId(), {
          title: 'Not my claim',
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('replaces old receipt safely on updateMyExpense and deletes receipt on cancelMyExpense', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue(activeEmployee);
      const oldKey = `hrms/employees/${employeeId.toHexString()}/expenses/old.pdf`;
      const pendingWithReceipt = baseExpenseDoc({
        receipt: {
          fileKey: oldKey,
          fileName: 'old.pdf',
          mimeType: 'application/pdf',
          fileSize: 20,
          uploadedAt: new Date(),
        },
      });
      mockExpenseRepo.findById.mockResolvedValue(pendingWithReceipt);
      mockExpenseRepo.updatePendingClaimAtomically.mockResolvedValue({
        ...pendingWithReceipt,
        title: 'Replaced receipt claim',
      });

      await service.updateMyExpense(
        employeeUserId,
        pendingWithReceipt._id,
        { title: 'Replaced receipt claim' },
        validPdfFile,
      );
      expect(mockStorageService.deleteFile).toHaveBeenCalledWith(
        oldKey,
        undefined,
      );

      mockExpenseRepo.softDeletePendingAtomically.mockResolvedValue({
        ...pendingWithReceipt,
        deletedAt: new Date(),
      });
      await service.cancelMyExpense(employeeUserId, pendingWithReceipt._id);
      expect(mockStorageService.deleteFile).toHaveBeenCalledWith(
        oldKey,
        undefined,
      );
    });

    it('allows direct manager & HR receipt download and blocks unauthorized users', async () => {
      const expense = baseExpenseDoc({
        receipt: {
          fileKey: 'hrms/employees/x/expenses/r.pdf',
          fileName: 'r.pdf',
          mimeType: 'application/pdf',
          fileSize: 100,
          uploadedAt: new Date(),
        },
      });
      mockExpenseRepo.findById.mockResolvedValue(expense);
      mockEmployeeRepo.findByUserId.mockResolvedValue(activeManager);
      mockEmployeeRepo.findById.mockResolvedValue(activeEmployee);
      mockAuthorizationService.hasPermissions.mockImplementation(
        (_roles: Types.ObjectId[], perms: string[]) =>
          Promise.resolve(
            perms.includes(PermissionKeys.EXPENSES_MANAGER_APPROVE),
          ),
      );

      const signed = await service.getExpenseReceiptDownloadUrl(
        managerUserId,
        roleIds,
        expense._id,
      );
      expect(signed.url).toBe('https://signed.example.test/receipt-1.pdf');

      // Reassigned manager loses access even if manager permission exists
      mockEmployeeRepo.findById.mockResolvedValue({
        ...activeEmployee,
        reportingManagerId: otherManagerEmployeeId,
      });
      await expect(
        service.getExpenseReceiptDownloadUrl(
          managerUserId,
          roleIds,
          expense._id,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });
  });

  describe('Manager & HR approval workflow and reimbursement', () => {
    it('blocks self-approval, non-direct managers, and reassigned former managers', async () => {
      const expense = baseExpenseDoc();
      mockExpenseRepo.findById.mockResolvedValue(expense);

      // Self approval attempt (even if manager permission held)
      mockEmployeeRepo.findByUserId.mockResolvedValue(activeEmployee);
      await expect(
        service.processManagerApproval(employeeUserId, expense._id, {
          decision: ExpenseApprovalDecision.APPROVE,
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      // Former manager after employee reassignment (snapshot still has managerEmployeeId, live employee has otherManagerEmployeeId)
      mockEmployeeRepo.findByUserId.mockResolvedValue(activeManager);
      mockEmployeeRepo.findById.mockResolvedValue({
        ...activeEmployee,
        reportingManagerId: otherManagerEmployeeId,
      });
      await expect(
        service.processManagerApproval(managerUserId, expense._id, {
          decision: ExpenseApprovalDecision.APPROVE,
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('rejects skipping manager stage on HR approval and rejects self HR approval/reimbursement', async () => {
      const pendingManagerDoc = baseExpenseDoc({
        status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
      });
      mockExpenseRepo.findById.mockResolvedValue(pendingManagerDoc);
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: new Types.ObjectId(),
      });
      mockEmployeeRepo.findById.mockResolvedValue(activeEmployee);

      await expect(
        service.processHrApproval(hrUserId, pendingManagerDoc._id, {
          decision: ExpenseApprovalDecision.APPROVE,
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.CONFLICT });

      // Self HR approval blocked
      const pendingHrOwnDoc = baseExpenseDoc({
        status: ExpenseStatus.PENDING_HR_APPROVAL,
      });
      mockExpenseRepo.findById.mockResolvedValue(pendingHrOwnDoc);
      mockEmployeeRepo.findByUserId.mockResolvedValue(activeEmployee);
      await expect(
        service.processHrApproval(employeeUserId, pendingHrOwnDoc._id, {
          decision: ExpenseApprovalDecision.APPROVE,
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      // Self reimbursement blocked
      const approvedOwnDoc = baseExpenseDoc({ status: ExpenseStatus.APPROVED });
      mockExpenseRepo.findById.mockResolvedValue(approvedOwnDoc);
      await expect(
        service.markReimbursed(employeeUserId, approvedOwnDoc._id, {
          paidAmount: 450.5,
          reimbursementDate: '2026-11-20',
          paymentReference: 'NEFT-SELF-1',
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('enforces full reimbursement only (exact Decimal128 match), rejects lower/higher amounts, validates required date/reference, and prevents duplicate or concurrent reimbursement', async () => {
      const approvedDoc = baseExpenseDoc({
        status: ExpenseStatus.APPROVED,
        amount: Types.Decimal128.fromString('450.50'),
        expenseDate: new Date('2026-11-18T00:00:00.000Z'),
      });
      mockExpenseRepo.findById.mockResolvedValue(approvedDoc);
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        _id: new Types.ObjectId(),
      });

      // Lower (partial) amount rejected with 400
      await expect(
        service.markReimbursed(hrUserId, approvedDoc._id, {
          paidAmount: 450.49,
          reimbursementDate: '2026-11-20',
          paymentReference: 'NEFT-LOW',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
      });

      // Higher amount rejected with 400
      await expect(
        service.markReimbursed(hrUserId, approvedDoc._id, {
          paidAmount: 450.51,
          reimbursementDate: '2026-11-20',
          paymentReference: 'NEFT-HIGH',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
      });

      // Blank payment reference rejected with 400
      await expect(
        service.markReimbursed(hrUserId, approvedDoc._id, {
          paidAmount: 450.5,
          reimbursementDate: '2026-11-20',
          paymentReference: '   ',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
      });

      // Earlier than expenseDate rejected with 400
      await expect(
        service.markReimbursed(hrUserId, approvedDoc._id, {
          paidAmount: 450.5,
          reimbursementDate: '2026-11-17',
          paymentReference: 'NEFT-EARLY',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
      });

      // Exact full amount succeeds cleanly
      const paidDoc = baseExpenseDoc({
        ...approvedDoc,
        status: ExpenseStatus.PAID,
        reimbursement: {
          reimbursedBy: hrUserId,
          reimbursedAt: new Date(),
          reimbursementDate: new Date('2026-11-20T00:00:00.000Z'),
          paidAmount: Types.Decimal128.fromString('450.50'),
          paymentReference: 'NEFT-123',
          remarks: 'Full settlement',
        },
      });
      mockExpenseRepo.transitionStatusAtomically.mockResolvedValueOnce(paidDoc);

      const res = await service.markReimbursed(hrUserId, approvedDoc._id, {
        paidAmount: 450.5,
        reimbursementDate: '2026-11-20',
        paymentReference: 'NEFT-123',
        remarks: 'Full settlement',
      });

      expect(res.status).toBe(ExpenseStatus.PAID);
      expect(res.reimbursement?.paidAmount).toBe('450.50');
      expect(mockExpenseRepo.transitionStatusAtomically).toHaveBeenCalledWith(
        expect.objectContaining({
          id: approvedDoc._id,
          fromStatus: ExpenseStatus.APPROVED,
          toStatus: ExpenseStatus.PAID,
          expectedVersion: approvedDoc.__v,
        }),
        mockSession,
      );
      expect(mockAuditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.EXPENSE_REIMBURSED,
        }),
        mockSession,
      );

      // Concurrent reimbursement attempt (atomic transition returns null) -> 409
      mockExpenseRepo.transitionStatusAtomically.mockResolvedValueOnce(null);
      await expect(
        service.markReimbursed(hrUserId, approvedDoc._id, {
          paidAmount: 450.5,
          reimbursementDate: '2026-11-20',
          paymentReference: 'NEFT-RACE',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.CONFLICT,
        code: ErrorCode.CONCURRENT_MODIFICATION,
      });

      // Duplicate request when already PAID -> 409
      mockExpenseRepo.findById.mockResolvedValueOnce(paidDoc);
      await expect(
        service.markReimbursed(hrUserId, approvedDoc._id, {
          paidAmount: 450.5,
          reimbursementDate: '2026-11-20',
          paymentReference: 'NEFT-DUP',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.CONFLICT,
        code: ErrorCode.CONCURRENT_MODIFICATION,
      });
    });
  });

  describe('Expense Date Business Validation (90-Day Window, Future Date & Timezone Boundaries)', () => {
    const validationPipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors: ValidationError[]) =>
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Validation failed',
          HttpStatus.BAD_REQUEST,
          mapValidationErrors(errors),
        ),
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('rejects ISO timestamps, trailing characters, invalid format, and impossible calendar dates on CreateExpenseDto and UpdateExpenseDto', async () => {
      for (const badDate of [
        '2026-11-28T10:00:00Z',
        '2026-11-28abc',
        '2026/11/28',
        '2026-02-30',
      ]) {
        await expect(
          validationPipe.transform(
            {
              title: 'Flight ticket',
              category: ExpenseCategory.TRAVEL,
              amount: 100,
              expenseDate: badDate,
            },
            { type: 'body', metatype: CreateExpenseDto },
          ),
        ).rejects.toMatchObject({
          statusCode: HttpStatus.BAD_REQUEST,
          code: ErrorCode.VALIDATION_ERROR,
        });

        await expect(
          validationPipe.transform(
            { expenseDate: badDate },
            { type: 'body', metatype: UpdateExpenseDto },
          ),
        ).rejects.toMatchObject({
          statusCode: HttpStatus.BAD_REQUEST,
          code: ErrorCode.VALIDATION_ERROR,
        });
      }
    });

    it('enforces today, yesterday, 90-day boundary (allow 90, reject 91), tomorrow, joining date, and strict parsing consistently on Create & Update', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      // Fixed time: 2026-11-28 12:00:00Z (2026-11-28 in Asia/Kolkata)
      // 90 calendar days before 2026-11-28 = 2026-08-30; 91 days before = 2026-08-29
      jest.setSystemTime(new Date('2026-11-28T12:00:00.000Z'));

      mockEmployeeRepo.findByUserId.mockResolvedValue(activeEmployee);
      mockExpenseRepo.create.mockImplementation((input) =>
        Promise.resolve(baseExpenseDoc(input as Partial<ExpenseLean>)),
      );
      const pendingDoc = baseExpenseDoc({
        status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
      });
      mockExpenseRepo.findById.mockResolvedValue(pendingDoc);
      mockExpenseRepo.updatePendingClaimAtomically.mockImplementation(
        (_id, _empId, _ver, updates) =>
          Promise.resolve(
            baseExpenseDoc({
              ...pendingDoc,
              ...(updates as Partial<ExpenseLean>),
            }),
          ),
      );

      // Today, yesterday, and exactly 90 days ago -> allowed on BOTH Create & Update
      for (const validDate of ['2026-11-28', '2026-11-27', '2026-08-30']) {
        const created = await service.submitExpense(employeeUserId, {
          title: 'Valid date claim',
          category: ExpenseCategory.MEALS,
          amount: 100,
          expenseDate: validDate,
        });
        expect(created.expenseDate).toBe(validDate);

        const updated = await service.updateMyExpense(
          employeeUserId,
          pendingDoc._id,
          { expenseDate: validDate },
        );
        expect(updated.expenseDate).toBe(validDate);
      }

      // Tomorrow -> rejected on Create & Update
      await expect(
        service.submitExpense(employeeUserId, {
          title: 'Tomorrow claim',
          category: ExpenseCategory.MEALS,
          amount: 100,
          expenseDate: '2026-11-29',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'Expense date cannot be in the future.',
      });
      await expect(
        service.updateMyExpense(employeeUserId, pendingDoc._id, {
          expenseDate: '2026-11-29',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'Expense date cannot be in the future.',
      });

      // 91 days ago -> rejected on Create & Update
      await expect(
        service.submitExpense(employeeUserId, {
          title: '91 day claim',
          category: ExpenseCategory.MEALS,
          amount: 100,
          expenseDate: '2026-08-29',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'Expense date cannot be older than 90 days.',
      });
      await expect(
        service.updateMyExpense(employeeUserId, pendingDoc._id, {
          expenseDate: '2026-08-29',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'Expense date cannot be older than 90 days.',
      });

      // Direct service calls also reject timestamps, trailing junk, and impossible dates
      for (const bad of ['2026-11-28T00:00:00Z', '2026-11-28x', '2026-02-30']) {
        await expect(
          service.submitExpense(employeeUserId, {
            title: 'Bad date direct',
            category: ExpenseCategory.MEALS,
            amount: 100,
            expenseDate: bad,
          }),
        ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
      }

      // Date earlier than employee.dateOfJoining (even within 90 days) -> rejected
      mockEmployeeRepo.findByUserId.mockResolvedValue({
        ...activeEmployee,
        dateOfJoining: new Date('2026-11-20T00:00:00.000Z'),
      });
      await expect(
        service.submitExpense(employeeUserId, {
          title: 'Before joining within 90d',
          category: ExpenseCategory.MEALS,
          amount: 100,
          expenseDate: '2026-11-18',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
      });
      await expect(
        service.updateMyExpense(employeeUserId, pendingDoc._id, {
          expenseDate: '2026-11-18',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
      });
    });

    it('uses Asia/Kolkata midnight boundary correctly (00:30 IST on 2026-11-28 when UTC is still 2026-11-27)', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(new Date('2026-11-27T19:00:00.000Z'));

      mockEmployeeRepo.findByUserId.mockResolvedValue(activeEmployee);
      mockBranchRepo.findById.mockResolvedValue({
        _id: branchId,
        timezone: 'Asia/Kolkata',
      });
      mockExpenseRepo.create.mockImplementation((input) =>
        Promise.resolve(baseExpenseDoc(input as Partial<ExpenseLean>)),
      );

      // 2026-11-28 is TODAY in Asia/Kolkata even though UTC is 2026-11-27
      const istToday = await service.submitExpense(employeeUserId, {
        title: 'IST midnight today',
        category: ExpenseCategory.TRAVEL,
        amount: 150,
        expenseDate: '2026-11-28',
      });
      expect(istToday.expenseDate).toBe('2026-11-28');

      // 90 days before 2026-11-28 is 2026-08-30 (allowed); 2026-08-29 is 91 days (rejected)
      const ninety = await service.submitExpense(employeeUserId, {
        title: 'IST 90 days boundary',
        category: ExpenseCategory.TRAVEL,
        amount: 150,
        expenseDate: '2026-08-30',
      });
      expect(ninety.expenseDate).toBe('2026-08-30');

      await expect(
        service.submitExpense(employeeUserId, {
          title: 'IST 91 days boundary',
          category: ExpenseCategory.TRAVEL,
          amount: 150,
          expenseDate: '2026-08-29',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'Expense date cannot be older than 90 days.',
      });
    });

    it('uses negative-UTC branch timezone (America/New_York) correctly when UTC has rolled over to next day', async () => {
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      // 2026-11-28T03:30:00Z = 2026-11-27 22:30 in America/New_York (EST UTC-5)
      jest.setSystemTime(new Date('2026-11-28T03:30:00.000Z'));

      mockEmployeeRepo.findByUserId.mockResolvedValue(activeEmployee);
      mockBranchRepo.findById.mockResolvedValue({
        _id: branchId,
        timezone: 'America/New_York',
      });
      mockExpenseRepo.create.mockImplementation((input) =>
        Promise.resolve(baseExpenseDoc(input as Partial<ExpenseLean>)),
      );

      // 2026-11-28 is tomorrow in New York -> rejected
      await expect(
        service.submitExpense(employeeUserId, {
          title: 'NY future claim',
          category: ExpenseCategory.TRAVEL,
          amount: 150,
          expenseDate: '2026-11-28',
        }),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'Expense date cannot be in the future.',
      });

      // 2026-11-27 is today in New York -> allowed
      const nyToday = await service.submitExpense(employeeUserId, {
        title: 'NY today claim',
        category: ExpenseCategory.TRAVEL,
        amount: 150,
        expenseDate: '2026-11-27',
      });
      expect(nyToday.expenseDate).toBe('2026-11-27');
    });
  });

  describe('Backend-Managed Versioning', () => {
    it('rejects client-supplied version on UpdateExpenseDto, ExpenseApprovalDecisionDto, and ReimburseExpenseDto', async () => {
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      });

      await expect(
        pipe.transform(
          { title: 'Edit', version: 0 },
          { type: 'body', metatype: UpdateExpenseDto },
        ),
      ).rejects.toThrow();

      await expect(
        pipe.transform(
          { decision: ExpenseApprovalDecision.APPROVE, version: 0 },
          { type: 'body', metatype: ExpenseApprovalDecisionDto },
        ),
      ).rejects.toThrow();

      await expect(
        pipe.transform(
          {
            paidAmount: 100,
            reimbursementDate: '2026-11-28',
            paymentReference: 'REF-1',
            version: 0,
          },
          { type: 'body', metatype: ReimburseExpenseDto },
        ),
      ).rejects.toThrow();
    });

    it('passes existing document __v internally on updateMyExpense and processManagerApproval', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue(activeEmployee);
      const doc = baseExpenseDoc({ __v: 4 });
      mockExpenseRepo.findById.mockResolvedValue(doc);
      mockExpenseRepo.updatePendingClaimAtomically.mockResolvedValue({
        ...doc,
        title: 'Updated title',
        __v: 5,
      });

      const updated = await service.updateMyExpense(employeeUserId, doc._id, {
        title: 'Updated title',
      });
      expect(updated.version).toBe(5);
      expect(mockExpenseRepo.updatePendingClaimAtomically).toHaveBeenCalledWith(
        doc._id,
        employeeId,
        4,
        expect.objectContaining({ title: 'Updated title' }),
        mockSession,
      );

      mockEmployeeRepo.findByUserId.mockResolvedValue(activeManager);
      mockEmployeeRepo.findById.mockResolvedValue(activeEmployee);
      mockExpenseRepo.transitionStatusAtomically.mockResolvedValue({
        ...doc,
        status: ExpenseStatus.PENDING_HR_APPROVAL,
        __v: 5,
      });

      await service.processManagerApproval(managerUserId, doc._id, {
        decision: ExpenseApprovalDecision.APPROVE,
      });
      expect(mockExpenseRepo.transitionStatusAtomically).toHaveBeenCalledWith(
        expect.objectContaining({
          id: doc._id,
          fromStatus: ExpenseStatus.PENDING_MANAGER_APPROVAL,
          expectedVersion: 4,
        }),
        mockSession,
      );
    });
  });

  describe('Employee Lifecycle Compatibility', () => {
    describe('1. Service-level employee eligibility (requireEligibleEmployeeByUser)', () => {
      it('blocks PENDING_APPROVAL, RESIGNED, and TERMINATED employees from submitting expenses', async () => {
        const statuses = [
          EmploymentStatus.PENDING_APPROVAL,
          EmploymentStatus.RESIGNED,
          EmploymentStatus.TERMINATED,
        ];

        for (const status of statuses) {
          mockEmployeeRepo.findByUserId.mockResolvedValue({
            ...activeEmployee,
            employmentStatus: status,
          });

          await expect(
            service.submitExpense(employeeUserId, {
              title: `Expense by ${status}`,
              category: ExpenseCategory.TRAVEL,
              amount: 100,
              expenseDate: '2026-11-18',
            }),
          ).rejects.toMatchObject({
            statusCode: HttpStatus.FORBIDDEN,
            code: ErrorCode.FORBIDDEN,
          });
        }
      });

      it('allows PROBATION, ACTIVE, and NOTICE_PERIOD employees to submit expenses', async () => {
        const eligibleStatuses = [
          EmploymentStatus.PROBATION,
          EmploymentStatus.ACTIVE,
          EmploymentStatus.NOTICE_PERIOD,
        ];

        for (const status of eligibleStatuses) {
          mockEmployeeRepo.findByUserId.mockResolvedValue({
            ...activeEmployee,
            employmentStatus: status,
          });
          const createdDoc = baseExpenseDoc();
          mockExpenseRepo.create.mockResolvedValue(createdDoc);

          const result = await service.submitExpense(employeeUserId, {
            title: `Expense by ${status}`,
            category: ExpenseCategory.TRAVEL,
            amount: 100,
            expenseDate: '2026-11-18',
          });

          expect(result).toBeDefined();
          expect(result.id).toBe(createdDoc._id.toHexString());
        }
      });

      it('blocks PENDING_APPROVAL, RESIGNED, and TERMINATED managers from reviewing pending expenses', async () => {
        const blockedStatuses = [
          EmploymentStatus.PENDING_APPROVAL,
          EmploymentStatus.RESIGNED,
          EmploymentStatus.TERMINATED,
        ];

        const expenseDoc = baseExpenseDoc();
        mockExpenseRepo.findById.mockResolvedValue(expenseDoc);

        for (const status of blockedStatuses) {
          mockEmployeeRepo.findByUserId.mockResolvedValue({
            ...activeManager,
            employmentStatus: status,
          });

          await expect(
            service.processManagerApproval(managerUserId, expenseDoc._id, {
              decision: ExpenseApprovalDecision.APPROVE,
            }),
          ).rejects.toMatchObject({
            statusCode: HttpStatus.FORBIDDEN,
            code: ErrorCode.FORBIDDEN,
          });

          await expect(
            service.listManagerPendingExpenses(managerUserId, {}),
          ).rejects.toMatchObject({
            statusCode: HttpStatus.FORBIDDEN,
            code: ErrorCode.FORBIDDEN,
          });
        }
      });
    });

    describe('2. Historical expense access for separated employees', () => {
      it('allows RESIGNED and TERMINATED employees to list their historical expenses', async () => {
        for (const status of [
          EmploymentStatus.RESIGNED,
          EmploymentStatus.TERMINATED,
        ]) {
          mockEmployeeRepo.findByUserId.mockResolvedValue({
            ...activeEmployee,
            employmentStatus: status,
          });
          const ownDoc = baseExpenseDoc({ employeeId });
          mockExpenseRepo.findPaginated.mockResolvedValue({
            data: [ownDoc],
            meta: {
              total: 1,
              page: 1,
              limit: 10,
              totalPages: 1,
              hasNextPage: false,
              hasPreviousPage: false,
            },
          });

          const result = await service.listMyExpenses(employeeUserId, {
            page: 1,
            limit: 10,
          });
          expect(result.data).toHaveLength(1);
          expect(result.data[0].id).toBe(ownDoc._id.toHexString());
          expect(mockExpenseRepo.findPaginated).toHaveBeenCalledWith(
            expect.objectContaining({
              employeeId,
            }),
            1,
            10,
          );
        }
      });

      it('allows RESIGNED and TERMINATED employees to fetch their own expense details and receipt download URL', async () => {
        for (const status of [
          EmploymentStatus.RESIGNED,
          EmploymentStatus.TERMINATED,
        ]) {
          mockEmployeeRepo.findByUserId.mockResolvedValue({
            ...activeEmployee,
            employmentStatus: status,
          });
          const ownDoc = baseExpenseDoc({
            employeeId,
            receipt: {
              fileKey: 'hrms/receipts/rec-1.pdf',
              fileName: 'rec-1.pdf',
              mimeType: 'application/pdf',
              fileSize: 1024,
              uploadedAt: new Date(),
            },
          });
          mockExpenseRepo.findById.mockResolvedValue(ownDoc);
          mockAuthorizationService.hasPermissions.mockImplementation(
            (_roles: Types.ObjectId[], perms: string[]) =>
              Promise.resolve(perms.includes(PermissionKeys.EXPENSES_VIEW_OWN)),
          );

          const detail = await service.getMyExpenseById(
            employeeUserId,
            ownDoc._id,
          );
          expect(detail.id).toBe(ownDoc._id.toHexString());

          const receiptRes = await service.getExpenseReceiptDownloadUrl(
            employeeUserId,
            roleIds,
            ownDoc._id,
          );
          expect(receiptRes.url).toBe(
            'https://signed.example.test/receipt-1.pdf',
          );
        }
      });

      it('rejects separated employees from accessing another employee expense (IDOR protection)', async () => {
        mockEmployeeRepo.findByUserId.mockResolvedValue({
          ...activeEmployee,
          employmentStatus: EmploymentStatus.TERMINATED,
        });
        const otherExpenseId = new Types.ObjectId();
        const otherEmployeeExpense = baseExpenseDoc({
          _id: otherExpenseId,
          employeeId: new Types.ObjectId(),
          receipt: {
            fileKey: 'hrms/receipts/rec-other.pdf',
            fileName: 'rec-other.pdf',
            mimeType: 'application/pdf',
            fileSize: 1024,
            uploadedAt: new Date(),
          },
        });
        mockExpenseRepo.findById.mockResolvedValue(otherEmployeeExpense);
        mockAuthorizationService.hasPermissions.mockImplementation(
          (_roles: Types.ObjectId[], perms: string[]) =>
            Promise.resolve(perms.includes(PermissionKeys.EXPENSES_VIEW_OWN)),
        );

        await expect(
          service.getMyExpenseById(employeeUserId, otherExpenseId),
        ).rejects.toMatchObject({
          statusCode: HttpStatus.FORBIDDEN,
          code: ErrorCode.FORBIDDEN,
        });

        await expect(
          service.getExpenseReceiptDownloadUrl(
            employeeUserId,
            roleIds,
            otherExpenseId,
          ),
        ).rejects.toMatchObject({
          statusCode: HttpStatus.FORBIDDEN,
          code: ErrorCode.FORBIDDEN,
        });
      });
    });

    describe('3. Expense Date validation for NOTICE_PERIOD & lastWorkingDate', () => {
      it('rejects expense dated after lastWorkingDate when lastWorkingDate is set', async () => {
        const lastWorkingDate = new Date('2026-11-20T00:00:00.000Z');
        mockEmployeeRepo.findByUserId.mockResolvedValue({
          ...activeEmployee,
          employmentStatus: EmploymentStatus.NOTICE_PERIOD,
          lastWorkingDate,
        });

        await expect(
          service.submitExpense(employeeUserId, {
            title: 'Expense after last working date',
            category: ExpenseCategory.TRAVEL,
            amount: 150,
            expenseDate: '2026-11-21',
          }),
        ).rejects.toMatchObject({
          statusCode: HttpStatus.BAD_REQUEST,
          code: ErrorCode.VALIDATION_ERROR,
          message:
            'Expense date cannot be later than employee last working date (2026-11-20).',
        });
      });

      it('accepts expense dated on or before lastWorkingDate', async () => {
        const lastWorkingDate = new Date('2026-11-20T00:00:00.000Z');
        mockEmployeeRepo.findByUserId.mockResolvedValue({
          ...activeEmployee,
          employmentStatus: EmploymentStatus.NOTICE_PERIOD,
          lastWorkingDate,
        });
        const createdDoc = baseExpenseDoc({
          expenseDate: new Date('2026-11-20T00:00:00.000Z'),
        });
        mockExpenseRepo.create.mockResolvedValue(createdDoc);

        const result = await service.submitExpense(employeeUserId, {
          title: 'Expense on last working date',
          category: ExpenseCategory.TRAVEL,
          amount: 150,
          expenseDate: '2026-11-20',
        });

        expect(result).toBeDefined();
        expect(result.id).toBe(createdDoc._id.toHexString());
      });
    });

    describe('4. Reimbursement for separated employees & Manager Reassignment', () => {
      it('allows Finance/HR to reimburse an approved claim even if the claimant is now RESIGNED or TERMINATED', async () => {
        for (const status of [
          EmploymentStatus.RESIGNED,
          EmploymentStatus.TERMINATED,
        ]) {
          const claimantId = new Types.ObjectId();
          mockEmployeeRepo.findById.mockResolvedValue({
            ...activeEmployee,
            _id: claimantId,
            employmentStatus: status,
          });
          const approvedDoc = baseExpenseDoc({
            employeeId: claimantId,
            status: ExpenseStatus.APPROVED,
            amount: Types.Decimal128.fromString('250.00'),
            expenseDate: new Date('2026-11-15T00:00:00.000Z'),
          });
          mockExpenseRepo.findById.mockResolvedValue(approvedDoc);

          const financeUserId = new Types.ObjectId();
          const financeEmployeeId = new Types.ObjectId();
          mockEmployeeRepo.findByUserId.mockResolvedValue({
            _id: financeEmployeeId,
            userId: financeUserId,
            employmentStatus: EmploymentStatus.ACTIVE,
          });
          mockExpenseRepo.transitionStatusAtomically.mockResolvedValue({
            ...approvedDoc,
            status: ExpenseStatus.PAID,
            reimbursement: {
              reimbursedBy: financeEmployeeId,
              reimbursementDate: new Date('2026-11-25T00:00:00.000Z'),
              paidAmount: Types.Decimal128.fromString('250.00'),
              paymentReference: 'NEFT-EXIT-001',
            },
            __v: 1,
          });

          const reimbursed = await service.markReimbursed(
            financeUserId,
            approvedDoc._id,
            {
              paidAmount: 250,
              reimbursementDate: '2026-11-25',
              paymentReference: 'NEFT-EXIT-001',
            },
          );

          expect(reimbursed.status).toBe(ExpenseStatus.PAID);
        }
      });

      it('allows newly assigned active manager to approve a pending claim submitted under an offboarded manager', async () => {
        const formerManagerId = managerEmployeeId;
        const newManagerUserId = new Types.ObjectId();
        const newManagerEmployeeId = otherManagerEmployeeId;
        const newManager: EmployeeLean = {
          _id: newManagerEmployeeId,
          userId: newManagerUserId,
          reportingManagerId: null,
          employmentStatus: EmploymentStatus.ACTIVE,
          dateOfJoining: new Date('2023-01-01T00:00:00.000Z'),
          deletedAt: null,
        } as unknown as EmployeeLean;

        const pendingDoc = baseExpenseDoc({
          reportingManagerId: formerManagerId,
          status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
        });
        mockExpenseRepo.findById.mockResolvedValue(pendingDoc);
        mockEmployeeRepo.findByUserId.mockResolvedValue(newManager);
        mockEmployeeRepo.findById.mockResolvedValue({
          ...activeEmployee,
          reportingManagerId: newManagerEmployeeId,
        });

        mockExpenseRepo.transitionStatusAtomically.mockResolvedValue({
          ...pendingDoc,
          status: ExpenseStatus.PENDING_HR_APPROVAL,
          managerApproval: {
            actionBy: newManagerEmployeeId,
            actionAt: new Date(),
            decision: ExpenseApprovalDecision.APPROVE,
            remarks: 'Approved by new reporting manager',
          },
          __v: 1,
        });

        const result = await service.processManagerApproval(
          newManagerUserId,
          pendingDoc._id,
          {
            decision: ExpenseApprovalDecision.APPROVE,
            remarks: 'Approved by new reporting manager',
          },
        );

        expect(result.status).toBe(ExpenseStatus.PENDING_HR_APPROVAL);
        expect(mockExpenseRepo.transitionStatusAtomically).toHaveBeenCalledWith(
          expect.objectContaining({
            id: pendingDoc._id,
            fromStatus: ExpenseStatus.PENDING_MANAGER_APPROVAL,
            toStatus: ExpenseStatus.PENDING_HR_APPROVAL,
          }),
          mockSession,
        );
      });
    });

    describe('getOrgExpenseSummary (HR Dashboard)', () => {
      it('delegates to expenseRepository.getOrgExpenseSummary', async () => {
        const mockSummary = {
          pendingManagerApprovals: 5,
          pendingHrApprovals: 3,
          approved: 12,
          paid: 45,
          totalPendingReimbursementAmount: '24500.00',
          currency: 'INR',
          pendingReimbursementsByCurrency: [
            { currency: 'INR', amount: '24500.00' },
          ],
        };
        mockExpenseRepo.getOrgExpenseSummary.mockResolvedValue(mockSummary);

        const result = await service.getOrgExpenseSummary();
        expect(result).toEqual(mockSummary);
        expect(mockExpenseRepo.getOrgExpenseSummary).toHaveBeenCalledTimes(1);
      });

      it('blocks manager approval on RESIGNED/TERMINATED subordinate claims', async () => {
        const expense = baseExpenseDoc();
        mockExpenseRepo.findById.mockResolvedValueOnce(expense);
        mockEmployeeRepo.findByUserId.mockResolvedValueOnce(activeManager);
        mockEmployeeRepo.findById.mockResolvedValueOnce({
          ...activeEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
        });

        await expect(
          service.processManagerApproval(managerUserId, expense._id, {
            decision: ExpenseApprovalDecision.APPROVE,
          }),
        ).rejects.toMatchObject({
          statusCode: HttpStatus.FORBIDDEN,
          code: ErrorCode.FORBIDDEN,
        });
      });
    });

    describe('Lifecycle & Read/Download Hardening (Phase 7)', () => {
      const sampleReceiptDoc = baseExpenseDoc({
        receipt: {
          fileKey: 'hrms/employees/emp/expenses/invoice.pdf',
          fileName: 'invoice.pdf',
          mimeType: 'application/pdf',
          fileSize: 1024,
          uploadedAt: new Date('2026-11-20T10:00:00.000Z'),
        },
      });

      it('blocks PENDING_APPROVAL employees from reading claim details or signed receipt URLs', async () => {
        mockExpenseRepo.findById.mockResolvedValue(sampleReceiptDoc);
        mockEmployeeRepo.findByUserId.mockResolvedValue({
          ...activeEmployee,
          employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        });

        await expect(
          service.getExpenseById(employeeUserId, roleIds, sampleReceiptDoc._id),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

        await expect(
          service.getExpenseReceiptDownloadUrl(
            employeeUserId,
            roleIds,
            sampleReceiptDoc._id,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      });

      it('allows separated (RESIGNED) employees read-only own receipt download with safe Content-Disposition, but blocks cross-employee / manager / HR overrides and cancellation', async () => {
        mockExpenseRepo.findById.mockResolvedValue(sampleReceiptDoc);
        mockEmployeeRepo.findByUserId.mockResolvedValue({
          ...activeEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
        });
        mockAuthorizationService.hasPermissions.mockImplementation(
          (_r: Types.ObjectId[], perms: string[]) =>
            Promise.resolve(perms.includes(PermissionKeys.EXPENSES_VIEW_OWN)),
        );

        const signed = await service.getExpenseReceiptDownloadUrl(
          employeeUserId,
          roleIds,
          sampleReceiptDoc._id,
          { ipAddress: null, userAgent: null, requestId: 'req-1' },
        );
        expect(signed.fileName).toBe('invoice.pdf');
        expect(mockStorageService.getSignedDownloadUrl).toHaveBeenCalledWith(
          sampleReceiptDoc.receipt!.fileKey,
          300,
          'req-1',
          { originalFileName: 'invoice.pdf', disposition: 'attachment' },
        );

        // Resigned manager/HR holding broad permissions cannot access another employee claim
        const otherEmpClaim = baseExpenseDoc({
          employeeId: new Types.ObjectId(),
          reportingManagerId: employeeId,
        });
        mockExpenseRepo.findById.mockResolvedValue(otherEmpClaim);
        mockAuthorizationService.hasPermissions.mockResolvedValue(true);

        await expect(
          service.getExpenseById(employeeUserId, roleIds, otherEmpClaim._id),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

        // Resigned employee cannot cancel pending claim
        await expect(
          service.cancelMyExpense(employeeUserId, sampleReceiptDoc._id),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

        // Soft-deleted employee with org expense permissions cannot access claims or receipts via ID
        mockEmployeeRepo.findByUserId.mockResolvedValueOnce(null);
        mockEmployeeRepo.findSoftDeletedByUserId.mockResolvedValueOnce({
          _id: employeeId,
          deletedAt: new Date(),
        });
        await expect(
          service.getExpenseById(employeeUserId, roleIds, sampleReceiptDoc._id),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

        // PENDING_APPROVAL and unsupported statuses cannot call listMyExpenses directly
        for (const blockedStatus of [
          EmploymentStatus.PENDING_APPROVAL,
          'suspended' as EmploymentStatus,
        ]) {
          mockEmployeeRepo.findByUserId.mockResolvedValueOnce({
            ...activeEmployee,
            employmentStatus: blockedStatus,
          });
          await expect(
            service.listMyExpenses(employeeUserId, {}),
          ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
        }
      });

      it('enriches HR listExpenses and listHrPendingExpenses responses with batched employee and branch display info', async () => {
        const branchId = new Types.ObjectId();
        const doc = baseExpenseDoc({
          status: ExpenseStatus.PENDING_HR_APPROVAL,
        });
        mockExpenseRepo.findPaginated.mockResolvedValueOnce({
          data: [doc],
          meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
        });
        const findDisplayMock = jest.fn().mockResolvedValue(
          new Map([
            [
              doc.employeeId.toHexString(),
              {
                employeeCode: 'EMP/2026/01',
                employeeName: 'Ravi Kumar',
                branchId: branchId.toHexString(),
              },
            ],
          ]),
        );
        const findBranchesMock = jest
          .fn()
          .mockResolvedValue(new Map([[branchId.toHexString(), 'HQ Mumbai']]));
        const expenseRepoExt = mockExpenseRepo as unknown as {
          findEmployeeDisplayInfoByIds?: jest.Mock;
        };
        const branchRepoExt = mockBranchRepo as unknown as {
          findNamesByIds?: jest.Mock;
        };
        expenseRepoExt.findEmployeeDisplayInfoByIds = findDisplayMock;
        branchRepoExt.findNamesByIds = findBranchesMock;

        try {
          const res = await service.listExpenses({
            page: 1,
            limit: 20,
            status: ExpenseStatus.PENDING_HR_APPROVAL,
          });

          expect(res.data).toHaveLength(1);
          expect(res.data[0]).toMatchObject({
            id: doc._id.toHexString(),
            employeeCode: 'EMP/2026/01',
            employeeName: 'Ravi Kumar',
            branchId: branchId.toHexString(),
            branchName: 'HQ Mumbai',
          });
          expect(findDisplayMock).toHaveBeenCalledWith([doc.employeeId]);
          expect(findBranchesMock).toHaveBeenCalledWith([
            branchId.toHexString(),
          ]);
        } finally {
          delete expenseRepoExt.findEmployeeDisplayInfoByIds;
          delete branchRepoExt.findNamesByIds;
        }
      });

      it('enriches listManagerPendingExpenses and processManagerApproval in batch (no N+1) and blocks tampered employeeId', async () => {
        const branchId = new Types.ObjectId();
        const directReport2Id = new Types.ObjectId();
        const unrelatedEmpId = new Types.ObjectId();
        const doc1 = baseExpenseDoc({
          employeeId: employeeId,
          status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
        });
        const doc2 = baseExpenseDoc({
          employeeId: directReport2Id,
          status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
        });

        mockEmployeeRepo.findByUserId.mockResolvedValue(activeManager);
        mockExpenseRepo.findDirectReportEmployeeIds.mockResolvedValue([
          employeeId,
          directReport2Id,
        ]);
        mockExpenseRepo.findPaginated.mockResolvedValueOnce({
          data: [doc1, doc2],
          meta: { total: 2, page: 1, limit: 20, totalPages: 1 },
        });

        const findDisplayMock = jest.fn().mockResolvedValue(
          new Map([
            [
              employeeId.toHexString(),
              {
                employeeCode: 'ENG/2026/01',
                employeeName: 'Alice Verma',
                branchId: branchId.toHexString(),
              },
            ],
            [
              directReport2Id.toHexString(),
              {
                employeeCode: 'ENG/2026/02',
                employeeName: 'Bob Singh',
                branchId: branchId.toHexString(),
              },
            ],
          ]),
        );
        const findBranchesMock = jest
          .fn()
          .mockResolvedValue(
            new Map([[branchId.toHexString(), 'Pune Tech Park']]),
          );

        const expenseRepoExt = mockExpenseRepo as unknown as {
          findEmployeeDisplayInfoByIds?: jest.Mock;
        };
        const branchRepoExt = mockBranchRepo as unknown as {
          findNamesByIds?: jest.Mock;
        };
        expenseRepoExt.findEmployeeDisplayInfoByIds = findDisplayMock;
        branchRepoExt.findNamesByIds = findBranchesMock;

        try {
          const listRes = await service.listManagerPendingExpenses(
            managerUserId,
            { page: 1, limit: 20 },
          );
          expect(listRes.data).toHaveLength(2);
          expect(listRes.data[0]).toMatchObject({
            employeeCode: 'ENG/2026/01',
            employeeName: 'Alice Verma',
            branchId: branchId.toHexString(),
            branchName: 'Pune Tech Park',
          });
          expect(listRes.data[1]).toMatchObject({
            employeeCode: 'ENG/2026/02',
            employeeName: 'Bob Singh',
            branchId: branchId.toHexString(),
            branchName: 'Pune Tech Park',
          });
          // Strictly 1 batched employee query and 1 batched branch query regardless of row count
          expect(findDisplayMock).toHaveBeenCalledTimes(1);
          expect(findDisplayMock).toHaveBeenCalledWith([
            employeeId,
            directReport2Id,
          ]);
          expect(findBranchesMock).toHaveBeenCalledTimes(1);

          // Tampered unrelated employeeId rejected with 403
          await expect(
            service.listManagerPendingExpenses(managerUserId, {
              employeeId: unrelatedEmpId.toHexString(),
            }),
          ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

          // Manager approval response also includes batched employee & branch fields
          mockExpenseRepo.findById.mockResolvedValueOnce(doc1);
          mockEmployeeRepo.findById.mockResolvedValueOnce(activeEmployee);
          mockExpenseRepo.transitionStatusAtomically.mockResolvedValueOnce({
            ...doc1,
            status: ExpenseStatus.PENDING_HR_APPROVAL,
            __v: 1,
          });
          const approvedRes = await service.processManagerApproval(
            managerUserId,
            doc1._id,
            { decision: ExpenseApprovalDecision.APPROVE, remarks: 'OK' },
          );
          expect(approvedRes.status).toBe(ExpenseStatus.PENDING_HR_APPROVAL);
          expect(approvedRes).toMatchObject({
            employeeCode: 'ENG/2026/01',
            employeeName: 'Alice Verma',
            branchId: branchId.toHexString(),
            branchName: 'Pune Tech Park',
          });
        } finally {
          delete expenseRepoExt.findEmployeeDisplayInfoByIds;
          delete branchRepoExt.findNamesByIds;
        }
      });

      it('includes matched employee IDs in HR and Manager search filters and forwards sortBy/sortOrder to repository', async () => {
        const matchedId = new Types.ObjectId();
        const findBySearchMock = jest.fn().mockResolvedValue([matchedId]);
        const expenseRepoExt = mockExpenseRepo as unknown as {
          findEmployeeIdsBySearch?: jest.Mock;
        };
        expenseRepoExt.findEmployeeIdsBySearch = findBySearchMock;

        mockExpenseRepo.findPaginated.mockResolvedValue({
          data: [],
          meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
        });

        try {
          await service.listExpenses({
            page: 1,
            limit: 20,
            search: '  EMP/2026  ',
            sortBy: 'amount',
            sortOrder: 'asc',
          });

          expect(findBySearchMock).toHaveBeenCalledWith(
            '  EMP/2026  ',
            undefined,
          );
          const firstCall = mockExpenseRepo.findPaginated.mock.calls[0] as [
            { $or?: Array<{ employeeId?: { $in: Types.ObjectId[] } }> },
            number,
            number,
            { sortBy?: string; sortOrder?: string } | undefined,
          ];
          expect(firstCall[0].$or).toEqual(
            expect.arrayContaining([{ employeeId: { $in: [matchedId] } }]),
          );
          expect(firstCall[1]).toBe(1);
          expect(firstCall[2]).toBe(20);
          expect(firstCall[3]).toEqual({ sortBy: 'amount', sortOrder: 'asc' });

          mockEmployeeRepo.findByUserId.mockResolvedValue(activeManager);
          mockExpenseRepo.findDirectReportEmployeeIds.mockResolvedValue([
            employeeId,
          ]);
          await service.listManagerPendingExpenses(managerUserId, {
            search: 'Alice',
          });
          expect(findBySearchMock).toHaveBeenLastCalledWith('Alice', [
            employeeId,
          ]);
        } finally {
          delete expenseRepoExt.findEmployeeIdsBySearch;
        }
      });
    });
  });
});
