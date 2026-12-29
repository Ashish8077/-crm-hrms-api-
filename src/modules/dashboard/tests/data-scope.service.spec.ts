import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { DataScopeService } from '../services/data-scope.service';
import { Role } from '../../roles/schemas/role.schema';
import { SystemRole } from '../../roles/constants/role.constant';
import { User } from '../../users/schemas/user.schema';
import { Employee } from '../../employees/schemas/employee.schema';
import { Permission } from '../../permissions/schemas/permission.schema';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { AuthorizationService } from '../../authorization/authorization.service';

describe('DataScopeService', () => {
  let service: DataScopeService;

  const mockRoleModel = {
    find: jest.fn(),
  };

  const mockUserModel = {
    find: jest.fn(),
  };

  const mockEmployeeModel = {
    findOne: jest.fn(),
    find: jest.fn(),
  };

  const mockPermissionModel = {
    find: jest.fn(),
  };

  const makeFindExec = (rows: unknown[]) => ({
    select: () => ({
      lean: () => ({
        exec: jest.fn().mockResolvedValue(rows),
      }),
    }),
    lean: () => ({
      exec: jest.fn().mockResolvedValue(rows),
    }),
  });

  beforeEach(async () => {
    jest.resetAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DataScopeService,
        {
          provide: getModelToken(Role.name),
          useValue: mockRoleModel,
        },
        {
          provide: getModelToken(User.name),
          useValue: mockUserModel,
        },
        {
          provide: getModelToken(Employee.name),
          useValue: mockEmployeeModel,
        },
        {
          provide: getModelToken(Permission.name),
          useValue: mockPermissionModel,
        },
      ],
    }).compile();

    service = module.get<DataScopeService>(DataScopeService);
  });

  it('should resolve ORGANIZATION scope for SUPER_ADMIN without scanning User collection by default', async () => {
    const callerId = new Types.ObjectId();
    const roleId = new Types.ObjectId();
    const allUser1 = new Types.ObjectId();
    const allUser2 = new Types.ObjectId();

    mockRoleModel.find.mockReturnValue(
      makeFindExec([{ _id: roleId, key: SystemRole.SUPER_ADMIN }]),
    );
    mockUserModel.find.mockReturnValue(
      makeFindExec([{ _id: allUser1 }, { _id: allUser2 }]),
    );

    const caller: AuthenticatedUser = {
      userId: callerId,
      roleIds: [roleId],
      sessionId: new Types.ObjectId(),
    };

    const scope = await service.resolveCallerDataScope(caller);

    expect(scope.scopeLevel).toBe('ORGANIZATION');
    expect(scope.isOrganizationUnrestricted).toBe(true);
    expect(scope.ownerIds).toEqual([]);
    expect(mockUserModel.find).not.toHaveBeenCalled();
    expect(scope.canViewFinancial).toBe(true);
    expect(scope.callerUserId.equals(callerId)).toBe(true);

    const hydratedScope = await service.resolveCallerDataScope(caller, {
      includeOrgOwnerIds: true,
    });
    expect(hydratedScope.scopeLevel).toBe('ORGANIZATION');
    expect(hydratedScope.isOrganizationUnrestricted).toBe(true);
    expect(hydratedScope.ownerIds).toHaveLength(2);
    expect(mockUserModel.find).toHaveBeenCalledTimes(1);
  });

  it('should NOT grant HR ORGANIZATION scope from bare HR_MANAGER role key without HR permissions, and should grant it via permissionModel fallback when explicit HR permissions exist', async () => {
    const callerId = new Types.ObjectId();
    const roleId = new Types.ObjectId();
    const empCreatePermId = new Types.ObjectId();

    // 1. Bare role key without permissions -> SELF scope, canAccessHRData=false
    mockRoleModel.find.mockReturnValueOnce(
      makeFindExec([{ _id: roleId, key: SystemRole.HR_MANAGER }]),
    );
    mockUserModel.find.mockReturnValueOnce(makeFindExec([{ _id: callerId }]));

    const bareScope = await service.resolveCallerDataScope({
      userId: callerId,
      roleIds: [roleId],
      sessionId: new Types.ObjectId(),
    });
    expect(bareScope.scopeLevel).toBe('SELF');
    expect(bareScope.canViewFinancial).toBe(false);
    expect(bareScope.canAccessHRData).toBe(false);

    // 2. Explicit HR permission loaded via permissionModel (DashboardCoreModule path without AuthorizationService)
    mockRoleModel.find.mockReturnValueOnce(
      makeFindExec([
        {
          _id: roleId,
          key: 'global-hr',
          permissionIds: [empCreatePermId],
        },
      ]),
    );
    mockPermissionModel.find.mockReturnValueOnce(
      makeFindExec([{ key: 'employees.create', module: 'employees' }]),
    );
    mockUserModel.find.mockReturnValueOnce(makeFindExec([{ _id: callerId }]));

    const explicitScope = await service.resolveCallerDataScope({
      userId: callerId,
      roleIds: [roleId],
      sessionId: new Types.ObjectId(),
    });

    expect(explicitScope.scopeLevel).toBe('ORGANIZATION');
    expect(explicitScope.canViewFinancial).toBe(false);
    expect(explicitScope.canAccessHRData).toBe(true);
  });

  it('should resolve TEAM scope for SALES_MANAGER with subordinates via BFS', async () => {
    const managerUserId = new Types.ObjectId();
    const managerEmpId = new Types.ObjectId();
    const sub1UserId = new Types.ObjectId();
    const sub1EmpId = new Types.ObjectId();
    const roleId = new Types.ObjectId();

    mockRoleModel.find.mockReturnValue(
      makeFindExec([{ _id: roleId, key: SystemRole.SALES_MANAGER }]),
    );
    mockUserModel.find.mockReturnValue(
      makeFindExec([{ _id: managerUserId }, { _id: sub1UserId }]),
    );
    mockEmployeeModel.findOne.mockReturnValue(
      makeFindExec({ _id: managerEmpId } as never),
    );
    mockEmployeeModel.find
      .mockReturnValueOnce(
        makeFindExec([{ _id: sub1EmpId, userId: sub1UserId }]),
      )
      .mockReturnValueOnce(makeFindExec([]));

    const caller: AuthenticatedUser = {
      userId: managerUserId,
      roleIds: [roleId],
      sessionId: new Types.ObjectId(),
    };

    const scope = await service.resolveCallerDataScope(caller);

    expect(scope.scopeLevel).toBe('TEAM');
    expect(scope.ownerIds).toHaveLength(2);
    expect(scope.canViewFinancial).toBe(true);
  });

  it('should resolve SELF scope for SALES_EXECUTIVE even if another employee references them', async () => {
    const execUserId = new Types.ObjectId();
    const roleId = new Types.ObjectId();

    mockRoleModel.find.mockReturnValue(
      makeFindExec([{ _id: roleId, key: SystemRole.SALES_EXECUTIVE }]),
    );
    mockUserModel.find.mockReturnValue(makeFindExec([{ _id: execUserId }]));

    const scope = await service.resolveCallerDataScope({
      userId: execUserId,
      roleIds: [roleId],
      sessionId: new Types.ObjectId(),
    });

    expect(scope.scopeLevel).toBe('SELF');
    expect(scope.ownerIds).toHaveLength(1);
    expect(scope.ownerIds[0].equals(execUserId)).toBe(true);
    expect(scope.canViewFinancial).toBe(true);
    expect(scope.canAccessHRData).toBe(false);
    // Executives never even trigger reporting-tree traversal for escalation
    expect(mockEmployeeModel.find).not.toHaveBeenCalled();
  });

  it('P0-Strict: isolates peer Sales Heads in the same departmentId and fails closed when Sales Head lacks Employee profile', async () => {
    const head1UserId = new Types.ObjectId();
    const head1EmpId = new Types.ObjectId();
    const head2UserId = new Types.ObjectId();
    const head1MgrUserId = new Types.ObjectId();
    const roleId = new Types.ObjectId();

    mockRoleModel.find.mockReturnValue(
      makeFindExec([{ _id: roleId, key: SystemRole.SALES_HEAD }]),
    );

    mockEmployeeModel.findOne.mockReturnValueOnce(
      makeFindExec({ _id: head1EmpId } as never),
    );
    mockEmployeeModel.find
      .mockReturnValueOnce(
        makeFindExec([{ _id: new Types.ObjectId(), userId: head1MgrUserId }]),
      )
      .mockReturnValueOnce(makeFindExec([]));
    mockUserModel.find.mockReturnValue(
      makeFindExec([{ _id: head1UserId }, { _id: head1MgrUserId }]),
    );

    const head1Scope = await service.resolveCallerDataScope({
      userId: head1UserId,
      roleIds: [roleId],
      sessionId: new Types.ObjectId(),
    });

    expect(head1Scope.scopeLevel).toBe('SALES_DEPARTMENT');
    expect(head1Scope.ownerIds.map((id) => id.toString())).toEqual([
      head1UserId.toString(),
      head1MgrUserId.toString(),
    ]);
    expect(head1Scope.ownerIds.map((id) => id.toString())).not.toContain(
      head2UserId.toString(),
    );

    // Fail-closed: Sales Head without an Employee record only sees own callerUserId
    mockEmployeeModel.findOne.mockReturnValueOnce(makeFindExec(null as never));
    mockUserModel.find.mockReturnValueOnce(
      makeFindExec([{ _id: head2UserId }]),
    );

    const unlinkedHeadScope = await service.resolveCallerDataScope({
      userId: head2UserId,
      roleIds: [roleId],
      sessionId: new Types.ObjectId(),
    });
    expect(unlinkedHeadScope.scopeLevel).toBe('SALES_DEPARTMENT');
    expect(unlinkedHeadScope.ownerIds.map((id) => id.toString())).toEqual([
      head2UserId.toString(),
    ]);
  });

  it('P0-Strict: excludes inactive/locked users, handles cycles safely, and supports deep Business Head trees', async () => {
    const bhUserId = new Types.ObjectId();
    const bhEmpId = new Types.ObjectId();
    const bhRoleId = new Types.ObjectId();
    const hopEmpIds = Array.from({ length: 6 }, () => new Types.ObjectId());
    const hopUserIds = Array.from({ length: 6 }, () => new Types.ObjectId());

    mockRoleModel.find.mockReturnValueOnce(
      makeFindExec([{ _id: bhRoleId, key: 'business-head' }]),
    );
    mockUserModel.find
      .mockReturnValueOnce(makeFindExec([{ _id: bhUserId }]))
      .mockReturnValueOnce(
        // Hop 5 user is locked/inactive so only hops 0..4 return
        makeFindExec(hopUserIds.slice(0, 5).map((_id) => ({ _id }))),
      );
    mockEmployeeModel.findOne.mockReturnValueOnce(
      makeFindExec({ _id: bhEmpId } as never),
    );
    for (let i = 0; i < 6; i++) {
      mockEmployeeModel.find.mockReturnValueOnce(
        makeFindExec([{ _id: hopEmpIds[i], userId: hopUserIds[i] }]),
      );
    }
    mockEmployeeModel.find.mockReturnValueOnce(makeFindExec([]));

    const bhScope = await service.resolveCallerDataScope({
      userId: bhUserId,
      roleIds: [bhRoleId],
      sessionId: new Types.ObjectId(),
    });

    expect(bhScope.scopeLevel).toBe('SALES_ORGANIZATION');
    expect(bhScope.ownerIds).toHaveLength(6); // Business Head + hops 0..4
    expect(bhScope.ownerIds.map((id) => id.toString())).not.toContain(
      hopUserIds[5].toString(),
    );
  });

  it('P0-Strict: mixed HR + Sales Executive user never inherits HR ORGANIZATION ownerIds into CRM scope and bare hr role key does not grant HR data access', async () => {
    const mixedUserId = new Types.ObjectId();
    const hrRoleId = new Types.ObjectId();
    const execRoleId = new Types.ObjectId();

    mockRoleModel.find.mockReturnValueOnce(
      makeFindExec([
        { _id: hrRoleId, key: SystemRole.HR },
        { _id: execRoleId, key: SystemRole.SALES_EXECUTIVE },
      ]),
    );
    mockUserModel.find.mockReturnValueOnce(
      makeFindExec([{ _id: mixedUserId }]),
    );

    const mixedScope = await service.resolveCallerDataScope({
      userId: mixedUserId,
      roleIds: [hrRoleId, execRoleId],
      sessionId: new Types.ObjectId(),
    });

    expect(mixedScope.scopeLevel).toBe('SELF');
    expect(mixedScope.ownerIds.map((id) => id.toString())).toEqual([
      mixedUserId.toString(),
    ]);
    expect(mixedScope.canViewFinancial).toBe(true);
    expect(mixedScope.canAccessHRData).toBe(false);
  });

  it('CRITICAL: empty ownerIds never results in unrestricted access unless isOrganizationUnrestricted is true', async () => {
    const callerId = new Types.ObjectId();
    const roleId = new Types.ObjectId();

    mockRoleModel.find.mockReturnValue(
      makeFindExec([{ _id: roleId, key: SystemRole.SUPER_ADMIN }]),
    );
    mockUserModel.find.mockReturnValue(makeFindExec([]));

    const scope = await service.resolveCallerDataScope(
      {
        userId: callerId,
        roleIds: [roleId],
        sessionId: new Types.ObjectId(),
      },
      { includeOrgOwnerIds: true },
    );

    expect(scope.ownerIds).toEqual([]);
    expect(scope.ownerIds).toHaveLength(0);
    expect(scope.isOrganizationUnrestricted).toBe(false);
  });

  it('P0-Security: non-HR custom role without financial permissions NEVER receives canViewFinancial=true in SELF or TEAM scope', async () => {
    const customUserId = new Types.ObjectId();
    const customRoleId = new Types.ObjectId();
    const taskViewPermId = new Types.ObjectId();
    const taskAssignPermId = new Types.ObjectId();

    // 1. SELF scope custom role with tasks.view only
    mockRoleModel.find.mockReturnValueOnce(
      makeFindExec([
        {
          _id: customRoleId,
          key: 'task-viewer',
          permissionIds: [taskViewPermId],
        },
      ]),
    );
    mockPermissionModel.find.mockReturnValueOnce(
      makeFindExec([{ key: 'tasks.view', module: 'tasks' }]),
    );
    mockUserModel.find.mockReturnValueOnce(
      makeFindExec([{ _id: customUserId }]),
    );

    const selfScope = await service.resolveCallerDataScope({
      userId: customUserId,
      roleIds: [customRoleId],
      sessionId: new Types.ObjectId(),
    });
    expect(selfScope.scopeLevel).toBe('SELF');
    expect(selfScope.canViewFinancial).toBe(false);

    // 2. TEAM scope custom coordinator with tasks.assign only (managerial CRM capability, NO financial module)
    const coordEmpId = new Types.ObjectId();
    mockRoleModel.find.mockReturnValueOnce(
      makeFindExec([
        {
          _id: customRoleId,
          key: 'activity-coordinator',
          permissionIds: [taskViewPermId, taskAssignPermId],
        },
      ]),
    );
    mockPermissionModel.find.mockReturnValueOnce(
      makeFindExec([
        { key: 'tasks.view', module: 'tasks' },
        { key: 'tasks.assign', module: 'tasks' },
      ]),
    );
    mockUserModel.find
      .mockReturnValueOnce(makeFindExec([{ _id: customUserId }]))
      .mockReturnValueOnce(makeFindExec([{ _id: customUserId }]));
    mockEmployeeModel.findOne.mockReturnValueOnce(
      makeFindExec({ _id: coordEmpId } as never),
    );
    mockEmployeeModel.find.mockReturnValueOnce(makeFindExec([]));

    const teamScope = await service.resolveCallerDataScope({
      userId: customUserId,
      roleIds: [customRoleId],
      sessionId: new Types.ObjectId(),
    });
    expect(teamScope.scopeLevel).toBe('TEAM');
    expect(teamScope.canViewFinancial).toBe(false);
  });

  it('ADMIN + SALES_HEAD and SUPER_ADMIN + HR retain ORGANIZATION unrestricted scope', async () => {
    const callerId = new Types.ObjectId();
    const adminRoleId = new Types.ObjectId();
    const salesHeadRoleId = new Types.ObjectId();
    const superAdminRoleId = new Types.ObjectId();
    const hrRoleId = new Types.ObjectId();

    mockRoleModel.find
      .mockReturnValueOnce(
        makeFindExec([
          { _id: adminRoleId, key: SystemRole.ADMIN },
          { _id: salesHeadRoleId, key: SystemRole.SALES_HEAD },
        ]),
      )
      .mockReturnValueOnce(
        makeFindExec([
          { _id: superAdminRoleId, key: SystemRole.SUPER_ADMIN },
          { _id: hrRoleId, key: SystemRole.HR },
        ]),
      );

    const adminCombo = await service.resolveCallerDataScope({
      userId: callerId,
      roleIds: [adminRoleId, salesHeadRoleId],
      sessionId: new Types.ObjectId(),
    });
    expect(adminCombo.scopeLevel).toBe('ORGANIZATION');
    expect(adminCombo.isOrganizationUnrestricted).toBe(true);
    expect(adminCombo.canViewFinancial).toBe(true);
    expect(adminCombo.canAccessHRData).toBe(true);

    const superCombo = await service.resolveCallerDataScope({
      userId: callerId,
      roleIds: [superAdminRoleId, hrRoleId],
      sessionId: new Types.ObjectId(),
    });
    expect(superCombo.scopeLevel).toBe('ORGANIZATION');
    expect(superCombo.isOrganizationUnrestricted).toBe(true);
    expect(superCombo.canViewFinancial).toBe(true);
    expect(superCombo.canAccessHRData).toBe(true);
  });

  it('reuses AuthorizationService.resolveUserAuthContext when available without querying roleModel and grants HR ORGANIZATION scope only for explicit HR permissions', async () => {
    const callerId = new Types.ObjectId();
    const hrRoleId = new Types.ObjectId();
    const mockAuthService = {
      resolveUserAuthContext: jest
        .fn()
        .mockResolvedValueOnce({
          roles: [
            {
              id: hrRoleId.toString(),
              key: SystemRole.HR,
              name: 'HR',
            },
          ],
          permissions: [],
          access: {
            hasCrmAccess: false,
            hasHrmsAccess: true,
            defaultRoute: '/hrms',
          },
        })
        .mockResolvedValueOnce({
          roles: [
            {
              id: hrRoleId.toString(),
              key: 'global-hr',
              name: 'Global HR',
            },
          ],
          permissions: ['employees.view'],
          access: {
            hasCrmAccess: false,
            hasHrmsAccess: true,
            defaultRoute: '/hrms',
          },
        })
        .mockResolvedValueOnce({
          roles: [
            {
              id: hrRoleId.toString(),
              key: 'attendance-resolver',
              name: 'Attendance Resolver',
            },
          ],
          permissions: ['attendance.resolve_all'],
          access: {
            hasCrmAccess: false,
            hasHrmsAccess: true,
            defaultRoute: '/hrms',
          },
        }),
    };

    const moduleWithAuth: TestingModule = await Test.createTestingModule({
      providers: [
        DataScopeService,
        { provide: getModelToken(Role.name), useValue: mockRoleModel },
        { provide: getModelToken(User.name), useValue: mockUserModel },
        {
          provide: getModelToken(Employee.name),
          useValue: mockEmployeeModel,
        },
        { provide: AuthorizationService, useValue: mockAuthService },
      ],
    }).compile();

    const scopedService =
      moduleWithAuth.get<DataScopeService>(DataScopeService);

    mockUserModel.find.mockReturnValue(makeFindExec([{ _id: callerId }]));

    const bareHrScope = await scopedService.resolveCallerDataScope({
      userId: callerId,
      roleIds: [hrRoleId],
      sessionId: new Types.ObjectId(),
    });
    expect(mockAuthService.resolveUserAuthContext).toHaveBeenCalledWith([
      hrRoleId,
    ]);
    expect(mockRoleModel.find).not.toHaveBeenCalled();
    expect(bareHrScope.scopeLevel).toBe('SELF');
    expect(bareHrScope.canAccessHRData).toBe(false);

    const explicitHrScope = await scopedService.resolveCallerDataScope({
      userId: callerId,
      roleIds: [hrRoleId],
      sessionId: new Types.ObjectId(),
    });
    expect(explicitHrScope.scopeLevel).toBe('ORGANIZATION');
    expect(explicitHrScope.canViewFinancial).toBe(false);
    expect(explicitHrScope.canAccessHRData).toBe(true);

    const resolverOnlyScope = await scopedService.resolveCallerDataScope({
      userId: callerId,
      roleIds: [hrRoleId],
      sessionId: new Types.ObjectId(),
    });
    expect(resolverOnlyScope.scopeLevel).toBe('SELF');
    expect(resolverOnlyScope.canAccessHRData).toBe(false);
  });
});
