import {
  Injectable,
  HttpStatus,
  Inject,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types, ClientSession } from 'mongoose';
import { UserLean, UserRepository } from './repositories/user.repository';
import { EmployeeRepository } from '../employees/repositories/employee.repository';
import type { UserLinkedEmployeeSummaryDto } from '../employees/dto/employee-lookup-response.dto';
import { RoleRepository } from '../roles/repositories/role.repository';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuthorizationService } from '../authorization/authorization.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant';
import { AssignRolesDto } from './dto/assign-roles.dto';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { ClientMetadata } from '../../common/types/client-metadata.type';
import { SystemRole } from '../roles/constants/role.constant';
import { RoleLean } from '../roles/types/role.repository.types';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UpdateUserStatusDto } from './dto/update-user-status.dto';
import { ListUsersQueryDto } from './dto/list-users-query.dto';
import { PaginatedResult } from '../../common/pagination/types/pagination.types';
import { User, UserDocument } from './schemas/user.schema';
import { PasswordUtil } from '../../common/utils/password.util';
import { SessionRepository } from '../auth/repositories/session.repository';
import { UserStatus } from './constants/user-status.constant';
import { getChangedFields } from '../../common/utils/change-detection.util';
import { RedisService } from '../../common/redis/redis.service';
import { DASHBOARD_DEALS_EPOCH_KEY } from '../dashboard/constants/dashboard-cache.constant';
import {
  UserMapper,
  UserMapperInput,
  UserResponse,
} from './mappers/user.mapper';

export type UserRoleAssignmentAuditDetails = {
  oldRoleIds: string[];
  newRoleIds: string[];
};

const SALES_ROLE_RANK: Readonly<Record<string, number>> = {
  [SystemRole.SALES_EXECUTIVE]: 1,
  [SystemRole.SALES_MANAGER]: 2,
  [SystemRole.SALES_HEAD]: 3,
  [SystemRole.BUSINESS_HEAD]: 4,
};

@Injectable()
export class UsersService {
  constructor(
    private readonly userRepository: UserRepository,
    private readonly roleRepository: RoleRepository,
    private readonly auditLogsService: AuditLogsService,
    @Inject(forwardRef(() => SessionRepository))
    private readonly sessionRepository: SessionRepository,
    @Inject(forwardRef(() => AuthorizationService))
    private readonly authorizationService: AuthorizationService,
    @InjectConnection() private readonly connection: Connection,
    @Optional()
    @Inject(forwardRef(() => EmployeeRepository))
    private readonly employeeRepository?: EmployeeRepository,
    @Optional()
    private readonly redisService?: RedisService,
  ) {}

  private async bumpAnalyticsEpoch(): Promise<void> {
    if (!this.redisService) return;
    try {
      await this.redisService.incr(DASHBOARD_DEALS_EPOCH_KEY);
    } catch {
      // Fail-open cache epoch bump
    }
  }

