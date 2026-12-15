import {
  DataScope,
  ScopeRefValue,
  extractScopeRefIdString,
  isUnrestrictedOrgScope,
} from '../types/data-scope.types';

export interface OwnerScopeFilterOptions {
  ownerField?: string;
  creatorField?: string | null;
  additionalOwnerFields?: string[];
  includeDeletedFilter?: boolean;
  allowUnassignedForOrg?: boolean;
}

/**
 * Builds a deterministic, fail-closed MongoDB filter enforcing DataScope.
 * Empty `scope.ownerIds` always evaluates to `{ [ownerField]: { $in: [] } }` (zero matches).
 */
export function buildOwnerScopeFilter(
  scope: DataScope,
  options: OwnerScopeFilterOptions = {},
): Record<string, unknown> {
  const {
    ownerField = 'ownerId',
    creatorField = 'createdBy',
    additionalOwnerFields = [],
    includeDeletedFilter = true,
    allowUnassignedForOrg = true,
  } = options;

  const baseFilter: Record<string, unknown> = includeDeletedFilter
    ? { deletedAt: null }
    : {};

  if (isUnrestrictedOrgScope(scope)) {
    return baseFilter;
  }

  if (scope.ownerIds.length === 0) {
    return { ...baseFilter, [ownerField]: { $in: [] } };
  }

  if (scope.scopeLevel === 'ORGANIZATION') {
    if (allowUnassignedForOrg) {
      return baseFilter;
    }
    return {
      ...baseFilter,
      [ownerField]: { $in: scope.ownerIds },
    };
  }

  const orClauses: Record<string, unknown>[] = [
    { [ownerField]: { $in: scope.ownerIds } },
  ];

  if (creatorField) {
    orClauses.push({
      [ownerField]: null,
      [creatorField]: { $in: scope.ownerIds },
    });
  }

  for (const field of additionalOwnerFields) {
    orClauses.push({ [field]: { $in: scope.ownerIds } });
  }

  return orClauses.length === 1
    ? { ...baseFilter, ...orClauses[0] }
    : { ...baseFilter, $or: orClauses };
}

/**
 * Checks whether an individual entity record falls inside the caller's resolved DataScope.
 * Defaults to FAIL-CLOSED when ownership cannot be proven.
 */
export function isEntityWithinDataScope(
  entity: {
    ownerId?: ScopeRefValue;
    assignedTo?: ScopeRefValue;
    createdBy?: ScopeRefValue;
    performedBy?: ScopeRefValue;
  } | null,
  scope: DataScope,
  options: {
    allowUnassignedForOrg?: boolean;
    fallbackToCreator?: boolean;
  } = {},
): boolean {
  if (!entity) {
    return false;
  }

  const { allowUnassignedForOrg = true, fallbackToCreator = true } = options;

  if (isUnrestrictedOrgScope(scope) && allowUnassignedForOrg) {
    return true;
  }

  if (scope.ownerIds.length === 0) {
    return false;
  }

  if (scope.scopeLevel === 'ORGANIZATION' && allowUnassignedForOrg) {
    return true;
  }

  const ownerSet = new Set(scope.ownerIds.map((id) => id.toString()));

  const primaryOwner = extractScopeRefIdString(
    entity.ownerId ?? entity.assignedTo ?? entity.performedBy ?? null,
  );
  if (primaryOwner) {
    return ownerSet.has(primaryOwner);
  }

  const creatorId = fallbackToCreator
    ? extractScopeRefIdString(entity.createdBy)
    : null;
  if (creatorId) {
    return ownerSet.has(creatorId);
  }

  return false;
}
