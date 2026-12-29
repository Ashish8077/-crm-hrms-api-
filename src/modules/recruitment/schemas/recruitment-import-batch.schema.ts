import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export interface RecruitmentImportRowResult {
  rowNumber: number;
  status: 'IMPORTED' | 'DUPLICATE' | 'FAILED';
  candidateName?: string | null;
  mobile?: string | null;
  email?: string | null;
  errorReason?: string | null;
  candidateId?: Types.ObjectId | null;
  applicationId?: Types.ObjectId | null;
}

export type RecruitmentImportBatchDocument =
  HydratedDocument<RecruitmentImportBatch>;
export type RecruitmentImportBatchLean = RecruitmentImportBatch & {
  _id: Types.ObjectId;
};

@Schema({
  collection: 'recruitment_import_batches',
  timestamps: true,
  versionKey: false,
})
export class RecruitmentImportBatch {
  @Prop({ type: String, required: true, trim: true, unique: true })
  batchCode!: string;

  @Prop({ type: String, required: true, trim: true })
  fileName!: string;

  @Prop({ type: String, enum: ['CSV', 'XLSX'], required: true })
  fileType!: 'CSV' | 'XLSX';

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

  @Prop({
    type: Types.ObjectId,
    ref: 'RecruitmentTask',
    default: null,
  })
  taskId?: Types.ObjectId | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  assignToExecutiveId?: Types.ObjectId | null;

  @Prop({ type: String, trim: true, required: false })
  idempotencyKey?: string;

  @Prop({ type: Number, default: 0, min: 0 })
  totalRows!: number;

  @Prop({ type: Number, default: 0, min: 0 })
  validRows!: number;

  @Prop({ type: Number, default: 0, min: 0 })
  importedCount!: number;

  @Prop({ type: Number, default: 0, min: 0 })
  duplicateCount!: number;

  @Prop({ type: Number, default: 0, min: 0 })
  failedCount!: number;

  @Prop({ type: Array, default: [] })
  rowResults!: RecruitmentImportRowResult[];

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  createdBy!: Types.ObjectId;

  @Prop({ type: Date, required: true })
  submittedAt!: Date;

  createdAt?: Date;
  updatedAt?: Date;
}

export const RecruitmentImportBatchSchema = SchemaFactory.createForClass(
  RecruitmentImportBatch,
);

RecruitmentImportBatchSchema.index(
  { createdBy: 1, idempotencyKey: 1 },
  {
    name: 'uq_rec_import_creator_idempotency',
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  },
);
