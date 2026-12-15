import * as crypto from 'crypto';
import { DataScope, isUnrestrictedOrgScope } from '../types/data-scope.types';

export const DASHBOARD_CACHE_TTLS = {
  KPIS: 300, // 5 min
  FUNNEL: 300, // 5 min
  PERFORMANCE: 600, // 10 min
  ACTIVITIES: 180, // 3 min
  LEADERBOARD: 300, // 5 min
  REP_DASHBOARD: 180, // 3 min
  QUOTA: 300, // 5 min
  DAILY_SUMMARY: 60, // 1 min (near real-time)
  CONVERSION: 600, // 10 min
  FORECAST: 600, // 10 min
  CONTACTS_COMPANIES: 120, // 2 min
  SALES_DASHBOARD: 120, // 2 min
  PRODUCTS_DASHBOARD: 120, // 2 min
} as const;

export const DASHBOARD_DEALS_EPOCH_KEY = 'crm:analytics:deals:epoch';

export function buildDashboardCacheKey(
  scope: DataScope,
  endpoint: string,
  queryParams?: Record<string, unknown>,
  epoch = '0',
): string {
  // 1. Sort ownerIds before hashing and fold in authorization/visibility dimensions
  //    so users with identical ownerIds (e.g. HR vs Super Admin/Finance) NEVER collide.
  const scopeSubject = isUnrestrictedOrgScope(scope)
    ? 'ORG_UNRESTRICTED'
    : scope.ownerIds
        .map((id) => id.toString())
        .sort()
        .join(',') || 'EMPTY_SCOPE';

  const visibilitySignature = [
    `fin=${scope.canViewFinancial ? '1' : '0'}`,
    `hr=${scope.canAccessHRData ? '1' : '0'}`,
    `scope=${scope.scopeLevel}`,
    scopeSubject,
  ].join('|');

  const scopeHash = crypto
    .createHash('sha256')
    .update(visibilitySignature)
    .digest('hex')
    .slice(0, 12);

  // 2. Query hash
  const queryStr = queryParams
    ? Object.keys(queryParams)
        .sort()
        .map((k) => `${k}=${String(queryParams[k])}`)
        .join('&')
    : '';

  const queryHash = crypto
    .createHash('sha256')
    .update(queryStr)
    .digest('hex')
    .slice(0, 8);

  const finFlag = scope.canViewFinancial ? 'f1' : 'f0';
  return `crm:analytics:${scope.scopeLevel}:${finFlag}:${scopeHash}:e${epoch}:${endpoint}:${queryHash}`;
}
