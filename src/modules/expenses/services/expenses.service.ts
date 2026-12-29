import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { ClientMetadata } from '../../../common/types/client-metadata.type';
import { toDecimal } from '../../../common/utils/financial-math.util';
import {
  getTrustedExtension,
  validateFileContent,
} from '../../../common/utils/file-signature.util';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { ATTENDANCE_CONSTANTS } from '../../attendance/constants/attendance.constant';
import { AttendanceCalculationUtil } from '../../attendance/utils/attendance-calculation.util';
import { AuthorizationService } from '../../authorization/authorization.service';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import {
  ActiveEmploymentStatuses,
  EmploymentStatus,
} from '../../employees/constants/employee.constant';
import {
  EmployeeLean,
  EmployeeRepository,
} from '../../employees/repositories/employee.repository';
import { decimal128ToString } from '../../payroll-calculations/constants/payroll-calculation.constant';
import { PayrollSettingsRepository } from '../../payroll-configuration/repositories/payroll-settings.repository';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import {
  FailedStorageOperation,
  FailedStorageOperationDocument,
  FailedStorageStatus,
  StorageOperationType,
} from '../../storage/schemas/failed-storage-operation.schema';
import { StorageService } from '../../storage/storage.service';
import { CrmNotificationsService } from '../../dashboard/services/crm-notifications.service';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';
import {
  EXPENSE_CONSTANTS,
  ExpenseApprovalDecision,
  ExpenseStatus,
  type ExpenseSortField,
  type ExpenseSortOrder,
} from '../constants/expense.constant';
import {
  CreateExpenseDto,
  ExpenseApprovalDecisionDto,
  ExpenseResponseDto,
  ListExpensesQueryDto,
  ListHrPendingExpensesQueryDto,
  ListManagerPendingExpensesQueryDto,
  ListMyExpensesQueryDto,
  ReimburseExpenseDto,
  UpdateExpenseDto,
} from '../dto/expense.dto';
import { ExpenseMapper } from '../mappers/expense.mapper';
import { ExpenseRepository } from '../repositories/expense.repository';
import {
  Expense,
  ExpenseLean,
  ExpenseReceiptMetadata,
} from '../schemas/expense.schema';

@Injectable()
export class ExpensesService {
  private readonly logger = new Logger(ExpensesService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly expenseRepository: ExpenseRepository,
    private readonly employeeRepository: EmployeeRepository,
    private readonly branchRepository: BranchRepository,
    private readonly payrollSettingsRepository: PayrollSettingsRepository,
    private readonly authorizationService: AuthorizationService,
    private readonly auditLogsService: AuditLogsService,
    private readonly storageService: StorageService,
    @InjectModel(FailedStorageOperation.name)
    private readonly failedStorageModel: Model<FailedStorageOperationDocument>,
    @Optional()
    private readonly crmNotificationsService?: CrmNotificationsService,
  ) {}

  async submitExpense(
    actorUserId: Types.ObjectId,
    dto: CreateExpenseDto,
    receiptFile?: Express.Multer.File,
    clientMetadata?: ClientMetadata,
  ): Promise<ExpenseResponseDto> {
    const employee = await this.requireEligibleEmployeeByUser(actorUserId);
    if (!employee.reportingManagerId) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot submit expense without an assigned reporting manager.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const expenseDate = await this.parseAndValidateExpenseDate(
      dto.expenseDate,
      employee,
    );
    const amountDec = this.parsePositiveMoney(dto.amount, 'amount');
    const currency = await this.resolveCurrency(dto.currency);

    let receipt: ExpenseReceiptMetadata | null = null;
    if (receiptFile) {
      receipt = await this.uploadReceiptFile(
        employee._id,
        receiptFile,
        clientMetadata?.requestId,
      );
    }

    let created: ExpenseLean;
    try {
      created = await this.runInTransaction(async (session) => {
        const saved = await this.expenseRepository.create(
          {
            employeeId: employee._id,
            reportingManagerId: employee.reportingManagerId ?? null,
            title: dto.title.trim(),
            category: dto.category,
            description: dto.description?.trim() || null,
            amount: Types.Decimal128.fromString(amountDec.toFixed(2)),
            currency,
            expenseDate,
            receipt,
            status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
            createdBy: actorUserId,
            updatedBy: actorUserId,
          },
          session,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId: actorUserId,
            action: AuditAction.EXPENSE_SUBMITTED,
            targetId: saved._id,
            targetModel: AuditTargetModel.EXPENSE,
            details: {
              employeeId: employee._id.toHexString(),
              reportingManagerId: employee.reportingManagerId
                ? employee.reportingManagerId.toHexString()
                : null,
              category: saved.category,
              amount: amountDec.toFixed(2),
              currency: saved.currency,
              expenseDate: expenseDate.toISOString().slice(0, 10),
              hasReceipt: Boolean(receipt),
            },
            ipAddress: clientMetadata?.ipAddress ?? null,
            userAgent: clientMetadata?.userAgent ?? null,
          },
          session,
        );

        return saved;
      });
    } catch (error: unknown) {
      if (receipt) {
        await this.compensatingDeleteStorageFile(
          receipt.fileKey,
          clientMetadata?.requestId,
        );
      }
      throw error;
    }

    if (this.crmNotificationsService && employee.reportingManagerId) {
      const approvers =
        await this.crmNotificationsService.resolveManagerAndApproverUserIds({
          reportingManagerEmployeeId: employee.reportingManagerId,
        });
      await this.crmNotificationsService.notifyManyUsersSafe(approvers, {
        actorUserId: actorUserId,
        category: NotificationCategory.EXPENSE_CLAIM,
        title: `Expense Claim Submitted (${created.category})`,
        message: `New expense claim (${created.category}) submitted for manager review.`,
        entityType: 'Expense',
        entityId: created._id,
        idempotencyKey: `exp:sub:${created._id.toString()}`,
      });
    }

