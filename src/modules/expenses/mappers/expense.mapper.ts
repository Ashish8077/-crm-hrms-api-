import { Types } from 'mongoose';
import { Decimal, toDecimal } from '../../../common/utils/financial-math.util';
import { decimal128ToString } from '../../payroll-calculations/constants/payroll-calculation.constant';
import { ExpenseResponseDto } from '../dto/expense.dto';
import { ExpenseLean } from '../schemas/expense.schema';

function formatIsoDateOnly(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value).slice(0, 10);
}

function formatIsoTimestamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function formatMoney(
  value: Types.Decimal128 | number | string,
  precision = 2,
): string {
  return toDecimal(decimal128ToString(value))
    .toDecimalPlaces(precision, Decimal.ROUND_HALF_EVEN)
    .toFixed(precision);
}

export interface ExpenseEmployeeDisplayContext {
  employeeCode: string | null;
  employeeName: string | null;
  branchId: string | null;
  branchName: string | null;
}

export class ExpenseMapper {
  /**
   * Maps persisted Expense document to API DTO.
   * Deliberately omits internal receipt.fileKey so storage keys never leak to clients.
   */
  static toResponse(
    doc: ExpenseLean,
    employeeContext?: ExpenseEmployeeDisplayContext,
  ): ExpenseResponseDto {
    const base: ExpenseResponseDto = {
      id: doc._id.toHexString(),
      employeeId: doc.employeeId.toHexString(),
      reportingManagerId: doc.reportingManagerId
        ? doc.reportingManagerId.toHexString()
        : null,
      title: doc.title,
      category: doc.category,
      description: doc.description ?? null,
      amount: formatMoney(doc.amount, 2),
      currency: doc.currency,
      expenseDate: formatIsoDateOnly(doc.expenseDate),
      receipt: doc.receipt
        ? {
            fileName: doc.receipt.fileName,
            mimeType: doc.receipt.mimeType,
            fileSize: doc.receipt.fileSize,
            uploadedAt: formatIsoTimestamp(doc.receipt.uploadedAt),
          }
        : null,
      status: doc.status,
      managerApproval: doc.managerApproval
        ? {
            actionBy: doc.managerApproval.actionBy.toHexString(),
            actionAt: formatIsoTimestamp(doc.managerApproval.actionAt),
            remarks: doc.managerApproval.remarks ?? null,
          }
        : null,
      hrApproval: doc.hrApproval
        ? {
            actionBy: doc.hrApproval.actionBy.toHexString(),
            actionAt: formatIsoTimestamp(doc.hrApproval.actionAt),
            remarks: doc.hrApproval.remarks ?? null,
          }
        : null,
      rejection: doc.rejection
        ? {
            rejectedBy: doc.rejection.rejectedBy.toHexString(),
            rejectedAt: formatIsoTimestamp(doc.rejection.rejectedAt),
            stage: doc.rejection.stage,
            reason: doc.rejection.reason,
          }
        : null,
      reimbursement: doc.reimbursement
        ? {
            reimbursedBy: doc.reimbursement.reimbursedBy.toHexString(),
            reimbursedAt: formatIsoTimestamp(doc.reimbursement.reimbursedAt),
            reimbursementDate: formatIsoDateOnly(
              doc.reimbursement.reimbursementDate,
            ),
            paidAmount: formatMoney(doc.reimbursement.paidAmount, 2),
            paymentReference: doc.reimbursement.paymentReference ?? null,
            remarks: doc.reimbursement.remarks ?? null,
          }
        : null,
      createdAt: formatIsoTimestamp(doc.createdAt),
      updatedAt: formatIsoTimestamp(doc.updatedAt),
      version: doc.__v ?? 0,
    };

    if (!employeeContext) {
      return base;
    }

    return {
      ...base,
      employeeCode: employeeContext.employeeCode,
      employeeName: employeeContext.employeeName,
      branchId: employeeContext.branchId,
      branchName: employeeContext.branchName,
    };
  }
}
