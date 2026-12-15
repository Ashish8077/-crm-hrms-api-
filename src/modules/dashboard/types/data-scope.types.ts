import { Types } from 'mongoose';

/**
 * SELF               — only the caller's own records
 * TEAM               — manager + direct/indirect reporting subtree
 * SALES_DEPARTMENT   — Sales Head + strict reporting subtree (isolated from peer Sales Heads)
 * SALES_ORGANIZATION — Business Head + complete authorized Sales Organization subtree
 * ORGANIZATION       — all active users (Super Admin, Admin, Finance, HR)
 */
export type ScopeLevel =
  'SELF' | 'TEAM' | 'SALES_DEPARTMENT' | 'SALES_ORGANIZATION' | 'ORGANIZATION';

export interface DataScope {
  scopeLevel: ScopeLevel;
  /**
   * Resolved list of userId values whose records the caller may access.
   * CRITICAL: an empty array must NEVER result in unrestricted access
   * unless `isOrganizationUnrestricted` is explicitly true for an authorized
   * ORGANIZATION-level caller.
   */
  ownerIds: Types.ObjectId[];
  /**
   * Explicit marker set by DataScopeService only for authorized ORGANIZATION-level
   * callers so read/analytics queries can skip loading and filtering thousands of
   * User IDs while preserving empty-ownerIds fail-closed semantics everywhere else.
   */
  isOrganizationUnrestricted?: boolean;
  callerUserId: Types.ObjectId;
  /**
   * Whether the caller may read financial/payroll data.
   * HR roles have this set to false for sales-financial data.
   * Sales roles have this set to false for HR-payroll data.
   */
  canViewFinancial: boolean;
  /**
   * Sales Head and above may access HR-side employee reporting info
   * only when this flag is true (set by Super Admin via RBAC).
   * Default: false for all non-HR, non-Admin roles.
   */
  canAccessHRData?: boolean;
}

export function isUnrestrictedOrgScope(scope?: DataScope): boolean {
  return Boolean(
    scope &&
    scope.scopeLevel === 'ORGANIZATION' &&
    scope.isOrganizationUnrestricted === true,
  );
}

/**
 * Builds the MongoDB ownership filter for CRM records (`Lead`, `Deal`, `Contact`, `Company`, `Quotation`).
 * Always fails closed (`ownerId: { $in: [] }`) if `ownerIds` is empty without explicit
 * `isOrganizationUnrestricted: true`.
 */
export function buildCrmRecordScopeCondition(
  scope?: DataScope,
): Record<string, unknown> {
  if (!scope) {
    return {};
  }

  if (isUnrestrictedOrgScope(scope)) {
    return {};
  }

  if (scope.ownerIds.length === 0) {
    return { ownerId: { $in: [] } };
  }

  if (scope.scopeLevel === 'ORGANIZATION') {
    return {
      $or: [{ ownerId: { $in: scope.ownerIds } }, { ownerId: null }],
    };
  }

  return {
    $or: [
      { ownerId: { $in: scope.ownerIds } },
      { ownerId: null, createdBy: { $in: scope.ownerIds } },
    ],
  };
}

/**
 * Builds a single-field `{ [field]: { $in: scope.ownerIds } }` filter when restricted,
 * or `{}` for an explicitly unrestricted ORGANIZATION scope.
 */
export function buildOwnerIdScopeFilter(
  scope: DataScope,
  field: string = 'ownerId',
): Record<string, unknown> {
  if (isUnrestrictedOrgScope(scope)) {
    return {};
  }

  if (scope.ownerIds.length === 0) {
    return { [field]: { $in: [] } };
  }

  return { [field]: { $in: scope.ownerIds } };
}

export function extractScopeRefIdString(value: unknown): string | null {
  if (!value) {
    return null;
  }
  if (typeof value === 'string') {
    return value;
  }
  if (value instanceof Types.ObjectId) {
    return value.toHexString();
  }
  if (typeof value === 'object' && '_id' in value) {
    return extractScopeRefIdString((value as { _id?: unknown })._id);
  }
  return null;
}

export type ScopeRefValue =
  Types.ObjectId | string | { _id?: Types.ObjectId | string | null } | null;

export function isCrmRecordInScope(
  record: {
    ownerId?: ScopeRefValue;
    createdBy?: ScopeRefValue;
  },
  scope: DataScope,
): boolean {
  if (isUnrestrictedOrgScope(scope)) {
    return true;
  }

  if (scope.ownerIds.length === 0) {
    return false;
  }

  const ownerStr = extractScopeRefIdString(record.ownerId);
  const createdByStr = extractScopeRefIdString(record.createdBy);

  if (scope.scopeLevel === 'ORGANIZATION') {
    if (!ownerStr) return true;
    return scope.ownerIds.some((id) => id.toString() === ownerStr);
  }

  if (ownerStr) {
    return scope.ownerIds.some((id) => id.toString() === ownerStr);
  }

  return Boolean(
    createdByStr && scope.ownerIds.some((id) => id.toString() === createdByStr),
  );
}

export function isOwnerIdAllowedInScope(
  targetOwnerId: Types.ObjectId,
  scope: DataScope,
): boolean {
  if (isUnrestrictedOrgScope(scope)) {
    return true;
  }

  if (scope.ownerIds.length === 0) {
    return false;
  }

  const targetStr = targetOwnerId.toString();
  return scope.ownerIds.some((id) => id.toString() === targetStr);
}
