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
   * CRITICAL: an empty array must NEVER result in unrestricted access.
   * Service layer must treat [] as "access nothing" (zero results).
   */
  ownerIds: Types.ObjectId[];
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
