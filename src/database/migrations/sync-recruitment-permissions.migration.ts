import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AppModule } from '../../app.module';
import { Permission } from '../../modules/permissions/schemas/permission.schema';
import { CandidateMaster } from '../../modules/recruitment/schemas/candidate-master.schema';
import { Role } from '../../modules/roles/schemas/role.schema';
import { PERMISSION_CATALOG } from '../seed/seeds/permission.seed';
import { DEFAULT_RECRUITMENT_ROLES } from '../seed/seeds/role.seed';

export interface SyncRecruitmentMigrationResult {
  permissionsUpserted: number;
  rolesCreated: number;
  rolesUpdated: number;
  dryRun: boolean;
}

export class SyncRecruitmentPermissionsMigration {
  private readonly logger = new Logger(
    SyncRecruitmentPermissionsMigration.name,
  );

  constructor(
    private readonly permissionModel: Model<Permission>,
    private readonly roleModel: Model<Role>,
    private readonly candidateModel?: Model<CandidateMaster>,
  ) {}

  async run(dryRun = false): Promise<SyncRecruitmentMigrationResult> {
    this.logger.log(
      `Syncing Recruitment permissions & roles (dryRun=${String(dryRun)})...`,
    );

    const existingPerms = await this.permissionModel
      .find({}, { key: 1, _id: 1, isActive: 1 })
      .lean()
      .exec();
    const existingKeySet = new Set(existingPerms.map((p) => p.key));
    let permissionsUpserted = 0;

    for (const [moduleName, actions] of Object.entries(PERMISSION_CATALOG)) {
      for (const action of actions) {
        const key = `${moduleName}.${action}`;
        if (existingKeySet.has(key)) continue;
        permissionsUpserted += 1;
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

    for (const roleDef of DEFAULT_RECRUITMENT_ROLES) {
      const targetKeys =
        roleDef.permissionKeys === 'ALL' ? [] : roleDef.permissionKeys;
      const resolvedIds = targetKeys
        .map((k) => keyToId.get(k))
        .filter((id): id is Types.ObjectId => Boolean(id));

      const existingRole = await this.roleModel
        .findOne({ key: roleDef.key })
        .lean()
        .exec();

      if (!existingRole) {
        rolesCreated += 1;
        if (!dryRun) {
          await this.roleModel.updateOne(
            { key: roleDef.key },
            {
              $setOnInsert: {
                key: roleDef.key,
                name: roleDef.name,
                description: roleDef.description,
                isSystemRole: false,
                isActive: true,
                permissionIds: resolvedIds,
              },
            },
            { upsert: true },
          );
        }
      } else {
        const existingIdSet = new Set(
          (existingRole.permissionIds ?? []).map((id) => id.toString()),
        );
        const recruitmentIds = targetKeys
          .filter((k) => k.startsWith('recruitment.'))
          .map((k) => keyToId.get(k))
          .filter(
            (id): id is Types.ObjectId =>
              Boolean(id) && !existingIdSet.has(id!.toString()),
          );

        if (recruitmentIds.length > 0) {
          rolesUpdated += 1;
          if (!dryRun) {
            await this.roleModel.updateOne(
              { _id: existingRole._id },
              { $addToSet: { permissionIds: { $each: recruitmentIds } } },
            );
          }
        }
      }
    }

    if (!dryRun && this.candidateModel) {
      try {
        const existingIndexes = await this.candidateModel.collection.indexes();
        const mobileIdx = existingIndexes.find(
          (idx) => idx.name === 'uq_rec_candidates_mobile_active',
        );
        const pfe = mobileIdx?.partialFilterExpression;
        if (mobileIdx && !pfe?.mobile) {
          this.logger.log(
            'Updating partial unique index uq_rec_candidates_mobile_active to support optional null mobiles...',
          );
          await this.candidateModel.collection.dropIndex(
            'uq_rec_candidates_mobile_active',
          );
        }
        await this.candidateModel.syncIndexes();
      } catch (idxErr) {
        this.logger.warn(
          `Index check skipped: ${
            idxErr instanceof Error ? idxErr.message : String(idxErr)
          }`,
        );
      }
    }

    return { permissionsUpserted, rolesCreated, rolesUpdated, dryRun };
  }
}

async function runCli() {
  const dryRun = process.argv.includes('--dry-run');
  const app = await NestFactory.createApplicationContext(AppModule);
  try {
    const permModel = app.get<Model<Permission>>(
      getModelToken(Permission.name),
    );
    const roleModel = app.get<Model<Role>>(getModelToken(Role.name));
    const candModel = app.get<Model<CandidateMaster>>(
      getModelToken(CandidateMaster.name),
    );
    const migration = new SyncRecruitmentPermissionsMigration(
      permModel,
      roleModel,
      candModel,
    );
    const res = await migration.run(dryRun);
    console.log('SyncRecruitmentPermissionsMigration result:', res);
    await app.close();
    process.exit(0);
  } catch (err) {
    console.error(err);
    await app.close();
    process.exit(1);
  }
}

if (require.main === module) {
  void runCli();
}
