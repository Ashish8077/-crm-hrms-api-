/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-member-access */
import { Types, Model } from 'mongoose';
import { RoleSeed } from './role.seed';
import { Role } from '../../../modules/roles/schemas/role.schema';
import { Permission } from '../../../modules/permissions/schemas/permission.schema';
import { SystemRole } from '../../../modules/roles/constants/role.constant';

describe('RoleSeed — Single System Role Architecture', () => {
  let roleSeed: RoleSeed;
  let mockRoleModel: jest.Mocked<Model<Role>>;
  let mockPermissionModel: jest.Mocked<Model<Permission>>;

  const perm1Id = new Types.ObjectId();
  const perm2Id = new Types.ObjectId();
  const leaveApplyPermId = new Types.ObjectId();
  const leaveViewOwnPermId = new Types.ObjectId();
  const employeesViewPermId = new Types.ObjectId();

  beforeEach(() => {
    mockPermissionModel = {
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([
            { _id: perm1Id, key: 'users.view', isActive: true },
            { _id: perm2Id, key: 'roles.create', isActive: true },
          ]),
        }),
      }),
    } as any;

    mockRoleModel = {
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([]),
        }),
      }),
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(null),
        }),
      }),
      updateOne: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({ acknowledged: true }),
      }),
      bulkWrite: jest.fn().mockResolvedValue({} as any),
    } as any;

    roleSeed = new RoleSeed(mockRoleModel, mockPermissionModel);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('MUST seed only Superadmin as a system role with all permissions', async () => {
    await roleSeed.run();

    // Verify permissions were fetched
    expect(mockPermissionModel.find).toHaveBeenCalledWith({ isActive: true });

    // Verify bulkWrite was called with exactly 1 system role (Superadmin)
    expect(mockRoleModel.bulkWrite).toHaveBeenCalledTimes(1);
    const bulkOps = mockRoleModel.bulkWrite.mock.calls[0][0] as any[];
    expect(bulkOps).toHaveLength(1);

    const superAdminOp = bulkOps[0].updateOne;
    expect(superAdminOp.filter).toEqual({ key: SystemRole.SUPER_ADMIN });
    expect(superAdminOp.update.$set).toEqual(
      expect.objectContaining({
        name: 'Super Admin',
        isSystemRole: true,
        permissionIds: [perm1Id, perm2Id],
      }),
    );
  });

  it('does not modify, overwrite, or mutate custom role permissions when re-running seeds', async () => {
    // Custom roles exist in DB (e.g. HR Manager, HR Assistant)
    mockRoleModel.find.mockReturnValue({
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([]), // No conflict with system roles
      }),
    } as any);

    await roleSeed.run();

    // Verify bulkWrite strictly targets only the single system role (Superadmin)
    const bulkOps = mockRoleModel.bulkWrite.mock.calls[0][0] as any[];
    expect(bulkOps).toHaveLength(1);
    expect(bulkOps[0].updateOne.filter).toEqual({
      key: SystemRole.SUPER_ADMIN,
    });

    // Custom roles are not targeted by bulk operations or updateMany
    expect(bulkOps[0].updateOne.filter.key).not.toBe(SystemRole.HR_MANAGER);
    expect(bulkOps[0].updateOne.filter.key).not.toBe(SystemRole.HR);
    expect(bulkOps[0].updateOne.filter.key).not.toBe(SystemRole.ADMIN);
  });

  it('throws an error if no active permissions exist to seed Superadmin', async () => {
    mockPermissionModel.find.mockReturnValue({
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([]),
      }),
    } as any);

    await expect(roleSeed.run()).rejects.toThrow(
      'Cannot seed roles: no active permissions found in the database.',
    );

    expect(mockRoleModel.bulkWrite).not.toHaveBeenCalled();
  });

  it('provisions an active custom Employee default role with minimal ESS permissions on a fresh DB', async () => {
    mockPermissionModel.find.mockReturnValue({
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([
          { _id: perm1Id, key: 'users.view', isActive: true },
          { _id: employeesViewPermId, key: 'employees.view', isActive: true },
          {
            _id: leaveApplyPermId,
            key: 'leave_requests.apply',
            isActive: true,
          },
          {
            _id: leaveViewOwnPermId,
            key: 'leave_requests.view_own',
            isActive: true,
          },
        ]),
      }),
    } as any);

    await roleSeed.run();

    expect(mockRoleModel.updateOne).toHaveBeenCalledWith(
      { key: SystemRole.EMPLOYEE },
      {
        $setOnInsert: expect.objectContaining({
          name: 'Employee',
          key: SystemRole.EMPLOYEE,
          isSystemRole: false,
          isDefault: true,
          isActive: true,
          permissionIds: [leaveApplyPermId, leaveViewOwnPermId],
        }),
      },
      { upsert: true },
    );
  });

  it('skips creating a duplicate default role when an active default role already exists', async () => {
    mockRoleModel.findOne.mockReturnValue({
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(),
          key: 'custom-staff',
          isDefault: true,
          isActive: true,
        }),
      }),
    } as any);

    await roleSeed.run();

    expect(mockRoleModel.updateOne).not.toHaveBeenCalled();
  });

  it('marks an existing employee role as default without overwriting its custom permissions', async () => {
    const existingEmployeeRoleId = new Types.ObjectId();
    mockRoleModel.findOne
      .mockReturnValueOnce({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(null),
        }),
      } as any)
      .mockReturnValueOnce({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            _id: existingEmployeeRoleId,
            key: SystemRole.EMPLOYEE,
            isSystemRole: false,
            isDefault: false,
            permissionIds: [leaveViewOwnPermId],
          }),
        }),
      } as any);

    await roleSeed.run();

    expect(mockRoleModel.updateOne).toHaveBeenCalledWith(
      { _id: existingEmployeeRoleId },
      { $set: { isDefault: true, isActive: true } },
    );
  });
});
