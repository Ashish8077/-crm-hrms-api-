import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { Permission, PermissionDocument } from '../schemas/permission.schema';

@Injectable()
export class PermissionRepository {
  constructor(
    @InjectModel(Permission.name)
    private readonly permissionModel: Model<PermissionDocument>,
  ) {}

  /**
   * Find permissions by their IDs (including inactive ones, e.g. for cleanup/removal validation).
   */
  async findByIds(
    permissionIds: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<(Permission & { _id: Types.ObjectId })[]> {
    if (permissionIds.length === 0) {
      return [];
    }
    const query = this.permissionModel.find({
      _id: { $in: permissionIds },
    });
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  /**
   * Find active permissions by their IDs.
   * Uses lean() for performance since these are read-only validation queries.
   */
  async findActiveByIds(
    permissionIds: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<(Permission & { _id: Types.ObjectId })[]> {
    const query = this.permissionModel.find({
      _id: { $in: permissionIds },
      isActive: true,
    });
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  /**
   * Find an active permission by its key (e.g. 'users.create').
   */
  async findActiveByKey(
    key: string,
  ): Promise<(Permission & { _id: Types.ObjectId }) | null> {
    return this.permissionModel
      .findOne({
        key,
        isActive: true,
      })
      .lean()
      .exec();
  }

  /**
   * Find active permissions by their keys (e.g. ['users.create', 'users.view']).
   */
  async findActiveByKeys(
    keys: string[],
  ): Promise<(Permission & { _id: Types.ObjectId })[]> {
    return this.permissionModel
      .find({
        key: { $in: keys },
        isActive: true,
      })
      .lean()
      .exec();
  }

  /**
   * Find all active permissions in the system.
   */
  async findAllActive(): Promise<(Permission & { _id: Types.ObjectId })[]> {
    return this.permissionModel.find({ isActive: true }).lean().exec();
  }

  /**
   * Find paginated permissions sorted deterministically by module and key.
   */
  async findPaginated(
    skip: number,
    limit: number,
    filter: Record<string, unknown> = { isActive: true },
  ): Promise<{
    permissions: (Permission & { _id: Types.ObjectId })[];
    total: number;
  }> {
    const [permissions, total] = await Promise.all([
      this.permissionModel
        .find(filter)
        .sort({ module: 1, key: 1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.permissionModel.countDocuments(filter).exec(),
    ]);

    return { permissions, total };
  }
}
