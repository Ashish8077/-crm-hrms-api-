import {
  Injectable,
  ForbiddenException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, PipelineStage } from 'mongoose';
import { Response } from 'express';
import { Lead, LeadDocumentType } from '../leads/schemas/lead.schema';
import { Deal, DealDocumentType } from '../deals/schemas/deal.schema';
import { DEFAULT_CURRENCY } from '../deals/constants/deal.constant';
import { LeadStatus } from '../leads/constants/lead-status.constant';
import {
  CrmActivity,
  CrmActivityDocument,
} from '../../common/schemas/crm-activity.schema';
import { Task, TaskDocument } from '../tasks/schemas/task.schema';
import { User, UserDocument } from '../users/schemas/user.schema';
import { UserStatus } from '../users/constants/user-status.constant';
import { EmploymentStatus } from '../employees/constants/employee.constant';
import {
  Employee,
  EmployeeDocument,
} from '../employees/schemas/employee.schema';
import {
  DataScope,
  buildOwnerIdScopeFilter,
  isOwnerIdAllowedInScope,
} from './types/data-scope.types';
import { DashboardCacheService } from './services/dashboard-cache.service';
import { LeadAnalyticsService } from './services/lead-analytics.service';
import { DealAnalyticsService } from './services/deal-analytics.service';
import { ActivityAnalyticsService } from './services/activity-analytics.service';
import { ContactCompanyAnalyticsService } from './services/contact-company-analytics.service';
import { SalesDashboardAnalyticsService } from './services/sales-dashboard-analytics.service';
import {
  ProductAnalyticsService,
  ProductAnalyticsFieldPermissions,
} from './services/product-analytics.service';
import { QuotaService } from './services/quota.service';
import { ExportService } from './services/export.service';
import {
  buildDashboardCacheKey,
  DASHBOARD_CACHE_TTLS,
} from './constants/dashboard-cache.constant';
import {
  ALLOWED_FIELDS,
  ALLOWED_GROUP_BY,
  FINANCIAL_FIELDS,
  AllowedEntity,
} from './constants/dashboard-allowlist.constant';
import {
  KpiQueryDto,
  FunnelQueryDto,
  PerformanceQueryDto,
  ActivityQueryDto,
  LeaderboardQueryDto,
  LeaderboardSortBy,
  QuotaQueryDto,
  SetQuotaDto,
  ForecastQueryDto,
  CustomReportDto,
  ExportQueryDto,
  SalesDashboardQueryDto,
  ProductsDashboardQueryDto,
  ContactsCompaniesDashboardQueryDto,
} from './dto';

@Injectable()
export class DashboardService {
  constructor(
    private readonly cacheService: DashboardCacheService,
    private readonly leadAnalyticsService: LeadAnalyticsService,
    private readonly dealAnalyticsService: DealAnalyticsService,
    private readonly activityAnalyticsService: ActivityAnalyticsService,
    private readonly contactCompanyAnalyticsService: ContactCompanyAnalyticsService,
    private readonly quotaService: QuotaService,
    private readonly exportService: ExportService,
    @InjectModel(Lead.name)
    private readonly leadModel: Model<LeadDocumentType>,
    @InjectModel(Deal.name)
    private readonly dealModel: Model<DealDocumentType>,
    @InjectModel(Employee.name)
    private readonly employeeModel: Model<EmployeeDocument>,
    @Optional()
    private readonly salesDashboardAnalyticsService?: SalesDashboardAnalyticsService,
    @Optional()
    private readonly productAnalyticsService?: ProductAnalyticsService,
    @Optional()
    @InjectModel(CrmActivity.name)
    private readonly activityModel?: Model<CrmActivityDocument>,
    @Optional()
    @InjectModel(Task.name)
    private readonly taskModel?: Model<TaskDocument>,
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<UserDocument>,
  ) { }

  private async getCurrentDealsEpoch(): Promise<string> {
    if (typeof this.cacheService.getDealsEpoch === 'function') {
      return this.cacheService.getDealsEpoch();
    }
    return '0';
  }

