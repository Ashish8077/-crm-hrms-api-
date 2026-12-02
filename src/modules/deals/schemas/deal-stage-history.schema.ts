import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { DealStage } from '../constants/deal-stage.constant';

@Schema({ _id: true, timestamps: false })
export class DealStageHistory {
  _id!: Types.ObjectId;

  @Prop({
    type: String,
    enum: [...Object.values(DealStage), null],
    default: null,
  })
  previousStage?: DealStage | null;

  @Prop({
    type: String,
    enum: Object.values(DealStage),
    required: true,
  })
  newStage!: DealStage;

  @Prop({ type: Number, min: 0, max: 100, default: null })
  previousProbability?: number | null;

  @Prop({ type: Number, min: 0, max: 100, required: true })
  newProbability!: number;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  changedBy!: Types.ObjectId;

  @Prop({ type: Date, required: true, default: Date.now })
  changedAt!: Date;

  @Prop({ type: String, trim: true, default: null })
  reason?: string | null;
}

export const DealStageHistorySchema =
  SchemaFactory.createForClass(DealStageHistory);
