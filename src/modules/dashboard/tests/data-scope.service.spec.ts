import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { DataScopeService } from '../services/data-scope.service';
import {
  buildCrmRecordScopeCondition,
  buildOwnerIdScopeFilter,
  isOwnerIdAllowedInScope,
} from '../types/data-scope.types';
import { Role } from '../../roles/schemas/role.schema';
import { SystemRole } from '../../roles/constants/role.constant';
import { User } from '../../users/schemas/user.schema';
import { Employee } from '../../employees/schemas/employee.schema';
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

  beforeEach(async () => {
    jest.clearAllMocks();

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
      ],
    }).compile();

    service = module.get<DataScopeService>(DataScopeService);
  });

  it('should resolve ORGANIZATION scope for SUPER_ADMIN without scanning User collection by default', async () => {
    const callerId = new Types.ObjectId();
    const roleId = new Types.ObjectId();
    const allUser1 = new Types.ObjectId();
    const allUser2 = new Types.ObjectId();

    mockRoleModel.find.mockReturnValue({
      lean: () => ({
        exec: jest
          .fn()
          .mockResolvedValue([{ _id: roleId, key: SystemRole.SUPER_ADMIN }]),
      }),
    });

    mockUserModel.find.mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: jest
            .fn()
            .mockResolvedValue([{ _id: allUser1 }, { _id: allUser2 }]),
        }),
      }),
    });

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

  it('should resolve ORGANIZATION scope with financialDataHidden for pure HR_MANAGER', async () => {
    const callerId = new Types.ObjectId();
    const roleId = new Types.ObjectId();

    mockRoleModel.find.mockReturnValue({
      lean: () => ({
        exec: jest
          .fn()
          .mockResolvedValue([{ _id: roleId, key: SystemRole.HR_MANAGER }]),
      }),
    });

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
    expect(scope.canViewFinancial).toBe(false); // HR cannot view CRM financial amounts
    expect(scope.canAccessHRData).toBe(true);
  });

  it('should resolve TEAM scope for SALES_MANAGER with subordinates via BFS', async () => {
    const managerUserId = new Types.ObjectId();
    const managerEmpId = new Types.ObjectId();
    const sub1UserId = new Types.ObjectId();
    const sub1EmpId = new Types.ObjectId();
    const roleId = new Types.ObjectId();

    mockRoleModel.find.mockReturnValue({
      lean: () => ({
        exec: jest
          .fn()
          .mockResolvedValue([{ _id: roleId, key: SystemRole.SALES_MANAGER }]),
      }),
    });

    // Manager employee record
    mockEmployeeModel.findOne.mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({ _id: managerEmpId }),
        }),
      }),
    });

    // Subordinates
    mockEmployeeModel.find
      .mockReturnValueOnce({
        select: () => ({
          lean: () => ({
            exec: jest
              .fn()
              .mockResolvedValue([{ _id: sub1EmpId, userId: sub1UserId }]),
          }),
        }),
      })
      .mockReturnValueOnce({
        select: () => ({
          lean: () => ({
            exec: jest.fn().mockResolvedValue([]),
          }),
        }),
      });

    const caller: AuthenticatedUser = {
      userId: managerUserId,
      roleIds: [roleId],
      sessionId: new Types.ObjectId(),
    };

    const scope = await service.resolveCallerDataScope(caller);

    expect(scope.scopeLevel).toBe('TEAM');
    expect(scope.ownerIds).toHaveLength(2); // manager + subordinate
    expect(scope.canViewFinancial).toBe(true);
  });

  it('should resolve SELF scope for SALES_EXECUTIVE', async () => {
    const execUserId = new Types.ObjectId();
    const roleId = new Types.ObjectId();

    mockRoleModel.find.mockReturnValue({
      lean: () => ({
        exec: jest
          .fn()
          .mockResolvedValue([
            { _id: roleId, key: SystemRole.SALES_EXECUTIVE },
          ]),
      }),
    });

    // No subordinates
    mockEmployeeModel.findOne.mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: jest.fn().mockResolvedValue(null),
        }),
      }),
    });

    const caller: AuthenticatedUser = {
      userId: execUserId,
      roleIds: [roleId],
      sessionId: new Types.ObjectId(),
    };

    const scope = await service.resolveCallerDataScope(caller);

    expect(scope.scopeLevel).toBe('SELF');
    expect(scope.ownerIds).toHaveLength(1);
    expect(scope.ownerIds[0].equals(execUserId)).toBe(true);
    expect(scope.canViewFinancial).toBe(true);
    expect(scope.canAccessHRData).toBe(false);
  });

  it('should resolve SALES_DEPARTMENT scope for SALES_HEAD scoped strictly to Sales department members', async () => {
    const headUserId = new Types.ObjectId();
    const headEmpId = new Types.ObjectId();
    const salesDeptId = new Types.ObjectId();
    const mgrUserId = new Types.ObjectId();
    const execUserId = new Types.ObjectId();
    const roleId = new Types.ObjectId();

    mockRoleModel.find.mockReturnValue({
      lean: () => ({
        exec: jest
          .fn()
          .mockResolvedValue([{ _id: roleId, key: SystemRole.SALES_HEAD }]),
      }),
    });

    mockEmployeeModel.findOne.mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: jest
            .fn()
            .mockResolvedValue({ _id: headEmpId, departmentId: salesDeptId }),
        }),
      }),
    });

    mockEmployeeModel.find
      .mockReturnValueOnce({
        select: () => ({
          lean: () => ({
            exec: jest.fn().mockResolvedValue([
              { _id: new Types.ObjectId(), userId: mgrUserId },
              { _id: new Types.ObjectId(), userId: execUserId },
            ]),
          }),
        }),
      })
      .mockReturnValueOnce({
        select: () => ({
          lean: () => ({
            exec: jest.fn().mockResolvedValue([]),
          }),
        }),
      })
      .mockReturnValueOnce({
        select: () => ({
          lean: () => ({
            exec: jest.fn().mockResolvedValue([]),
          }),
        }),
      })
      .mockReturnValue({
        select: () => ({
          lean: () => ({
            exec: jest.fn().mockResolvedValue([]),
          }),
        }),
      });

    const caller: AuthenticatedUser = {
      userId: headUserId,
      roleIds: [roleId],
      sessionId: new Types.ObjectId(),
    };

    const scope = await service.resolveCallerDataScope(caller);

    expect(scope.scopeLevel).toBe('SALES_DEPARTMENT');
    expect(scope.ownerIds.map((id) => id.toString())).toEqual(
      expect.arrayContaining([
        headUserId.toString(),
        mgrUserId.toString(),
        execUserId.toString(),
      ]),
    );
    expect(scope.canViewFinancial).toBe(true);
    expect(scope.canAccessHRData).toBe(false);
  });

  it('CRITICAL: empty ownerIds never results in unrestricted access unless isOrganizationUnrestricted is true', async () => {
    const callerId = new Types.ObjectId();
    const roleId = new Types.ObjectId();

    mockRoleModel.find.mockReturnValue({
      lean: () => ({
        exec: jest
          .fn()
          .mockResolvedValue([{ _id: roleId, key: SystemRole.SUPER_ADMIN }]),
      }),
    });

    // DB has no active users
    mockUserModel.find.mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: jest.fn().mockResolvedValue([]),
        }),
      }),
    });

    const caller: AuthenticatedUser = {
      userId: callerId,
      roleIds: [roleId],
      sessionId: new Types.ObjectId(),
    };

    const hydratedScope = await service.resolveCallerDataScope(caller, {
      includeOrgOwnerIds: true,
    });
    expect(hydratedScope.ownerIds).toEqual([]);
    expect(hydratedScope.ownerIds).toHaveLength(0);

    // Without isOrganizationUnrestricted: true, helpers MUST fail closed
    const strictEmptyOrgScope = {
      scopeLevel: 'ORGANIZATION' as const,
      ownerIds: [],
      callerUserId: callerId,
      canViewFinancial: true,
      canAccessHRData: true,
    };
    expect(buildCrmRecordScopeCondition(strictEmptyOrgScope)).toEqual({
      ownerId: { $in: [] },
    });
    expect(buildOwnerIdScopeFilter(strictEmptyOrgScope)).toEqual({
      ownerId: { $in: [] },
    });
    expect(isOwnerIdAllowedInScope(callerId, strictEmptyOrgScope)).toBe(false);

    // When explicitly unrestricted (ORGANIZATION mode without owner enumeration), read filters omit ownerId
    const unrestrictedScope = {
      ...strictEmptyOrgScope,
      isOrganizationUnrestricted: true,
    };
    expect(buildCrmRecordScopeCondition(unrestrictedScope)).toEqual({});
    expect(buildOwnerIdScopeFilter(unrestrictedScope)).toEqual({});
    expect(isOwnerIdAllowedInScope(callerId, unrestrictedScope)).toBe(true);
  });

  describe('Multi-role CRM scope resolution', () => {
    it('HR_MANAGER + SALES_HEAD resolves SALES_DEPARTMENT scope with financial visibility and no org User scan', async () => {
      const callerId = new Types.ObjectId();
      const hrRoleId = new Types.ObjectId();
      const salesHeadRoleId = new Types.ObjectId();
      const salesExecRoleId = new Types.ObjectId();
      const salesRepId = new Types.ObjectId();

      mockRoleModel.find
        .mockReturnValueOnce({
          lean: () => ({
            exec: jest.fn().mockResolvedValue([
              { _id: hrRoleId, key: SystemRole.HR_MANAGER },
              { _id: salesHeadRoleId, key: SystemRole.SALES_HEAD },
            ]),
          }),
        })
        .mockReturnValueOnce({
          select: () => ({
            lean: () => ({
              exec: jest.fn().mockResolvedValue([{ _id: salesExecRoleId }]),
            }),
          }),
        });

      mockUserModel.find.mockReturnValue({
        select: () => ({
          lean: () => ({
            exec: jest
              .fn()
              .mockResolvedValue([{ _id: callerId }, { _id: salesRepId }]),
          }),
        }),
      });

      mockEmployeeModel.findOne.mockReturnValue({
        select: () => ({
          lean: () => ({
            exec: jest.fn().mockResolvedValue(null),
          }),
        }),
      });

      const scope = await service.resolveCallerDataScope({
        userId: callerId,
        roleIds: [hrRoleId, salesHeadRoleId],
        sessionId: new Types.ObjectId(),
      });

      expect(scope.scopeLevel).toBe('SALES_DEPARTMENT');
      expect(scope.isOrganizationUnrestricted).toBeUndefined();
      expect(scope.canViewFinancial).toBe(true);
      expect(scope.canAccessHRData).toBe(true);
      expect(scope.ownerIds.map((id) => id.toString())).toEqual(
        expect.arrayContaining([callerId.toString(), salesRepId.toString()]),
      );
      expect(mockUserModel.find).toHaveBeenCalledTimes(1);
    });

    it('HR + SALES_MANAGER resolves TEAM scope with financial visibility and HR access', async () => {
      const mgrUserId = new Types.ObjectId();
      const mgrEmpId = new Types.ObjectId();
      const subUserId = new Types.ObjectId();
      const hrRoleId = new Types.ObjectId();
      const mgrRoleId = new Types.ObjectId();

      mockRoleModel.find.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue([
            { _id: hrRoleId, key: SystemRole.HR },
            { _id: mgrRoleId, key: SystemRole.SALES_MANAGER },
          ]),
        }),
      });

      mockEmployeeModel.findOne.mockReturnValue({
        select: () => ({
          lean: () => ({
            exec: jest.fn().mockResolvedValue({ _id: mgrEmpId }),
          }),
        }),
      });

      mockEmployeeModel.find
        .mockReturnValueOnce({
          select: () => ({
            lean: () => ({
              exec: jest
                .fn()
                .mockResolvedValue([
                  { _id: new Types.ObjectId(), userId: subUserId },
                ]),
            }),
          }),
        })
        .mockReturnValue({
          select: () => ({
            lean: () => ({
              exec: jest.fn().mockResolvedValue([]),
            }),
          }),
        });

      const scope = await service.resolveCallerDataScope({
        userId: mgrUserId,
        roleIds: [hrRoleId, mgrRoleId],
        sessionId: new Types.ObjectId(),
      });

      expect(scope.scopeLevel).toBe('TEAM');
      expect(scope.canViewFinancial).toBe(true);
      expect(scope.canAccessHRData).toBe(true);
      expect(scope.ownerIds.map((id) => id.toString())).toEqual(
        expect.arrayContaining([mgrUserId.toString(), subUserId.toString()]),
      );
      expect(mockUserModel.find).not.toHaveBeenCalled();
    });

    it('HR_MANAGER + SALES_EXECUTIVE (no subordinates) resolves SELF scope with financial visibility', async () => {
      const execUserId = new Types.ObjectId();
      const hrRoleId = new Types.ObjectId();
      const execRoleId = new Types.ObjectId();

      mockRoleModel.find.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue([
            { _id: hrRoleId, key: SystemRole.HR_MANAGER },
            { _id: execRoleId, key: SystemRole.SALES_EXECUTIVE },
          ]),
        }),
      });

      mockEmployeeModel.findOne.mockReturnValue({
        select: () => ({
          lean: () => ({
            exec: jest.fn().mockResolvedValue(null),
          }),
        }),
      });

      const scope = await service.resolveCallerDataScope({
        userId: execUserId,
        roleIds: [hrRoleId, execRoleId],
        sessionId: new Types.ObjectId(),
      });

      expect(scope.scopeLevel).toBe('SELF');
      expect(scope.canViewFinancial).toBe(true);
      expect(scope.canAccessHRData).toBe(true);
      expect(scope.ownerIds.map((id) => id.toString())).toEqual([
        execUserId.toString(),
      ]);
    });

    it('ADMIN + SALES_HEAD and SUPER_ADMIN + HR retain ORGANIZATION unrestricted scope', async () => {
      const callerId = new Types.ObjectId();
      const adminRoleId = new Types.ObjectId();
      const salesHeadRoleId = new Types.ObjectId();
      const superAdminRoleId = new Types.ObjectId();
      const hrRoleId = new Types.ObjectId();

      mockRoleModel.find
        .mockReturnValueOnce({
          lean: () => ({
            exec: jest.fn().mockResolvedValue([
              { _id: adminRoleId, key: SystemRole.ADMIN },
              { _id: salesHeadRoleId, key: SystemRole.SALES_HEAD },
            ]),
          }),
        })
        .mockReturnValueOnce({
          lean: () => ({
            exec: jest.fn().mockResolvedValue([
              { _id: superAdminRoleId, key: SystemRole.SUPER_ADMIN },
              { _id: hrRoleId, key: SystemRole.HR },
            ]),
          }),
        });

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

    it('reuses AuthorizationService.resolveUserAuthContext when available without querying roleModel', async () => {
      const callerId = new Types.ObjectId();
      const hrRoleId = new Types.ObjectId();
      const mockAuthService = {
        resolveUserAuthContext: jest.fn().mockResolvedValue({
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
      const scope = await scopedService.resolveCallerDataScope({
        userId: callerId,
        roleIds: [hrRoleId],
        sessionId: new Types.ObjectId(),
      });

      expect(mockAuthService.resolveUserAuthContext).toHaveBeenCalledWith([
        hrRoleId,
      ]);
      expect(mockRoleModel.find).not.toHaveBeenCalled();
      expect(scope.scopeLevel).toBe('ORGANIZATION');
      expect(scope.canViewFinancial).toBe(false);
      expect(scope.canAccessHRData).toBe(true);
    });
  });
});
