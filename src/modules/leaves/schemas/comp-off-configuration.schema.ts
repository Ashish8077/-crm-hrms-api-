import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { LEAVES_CONSTANTS } from '../constants/leaves.constant';

export type CompOffConfigurationDocument =
  HydratedDocument<CompOffConfiguration>;

export type CompOffConfigurationLean = CompOffConfiguration & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
  __v: number;
};

@Schema({
  collection: 'comp_off_configurations',
  timestamps: true,
  versionKey: '__v',
})
export class CompOffConfiguration {
  @Prop({
    type: String,
    required: true,
    default: LEAVES_CONSTANTS.COMP_OFF_CONFIG_SINGLETON_KEY,
    immutable: true,
  })
  singletonKey!: string;

  @Prop({
    type: Number,
    required: true,
    min: LEAVES_CONSTANTS.COMP_OFF_VALIDITY_DAYS_MIN,
    max: LEAVES_CONSTANTS.COMP_OFF_VALIDITY_DAYS_MAX,
    default: LEAVES_CONSTANTS.DEFAULT_COMP_OFF_VALIDITY_DAYS,
  })
  validityDays!: number;

  @Prop({
    type: Number,
    required: true,
    min: LEAVES_CONSTANTS.COMP_OFF_MINUTES_MIN,
    max: LEAVES_CONSTANTS.COMP_OFF_MINUTES_MAX,
    default: LEAVES_CONSTANTS.DEFAULT_COMP_OFF_MIN_QUALIFYING_MINUTES,
  })
  minimumQualifyingMinutes!: number;

  @Prop({
    type: Number,
    required: true,
    min: LEAVES_CONSTANTS.COMP_OFF_MINUTES_MIN,
    max: LEAVES_CONSTANTS.COMP_OFF_MINUTES_MAX,
    default: LEAVES_CONSTANTS.DEFAULT_COMP_OFF_FULL_DAY_THRESHOLD_MINUTES,
  })
  fullDayThresholdMinutes!: number;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  createdBy!: Types.ObjectId | null;

  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    default: null,
  })
  updatedBy!: Types.ObjectId | null;

  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
}

export const CompOffConfigurationSchema =
  SchemaFactory.createForClass(CompOffConfiguration);

CompOffConfigurationSchema.index(
  { singletonKey: 1 },
  { unique: true, name: 'uq_comp_off_configuration_singleton' },
);
