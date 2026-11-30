import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { Role, RoleDocument } from '../schemas/role.schema';
import {
  CreateCustomRoleData,
  RoleLean,
  UpdateCustomRoleData,
} from '../types/role.repository.types';

@Injectable()
export class RoleRepository {
  constructor(
    @InjectModel(Role.name)
    private readonly roleModel: Model<RoleDocument>,
  ) {}

  async createCustomRole(
    data: CreateCustomRoleData,
    session?: ClientSession,
  ): Promise<RoleDocument> {
    const role = new this.roleModel(data);
    return role.save({ session });
  }

  async findById(
    id: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<RoleLean | null> {
    const query = this.roleModel.findById(id);
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  async findByKey(
    key: string,
    session?: ClientSession,
  ): Promise<RoleLean | null> {
    const query = this.roleModel.findOne({ key }).lean();
    if (session) {
      query.session(session);
    }
    return query.exec();
  }

  async findDefaultEmployeeRole(
    session?: ClientSession,
  ): Promise<RoleLean | null> {
    const query = this.roleModel.findOne({
      isDefault: true,
      isActive: true,
    });
    if (session) {
      query.session(session);
    }
    return query.lean().exec();
  }

  async clearDefault(
    excludeId?: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<void> {
    const filter: Record<string, unknown> = { isDefault: true };
    if (excludeId) {
      filter._id = { $ne: new Types.ObjectId(excludeId.toString()) };
    }
    await this.roleModel.updateMany(
      filter,
      { $set: { isDefault: false } },
      { session },
    );
  }

  async setDefaultRole(
    id: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<RoleLean | null> {
    await this.clearDefault(id, session);
    return this.roleModel
      .findByIdAndUpdate(
        id,
        { $set: { isDefault: true } },
        { new: true, runValidators: true, session },
      )
      .lean()
      .exec();
  }

  async updateCustomRole(
    id: Types.ObjectId | string,
    data: UpdateCustomRoleData,
    session?: ClientSession,
    expectedPermissionIds?: Types.ObjectId[],
  ): Promise<RoleDocument | null> {
    const filter: Record<string, unknown> = { _id: id };
    if (expectedPermissionIds !== undefined) {
      filter.permissionIds = expectedPermissionIds;
    }

    return this.roleModel
      .findOneAndUpdate(
        filter,
        { $set: data },
        {
          new: true,
          runValidators: true,
          session,
        },
      )
      .lean()
      .exec();
  }

  async updateStatus(
    id: Types.ObjectId | string,
    isActive: boolean,
    session?: ClientSession,
  ): Promise<RoleLean | null> {
    return this.roleModel
      .findByIdAndUpdate(
        id,
        { $set: { isActive } },
        {
          new: true,
          runValidators: true,
          session,
        },
      )
      .lean()
      .exec();
  }

  async findAll(filter: Record<string, unknown> = {}): Promise<RoleLean[]> {
    return this.roleModel.find(filter).sort({ name: 1 }).lean().exec();
  }

  async findPaginated(
    skip: number,
    limit: number,
    filter: Record<string, unknown> = {},
  ): Promise<{ roles: RoleLean[]; total: number }> {
    const [roles, total] = await Promise.all([
      this.roleModel
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
        .exec(),
      this.roleModel.countDocuments(filter).exec(),
    ]);

    return { roles, total };
  }

  async findByIds(
    roleIds: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<RoleLean[]> {
    const query = this.roleModel.find({
      _id: { $in: roleIds },
    });

    if (session) {
      query.session(session);
    }

    return query.lean().exec();
  }

  async findActiveByIds(
    roleIds: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<RoleLean[]> {
    const query = this.roleModel.find({
      _id: { $in: roleIds },
      isActive: true,
    });

    if (session) {
      query.session(session);
    }

    return query.lean().exec();
  }

  async deleteById(
    id: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<boolean> {
    const result = await this.roleModel
      .findByIdAndDelete(id, { session })
      .exec();
    return !!result;
  }
}