  private isDuplicateBusinessHeadError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const rec = err as { code?: unknown; message?: unknown };
    return (
      rec.code === 11000 &&
      typeof rec.message === 'string' &&
      (rec.message.includes('uq_users_single_active_business_head') ||
        rec.message.includes('isActiveBusinessHead'))
    );
  }

  private resolveMaxSalesRank(roles: Array<{ key?: string }>): number | null {
    let maxRank: number | null = null;
    for (const role of roles) {
      const rank = role.key
        ? SALES_ROLE_RANK[role.key.toLowerCase()]
        : undefined;
      if (rank !== undefined && (maxRank === null || rank > maxRank)) {
        maxRank = rank;
      }
    }
    return maxRank;
  }

  private async validateLinkedEmployeeHierarchyOnRoleChange(
    userId: Types.ObjectId,
    oldRoleIds: Types.ObjectId[],
    newActiveRoles: RoleLean[],
    session: ClientSession,
  ): Promise<void> {
    if (
      !this.employeeRepository ||
      typeof this.employeeRepository.findByUserId !== 'function'
    ) {
      return;
    }

    const linkedEmp = await this.employeeRepository.findByUserId(
      userId,
      session,
    );
    if (!linkedEmp || linkedEmp.deletedAt) {
      return;
    }

    const newMaxRank = this.resolveMaxSalesRank(newActiveRoles);
    const oldActiveRoles =
      oldRoleIds.length > 0 &&
      typeof this.roleRepository.findActiveByIds === 'function'
        ? await this.roleRepository.findActiveByIds(oldRoleIds, session)
        : [];
    const oldMaxRank = Array.isArray(oldActiveRoles)
      ? this.resolveMaxSalesRank(oldActiveRoles)
      : null;

    if (
      oldMaxRank !== null &&
      (newMaxRank === null || newMaxRank < oldMaxRank) &&
      typeof this.employeeRepository.countActiveDirectReports === 'function'
    ) {
      const directReports =
        await this.employeeRepository.countActiveDirectReports(
          linkedEmp._id,
          session,
        );
      if (directReports > 0) {
        throw new AppError(
          ErrorCode.CONCURRENT_MODIFICATION,
          `Reassign all ${directReports} active direct report(s) before demoting or removing sales leadership role.`,
          HttpStatus.CONFLICT,
        );
      }
    }

    if (
      newMaxRank !== null &&
      linkedEmp.reportingManagerId &&
      typeof this.employeeRepository.findById === 'function'
    ) {
      const manager = await this.employeeRepository.findById(
        linkedEmp.reportingManagerId,
        session,
      );
      if (manager && !manager.deletedAt && manager.userId) {
        const mgrUser = await this.userRepository.findById(
          manager.userId,
          session,
        );
        const mgrRoles = mgrUser?.roleIds?.length
          ? await this.roleRepository.findActiveByIds(mgrUser.roleIds, session)
          : [];
        if (Array.isArray(mgrRoles) && mgrRoles.length > 0) {
          const mgrIsOrgLeader = mgrRoles.some(
            (r) =>
              r.key === (SystemRole.SUPER_ADMIN as string) ||
              r.key === (SystemRole.ADMIN as string),
          );
          const mgrMaxRank = this.resolveMaxSalesRank(mgrRoles);
          if (
            !mgrIsOrgLeader &&
            mgrMaxRank !== null &&
            mgrMaxRank <= newMaxRank
          ) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              'Assigned sales role exceeds or matches current reporting manager rank. Reassign reporting manager via Employee Transfer first.',
              HttpStatus.BAD_REQUEST,
            );
          }
        }
      }
    }
  }

  async assignRoles(
    userId: Types.ObjectId,
    dto: AssignRolesDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<void> {
    const { ipAddress, userAgent } = clientMetadata;

    if (actorId.equals(userId)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Cannot assign roles to yourself',
        HttpStatus.FORBIDDEN,
      );
    }

    // Deduplicate role IDs
    const uniqueIds = Array.from(
      new Set(dto.roleIds.map((id) => id.toString())),
    ).map((id) => new Types.ObjectId(id));

    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.authorizationService.assertIsActiveSuperAdmin(
          actorId,
          session,
        );

        const user = await this.assertTargetIsNotSuperAdmin(userId, session);

        let activeRoles: RoleLean[] = [];
        if (uniqueIds.length > 0) {
          activeRoles = await this.roleRepository.findActiveByIds(uniqueIds);
          if (activeRoles.length !== uniqueIds.length) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              'One or more assigned roles are invalid, inactive, or do not exist',
              HttpStatus.BAD_REQUEST,
            );
          }
        }

        const oldRoleIdsStr = (user.roleIds || [])
          .map((id: Types.ObjectId) => id.toString())
          .sort();
        const newRoleIdsStr = uniqueIds
          .map((id: Types.ObjectId) => id.toString())
          .sort();

        const isNoOp =
          oldRoleIdsStr.length === newRoleIdsStr.length &&
          oldRoleIdsStr.every((id, index) => id === newRoleIdsStr[index]);

        const businessHeadRole = activeRoles.find(
          (r) => r.key === (SystemRole.BUSINESS_HEAD as string),
        );
        const shouldBeActiveBusinessHead = Boolean(
          businessHeadRole && user.status === UserStatus.ACTIVE,
        );

        if (isNoOp) {
          if (
            shouldBeActiveBusinessHead &&
            businessHeadRole &&
            !user.isActiveBusinessHead &&
            typeof this.userRepository.setActiveBusinessHeadFlag === 'function'
          ) {
            if (
              typeof this.userRepository.findActiveOtherBusinessHead ===
              'function'
            ) {
              const conflict =
                await this.userRepository.findActiveOtherBusinessHead(
                  businessHeadRole._id,
                  userId,
                  session,
                );
              if (conflict) {
                throw new AppError(
                  ErrorCode.RESOURCE_ALREADY_EXISTS,
                  'Only one active Business Head is permitted in the organization.',
                  HttpStatus.CONFLICT,
                );
              }
            }
            await this.userRepository.setActiveBusinessHeadFlag(
              userId,
              true,
              session,
            );
          }
          return;
        }

        const isTargetingSuperAdmin = activeRoles.some(
          (r) => r.key === (SystemRole.SUPER_ADMIN as string),
        );

        if (isTargetingSuperAdmin) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Cannot assign SUPER_ADMIN role. There must be exactly one Super Admin.',
            HttpStatus.FORBIDDEN,
          );
        }

        if (
          shouldBeActiveBusinessHead &&
          businessHeadRole &&
          typeof this.userRepository.findActiveOtherBusinessHead === 'function'
        ) {
          const existingBusinessHead =
            await this.userRepository.findActiveOtherBusinessHead(
              businessHeadRole._id,
              userId,
              session,
            );
          if (existingBusinessHead) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              'Only one active Business Head is permitted in the organization.',
              HttpStatus.CONFLICT,
            );
          }
        }

        await this.validateLinkedEmployeeHierarchyOnRoleChange(
          userId,
          user.roleIds || [],
          activeRoles,
          session,
        );

        await this.userRepository.updateRoles(userId, uniqueIds, session);
        if (
          typeof this.userRepository.setActiveBusinessHeadFlag === 'function'
        ) {
          await this.userRepository.setActiveBusinessHeadFlag(
            userId,
            shouldBeActiveBusinessHead,
            session,
          );
        }

        const roleKeyMap = new Map(
          activeRoles.map((r) => [r._id.toString(), r.key]),
        );
        const addedRoleIds = newRoleIdsStr.filter(
          (id) => !oldRoleIdsStr.includes(id),
        );
        const removedRoleIds = oldRoleIdsStr.filter(
          (id) => !newRoleIdsStr.includes(id),
        );

        if (
          (removedRoleIds.length > 0 || addedRoleIds.length > 0) &&
          typeof this.sessionRepository?.revokeAllSessionsForUser === 'function'
        ) {
          await this.sessionRepository.revokeAllSessionsForUser(
            userId,
            new Date(),
            session,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.USER_ROLES_ASSIGNED,
            targetId: userId,
            targetModel: AuditTargetModel.USER,
            details: {
              oldRoleIds: oldRoleIdsStr,
              newRoleIds: newRoleIdsStr,
              newRoleKeys: newRoleIdsStr.map((id) => roleKeyMap.get(id) ?? id),
              addedRoleIds,
              removedRoleIds,
            } satisfies UserRoleAssignmentAuditDetails &
              Record<string, unknown>,
            ipAddress,
            userAgent,
          },
          session,
        );
      });
    } catch (err) {
      if (this.isDuplicateBusinessHeadError(err)) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Only one active Business Head is permitted in the organization.',
          HttpStatus.CONFLICT,
        );
      }
      throw err;
    } finally {
      await session.endSession();
    }

    await this.bumpAnalyticsEpoch();
  }

  async create(
    dto: CreateUserDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<UserResponse> {
    const existingUser = await this.userRepository.findByEmail(dto.email);
    if (existingUser) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        'User with this email already exists',
        HttpStatus.CONFLICT,
      );
    }

    const passwordHash = await PasswordUtil.hash(dto.password);
    const uniqueRoleIds = Array.from(
      new Set((dto.roleIds ?? []).map((id) => id.toString())),
    ).map((id) => new Types.ObjectId(id));

    const session = await this.connection.startSession();
    try {
      let createdUser: UserDocument;

      await session.withTransaction(async () => {
        let activeRoles: RoleLean[] = [];
        let shouldBeActiveBusinessHead = false;

        if (uniqueRoleIds.length > 0) {
          await this.authorizationService.assertIsActiveSuperAdmin(
            actorId,
            session,
          );
          activeRoles = await this.roleRepository.findActiveByIds(
            uniqueRoleIds,
            session,
          );
          if (activeRoles.length !== uniqueRoleIds.length) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              'One or more assigned roles are invalid, inactive, or do not exist',
              HttpStatus.BAD_REQUEST,
            );
          }

          const isTargetingSuperAdmin = activeRoles.some(
            (r) => r.key === (SystemRole.SUPER_ADMIN as string),
          );
          if (isTargetingSuperAdmin) {
            throw new AppError(
              ErrorCode.FORBIDDEN,
              'Cannot assign SUPER_ADMIN role. There must be exactly one Super Admin.',
              HttpStatus.FORBIDDEN,
            );
          }

          const businessHeadRole = activeRoles.find(
            (r) => r.key === (SystemRole.BUSINESS_HEAD as string),
          );
          if (businessHeadRole) {
            shouldBeActiveBusinessHead = true;
            if (
              typeof this.userRepository.findActiveOtherBusinessHead ===
              'function'
            ) {
              const existingBh =
                await this.userRepository.findActiveOtherBusinessHead(
                  businessHeadRole._id,
                  new Types.ObjectId(),
                  session,
                );
              if (existingBh) {
                throw new AppError(
                  ErrorCode.RESOURCE_ALREADY_EXISTS,
                  'Only one active Business Head is permitted in the organization.',
                  HttpStatus.CONFLICT,
                );
              }
            }
          }
        }

        createdUser = await this.userRepository.create(
          {
            email: dto.email,
            passwordHash,
            createdBy: actorId,
            ...(uniqueRoleIds.length > 0 ? { roleIds: uniqueRoleIds } : {}),
            ...(shouldBeActiveBusinessHead
              ? { isActiveBusinessHead: true }
              : {}),
          },
          session,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.USER_CREATED,
            targetId: createdUser._id,
            targetModel: AuditTargetModel.USER,
            details: {
              email: createdUser.email,
              ...(uniqueRoleIds.length > 0
                ? { roleIds: uniqueRoleIds.map((id) => id.toString()) }
                : {}),
            },
            ipAddress: clientMetadata.ipAddress,
            userAgent: clientMetadata.userAgent,
          },
          session,
        );

        if (uniqueRoleIds.length > 0) {
          const roleKeyMap = new Map(
            activeRoles.map((r) => [r._id.toString(), r.key]),
          );
          const assignedIdsStr = uniqueRoleIds.map((id) => id.toString());
          await this.auditLogsService.createAuditLog(
            {
              actorId,
              action: AuditAction.USER_ROLES_ASSIGNED,
              targetId: createdUser._id,
              targetModel: AuditTargetModel.USER,
              details: {
                oldRoleIds: [],
                newRoleIds: assignedIdsStr,
                newRoleKeys: assignedIdsStr.map(
                  (id) => roleKeyMap.get(id) ?? id,
                ),
                addedRoleIds: assignedIdsStr,
                removedRoleIds: [],
              } satisfies UserRoleAssignmentAuditDetails &
                Record<string, unknown>,
              ipAddress: clientMetadata.ipAddress,
              userAgent: clientMetadata.userAgent,
            },
            session,
          );
        }
      });

      if (uniqueRoleIds.length > 0) {
        await this.bumpAnalyticsEpoch();
      }

      return UserMapper.toResponse(createdUser!);
    } catch (err) {
      if (this.isDuplicateBusinessHeadError(err)) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Only one active Business Head is permitted in the organization.',
          HttpStatus.CONFLICT,
        );
      }
      throw err;
    } finally {
      await session.endSession();
    }
  }

  async list(query: ListUsersQueryDto): Promise<PaginatedResult<UserResponse>> {
    const superAdminRole = await this.roleRepository.findByKey(
      SystemRole.SUPER_ADMIN,
    );
    const excludedRoleIds = superAdminRole ? [superAdminRole._id] : [];

    const result = await this.userRepository.findList(query, excludedRoleIds);
    let employeeMap: Map<string, UserLinkedEmployeeSummaryDto> | undefined;

    if (
      result.data.length > 0 &&
      typeof this.employeeRepository?.findSummariesByUserIds === 'function'
    ) {
      employeeMap = await this.employeeRepository.findSummariesByUserIds(
        result.data.map((u) => u._id),
      );
    }

    return {
      ...result,
      data: result.data.map((user) =>
        UserMapper.toResponse(
          user as UserMapperInput,
          employeeMap
            ? (employeeMap.get(user._id.toString()) ?? null)
            : undefined,
        ),
      ),
    };
  }

  async getById(userId: Types.ObjectId): Promise<UserResponse> {
    const user = await this.userRepository.findById(userId);
    if (!user) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'User not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (user.roleIds && user.roleIds.length > 0) {
      const activeRoles = await this.roleRepository.findActiveByIds(
        user.roleIds,
      );
      const isSuperAdmin = activeRoles.some(
        (r) => r.key === (SystemRole.SUPER_ADMIN as string),
      );
      if (isSuperAdmin) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'User not found',
          HttpStatus.NOT_FOUND,
        );
      }
    }

    return UserMapper.toResponse(user);
  }

  async update(
    userId: Types.ObjectId,
    dto: UpdateUserDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<UserResponse> {
    if (dto.email !== undefined) {
      const existingUser = await this.userRepository.findByEmail(
        dto.email,
        userId,
      );
      if (existingUser) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'User with this email already exists',
          HttpStatus.CONFLICT,
        );
      }
    }

    const session = await this.connection.startSession();
    try {
      let updatedUser: UserLean | null;

      await session.withTransaction(async () => {
        const userBefore = await this.assertTargetIsNotSuperAdmin(
          userId,
          session,
        );

        const updateData: Record<string, unknown> = {};
        if (dto.email !== undefined) {
          updateData.email = dto.email;
        }

        const changedFields = getChangedFields(
          updateData,
          userBefore as unknown as Record<string, unknown>,
        );

        if (Object.keys(changedFields).length === 0) {
          updatedUser = userBefore as unknown as UserLean;
          return;
        }

        updatedUser = await this.userRepository.updateById(
          userId,
          { ...changedFields, updatedBy: actorId },
          session,
        );

        if (!updatedUser) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'User not found',
            HttpStatus.NOT_FOUND,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.USER_UPDATED,
            targetId: userId,
            targetModel: AuditTargetModel.USER,
            details: UserMapper.toUpdateAuditDetails(
              userBefore as UserMapperInput,
              updatedUser,
            ),
            ipAddress: clientMetadata.ipAddress,
            userAgent: clientMetadata.userAgent,
          },
          session,
        );
      });

      await this.bumpAnalyticsEpoch();
      return UserMapper.toResponse(updatedUser!);
    } finally {
      await session.endSession();
    }
  }

  async updateStatus(
    userId: Types.ObjectId,
    dto: UpdateUserStatusDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<UserResponse> {
    if (actorId.equals(userId)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Cannot change your own status',
        HttpStatus.FORBIDDEN,
      );
    }

    const session = await this.connection.startSession();
    try {
      let updatedUser: UserLean | null;

      await session.withTransaction(async () => {
        const user = await this.assertTargetIsNotSuperAdmin(userId, session);

        if (user.status === dto.status) {
          updatedUser = user as unknown as UserLean;
          return;
        }

        const userRoles =
          user.roleIds && user.roleIds.length > 0
            ? await this.roleRepository.findActiveByIds(user.roleIds, session)
            : [];
        const bhRole = Array.isArray(userRoles)
          ? userRoles.find(
              (r) => r.key === (SystemRole.BUSINESS_HEAD as string),
            )
          : undefined;

        if (
          dto.status === UserStatus.ACTIVE &&
          bhRole &&
          typeof this.userRepository.findActiveOtherBusinessHead === 'function'
        ) {
          const conflict =
            await this.userRepository.findActiveOtherBusinessHead(
              bhRole._id,
              userId,
              session,
            );
          if (conflict) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              'Cannot activate user: another active Business Head already exists.',
              HttpStatus.CONFLICT,
            );
          }
        }

        if (
          (dto.status === UserStatus.INACTIVE ||
            dto.status === UserStatus.LOCKED) &&
          this.employeeRepository &&
          typeof this.employeeRepository.findByUserId === 'function' &&
          typeof this.employeeRepository.countActiveDirectReports === 'function'
        ) {
          const linkedEmp = await this.employeeRepository.findByUserId(userId);
          if (linkedEmp && !linkedEmp.deletedAt) {
            const directReportsCount =
              await this.employeeRepository.countActiveDirectReports(
                linkedEmp._id,
                session,
              );
            if (directReportsCount > 0) {
              throw new AppError(
                ErrorCode.CONCURRENT_MODIFICATION,
                `Cannot deactivate or lock user while ${directReportsCount} active direct report(s) report to their employee profile. Reassign direct reports first.`,
                HttpStatus.CONFLICT,
              );
            }
          }
        }

        updatedUser = await this.userRepository.updateStatus(
          userId,
          dto.status,
          session,
        );

        if (
          typeof this.userRepository.setActiveBusinessHeadFlag === 'function' &&
          (bhRole || dto.status !== UserStatus.ACTIVE)
        ) {
          await this.userRepository.setActiveBusinessHeadFlag(
            userId,
            Boolean(bhRole && dto.status === UserStatus.ACTIVE),
            session,
          );
        }

        if (
          dto.status === UserStatus.INACTIVE ||
          dto.status === UserStatus.LOCKED
        ) {
          await this.sessionRepository.revokeAllSessionsForUser(
            userId,
            new Date(),
            session,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.USER_STATUS_CHANGED,
            targetId: userId,
            targetModel: AuditTargetModel.USER,
            details: { oldStatus: user.status, newStatus: dto.status },
            ipAddress: clientMetadata.ipAddress,
            userAgent: clientMetadata.userAgent,
          },
          session,
        );
      });

      await this.bumpAnalyticsEpoch();
      return UserMapper.toResponse(updatedUser!);
    } catch (err) {
      if (this.isDuplicateBusinessHeadError(err)) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Cannot activate user: another active Business Head already exists.',
          HttpStatus.CONFLICT,
        );
      }
      throw err;
    } finally {
      await session.endSession();
    }
  }
  private async assertTargetIsNotSuperAdmin(
    targetUserId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<User> {
    const user = await this.userRepository.findById(targetUserId, session);
    if (!user) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'User not found',
        HttpStatus.NOT_FOUND,
      );
    }
    if (user.roleIds && user.roleIds.length > 0) {
      const activeRoles = await this.roleRepository.findActiveByIds(
        user.roleIds,
        session,
      );
      const isSuperAdmin = activeRoles.some(
        (r) => r.key === (SystemRole.SUPER_ADMIN as string),
      );
      if (isSuperAdmin) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Cannot modify protected Super Admin account',
          HttpStatus.FORBIDDEN,
        );
      }
    }
    return user;
  }
}
