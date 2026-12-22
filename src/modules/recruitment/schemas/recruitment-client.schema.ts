import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { RecruitmentClientStatus } from '../constants/recruitment.constant';

export type RecruitmentClientDocument = HydratedDocument<RecruitmentClient>;
export type RecruitmentClientLean = RecruitmentClient & { _id: Types.ObjectId };

@Schema({
  collection: 'recruitment_clients',
  timestamps: true,
  versionKey: false,
})
export class RecruitmentClient {
  @Prop({ type: String, required: true, trim: true, unique: true })
  clientCode!: string;

  @Prop({
    type: String,
    required: false,
    trim: true,
    default: null,
    index: true,
  })
  name?: string | null;

  @Prop({ type: String, trim: true, default: null })
  industry?: string | null;

  @Prop({ type: String, trim: true, default: null })
  website?: string | null;

  @Prop({ type: Types.ObjectId, ref: 'Company', default: null, index: true })
  companyId?: Types.ObjectId | null;

  @Prop({ type: String, trim: true, default: null })
  spocName?: string | null;

  @Prop({ type: String, trim: true, lowercase: true, default: null })
  spocEmail?: string | null;

  @Prop({ type: String, trim: true, default: null })
  spocPhone?: string | null;

  @Prop({ type: String, trim: true, default: null })
  alternatePhone?: string | null;

  @Prop({ type: String, trim: true, default: null })
  location?: string | null;

  @Prop({ type: String, trim: true, default: null })
  address?: string | null;

  @Prop({ type: String, trim: true, default: null })
  city?: string | null;

  @Prop({ type: String, trim: true, default: null })
  state?: string | null;

  @Prop({ type: String, trim: true, default: null })
  country?: string | null;

  @Prop({ type: String, trim: true, default: null })
  description?: string | null;

  @Prop({
    type: String,
    enum: Object.values(RecruitmentClientStatus),
    default: RecruitmentClientStatus.DRAFT,
    index: true,
  })
  status!: RecruitmentClientStatus;

  @Prop({ type: String, trim: true, default: null })
  notes?: string | null;

  @Prop({ type: String, trim: true, default: null })
  internalNotes?: string | null;

  @Prop({ type: Date, default: null })
  submittedAt?: Date | null;

  @Prop({ type: Date, default: null })
  timestamp?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  ownerHrManagerId!: Types.ObjectId;

  @Prop({ type: [Types.ObjectId], ref: 'User', default: [], index: true })
  teamUserIds!: Types.ObjectId[];

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  updatedBy?: Types.ObjectId | null;

  @Prop({ type: Date, default: null, index: true })
  deletedAt?: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const RecruitmentClientSchema =
  SchemaFactory.createForClass(RecruitmentClient);

RecruitmentClientSchema.index(
  { status: 1, ownerHrManagerId: 1, deletedAt: 1 },
  { name: 'idx_rec_clients_status_owner_del' },
);