  // ── 1. Executive KPI Summary ──────────────────────────────────────────────
  async getKpis(scope: DataScope, query: KpiQueryDto) {
    const epoch = await this.getCurrentDealsEpoch();
    const cacheKey = buildDashboardCacheKey(
      scope,
      'kpis',
      query as unknown as Record<string, unknown>,
      epoch,
    );

    return this.cacheService.getOrSet(
      cacheKey,
      DASHBOARD_CACHE_TTLS.KPIS,
      async () => {
        const [leadKpis, dealKpis, activityKpis] = await Promise.all([
          this.leadAnalyticsService.getLeadKpiSummary(
            scope,
            query.startDate,
            query.endDate,
          ),
          this.dealAnalyticsService.getDealKpiSummary(
            scope,
            query.startDate,
            query.endDate,
            query.currency,
          ),
          this.activityAnalyticsService.getActivityKpis(
            scope,
            query.startDate,
            query.endDate,
          ),
        ]);

        return {
          period: {
            start: query.startDate ?? null,
            end: query.endDate ?? null,
          },
          scopeLevel: scope.scopeLevel,
          leadMetrics: leadKpis,
          dealMetrics: dealKpis.dealMetrics,
          financialMetrics: dealKpis.financialMetrics,
          financialDataHidden: dealKpis.financialDataHidden,
          activityMetrics: {
            totalActivities: activityKpis.totalActivities,
            tasksOverdue: activityKpis.tasksOverdue,
            tasksCompletedOnTime: activityKpis.tasksCompletedOnTime,
            taskCompletionRate: activityKpis.taskCompletionRate,
          },
        };
      },
    );
  }

  // ── 2. Lead Funnel & Deal Pipeline ─────────────────────────────────────────
  async getFunnel(scope: DataScope, query: FunnelQueryDto) {
    const epoch = await this.getCurrentDealsEpoch();
    const cacheKey = buildDashboardCacheKey(
      scope,
      'funnel',
      query as unknown as Record<string, unknown>,
      epoch,
    );

    return this.cacheService.getOrSet(
      cacheKey,
      DASHBOARD_CACHE_TTLS.FUNNEL,
      async () => {
        const [leadFunnel, dealPipeline] = await Promise.all([
          this.leadAnalyticsService.getLeadFunnel(
            scope,
            query.startDate,
            query.endDate,
          ),
          this.dealAnalyticsService.getDealPipeline(
            scope,
            query.startDate,
            query.endDate,
            query.currency,
          ),
        ]);

        return {
          leadFunnel,
          dealPipeline,
        };
      },
    );
  }

  // ── 3. Performance & Revenue Trends ────────────────────────────────────────
  async getPerformance(scope: DataScope, query: PerformanceQueryDto) {
    const epoch = await this.getCurrentDealsEpoch();
    const cacheKey = buildDashboardCacheKey(
      scope,
      'performance',
      query as unknown as Record<string, unknown>,
      epoch,
    );

    return this.cacheService.getOrSet(
      cacheKey,
      DASHBOARD_CACHE_TTLS.PERFORMANCE,
      async () => {
        return this.dealAnalyticsService.getPerformanceTrends(
          scope,
          query.startDate,
          query.endDate,
          query.granularity,
          query.currency,
        );
      },
    );
  }

  // ── 4. Activities & Task Analytics ─────────────────────────────────────────
  async getActivities(scope: DataScope, query: ActivityQueryDto) {
    const epoch = await this.getCurrentDealsEpoch();
    const cacheKey = buildDashboardCacheKey(
      scope,
      'activities',
      query as unknown as Record<string, unknown>,
      epoch,
    );

    return this.cacheService.getOrSet(
      cacheKey,
      DASHBOARD_CACHE_TTLS.ACTIVITIES,
      async () => {
        return this.activityAnalyticsService.getActivityKpis(
          scope,
          query.startDate,
          query.endDate,
          query.activityType,
        );
      },
    );
  }

