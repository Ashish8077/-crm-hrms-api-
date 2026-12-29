import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import {
  EXPENSE_CONSTANTS,
  ExpenseCategory,
  ExpenseStatus,
} from '../constants/expense.constant';

export type ExpenseDocument = HydratedDocument<Expense>;

export type ExpenseLean = Expense & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
  __v: number;
};

@Schema({ _id: false })
export class ExpenseReceiptMetadata {
  @Prop({ type: String, required: true, trim: true })
  fileKey!: string;

  @Prop({ type: String, required: true, trim: true })
  fileName!: string;

  @Prop({ type: String, required: true, trim: true })
  mimeType!: string;

  @Prop({ type: Number, required: true, min: 1 })
  fileSize!: number;

  @Prop({ type: Date, required: true })
  uploadedAt!: Date;
}

export const ExpenseReceiptMetadataSchema = SchemaFactory.createForClass(
  ExpenseReceiptMetadata,
);

@Schema({ _id: false })
export class ExpenseStageApproval {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  actionBy!: Types.ObjectId;

  @Prop({ type: Date, required: true })
  actionAt!: Date;

  @Prop({ type: String, trim: true, default: null })
  remarks?: string | null;
}

export const ExpenseStageApprovalSchema =
  SchemaFactory.createForClass(ExpenseStageApproval);

@Schema({ _id: false })
export class ExpenseRejectionDetails {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  rejectedBy!: Types.ObjectId;

  @Prop({ type: Date, required: true })
  rejectedAt!: Date;

  @Prop({ type: String, enum: ['MANAGER', 'HR'], required: true })
  stage!: 'MANAGER' | 'HR';

  @Prop({ type: String, required: true, trim: true })
  reason!: string;
}

export const ExpenseRejectionDetailsSchema = SchemaFactory.createForClass(
  ExpenseRejectionDetails,
);

@Schema({ _id: false })
export class ExpenseReimbursementDetails {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  reimbursedBy!: Types.ObjectId;

  @Prop({ type: Date, required: true })
  reimbursedAt!: Date;

  @Prop({ type: Date, required: true })
  reimbursementDate!: Date;

  @Prop({ type: MongooseSchema.Types.Decimal128, required: true })
  paidAmount!: Types.Decimal128;

  @Prop({ type: String, trim: true, default: null })
  paymentReference?: string | null;

  @Prop({ type: String, trim: true, default: null })
  remarks?: string | null;
}

export const ExpenseReimbursementDetailsSchema = SchemaFactory.createForClass(
  ExpenseReimbursementDetails,
);

@Schema({
  collection: 'expenses',
  timestamps: true,
  optimisticConcurrency: true,
  versionKey: '__v',
})
export class Expense {
  @Prop({ type: Types.ObjectId, ref: 'Employee', required: true })
  employeeId!: Types.ObjectId;

  // Reporting manager snapshotted at claim submission/edit for auditability;
  // authorization always checks live Employee.reportingManagerId as authoritative.
  @Prop({ type: Types.ObjectId, ref: 'Employee', default: null })
  reportingManagerId?: Types.ObjectId | null;

  @Prop({
    type: String,
    required: true,
    trim: true,
    minlength: EXPENSE_CONSTANTS.TITLE_MIN_LENGTH,
    maxlength: EXPENSE_CONSTANTS.TITLE_MAX_LENGTH,
  })
  title!: string;

  @Prop({
    type: String,
    enum: Object.values(ExpenseCategory),
    required: true,
  })
  category!: ExpenseCategory;

  @Prop({
    type: String,
    trim: true,
    maxlength: EXPENSE_CONSTANTS.DESCRIPTION_MAX_LENGTH,
    default: null,
  })
  description?: string | null;

  @Prop({ type: MongooseSchema.Types.Decimal128, required: true })
  amount!: Types.Decimal128;

  @Prop({
    type: String,
    required: true,
    uppercase: true,
    trim: true,
    enum: EXPENSE_CONSTANTS.SUPPORTED_CURRENCIES,
    default: EXPENSE_CONSTANTS.DEFAULT_CURRENCY,
  })
  currency!: string;

  @Prop({ type: Date, required: true })
  expenseDate!: Date;

  @Prop({ type: ExpenseReceiptMetadataSchema, default: null })
  receipt?: ExpenseReceiptMetadata | null;

  @Prop({
    type: String,
    enum: Object.values(ExpenseStatus),
    default: ExpenseStatus.PENDING_MANAGER_APPROVAL,
    required: true,
  })
  status!: ExpenseStatus;

  @Prop({ type: ExpenseStageApprovalSchema, default: null })
  managerApproval?: ExpenseStageApproval | null;

  @Prop({ type: ExpenseStageApprovalSchema, default: null })
  hrApproval?: ExpenseStageApproval | null;

  @Prop({ type: ExpenseRejectionDetailsSchema, default: null })
  rejection?: ExpenseRejectionDetails | null;

  @Prop({ type: ExpenseReimbursementDetailsSchema, default: null })
  reimbursement?: ExpenseReimbursementDetails | null;

  @Prop({ type: Date, default: null })
  deletedAt?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  deletedBy?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  updatedBy!: Types.ObjectId;

  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
}

export const ExpenseSchema = SchemaFactory.createForClass(Expense);

// 1. Employee self-service listing & employee-filtered queries sorted newest first
ExpenseSchema.index(
  { employeeId: 1, deletedAt: 1, createdAt: -1 },
  { name: 'idx_expenses_emp_created' },
);

// 2. Status-filtered queries (HR pending queue & status reports)
ExpenseSchema.index(
  { status: 1, deletedAt: 1, createdAt: -1 },
  { name: 'idx_expenses_status_created' },
);

// 3. Combined employee + status queries (Manager pending queue over direct reports & employee status filters)
ExpenseSchema.index(
  { employeeId: 1, status: 1, deletedAt: 1, createdAt: -1 },
  { name: 'idx_expenses_emp_status_created' },
);

// 4. Default HR listing & expenseDate range filtering
ExpenseSchema.index(
  { deletedAt: 1, expenseDate: -1, createdAt: -1 },
  { name: 'idx_expenses_deleted_date' },
);

// 5. Default newest-first HR organization directory listing (covers deletedAt: null sort)
ExpenseSchema.index(
  { deletedAt: 1, createdAt: -1, _id: -1 },
  { name: 'idx_expenses_deleted_created' },
);
