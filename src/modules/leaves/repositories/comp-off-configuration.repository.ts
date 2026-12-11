import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import {
  CompOffConfiguration,
  CompOffConfigurationDocument,
  CompOffConfigurationLean,
} from '../schemas/comp-off-configuration.schema';
import { LEAVES_CONSTANTS } from '../constants/leaves.constant';

export interface UpsertCompOffConfigurationInput {
  validityDays?: number;
  minimumQualifyingMinutes?: number;
  fullDayThresholdMinutes?: number;
  updatedBy: Types.ObjectId;
}

@Injectable()
export class CompOffConfigurationRepository implements OnModuleInit {
  private readonly logger = new Logger(CompOffConfigurationRepository.name);

  constructor(
    @InjectModel(CompOffConfiguration.name)
    private readonly configModel: Model<CompOffConfigurationDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.configModel.syncIndexes();
      this.logger.log(
        'CompOffConfiguration indexes synchronized with MongoDB WiredTiger',
      );
    } catch (error) {
      this.logger.warn(
        `Failed to synchronize CompOffConfiguration indexes: ${(error as Error).message}`,
      );
    }
  }

  async findActive(
    session?: ClientSession,
  ): Promise<CompOffConfigurationLean | null> {
    const query = this.configModel.findOne({
      singletonKey: LEAVES_CONSTANTS.COMP_OFF_CONFIG_SINGLETON_KEY,
    });
    if (session) {
      query.session(session);
    }
    return query.lean<CompOffConfigurationLean>().exec();
  }

  async upsertSingleton(
    data: UpsertCompOffConfigurationInput,
    session?: ClientSession,
  ): Promise<CompOffConfigurationLean> {
    const setFields: Record<string, unknown> = {
      updatedBy: data.updatedBy,
    };

    if (data.validityDays !== undefined) {
      setFields.validityDays = data.validityDays;
    }
    if (data.minimumQualifyingMinutes !== undefined) {
      setFields.minimumQualifyingMinutes = data.minimumQualifyingMinutes;
    }
    if (data.fullDayThresholdMinutes !== undefined) {
      setFields.fullDayThresholdMinutes = data.fullDayThresholdMinutes;
    }

    const query = this.configModel.findOneAndUpdate(
      { singletonKey: LEAVES_CONSTANTS.COMP_OFF_CONFIG_SINGLETON_KEY },
      {
        $set: setFields,
        $setOnInsert: {
          singletonKey: LEAVES_CONSTANTS.COMP_OFF_CONFIG_SINGLETON_KEY,
          createdBy: data.updatedBy,
        },
        $inc: { __v: 1 },
      },
      {
        upsert: true,
        returnDocument: 'after',
        setDefaultsOnInsert: true,
        runValidators: true,
        session,
      },
    );

    const updated = await query.lean<CompOffConfigurationLean>().exec();
    return updated;
  }
}
