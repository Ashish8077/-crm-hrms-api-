import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, ClientSession } from 'mongoose';
import { Team } from '../schemas/team.schema';
import { ListTeamsQueryDto } from '../dto/list-teams-query.dto';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { escapeRegExp } from '../../../common/utils/regex.util';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';

export type TeamLean = Team & { _id: Types.ObjectId };

@Injectable()
export class TeamRepository {
  constructor(
    @InjectModel(Team.name)
    private readonly teamModel: Model<Team>,
  ) {}

  async create(
    data: Partial<Team>,
    session?: ClientSession,
  ): Promise<TeamLean> {
    const created = new this.teamModel(data);
    const saved = await created.save({ session });
    return saved.toObject();
  }

  async findById(
    id: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<TeamLean | null> {
    const query = this.teamModel.findOne({ _id: id, deletedAt: null });
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  /**
   * Acquires a document-level write lock on an active, non-deleted team within a transaction
   * without modifying business fields or timestamps.
   */
  async lockActiveById(
    id: Types.ObjectId | string,
    session: ClientSession,
  ): Promise<TeamLean | null> {
    return this.teamModel
      .findOneAndUpdate(
        { _id: id, deletedAt: null, isActive: true },
        { $inc: { _txLock: 1 } },
        { new: true, timestamps: false, strict: false, session },
      )
      .lean<TeamLean>()
      .exec();
  }

  async findByNameAndDepartment(
    name: string,
    departmentId: Types.ObjectId | string,
    excludeId?: Types.ObjectId,
    session?: ClientSession,
  ): Promise<TeamLean | null> {
    const queryObj: Record<string, any> = {
      name: { $regex: new RegExp(`^${escapeRegExp(name)}$`, 'i') },
      departmentId: new Types.ObjectId(departmentId),
      deletedAt: null,
    };
    if (excludeId) {
      queryObj._id = { $ne: excludeId };
    }
    const query = this.teamModel.findOne(queryObj);
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  async findList(
    queryDto: ListTeamsQueryDto,
  ): Promise<PaginatedResult<TeamLean>> {
    const { page = 1, limit = 20, search, isActive, departmentId } = queryDto;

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

    if (departmentId) {
      query.departmentId = new Types.ObjectId(departmentId);
    }

    const [data, total] = await Promise.all([
      this.teamModel
        .find(query)
        .sort({ name: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.teamModel.countDocuments(query).exec(),
    ]);

    return {
      data,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async updateById(
    id: Types.ObjectId,
    data: Partial<Team>,
    session?: ClientSession,
  ): Promise<TeamLean | null> {
    const query = this.teamModel.findOneAndUpdate(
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
  ): Promise<TeamLean | null> {
    const query = this.teamModel.findOneAndUpdate(
      { _id: id, deletedAt: null },
      { $set: { isActive } },
      { new: true, runValidators: true },
    );
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  async existsActiveByDepartment(
    departmentId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<boolean> {
    const normalizedId =
      typeof departmentId === 'string'
        ? new Types.ObjectId(departmentId)
        : departmentId;
    const query = this.teamModel.exists({
      departmentId: normalizedId,
      isActive: true,
      deletedAt: null,
    });
    if (session) {
      query.session(session);
    }
    const found = await query.exec();
    return Boolean(found);
  }

  async softDelete(
    id: Types.ObjectId,
    deletedBy: Types.ObjectId,
    session?: ClientSession,
  ): Promise<TeamLean | null> {
    const query = this.teamModel.findOneAndUpdate(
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

  async findNamesByIds(
    ids: ReadonlyArray<Types.ObjectId | string>,
  ): Promise<Map<string, string>> {
    const seen = new Set<string>();
    const uniqueIds: Types.ObjectId[] = [];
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
    const docs = await this.teamModel
      .find({ _id: { $in: uniqueIds }, deletedAt: null })
      .select('_id name')
      .lean<Array<{ _id: Types.ObjectId; name: string }>>()
      .exec();
    for (const doc of docs) {
      nameMap.set(doc._id.toString(), doc.name);
    }
    return nameMap;
  }
}
