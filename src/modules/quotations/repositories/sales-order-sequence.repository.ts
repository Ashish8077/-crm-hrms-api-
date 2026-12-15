import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import {
  SalesOrderSequence,
  SalesOrderSequenceDocument,
} from '../schemas/sales-order-sequence.schema';

@Injectable()
export class SalesOrderSequenceRepository {
  constructor(
    @InjectModel(SalesOrderSequence.name)
    private readonly sequenceModel: Model<SalesOrderSequenceDocument>,
  ) {}

  async getNextOrderNumber(
    _legacyCompanyId?: Types.ObjectId | null,
    year = new Date().getFullYear(),
    session?: ClientSession,
  ): Promise<string> {
    const key = `SO-ORG-${year}`;

    const query = this.sequenceModel.findOneAndUpdate(
      { key },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after' },
    );
    if (session) query.session(session);

    const doc = await query.exec();
    return `SO-ORG-${year}-${String(doc.seq).padStart(4, '0')}`;
  }

  async getNextSequence(
    companyIdOrSession?: Types.ObjectId | ClientSession | null,
    sessionArg?: ClientSession,
  ): Promise<string> {
    const isClientSession =
      companyIdOrSession &&
      typeof companyIdOrSession === 'object' &&
      'inTransaction' in companyIdOrSession;
    const session = isClientSession ? companyIdOrSession : sessionArg;
    return this.getNextOrderNumber(null, new Date().getFullYear(), session);
  }
}
