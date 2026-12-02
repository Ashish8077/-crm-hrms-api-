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
import { SystemRole } from './constants/role.constant';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { RoleDocument } from './schemas/role.schema';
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
  ) { }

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

    await this.validatePermissions(uniquePermissionIds);
    await this.assertActorCanDelegatePermissions(actorId, uniquePermissionIds);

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

        await this.assertActorCanManageTargetRole(
          actorId,
          role.permissionIds || [],
        );

        if (data.isDefault === true && !role.isActive) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Cannot set an inactive role as default employee role',
            HttpStatus.BAD_REQUEST,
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
        let uniquePermissionIds: Types.ObjectId[] | undefined;
        let addedPermissionIds: string[] | undefined;
        let removedPermissionIds: string[] | undefined;

        if (data.permissionIds !== undefined) {
          uniquePermissionIds = Array.from(
            new Set(
              data.permissionIds.map((permissionId) => permissionId.toString()),
            ),
          ).map((permissionId) => new Types.ObjectId(permissionId));

          const existingPermissions = new Set(
            role.permissionIds.map((id) => id.toString()),
          );
          const newPermissions = new Set(
            uniquePermissionIds.map((id) => id.toString()),
          );

          let isPermissionsChanged =
            existingPermissions.size !== newPermissions.size;
          if (!isPermissionsChanged) {
            for (const perm of existingPermissions) {
              if (!newPermissions.has(perm)) {
                isPermissionsChanged = true;
                break;
              }
            }
          }

          if (isPermissionsChanged) {
            addedPermissionIds = Array.from(newPermissions).filter(
              (id) => !existingPermissions.has(id),
            );
            removedPermissionIds = Array.from(existingPermissions).filter(
              (id) => !newPermissions.has(id),
            );
            changes.permissionIds = {
              from: role.permissionIds.map((id) => id.toString()),
              to: uniquePermissionIds.map((id) => id.toString()),
            };
            await this.validatePermissions(uniquePermissionIds);
            await this.assertActorCanDelegatePermissions(
              actorId,
              uniquePermissionIds,
            );
          } else {
            uniquePermissionIds = undefined;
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
              ...(addedPermissionIds !== undefined
                ? { addedPermissionIds, removedPermissionIds }
                : {}),
            },
            ipAddress,
            userAgent,
          },
          session,
        );

        return updated;
      },
    );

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

            const existingIds = role.permissionIds ?? [];
            const nextIds = await this.computeAddOrRemovePermissions(
              existingIds,
              uniqueTargetIds,
              hasAdd ? 'add' : 'remove',
            );

            if (!nextIds) {
              return role as unknown as RoleDocument;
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
                  changes: {
                    permissionIds: {
                      from: existingIds.map((pid) => pid.toString()),
                      to: nextIds.map((pid) => pid.toString()),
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

    // Preserve existing user-role relationships: cannot delete role if assigned to users
    const isAssigned = await this.connection
      .collection('users')
      .findOne({ roleIds: id });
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

        if (!role.isActive) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Cannot set an inactive role as default employee role',
            HttpStatus.BAD_REQUEST,
          );
        }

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
  ): Promise<Types.ObjectId[] | null> {
    if (mode === 'add') {
      await this.validatePermissions(uniqueTargetIds);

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
}
