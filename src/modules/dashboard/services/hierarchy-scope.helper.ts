import { Types } from 'mongoose';
import { DataScope } from '../types/data-scope.types';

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
    ownerId?: Types.ObjectId | string | null;
    assignedTo?: Types.ObjectId | string | null;
    createdBy?: Types.ObjectId | string | null;
    performedBy?: Types.ObjectId | string | null;
  } | null,
  scope: DataScope,
  options: {
    allowUnassignedForOrg?: boolean;
    fallbackToCreator?: boolean;
  } = {},
): boolean {
  if (!entity || scope.ownerIds.length === 0) {
    return false;
  }

  const { allowUnassignedForOrg = true, fallbackToCreator = true } = options;

  if (scope.scopeLevel === 'ORGANIZATION' && allowUnassignedForOrg) {
    return true;
  }

  const ownerSet = new Set(scope.ownerIds.map((id) => id.toString()));

  const primaryOwner =
    entity.ownerId ?? entity.assignedTo ?? entity.performedBy ?? null;
  if (primaryOwner) {
    return ownerSet.has(primaryOwner.toString());
  }

  if (fallbackToCreator && entity.createdBy) {
    return ownerSet.has(entity.createdBy.toString());
  }

  return false;
}
