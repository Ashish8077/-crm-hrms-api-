import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AppModule } from '../../app.module';
import { Permission } from '../../modules/permissions/schemas/permission.schema';
import { Role } from '../../modules/roles/schemas/role.schema';
import { SystemRole } from '../../modules/roles/constants/role.constant';

const NEW_MODULE_59_PERMISSIONS = [
  {
    module: 'products',
    action: 'export',
    key: 'products.export',
    description: 'Export products catalog CSV',
    isActive: true,
  },
  {
    module: 'products.cost',
    action: 'view',
    key: 'products.cost.view',
    description: 'View product cost price and cost revision history',
    isActive: true,
  },
  {
    module: 'products.margin',
    action: 'view',
    key: 'products.margin.view',
    description: 'View product and catalog gross margin percentages',
    isActive: true,
  },
  {
    module: 'products.floor_price',
    action: 'view',
    key: 'products.floor_price.view',
    description: 'View minimum allowed product floor price',
    isActive: true,
  },
  {
    module: 'products.pricing',
    action: 'manage',
    key: 'products.pricing.manage',
    description: 'Manage dedicated product pricing revisions and slabs',
    isActive: true,
  },
  {
    module: 'products.discount',
    action: 'approve',
    key: 'products.discount.approve',
    description: 'Approve or reject product discount approval requests',
    isActive: true,
  },
  {
    module: 'products.price',
    action: 'override',
    key: 'products.price.override',
    description: 'Override standard manager discount or floor guardrails',
    isActive: true,
  },
  {
    module: 'products.analytics',
    action: 'view',
    key: 'products.analytics.view',
    description: 'Access role-scoped product performance and CPQ analytics',
    isActive: true,
  },
];

export class SyncModule59PermissionsMigration {
  private readonly logger = new Logger(SyncModule59PermissionsMigration.name);

  constructor(
    private readonly permissionModel: Model<Permission>,
    private readonly roleModel: Model<Role>,
  ) {}

  async run(dryRun = false): Promise<{
    permissionsUpserted: number;
    rolesUpdated: number;
    dryRun: boolean;
  }> {
    this.logger.log(
      `Syncing Module 5.9 permissions (dryRun=${String(dryRun)})...`,
    );

    let permissionsUpserted = 0;
    for (const perm of NEW_MODULE_59_PERMISSIONS) {
      const exists = await this.permissionModel
        .findOne({ key: perm.key })
        .lean()
        .exec();
      if (!exists) {
        permissionsUpserted += 1;
        if (!dryRun) {
          await this.permissionModel.updateOne(
            { key: perm.key },
            { $setOnInsert: perm },
            { upsert: true },
          );
        }
      }
    }

    const activePerms = await this.permissionModel
      .find({ isActive: true })
      .lean()
      .exec();
    const keyToId = new Map(activePerms.map((p) => [p.key, p._id]));

    // Additive, idempotent grants via $addToSet so existing custom administrator
    // role permissions are never removed or reset.
    const roleGrants: Array<{ roleKey: string; grantKeys: string[] }> = [
      {
        roleKey: SystemRole.SUPER_ADMIN,
        grantKeys: activePerms.map((p) => p.key),
      },
      {
        roleKey: SystemRole.SALES_HEAD,
        grantKeys: [
          'products.export',
          'products.floor_price.view',
          'products.pricing.manage',
          'products.discount.approve',
          'products.analytics.view',
        ],
      },
      {
        roleKey: SystemRole.SALES_MANAGER,
        grantKeys: ['products.discount.approve', 'products.analytics.view'],
      },
      {
        roleKey: SystemRole.SALES_EXECUTIVE,
        grantKeys: ['products.analytics.view'],
      },
    ];

    let rolesUpdated = 0;
    for (const grant of roleGrants) {
      const ids = grant.grantKeys
        .map((k) => keyToId.get(k))
        .filter((id): id is NonNullable<typeof id> => Boolean(id));
      if (ids.length === 0) continue;

      if (!dryRun) {
        const res = await this.roleModel.updateOne(
          { key: grant.roleKey },
          { $addToSet: { permissionIds: { $each: ids } } },
        );
        if (res.modifiedCount > 0) rolesUpdated += 1;
      } else {
        const role = await this.roleModel
          .findOne({ key: grant.roleKey })
          .lean()
          .exec();
        if (role) rolesUpdated += 1;
      }
    }

    this.logger.log(
      `Module 5.9 permission sync done: permissions=${permissionsUpserted}, roles=${rolesUpdated}, dryRun=${String(dryRun)}`,
    );
    return { permissionsUpserted, rolesUpdated, dryRun };
  }
}

async function bootstrap() {
  const dryRun = process.argv.includes('--dry-run');
  const app = await NestFactory.createApplicationContext(AppModule);
  try {
    const permissionModel = app.get<Model<Permission>>(
      getModelToken(Permission.name),
    );
    const roleModel = app.get<Model<Role>>(getModelToken(Role.name));
    const migration = new SyncModule59PermissionsMigration(
      permissionModel,
      roleModel,
    );
    await migration.run(dryRun);
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  void bootstrap();
}
