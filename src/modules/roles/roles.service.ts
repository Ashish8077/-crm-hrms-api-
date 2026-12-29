import {
  Injectable,
  HttpStatus,
  Inject,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Types, Connection, ClientSession } from 'mongoose';
import { RoleRepository } from './repositories/role.repository';
import { PermissionRepository } from '../permissions/repositories/permission.repository';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuthorizationService } from '../authorization/authorization.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { UpdateRolePermissionsDto } from './dto/update-role-permissions.dto';
import { UpdateRoleStatusDto } from './dto/update-role-status.dto';
import {
  isProtectedRolePermissionKey,
  SystemRole,
} from './constants/role.constant';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { RedisService } from '../../common/redis/redis.service';
import { DASHBOARD_DEALS_EPOCH_KEY } from '../dashboard/constants/dashboard-cache.constant';
import { RoleDocument } from './schemas/role.schema';
import { RoleLean } from './types/role.repository.types';
import { RoleMapper, RoleResponse } from './mappers/role.mapper';
import { ClientMetadata } from '../../common/types/client-metadata.type';

import { GetRolesQueryDto } from './dto/get-roles-query.dto';
import { escapeRegExp } from '../../common/utils/regex.util';
import { PaginatedResult } from '../../common/pagination/types/pagination.types';
import {
  calculateSkip,
  buildPaginationMeta,
} from '../../common/pagination/pagination.util';

type RoleChange = {
  from: unknown;
  to: unknown;
};

interface ActorAuthority {
  isSuperAdmin: boolean;
  actorRoleIds: Set<string>;
  heldPermissionIds: Set<string>;
}

@Injectable()
export class RolesService {
  constructor(
    private readonly roleRepository: RoleRepository,
    private readonly permissionRepository: PermissionRepository,
    private readonly auditLogsService: AuditLogsService,
    @InjectConnection() private readonly connection: Connection,
    @Optional()
    @Inject(forwardRef(() => AuthorizationService))
    private readonly authorizationService?: AuthorizationService,
    @Optional()
    private readonly redisService?: RedisService,
  ) {}

  private async bumpAnalyticsEpoch(): Promise<void> {
    if (typeof this.redisService?.incr !== 'function') return;
    try {
      await this.redisService.incr(DASHBOARD_DEALS_EPOCH_KEY);
    } catch {
      // Fail-open cache epoch bump
    }
  }

