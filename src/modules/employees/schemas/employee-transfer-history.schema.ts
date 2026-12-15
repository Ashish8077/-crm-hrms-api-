import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type EmployeeTransferHistoryDocument =
  HydratedDocument<EmployeeTransferHistory>;

@Schema({ timestamps: true, collection: 'employee_transfer_histories' })
export class EmployeeTransferHistory {
  @Prop({
    type: Types.ObjectId,
    ref: 'Employee',
    required: true,
    index: true,
  })
  employeeId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Department', default: null })
  fromDepartmentId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Department', default: null })
  toDepartmentId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Team', default: null })
  fromTeamId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Team', default: null })
  toTeamId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Branch', default: null })
  fromBranchId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Branch', default: null })
  toBranchId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Designation', default: null })
  fromDesignationId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Designation', default: null })
  toDesignationId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Employee', default: null })
  fromReportingManagerId!: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Employee', default: null })
  toReportingManagerId!: Types.ObjectId | null;

  @Prop({ type: [{ type: Types.ObjectId, ref: 'Role' }], default: [] })
  fromRoleIds!: Types.ObjectId[];

  @Prop({ type: [{ type: Types.ObjectId, ref: 'Role' }], default: [] })
  toRoleIds!: Types.ObjectId[];

  @Prop({ type: Date, required: true })
  effectiveDate!: Date;

  @Prop({ type: String, required: true, trim: true, maxlength: 500 })
  reason!: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  transferredBy!: Types.ObjectId;

  @Prop({ type: Boolean, default: true })
  ownershipPreserved!: boolean;

  createdAt?: Date;
  updatedAt?: Date;
}

export const EmployeeTransferHistorySchema = SchemaFactory.createForClass(
  EmployeeTransferHistory,
);

EmployeeTransferHistorySchema.index({ employeeId: 1, createdAt: -1 });
EmployeeTransferHistorySchema.index({ transferredBy: 1, createdAt: -1 });
