import { Types } from 'mongoose';
import { Employee } from '../schemas/employee.schema';
import { CreateEmployeeDto } from '../dto/create-employee.dto';
import { UpdateEmployeeDto } from '../dto/update-employee.dto';
import { EmploymentStatus } from '../constants/employee.constant';
import { OnboardingStatus } from '../constants/onboarding.constant';
import {
  EmployeeLookupItemDto,
  EmployeeSummaryDto,
  UserLinkedEmployeeSummaryDto,
} from '../dto/employee-lookup-response.dto';

export type EmployeeMapperInput = Employee & { _id: Types.ObjectId };

export interface EmployeeSummaryProjection {
  _id: Types.ObjectId;
  employeeCode: string;
  firstName: string;
  lastName: string;
}

export interface UserLinkedEmployeeSummaryProjection extends EmployeeSummaryProjection {
  userId: Types.ObjectId;
  departmentId?: Types.ObjectId;
  designationId?: Types.ObjectId;
  employmentStatus: EmploymentStatus;
}

export interface EmployeeLookupProjection {
  _id: Types.ObjectId;
  employeeCode: string;
  firstName: string;
  lastName: string;
  workEmail?: string;
  employmentStatus: EmploymentStatus;
  shiftId?: Types.ObjectId | null;
}

export interface EmergencyContactResponse {
  name?: string;
  relationship?: string;
  phoneNumber?: string;
}

