import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { UsersService } from '../users.service';
import { UserRepository } from '../repositories/user.repository';
import { RoleRepository } from '../../roles/repositories/role.repository';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { SessionRepository } from '../../auth/repositories/session.repository';
import { AuthorizationService } from '../../authorization/authorization.service';
import { EmployeeRepository } from '../../employees/repositories/employee.repository';
import { RedisService } from '../../../common/redis/redis.service';
import { SystemRole } from '../../roles/constants/role.constant';
import { UserStatus } from '../constants/user-status.constant';
import { ErrorCode } from '../../../common/errors/error-codes';
import { DASHBOARD_DEALS_EPOCH_KEY } from '../../dashboard/constants/dashboard-cache.constant';

describe('UsersService - Single Active Business Head Constraint', () => {
  let service: UsersService;
  let userRepository: Record<string, jest.Mock>;
  let roleRepository: Record<string, jest.Mock>;
  let authorizationService: Record<string, jest.Mock>;
  let redisService: { incr: jest.Mock };

  const mockSession = {
    startTransaction: jest.fn(),
    commitTransaction: jest.fn(),
    abortTransaction: jest.fn(),
    endSession: jest.fn(),
    withTransaction: jest.fn(),
  };

  const mockConnection = {
    startSession: jest.fn().mockResolvedValue(mockSession),
  };

  const superAdminRoleId = new Types.ObjectId();
  const bhRoleId = new Types.ObjectId();
  const execRoleId = new Types.ObjectId();
  const actorId = new Types.ObjectId();
  const targetUserId = new Types.ObjectId();
  const existingBhUserId = new Types.ObjectId();

  beforeEach(async () => {
    jest.resetAllMocks();
    mockSession.withTransaction.mockImplementation(
      async (cb: () => Promise<unknown>) => cb(),
    );
    mockConnection.startSession.mockResolvedValue(mockSession);

    userRepository = {
      findById: jest.fn(),
      findByEmail: jest.fn(),
      updateRoles: jest.fn(),
      updateStatus: jest.fn(),
      findActiveOtherBusinessHead: jest.fn(),
      setActiveBusinessHeadFlag: jest.fn(),
    };

    roleRepository = {
      findByKey: jest.fn().mockResolvedValue({
        _id: superAdminRoleId,
        key: SystemRole.SUPER_ADMIN,
      }),
      findActiveByIds: jest.fn(),
    };

    authorizationService = {
      assertIsActiveSuperAdmin: jest.fn().mockResolvedValue(undefined),
    };

    redisService = {
      incr: jest.fn().mockResolvedValue(1),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: UserRepository, useValue: userRepository },
        { provide: RoleRepository, useValue: roleRepository },
        {
          provide: AuditLogsService,
          useValue: { createAuditLog: jest.fn().mockResolvedValue({}) },
        },
        {
          provide: SessionRepository,
          useValue: {
            revokeAllSessionsForUser: jest.fn().mockResolvedValue(1),
          },
        },
        { provide: AuthorizationService, useValue: authorizationService },
        { provide: EmployeeRepository, useValue: {} },
        { provide: RedisService, useValue: redisService },
        { provide: getConnectionToken(), useValue: mockConnection },
      ],
    }).compile();

    service = module.get<UsersService>(UsersService);
  });

  const setupTargetAndActor = (
    targetStatus: UserStatus,
    targetRoleIds: Types.ObjectId[],
  ) => {
    const actor = {
      _id: actorId,
      roleIds: [superAdminRoleId],
      status: UserStatus.ACTIVE,
    };
    const target = {
      _id: targetUserId,
      roleIds: targetRoleIds,
      status: targetStatus,
    };
    userRepository.findById.mockImplementation((id: Types.ObjectId) => {
      if (id.toString() === actorId.toString()) {
        return Promise.resolve(actor);
      }
      if (id.toString() === targetUserId.toString()) {
        return Promise.resolve(target);
      }
      return Promise.resolve(null);
    });
  };

  it('assignRoles blocks assigning a second active Business Head with 409 CONFLICT', async () => {
    setupTargetAndActor(UserStatus.ACTIVE, [execRoleId]);
    roleRepository.findActiveByIds.mockResolvedValue([
      { _id: bhRoleId, key: SystemRole.BUSINESS_HEAD },
    ]);
    userRepository.findActiveOtherBusinessHead.mockResolvedValue({
      _id: existingBhUserId,
      status: UserStatus.ACTIVE,
      isActiveBusinessHead: true,
    });

    await expect(
      service.assignRoles(targetUserId, { roleIds: [bhRoleId] }, actorId, {
        ipAddress: '127.0.0.1',
        userAgent: 'jest',
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      statusCode: HttpStatus.CONFLICT,
    });
    expect(userRepository.updateRoles).not.toHaveBeenCalled();
  });

  it('assignRoles allows assigning Business Head when no other active Business Head exists and sets flag + bumps cache epoch', async () => {
    setupTargetAndActor(UserStatus.ACTIVE, []);
    roleRepository.findActiveByIds.mockResolvedValue([
      { _id: bhRoleId, key: SystemRole.BUSINESS_HEAD },
    ]);
    userRepository.findActiveOtherBusinessHead.mockResolvedValue(null);

    await service.assignRoles(targetUserId, { roleIds: [bhRoleId] }, actorId, {
      ipAddress: '127.0.0.1',
      userAgent: 'jest',
    });

    expect(userRepository.updateRoles).toHaveBeenCalledWith(
      targetUserId,
      [bhRoleId],
      mockSession,
    );
    expect(userRepository.setActiveBusinessHeadFlag).toHaveBeenCalledWith(
      targetUserId,
      true,
      mockSession,
    );
    expect(redisService.incr).toHaveBeenCalledWith(DASHBOARD_DEALS_EPOCH_KEY);
  });

  it('assignRoles maps Mongo duplicate-key 11000 on isActiveBusinessHead to 409 CONFLICT', async () => {
    setupTargetAndActor(UserStatus.ACTIVE, []);
    roleRepository.findActiveByIds.mockResolvedValue([
      { _id: bhRoleId, key: SystemRole.BUSINESS_HEAD },
    ]);
    userRepository.findActiveOtherBusinessHead.mockResolvedValue(null);
    userRepository.setActiveBusinessHeadFlag.mockRejectedValue({
      code: 11000,
      message:
        'E11000 duplicate key error index: uq_users_single_active_business_head isActiveBusinessHead',
    });

    await expect(
      service.assignRoles(targetUserId, { roleIds: [bhRoleId] }, actorId, {
        ipAddress: '127.0.0.1',
        userAgent: 'jest',
      }),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      statusCode: HttpStatus.CONFLICT,
    });
  });

  it('updateStatus blocks reactivating a Business Head if another active Business Head exists', async () => {
    setupTargetAndActor(UserStatus.INACTIVE, [bhRoleId]);
    roleRepository.findActiveByIds.mockResolvedValue([
      { _id: bhRoleId, key: SystemRole.BUSINESS_HEAD },
    ]);
    userRepository.findActiveOtherBusinessHead.mockResolvedValue({
      _id: existingBhUserId,
      status: UserStatus.ACTIVE,
      isActiveBusinessHead: true,
    });

    await expect(
      service.updateStatus(
        targetUserId,
        { status: UserStatus.ACTIVE },
        actorId,
        { ipAddress: '127.0.0.1', userAgent: 'jest' },
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      statusCode: HttpStatus.CONFLICT,
    });
    expect(userRepository.updateStatus).not.toHaveBeenCalled();
  });

  it('updateStatus clears isActiveBusinessHead flag when deactivating Business Head', async () => {
    setupTargetAndActor(UserStatus.ACTIVE, [bhRoleId]);
    roleRepository.findActiveByIds.mockResolvedValue([
      { _id: bhRoleId, key: SystemRole.BUSINESS_HEAD },
    ]);
    userRepository.updateStatus.mockResolvedValue({
      _id: targetUserId,
      roleIds: [bhRoleId],
      status: UserStatus.INACTIVE,
    });

    await service.updateStatus(
      targetUserId,
      { status: UserStatus.INACTIVE },
      actorId,
      { ipAddress: '127.0.0.1', userAgent: 'jest' },
    );

    expect(userRepository.setActiveBusinessHeadFlag).toHaveBeenCalledWith(
      targetUserId,
      false,
      mockSession,
    );
    expect(redisService.incr).toHaveBeenCalledWith(DASHBOARD_DEALS_EPOCH_KEY);
  });
});
