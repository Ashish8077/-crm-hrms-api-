/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import { HttpStatus, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Types } from 'mongoose';

import { LeavesController } from './leaves.controller';
import { CompOffController } from './comp-off.controller';
import { LeavesService } from './services/leaves.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { SessionRepository } from '../auth/repositories/session.repository';
import type { SessionDocument } from '../auth/schemas/session.schema';
import {
  UserRepository,
  type UserLean,
} from '../users/repositories/user.repository';
import { UserStatus } from '../users/constants/user-status.constant';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../authorization/guards/permissions.guard';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import {
  REQUIRE_ANY_PERMISSION_KEY,
  REQUIRE_PERMISSIONS_KEY,
} from '../../common/decorators/require-permissions.decorator';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';

describe('Leaves Module Granular RBAC Integration Test Suite (29 Leaves APIs + Comp-Off)', () => {
  let controller: LeavesController;
  let leavesService: LeavesService;
  let jwtAuthGuard: JwtAuthGuard;
  let permissionsGuard: PermissionsGuard;
  let jwtService: JwtService;
  let reflector: Reflector;
  let getAllAndOverrideSpy: jest.SpyInstance;

  const JWT_SECRET = 'enterprise-hrms-rbac-integration-secret-hs256';

  // Identities
  const employeeUserId = new Types.ObjectId();
  const employeeSessionId = new Types.ObjectId();
  const employeeRoleId = new Types.ObjectId();

  const managerUserId = new Types.ObjectId();
  const managerSessionId = new Types.ObjectId();
  const managerRoleId = new Types.ObjectId();

  const hrAdminUserId = new Types.ObjectId();
  const hrAdminSessionId = new Types.ObjectId();
  const hrAdminRoleId = new Types.ObjectId();

  let employeeToken: string;
  let managerToken: string;
  let hrAdminToken: string;

  let mockAuthorizationService: jest.Mocked<AuthorizationService>;
  let mockSessionRepo: jest.Mocked<SessionRepository>;
  let mockUserRepo: jest.Mocked<UserRepository>;

  // Granted permissions sets
  const employeePermissions = new Set<string>([
    PermissionKeys.LEAVE_TYPES_VIEW,
    PermissionKeys.HOLIDAYS_VIEW,
    PermissionKeys.LEAVE_BALANCES_VIEW_OWN,
    PermissionKeys.LEAVE_BALANCES_VIEW_OWN_TRANSACTIONS,
    PermissionKeys.LEAVE_REQUESTS_APPLY,
    PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
    PermissionKeys.LEAVE_REQUESTS_CANCEL_OWN,
    PermissionKeys.LEAVE_CALENDAR_VIEW_OWN,
    PermissionKeys.COMP_OFF_CLAIM,
    PermissionKeys.COMP_OFF_VIEW_OWN,
  ]);

  const managerPermissions = new Set<string>([
    ...Array.from(employeePermissions),
    PermissionKeys.LEAVE_BALANCES_VIEW_TEAM,
    PermissionKeys.LEAVE_BALANCES_VIEW_TEAM_TRANSACTIONS,
    PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
    PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
    PermissionKeys.LEAVE_REQUESTS_VIEW,
    PermissionKeys.LEAVE_REQUESTS_APPROVE,
    PermissionKeys.LEAVE_REQUESTS_REJECT,
    PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
    PermissionKeys.COMP_OFF_VIEW_TEAM,
    PermissionKeys.COMP_OFF_VIEW,
    PermissionKeys.COMP_OFF_REVIEW,
  ]);

  const hrAdminPermissions = new Set<string>([
    ...Array.from(managerPermissions),
    PermissionKeys.LEAVE_TYPES_VIEW,
    PermissionKeys.LEAVE_TYPES_CREATE,
    PermissionKeys.LEAVE_TYPES_EDIT,
    PermissionKeys.LEAVE_TYPES_DELETE,
    PermissionKeys.HOLIDAYS_CREATE,
    PermissionKeys.HOLIDAYS_EDIT,
    PermissionKeys.HOLIDAYS_DELETE,
    PermissionKeys.LEAVE_BALANCES_ALLOCATE,
    PermissionKeys.LEAVE_BALANCES_ADJUST,
    PermissionKeys.LEAVE_BALANCES_CARRY_FORWARD,
    PermissionKeys.LEAVE_CALENDAR_VIEW_ORGANIZATION,
    PermissionKeys.COMP_OFF_CONFIG_VIEW,
    PermissionKeys.COMP_OFF_CONFIG_EDIT,
  ]);

  const createMockContext = (token: string): ExecutionContext => {
    let resolvedUser: any = null;
    if (token === employeeToken) {
      resolvedUser = {
        userId: employeeUserId,
        roleIds: [employeeRoleId],
        sessionId: employeeSessionId,
      };
    } else if (token === managerToken) {
      resolvedUser = {
        userId: managerUserId,
        roleIds: [managerRoleId],
        sessionId: managerSessionId,
      };
    } else if (token === hrAdminToken) {
      resolvedUser = {
        userId: hrAdminUserId,
        roleIds: [hrAdminRoleId],
        sessionId: hrAdminSessionId,
      };
    }

    const mockReq: AuthenticatedRequest = {
      headers: {
        authorization: token ? `Bearer ${token}` : undefined,
      },
      cookies: {
        access_token: token,
      },
      user: resolvedUser,
      ip: '127.0.0.1',
    } as unknown as AuthenticatedRequest;

    return {
      switchToHttp: () => ({
        getRequest: () => mockReq,
        getResponse: () => ({}),
      }),
      getHandler: () => ({}),
      getClass: () => LeavesController,
    } as unknown as ExecutionContext;
  };

  beforeAll(() => {
    jwtService = new JwtService({ secret: JWT_SECRET });

    employeeToken = jwtService.sign({
      sub: employeeUserId.toString(),
      sid: employeeSessionId.toString(),
      type: 'access',
    });

    managerToken = jwtService.sign({
      sub: managerUserId.toString(),
      sid: managerSessionId.toString(),
      type: 'access',
    });

    hrAdminToken = jwtService.sign({
      sub: hrAdminUserId.toString(),
      sid: hrAdminSessionId.toString(),
      type: 'access',
    });
  });

  beforeEach(() => {
    reflector = new Reflector();
    getAllAndOverrideSpy = jest.spyOn(reflector, 'getAllAndOverride');

    mockSessionRepo = {
      findActiveSessionByIdAndUserId: jest.fn().mockResolvedValue({
        _id: new Types.ObjectId(),
        revokedAt: null,
      }),
    } as any;

    mockUserRepo = {
      findById: jest.fn().mockImplementation((id: Types.ObjectId) => {
        if (id.toString() === employeeUserId.toString()) {
          return Promise.resolve({
            _id: employeeUserId,
            status: UserStatus.ACTIVE,
            roleIds: [employeeRoleId],
          });
        }
        if (id.toString() === managerUserId.toString()) {
          return Promise.resolve({
            _id: managerUserId,
            status: UserStatus.ACTIVE,
            roleIds: [managerRoleId],
          });
        }
        if (id.toString() === hrAdminUserId.toString()) {
          return Promise.resolve({
            _id: hrAdminUserId,
            status: UserStatus.ACTIVE,
            roleIds: [hrAdminRoleId],
          });
        }
        return Promise.resolve(null);
      }),
    } as any;

    mockAuthorizationService = {
      hasPermissions: jest
        .fn()
        .mockImplementation((roleIds: Types.ObjectId[], perms: string[]) => {
          let grantedSet: Set<string>;
          if (roleIds.some((r) => r.toString() === employeeRoleId.toString())) {
            grantedSet = employeePermissions;
          } else if (
            roleIds.some((r) => r.toString() === managerRoleId.toString())
          ) {
            grantedSet = managerPermissions;
          } else if (
            roleIds.some((r) => r.toString() === hrAdminRoleId.toString())
          ) {
            grantedSet = hrAdminPermissions;
          } else {
            return Promise.resolve(false);
          }
          return Promise.resolve(perms.every((p) => grantedSet.has(p)));
        }),
      hasAnyPermission: jest
        .fn()
        .mockImplementation((roleIds: Types.ObjectId[], perms: string[]) => {
          let grantedSet: Set<string>;
          if (roleIds.some((r) => r.toString() === employeeRoleId.toString())) {
            grantedSet = employeePermissions;
          } else if (
            roleIds.some((r) => r.toString() === managerRoleId.toString())
          ) {
            grantedSet = managerPermissions;
          } else if (
            roleIds.some((r) => r.toString() === hrAdminRoleId.toString())
          ) {
            grantedSet = hrAdminPermissions;
          } else {
            return Promise.resolve(false);
          }
          return Promise.resolve(perms.some((p) => grantedSet.has(p)));
        }),
      hasPermission: jest
        .fn()
        .mockImplementation((actorIdOrRoles: unknown, perm: string) => {
          const actorIdStr = String(actorIdOrRoles);
          if (actorIdStr === employeeUserId.toString()) {
            return Promise.resolve(employeePermissions.has(perm));
          }
          if (actorIdStr === managerUserId.toString()) {
            return Promise.resolve(managerPermissions.has(perm));
          }
          if (actorIdStr === hrAdminUserId.toString()) {
            return Promise.resolve(hrAdminPermissions.has(perm));
          }
          return Promise.resolve(false);
        }),
    } as any;

    jwtAuthGuard = new JwtAuthGuard(
      reflector,
      jwtService,
      mockSessionRepo,
      mockUserRepo,
    );

    permissionsGuard = new PermissionsGuard(
      reflector,
      mockAuthorizationService,
    );

    leavesService = {
      allocateLeave: jest.fn().mockResolvedValue([]),
      adjustBalance: jest.fn().mockResolvedValue({}),
      processYearEndCarryForward: jest.fn().mockResolvedValue({}),
      createLeaveType: jest.fn().mockResolvedValue({}),
      createHoliday: jest.fn().mockResolvedValue({}),
      applyLeave: jest.fn().mockResolvedValue({}),
      getMyBalances: jest.fn().mockResolvedValue([]),
      getMyRequests: jest.fn().mockResolvedValue({ data: [], meta: {} }),
      listRequests: jest.fn().mockResolvedValue({ data: [], meta: {} }),
      approveLeave: jest.fn().mockResolvedValue({}),
      rejectLeave: jest.fn().mockResolvedValue({}),
    } as any;

    controller = new LeavesController(leavesService);
    expect(controller).toBeDefined();
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('1. Employee Role Protection — Blocked from Administrative Operations', () => {
    it('Employee MUST be strictly rejected with 403 Forbidden when attempting to allocate leave balances', async () => {
      const ctx = createMockContext(employeeToken);
      getAllAndOverrideSpy.mockReturnValue(false); // Not public
      await jwtAuthGuard.canActivate(ctx);

      // Controller route requires leave_balances.allocate
      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.LEAVE_BALANCES_ALLOCATE,
      ]);

      await expect(permissionsGuard.canActivate(ctx)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          `Insufficient permission. Required: ${PermissionKeys.LEAVE_BALANCES_ALLOCATE}`,
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('Employee MUST be strictly rejected with 403 Forbidden when attempting to adjust leave balances', async () => {
      const ctx = createMockContext(employeeToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.LEAVE_BALANCES_ADJUST,
      ]);

      await expect(permissionsGuard.canActivate(ctx)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          `Insufficient permission. Required: ${PermissionKeys.LEAVE_BALANCES_ADJUST}`,
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('Employee MUST be strictly rejected with 403 Forbidden when attempting to process carry-forward', async () => {
      const ctx = createMockContext(employeeToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.LEAVE_BALANCES_CARRY_FORWARD,
      ]);

      await expect(permissionsGuard.canActivate(ctx)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          `Insufficient permission. Required: ${PermissionKeys.LEAVE_BALANCES_CARRY_FORWARD}`,
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('Employee MUST be strictly rejected with 403 Forbidden when attempting to create leave types', async () => {
      const ctx = createMockContext(employeeToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      getAllAndOverrideSpy.mockReturnValue([PermissionKeys.LEAVE_TYPES_CREATE]);

      await expect(permissionsGuard.canActivate(ctx)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          `Insufficient permission. Required: ${PermissionKeys.LEAVE_TYPES_CREATE}`,
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('Employee MUST be strictly rejected with 403 Forbidden when attempting to create holidays', async () => {
      const ctx = createMockContext(employeeToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      getAllAndOverrideSpy.mockReturnValue([PermissionKeys.HOLIDAYS_CREATE]);

      await expect(permissionsGuard.canActivate(ctx)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          `Insufficient permission. Required: ${PermissionKeys.HOLIDAYS_CREATE}`,
          HttpStatus.FORBIDDEN,
        ),
      );
    });
  });

  describe('2. Employee Self-Service Operations — Permitted', () => {
    it('Employee MUST be permitted to apply for leave (leave_requests.apply)', async () => {
      const ctx = createMockContext(employeeToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.LEAVE_REQUESTS_APPLY,
      ]);
      const canActivate = await permissionsGuard.canActivate(ctx);
      expect(canActivate).toBe(true);
    });

    it('Employee MUST be permitted to view own balances (leave_balances.view_own)', async () => {
      const ctx = createMockContext(employeeToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.LEAVE_BALANCES_VIEW_OWN,
      ]);
      const canActivate = await permissionsGuard.canActivate(ctx);
      expect(canActivate).toBe(true);
    });

    it('Employee MUST be permitted to view own requests (leave_requests.view_own)', async () => {
      const ctx = createMockContext(employeeToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
      ]);
      const canActivate = await permissionsGuard.canActivate(ctx);
      expect(canActivate).toBe(true);
    });

    it('Employee MUST pass PermissionsGuard on getRequestById via leave_requests.view_own while CompOff getCompOffById requires @RequireAnyPermission', async () => {
      const getRequestByIdHandler = Object.getOwnPropertyDescriptor(
        LeavesController.prototype,
        'getRequestById',
      )?.value as (...args: unknown[]) => unknown;
      const requestDetailAny = Reflect.getMetadata(
        REQUIRE_ANY_PERMISSION_KEY,
        getRequestByIdHandler,
      ) as string[];
      expect(requestDetailAny).toEqual([
        PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
        PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
        PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
        PermissionKeys.LEAVE_REQUESTS_VIEW,
        PermissionKeys.LEAVES_VIEW,
      ]);

      const ctx = createMockContext(employeeToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      // Reflect.getMetadata on real handler mock context checks REQUIRE_ANY_PERMISSION_KEY
      const handlerCtx = {
        ...ctx,
        getHandler: () => getRequestByIdHandler,
      } as unknown as ExecutionContext;
      getAllAndOverrideSpy.mockReturnValue(undefined);
      const canActivate = await permissionsGuard.canActivate(handlerCtx);
      expect(canActivate).toBe(true);

      const getCompOffByIdHandler = Object.getOwnPropertyDescriptor(
        CompOffController.prototype,
        'getCompOffById',
      )?.value as (...args: unknown[]) => unknown;
      const compOffDetailAny = Reflect.getMetadata(
        REQUIRE_ANY_PERMISSION_KEY,
        getCompOffByIdHandler,
      ) as string[];
      expect(compOffDetailAny).toEqual([
        PermissionKeys.COMP_OFF_VIEW_OWN,
        PermissionKeys.COMP_OFF_VIEW_TEAM,
        PermissionKeys.COMP_OFF_VIEW,
        PermissionKeys.LEAVES_VIEW,
      ]);

      const compOffHandlerCtx = {
        ...ctx,
        getHandler: () => getCompOffByIdHandler,
      } as unknown as ExecutionContext;
      getAllAndOverrideSpy.mockReturnValue(undefined);
      const compOffAllowed =
        await permissionsGuard.canActivate(compOffHandlerCtx);
      expect(compOffAllowed).toBe(true);
    });
  });

  describe('3. Manager Role Operations', () => {
    it('Manager MUST be rejected when attempting to allocate leave balances', async () => {
      const ctx = createMockContext(managerToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.LEAVE_BALANCES_ALLOCATE,
      ]);

      await expect(permissionsGuard.canActivate(ctx)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          `Insufficient permission. Required: ${PermissionKeys.LEAVE_BALANCES_ALLOCATE}`,
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('Manager MUST be permitted to view team requests (leave_requests.view_team)', async () => {
      const ctx = createMockContext(managerToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
      ]);
      const canActivate = await permissionsGuard.canActivate(ctx);
      expect(canActivate).toBe(true);
    });

    it('Manager MUST be permitted to approve team requests (leave_requests.approve)', async () => {
      const ctx = createMockContext(managerToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.LEAVE_REQUESTS_APPROVE,
      ]);
      const canActivate = await permissionsGuard.canActivate(ctx);
      expect(canActivate).toBe(true);
    });
  });

  describe('4. HR / Admin Role Operations', () => {
    it('HR / Admin MUST be permitted to allocate leave balances (leave_balances.allocate)', async () => {
      const ctx = createMockContext(hrAdminToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.LEAVE_BALANCES_ALLOCATE,
      ]);
      const canActivate = await permissionsGuard.canActivate(ctx);
      expect(canActivate).toBe(true);
    });

    it('HR / Admin MUST be permitted to adjust leave balances (leave_balances.adjust)', async () => {
      const ctx = createMockContext(hrAdminToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.LEAVE_BALANCES_ADJUST,
      ]);
      const canActivate = await permissionsGuard.canActivate(ctx);
      expect(canActivate).toBe(true);
    });

    it('HR / Admin MUST be permitted to create leave types (leave_types.create)', async () => {
      const ctx = createMockContext(hrAdminToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      getAllAndOverrideSpy.mockReturnValue([PermissionKeys.LEAVE_TYPES_CREATE]);
      const canActivate = await permissionsGuard.canActivate(ctx);
      expect(canActivate).toBe(true);
    });

    it('HR / Admin MUST be permitted to view and edit Comp-Off config while Employee and Manager are rejected', async () => {
      const hrCtx = createMockContext(hrAdminToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(hrCtx);

      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.COMP_OFF_CONFIG_VIEW,
      ]);
      await expect(permissionsGuard.canActivate(hrCtx)).resolves.toBe(true);

      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.COMP_OFF_CONFIG_EDIT,
      ]);
      await expect(permissionsGuard.canActivate(hrCtx)).resolves.toBe(true);

      const empCtx = createMockContext(employeeToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(empCtx);
      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.COMP_OFF_CONFIG_VIEW,
      ]);
      await expect(permissionsGuard.canActivate(empCtx)).rejects.toThrow(
        AppError,
      );

      const mgrCtx = createMockContext(managerToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(mgrCtx);
      getAllAndOverrideSpy.mockReturnValue([
        PermissionKeys.COMP_OFF_CONFIG_EDIT,
      ]);
      await expect(permissionsGuard.canActivate(mgrCtx)).rejects.toThrow(
        AppError,
      );
    });
  });

  describe('5. ESS Applicable Leave Types RBAC (/leaves/types/me vs /leaves/types*)', () => {
    const getHandler = (methodName: keyof LeavesController) =>
      Object.getOwnPropertyDescriptor(LeavesController.prototype, methodName)
        ?.value as (...args: unknown[]) => unknown;

    const useHandlerMetadataInReflector = () => {
      getAllAndOverrideSpy.mockImplementation(
        (
          key: string,
          targets: Array<object | ((...args: unknown[]) => unknown)>,
        ) => {
          for (const target of targets) {
            const val: unknown = Reflect.getMetadata(key, target);
            if (val !== undefined) return val;
          }
          return undefined;
        },
      );
    };

    it('Employee with ONLY leave_requests.apply (no leave_types.view) MUST pass GET /leaves/types/me and be rejected with 403 on ALL HR /leaves/types* endpoints', async () => {
      const essOnlyUserId = new Types.ObjectId();
      const essOnlyRoleId = new Types.ObjectId();
      const essOnlySessionId = new Types.ObjectId();
      const essOnlyToken = jwtService.sign({
        sub: essOnlyUserId.toString(),
        sid: essOnlySessionId.toString(),
        type: 'access',
      });
      const essOnlyReq = {
        headers: { authorization: `Bearer ${essOnlyToken}` },
        cookies: { access_token: essOnlyToken },
        user: {
          userId: essOnlyUserId,
          roleIds: [essOnlyRoleId],
          sessionId: essOnlySessionId,
        },
        ip: '127.0.0.1',
      } as unknown as AuthenticatedRequest;

      mockAuthorizationService.hasPermissions.mockImplementation(
        (_roleIds: Types.ObjectId[], perms: string[]) =>
          Promise.resolve(
            perms.every((p) => p === PermissionKeys.LEAVE_REQUESTS_APPLY),
          ),
      );

      const essHandler = getHandler('getMyApplicableLeaveTypes');
      const required = Reflect.getMetadata(
        REQUIRE_PERMISSIONS_KEY,
        essHandler,
      ) as string[];
      expect(required).toEqual([PermissionKeys.LEAVE_REQUESTS_APPLY]);

      const essCtx = {
        switchToHttp: () => ({
          getRequest: () => essOnlyReq,
          getResponse: () => ({}),
        }),
        getHandler: () => essHandler,
        getClass: () => LeavesController,
      } as unknown as ExecutionContext;
      useHandlerMetadataInReflector();
      await expect(permissionsGuard.canActivate(essCtx)).resolves.toBe(true);

      const hrCases: Array<[keyof LeavesController, string]> = [
        ['listLeaveTypes', PermissionKeys.LEAVE_TYPES_VIEW],
        ['getLeaveTypeById', PermissionKeys.LEAVE_TYPES_VIEW],
        ['createLeaveType', PermissionKeys.LEAVE_TYPES_CREATE],
        ['updateLeaveType', PermissionKeys.LEAVE_TYPES_EDIT],
        ['toggleLeaveTypeStatus', PermissionKeys.LEAVE_TYPES_EDIT],
        ['deleteLeaveType', PermissionKeys.LEAVE_TYPES_DELETE],
      ];

      for (const [methodName, expectedPermission] of hrCases) {
        const handler = getHandler(methodName);
        const hrRequired = Reflect.getMetadata(
          REQUIRE_PERMISSIONS_KEY,
          handler,
        ) as string[];
        expect(hrRequired).toEqual([expectedPermission]);

        const handlerCtx = {
          switchToHttp: () => ({
            getRequest: () => essOnlyReq,
            getResponse: () => ({}),
          }),
          getHandler: () => handler,
          getClass: () => LeavesController,
        } as unknown as ExecutionContext;
        useHandlerMetadataInReflector();

        await expect(permissionsGuard.canActivate(handlerCtx)).rejects.toThrow(
          new AppError(
            ErrorCode.FORBIDDEN,
            `Insufficient permission. Required: ${expectedPermission}`,
            HttpStatus.FORBIDDEN,
          ),
        );
      }
    });

    it('Standard Employee role MUST still be rejected with 403 on leave-type management endpoints', async () => {
      const ctx = createMockContext(employeeToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      const mgmtCases: Array<[keyof LeavesController, string]> = [
        ['createLeaveType', PermissionKeys.LEAVE_TYPES_CREATE],
        ['updateLeaveType', PermissionKeys.LEAVE_TYPES_EDIT],
        ['toggleLeaveTypeStatus', PermissionKeys.LEAVE_TYPES_EDIT],
        ['deleteLeaveType', PermissionKeys.LEAVE_TYPES_DELETE],
      ];

      for (const [methodName, expectedPermission] of mgmtCases) {
        const handler = getHandler(methodName);
        const handlerCtx = {
          ...ctx,
          getHandler: () => handler,
        } as unknown as ExecutionContext;
        useHandlerMetadataInReflector();

        await expect(permissionsGuard.canActivate(handlerCtx)).rejects.toThrow(
          new AppError(
            ErrorCode.FORBIDDEN,
            `Insufficient permission. Required: ${expectedPermission}`,
            HttpStatus.FORBIDDEN,
          ),
        );
      }
    });

    it('HR / Admin MUST retain access to HR leave-type view and management endpoints', async () => {
      const ctx = createMockContext(hrAdminToken);
      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);

      const hrMethods: Array<keyof LeavesController> = [
        'listLeaveTypes',
        'getLeaveTypeById',
        'createLeaveType',
        'updateLeaveType',
        'toggleLeaveTypeStatus',
        'deleteLeaveType',
      ];

      for (const methodName of hrMethods) {
        const handler = getHandler(methodName);
        const handlerCtx = {
          ...ctx,
          getHandler: () => handler,
        } as unknown as ExecutionContext;
        useHandlerMetadataInReflector();
        await expect(permissionsGuard.canActivate(handlerCtx)).resolves.toBe(
          true,
        );
      }
    });

    it('Unauthenticated or unauthorized user without leave_requests.apply MUST be rejected on GET /leaves/types/me', async () => {
      const unauthCtx = createMockContext('');
      getAllAndOverrideSpy.mockReturnValue(false);
      await expect(jwtAuthGuard.canActivate(unauthCtx)).rejects.toThrow(
        AppError,
      );

      const noApplyUserId = new Types.ObjectId();
      const noApplyRoleId = new Types.ObjectId();
      const noApplySessionId = new Types.ObjectId();
      const noApplyToken = jwtService.sign({
        sub: noApplyUserId.toString(),
        sid: noApplySessionId.toString(),
        type: 'access',
      });
      const noApplyReq = {
        headers: { authorization: `Bearer ${noApplyToken}` },
        cookies: { access_token: noApplyToken },
        user: {
          userId: noApplyUserId,
          roleIds: [noApplyRoleId],
          sessionId: noApplySessionId,
        },
        ip: '127.0.0.1',
      } as unknown as AuthenticatedRequest;
      const handler = getHandler('getMyApplicableLeaveTypes');
      const noApplyCtx = {
        switchToHttp: () => ({
          getRequest: () => noApplyReq,
          getResponse: () => ({}),
        }),
        getHandler: () => handler,
        getClass: () => LeavesController,
      } as unknown as ExecutionContext;

      useHandlerMetadataInReflector();
      await expect(permissionsGuard.canActivate(noApplyCtx)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          `Insufficient permission. Required: ${PermissionKeys.LEAVE_REQUESTS_APPLY}`,
          HttpStatus.FORBIDDEN,
        ),
      );
    });
  });

  describe('6. Batch 3 Role Matrix, View-Only, Action-Only & Unauthorized Guard Verification', () => {
    const getHandler = (methodName: keyof LeavesController) =>
      Object.getOwnPropertyDescriptor(LeavesController.prototype, methodName)
        ?.value as (...args: unknown[]) => unknown;

    const useHandlerMetadataInReflector = () => {
      getAllAndOverrideSpy.mockImplementation(
        (
          key: string,
          targets: Array<object | ((...args: unknown[]) => unknown)>,
        ) => {
          for (const target of targets) {
            const val: unknown = Reflect.getMetadata(key, target);
            if (val !== undefined) return val;
          }
          return undefined;
        },
      );
    };

    const runGuardWithPerms = async (
      granted: Set<string>,
      methodName: keyof LeavesController,
    ) => {
      const uid = new Types.ObjectId();
      const sid = new Types.ObjectId();
      const rid = new Types.ObjectId();
      const tok = jwtService.sign({
        sub: uid.toString(),
        sid: sid.toString(),
        type: 'access',
      });
      mockSessionRepo.findActiveSessionByIdAndUserId.mockResolvedValueOnce({
        _id: sid,
        userId: uid,
        isActive: true,
      } as unknown as SessionDocument);
      mockUserRepo.findById.mockResolvedValueOnce({
        _id: uid,
        status: UserStatus.ACTIVE,
        roleIds: [rid],
      } as unknown as UserLean);
      mockAuthorizationService.hasPermissions.mockImplementation(
        (_roleIds: Types.ObjectId[], required: string[]) =>
          Promise.resolve(required.every((p) => granted.has(p))),
      );
      mockAuthorizationService.hasAnyPermission.mockImplementation(
        (_roleIds: Types.ObjectId[], required: string[]) =>
          Promise.resolve(required.some((p) => granted.has(p))),
      );

      const req = {
        headers: { authorization: `Bearer ${tok}` },
        cookies: { access_token: tok },
        query: {},
        user: undefined,
        ip: '127.0.0.1',
      } as unknown as AuthenticatedRequest;
      const handler = getHandler(methodName);
      const ctx = {
        switchToHttp: () => ({
          getRequest: () => req,
          getResponse: () => ({}),
        }),
        getHandler: () => handler,
        getClass: () => LeavesController,
      } as unknown as ExecutionContext;

      getAllAndOverrideSpy.mockReturnValue(false);
      await jwtAuthGuard.canActivate(ctx);
      useHandlerMetadataInReflector();
      return permissionsGuard.canActivate(ctx);
    };

    it('Unauthorized user (empty permissions) is denied on ESS, Manager, and HR Leave endpoints', async () => {
      const empty = new Set<string>();
      for (const method of [
        'getMyBalances',
        'applyLeave',
        'getPendingApprovals',
        'listRequests',
        'allocateBalance',
        'processCarryForward',
      ] as const) {
        await expect(runGuardWithPerms(empty, method)).rejects.toMatchObject({
          statusCode: HttpStatus.FORBIDDEN,
          code: ErrorCode.FORBIDDEN,
        });
      }
    });

    it('View-only HR permission allows listRequests & getLeaveTypeById, rejects approve & allocate', async () => {
      const viewOnly = new Set<string>([
        PermissionKeys.LEAVE_REQUESTS_VIEW,
        PermissionKeys.LEAVE_TYPES_VIEW,
      ]);
      await expect(runGuardWithPerms(viewOnly, 'listRequests')).resolves.toBe(
        true,
      );
      await expect(
        runGuardWithPerms(viewOnly, 'getLeaveTypeById'),
      ).resolves.toBe(true);
      await expect(
        runGuardWithPerms(viewOnly, 'approveLeave'),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      await expect(
        runGuardWithPerms(viewOnly, 'allocateBalance'),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('Action-only permission (approve without view_own, apply without view_own) enforces exact endpoint boundaries', async () => {
      const applyOnly = new Set<string>([PermissionKeys.LEAVE_REQUESTS_APPLY]);
      await expect(runGuardWithPerms(applyOnly, 'applyLeave')).resolves.toBe(
        true,
      );
      await expect(
        runGuardWithPerms(applyOnly, 'getMyRequests'),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      const approveOnly = new Set<string>([
        PermissionKeys.LEAVE_REQUESTS_APPROVE,
      ]);
      await expect(
        runGuardWithPerms(approveOnly, 'approveLeave'),
      ).resolves.toBe(true);
      await expect(
        runGuardWithPerms(approveOnly, 'listRequests'),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('Read-only HR holding LEAVES_VIEW passes getRequestById guard; CRM-only permission is denied', async () => {
      const readOnlyHr = new Set<string>([PermissionKeys.LEAVES_VIEW]);
      await expect(
        runGuardWithPerms(readOnlyHr, 'getRequestById'),
      ).resolves.toBe(true);

      const crmOnly = new Set<string>(['leads.view']);
      await expect(
        runGuardWithPerms(crmOnly, 'getRequestById'),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('Phase 5: cancelLeave accepts LEAVE_REQUESTS_CANCEL_OWN, LEAVE_REQUESTS_EDIT, and LEAVES_EDIT while rejecting unauthorized callers', async () => {
      await expect(
        runGuardWithPerms(
          new Set<string>([PermissionKeys.LEAVE_REQUESTS_CANCEL_OWN]),
          'cancelLeave',
        ),
      ).resolves.toBe(true);
      await expect(
        runGuardWithPerms(
          new Set<string>([PermissionKeys.LEAVE_REQUESTS_EDIT]),
          'cancelLeave',
        ),
      ).resolves.toBe(true);
      await expect(
        runGuardWithPerms(
          new Set<string>([PermissionKeys.LEAVES_EDIT]),
          'cancelLeave',
        ),
      ).resolves.toBe(true);
      await expect(
        runGuardWithPerms(
          new Set<string>([PermissionKeys.LEAVES_VIEW]),
          'cancelLeave',
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('Batch 3: approveLeave and rejectLeave guards support granular and legacy HR override permissions without blurring approve vs reject boundaries', async () => {
      await expect(
        runGuardWithPerms(
          new Set<string>([PermissionKeys.LEAVE_REQUESTS_APPROVE]),
          'approveLeave',
        ),
      ).resolves.toBe(true);
      await expect(
        runGuardWithPerms(
          new Set<string>([PermissionKeys.LEAVE_REQUESTS_APPROVE]),
          'rejectLeave',
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      await expect(
        runGuardWithPerms(
          new Set<string>([PermissionKeys.LEAVE_REQUESTS_REJECT]),
          'rejectLeave',
        ),
      ).resolves.toBe(true);
      await expect(
        runGuardWithPerms(
          new Set<string>([PermissionKeys.LEAVE_REQUESTS_REJECT]),
          'approveLeave',
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      for (const legacyPerm of [
        PermissionKeys.LEAVES_APPROVE,
        PermissionKeys.LEAVE_REQUESTS_EDIT,
        PermissionKeys.LEAVES_EDIT,
      ]) {
        await expect(
          runGuardWithPerms(new Set<string>([legacyPerm]), 'approveLeave'),
        ).resolves.toBe(true);
        await expect(
          runGuardWithPerms(new Set<string>([legacyPerm]), 'rejectLeave'),
        ).resolves.toBe(true);
      }

      for (const readonlyPerm of [
        PermissionKeys.LEAVE_REQUESTS_VIEW,
        PermissionKeys.LEAVES_VIEW,
        PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
      ]) {
        await expect(
          runGuardWithPerms(new Set<string>([readonlyPerm]), 'approveLeave'),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
        await expect(
          runGuardWithPerms(new Set<string>([readonlyPerm]), 'rejectLeave'),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      }
    });
  });
});
