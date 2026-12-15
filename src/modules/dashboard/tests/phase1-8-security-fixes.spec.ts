import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { Response } from 'express';
import { Types } from 'mongoose';
import { DealStatus } from '../../deals/constants/deal-status.constant';
import { DealStage } from '../../deals/constants/deal-stage.constant';
import { EmploymentStatus } from '../../employees/constants/employee.constant';
import { UserStatus } from '../../users/constants/user-status.constant';
import { DashboardService } from '../dashboard.service';
import { LeaderboardSortBy } from '../dto/leaderboard-query.dto';
import { PerformanceGranularity } from '../dto/performance-query.dto';
import { SalesQuotaRepository } from '../repositories/sales-quota.repository';
import { ActivityAnalyticsService } from '../services/activity-analytics.service';
import { DealAnalyticsService } from '../services/deal-analytics.service';
import { ExportService } from '../services/export.service';
import { QuotaService } from '../services/quota.service';
import type { DataScope } from '../types/data-scope.types';

describe('Phase 1.8 — Analytics, Quota, Export, Custom Reports & Rep API Security Fixes', () => {
  const userA = new Types.ObjectId();
  const userB = new Types.ObjectId();

  const restrictedHrScope: DataScope = {
    scopeLevel: 'ORGANIZATION',
    ownerIds: [userA, userB],
    callerUserId: userA,
    canViewFinancial: false,
    canAccessHRData: true,
  };

  const privilegedScope: DataScope = {
    scopeLevel: 'ORGANIZATION',
    isOrganizationUnrestricted: true,
    ownerIds: [userA, userB],
    callerUserId: userA,
    canViewFinancial: true,
    canAccessHRData: false,
  };

  it('SalesQuotaRepository.findByUsersAndPeriod enforces explicit { month: null } for annual lookups', async () => {
    const exec = jest.fn().mockResolvedValue([]);
    const lean = jest.fn().mockReturnValue({ exec });
    const find = jest.fn().mockReturnValue({ lean });
    const repo = new SalesQuotaRepository({ find } as never);

    await repo.findByUsersAndPeriod([userA], 2026, null, 'USD');
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        year: 2026,
        month: null,
        currency: 'USD',
        deletedAt: null,
      }),
    );

    await repo.findByUsersAndPeriod([userA], 2026, 5, 'INR');
    expect(find).toHaveBeenLastCalledWith(
      expect.objectContaining({
        year: 2026,
        month: 5,
        currency: 'INR',
      }),
    );
  });

  it('ExportService sets X-Row-Count BEFORE writing CSV body bytes so Express never throws ERR_HTTP_HEADERS_SENT', async () => {
    const doc = { firstName: '=EVIL()', email: 'a@test.com' };
    const asyncCursor = {
      async *[Symbol.asyncIterator]() {
        await Promise.resolve();
        yield doc;
      },
    };
    const leadModel = {
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(1) }),
      find: jest.fn().mockReturnValue({
        select: () => ({
          limit: () => ({
            lean: () => ({ cursor: () => asyncCursor }),
          }),
        }),
      }),
    };
    const emptyModel = {
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
      find: jest.fn(),
    };
    const exportService = new ExportService(
      leadModel as never,
      emptyModel as never,
      emptyModel as never,
      emptyModel as never,
    );

    let headersSent = false;
    const headers: Record<string, string> = {};
    const chunks: string[] = [];
    const res = {
      get headersSent() {
        return headersSent;
      },
      setHeader: jest.fn((k: string, v: string) => {
        if (headersSent) {
          throw new Error('ERR_HTTP_HEADERS_SENT');
        }
        headers[k] = v;
      }),
      write: jest.fn((chunk: string) => {
        headersSent = true;
        chunks.push(chunk);
        return true;
      }),
      end: jest.fn(),
    } as unknown as Response;

    await exportService.exportReport(
      privilegedScope,
      { entity: 'leads', format: 'csv', fields: ['firstName', 'email'] },
      res,
    );

    expect(headers['X-Row-Count']).toBe('1');
    expect(chunks.join('')).toContain('\t=EVIL()');
  });

  it('QuotaService.getQuotaComparison redacts attainmentPercent to null when canViewFinancial is false', async () => {
    const quotaRepo = {
      findByUsersAndPeriod: jest.fn().mockResolvedValue([
        {
          userId: userA,
          year: 2026,
          month: null,
          currency: 'USD',
          quotaAmount: 50000,
        },
      ]),
    };
    const dealModel = {
      aggregate: jest.fn().mockReturnValue({
        exec: jest
          .fn()
          .mockResolvedValue([{ _id: userA, actualRevenue: 25000 }]),
      }),
    };
    const userModel = {
      find: jest.fn().mockReturnValue({
        select: () => ({
          lean: () => ({ exec: jest.fn().mockResolvedValue([]) }),
        }),
      }),
    };
    const empModel = {
      find: jest.fn().mockReturnValue({
        select: () => ({
          lean: () => ({ exec: jest.fn().mockResolvedValue([]) }),
        }),
      }),
    };
    const quotaService = new QuotaService(
      quotaRepo as never,
      dealModel as never,
      userModel as never,
      empModel as never,
    );

    const res = await quotaService.getQuotaComparison(restrictedHrScope, 2026);
    expect(res.financialDataHidden).toBe(true);
    expect(res.quotaRecords[0].quotaAmount).toBeNull();
    expect(res.quotaRecords[0].actualRevenue).toBeNull();
    expect(res.quotaRecords[0].attainmentPercent).toBeNull();
  });

  it('DealAnalyticsService.getForecast separates multi-currency totals and returns null amounts when financial visibility is hidden', async () => {
    const dealModel = {
      find: jest.fn().mockReturnValue({
        select: () => ({
          lean: () => ({
            exec: jest.fn().mockResolvedValue([
              {
                _id: new Types.ObjectId(),
                title: 'US Deal',
                amount: 10000,
                currency: 'USD',
                probability: 50,
                stage: DealStage.PROPOSAL_SENT,
                expectedCloseDate: new Date(Date.now() + 86400000 * 5),
                updatedAt: new Date(Date.now() - 86400000 * 20),
              },
              {
                _id: new Types.ObjectId(),
                title: 'IN Deal',
                amount: 500000,
                currency: 'INR',
                probability: 50,
                stage: DealStage.NEGOTIATION,
                expectedCloseDate: new Date(Date.now() + 86400000 * 5),
                updatedAt: new Date(),
              },
            ]),
          }),
        }),
      }),
    };

    const dealAnalytics = new DealAnalyticsService(dealModel as never);

    const usdForecast = await dealAnalytics.getForecast(
      privilegedScope,
      2026,
      4,
    );
    expect(usdForecast.currency).toBe('USD');
    expect(usdForecast.pipelineValue).toBe(10000);
    expect(usdForecast.weightedForecast).toBe(5000);
    expect(usdForecast.pipelineByCurrency).toEqual({
      USD: 10000,
      INR: 500000,
    });

    const hiddenForecast = await dealAnalytics.getForecast(
      restrictedHrScope,
      2026,
      4,
    );
    expect(hiddenForecast.financialDataHidden).toBe(true);
    expect(hiddenForecast.pipelineValue).toBeNull();
    expect(hiddenForecast.weightedForecast).toBeNull();
    expect(hiddenForecast.pipelineByCurrency).toBeNull();
    expect(hiddenForecast.atRiskDeals[0].amount).toBeNull();
  });

  it('DashboardService.runCustomReport supports activities & tasks entities and blocks unauthorized sortBy', async () => {
    const activityFindExec = jest
      .fn()
      .mockResolvedValue([{ type: 'CALL', subject: 'Intro Call' }]);
    const taskAggExec = jest
      .fn()
      .mockResolvedValue([{ status: 'pending', count: 3 }]);

    const mockActivityModel = {
      find: jest.fn().mockReturnValue({
        select: () => ({
          sort: () => ({
            limit: () => ({ lean: () => ({ exec: activityFindExec }) }),
          }),
        }),
      }),
    };
    const mockTaskModel = {
      aggregate: jest.fn().mockReturnValue({ exec: taskAggExec }),
    };
    const mockEmpty = {
      find: jest.fn(),
      findOne: jest.fn(),
      aggregate: jest.fn(),
    };

    const dashboardService = new DashboardService(
      {
        getOrSet: (_k: string, _ttl: number, fn: () => Promise<unknown>) =>
          fn(),
      } as never,
      mockEmpty as never,
      mockEmpty as never,
      mockEmpty as never,
      mockEmpty as never,
      mockEmpty as never,
      mockEmpty as never,
      mockEmpty as never,
      mockEmpty as never,
      mockEmpty as never,
      undefined,
      undefined,
      mockActivityModel as never,
      mockTaskModel as never,
      mockEmpty as never,
    );

    const actReport = await dashboardService.runCustomReport(privilegedScope, {
      entity: 'activities',
      fields: ['type', 'subject'],
    });
    expect(actReport.totalRows).toBe(1);
    expect(mockActivityModel.find).toHaveBeenCalled();

    const taskGroupReport = await dashboardService.runCustomReport(
      privilegedScope,
      {
        entity: 'tasks',
        fields: ['title', 'status'],
        groupBy: 'status',
      },
    );
    expect(taskGroupReport.totalRows).toBe(1);
    expect(mockTaskModel.aggregate).toHaveBeenCalled();

    await expect(
      dashboardService.runCustomReport(restrictedHrScope, {
        entity: 'deals',
        fields: ['title'],
        sortBy: 'amount',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('DashboardService.getRepDashboard & getLeaderboard validate active target, separate currencies, and redact financials', async () => {
    const mockEmpty = { find: jest.fn(), aggregate: jest.fn() };
    const dealAnalytics = new DealAnalyticsService({
      find: jest.fn().mockReturnValue({
        select: () => ({
          lean: () => ({
            exec: jest.fn().mockResolvedValue([
              { status: DealStatus.WON, amount: 40000, currency: 'USD' },
              { status: DealStatus.WON, amount: 800000, currency: 'INR' },
            ]),
          }),
        }),
      }),
      aggregate: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue([
          {
            _id: { ownerId: userA, currency: 'USD' },
            dealsWon: 1,
            revenueGenerated: 40000,
          },
          {
            _id: { ownerId: userA, currency: 'INR' },
            dealsWon: 1,
            revenueGenerated: 800000,
          },
        ]),
      }),
    } as never);

    const userFindOneExec = jest.fn();
    const empFindOneExec = jest.fn();

    const dashboardService = new DashboardService(
      {
        getOrSet: (_k: string, _ttl: number, fn: () => Promise<unknown>) =>
          fn(),
      } as never,
      {
        getWonLeadsByOwner: jest.fn(),
      } as never,
      dealAnalytics,
      {
        getActivityKpis: jest.fn().mockResolvedValue({
          totalActivities: 5,
          tasksOverdue: 0,
          tasksCompletedOnTime: 4,
        }),
        getActivitiesByOwnerForLeaderboard: jest
          .fn()
          .mockResolvedValue(new Map()),
      } as never,
      mockEmpty as never,
      {
        getRepQuotaAttainment: jest.fn().mockResolvedValue({
          quotaAmount: 80000,
          quotaExists: true,
          currency: 'USD',
        }),
        getQuotaComparison: jest.fn().mockResolvedValue({
          quotaRecords: [{ userId: userA.toString(), attainmentPercent: 50 }],
        }),
      } as never,
      mockEmpty as never,
      {
        aggregate: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
      } as never,
      mockEmpty as never,
      {
        find: jest.fn().mockReturnValue({
          select: () => ({
            lean: () => ({ exec: jest.fn().mockResolvedValue([]) }),
          }),
        }),
        findOne: jest.fn().mockReturnValue({
          select: () => ({ lean: () => ({ exec: empFindOneExec }) }),
        }),
      } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        findOne: jest.fn().mockReturnValue({
          select: () => ({ lean: () => ({ exec: userFindOneExec }) }),
        }),
      } as never,
    );

    await expect(
      dashboardService.getRepDashboard(privilegedScope, 'invalid-id'),
    ).rejects.toThrow(BadRequestException);

    // Resigned employee blocked even for ORGANIZATION caller
    userFindOneExec.mockResolvedValueOnce({
      _id: userA,
      status: UserStatus.ACTIVE,
    });
    empFindOneExec.mockResolvedValueOnce({
      firstName: 'Old',
      lastName: 'Rep',
      workEmail: 'old@test.com',
      employmentStatus: EmploymentStatus.RESIGNED,
      deletedAt: null,
    });
    await expect(
      dashboardService.getRepDashboard(privilegedScope, userA.toString()),
    ).rejects.toThrow(ForbiddenException);

    // Valid active rep separates USD vs INR (attainment uses USD quota currency: 40000 / 80000 = 50%)
    userFindOneExec.mockResolvedValueOnce({
      _id: userA,
      status: UserStatus.ACTIVE,
    });
    empFindOneExec.mockResolvedValueOnce({
      firstName: 'Active',
      lastName: 'Rep',
      workEmail: 'active@test.com',
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    });
    const repData = await dashboardService.getRepDashboard(
      privilegedScope,
      userA.toString(),
    );
    expect(repData.revenueStats.total).toBe(40000);
    expect(repData.revenueStats.byCurrency).toEqual({
      USD: 40000,
      INR: 800000,
    });
    expect(repData.revenueStats.attainment).toBe(50);

    // Restricted HR caller gets attainment & revenue redacted in getRepDashboard & getLeaderboard
    userFindOneExec.mockResolvedValueOnce({
      _id: userA,
      status: UserStatus.ACTIVE,
    });
    empFindOneExec.mockResolvedValueOnce({
      firstName: 'Active',
      lastName: 'Rep',
      workEmail: 'active@test.com',
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
    });
    const restrictedRep = await dashboardService.getRepDashboard(
      restrictedHrScope,
      userA.toString(),
    );
    expect(restrictedRep.revenueStats.total).toBeNull();
    expect(restrictedRep.revenueStats.byCurrency).toBeNull();
    expect(restrictedRep.revenueStats.attainment).toBeNull();

    const lb = await dashboardService.getLeaderboard(restrictedHrScope, {
      sortBy: LeaderboardSortBy.REVENUE,
      currency: 'INR',
    });
    expect(lb.financialDataHidden).toBe(true);
    expect(lb.rankings[0].revenueGenerated).toBeNull();
    expect(lb.rankings[0].revenueByCurrency).toBeNull();
    expect(lb.rankings[0].quotaAttainment).toBeNull();
  });

  it('F-02 / F-10 / F-15: preserves offboarded records for ORGANIZATION analytics/export, isolates products-dashboard cache per caller, and escapes leading tab/CR CSV cells', async () => {
    const dealAggregate = jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue([]),
    });
    const dealAnalytics = new DealAnalyticsService({
      aggregate: dealAggregate,
      find: jest.fn(),
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
    } as never);
    await dealAnalytics.getDealKpiSummary(privilegedScope);
    const dealAggCalls = dealAggregate.mock.calls as unknown[][];
    const kpiPipeline = dealAggCalls[0][0] as Array<{
      $match?: Record<string, unknown>;
    }>;
    // ORGANIZATION scope must not exclude offboarded owners by active ownerIds
    expect(kpiPipeline[0].$match).not.toHaveProperty('ownerId');

    // CSV export escapes leading tab & CR injection attempts
    const doc = { firstName: '\t=CMD()', email: 'b@test.com' };
    const asyncCursor = {
      async *[Symbol.asyncIterator]() {
        await Promise.resolve();
        yield doc;
      },
    };
    const leadModel = {
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(1) }),
      find: jest.fn().mockReturnValue({
        select: () => ({
          limit: () => ({
            lean: () => ({ cursor: () => asyncCursor }),
          }),
        }),
      }),
    };
    const emptyModel = {
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
      find: jest.fn(),
    };
    const exportService = new ExportService(
      leadModel as never,
      emptyModel as never,
      emptyModel as never,
      emptyModel as never,
    );
    const chunks: string[] = [];
    const res = {
      get headersSent() {
        return false;
      },
      setHeader: jest.fn(),
      write: jest.fn((c: string) => {
        chunks.push(c);
        return true;
      }),
      end: jest.fn(),
    } as unknown as Response;

    await exportService.exportReport(
      privilegedScope,
      { entity: 'leads', format: 'csv', fields: ['firstName'] },
      res,
    );
    expect(leadModel.find).toHaveBeenCalledWith({ deletedAt: null });
    expect(chunks.join('')).toContain('"\t\t=CMD()"');

    // products-dashboard cache key includes callerUserId so pendingForCaller is isolated per approver
    const getOrSet = jest
      .fn()
      .mockImplementation(
        (_k: string, _ttl: number, fn: () => Promise<unknown>) => fn(),
      );
    const prodAnalytics = {
      getProductsDashboard: jest.fn().mockResolvedValue({ ok: true }),
    };
    const emptyArg = {} as never;
    const dash = new DashboardService(
      { getOrSet, get: jest.fn().mockResolvedValue(null) } as never,
      emptyArg,
      emptyArg,
      emptyArg,
      emptyArg,
      emptyArg,
      emptyArg,
      emptyArg,
      emptyArg,
      emptyArg,
      undefined,
      prodAnalytics as never,
    );
    await dash.getProductsDashboard(
      privilegedScope,
      {},
      {
        canViewCost: true,
        canViewMargin: true,
        canViewFloorPrice: true,
        canApproveDiscount: true,
      },
    );
    const scopeB: DataScope = { ...privilegedScope, callerUserId: userB };
    await dash.getProductsDashboard(
      scopeB,
      {},
      {
        canViewCost: true,
        canViewMargin: true,
        canViewFloorPrice: true,
        canApproveDiscount: true,
      },
    );
    const getOrSetCalls = getOrSet.mock.calls as unknown[][];
    expect(getOrSetCalls[0][0]).not.toEqual(getOrSetCalls[1][0]);
  });

  it('Phase 2B: ActivityAnalyticsService preserves ORGANIZATION records, getPerformanceTrends separates currencies, and runCustomReport preserves deal currency groups', async () => {
    const actAggregateExec = jest.fn().mockResolvedValue([]);
    const actCountExec = jest.fn().mockResolvedValue(0);
    const activityModel = {
      aggregate: jest.fn().mockReturnValue({ exec: actAggregateExec }),
      countDocuments: jest.fn().mockReturnValue({ exec: actCountExec }),
    };
    const taskModel = {
      countDocuments: jest.fn().mockImplementation(() =>
        Object.assign(Promise.resolve(0), {
          exec: jest.fn().mockResolvedValue(0),
        }),
      ),
    };
    const activityAnalytics = new ActivityAnalyticsService(
      activityModel as never,
      taskModel as never,
    );

    await activityAnalytics.getActivityKpis(privilegedScope);
    const kpiAggFirst = (
      activityModel.aggregate.mock.calls as unknown[][]
    )[0][0] as Array<{ $match?: Record<string, unknown> }>;
    expect(kpiAggFirst[0].$match).not.toHaveProperty('performedBy');
    const taskCountCalls = taskModel.countDocuments.mock.calls as Array<
      [Record<string, unknown>]
    >;
    expect(taskCountCalls[0][0]).not.toHaveProperty('assignedTo');

    await activityAnalytics.getOverdueTasksCount({
      ...privilegedScope,
      isOrganizationUnrestricted: false,
      ownerIds: [],
    });
    expect(taskModel.countDocuments).toHaveBeenLastCalledWith(
      expect.objectContaining({ assignedTo: { $in: [] } }),
    );

    await activityAnalytics.getActivitiesByOwnerForLeaderboard(privilegedScope);
    const lbPipeline = (
      activityModel.aggregate.mock.calls as unknown[][]
    )[1][0] as Array<{ $match?: Record<string, unknown> }>;
    expect(lbPipeline[0].$match).not.toHaveProperty('performedBy');

    // DealAnalyticsService.getPerformanceTrends separates multi-currency period totals
    const perfDealAggregate = jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue([
        {
          _id: { period: '2026-06', currency: 'USD' },
          dealsCreated: 2,
          dealsWon: 1,
          dealsClosed: 1,
          revenueWon: 5000,
        },
        {
          _id: { period: '2026-06', currency: 'INR' },
          dealsCreated: 1,
          dealsWon: 1,
          dealsClosed: 1,
          revenueWon: 250000,
        },
      ]),
    });
    const perfDealAnalytics = new DealAnalyticsService({
      aggregate: perfDealAggregate,
      find: jest.fn(),
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
    } as never);

    const perfResult = await perfDealAnalytics.getPerformanceTrends(
      privilegedScope,
      undefined,
      undefined,
      PerformanceGranularity.MONTH,
    );
    expect(perfResult.isMixedCurrency).toBe(true);
    expect(perfResult.currencies).toEqual(['INR', 'USD']);
    expect(perfResult.currency).toBe('USD');
    expect(perfResult.trends[0].revenueWon).toBe(5000);
    expect(perfResult.trends[0].revenueByCurrency).toEqual({
      USD: 5000,
      INR: 250000,
    });
    expect(perfResult.summary.totalRevenueByCurrency).toEqual({
      USD: 5000,
      INR: 250000,
    });

    // DashboardService.runCustomReport groups deals by { groupKey, currency } & includes currency in tabular projections
    const customDealAgg = jest
      .fn()
      .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) });
    const selectMock = jest.fn().mockReturnValue({
      sort: () => ({
        limit: () => ({
          lean: () => ({ exec: jest.fn().mockResolvedValue([]) }),
        }),
      }),
    });
    const customDealFind = jest.fn().mockReturnValue({ select: selectMock });
    const emptyArg = {} as never;
    const dash = new DashboardService(
      {
        getOrSet: jest.fn(),
        get: jest.fn(),
      } as never,
      emptyArg,
      emptyArg,
      emptyArg,
      emptyArg,
      emptyArg,
      emptyArg,
      emptyArg,
      { aggregate: customDealAgg, find: customDealFind } as never,
      emptyArg,
    );

    await dash.runCustomReport(privilegedScope, {
      entity: 'deals',
      fields: ['stage', 'amount'],
      groupBy: 'stage',
      limit: 50,
    });
    const customAggPipeline = (
      customDealAgg.mock.calls as unknown[][]
    )[0][0] as Array<{ $group?: { _id?: unknown } }>;
    expect(customAggPipeline[1].$group?._id).toEqual({
      groupKey: '$stage',
      currency: { $ifNull: ['$currency', 'USD'] },
    });

    await dash.runCustomReport(privilegedScope, {
      entity: 'deals',
      fields: ['stage', 'amount'],
      limit: 50,
    });
    expect(selectMock).toHaveBeenCalledWith('stage amount currency');
    expect(customDealFind).toHaveBeenCalledWith({ deletedAt: null });

    await dash.runCustomReport(
      {
        ...privilegedScope,
        isOrganizationUnrestricted: false,
        ownerIds: [],
      },
      { entity: 'deals', fields: ['stage', 'amount'], limit: 50 },
    );
    expect(customDealFind).toHaveBeenLastCalledWith({
      deletedAt: null,
      ownerId: { $in: [] },
    });
  });
});
