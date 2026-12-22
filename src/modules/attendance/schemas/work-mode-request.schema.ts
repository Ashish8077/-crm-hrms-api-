import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import {
  WorkModeRequestStatus,
  WorkModeRequestType,
} from '../constants/attendance.constant';

export type WorkModeRequestDocument = HydratedDocument<WorkModeRequest>;

@Schema({ _id: false })
export class WorkModeApprovalHistoryEntry {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  actorId!: Types.ObjectId;

  @Prop({
    type: String,
    enum: Object.values(WorkModeRequestStatus),
    required: true,
  })
  fromStatus!: WorkModeRequestStatus;

  @Prop({
    type: String,
    enum: Object.values(WorkModeRequestStatus),
    required: true,
  })
  toStatus!: WorkModeRequestStatus;

  @Prop({ type: String, trim: true })
  remarks?: string;

  @Prop({ type: Date, required: true, default: Date.now })
  timestamp!: Date;

  @Prop({ type: Boolean, default: false })
  isOverride!: boolean;
}

@Schema({
  collection: 'attendance_work_mode_requests',
  timestamps: true,
  versionKey: false,
})
export class WorkModeRequest {
  @Prop({ type: Types.ObjectId, ref: 'Employee', required: true, index: true })
  employeeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Employee', default: null, index: true })
  reportingManagerId!: Types.ObjectId | null;

  @Prop({
    type: String,
    enum: Object.values(WorkModeRequestType),
    required: true,
    index: true,
  })
  requestType!: WorkModeRequestType;

  @Prop({ type: String, required: true, trim: true })
  startDate!: string; // YYYY-MM-DD

  @Prop({ type: String, required: true, trim: true })
  endDate!: string; // YYYY-MM-DD

  @Prop({ type: Number, required: true, min: 1 })
  totalDays!: number;

  @Prop({ type: String, required: true, trim: true })
  reason!: string;

  @Prop({ type: String, default: null, trim: true })
  purpose?: string | null;

  @Prop({ type: String, default: null, trim: true })
  destination?: string | null;

  @Prop({ type: String, default: null, trim: true })
  attachmentUrl?: string | null;

  @Prop({
    type: String,
    enum: Object.values(WorkModeRequestStatus),
    default: WorkModeRequestStatus.PENDING,
    index: true,
  })
  status!: WorkModeRequestStatus;

  @Prop({ type: Date, default: Date.now })
  appliedAt!: Date;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  reviewedBy?: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  reviewedAt?: Date | null;

  @Prop({ type: String, default: null, trim: true })
  reviewRemarks?: string | null;

  @Prop({ type: String, default: null, trim: true })
  rejectionReason?: string | null;

  @Prop({ type: [WorkModeApprovalHistoryEntry], default: [] })
  approvalHistory!: WorkModeApprovalHistoryEntry[];

  @Prop({ type: Date, default: null, index: true })
  deletedAt!: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  deletedBy!: Types.ObjectId | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const WorkModeRequestSchema =
  SchemaFactory.createForClass(WorkModeRequest);

// Lookup active/approved requests for an employee overlapping a date range or check-in date
WorkModeRequestSchema.index(
  { employeeId: 1, startDate: 1, endDate: 1, status: 1 },
  { name: 'ix_wmr_emp_dates_status' },
);

// Manager pending approval queue
WorkModeRequestSchema.index(
  { reportingManagerId: 1, status: 1, createdAt: -1 },
  { name: 'ix_wmr_mgr_status_created' },
);

// Organization HR pending/review queue
WorkModeRequestSchema.index(
  { status: 1, createdAt: -1 },
  { name: 'ix_wmr_status_created' },
);

// Employee request history
WorkModeRequestSchema.index(
  { employeeId: 1, createdAt: -1 },
  { name: 'ix_wmr_emp_created' },
);

// Manager direct-report pending counts & queues
WorkModeRequestSchema.index(
  { employeeId: 1, status: 1, deletedAt: 1, createdAt: -1 },
  { name: 'ix_wmr_emp_status_deleted_created' },
);
