import { Types } from 'mongoose';
import { SyncAttendanceResolveAllPermissionMigration } from './sync-attendance-resolve-all-permission.migration';
import { PermissionKeys } from '../../modules/permissions/constants/permission.constant';

describe('SyncAttendanceResolveAllPermissionMigration', () => {
  const resolveAllPermId = new Types.ObjectId();
  const attEditPermId = new Types.ObjectId();
  const hrRoleId = new Types.ObjectId();
  const legacyUnderscoreRoleId = new Types.ObjectId();
  const defaultEmpRoleId = new Types.ObjectId();
  const branchHrRoleId = new Types.ObjectId();

  function buildModels(existingPerm = true) {
    const permissionModel = {
      findOne: jest.fn(({ key }: { key: string }) => ({
        lean: () => ({
          exec: jest
            .fn()
            .mockResolvedValue(
              key === PermissionKeys.ATTENDANCE_RESOLVE_ALL
                ? existingPerm
                  ? { _id: resolveAllPermId, key }
                  : null
                : { _id: attEditPermId, key: PermissionKeys.ATTENDANCE_EDIT },
            ),
        }),
      })),
      updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    };

    const roles = [
      {
        _id: hrRoleId,
        key: 'hr-manager',
        name: 'HR Manager',
        isSystemRole: false,
        isDefault: false,
        isActive: true,
        permissionIds: [attEditPermId],
      },
      {
        _id: legacyUnderscoreRoleId,
        key: 'hr_manager',
        name: 'Legacy HR Manager',
        isSystemRole: false,
        isDefault: false,
        isActive: true,
        permissionIds: [attEditPermId],
      },
      {
        _id: branchHrRoleId,
        key: 'branch-hr',
        name: 'Branch HR',
        isSystemRole: false,
        isDefault: false,
        isActive: true,
        permissionIds: [attEditPermId],
      },
      {
        _id: defaultEmpRoleId,
        key: 'employee',
        name: 'Employee',
        isSystemRole: false,
        isDefault: true,
        isActive: true,
        permissionIds: [],
      },
    ];

    const roleModel = {
      find: jest.fn(() => ({
        select: () => ({
          lean: () => ({
            exec: jest.fn().mockResolvedValue(roles),
          }),
        }),
      })),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };

    const userModel = {
      find: jest.fn(() => ({
        select: () => ({
          lean: () => ({
            exec: jest.fn().mockResolvedValue([
              { _id: new Types.ObjectId(), roleIds: [hrRoleId] },
              { _id: new Types.ObjectId(), roleIds: [branchHrRoleId] },
            ]),
          }),
        }),
      })),
    };

    return { permissionModel, roleModel, userModel };
  }

  it('defaults to dryRun and audits legacy roles without auto-granting attendance.resolve_all', async () => {
    const { permissionModel, roleModel, userModel } = buildModels(false);
    const migration = new SyncAttendanceResolveAllPermissionMigration(
      permissionModel as never,
      roleModel as never,
      userModel as never,
    );

    const res = await migration.run();

    expect(res.dryRun).toBe(true);
    expect(res.permissionUpserted).toBe(true);
    expect(permissionModel.updateOne).not.toHaveBeenCalled();
    expect(roleModel.updateOne).not.toHaveBeenCalled();
    expect(res.rolesGranted).toEqual([]);
    expect(res.legacyRolesAudit.map((r) => r.key)).toEqual([
      'hr-manager',
      'hr_manager',
    ]);
    expect(res.attendanceEditRolesAudit).toHaveLength(3);
  });

  it('refuses apply with explicit grant targets unless confirmGrant=true is provided', async () => {
    const { permissionModel, roleModel, userModel } = buildModels(true);
    const migration = new SyncAttendanceResolveAllPermissionMigration(
      permissionModel as never,
      roleModel as never,
      userModel as never,
    );

    await expect(
      migration.run({
        dryRun: false,
        approvedRoleKeys: ['hr-manager'],
      }),
    ).rejects.toThrow(/confirmGrant=true/);
    expect(roleModel.updateOne).not.toHaveBeenCalled();
  });

  it('grants attendance.resolve_all idempotently only to explicitly approved non-default active roles', async () => {
    const { permissionModel, roleModel, userModel } = buildModels(true);
    const migration = new SyncAttendanceResolveAllPermissionMigration(
      permissionModel as never,
      roleModel as never,
      userModel as never,
    );

    const res = await migration.run({
      dryRun: false,
      confirmGrant: true,
      approvedRoleKeys: ['hr-manager', 'employee'],
    });

    expect(res.rolesGranted).toEqual(['hr-manager']);
    expect(res.skippedTargets).toEqual([
      {
        target: 'employee',
        reason:
          'Refusing to grant attendance.resolve_all to default employee role',
      },
    ]);
    expect(roleModel.updateOne).toHaveBeenCalledTimes(1);
    expect(roleModel.updateOne).toHaveBeenCalledWith(
      { _id: hrRoleId },
      { $addToSet: { permissionIds: resolveAllPermId } },
    );
  });
});
