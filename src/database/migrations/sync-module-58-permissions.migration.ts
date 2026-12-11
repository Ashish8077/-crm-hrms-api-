import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AppModule } from '../../app.module';
import { Permission } from '../../modules/permissions/schemas/permission.schema';
import { Role } from '../../modules/roles/schemas/role.schema';
import { SystemRole } from '../../modules/roles/constants/role.constant';

const NEW_MODULE_58_PERMISSIONS = [
  { module: 'tasks', action: 'export', key: 'tasks.export', isActive: true },
  { module: 'tasks', action: 'manage', key: 'tasks.manage', isActive: true },
  {
    module: 'activities',
    action: 'export',
    key: 'activities.export',
    isActive: true,
  },
];

export class SyncModule58PermissionsMigration {
  private readonly logger = new Logger(SyncModule58PermissionsMigration.name);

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
      `Syncing Module 5.8 permissions (dryRun=${String(dryRun)})...`,
    );

    let permissionsUpserted = 0;
    for (const perm of NEW_MODULE_58_PERMISSIONS) {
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

    let rolesUpdated = 0;
    const roleGrants: Array<{ roleKey: string; grantKeys: string[] }> = [
      {
        roleKey: SystemRole.SUPER_ADMIN,
        grantKeys: activePerms.map((p) => p.key),
      },
      {
        roleKey: SystemRole.SALES_HEAD,
        grantKeys: ['tasks.export', 'tasks.manage', 'activities.export'],
      },
      {
        roleKey: SystemRole.SALES_MANAGER,
        grantKeys: ['tasks.export', 'activities.export'],
      },
    ];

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
      `Module 5.8 permission sync done: permissions=${permissionsUpserted}, roles=${rolesUpdated}, dryRun=${String(dryRun)}`,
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
    const migration = new SyncModule58PermissionsMigration(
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