  // ── 5. Sales Team Leaderboard ──────────────────────────────────────────────
  async getLeaderboard(scope: DataScope, query: LeaderboardQueryDto) {
    const epoch = await this.getCurrentDealsEpoch();
    const cacheKey = buildDashboardCacheKey(
      scope,
      'leaderboard',
      query as unknown as Record<string, unknown>,
      epoch,
    );

    return this.cacheService.getOrSet(
      cacheKey,
      DASHBOARD_CACHE_TTLS.LEADERBOARD,
      async () => {
        const targetCurrency = (
          query.currency || DEFAULT_CURRENCY
        ).toUpperCase();

        // Gather stats by owner concurrently
        const [dealStatsMap, activityStatsMap, leadWonStatsMap, employees] =
          await Promise.all([
            this.dealAnalyticsService.getDealsByOwnerForLeaderboard(
              scope,
              query.startDate,
              query.endDate,
              targetCurrency,
            ),
            this.activityAnalyticsService.getActivitiesByOwnerForLeaderboard(
              scope,
              query.startDate,
              query.endDate,
            ),
            this.getWonLeadsByOwner(scope, query.startDate, query.endDate),
            this.employeeModel
              .find({ userId: { $in: scope.ownerIds }, deletedAt: null })
              .select('userId firstName lastName workEmail')
              .lean()
              .exec(),
          ]);

        const nameMap = new Map<string, string>();
        for (const e of employees) {
          if (e.userId) {
            nameMap.set(
              e.userId.toString(),
              `${e.firstName} ${e.lastName}`.trim() || e.workEmail,
            );
          }
        }

        const year = new Date().getFullYear();
        const quotas = await this.quotaService.getQuotaComparison(
          scope,
          year,
          undefined,
          targetCurrency,
        );
        const quotaMap = new Map<string, number | null>(
          quotas.quotaRecords.map((q) => [q.userId, q.attainmentPercent]),
        );

        const rankings = scope.ownerIds.map((userId) => {
          const uIdStr = userId.toString();
          const dealStat = dealStatsMap.get(uIdStr) || {
            dealsWon: 0,
            revenueGenerated: 0,
            revenueByCurrency: {},
          };
          const activitiesCount = activityStatsMap.get(uIdStr) || 0;
          const leadsConverted = leadWonStatsMap.get(uIdStr) || 0;
          const quotaAttainment = scope.canViewFinancial
            ? (quotaMap.get(uIdStr) ?? null)
            : null;

          return {
            userId: uIdStr,
            name: nameMap.get(uIdStr) || `User ${uIdStr.slice(-6)}`,
            dealsWon: dealStat.dealsWon,
            currency: targetCurrency,
            revenueGenerated: scope.canViewFinancial
              ? Number(dealStat.revenueGenerated.toFixed(2))
              : null,
            revenueByCurrency: scope.canViewFinancial
              ? (dealStat.revenueByCurrency ?? {})
              : null,
            leadsConverted,
            activitiesCompleted: activitiesCount,
            quotaAttainment,
          };
        });

        // Sort (never sort by hidden revenue when financial visibility is restricted)
        const requestedSortBy = query.sortBy || LeaderboardSortBy.DEALS_WON;
        const sortBy =
          !scope.canViewFinancial &&
            requestedSortBy === LeaderboardSortBy.REVENUE
            ? LeaderboardSortBy.DEALS_WON
            : requestedSortBy;
        rankings.sort((a, b) => {
          if (sortBy === LeaderboardSortBy.REVENUE) {
            return (b.revenueGenerated || 0) - (a.revenueGenerated || 0);
          }
          if (sortBy === LeaderboardSortBy.LEADS_CONVERTED) {
            return b.leadsConverted - a.leadsConverted;
          }
          if (sortBy === LeaderboardSortBy.ACTIVITIES) {
            return b.activitiesCompleted - a.activitiesCompleted;
          }
          return b.dealsWon - a.dealsWon;
        });

        const limit = query.limit || 10;
        const sliced = rankings.slice(0, limit).map((r, index) => ({
          rank: index + 1,
          ...r,
        }));

        return {
          currency: targetCurrency,
          rankings: sliced,
          financialDataHidden: !scope.canViewFinancial,
        };
      },
    );
  }

