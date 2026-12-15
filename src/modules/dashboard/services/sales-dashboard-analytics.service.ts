import { ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { DataScopeService } from './data-scope.service';
import { Deal, DealDocumentType } from '../../deals/schemas/deal.schema';
import {
  DealStage,
  STAGE_METADATA,
  STAGE_ORDER,
} from '../../deals/constants/deal-stage.constant';
import { DealStatus } from '../../deals/constants/deal-status.constant';
import {
  DEFAULT_CURRENCY,
  DEFAULT_STAGE_FORECAST_MAP,
  DealApprovalStatus,
  DealRiskLevel,
  ForecastCategory,
  fromMinorUnits,
} from '../../deals/constants/deal.constant';
import { DealMapper, DealLean } from '../../deals/mappers/deal.mapper';
import {
  Quotation,
  QuotationDocument,
} from '../../quotations/schemas/quotation.schema';
import { QuotationStatus } from '../../quotations/constants/quotation-status.constant';
import { Task, TaskDocument } from '../../tasks/schemas/task.schema';
import {
  TERMINAL_TASK_STATUSES,
  TaskStatus,
} from '../../tasks/constants/task-status.constant';
import {
  CrmActivity,
  CrmActivityDocument,
  ActivityEntityType,
} from '../../../common/schemas/crm-activity.schema';
import { SalesQuota, SalesQuotaDocument } from '../schemas/sales-quota.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { UserStatus } from '../../users/constants/user-status.constant';
import {
  Employee,
  EmployeeDocument,
} from '../../employees/schemas/employee.schema';
import { Role, RoleDocument } from '../../roles/schemas/role.schema';
import { SystemRole } from '../../roles/constants/role.constant';
import { DataScope, ScopeLevel } from '../types/data-scope.types';
import { SalesDashboardQueryDto } from '../dto/sales-dashboard-query.dto';

export type SalesDashboardRoleView =
  | 'PERSONAL'
  | 'TEAM'
  | 'DEPARTMENT'
  | 'BUSINESS_HEAD'
  | 'ORGANIZATION'
  | 'RESTRICTED';

export interface SalesCurrencyBreakdownItem {
  currency: string;
  openCount: number;
  openAmount: number | null;
  weightedAmount: number | null;
  wonCount: number;
  wonAmount: number | null;
  lostCount: number;
  lostAmount: number | null;
}

export interface SalesPipelineStageSummary {
  stage: string;
  label: string;
  order: number;
  count: number;
  amount: number | null;
  weightedAmount: number | null;
  avgProbability: number;
}

export interface SalesForecastCategorySummary {
  category: string;
  count: number;
  amount: number | null;
  weightedAmount: number | null;
}

export interface SalesMonthlyTrendPoint {
  month: string;
  dealsCreated: number;
  dealsWon: number;
  revenueWon: number | null;
  weightedPipeline: number | null;
}

export interface SalesAtRiskDealItem {
  dealId: string;
  title: string;
  stage: string;
  status: string;
  amount: number | null;
  currency: string;
  expectedCloseDate: string | null;
  ownerId: string | null;
  ownerName: string;
  daysStalled: number;
  daysInCurrentStage: number;
  riskLevel: string;
  riskReasons: string[];
}

export interface SalesActionDealItem {
  dealId: string;
  title: string;
  stage: string;
  amount: number | null;
  currency: string;
  expectedCloseDate: string | null;
  nextStep: string | null;
  ownerId: string | null;
  ownerName: string;
  approvalStatus: string;
}

export interface SalesPendingQuotationItem {
  id: string;
  quoteNumber: string;
  title: string | null;
  status: string;
  dealId: string | null;
  grandTotal: number | null;
  currency: string;
  expiryDate: string | null;
  ownerId: string;
}

export interface SalesTeamMemberPerformance {
  userId: string;
  name: string;
  email: string;
  roleKeys: string[];
  openDeals: number;
  wonDeals: number;
  lostDeals: number;
  winRate: number;
  openPipelineValue: number | null;
  weightedPipelineValue: number | null;
  closedWonRevenue: number | null;
  quotaAmount: number | null;
  quotaAttainmentPercent: number | null;
  overdueDealsCount: number;
  highRiskDealsCount: number;
  activitiesCount: number;
}

export interface SalesManagerComparisonRow {
  managerId: string;
  managerName: string;
  email: string;
  teamSize: number;
  totalDeals: number;
  openDeals: number;
  wonDeals: number;
  lostDeals: number;
  winRate: number;
  openPipelineValue: number | null;
  weightedPipelineValue: number | null;
  closedWonRevenue: number | null;
  quotaTarget: number | null;
  quotaAttainmentPercent: number | null;
  overdueDealsCount: number;
}

export interface SalesHeadComparisonRow {
  salesHeadId: string;
  salesHeadName: string;
  email: string;
  managersCount: number;
  teamSize: number;
  totalDeals: number;
  openDeals: number;
  wonDeals: number;
  lostDeals: number;
  winRate: number;
  openPipelineValue: number | null;
  weightedPipelineValue: number | null;
  closedWonRevenue: number | null;
  quotaTarget: number | null;
  quotaAttainmentPercent: number | null;
  overdueDealsCount: number;
}

export interface SalesDashboardDrillDownContext {
  targetUserId: string;
  targetName: string;
  targetEmail: string;
  targetRoleKeys: string[];
  scopeMode: 'SELF' | 'SUBTREE';
  effectiveOwnerIdsCount: number;
  hierarchyPath: Array<{
    userId: string;
    name: string;
    roleKeys: string[];
  }>;
}

export interface SalesDashboardResponse {
  scopeLevel: ScopeLevel;
  roleView: SalesDashboardRoleView;
  financialDataHidden: boolean;
  generatedAt: string;
  period: {
    preset: string;
    startDate: string | null;
    endDate: string | null;
    currency: string;
  };
  kpis: {
    totalDeals: number;
    openDeals: number;
    wonDeals: number;
    lostDeals: number;
    winRate: number;
    avgSalesCycleDays: number;
    periodDealsCreated: number;
    periodWonDeals: number;
    periodWonRevenue: number | null;
    totalPipelineValue: number | null;
    weightedPipelineValue: number | null;
    closedWonRevenue: number | null;
    avgDealSize: number | null;
    quotaTarget: number | null;
    quotaAttainmentPercent: number | null;
    closingThisWeekCount: number;
    overdueDealsCount: number;
    highRiskDealsCount: number;
    pendingApprovalsCount: number;
    stalledDealsCount: number;
  };
  currencyBreakdown: SalesCurrencyBreakdownItem[];
  pipelineStages: SalesPipelineStageSummary[];
  forecastCategories: SalesForecastCategorySummary[];
  monthlyTrends: SalesMonthlyTrendPoint[];
  lossAnalysis: {
    byReason: Array<{
      reason: string;
      count: number;
      lostValue: number | null;
    }>;
    byCompetitor: Array<{
      competitor: string;
      count: number;
      lostValue: number | null;
    }>;
  };
  agingAnalysis: {
    avgOpenAgeDays: number;
    avgWonCycleDays: number;
    buckets: Array<{
      label: string;
      count: number;
      amount: number | null;
    }>;
  };
  atRiskDeals: SalesAtRiskDealItem[];
  actionCenter: {
    dealsClosingSoon: SalesActionDealItem[];
    overdueDeals: SalesActionDealItem[];
    stalledDeals: SalesActionDealItem[];
    dealsMissingNextStep: SalesActionDealItem[];
    pendingApprovals: SalesActionDealItem[];
    pendingQuotations: SalesPendingQuotationItem[];
    overdueTasksCount: number;
    upcomingTasksCount: number;
    recentActivities: Array<{
      id: string;
      type: string;
      subject: string;
      entityType: string;
      entityId: string;
      activityDate: string;
      performedBy: string;
    }>;
  };
  teamPerformance?: SalesTeamMemberPerformance[];
  managerComparison?: SalesManagerComparisonRow[];
  salesHeadComparison?: SalesHeadComparisonRow[];
  drillDownContext?: SalesDashboardDrillDownContext;
  orgOverview?: {
    unassignedDealsCount: number;
    activeSalesHeadsCount: number;
    activeSalesManagersCount: number;
    activeSalesExecutivesCount: number;
    quotaConfiguredUsersCount: number;
  };
}

interface LeanDealDashboardRow {
  _id: Types.ObjectId;
  title: string;
  stage: DealStage;
  status: DealStatus;
  amount: number;
  currency?: string;
  probability: number;
  forecastCategory?: ForecastCategory;
  expectedCloseDate?: Date | null;
  actualCloseDate?: Date | null;
  companyId?: Types.ObjectId | null;
  contactId?: Types.ObjectId | null;
  ownerId?: Types.ObjectId | null;
  nextStep?: string | null;
  lossReasonCategory?: string | null;
  lostReason?: string | null;
  competitor?: string | null;
  lostCompetitor?: string | null;
  approvalStatus?: DealApprovalStatus;
  lastActivityAt?: Date | null;
  lastStageChangedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

@Injectable()
export class SalesDashboardAnalyticsService {
  constructor(
    @InjectModel(Deal.name)
    private readonly dealModel: Model<DealDocumentType>,
    @InjectModel(Quotation.name)
    private readonly quotationModel: Model<QuotationDocument>,
    @InjectModel(Task.name)
    private readonly taskModel: Model<TaskDocument>,
    @InjectModel(CrmActivity.name)
    private readonly activityModel: Model<CrmActivityDocument>,
    @InjectModel(SalesQuota.name)
    private readonly quotaModel: Model<SalesQuotaDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Employee.name)
    private readonly employeeModel: Model<EmployeeDocument>,
    @InjectModel(Role.name)
    private readonly roleModel: Model<RoleDocument>,
    @Optional()
    private readonly dataScopeService?: DataScopeService,
  ) {}

  private resolvePeriodBounds(query: SalesDashboardQueryDto): {
    preset: string;
    startDate: Date | null;
    endDate: Date | null;
  } {
    if (query.startDate || query.endDate) {
      const start = query.startDate ? new Date(query.startDate) : null;
      const end = query.endDate ? new Date(query.endDate) : null;
      if (end) {
        end.setUTCHours(23, 59, 59, 999);
      }
      return {
        preset: query.period || 'custom',
        startDate: start,
        endDate: end,
      };
    }

    const now = new Date();
    const preset = query.period || 'month';
    if (preset === 'today') {
      const start = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      );
      const end = new Date(
        Date.UTC(
          now.getUTCFullYear(),
          now.getUTCMonth(),
          now.getUTCDate(),
          23,
          59,
          59,
          999,
        ),
      );
      return { preset, startDate: start, endDate: end };
    }
    if (preset === 'week') {
      const end = new Date(now);
      end.setUTCHours(23, 59, 59, 999);
      const start = new Date(end.getTime() - 6 * 24 * 60 * 60 * 1000);
      start.setUTCHours(0, 0, 0, 0);
      return { preset, startDate: start, endDate: end };
    }
    if (preset === 'quarter') {
      const qStartMonth = Math.floor(now.getUTCMonth() / 3) * 3;
      const start = new Date(Date.UTC(now.getUTCFullYear(), qStartMonth, 1));
      const end = new Date(
        Date.UTC(now.getUTCFullYear(), qStartMonth + 3, 0, 23, 59, 59, 999),
      );
      return { preset, startDate: start, endDate: end };
    }
    if (preset === 'year') {
      const start = new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
      const end = new Date(
        Date.UTC(now.getUTCFullYear(), 11, 31, 23, 59, 59, 999),
      );
      return { preset, startDate: start, endDate: end };
    }
    if (preset === 'custom') {
      return { preset, startDate: null, endDate: null };
    }

    // Default 'month'
    const start = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    const end = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59, 999),
    );
    return { preset: 'month', startDate: start, endDate: end };
  }

  private resolveRoleView(scope: DataScope): SalesDashboardRoleView {
    if (!scope.canViewFinancial) {
      return 'RESTRICTED';
    }
    switch (scope.scopeLevel) {
      case 'SELF':
        return 'PERSONAL';
      case 'TEAM':
        return 'TEAM';
      case 'SALES_DEPARTMENT':
        return 'DEPARTMENT';
      case 'SALES_ORGANIZATION':
        return 'BUSINESS_HEAD';
      case 'ORGANIZATION':
        return 'ORGANIZATION';
      default:
        return 'PERSONAL';
    }
  }

  private buildLast6MonthKeys(now: Date): string[] {
    const keys: string[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1),
      );
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, '0');
      keys.push(`${y}-${m}`);
    }
    return keys;
  }

  async getSalesDashboard(
    scope: DataScope,
    query: SalesDashboardQueryDto,
  ): Promise<SalesDashboardResponse> {
    const canSeeMoney = scope.canViewFinancial;
    const targetCurrency = (query.currency || DEFAULT_CURRENCY).toUpperCase();
    const { preset, startDate, endDate } = this.resolvePeriodBounds(query);
    const now = new Date();
    const nowMs = now.getTime();
    const weekAhead = new Date(nowMs + 7 * 24 * 60 * 60 * 1000);
    const currentYear = now.getUTCFullYear();

    const scopeMode: 'SELF' | 'SUBTREE' = query.scopeMode ?? 'SUBTREE';
    let effectiveOwnerIds = scope.ownerIds;
    let requestedOwnerId: Types.ObjectId | null = null;
    if (query.ownerId) {
      const targetOwnerId = new Types.ObjectId(query.ownerId);
      requestedOwnerId = targetOwnerId;
      const permitted = scope.ownerIds.some((id) => id.equals(targetOwnerId));
      if (!permitted) {
        throw new ForbiddenException(
          'Requested ownerId is outside your authorized data scope.',
        );
      }
      if (scopeMode === 'SUBTREE' && this.dataScopeService) {
        const subtreeIds =
          await this.dataScopeService.resolveAuthorizedSubtreeForTarget(
            scope,
            targetOwnerId,
          );
        effectiveOwnerIds =
          subtreeIds.length > 0 ? subtreeIds : [targetOwnerId];
      } else {
        effectiveOwnerIds = [targetOwnerId];
      }
    }

    const isUnfilteredOrgScope =
      scope.scopeLevel === 'ORGANIZATION' &&
      scope.ownerIds.length > 0 &&
      !query.ownerId;

    const dealMatch: Record<string, unknown> = {
      deletedAt: null,
      ...(isUnfilteredOrgScope ? {} : { ownerId: { $in: effectiveOwnerIds } }),
    };
    if (query.currency) {
      dealMatch.currency = targetCurrency;
    }

    const [
      deals,
      quotations,
      overdueTasksCount,
      upcomingTasksCount,
      recentActivitiesRaw,
      activitiesPerUserAgg,
      quotasRaw,
      usersRaw,
      employeesRaw,
      rolesRaw,
      unassignedDealsCount,
    ] = await Promise.all([
      effectiveOwnerIds.length === 0
        ? Promise.resolve<LeanDealDashboardRow[]>([])
        : this.dealModel
            .find(dealMatch)
            .select(
              'title stage status amount currency probability forecastCategory expectedCloseDate actualCloseDate companyId contactId ownerId nextStep lossReasonCategory lostReason competitor lostCompetitor approvalStatus lastActivityAt lastStageChangedAt createdAt updatedAt',
            )
            .lean<LeanDealDashboardRow[]>()
            .exec(),
      effectiveOwnerIds.length === 0
        ? Promise.resolve([])
        : this.quotationModel
            .find({
              deletedAt: null,
              isLatestRevision: true,
              ...(isUnfilteredOrgScope
                ? {}
                : { ownerId: { $in: effectiveOwnerIds } }),
              status: {
                $in: [
                  QuotationStatus.DRAFT,
                  QuotationStatus.PENDING_APPROVAL,
                  QuotationStatus.APPROVED,
                  QuotationStatus.SENT,
                  QuotationStatus.VIEWED,
                ],
              },
            })
            .select(
              '_id quoteNumber title status dealId grandTotalMinor currency expiryDate ownerId updatedAt',
            )
            .sort({ updatedAt: -1 })
            .limit(12)
            .lean()
            .exec(),
      effectiveOwnerIds.length === 0
        ? Promise.resolve(0)
        : this.taskModel
            .countDocuments({
              deletedAt: null,
              ...(isUnfilteredOrgScope
                ? {}
                : { assignedTo: { $in: effectiveOwnerIds } }),
              dueDate: { $lt: now },
              status: { $nin: TERMINAL_TASK_STATUSES },
            })
            .exec(),
      effectiveOwnerIds.length === 0
        ? Promise.resolve(0)
        : this.taskModel
            .countDocuments({
              deletedAt: null,
              ...(isUnfilteredOrgScope
                ? {}
                : { assignedTo: { $in: effectiveOwnerIds } }),
              dueDate: { $gte: now, $lte: weekAhead },
              status: {
                $in: [TaskStatus.PENDING, TaskStatus.IN_PROGRESS],
              },
            })
            .exec(),
      effectiveOwnerIds.length === 0
        ? Promise.resolve([])
        : this.activityModel
            .find({
              deletedAt: null,
              ...(isUnfilteredOrgScope
                ? {}
                : { performedBy: { $in: effectiveOwnerIds } }),
              entityType: {
                $in: [
                  ActivityEntityType.DEAL,
                  ActivityEntityType.CONTACT,
                  ActivityEntityType.COMPANY,
                ],
              },
            })
            .select(
              '_id type subject entityType entityId activityDate performedBy',
            )
            .sort({ activityDate: -1 })
            .limit(10)
            .lean()
            .exec(),
      effectiveOwnerIds.length === 0
        ? Promise.resolve<Array<{ _id: Types.ObjectId; count: number }>>([])
        : this.activityModel
            .aggregate<{ _id: Types.ObjectId; count: number }>([
              {
                $match: {
                  deletedAt: null,
                  ...(isUnfilteredOrgScope
                    ? {}
                    : { performedBy: { $in: effectiveOwnerIds } }),
                },
              },
              { $group: { _id: '$performedBy', count: { $sum: 1 } } },
            ])
            .exec(),
      effectiveOwnerIds.length === 0
        ? Promise.resolve([])
        : this.quotaModel
            .find({
              deletedAt: null,
              userId: { $in: effectiveOwnerIds },
              year: currentYear,
              month:
                preset === 'month'
                  ? { $in: [null, now.getUTCMonth() + 1] }
                  : null,
              ...(query.currency ? { currency: targetCurrency } : {}),
            })
            .select('userId quotaAmount currency month')
            .lean()
            .exec(),
      scope.ownerIds.length === 0
        ? Promise.resolve([])
        : this.userModel
            .find({
              _id: { $in: scope.ownerIds },
              status: UserStatus.ACTIVE,
              deletedAt: null,
            })
            .select('_id email roleIds')
            .lean()
            .exec(),
      scope.ownerIds.length === 0
        ? Promise.resolve([])
        : this.employeeModel
            .find({
              userId: { $in: scope.ownerIds },
              deletedAt: null,
            })
            .select('_id userId firstName lastName reportingManagerId')
            .lean()
            .exec(),
      this.roleModel.find({ isActive: true }).select('_id key').lean().exec(),
      scope.scopeLevel === 'ORGANIZATION'
        ? this.dealModel
            .countDocuments({ deletedAt: null, ownerId: null })
            .exec()
        : Promise.resolve(0),
    ]);

    const roleKeyById = new Map<string, string>(
      rolesRaw.map((r) => [r._id.toString(), r.key]),
    );
    const empByUserId = new Map(
      employeesRaw
        .filter((e) => e.userId)
        .map((e) => [e.userId!.toString(), e]),
    );
    const empById = new Map(employeesRaw.map((e) => [e._id.toString(), e]));

    const userMetaMap = new Map<
      string,
      { name: string; email: string; roleKeys: string[] }
    >();
    for (const u of usersRaw) {
      const uid = u._id.toString();
      const emp = empByUserId.get(uid);
      const name = emp
        ? `${emp.firstName} ${emp.lastName}`.trim()
        : u.email.split('@')[0];
      const roleKeys = (u.roleIds || [])
        .map((rid) => roleKeyById.get(rid.toString()))
        .filter((k): k is string => Boolean(k));
      userMetaMap.set(uid, { name, email: u.email, roleKeys });
    }

    const resolveOwnerName = (ownerId?: Types.ObjectId | null): string => {
      if (!ownerId) return 'Unassigned';
      const uid = ownerId.toString();
      return userMetaMap.get(uid)?.name || `User ${uid.slice(-6)}`;
    };

    const activityCountByUser = new Map<string, number>(
      activitiesPerUserAgg.map((a) => [a._id.toString(), a.count]),
    );

    const dealVolumeByCurrency = new Map<string, number>();
    for (const d of deals) {
      const c = (d.currency || DEFAULT_CURRENCY).toUpperCase();
      dealVolumeByCurrency.set(
        c,
        (dealVolumeByCurrency.get(c) || 0) + Number(d.amount || 0),
      );
    }

    let headlineCurrency = targetCurrency;
    if (!query.currency) {
      if (dealVolumeByCurrency.has(DEFAULT_CURRENCY)) {
        headlineCurrency = DEFAULT_CURRENCY;
      } else if (dealVolumeByCurrency.size > 0) {
        headlineCurrency = Array.from(dealVolumeByCurrency.entries()).sort(
          (a, b) => b[1] - a[1],
        )[0][0];
      } else if (quotasRaw.length > 0) {
        headlineCurrency = (
          quotasRaw[0].currency || DEFAULT_CURRENCY
        ).toUpperCase();
      }
    }

    const currentMonth = now.getUTCMonth() + 1;
    const quotaByUser = new Map<string, number>();
    const quotaPriorityByUser = new Map<string, 'MONTH' | 'ANNUAL'>();
    for (const q of quotasRaw) {
      const qCurr = (q.currency || DEFAULT_CURRENCY).toUpperCase();
      if (qCurr !== headlineCurrency) continue;
      const uid = q.userId.toString();
      const qMonth = (q as { month?: number | null }).month ?? null;
      const isMonthlyMatch = preset === 'month' && qMonth === currentMonth;
      const isAnnualFallback = qMonth === null;

      if (isMonthlyMatch) {
        quotaByUser.set(uid, q.quotaAmount || 0);
        quotaPriorityByUser.set(uid, 'MONTH');
      } else if (isAnnualFallback && quotaPriorityByUser.get(uid) !== 'MONTH') {
        quotaByUser.set(uid, q.quotaAmount || 0);
        quotaPriorityByUser.set(uid, 'ANNUAL');
      }
    }

    // Initialize stage and forecast accumulators
    const stageAccum = new Map<
      DealStage,
      { count: number; amount: number; weightedAmount: number; probSum: number }
    >();
    for (const st of Object.values(DealStage)) {
      stageAccum.set(st, {
        count: 0,
        amount: 0,
        weightedAmount: 0,
        probSum: 0,
      });
    }

    const forecastAccum = new Map<
      ForecastCategory,
      { count: number; amount: number; weightedAmount: number }
    >();
    for (const cat of Object.values(ForecastCategory)) {
      forecastAccum.set(cat, { count: 0, amount: 0, weightedAmount: 0 });
    }

    const currencyAccum = new Map<
      string,
      {
        openCount: number;
        openAmount: number;
        weightedAmount: number;
        wonCount: number;
        wonAmount: number;
        lostCount: number;
        lostAmount: number;
      }
    >();

    const last6Months = this.buildLast6MonthKeys(now);
    const monthlyMap = new Map<
      string,
      {
        dealsCreated: number;
        dealsWon: number;
        revenueWon: number;
        weightedPipeline: number;
      }
    >();
    for (const m of last6Months) {
      monthlyMap.set(m, {
        dealsCreated: 0,
        dealsWon: 0,
        revenueWon: 0,
        weightedPipeline: 0,
      });
    }

    const lossReasonMap = new Map<
      string,
      { count: number; lostValue: number }
    >();
    const competitorMap = new Map<
      string,
      { count: number; lostValue: number }
    >();

    const agingBuckets: Array<{
      label: string;
      min: number;
      max: number;
      count: number;
      amount: number;
    }> = [
      { label: '0-7d', min: 0, max: 7, count: 0, amount: 0 },
      { label: '8-14d', min: 8, max: 14, count: 0, amount: 0 },
      { label: '15-30d', min: 15, max: 30, count: 0, amount: 0 },
      { label: '31-60d', min: 31, max: 60, count: 0, amount: 0 },
      {
        label: '60d+',
        min: 61,
        max: Number.MAX_SAFE_INTEGER,
        count: 0,
        amount: 0,
      },
    ];

    const perUserStats = new Map<
      string,
      {
        openDeals: number;
        wonDeals: number;
        lostDeals: number;
        openPipelineValue: number;
        weightedPipelineValue: number;
        closedWonRevenue: number;
        overdueDealsCount: number;
        highRiskDealsCount: number;
      }
    >();
    for (const uid of effectiveOwnerIds) {
      perUserStats.set(uid.toString(), {
        openDeals: 0,
        wonDeals: 0,
        lostDeals: 0,
        openPipelineValue: 0,
        weightedPipelineValue: 0,
        closedWonRevenue: 0,
        overdueDealsCount: 0,
        highRiskDealsCount: 0,
      });
    }

    let totalDeals = 0;
    let openDeals = 0;
    let wonDeals = 0;
    let lostDeals = 0;
    let totalPipelineValue = 0;
    let weightedPipelineValue = 0;
    let closedWonRevenue = 0;
    let periodDealsCreated = 0;
    let periodWonDeals = 0;
    let periodWonRevenue = 0;
    let wonCycleSum = 0;
    let wonCycleCount = 0;
    let openAgeSum = 0;
    let closingThisWeekCount = 0;
    let overdueDealsCount = 0;
    let highRiskDealsCount = 0;
    let pendingApprovalsCount = 0;
    let stalledDealsCount = 0;

    const atRiskDealsAll: Array<SalesAtRiskDealItem & { rawAmount: number }> =
      [];
    const dealsClosingSoon: SalesActionDealItem[] = [];
    const overdueDealsList: SalesActionDealItem[] = [];
    const stalledDealsList: SalesActionDealItem[] = [];
    const dealsMissingNextStepList: SalesActionDealItem[] = [];
    const pendingApprovalsList: SalesActionDealItem[] = [];

    for (const d of deals) {
      const amount = Number(d.amount || 0);
      const curr = (d.currency || DEFAULT_CURRENCY).toUpperCase();
      const prob = Number(
        d.probability ?? STAGE_METADATA[d.stage]?.defaultProbability ?? 10,
      );
      const weighted = Number(((amount * prob) / 100).toFixed(2));
      const ownerStr = d.ownerId ? d.ownerId.toString() : null;
      const matchesHeadlineCurrency = curr === headlineCurrency;
      const userStat =
        matchesHeadlineCurrency && ownerStr
          ? perUserStats.get(ownerStr)
          : undefined;

      if (!currencyAccum.has(curr)) {
        currencyAccum.set(curr, {
          openCount: 0,
          openAmount: 0,
          weightedAmount: 0,
          wonCount: 0,
          wonAmount: 0,
          lostCount: 0,
          lostAmount: 0,
        });
      }
      const cEntry = currencyAccum.get(curr)!;

      const createdAt = d.createdAt ? new Date(d.createdAt) : null;
      const risk = DealMapper.computeRiskAssessment(d as unknown as DealLean);
      const actionItem: SalesActionDealItem = {
        dealId: d._id.toString(),
        title: d.title,
        stage: d.stage,
        amount: canSeeMoney ? Number(amount.toFixed(2)) : null,
        currency: curr,
        expectedCloseDate: d.expectedCloseDate
          ? new Date(d.expectedCloseDate).toISOString().slice(0, 10)
          : null,
        nextStep: d.nextStep ?? null,
        ownerId: ownerStr,
        ownerName: resolveOwnerName(d.ownerId),
        approvalStatus: d.approvalStatus || DealApprovalStatus.NOT_REQUIRED,
      };

      if (d.status === DealStatus.OPEN) {
        cEntry.openCount += 1;
        cEntry.openAmount += amount;
        cEntry.weightedAmount += weighted;

        if (d.expectedCloseDate) {
          const closeDt = new Date(d.expectedCloseDate);
          if (closeDt < now) {
            overdueDealsList.push(actionItem);
          } else if (closeDt <= weekAhead) {
            dealsClosingSoon.push(actionItem);
          }
        }

        const lastTouch = d.lastActivityAt
          ? new Date(d.lastActivityAt).getTime()
          : d.updatedAt
            ? new Date(d.updatedAt).getTime()
            : createdAt
              ? createdAt.getTime()
              : nowMs;
        const daysStalled = Math.max(
          0,
          Math.floor((nowMs - lastTouch) / 86400000),
        );
        if (daysStalled >= 14) {
          stalledDealsList.push(actionItem);
        }
        if (!d.nextStep || !d.nextStep.trim()) {
          dealsMissingNextStepList.push(actionItem);
        }
        if (d.approvalStatus === DealApprovalStatus.PENDING_APPROVAL) {
          pendingApprovalsList.push(actionItem);
        }
        if (risk.riskReasons.length > 0) {
          atRiskDealsAll.push({
            dealId: d._id.toString(),
            title: d.title,
            stage: d.stage,
            status: d.status,
            amount: canSeeMoney ? Number(amount.toFixed(2)) : null,
            rawAmount: amount,
            currency: curr,
            expectedCloseDate: d.expectedCloseDate
              ? new Date(d.expectedCloseDate).toISOString().slice(0, 10)
              : null,
            ownerId: ownerStr,
            ownerName: resolveOwnerName(d.ownerId),
            daysStalled,
            daysInCurrentStage: risk.daysInCurrentStage,
            riskLevel: risk.riskLevel,
            riskReasons: risk.riskReasons,
          });
        }
      } else if (d.status === DealStatus.WON) {
        cEntry.wonCount += 1;
        cEntry.wonAmount += amount;
      } else if (d.status === DealStatus.LOST) {
        cEntry.lostCount += 1;
        cEntry.lostAmount += amount;
      }

      if (!matchesHeadlineCurrency) {
        continue;
      }

      totalDeals++;

      // Stage accumulation
      const stEntry = stageAccum.get(d.stage);
      if (stEntry) {
        stEntry.count += 1;
        stEntry.amount += amount;
        stEntry.weightedAmount += weighted;
        stEntry.probSum += prob;
      }

      // Forecast category accumulation
      const fCat =
        d.forecastCategory ||
        DEFAULT_STAGE_FORECAST_MAP[d.stage] ||
        ForecastCategory.PIPELINE;
      const fEntry = forecastAccum.get(fCat);
      if (fEntry) {
        fEntry.count += 1;
        fEntry.amount += amount;
        fEntry.weightedAmount += weighted;
      }

      // Period tracking
      if (
        createdAt &&
        (!startDate || createdAt >= startDate) &&
        (!endDate || createdAt <= endDate)
      ) {
        periodDealsCreated++;
      }

      if (createdAt) {
        const mKey = `${createdAt.getUTCFullYear()}-${String(createdAt.getUTCMonth() + 1).padStart(2, '0')}`;
        const mBucket = monthlyMap.get(mKey);
        if (mBucket) {
          mBucket.dealsCreated += 1;
          if (d.status === DealStatus.OPEN) {
            mBucket.weightedPipeline += weighted;
          }
        }
      }

      if (d.status === DealStatus.OPEN) {
        openDeals++;
        totalPipelineValue += amount;
        weightedPipelineValue += weighted;

        openAgeSum += risk.dealAgeDays;
        for (const bucket of agingBuckets) {
          if (
            risk.dealAgeDays >= bucket.min &&
            risk.dealAgeDays <= bucket.max
          ) {
            bucket.count += 1;
            bucket.amount += amount;
            break;
          }
        }

        if (userStat) {
          userStat.openDeals += 1;
          userStat.openPipelineValue += amount;
          userStat.weightedPipelineValue += weighted;
        }

        if (d.expectedCloseDate) {
          const closeDt = new Date(d.expectedCloseDate);
          if (closeDt < now) {
            overdueDealsCount++;
            if (userStat) userStat.overdueDealsCount += 1;
          } else if (closeDt <= weekAhead) {
            closingThisWeekCount++;
          }
        }

        const lastTouch = d.lastActivityAt
          ? new Date(d.lastActivityAt).getTime()
          : d.updatedAt
            ? new Date(d.updatedAt).getTime()
            : createdAt
              ? createdAt.getTime()
              : nowMs;
        const daysStalled = Math.max(
          0,
          Math.floor((nowMs - lastTouch) / 86400000),
        );
        if (daysStalled >= 14) {
          stalledDealsCount++;
        }

        if (d.approvalStatus === DealApprovalStatus.PENDING_APPROVAL) {
          pendingApprovalsCount++;
        }

        if (risk.riskLevel === DealRiskLevel.HIGH) {
          highRiskDealsCount++;
          if (userStat) userStat.highRiskDealsCount += 1;
        }
      } else if (d.status === DealStatus.WON) {
        wonDeals++;
        closedWonRevenue += amount;

        if (userStat) {
          userStat.wonDeals += 1;
          userStat.closedWonRevenue += amount;
        }

        const closeRef = d.actualCloseDate
          ? new Date(d.actualCloseDate)
          : d.updatedAt
            ? new Date(d.updatedAt)
            : createdAt;
        if (closeRef && createdAt) {
          wonCycleSum += Math.max(
            0,
            Math.round((closeRef.getTime() - createdAt.getTime()) / 86400000),
          );
          wonCycleCount++;
        }
        if (
          closeRef &&
          (!startDate || closeRef >= startDate) &&
          (!endDate || closeRef <= endDate)
        ) {
          periodWonDeals++;
          periodWonRevenue += amount;
        }
        if (closeRef) {
          const wKey = `${closeRef.getUTCFullYear()}-${String(closeRef.getUTCMonth() + 1).padStart(2, '0')}`;
          const mBucket = monthlyMap.get(wKey);
          if (mBucket) {
            mBucket.dealsWon += 1;
            mBucket.revenueWon += amount;
          }
        }
      } else if (d.status === DealStatus.LOST) {
        lostDeals++;

        if (userStat) {
          userStat.lostDeals += 1;
        }

        const reasonKey =
          d.lossReasonCategory?.trim() || d.lostReason?.trim() || 'UNSPECIFIED';
        const rEntry = lossReasonMap.get(reasonKey) ?? {
          count: 0,
          lostValue: 0,
        };
        rEntry.count += 1;
        rEntry.lostValue += amount;
        lossReasonMap.set(reasonKey, rEntry);

        const compKey = d.competitor?.trim() || d.lostCompetitor?.trim();
        if (compKey) {
          const compEntry = competitorMap.get(compKey) ?? {
            count: 0,
            lostValue: 0,
          };
          compEntry.count += 1;
          compEntry.lostValue += amount;
          competitorMap.set(compKey, compEntry);
        }
      }
    }

    const closedTotal = wonDeals + lostDeals;
    const winRate =
      closedTotal > 0 ? Number(((wonDeals / closedTotal) * 100).toFixed(2)) : 0;
    const avgSalesCycleDays =
      wonCycleCount > 0 ? Math.round(wonCycleSum / wonCycleCount) : 0;
    const avgOpenAgeDays =
      openDeals > 0 ? Math.round(openAgeSum / openDeals) : 0;
    const avgDealSize = wonDeals > 0 ? closedWonRevenue / wonDeals : 0;

    let totalQuotaTarget = 0;
    let hasAnyQuota = false;
    for (const uid of effectiveOwnerIds) {
      const q = quotaByUser.get(uid.toString());
      if (q !== undefined) {
        totalQuotaTarget += q;
        hasAnyQuota = true;
      }
    }
    const quotaAttainmentPercent =
      canSeeMoney && hasAnyQuota && totalQuotaTarget > 0
        ? Number(((closedWonRevenue / totalQuotaTarget) * 100).toFixed(2))
        : null;

    // Sort atRiskDeals by HIGH first, then amount descending
    atRiskDealsAll.sort((a, b) => {
      const rank = (lvl: string) =>
        lvl === 'HIGH' ? 3 : lvl === 'MEDIUM' ? 2 : 1;
      const diff = rank(b.riskLevel) - rank(a.riskLevel);
      if (diff !== 0) return diff;
      return b.rawAmount - a.rawAmount;
    });

    const currencyBreakdown: SalesCurrencyBreakdownItem[] = Array.from(
      currencyAccum.entries(),
    ).map(([currency, val]) => ({
      currency,
      openCount: val.openCount,
      openAmount: canSeeMoney ? Number(val.openAmount.toFixed(2)) : null,
      weightedAmount: canSeeMoney
        ? Number(val.weightedAmount.toFixed(2))
        : null,
      wonCount: val.wonCount,
      wonAmount: canSeeMoney ? Number(val.wonAmount.toFixed(2)) : null,
      lostCount: val.lostCount,
      lostAmount: canSeeMoney ? Number(val.lostAmount.toFixed(2)) : null,
    }));

    const pipelineStages: SalesPipelineStageSummary[] = Object.values(DealStage)
      .sort((a, b) => STAGE_ORDER[a] - STAGE_ORDER[b])
      .map((stage) => {
        const entry = stageAccum.get(stage)!;
        return {
          stage,
          label: STAGE_METADATA[stage]?.name || stage,
          order: STAGE_ORDER[stage] || 0,
          count: entry.count,
          amount: canSeeMoney ? Number(entry.amount.toFixed(2)) : null,
          weightedAmount: canSeeMoney
            ? Number(entry.weightedAmount.toFixed(2))
            : null,
          avgProbability:
            entry.count > 0 ? Math.round(entry.probSum / entry.count) : 0,
        };
      });

    const forecastCategories: SalesForecastCategorySummary[] = Object.values(
      ForecastCategory,
    ).map((category) => {
      const entry = forecastAccum.get(category)!;
      return {
        category,
        count: entry.count,
        amount: canSeeMoney ? Number(entry.amount.toFixed(2)) : null,
        weightedAmount: canSeeMoney
          ? Number(entry.weightedAmount.toFixed(2))
          : null,
      };
    });

    const monthlyTrends: SalesMonthlyTrendPoint[] = last6Months.map((month) => {
      const entry = monthlyMap.get(month)!;
      return {
        month,
        dealsCreated: entry.dealsCreated,
        dealsWon: entry.dealsWon,
        revenueWon: canSeeMoney ? Number(entry.revenueWon.toFixed(2)) : null,
        weightedPipeline: canSeeMoney
          ? Number(entry.weightedPipeline.toFixed(2))
          : null,
      };
    });

    const pendingQuotations: SalesPendingQuotationItem[] = quotations.map(
      (q) => {
        const qCurr = (q.currency || DEFAULT_CURRENCY).toUpperCase();
        return {
          id: q._id.toString(),
          quoteNumber: q.quoteNumber,
          title: q.title ?? null,
          status: q.status,
          dealId: q.dealId ? q.dealId.toString() : null,
          grandTotal: canSeeMoney
            ? fromMinorUnits(q.grandTotalMinor || 0, qCurr)
            : null,
          currency: qCurr,
          expiryDate: q.expiryDate
            ? new Date(q.expiryDate).toISOString().slice(0, 10)
            : null,
          ownerId: q.ownerId.toString(),
        };
      },
    );

    const response: SalesDashboardResponse = {
      scopeLevel: scope.scopeLevel,
      roleView: this.resolveRoleView(scope),
      financialDataHidden: !canSeeMoney,
      generatedAt: now.toISOString(),
      period: {
        preset,
        startDate: startDate ? startDate.toISOString().slice(0, 10) : null,
        endDate: endDate ? endDate.toISOString().slice(0, 10) : null,
        currency: headlineCurrency,
      },
      kpis: {
        totalDeals,
        openDeals,
        wonDeals,
        lostDeals,
        winRate,
        avgSalesCycleDays,
        periodDealsCreated,
        periodWonDeals,
        periodWonRevenue: canSeeMoney
          ? Number(periodWonRevenue.toFixed(2))
          : null,
        totalPipelineValue: canSeeMoney
          ? Number(totalPipelineValue.toFixed(2))
          : null,
        weightedPipelineValue: canSeeMoney
          ? Number(weightedPipelineValue.toFixed(2))
          : null,
        closedWonRevenue: canSeeMoney
          ? Number(closedWonRevenue.toFixed(2))
          : null,
        avgDealSize: canSeeMoney ? Number(avgDealSize.toFixed(2)) : null,
        quotaTarget:
          canSeeMoney && hasAnyQuota
            ? Number(totalQuotaTarget.toFixed(2))
            : null,
        quotaAttainmentPercent,
        closingThisWeekCount,
        overdueDealsCount,
        highRiskDealsCount,
        pendingApprovalsCount,
        stalledDealsCount,
      },
      currencyBreakdown,
      pipelineStages,
      forecastCategories,
      monthlyTrends,
      lossAnalysis: {
        byReason: Array.from(lossReasonMap.entries())
          .map(([reason, v]) => ({
            reason,
            count: v.count,
            lostValue: canSeeMoney ? Number(v.lostValue.toFixed(2)) : null,
          }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 10),
        byCompetitor: Array.from(competitorMap.entries())
          .map(([competitor, v]) => ({
            competitor,
            count: v.count,
            lostValue: canSeeMoney ? Number(v.lostValue.toFixed(2)) : null,
          }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 10),
      },
      agingAnalysis: {
        avgOpenAgeDays,
        avgWonCycleDays: avgSalesCycleDays,
        buckets: agingBuckets.map((b) => ({
          label: b.label,
          count: b.count,
          amount: canSeeMoney ? Number(b.amount.toFixed(2)) : null,
        })),
      },
      atRiskDeals: atRiskDealsAll.slice(0, 15).map((item) => ({
        dealId: item.dealId,
        title: item.title,
        stage: item.stage,
        status: item.status,
        amount: item.amount,
        currency: item.currency,
        expectedCloseDate: item.expectedCloseDate,
        ownerId: item.ownerId,
        ownerName: item.ownerName,
        daysStalled: item.daysStalled,
        daysInCurrentStage: item.daysInCurrentStage,
        riskLevel: item.riskLevel,
        riskReasons: item.riskReasons,
      })),
      actionCenter: {
        dealsClosingSoon: dealsClosingSoon.slice(0, 10),
        overdueDeals: overdueDealsList.slice(0, 10),
        stalledDeals: stalledDealsList.slice(0, 10),
        dealsMissingNextStep: dealsMissingNextStepList.slice(0, 10),
        pendingApprovals: pendingApprovalsList.slice(0, 10),
        pendingQuotations,
        overdueTasksCount,
        upcomingTasksCount,
        recentActivities: recentActivitiesRaw.map((a) => ({
          id: a._id.toString(),
          type: a.type,
          subject: a.subject,
          entityType: a.entityType,
          entityId: a.entityId.toString(),
          activityDate: a.activityDate
            ? new Date(a.activityDate).toISOString()
            : now.toISOString(),
          performedBy: a.performedBy.toString(),
        })),
      },
    };

    if (scope.scopeLevel !== 'SELF') {
      const teamPerformance: SalesTeamMemberPerformance[] =
        effectiveOwnerIds.map((uid) => {
          const uidStr = uid.toString();
          const meta = userMetaMap.get(uidStr);
          const stat = perUserStats.get(uidStr)!;
          const closed = stat.wonDeals + stat.lostDeals;
          const qAmt = quotaByUser.get(uidStr);
          const attainment =
            canSeeMoney && qAmt !== undefined && qAmt > 0
              ? Number(((stat.closedWonRevenue / qAmt) * 100).toFixed(2))
              : null;
          return {
            userId: uidStr,
            name: meta?.name || `User ${uidStr.slice(-6)}`,
            email: meta?.email || '',
            roleKeys: meta?.roleKeys || [],
            openDeals: stat.openDeals,
            wonDeals: stat.wonDeals,
            lostDeals: stat.lostDeals,
            winRate:
              closed > 0
                ? Number(((stat.wonDeals / closed) * 100).toFixed(2))
                : 0,
            openPipelineValue: canSeeMoney
              ? Number(stat.openPipelineValue.toFixed(2))
              : null,
            weightedPipelineValue: canSeeMoney
              ? Number(stat.weightedPipelineValue.toFixed(2))
              : null,
            closedWonRevenue: canSeeMoney
              ? Number(stat.closedWonRevenue.toFixed(2))
              : null,
            quotaAmount:
              canSeeMoney && qAmt !== undefined
                ? Number(qAmt.toFixed(2))
                : null,
            quotaAttainmentPercent: attainment,
            overdueDealsCount: stat.overdueDealsCount,
            highRiskDealsCount: stat.highRiskDealsCount,
            activitiesCount: activityCountByUser.get(uidStr) || 0,
          };
        });
      teamPerformance.sort(
        (a, b) =>
          (b.closedWonRevenue ?? 0) - (a.closedWonRevenue ?? 0) ||
          b.wonDeals - a.wonDeals,
      );
      response.teamPerformance = teamPerformance;
    }

    if (
      scope.scopeLevel === 'SALES_DEPARTMENT' ||
      scope.scopeLevel === 'SALES_ORGANIZATION' ||
      scope.scopeLevel === 'ORGANIZATION'
    ) {
      const managerRollups = new Map<
        string,
        {
          managerId: string;
          managerName: string;
          email: string;
          memberIds: Set<string>;
          totalDeals: number;
          openDeals: number;
          wonDeals: number;
          lostDeals: number;
          openPipelineValue: number;
          weightedPipelineValue: number;
          closedWonRevenue: number;
          quotaTarget: number;
          hasQuota: boolean;
          overdueDealsCount: number;
        }
      >();

      const resolveNearestManagerUserId = (userIdStr: string): string => {
        const meta = userMetaMap.get(userIdStr);
        if (meta?.roleKeys.includes(SystemRole.SALES_MANAGER)) {
          return userIdStr;
        }
        let cursorEmp = empByUserId.get(userIdStr);
        const visited = new Set<string>([userIdStr]);
        while (cursorEmp?.reportingManagerId) {
          const mgrEmp = empById.get(cursorEmp.reportingManagerId.toString());
          if (!mgrEmp?.userId) break;
          const mgrUserIdStr = mgrEmp.userId.toString();
          if (visited.has(mgrUserIdStr)) break;
          visited.add(mgrUserIdStr);
          const mgrMeta = userMetaMap.get(mgrUserIdStr);
          if (
            mgrMeta?.roleKeys.includes(SystemRole.SALES_MANAGER) ||
            mgrMeta?.roleKeys.includes(SystemRole.SALES_HEAD)
          ) {
            return mgrUserIdStr;
          }
          cursorEmp = mgrEmp;
        }
        return userIdStr;
      };

      for (const uid of effectiveOwnerIds) {
        const uidStr = uid.toString();
        const mgrIdStr = resolveNearestManagerUserId(uidStr);
        const mgrMeta = userMetaMap.get(mgrIdStr);
        const uStat = perUserStats.get(uidStr)!;
        const uQuota = quotaByUser.get(uidStr);

        if (!managerRollups.has(mgrIdStr)) {
          managerRollups.set(mgrIdStr, {
            managerId: mgrIdStr,
            managerName: mgrMeta?.name || `Manager ${mgrIdStr.slice(-6)}`,
            email: mgrMeta?.email || '',
            memberIds: new Set<string>(),
            totalDeals: 0,
            openDeals: 0,
            wonDeals: 0,
            lostDeals: 0,
            openPipelineValue: 0,
            weightedPipelineValue: 0,
            closedWonRevenue: 0,
            quotaTarget: 0,
            hasQuota: false,
            overdueDealsCount: 0,
          });
        }
        const rollup = managerRollups.get(mgrIdStr)!;
        rollup.memberIds.add(uidStr);
        rollup.openDeals += uStat.openDeals;
        rollup.wonDeals += uStat.wonDeals;
        rollup.lostDeals += uStat.lostDeals;
        rollup.totalDeals += uStat.openDeals + uStat.wonDeals + uStat.lostDeals;
        rollup.openPipelineValue += uStat.openPipelineValue;
        rollup.weightedPipelineValue += uStat.weightedPipelineValue;
        rollup.closedWonRevenue += uStat.closedWonRevenue;
        rollup.overdueDealsCount += uStat.overdueDealsCount;
        if (uQuota !== undefined) {
          rollup.quotaTarget += uQuota;
          rollup.hasQuota = true;
        }
      }

      response.managerComparison = Array.from(managerRollups.values())
        .map((m) => {
          const closed = m.wonDeals + m.lostDeals;
          return {
            managerId: m.managerId,
            managerName: m.managerName,
            email: m.email,
            teamSize: m.memberIds.size,
            totalDeals: m.totalDeals,
            openDeals: m.openDeals,
            wonDeals: m.wonDeals,
            lostDeals: m.lostDeals,
            winRate:
              closed > 0 ? Number(((m.wonDeals / closed) * 100).toFixed(2)) : 0,
            openPipelineValue: canSeeMoney
              ? Number(m.openPipelineValue.toFixed(2))
              : null,
            weightedPipelineValue: canSeeMoney
              ? Number(m.weightedPipelineValue.toFixed(2))
              : null,
            closedWonRevenue: canSeeMoney
              ? Number(m.closedWonRevenue.toFixed(2))
              : null,
            quotaTarget:
              canSeeMoney && m.hasQuota
                ? Number(m.quotaTarget.toFixed(2))
                : null,
            quotaAttainmentPercent:
              canSeeMoney && m.hasQuota && m.quotaTarget > 0
                ? Number(
                    ((m.closedWonRevenue / m.quotaTarget) * 100).toFixed(2),
                  )
                : null,
            overdueDealsCount: m.overdueDealsCount,
          };
        })
        .sort(
          (a, b) =>
            (b.closedWonRevenue ?? 0) - (a.closedWonRevenue ?? 0) ||
            b.totalDeals - a.totalDeals,
        );
    }

    if (
      scope.scopeLevel === 'SALES_ORGANIZATION' ||
      scope.scopeLevel === 'ORGANIZATION'
    ) {
      const headRollups = new Map<
        string,
        {
          salesHeadId: string;
          salesHeadName: string;
          email: string;
          managerIds: Set<string>;
          memberIds: Set<string>;
          totalDeals: number;
          openDeals: number;
          wonDeals: number;
          lostDeals: number;
          openPipelineValue: number;
          weightedPipelineValue: number;
          closedWonRevenue: number;
          quotaTarget: number;
          hasQuota: boolean;
          overdueDealsCount: number;
        }
      >();

      const resolveNearestSalesHeadUserId = (
        userIdStr: string,
      ): string | null => {
        const meta = userMetaMap.get(userIdStr);
        if (meta?.roleKeys.includes(SystemRole.SALES_HEAD)) {
          return userIdStr;
        }
        let cursorEmp = empByUserId.get(userIdStr);
        const visited = new Set<string>([userIdStr]);
        while (cursorEmp?.reportingManagerId) {
          const mgrEmp = empById.get(cursorEmp.reportingManagerId.toString());
          if (!mgrEmp?.userId) break;
          const mgrUserIdStr = mgrEmp.userId.toString();
          if (visited.has(mgrUserIdStr)) break;
          visited.add(mgrUserIdStr);
          const mgrMeta = userMetaMap.get(mgrUserIdStr);
          if (mgrMeta?.roleKeys.includes(SystemRole.SALES_HEAD)) {
            return mgrUserIdStr;
          }
          cursorEmp = mgrEmp;
        }
        return null;
      };

      for (const uid of effectiveOwnerIds) {
        const uidStr = uid.toString();
        const headIdStr = resolveNearestSalesHeadUserId(uidStr);
        if (!headIdStr) continue;
        const headMeta = userMetaMap.get(headIdStr);
        const uMeta = userMetaMap.get(uidStr);
        const uStat = perUserStats.get(uidStr)!;
        const uQuota = quotaByUser.get(uidStr);

        if (!headRollups.has(headIdStr)) {
          headRollups.set(headIdStr, {
            salesHeadId: headIdStr,
            salesHeadName:
              headMeta?.name || `Sales Head ${headIdStr.slice(-6)}`,
            email: headMeta?.email || '',
            managerIds: new Set<string>(),
            memberIds: new Set<string>(),
            totalDeals: 0,
            openDeals: 0,
            wonDeals: 0,
            lostDeals: 0,
            openPipelineValue: 0,
            weightedPipelineValue: 0,
            closedWonRevenue: 0,
            quotaTarget: 0,
            hasQuota: false,
            overdueDealsCount: 0,
          });
        }
        const rollup = headRollups.get(headIdStr)!;
        rollup.memberIds.add(uidStr);
        if (uMeta?.roleKeys.includes(SystemRole.SALES_MANAGER)) {
          rollup.managerIds.add(uidStr);
        }
        rollup.openDeals += uStat.openDeals;
        rollup.wonDeals += uStat.wonDeals;
        rollup.lostDeals += uStat.lostDeals;
        rollup.totalDeals += uStat.openDeals + uStat.wonDeals + uStat.lostDeals;
        rollup.openPipelineValue += uStat.openPipelineValue;
        rollup.weightedPipelineValue += uStat.weightedPipelineValue;
        rollup.closedWonRevenue += uStat.closedWonRevenue;
        rollup.overdueDealsCount += uStat.overdueDealsCount;
        if (uQuota !== undefined) {
          rollup.quotaTarget += uQuota;
          rollup.hasQuota = true;
        }
      }

      response.salesHeadComparison = Array.from(headRollups.values())
        .map((h) => {
          const closed = h.wonDeals + h.lostDeals;
          return {
            salesHeadId: h.salesHeadId,
            salesHeadName: h.salesHeadName,
            email: h.email,
            managersCount: h.managerIds.size,
            teamSize: h.memberIds.size,
            totalDeals: h.totalDeals,
            openDeals: h.openDeals,
            wonDeals: h.wonDeals,
            lostDeals: h.lostDeals,
            winRate:
              closed > 0 ? Number(((h.wonDeals / closed) * 100).toFixed(2)) : 0,
            openPipelineValue: canSeeMoney
              ? Number(h.openPipelineValue.toFixed(2))
              : null,
            weightedPipelineValue: canSeeMoney
              ? Number(h.weightedPipelineValue.toFixed(2))
              : null,
            closedWonRevenue: canSeeMoney
              ? Number(h.closedWonRevenue.toFixed(2))
              : null,
            quotaTarget:
              canSeeMoney && h.hasQuota
                ? Number(h.quotaTarget.toFixed(2))
                : null,
            quotaAttainmentPercent:
              canSeeMoney && h.hasQuota && h.quotaTarget > 0
                ? Number(
                    ((h.closedWonRevenue / h.quotaTarget) * 100).toFixed(2),
                  )
                : null,
            overdueDealsCount: h.overdueDealsCount,
          };
        })
        .sort(
          (a, b) =>
            (b.closedWonRevenue ?? 0) - (a.closedWonRevenue ?? 0) ||
            b.totalDeals - a.totalDeals,
        );

      let activeSalesHeadsCount = 0;
      let activeSalesManagersCount = 0;
      let activeSalesExecutivesCount = 0;
      for (const meta of userMetaMap.values()) {
        if (meta.roleKeys.includes(SystemRole.SALES_HEAD)) {
          activeSalesHeadsCount++;
        }
        if (meta.roleKeys.includes(SystemRole.SALES_MANAGER)) {
          activeSalesManagersCount++;
        }
        if (meta.roleKeys.includes(SystemRole.SALES_EXECUTIVE)) {
          activeSalesExecutivesCount++;
        }
      }
      response.orgOverview = {
        unassignedDealsCount:
          scope.scopeLevel === 'ORGANIZATION' ? unassignedDealsCount : 0,
        activeSalesHeadsCount,
        activeSalesManagersCount,
        activeSalesExecutivesCount,
        quotaConfiguredUsersCount: quotaByUser.size,
      };
    }

    if (requestedOwnerId) {
      const targetStr = requestedOwnerId.toString();
      const targetMeta = userMetaMap.get(targetStr);
      const hierarchyPath: Array<{
        userId: string;
        name: string;
        roleKeys: string[];
      }> = [];
      let cursorUid: string | null = targetStr;
      const visited = new Set<string>();
      const scopeSet = new Set(scope.ownerIds.map((id) => id.toString()));
      while (cursorUid && !visited.has(cursorUid)) {
        visited.add(cursorUid);
        if (!scopeSet.has(cursorUid)) break;
        const meta = userMetaMap.get(cursorUid);
        hierarchyPath.unshift({
          userId: cursorUid,
          name: meta?.name || `User ${cursorUid.slice(-6)}`,
          roleKeys: meta?.roleKeys || [],
        });
        const emp = empByUserId.get(cursorUid);
        if (!emp?.reportingManagerId) break;
        const mgrEmp = empById.get(emp.reportingManagerId.toString());
        cursorUid = mgrEmp?.userId ? mgrEmp.userId.toString() : null;
      }

      response.drillDownContext = {
        targetUserId: targetStr,
        targetName: targetMeta?.name || `User ${targetStr.slice(-6)}`,
        targetEmail: targetMeta?.email || '',
        targetRoleKeys: targetMeta?.roleKeys || [],
        scopeMode,
        effectiveOwnerIdsCount: effectiveOwnerIds.length,
        hierarchyPath,
      };
    }

    return response;
  }
}