    return ExpenseMapper.toResponse(created);
  }

  async listMyExpenses(
    actorUserId: Types.ObjectId,
    query: ListMyExpensesQueryDto,
  ): Promise<PaginatedResult<ExpenseResponseDto>> {
    const employee = await this.requireEmployeeProfileByUser(actorUserId);
    const filter = this.buildListFilter({
      ...query,
      employeeId: employee._id.toHexString(),
      status: query.status,
    });
    const sortOptions = this.extractSortOptions(query);

    const result = sortOptions
      ? await this.expenseRepository.findPaginated(
          filter,
          query.page ?? EXPENSE_CONSTANTS.DEFAULT_PAGE,
          this.clampLimit(query.limit),
          sortOptions,
        )
      : await this.expenseRepository.findPaginated(
          filter,
          query.page ?? EXPENSE_CONSTANTS.DEFAULT_PAGE,
          this.clampLimit(query.limit),
        );

    return {
      data: result.data.map((doc) => ExpenseMapper.toResponse(doc)),
      meta: result.meta,
    };
  }

  async getMyExpenseById(
    actorUserId: Types.ObjectId,
    expenseId: Types.ObjectId,
  ): Promise<ExpenseResponseDto> {
    const employee = await this.requireEmployeeProfileByUser(actorUserId);
    const expense = await this.requireExpense(expenseId);

    if (!expense.employeeId.equals(employee._id)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You are not authorized to access another employee’s expense claim.',
        HttpStatus.FORBIDDEN,
      );
    }

    return ExpenseMapper.toResponse(expense);
  }

  async updateMyExpense(
    actorUserId: Types.ObjectId,
    expenseId: Types.ObjectId,
    dto: UpdateExpenseDto,
    receiptFile?: Express.Multer.File,
    clientMetadata?: ClientMetadata,
  ): Promise<ExpenseResponseDto> {
    const employee = await this.requireEligibleEmployeeByUser(actorUserId);
    const existing = await this.requireExpense(expenseId);

    if (!existing.employeeId.equals(employee._id)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You are not authorized to update another employee’s expense claim.',
        HttpStatus.FORBIDDEN,
      );
    }

    if (existing.status !== ExpenseStatus.PENDING_MANAGER_APPROVAL) {
      throw new AppError(
        ErrorCode.CONCURRENT_MODIFICATION,
        `Cannot modify expense claim in '${existing.status}' status. Only claims pending manager approval can be edited.`,
        HttpStatus.CONFLICT,
      );
    }

    const hasUpdatableField =
      dto.title !== undefined ||
      dto.category !== undefined ||
      dto.amount !== undefined ||
      dto.currency !== undefined ||
      dto.expenseDate !== undefined ||
      dto.description !== undefined ||
      receiptFile !== undefined;

    if (!hasUpdatableField) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'At least one field or receipt must be provided to update the expense claim.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const updateFields: Partial<Expense> = {
      updatedBy: actorUserId,
      reportingManagerId: employee.reportingManagerId ?? null,
    };

    if (dto.title !== undefined) updateFields.title = dto.title.trim();
    if (dto.category !== undefined) updateFields.category = dto.category;
    if (dto.description !== undefined) {
      updateFields.description = dto.description.trim() || null;
    }
    if (dto.amount !== undefined) {
      const amountDec = this.parsePositiveMoney(dto.amount, 'amount');
      updateFields.amount = Types.Decimal128.fromString(amountDec.toFixed(2));
    }
    if (dto.currency !== undefined) {
      updateFields.currency = dto.currency;
    }
    if (dto.expenseDate !== undefined) {
      updateFields.expenseDate = await this.parseAndValidateExpenseDate(
        dto.expenseDate,
        employee,
      );
    }

    let newReceipt: ExpenseReceiptMetadata | null = null;
    const oldReceiptKey = existing.receipt?.fileKey ?? null;
    if (receiptFile) {
      newReceipt = await this.uploadReceiptFile(
        employee._id,
        receiptFile,
        clientMetadata?.requestId,
      );
      updateFields.receipt = newReceipt;
    }

    let updated: ExpenseLean;
    try {
      updated = await this.runInTransaction(async (session) => {
        const saved = await this.expenseRepository.updatePendingClaimAtomically(
          expenseId,
          employee._id,
          existing.__v,
          updateFields,
          session,
        );

        if (!saved) {
          throw new AppError(
            ErrorCode.CONCURRENT_MODIFICATION,
            'Expense claim was modified concurrently or is no longer eligible for editing.',
            HttpStatus.CONFLICT,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId: actorUserId,
            action: AuditAction.EXPENSE_UPDATED,
            targetId: saved._id,
            targetModel: AuditTargetModel.EXPENSE,
            details: {
              employeeId: employee._id.toHexString(),
              updatedFields: Object.keys(updateFields),
              version: saved.__v,
            },
            ipAddress: clientMetadata?.ipAddress ?? null,
            userAgent: clientMetadata?.userAgent ?? null,
          },
          session,
        );

        return saved;
      });
    } catch (error: unknown) {
      if (newReceipt) {
        await this.compensatingDeleteStorageFile(
          newReceipt.fileKey,
          clientMetadata?.requestId,
        );
      }
      throw error;
    }

    if (newReceipt && oldReceiptKey && oldReceiptKey !== newReceipt.fileKey) {
      await this.compensatingDeleteStorageFile(
        oldReceiptKey,
        clientMetadata?.requestId,
      );
    }

    return ExpenseMapper.toResponse(updated);
  }

  async cancelMyExpense(
    actorUserId: Types.ObjectId,
    expenseId: Types.ObjectId,
    clientMetadata?: ClientMetadata,
  ): Promise<void> {
    const employee = await this.requireEligibleEmployeeByUser(actorUserId);
    const existing = await this.requireExpense(expenseId);

    if (!existing.employeeId.equals(employee._id)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You are not authorized to cancel another employee’s expense claim.',
        HttpStatus.FORBIDDEN,
      );
    }

    if (existing.status !== ExpenseStatus.PENDING_MANAGER_APPROVAL) {
      throw new AppError(
        ErrorCode.CONCURRENT_MODIFICATION,
        `Cannot cancel expense claim in '${existing.status}' status. Only claims pending manager approval can be cancelled.`,
        HttpStatus.CONFLICT,
      );
    }

    await this.runInTransaction(async (session) => {
      const deleted = await this.expenseRepository.softDeletePendingAtomically(
        expenseId,
        employee._id,
        actorUserId,
        existing.__v,
        session,
      );

      if (!deleted) {
        throw new AppError(
          ErrorCode.CONCURRENT_MODIFICATION,
          'Expense claim was modified concurrently or is no longer eligible for cancellation.',
          HttpStatus.CONFLICT,
        );
      }

      await this.auditLogsService.createAuditLog(
        {
          actorId: actorUserId,
          action: AuditAction.EXPENSE_CANCELLED,
          targetId: deleted._id,
          targetModel: AuditTargetModel.EXPENSE,
          details: {
            employeeId: employee._id.toHexString(),
            previousStatus: existing.status,
          },
          ipAddress: clientMetadata?.ipAddress ?? null,
          userAgent: clientMetadata?.userAgent ?? null,
        },
        session,
      );
    });

    if (existing.receipt?.fileKey) {
      await this.compensatingDeleteStorageFile(
        existing.receipt.fileKey,
        clientMetadata?.requestId,
      );
    }

    if (this.crmNotificationsService && existing.reportingManagerId) {
      const approvers =
        await this.crmNotificationsService.resolveManagerAndApproverUserIds({
          reportingManagerEmployeeId: existing.reportingManagerId,
        });
      await this.crmNotificationsService.notifyManyUsersSafe(approvers, {
        actorUserId,
        category: NotificationCategory.EXPENSE_CLAIM,
        title: `Expense Claim Cancelled (${existing.category})`,
        message: `A pending expense claim (${existing.category}) was cancelled by the employee.`,
        entityType: 'Expense',
        entityId: existing._id,
        idempotencyKey: `exp:cancel:${existing._id.toString()}`,
      });
    }
  }

  async listManagerPendingExpenses(
    actorUserId: Types.ObjectId,
    query: ListManagerPendingExpensesQueryDto,
  ): Promise<PaginatedResult<ExpenseResponseDto>> {
    const managerEmployee =
      await this.requireEligibleEmployeeByUser(actorUserId);
    const directReportIds =
      await this.expenseRepository.findDirectReportEmployeeIds(
        managerEmployee._id,
      );

    const page = query.page ?? EXPENSE_CONSTANTS.DEFAULT_PAGE;
    const limit = this.clampLimit(query.limit);

    if (directReportIds.length === 0) {
      return {
        data: [],
        meta: {
          page,
          limit,
          total: 0,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: page > 1,
        },
      };
    }

    let allowedEmployeeIds = directReportIds;
    if (query.employeeId) {
      const requestedId = new Types.ObjectId(query.employeeId);
      const isDirectReport = directReportIds.some((id) =>
        id.equals(requestedId),
      );
      if (!isDirectReport) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'You can only view pending expense claims for your direct reports.',
          HttpStatus.FORBIDDEN,
        );
      }
      allowedEmployeeIds = [requestedId];
    }

    const filter = await this.buildListFilterWithEmployeeSearch(
      {
        category: query.category,
        startDate: query.startDate,
        endDate: query.endDate,
        search: query.search,
        status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
      },
      allowedEmployeeIds,
    );
    filter.employeeId = { $in: allowedEmployeeIds };
    const sortOptions = this.extractSortOptions(query);

    const result = sortOptions
      ? await this.expenseRepository.findPaginated(
          filter,
          page,
          limit,
          sortOptions,
        )
      : await this.expenseRepository.findPaginated(filter, page, limit);

    return {
      data: await this.mapExpensesWithEmployeeContext(result.data),
      meta: result.meta,
    };
  }

  async processManagerApproval(
    actorUserId: Types.ObjectId,
    expenseId: Types.ObjectId,
    dto: ExpenseApprovalDecisionDto,
    clientMetadata?: ClientMetadata,
  ): Promise<ExpenseResponseDto> {
    const managerEmployee =
      await this.requireEligibleEmployeeByUser(actorUserId);
    const expense = await this.requireExpense(expenseId);

    if (expense.employeeId.equals(managerEmployee._id)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Employees cannot approve or reject their own expense claims.',
        HttpStatus.FORBIDDEN,
      );
    }

    const claimEmployee = await this.employeeRepository.findById(
      expense.employeeId,
    );
    if (!claimEmployee || claimEmployee.deletedAt != null) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Expense claim employee profile not found.',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!ActiveEmploymentStatuses.includes(claimEmployee.employmentStatus)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Manager approval is only permitted for active direct reports. Separated or pending-approval employee claims remain preserved for HR review.',
        HttpStatus.FORBIDDEN,
      );
    }

    // Authoritative check against live reportingManagerId prevents removed managers from approving reassigned employees
    if (
      !claimEmployee.reportingManagerId ||
      !claimEmployee.reportingManagerId.equals(managerEmployee._id)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only the employee’s assigned reporting manager can approve or reject this claim.',
        HttpStatus.FORBIDDEN,
      );
    }

    if (expense.status !== ExpenseStatus.PENDING_MANAGER_APPROVAL) {
      throw new AppError(
        ErrorCode.CONCURRENT_MODIFICATION,
        `Cannot process manager decision: claim is currently in '${expense.status}' status.`,
        HttpStatus.CONFLICT,
      );
    }

    const decision = dto.decision;
    const reason =
      decision === ExpenseApprovalDecision.REJECT
        ? this.requireValidRejectionReason(dto.reason)
        : null;
    const now = new Date();
    const toStatus =
      decision === ExpenseApprovalDecision.APPROVE
        ? ExpenseStatus.PENDING_HR_APPROVAL
        : ExpenseStatus.REJECTED;

    const setFields: Record<string, unknown> = {
      updatedBy: actorUserId,
      reportingManagerId: claimEmployee.reportingManagerId,
    };

    if (decision === ExpenseApprovalDecision.APPROVE) {
      setFields.managerApproval = {
        actionBy: actorUserId,
        actionAt: now,
        remarks: dto.remarks?.trim() || null,
      };
    } else {
      setFields.rejection = {
        rejectedBy: actorUserId,
        rejectedAt: now,
        stage: 'MANAGER',
        reason,
      };
    }

    const updated = await this.runInTransaction(async (session) => {
      const transitioned =
        await this.expenseRepository.transitionStatusAtomically(
          {
            id: expenseId,
            fromStatus: ExpenseStatus.PENDING_MANAGER_APPROVAL,
            toStatus,
            expectedVersion: expense.__v,
            setFields,
          },
          session,
        );

      if (!transitioned) {
        throw new AppError(
          ErrorCode.CONCURRENT_MODIFICATION,
          'Expense claim was already processed or modified concurrently.',
          HttpStatus.CONFLICT,
        );
      }

      await this.auditLogsService.createAuditLog(
        {
          actorId: actorUserId,
          action:
            decision === ExpenseApprovalDecision.APPROVE
              ? AuditAction.EXPENSE_MANAGER_APPROVED
              : AuditAction.EXPENSE_MANAGER_REJECTED,
          targetId: transitioned._id,
          targetModel: AuditTargetModel.EXPENSE,
          details: {
            employeeId: transitioned.employeeId.toHexString(),
            managerEmployeeId: managerEmployee._id.toHexString(),
            fromStatus: ExpenseStatus.PENDING_MANAGER_APPROVAL,
            toStatus,
            ...(reason ? { reason } : {}),
            ...(dto.remarks ? { remarks: dto.remarks.trim() } : {}),
          },
          ipAddress: clientMetadata?.ipAddress ?? null,
          userAgent: clientMetadata?.userAgent ?? null,
        },
        session,
      );

      return transitioned;
    });

    if (this.crmNotificationsService) {
      await this.crmNotificationsService.notifyUserSafe({
        recipientUserId: claimEmployee.userId,
        actorUserId: actorUserId,
        category: NotificationCategory.EXPENSE_CLAIM,
        title:
          decision === ExpenseApprovalDecision.APPROVE
            ? `Expense Approved by Manager (${updated.category})`
            : `Expense Rejected by Manager (${updated.category})`,
        message:
          decision === ExpenseApprovalDecision.APPROVE
            ? `Your expense claim (${updated.category}) passed manager review and is awaiting HR approval.`
            : `Your expense claim (${updated.category}) was rejected during manager review.`,
        entityType: 'Expense',
        entityId: updated._id,
        idempotencyKey: `exp:mgr:${decision.toLowerCase()}:emp:${updated._id.toString()}`,
      });

      if (decision === ExpenseApprovalDecision.APPROVE) {
        const hrApprovers =
          await this.crmNotificationsService.resolveActiveUserIdsByPermissions([
            PermissionKeys.EXPENSES_HR_APPROVE,
          ]);
        await this.crmNotificationsService.notifyManyUsersSafe(hrApprovers, {
          actorUserId,
          category: NotificationCategory.EXPENSE_CLAIM,
          title: `Expense Claim Awaiting HR Review (${updated.category})`,
          message: `An expense claim (${updated.category}) requires HR approval.`,
          entityType: 'Expense',
          entityId: updated._id,
          idempotencyKey: `exp:mgr-app:hr:${updated._id.toString()}`,
        });
      }
    }

    return (await this.mapExpensesWithEmployeeContext([updated]))[0];
  }

  async listHrPendingExpenses(
    query: ListHrPendingExpensesQueryDto,
  ): Promise<PaginatedResult<ExpenseResponseDto>> {
    const filter = await this.buildListFilterWithEmployeeSearch({
      ...query,
      status: ExpenseStatus.PENDING_HR_APPROVAL,
    });
    const sortOptions = this.extractSortOptions(query);

    const result = sortOptions
      ? await this.expenseRepository.findPaginated(
          filter,
          query.page ?? EXPENSE_CONSTANTS.DEFAULT_PAGE,
          this.clampLimit(query.limit),
          sortOptions,
        )
      : await this.expenseRepository.findPaginated(
          filter,
          query.page ?? EXPENSE_CONSTANTS.DEFAULT_PAGE,
          this.clampLimit(query.limit),
        );

    return {
      data: await this.mapExpensesWithEmployeeContext(result.data),
      meta: result.meta,
    };
  }

  async processHrApproval(
    actorUserId: Types.ObjectId,
    expenseId: Types.ObjectId,
    dto: ExpenseApprovalDecisionDto,
    clientMetadata?: ClientMetadata,
  ): Promise<ExpenseResponseDto> {
    const expense = await this.requireExpense(expenseId);
    await this.assertNotSelfAction(actorUserId, expense.employeeId, 'approve');

    const claimEmployee = await this.employeeRepository.findById(
      expense.employeeId,
    );
    if (!claimEmployee || claimEmployee.deletedAt != null) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Expense claim employee profile not found.',
        HttpStatus.NOT_FOUND,
      );
    }

    if (expense.status !== ExpenseStatus.PENDING_HR_APPROVAL) {
      throw new AppError(
        ErrorCode.CONCURRENT_MODIFICATION,
        `Cannot process HR decision: claim must be in '${ExpenseStatus.PENDING_HR_APPROVAL}' status (current: '${expense.status}').`,
        HttpStatus.CONFLICT,
      );
    }

    const decision = dto.decision;
    const reason =
      decision === ExpenseApprovalDecision.REJECT
        ? this.requireValidRejectionReason(dto.reason)
        : null;
    const now = new Date();
    const toStatus =
      decision === ExpenseApprovalDecision.APPROVE
        ? ExpenseStatus.APPROVED
        : ExpenseStatus.REJECTED;

    const setFields: Record<string, unknown> = {
      updatedBy: actorUserId,
    };
    if (decision === ExpenseApprovalDecision.APPROVE) {
      setFields.hrApproval = {
        actionBy: actorUserId,
        actionAt: now,
        remarks: dto.remarks?.trim() || null,
      };
    } else {
      setFields.rejection = {
        rejectedBy: actorUserId,
        rejectedAt: now,
        stage: 'HR',
        reason,
      };
    }

    const updated = await this.runInTransaction(async (session) => {
      const transitioned =
        await this.expenseRepository.transitionStatusAtomically(
          {
            id: expenseId,
            fromStatus: ExpenseStatus.PENDING_HR_APPROVAL,
            toStatus,
            expectedVersion: expense.__v,
            setFields,
          },
          session,
        );

      if (!transitioned) {
        throw new AppError(
          ErrorCode.CONCURRENT_MODIFICATION,
          'Expense claim was already processed by HR or modified concurrently.',
          HttpStatus.CONFLICT,
        );
      }

      await this.auditLogsService.createAuditLog(
        {
          actorId: actorUserId,
          action:
            decision === ExpenseApprovalDecision.APPROVE
              ? AuditAction.EXPENSE_HR_APPROVED
              : AuditAction.EXPENSE_HR_REJECTED,
          targetId: transitioned._id,
          targetModel: AuditTargetModel.EXPENSE,
          details: {
            employeeId: transitioned.employeeId.toHexString(),
            fromStatus: ExpenseStatus.PENDING_HR_APPROVAL,
            toStatus,
            ...(reason ? { reason } : {}),
            ...(dto.remarks ? { remarks: dto.remarks.trim() } : {}),
          },
          ipAddress: clientMetadata?.ipAddress ?? null,
          userAgent: clientMetadata?.userAgent ?? null,
        },
        session,
      );

      return transitioned;
    });

    if (this.crmNotificationsService) {
      await this.crmNotificationsService.notifyUserSafe({
        recipientUserId: claimEmployee.userId,
        actorUserId,
        category: NotificationCategory.EXPENSE_CLAIM,
        title:
          decision === ExpenseApprovalDecision.APPROVE
            ? `Expense Approved by HR (${updated.category})`
            : `Expense Rejected by HR (${updated.category})`,
        message:
          decision === ExpenseApprovalDecision.APPROVE
            ? `Your expense claim (${updated.category}) received final HR approval.`
            : `Your expense claim (${updated.category}) was rejected during HR review.`,
        entityType: 'Expense',
        entityId: updated._id,
        idempotencyKey: `exp:hr:${decision.toLowerCase()}:emp:${updated._id.toString()}`,
      });

      if (decision === ExpenseApprovalDecision.APPROVE) {
        const financeUsers =
          await this.crmNotificationsService.resolveActiveUserIdsByPermissions([
            PermissionKeys.EXPENSES_REIMBURSE,
          ]);
        await this.crmNotificationsService.notifyManyUsersSafe(financeUsers, {
          actorUserId,
          category: NotificationCategory.EXPENSE_CLAIM,
          title: `Expense Ready for Reimbursement (${updated.category})`,
          message: `Approved expense claim (${updated.category}) is queued for reimbursement.`,
          entityType: 'Expense',
          entityId: updated._id,
          idempotencyKey: `exp:hr-app:fin:${updated._id.toString()}`,
        });
      }
    }

    return (await this.mapExpensesWithEmployeeContext([updated]))[0];
  }

  async markReimbursed(
    actorUserId: Types.ObjectId,
    expenseId: Types.ObjectId,
    dto: ReimburseExpenseDto,
    clientMetadata?: ClientMetadata,
  ): Promise<ExpenseResponseDto> {
    const expense = await this.requireExpense(expenseId);
    await this.assertNotSelfAction(
      actorUserId,
      expense.employeeId,
      'reimburse',
    );

    if (expense.status !== ExpenseStatus.APPROVED) {
      throw new AppError(
        ErrorCode.CONCURRENT_MODIFICATION,
        `Cannot mark reimbursement as PAID: claim must be in '${ExpenseStatus.APPROVED}' status (current: '${expense.status}').`,
        HttpStatus.CONFLICT,
      );
    }

    const approvedAmountDec = toDecimal(decimal128ToString(expense.amount));
    const paidAmountDec = this.parsePositiveMoney(dto.paidAmount, 'paidAmount');

    if (!paidAmountDec.equals(approvedAmountDec)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Paid amount (${paidAmountDec.toFixed(2)}) must exactly equal approved claim amount (${approvedAmountDec.toFixed(2)}). Partial or excess reimbursement is not supported.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const paymentReference = dto.paymentReference?.trim() ?? '';
    if (!paymentReference) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Payment reference is required for reimbursement.',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (
      paymentReference.length > EXPENSE_CONSTANTS.PAYMENT_REFERENCE_MAX_LENGTH
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Payment reference cannot exceed ${EXPENSE_CONSTANTS.PAYMENT_REFERENCE_MAX_LENGTH} characters.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!dto.reimbursementDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Reimbursement date is required.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    const reimbursementDate = this.parseUtcDateOnly(
      dto.reimbursementDate,
      'reimbursementDate',
    );

    const todayStr = now.toISOString().slice(0, 10);
    const reimbStr = reimbursementDate.toISOString().slice(0, 10);
    const expenseStr =
      expense.expenseDate instanceof Date
        ? expense.expenseDate.toISOString().slice(0, 10)
        : String(expense.expenseDate).slice(0, 10);

    if (reimbStr > todayStr) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Reimbursement date cannot be in the future.',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (reimbStr < expenseStr) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Reimbursement date (${reimbStr}) cannot be earlier than expense date (${expenseStr}).`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const updated = await this.runInTransaction(async (session) => {
      const transitioned =
        await this.expenseRepository.transitionStatusAtomically(
          {
            id: expenseId,
            fromStatus: ExpenseStatus.APPROVED,
            toStatus: ExpenseStatus.PAID,
            expectedVersion: expense.__v,
            setFields: {
              updatedBy: actorUserId,
              reimbursement: {
                reimbursedBy: actorUserId,
                reimbursedAt: now,
                reimbursementDate,
                paidAmount: Types.Decimal128.fromString(
                  paidAmountDec.toFixed(2),
                ),
                paymentReference,
                remarks: dto.remarks?.trim() || null,
              },
            },
          },
          session,
        );

      if (!transitioned) {
        throw new AppError(
          ErrorCode.CONCURRENT_MODIFICATION,
          'Expense claim was already reimbursed or modified concurrently.',
          HttpStatus.CONFLICT,
        );
      }

      await this.auditLogsService.createAuditLog(
        {
          actorId: actorUserId,
          action: AuditAction.EXPENSE_REIMBURSED,
          targetId: transitioned._id,
          targetModel: AuditTargetModel.EXPENSE,
          details: {
            employeeId: transitioned.employeeId.toHexString(),
            approvedAmount: approvedAmountDec.toFixed(2),
            paidAmount: paidAmountDec.toFixed(2),
            currency: transitioned.currency,
            reimbursementDate: reimbStr,
            paymentReference,
          },
          ipAddress: clientMetadata?.ipAddress ?? null,
          userAgent: clientMetadata?.userAgent ?? null,
        },
        session,
      );

      return transitioned;
    });

    if (this.crmNotificationsService) {
      const empMap = await this.crmNotificationsService.resolveEmployeeUserIds([
        updated.employeeId,
      ]);
      const empUserId = empMap.get(updated.employeeId.toString());
      if (empUserId) {
        await this.crmNotificationsService.notifyUserSafe({
          recipientUserId: empUserId,
          actorUserId,
          category: NotificationCategory.EXPENSE_CLAIM,
          title: `Expense Reimbursed (${updated.category})`,
          message: `Your expense claim (${updated.category}) reimbursement status is now PAID.`,
          entityType: 'Expense',
          entityId: updated._id,
          idempotencyKey: `exp:paid:emp:${updated._id.toString()}`,
        });
      }
    }

    return (await this.mapExpensesWithEmployeeContext([updated]))[0];
  }

  async listExpenses(
    query: ListExpensesQueryDto,
  ): Promise<PaginatedResult<ExpenseResponseDto>> {
    const filter = await this.buildListFilterWithEmployeeSearch(query);
    const sortOptions = this.extractSortOptions(query);
    const result = sortOptions
      ? await this.expenseRepository.findPaginated(
          filter,
          query.page ?? EXPENSE_CONSTANTS.DEFAULT_PAGE,
          this.clampLimit(query.limit),
          sortOptions,
        )
      : await this.expenseRepository.findPaginated(
          filter,
          query.page ?? EXPENSE_CONSTANTS.DEFAULT_PAGE,
          this.clampLimit(query.limit),
        );

    return {
      data: await this.mapExpensesWithEmployeeContext(result.data),
      meta: result.meta,
    };
  }

  async getExpenseById(
    actorUserId: Types.ObjectId,
    roleIds: Types.ObjectId[],
    expenseId: Types.ObjectId,
  ): Promise<ExpenseResponseDto> {
    const expense = await this.requireExpense(expenseId);
    await this.authorizeExpenseReadAccess(actorUserId, roleIds, expense);
    return (await this.mapExpensesWithEmployeeContext([expense]))[0];
  }

  private async mapExpensesWithEmployeeContext(
    docs: ExpenseLean[],
  ): Promise<ExpenseResponseDto[]> {
    if (docs.length === 0) {
      return [];
    }
    if (
      typeof this.expenseRepository.findEmployeeDisplayInfoByIds !== 'function'
    ) {
      return docs.map((doc) => ExpenseMapper.toResponse(doc));
    }

    const employeeIds = docs.map((doc) => doc.employeeId);
    const employeeInfoMap =
      await this.expenseRepository.findEmployeeDisplayInfoByIds(employeeIds);

    const branchIds = Array.from(employeeInfoMap.values())
      .map((info) => info.branchId)
      .filter((id): id is string => Boolean(id));
    const branchNameMap =
      branchIds.length > 0 &&
      typeof this.branchRepository?.findNamesByIds === 'function'
        ? await this.branchRepository.findNamesByIds(branchIds)
        : new Map<string, string>();

    return docs.map((doc) => {
      const empInfo = employeeInfoMap.get(doc.employeeId.toHexString());
      if (!empInfo) {
        return ExpenseMapper.toResponse(doc);
      }
      return ExpenseMapper.toResponse(doc, {
        employeeCode: empInfo.employeeCode,
        employeeName: empInfo.employeeName,
        branchId: empInfo.branchId,
        branchName: empInfo.branchId
          ? (branchNameMap.get(empInfo.branchId) ?? null)
          : null,
      });
    });
  }

  async getExpenseReceiptDownloadUrl(
    actorUserId: Types.ObjectId,
    roleIds: Types.ObjectId[],
    expenseId: Types.ObjectId,
    clientMetadata?: ClientMetadata,
  ): Promise<{
    url: string;
    fileName: string;
    mimeType: string;
    fileSize: number;
  }> {
    const expense = await this.requireExpense(expenseId);
    await this.authorizeExpenseReadAccess(actorUserId, roleIds, expense);

    if (!expense.receipt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'No receipt attachment exists for this expense claim.',
        HttpStatus.NOT_FOUND,
      );
    }

    const url = await this.storageService.getSignedDownloadUrl(
      expense.receipt.fileKey,
      300,
      clientMetadata?.requestId,
      {
        originalFileName: expense.receipt.fileName,
        disposition: 'attachment',
      },
    );

    return {
      url,
      fileName: expense.receipt.fileName,
      mimeType: expense.receipt.mimeType,
      fileSize: expense.receipt.fileSize,
    };
  }

  private async authorizeExpenseReadAccess(
    actorUserId: Types.ObjectId,
    roleIds: Types.ObjectId[],
    expense: ExpenseLean,
  ): Promise<void> {
    const actingEmployee =
      await this.employeeRepository.findByUserId(actorUserId);

    if (!actingEmployee) {
      const deletedEmployee =
        typeof this.employeeRepository.findSoftDeletedByUserId === 'function'
          ? await this.employeeRepository.findSoftDeletedByUserId(actorUserId)
          : null;
      if (deletedEmployee) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Expense access is not permitted because your linked employee record has been deleted.',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    if (
      actingEmployee?.employmentStatus === EmploymentStatus.PENDING_APPROVAL
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Employees pending onboarding approval cannot access expense claims.',
        HttpStatus.FORBIDDEN,
      );
    }

    const isSeparated = Boolean(
      actingEmployee &&
      (actingEmployee.employmentStatus === EmploymentStatus.RESIGNED ||
        actingEmployee.employmentStatus === EmploymentStatus.TERMINATED),
    );
    const isOperational =
      !actingEmployee ||
      ActiveEmploymentStatuses.includes(actingEmployee.employmentStatus);

    let hasOrgView = false;
    let hasHrApprove = false;
    let hasReimburse = false;
    let hasManagerApprove = false;
    let hasOwnView = false;

    if (
      typeof this.authorizationService.resolveUserAuthContext === 'function'
    ) {
      const authCtx =
        await this.authorizationService.resolveUserAuthContext(roleIds);
      const isSuperAdmin = authCtx.permissions.includes('*');
      const permSet = new Set(authCtx.permissions);
      hasOrgView = isSuperAdmin || permSet.has(PermissionKeys.EXPENSES_VIEW);
      hasHrApprove =
        isSuperAdmin || permSet.has(PermissionKeys.EXPENSES_HR_APPROVE);
      hasReimburse =
        isSuperAdmin || permSet.has(PermissionKeys.EXPENSES_REIMBURSE);
      hasManagerApprove =
        isSuperAdmin || permSet.has(PermissionKeys.EXPENSES_MANAGER_APPROVE);
      hasOwnView =
        isSuperAdmin || permSet.has(PermissionKeys.EXPENSES_VIEW_OWN);
    } else {
      [hasOrgView, hasHrApprove, hasReimburse, hasManagerApprove, hasOwnView] =
        await Promise.all([
          this.authorizationService.hasPermissions(roleIds, [
            PermissionKeys.EXPENSES_VIEW,
          ]),
          this.authorizationService.hasPermissions(roleIds, [
            PermissionKeys.EXPENSES_HR_APPROVE,
          ]),
          this.authorizationService.hasPermissions(roleIds, [
            PermissionKeys.EXPENSES_REIMBURSE,
          ]),
          this.authorizationService.hasPermissions(roleIds, [
            PermissionKeys.EXPENSES_MANAGER_APPROVE,
          ]),
          this.authorizationService.hasPermissions(roleIds, [
            PermissionKeys.EXPENSES_VIEW_OWN,
          ]),
        ]);
    }

    if (isOperational && (hasOrgView || hasHrApprove || hasReimburse)) {
      return;
    }

    if (actingEmployee) {
      if (
        (isOperational || isSeparated) &&
        hasOwnView &&
        expense.employeeId.equals(actingEmployee._id)
      ) {
        return;
      }

      if (isOperational && hasManagerApprove) {
        const claimEmployee = await this.employeeRepository.findById(
          expense.employeeId,
        );
        if (
          claimEmployee?.reportingManagerId &&
          claimEmployee.reportingManagerId.equals(actingEmployee._id)
        ) {
          return;
        }
      }
    }

    throw new AppError(
      ErrorCode.FORBIDDEN,
      'You are not authorized to access this expense claim.',
      HttpStatus.FORBIDDEN,
    );
  }

  private async requireExpense(
    expenseId: Types.ObjectId,
  ): Promise<ExpenseLean> {
    const doc = await this.expenseRepository.findById(expenseId);
    if (!doc) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Expense claim not found.',
        HttpStatus.NOT_FOUND,
      );
    }
    return doc;
  }

  private async requireEmployeeProfileByUser(
    actorUserId: Types.ObjectId,
  ): Promise<EmployeeLean> {
    const employee = await this.employeeRepository.findByUserId(actorUserId);
    if (!employee || employee.deletedAt != null) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Authenticated user is not linked to an active employee profile.',
        HttpStatus.FORBIDDEN,
      );
    }
    const isReadableStatus =
      ActiveEmploymentStatuses.includes(employee.employmentStatus) ||
      employee.employmentStatus === EmploymentStatus.RESIGNED ||
      employee.employmentStatus === EmploymentStatus.TERMINATED;
    if (!isReadableStatus) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Employees with status '${employee.employmentStatus}' cannot access expense claims.`,
        HttpStatus.FORBIDDEN,
      );
    }
    return employee;
  }

  private async requireEligibleEmployeeByUser(
    actorUserId: Types.ObjectId,
  ): Promise<EmployeeLean> {
    const employee = await this.requireEmployeeProfileByUser(actorUserId);
    if (!ActiveEmploymentStatuses.includes(employee.employmentStatus)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Employees with status '${employee.employmentStatus}' cannot submit or process expense claims.`,
        HttpStatus.FORBIDDEN,
      );
    }
    return employee;
  }

  private async assertNotSelfAction(
    actorUserId: Types.ObjectId,
    claimEmployeeId: Types.ObjectId,
    verb: 'approve' | 'reimburse',
  ): Promise<void> {
    const actingEmployee =
      await this.employeeRepository.findByUserId(actorUserId);

    if (!actingEmployee) {
      const deletedEmployee =
        typeof this.employeeRepository.findSoftDeletedByUserId === 'function'
          ? await this.employeeRepository.findSoftDeletedByUserId(actorUserId)
          : null;
      if (deletedEmployee) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Expense access is not permitted because your linked employee record has been deleted.',
          HttpStatus.FORBIDDEN,
        );
      }
    }
    if (actingEmployee && actingEmployee._id.equals(claimEmployeeId)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Employees cannot ${verb} their own expense claims.`,
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private parsePositiveMoney(
    rawAmount: number,
    fieldName: string,
  ): ReturnType<typeof toDecimal> {
    if (typeof rawAmount !== 'number' || !Number.isFinite(rawAmount)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Invalid monetary value for '${fieldName}'.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    const dec = toDecimal(rawAmount);
    if (
      dec.lessThan(EXPENSE_CONSTANTS.MIN_AMOUNT) ||
      dec.greaterThan(EXPENSE_CONSTANTS.MAX_AMOUNT)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `'${fieldName}' must be between ${EXPENSE_CONSTANTS.MIN_AMOUNT} and ${EXPENSE_CONSTANTS.MAX_AMOUNT}.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    if ((dec.decimalPlaces() ?? 0) > 2) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `'${fieldName}' can have at most 2 decimal places.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    return dec;
  }

  private parseUtcDateOnly(rawDate: string, fieldName: string): Date {
    const trimmed = String(rawDate).trim();
    const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (!ymdMatch) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Invalid date format for '${fieldName}'. Expected YYYY-MM-DD.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    const ymd = `${ymdMatch[1]}-${ymdMatch[2]}-${ymdMatch[3]}`;
    const parsed = new Date(`${ymd}T00:00:00.000Z`);
    if (isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== ymd) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Invalid calendar date for '${fieldName}'.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    return parsed;
  }

  private async resolveEmployeeTimezone(
    employee: EmployeeLean,
  ): Promise<string> {
    if (employee.branchId) {
      const branch = await this.branchRepository.findById(employee.branchId);
      const tz = branch?.timezone?.trim();
      if (tz) {
        return tz;
      }
    }
    return ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;
  }

  private async parseAndValidateExpenseDate(
    rawDate: string,
    employee: EmployeeLean,
  ): Promise<Date> {
    const parsed = this.parseUtcDateOnly(rawDate, 'expenseDate');
    const ymd = parsed.toISOString().slice(0, 10);
    const branchTimezone = await this.resolveEmployeeTimezone(employee);
    let todayYmd: string;
    try {
      todayYmd = AttendanceCalculationUtil.getAttendanceDateString(
        new Date(),
        branchTimezone,
      );
    } catch {
      todayYmd = AttendanceCalculationUtil.getAttendanceDateString(
        new Date(),
        ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE,
      );
    }

    if (ymd > todayYmd) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Expense date cannot be in the future.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const [todayYear, todayMonth, todayDay] = todayYmd.split('-').map(Number);
    const cutoffUtc = new Date(Date.UTC(todayYear, todayMonth - 1, todayDay));
    cutoffUtc.setUTCDate(
      cutoffUtc.getUTCDate() - EXPENSE_CONSTANTS.MAX_SUBMISSION_AGE_DAYS,
    );
    const cutoffYmd = cutoffUtc.toISOString().slice(0, 10);

    if (ymd < cutoffYmd) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Expense date cannot be older than 90 days.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (employee.dateOfJoining) {
      const joiningYmd =
        employee.dateOfJoining instanceof Date
          ? employee.dateOfJoining.toISOString().slice(0, 10)
          : String(employee.dateOfJoining).slice(0, 10);
      if (ymd < joiningYmd) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Expense date cannot be earlier than employee date of joining (${joiningYmd}).`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    if (employee.lastWorkingDate) {
      const lastWorkingYmd =
        employee.lastWorkingDate instanceof Date
          ? employee.lastWorkingDate.toISOString().slice(0, 10)
          : String(employee.lastWorkingDate).slice(0, 10);
      if (ymd > lastWorkingYmd) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Expense date cannot be later than employee last working date (${lastWorkingYmd}).`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    return parsed;
  }

  private requireValidRejectionReason(rawReason?: string): string {
    const cleaned = rawReason?.trim() ?? '';
    if (cleaned.length < EXPENSE_CONSTANTS.REASON_MIN_LENGTH) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Rejection reason is required and must be at least ${EXPENSE_CONSTANTS.REASON_MIN_LENGTH} characters.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    return cleaned;
  }

  private async resolveCurrency(requestedCurrency?: string): Promise<string> {
    if (requestedCurrency) {
      return requestedCurrency.trim().toUpperCase();
    }
    const settings = await this.payrollSettingsRepository.findActive();
    return settings?.currency ?? EXPENSE_CONSTANTS.DEFAULT_CURRENCY;
  }

  private extractSortOptions(query: {
    sortBy?: ExpenseSortField;
    sortOrder?: ExpenseSortOrder;
  }): { sortBy?: ExpenseSortField; sortOrder?: ExpenseSortOrder } | undefined {
    if (!query.sortBy && !query.sortOrder) {
      return undefined;
    }
    return {
      ...(query.sortBy ? { sortBy: query.sortBy } : {}),
      ...(query.sortOrder ? { sortOrder: query.sortOrder } : {}),
    };
  }

  private async buildListFilterWithEmployeeSearch(
    query: {
      status?: ExpenseStatus;
      employeeId?: string;
      category?: string;
      startDate?: string;
      endDate?: string;
      search?: string;
    },
    candidateEmployeeIds?: ReadonlyArray<Types.ObjectId>,
  ): Promise<Record<string, unknown>> {
    const filter = this.buildListFilter(query);

    if (
      query.search &&
      query.search.trim().length > 0 &&
      typeof this.expenseRepository.findEmployeeIdsBySearch === 'function'
    ) {
      const scopeIds =
        candidateEmployeeIds ??
        (query.employeeId ? [new Types.ObjectId(query.employeeId)] : undefined);
      const matchedEmployeeIds =
        await this.expenseRepository.findEmployeeIdsBySearch(
          query.search,
          scopeIds,
        );
      if (matchedEmployeeIds.length > 0 && Array.isArray(filter.$or)) {
        filter.$or = [
          ...(filter.$or as Record<string, unknown>[]),
          { employeeId: { $in: matchedEmployeeIds } },
        ];
      }
    }

    return filter;
  }

  private buildListFilter(query: {
    status?: ExpenseStatus;
    employeeId?: string;
    category?: string;
    startDate?: string;
    endDate?: string;
    search?: string;
  }): Record<string, unknown> {
    const filter: Record<string, unknown> = {};

    if (query.status) filter.status = query.status;
    if (query.employeeId) {
      filter.employeeId = new Types.ObjectId(query.employeeId);
    }
    if (query.category) filter.category = query.category;

    if (query.startDate || query.endDate) {
      const start = query.startDate
        ? this.parseUtcDateOnly(query.startDate, 'startDate')
        : null;
      const end = query.endDate
        ? this.parseUtcDateOnly(query.endDate, 'endDate')
        : null;

      if (start && end && start > end) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'startDate cannot be later than endDate.',
          HttpStatus.BAD_REQUEST,
        );
      }

      const range: Record<string, Date> = {};
      if (start) range.$gte = start;
      if (end) {
        range.$lte = new Date(
          `${end.toISOString().slice(0, 10)}T23:59:59.999Z`,
        );
      }
      filter.expenseDate = range;
    }

    if (query.search && query.search.trim().length > 0) {
      const escaped = query.search
        .trim()
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = { $regex: escaped, $options: 'i' };
      filter.$or = [{ title: regex }, { description: regex }];
    }

    return filter;
  }

  private clampLimit(limit?: number): number {
    return Math.min(
      EXPENSE_CONSTANTS.MAX_PAGE_LIMIT,
      Math.max(1, limit ?? EXPENSE_CONSTANTS.DEFAULT_LIMIT),
    );
  }

  private async uploadReceiptFile(
    employeeId: Types.ObjectId,
    file: Express.Multer.File,
    requestId?: string | null,
  ): Promise<ExpenseReceiptMetadata> {
    if (!file.buffer || file.buffer.length === 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Receipt file buffer cannot be empty.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (file.buffer.length > EXPENSE_CONSTANTS.MAX_RECEIPT_SIZE_BYTES) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Receipt file size exceeds maximum limit of ${EXPENSE_CONSTANTS.MAX_RECEIPT_SIZE_BYTES} bytes.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const validation = validateFileContent(
      file.buffer,
      file.mimetype,
      EXPENSE_CONSTANTS.ALLOWED_RECEIPT_MIME_TYPES,
    );
    if (!validation.isValid || !validation.detectedMime) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        validation.error ?? 'Invalid receipt file format.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const ext = getTrustedExtension(validation.detectedMime);
    const folder = `${EXPENSE_CONSTANTS.RECEIPT_STORAGE_PREFIX}/${employeeId.toHexString()}/expenses`;

    const uploaded = await this.storageService.uploadFile(
      { ...file, mimetype: validation.detectedMime },
      folder,
      [...EXPENSE_CONSTANTS.ALLOWED_RECEIPT_MIME_TYPES],
      EXPENSE_CONSTANTS.MAX_RECEIPT_SIZE_BYTES,
      ext,
      requestId,
    );

    return {
      fileKey: uploaded.key,
      fileName: file.originalname?.trim() || `receipt${ext}`,
      mimeType: validation.detectedMime,
      fileSize: file.buffer.length,
      uploadedAt: new Date(),
    };
  }

  private async compensatingDeleteStorageFile(
    fileKey: string,
    requestId?: string | null,
  ): Promise<void> {
    try {
      await this.storageService.deleteFile(fileKey, requestId);
    } catch (deleteErr: unknown) {
      const message =
        deleteErr instanceof Error
          ? deleteErr.message
          : 'Storage delete failed';
      try {
        await this.failedStorageModel.create({
          fileKey,
          operation: StorageOperationType.DELETE,
          status: FailedStorageStatus.PENDING,
          lastError: message,
          nextRetryAt: new Date(Date.now() + 60_000),
        });
      } catch (outboxErr: unknown) {
        this.logger.error(
          { requestId: requestId ?? null, fileKey },
          `Failed to enqueue orphan expense receipt cleanup: ${(outboxErr as Error).message}`,
        );
      }
    }
  }

  async getEmployeeExpenseSummary(employeeId: Types.ObjectId) {
    return this.expenseRepository.getEmployeeSummary(employeeId);
  }

  /**
   * Retrieves organization-wide expense overview metrics for the HR Dashboard.
   */
  async getOrgExpenseSummary() {
    return this.expenseRepository.getOrgExpenseSummary();
  }

  /**
   * Counts pending Stage-1 manager expense approvals across active direct reports.
   */
  async getPendingManagerExpenseCount(
    managerEmployeeId: Types.ObjectId,
    directReportIdsInput?: Types.ObjectId[],
  ): Promise<number> {
    const directReportIds =
      directReportIdsInput ??
      (await this.expenseRepository.findDirectReportEmployeeIds(
        managerEmployeeId,
      ));
    if (directReportIds.length === 0) return 0;
    return this.expenseRepository.countPendingByEmployees(directReportIds);
  }

  private async runInTransaction<T>(
    work: (session: ClientSession) => Promise<T>,
  ): Promise<T> {
    const session = await this.connection.startSession();
    try {
      return await session.withTransaction(work);
    } finally {
      await session.endSession();
    }
  }
}
