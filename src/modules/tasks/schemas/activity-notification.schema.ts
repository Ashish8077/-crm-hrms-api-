import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export enum NotificationCategory {
  TASK_REMINDER = 'TASK_REMINDER',
  TASK_ASSIGNED = 'TASK_ASSIGNED',
  TASK_ESCALATED = 'TASK_ESCALATED',
  MEETING_REMINDER = 'MEETING_REMINDER',
  WORKFLOW_AUTOMATION = 'WORKFLOW_AUTOMATION',
  MENTION = 'MENTION',
  LEAD_ASSIGNED = 'LEAD_ASSIGNED',
  LEAD_TRANSFERRED = 'LEAD_TRANSFERRED',
  QUOTATION_APPROVAL = 'QUOTATION_APPROVAL',
  DISCOUNT_APPROVAL = 'DISCOUNT_APPROVAL',
  DEAL_APPROVAL = 'DEAL_APPROVAL',
  SALES_ORDER_UPDATED = 'SALES_ORDER_UPDATED',
}

export enum NotificationChannel {
  IN_APP = 'IN_APP',
  EMAIL = 'EMAIL',
  PUSH = 'PUSH',
}

export enum NotificationDeliveryStatus {
  PENDING = 'PENDING',
  DELIVERED = 'DELIVERED',
  READ = 'READ',
  FAILED = 'FAILED',
  DISMISSED = 'DISMISSED',
  PROVIDER_NOT_CONFIGURED = 'PROVIDER_NOT_CONFIGURED',
}

export type ActivityNotificationDocument =
  HydratedDocument<ActivityNotification>;

@Schema({
  collection: 'activity_notifications',
  timestamps: true,
  versionKey: false,
})
export class ActivityNotification {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId!: Types.ObjectId;

  @Prop({
    type: String,
    enum: Object.values(NotificationCategory),
    required: true,
    index: true,
  })
  category!: NotificationCategory;

  @Prop({
    type: String,
    enum: Object.values(NotificationChannel),
    default: NotificationChannel.IN_APP,
  })
  channel!: NotificationChannel;

  @Prop({
    type: String,
    enum: Object.values(NotificationDeliveryStatus),
    default: NotificationDeliveryStatus.PENDING,
    index: true,
  })
  status!: NotificationDeliveryStatus;

  @Prop({ type: String, required: true, trim: true })
  title!: string;

  @Prop({ type: String, required: true, trim: true })
  message!: string;

  @Prop({ type: String, default: null })
  entityType?: string | null;

  @Prop({ type: Types.ObjectId, default: null, index: true })
  entityId?: Types.ObjectId | null;

  @Prop({ type: Date, default: null, index: true })
  scheduledFor?: Date | null;

  @Prop({ type: Date, default: null })
  claimedAt?: Date | null;

  @Prop({ type: String, default: null })
  claimedBy?: string | null;

  @Prop({ type: Date, default: null })
  deliveredAt?: Date | null;

  @Prop({ type: Date, default: null })
  readAt?: Date | null;

  @Prop({ type: Date, default: null })
  dismissedAt?: Date | null;

  @Prop({ type: Date, default: null })
  snoozedUntil?: Date | null;

  @Prop({ type: Number, default: 0, min: 0 })
  retryCount!: number;

  @Prop({ type: String, default: null })
  lastError?: string | null;

  @Prop({ type: String, required: false })
  idempotencyKey?: string;

  @Prop({ type: Date, default: null, index: true })
  deletedAt?: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const ActivityNotificationSchema =
  SchemaFactory.createForClass(ActivityNotification);

ActivityNotificationSchema.index(
  { userId: 1, status: 1, createdAt: -1 },
  { name: 'idx_activity_notif_user_status_created' },
);
ActivityNotificationSchema.index(
  { idempotencyKey: 1 },
  {
    name: 'idx_activity_notif_idempotency',
    unique: true,
    sparse: true,
  },
);
