jest.mock('../../app.module', () => ({
  AppModule: class AppModule {},
}));

import { Model } from 'mongoose';
import { Permission } from '../../modules/permissions/schemas/permission.schema';
import { Role } from '../../modules/roles/schemas/role.schema';
import { SystemRole } from '../../modules/roles/constants/role.constant';
import { SyncModule59PermissionsMigration } from './sync-module-59-permissions.migration';

describe('SyncModule59PermissionsMigration', () => {
  const createdIds: Array<{ key: string; _id: string }> = [
    { key: 'products.view', _id: 'perm-view' },
    { key: 'products.export', _id: 'perm-export' },
    { key: 'products.cost.view', _id: 'perm-cost' },
    { key: 'products.margin.view', _id: 'perm-margin' },
    { key: 'products.floor_price.view', _id: 'perm-floor' },
    { key: 'products.pricing.manage', _id: 'perm-pricing' },
    { key: 'products.discount.approve', _id: 'perm-discount' },
    { key: 'products.price.override', _id: 'perm-override' },
    { key: 'products.analytics.view', _id: 'perm-analytics' },
  ];

  interface UpdateCallArg {
    $addToSet: { permissionIds: { $each: string[] } };
  }

  function createMocks(existingKeys: string[] = []) {
    const permissionModel = {
      findOne: jest.fn(({ key }: { key: string }) => ({
        lean: () => ({
          exec: () =>
            Promise.resolve(
              existingKeys.includes(key)
                ? { key, _id: `existing-${key}` }
                : null,
            ),
        }),
      })),
      updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
      find: jest.fn(() => ({
        lean: () => ({
          exec: () => Promise.resolve(createdIds),
        }),
      })),
    };

    const roleUpdateOne = jest.fn<
      Promise<{ modifiedCount: number }>,
      [{ key: string }, UpdateCallArg]
    >(() => Promise.resolve({ modifiedCount: 1 }));

    const roleModel = {
      findOne: jest.fn(({ key }: { key: string }) => ({
        lean: () => ({
          exec: () => Promise.resolve({ key, permissionIds: [] }),
        }),
      })),
      updateOne: roleUpdateOne,
    };

    return { permissionModel, roleModel, roleUpdateOne };
  }

  it('supports dry-run without writing permissions or roles', async () => {
    const { permissionModel, roleModel, roleUpdateOne } = createMocks([]);
    const migration = new SyncModule59PermissionsMigration(
      permissionModel as unknown as Model<Permission>,
      roleModel as unknown as Model<Role>,
    );

    const res = await migration.run(true);

    expect(res.dryRun).toBe(true);
    expect(res.permissionsUpserted).toBe(8);
    expect(res.rolesUpdated).toBe(4);
    expect(permissionModel.updateOne).not.toHaveBeenCalled();
    expect(roleUpdateOne).not.toHaveBeenCalled();
  });

  it('upserts missing permissions idempotently and applies strictly additive role grants', async () => {
    const { permissionModel, roleModel, roleUpdateOne } = createMocks([
      'products.export',
    ]);
    const migration = new SyncModule59PermissionsMigration(
      permissionModel as unknown as Model<Permission>,
      roleModel as unknown as Model<Role>,
    );

    const res = await migration.run(false);

    expect(res.dryRun).toBe(false);
    expect(res.permissionsUpserted).toBe(7);
    expect(permissionModel.updateOne).toHaveBeenCalledTimes(7);

    // Verify sales-head does NOT receive cost or margin permissions by default
    const salesHeadCall = roleUpdateOne.mock.calls.find(
      (call) => call[0].key === String(SystemRole.SALES_HEAD),
    );
    expect(salesHeadCall).toBeDefined();
    const headGrantIds = salesHeadCall![1].$addToSet.permissionIds.$each;
    expect(headGrantIds).toEqual(
      expect.arrayContaining([
        'perm-export',
        'perm-floor',
        'perm-pricing',
        'perm-discount',
        'perm-analytics',
      ]),
    );
    expect(headGrantIds).not.toContain('perm-cost');
    expect(headGrantIds).not.toContain('perm-margin');

    // Verify sales-manager does NOT receive cost, margin, or floor price by default
    const salesManagerCall = roleUpdateOne.mock.calls.find(
      (call) => call[0].key === String(SystemRole.SALES_MANAGER),
    );
    expect(salesManagerCall).toBeDefined();
    const managerGrantIds = salesManagerCall![1].$addToSet.permissionIds.$each;
    expect(managerGrantIds).toEqual(['perm-discount', 'perm-analytics']);
  });
});
