import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, ClientSession } from 'mongoose';
import { Designation } from '../schemas/designation.schema';
import { ListDesignationsQueryDto } from '../dto/list-designations-query.dto';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { escapeRegExp } from '../../../common/utils/regex.util';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';

@Injectable()
export class DesignationRepository {
  constructor(
    @InjectModel(Designation.name)
    private readonly designationModel: Model<Designation>,
  ) {}

  async create(
    data: Partial<Designation>,
    session?: ClientSession,
  ): Promise<Designation & { _id: Types.ObjectId }> {
    const created = new this.designationModel(data);
    const saved = await created.save({ session });
    return saved.toObject();
  }

  async findById(
    id: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<Designation | null> {
    const query = this.designationModel.findOne({ _id: id, deletedAt: null });
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  async findNamesByIds(
    ids: ReadonlyArray<Types.ObjectId | string>,
  ): Promise<Map<string, string>> {
    const uniqueIds: Types.ObjectId[] = [];
    const seen = new Set<string>();
    for (const rawId of ids) {
      const idStr = rawId?.toString().trim();
      if (idStr && !seen.has(idStr) && Types.ObjectId.isValid(idStr)) {
        seen.add(idStr);
        uniqueIds.push(new Types.ObjectId(idStr));
      }
    }
    const nameMap = new Map<string, string>();
    if (uniqueIds.length === 0) {
      return nameMap;
    }
    const docs = await this.designationModel
      .find({ _id: { $in: uniqueIds }, deletedAt: null })
      .select('_id name')
      .lean<Array<{ _id: Types.ObjectId; name: string }>>()
      .exec();
    for (const doc of docs) {
      nameMap.set(doc._id.toString(), doc.name);
    }
    return nameMap;
  }

  /**
   * Acquires a document-level write lock on an active, non-deleted designation within a transaction
   * without modifying business fields or timestamps.
   */
  async lockActiveById(
    id: Types.ObjectId | string,
    session: ClientSession,
  ): Promise<Designation | null> {
    return this.designationModel
      .findOneAndUpdate(
        { _id: id, deletedAt: null, isActive: true },
        { $inc: { _txLock: 1 } },
        { new: true, timestamps: false, strict: false, session },
      )
      .lean()
      .exec();
  }

  async findByName(
    name: string,
    excludeId?: Types.ObjectId,
    session?: ClientSession,
  ): Promise<(Designation & { _id: Types.ObjectId }) | null> {
    const queryObj: Record<string, any> = {
      name: { $regex: new RegExp(`^${escapeRegExp(name)}$`, 'i') },
      deletedAt: null,
    };

    if (excludeId) {
      queryObj._id = { $ne: excludeId };
    }

    const query = this.designationModel.findOne(queryObj);
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  async findList(
    queryDto: ListDesignationsQueryDto,
  ): Promise<PaginatedResult<Designation>> {
    const { page = 1, limit = 20, search, isActive } = queryDto;

    const query: Record<string, any> = {
      deletedAt: null,
    };

    if (search) {
      const cleanSearch = escapeRegExp(search.trim());
      query.name = { $regex: cleanSearch, $options: 'i' };
    }

    if (isActive !== undefined) {
      query.isActive = isActive;
    }

    const [data, total] = await Promise.all([
      this.designationModel
        .find(query)
        .sort({ name: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.designationModel.countDocuments(query).exec(),
    ]);

    return {
      data,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async updateById(
    id: Types.ObjectId,
    data: Partial<Designation>,
    session?: ClientSession,
  ): Promise<Designation | null> {
    const query = this.designationModel.findOneAndUpdate(
      { _id: id, deletedAt: null },
      { $set: data },
      { new: true, runValidators: true },
    );
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  async updateStatus(
    id: Types.ObjectId,
    isActive: boolean,
    session?: ClientSession,
  ): Promise<Designation | null> {
    const query = this.designationModel.findOneAndUpdate(
      { _id: id, deletedAt: null },
      { $set: { isActive } },
      { new: true, runValidators: true },
    );
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  async softDelete(
    id: Types.ObjectId,
    deletedBy: Types.ObjectId,
    session?: ClientSession,
  ): Promise<Designation | null> {
    const query = this.designationModel.findOneAndUpdate(
      { _id: id, deletedAt: null },
      {
        $set: {
          deletedAt: new Date(),
          deletedBy,
          isActive: false,
        },
      },
      { new: true, runValidators: true },
    );
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }
}
