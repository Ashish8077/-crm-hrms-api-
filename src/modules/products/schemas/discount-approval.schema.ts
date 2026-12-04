import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type DiscountApprovalDocument = HydratedDocument<DiscountApproval>;

export enum DiscountApprovalRequestStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
  EXPIRED = 'EXPIRED',
  ESCALATED = 'ESCALATED',
}

export enum DiscountApprovalTier {
  SALES_MANAGER = 'SALES_MANAGER',
  SALES_HEAD = 'SALES_HEAD',
  PRICE_OVERRIDE = 'PRICE_OVERRIDE',
}

@Schema({ _id: false })
export class DiscountApprovalHistoryItem {
  @Prop({ type: String, required: true })
  action!: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  actorId!: Types.ObjectId;

  @Prop({ type: String, default: null, trim: true })
  comment?: string | null;

  @Prop({ type: String, default: null })
  previousStatus?: string | null;

  @Prop({ type: String, required: true })
  newStatus!: string;

  @Prop({ type: Date, default: () => new Date() })
  timestamp!: Date;
}

export const DiscountApprovalHistoryItemSchema = SchemaFactory.createForClass(
  DiscountApprovalHistoryItem,
);

@Schema({
  collection: 'discount_approvals',
  timestamps: true,
  versionKey: false,
})
export class DiscountApproval {
  @Prop({
    type: String,
    required: true,
    unique: true,
    uppercase: true,
    trim: true,
  })
  requestNumber!: string;

  @Prop({ type: Types.ObjectId, ref: 'Product', required: true, index: true })
  productId!: Types.ObjectId;

  @Prop({ type: String, required: true, trim: true })
  productName!: string;

  @Prop({ type: String, required: true, uppercase: true, trim: true })
  productSku!: string;

  @Prop({ type: Types.ObjectId, ref: 'Deal', default: null, index: true })
  dealId?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Quotation', default: null, index: true })
  quotationId?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'Company', default: null })
  companyId?: Types.ObjectId | null;

  @Prop({ type: Number, required: true, min: 1 })
  quantity!: number;

  @Prop({ type: String, default: 'INR', uppercase: true, trim: true })
  currency!: string;

  @Prop({ type: Number, required: true, min: 0 })
  baseUnitPrice!: number;

  @Prop({ type: Number, required: true, min: 0 })
  effectiveUnitPrice!: number;

  @Prop({ type: Number, required: true, min: 0, max: 100 })
  requestedDiscountPercent!: number;

  @Prop({ type: Number, required: true, min: 0 })
  requestedUnitPrice!: number;

  @Prop({ type: Number, required: true, min: 0 })
  discountAmountPerUnit!: number;

  @Prop({ type: Number, required: true, min: 0 })
  commercialImpact!: number;

  @Prop({ type: Number, default: 0, min: 0 })
  floorPriceSnapshot!: number;

  @Prop({ type: Number, default: 10, min: 0, max: 100 })
  repMaxDiscountSnapshot!: number;

  @Prop({ type: Number, default: 25, min: 0, max: 100 })
  managerMaxDiscountSnapshot!: number;

  @Prop({
    type: String,
    enum: Object.values(DiscountApprovalTier),
    required: true,
  })
  requiredTier!: DiscountApprovalTier;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null, index: true })
  assignedApproverId?: Types.ObjectId | null;

  @Prop({ type: String, required: true, trim: true, maxlength: 1000 })
  requestReason!: string;

  @Prop({
    type: String,
    enum: Object.values(DiscountApprovalRequestStatus),
    default: DiscountApprovalRequestStatus.PENDING,
    index: true,
  })
  status!: DiscountApprovalRequestStatus;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  requestedBy!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Date, required: true, index: true })
  expiresAt!: Date;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  reviewedBy?: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  reviewedAt?: Date | null;

  @Prop({ type: String, trim: true, default: null })
  reviewComment?: string | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  escalatedTo?: Types.ObjectId | null;

  @Prop({ type: Date, default: null })
  escalatedAt?: Date | null;

  @Prop({ type: [DiscountApprovalHistoryItemSchema], default: [] })
  approvalHistory!: DiscountApprovalHistoryItem[];
}

export type DiscountApprovalLean = DiscountApproval & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
};

export const DiscountApprovalSchema =
  SchemaFactory.createForClass(DiscountApproval);

DiscountApprovalSchema.index(
  { status: 1, ownerId: 1, expiresAt: 1 },
  { name: 'idx_discount_approvals_scope_status' },
);
DiscountApprovalSchema.index(
  { productId: 1, requestedBy: 1, status: 1 },
  { name: 'idx_discount_approvals_duplicate_guard' },
);
DiscountApprovalSchema.index(
  { assignedApproverId: 1, status: 1 },
  { name: 'idx_discount_approvals_assignee' },
);