  /**
   * Enforces RBAC Rule 7 & 8: Only Super Admin may delegate arbitrary permissions;
   * any non-Super Admin explicitly authorized to create/edit roles cannot grant permissions
   * that they do not personally hold.
   */
  private async assertActorCanDelegatePermissions(
    actorId: Types.ObjectId,
    permissionIds: Types.ObjectId[],
  ): Promise<void> {
    if (!this.authorizationService || permissionIds.length === 0) {
      return;
    }

    const { isSuperAdmin, heldPermissionIds } =
      await this.authorizationService.getActorAuthority(actorId);

    if (isSuperAdmin) {
      return;
    }

    const unauthorizedIds = permissionIds.filter(
      (id) => !heldPermissionIds.has(id.toString()),
    );

    if (unauthorizedIds.length > 0) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Privilege escalation blocked: cannot grant permissions you are not authorized to delegate',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  /**
   * Ensures a non-Super Admin actor cannot weaken, hijack, or delete a role
   * that carries permissions outside the actor's own authority.
   */
  private async assertActorCanManageTargetRole(
    actorId: Types.ObjectId,
    targetRolePermissionIds: Types.ObjectId[],
  ): Promise<void> {
    if (!this.authorizationService) {
      return;
    }

    const { isSuperAdmin, heldPermissionIds } =
      await this.authorizationService.getActorAuthority(actorId);

    if (isSuperAdmin) {
      return;
    }

    const outOfScope = targetRolePermissionIds.some(
      (id) => !heldPermissionIds.has(id.toString()),
    );
    if (outOfScope) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only Super Admin or an actor holding all target role permissions may manage this role',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  async create(
    dto: CreateRoleDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<RoleResponse> {
    const { ipAddress, userAgent } = clientMetadata;

    if (dto.key.toLowerCase().trim() === (SystemRole.SUPER_ADMIN as string)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Cannot create a role with reserved key '${SystemRole.SUPER_ADMIN}'`,
        HttpStatus.FORBIDDEN,
      );
    }

    const existingRole = await this.roleRepository.findByKey(dto.key);
    if (existingRole) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Role with key '${dto.key}' already exists`,
        HttpStatus.CONFLICT,
      );
    }

    const uniquePermissionIds = Array.from(
      new Set(dto.permissionIds.map((id) => id.toString())),
    ).map((id) => new Types.ObjectId(id));

    const validatedPermissions =
      await this.validatePermissions(uniquePermissionIds);
    const actorAuthority = await this.resolveActorAuthority(
      actorId,
      clientMetadata.actorRoleIds,
    );
    const normalizedKey = dto.key.toLowerCase().trim();
    const isReservedSystemKey = (
      Object.values(SystemRole) as string[]
    ).includes(normalizedKey);
    if (isReservedSystemKey && !actorAuthority.isSuperAdmin) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Only Super Admin can create a role with reserved key '${normalizedKey}'`,
        HttpStatus.FORBIDDEN,
      );
    }
    this.assertCanDelegatePermissions(actorAuthority, validatedPermissions);

    if (
      dto.isDefault &&
      validatedPermissions.some((p) => isProtectedRolePermissionKey(p.key))
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'A role holding protected governance or cross-branch global permissions cannot be set as the default employee role',
        HttpStatus.FORBIDDEN,
      );
    }

    const roleData = RoleMapper.toCreateRole(dto, uniquePermissionIds);

    const newRole = await this.connection.transaction(
      async (session: ClientSession) => {
        if (dto.isDefault) {
          await this.roleRepository.clearDefault(undefined, session);
        }

        const role = await this.roleRepository.createCustomRole(
          roleData,
          session,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.ROLE_CREATED,
            targetId: role._id,
            targetModel: AuditTargetModel.ROLE,
            details: {
              key: role.key,
              name: role.name,
            },
            userAgent,
            ipAddress,
          },
          session,
        );
        return role;
      },
    );

    await this.bumpAnalyticsEpoch();
    return RoleMapper.toResponse(newRole);
  }

  async findAll(
    query: GetRolesQueryDto,
  ): Promise<PaginatedResult<RoleResponse>> {
    const { page = 1, limit = 20, isActive, isSystemRole, search } = query;
    const skip = calculateSkip(page, limit);

    const filter: Record<string, unknown> = {};

    if (isActive !== undefined) {
      filter.isActive = isActive;
    }

    if (isSystemRole !== undefined) {
      filter.isSystemRole = isSystemRole;
    }

    if (search) {
      const cleanSearch = escapeRegExp(search.trim());
      filter.$or = [
        { name: { $regex: cleanSearch, $options: 'i' } },
        { key: { $regex: cleanSearch, $options: 'i' } },
      ];
    }

    const { roles, total } = await this.roleRepository.findPaginated(
      skip,
      limit,
      filter,
    );

    return {
      data: roles.map((role) => RoleMapper.toResponse(role as RoleDocument)),
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async update(
    id: Types.ObjectId,
    data: UpdateRoleDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<RoleResponse> {
    const { ipAddress, userAgent } = clientMetadata;

    if (
      data.name === undefined &&
      data.description === undefined &&
      data.isDefault === undefined
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'At least one field must be provided for update',
        HttpStatus.BAD_REQUEST,
      );
    }

    const updatedRole = await this.connection.transaction(
      async (session: ClientSession) => {
        const role = await this.roleRepository.findById(id, session);
        if (!role) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Role not found',
            HttpStatus.NOT_FOUND,
          );
        }

        if (
          role.isSystemRole ||
          role.key === (SystemRole.SUPER_ADMIN as string)
        ) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Superadmin role cannot be modified',
            HttpStatus.FORBIDDEN,
          );
        }

        const actorAuthority = await this.resolveActorAuthority(
          actorId,
          clientMetadata.actorRoleIds,
          session,
        );
        await this.assertCanModifyTargetRole(actorAuthority, role, session);

        if (data.isDefault === true) {
          if (!role.isActive) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              'Cannot set an inactive role as default employee role',
              HttpStatus.BAD_REQUEST,
            );
          }
          await this.assertRoleHasNoProtectedPermissions(
            role.permissionIds || [],
            session,
          );
        }

        const changes: Record<string, RoleChange> = {};

        if (data.name !== undefined && data.name !== role.name) {
          changes.name = { from: role.name, to: data.name };
        }

        if (
          data.description !== undefined &&
          data.description !== role.description
        ) {
          changes.description = {
            from: role.description ?? undefined,
            to: data.description,
          };
        }

        if (data.isDefault !== undefined && data.isDefault !== role.isDefault) {
          changes.isDefault = {
            from: role.isDefault ?? false,
            to: data.isDefault,
          };
          if (data.isDefault) {
            await this.roleRepository.clearDefault(id, session);
          }
        }

        if (Object.keys(changes).length === 0) {
          return role as unknown as RoleDocument;
        }

        const updateData = RoleMapper.toUpdateRole({
          name: changes.name ? data.name : undefined,
          description: changes.description ? data.description : undefined,
          isDefault: changes.isDefault ? data.isDefault : undefined,
        });

        const updated = await this.roleRepository.updateCustomRole(
          id,
          updateData,
          session,
        );

        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Role not found',
            HttpStatus.NOT_FOUND,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.ROLE_UPDATED,
            targetId: updated._id,
            targetModel: AuditTargetModel.ROLE,
            details: {
              roleKey: updated.key,
              roleName: updated.name,
              changes,
            },
            ipAddress,
            userAgent,
          },
          session,
        );

        return updated;
      },
    );

    await this.bumpAnalyticsEpoch();
    return RoleMapper.toResponse(updatedRole);
  }

  async updatePermissions(
    id: Types.ObjectId,
    dto: UpdateRolePermissionsDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<RoleResponse> {
    const hasAdd = dto.addPermissionIds !== undefined;
    const hasRemove = dto.removePermissionIds !== undefined;

    if (hasAdd && hasRemove) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot provide both addPermissionIds and removePermissionIds in a single request',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!hasAdd && !hasRemove) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Either addPermissionIds or removePermissionIds must be provided',
        HttpStatus.BAD_REQUEST,
      );
    }

    const rawInputIds = hasAdd
      ? (dto.addPermissionIds ?? [])
      : (dto.removePermissionIds ?? []);
    if (!Array.isArray(rawInputIds) || rawInputIds.length === 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `${hasAdd ? 'addPermissionIds' : 'removePermissionIds'} must be a non-empty array`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const uniqueTargetIds = this.parseUniqueObjectIds(rawInputIds);
    const { ipAddress, userAgent } = clientMetadata;
    const actorAuthority = await this.resolveActorAuthority(
      actorId,
      clientMetadata.actorRoleIds,
    );
    const maxAttempts = 5;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const updatedRole = await this.connection.transaction(
          async (session: ClientSession) => {
            const role = await this.roleRepository.findById(id, session);
            if (!role) {
              throw new AppError(
                ErrorCode.RESOURCE_NOT_FOUND,
                'Role not found',
                HttpStatus.NOT_FOUND,
              );
            }

            if (
              role.isSystemRole ||
              role.key === (SystemRole.SUPER_ADMIN as string)
            ) {
              throw new AppError(
                ErrorCode.FORBIDDEN,
                'Superadmin role cannot be modified',
                HttpStatus.FORBIDDEN,
              );
            }

            await this.assertCanModifyTargetRole(actorAuthority, role, session);

            const existingIds = role.permissionIds ?? [];
            await this.assertActorCanManageTargetRole(actorId, existingIds);

            const nextIds = await this.computeAddOrRemovePermissions(
              existingIds,
              uniqueTargetIds,
              hasAdd ? 'add' : 'remove',
              actorAuthority,
            );

            if (!nextIds) {
              return role as unknown as RoleDocument;
            }

            const existingSet = new Set(
              existingIds.map((pid) => pid.toString()),
            );
            const nextSet = new Set(nextIds.map((pid) => pid.toString()));
            const addedPermissionIds = hasAdd
              ? nextIds.filter((pid) => !existingSet.has(pid.toString()))
              : undefined;
            const removedPermissionIds = !hasAdd
              ? existingIds
                  .filter((pid) => !nextSet.has(pid.toString()))
                  .map((pid) => pid.toString())
              : undefined;

            if (addedPermissionIds && addedPermissionIds.length > 0) {
              await this.assertActorCanDelegatePermissions(
                actorId,
                addedPermissionIds,
              );
              if (role.isDefault) {
                await this.assertRoleHasNoProtectedPermissions(
                  addedPermissionIds,
                  session,
                );
              }
            }

            const updated = await this.roleRepository.updateCustomRole(
              id,
              { permissionIds: nextIds },
              session,
              existingIds,
            );

            if (!updated) {
              const stillExists = await this.roleRepository.findById(
                id,
                session,
              );
              if (!stillExists) {
                throw new AppError(
                  ErrorCode.RESOURCE_NOT_FOUND,
                  'Role not found',
                  HttpStatus.NOT_FOUND,
                );
              }
              throw new AppError(
                ErrorCode.CONCURRENT_MODIFICATION,
                'Role permissions were modified concurrently',
                HttpStatus.CONFLICT,
              );
            }

            await this.auditLogsService.createAuditLog(
              {
                actorId,
                action: AuditAction.ROLE_UPDATED,
                targetId: updated._id,
                targetModel: AuditTargetModel.ROLE,
                details: {
                  roleKey: updated.key,
                  roleName: updated.name,
                  changes: {
                    permissionIds: {
                      from: existingIds.map((pid) => pid.toString()),
                      to: nextIds.map((pid) => pid.toString()),
                    },
                  },
                  ...(addedPermissionIds
                    ? {
                        addedPermissionIds: addedPermissionIds.map((pid) =>
                          pid.toString(),
                        ),
                      }
                    : {}),
                  ...(removedPermissionIds ? { removedPermissionIds } : {}),
                },
                ipAddress,
                userAgent,
              },
              session,
            );

            return updated;
          },
        );

        await this.bumpAnalyticsEpoch();
        return RoleMapper.toResponse(updatedRole);
      } catch (error: unknown) {
        if (
          error instanceof AppError &&
          error.code === ErrorCode.CONCURRENT_MODIFICATION &&
          attempt < maxAttempts
        ) {
          continue;
        }
        throw error;
      }
    }

    throw new AppError(
      ErrorCode.CONCURRENT_MODIFICATION,
      'Role permissions were modified concurrently',
      HttpStatus.CONFLICT,
    );
  }

  async updateStatus(
    id: Types.ObjectId,
    data: UpdateRoleStatusDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<RoleResponse> {
    const { ipAddress, userAgent } = clientMetadata;
    const role = await this.roleRepository.findById(id);
    if (!role) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Role not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (role.isSystemRole || role.key === (SystemRole.SUPER_ADMIN as string)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Superadmin role cannot be deactivated or have its status changed',
        HttpStatus.FORBIDDEN,
      );
    }

    const actorAuthority = await this.resolveActorAuthority(
      actorId,
      clientMetadata.actorRoleIds,
    );
    await this.assertCanModifyTargetRole(actorAuthority, role);

    if (!data.isActive && role.isDefault) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot deactivate the default employee role. Set another role as default first.',
        HttpStatus.BAD_REQUEST,
      );
    }

    await this.assertActorCanManageTargetRole(
      actorId,
      role.permissionIds || [],
    );

    if (role.isActive === data.isActive) {
      return RoleMapper.toResponse(role);
    }

    const updatedRole = await this.connection.transaction(
      async (session: ClientSession) => {
        const updated = await this.roleRepository.updateStatus(
          id,
          data.isActive,
          session,
        );
        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Role not found',
            HttpStatus.NOT_FOUND,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.ROLE_STATUS_CHANGED,
            targetId: updated._id,
            targetModel: AuditTargetModel.ROLE,
            details: {
              roleKey: role.key,
              isActive: {
                from: role.isActive,
                to: data.isActive,
              },
            },
            ipAddress,
            userAgent,
          },
          session,
        );

        return updated;
      },
    );

    await this.bumpAnalyticsEpoch();
    return RoleMapper.toResponse(updatedRole);
  }

  async findById(id: Types.ObjectId): Promise<RoleResponse> {
    const role = await this.roleRepository.findById(id);
    if (!role) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Role not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return RoleMapper.toResponse(role);
  }

  async delete(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<void> {
    const { ipAddress, userAgent } = clientMetadata;

    const role = await this.roleRepository.findById(id);
    if (!role) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Role not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (role.isSystemRole || role.key === (SystemRole.SUPER_ADMIN as string)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Superadmin role cannot be deleted',
        HttpStatus.FORBIDDEN,
      );
    }

    const actorAuthority = await this.resolveActorAuthority(
      actorId,
      clientMetadata.actorRoleIds,
    );
    await this.assertCanModifyTargetRole(actorAuthority, role);

    if (role.isDefault) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot delete the default employee role. Set another role as default first.',
        HttpStatus.CONFLICT,
      );
    }

    await this.assertActorCanManageTargetRole(
      actorId,
      role.permissionIds || [],
    );

    // Preserve existing user-role relationships: cannot delete role if assigned to active users
    const isAssigned = await this.connection
      .collection('users')
      .findOne({ roleIds: id, deletedAt: null });
    if (isAssigned) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot delete role because it is currently assigned to one or more users',
        HttpStatus.CONFLICT,
      );
    }

    await this.connection.transaction(async (session: ClientSession) => {
      await this.roleRepository.deleteById(id, session);

      await this.auditLogsService.createAuditLog(
        {
          actorId,
          action: AuditAction.ROLE_DELETED,
          targetId: role._id,
          targetModel: AuditTargetModel.ROLE,
          details: {
            key: role.key,
            name: role.name,
          },
          ipAddress,
          userAgent,
        },
        session,
      );
    });
    await this.bumpAnalyticsEpoch();
  }

  async setDefaultRole(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<RoleResponse> {
    const { ipAddress, userAgent } = clientMetadata;

    const updatedRole = await this.connection.transaction(
      async (session: ClientSession) => {
        const role = await this.roleRepository.findById(id, session);
        if (!role) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Role not found',
            HttpStatus.NOT_FOUND,
          );
        }

        if (
          role.isSystemRole ||
          role.key === (SystemRole.SUPER_ADMIN as string)
        ) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Superadmin role cannot be set as default employee role',
            HttpStatus.FORBIDDEN,
          );
        }

        const actorAuthority = await this.resolveActorAuthority(
          actorId,
          clientMetadata.actorRoleIds,
          session,
        );
        await this.assertCanModifyTargetRole(actorAuthority, role, session);

        if (!role.isActive) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Cannot set an inactive role as default employee role',
            HttpStatus.BAD_REQUEST,
          );
        }

        await this.assertRoleHasNoProtectedPermissions(
          role.permissionIds || [],
          session,
        );

        if (role.isDefault) {
          return role;
        }

        await this.roleRepository.clearDefault(id, session);

        const updated = await this.roleRepository.setDefaultRole(id, session);
        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Role not found',
            HttpStatus.NOT_FOUND,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.ROLE_UPDATED,
            targetId: updated._id,
            targetModel: AuditTargetModel.ROLE,
            details: {
              changes: {
                isDefault: {
                  from: false,
                  to: true,
                },
              },
            },
            ipAddress,
            userAgent,
          },
          session,
        );

        return updated;
      },
    );

    await this.bumpAnalyticsEpoch();
    return RoleMapper.toResponse(updatedRole);
  }

  private async validatePermissions(
    uniqueIds: Types.ObjectId[],
  ): Promise<Awaited<ReturnType<PermissionRepository['findActiveByIds']>>> {
    if (uniqueIds.length === 0) {
      return [];
    }
    const activePermissions =
      await this.permissionRepository.findActiveByIds(uniqueIds);
    if (activePermissions.length !== uniqueIds.length) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'One or more assigned permissions are invalid, inactive, or do not exist',
        HttpStatus.BAD_REQUEST,
      );
    }
    return activePermissions;
  }

  private parseUniqueObjectIds(ids: Types.ObjectId[]): Types.ObjectId[] {
    const seen = new Set<string>();
    const unique: Types.ObjectId[] = [];
    for (const raw of ids) {
      const str = String(raw).trim();
      if (!Types.ObjectId.isValid(str)) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Invalid permission ID '${str}'`,
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!seen.has(str)) {
        seen.add(str);
        unique.push(new Types.ObjectId(str));
      }
    }
    return unique;
  }

  private async computeAddOrRemovePermissions(
    currentPermissionIds: Types.ObjectId[],
    uniqueTargetIds: Types.ObjectId[],
    mode: 'add' | 'remove',
    actorAuthority: ActorAuthority,
  ): Promise<Types.ObjectId[] | null> {
    if (mode === 'add') {
      const validated = await this.validatePermissions(uniqueTargetIds);
      this.assertCanDelegatePermissions(actorAuthority, validated);

      const seen = new Set(currentPermissionIds.map((pid) => pid.toString()));
      const additions = uniqueTargetIds.filter(
        (pid) => !seen.has(pid.toString()),
      );
      if (additions.length === 0) {
        return null;
      }
      return [...currentPermissionIds, ...additions];
    }

    const foundPermissions =
      await this.permissionRepository.findByIds(uniqueTargetIds);
    if (foundPermissions.length !== uniqueTargetIds.length) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'One or more permissions to remove do not exist',
        HttpStatus.BAD_REQUEST,
      );
    }

    const removeSet = new Set(uniqueTargetIds.map((pid) => pid.toString()));
    const remaining = currentPermissionIds.filter(
      (pid) => !removeSet.has(pid.toString()),
    );

    if (remaining.length === 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'A role must have at least one permission',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (remaining.length === currentPermissionIds.length) {
      return null;
    }

    return remaining;
  }

  private async resolveActorAuthority(
    actorId: Types.ObjectId,
    explicitRoleIds?: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<ActorAuthority> {
    let roleIds = explicitRoleIds;

    if (!roleIds && this.connection) {
      const userDoc = (await this.connection
        .collection('users')
        .findOne(
          { _id: actorId, deletedAt: null },
          { projection: { roleIds: 1, status: 1 }, session },
        )) as { roleIds?: Types.ObjectId[]; status?: string } | null;

      if (userDoc?.status && userDoc.status !== 'active') {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Actor account is inactive',
          HttpStatus.FORBIDDEN,
        );
      }

      roleIds = userDoc?.roleIds;
    }

    if (!roleIds?.length) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Actor has no active roles to authorize permission delegation',
        HttpStatus.FORBIDDEN,
      );
    }

    const uniqueRoleIds = Array.from(
      new Set(roleIds.map((r) => r.toString())),
    ).map((idStr) => new Types.ObjectId(idStr));

    const activeRoles = await this.roleRepository.findActiveByIds(
      uniqueRoleIds,
      session,
    );

    if (!activeRoles.length) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Actor has no active roles to authorize permission delegation',
        HttpStatus.FORBIDDEN,
      );
    }

    const isSuperAdmin = activeRoles.some(
      (r) => r.key === (SystemRole.SUPER_ADMIN as string),
    );
    const heldPermissionIds = new Set<string>();
    const actorRoleIds = new Set<string>();

    for (const r of activeRoles) {
      actorRoleIds.add(r._id.toString());
      for (const pid of r.permissionIds ?? []) {
        heldPermissionIds.add(pid.toString());
      }
    }

    return {
      isSuperAdmin,
      actorRoleIds,
      heldPermissionIds,
    };
  }

  private assertCanDelegatePermissions(
    actorAuthority: ActorAuthority,
    requestedPermissions: Array<{ _id: Types.ObjectId; key: string }>,
  ): void {
    if (actorAuthority.isSuperAdmin) {
      return;
    }

    const protectedAttempt = requestedPermissions.find((p) =>
      isProtectedRolePermissionKey(p.key),
    );
    if (protectedAttempt) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Protected governance permission '${protectedAttempt.key}' can only be assigned by Super Admin`,
        HttpStatus.FORBIDDEN,
      );
    }

    const undelegable = requestedPermissions.find(
      (p) => !actorAuthority.heldPermissionIds.has(p._id.toString()),
    );
    if (undelegable) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Insufficient privilege: cannot grant permission '${undelegable.key}' that you do not hold`,
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private async assertCanModifyTargetRole(
    actorAuthority: ActorAuthority,
    targetRole: RoleLean,
    session?: ClientSession,
  ): Promise<void> {
    if (actorAuthority.isSuperAdmin) {
      return;
    }

    if (actorAuthority.actorRoleIds.has(targetRole._id.toString())) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Cannot modify permissions of a role currently assigned to your own account',
        HttpStatus.FORBIDDEN,
      );
    }

    if (!targetRole.permissionIds?.length) {
      return;
    }

    const existingPerms = await this.permissionRepository.findByIds(
      targetRole.permissionIds,
      session,
    );
    const holdsProtected = existingPerms.find((p) =>
      isProtectedRolePermissionKey(p.key),
    );
    if (holdsProtected) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Only Super Admin can modify roles holding protected permission '${holdsProtected.key}'`,
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private async assertRoleHasNoProtectedPermissions(
    permissionIds: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<void> {
    if (!permissionIds.length) {
      return;
    }
    const perms = await this.permissionRepository.findByIds(
      permissionIds,
      session,
    );
    const protectedPerm = perms.find((p) =>
      isProtectedRolePermissionKey(p.key),
    );
    if (protectedPerm) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `A role holding protected permission '${protectedPerm.key}' cannot be used as the default employee role`,
        HttpStatus.FORBIDDEN,
      );
    }
  }
}
