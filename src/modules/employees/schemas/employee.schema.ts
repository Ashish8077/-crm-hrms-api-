import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import {
  EmploymentType,
  EmploymentStatus,
  Gender,
} from '../constants/employee.constant';
import { OnboardingStatus } from '../constants/onboarding.constant';

export type EmployeeDocument = HydratedDocument<Employee>;

@Schema({ _id: false })
export class BankDetails {
  @Prop({ type: String, trim: true })
  bankName?: string;

  @Prop({ type: String, trim: true })
  accountNumber?: string;

  @Prop({ type: String, trim: true })
  ifscCode?: string;

  @Prop({ type: String, trim: true })
  branchName?: string;

  @Prop({ type: String, trim: true })
  accountHolderName?: string;
}

@Schema({ _id: false })
export class EmergencyContact {
  @Prop({ type: String, trim: true })
  name?: string;

  @Prop({ type: String, trim: true })
  relationship?: string;

  @Prop({ type: String, trim: true })
  phoneNumber?: string;
}

@Schema({ _id: false })
export class EmployeeOnboardingChecklist {
  @Prop({ type: Boolean, default: false })
  accountActivated?: boolean;

  @Prop({ type: Boolean, default: false })
  profileCompleted?: boolean;

  @Prop({ type: Boolean, default: false })
  bankDetailsSubmitted?: boolean;

  @Prop({ type: Boolean, default: false })
  documentsSubmitted?: boolean;

  @Prop({ type: Date, default: null })
  verifiedAt?: Date | null;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', default: null })
  verifiedBy?: Types.ObjectId | null;

  @Prop({ type: String, default: null, trim: true })
  remarks?: string | null;

  @Prop({ type: Date, default: null })
  rejectedAt?: Date | null;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', default: null })
  rejectedBy?: Types.ObjectId | null;

  @Prop({ type: String, default: null, trim: true })
  rejectionReason?: string | null;

  @Prop({ type: Date, default: null })
  resubmittedAt?: Date | null;
}

@Schema({
  collection: 'employees',
  timestamps: true,
  versionKey: false,
})
export class Employee {
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  userId!: Types.ObjectId | null;

  @Prop({ type: String, required: true, trim: true })
  employeeCode!: string;

  @Prop({ type: String, required: true, trim: true })
  firstName!: string;

  @Prop({ type: String, required: true, trim: true })
  lastName!: string;

  @Prop({ type: String, required: true, lowercase: true, trim: true })
  workEmail!: string;

  @Prop({ type: String, trim: true })
  phoneNumber?: string;

  @Prop({ type: Date })
  dateOfBirth?: Date;

  @Prop({ type: String, enum: Object.values(Gender), trim: true })
  gender?: Gender;

  @Prop({ type: String, trim: true })
  address?: string;

  @Prop({ type: Date, required: true })
  dateOfJoining!: Date;

  @Prop({ type: Date, default: null })
  lastWorkingDate?: Date | null;

  @Prop({ type: Date, default: null })
  terminationDate?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'Department', required: true })
  departmentId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Designation', required: true })
  designationId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Branch', required: true })
  branchId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Team', default: null })
  teamId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Employee', default: null })
  reportingManagerId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Shift', default: null })
  shiftId?: Types.ObjectId | null;

  @Prop({ type: String, enum: Object.values(EmploymentType), required: true })
  employmentType!: EmploymentType;

  @Prop({ type: String, enum: Object.values(EmploymentStatus), required: true })
  employmentStatus!: EmploymentStatus;

  @Prop({
    type: String,
    enum: Object.values(OnboardingStatus),
    default: OnboardingStatus.PENDING_INVITE,
  })
  onboardingStatus?: OnboardingStatus;

  @Prop({ type: EmployeeOnboardingChecklist, default: () => ({}) })
  onboardingChecklist?: EmployeeOnboardingChecklist;

  @Prop({ type: Boolean, default: false })
  isRemoteAllowed?: boolean;

  @Prop({ type: BankDetails, default: null })
  bankDetails!: BankDetails | null;

  @Prop({ type: EmergencyContact, default: null })
  emergencyContact!: EmergencyContact | null;

  @Prop({ type: [String], default: [] })
  skills!: string[];

  @Prop({ type: [String], default: [] })
  certifications!: string[];

  @Prop({ type: Date, default: null, index: true })
  deletedAt!: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  createdBy!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  updatedBy!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  deletedBy!: Types.ObjectId | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const EmployeeSchema = SchemaFactory.createForClass(Employee);

