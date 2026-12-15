import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AppModule } from '../../app.module';
import { Permission } from '../../modules/permissions/schemas/permission.schema';
import { Role } from '../../modules/roles/schemas/role.schema';
import { SystemRole } from '../../modules/roles/constants/role.constant';
import { PERMISSION_CATALOG } from '../seed/seeds/permission.seed';
import { DEFAULT_SALES_ROLES } from '../seed/seeds/role.seed';

const NEW_SALES_HIERARCHY_PERMISSION_KEYS: ReadonlySet<string> = new Set([
  'sales_orders.view',
  'sales_orders.edit',
  'sales_orders.export',
  'employees.transfer',
]);

export interface SyncSalesHierarchyMigrationResult {
  permissionsUpserted: number;
  rolesCreated: number;
  rolesUpdated: number;
  dryRun: boolean;
}

export class SyncSalesHierarchyPermissionsMigration {
  private readonly logger = new Logger(
    SyncSalesHierarchyPermissionsMigration.name,
  );

  constructor(
    private readonly permissionModel: Model<Permission>,
    private readonly roleModel: Model<Role>,
  ) {}

  async run(dryRun = false): Promise<SyncSalesHierarchyMigrationResult> {
    this.logger.log(
      `Syncing Sales Hierarchy permissions & roles (dryRun=${String(dryRun)})...`,
    );

    const existingPerms = await this.permissionModel
      .find({}, { key: 1, _id: 1, isActive: 1 })
      .lean()
      .exec();

    const existingKeySet = new Set(existingPerms.map((p) => p.key));
    const pendingKeySet = new Set<string>();
    let permissionsUpserted = 0;

    for (const [moduleName, actions] of Object.entries(PERMISSION_CATALOG)) {
      for (const action of actions) {
        const key = `${moduleName}.${action}`;
        if (existingKeySet.has(key)) {
          continue;
        }
        permissionsUpserted += 1;
        pendingKeySet.add(key);
        if (!dryRun) {
          await this.permissionModel.updateOne(
            { key },
            {
              $setOnInsert: {
                module: moduleName,
                action,
                key,
                isActive: true,
              },
            },
            { upsert: true },
          );
        }
      }
    }

    const activePerms = await this.permissionModel
      .find({ isActive: true })
      .lean()
      .exec();
    const keyToId = new Map<string, Types.ObjectId>();
    for (const p of activePerms) {
      keyToId.set(p.key, p._id);
    }

    let rolesCreated = 0;
    let rolesUpdated = 0;

    for (const roleDef of DEFAULT_SALES_ROLES) {
      const targetKeys =
        roleDef.permissionKeys === 'ALL' ? [] : roleDef.permissionKeys;
      const existingRole = await this.roleModel
        .findOne({ key: roleDef.key })
        .lean()
        .exec();

      if (!existingRole) {
        const baselineIds = targetKeys
          .map((k) => keyToId.get(k))
          .filter((id): id is Types.ObjectId => Boolean(id));
        const hasDryRunPending =
          dryRun &&
          targetKeys.every((k) => keyToId.has(k) || pendingKeySet.has(k));

        if (baselineIds.length > 0 || hasDryRunPending) {
          rolesCreated += 1;
          if (!dryRun && baselineIds.length > 0) {
            await this.roleModel.updateOne(
              { key: roleDef.key },
              {
                $setOnInsert: {
                  key: roleDef.key,
                  name: roleDef.name,
                  description: roleDef.description,
                  isSystemRole: false,
                  isActive: true,
                  permissionIds: baselineIds,
                },
              },
              { upsert: true },
            );
          }
        }
        continue;
      }

      const relevantKeys = targetKeys.filter((k) =>
        NEW_SALES_HIERARCHY_PERMISSION_KEYS.has(k),
      );
      const additiveIds = relevantKeys
        .map((k) => keyToId.get(k))
        .filter((id): id is Types.ObjectId => Boolean(id));

      const heldSet = new Set(
        (existingRole.permissionIds || []).map((id) => id.toString()),
      );
      const missingIds = additiveIds.filter(
        (id) => !heldSet.has(id.toString()),
      );
      const hasPendingNewGrants =
        dryRun && relevantKeys.some((k) => pendingKeySet.has(k));

      if (missingIds.length > 0 || hasPendingNewGrants) {
        rolesUpdated += 1;
        if (!dryRun && missingIds.length > 0) {
          await this.roleModel.updateOne(
            { _id: existingRole._id },
            { $addToSet: { permissionIds: { $each: missingIds } } },
          );
        }
      }
    }

    const superAdminRole = await this.roleModel
      .findOne({ key: SystemRole.SUPER_ADMIN })
      .lean()
      .exec();
    if (superAdminRole) {
      const heldSet = new Set(
        (superAdminRole.permissionIds || []).map((id) => id.toString()),
      );
      const allActiveIds = activePerms.map((p) => p._id);
      const missingSuperAdminIds = allActiveIds.filter(
        (id) => !heldSet.has(id.toString()),
      );
      if (missingSuperAdminIds.length > 0) {
        rolesUpdated += 1;
        if (!dryRun) {
          await this.roleModel.updateOne(
            { _id: superAdminRole._id },
            { $addToSet: { permissionIds: { $each: missingSuperAdminIds } } },
          );
        }
      }
    }

    this.logger.log(
      `Sales hierarchy permission sync complete: permissionsUpserted=${permissionsUpserted}, rolesCreated=${rolesCreated}, rolesUpdated=${rolesUpdated}, dryRun=${String(dryRun)}`,
    );

    return {
      permissionsUpserted,
      rolesCreated,
      rolesUpdated,
      dryRun,
    };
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
    const migration = new SyncSalesHierarchyPermissionsMigration(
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
