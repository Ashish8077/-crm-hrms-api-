jest.mock('../../app.module', () => ({
  AppModule: class AppModule {},
}));

import { Model, Types } from 'mongoose';
import { Permission } from '../../modules/permissions/schemas/permission.schema';
import { Role } from '../../modules/roles/schemas/role.schema';
import { SystemRole } from '../../modules/roles/constants/role.constant';
import { SyncSalesHierarchyPermissionsMigration } from './sync-sales-hierarchy-permissions.migration';
import { DEFAULT_SALES_ROLES } from '../seed/seeds/role.seed';

describe('SyncSalesHierarchyPermissionsMigration', () => {
  function createMocks(options?: {
    missingPermKeys?: string[];
    includeBusinessHeadRole?: boolean;
  }) {
    const missingSet = new Set(options?.missingPermKeys ?? []);
    const allPermKeys = Array.from(
      new Set([
        ...DEFAULT_SALES_ROLES.flatMap((r) =>
          r.permissionKeys === 'ALL' ? [] : r.permissionKeys,
        ),
        'sales_orders.view',
        'sales_orders.edit',
        'sales_orders.export',
        'employees.transfer',
      ]),
    );

    const dbPerms = allPermKeys
      .filter((k) => !missingSet.has(k))
      .map((key) => ({ _id: new Types.ObjectId(), key, isActive: true }));

    const permIdByKey = new Map(dbPerms.map((p) => [p.key, p._id]));
    const leadViewId = permIdByKey.get('leads.view') ?? new Types.ObjectId();

    const existingRoles: Record<
      string,
      { _id: Types.ObjectId; key: string; permissionIds: Types.ObjectId[] }
    > = {
      [SystemRole.SUPER_ADMIN]: {
        _id: new Types.ObjectId(),
        key: SystemRole.SUPER_ADMIN,
        permissionIds: [leadViewId],
      },
      [SystemRole.SALES_HEAD]: {
        _id: new Types.ObjectId(),
        key: SystemRole.SALES_HEAD,
        permissionIds: [leadViewId],
      },
      [SystemRole.SALES_MANAGER]: {
        _id: new Types.ObjectId(),
        key: SystemRole.SALES_MANAGER,
        permissionIds: [leadViewId],
      },
      [SystemRole.SALES_EXECUTIVE]: {
        _id: new Types.ObjectId(),
        key: SystemRole.SALES_EXECUTIVE,
        permissionIds: [leadViewId],
      },
    };

    if (options?.includeBusinessHeadRole) {
      existingRoles[SystemRole.BUSINESS_HEAD] = {
        _id: new Types.ObjectId(),
        key: SystemRole.BUSINESS_HEAD,
        permissionIds: [leadViewId],
      };
    }

    const permissionModel = {
      find: jest.fn(() => ({
        lean: () => ({
          exec: () => Promise.resolve(dbPerms),
        }),
      })),
      updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
    };

    const roleUpdateOne = jest.fn<
      Promise<{ modifiedCount: number }>,
      [Record<string, unknown>, Record<string, unknown>]
    >(() => Promise.resolve({ modifiedCount: 1 }));

    const roleModel = {
      findOne: jest.fn(({ key }: { key: string }) => ({
        lean: () => ({
          exec: () => Promise.resolve(existingRoles[key] ?? null),
        }),
      })),
      updateOne: roleUpdateOne,
    };

    return {
      permissionModel,
      roleModel,
      roleUpdateOne,
      permIdByKey,
      existingRoles,
    };
  }

  it('supports dry-run without mutating permissions or roles', async () => {
    const { permissionModel, roleModel } = createMocks({
      missingPermKeys: ['sales_orders.view', 'employees.transfer'],
      includeBusinessHeadRole: false,
    });
    const migration = new SyncSalesHierarchyPermissionsMigration(
      permissionModel as unknown as Model<Permission>,
      roleModel as unknown as Model<Role>,
    );

    const res = await migration.run(true);

    expect(res.dryRun).toBe(true);
    expect(res.permissionsUpserted).toBeGreaterThanOrEqual(2);
    expect(res.rolesCreated).toBe(1);
    expect(res.rolesUpdated).toBe(4);
    expect(permissionModel.updateOne).not.toHaveBeenCalled();
    expect(roleModel.updateOne).not.toHaveBeenCalled();
  });

  it('creates missing business-head role via $setOnInsert and grants sales_orders permissions via $addToSet on existing sales roles', async () => {
    const {
      permissionModel,
      roleModel,
      roleUpdateOne,
      permIdByKey,
      existingRoles,
    } = createMocks({
      missingPermKeys: [],
      includeBusinessHeadRole: false,
    });
    const migration = new SyncSalesHierarchyPermissionsMigration(
      permissionModel as unknown as Model<Permission>,
      roleModel as unknown as Model<Role>,
    );

    const res = await migration.run(false);

    expect(res.dryRun).toBe(false);
    expect(res.rolesCreated).toBe(1);
    expect(res.rolesUpdated).toBe(4);

    const bhCall = roleUpdateOne.mock.calls.find(
      (call) =>
        (call[0] as { key?: string }).key ===
        (SystemRole.BUSINESS_HEAD as string),
    );
    expect(bhCall).toBeDefined();
    expect(
      (bhCall?.[1] as { $setOnInsert?: { isSystemRole?: boolean } })
        .$setOnInsert?.isSystemRole,
    ).toBe(false);

    const execCall = roleUpdateOne.mock.calls.find(
      (call) =>
        (call[0] as { _id?: Types.ObjectId })._id?.toString() ===
        existingRoles[SystemRole.SALES_EXECUTIVE]._id.toString(),
    );
    expect(execCall).toBeDefined();
    const addedExecIds = (
      execCall?.[1] as {
        $addToSet: { permissionIds: { $each: Types.ObjectId[] } };
      }
    ).$addToSet.permissionIds.$each.map((id) => id.toString());
    expect(addedExecIds).toContain(
      permIdByKey.get('sales_orders.view')?.toString(),
    );
    expect(addedExecIds).not.toContain(
      permIdByKey.get('sales_orders.edit')?.toString(),
    );
  });
});