export interface EmployeeResponse {
  id: string;
  userId: string | null;
  employeeCode: string;
  firstName: string;
  lastName: string;
  workEmail: string;
  phoneNumber?: string;
  dateOfBirth?: Date;
  dateOfJoining: Date;
  departmentId: string;
  designationId: string;
  branchId: string;
  teamId: string | null;
  reportingManagerId: string | null;
  shiftId: string | null;
  employmentType: string;
  employmentStatus: string;
  isRemoteAllowed: boolean;
  emergencyContact?: EmergencyContactResponse | null;
  skills: string[];
  certifications: string[];
  onboardingStatus?: string;
  onboardingChecklist?: {
    accountActivated?: boolean;
    profileCompleted?: boolean;
    bankDetailsSubmitted?: boolean;
    documentsSubmitted?: boolean;
    verifiedAt?: Date | null;
    verifiedBy?: string | null;
    remarks?: string | null;
    rejectedAt?: Date | null;
    rejectedBy?: string | null;
    rejectionReason?: string | null;
    resubmittedAt?: Date | null;
  } | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export class EmployeeMapper {
  static toResponse(employee: EmployeeMapperInput): EmployeeResponse {
    return {
      id: employee._id.toString(),
      userId: employee.userId?.toString() ?? null,
      employeeCode: employee.employeeCode,
      firstName: employee.firstName,
      lastName: employee.lastName,
      workEmail: employee.workEmail,
      phoneNumber: employee.phoneNumber,
      dateOfBirth: employee.dateOfBirth,
      dateOfJoining: employee.dateOfJoining,
      departmentId: employee.departmentId.toString(),
      designationId: employee.designationId.toString(),
      branchId: employee.branchId.toString(),
      teamId: employee.teamId?.toString() ?? null,
      reportingManagerId: employee.reportingManagerId?.toString() ?? null,
      shiftId: employee.shiftId?.toString() ?? null,
      employmentType: employee.employmentType,
      employmentStatus: employee.employmentStatus,
      isRemoteAllowed: Boolean(employee.isRemoteAllowed),
      emergencyContact: employee.emergencyContact ?? null,
      skills: employee.skills ?? [],
      certifications: employee.certifications ?? [],
      onboardingStatus: employee.onboardingStatus,
      onboardingChecklist: employee.onboardingChecklist
        ? {
            accountActivated: Boolean(
              employee.onboardingChecklist.accountActivated,
            ),
            profileCompleted: Boolean(
              employee.onboardingChecklist.profileCompleted,
            ),
            bankDetailsSubmitted: Boolean(
              employee.onboardingChecklist.bankDetailsSubmitted,
            ),
            documentsSubmitted: Boolean(
              employee.onboardingChecklist.documentsSubmitted,
            ),
            verifiedAt: employee.onboardingChecklist.verifiedAt ?? null,
            verifiedBy:
              employee.onboardingChecklist.verifiedBy?.toString() ?? null,
            remarks: employee.onboardingChecklist.remarks ?? null,
            rejectedAt: employee.onboardingChecklist.rejectedAt ?? null,
            rejectedBy:
              employee.onboardingChecklist.rejectedBy?.toString() ?? null,
            rejectionReason:
              employee.onboardingChecklist.rejectionReason ?? null,
            resubmittedAt: employee.onboardingChecklist.resubmittedAt ?? null,
          }
        : null,
      createdAt: employee.createdAt,
      updatedAt: employee.updatedAt,
    };
  }

  static toLookupResponse(
    employee: EmployeeLookupProjection,
    options?: { includeWorkEmail?: boolean; includeShiftId?: boolean },
  ): EmployeeLookupItemDto {
    const employeeId = employee._id.toString();
    const includeWorkEmail = options?.includeWorkEmail ?? true;
    return {
      id: employeeId,
      employeeId,
      employeeCode: employee.employeeCode,
      firstName: employee.firstName,
      lastName: employee.lastName,
      ...(includeWorkEmail && employee.workEmail !== undefined
        ? { workEmail: employee.workEmail }
        : {}),
      employmentStatus: employee.employmentStatus,
      ...(options?.includeShiftId
        ? { shiftId: employee.shiftId?.toString() ?? null }
        : {}),
    };
  }

  static toSummaryResponse(
    employee: EmployeeSummaryProjection,
  ): EmployeeSummaryDto {
    const employeeId = employee._id.toString();
    return {
      id: employeeId,
      employeeId,
      employeeCode: employee.employeeCode,
      firstName: employee.firstName,
      lastName: employee.lastName,
    };
  }

  static toUserLinkedSummaryResponse(
    employee: UserLinkedEmployeeSummaryProjection,
  ): UserLinkedEmployeeSummaryDto {
    const employeeId = employee._id.toString();
    return {
      id: employeeId,
      employeeId,
      userId: employee.userId.toString(),
      employeeCode: employee.employeeCode,
      firstName: employee.firstName,
      lastName: employee.lastName,
      ...(employee.departmentId
        ? { departmentId: employee.departmentId.toString() }
        : {}),
      ...(employee.designationId
        ? { designationId: employee.designationId.toString() }
        : {}),
      employmentStatus: employee.employmentStatus,
    };
  }

  static toCreateData(dto: CreateEmployeeDto): Partial<Employee> {
    return {
      firstName: dto.firstName,
      lastName: dto.lastName,
      workEmail: dto.workEmail,
      dateOfJoining: dto.dateOfJoining,
      departmentId: new Types.ObjectId(dto.departmentId),
      designationId: new Types.ObjectId(dto.designationId),
      branchId: new Types.ObjectId(dto.branchId),
      teamId: dto.teamId ? new Types.ObjectId(dto.teamId) : null,
      reportingManagerId: dto.reportingManagerId
        ? new Types.ObjectId(dto.reportingManagerId)
        : null,
      employmentType: dto.employmentType,
      employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      isRemoteAllowed: dto.isRemoteAllowed ?? false,
      onboardingStatus: OnboardingStatus.PENDING_INVITE,
      userId: null,
      skills: [],
      certifications: [],
    };
  }

  static toUpdateData(dto: UpdateEmployeeDto): Record<string, unknown> {
    const data: Record<string, unknown> = {};

    if (dto.firstName !== undefined) data.firstName = dto.firstName;
    if (dto.lastName !== undefined) data.lastName = dto.lastName;
    if (dto.workEmail !== undefined) data.workEmail = dto.workEmail;
    if (dto.dateOfJoining !== undefined) data.dateOfJoining = dto.dateOfJoining;
    if (dto.departmentId !== undefined)
      data.departmentId = new Types.ObjectId(dto.departmentId);
    if (dto.designationId !== undefined)
      data.designationId = new Types.ObjectId(dto.designationId);
    if (dto.branchId !== undefined)
      data.branchId = new Types.ObjectId(dto.branchId);
    if (dto.teamId !== undefined)
      data.teamId = dto.teamId ? new Types.ObjectId(dto.teamId) : null;
    if (dto.reportingManagerId !== undefined)
      data.reportingManagerId = dto.reportingManagerId
        ? new Types.ObjectId(dto.reportingManagerId)
        : null;
    if (dto.employmentType !== undefined)
      data.employmentType = dto.employmentType;
    if (dto.isRemoteAllowed !== undefined)
      data.isRemoteAllowed = dto.isRemoteAllowed;

    return data;
  }

  static toUpdateAuditDetails(
    before: EmployeeMapperInput,
    after: EmployeeMapperInput,
  ): Record<string, unknown> {
    return {
      before: EmployeeMapper.toResponse(before),
      after: EmployeeMapper.toResponse(after),
    };
  }
}