  private async getWonLeadsByOwner(
    scope: DataScope,
    startDate?: string,
    endDate?: string,
  ) {
    const dateFilter: Record<string, unknown> = {};
    if (startDate) dateFilter.$gte = new Date(startDate);
    if (endDate) {
      const end = new Date(endDate);
      end.setUTCHours(23, 59, 59, 999);
      dateFilter.$lte = end;
    }

    const pipeline: PipelineStage[] = [
      {
        $match: {
          ...buildOwnerIdScopeFilter(scope, 'ownerId'),
          status: LeadStatus.WON,
          deletedAt: null,
          ...(startDate || endDate ? { createdAt: dateFilter } : {}),
        },
      },
      {
        $group: {
          _id: '$ownerId',
          count: { $sum: 1 },
        },
      },
    ];

    const results = await this.leadModel
      .aggregate<{ _id: Types.ObjectId; count: number }>(pipeline)
      .exec();
    return new Map<string, number>(
      results.map((r) => [r._id.toString(), r.count]),
    );
  }

  // ── 6. Individual Sales Rep Dashboard ──────────────────────────────────────
  async getRepDashboard(scope: DataScope, targetUserIdStr: string) {
    if (!Types.ObjectId.isValid(targetUserIdStr)) {
      throw new BadRequestException('Invalid sales representative userId.');
    }
    const targetUserId = new Types.ObjectId(targetUserIdStr);

    // Data Scope Enforcement: Target must be in permitted ownerIds or unrestricted ORG scope
    const isPermitted = isOwnerIdAllowedInScope(targetUserId, scope);
    if (!isPermitted) {
      throw new ForbiddenException(
        'Target user is outside of your authorized data scope.',
      );
    }

    if (this.userModel) {
      const targetUser = await this.userModel
        .findOne({
          _id: targetUserId,
          deletedAt: null,
          status: UserStatus.ACTIVE,
        })
        .select('_id')
        .lean()
        .exec();
      if (!targetUser) {
        throw new ForbiddenException(
          'Target sales representative is inactive or not found.',
        );
      }
    }

    const employee = await this.employeeModel
      .findOne({ userId: targetUserId })
      .select('firstName lastName workEmail employmentStatus deletedAt')
      .lean()
      .exec();

    if (
      employee &&
      (employee.deletedAt ||
        employee.employmentStatus === EmploymentStatus.RESIGNED ||
        employee.employmentStatus === EmploymentStatus.TERMINATED ||
        employee.employmentStatus === EmploymentStatus.PENDING_APPROVAL)
    ) {
      throw new ForbiddenException(
        'Target employee is inactive, offboarded, or soft-deleted.',
      );
    }

    const epoch = await this.getCurrentDealsEpoch();
    const cacheKey = buildDashboardCacheKey(
      scope,
      `rep:${targetUserIdStr}`,
      undefined,
      epoch,
    );

    return this.cacheService.getOrSet(
      cacheKey,
      DASHBOARD_CACHE_TTLS.REP_DASHBOARD,
      async () => {
        const year = new Date().getFullYear();

        const [leadStats, dealStats, activityCount, repQuota] =
          await Promise.all([
            this.leadModel
              .aggregate<{ _id: string; count: number }>([
                { $match: { ownerId: targetUserId, deletedAt: null } },
                {
                  $group: {
                    _id: '$status',
                    count: { $sum: 1 },
                  },
                },
              ])
              .exec(),
            this.dealAnalyticsService.getWonDealsByOwnerForRep(targetUserId),
            this.activityAnalyticsService.getActivityKpis({
              ...scope,
              scopeLevel: 'SELF',
              isOrganizationUnrestricted: false,
              ownerIds: [targetUserId],
            }),
            this.quotaService.getRepQuotaAttainment(targetUserId, year),
          ]);

        const leadCountMap = new Map<string, number>(
          leadStats.map((r) => [r._id, r.count]),
        );
        const totalLeads = leadStats.reduce((acc, r) => acc + r.count, 0);
        const wonLeads = leadCountMap.get(LeadStatus.WON) || 0;
        const lostLeads =
          (leadCountMap.get(LeadStatus.LOST) || 0) +
          (leadCountMap.get(LeadStatus.DISQUALIFIED) || 0);

        const repName = employee
          ? `${employee.firstName} ${employee.lastName}`.trim() ||
          employee.workEmail
          : `User ${targetUserIdStr.slice(-6)}`;

        const wonRevenueByCurrency = (
          dealStats as {
            wonRevenueByCurrency?: Record<string, number>;
          }
        ).wonRevenueByCurrency ?? {
          [dealStats.currency]: dealStats.wonRevenue,
        };
        const quotaCurrency = (
          (repQuota as { currency?: string }).currency ||
          dealStats.currency ||
          DEFAULT_CURRENCY
        ).toUpperCase();
        const revenueInQuotaCurrency =
          wonRevenueByCurrency[quotaCurrency] ?? dealStats.wonRevenue;

        let attainment: number | null = null;
        if (
          scope.canViewFinancial &&
          repQuota.quotaExists &&
          repQuota.quotaAmount &&
          repQuota.quotaAmount > 0
        ) {
          attainment = Number(
            ((revenueInQuotaCurrency / repQuota.quotaAmount) * 100).toFixed(2),
          );
        }

        return {
          userId: targetUserIdStr,
          name: repName,
          leadStats: {
            total: totalLeads,
            won: wonLeads,
            lost: lostLeads,
            active: Math.max(0, totalLeads - wonLeads - lostLeads),
          },
          dealStats: {
            total: dealStats.total,
            won: dealStats.won,
            lost: dealStats.lost,
            open: dealStats.open,
          },
          revenueStats: {
            currency: quotaCurrency,
            total: scope.canViewFinancial ? revenueInQuotaCurrency : null,
            byCurrency: scope.canViewFinancial ? wonRevenueByCurrency : null,
            quota: scope.canViewFinancial ? repQuota.quotaAmount : null,
            attainment,
          },
          activityStats: {
            total: activityCount.totalActivities,
            tasksOverdue: activityCount.tasksOverdue,
            tasksCompletedOnTime: activityCount.tasksCompletedOnTime,
          },
          financialDataHidden: !scope.canViewFinancial,
        };
      },
    );
  }

