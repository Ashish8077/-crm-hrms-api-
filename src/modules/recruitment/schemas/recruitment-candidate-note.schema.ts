import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { CandidateNoteType } from '../constants/recruitment.constant';

export type CandidateNoteDocument = HydratedDocument<CandidateNote>;
export type CandidateNoteLean = CandidateNote & { _id: Types.ObjectId };

@Schema({
  collection: 'recruitment_candidate_notes',
  timestamps: true,
  versionKey: false,
})
export class CandidateNote {
  @Prop({ type: String, required: true, trim: true, unique: true })
  noteCode!: string;

  @Prop({
    type: Types.ObjectId,
    ref: 'CandidateMaster',
    required: true,
    index: true,
  })
  candidateId!: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'CandidateApplication',
    required: true,
    index: true,
  })
  applicationId!: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'RecruitmentClient',
    required: true,
    index: true,
  })
  clientId!: Types.ObjectId;

  @Prop({
    type: Types.ObjectId,
    ref: 'RecruitmentJob',
    required: true,
    index: true,
  })
  jobId!: Types.ObjectId;

  @Prop({ type: String, trim: true, default: null })
  note?: string | null;

  @Prop({
    type: String,
    enum: Object.values(CandidateNoteType),
    default: CandidateNoteType.GENERAL,
    index: true,
  })
  noteType!: CandidateNoteType;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: String, trim: true, required: true })
  createdByName!: string;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  updatedBy?: Types.ObjectId | null;

  @Prop({ type: String, trim: true, default: null })
  updatedByName?: string | null;

  @Prop({ type: Date, required: true })
  submittedAt!: Date;

  @Prop({ type: Date, required: true })
  timestamp!: Date;

  @Prop({ type: Date, default: null, index: true })
  deletedAt?: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  deletedBy?: Types.ObjectId | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const CandidateNoteSchema = SchemaFactory.createForClass(CandidateNote);

CandidateNoteSchema.index(
  { applicationId: 1, deletedAt: 1, createdAt: -1 },
  { name: 'idx_rec_notes_app_del_created' },
);
CandidateNoteSchema.index(
  { candidateId: 1, deletedAt: 1, createdAt: -1 },
  { name: 'idx_rec_notes_cand_del_created' },
);
