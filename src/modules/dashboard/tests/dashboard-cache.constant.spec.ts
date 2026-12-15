import { Types } from 'mongoose';
import { buildDashboardCacheKey } from '../constants/dashboard-cache.constant';
import { DataScope } from '../types/data-scope.types';

describe('buildDashboardCacheKey — Financial Visibility & Scope Cache Isolation', () => {
  it('isolates HR (canViewFinancial=false) from Admin/Finance/SuperAdmin (canViewFinancial=true) even when ownerIds are identical', () => {
    const u1 = new Types.ObjectId();
    const u2 = new Types.ObjectId();

    const adminScope: DataScope = {
      scopeLevel: 'ORGANIZATION',
      ownerIds: [u1, u2],
      callerUserId: u1,
      canViewFinancial: true,
      canAccessHRData: true,
    };

    const hrScope: DataScope = {
      scopeLevel: 'ORGANIZATION',
      ownerIds: [u1, u2],
      callerUserId: u2,
      canViewFinancial: false,
      canAccessHRData: true,
    };

    const adminKey = buildDashboardCacheKey(
      adminScope,
      'sales-dashboard',
      { period: 'month' },
      '3',
    );
    const hrKey = buildDashboardCacheKey(
      hrScope,
      'sales-dashboard',
      { period: 'month' },
      '3',
    );

    expect(adminKey).not.toBe(hrKey);
    expect(adminKey).toContain(':f1:');
    expect(hrKey).toContain(':f0:');
  });

  it('produces identical keys for equivalent authorization + query dimensions regardless of ownerIds array order', () => {
    const a = new Types.ObjectId();
    const b = new Types.ObjectId();

    const k1 = buildDashboardCacheKey(
      {
        scopeLevel: 'TEAM',
        ownerIds: [a, b],
        callerUserId: a,
        canViewFinancial: true,
        canAccessHRData: false,
      },
      'kpis',
      { currency: 'INR', period: 'month' },
      '5',
    );
    const k2 = buildDashboardCacheKey(
      {
        scopeLevel: 'TEAM',
        ownerIds: [b, a],
        callerUserId: a,
        canViewFinancial: true,
        canAccessHRData: false,
      },
      'kpis',
      { period: 'month', currency: 'INR' },
      '5',
    );

    expect(k1).toBe(k2);
  });
});