  // ── 7. Quota vs Actuals ────────────────────────────────────────────────────
  async getQuota(scope: DataScope, query: QuotaQueryDto) {
    const epoch = await this.getCurrentDealsEpoch();
    const cacheKey = buildDashboardCacheKey(
      scope,
      'quota',
      query as unknown as Record<string, unknown>,
      epoch,
    );

    return this.cacheService.getOrSet(
      cacheKey,
      DASHBOARD_CACHE_TTLS.QUOTA,
      async () => {
        return this.quotaService.getQuotaComparison(
          scope,
          query.year,
          query.month,
          query.currency,
        );
      },
    );
  }

  async setQuota(callerUserId: Types.ObjectId, dto: SetQuotaDto) {
    const result = await this.quotaService.setQuota(callerUserId, dto);
    if (typeof this.cacheService.bumpDealsEpoch === 'function') {
      await this.cacheService.bumpDealsEpoch();
    }
    return result;
  }

  // ── 8. Actionable Daily Summary Cockpit ────────────────────────────────────
  async getDailySummary(scope: DataScope) {
    const epoch = await this.getCurrentDealsEpoch();
    const cacheKey = buildDashboardCacheKey(
      scope,
      'daily-summary',
      undefined,
      epoch,
    );

    return this.cacheService.getOrSet(
      cacheKey,
      DASHBOARD_CACHE_TTLS.DAILY_SUMMARY,
      async () => {
        const [
          tasksOverdue,
          tasksDueToday,
          followUpsDueToday,
          leadsNeedingAttention,
          dealsExpectedToCloseThisWeek,
          recentActivities,
        ] = await Promise.all([
          this.activityAnalyticsService.getOverdueTasksCount(scope),
          this.activityAnalyticsService.getTasksDueTodayCount(scope),
          this.activityAnalyticsService.getFollowUpsDueTodayCount(scope),
          this.leadAnalyticsService.getLeadsNeedingAttentionCount(scope),
          this.dealAnalyticsService.getDealsClosingThisWeekCount(scope),
          this.activityAnalyticsService.getRecentActivities(scope, 5),
        ]);

        return {
          date: new Date().toISOString().slice(0, 10),
          tasksOverdue,
          tasksDueToday,
          followUpsDueToday,
          leadsNeedingAttention,
          dealsExpectedToCloseThisWeek,
          recentActivities,
        };
      },
    );
  }

