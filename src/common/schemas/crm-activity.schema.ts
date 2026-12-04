import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type CrmActivityDocument = HydratedDocument<CrmActivity>;

export enum CallDirection {
  INBOUND = 'INBOUND',
  OUTBOUND = 'OUTBOUND',
}

export enum CallStatus {
  SCHEDULED = 'SCHEDULED',
  COMPLETED = 'COMPLETED',
  MISSED = 'MISSED',
  CANCELLED = 'CANCELLED',
}

export enum MeetingType {
  ONLINE = 'ONLINE',
  OFFLINE = 'OFFLINE',
  INTERNAL = 'INTERNAL',
  CUSTOMER = 'CUSTOMER',
  PRODUCT_DEMO = 'PRODUCT_DEMO',
  TECHNICAL = 'TECHNICAL',
  NEGOTIATION = 'NEGOTIATION',
}

export enum MeetingStatus {
  SCHEDULED = 'SCHEDULED',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
  NO_SHOW = 'NO_SHOW',
}

export enum FollowUpStatus {
  PENDING = 'PENDING',
  COMPLETED = 'COMPLETED',
  MISSED = 'MISSED',
}

export interface ActivityExternalAttendee {
  name: string;
  email?: string | null;
  company?: string | null;
}

export interface ActivityAttachmentItem {
  attachmentId: string;
  fileName: string;
  fileUrl: string;
  mimeType?: string | null;
  fileSize?: number | null;
  uploadedBy: Types.ObjectId;
  uploadedAt: Date;
}

export interface ActivityAiMetadata {
  summary?: string | null;
  sentiment?: 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE' | null;
  extractedActionItems?: string[];
  highlights?: string[];
  providerStatus?: 'NOT_CONFIGURED' | 'PENDING' | 'READY';
}

export enum ActivityEntityType {
  COMPANY = 'Company',
  CONTACT = 'Contact',
  DEAL = 'Deal',
  LEAD = 'Lead',
  TASK = 'Task',
}

export enum ActivityType {
  CALL = 'CALL',
  EMAIL = 'EMAIL',
  MEETING = 'MEETING',
  SMS = 'SMS',
  NOTE = 'NOTE',
  TASK = 'TASK',
}

export enum ActivityOutcome {
  CONNECTED = 'CONNECTED',
  BUSY = 'BUSY',
  LEFT_VOICEMAIL = 'LEFT_VOICEMAIL',
  NO_ANSWER = 'NO_ANSWER',
  INTERESTED = 'INTERESTED',
  NOT_INTERESTED = 'NOT_INTERESTED',
  SCHEDULED = 'SCHEDULED',
  SCHEDULED_MEETING = 'SCHEDULED_MEETING',
  COMPLETED = 'COMPLETED',
  DONE = 'DONE',
  CANCELLED = 'CANCELLED',
  SUCCESS = 'SUCCESS',
  PENDING = 'PENDING',
  FOLLOW_UP = 'FOLLOW_UP',
  IN_PROGRESS = 'IN_PROGRESS',
  FAILED = 'FAILED',
  RESCHEDULED = 'RESCHEDULED',
  NO_SHOW = 'NO_SHOW',
  ATTENDED = 'ATTENDED',
  WRONG_NUMBER = 'WRONG_NUMBER',
  QUALIFIED = 'QUALIFIED',
  DISQUALIFIED = 'DISQUALIFIED',
  WON = 'WON',
  LOST = 'LOST',
  RESOLVED = 'RESOLVED',
  CLOSED = 'CLOSED',
}

@Schema({
  collection: 'crm_activities',
  timestamps: true,
  versionKey: false,
})
export class CrmActivity {
  @Prop({
    type: String,
    enum: Object.values(ActivityEntityType),
    required: true,
    index: true,
  })
  entityType!: ActivityEntityType;

  @Prop({ type: Types.ObjectId, required: true, index: true })
  entityId!: Types.ObjectId;

  @Prop({
    type: String,
    enum: Object.values(ActivityType),
    required: true,
    index: true,
  })
  type!: ActivityType;

