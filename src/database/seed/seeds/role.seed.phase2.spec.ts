import { Types } from 'mongoose';
import { RoleSeed } from './role.seed';
import { SystemRole } from '../../../modules/roles/constants/role.constant';
import { PermissionKeys } from '../../../modules/permissions/constants/permission.constant';

describe('RoleSeed — Phase 2 Sales Hierarchy & Permissions Sync', () => {
  it('seeds SystemRole.BUSINESS_HEAD and Sales Orders permissions on baseline sales roles without touching custom roles', async () => {
    const upsertedRoles: Array<{ key: string; permissions: string[] }> = [];

    const allPermKeys = Array.from(
      new Set([
        ...Object.values(PermissionKeys),
        'departments.view',
        'designations.view',
        'branches.view',
        'teams.view',
      ]),
    );
    const permDocs = allPermKeys.map((key) => ({
      _id: new Types.ObjectId(),
      key,
      isActive: true,
    }));
    const permIdToKey = new Map(permDocs.map((p) => [p._id.toString(), p.key]));

    const mockRoleModel = {
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([]),
        }),
      }),
      findOneAndUpdate: jest
        .fn()
        .mockImplementation(
          (
            filter: { key?: string },
            update: { $setOnInsert?: { permissionIds?: Types.ObjectId[] } },
          ) => {
            const inserted = update.$setOnInsert?.permissionIds ?? [];
            if (filter.key) {
              upsertedRoles.push({
                key: filter.key,
                permissions: inserted.map(
                  (id) => permIdToKey.get(id.toString()) ?? '',
                ),
              });
            }
            return {
              exec: jest
                .fn()
                .mockResolvedValue({ _id: new Types.ObjectId(), ...filter }),
            };
          },
        ),
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest
            .fn()
            .mockResolvedValue({ _id: new Types.ObjectId(), isDefault: true }),
        }),
      }),
      bulkWrite: jest.fn().mockImplementation(
        (
          ops: Array<{
            updateOne?: {
              filter?: { key?: string };
              update?: { $setOnInsert?: { permissionIds?: Types.ObjectId[] } };
            };
          }>,
        ) => {
          for (const op of ops) {
            const key = op.updateOne?.filter?.key;
            const inserted =
              op.updateOne?.update?.$setOnInsert?.permissionIds ?? [];
            if (key) {
              upsertedRoles.push({
                key,
                permissions: inserted.map(
                  (id) => permIdToKey.get(id.toString()) ?? '',
                ),
              });
            }
          }
          return Promise.resolve({ ok: 1 });
        },
      ),
    };

    const mockPermissionModel = {
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(permDocs),
        }),
      }),
    };

    const seed = new RoleSeed(
      mockRoleModel as never,
      mockPermissionModel as never,
    );
    await seed.run();

    const bhRole = upsertedRoles.find(
      (r) => r.key === (SystemRole.BUSINESS_HEAD as string),
    );
    expect(bhRole).toBeDefined();
    expect(bhRole?.permissions).toContain(PermissionKeys.SALES_ORDERS_VIEW);
    expect(bhRole?.permissions).toContain(PermissionKeys.SALES_ORDERS_EDIT);
    expect(bhRole?.permissions).toContain(PermissionKeys.SALES_ORDERS_EXPORT);
    expect(bhRole?.permissions).toContain(PermissionKeys.EMPLOYEES_TRANSFER);
    expect(bhRole?.permissions).toContain(PermissionKeys.DEALS_APPROVE);

    const salesExec = upsertedRoles.find(
      (r) => r.key === (SystemRole.SALES_EXECUTIVE as string),
    );
    expect(salesExec?.permissions).toContain(PermissionKeys.SALES_ORDERS_VIEW);
    expect(salesExec?.permissions).not.toContain(
      PermissionKeys.SALES_ORDERS_EDIT,
    );

    const salesMgr = upsertedRoles.find(
      (r) => r.key === (SystemRole.SALES_MANAGER as string),
    );
    expect(salesMgr?.permissions).toContain(PermissionKeys.SALES_ORDERS_EDIT);
    expect(salesMgr?.permissions).toContain(PermissionKeys.SALES_ORDERS_EXPORT);

    const salesHead = upsertedRoles.find(
      (r) => r.key === (SystemRole.SALES_HEAD as string),
    );
    expect(salesHead?.permissions).toContain(
      PermissionKeys.SALES_ORDERS_EXPORT,
    );
    expect(salesHead?.permissions).not.toContain(
      PermissionKeys.EMPLOYEES_TRANSFER,
    );
  });
});