  // ── 9. Conversion Rate Analysis ────────────────────────────────────────────
  async getConversion(scope: DataScope, query: KpiQueryDto) {
    const epoch = await this.getCurrentDealsEpoch();
    const cacheKey = buildDashboardCacheKey(
      scope,
      'conversion',
      query as unknown as Record<string, unknown>,
      epoch,
    );

    return this.cacheService.getOrSet(
      cacheKey,
      DASHBOARD_CACHE_TTLS.CONVERSION,
      async () => {
        return this.leadAnalyticsService.getConversionAnalysis(
          scope,
          query.startDate,
          query.endDate,
        );
      },
    );
  }

  // ── 10. Forecast & Pipeline Health ─────────────────────────────────────────
  async getForecast(scope: DataScope, query: ForecastQueryDto) {
    const epoch = await this.getCurrentDealsEpoch();
    const cacheKey = buildDashboardCacheKey(
      scope,
      'forecast',
      query as unknown as Record<string, unknown>,
      epoch,
    );

    return this.cacheService.getOrSet(
      cacheKey,
      DASHBOARD_CACHE_TTLS.FORECAST,
      async () => {
        return this.dealAnalyticsService.getForecast(
          scope,
          query.year,
          query.quarter,
          query.currency,
        );
      },
    );
  }

