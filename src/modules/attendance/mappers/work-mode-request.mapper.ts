import {
  WorkModeRequestStatus,
  WorkModeRequestType,
} from '../constants/attendance.constant';
import { WorkModeRequestLean } from '../repositories/work-mode-request.repository';
import { AttendanceCalculationUtil } from '../utils/attendance-calculation.util';
import type { EmployeeSummaryDto } from '../../employees/dto/employee-lookup-response.dto';

export interface WorkModeApprovalHistoryResponse {
  actorId: string;
  fromStatus: WorkModeRequestStatus;
  toStatus: WorkModeRequestStatus;
  remarks?: string;
  timestamp: string | Date;
  isOverride: boolean;
}

export interface WorkModeRequestResponse {
  id: string;
  employeeId: string;
  employee?: EmployeeSummaryDto;
  reportingManagerId: string | null;
  requestType: WorkModeRequestType;
  startDate: string;
  endDate: string;
  totalDays: number;
  reason: string;
  purpose: string | null;
  destination: string | null;
  attachmentUrl: string | null;
  status: WorkModeRequestStatus;
  appliedAt: string | Date;
  reviewedBy: string | null;
  reviewedAt: string | Date | null;
  reviewRemarks: string | null;
  rejectionReason: string | null;
  approvalHistory: WorkModeApprovalHistoryResponse[];
  createdAt?: string | Date;
  updatedAt?: string | Date;
}

export class WorkModeRequestMapper {
  static toResponse(
    doc: WorkModeRequestLean,
    employee?: EmployeeSummaryDto,
  ): WorkModeRequestResponse {
    return {
      id: doc._id.toString(),
      employeeId: doc.employeeId.toString(),
      ...(employee ? { employee } : {}),
      reportingManagerId: doc.reportingManagerId
        ? doc.reportingManagerId.toString()
        : null,
      requestType: doc.requestType,
      startDate: doc.startDate,
      endDate: doc.endDate,
      totalDays: doc.totalDays,
      reason: doc.reason,
      purpose: doc.purpose ?? null,
      destination: doc.destination ?? null,
      attachmentUrl: doc.attachmentUrl ?? null,
      status: doc.status,
      appliedAt:
        AttendanceCalculationUtil.formatZonedISO(
          doc.appliedAt ?? doc.createdAt,
        ) ??
        doc.appliedAt ??
        doc.createdAt ??
        '',
      reviewedBy: doc.reviewedBy ? doc.reviewedBy.toString() : null,
      reviewedAt: AttendanceCalculationUtil.formatZonedISO(
        doc.reviewedAt ?? null,
      ),
      reviewRemarks: doc.reviewRemarks ?? null,
      rejectionReason: doc.rejectionReason ?? null,
      approvalHistory: (doc.approvalHistory ?? []).map((entry) => ({
        actorId: entry.actorId.toString(),
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
        ...(entry.remarks ? { remarks: entry.remarks } : {}),
        timestamp:
          AttendanceCalculationUtil.formatZonedISO(entry.timestamp) ??
          entry.timestamp,
        isOverride: Boolean(entry.isOverride),
      })),
      createdAt:
        AttendanceCalculationUtil.formatZonedISO(doc.createdAt) ?? undefined,
      updatedAt:
        AttendanceCalculationUtil.formatZonedISO(doc.updatedAt) ?? undefined,
    };
  }

  static toResponseList(
    docs: ReadonlyArray<WorkModeRequestLean>,
    employeeMap?: Map<string, EmployeeSummaryDto>,
  ): WorkModeRequestResponse[] {
    return docs.map((doc) =>
      WorkModeRequestMapper.toResponse(
        doc,
        employeeMap?.get(doc.employeeId.toString()),
      ),
    );
  }
}
