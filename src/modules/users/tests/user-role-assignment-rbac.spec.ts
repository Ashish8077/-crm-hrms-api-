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
import { AuditAction } from '../../audit-logs/constants/audit-log.constant';
import { DASHBOARD_DEALS_EPOCH_KEY } from '../../dashboard/constants/dashboard-cache.constant';

describe('UsersService - Role Creation & Hierarchy Enforcement', () => {
  let service: UsersService;
  let userRepository: Record<string, jest.Mock>;
  let roleRepository: Record<string, jest.Mock>;
  let employeeRepository: Record<string, jest.Mock>;
  let authorizationService: Record<string, jest.Mock>;
  let auditLogsService: Record<string, jest.Mock>;
  let sessionRepository: Record<string, jest.Mock>;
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

  const actorId = new Types.ObjectId();
  const targetUserId = new Types.ObjectId();
  const managerUserId = new Types.ObjectId();
  const targetEmpId = new Types.ObjectId();
  const managerEmpId = new Types.ObjectId();

  const superAdminRoleId = new Types.ObjectId();
  const bhRoleId = new Types.ObjectId();
  const salesHeadRoleId = new Types.ObjectId();
  const salesManagerRoleId = new Types.ObjectId();
  const salesExecRoleId = new Types.ObjectId();
  const hrManagerRoleId = new Types.ObjectId();

  beforeEach(async () => {
    jest.resetAllMocks();
    mockSession.withTransaction.mockImplementation(
      async (cb: () => Promise<unknown>) => cb(),
    );
    mockConnection.startSession.mockResolvedValue(mockSession);

    userRepository = {
      findById: jest.fn(),
      findByEmail: jest.fn().mockResolvedValue(null),
      create: jest.fn(),
      updateRoles: jest.fn(),
      findActiveOtherBusinessHead: jest.fn().mockResolvedValue(null),
      setActiveBusinessHeadFlag: jest.fn().mockResolvedValue(undefined),
    };

    roleRepository = {
      findByKey: jest.fn(),
      findActiveByIds: jest.fn(),
    };

    employeeRepository = {
      findByUserId: jest.fn().mockResolvedValue(null),
      findById: jest.fn().mockResolvedValue(null),
      countActiveDirectReports: jest.fn().mockResolvedValue(0),
    };

    authorizationService = {
      assertIsActiveSuperAdmin: jest.fn().mockResolvedValue(undefined),
    };

    auditLogsService = {
      createAuditLog: jest.fn().mockResolvedValue({}),
    };

    sessionRepository = {
      revokeAllSessionsForUser: jest.fn().mockResolvedValue(1),
    };

    redisService = {
      incr: jest.fn().mockResolvedValue(1),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: UserRepository, useValue: userRepository },
        { provide: RoleRepository, useValue: roleRepository },
        { provide: EmployeeRepository, useValue: employeeRepository },
        { provide: AuditLogsService, useValue: auditLogsService },
        { provide: SessionRepository, useValue: sessionRepository },
        { provide: AuthorizationService, useValue: authorizationService },
        { provide: RedisService, useValue: redisService },
        { provide: getConnectionToken(), useValue: mockConnection },
      ],
    }).compile();

    service = module.get<UsersService>(UsersService);
  });

  describe('create() with initial roleIds', () => {
    it('assigns validated CRM sales roles during user creation and marks Business Head flag', async () => {
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: bhRoleId, key: SystemRole.BUSINESS_HEAD },
      ]);
      userRepository.create.mockImplementation(
        (data: Record<string, unknown>) =>
          Promise.resolve({
            _id: targetUserId,
            email: data.email,
            status: UserStatus.ACTIVE,
            roleIds: data.roleIds ?? [],
            lastLoginAt: null,
          }),
      );

      const created = await service.create(
        {
          email: 'bh@company.com',
          password: 'StrongPassword123!',
          roleIds: [bhRoleId],
        },
        actorId,
        { ipAddress: '127.0.0.1', userAgent: 'jest' },
      );

      expect(
        authorizationService.assertIsActiveSuperAdmin,
      ).toHaveBeenCalledWith(actorId, mockSession);
      expect(userRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'bh@company.com',
          roleIds: [bhRoleId],
          isActiveBusinessHead: true,
        }),
        mockSession,
      );
      expect(created.roleIds).toContain(bhRoleId.toString());
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ action: AuditAction.USER_CREATED }),
        mockSession,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({ action: AuditAction.USER_ROLES_ASSIGNED }),
        mockSession,
      );
      expect(redisService.incr).toHaveBeenCalledWith(DASHBOARD_DEALS_EPOCH_KEY);
    });

    it('blocks assigning SUPER_ADMIN during user creation (403 FORBIDDEN)', async () => {
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: superAdminRoleId, key: SystemRole.SUPER_ADMIN },
      ]);

      await expect(
        service.create(
          {
            email: 'fakeadmin@company.com',
            password: 'StrongPassword123!',
            roleIds: [superAdminRoleId],
          },
          actorId,
          { ipAddress: '127.0.0.1', userAgent: 'jest' },
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(userRepository.create).not.toHaveBeenCalled();
    });

    it('blocks creating a second active Business Head user (409 CONFLICT)', async () => {
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: bhRoleId, key: SystemRole.BUSINESS_HEAD },
      ]);
      userRepository.findActiveOtherBusinessHead.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: UserStatus.ACTIVE,
        isActiveBusinessHead: true,
      });

      await expect(
        service.create(
          {
            email: 'bh2@company.com',
            password: 'StrongPassword123!',
            roleIds: [bhRoleId],
          },
          actorId,
          { ipAddress: '127.0.0.1', userAgent: 'jest' },
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });
      expect(userRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('assignRoles() linked employee hierarchy enforcement', () => {
    const roleById = new Map<string, { _id: Types.ObjectId; key: string }>([
      [bhRoleId.toString(), { _id: bhRoleId, key: SystemRole.BUSINESS_HEAD }],
      [
        salesHeadRoleId.toString(),
        { _id: salesHeadRoleId, key: SystemRole.SALES_HEAD },
      ],
      [
        salesManagerRoleId.toString(),
        { _id: salesManagerRoleId, key: SystemRole.SALES_MANAGER },
      ],
      [
        salesExecRoleId.toString(),
        { _id: salesExecRoleId, key: SystemRole.SALES_EXECUTIVE },
      ],
      [
        hrManagerRoleId.toString(),
        { _id: hrManagerRoleId, key: SystemRole.HR_MANAGER },
      ],
    ]);

    beforeEach(() => {
      roleRepository.findActiveByIds.mockImplementation(
        (ids: Types.ObjectId[]) =>
          Promise.resolve(
            ids
              .map((id) => roleById.get(id.toString()))
              .filter((r): r is { _id: Types.ObjectId; key: string } =>
                Boolean(r),
              ),
          ),
      );
      userRepository.findById.mockImplementation((id: Types.ObjectId) => {
        if (id.equals(targetUserId)) {
          return Promise.resolve({
            _id: targetUserId,
            roleIds: [salesHeadRoleId],
            status: UserStatus.ACTIVE,
          });
        }
        if (id.equals(managerUserId)) {
          return Promise.resolve({
            _id: managerUserId,
            roleIds: [salesManagerRoleId],
            status: UserStatus.ACTIVE,
          });
        }
        return Promise.resolve(null);
      });
    });

    it('blocks demoting a Sales Head who still has active direct reports (409 CONFLICT)', async () => {
      employeeRepository.findByUserId.mockResolvedValue({
        _id: targetEmpId,
        userId: targetUserId,
        deletedAt: null,
      });
      employeeRepository.countActiveDirectReports.mockResolvedValue(2);

      await expect(
        service.assignRoles(
          targetUserId,
          { roleIds: [salesExecRoleId] },
          actorId,
          { ipAddress: '127.0.0.1', userAgent: 'jest' },
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CONCURRENT_MODIFICATION,
        statusCode: HttpStatus.CONFLICT,
      });
      expect(userRepository.updateRoles).not.toHaveBeenCalled();
    });

    it('blocks promoting an employee to Sales Head while reporting to a Sales Manager (400 VALIDATION_ERROR)', async () => {
      userRepository.findById.mockImplementation((id: Types.ObjectId) => {
        if (id.equals(targetUserId)) {
          return Promise.resolve({
            _id: targetUserId,
            roleIds: [salesExecRoleId],
            status: UserStatus.ACTIVE,
          });
        }
        if (id.equals(managerUserId)) {
          return Promise.resolve({
            _id: managerUserId,
            roleIds: [salesManagerRoleId],
            status: UserStatus.ACTIVE,
          });
        }
        return Promise.resolve(null);
      });

      employeeRepository.findByUserId.mockResolvedValue({
        _id: targetEmpId,
        userId: targetUserId,
        reportingManagerId: managerEmpId,
        deletedAt: null,
      });
      employeeRepository.findById.mockResolvedValue({
        _id: managerEmpId,
        userId: managerUserId,
        deletedAt: null,
      });

      await expect(
        service.assignRoles(
          targetUserId,
          { roleIds: [salesHeadRoleId] },
          actorId,
          { ipAddress: '127.0.0.1', userAgent: 'jest' },
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.BAD_REQUEST,
      });
      expect(userRepository.updateRoles).not.toHaveBeenCalled();
    });

    it('allows assigning a Sales role when onboarding reporting manager holds non-sales HR role', async () => {
      userRepository.findById.mockImplementation((id: Types.ObjectId) => {
        if (id.equals(targetUserId)) {
          return Promise.resolve({
            _id: targetUserId,
            roleIds: [],
            status: UserStatus.ACTIVE,
          });
        }
        if (id.equals(managerUserId)) {
          return Promise.resolve({
            _id: managerUserId,
            roleIds: [hrManagerRoleId],
            status: UserStatus.ACTIVE,
          });
        }
        return Promise.resolve(null);
      });

      employeeRepository.findByUserId.mockResolvedValue({
        _id: targetEmpId,
        userId: targetUserId,
        reportingManagerId: managerEmpId,
        deletedAt: null,
      });
      employeeRepository.findById.mockResolvedValue({
        _id: managerEmpId,
        userId: managerUserId,
        deletedAt: null,
      });

      await service.assignRoles(
        targetUserId,
        { roleIds: [bhRoleId] },
        actorId,
        { ipAddress: '127.0.0.1', userAgent: 'jest' },
      );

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
    });
  });
});
