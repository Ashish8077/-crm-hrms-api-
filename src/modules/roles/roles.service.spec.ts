/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return, @typescript-eslint/unbound-method */
import { HttpStatus, ValidationError, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types, Connection, ClientSession } from 'mongoose';

import { RolesService } from './roles.service';
import { RoleRepository } from './repositories/role.repository';
import { PermissionRepository } from '../permissions/repositories/permission.repository';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { AuditAction } from '../audit-logs/constants/audit-log.constant';
import { SystemRole } from './constants/role.constant';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { mapValidationErrors } from '../../common/validation/validation-error.mapper';
import { PermissionModule } from '../permissions/constants/permission.constant';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { UpdateRolePermissionsDto } from './dto/update-role-permissions.dto';
import { UpdateRoleStatusDto } from './dto/update-role-status.dto';

describe('RolesService — Role Management & Superadmin Protection', () => {
  let service: RolesService;
  let roleRepository: jest.Mocked<RoleRepository>;
  let permissionRepository: jest.Mocked<PermissionRepository>;
  let auditLogsService: jest.Mocked<AuditLogsService>;
  let authorizationService: jest.Mocked<AuthorizationService>;
  let connection: jest.Mocked<Connection>;
  let mockUsersCollection: { findOne: jest.Mock };
  let mockSession: ClientSession;

  const actorId = new Types.ObjectId();
  const superAdminRoleId = new Types.ObjectId();
  const customRoleId = new Types.ObjectId();
  const perm1Id = new Types.ObjectId();
  const perm2Id = new Types.ObjectId();

  const clientMetadata = {
    ipAddress: '127.0.0.1',
    userAgent: 'JestTestAgent',
    actorRoleIds: [superAdminRoleId],
  };

  beforeEach(async () => {
    mockSession = {} as ClientSession;
    mockUsersCollection = {
      findOne: jest.fn().mockResolvedValue(null),
    };

    roleRepository = {
      createCustomRole: jest.fn(),
      findById: jest.fn(),
      findByKey: jest.fn(),
      updateCustomRole: jest.fn(),
      updateStatus: jest.fn(),
      findAll: jest.fn(),
      findPaginated: jest.fn(),
      findActiveByIds: jest.fn().mockResolvedValue([
        {
          _id: superAdminRoleId,
          key: SystemRole.SUPER_ADMIN,
          name: 'Super Admin',
          isSystemRole: true,
          isActive: true,
          permissionIds: [],
        },
      ]),
      deleteById: jest.fn().mockResolvedValue(true),
      findDefaultEmployeeRole: jest.fn(),
      clearDefault: jest.fn().mockResolvedValue(undefined),
      setDefaultRole: jest.fn(),
    } as unknown as jest.Mocked<RoleRepository>;

    permissionRepository = {
      findByIds: jest.fn(),
      findActiveByIds: jest.fn(),
      findActiveByKeys: jest.fn(),
    } as unknown as jest.Mocked<PermissionRepository>;

    auditLogsService = {
      createAuditLog: jest.fn().mockResolvedValue({} as any),
    } as unknown as jest.Mocked<AuditLogsService>;

    authorizationService = {
      getActorAuthority: jest.fn().mockResolvedValue({
        isSuperAdmin: true,
        heldPermissionIds: new Set<string>(),
      }),
    } as unknown as jest.Mocked<AuthorizationService>;

    connection = {
      transaction: jest
        .fn()
        .mockImplementation(
          async (cb: (session: ClientSession) => Promise<any>) =>
            cb(mockSession),
        ),
      collection: jest.fn().mockReturnValue(mockUsersCollection),
    } as unknown as jest.Mocked<Connection>;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RolesService,
        { provide: RoleRepository, useValue: roleRepository },
        { provide: PermissionRepository, useValue: permissionRepository },
        { provide: AuditLogsService, useValue: auditLogsService },
        { provide: AuthorizationService, useValue: authorizationService },
        { provide: getConnectionToken(), useValue: connection },
      ],
    }).compile();

    service = module.get<RolesService>(RolesService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('1. Custom Role Creation & Permission Assignment', () => {
    it('Superadmin can create a custom role (e.g. Employee) with explicit permissions and isSystem=false', async () => {
      const createDto: CreateRoleDto = {
        name: 'Employee',
        key: 'employee',
        description: 'Standard employee self-service role',
        permissionIds: [perm1Id],
      };

      roleRepository.findByKey.mockResolvedValue(null);
      permissionRepository.findActiveByIds.mockResolvedValue([
        { _id: perm1Id, key: 'leave_requests.apply', isActive: true } as any,
      ]);

      const createdDoc = {
        _id: customRoleId,
        name: createDto.name,
        key: createDto.key,
        description: createDto.description,
        permissionIds: [perm1Id],
        isSystemRole: false,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      roleRepository.createCustomRole.mockResolvedValue(createdDoc as any);

      const result = await service.create(createDto, actorId, clientMetadata);

      expect(roleRepository.findByKey).toHaveBeenCalledWith('employee');
      expect(permissionRepository.findActiveByIds).toHaveBeenCalledWith([
        perm1Id,
      ]);
      expect(roleRepository.createCustomRole).toHaveBeenCalledWith(
        expect.objectContaining({
          key: 'employee',
          name: 'Employee',
          isSystemRole: false,
          permissionIds: [perm1Id],
        }),
        mockSession,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId,
          action: AuditAction.ROLE_CREATED,
          targetId: customRoleId,
        }),
        mockSession,
      );

      expect(result.key).toBe('employee');
      expect(result.isSystemRole).toBe(false);
      expect(result.permissionIds).toEqual([perm1Id.toString()]);
    });

    it('Superadmin can create Admin/HR custom roles without automatic grants based on role name', async () => {
      const createDto: CreateRoleDto = {
        name: 'Admin',
        key: 'admin',
        description: 'Custom administrative role',
        permissionIds: [perm1Id, perm2Id],
      };

      roleRepository.findByKey.mockResolvedValue(null);
      permissionRepository.findActiveByIds.mockResolvedValue([
        { _id: perm1Id, key: 'leave_balances.allocate', isActive: true } as any,
        { _id: perm2Id, key: 'leave_balances.adjust', isActive: true } as any,
      ]);

      const createdDoc = {
        _id: customRoleId,
        name: createDto.name,
        key: createDto.key,
        description: createDto.description,
        permissionIds: [perm1Id, perm2Id],
        isSystemRole: false,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      roleRepository.createCustomRole.mockResolvedValue(createdDoc as any);

      const result = await service.create(createDto, actorId, clientMetadata);

      // Verify that no extra permissions were silently added merely because name is 'Admin'
      expect(result.permissionIds).toHaveLength(2);
      expect(result.permissionIds).toEqual([
        perm1Id.toString(),
        perm2Id.toString(),
      ]);
      expect(result.isSystemRole).toBe(false);
    });

    it('prohibits creating a role with reserved key "super-admin"', async () => {
      const createDto: CreateRoleDto = {
        name: 'Another Super Admin',
        key: 'super-admin',
        permissionIds: [perm1Id],
      };

      await expect(
        service.create(createDto, actorId, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          `Cannot create a role with reserved key '${SystemRole.SUPER_ADMIN}'`,
          HttpStatus.FORBIDDEN,
        ),
      );

      expect(roleRepository.createCustomRole).not.toHaveBeenCalled();
    });

    it('rejects creation if role key already exists (409 Conflict)', async () => {
      const createDto: CreateRoleDto = {
        name: 'Custom HR',
        key: 'custom-hr',
        permissionIds: [perm1Id],
      };

      roleRepository.findByKey.mockResolvedValue({
        _id: new Types.ObjectId(),
        key: 'custom-hr',
      } as any);

      await expect(
        service.create(createDto, actorId, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          "Role with key 'custom-hr' already exists",
          HttpStatus.CONFLICT,
        ),
      );
    });

    it('rejects creation if assigned permission does not exist or is inactive', async () => {
      const createDto: CreateRoleDto = {
        name: 'Finance',
        key: 'finance',
        permissionIds: [perm1Id, perm2Id],
      };

      roleRepository.findByKey.mockResolvedValue(null);
      // Return only 1 active permission instead of 2
      permissionRepository.findActiveByIds.mockResolvedValue([
        { _id: perm1Id, key: 'perm1', isActive: true } as any,
      ]);

      await expect(
        service.create(createDto, actorId, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'One or more assigned permissions are invalid, inactive, or do not exist',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });
  });

  describe('2. Superadmin Role Protection from Modification', () => {
    it('MUST throw 403 Forbidden when attempting to update Superadmin role details', async () => {
      const updateDto: UpdateRoleDto = {
        name: 'Renamed Super Admin',
      };

      roleRepository.findById.mockResolvedValue({
        _id: superAdminRoleId,
        key: SystemRole.SUPER_ADMIN,
        name: 'Super Admin',
        isSystemRole: true,
      } as any);

      await expect(
        service.update(superAdminRoleId, updateDto, actorId, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Superadmin role cannot be modified',
          HttpStatus.FORBIDDEN,
        ),
      );

      expect(roleRepository.updateCustomRole).not.toHaveBeenCalled();
    });

    it('MUST throw 403 Forbidden when attempting to update any role with isSystemRole=true', async () => {
      const updateDto: UpdateRoleDto = {
        description: 'Changed description',
      };

      roleRepository.findById.mockResolvedValue({
        _id: superAdminRoleId,
        key: 'system-special-role',
        name: 'Special System Role',
        isSystemRole: true,
      } as any);

      await expect(
        service.update(superAdminRoleId, updateDto, actorId, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Superadmin role cannot be modified',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('allows updating custom role name/description only and prevents general update from modifying permissions', async () => {
      const updateDto: UpdateRoleDto = {
        name: 'Senior Employee',
        description: 'Updated role description',
      };

      const existingDoc = {
        _id: customRoleId,
        key: 'employee',
        name: 'Employee',
        isSystemRole: false,
        permissionIds: [perm1Id],
        isActive: true,
      };

      roleRepository.findById.mockResolvedValue(existingDoc as any);

      const updatedDoc = {
        ...existingDoc,
        name: 'Senior Employee',
        description: 'Updated role description',
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      roleRepository.updateCustomRole.mockResolvedValue(updatedDoc as any);

      const result = await service.update(
        customRoleId,
        updateDto,
        actorId,
        clientMetadata,
      );

      expect(roleRepository.updateCustomRole).toHaveBeenCalledWith(
        customRoleId,
        {
          name: 'Senior Employee',
          description: 'Updated role description',
        },
        mockSession,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.ROLE_UPDATED,
          targetId: customRoleId,
        }),
        mockSession,
      );
      expect(result.name).toBe('Senior Employee');
      expect(result.permissionIds).toEqual([perm1Id.toString()]);

      // UpdateRoleDto rejects permissionIds & addPermissionIds via global ValidationPipe
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        exceptionFactory: (errors: ValidationError[]) =>
          new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Validation failed',
            HttpStatus.BAD_REQUEST,
            mapValidationErrors(errors),
          ),
      });
      await expect(
        pipe.transform(
          { name: 'Senior Employee', permissionIds: [perm2Id.toString()] },
          { type: 'body', metatype: UpdateRoleDto },
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

      await expect(
        pipe.transform(
          { addPermissionIds: [perm2Id.toString()] },
          { type: 'body', metatype: UpdateRoleDto },
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
    });
  });

  describe('3. Superadmin Role Protection from Deactivation', () => {
    it('MUST throw 403 Forbidden when attempting to deactivate Superadmin role', async () => {
      const statusDto: UpdateRoleStatusDto = {
        isActive: false,
      };

      roleRepository.findById.mockResolvedValue({
        _id: superAdminRoleId,
        key: SystemRole.SUPER_ADMIN,
        isSystemRole: true,
        isActive: true,
      } as any);

      await expect(
        service.updateStatus(
          superAdminRoleId,
          statusDto,
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Superadmin role cannot be deactivated or have its status changed',
          HttpStatus.FORBIDDEN,
        ),
      );

      expect(roleRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('allows changing status of custom roles', async () => {
      const statusDto: UpdateRoleStatusDto = {
        isActive: false,
      };

      const customRole = {
        _id: customRoleId,
        key: 'custom-role',
        isSystemRole: false,
        isActive: true,
        permissionIds: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      roleRepository.findById.mockResolvedValue(customRole as any);
      roleRepository.updateStatus.mockResolvedValue({
        ...customRole,
        isActive: false,
      } as any);

      const result = await service.updateStatus(
        customRoleId,
        statusDto,
        actorId,
        clientMetadata,
      );

      expect(roleRepository.updateStatus).toHaveBeenCalledWith(
        customRoleId,
        false,
        mockSession,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.ROLE_STATUS_CHANGED,
        }),
        mockSession,
      );
      expect(result.isActive).toBe(false);
    });
  });

  describe('4. Superadmin Role Protection from Deletion & Safe Deletion of Custom Roles', () => {
    it('MUST throw 403 Forbidden when attempting to delete Superadmin role', async () => {
      roleRepository.findById.mockResolvedValue({
        _id: superAdminRoleId,
        key: SystemRole.SUPER_ADMIN,
        name: 'Super Admin',
        isSystemRole: true,
      } as any);

      await expect(
        service.delete(superAdminRoleId, actorId, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Superadmin role cannot be deleted',
          HttpStatus.FORBIDDEN,
        ),
      );

      expect(roleRepository.deleteById).not.toHaveBeenCalled();
    });

    it('MUST reject deletion with 409 Conflict if custom role is currently assigned to users', async () => {
      roleRepository.findById.mockResolvedValue({
        _id: customRoleId,
        key: 'assigned-role',
        name: 'Assigned Role',
        isSystemRole: false,
      } as any);

      // User exists with this role
      mockUsersCollection.findOne.mockResolvedValue({
        _id: new Types.ObjectId(),
        email: 'employee@company.com',
      });

      await expect(
        service.delete(customRoleId, actorId, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot delete role because it is currently assigned to one or more users',
          HttpStatus.CONFLICT,
        ),
      );

      expect(roleRepository.deleteById).not.toHaveBeenCalled();
    });

    it('successfully deletes an unassigned custom role and writes audit log', async () => {
      roleRepository.findById.mockResolvedValue({
        _id: customRoleId,
        key: 'unused-role',
        name: 'Unused Custom Role',
        isSystemRole: false,
      } as any);

      mockUsersCollection.findOne.mockResolvedValue(null);

      await service.delete(customRoleId, actorId, clientMetadata);

      expect(roleRepository.deleteById).toHaveBeenCalledWith(
        customRoleId,
        mockSession,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.ROLE_DELETED,
          targetId: customRoleId,
          details: {
            key: 'unused-role',
            name: 'Unused Custom Role',
          },
        }),
        mockSession,
      );
    });

    it('throws 404 Not Found if role does not exist', async () => {
      roleRepository.findById.mockResolvedValue(null);

      await expect(
        service.delete(new Types.ObjectId(), actorId, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Role not found',
          HttpStatus.NOT_FOUND,
        ),
      );
    });
  });

  describe('5. Safe Module-Wise & Incremental Role Permission Updates', () => {
    const attPermId = new Types.ObjectId();
    const leavePermId = new Types.ObjectId();
    const empPermId = new Types.ObjectId();
    const salaryPermId = new Types.ObjectId();
    const expViewOwnId = new Types.ObjectId();
    const expCreateId = new Types.ObjectId();
    const expDeleteId = new Types.ObjectId();
    const invalidPermId = new Types.ObjectId();

    const employeeRoleExisting = () => ({
      _id: customRoleId,
      key: 'employee',
      name: 'Employee',
      isSystemRole: false,
      isActive: true,
      permissionIds: [attPermId, leavePermId, empPermId, salaryPermId],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    it('adds Expense permissions via addPermissionIds without removing existing Attendance, Leave, Employee, or Salary permissions', async () => {
      roleRepository.findById.mockResolvedValue(employeeRoleExisting());
      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: expViewOwnId,
          module: PermissionModule.EXPENSES,
          key: 'expenses.view_own',
          isActive: true,
        } as any,
        {
          _id: expCreateId,
          module: PermissionModule.EXPENSES,
          key: 'expenses.create',
          isActive: true,
        } as any,
      ]);

      const mergedIds = [
        attPermId,
        leavePermId,
        empPermId,
        salaryPermId,
        expViewOwnId,
        expCreateId,
      ];
      roleRepository.updateCustomRole.mockResolvedValue({
        ...employeeRoleExisting(),
        permissionIds: mergedIds,
      } as any);

      const res = await service.updatePermissions(
        customRoleId,
        { addPermissionIds: [expViewOwnId, expCreateId] },
        actorId,
        clientMetadata,
      );

      expect(res.permissionIds).toEqual(mergedIds.map((id) => id.toString()));
      expect(roleRepository.updateCustomRole).toHaveBeenCalledWith(
        customRoleId,
        { permissionIds: mergedIds },
        mockSession,
        [attPermId, leavePermId, empPermId, salaryPermId],
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.ROLE_UPDATED,
          targetId: customRoleId,
        }),
        mockSession,
      );
    });

    it('prevents duplicate additions and performs an idempotent no-op without audit entry if already assigned', async () => {
      roleRepository.findById.mockResolvedValue(employeeRoleExisting());
      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: leavePermId,
          module: PermissionModule.LEAVE_REQUESTS,
          key: 'leave_requests.apply',
          isActive: true,
        } as any,
      ]);

      const noOpResult = await service.updatePermissions(
        customRoleId,
        { addPermissionIds: [leavePermId, leavePermId] },
        actorId,
        clientMetadata,
      );

      expect(noOpResult.permissionIds).toEqual(
        employeeRoleExisting().permissionIds.map((id) => id.toString()),
      );
      expect(roleRepository.updateCustomRole).not.toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).not.toHaveBeenCalled();

      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: expViewOwnId,
          module: PermissionModule.EXPENSES,
          key: 'expenses.view_own',
          isActive: true,
        } as any,
        {
          _id: leavePermId,
          module: PermissionModule.LEAVE_REQUESTS,
          key: 'leave_requests.apply',
          isActive: true,
        } as any,
      ]);
      const expected = [
        attPermId,
        leavePermId,
        empPermId,
        salaryPermId,
        expViewOwnId,
      ];
      roleRepository.updateCustomRole.mockResolvedValue({
        ...employeeRoleExisting(),
        permissionIds: expected,
      } as any);

      const addedOnce = await service.updatePermissions(
        customRoleId,
        { addPermissionIds: [expViewOwnId, expViewOwnId, leavePermId] },
        actorId,
        clientMetadata,
      );
      expect(addedOnce.permissionIds).toEqual(
        expected.map((id) => id.toString()),
      );
    });

    it('removing an unassigned existing permission is an idempotent no-op without audit entry', async () => {
      roleRepository.findById.mockResolvedValue(employeeRoleExisting());
      permissionRepository.findByIds.mockResolvedValueOnce([
        {
          _id: expViewOwnId,
          module: PermissionModule.EXPENSES,
          key: 'expenses.view_own',
          isActive: true,
        } as any,
      ]);

      const res = await service.updatePermissions(
        customRoleId,
        { removePermissionIds: [expViewOwnId] },
        actorId,
        clientMetadata,
      );

      expect(res.permissionIds).toEqual(
        employeeRoleExisting().permissionIds.map((id) => id.toString()),
      );
      expect(roleRepository.updateCustomRole).not.toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).not.toHaveBeenCalled();
    });

    it('selectively removes only explicitly specified permission IDs without altering other permissions', async () => {
      const roleWithExpenses = {
        ...employeeRoleExisting(),
        permissionIds: [
          attPermId,
          leavePermId,
          empPermId,
          salaryPermId,
          expViewOwnId,
          expDeleteId,
        ],
      };
      roleRepository.findById.mockResolvedValue(roleWithExpenses);
      permissionRepository.findByIds.mockResolvedValue([
        {
          _id: expDeleteId,
          module: PermissionModule.EXPENSES,
          key: 'expenses.delete',
          isActive: false,
        } as any,
      ]);
      const remaining = [
        attPermId,
        leavePermId,
        empPermId,
        salaryPermId,
        expViewOwnId,
      ];
      roleRepository.updateCustomRole.mockResolvedValue({
        ...roleWithExpenses,
        permissionIds: remaining,
      } as any);

      const res = await service.updatePermissions(
        customRoleId,
        { removePermissionIds: [expDeleteId] },
        actorId,
        clientMetadata,
      );

      expect(res.permissionIds).toEqual(remaining.map((id) => id.toString()));
      expect(res.permissionIds).not.toContain(expDeleteId.toString());
    });

    it('rejects invalid/inactive permission IDs, malformed/empty/missing/both payloads, empty remaining permissions, and protects SUPER_ADMIN', async () => {
      roleRepository.findById.mockResolvedValue(employeeRoleExisting());
      permissionRepository.findActiveByIds.mockResolvedValue([]);
      permissionRepository.findByIds.mockResolvedValue([]);

      // Invalid/nonexistent/inactive permission ID rejected on addPermissionIds
      await expect(
        service.updatePermissions(
          customRoleId,
          { addPermissionIds: [invalidPermId] },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
      });

      // Invalid/nonexistent permission ID rejected on removePermissionIds
      await expect(
        service.updatePermissions(
          customRoleId,
          { removePermissionIds: [invalidPermId] },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
      });

      // Neither field supplied -> 400
      await expect(
        service.updatePermissions(customRoleId, {}, actorId, clientMetadata),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
      });

      // Empty arrays rejected -> 400
      await expect(
        service.updatePermissions(
          customRoleId,
          { addPermissionIds: [] },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
      });
      await expect(
        service.updatePermissions(
          customRoleId,
          { removePermissionIds: [] },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
      });

      // Both addPermissionIds and removePermissionIds supplied -> 400
      await expect(
        service.updatePermissions(
          customRoleId,
          {
            addPermissionIds: [expViewOwnId],
            removePermissionIds: [expDeleteId],
          },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
      });

      // Malformed ObjectId rejected by DTO ValidationPipe and service
      const pipe = new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        exceptionFactory: (errors: ValidationError[]) =>
          new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Validation failed',
            HttpStatus.BAD_REQUEST,
            mapValidationErrors(errors),
          ),
      });
      await expect(
        pipe.transform(
          { addPermissionIds: ['bad-id'] },
          { type: 'body', metatype: UpdateRolePermissionsDto },
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

      // Removing last remaining permission rejected
      roleRepository.findById.mockResolvedValueOnce({
        ...employeeRoleExisting(),
        permissionIds: [attPermId],
      });
      permissionRepository.findByIds.mockResolvedValueOnce([
        {
          _id: attPermId,
          module: PermissionModule.ATTENDANCE,
          key: 'attendance.view',
          isActive: true,
        } as any,
      ]);
      await expect(
        service.updatePermissions(
          customRoleId,
          { removePermissionIds: [attPermId] },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.BAD_REQUEST,
        code: ErrorCode.VALIDATION_ERROR,
      });

      // SUPER_ADMIN protected
      roleRepository.findById.mockResolvedValueOnce({
        _id: superAdminRoleId,
        key: SystemRole.SUPER_ADMIN,
        name: 'Super Admin',
        isSystemRole: true,
        permissionIds: [],
      } as any);
      await expect(
        service.updatePermissions(
          superAdminRoleId,
          { addPermissionIds: [expViewOwnId] },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.FORBIDDEN,
        code: ErrorCode.FORBIDDEN,
      });
    });

    it('handles concurrent updates cleanly: Expense + Attendance additions both succeed without overwriting each other', async () => {
      // Simulate two concurrent transactions reading the initial state simultaneously before either commits
      let persistedPermissionIds = [leavePermId, empPermId, salaryPermId];

      roleRepository.findById.mockImplementation(async () => {
        // Yield so both Promise.all branches read the same initial snapshot
        await Promise.resolve();
        return {
          _id: customRoleId,
          key: 'employee',
          name: 'Employee',
          isSystemRole: false,
          isActive: true,
          permissionIds: [...persistedPermissionIds],
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      });

      permissionRepository.findActiveByIds.mockImplementation(
        async (ids: Types.ObjectId[]) => {
          await Promise.resolve();
          return ids.map(
            (id) =>
              ({
                _id: id,
                module: id.equals(attPermId)
                  ? PermissionModule.ATTENDANCE
                  : PermissionModule.EXPENSES,
                key: id.toString(),
                isActive: true,
              }) as any,
          );
        },
      );

      roleRepository.updateCustomRole.mockImplementation(
        async (_id, data, _session, expectedPermissionIds) => {
          await Promise.resolve();
          const currentStrs = persistedPermissionIds.map((p) => p.toString());
          const expectedStrs = (expectedPermissionIds ?? []).map((p) =>
            p.toString(),
          );
          if (
            expectedPermissionIds !== undefined &&
            (currentStrs.length !== expectedStrs.length ||
              currentStrs.some((val, idx) => val !== expectedStrs[idx]))
          ) {
            return null;
          }
          if (data.permissionIds) {
            persistedPermissionIds = [...data.permissionIds];
          }
          return {
            _id: customRoleId,
            key: 'employee',
            name: 'Employee',
            isSystemRole: false,
            isActive: true,
            permissionIds: [...persistedPermissionIds],
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any;
        },
      );

      const [resExpenses, resAttendance] = await Promise.all([
        service.updatePermissions(
          customRoleId,
          { addPermissionIds: [expViewOwnId, expCreateId] },
          actorId,
          clientMetadata,
        ),
        service.updatePermissions(
          customRoleId,
          { addPermissionIds: [attPermId] },
          actorId,
          clientMetadata,
        ),
      ]);

      expect(resExpenses.permissionIds.length).toBeGreaterThanOrEqual(4);
      expect(resAttendance.permissionIds.length).toBeGreaterThanOrEqual(4);

      const finalSet = new Set(persistedPermissionIds.map((p) => p.toString()));
      expect(finalSet.has(leavePermId.toString())).toBe(true);
      expect(finalSet.has(empPermId.toString())).toBe(true);
      expect(finalSet.has(salaryPermId.toString())).toBe(true);
      expect(finalSet.has(expViewOwnId.toString())).toBe(true);
      expect(finalSet.has(expCreateId.toString())).toBe(true);
      expect(finalSet.has(attPermId.toString())).toBe(true);
      expect(finalSet.size).toBe(6);
      expect(auditLogsService.createAuditLog).toHaveBeenCalledTimes(2);
    });

    it('handles concurrent removals cleanly: removing Expense + Attendance permissions simultaneously loses neither update', async () => {
      let persistedPermissionIds = [
        leavePermId,
        empPermId,
        salaryPermId,
        expViewOwnId,
        expCreateId,
        attPermId,
      ];

      roleRepository.findById.mockImplementation(async () => {
        await Promise.resolve();
        return {
          _id: customRoleId,
          key: 'employee',
          name: 'Employee',
          isSystemRole: false,
          isActive: true,
          permissionIds: [...persistedPermissionIds],
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      });

      permissionRepository.findByIds.mockImplementation(
        async (ids: Types.ObjectId[]) => {
          await Promise.resolve();
          return ids.map(
            (id) =>
              ({
                _id: id,
                module: id.equals(attPermId)
                  ? PermissionModule.ATTENDANCE
                  : PermissionModule.EXPENSES,
                key: id.toString(),
                isActive: true,
              }) as any,
          );
        },
      );

      roleRepository.updateCustomRole.mockImplementation(
        async (_id, data, _session, expectedPermissionIds) => {
          await Promise.resolve();
          const currentStrs = persistedPermissionIds.map((p) => p.toString());
          const expectedStrs = (expectedPermissionIds ?? []).map((p) =>
            p.toString(),
          );
          if (
            expectedPermissionIds !== undefined &&
            (currentStrs.length !== expectedStrs.length ||
              currentStrs.some((val, idx) => val !== expectedStrs[idx]))
          ) {
            return null;
          }
          if (data.permissionIds) {
            persistedPermissionIds = [...data.permissionIds];
          }
          return {
            _id: customRoleId,
            key: 'employee',
            name: 'Employee',
            isSystemRole: false,
            isActive: true,
            permissionIds: [...persistedPermissionIds],
            createdAt: new Date(),
            updatedAt: new Date(),
          } as any;
        },
      );

      const [resRemExp, resRemAtt] = await Promise.all([
        service.updatePermissions(
          customRoleId,
          { removePermissionIds: [expCreateId] },
          actorId,
          clientMetadata,
        ),
        service.updatePermissions(
          customRoleId,
          { removePermissionIds: [attPermId] },
          actorId,
          clientMetadata,
        ),
      ]);

      expect(resRemExp.permissionIds.length).toBeLessThanOrEqual(5);
      expect(resRemAtt.permissionIds.length).toBeLessThanOrEqual(5);

      const finalSet = new Set(persistedPermissionIds.map((p) => p.toString()));
      expect(finalSet.has(expCreateId.toString())).toBe(false);
      expect(finalSet.has(attPermId.toString())).toBe(false);
      expect(finalSet.has(leavePermId.toString())).toBe(true);
      expect(finalSet.has(empPermId.toString())).toBe(true);
      expect(finalSet.has(salaryPermId.toString())).toBe(true);
      expect(finalSet.has(expViewOwnId.toString())).toBe(true);
      expect(finalSet.size).toBe(4);
      expect(auditLogsService.createAuditLog).toHaveBeenCalledTimes(2);
    });
  });

  describe('6. Default Employee Role Configuration & Protections', () => {
    it('sets active role as default employee role and clears other defaults', async () => {
      const activeRole = {
        _id: customRoleId,
        key: 'staff_employee',
        name: 'Staff Employee',
        isSystemRole: false,
        isActive: true,
        isDefault: false,
        permissionIds: [perm1Id],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const updatedRole = {
        ...activeRole,
        isDefault: true,
      };

      roleRepository.findById.mockResolvedValue(activeRole);
      permissionRepository.findByIds.mockResolvedValue([
        { _id: perm1Id, key: 'attendance.view_own' } as never,
      ]);
      roleRepository.setDefaultRole.mockResolvedValue(updatedRole);

      const result = await service.setDefaultRole(
        customRoleId,
        actorId,
        clientMetadata,
      );

      expect(roleRepository.clearDefault).toHaveBeenCalledWith(
        customRoleId,
        mockSession,
      );
      expect(roleRepository.setDefaultRole).toHaveBeenCalledWith(
        customRoleId,
        mockSession,
      );
      expect(result.isDefault).toBe(true);
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.ROLE_UPDATED,
          targetId: customRoleId,
          details: {
            changes: {
              isDefault: { from: false, to: true },
            },
          },
        }),
        mockSession,
      );
    });

    it('rejects setting Super Admin role as default employee role', async () => {
      const superAdmin = {
        _id: superAdminRoleId,
        key: SystemRole.SUPER_ADMIN,
        name: 'Super Admin',
        isSystemRole: true,
        isActive: true,
        isDefault: false,
        permissionIds: [perm1Id],
      };

      roleRepository.findById.mockResolvedValue(superAdmin as any);

      await expect(
        service.setDefaultRole(superAdminRoleId, actorId, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Superadmin role cannot be set as default employee role',
          HttpStatus.FORBIDDEN,
        ),
      );

      expect(roleRepository.setDefaultRole).not.toHaveBeenCalled();
    });

    it('rejects setting an inactive role as default employee role', async () => {
      const inactiveRole = {
        _id: customRoleId,
        key: 'inactive_role',
        name: 'Inactive Role',
        isSystemRole: false,
        isActive: false,
        isDefault: false,
        permissionIds: [perm1Id],
      };

      roleRepository.findById.mockResolvedValue(inactiveRole as any);

      await expect(
        service.setDefaultRole(customRoleId, actorId, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot set an inactive role as default employee role',
          HttpStatus.BAD_REQUEST,
        ),
      );

      expect(roleRepository.setDefaultRole).not.toHaveBeenCalled();
    });

    it('rejects deactivating a role that is currently the default employee role', async () => {
      const defaultRole = {
        _id: customRoleId,
        key: 'default_emp',
        name: 'Default Emp',
        isSystemRole: false,
        isActive: true,
        isDefault: true,
        permissionIds: [perm1Id],
      };

      roleRepository.findById.mockResolvedValue(defaultRole as any);

      await expect(
        service.updateStatus(
          customRoleId,
          { isActive: false },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot deactivate the default employee role. Set another role as default first.',
          HttpStatus.BAD_REQUEST,
        ),
      );

      expect(roleRepository.updateStatus).not.toHaveBeenCalled();
    });

    it('rejects deleting a role that is currently the default employee role', async () => {
      const defaultRole = {
        _id: customRoleId,
        key: 'default_emp',
        name: 'Default Emp',
        isSystemRole: false,
        isActive: true,
        isDefault: true,
        permissionIds: [perm1Id],
      };

      roleRepository.findById.mockResolvedValue(defaultRole as any);

      await expect(
        service.delete(customRoleId, actorId, clientMetadata),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot delete the default employee role. Set another role as default first.',
          HttpStatus.CONFLICT,
        ),
      );

      expect(roleRepository.deleteById).not.toHaveBeenCalled();
    });

    it('clears previous default role when creating a new role with isDefault=true', async () => {
      const activePermission = {
        _id: perm1Id,
        key: 'attendance.view',
        isActive: true,
      };

      permissionRepository.findActiveByIds.mockResolvedValue([
        activePermission,
      ] as any);
      roleRepository.findByKey.mockResolvedValue(null);
      roleRepository.createCustomRole.mockResolvedValue({
        _id: customRoleId,
        key: 'new_default_emp',
        name: 'New Default Emp',
        isSystemRole: false,
        isActive: true,
        isDefault: true,
        permissionIds: [perm1Id],
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any);

      const result = await service.create(
        {
          key: 'new_default_emp',
          name: 'New Default Emp',
          permissionIds: [perm1Id],
          isDefault: true,
        },
        actorId,
        clientMetadata,
      );

      expect(roleRepository.clearDefault).toHaveBeenCalledWith(
        undefined,
        mockSession,
      );
      expect(result.isDefault).toBe(true);
    });
  });

  describe('7. Security: Anti-Escalation, Protected Permissions & Delegation Authority', () => {
    const hrAdminRoleId = new Types.ObjectId();
    const targetCustomRoleId = new Types.ObjectId();
    const heldEmpPermId = new Types.ObjectId();
    const heldLeavePermId = new Types.ObjectId();
    const unheldSalaryPermId = new Types.ObjectId();
    const protectedUsersAssignPermId = new Types.ObjectId();

    const hrAdminMeta = {
      ipAddress: '127.0.0.1',
      userAgent: 'JestTestAgent',
      actorRoleIds: [hrAdminRoleId],
    };

    beforeEach(() => {
      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: hrAdminRoleId,
          key: 'hr_manager_custom',
          name: 'HR Manager Custom',
          isSystemRole: false,
          isActive: true,
          permissionIds: [heldEmpPermId, heldLeavePermId],
        } as any,
      ]);
    });

    it('rejects assigning protected governance permissions (roles.*, users.*, permissions.*, audit_logs.*) for non-Super Admin actors', async () => {
      roleRepository.findByKey.mockResolvedValue(null);
      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: protectedUsersAssignPermId,
          key: 'users.assign',
          isActive: true,
        } as any,
      ]);

      await expect(
        service.create(
          {
            name: 'Escalated HR',
            key: 'escalated-hr',
            permissionIds: [protectedUsersAssignPermId],
          },
          actorId,
          hrAdminMeta,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      // Also reject adding protected permission to an existing custom role
      roleRepository.findById.mockResolvedValue({
        _id: targetCustomRoleId,
        key: 'staff_role',
        name: 'Staff Role',
        isSystemRole: false,
        isActive: true,
        permissionIds: [heldEmpPermId],
      } as any);
      permissionRepository.findByIds.mockResolvedValueOnce([
        { _id: heldEmpPermId, key: 'employees.view', isActive: true } as any,
      ]);
      permissionRepository.findActiveByIds.mockResolvedValueOnce([
        {
          _id: protectedUsersAssignPermId,
          key: 'users.assign',
          isActive: true,
        } as any,
      ]);

      await expect(
        service.updatePermissions(
          targetCustomRoleId,
          { addPermissionIds: [protectedUsersAssignPermId] },
          actorId,
          hrAdminMeta,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('rejects privilege escalation when non-Super Admin tries to grant permissions they do not hold', async () => {
      roleRepository.findById.mockResolvedValue({
        _id: targetCustomRoleId,
        key: 'staff_role',
        name: 'Staff Role',
        isSystemRole: false,
        isActive: true,
        permissionIds: [heldEmpPermId],
      } as any);
      permissionRepository.findByIds.mockResolvedValueOnce([
        { _id: heldEmpPermId, key: 'employees.view', isActive: true } as any,
      ]);
      permissionRepository.findActiveByIds.mockResolvedValueOnce([
        {
          _id: unheldSalaryPermId,
          key: 'salary.approve',
          isActive: true,
        } as any,
      ]);

      await expect(
        service.updatePermissions(
          targetCustomRoleId,
          { addPermissionIds: [unheldSalaryPermId] },
          actorId,
          hrAdminMeta,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(roleRepository.updateCustomRole).not.toHaveBeenCalled();
    });

    it('rejects non-Super Admin modifying their own role or a role holding protected permissions', async () => {
      // Modifying own role
      roleRepository.findById.mockResolvedValueOnce({
        _id: hrAdminRoleId,
        key: 'hr_manager_custom',
        name: 'HR Manager Custom',
        isSystemRole: false,
        isActive: true,
        permissionIds: [heldEmpPermId],
      } as any);

      await expect(
        service.updatePermissions(
          hrAdminRoleId,
          { addPermissionIds: [heldLeavePermId] },
          actorId,
          hrAdminMeta,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      // Modifying a target role that already holds a protected governance permission
      roleRepository.findById.mockResolvedValueOnce({
        _id: targetCustomRoleId,
        key: 'ops_admin',
        name: 'Ops Admin',
        isSystemRole: false,
        isActive: true,
        permissionIds: [protectedUsersAssignPermId],
      } as any);
      permissionRepository.findByIds.mockResolvedValueOnce([
        {
          _id: protectedUsersAssignPermId,
          key: 'users.assign',
          isActive: true,
        } as any,
      ]);

      await expect(
        service.updatePermissions(
          targetCustomRoleId,
          { addPermissionIds: [heldLeavePermId] },
          actorId,
          hrAdminMeta,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('allows non-Super Admin to delegate operational permissions they hold and audits the update', async () => {
      roleRepository.findById.mockResolvedValue({
        _id: targetCustomRoleId,
        key: 'staff_role',
        name: 'Staff Role',
        isSystemRole: false,
        isActive: true,
        permissionIds: [heldEmpPermId],
      } as any);
      permissionRepository.findByIds.mockResolvedValueOnce([
        { _id: heldEmpPermId, key: 'employees.view', isActive: true } as any,
      ]);
      permissionRepository.findActiveByIds.mockResolvedValueOnce([
        {
          _id: heldLeavePermId,
          key: 'leave_requests.apply',
          isActive: true,
        } as any,
      ]);
      roleRepository.updateCustomRole.mockResolvedValueOnce({
        _id: targetCustomRoleId,
        key: 'staff_role',
        name: 'Staff Role',
        isSystemRole: false,
        isActive: true,
        permissionIds: [heldEmpPermId, heldLeavePermId],
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any);

      const updated = await service.updatePermissions(
        targetCustomRoleId,
        { addPermissionIds: [heldLeavePermId] },
        actorId,
        hrAdminMeta,
      );

      expect(updated.permissionIds).toEqual([
        heldEmpPermId.toString(),
        heldLeavePermId.toString(),
      ]);
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId,
          action: AuditAction.ROLE_UPDATED,
          targetId: targetCustomRoleId,
        }),
        mockSession,
      );
    });

    it('F-09: rejects non-Super Admin attempts to create a role using a reserved SystemRole key (e.g. admin)', async () => {
      roleRepository.findByKey.mockResolvedValue(null);
      permissionRepository.findActiveByIds.mockResolvedValue([
        {
          _id: heldEmpPermId,
          key: 'employees.view',
          isActive: true,
        } as any,
      ]);

      await expect(
        service.create(
          {
            name: 'Spoofed Admin',
            key: 'admin',
            permissionIds: [heldEmpPermId],
          },
          actorId,
          hrAdminMeta,
        ),
      ).rejects.toThrow(AppError);

      expect(roleRepository.createCustomRole).not.toHaveBeenCalled();
    });

    it('rejects non-Super Admin attempts to create, add, modify, or setDefault roles with attendance.resolve_all', async () => {
      const resolveAllPermId = new Types.ObjectId();

      // 1. Non-Super Admin create() with attendance.resolve_all -> 403
      roleRepository.findByKey.mockResolvedValue(null);
      permissionRepository.findActiveByIds.mockResolvedValueOnce([
        {
          _id: resolveAllPermId,
          key: 'attendance.resolve_all',
          isActive: true,
        } as any,
      ]);
      await expect(
        service.create(
          {
            name: 'Spoofed Global HR',
            key: 'hr_manager',
            permissionIds: [resolveAllPermId],
          },
          actorId,
          hrAdminMeta,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      // 2. Non-Super Admin updatePermissions() adding attendance.resolve_all -> 403
      roleRepository.findById.mockResolvedValue({
        _id: targetCustomRoleId,
        key: 'branch_hr',
        name: 'Branch HR',
        isSystemRole: false,
        isDefault: false,
        isActive: true,
        permissionIds: [heldEmpPermId],
      } as any);
      permissionRepository.findByIds.mockResolvedValueOnce([
        { _id: heldEmpPermId, key: 'employees.view', isActive: true } as any,
      ]);
      permissionRepository.findActiveByIds.mockResolvedValueOnce([
        {
          _id: resolveAllPermId,
          key: 'attendance.resolve_all',
          isActive: true,
        } as any,
      ]);
      await expect(
        service.updatePermissions(
          targetCustomRoleId,
          { addPermissionIds: [resolveAllPermId] },
          actorId,
          hrAdminMeta,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      // 3. Non-Super Admin modifying/deleting/deactivating a role that already holds attendance.resolve_all -> 403
      roleRepository.findById.mockResolvedValue({
        _id: targetCustomRoleId,
        key: 'global_hr_resolver',
        name: 'Global HR Resolver',
        isSystemRole: false,
        isDefault: false,
        isActive: true,
        permissionIds: [resolveAllPermId],
      } as any);
      permissionRepository.findByIds.mockResolvedValue([
        {
          _id: resolveAllPermId,
          key: 'attendance.resolve_all',
          isActive: true,
        } as any,
      ]);

      await expect(
        service.updateStatus(
          targetCustomRoleId,
          { isActive: false },
          actorId,
          hrAdminMeta,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      await expect(
        service.delete(targetCustomRoleId, actorId, hrAdminMeta),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      // 4. Even Super Admin cannot mark a role holding attendance.resolve_all as isDefault=true -> 403
      const superAdminMeta = {
        ...hrAdminMeta,
        actorRoleIds: [superAdminRoleId],
      };
      roleRepository.findActiveByIds.mockResolvedValue([
        {
          _id: superAdminRoleId,
          key: SystemRole.SUPER_ADMIN,
          name: 'Super Admin',
          isActive: true,
          permissionIds: [],
        } as any,
      ]);
      await expect(
        service.setDefaultRole(targetCustomRoleId, actorId, superAdminMeta),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });
  });
});