  // ── 11. Custom Report Builder ──────────────────────────────────────────────
  async runCustomReport(scope: DataScope, dto: CustomReportDto) {
    const entity = dto.entity as AllowedEntity;
    const allowed = ALLOWED_FIELDS[entity];
    const invalidFields = dto.fields.filter((f) => !allowed.includes(f));

    if (invalidFields.length > 0) {
      throw new BadRequestException(
        `Field(s) [${invalidFields.join(', ')}] are not permitted for entity "${entity}".`,
      );
    }

    if (dto.groupBy && !ALLOWED_GROUP_BY[entity].includes(dto.groupBy)) {
      throw new BadRequestException(
        `GroupBy field "${dto.groupBy}" is not allowed for entity "${entity}". Permitted: [${ALLOWED_GROUP_BY[entity].join(', ')}].`,
      );
    }

    let selectedFields = [...dto.fields];
    let financialDataHidden = false;

    if (!scope.canViewFinancial) {
      const hasFinancial = selectedFields.some((f) => FINANCIAL_FIELDS.has(f));
      if (hasFinancial) {
        selectedFields = selectedFields.filter((f) => !FINANCIAL_FIELDS.has(f));
        financialDataHidden = true;
      }
    }

    if (selectedFields.length === 0) {
      throw new BadRequestException(
        'No permitted fields selected for custom report.',
      );
    }

    if (dto.sortBy) {
      if (!allowed.includes(dto.sortBy)) {
        throw new BadRequestException(
          `Sort field "${dto.sortBy}" is not permitted for entity "${entity}".`,
        );
      }
      if (!scope.canViewFinancial && FINANCIAL_FIELDS.has(dto.sortBy)) {
        throw new BadRequestException(
          `Sorting by financial field "${dto.sortBy}" is not permitted for your role.`,
        );
      }
    }

    // Base query filter (preserve offboarded owners for ORGANIZATION historical analytics, fail closed on empty ownerIds)
    const filter: Record<string, unknown> = { deletedAt: null };
    if (scope.ownerIds.length === 0) {
      if (entity === 'leads' || entity === 'deals') {
        filter.ownerId = { $in: [] };
      } else if (entity === 'activities') {
        filter.performedBy = { $in: [] };
      } else if (entity === 'tasks') {
        filter.assignedTo = { $in: [] };
      }
    } else if (scope.scopeLevel !== 'ORGANIZATION') {
      if (entity === 'leads' || entity === 'deals') {
        filter.ownerId = { $in: scope.ownerIds };
      } else if (entity === 'activities') {
        filter.performedBy = { $in: scope.ownerIds };
      } else if (entity === 'tasks') {
        filter.assignedTo = { $in: scope.ownerIds };
      }
    }

    if (dto.startDate || dto.endDate) {
      const dateField = entity === 'activities' ? 'activityDate' : 'createdAt';
      const range: Record<string, Date> = {};
      if (dto.startDate) range.$gte = new Date(dto.startDate);
      if (dto.endDate) {
        const end = new Date(dto.endDate);
        end.setUTCHours(23, 59, 59, 999);
        range.$lte = end;
      }
      filter[dateField] = range;
    }

    const limit = Math.min(dto.limit || 100, 1000);

    if (dto.groupBy) {
      const splitDealsByCurrency =
        entity === 'deals' &&
        selectedFields.includes('amount') &&
        dto.groupBy !== 'currency';

      const groupPipeline: PipelineStage[] = [
        { $match: filter },
        {
          $group: {
            _id: splitDealsByCurrency
              ? {
                groupKey: `$${dto.groupBy}`,
                currency: { $ifNull: ['$currency', DEFAULT_CURRENCY] },
              }
              : `$${dto.groupBy}`,
            count: { $sum: 1 },
            ...(selectedFields.includes('amount')
              ? { totalAmount: { $sum: '$amount' } }
              : {}),
          },
        },
        { $sort: { count: dto.sortOrder === 'asc' ? 1 : -1 } },
        { $limit: limit },
        {
          $project: {
            _id: 0,
            [dto.groupBy]: splitDealsByCurrency ? '$_id.groupKey' : '$_id',
            ...(splitDealsByCurrency ? { currency: '$_id.currency' } : {}),
            count: 1,
            ...(selectedFields.includes('amount') ? { totalAmount: 1 } : {}),
          },
        },
      ];

      let results: unknown[] = [];
      if (entity === 'leads') {
        results = await this.leadModel.aggregate(groupPipeline).exec();
      } else if (entity === 'deals') {
        results = await this.dealModel.aggregate(groupPipeline).exec();
      } else if (entity === 'activities' && this.activityModel) {
        results = await this.activityModel.aggregate(groupPipeline).exec();
      } else if (entity === 'tasks' && this.taskModel) {
        results = await this.taskModel.aggregate(groupPipeline).exec();
      }

      return {
        entity,
        groupBy: dto.groupBy,
        totalRows: results.length,
        rows: results,
        financialDataHidden,
        generatedAt: new Date().toISOString(),
      };
    }

    // Tabular projection
    const sortField = dto.sortBy || 'createdAt';
    const sortDirection = dto.sortOrder === 'asc' ? 1 : -1;
    const projectionFields =
      entity === 'deals' &&
        selectedFields.includes('amount') &&
        !selectedFields.includes('currency')
        ? [...selectedFields, 'currency']
        : selectedFields;

    let rows: unknown[] = [];
    if (entity === 'leads') {
      rows = await this.leadModel
        .find(filter)
        .select(projectionFields.join(' '))
        .sort({ [sortField]: sortDirection })
        .limit(limit)
        .lean()
        .exec();
    } else if (entity === 'deals') {
      rows = await this.dealModel
        .find(filter)
        .select(projectionFields.join(' '))
        .sort({ [sortField]: sortDirection })
        .limit(limit)
        .lean()
        .exec();
    } else if (entity === 'activities' && this.activityModel) {
      rows = await this.activityModel
        .find(filter)
        .select(projectionFields.join(' '))
        .sort({ [sortField]: sortDirection })
        .limit(limit)
        .lean()
        .exec();
    } else if (entity === 'tasks' && this.taskModel) {
      rows = await this.taskModel
        .find(filter)
        .select(projectionFields.join(' '))
        .sort({ [sortField]: sortDirection })
        .limit(limit)
        .lean()
        .exec();
    }

    return {
      entity,
      totalRows: rows.length,
      rows,
      financialDataHidden,
      generatedAt: new Date().toISOString(),
    };
  }

