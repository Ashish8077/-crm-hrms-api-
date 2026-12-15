# CRM Unique Index Cutover Runbook (Pre-Cutover & Idempotent Rebuild)

## Purpose
Ensure production MongoDB unique partial indexes match the Mongoose schemas before deploying or cutting over traffic:

1. `users.uq_users_single_active_business_head`
   - Key: `{ isActiveBusinessHead: 1 }`
   - Options: `{ unique: true, partialFilterExpression: { isActiveBusinessHead: true, deletedAt: null } }`
2. `quotations.uidx_quotes_company_number`
   - Key: `{ companyId: 1, quoteNumber: 1, revisionNumber: 1 }`
   - Options: `{ unique: true, partialFilterExpression: { deletedAt: null } }`
   - Replaces legacy indexes on `{ quoteNumber: 1 }` or `{ companyId: 1, quoteNumber: 1 }` that prevented quotation revisions (`v2+`) or soft-deleted quote reuse.
3. `quotations.uidx_quotes_single_latest_revision`
   - Key: `{ rootQuoteId: 1, isLatestRevision: 1 }`
   - Options: `{ unique: true, partialFilterExpression: { isLatestRevision: true, rootQuoteId: { $exists: true, $type: 'objectId' }, deletedAt: null } }`
4. `sales_orders.uidx_sales_orders_company_order_number`
   - Key: `{ companyId: 1, orderNumber: 1 }`
   - Options: `{ unique: true, partialFilterExpression: { deletedAt: null } }`
   - Replaces legacy non-partial `companyId_1_orderNumber_1` unique index so soft-deleted orders (`deletedAt !== null`) do not collide.

---

## Option A — Automated Idempotent NestJS Runner (Recommended)

### 0. Build Compiled Migration Runner
```bash
pnpm run build
```

### 1. Dry Run (Read-Only Pre-Flight Check)
```bash
cross-env NODE_ENV=production node dist/database/migrations/rebuild-crm-unique-indexes.migration.js
```
Verify JSON output shows `"hasConflicts": false`. If `duplicateConflictCount > 0`, deduplicate the conflicting active records before running `--apply`.

### 2. Apply Idempotently
```bash
cross-env NODE_ENV=production node dist/database/migrations/rebuild-crm-unique-indexes.migration.js --apply
```
Running multiple times is safe: aligned indexes report `"action": "UP_TO_DATE"`.

---

## Option B — Direct `mongosh` Cutover Commands (Idempotent)

```javascript
// 1. Pre-flight duplicate checks (all 3 must return 0 docs before index rebuild)
db.users.aggregate([
  { $match: { isActiveBusinessHead: true, deletedAt: null } },
  { $group: { _id: '$isActiveBusinessHead', count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } },
]);

db.quotations.aggregate([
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
]);

db.sales_orders.aggregate([
  { $match: { deletedAt: null } },
  { $group: { _id: { companyId: '$companyId', orderNumber: '$orderNumber' }, count: { $sum: 1 } } },
  { $match: { count: { $gt: 1 } } },
]);

// 2. Rebuild users partial single-Business-Head unique index
db.users.getIndexes().forEach((idx) => {
  if (idx.name === 'uq_users_single_active_business_head' && (!idx.partialFilterExpression || idx.partialFilterExpression.deletedAt !== null)) {
    db.users.dropIndex(idx.name);
  }
});
db.users.createIndex(
  { isActiveBusinessHead: 1 },
  {
    unique: true,
    partialFilterExpression: { isActiveBusinessHead: true, deletedAt: null },
    name: 'uq_users_single_active_business_head',
    background: true,
  },
);

// 3. Rebuild quotations revision-aware partial unique index
db.quotations.getIndexes().forEach((idx) => {
  if (
    idx.name !== '_id_' &&
    idx.unique &&
    (idx.name === 'uidx_quotes_company_number' ||
      JSON.stringify(idx.key) === '{"quoteNumber":1}' ||
      JSON.stringify(idx.key) === '{"companyId":1,"quoteNumber":1}') &&
    JSON.stringify(idx.key) !== '{"companyId":1,"quoteNumber":1,"revisionNumber":1}'
  ) {
    db.quotations.dropIndex(idx.name);
  }
});
db.quotations.createIndex(
  { companyId: 1, quoteNumber: 1, revisionNumber: 1 },
  {
    unique: true,
    partialFilterExpression: { deletedAt: null },
    name: 'uidx_quotes_company_number',
    background: true,
  },
);

// 4. Rebuild sales_orders partial unique index
db.sales_orders.getIndexes().forEach((idx) => {
  if (
    idx.name !== '_id_' &&
    idx.unique &&
    JSON.stringify(idx.key) === '{"companyId":1,"orderNumber":1}' &&
    (!idx.partialFilterExpression || idx.partialFilterExpression.deletedAt !== null)
  ) {
    db.sales_orders.dropIndex(idx.name);
  }
});
db.sales_orders.createIndex(
  { companyId: 1, orderNumber: 1 },
  {
    unique: true,
    partialFilterExpression: { deletedAt: null },
    name: 'uidx_sales_orders_company_order_number',
    background: true,
  },
);
```

---

## Pre-Flight Conflict Remediation & Failure Recovery

1. **Duplicate Conflict Detected (`hasConflicts: true` / E11000):**
   - Never run `--apply` until duplicates across active (`deletedAt: null`) rows are resolved.
   - `users` (`isActiveBusinessHead: true`): verify the intended active Business Head and deactivate/unset `isActiveBusinessHead: false` on stale rows in a maintenance transaction before creating `uq_users_single_active_business_head`.
   - `quotations` (`{ companyId, quoteNumber, revisionNumber }`) or `{ rootQuoteId, isLatestRevision: true }`: confirm only the canonical latest revision retains `isLatestRevision: true` and older duplicates are marked `isLatestRevision: false` or soft-deleted (`deletedAt: new Date()`).
   - `sales_orders` (`{ companyId, orderNumber }`): inspect colliding active orders (`deletedAt: null`) and soft-delete or renumber test/duplicate drafts.
2. **Partial Failure Mid-Run (`--apply` interrupted):**
   - Re-running `rebuild-crm-unique-indexes.migration.ts` in dry-run mode reports `"UP_TO_DATE"` for already-migrated collections and `"CREATE"` / `"DROP_AND_RECREATE"` only for remaining collections. Resolve the reported failure and re-run `--apply`.

---

## Rollback Procedure (If Application Code Rollback Is Needed)

1. Confirm whether the target older release tolerates `partialFilterExpression: { deletedAt: null }` (soft-delete partial unique indexes remain safe for soft deletes, while allowing soft-deleted collisions to stay isolated).
2. Only if an emergency rollback requires reverting to legacy single-index behavior on `sales_orders` or `quotations`:
   - First verify no soft-deleted duplicate `orderNumber` or multi-revision `quoteNumber` records exist before recreating non-partial unique indexes (otherwise legacy unique index creation fails with `E11000`):
```javascript
// Inspect & drop newly added single-latest-revision index if reverting schema version
db.quotations.dropIndex('uidx_quotes_single_latest_revision');
```
   - To recreate previous revision/order index names manually only if required by a rollback branch, drop the new index by name (`dropIndex('uidx_...')`) and re-run `ensureIndexes()` from the checked-out rollback commit.
   - Always re-verify `/api/health/ready` and `db.<collection>.getIndexes()` after rollback.
