import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import {
  QuotationSequence,
  QuotationSequenceDocument,
} from '../schemas/quotation-sequence.schema';

@Injectable()
export class QuotationSequenceRepository {
  constructor(
    @InjectModel(QuotationSequence.name)
    private readonly sequenceModel: Model<QuotationSequenceDocument>,
  ) {}

  async getNextQuoteNumber(
    _legacyCompanyId?: Types.ObjectId | null,
    year = new Date().getFullYear(),
    session?: ClientSession,
  ): Promise<string> {
    // Organization-wide monotonic sequence prevents collisions across CRM Companies
    // and guarantees clean QT-ORG-YYYY-NNNN numbering while preserving legacy docs.
    const key = `QT-ORG-${year}`;

    const query = this.sequenceModel.findOneAndUpdate(
      { key },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after' },
    );
    if (session) query.session(session);

    const doc = await query.exec();
    return `QT-ORG-${year}-${String(doc.seq).padStart(4, '0')}`;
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
    return this.getNextQuoteNumber(null, new Date().getFullYear(), session);
  }
}
