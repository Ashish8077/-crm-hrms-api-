import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  Req,
  Res,
  HttpStatus,
  HttpCode,
  Optional,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiParam,
  ApiBearerAuth,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { ParseObjectIdPipe } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import {
  RequirePermissions,
  RequireAnyPermission,
} from '../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import { DataScopeService } from './services/data-scope.service';
import { isOwnerIdAllowedInScope } from './types/data-scope.types';
import { DEFAULT_CURRENCY } from '../deals/constants/deal.constant';
import { DashboardService } from './dashboard.service';
import { ProductAnalyticsService } from './services/product-analytics.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant';
import {
  KpiQueryDto,
  FunnelQueryDto,
  PerformanceQueryDto,
  ActivityQueryDto,
  LeaderboardQueryDto,
  QuotaQueryDto,
  SetQuotaDto,
  ForecastQueryDto,
  CustomReportDto,
  ExportQueryDto,
  SalesDashboardQueryDto,
  ProductsDashboardQueryDto,
  ContactsCompaniesDashboardQueryDto,
} from './dto';

@ApiTags('CRM - Analytics & Reports')
@ApiBearerAuth('access-token')
@Controller({ path: 'analytics', version: '1' })
export class DashboardController {
  constructor(
    private readonly dataScopeService: DataScopeService,
    private readonly dashboardService: DashboardService,
    @Optional()
    private readonly productAnalyticsService?: ProductAnalyticsService,
    @Optional()
    private readonly auditLogsService?: AuditLogsService,
  ) {}

  private async recordAuditSafe(
    actorId: Types.ObjectId | string,
    action: AuditAction,
    details: Record<string, unknown>,
    req?: AuthenticatedRequest,
    targetId?: Types.ObjectId | string | null,
  ): Promise<void> {
    if (!this.auditLogsService) return;
    try {
      await this.auditLogsService.createAuditLog({
        actorId:
          typeof actorId === 'string' ? new Types.ObjectId(actorId) : actorId,
        action,
        targetModel: AuditTargetModel.USER,
        targetId:
          targetId && Types.ObjectId.isValid(targetId)
            ? typeof targetId === 'string'
              ? new Types.ObjectId(targetId)
              : targetId
            : null,
        details,
        ipAddress: req?.ip ?? null,
        userAgent: req?.headers['user-agent'] ?? null,
      });
    } catch {
      // Best-effort analytics audit trail; never fail dashboard reads on audit errors
    }
  }

  @Get('sales-hierarchy')
  @ApiOperation({
    summary:
      'Authorized scoped Sales reporting hierarchy nodes without pagination truncation or HR employees.view requirement',
  })
  @ApiOkResponse({
    description:
      'Flat list of active Sales users in caller DataScope with reportingManagerEmployeeId and reportingManagerUserId links',
  })
  @RequireAnyPermission(
    PermissionKeys.DEALS_VIEW,
    PermissionKeys.LEADS_VIEW,
    PermissionKeys.REPORTS_VIEW,
    PermissionKeys.SALES_REPORTS_VIEW,
    PermissionKeys.SALES_TARGETS_VIEW,
  )
  async getSalesHierarchy(@Req() req: AuthenticatedRequest) {
    const data = await this.dataScopeService.resolveScopedAssigneeSummaries(
      req.user,
    );
    return { success: true, data };
  }

