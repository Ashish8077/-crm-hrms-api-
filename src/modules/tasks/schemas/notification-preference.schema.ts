import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type NotificationPreferenceDocument =
  HydratedDocument<NotificationPreference>;

@Schema({
  collection: 'notification_preferences',
  timestamps: true,
  versionKey: false,
})
export class NotificationPreference {
  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    required: true,
    unique: true,
    index: true,
  })
  userId!: Types.ObjectId;

  @Prop({ type: Boolean, default: true })
  inAppEnabled!: boolean;

  @Prop({ type: Boolean, default: false })
  emailEnabled!: boolean;

  @Prop({ type: Boolean, default: false })
  pushEnabled!: boolean;

  @Prop({ type: Number, default: 15, min: 0, max: 10080 })
  defaultReminderOffsetMinutes!: number;

  @Prop({ type: Boolean, default: true })
  overdueDigestEnabled!: boolean;

  @Prop({ type: Boolean, default: true })
  assignmentAlertsEnabled!: boolean;

  @Prop({ type: Boolean, default: true })
  escalationAlertsEnabled!: boolean;

  @Prop({ type: String, default: 'UTC', trim: true })
  timezone!: string;

  createdAt?: Date;
  updatedAt?: Date;
}

export const NotificationPreferenceSchema = SchemaFactory.createForClass(
  NotificationPreference,
);
