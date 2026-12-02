import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import { AppError } from '../../common/errors/app-error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PasswordUtil } from '../../common/utils/password.util.js';
import { validatePasswordPolicy } from '../../common/utils/password-policy.util.js';
import { TokenUtil } from '../../common/utils/crypto/token.util.js';
import { UserStatus } from '../users/constants/user-status.constant.js';
import { UserDocument } from '../users/schemas/user.schema.js';
import { UserRepository } from '../users/repositories/user.repository.js';
import { LoginDto } from './dto/login.dto.js';
import { AcceptInviteDto } from './dto/accept-invite.dto.js';
import { MeResponseDto } from './dto/me-response.dto.js';
import { AuditLogsService } from '../audit-logs/audit-logs.service.js';
import { SessionRepository } from './repositories/session.repository.js';
import { LoginSecurityService } from './services/login-security.service.js';
import { LoginResult, LogoutData, RefreshResult } from './types/auth.types.js';
import { ClientMetadata } from '../../common/types/client-metadata.type.js';
import {
  AuditAction,
  AuditLogFailureReason,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant.js';
import { TimeUtil } from '../../common/utils/time.util.js';
import { EmployeeRepository } from '../employees/repositories/employee.repository.js';
import { InvitationTokenRepository } from '../employees/repositories/invitation-token.repository.js';
import { RoleRepository } from '../roles/repositories/role.repository.js';
import { AuthorizationService } from '../authorization/authorization.service.js';
import { InvitationTokenStatus } from '../employees/constants/onboarding.constant.js';
import { EmploymentStatus } from '../employees/constants/employee.constant.js';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly userRepository: UserRepository,
    private readonly sessionRepository: SessionRepository,
    private readonly loginSecurityService: LoginSecurityService,
    private readonly auditLogsService: AuditLogsService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly employeeRepository: EmployeeRepository,
    private readonly invitationTokenRepository: InvitationTokenRepository,
    private readonly roleRepository: RoleRepository,
    private readonly authorizationService: AuthorizationService,
    @InjectConnection() private readonly connection: Connection,
  ) { }

  private async handleLoginFailure(
    email: string,
    reason: AuditLogFailureReason,
    clientMetadata: ClientMetadata,
    userId?: Types.ObjectId,
  ): Promise<never> {
    await this.auditLogsService.recordLoginFailure(
      email,
      reason,
      clientMetadata.ipAddress,
      clientMetadata.userAgent,
      userId,
    );
    throw new AppError(
      ErrorCode.INVALID_CREDENTIALS,
      'Invalid email or password',
      HttpStatus.UNAUTHORIZED,
    );
  }

  async login(
    loginData: LoginDto,
    clientMetadata: ClientMetadata,
  ): Promise<LoginResult> {
    const email = loginData.email.trim().toLowerCase();

    // 1. Check lockout via LoginSecurityService
    const isLocked = await this.loginSecurityService.isLockedOut(email);
    if (isLocked) {
      return this.handleLoginFailure(
        email,
        AuditLogFailureReason.ACCOUNT_LOCKED_OUT,
        clientMetadata,
      );
    }

    // 2. Find user via UserRepository
    const user = await this.userRepository.findByEmail(email);
    if (!user) {
      await this.loginSecurityService.incrementFailedAttempts(email);
      return this.handleLoginFailure(
        email,
        AuditLogFailureReason.INVALID_CREDENTIALS,
        clientMetadata,
      );
    }

    // 3. Verify password
    const isPasswordValid = await PasswordUtil.verify(
      user.passwordHash,
      loginData.password,
    );
    if (!isPasswordValid) {
      await this.loginSecurityService.incrementFailedAttempts(email);
      return this.handleLoginFailure(
        email,
        AuditLogFailureReason.INVALID_CREDENTIALS,
        clientMetadata,
        user._id,
      );
    }

    // 4. Check user.status
    if (user.status !== UserStatus.ACTIVE) {
      return this.handleLoginFailure(
        email,
        AuditLogFailureReason.ACCOUNT_INACTIVE,
        clientMetadata,
        user._id,
      );
    }

    // 5. Reset failed attempts
    await this.loginSecurityService.resetAttempts(email);

    return this.createSessionAndIssueTokens(user, clientMetadata);
  }

  /**
   * Helper to create a user session and generate access + refresh JWT tokens.
   * Invoked after successful authentication or transactional account activation.
   */
  private async createSessionAndIssueTokens(
    user: { _id: Types.ObjectId; email: string; roleIds?: Types.ObjectId[] },
    clientMetadata: ClientMetadata,
  ): Promise<LoginResult> {
    const { ipAddress, userAgent } = clientMetadata;

    // Resolve user module access summary for frontend routing
    const access = await this.authorizationService.resolveUserModuleAccess(
      user.roleIds ?? [],
    );

    // Generate refresh token
    const refreshToken = TokenUtil.generateRefreshToken();
    const refreshTokenHash = TokenUtil.hashToken(refreshToken);

    // Calculate refresh token expiry
    const refreshExpiresInStr = this.configService.getOrThrow<string>(
      'jwt.refreshTokenExpiresIn',
    );

    const expiresInMs =
      TimeUtil.parseDurationToMilliseconds(refreshExpiresInStr);
    const expiresAt = new Date(Date.now() + expiresInMs);

    // Create session in database
    const session = await this.sessionRepository.createSession({
      userId: user._id,
      refreshTokenHash,
      expiresAt,
      ipAddress,
      userAgent,
    });

    // Generate access token
    const accessTokenExpiresInStr = this.configService.getOrThrow<string>(
      'jwt.accessTokenExpiresIn',
    );

    const expiresInSecs = TimeUtil.parseDurationToSeconds(
      accessTokenExpiresInStr,
    );

    const accessToken = await this.jwtService.signAsync(
      {
        sub: user._id.toString(),
        sid: session._id.toString(),
        type: 'access',
      },
      {
        expiresIn: expiresInSecs,
      },
    );

    // Update lastLoginAt (non-critical)
    try {
      await this.userRepository.updateLastLoginAt(user._id);
    } catch (error) {
      this.logger.warn(
        `Failed to update lastLoginAt for user ${user._id.toString()}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // Audit success (reliable, doesn't fail login)
    await this.auditLogsService.recordLoginSuccess(
      user._id,
      user.email,
      ipAddress,
      userAgent,
    );

    return {
      accessToken,
      refreshToken,
      expiresIn: expiresInSecs,
      user: {
        id: user._id.toString(),
        email: user.email,
      },
      access,
    };
  }

  async refresh(
    refreshToken: string | undefined,
    clientMetadata: ClientMetadata,
  ): Promise<RefreshResult> {
    if (!refreshToken) {
      this.logger.warn('Refresh rejected: refresh token missing');
      await this.auditLogsService.recordRefreshFailure(
        AuditLogFailureReason.INVALID_REFRESH_TOKEN,
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
      );
      throw new AppError(
        ErrorCode.INVALID_REFRESH_TOKEN,
        'Invalid or expired refresh token',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const refreshTokenHash = TokenUtil.hashToken(refreshToken);
    const session =
      await this.sessionRepository.findValidSessionByRefreshTokenHash(
        refreshTokenHash,
      );

    if (!session) {
      this.logger.warn('Refresh rejected: valid session not found');
      await this.auditLogsService.recordRefreshFailure(
        AuditLogFailureReason.INVALID_REFRESH_TOKEN,
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
      );
      throw new AppError(
        ErrorCode.INVALID_REFRESH_TOKEN,
        'Invalid or expired refresh token',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const userId = session.userId;
    const user = await this.userRepository.findById(userId);

    if (!user || user.status !== UserStatus.ACTIVE) {
      this.logger.warn(`Refresh rejected: account inactive or not found`);
      // Inactive/deleted user using valid token -> delete session and reject
      await this.sessionRepository.revokeSessionById(session._id);
      await this.auditLogsService.recordRefreshFailure(
        AuditLogFailureReason.ACCOUNT_INACTIVE,
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
        userId,
      );
      throw new AppError(
        ErrorCode.INVALID_REFRESH_TOKEN,
        'Invalid or expired refresh token',
        HttpStatus.UNAUTHORIZED,
      );
    }

    // Start transaction for atomic session rotation
    const dbSession = await this.connection.startSession();
    dbSession.startTransaction();

    try {
      const now = new Date();

      // Atomic revoke
      const isRevoked = await this.sessionRepository.revokeSessionAtomically(
        session._id,
        now,
        dbSession,
      );

      if (!isRevoked) {
        this.logger.warn('Refresh rejected: token rotation conflict');
        await dbSession.abortTransaction();

        // Token was already consumed or concurrent attempt
        await this.auditLogsService.recordRefreshFailure(
          AuditLogFailureReason.REFRESH_TOKEN_REUSE,
          clientMetadata.ipAddress,
          clientMetadata.userAgent,
          userId,
        );
        throw new AppError(
          ErrorCode.INVALID_REFRESH_TOKEN,
          'Invalid or expired refresh token',
          HttpStatus.UNAUTHORIZED,
        );
      }

      // Generate new tokens
      const newRefreshToken = TokenUtil.generateRefreshToken();
      const newRefreshTokenHash = TokenUtil.hashToken(newRefreshToken);

      const refreshExpiresInStr = this.configService.getOrThrow<string>(
        'jwt.refreshTokenExpiresIn',
      );
      const expiresInMs =
        TimeUtil.parseDurationToMilliseconds(refreshExpiresInStr);
      const expiresAt = new Date(now.getTime() + expiresInMs);

      const newSession = await this.sessionRepository.createSession(
        {
          userId,
          refreshTokenHash: newRefreshTokenHash,
          expiresAt,
          ipAddress: clientMetadata.ipAddress,
          userAgent: clientMetadata.userAgent,
        },
        dbSession,
      );

      // Generate JWT Access Token
      const accessTokenExpiresInStr = this.configService.getOrThrow<string>(
        'jwt.accessTokenExpiresIn',
      );
      const expiresInSecs = TimeUtil.parseDurationToSeconds(
        accessTokenExpiresInStr,
      );
      const accessToken = await this.jwtService.signAsync(
        {
          sub: userId.toString(),
          sid: newSession._id.toString(),
          type: 'access',
        },
        { expiresIn: expiresInSecs },
      );

      // Commit transaction
      await dbSession.commitTransaction();

      // Audit success
      await this.auditLogsService.recordRefreshSuccess(
        userId,
        user.email,
        clientMetadata.ipAddress,
        clientMetadata.userAgent,
      );

      return {
        accessToken,
        refreshToken: newRefreshToken,
        expiresIn: expiresInSecs,
        user: {
          id: userId.toString(),
          email: user.email,
        },
      };
    } catch (error) {
      if (dbSession.inTransaction()) {
        await dbSession.abortTransaction();
      }
      throw error;
    } finally {
      await dbSession.endSession();
    }
  }

  async logout(logoutData: LogoutData): Promise<void> {
    const { userId, sessionId, ipAddress, userAgent } = logoutData;

    const revoked = await this.sessionRepository.revokeSession(
      sessionId,
      userId,
      new Date(),
    );

    if (!revoked) {
      // Idempotent logout: already revoked/missing is still success.
      return;
    }

    const user = await this.userRepository.findById(userId);

    if (!user) {
      return;
    }

    try {
      await this.auditLogsService.recordLogoutSuccess(
        userId,
        user.email,
        ipAddress,
        userAgent,
      );
    } catch (error) {
      this.logger.warn(
        `Failed to record logout audit for user ${userId.toString()}: ${String(error)}`,
      );
    }
  }

  async me(userId: Types.ObjectId): Promise<MeResponseDto> {
    const user = await this.userRepository.findById(userId);

    if (!user || user.status !== UserStatus.ACTIVE) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'User not found or inactive',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const access = await this.authorizationService.resolveUserModuleAccess(
      user.roleIds ?? [],
    );

    return {
      id: (user as UserDocument)._id.toString(),
      email: user.email,
      status: user.status,
      roleIds: (user.roleIds ?? []).map((id) => id.toString()),
      access,
    };
  }

  /**
   * Phase 3.2: Accepts an employee invitation and provisions their User account.
   * Atomically within a MongoDB transaction:
   * 1. Creates User account with default EMPLOYEE role and Argon2-hashed password.
   * 2. Marks InvitationToken as ACCEPTED (fails if concurrently modified).
   * 3. Updates Employee with userId, onboardingStatus: IN_PROGRESS, and checklist.accountActivated: true.
   * 4. Commits transaction and then establishes authenticated session and JWT tokens.
   */
  async acceptInvite(
    dto: AcceptInviteDto,
    clientMetadata: ClientMetadata,
  ): Promise<LoginResult> {
    const rawToken = dto.token.trim();
    if (!rawToken) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invitation token is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    // 1. Hash the token with SHA-256 (plaintext is never stored or logged)
    const tokenHash = TokenUtil.hashToken(rawToken);

    // 2. Find matching InvitationToken record
    const invitation =
      await this.invitationTokenRepository.findByTokenHash(tokenHash);

    if (!invitation) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid or expired invitation token',
        HttpStatus.BAD_REQUEST,
      );
    }

    // 3. Validate invitation token status
    if (invitation.status === InvitationTokenStatus.ACCEPTED) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invitation token has already been accepted',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (invitation.status === InvitationTokenStatus.REVOKED) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invitation token has been revoked',
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    if (
      invitation.status === InvitationTokenStatus.EXPIRED ||
      invitation.expiresAt.getTime() <= now.getTime()
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invitation token has expired',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (invitation.status !== InvitationTokenStatus.PENDING) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invitation token is not in a valid pending state',
        HttpStatus.BAD_REQUEST,
      );
    }

    // 4. Fetch Employee and validate
    const employee = await this.employeeRepository.findById(
      invitation.employeeId,
    );

    if (!employee || employee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee record not found or has been deleted',
        HttpStatus.NOT_FOUND,
      );
    }

    // Reject if employee is already linked to a user account
    if (employee.userId) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        'Employee is already linked to a user account',
        HttpStatus.CONFLICT,
      );
    }

    // Reject if employee is offboarded (RESIGNED or TERMINATED)
    if (
      employee.employmentStatus === EmploymentStatus.RESIGNED ||
      employee.employmentStatus === EmploymentStatus.TERMINATED
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Cannot accept invitation: employee is offboarded',
        HttpStatus.FORBIDDEN,
      );
    }

    // Reject if invitation email snapshot does not match employee current workEmail
    const normalizedWorkEmail = employee.workEmail.toLowerCase().trim();
    const normalizedInvitationEmail = invitation.email.toLowerCase().trim();
    if (normalizedWorkEmail !== normalizedInvitationEmail) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invitation email snapshot does not match current employee work email',
        HttpStatus.BAD_REQUEST,
      );
    }

    // 5. Pre-validate existing User account (if any)
    const existingUser =
      await this.userRepository.findByEmail(normalizedWorkEmail);
    if (existingUser) {
      if (existingUser.status !== UserStatus.ACTIVE || existingUser.deletedAt) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Existing user account is inactive or deleted',
          HttpStatus.FORBIDDEN,
        );
      }
      const linkedEmployee = await this.employeeRepository.findByUserId(
        existingUser._id,
      );
      if (linkedEmployee) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'User account is already linked to an employee record',
          HttpStatus.CONFLICT,
        );
      }

      // Verify ownership of the existing account using existing password verification conventions
      const isPasswordValid = await PasswordUtil.verify(
        existingUser.passwordHash,
        dto.password,
      );
      if (!isPasswordValid) {
        throw new AppError(
          ErrorCode.INVALID_CREDENTIALS,
          'Invalid password for existing user account',
          HttpStatus.UNAUTHORIZED,
        );
      }
    } else {
      // For a new User account: enforce strong password policy
      const passwordViolations = validatePasswordPolicy(dto.password);
      if (passwordViolations.length > 0) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          passwordViolations.join('; '),
          HttpStatus.BAD_REQUEST,
          passwordViolations,
        );
      }
    }

    // 6. Resolve configured default Employee role
    const employeeRole = await this.roleRepository.findDefaultEmployeeRole();

    if (!employeeRole) {
      this.logger.error(
        'Default Employee role is not configured in the database',
      );
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Default Employee role is not configured. An administrator must configure an active default Employee role in Role Management before invitations can be accepted.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    // 7. Transactional persistence
    let targetUser!: {
      _id: Types.ObjectId;
      email: string;
      roleIds?: Types.ObjectId[];
    };
    const session = await this.connection.startSession();

    try {
      try {
        await session.withTransaction(async (s: ClientSession) => {
          if (existingUser) {
            // Existing User: Preserve password, preserve existing CRM roles, and append EMPLOYEE role via $addToSet
            const updatedUser = await this.userRepository.addRole(
              existingUser._id,
              employeeRole._id,
              s,
            );

            if (!updatedUser) {
              throw new AppError(
                ErrorCode.RESOURCE_NOT_FOUND,
                'Failed to update user roles',
                HttpStatus.INTERNAL_SERVER_ERROR,
              );
            }

            targetUser = {
              _id: updatedUser._id,
              email: updatedUser.email,
              roleIds: updatedUser.roleIds,
            };
          } else {
            // New User: Hash password using Argon2 and create User account with default EMPLOYEE role
            const passwordHash = await PasswordUtil.hash(dto.password);
            const createdUser = await this.userRepository.create(
              {
                email: normalizedWorkEmail,
                passwordHash,
                roleIds: [employeeRole._id],
                status: UserStatus.ACTIVE,
                createdBy: null,
                updatedBy: null,
              },
              s,
            );

            targetUser = {
              _id: createdUser._id,
              email: createdUser.email,
              roleIds: createdUser.roleIds,
            };
          }

          // Mark invitation as ACCEPTED atomically
          const updatedToken =
            await this.invitationTokenRepository.markAccepted(
              invitation._id,
              s,
            );
          if (!updatedToken) {
            throw new AppError(
              ErrorCode.CONCURRENT_MODIFICATION,
              'Invitation token was concurrently modified or already accepted',
              HttpStatus.CONFLICT,
            );
          }

          // Update Employee atomically: link userId, onboardingStatus -> IN_PROGRESS, checklist.accountActivated -> true
          const updatedEmployee =
            await this.employeeRepository.linkUserAndActivateAccount(
              employee._id,
              targetUser._id,
              s,
            );

          if (!updatedEmployee) {
            throw new AppError(
              ErrorCode.CONCURRENT_MODIFICATION,
              'Employee was concurrently modified or is no longer eligible',
              HttpStatus.CONFLICT,
            );
          }

          // Record audit log for user creation or role update
          await this.auditLogsService.createAuditLog(
            {
              actorId: targetUser._id,
              action: existingUser
                ? AuditAction.USER_UPDATED
                : AuditAction.USER_CREATED,
              targetId: targetUser._id,
              targetModel: AuditTargetModel.USER,
              details: {
                email: normalizedWorkEmail,
                employeeId: employee._id.toString(),
                reason: existingUser
                  ? 'INVITATION_ACCEPTED_EXISTING_USER'
                  : 'INVITATION_ACCEPTED',
              },
              ipAddress: clientMetadata.ipAddress,
              userAgent: clientMetadata.userAgent,
            },
            s,
          );
        });
      } catch (txError) {
        if ((txError as { code?: number }).code === 11000) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Account or invitation conflict. This invitation may have already been accepted.',
            HttpStatus.CONFLICT,
          );
        }
        throw txError;
      }
    } finally {
      await session.endSession();
    }

    // 9. AFTER transaction commits successfully: Create session and issue tokens
    return this.createSessionAndIssueTokens(targetUser, clientMetadata);
  }

  /**
   * Phase 3.2: Accepts an employee invitation and provisions their User account.
   * Atomically within a MongoDB transaction:
   * 1. Creates User account with default EMPLOYEE role and Argon2-hashed password.
   * 2. Marks InvitationToken as ACCEPTED (fails if concurrently modified).
   * 3. Updates Employee with userId, onboardingStatus: IN_PROGRESS, and checklist.accountActivated: true.
   * 4. Commits transaction and then establishes authenticated session and JWT tokens.
   */
  async acceptInvite(
    dto: AcceptInviteDto,
    clientMetadata: ClientMetadata,
  ): Promise<LoginResult> {
    const rawToken = dto.token.trim();
    if (!rawToken) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invitation token is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    // 1. Hash the token with SHA-256 (plaintext is never stored or logged)
    const tokenHash = TokenUtil.hashToken(rawToken);

    // 2. Find matching InvitationToken record
    const invitation =
      await this.invitationTokenRepository.findByTokenHash(tokenHash);

    if (!invitation) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid or expired invitation token',
        HttpStatus.BAD_REQUEST,
      );
    }

    // 3. Validate invitation token status
    if (invitation.status === InvitationTokenStatus.ACCEPTED) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invitation token has already been accepted',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (invitation.status === InvitationTokenStatus.REVOKED) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invitation token has been revoked',
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    if (
      invitation.status === InvitationTokenStatus.EXPIRED ||
      invitation.expiresAt.getTime() <= now.getTime()
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invitation token has expired',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (invitation.status !== InvitationTokenStatus.PENDING) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invitation token is not in a valid pending state',
        HttpStatus.BAD_REQUEST,
      );
    }

    // 4. Fetch Employee and validate
    const employee = await this.employeeRepository.findById(
      invitation.employeeId,
    );

    if (!employee || employee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee record not found or has been deleted',
        HttpStatus.NOT_FOUND,
      );
    }

    // Reject if employee is already linked to a user account
    if (employee.userId) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        'Employee is already linked to a user account',
        HttpStatus.CONFLICT,
      );
    }

    // Reject if employee is offboarded (RESIGNED or TERMINATED)
    if (
      employee.employmentStatus === EmploymentStatus.RESIGNED ||
      employee.employmentStatus === EmploymentStatus.TERMINATED
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Cannot accept invitation: employee is offboarded',
        HttpStatus.FORBIDDEN,
      );
    }

    // Reject if invitation email snapshot does not match employee current workEmail
    const normalizedWorkEmail = employee.workEmail.toLowerCase().trim();
    const normalizedInvitationEmail = invitation.email.toLowerCase().trim();
    if (normalizedWorkEmail !== normalizedInvitationEmail) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invitation email snapshot does not match current employee work email',
        HttpStatus.BAD_REQUEST,
      );
    }

    // 5. Pre-validate existing User account (if any)
    const existingUser =
      await this.userRepository.findByEmail(normalizedWorkEmail);
    if (existingUser) {
      if (existingUser.status !== UserStatus.ACTIVE || existingUser.deletedAt) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Existing user account is inactive or deleted',
          HttpStatus.FORBIDDEN,
        );
      }
      const linkedEmployee = await this.employeeRepository.findByUserId(
        existingUser._id,
      );
      if (linkedEmployee) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'User account is already linked to an employee record',
          HttpStatus.CONFLICT,
        );
      }

      // Verify ownership of the existing account using existing password verification conventions
      const isPasswordValid = await PasswordUtil.verify(
        existingUser.passwordHash,
        dto.password,
      );
      if (!isPasswordValid) {
        throw new AppError(
          ErrorCode.INVALID_CREDENTIALS,
          'Invalid password for existing user account',
          HttpStatus.UNAUTHORIZED,
        );
      }
    } else {
      // For a new User account: enforce strong password policy
      const passwordViolations = validatePasswordPolicy(dto.password);
      if (passwordViolations.length > 0) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          passwordViolations.join('; '),
          HttpStatus.BAD_REQUEST,
          passwordViolations,
        );
      }
    }

    // 6. Resolve configured default Employee role
    const employeeRole = await this.roleRepository.findDefaultEmployeeRole();

    if (!employeeRole) {
      this.logger.error(
        'Default Employee role is not configured in the database',
      );
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Default Employee role is not configured. An administrator must configure an active default Employee role in Role Management before invitations can be accepted.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    // 7. Transactional persistence
    let targetUser!: {
      _id: Types.ObjectId;
      email: string;
      roleIds?: Types.ObjectId[];
    };
    const session = await this.connection.startSession();

    try {
      try {
        await session.withTransaction(async (s: ClientSession) => {
          if (existingUser) {
            // Existing User: Preserve password, preserve existing CRM roles, and append EMPLOYEE role via $addToSet
            const updatedUser = await this.userRepository.addRole(
              existingUser._id,
              employeeRole._id,
              s,
            );

            if (!updatedUser) {
              throw new AppError(
                ErrorCode.RESOURCE_NOT_FOUND,
                'Failed to update user roles',
                HttpStatus.INTERNAL_SERVER_ERROR,
              );
            }

            targetUser = {
              _id: updatedUser._id,
              email: updatedUser.email,
              roleIds: updatedUser.roleIds,
            };
          } else {
            // New User: Hash password using Argon2 and create User account with default EMPLOYEE role
            const passwordHash = await PasswordUtil.hash(dto.password);
            const createdUser = await this.userRepository.create(
              {
                email: normalizedWorkEmail,
                passwordHash,
                roleIds: [employeeRole._id],
                status: UserStatus.ACTIVE,
                createdBy: null,
                updatedBy: null,
              },
              s,
            );

            targetUser = {
              _id: createdUser._id,
              email: createdUser.email,
              roleIds: createdUser.roleIds,
            };
          }

          // Mark invitation as ACCEPTED atomically
          const updatedToken =
            await this.invitationTokenRepository.markAccepted(
              invitation._id,
              s,
            );
          if (!updatedToken) {
            throw new AppError(
              ErrorCode.CONCURRENT_MODIFICATION,
              'Invitation token was concurrently modified or already accepted',
              HttpStatus.CONFLICT,
            );
          }

          // Update Employee atomically: link userId, onboardingStatus -> IN_PROGRESS, checklist.accountActivated -> true
          const updatedEmployee =
            await this.employeeRepository.linkUserAndActivateAccount(
              employee._id,
              targetUser._id,
              s,
            );

          if (!updatedEmployee) {
            throw new AppError(
              ErrorCode.CONCURRENT_MODIFICATION,
              'Employee was concurrently modified or is no longer eligible',
              HttpStatus.CONFLICT,
            );
          }

          // Record audit log for user creation or role update
          await this.auditLogsService.createAuditLog(
            {
              actorId: targetUser._id,
              action: existingUser
                ? AuditAction.USER_UPDATED
                : AuditAction.USER_CREATED,
              targetId: targetUser._id,
              targetModel: AuditTargetModel.USER,
              details: {
                email: normalizedWorkEmail,
                employeeId: employee._id.toString(),
                reason: existingUser
                  ? 'INVITATION_ACCEPTED_EXISTING_USER'
                  : 'INVITATION_ACCEPTED',
              },
              ipAddress: clientMetadata.ipAddress,
              userAgent: clientMetadata.userAgent,
            },
            s,
          );
        });
      } catch (txError) {
        if ((txError as { code?: number }).code === 11000) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Account or invitation conflict. This invitation may have already been accepted.',
            HttpStatus.CONFLICT,
          );
        }
        throw txError;
      }
    } finally {
      await session.endSession();
    }

    // 9. AFTER transaction commits successfully: Create session and issue tokens
    return this.createSessionAndIssueTokens(targetUser, clientMetadata);
  }
}
