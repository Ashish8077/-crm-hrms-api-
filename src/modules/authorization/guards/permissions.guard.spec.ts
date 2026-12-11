/* eslint-disable @typescript-eslint/unbound-method */
import { ExecutionContext, HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { PermissionsGuard } from './permissions.guard';
import { AuthorizationService } from '../authorization.service';
import { ErrorCode } from '../../../common/errors/error-codes';
import {
  RequireAnyPermission,
  RequirePermissions,
} from '../../../common/decorators/require-permissions.decorator';

describe('PermissionsGuard', () => {
  let guard: PermissionsGuard;
  let reflector: jest.Mocked<Reflector>;
  let authorizationService: jest.Mocked<AuthorizationService>;
  let context: jest.Mocked<ExecutionContext>;

  beforeEach(() => {
    reflector = {
      getAllAndOverride: jest.fn(),
    } as unknown as jest.Mocked<Reflector>;

    authorizationService = {
      hasPermissions: jest.fn(),
      hasPermission: jest.fn(),
      hasAnyPermission: jest.fn(),
    } as unknown as jest.Mocked<AuthorizationService>;

    guard = new PermissionsGuard(reflector, authorizationService);

    context = {
      getHandler: jest.fn(),
      getClass: jest.fn(),
      switchToHttp: jest.fn().mockReturnValue({
        getRequest: jest.fn(),
      }),
    } as unknown as jest.Mocked<ExecutionContext>;
  });

  it('should allow access if no permissions are required', async () => {
    reflector.getAllAndOverride.mockReturnValue(undefined);

    const result = await guard.canActivate(context);

    expect(result).toBe(true);
    expect(authorizationService.hasPermissions).not.toHaveBeenCalled();
  });

  it('should throw UNAUTHORIZED if user is not authenticated', async () => {
    reflector.getAllAndOverride.mockReturnValue(['roles.view']);
    (context.switchToHttp().getRequest as jest.Mock).mockReturnValue({
      user: undefined,
    });

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: ErrorCode.UNAUTHORIZED,
      statusCode: HttpStatus.UNAUTHORIZED,
    });
  });

  it('should throw FORBIDDEN if user lacks required permission', async () => {
    const roleId = new Types.ObjectId();
    reflector.getAllAndOverride.mockReturnValue(['roles.view']);
    (context.switchToHttp().getRequest as jest.Mock).mockReturnValue({
      user: {
        userId: new Types.ObjectId(),
        sessionId: new Types.ObjectId(),
        roleIds: [roleId],
      },
    });
    authorizationService.hasPermissions.mockResolvedValue(false);

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
      statusCode: HttpStatus.FORBIDDEN,
      message: 'Insufficient permission. Required: roles.view',
    });
    expect(authorizationService.hasPermissions).toHaveBeenCalledWith(
      [roleId],
      ['roles.view'],
    );
  });

  it('should allow access if user has required permission', async () => {
    const roleId = new Types.ObjectId();
    reflector.getAllAndOverride.mockReturnValue(['roles.view']);
    (context.switchToHttp().getRequest as jest.Mock).mockReturnValue({
      user: {
        userId: new Types.ObjectId(),
        sessionId: new Types.ObjectId(),
        roleIds: [roleId],
      },
    });
    authorizationService.hasPermissions.mockResolvedValue(true);

    const result = await guard.canActivate(context);

    expect(result).toBe(true);
    expect(authorizationService.hasPermissions).toHaveBeenCalledWith(
      [roleId],
      ['roles.view'],
    );
  });

  it('should enforce AND semantics for multiple permissions in batch (fail if missing)', async () => {
    const roleId = new Types.ObjectId();
    reflector.getAllAndOverride.mockReturnValue(['roles.view', 'roles.edit']);
    (context.switchToHttp().getRequest as jest.Mock).mockReturnValue({
      user: {
        userId: new Types.ObjectId(),
        sessionId: new Types.ObjectId(),
        roleIds: [roleId],
      },
    });

    authorizationService.hasPermissions.mockResolvedValue(false);

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
      statusCode: HttpStatus.FORBIDDEN,
      message: 'Insufficient permission. Required: roles.view, roles.edit',
    });
    expect(authorizationService.hasPermissions).toHaveBeenCalledWith(
      [roleId],
      ['roles.view', 'roles.edit'],
    );
  });

  it('should enforce AND semantics for multiple permissions in batch (success if all match in 1 batch call)', async () => {
    const roleId = new Types.ObjectId();
    reflector.getAllAndOverride.mockReturnValue(['roles.view', 'roles.edit']);
    (context.switchToHttp().getRequest as jest.Mock).mockReturnValue({
      user: {
        userId: new Types.ObjectId(),
        sessionId: new Types.ObjectId(),
        roleIds: [roleId],
      },
    });

    authorizationService.hasPermissions.mockResolvedValue(true);

    const result = await guard.canActivate(context);

    expect(result).toBe(true);
    expect(authorizationService.hasPermissions).toHaveBeenCalledTimes(1);
    expect(authorizationService.hasPermissions).toHaveBeenCalledWith(
      [roleId],
      ['roles.view', 'roles.edit'],
    );
  });

  it('should allow RequireAnyPermission when user holds at least one candidate permission', async () => {
    const roleId = new Types.ObjectId();
    const decoratedHandler = () => undefined;
    Reflect.defineMetadata(
      'require_any_permission',
      ['reports.view', 'sales.reports.view'],
      decoratedHandler,
    );
    reflector.getAllAndOverride.mockReturnValueOnce(undefined);
    context.getHandler.mockReturnValue(decoratedHandler);
    (context.switchToHttp().getRequest as jest.Mock).mockReturnValue({
      user: {
        userId: new Types.ObjectId(),
        sessionId: new Types.ObjectId(),
        roleIds: [roleId],
      },
    });
    authorizationService.hasAnyPermission.mockResolvedValue(true);

    const result = await guard.canActivate(context);
    expect(result).toBe(true);
    expect(authorizationService.hasAnyPermission).toHaveBeenCalledWith(
      [roleId],
      ['reports.view', 'sales.reports.view'],
    );
  });

  it('should throw FORBIDDEN for RequireAnyPermission if user holds none of the candidate permissions', async () => {
    const roleId = new Types.ObjectId();
    const decoratedHandler = () => undefined;
    Reflect.defineMetadata(
      'require_any_permission',
      ['reports.view', 'sales.reports.view'],
      decoratedHandler,
    );
    reflector.getAllAndOverride.mockReturnValueOnce(undefined);
    context.getHandler.mockReturnValue(decoratedHandler);
    (context.switchToHttp().getRequest as jest.Mock).mockReturnValue({
      user: {
        userId: new Types.ObjectId(),
        sessionId: new Types.ObjectId(),
        roleIds: [roleId],
      },
    });
    authorizationService.hasAnyPermission.mockResolvedValue(false);

    await expect(guard.canActivate(context)).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
      statusCode: HttpStatus.FORBIDDEN,
    });
  });

  it('should propagate authorization service errors', async () => {
    const roleId = new Types.ObjectId();
    reflector.getAllAndOverride.mockReturnValue(['roles.view']);
    (context.switchToHttp().getRequest as jest.Mock).mockReturnValue({
      user: {
        userId: new Types.ObjectId(),
        sessionId: new Types.ObjectId(),
        roleIds: [roleId],
      },
    });

    const dbError = new Error('Database connection failed');
    authorizationService.hasPermissions.mockRejectedValue(dbError);

    await expect(guard.canActivate(context)).rejects.toThrow(
      'Database connection failed',
    );
  });

  describe('Employee Onboarding Review Permission Enforcement', () => {
    it('allows approval/rejection when user possesses onboarding.approve permission', async () => {
      const roleId = new Types.ObjectId();
      reflector.getAllAndOverride.mockReturnValue(['onboarding.approve']);
      (context.switchToHttp().getRequest as jest.Mock).mockReturnValue({
        user: {
          userId: new Types.ObjectId(),
          sessionId: new Types.ObjectId(),
          roleIds: [roleId],
        },
      });

      authorizationService.hasPermissions.mockResolvedValue(true);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(authorizationService.hasPermissions).toHaveBeenCalledWith(
        [roleId],
        ['onboarding.approve'],
      );
    });

    it('rejects with 403 Forbidden when user possesses employees.edit but lacks onboarding.approve', async () => {
      const roleId = new Types.ObjectId();
      reflector.getAllAndOverride.mockReturnValue(['onboarding.approve']);
      (context.switchToHttp().getRequest as jest.Mock).mockReturnValue({
        user: {
          userId: new Types.ObjectId(),
          sessionId: new Types.ObjectId(),
          roleIds: [roleId],
        },
      });

      // User has employees.edit, but NOT onboarding.approve -> hasPermissions returns false
      authorizationService.hasPermissions.mockResolvedValue(false);

      await expect(guard.canActivate(context)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
        message: 'Insufficient permission. Required: onboarding.approve',
      });
    });
  });

  describe('@RequireAnyPermission 1st / 2nd / missing permission matrix with real Reflector', () => {
    class SampleController {
      @RequireAnyPermission('attendance.view', 'attendance.create')
      essAttendance() {
        return true;
      }

      @RequirePermissions('attendance.edit')
      manualAttendance() {
        return true;
      }
    }

    const createRealCtx = (
      handler: (...args: unknown[]) => unknown,
      roleIds: Types.ObjectId[],
    ): ExecutionContext =>
      ({
        getHandler: () => handler,
        getClass: () => SampleController,
        switchToHttp: () => ({
          getRequest: () => ({
            user: {
              userId: new Types.ObjectId(),
              sessionId: new Types.ObjectId(),
              roleIds,
            },
          }),
        }),
      }) as unknown as ExecutionContext;

    it('allows @RequireAnyPermission with first or second matching permission and rejects when neither matches', async () => {
      const realGuard = new PermissionsGuard(
        new Reflector(),
        authorizationService,
      );
      const role1 = new Types.ObjectId();
      const role2 = new Types.ObjectId();
      const roleNone = new Types.ObjectId();

      authorizationService.hasAnyPermission.mockImplementation(
        (roles, perms) => {
          if (roles.includes(role1)) {
            return Promise.resolve(perms.includes('attendance.view'));
          }
          if (roles.includes(role2)) {
            return Promise.resolve(perms.includes('attendance.create'));
          }
          return Promise.resolve(false);
        },
      );

      await expect(
        realGuard.canActivate(
          createRealCtx(SampleController.prototype.essAttendance, [role1]),
        ),
      ).resolves.toBe(true);

      await expect(
        realGuard.canActivate(
          createRealCtx(SampleController.prototype.essAttendance, [role2]),
        ),
      ).resolves.toBe(true);

      await expect(
        realGuard.canActivate(
          createRealCtx(SampleController.prototype.essAttendance, [roleNone]),
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      authorizationService.hasPermissions.mockImplementation((roles) =>
        Promise.resolve(roles.includes(role1)),
      );
      await expect(
        realGuard.canActivate(
          createRealCtx(SampleController.prototype.manualAttendance, [role1]),
        ),
      ).resolves.toBe(true);
      await expect(
        realGuard.canActivate(
          createRealCtx(SampleController.prototype.manualAttendance, [role2]),
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });
  });
});