  // ── 12. Streaming Export Report ────────────────────────────────────────────
  async exportReport(scope: DataScope, dto: ExportQueryDto, res: Response) {
    return this.exportService.exportReport(scope, dto, res);
  }

  // ── 13. Contacts & Companies Role-Scoped Dashboard ────────────────────────
  async getContactsCompaniesDashboard(
    scope: DataScope,
    query?: ContactsCompaniesDashboardQueryDto,
  ) {
    const epoch = await this.getCurrentDealsEpoch();
    const cacheKey = buildDashboardCacheKey(
      scope,
      'contacts-companies',
      query ? (query as unknown as Record<string, unknown>) : undefined,
      epoch,
    );

    return this.cacheService.getOrSet(
      cacheKey,
      DASHBOARD_CACHE_TTLS.CONTACTS_COMPANIES,
      async () =>
        query?.ownerId || query?.scopeMode
          ? this.contactCompanyAnalyticsService.getDashboard(scope, query)
          : this.contactCompanyAnalyticsService.getDashboard(scope),
    );
  }

  // ── 14. Role-Scoped Sales & Deals Dashboard (SELF/TEAM/DEPARTMENT/ORG) ───
  async getSalesDashboard(scope: DataScope, query: SalesDashboardQueryDto) {
    if (!this.salesDashboardAnalyticsService) {
      throw new BadRequestException(
        'Sales dashboard analytics service is not initialized.',
      );
    }
    const epoch = await this.getCurrentDealsEpoch();
    const cacheKey = buildDashboardCacheKey(
      scope,
      'sales-dashboard',
      query as unknown as Record<string, unknown>,
      epoch,
    );

    return this.cacheService.getOrSet(
      cacheKey,
      DASHBOARD_CACHE_TTLS.SALES_DASHBOARD,
      async () =>
        this.salesDashboardAnalyticsService!.getSalesDashboard(scope, query),
    );
  }

  // ── 15. Role-Scoped Products & CPQ Dashboard (SELF/TEAM/DEPT/ORG) ────────
  async getProductsDashboard(
    scope: DataScope,
    query: ProductsDashboardQueryDto,
    fieldPermissions: ProductAnalyticsFieldPermissions,
  ) {
    if (!this.productAnalyticsService) {
      throw new BadRequestException(
        'Product analytics service is not initialized.',
      );
    }
    const epoch = await this.getCurrentDealsEpoch();
    const cacheKey = buildDashboardCacheKey(
      scope,
      'products-dashboard',
      {
        ...(query as unknown as Record<string, unknown>),
        _caller: scope.callerUserId.toString(),
        _cost: fieldPermissions.canViewCost,
        _margin: fieldPermissions.canViewMargin,
        _floor: fieldPermissions.canViewFloorPrice,
        _disc: fieldPermissions.canApproveDiscount,
      },
      epoch,
    );

    return this.cacheService.getOrSet(
      cacheKey,
      DASHBOARD_CACHE_TTLS.PRODUCTS_DASHBOARD,
      async () =>
        this.productAnalyticsService!.getProductsDashboard(
          scope,
          query,
          fieldPermissions,
        ),
    );
  }

  async exportProductsDashboardCsv(
    scope: DataScope,
    query: ProductsDashboardQueryDto,
    fieldPermissions: ProductAnalyticsFieldPermissions,
    res: Response,
  ) {
    if (!this.productAnalyticsService) {
      throw new BadRequestException(
        'Product analytics service is not initialized.',
      );
    }
    return this.productAnalyticsService.exportProductsDashboardCsv(
      scope,
      query,
      fieldPermissions,
      res,
    );
  }
}