// Employee code - immutable and unique forever
EmployeeSchema.index(
  { employeeCode: 1 },
  {
    unique: true,
    collation: { locale: 'en', strength: 2 },
    name: 'uq_employees_code',
  },
);

// User ↔ Employee (1:1 active mapping)
EmployeeSchema.index(
  { userId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      userId: { $type: 'objectId' },
      deletedAt: null,
    },
    name: 'uq_employees_user_active',
  },
);

// Work email uniqueness
EmployeeSchema.index(
  { workEmail: 1 },
  {
    unique: true,
    partialFilterExpression: { deletedAt: null },
    collation: { locale: 'en', strength: 2 },
    name: 'uq_employees_work_email_active',
  },
);

// Organization queries
EmployeeSchema.index(
  { departmentId: 1, employmentStatus: 1, deletedAt: 1 },
  { name: 'ix_employees_department_status_deleted' },
);

EmployeeSchema.index(
  { teamId: 1, employmentStatus: 1, deletedAt: 1 },
  { name: 'ix_employees_team_status_deleted' },
);

EmployeeSchema.index(
  { designationId: 1, employmentStatus: 1, deletedAt: 1 },
  { name: 'ix_employees_designation_status_deleted' },
);

EmployeeSchema.index(
  { branchId: 1, employmentStatus: 1, deletedAt: 1 },
  { name: 'ix_employees_branch_status_deleted' },
);

// Reporting hierarchy
EmployeeSchema.index(
  { reportingManagerId: 1, employmentStatus: 1, deletedAt: 1 },
  { name: 'ix_employees_manager_status_deleted' },
);

// Shift assignment queries
EmployeeSchema.index(
  { shiftId: 1, deletedAt: 1 },
  { name: 'ix_employees_shift_deleted' },
);

// Onboarding status queries
EmployeeSchema.index(
  { onboardingStatus: 1, deletedAt: 1 },
  { name: 'ix_employees_onboarding_status_deleted' },
);

// Directory default sorting (alphabetical name + _id tiebreaker) for active/non-deleted records
EmployeeSchema.index(
  { deletedAt: 1, firstName: 1, lastName: 1, _id: 1 },
  { name: 'ix_employees_active_name_sort' },
);

// Date of Joining filtering and sorting for 2,000-employee directory queries
EmployeeSchema.index(
  { deletedAt: 1, dateOfJoining: -1, _id: -1 },
  { name: 'ix_employees_active_doj_sort' },
);

// Employment type & status combination filtering
EmployeeSchema.index(
  { deletedAt: 1, employmentType: 1, employmentStatus: 1 },
  { name: 'ix_employees_type_status_deleted' },
);

// Created-date directory sorting
EmployeeSchema.index(
  { deletedAt: 1, createdAt: -1, _id: -1 },
  { name: 'ix_employees_active_created_sort' },
);

EmployeeSchema.index(
  { deletedAt: 1, employmentStatus: 1 },
  { name: 'ix_employees_deleted_emp_status' },
);

EmployeeSchema.index(
  {
    deletedAt: 1,
    onboardingStatus: 1,
    employmentStatus: 1,
    'onboardingChecklist.verifiedAt': 1,
  },
  { name: 'ix_employees_onboarding_summary_cover' },
);
