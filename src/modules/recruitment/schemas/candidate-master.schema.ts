import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { CandidateSource } from '../constants/recruitment.constant';

export type CandidateMasterDocument = HydratedDocument<CandidateMaster>;
export type CandidateMasterLean = CandidateMaster & { _id: Types.ObjectId };

@Schema({
  collection: 'recruitment_candidates',
  timestamps: true,
  versionKey: false,
})
export class CandidateMaster {
  @Prop({ type: String, required: true, trim: true, unique: true })
  candidateCode!: string;

  @Prop({
    type: String,
    required: false,
    trim: true,
    default: null,
    index: true,
  })
  name?: string | null;

  @Prop({ type: String, required: false, trim: true, default: null })
  mobile?: string | null;

  @Prop({ type: String, trim: true, default: null })
  alternateMobile?: string | null;

  @Prop({ type: String, trim: true, lowercase: true, default: null })
  email?: string | null;

  @Prop({ type: String, trim: true, default: null })
  location?: string | null;

  @Prop({ type: String, trim: true, default: null })
  preferredLocation?: string | null;

  @Prop({ type: String, trim: true, default: null })
  qualification?: string | null;

  @Prop({ type: Number, default: null, min: 0 })
  totalExperience?: number | null;

  @Prop({ type: Number, default: null, min: 0 })
  relevantExperience?: number | null;

  @Prop({ type: String, trim: true, default: null })
  currentCompany?: string | null;

  @Prop({ type: String, trim: true, default: null })
  currentDesignation?: string | null;

  @Prop({ type: [String], default: [] })
  skills!: string[];

  @Prop({
    type: String,
    enum: Object.values(CandidateSource),
    default: CandidateSource.EXECUTIVE_SOURCED,
  })
  sourceFirstAcquired!: CandidateSource;

  @Prop({ type: Date, default: null })
  latestContactedAt?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  updatedBy?: Types.ObjectId | null;

  @Prop({ type: Date, default: null, index: true })
  deletedAt?: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const CandidateMasterSchema =
  SchemaFactory.createForClass(CandidateMaster);

CandidateMasterSchema.index(
  { mobile: 1 },
  {
    name: 'uq_rec_candidates_mobile_active',
    unique: true,
    partialFilterExpression: {
      deletedAt: null,
      mobile: { $type: 'string' },
    },
  },
);

CandidateMasterSchema.index(
  { email: 1 },
  {
    name: 'uq_rec_candidates_email_active',
    unique: true,
    partialFilterExpression: {
      deletedAt: null,
      email: { $type: 'string' },
    },
  },
);
