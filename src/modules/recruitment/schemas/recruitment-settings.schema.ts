import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type RecruitmentSettingsDocument = HydratedDocument<RecruitmentSettings>;
export type RecruitmentSettingsLean = RecruitmentSettings & {
  _id: Types.ObjectId;
};

@Schema({
  collection: 'recruitment_settings',
  timestamps: true,
  versionKey: false,
})
export class RecruitmentSettings {
  @Prop({ type: String, default: 'default', unique: true })
  singletonKey!: string;

  @Prop({ type: Number, default: 3, min: 1, max: 50 })
  callRateLimitMaxCalls!: number;

  @Prop({ type: Number, default: 300, min: 60, max: 3600 })
  callRateLimitWindowSeconds!: number;

  @Prop({ type: Number, default: 120, min: 30, max: 3600 })
  callRateLimitCooldownSeconds!: number;

  @Prop({ type: Number, default: 24, min: 1, max: 720 })
  internalFollowupSlaHours!: number;

  @Prop({ type: Number, default: 60, min: 5, max: 1440 })
  followupReminderMinutesBefore!: number;

  @Prop({ type: Boolean, default: true })
  escalationEnabled!: boolean;

  @Prop({ type: String, trim: true, default: 'Asia/Kolkata' })
  displayTimezone!: string;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  updatedBy?: Types.ObjectId | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const RecruitmentSettingsSchema =
  SchemaFactory.createForClass(RecruitmentSettings);
