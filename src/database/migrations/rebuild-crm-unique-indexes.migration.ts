import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { AppModule } from '../../app.module';

interface MongoIndexInfo {
  name?: string;
  key?: Record<string, unknown>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
}

export interface IndexSyncPlanItem {
  collection: 'users' | 'quotations' | 'sales_orders';
  indexName: string;
  action: 'UP_TO_DATE' | 'CREATE' | 'DROP_AND_RECREATE';
  dropIndexNames: string[];
  duplicateConflictCount: number;
  applied: boolean;
}

export interface RebuildCrmUniqueIndexesReport {
  mode: 'DRY_RUN' | 'APPLIED';
  executedAt: string;
  items: IndexSyncPlanItem[];
  hasConflicts: boolean;
}

function stableEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    a === null ||
    b === null
  ) {
    return false;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).sort();
  const keysB = Object.keys(objB).sort();
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (k, idx) => k === keysB[idx] && stableEquals(objA[k], objB[k]),
  );
}

interface TargetIndexSpec {
  collection: 'users' | 'quotations' | 'sales_orders';
  name: string;
  key: Record<string, 1 | -1>;
  partialFilterExpression: Record<string, unknown>;
  legacyDropKeys: Array<Record<string, unknown>>;
  duplicatePipeline: Array<Record<string, unknown>>;
}

const TARGET_INDEXES: readonly TargetIndexSpec[] = [
  {
    collection: 'users',
    name: 'uq_users_single_active_business_head',
    key: { isActiveBusinessHead: 1 },
    partialFilterExpression: { isActiveBusinessHead: true, deletedAt: null },
    legacyDropKeys: [{ isActiveBusinessHead: 1 }],
    duplicatePipeline: [
      { $match: { isActiveBusinessHead: true, deletedAt: null } },
      { $group: { _id: '$isActiveBusinessHead', count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
    ],
  },
  {
    collection: 'quotations',
    name: 'uidx_quotes_company_number',
    key: { companyId: 1, quoteNumber: 1, revisionNumber: 1 },
    partialFilterExpression: { deletedAt: null },
    legacyDropKeys: [
      { quoteNumber: 1 },
      { companyId: 1, quoteNumber: 1 },
      { companyId: 1, quoteNumber: 1, revisionNumber: 1 },
    ],
    duplicatePipeline: [
      { $match: { deletedAt: null } },
      {
        $group: {
          _id: {
            companyId: '$companyId',
            quoteNumber: '$quoteNumber',
            revisionNumber: '$revisionNumber',
          },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ],
  },
  {
    collection: 'quotations',
    name: 'uidx_quotes_single_latest_revision',
    key: { rootQuoteId: 1, isLatestRevision: 1 },
    partialFilterExpression: {
      isLatestRevision: true,
      rootQuoteId: { $exists: true, $type: 'objectId' },
      deletedAt: null,
    },
    legacyDropKeys: [{ rootQuoteId: 1, isLatestRevision: 1 }],
    duplicatePipeline: [
      {
        $match: {
          isLatestRevision: true,
          rootQuoteId: { $exists: true, $type: 'objectId' },
          deletedAt: null,
        },
      },
      {
        $group: {
          _id: {
            rootQuoteId: '$rootQuoteId',
            isLatestRevision: '$isLatestRevision',
          },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ],
  },
  {
    collection: 'sales_orders',
    name: 'uidx_sales_orders_company_order_number',
    key: { companyId: 1, orderNumber: 1 },
    partialFilterExpression: { deletedAt: null },
    legacyDropKeys: [{ orderNumber: 1 }, { companyId: 1, orderNumber: 1 }],
    duplicatePipeline: [
      { $match: { deletedAt: null } },
      {
        $group: {
          _id: { companyId: '$companyId', orderNumber: '$orderNumber' },
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
    ],
  },
];

export class RebuildCrmUniqueIndexesMigration {
  private readonly logger = new Logger(RebuildCrmUniqueIndexesMigration.name);

  constructor(private readonly connection: Connection) {}

  async run(options?: {
    apply?: boolean;
  }): Promise<RebuildCrmUniqueIndexesReport> {
    const apply = Boolean(options?.apply);
    const items: IndexSyncPlanItem[] = [];
    let hasConflicts = false;

    for (const spec of TARGET_INDEXES) {
      const col = this.connection.collection(spec.collection);
      const existing = (await col.indexes()) as MongoIndexInfo[];

      const duplicates = await col.aggregate(spec.duplicatePipeline).toArray();
      const duplicateConflictCount = duplicates.length;
      if (duplicateConflictCount > 0) {
        hasConflicts = true;
      }

      const exactMatch = existing.find(
        (idx) =>
          idx.name === spec.name &&
          idx.unique === true &&
          stableEquals(idx.key, spec.key) &&
          stableEquals(
            idx.partialFilterExpression,
            spec.partialFilterExpression,
          ),
      );

      const staleIndexes = existing.filter((idx) => {
        if (!idx.name || idx.name === '_id_') return false;
        if (exactMatch && idx.name === exactMatch.name) return false;
        if (idx.name === spec.name) return true;
        return (
          Boolean(idx.unique) &&
          spec.legacyDropKeys.some((legacyKey) =>
            stableEquals(idx.key, legacyKey),
          )
        );
      });

      const dropIndexNames = staleIndexes
        .map((i) => i.name)
        .filter((name): name is string => Boolean(name));

      const action: IndexSyncPlanItem['action'] = exactMatch
        ? dropIndexNames.length > 0
          ? 'DROP_AND_RECREATE'
          : 'UP_TO_DATE'
        : dropIndexNames.length > 0
          ? 'DROP_AND_RECREATE'
          : 'CREATE';

      let applied = false;
      if (apply && action !== 'UP_TO_DATE') {
        if (duplicateConflictCount > 0) {
          throw new Error(
            `Cannot rebuild unique index ${spec.collection}.${spec.name}: ${duplicateConflictCount} conflicting active duplicate group(s) exist.`,
          );
        }

        for (const dropName of dropIndexNames) {
          this.logger.log(
            `Dropping stale index ${spec.collection}.${dropName}`,
          );
          await col.dropIndex(dropName);
        }

        if (!exactMatch) {
          this.logger.log(
            `Creating partial unique index ${spec.collection}.${spec.name}`,
          );
          await col.createIndex(spec.key, {
            unique: true,
            partialFilterExpression: spec.partialFilterExpression,
            name: spec.name,
            background: true,
          });
        }
        applied = true;
      }

      items.push({
        collection: spec.collection,
        indexName: spec.name,
        action,
        dropIndexNames,
        duplicateConflictCount,
        applied,
      });
    }

    return {
      mode: apply ? 'APPLIED' : 'DRY_RUN',
      executedAt: new Date().toISOString(),
      items,
      hasConflicts,
    };
  }
}

async function bootstrap() {
  const logger = new Logger('RebuildCrmUniqueIndexesRunner');
  const apply = process.argv.includes('--apply');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const connection = app.get<Connection>(getConnectionToken());
    const migration = new RebuildCrmUniqueIndexesMigration(connection);
    const report = await migration.run({ apply });
    console.log(JSON.stringify(report, null, 2));
    await app.close();
    process.exit(report.hasConflicts && !apply ? 1 : 0);
  } catch (err) {
    logger.error('CRM unique index rebuild migration failed', err);
    await app.close();
    process.exit(1);
  }
}

if (require.main === module) {
  bootstrap().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
