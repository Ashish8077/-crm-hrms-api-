/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/unbound-method */
jest.mock('../../app.module', () => ({
  AppModule: class MockAppModule {},
}));

import { Model, Types } from 'mongoose';
import { StripPrivilegedAttendanceFromEmployeeRolesMigration } from './strip-privileged-attendance-from-employee-roles.migration';
import { Role } from '../../modules/roles/schemas/role.schema';
import { Permission } from '../../modules/permissions/schemas/permission.schema';
import { PermissionKeys } from '../../modules/permissions/constants/permission.constant';
import { SystemRole } from '../../modules/roles/constants/role.constant';

describe('StripPrivilegedAttendanceFromEmployeeRolesMigration', () => {
  const createId = new Types.ObjectId();
  const viewId = new Types.ObjectId();
  const editId = new Types.ObjectId();
  const approveId = new Types.ObjectId();
  const leaveOwnId = new Types.ObjectId();
  const employeeRoleId = new Types.ObjectId();
  const employeeTestRoleId = new Types.ObjectId();

  let mockRoleModel: jest.Mocked<Model<Role>>;
  let mockPermissionModel: jest.Mocked<Model<Permission>>;

  beforeEach(() => {
    mockPermissionModel = {
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([
            { _id: createId, key: PermissionKeys.ATTENDANCE_CREATE },
            { _id: viewId, key: PermissionKeys.ATTENDANCE_VIEW },
            { _id: editId, key: PermissionKeys.ATTENDANCE_EDIT },
            { _id: approveId, key: PermissionKeys.ATTENDANCE_APPROVE },
          ]),
        }),
      }),
    } as any;
  });

  it('strips attendance.view, attendance.edit, and attendance.approve from Employee default roles while preserving attendance.create and ESS permissions', async () => {
    const dirtyEmployee = {
      _id: employeeRoleId,
      key: SystemRole.EMPLOYEE,
      name: 'Employee',
      isDefault: true,
      isSystemRole: false,
      permissionIds: [createId, viewId, editId, leaveOwnId],
    };
    const dirtyEmployeeTest = {
      _id: employeeTestRoleId,
      key: 'employee-test',
      name: 'Employee',
      isDefault: false,
      isSystemRole: false,
      permissionIds: [viewId, leaveOwnId], // missing createId too
    };

    const execFind = jest
      .fn()
      .mockResolvedValueOnce([dirtyEmployee, dirtyEmployeeTest])
      .mockResolvedValueOnce([
        { ...dirtyEmployee, permissionIds: [createId, leaveOwnId] },
        { ...dirtyEmployeeTest, permissionIds: [leaveOwnId, createId] },
      ]);

    const execUpdate = jest.fn().mockResolvedValue({ modifiedCount: 1 });

    mockRoleModel = {
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({ exec: execFind }),
      }),
      updateOne: jest.fn().mockReturnValue({ exec: execUpdate }),
    } as any;

    const migration = new StripPrivilegedAttendanceFromEmployeeRolesMigration(
      mockRoleModel,
      mockPermissionModel,
    );

    const result = await migration.run();

    expect(result).toEqual({
      inspectedRolesCount: 2,
      modifiedRolesCount: 2,
      verifiedCleanCount: 2,
    });
    expect(mockRoleModel.updateOne).toHaveBeenNthCalledWith(
      1,
      { _id: employeeRoleId },
      { $set: { permissionIds: [createId, leaveOwnId] } },
    );
    expect(mockRoleModel.updateOne).toHaveBeenNthCalledWith(
      2,
      { _id: employeeTestRoleId },
      { $set: { permissionIds: [leaveOwnId, createId] } },
    );
  });

  it('is idempotent when Employee roles already hold only attendance.create and skips system roles', async () => {
    const cleanEmployee = {
      _id: employeeRoleId,
      key: SystemRole.EMPLOYEE,
      isDefault: true,
      isSystemRole: false,
      permissionIds: [createId, leaveOwnId],
    };
    const superAdmin = {
      _id: new Types.ObjectId(),
      key: SystemRole.SUPER_ADMIN,
      isDefault: false,
      isSystemRole: true,
      permissionIds: [createId, viewId, editId],
    };

    mockRoleModel = {
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([cleanEmployee, superAdmin]),
        }),
      }),
      updateOne: jest.fn(),
    } as any;

    const migration = new StripPrivilegedAttendanceFromEmployeeRolesMigration(
      mockRoleModel,
      mockPermissionModel,
    );

    const result = await migration.run();
    expect(result).toEqual({
      inspectedRolesCount: 2,
      modifiedRolesCount: 0,
      verifiedCleanCount: 1,
    });
    expect(mockRoleModel.updateOne).not.toHaveBeenCalled();
  });
});
