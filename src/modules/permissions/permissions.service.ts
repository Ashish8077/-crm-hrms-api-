import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  buildPaginationMeta,
  calculateSkip,
} from '../../common/pagination/pagination.util';
import { PaginatedResult } from '../../common/pagination/types/pagination.types';
import { escapeRegExp } from '../../common/utils/regex.util';
import { SystemRole } from '../roles/constants/role.constant';
import { GetPermissionsQueryDto } from './dto/get-permissions-query.dto';
import { PermissionRepository } from './repositories/permission.repository';

export interface PermissionCatalogItemResponse {
  _id: string;
  key: string;
  module: string;
  action: string;
  description?: string;
  isActive: boolean;
}

@Injectable()
export class PermissionsService {
  constructor(
    private readonly permissionRepository: PermissionRepository,
    @Optional() @InjectConnection() private readonly connection?: Connection,
  ) {}

  async list(
    query: GetPermissionsQueryDto,
    actorRoleIds?: Types.ObjectId[],
  ): Promise<PaginatedResult<PermissionCatalogItemResponse>> {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = calculateSkip(page, limit);

    const filter: Record<string, unknown> = { isActive: true };

    if (query.includeInactive === true) {
      const isSuperAdmin = await this.isActorSuperAdmin(actorRoleIds);
      if (!isSuperAdmin) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Only Super Admin can view inactive permissions',
          HttpStatus.FORBIDDEN,
        );
      }
      delete filter.isActive;
    }

    if (query.module?.trim()) {
      filter.module = query.module.trim().toLowerCase();
    }

    if (query.search?.trim()) {
      const cleanSearch = escapeRegExp(query.search.trim());
      filter.$or = [
        { key: { $regex: cleanSearch, $options: 'i' } },
        { module: { $regex: cleanSearch, $options: 'i' } },
        { description: { $regex: cleanSearch, $options: 'i' } },
      ];
    }

    const { permissions, total } =
      await this.permissionRepository.findPaginated(skip, limit, filter);

    return {
      data: permissions.map((perm) => ({
        _id: perm._id.toString(),
        key: perm.key,
        module: perm.module,
        action: perm.action,
        description: perm.description,
        isActive: Boolean(perm.isActive),
      })),
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  private async isActorSuperAdmin(
    actorRoleIds?: Types.ObjectId[],
  ): Promise<boolean> {
    if (!actorRoleIds?.length || !this.connection) {
      return false;
    }
    const superAdminRole = await this.connection.collection('roles').findOne({
      _id: { $in: actorRoleIds },
      key: SystemRole.SUPER_ADMIN,
      isActive: true,
    });
    return Boolean(superAdminRole);
  }
}