  @Get('kpis')
  @ApiOperation({ summary: 'Executive KPI summary across all CRM modules' })
  @ApiOkResponse({ description: 'Executive aggregated KPIs' })
  @RequireAnyPermission(
    PermissionKeys.REPORTS_VIEW,
    PermissionKeys.SALES_REPORTS_VIEW,
  )
  async getKpis(@Query() query: KpiQueryDto, @Req() req: AuthenticatedRequest) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user);
    const data = await this.dashboardService.getKpis(scope, query);
    return { success: true, data };
  }

  @Get('funnel')
  @ApiOperation({
    summary: 'Lead Funnel & Deal Pipeline combined stages analytics',
  })
  @ApiOkResponse({
    description: 'Lead funnel and opportunity pipeline distribution',
  })
  @RequireAnyPermission(
    PermissionKeys.REPORTS_VIEW,
    PermissionKeys.SALES_REPORTS_VIEW,
  )
  async getFunnel(
    @Query() query: FunnelQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user);
    const data = await this.dashboardService.getFunnel(scope, query);
    return { success: true, data };
  }

  @Get('performance')
  @ApiOperation({ summary: 'Sales performance and revenue trends over time' })
  @ApiOkResponse({ description: 'Historical revenue and conversion trends' })
  @RequireAnyPermission(
    PermissionKeys.REPORTS_VIEW,
    PermissionKeys.SALES_PERFORMANCE_VIEW,
    PermissionKeys.SALES_REPORTS_VIEW,
  )
  async getPerformance(
    @Query() query: PerformanceQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user);
    const data = await this.dashboardService.getPerformance(scope, query);
    return { success: true, data };
  }

  @Get('activities')
  @ApiOperation({
    summary: 'CRM activities breakdown and task completion analytics',
  })
  @ApiOkResponse({ description: 'Activity metrics and task completion rates' })
  @RequireAnyPermission(
    PermissionKeys.REPORTS_VIEW,
    PermissionKeys.SALES_REPORTS_VIEW,
  )
  async getActivities(
    @Query() query: ActivityQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user);
    const data = await this.dashboardService.getActivities(scope, query);
    return { success: true, data };
  }

  @Get('leaderboard')
  @ApiOperation({ summary: 'Sales team performance leaderboard rankings' })
  @ApiOkResponse({
    description: 'Ranked sales representative performance metrics',
  })
  @RequireAnyPermission(
    PermissionKeys.REPORTS_VIEW,
    PermissionKeys.SALES_PERFORMANCE_VIEW,
    PermissionKeys.SALES_REPORTS_VIEW,
  )
  async getLeaderboard(
    @Query() query: LeaderboardQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user, {
      includeOrgOwnerIds: true,
    });
    const data = await this.dashboardService.getLeaderboard(scope, query);
    return { success: true, data };
  }

  @Get('rep/:userId')
  @ApiOperation({
    summary: 'Individual sales representative operational cockpit',
  })
  @ApiParam({
    name: 'userId',
    description: 'User ObjectId of sales rep',
    example: '6af1234567890abcdef12345',
  })
  @ApiOkResponse({ description: 'Individual sales rep KPIs and attainment' })
  @RequireAnyPermission(
    PermissionKeys.REPORTS_VIEW,
    PermissionKeys.SALES_PERFORMANCE_VIEW,
    PermissionKeys.SALES_REPORTS_VIEW,
  )
  async getRepDashboard(
    @Param('userId', ParseObjectIdPipe) userId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user);
    const data = await this.dashboardService.getRepDashboard(scope, userId);
    await this.recordAuditSafe(
      req.user.userId,
      AuditAction.DASHBOARD_DRILLDOWN_ACCESSED,
      { view: 'rep', targetUserId: userId, scopeLevel: scope.scopeLevel },
      req,
      userId,
    );
    return { success: true, data };
  }

  @Get('quota')
  @ApiOperation({ summary: 'Sales quota attainment vs actual closed revenue' })
  @ApiOkResponse({ description: 'Quota attainment records' })
  @RequireAnyPermission(
    PermissionKeys.REPORTS_VIEW,
    PermissionKeys.SALES_TARGETS_VIEW,
  )
  async getQuota(
    @Query() query: QuotaQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user, {
      includeOrgOwnerIds: true,
    });
    const data = await this.dashboardService.getQuota(scope, query);
    return { success: true, data };
  }

  @Post('quota')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Set or update sales quota target for a representative',
  })
  @ApiCreatedResponse({ description: 'Quota assigned successfully' })
  @RequirePermissions(PermissionKeys.SALES_TARGETS_MANAGE)
  async setQuota(@Body() dto: SetQuotaDto, @Req() req: AuthenticatedRequest) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user);
    const targetUserId = new Types.ObjectId(dto.userId);
    if (!isOwnerIdAllowedInScope(targetUserId, scope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Cannot manage sales target outside your authorized data scope',
        HttpStatus.FORBIDDEN,
      );
    }

    const callerUserId = new Types.ObjectId(req.user.userId);
    const data = await this.dashboardService.setQuota(callerUserId, dto);
    await this.recordAuditSafe(
      callerUserId,
      AuditAction.SALES_QUOTA_UPDATED,
      {
        targetUserId: dto.userId,
        year: dto.year,
        month: dto.month ?? null,
        quotaAmount: dto.quotaAmount,
        currency:
          (data as { currency?: string } | null)?.currency ??
          dto.currency ??
          DEFAULT_CURRENCY,
      },
      req,
      dto.userId,
    );
    return { success: true, data };
  }

  @Get('daily-summary')
  @ApiOperation({
    summary: 'Actionable daily summary for immediate focus and follow-ups',
  })
  @ApiOkResponse({ description: 'Daily summary counts and priorities' })
  @RequireAnyPermission(
    PermissionKeys.REPORTS_VIEW,
    PermissionKeys.SALES_REPORTS_VIEW,
  )
  async getDailySummary(@Req() req: AuthenticatedRequest) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user);
    const data = await this.dashboardService.getDailySummary(scope);
    return { success: true, data };
  }

  @Get('conversion')
  @ApiOperation({
    summary: 'Comprehensive lead and deal stage conversion rate analysis',
  })
  @ApiOkResponse({
    description: 'Conversion analytics across channels and stages',
  })
  @RequireAnyPermission(
    PermissionKeys.REPORTS_VIEW,
    PermissionKeys.SALES_REPORTS_VIEW,
  )
  async getConversion(
    @Query() query: KpiQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user);
    const data = await this.dashboardService.getConversion(scope, query);
    return { success: true, data };
  }

  @Get('forecast')
  @ApiOperation({
    summary: 'Weighted revenue forecast and at-risk pipeline health',
  })
  @ApiOkResponse({
    description: 'Forecast projections and stalled opportunities',
  })
  @RequireAnyPermission(
    PermissionKeys.REPORTS_VIEW,
    PermissionKeys.SALES_REPORTS_VIEW,
  )
  async getForecast(
    @Query() query: ForecastQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user);
    const data = await this.dashboardService.getForecast(scope, query);
    return { success: true, data };
  }

  @Post('custom-report')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'On-demand custom tabular and grouped report generator',
  })
  @ApiOkResponse({ description: 'Custom report data payload' })
  @RequireAnyPermission(
    PermissionKeys.REPORTS_VIEW,
    PermissionKeys.SALES_REPORTS_VIEW,
  )
  async runCustomReport(
    @Body() dto: CustomReportDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user);
    const data = await this.dashboardService.runCustomReport(scope, dto);
    return { success: true, data };
  }

  @Get('export')
  @ApiOperation({ summary: 'Stream report data export in CSV or XLSX format' })
  @ApiOkResponse({ description: 'Downloadable stream response' })
  @RequirePermissions(PermissionKeys.REPORTS_EXPORT)
  async exportReport(
    @Query() query: ExportQueryDto,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user);
    await this.recordAuditSafe(
      req.user.userId,
      AuditAction.DASHBOARD_REPORT_EXPORTED,
      {
        exportType: 'custom',
        entity: query.entity,
        format: query.format ?? 'csv',
        scopeLevel: scope.scopeLevel,
        canViewFinancial: scope.canViewFinancial,
      },
      req,
    );
    await this.dashboardService.exportReport(scope, query, res);
  }

  @Get('contacts-companies')
  @ApiOperation({
    summary:
      'Role-scoped Contacts & Companies dashboard analytics (SELF / TEAM / SALES_DEPARTMENT / SALES_ORGANIZATION / ORGANIZATION)',
  })
  @ApiOkResponse({
    description:
      'Scoped contacts & companies KPIs, chart distributions, follow-ups, duplicates, and activity summaries',
  })
  @RequireAnyPermission(
    PermissionKeys.CONTACTS_VIEW,
    PermissionKeys.COMPANIES_VIEW,
    PermissionKeys.SALES_REPORTS_VIEW,
    PermissionKeys.REPORTS_VIEW,
  )
  async getContactsCompaniesDashboard(
    @Req() req: AuthenticatedRequest,
    @Query() query: ContactsCompaniesDashboardQueryDto = {},
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user, {
      includeOrgOwnerIds: true,
    });
    const hasFilter = Boolean(query?.ownerId || query?.scopeMode);
    const data = hasFilter
      ? await this.dashboardService.getContactsCompaniesDashboard(scope, query)
      : await this.dashboardService.getContactsCompaniesDashboard(scope);
    if (query?.ownerId) {
      await this.recordAuditSafe(
        req.user.userId,
        AuditAction.DASHBOARD_DRILLDOWN_ACCESSED,
        {
          view: 'contacts-companies',
          targetUserId: query.ownerId,
          scopeMode: query.scopeMode ?? 'SUBTREE',
          scopeLevel: scope.scopeLevel,
        },
        req,
        query.ownerId,
      );
    }
    return { success: true, data };
  }

  @Get('sales-dashboard')
  @ApiOperation({
    summary:
      'Role-scoped Sales & Deals dashboard analytics (SELF / TEAM / SALES_DEPARTMENT / SALES_ORGANIZATION / ORGANIZATION)',
  })
  @ApiOkResponse({
    description:
      'Scoped sales pipeline, KPIs, multi-currency forecast, team/manager comparison, aging, loss, risk & action center',
  })
  @RequireAnyPermission(
    PermissionKeys.DEALS_VIEW,
    PermissionKeys.SALES_REPORTS_VIEW,
    PermissionKeys.SALES_PERFORMANCE_VIEW,
    PermissionKeys.REPORTS_VIEW,
  )
  async getSalesDashboard(
    @Query() query: SalesDashboardQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user, {
      includeOrgOwnerIds: true,
    });
    const data = await this.dashboardService.getSalesDashboard(scope, query);
    if (query.ownerId) {
      await this.recordAuditSafe(
        req.user.userId,
        AuditAction.DASHBOARD_DRILLDOWN_ACCESSED,
        {
          view: 'sales-dashboard',
          targetUserId: query.ownerId,
          scopeMode: query.scopeMode ?? 'SUBTREE',
          scopeLevel: scope.scopeLevel,
        },
        req,
        query.ownerId,
      );
    }
    return { success: true, data };
  }

  @Get('products-dashboard')
  @ApiOperation({
    summary:
      'Role-scoped Products & CPQ Performance Dashboard (SELF / TEAM / SALES_DEPARTMENT / SALES_ORGANIZATION / ORGANIZATION)',
  })
  @ApiOkResponse({
    description:
      'Scoped product usage, category mix, won value, discount guardrails, recurring MRR/ARR, and team/manager comparisons',
  })
  @RequirePermissions(PermissionKeys.PRODUCTS_ANALYTICS_VIEW)
  async getProductsDashboard(
    @Query() query: ProductsDashboardQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user, {
      includeOrgOwnerIds: true,
    });
    const fieldPerms = this.productAnalyticsService
      ? await this.productAnalyticsService.resolveFieldPermissions(req.user)
      : {
          canViewCost: false,
          canViewMargin: false,
          canViewFloorPrice: false,
          canApproveDiscount: false,
        };
    const data = await this.dashboardService.getProductsDashboard(
      scope,
      query,
      fieldPerms,
    );
    if (query.ownerId) {
      await this.recordAuditSafe(
        req.user.userId,
        AuditAction.DASHBOARD_DRILLDOWN_ACCESSED,
        {
          view: 'products-dashboard',
          targetUserId: query.ownerId,
          scopeMode: query.scopeMode ?? 'SUBTREE',
          scopeLevel: scope.scopeLevel,
        },
        req,
        query.ownerId,
      );
    }
    return { success: true, data };
  }

  @Get('products-dashboard/export')
  @ApiOperation({
    summary: 'Export role-scoped Products & CPQ analytics CSV',
  })
  @RequirePermissions(PermissionKeys.PRODUCTS_ANALYTICS_VIEW)
  @RequireAnyPermission(
    PermissionKeys.PRODUCTS_EXPORT,
    PermissionKeys.REPORTS_EXPORT,
  )
  async exportProductsDashboardCsv(
    @Query() query: ProductsDashboardQueryDto,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const scope = await this.dataScopeService.resolveCallerDataScope(req.user, {
      includeOrgOwnerIds: true,
    });
    const fieldPerms = this.productAnalyticsService
      ? await this.productAnalyticsService.resolveFieldPermissions(req.user)
      : {
          canViewCost: false,
          canViewMargin: false,
          canViewFloorPrice: false,
          canApproveDiscount: false,
        };
    await this.recordAuditSafe(
      req.user.userId,
      AuditAction.DASHBOARD_REPORT_EXPORTED,
      {
        exportType: 'products-dashboard-csv',
        targetUserId: query.ownerId ?? null,
        scopeLevel: scope.scopeLevel,
        canViewFinancial: scope.canViewFinancial,
      },
      req,
    );
    await this.dashboardService.exportProductsDashboardCsv(
      scope,
      query,
      fieldPerms,
      res,
    );
  }
}
