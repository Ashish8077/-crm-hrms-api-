/* eslint-disable */
import { Test, TestingModule } from '@nestjs/testing';
import { HttpStatus, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Types } from 'mongoose';
import { getConnectionToken } from '@nestjs/mongoose';

import { AuthService } from './auth.service.js';
import { UserRepository } from '../users/repositories/user.repository.js';
import { SessionRepository } from './repositories/session.repository.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';
import { LoginSecurityService } from './services/login-security.service.js';
import { EmployeeRepository } from '../employees/repositories/employee.repository.js';
import { InvitationTokenRepository } from '../employees/repositories/invitation-token.repository.js';
import { RoleRepository } from '../roles/repositories/role.repository.js';
import { AuthorizationService } from '../authorization/authorization.service.js';
import { SystemRole } from '../roles/constants/role.constant.js';
import {
  InvitationTokenStatus,
  OnboardingStatus,
} from '../employees/constants/onboarding.constant.js';
import { EmploymentStatus } from '../employees/constants/employee.constant.js';
import { PasswordUtil } from '../../common/utils/password.util.js';
import { TokenUtil } from '../../common/utils/crypto/token.util.js';
import { UserStatus } from '../users/constants/user-status.constant.js';
import { AppError } from '../../common/errors/app-error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';

describe('AuthService', () => {
  let service: AuthService;
  let userRepository: jest.Mocked<UserRepository>;
  let sessionRepository: jest.Mocked<SessionRepository>;
  let loginSecurityService: jest.Mocked<LoginSecurityService>;
  let auditLogsService: jest.Mocked<AuditLogsService>;
  let jwtService: jest.Mocked<JwtService>;
  let configService: jest.Mocked<ConfigService>;
  let employeeRepository: jest.Mocked<EmployeeRepository>;
  let invitationTokenRepository: jest.Mocked<InvitationTokenRepository>;
  let roleRepository: jest.Mocked<RoleRepository>;
  let authorizationService: jest.Mocked<AuthorizationService>;
  let dbSessionMock: {
    startTransaction: jest.Mock;
    commitTransaction: jest.Mock;
    abortTransaction: jest.Mock;
    endSession: jest.Mock;
    inTransaction: jest.Mock;
    withTransaction: jest.Mock;
  };

  const clientMetadata = {
    ipAddress: '127.0.0.1',
    userAgent: 'test-agent',
  };

  const loginDto = {
    email: 'test@example.com',
    password: 'password123',
  };

  const mockUserRoleId = new Types.ObjectId();
  const mockUser = {
    _id: new Types.ObjectId(),
    email: 'test@example.com',
    passwordHash: 'hashed_password',
    status: UserStatus.ACTIVE,
    roleIds: [mockUserRoleId],
  };

  beforeEach(async () => {
    const userRepositoryMock = {
      findByEmail: jest.fn(),
      updateLastLoginAt: jest.fn().mockResolvedValue(undefined),
      findById: jest.fn(),
      create: jest.fn(),
      addRole: jest.fn(),
    };
    const sessionRepositoryMock = {
      createSession: jest.fn(),
    };
    const loginSecurityServiceMock = {
      isLockedOut: jest.fn(),
      incrementFailedAttempts: jest.fn(),
      resetAttempts: jest.fn(),
    };
    const auditLogsServiceMock = {
      recordLoginSuccess: jest.fn(),
      recordLoginFailure: jest.fn(),
      recordRefreshSuccess: jest.fn(),
      recordRefreshFailure: jest.fn(),
      recordLogoutSuccess: jest.fn(),
      createAuditLog: jest.fn(),
    };
    const jwtServiceMock = {
      signAsync: jest.fn(),
    };
    const configServiceMock = {
      getOrThrow: jest.fn((key: string) => {
        if (key === 'jwt.refreshTokenExpiresIn') return '7d';
        if (key === 'jwt.accessTokenExpiresIn') return '15m';
        throw new Error('Key not found');
      }),
    };
    const employeeRepositoryMock = {
      findById: jest.fn(),
      findByUserId: jest.fn().mockResolvedValue(null),
      linkUserAndActivateAccount: jest.fn(),
    };
    const invitationTokenRepositoryMock = {
      findByTokenHash: jest.fn(),
      markAccepted: jest.fn(),
    };
    const roleRepositoryMock = {
      findByKey: jest.fn(),
      findDefaultEmployeeRole: jest.fn(),
    };
    const authorizationServiceMock = {
      resolveUserModuleAccess: jest.fn().mockResolvedValue({
        hasCrmAccess: true,
        hasHrmsAccess: false,
        defaultRoute: '/crm',
      }),
      resolveUserAuthContext: jest.fn().mockResolvedValue({
        roles: [
          {
            id: '60d5ecb8b392d7001f3e9a5b',
            key: 'sales-executive',
            name: 'Sales Executive',
          },
        ],
        permissions: ['leads.view'],
        access: {
          hasCrmAccess: true,
          hasHrmsAccess: false,
          defaultRoute: '/crm',
        },
      }),
    };

    dbSessionMock = {
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      abortTransaction: jest.fn(),
      endSession: jest.fn(),
      inTransaction: jest.fn().mockReturnValue(true),
      withTransaction: jest
        .fn()
        .mockImplementation((cb: (s: unknown) => unknown) => cb(dbSessionMock)),
    };

    const connectionMock = {
      startSession: jest.fn().mockResolvedValue(dbSessionMock),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: UserRepository, useValue: userRepositoryMock },
        { provide: SessionRepository, useValue: sessionRepositoryMock },
        { provide: LoginSecurityService, useValue: loginSecurityServiceMock },
        { provide: AuditLogsService, useValue: auditLogsServiceMock },
        { provide: JwtService, useValue: jwtServiceMock },
        { provide: ConfigService, useValue: configServiceMock },
        { provide: EmployeeRepository, useValue: employeeRepositoryMock },
        {
          provide: InvitationTokenRepository,
          useValue: invitationTokenRepositoryMock,
        },
        { provide: RoleRepository, useValue: roleRepositoryMock },
        { provide: AuthorizationService, useValue: authorizationServiceMock },
        { provide: getConnectionToken(), useValue: connectionMock },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
    userRepository = module.get(UserRepository);
    sessionRepository = module.get(SessionRepository);
    loginSecurityService = module.get(LoginSecurityService);
    auditLogsService = module.get(AuditLogsService);
    jwtService = module.get(JwtService);
    configService = module.get(ConfigService);
    employeeRepository = module.get(EmployeeRepository);
    invitationTokenRepository = module.get(InvitationTokenRepository);
    roleRepository = module.get(RoleRepository);
    authorizationService = module.get(AuthorizationService);

    // Silence logger
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('login', () => {
    it('should successfully log in and return tokens', async () => {
      loginSecurityService.isLockedOut.mockResolvedValue(false);
      userRepository.findByEmail.mockResolvedValue(mockUser as any);
      jest.spyOn(PasswordUtil, 'verify').mockResolvedValue(true);
      sessionRepository.createSession.mockResolvedValue({
        _id: new Types.ObjectId(),
      } as any);
      jwtService.signAsync.mockResolvedValue('access_token');
      userRepository.updateLastLoginAt.mockResolvedValue(undefined);

      const result = await service.login(loginDto, clientMetadata);

      expect(result.accessToken).toBe('access_token');
      expect(result.refreshToken).toBeDefined();
      expect(result.expiresIn).toBe(900); // 15m
      expect(result.user.email).toBe(mockUser.email);
      expect(result.user.id).toBe(mockUser._id.toString());

      expect(loginSecurityService.resetAttempts).toHaveBeenCalledWith(
        loginDto.email,
      );
      expect(auditLogsService.recordLoginSuccess).toHaveBeenCalledWith(
        mockUser._id,
        loginDto.email,
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
      );
    });

    it('should throw INVALID_CREDENTIALS if user is locked out', async () => {
      loginSecurityService.isLockedOut.mockResolvedValue(true);

      await expect(service.login(loginDto, clientMetadata)).rejects.toThrow(
        new AppError(
          ErrorCode.INVALID_CREDENTIALS,
          'Invalid email or password',
          HttpStatus.UNAUTHORIZED,
        ),
      );

      expect(auditLogsService.recordLoginFailure).toHaveBeenCalledWith(
        loginDto.email,
        'account_locked_out',
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
        undefined,
      );
    });

    it('should throw INVALID_CREDENTIALS and increment attempts if user not found', async () => {
      loginSecurityService.isLockedOut.mockResolvedValue(false);
      userRepository.findByEmail.mockResolvedValue(null);

      await expect(service.login(loginDto, clientMetadata)).rejects.toThrow(
        new AppError(
          ErrorCode.INVALID_CREDENTIALS,
          'Invalid email or password',
          HttpStatus.UNAUTHORIZED,
        ),
      );

      expect(loginSecurityService.incrementFailedAttempts).toHaveBeenCalledWith(
        loginDto.email,
      );
      expect(auditLogsService.recordLoginFailure).toHaveBeenCalledWith(
        loginDto.email,
        'invalid_credentials',
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
        undefined,
      );
    });

    it('should throw INVALID_CREDENTIALS and increment attempts if password invalid', async () => {
      loginSecurityService.isLockedOut.mockResolvedValue(false);
      userRepository.findByEmail.mockResolvedValue(mockUser as any);
      jest.spyOn(PasswordUtil, 'verify').mockResolvedValue(false);

      await expect(service.login(loginDto, clientMetadata)).rejects.toThrow(
        new AppError(
          ErrorCode.INVALID_CREDENTIALS,
          'Invalid email or password',
          HttpStatus.UNAUTHORIZED,
        ),
      );

      expect(loginSecurityService.incrementFailedAttempts).toHaveBeenCalledWith(
        loginDto.email,
      );
      expect(auditLogsService.recordLoginFailure).toHaveBeenCalledWith(
        loginDto.email,
        'invalid_credentials',
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
        mockUser._id,
      );
    });

    it('should throw INVALID_CREDENTIALS if user is inactive', async () => {
      loginSecurityService.isLockedOut.mockResolvedValue(false);
      userRepository.findByEmail.mockResolvedValue({
        ...mockUser,
        status: UserStatus.INACTIVE,
      } as any);
      jest.spyOn(PasswordUtil, 'verify').mockResolvedValue(true);

      await expect(service.login(loginDto, clientMetadata)).rejects.toThrow(
        new AppError(
          ErrorCode.INVALID_CREDENTIALS,
          'Invalid email or password',
          HttpStatus.UNAUTHORIZED,
        ),
      );

      expect(auditLogsService.recordLoginFailure).toHaveBeenCalledWith(
        loginDto.email,
        'account_inactive',
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
        mockUser._id,
      );
    });

    it('TC-14: Active User logs in successfully and returns tokens regardless of HRMS offboarding', async () => {
      loginSecurityService.isLockedOut.mockResolvedValue(false);
      userRepository.findByEmail.mockResolvedValue(mockUser as any);
      jest.spyOn(PasswordUtil, 'verify').mockResolvedValue(true);
      sessionRepository.createSession.mockResolvedValue({
        _id: new Types.ObjectId(),
      } as any);
      jwtService.signAsync.mockResolvedValue('access_token');
      userRepository.updateLastLoginAt.mockResolvedValue(undefined);

      const result = await service.login(loginDto, clientMetadata);

      expect(result.accessToken).toBe('access_token');
      expect(result.refreshToken).toBeDefined();
      expect(result.user.id).toBe(mockUser._id.toString());
      expect(result.access).toEqual({
        hasCrmAccess: true,
        hasHrmsAccess: false,
        defaultRoute: '/crm',
      });
      expect(authorizationService.resolveUserModuleAccess).toHaveBeenCalledWith(
        mockUser.roleIds,
      );
      expect(loginSecurityService.resetAttempts).toHaveBeenCalledWith(
        loginDto.email,
      );
      expect(auditLogsService.recordLoginSuccess).toHaveBeenCalledWith(
        mockUser._id,
        loginDto.email,
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
      );
    });
  });

  describe('refresh', () => {
    const refreshToken = 'valid_token';
    const mockSession = {
      _id: new Types.ObjectId(),
      userId: mockUser._id,
    };

    beforeEach(() => {
      sessionRepository.findValidSessionByRefreshTokenHash = jest.fn();
      sessionRepository.revokeSessionById = jest.fn();
      sessionRepository.revokeSessionAtomically = jest.fn();
      auditLogsService.recordRefreshFailure = jest.fn();
      auditLogsService.recordRefreshSuccess = jest.fn();
    });

    it('should successfully rotate refresh token', async () => {
      sessionRepository.findValidSessionByRefreshTokenHash.mockResolvedValue(
        mockSession as any,
      );
      userRepository.findById.mockResolvedValue(mockUser as any);
      sessionRepository.revokeSessionAtomically.mockResolvedValue(true);
      sessionRepository.createSession.mockResolvedValue({
        _id: new Types.ObjectId(),
      } as any);
      jwtService.signAsync.mockResolvedValue('new_access_token');

      const result = await service.refresh(refreshToken, clientMetadata);

      expect(result.accessToken).toBe('new_access_token');
      expect(result.refreshToken).toBeDefined();
      expect(result.expiresIn).toBe(900); // 15m
      expect(result.user.email).toBe(mockUser.email);
      expect(result.user.id).toBe(mockUser._id.toString());

      expect(sessionRepository.revokeSessionAtomically).toHaveBeenCalled();
      expect(auditLogsService.recordRefreshSuccess).toHaveBeenCalled();
    });

    it('should fail if token is missing', async () => {
      await expect(service.refresh(undefined, clientMetadata)).rejects.toThrow(
        new AppError(
          ErrorCode.INVALID_REFRESH_TOKEN,
          'Invalid or expired refresh token',
          HttpStatus.UNAUTHORIZED,
        ),
      );
      expect(auditLogsService.recordRefreshFailure).toHaveBeenCalledWith(
        'invalid_refresh_token',
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
      );
    });

    it('should fail if session is invalid', async () => {
      sessionRepository.findValidSessionByRefreshTokenHash.mockResolvedValue(
        null,
      );

      await expect(
        service.refresh(refreshToken, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.INVALID_REFRESH_TOKEN,
          'Invalid or expired refresh token',
          HttpStatus.UNAUTHORIZED,
        ),
      );
      expect(auditLogsService.recordRefreshFailure).toHaveBeenCalledWith(
        'invalid_refresh_token',
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
      );
    });

    it('should fail and delete session if user is inactive', async () => {
      sessionRepository.findValidSessionByRefreshTokenHash.mockResolvedValue(
        mockSession as any,
      );
      userRepository.findById.mockResolvedValue({
        ...mockUser,
        status: UserStatus.INACTIVE,
      } as any);

      await expect(
        service.refresh(refreshToken, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.INVALID_REFRESH_TOKEN,
          'Invalid or expired refresh token',
          HttpStatus.UNAUTHORIZED,
        ),
      );

      expect(sessionRepository.revokeSessionById).toHaveBeenCalledWith(
        mockSession._id,
      );
      expect(auditLogsService.recordRefreshFailure).toHaveBeenCalledWith(
        'account_inactive',
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
        mockSession.userId,
      );
    });

    it('should fail atomic rotation if token is reused', async () => {
      sessionRepository.findValidSessionByRefreshTokenHash.mockResolvedValue(
        mockSession as any,
      );
      userRepository.findById.mockResolvedValue(mockUser as any);
      sessionRepository.revokeSessionAtomically.mockResolvedValue(false); // Fails atomic check

      await expect(
        service.refresh(refreshToken, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.INVALID_REFRESH_TOKEN,
          'Invalid or expired refresh token',
          HttpStatus.UNAUTHORIZED,
        ),
      );

      expect(auditLogsService.recordRefreshFailure).toHaveBeenCalledWith(
        'refresh_token_reuse',
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
        mockSession.userId,
      );
    });

    it('F-09: revokes all active user sessions when a previously revoked refresh token is replayed', async () => {
      const revokeAllSpy = jest.fn().mockResolvedValue(2);
      sessionRepository.findSessionByRefreshTokenHash = jest
        .fn()
        .mockResolvedValue({
          _id: mockSession._id,
          userId: mockSession.userId,
          revokedAt: new Date('2026-12-01T00:00:00Z'),
        } as any);
      sessionRepository.revokeAllSessionsForUser = revokeAllSpy;
      sessionRepository.findValidSessionByRefreshTokenHash.mockResolvedValue(
        null,
      );

      await expect(
        service.refresh(refreshToken, clientMetadata),
      ).rejects.toThrow(AppError);

      expect(revokeAllSpy).toHaveBeenCalledWith(
        mockSession.userId,
        expect.any(Date),
      );
      expect(auditLogsService.recordRefreshFailure).toHaveBeenCalledWith(
        'refresh_token_reuse',
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
        mockSession.userId,
      );
    });

    it('TC-16: Active User refreshes session successfully with token rotation regardless of HRMS offboarding', async () => {
      sessionRepository.findValidSessionByRefreshTokenHash.mockResolvedValue(
        mockSession as any,
      );
      userRepository.findById.mockResolvedValue(mockUser as any);
      sessionRepository.revokeSessionAtomically.mockResolvedValue(true);
      sessionRepository.createSession.mockResolvedValue({
        _id: new Types.ObjectId(),
      } as any);
      jwtService.signAsync.mockResolvedValue('rotated_access_token');

      const result = await service.refresh(refreshToken, clientMetadata);

      expect(result.accessToken).toBe('rotated_access_token');
      expect(result.refreshToken).toBeDefined();
      expect(sessionRepository.revokeSessionAtomically).toHaveBeenCalled();
      expect(auditLogsService.recordRefreshSuccess).toHaveBeenCalled();
    });
  });

  describe('acceptInvite', () => {
    const rawToken = 'plain-invitation-token-1234567890abcdef1234567890abcdef';
    const tokenHash = TokenUtil.hashToken(rawToken);
    const employeeId = new Types.ObjectId();
    const roleId = new Types.ObjectId();
    const createdUserId = new Types.ObjectId();
    const userEmail = 'newhire@company.com';

    const validInvitation = {
      _id: new Types.ObjectId(),
      employeeId,
      email: userEmail,
      tokenHash,
      status: InvitationTokenStatus.PENDING,
      expiresAt: new Date(Date.now() + 86400000), // 1 day in the future
      acceptedAt: null,
    };

    const validEmployee = {
      _id: employeeId,
      employeeCode: 'EMP-0010',
      firstName: 'Jane',
      lastName: 'Smith',
      workEmail: userEmail,
      employmentStatus: EmploymentStatus.ACTIVE,
      userId: null,
      onboardingStatus: OnboardingStatus.INVITED,
      deletedAt: null,
    };

    const employeeRole = {
      _id: roleId,
      key: SystemRole.EMPLOYEE,
      name: 'Employee',
      isSystemRole: true,
      isActive: true,
    };

    const createdUserDoc = {
      _id: createdUserId,
      email: userEmail,
      passwordHash: 'argon2_hashed_pw',
      roleIds: [roleId],
      status: UserStatus.ACTIVE,
    };

    beforeEach(() => {
      invitationTokenRepository.findByTokenHash.mockResolvedValue(
        validInvitation as any,
      );
      employeeRepository.findById.mockResolvedValue(validEmployee as any);
      userRepository.findByEmail.mockResolvedValue(null);
      roleRepository.findDefaultEmployeeRole.mockResolvedValue(
        employeeRole as any,
      );
      jest.spyOn(PasswordUtil, 'hash').mockResolvedValue('argon2_hashed_pw');
      userRepository.create.mockResolvedValue(createdUserDoc as any);
      invitationTokenRepository.markAccepted.mockResolvedValue({
        ...validInvitation,
        status: InvitationTokenStatus.ACCEPTED,
        acceptedAt: new Date(),
      } as any);
      employeeRepository.linkUserAndActivateAccount.mockResolvedValue({
        ...validEmployee,
        userId: createdUserId,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
      } as any);
      sessionRepository.createSession.mockResolvedValue({
        _id: new Types.ObjectId(),
      } as any);
      jwtService.signAsync.mockResolvedValue('jwt_access_token');
    });

    it('Scenario 1: Valid invitation acceptance provisions user, links employee, and returns session', async () => {
      const result = await service.acceptInvite(
        { token: rawToken, password: 'StrongPassword123!' },
        clientMetadata,
      );

      expect(result.accessToken).toBe('jwt_access_token');
      expect(result.refreshToken).toBeDefined();
      expect(result.user.id).toBe(createdUserId.toString());
      expect(result.user.email).toBe(userEmail);
      expect(result.access).toEqual({
        hasCrmAccess: true,
        hasHrmsAccess: false,
        defaultRoute: '/crm',
      });
      expect(authorizationService.resolveUserModuleAccess).toHaveBeenCalledWith(
        [roleId],
      );

      // Plaintext token was hashed and searched by hash
      expect(invitationTokenRepository.findByTokenHash).toHaveBeenCalledWith(
        tokenHash,
      );

      // Transaction operations verified
      expect(userRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          email: userEmail,
          passwordHash: 'argon2_hashed_pw',
          roleIds: [roleId],
          status: UserStatus.ACTIVE,
        }),
        dbSessionMock,
      );
      expect(invitationTokenRepository.markAccepted).toHaveBeenCalledWith(
        validInvitation._id,
        dbSessionMock,
      );
      expect(
        employeeRepository.linkUserAndActivateAccount,
      ).toHaveBeenCalledWith(employeeId, createdUserId, dbSessionMock);
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: createdUserId,
          action: 'USER_CREATED',
          targetId: createdUserId,
        }),
        dbSessionMock,
      );
    });

    it('Scenario 1b: Rejects with BAD_REQUEST when new User provides a password that does not satisfy password complexity policy', async () => {
      // User does not exist (new user creation path)
      userRepository.findByEmail.mockResolvedValueOnce(null);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'weak' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Password must be at least 8 characters; Password must contain at least one uppercase letter; Password must contain at least one number; Password must contain at least one special character',
          HttpStatus.BAD_REQUEST,
        ),
      );

      // Verify that no user was created and no session was created
      expect(userRepository.create).not.toHaveBeenCalled();
      expect(sessionRepository.createSession).not.toHaveBeenCalled();
    });

    it('Scenario 2: Rejects with BAD_REQUEST when token is invalid or not found', async () => {
      invitationTokenRepository.findByTokenHash.mockResolvedValue(null);

      await expect(
        service.acceptInvite(
          { token: 'nonexistent-token', password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Invalid or expired invitation token',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('Scenario 3: Rejects with BAD_REQUEST when token has expired', async () => {
      // 3a. Status is explicitly EXPIRED
      invitationTokenRepository.findByTokenHash.mockResolvedValueOnce({
        ...validInvitation,
        status: InvitationTokenStatus.EXPIRED,
      } as any);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Invitation token has expired',
          HttpStatus.BAD_REQUEST,
        ),
      );

      // 3b. expiresAt date is in the past
      invitationTokenRepository.findByTokenHash.mockResolvedValueOnce({
        ...validInvitation,
        status: InvitationTokenStatus.PENDING,
        expiresAt: new Date(Date.now() - 60000),
      } as any);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Invitation token has expired',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('Scenario 4: Rejects with BAD_REQUEST when invitation was already accepted or revoked', async () => {
      // 4a. Already accepted
      invitationTokenRepository.findByTokenHash.mockResolvedValueOnce({
        ...validInvitation,
        status: InvitationTokenStatus.ACCEPTED,
      } as any);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Invitation token has already been accepted',
          HttpStatus.BAD_REQUEST,
        ),
      );

      // 4b. Revoked
      invitationTokenRepository.findByTokenHash.mockResolvedValueOnce({
        ...validInvitation,
        status: InvitationTokenStatus.REVOKED,
      } as any);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Invitation token has been revoked',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('Scenario 5: Rejects with CONFLICT when Employee is already linked to a User account', async () => {
      employeeRepository.findById.mockResolvedValueOnce({
        ...validEmployee,
        userId: new Types.ObjectId(),
      } as any);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Employee is already linked to a user account',
          HttpStatus.CONFLICT,
        ),
      );
    });

    it('Scenario 6: Rejects with BAD_REQUEST when Employee workEmail changed after invitation snapshot', async () => {
      employeeRepository.findById.mockResolvedValueOnce({
        ...validEmployee,
        workEmail: 'different-email@company.com',
      } as any);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Invitation email snapshot does not match current employee work email',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('Scenario 7: Rejects with FORBIDDEN when Employee is offboarded (RESIGNED or TERMINATED)', async () => {
      // 7a. RESIGNED
      employeeRepository.findById.mockResolvedValueOnce({
        ...validEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
      } as any);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Cannot accept invitation: employee is offboarded',
          HttpStatus.FORBIDDEN,
        ),
      );

      // 7b. TERMINATED
      employeeRepository.findById.mockResolvedValueOnce({
        ...validEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
      } as any);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Cannot accept invitation: employee is offboarded',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('Scenario 8: Existing CRM user accepts invitation: reuses user, preserves password and CRM roles, adds EMPLOYEE role via addRole, links employee, and returns dual-module session', async () => {
      const existingCrmUserId = new Types.ObjectId();
      const crmRoleId = new Types.ObjectId();
      const existingCrmUser = {
        _id: existingCrmUserId,
        email: userEmail,
        passwordHash: 'existing_crm_argon2_password',
        roleIds: [crmRoleId],
        status: UserStatus.ACTIVE,
      };

      // Both pre-check and tx check find existing user
      userRepository.findByEmail.mockResolvedValue(existingCrmUser as any);
      employeeRepository.findByUserId.mockResolvedValue(null);

      const updatedUserDoc = {
        ...existingCrmUser,
        roleIds: [crmRoleId, roleId],
      };
      userRepository.addRole.mockResolvedValue(updatedUserDoc as any);
      employeeRepository.linkUserAndActivateAccount.mockResolvedValue({
        ...validEmployee,
        userId: existingCrmUserId,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
      } as any);

      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: true,
        hasHrmsAccess: true,
        defaultRoute: null,
      });

      const hashSpy = jest.spyOn(PasswordUtil, 'hash');
      hashSpy.mockClear();
      const verifySpy = jest
        .spyOn(PasswordUtil, 'verify')
        .mockResolvedValueOnce(true);

      const result = await service.acceptInvite(
        { token: rawToken, password: 'ExistingPassword123!' },
        clientMetadata,
      );

      // Verify user was NOT re-created and password was NOT re-hashed
      expect(userRepository.create).not.toHaveBeenCalled();
      expect(hashSpy).not.toHaveBeenCalled();

      // Verify ownership was verified with existing password hash
      expect(verifySpy).toHaveBeenCalledWith(
        'existing_crm_argon2_password',
        'ExistingPassword123!',
      );

      // Verify addRole called with existing user ID and EMPLOYEE role ID
      expect(userRepository.addRole).toHaveBeenCalledWith(
        existingCrmUserId,
        roleId,
        dbSessionMock,
      );

      // Verify employee linked to existing user
      expect(
        employeeRepository.linkUserAndActivateAccount,
      ).toHaveBeenCalledWith(employeeId, existingCrmUserId, dbSessionMock);

      // Verify invitation accepted
      expect(invitationTokenRepository.markAccepted).toHaveBeenCalledWith(
        validInvitation._id,
        dbSessionMock,
      );

      // Verify dual-module access returned
      expect(result.user.id).toBe(existingCrmUserId.toString());
      expect(result.access).toEqual({
        hasCrmAccess: true,
        hasHrmsAccess: true,
        defaultRoute: null,
      });
      expect(authorizationService.resolveUserModuleAccess).toHaveBeenCalledWith(
        [crmRoleId, roleId],
      );
    });

    it('Scenario 8b: Rejects with CONFLICT when existing User is already linked to an Employee record', async () => {
      const existingCrmUserId = new Types.ObjectId();
      userRepository.findByEmail.mockResolvedValueOnce({
        _id: existingCrmUserId,
        email: userEmail,
        status: UserStatus.ACTIVE,
      } as any);
      employeeRepository.findByUserId.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        userId: existingCrmUserId,
      } as any);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'User account is already linked to an employee record',
          HttpStatus.CONFLICT,
        ),
      );
    });

    it('Scenario 8c: Rejects with FORBIDDEN when existing User account is inactive or deleted', async () => {
      userRepository.findByEmail.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        email: userEmail,
        status: UserStatus.INACTIVE,
      } as any);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Existing user account is inactive or deleted',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('Scenario 8d: Rejects with UNAUTHORIZED when existing CRM User provides an incorrect password', async () => {
      const existingCrmUserId = new Types.ObjectId();
      userRepository.findByEmail.mockResolvedValueOnce({
        _id: existingCrmUserId,
        email: userEmail,
        passwordHash: 'existing_crm_argon2_password',
        status: UserStatus.ACTIVE,
      } as any);
      jest.spyOn(PasswordUtil, 'verify').mockResolvedValueOnce(false);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'WrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.INVALID_CREDENTIALS,
          'Invalid password for existing user account',
          HttpStatus.UNAUTHORIZED,
        ),
      );
    });

    it('Scenario 8e: Allows existing active CRM User with password that does NOT meet new-password complexity policy when password matches existing hash', async () => {
      const existingCrmUserId = new Types.ObjectId();
      const crmRoleId = new Types.ObjectId();
      const legacyPassword = 'simplepassword123';
      const existingCrmUser = {
        _id: existingCrmUserId,
        email: userEmail,
        passwordHash: 'existing_crm_legacy_hash',
        roleIds: [crmRoleId],
        status: UserStatus.ACTIVE,
      };

      userRepository.findByEmail.mockResolvedValue(existingCrmUser as any);
      employeeRepository.findByUserId.mockResolvedValue(null);

      const updatedUserDoc = {
        ...existingCrmUser,
        roleIds: [crmRoleId, roleId],
      };
      userRepository.addRole.mockResolvedValue(updatedUserDoc as any);
      employeeRepository.linkUserAndActivateAccount.mockResolvedValue({
        ...validEmployee,
        userId: existingCrmUserId,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
      } as any);

      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: true,
        hasHrmsAccess: true,
        defaultRoute: null,
      });

      const hashSpy = jest.spyOn(PasswordUtil, 'hash');
      hashSpy.mockClear();
      const verifySpy = jest
        .spyOn(PasswordUtil, 'verify')
        .mockResolvedValueOnce(true);

      const result = await service.acceptInvite(
        { token: rawToken, password: legacyPassword },
        clientMetadata,
      );

      // Verify ownership was verified using PasswordUtil.verify and NOT rejected by complexity policy
      expect(verifySpy).toHaveBeenCalledWith(
        'existing_crm_legacy_hash',
        legacyPassword,
      );

      // Verify user was NOT re-created and password was NOT re-hashed
      expect(userRepository.create).not.toHaveBeenCalled();
      expect(hashSpy).not.toHaveBeenCalled();

      // Verify role was added and session created
      expect(userRepository.addRole).toHaveBeenCalledWith(
        existingCrmUserId,
        roleId,
        dbSessionMock,
      );
      expect(result.user.id).toBe(existingCrmUserId.toString());
    });

    it('Scenario 9: Handles concurrent acceptance attempts safely', async () => {
      // 9a: markAccepted returns null due to concurrent acceptance
      invitationTokenRepository.markAccepted.mockResolvedValueOnce(null);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.CONCURRENT_MODIFICATION,
          'Invitation token was concurrently modified or already accepted',
          HttpStatus.CONFLICT,
        ),
      );

      // 9b: linkUserAndActivateAccount returns null due to concurrent modification
      invitationTokenRepository.markAccepted.mockResolvedValueOnce({
        ...validInvitation,
        status: InvitationTokenStatus.ACCEPTED,
      } as any);
      employeeRepository.linkUserAndActivateAccount.mockResolvedValueOnce(null);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.CONCURRENT_MODIFICATION,
          'Employee was concurrently modified or is no longer eligible',
          HttpStatus.CONFLICT,
        ),
      );

      // 9c: duplicate key error 11000 from MongoDB unique constraint
      userRepository.create.mockRejectedValueOnce({ code: 11000 });

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Account or invitation conflict. This invitation may have already been accepted.',
          HttpStatus.CONFLICT,
        ),
      );
    });

    it('Scenario 10: Rolls back transaction if any database operation fails', async () => {
      const dbError = new Error('Database write error');
      employeeRepository.linkUserAndActivateAccount.mockRejectedValueOnce(
        dbError,
      );

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(dbError);

      expect(sessionRepository.createSession).not.toHaveBeenCalled();
      expect(jwtService.signAsync).not.toHaveBeenCalled();
    });

    it('Scenario 11: Creates authenticated session strictly after successful transaction commit', async () => {
      const callOrder: string[] = [];

      dbSessionMock.withTransaction.mockImplementationOnce(
        async (cb: (s: unknown) => unknown) => {
          callOrder.push('withTransaction_start');
          await cb(dbSessionMock);
          callOrder.push('withTransaction_end');
        },
      );

      sessionRepository.createSession.mockImplementationOnce(async () => {
        callOrder.push('createSession');
        return { _id: new Types.ObjectId() } as any;
      });

      jwtService.signAsync.mockImplementationOnce(async () => {
        callOrder.push('signAsync');
        return 'jwt_token';
      });

      await service.acceptInvite(
        { token: rawToken, password: 'StrongPassword123!' },
        clientMetadata,
      );

      expect(callOrder).toEqual([
        'withTransaction_start',
        'withTransaction_end',
        'createSession',
        'signAsync',
      ]);
    });

    it('Scenario 12: Throws clear administrator-facing error when default Employee role is not configured', async () => {
      roleRepository.findDefaultEmployeeRole.mockResolvedValueOnce(null);

      await expect(
        service.acceptInvite(
          { token: rawToken, password: 'StrongPassword123!' },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Default Employee role is not configured. An administrator must configure an active default Employee role in Role Management before invitations can be accepted.',
          HttpStatus.INTERNAL_SERVER_ERROR,
        ),
      );

      expect(userRepository.create).not.toHaveBeenCalled();
      expect(userRepository.addRole).not.toHaveBeenCalled();
    });

    it('Scenario 13: Existing CRM user accepting invitation receives configured default Employee role while preserving existing roles', async () => {
      const existingCrmUserId = new Types.ObjectId();
      const crmRoleId = new Types.ObjectId();
      const existingCrmUser = {
        _id: existingCrmUserId,
        email: userEmail,
        passwordHash: 'existing_password_hash',
        roleIds: [crmRoleId],
        status: UserStatus.ACTIVE,
      };

      userRepository.findByEmail.mockResolvedValueOnce(existingCrmUser as any);
      jest.spyOn(PasswordUtil, 'verify').mockResolvedValueOnce(true);

      const updatedUserDoc = {
        ...existingCrmUser,
        roleIds: [crmRoleId, roleId],
      };
      userRepository.addRole.mockResolvedValueOnce(updatedUserDoc as any);
      employeeRepository.linkUserAndActivateAccount.mockResolvedValueOnce({
        ...validEmployee,
        userId: existingCrmUserId,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
      } as any);

      authorizationService.resolveUserModuleAccess.mockResolvedValueOnce({
        hasCrmAccess: true,
        hasHrmsAccess: true,
        defaultRoute: null,
      });

      const result = await service.acceptInvite(
        { token: rawToken, password: 'ExistingPassword123!' },
        clientMetadata,
      );

      expect(userRepository.create).not.toHaveBeenCalled();
      expect(userRepository.addRole).toHaveBeenCalledWith(
        existingCrmUserId,
        roleId,
        dbSessionMock,
      );
      expect(result.user.id).toBe(existingCrmUserId.toString());
      expect(result.access.hasCrmAccess).toBe(true);
      expect(result.access.hasHrmsAccess).toBe(true);
    });
  });

  describe('me', () => {
    it('should return user details, roles, effective permissions, and resolved access when user is active', async () => {
      const roleId = mockUser.roleIds[0].toString();
      userRepository.findById.mockResolvedValue(mockUser as any);
      authorizationService.resolveUserAuthContext.mockResolvedValue({
        roles: [{ id: roleId, key: 'hr-manager', name: 'HR Manager' }],
        permissions: ['employees.view', 'leads.view'],
        access: {
          hasCrmAccess: true,
          hasHrmsAccess: true,
          defaultRoute: null,
        },
      });

      const result = await service.me(mockUser._id);

      expect(result).toEqual({
        id: mockUser._id.toString(),
        email: mockUser.email,
        status: mockUser.status,
        roleIds: [roleId],
        roles: [{ id: roleId, key: 'hr-manager', name: 'HR Manager' }],
        permissions: ['employees.view', 'leads.view'],
        access: {
          hasCrmAccess: true,
          hasHrmsAccess: true,
          defaultRoute: null,
        },
      });
      expect(userRepository.findById).toHaveBeenCalledWith(mockUser._id);
      expect(authorizationService.resolveUserAuthContext).toHaveBeenCalledWith(
        mockUser.roleIds,
      );
    });

    it('should resolve active roles, permissions, and module access via authorizationService.resolveUserAuthContext', async () => {
      userRepository.findById.mockResolvedValue(mockUser as any);
      authorizationService.resolveUserAuthContext.mockResolvedValue({
        roles: [
          {
            id: mockUserRoleId.toString(),
            key: 'sales-executive',
            name: 'Sales Executive',
          },
        ],
        permissions: ['leads.view'],
        access: {
          hasCrmAccess: true,
          hasHrmsAccess: false,
          defaultRoute: '/crm',
        },
      });

      const result = await service.me(mockUser._id);

      expect(result).toEqual({
        id: mockUser._id.toString(),
        email: mockUser.email,
        status: mockUser.status,
        roleIds: [mockUserRoleId.toString()],
        roles: [
          {
            id: mockUserRoleId.toString(),
            key: 'sales-executive',
            name: 'Sales Executive',
          },
        ],
        permissions: ['leads.view'],
        access: {
          hasCrmAccess: true,
          hasHrmsAccess: false,
          defaultRoute: '/crm',
        },
      });
    });

    it('should throw UNAUTHORIZED if user is not found', async () => {
      userRepository.findById.mockResolvedValue(null);

      await expect(service.me(mockUser._id)).rejects.toThrow(
        new AppError(
          ErrorCode.UNAUTHORIZED,
          'User not found or inactive',
          HttpStatus.UNAUTHORIZED,
        ),
      );
    });

    it('should throw UNAUTHORIZED if user status is not ACTIVE', async () => {
      userRepository.findById.mockResolvedValue({
        ...mockUser,
        status: UserStatus.INACTIVE,
      } as any);

      await expect(service.me(mockUser._id)).rejects.toThrow(
        new AppError(
          ErrorCode.UNAUTHORIZED,
          'User not found or inactive',
          HttpStatus.UNAUTHORIZED,
        ),
      );
    });
  });
});
