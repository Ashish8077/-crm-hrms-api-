import {
  CompOffRecordLean,
  resolveCompOffRemainingDays,
} from '../repositories/comp-off-record.repository';
import type { EmployeeSummaryDto } from '../../employees/dto/employee-lookup-response.dto';

export interface CompOffResponse {
  id: string;
  employeeId: string;
  employee?: EmployeeSummaryDto;
  attendanceDate: string;
  overtimeMinutes: number;
  earnedDays: number;
  redeemedDays?: number;
  remainingDays?: number;
  expiredDays?: number;
  status: string;
  expiryDate: string;
  redeemedAt?: string | null;
  redeemedLeaveRequestId?: string | null;
  reason: string;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  reviewRemarks?: string;
  createdAt?: string;
  updatedAt?: string;
}

export class CompOffMapper {
  static toResponse(
    doc: CompOffRecordLean,
    employeeSummary?: EmployeeSummaryDto,
  ): CompOffResponse {
    const resolvedEmployee =
      employeeSummary ??
      (doc as CompOffRecordLean & { employee?: EmployeeSummaryDto }).employee;
    return {
      id: doc._id.toString(),
      employeeId: doc.employeeId.toString(),
      ...(resolvedEmployee ? { employee: resolvedEmployee } : {}),
      attendanceDate: doc.attendanceDate,
      overtimeMinutes: doc.overtimeMinutes,
      earnedDays: doc.earnedDays,
      redeemedDays: doc.redeemedDays ?? 0,
      remainingDays: resolveCompOffRemainingDays(doc),
      expiredDays: doc.expiredDays ?? 0,
      status: doc.status,
      expiryDate: doc.expiryDate,
      redeemedAt: doc.redeemedAt?.toISOString() || null,
      redeemedLeaveRequestId: doc.redeemedLeaveRequestId
        ? doc.redeemedLeaveRequestId.toString()
        : null,
      reason: doc.reason,
      reviewedBy: doc.reviewedBy ? doc.reviewedBy.toString() : null,
      reviewedAt: doc.reviewedAt?.toISOString() || null,
      reviewRemarks: doc.reviewRemarks,
      createdAt: doc.createdAt?.toISOString(),
      updatedAt: doc.updatedAt?.toISOString(),
    };
  }

  static toResponseList(
    docs: CompOffRecordLean[],
    employeeMap?: Map<string, EmployeeSummaryDto>,
  ): CompOffResponse[] {
    return docs.map((d) =>
      this.toResponse(d, employeeMap?.get(d.employeeId.toString())),
    );
  }
}
