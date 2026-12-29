/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import {
  AuthorizationService,
  evaluateHrDirectoryAccess,
  hasGlobalAttendanceResolutionAuthority,
} from './authorization.service';
import {
  invalidateRequestAuthStore,
  primeRequestUserRoleIds,
  runWithRequestAuthContext,
} from './authorization-request-context';
import { UserRepository } from '../users/repositories/user.repository';
import { RoleRepository } from '../roles/repositories/role.repository';
import { PermissionRepository } from '../permissions/repositories/permission.repository';
import { SystemRole } from '../roles/constants/role.constant';

describe('AuthorizationService', () => {
  let service: AuthorizationService;
  let userRepository: jest.Mocked<UserRepository>;
  let roleRepository: jest.Mocked<RoleRepository>;
  let permissionRepository: jest.Mocked<PermissionRepository>;

  beforeEach(async () => {
    userRepository = {
      findById: jest.fn(),
    } as any;

    roleRepository = {
      findActiveByIds: jest.fn(),
    } as any;

    permissionRepository = {
      findActiveByKey: jest.fn(),
      findActiveByKeys: jest.fn(),
      findActiveByIds: jest.fn(),
    } as any;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthorizationService,
        { provide: UserRepository, useValue: userRepository },
        { provide: RoleRepository, useValue: roleRepository },
        { provide: PermissionRepository, useValue: permissionRepository },
      ],
    }).compile();

    service = module.get<AuthorizationService>(AuthorizationService);
  });

  describe('hasPermissions', () => {
    it('should allow if requiredPermissionKeys is empty or undefined without querying DB', async () => {
      const roleId = new Types.ObjectId();
      expect(await service.hasPermissions([roleId], [])).toBe(true);
      expect(await service.hasPermissions([roleId], undefined as any)).toBe(
        true,
      );

      expect(permissionRepository.findActiveByKeys).not.toHaveBeenCalled();
      expect(roleRepository.findActiveByIds).not.toHaveBeenCalled();
      expect(userRepository.findById).not.toHaveBeenCalled();
    });

    it('should deny if roleIds is empty or undefined without querying DB', async () => {
      expect(await service.hasPermissions([], ['roles.view'])).toBe(false);
      expect(
        await service.hasPermissions(undefined as any, ['roles.view']),
      ).toBe(false);

      expect(permissionRepository.findActiveByKeys).not.toHaveBeenCalled();
      expect(roleRepository.findActiveByIds).not.toHaveBeenCalled();
      expect(userRepository.findById).not.toHaveBeenCalled();
    });

    it('should deduplicate requiredPermissionKeys before querying DB', async () => {
      const roleId = new Types.ObjectId();
      const permId = new Types.ObjectId();

      permissionRepository.findActiveByKeys.mockResolvedValue([
        { _id: permId, key: 'roles.view' } as any,
      ]);
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: roleId, permissionIds: [permId] } as any,
      ]);

      const result = await service.hasPermissions(
        [roleId],
        ['roles.view', 'roles.view', 'roles.view'],
      );

      expect(result).toBe(true);
      expect(permissionRepository.findActiveByKeys).toHaveBeenCalledTimes(1);
      expect(permissionRepository.findActiveByKeys).toHaveBeenCalledWith([
        'roles.view',
      ]);
      expect(roleRepository.findActiveByIds).toHaveBeenCalledTimes(1);
    });

    it('should deduplicate roleIds before querying DB', async () => {
      const roleId = new Types.ObjectId();
      const permId = new Types.ObjectId();

      permissionRepository.findActiveByKeys.mockResolvedValue([
        { _id: permId, key: 'roles.view' } as any,
      ]);
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: roleId, permissionIds: [permId] } as any,
      ]);

      const result = await service.hasPermissions(
        [roleId, roleId],
        ['roles.view'],
      );

      expect(result).toBe(true);
      expect(roleRepository.findActiveByIds).toHaveBeenCalledTimes(1);
      expect(roleRepository.findActiveByIds).toHaveBeenCalledWith([roleId]);
    });

    it('should allow a single required permission when active role grants it', async () => {
      const roleId = new Types.ObjectId();
      const permId = new Types.ObjectId();

      permissionRepository.findActiveByKeys.mockResolvedValue([
        { _id: permId, key: 'roles.view' } as any,
      ]);
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: roleId, permissionIds: [permId] } as any,
      ]);

      const result = await service.hasPermissions([roleId], ['roles.view']);

      expect(result).toBe(true);
      expect(userRepository.findById).not.toHaveBeenCalled();
      expect(permissionRepository.findActiveByKeys).toHaveBeenCalledTimes(1);
      expect(roleRepository.findActiveByIds).toHaveBeenCalledTimes(1);
    });

    it('should allow multiple required permissions in 1 batch when all are granted', async () => {
      const roleId = new Types.ObjectId();
      const perm1Id = new Types.ObjectId();
      const perm2Id = new Types.ObjectId();

      permissionRepository.findActiveByKeys.mockResolvedValue([
        { _id: perm1Id, key: 'roles.view' } as any,
        { _id: perm2Id, key: 'roles.edit' } as any,
      ]);
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: roleId, permissionIds: [perm1Id, perm2Id] } as any,
      ]);

      const result = await service.hasPermissions(
        [roleId],
        ['roles.view', 'roles.edit'],
      );

      expect(result).toBe(true);
      expect(permissionRepository.findActiveByKeys).toHaveBeenCalledTimes(1);
      expect(permissionRepository.findActiveByKeys).toHaveBeenCalledWith([
        'roles.view',
        'roles.edit',
      ]);
      expect(roleRepository.findActiveByIds).toHaveBeenCalledTimes(1);
      expect(userRepository.findById).not.toHaveBeenCalled();
    });

    it('should deny if one of the multiple permissions is missing from user roles', async () => {
      const roleId = new Types.ObjectId();
      const perm1Id = new Types.ObjectId();
      const perm2Id = new Types.ObjectId();

      permissionRepository.findActiveByKeys.mockResolvedValue([
        { _id: perm1Id, key: 'roles.view' } as any,
        { _id: perm2Id, key: 'roles.edit' } as any,
      ]);
      // Role only grants perm1Id, missing perm2Id
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: roleId, permissionIds: [perm1Id] } as any,
      ]);

      const result = await service.hasPermissions(
        [roleId],
        ['roles.view', 'roles.edit'],
      );

      expect(result).toBe(false);
    });

    it('should deny if any required permission is inactive or missing from DB', async () => {
      const roleId = new Types.ObjectId();
      const perm1Id = new Types.ObjectId();

      // Only 1 of 2 required permissions is returned active
      permissionRepository.findActiveByKeys.mockResolvedValue([
        { _id: perm1Id, key: 'roles.view' } as any,
      ]);
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: roleId, permissionIds: [perm1Id] } as any,
      ]);

      const result = await service.hasPermissions(
        [roleId],
        ['roles.view', 'inactive.permission'],
      );

      expect(result).toBe(false);
    });

    it('should deny if user roles are inactive or not found', async () => {
      const permId = new Types.ObjectId();

      permissionRepository.findActiveByKeys.mockResolvedValue([
        { _id: permId, key: 'roles.view' } as any,
      ]);
      roleRepository.findActiveByIds.mockResolvedValue([]);

      const result = await service.hasPermissions(
        [new Types.ObjectId()],
        ['roles.view'],
      );

      expect(result).toBe(false);
      expect(userRepository.findById).not.toHaveBeenCalled();
    });

    it('should bypass and allow all permissions if any role is SUPER_ADMIN', async () => {
      const perm1Id = new Types.ObjectId();
      const perm2Id = new Types.ObjectId();

      permissionRepository.findActiveByKeys.mockResolvedValue([
        { _id: perm1Id, key: 'roles.view' } as any,
        { _id: perm2Id, key: 'roles.delete' } as any,
      ]);

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          key: SystemRole.SUPER_ADMIN,
          permissionIds: [], // Empty permission IDs bypassed
        } as any,
      ]);

      const result = await service.hasPermissions(
        [new Types.ObjectId()],
        ['roles.view', 'roles.delete'],
      );

      expect(result).toBe(true);
      expect(userRepository.findById).not.toHaveBeenCalled();
    });

    it('should resolve effective permissions across multiple roles', async () => {
      const role1Id = new Types.ObjectId();
      const role2Id = new Types.ObjectId();
      const perm1Id = new Types.ObjectId();
      const perm2Id = new Types.ObjectId();

      permissionRepository.findActiveByKeys.mockResolvedValue([
        { _id: perm1Id, key: 'roles.view' } as any,
        { _id: perm2Id, key: 'roles.edit' } as any,
      ]);

      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: role1Id, permissionIds: [perm1Id] } as any, // Grants roles.view
        { _id: role2Id, permissionIds: [perm2Id] } as any, // Grants roles.edit
      ]);

      const result = await service.hasPermissions(
        [role1Id, role2Id],
        ['roles.view', 'roles.edit'],
      );

      expect(result).toBe(true);
    });

    it('should rethrow errors from permissionRepository', async () => {
      const error = new Error('Permission query failed');
      permissionRepository.findActiveByKeys.mockRejectedValue(error);
      roleRepository.findActiveByIds.mockResolvedValue([]);

      await expect(
        service.hasPermissions([new Types.ObjectId()], ['roles.view']),
      ).rejects.toThrow('Permission query failed');
    });

    it('should rethrow errors from roleRepository', async () => {
      permissionRepository.findActiveByKeys.mockResolvedValue([
        { _id: new Types.ObjectId(), key: 'roles.view' } as any,
      ]);
      const error = new Error('Role query failed');
      roleRepository.findActiveByIds.mockRejectedValue(error);

      await expect(
        service.hasPermissions([new Types.ObjectId()], ['roles.view']),
      ).rejects.toThrow('Role query failed');
    });
  });

  describe('hasPermission (delegation)', () => {
    it('should delegate to hasPermissions with a single key array', async () => {
      const roleId = new Types.ObjectId();
      const permId = new Types.ObjectId();

      permissionRepository.findActiveByKeys.mockResolvedValue([
        { _id: permId, key: 'roles.view' } as any,
      ]);
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: roleId, permissionIds: [permId] } as any,
      ]);

      const result = await service.hasPermission([roleId], 'roles.view');

      expect(result).toBe(true);
      expect(permissionRepository.findActiveByKeys).toHaveBeenCalledWith([
        'roles.view',
      ]);
    });
  });

  describe('hasAnyPermission (OR semantics)', () => {
    it('should allow if at least one active candidate permission matches user roles', async () => {
      const roleId = new Types.ObjectId();
      const salesReportsPermId = new Types.ObjectId();

      permissionRepository.findActiveByKeys.mockResolvedValue([
        { _id: salesReportsPermId, key: 'sales.reports.view' } as any,
      ]);
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: roleId, permissionIds: [salesReportsPermId] } as any,
      ]);

      const result = await service.hasAnyPermission(
        [roleId],
        ['reports.view', 'sales.reports.view'],
      );

      expect(result).toBe(true);
    });

    it('should deny if user holds none of the candidate permissions', async () => {
      const roleId = new Types.ObjectId();
      const perm1Id = new Types.ObjectId();
      const otherPermId = new Types.ObjectId();

      permissionRepository.findActiveByKeys.mockResolvedValue([
        { _id: perm1Id, key: 'sales.targets.manage' } as any,
      ]);
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: roleId, permissionIds: [otherPermId] } as any,
      ]);

      const result = await service.hasAnyPermission(
        [roleId],
        ['sales.targets.manage'],
      );

      expect(result).toBe(false);
    });
  });

  describe('resolveUserModuleAccess', () => {
    it('should return no access when roleIds is empty or undefined without querying DB', async () => {
      const resultEmpty = await service.resolveUserModuleAccess([]);
      expect(resultEmpty).toEqual({
        hasCrmAccess: false,
        hasHrmsAccess: false,
        defaultRoute: null,
      });

      const resultUndefined = await service.resolveUserModuleAccess(
        undefined as any,
      );
      expect(resultUndefined).toEqual({
        hasCrmAccess: false,
        hasHrmsAccess: false,
        defaultRoute: null,
      });

      expect(roleRepository.findActiveByIds).not.toHaveBeenCalled();
      expect(permissionRepository.findActiveByIds).not.toHaveBeenCalled();
    });

    it('should grant both CRM and HRMS access with null defaultRoute for Super Admin without querying permissions', async () => {
      const superAdminRoleId = new Types.ObjectId();
      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: superAdminRoleId,
          key: SystemRole.SUPER_ADMIN,
          permissionIds: [],
        } as any,
      ]);

      const result = await service.resolveUserModuleAccess([superAdminRoleId]);

      expect(result).toEqual({
        hasCrmAccess: true,
        hasHrmsAccess: true,
        defaultRoute: null,
      });
      expect(roleRepository.findActiveByIds).toHaveBeenCalledWith(
        [superAdminRoleId],
        undefined,
      );
      expect(permissionRepository.findActiveByIds).not.toHaveBeenCalled();
    });

    it('should resolve CRM-only access and defaultRoute /crm', async () => {
      const roleId = new Types.ObjectId();
      const permId = new Types.ObjectId();

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: roleId,
          key: 'sales_rep',
          permissionIds: [permId],
        } as any,
      ]);

      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: permId,
          module: 'deals',
          key: 'deals.read',
          isActive: true,
        } as any,
      ]);

      const result = await service.resolveUserModuleAccess([roleId]);

      expect(result).toEqual({
        hasCrmAccess: true,
        hasHrmsAccess: false,
        defaultRoute: '/crm',
      });
      expect(permissionRepository.findActiveByIds).toHaveBeenCalledWith(
        [permId],
        undefined,
      );
    });

    it('should resolve HRMS-only access and defaultRoute /hrms', async () => {
      const roleId = new Types.ObjectId();
      const permId = new Types.ObjectId();

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: roleId,
          key: 'hr_specialist',
          permissionIds: [permId],
        } as any,
      ]);

      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: permId,
          module: 'employees',
          key: 'employees.read',
          isActive: true,
        } as any,
      ]);

      const result = await service.resolveUserModuleAccess([roleId]);

      expect(result).toEqual({
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      });
    });

    it('should resolve both CRM and HRMS access and null defaultRoute for dual-module users', async () => {
      const role1Id = new Types.ObjectId();
      const role2Id = new Types.ObjectId();
      const permCrmId = new Types.ObjectId();
      const permHrmsId = new Types.ObjectId();

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: role1Id,
          key: 'sales_rep',
          permissionIds: [permCrmId],
        } as any,
        {
          _id: role2Id,
          key: 'hr_rep',
          permissionIds: [permHrmsId],
        } as any,
      ]);

      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: permCrmId,
          module: 'leads',
          key: 'leads.read',
          isActive: true,
        } as any,
        {
          _id: permHrmsId,
          module: 'leave_requests',
          key: 'leaves.read',
          isActive: true,
        } as any,
      ]);

      const result = await service.resolveUserModuleAccess([role1Id, role2Id]);

      expect(result).toEqual({
        hasCrmAccess: true,
        hasHrmsAccess: true,
        defaultRoute: null,
      });
    });

    it('should not grant CRM or HRMS access for users with only shared organization permissions', async () => {
      const roleId = new Types.ObjectId();
      const permDeptId = new Types.ObjectId();
      const permRoleId = new Types.ObjectId();

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: roleId,
          key: 'org_viewer',
          permissionIds: [permDeptId, permRoleId],
        } as any,
      ]);

      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: permDeptId,
          module: 'departments',
          key: 'departments.view',
          isActive: true,
        } as any,
        {
          _id: permRoleId,
          module: 'roles',
          key: 'roles.view',
          isActive: true,
        } as any,
      ]);

      const result = await service.resolveUserModuleAccess([roleId]);

      expect(result).toEqual({
        hasCrmAccess: false,
        hasHrmsAccess: false,
        defaultRoute: null,
      });
    });

    it('should return no access if user roles are inactive or not found', async () => {
      roleRepository.findActiveByIds.mockResolvedValue([]);

      const result = await service.resolveUserModuleAccess([
        new Types.ObjectId(),
      ]);

      expect(result).toEqual({
        hasCrmAccess: false,
        hasHrmsAccess: false,
        defaultRoute: null,
      });
      expect(permissionRepository.findActiveByIds).not.toHaveBeenCalled();
    });

    it('should return no access if active roles have empty permissionIds', async () => {
      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          key: 'empty_role',
          permissionIds: [],
        } as any,
      ]);

      const result = await service.resolveUserModuleAccess([
        new Types.ObjectId(),
      ]);

      expect(result).toEqual({
        hasCrmAccess: false,
        hasHrmsAccess: false,
        defaultRoute: null,
      });
      expect(permissionRepository.findActiveByIds).not.toHaveBeenCalled();
    });

    it('should return no access if permissions assigned to roles are inactive in DB', async () => {
      const permId = new Types.ObjectId();
      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          key: 'sales_role',
          permissionIds: [permId],
        } as any,
      ]);

      permissionRepository.findActiveByIds.mockResolvedValue([]);

      const result = await service.resolveUserModuleAccess([
        new Types.ObjectId(),
      ]);

      expect(result).toEqual({
        hasCrmAccess: false,
        hasHrmsAccess: false,
        defaultRoute: null,
      });
    });

    it('should NOT grant CRM access for generic reports.view permission alone', async () => {
      const roleId = new Types.ObjectId();
      const permId = new Types.ObjectId();

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: roleId,
          key: 'hr_reporter',
          permissionIds: [permId],
        } as any,
      ]);

      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: permId,
          module: 'reports',
          key: 'reports.view',
          isActive: true,
        } as any,
      ]);

      const result = await service.resolveUserModuleAccess([roleId]);

      expect(result).toEqual({
        hasCrmAccess: false,
        hasHrmsAccess: false,
        defaultRoute: null,
      });
    });

    it('should NOT grant CRM access for generic reports.export permission alone', async () => {
      const roleId = new Types.ObjectId();
      const permId = new Types.ObjectId();

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: roleId,
          key: 'hr_auditor',
          permissionIds: [permId],
        } as any,
      ]);

      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: permId,
          module: 'reports',
          key: 'reports.export',
          isActive: true,
        } as any,
      ]);

      const result = await service.resolveUserModuleAccess([roleId]);

      expect(result).toEqual({
        hasCrmAccess: false,
        hasHrmsAccess: false,
        defaultRoute: null,
      });
    });

    it('should grant CRM access for tasks, activities, and explicit CRM sales.reports permissions', async () => {
      const roleId = new Types.ObjectId();
      const tasksPermId = new Types.ObjectId();
      const activitiesPermId = new Types.ObjectId();

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: roleId,
          key: 'sales_ops',
          permissionIds: [tasksPermId, activitiesPermId],
        } as any,
      ]);

      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: tasksPermId,
          module: 'tasks',
          key: 'tasks.view',
          isActive: true,
        } as any,
        {
          _id: activitiesPermId,
          module: 'activities',
          key: 'activities.view',
          isActive: true,
        } as any,
      ]);

      const result = await service.resolveUserModuleAccess([roleId]);

      expect(result).toEqual({
        hasCrmAccess: true,
        hasHrmsAccess: false,
        defaultRoute: '/crm',
      });
    });
  });

  describe('resolveUserAuthContext', () => {
    it('should return wildcard permissions and active role summaries for Super Admin without querying permissions', async () => {
      const superAdminRoleId = new Types.ObjectId();
      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: superAdminRoleId,
          key: SystemRole.SUPER_ADMIN,
          name: 'Super Admin',
          permissionIds: [],
        } as any,
      ]);

      const result = await service.resolveUserAuthContext([superAdminRoleId]);

      expect(result).toEqual({
        roles: [
          {
            id: superAdminRoleId.toString(),
            key: SystemRole.SUPER_ADMIN,
            name: 'Super Admin',
          },
        ],
        permissions: ['*'],
        access: {
          hasCrmAccess: true,
          hasHrmsAccess: true,
          defaultRoute: null,
        },
      });
      expect(permissionRepository.findActiveByIds).not.toHaveBeenCalled();
    });

    it('should return minimal role summaries, effective permission keys, and module access for mixed CRM + HRMS users', async () => {
      const role1Id = new Types.ObjectId();
      const role2Id = new Types.ObjectId();
      const permCrmId = new Types.ObjectId();
      const permHrmsId = new Types.ObjectId();

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: role1Id,
          key: 'sales-executive',
          name: 'Sales Executive',
          permissionIds: [permCrmId],
        } as any,
        {
          _id: role2Id,
          key: 'employee',
          name: 'Employee',
          permissionIds: [permHrmsId],
        } as any,
      ]);

      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: permCrmId,
          module: 'leads',
          key: 'leads.view',
          isActive: true,
        } as any,
        {
          _id: permHrmsId,
          module: 'attendance',
          key: 'attendance.create',
          isActive: true,
        } as any,
      ]);

      const result = await service.resolveUserAuthContext([role1Id, role2Id]);

      expect(result).toEqual({
        roles: [
          {
            id: role1Id.toString(),
            key: 'sales-executive',
            name: 'Sales Executive',
          },
          {
            id: role2Id.toString(),
            key: 'employee',
            name: 'Employee',
          },
        ],
        permissions: ['leads.view', 'attendance.create'],
        access: {
          hasCrmAccess: true,
          hasHrmsAccess: true,
          defaultRoute: null,
        },
      });
    });

    it('should exclude inactive roles and inactive permissions from resolved context', async () => {
      const activeRoleId = new Types.ObjectId();
      const activePermId = new Types.ObjectId();
      const inactivePermId = new Types.ObjectId();

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: activeRoleId,
          key: 'hr-manager',
          name: 'HR Manager',
          permissionIds: [activePermId, inactivePermId],
        } as any,
      ]);

      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: activePermId,
          module: 'employees',
          key: 'employees.view',
          isActive: true,
        } as any,
      ]);

      const result = await service.resolveUserAuthContext([
        activeRoleId,
        new Types.ObjectId(),
      ]);

      expect(result).toEqual({
        roles: [
          {
            id: activeRoleId.toString(),
            key: 'hr-manager',
            name: 'HR Manager',
          },
        ],
        permissions: ['employees.view'],
        access: {
          hasCrmAccess: false,
          hasHrmsAccess: true,
          defaultRoute: '/hrms',
        },
      });
    });

    it('should NOT grant hasHrmsAccess from hr-manager role key alone when combined with CRM and only employees.view', async () => {
      const roleId = new Types.ObjectId();
      const crmPermId = new Types.ObjectId();
      const empViewPermId = new Types.ObjectId();

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: roleId,
          key: 'hr-manager',
          name: 'HR Manager',
          permissionIds: [crmPermId, empViewPermId],
        } as any,
      ]);

      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: crmPermId,
          module: 'deals',
          key: 'deals.view',
          isActive: true,
        } as any,
        {
          _id: empViewPermId,
          module: 'employees',
          key: 'employees.view',
          isActive: true,
        } as any,
      ]);

      const result = await service.resolveUserAuthContext([roleId]);
      expect(result.access.hasCrmAccess).toBe(true);
      expect(result.access.hasHrmsAccess).toBe(false);
    });
  });

  describe('Per-request authorization caching and live revocation', () => {
    it('deduplicates resolveUserAuthContext, hasPermissions, hasAnyPermission, and hasPermission within one HTTP request context', async () => {
      const userId = new Types.ObjectId();
      const role1Id = new Types.ObjectId();
      const role2Id = new Types.ObjectId();
      const permLeadViewId = new Types.ObjectId();
      const permLeaveApproveId = new Types.ObjectId();

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: role1Id,
          key: 'sales-executive',
          name: 'Sales Executive',
          permissionIds: [permLeadViewId],
        } as any,
        {
          _id: role2Id,
          key: 'hr-manager',
          name: 'HR Manager',
          permissionIds: [permLeaveApproveId],
        } as any,
      ]);

      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: permLeadViewId,
          module: 'leads',
          key: 'leads.view',
          isActive: true,
        } as any,
        {
          _id: permLeaveApproveId,
          module: 'leaves',
          key: 'leaves.approve',
          isActive: true,
        } as any,
      ]);

      await runWithRequestAuthContext(async () => {
        primeRequestUserRoleIds(userId, [role1Id, role2Id]);

        const ctx1 = await service.resolveUserAuthContext([role1Id, role2Id]);
        const guardCheck1 = await service.hasPermissions(
          [role1Id, role2Id],
          ['leads.view'],
        );
        const anyCheck = await service.hasAnyPermission(
          [role1Id, role2Id],
          ['deals.view', 'leaves.approve'],
        );
        const actorCheck1 = await service.hasPermission(userId, 'leads.view');
        const actorCheck2 = await service.hasPermission(
          userId,
          'leaves.approve',
        );
        const deniedCheck = await service.hasPermission(
          userId,
          'payroll.manage',
        );
        const ctx2 = await service.resolveUserAuthContext([role2Id, role1Id]);

        expect(guardCheck1).toBe(true);
        expect(anyCheck).toBe(true);
        expect(actorCheck1).toBe(true);
        expect(actorCheck2).toBe(true);
        expect(deniedCheck).toBe(false);
        expect(ctx1).toEqual(ctx2);
      });

      // Exactly 2 DB queries total (1x roleRepository.findActiveByIds + 1x permissionRepository.findActiveByIds)
      // across 7 authorization calls, with 0 calls to userRepository or findActiveByKeys/Key
      expect(roleRepository.findActiveByIds).toHaveBeenCalledTimes(1);
      expect(permissionRepository.findActiveByIds).toHaveBeenCalledTimes(1);
      expect(userRepository.findById).not.toHaveBeenCalled();
      expect(permissionRepository.findActiveByKeys).not.toHaveBeenCalled();
      expect(permissionRepository.findActiveByKey).not.toHaveBeenCalled();
    });

    it('reflects live role and permission revocation on the very next request with zero cross-request caching', async () => {
      const roleId = new Types.ObjectId();
      const permId = new Types.ObjectId();

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: roleId,
          key: 'sales-executive',
          name: 'Sales Executive',
          permissionIds: [permId],
        } as any,
      ]);
      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: permId,
          module: 'deals',
          key: 'deals.view',
          isActive: true,
        } as any,
      ]);

      const firstAllowed = await runWithRequestAuthContext(() =>
        service.hasPermissions([roleId], ['deals.view']),
      );
      expect(firstAllowed).toBe(true);

      // Simulate role/permission revocation in DB before next HTTP request
      roleRepository.findActiveByIds.mockResolvedValue([]);
      permissionRepository.findActiveByIds.mockResolvedValue([]);

      const secondAllowed = await runWithRequestAuthContext(() =>
        service.hasPermissions([roleId], ['deals.view']),
      );
      expect(secondAllowed).toBe(false);
      expect(roleRepository.findActiveByIds).toHaveBeenCalledTimes(2);
    });

    it('invalidateRequestAuthStore clears cached request state within the same request', async () => {
      const roleId = new Types.ObjectId();
      const permId = new Types.ObjectId();

      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: roleId,
          key: 'sales-executive',
          name: 'Sales Executive',
          permissionIds: [permId],
        } as any,
      ]);
      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: permId,
          module: 'leads',
          key: 'leads.view',
          isActive: true,
        } as any,
      ]);

      await runWithRequestAuthContext(async () => {
        expect(await service.hasPermissions([roleId], ['leads.view'])).toBe(
          true,
        );
        invalidateRequestAuthStore();
        roleRepository.findActiveByIds.mockResolvedValue([]);
        expect(await service.hasPermissions([roleId], ['leads.view'])).toBe(
          false,
        );
      });

      expect(roleRepository.findActiveByIds).toHaveBeenCalledTimes(2);
    });
  });

  describe('hasGlobalAttendanceResolutionAuthority', () => {
    it('grants global authority ONLY to protected super-admin (*) or explicit attendance.resolve_all permission, never by role key', () => {
      // Super Admin with wildcard '*'
      expect(
        hasGlobalAttendanceResolutionAuthority({
          roles: [
            { id: '1', key: SystemRole.SUPER_ADMIN, name: 'Super Admin' },
          ],
          permissions: ['*'],
        }),
      ).toBe(true);

      // Explicit attendance.resolve_all permission
      expect(
        hasGlobalAttendanceResolutionAuthority({
          roles: [{ id: '2', key: 'global-hr', name: 'Global HR' }],
          permissions: ['attendance.edit', 'attendance.resolve_all'],
        }),
      ).toBe(true);

      // Spoofed wildcard '*' without protected super-admin system role MUST FAIL
      expect(
        hasGlobalAttendanceResolutionAuthority({
          roles: [{ id: '3', key: 'custom-role', name: 'Custom Role' }],
          permissions: ['*'],
        }),
      ).toBe(false);

      // Legacy/spoofed role keys WITHOUT attendance.resolve_all MUST FAIL
      for (const roleKey of ['admin', 'hr', 'hr-manager', 'hr_manager']) {
        expect(
          hasGlobalAttendanceResolutionAuthority({
            roles: [{ id: '4', key: roleKey, name: roleKey }],
            permissions: ['attendance.edit'],
          }),
        ).toBe(false);
      }

      // Multi-role union without attendance.resolve_all MUST FAIL
      expect(
        hasGlobalAttendanceResolutionAuthority({
          roles: [
            { id: '5', key: 'branch-hr', name: 'Branch HR' },
            { id: '6', key: 'hr', name: 'HR' },
            { id: '7', key: 'hr_manager', name: 'HR Manager' },
          ],
          permissions: ['attendance.edit', 'employees.view'],
        }),
      ).toBe(false);
    });

    it('keeps attendance.resolve_all strictly excluded from HR directory/cross-module access', () => {
      expect(
        evaluateHrDirectoryAccess({
          permissions: new Set(['attendance.resolve_all']),
          hasCrmAccess: false,
        }),
      ).toBe(false);
      expect(
        evaluateHrDirectoryAccess({
          permissions: new Set(['attendance.resolve_all', 'employees.view']),
          hasCrmAccess: true,
        }),
      ).toBe(false);
      expect(
        evaluateHrDirectoryAccess({
          permissions: new Set(['onboarding.approve']),
          hasCrmAccess: true,
        }),
      ).toBe(true);
    });
  });
});