  @Prop({ type: String, required: true, trim: true })
  subject!: string;

  @Prop({ type: String, trim: true, default: null })
  description?: string | null;

  @Prop({ type: Date, required: true, default: Date.now, index: true })
  activityDate!: Date;

  @Prop({ type: Number, default: 0, min: 0 })
  durationMinutes?: number;

  @Prop({
    type: String,
    enum: Object.values(ActivityOutcome),
    default: null,
  })
  outcome?: ActivityOutcome | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  performedBy!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Team', default: null, index: true })
  teamId?: Types.ObjectId | null;

  // Call Management Fields
  @Prop({
    type: String,
    enum: Object.values(CallDirection),
    default: null,
  })
  callDirection?: CallDirection | null;

  @Prop({
    type: String,
    enum: Object.values(CallStatus),
    default: null,
  })
  callStatus?: CallStatus | null;

  @Prop({ type: String, trim: true, default: null })
  phoneNumber?: string | null;

  // Meeting Management Fields
  @Prop({
    type: String,
    enum: Object.values(MeetingType),
    default: null,
  })
  meetingType?: MeetingType | null;

  @Prop({
    type: String,
    enum: Object.values(MeetingStatus),
    default: null,
  })
  meetingStatus?: MeetingStatus | null;

  @Prop({ type: Date, default: null, index: true })
  scheduledStartAt?: Date | null;

  @Prop({ type: Date, default: null })
  scheduledEndAt?: Date | null;

  @Prop({ type: Date, default: null })
  actualStartAt?: Date | null;

  @Prop({ type: Date, default: null })
  actualEndAt?: Date | null;

  @Prop({ type: String, trim: true, default: null })
  timezone?: string | null;

  @Prop({ type: String, trim: true, default: null })
  location?: string | null;

  @Prop({ type: String, trim: true, default: null })
  meetingLink?: string | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  organizerId?: Types.ObjectId | null;

  @Prop({ type: [Types.ObjectId], ref: 'User', default: [] })
  internalAttendeeIds?: Types.ObjectId[];

  @Prop({
    type: [
      {
        name: { type: String, required: true, trim: true },
        email: { type: String, trim: true, default: null },
        company: { type: String, trim: true, default: null },
        _id: false,
      },
    ],
    default: [],
  })
  externalAttendees?: ActivityExternalAttendee[];

  @Prop({ type: String, trim: true, default: null })
  agenda?: string | null;

  @Prop({ type: String, trim: true, default: null })
  meetingNotes?: string | null;

  // Follow-up & Spawned Task Fields
  @Prop({ type: Date, default: null, index: true })
  followUpDate?: Date | null;

  @Prop({ type: String, trim: true, default: null })
  followUpReason?: string | null;

  @Prop({
    type: String,
    enum: Object.values(FollowUpStatus),
    default: null,
  })
  followUpStatus?: FollowUpStatus | null;

  @Prop({ type: Types.ObjectId, ref: 'Task', default: null })
  spawnedTaskId?: Types.ObjectId | null;

  @Prop({ type: [Object], default: [] })
  attachments?: ActivityAttachmentItem[];

  @Prop({ type: Object, default: null })
  aiMetadata?: ActivityAiMetadata | null;

  @Prop({ type: Date, default: null, index: true })
  deletedAt!: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  deletedBy!: Types.ObjectId | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const CrmActivitySchema = SchemaFactory.createForClass(CrmActivity);

CrmActivitySchema.index(
  { entityType: 1, entityId: 1, activityDate: -1, deletedAt: 1 },
  { name: 'idx_activities_entity_timeline' },
);
CrmActivitySchema.index(
  { entityType: 1, performedBy: 1, deletedAt: 1, activityDate: -1 },
  { name: 'idx_activities_type_performer_date' },
);
CrmActivitySchema.index(
  {
    performedBy: 1,
    type: 1,
    scheduledStartAt: 1,
    scheduledEndAt: 1,
    deletedAt: 1,
  },
  { name: 'idx_activities_meeting_schedule_conflict' },
);
