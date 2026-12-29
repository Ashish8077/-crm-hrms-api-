import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { CompOffStatus } from '../constants/leaves.constant';

export type CompOffRecordDocument = HydratedDocument<CompOffRecord>;

@Schema({ _id: false })
export class CompOffRedemptionEntry {
  @Prop({ type: Types.ObjectId, ref: 'LeaveRequest', required: true })
  leaveRequestId!: Types.ObjectId;

  @Prop({ type: Number, required: true, min: 0.5 })
  days!: number;

  @Prop({ type: Date, required: true })
  redeemedAt!: Date;
}

export const CompOffRedemptionEntrySchema = SchemaFactory.createForClass(
  CompOffRedemptionEntry,
);

@Schema({
  collection: 'comp_off_records',
  timestamps: true,
  versionKey: false,
})
export class CompOffRecord {
  @Prop({ type: Types.ObjectId, ref: 'Employee', required: true, index: true })
  employeeId!: Types.ObjectId;

  @Prop({ type: String, required: true, trim: true })
  attendanceDate!: string; // YYYY-MM-DD of working day/overtime

  @Prop({ type: Number, required: true, min: 0 })
  overtimeMinutes!: number; // Duration of qualifying work

  @Prop({ type: Number, required: true, default: 1, min: 0.5 })
  earnedDays!: number; // Compensatory credit earned (e.g. 0.5 or 1)

  @Prop({ type: Number, default: 0, min: 0 })
  redeemedDays?: number;

  @Prop({ type: Number, min: 0 })
  remainingDays?: number;

  @Prop({ type: Number, default: 0, min: 0 })
  expiredDays?: number;

  @Prop({ type: Date, default: null })
  expiredAt?: Date | null;

  @Prop({
    type: [CompOffRedemptionEntrySchema],
    default: [],
    _id: false,
  })
  redemptions?: CompOffRedemptionEntry[];

  @Prop({
    type: String,
    enum: Object.values(CompOffStatus),
    default: CompOffStatus.PENDING,
    index: true,
  })
  status!: CompOffStatus;

  @Prop({ type: String, required: true, trim: true })
  expiryDate!: string; // YYYY-MM-DD (typically attendanceDate + 90 days)

  @Prop({ type: Date, default: null })
  redeemedAt?: Date | null;

  @Prop({
    type: Types.ObjectId,
    ref: 'LeaveRequest',
    default: null,
    index: true,
  })
  redeemedLeaveRequestId?: Types.ObjectId | null;

  @Prop({ type: String, required: true, trim: true })
  reason!: string;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  reviewedBy?: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  reviewedAt?: Date | null;

  @Prop({ type: String, trim: true })
  reviewRemarks?: string;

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

export const CompOffRecordSchema = SchemaFactory.createForClass(CompOffRecord);

// Unique Comp-Off claim per employee and attendance date
CompOffRecordSchema.index(
  { employeeId: 1, attendanceDate: 1 },
  {
    name: 'uq_comp_off_emp_attendance_date',
    unique: true,
    partialFilterExpression: { deletedAt: null },
  },
);

// Compound index for active, unexpired comp-offs
CompOffRecordSchema.index(
  { employeeId: 1, status: 1, expiryDate: 1 },
  { name: 'ix_comp_off_emp_status_expiry' },
);

// Compound index for Manager direct-report pending counts & queues
CompOffRecordSchema.index(
  { employeeId: 1, status: 1, deletedAt: 1, createdAt: -1 },
  { name: 'ix_comp_off_emp_status_deleted_created' },
);
