jest.mock('../../app.module', () => ({
  AppModule: class MockAppModule {},
}));

import type { Connection } from 'mongoose';
import { RebuildCrmUniqueIndexesMigration } from './rebuild-crm-unique-indexes.migration';

describe('RebuildCrmUniqueIndexesMigration', () => {
  const buildMockCollection = (
    indexes: unknown[],
    duplicates: unknown[] = [],
  ) => ({
    indexes: jest.fn().mockResolvedValue(indexes),
    aggregate: jest.fn().mockReturnValue({
      toArray: jest.fn().mockResolvedValue(duplicates),
    }),
    dropIndex: jest.fn().mockResolvedValue({}),
    createIndex: jest.fn().mockResolvedValue('created'),
  });

  it('reports DRY_RUN actions accurately without mutating indexes', async () => {
    const usersCol = buildMockCollection([
      { name: '_id_', key: { _id: 1 } },
      {
        name: 'uq_users_single_active_business_head',
        key: { isActiveBusinessHead: 1 },
        unique: true,
        partialFilterExpression: {
          isActiveBusinessHead: true,
          deletedAt: null,
        },
      },
    ]);
    const quotesCol = buildMockCollection([
      { name: '_id_', key: { _id: 1 } },
      {
        name: 'uidx_quotes_company_number',
        key: { companyId: 1, quoteNumber: 1 },
        unique: true,
      },
      {
        name: 'uidx_quotes_single_latest_revision',
        key: { rootQuoteId: 1, isLatestRevision: 1 },
        unique: true,
        partialFilterExpression: {
          isLatestRevision: true,
          rootQuoteId: { $exists: true, $type: 'objectId' },
          deletedAt: null,
        },
      },
    ]);
    const ordersCol = buildMockCollection([
      { name: '_id_', key: { _id: 1 } },
      {
        name: 'companyId_1_orderNumber_1',
        key: { companyId: 1, orderNumber: 1 },
        unique: true,
      },
    ]);

    const connection = {
      collection: jest.fn((name: string) => {
        if (name === 'users') return usersCol;
        if (name === 'quotations') return quotesCol;
        return ordersCol;
      }),
    } as unknown as Connection;

    const migration = new RebuildCrmUniqueIndexesMigration(connection);
    const report = await migration.run({ apply: false });

    expect(report.mode).toBe('DRY_RUN');
    expect(report.hasConflicts).toBe(false);
    expect(report.items).toEqual([
      expect.objectContaining({
        collection: 'users',
        action: 'UP_TO_DATE',
        applied: false,
      }),
      expect.objectContaining({
        collection: 'quotations',
        indexName: 'uidx_quotes_company_number',
        action: 'DROP_AND_RECREATE',
        dropIndexNames: ['uidx_quotes_company_number'],
        applied: false,
      }),
      expect.objectContaining({
        collection: 'quotations',
        indexName: 'uidx_quotes_single_latest_revision',
        action: 'UP_TO_DATE',
        applied: false,
      }),
      expect.objectContaining({
        collection: 'sales_orders',
        action: 'DROP_AND_RECREATE',
        dropIndexNames: ['companyId_1_orderNumber_1'],
        applied: false,
      }),
    ]);
    expect(quotesCol.dropIndex).not.toHaveBeenCalled();
    expect(ordersCol.createIndex).not.toHaveBeenCalled();
  });

  it('drops stale indexes and creates partialFilterExpression unique indexes when apply=true', async () => {
    const usersCol = buildMockCollection([{ name: '_id_', key: { _id: 1 } }]);
    const quotesCol = buildMockCollection([
      { name: '_id_', key: { _id: 1 } },
      {
        name: 'uidx_quotes_company_number',
        key: { companyId: 1, quoteNumber: 1 },
        unique: true,
      },
      {
        name: 'uidx_quotes_single_latest_revision',
        key: { rootQuoteId: 1, isLatestRevision: 1 },
        unique: true,
        partialFilterExpression: {
          isLatestRevision: true,
          rootQuoteId: { $exists: true, $type: 'objectId' },
          deletedAt: null,
        },
      },
    ]);
    const ordersCol = buildMockCollection([
      { name: '_id_', key: { _id: 1 } },
      {
        name: 'companyId_1_orderNumber_1',
        key: { companyId: 1, orderNumber: 1 },
        unique: true,
      },
    ]);

    const connection = {
      collection: jest.fn((name: string) => {
        if (name === 'users') return usersCol;
        if (name === 'quotations') return quotesCol;
        return ordersCol;
      }),
    } as unknown as Connection;

    const migration = new RebuildCrmUniqueIndexesMigration(connection);
    const report = await migration.run({ apply: true });

    expect(report.mode).toBe('APPLIED');
    expect(usersCol.createIndex).toHaveBeenCalledWith(
      { isActiveBusinessHead: 1 },
      expect.objectContaining({
        unique: true,
        partialFilterExpression: {
          isActiveBusinessHead: true,
          deletedAt: null,
        },
        name: 'uq_users_single_active_business_head',
      }),
    );
    expect(quotesCol.dropIndex).toHaveBeenCalledWith(
      'uidx_quotes_company_number',
    );
    expect(quotesCol.createIndex).toHaveBeenCalledWith(
      { companyId: 1, quoteNumber: 1, revisionNumber: 1 },
      expect.objectContaining({
        unique: true,
        partialFilterExpression: { deletedAt: null },
        name: 'uidx_quotes_company_number',
      }),
    );
    expect(ordersCol.dropIndex).toHaveBeenCalledWith(
      'companyId_1_orderNumber_1',
    );
    expect(ordersCol.createIndex).toHaveBeenCalledWith(
      { companyId: 1, orderNumber: 1 },
      expect.objectContaining({
        unique: true,
        partialFilterExpression: { deletedAt: null },
        name: 'uidx_sales_orders_company_order_number',
      }),
    );
  });

  it('aborts apply cleanly if conflicting active duplicates exist', async () => {
    const usersCol = buildMockCollection(
      [{ name: '_id_', key: { _id: 1 } }],
      [{ _id: true, count: 2 }],
    );
    const quotesCol = buildMockCollection([{ name: '_id_', key: { _id: 1 } }]);
    const ordersCol = buildMockCollection([{ name: '_id_', key: { _id: 1 } }]);

    const connection = {
      collection: jest.fn((name: string) => {
        if (name === 'users') return usersCol;
        if (name === 'quotations') return quotesCol;
        return ordersCol;
      }),
    } as unknown as Connection;

    const migration = new RebuildCrmUniqueIndexesMigration(connection);
    await expect(migration.run({ apply: true })).rejects.toThrow(
      /conflicting active duplicate group/,
    );
    expect(usersCol.createIndex).not.toHaveBeenCalled();
  });
});
