import { ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Response } from 'express';
import { Model, Types } from 'mongoose';
import { DataScopeService } from './data-scope.service';
import { buildCsvDocument } from '../../../common/utils/csv-export.util';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { AuthorizationService } from '../../authorization/authorization.service';
import { Deal, DealDocumentType } from '../../deals/schemas/deal.schema';
import { fromMinorUnits } from '../../deals/constants/deal.constant';
import { DealStatus } from '../../deals/constants/deal-status.constant';
import {
  Employee,
  EmployeeDocument,
} from '../../employees/schemas/employee.schema';
import { EmploymentStatus } from '../../employees/constants/employee.constant';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import {
  Permission,
  PermissionDocument,
} from '../../permissions/schemas/permission.schema';
import {
  DiscountApproval,
  DiscountApprovalDocument,
  DiscountApprovalRequestStatus,
} from '../../products/schemas/discount-approval.schema';
import {
  ProductCategory,
  ProductCategoryDocument,
} from '../../products/schemas/product-category.schema';
import {
  Product,
  ProductDocument,
} from '../../products/schemas/product.schema';
import { ProductType } from '../../products/constants/product-type.constant';
import { QuotationStatus } from '../../quotations/constants/quotation-status.constant';
import {
  Quotation,
  QuotationDocument,
} from '../../quotations/schemas/quotation.schema';
import { SystemRole } from '../../roles/constants/role.constant';
import { Role, RoleDocument } from '../../roles/schemas/role.schema';
import { UserStatus } from '../../users/constants/user-status.constant';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { ProductsDashboardQueryDto } from '../dto/products-dashboard-query.dto';
import {
  DataScope,
  ScopeLevel,
  isOwnerIdAllowedInScope,
  isUnrestrictedOrgScope,
} from '../types/data-scope.types';

export type ProductsDashboardRoleView =
  | 'PERSONAL'
  | 'TEAM'
  | 'DEPARTMENT'
  | 'BUSINESS_HEAD'
  | 'ORGANIZATION'
  | 'RESTRICTED';

export interface ProductAnalyticsFieldPermissions {
  canViewCost: boolean;
  canViewMargin: boolean;
  canViewFloorPrice: boolean;
  canApproveDiscount: boolean;
}

export interface ProductAnalyticsProductMetric {
  productId: string;
  name: string;
  sku: string;
  type: string;
  categoryName: string;
  currency: string;
  selectionCount: number;
  totalQuantity: number;
  dealCount: number;
  wonDealCount: number;
  quotationCount: number;
  conversionRate: number;
  pipelineValue: number | null;
  wonDealValue: number | null;
  quotationValue: number | null;
  avgDiscountPercent: number;
}

export interface ProductsDashboardResponse {
  scopeLevel: ScopeLevel;
  roleView: ProductsDashboardRoleView;
  financialDataHidden: boolean;
  fieldPermissions: ProductAnalyticsFieldPermissions;
  generatedAt: string;
  period: {
    preset: string;
    startDate: string | null;
    endDate: string | null;
    currency: string;
    isMixedCurrency?: boolean;
    currencies?: string[];
  };
  drillDownContext?: {
    targetUserId: string;
    targetName: string;
    targetEmail: string;
    scopeMode: 'SELF' | 'SUBTREE';
    effectiveOwnerIdsCount: number;
  };
  kpis: {
    availableActiveProducts: number;
    availableServices: number;
    availableBundles: number;
    totalCategories: number;
    averageCatalogGrossMarginPercent: number | null;
    dealsUsingProductsCount: number;
    quotationsUsingProductsCount: number;
    openPipelineProductValue: number | null;
    wonDealProductValue: number | null;
    quotationProductValue: number | null;
    productSelectionCount: number;
    pendingDiscountRequestsCount: number;
    discountApprovalRate: number;
    averageDiscountPercent: number;
    belowFloorAlertsCount: number | null;
    recurringMrrTotal: number | null;
    recurringArrTotal: number | null;
    currencyBreakdown?: Array<{
      currency: string;
      pipelineValue: number | null;
      wonDealValue: number | null;
      quotationValue: number | null;
      recurringMrrTotal: number | null;
      recurringArrTotal: number | null;
    }>;
  };
  charts: {
    selectionByCategory: Array<{
      categoryId: string;
      categoryName: string;
      selections: number;
      wonValue: number | null;
      pipelineValue: number | null;
    }>;
    usageTrends: Array<{
      month: string;
      dealSelections: number;
      quoteSelections: number;
      wonValue: number | null;
    }>;
    wonValueByProduct: ProductAnalyticsProductMetric[];
    productConversion: Array<{
      productId: string;
      name: string;
      totalDeals: number;
      wonDeals: number;
      conversionRate: number;
    }>;
    serviceSales: {
      serviceSelectionCount: number;
      serviceDealValue: number | null;
      serviceQuotationValue: number | null;
      estimatedDeliveryHoursTotal: number;
      monthlyServiceTrend: Array<{
        month: string;
        selections: number;
        value: number | null;
      }>;
    };
    discountTrends: Array<{
      month: string;
      avgDiscountPercent: number;
      approvedCount: number;
      pendingCount: number;
      rejectedCount: number;
    }>;
    teamMemberPerformance?: Array<{
      userId: string;
      name: string;
      email: string;
      selectionsCount: number;
      dealsUsingProducts: number;
      wonProductValue: number | null;
      avgDiscountPercent: number;
      pendingDiscounts: number;
    }>;
    managerComparison?: Array<{
      managerId: string;
      managerName: string;
      email: string;
      teamSize: number;
      selectionsCount: number;
      wonProductValue: number | null;
      quotationValue: number | null;
      avgDiscountPercent: number;
    }>;
  };
  tables: {
    mostUsedProducts: ProductAnalyticsProductMetric[];
    underperformingProducts?: Array<{
      productId: string;
      name: string;
      sku: string;
      type: string;
      categoryName: string;
      selectionCount: number;
      wonDealValue: number | null;
    }>;
    recentProductSelections: Array<{
      sourceType: 'DEAL' | 'QUOTATION';
      sourceId: string;
      sourceTitle: string;
      productId: string;
      productName: string;
      quantity: number;
      discountPercent: number;
      lineTotal: number | null;
      currency: string;
      date: string;
    }>;
    pendingDiscountApprovals: Array<{
      id: string;
      requestNumber: string;
      productName: string;
      productSku: string;
      requestedDiscountPercent: number;
      requestedUnitPrice: number | null;
      commercialImpact: number | null;
      floorPriceSnapshot?: number;
      requiredTier: string;
      status: string;
      requestedBy: string;
      expiresAt: string;
    }>;
    recentProductDeals: Array<{
      dealId: string;
      title: string;
      stage: string;
      status: string;
      amount: number | null;
      currency: string;
      productsCount: number;
      ownerName: string;
    }>;
    recentProductQuotations: Array<{
      id: string;
      quoteNumber: string;
      title: string;
      status: string;
      grandTotal: number | null;
      totalMrr: number | null;
      currency: string;
      itemsCount: number;
    }>;
    pricingExceptions: Array<{
      requestNumber: string;
      productName: string;
      requestedDiscountPercent: number;
      commercialImpact: number | null;
      requiredTier: string;
      status: string;
    }>;
  };
}

const SENSITIVE_KEYS = [
  PermissionKeys.PRODUCTS_COST_VIEW,
  PermissionKeys.PRODUCTS_MARGIN_VIEW,
  PermissionKeys.PRODUCTS_FLOOR_PRICE_VIEW,
  PermissionKeys.PRODUCTS_DISCOUNT_APPROVE,
];

function round2(v: number): number {
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

@Injectable()
export class ProductAnalyticsService {
  constructor(
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(ProductCategory.name)
    private readonly categoryModel: Model<ProductCategoryDocument>,
    @InjectModel(DiscountApproval.name)
    private readonly discountApprovalModel: Model<DiscountApprovalDocument>,
    @InjectModel(Deal.name)
    private readonly dealModel: Model<DealDocumentType>,
    @InjectModel(Quotation.name)
    private readonly quotationModel: Model<QuotationDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Employee.name)
    private readonly employeeModel: Model<EmployeeDocument>,
    @InjectModel(Role.name)
    private readonly roleModel: Model<RoleDocument>,
    @InjectModel(Permission.name)
    private readonly permissionModel: Model<PermissionDocument>,
    @Optional()
    private readonly dataScopeService?: DataScopeService,
    @Optional()
    private readonly authorizationService?: AuthorizationService,
  ) {}

  async resolveFieldPermissions(
    caller?: AuthenticatedUser,
  ): Promise<ProductAnalyticsFieldPermissions> {
    if (!caller || !caller.roleIds?.length) {
      return {
        canViewCost: false,
        canViewMargin: false,
        canViewFloorPrice: false,
        canApproveDiscount: false,
      };
    }

    if (this.authorizationService) {
      const authContext =
        await this.authorizationService.resolveUserAuthContext(caller.roleIds);
      if (
        authContext.roles.some(
          (r) => r.key === (SystemRole.SUPER_ADMIN as string),
        )
      ) {
        return {
          canViewCost: true,
          canViewMargin: true,
          canViewFloorPrice: true,
          canApproveDiscount: true,
        };
      }
      const held = new Set(authContext.permissions);
      return {
        canViewCost: held.has(PermissionKeys.PRODUCTS_COST_VIEW),
        canViewMargin: held.has(PermissionKeys.PRODUCTS_MARGIN_VIEW),
        canViewFloorPrice: held.has(PermissionKeys.PRODUCTS_FLOOR_PRICE_VIEW),
        canApproveDiscount: held.has(PermissionKeys.PRODUCTS_DISCOUNT_APPROVE),
      };
    }

    const activeRoles = await this.roleModel
      .find({ _id: { $in: caller.roleIds }, isActive: true })
      .lean()
      .exec();

    if (activeRoles.some((r) => r.key === (SystemRole.SUPER_ADMIN as string))) {
      return {
        canViewCost: true,
        canViewMargin: true,
        canViewFloorPrice: true,
        canApproveDiscount: true,
      };
    }

    const permIds = new Set<string>();
    for (const role of activeRoles) {
      for (const pid of role.permissionIds || []) {
        permIds.add(pid.toString());
      }
    }

    const perms = await this.permissionModel
      .find({ key: { $in: SENSITIVE_KEYS }, isActive: true })
      .lean()
      .exec();

    const held = new Set<string>();
    for (const p of perms) {
      if (permIds.has(p._id.toString())) held.add(p.key);
    }

    return {
      canViewCost: held.has(PermissionKeys.PRODUCTS_COST_VIEW),
      canViewMargin: held.has(PermissionKeys.PRODUCTS_MARGIN_VIEW),
      canViewFloorPrice: held.has(PermissionKeys.PRODUCTS_FLOOR_PRICE_VIEW),
      canApproveDiscount: held.has(PermissionKeys.PRODUCTS_DISCOUNT_APPROVE),
    };
  }

  private resolveDateRange(query: ProductsDashboardQueryDto): {
    preset: string;
    startDate: Date | null;
    endDate: Date | null;
  } {
    const preset = query.period || 'month';
    const now = new Date();
    if (query.startDate || query.endDate) {
      return {
        preset: 'custom',
        startDate: query.startDate ? new Date(query.startDate) : null,
        endDate: query.endDate ? new Date(query.endDate) : null,
      };
    }

    let start: Date | null = null;
    if (preset === 'today') {
      start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    } else if (preset === 'week') {
      start = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (preset === 'month') {
      start = new Date(now.getFullYear(), now.getMonth(), 1);
    } else if (preset === 'quarter') {
      const qMonth = Math.floor(now.getMonth() / 3) * 3;
      start = new Date(now.getFullYear(), qMonth, 1);
    } else if (preset === 'year') {
      start = new Date(now.getFullYear(), 0, 1);
    }

    return { preset, startDate: start, endDate: now };
  }

  private resolveRoleView(scope: DataScope): ProductsDashboardRoleView {
    if (!scope.canViewFinancial) return 'RESTRICTED';
    if (scope.scopeLevel === 'ORGANIZATION') return 'ORGANIZATION';
    if (scope.scopeLevel === 'SALES_ORGANIZATION') return 'BUSINESS_HEAD';
    if (scope.scopeLevel === 'SALES_DEPARTMENT') return 'DEPARTMENT';
    if (scope.scopeLevel === 'TEAM') return 'TEAM';
    return 'PERSONAL';
  }

  async getProductsDashboard(
    scope: DataScope,
    query: ProductsDashboardQueryDto,
    fieldPermissions: ProductAnalyticsFieldPermissions,
  ): Promise<ProductsDashboardResponse> {
    const scopeMode: 'SELF' | 'SUBTREE' = query.scopeMode ?? 'SUBTREE';
    let requestedOwner: Types.ObjectId | null = null;
    if (query.ownerId) {
      const targetOwnerId = new Types.ObjectId(query.ownerId);
      requestedOwner = targetOwnerId;
      if (!isOwnerIdAllowedInScope(targetOwnerId, scope)) {
        throw new ForbiddenException(
          'Requested ownerId filter is outside your authorized DataScope.',
        );
      }
    }

    const { preset, startDate, endDate } = this.resolveDateRange(query);
    const hideFinancial = !scope.canViewFinancial;
    const roleView = this.resolveRoleView(scope);

    // 1. Load shared product catalog & categories
    const productFilter: Record<string, unknown> = { deletedAt: null };
    if (query.categoryId) {
      productFilter.categoryId = new Types.ObjectId(query.categoryId);
    }
    if (query.productId) {
      productFilter._id = new Types.ObjectId(query.productId);
    }

    const [catalogProducts, categories] = await Promise.all([
      this.productModel.find(productFilter).lean().exec(),
      this.categoryModel.find({ deletedAt: null }).lean().exec(),
    ]);

    const categoryMap = new Map<string, string>();
    for (const c of categories) {
      categoryMap.set(c._id.toString(), c.name);
    }

    const productMap = new Map<
      string,
      Product & { _id: Types.ObjectId; categoryName: string }
    >();
    let availableActiveProducts = 0;
    let availableServices = 0;
    let availableBundles = 0;
    let marginSum = 0;
    let marginCount = 0;

    for (const p of catalogProducts) {
      const catName =
        categoryMap.get(p.categoryId?.toString?.() || '') || 'Uncategorized';
      productMap.set(p._id.toString(), { ...p, categoryName: catName });
      if (p.isActive) {
        if (p.type === ProductType.PRODUCT) availableActiveProducts += 1;
        else if (p.type === ProductType.SERVICE) availableServices += 1;
        else if (p.type === ProductType.BUNDLE) availableBundles += 1;
      }
      if (p.unitPrice > 0 && p.costPrice >= 0) {
        marginSum += ((p.unitPrice - p.costPrice) / p.unitPrice) * 100;
        marginCount += 1;
      }
    }

    const averageCatalogGrossMarginPercent =
      fieldPermissions.canViewMargin && !hideFinancial
        ? marginCount > 0
          ? round2(marginSum / marginCount)
          : 0
        : null;

    // 2. Determine target DataScope owner filter
    let effectiveOwnerIds = scope.ownerIds;
    if (requestedOwner) {
      if (scopeMode === 'SUBTREE' && this.dataScopeService) {
        const subtreeIds =
          await this.dataScopeService.resolveAuthorizedSubtreeForTarget(
            scope,
            requestedOwner,
          );
        effectiveOwnerIds =
          subtreeIds.length > 0 ? subtreeIds : [requestedOwner];
      } else {
        effectiveOwnerIds = [requestedOwner];
      }
    }

    const dealScopeFilter: Record<string, unknown> =
      isUnrestrictedOrgScope(scope) && !query.ownerId
        ? {}
        : {
            $or: [
              { ownerId: { $in: effectiveOwnerIds } },
              { ownerId: null, createdBy: { $in: effectiveOwnerIds } },
            ],
          };

    const ownerScopeFilter: Record<string, unknown> =
      isUnrestrictedOrgScope(scope) && !query.ownerId
        ? {}
        : { ownerId: { $in: effectiveOwnerIds } };

    const dateFilter =
      startDate || endDate
        ? {
            createdAt: {
              ...(startDate ? { $gte: startDate } : {}),
              ...(endDate ? { $lte: endDate } : {}),
            },
          }
        : {};

    const currencyUpper = query.currency?.trim().toUpperCase();

    const [deals, quotes, discountApprovals, users] = await Promise.all([
      this.dealModel
        .find({
          deletedAt: null,
          'products.0': { $exists: true },
          ...dealScopeFilter,
          ...dateFilter,
          ...(currencyUpper ? { currency: currencyUpper } : {}),
        })
        .sort({ updatedAt: -1 })
        .lean()
        .exec(),
      this.quotationModel
        .find({
          deletedAt: null,
          isLatestRevision: true,
          status: { $ne: QuotationStatus.SUPERSEDED },
          ...ownerScopeFilter,
          ...dateFilter,
          ...(currencyUpper ? { currency: currencyUpper } : {}),
        })
        .sort({ updatedAt: -1 })
        .lean()
        .exec(),
      this.discountApprovalModel
        .find({
          ...(isUnrestrictedOrgScope(scope) && !query.ownerId
            ? {}
            : {
                $or: [
                  { ownerId: { $in: effectiveOwnerIds } },
                  { requestedBy: { $in: effectiveOwnerIds } },
                  ...(!query.ownerId && fieldPermissions.canApproveDiscount
                    ? [{ assignedApproverId: scope.callerUserId }]
                    : []),
                ],
              }),
          ...dateFilter,
          ...(query.productId
            ? { productId: new Types.ObjectId(query.productId) }
            : {}),
        })
        .sort({ createdAt: -1 })
        .lean()
        .exec(),
      this.userModel
        .find({
          _id: { $in: scope.ownerIds },
          deletedAt: null,
          status: UserStatus.ACTIVE,
        })
        .select('_id email name roleIds')
        .lean()
        .exec(),
    ]);

    const userMap = new Map<string, { name: string; email: string }>();
    for (const u of users) {
      const uid = u._id.toString();
      const displayName =
        (u as unknown as { name?: string }).name ||
        u.email?.split('@')[0] ||
        'User';
      userMap.set(uid, { name: displayName, email: u.email });
    }

    // 3. Aggregate metrics across scoped Deals & Quotations
    interface ProductStatsAcc {
      productId: string;
      name: string;
      sku: string;
      type: string;
      categoryName: string;
      currency: string;
      selectionCount: number;
      totalQuantity: number;
      dealIds: Set<string>;
      wonDealIds: Set<string>;
      quotationIds: Set<string>;
      pipelineValue: number;
      wonDealValue: number;
      quotationValue: number;
      discountSum: number;
      discountEntries: number;
    }

    const statsByProduct = new Map<string, ProductStatsAcc>();
    const catStats = new Map<
      string,
      {
        categoryId: string;
        categoryName: string;
        selections: number;
        wonValue: number;
        pipelineValue: number;
      }
    >();
    const monthStats = new Map<
      string,
      { dealSelections: number; quoteSelections: number; wonValue: number }
    >();
    const serviceMonthly = new Map<
      string,
      { selections: number; value: number }
    >();
    const repStats = new Map<
      string,
      {
        userId: string;
        selectionsCount: number;
        dealIds: Set<string>;
        wonProductValue: number;
        quotationValue: number;
        discountSum: number;
        discountCount: number;
        pendingDiscounts: number;
      }
    >();

    const ensureProductStat = (
      pid: string,
      fallbackName: string,
      fallbackSku: string,
      currency: string,
    ): ProductStatsAcc => {
      let acc = statsByProduct.get(pid);
      if (!acc) {
        const prod = productMap.get(pid);
        acc = {
          productId: pid,
          name: prod?.name || fallbackName,
          sku: prod?.sku || fallbackSku || 'CUSTOM',
          type: prod?.type || ProductType.PRODUCT,
          categoryName: prod?.categoryName || 'Uncategorized',
          currency: prod?.currency || currency || 'INR',
          selectionCount: 0,
          totalQuantity: 0,
          dealIds: new Set<string>(),
          wonDealIds: new Set<string>(),
          quotationIds: new Set<string>(),
          pipelineValue: 0,
          wonDealValue: 0,
          quotationValue: 0,
          discountSum: 0,
          discountEntries: 0,
        };
        statsByProduct.set(pid, acc);
      }
      return acc;
    };

    const ensureRepStat = (uid: string) => {
      let rep = repStats.get(uid);
      if (!rep) {
        rep = {
          userId: uid,
          selectionsCount: 0,
          dealIds: new Set<string>(),
          wonProductValue: 0,
          quotationValue: 0,
          discountSum: 0,
          discountCount: 0,
          pendingDiscounts: 0,
        };
        repStats.set(uid, rep);
      }
      return rep;
    };

    const detectedCurrenciesSet = new Set<string>();
    for (const d of deals) {
      if (d.currency) detectedCurrenciesSet.add(d.currency.toUpperCase());
    }
    for (const q of quotes) {
      if (q.currency) detectedCurrenciesSet.add(q.currency.toUpperCase());
    }
    const detectedCurrencies = Array.from(detectedCurrenciesSet).sort();
    const isMixedCurrency = !currencyUpper && detectedCurrencies.length > 1;
    const headlineCurrency =
      currencyUpper ||
      (detectedCurrencies.length === 1
        ? detectedCurrencies[0]
        : detectedCurrencies.includes('INR')
          ? 'INR'
          : detectedCurrencies[0] || 'INR');

    const currencyAccum = new Map<
      string,
      {
        pipelineValue: number;
        wonDealValue: number;
        quotationValue: number;
        recurringMrrTotal: number;
        recurringArrTotal: number;
      }
    >();
    const ensureCurrencyBucket = (curr: string) => {
      const code = (curr || 'INR').toUpperCase();
      let bucket = currencyAccum.get(code);
      if (!bucket) {
        bucket = {
          pipelineValue: 0,
          wonDealValue: 0,
          quotationValue: 0,
          recurringMrrTotal: 0,
          recurringArrTotal: 0,
        };
        currencyAccum.set(code, bucket);
      }
      return bucket;
    };

    let dealsUsingProductsCount = 0;
    let quotationsUsingProductsCount = 0;
    let openPipelineProductValue = 0;
    let wonDealProductValue = 0;
    let quotationProductValue = 0;
    let productSelectionCount = 0;
    let globalDiscountSum = 0;
    let globalDiscountCount = 0;
    let serviceSelectionCount = 0;
    let serviceDealValue = 0;
    let serviceQuotationValue = 0;
    let estimatedDeliveryHoursTotal = 0;
    let recurringMrrTotal = 0;
    let recurringArrTotal = 0;

    const recentSelections: ProductsDashboardResponse['tables']['recentProductSelections'] =
      [];
    const recentProductDeals: ProductsDashboardResponse['tables']['recentProductDeals'] =
      [];
    const recentProductQuotations: ProductsDashboardResponse['tables']['recentProductQuotations'] =
      [];

    for (const deal of deals) {
      const matchingItems = (deal.products || []).filter((item) => {
        const pid = item.productId?.toString();
        if (query.productId && pid !== query.productId) return false;
        if (query.categoryId) {
          const prod = pid ? productMap.get(pid) : undefined;
          if (!prod || prod.categoryId.toString() !== query.categoryId) {
            return false;
          }
        }
        return true;
      });
      if (matchingItems.length === 0) continue;

      dealsUsingProductsCount += 1;
      const dealIdStr = deal._id.toString();
      const dealOwnerId = (deal.ownerId || deal.createdBy)?.toString() || '';
      const monthKey = new Date(
        (deal as unknown as { createdAt?: Date }).createdAt || Date.now(),
      )
        .toISOString()
        .slice(0, 7);
      const mBucket = monthStats.get(monthKey) || {
        dealSelections: 0,
        quoteSelections: 0,
        wonValue: 0,
      };

      const isWon = deal.status === DealStatus.WON;
      const isOpen = deal.status === DealStatus.OPEN;

      if (recentProductDeals.length < 10) {
        recentProductDeals.push({
          dealId: dealIdStr,
          title: deal.title,
          stage: deal.stage,
          status: deal.status,
          amount: hideFinancial ? null : deal.amount,
          currency: deal.currency,
          productsCount: matchingItems.length,
          ownerName: userMap.get(dealOwnerId)?.name || 'Owner',
        });
      }

      for (const item of matchingItems) {
        const pid = item.productId?.toString() || `CUSTOM:${item.name}`;
        const prod = item.productId
          ? productMap.get(item.productId.toString())
          : undefined;
        const dealCurrency = (deal.currency || 'INR').toUpperCase();
        const matchesHeadline =
          !isMixedCurrency || dealCurrency === headlineCurrency;
        const lineTotal = Number(item.total) || 0;
        const disc = Number(item.discount ?? 0);

        productSelectionCount += 1;
        mBucket.dealSelections += 1;
        globalDiscountSum += disc;
        globalDiscountCount += 1;

        const cAcc = ensureCurrencyBucket(dealCurrency);
        if (isOpen) {
          cAcc.pipelineValue += lineTotal;
          if (matchesHeadline) openPipelineProductValue += lineTotal;
        }
        if (isWon) {
          cAcc.wonDealValue += lineTotal;
          if (matchesHeadline) {
            wonDealProductValue += lineTotal;
            mBucket.wonValue += lineTotal;
          }
        }

        const pStat = ensureProductStat(
          pid,
          item.name,
          item.sku || 'CUSTOM',
          dealCurrency,
        );
        pStat.selectionCount += 1;
        pStat.totalQuantity += Number(item.quantity) || 0;
        pStat.dealIds.add(dealIdStr);
        if (isWon && pStat.currency.toUpperCase() === dealCurrency) {
          pStat.wonDealIds.add(dealIdStr);
          pStat.wonDealValue += lineTotal;
        } else if (isWon) {
          pStat.wonDealIds.add(dealIdStr);
        }
        if (isOpen && pStat.currency.toUpperCase() === dealCurrency) {
          pStat.pipelineValue += lineTotal;
        }
        pStat.discountSum += disc;
        pStat.discountEntries += 1;

        if (prod) {
          const catId = prod.categoryId.toString();
          const cBucket = catStats.get(catId) || {
            categoryId: catId,
            categoryName: prod.categoryName,
            selections: 0,
            wonValue: 0,
            pipelineValue: 0,
          };
          cBucket.selections += 1;
          if (isWon && matchesHeadline) cBucket.wonValue += lineTotal;
          if (isOpen && matchesHeadline) cBucket.pipelineValue += lineTotal;
          catStats.set(catId, cBucket);

          if (prod.type === ProductType.SERVICE) {
            serviceSelectionCount += 1;
            if (matchesHeadline) serviceDealValue += lineTotal;
            estimatedDeliveryHoursTotal +=
              (prod.estimatedDeliveryHours || 0) * (Number(item.quantity) || 1);
            const sm = serviceMonthly.get(monthKey) || {
              selections: 0,
              value: 0,
            };
            sm.selections += 1;
            if (matchesHeadline) sm.value += lineTotal;
            serviceMonthly.set(monthKey, sm);
          }
        }

        if (dealOwnerId) {
          const rep = ensureRepStat(dealOwnerId);
          rep.selectionsCount += 1;
          rep.dealIds.add(dealIdStr);
          if (isWon && matchesHeadline) rep.wonProductValue += lineTotal;
          rep.discountSum += disc;
          rep.discountCount += 1;
        }

        if (recentSelections.length < 15) {
          recentSelections.push({
            sourceType: 'DEAL',
            sourceId: dealIdStr,
            sourceTitle: deal.title,
            productId: pid,
            productName: item.name,
            quantity: Number(item.quantity) || 1,
            discountPercent: disc,
            lineTotal: hideFinancial ? null : lineTotal,
            currency: deal.currency,
            date: new Date(
              (deal as unknown as { updatedAt?: Date }).updatedAt || Date.now(),
            ).toISOString(),
          });
        }
      }

      monthStats.set(monthKey, mBucket);
    }

    for (const quote of quotes) {
      const matchingItems = (quote.items || []).filter((item) => {
        const pid = item.productId?.toString();
        if (query.productId && pid !== query.productId) return false;
        if (query.categoryId) {
          const prod = pid ? productMap.get(pid) : undefined;
          if (!prod || prod.categoryId.toString() !== query.categoryId) {
            return false;
          }
        }
        return true;
      });
      if (matchingItems.length === 0) continue;

      quotationsUsingProductsCount += 1;
      const quoteCurrency = (quote.currency || 'INR').toUpperCase();
      const matchesHeadlineQuote =
        !isMixedCurrency || quoteCurrency === headlineCurrency;
      const qMrr = fromMinorUnits(quote.totalMrrMinor || 0, quoteCurrency);
      const qArr = fromMinorUnits(quote.totalArrMinor || 0, quoteCurrency);
      const qCurrencyAcc = ensureCurrencyBucket(quoteCurrency);
      qCurrencyAcc.recurringMrrTotal += qMrr;
      qCurrencyAcc.recurringArrTotal += qArr;
      if (matchesHeadlineQuote) {
        recurringMrrTotal += qMrr;
        recurringArrTotal += qArr;
      }

      const qIdStr = quote._id.toString();
      const qOwnerId = quote.ownerId?.toString() || '';
      const monthKey = new Date(quote.quoteDate || Date.now())
        .toISOString()
        .slice(0, 7);
      const mBucket = monthStats.get(monthKey) || {
        dealSelections: 0,
        quoteSelections: 0,
        wonValue: 0,
      };

      if (recentProductQuotations.length < 10) {
        recentProductQuotations.push({
          id: qIdStr,
          quoteNumber: quote.quoteNumber,
          title: quote.title || quote.quoteNumber,
          status: quote.status,
          grandTotal: hideFinancial
            ? null
            : fromMinorUnits(quote.grandTotalMinor || 0, quoteCurrency),
          totalMrr: hideFinancial ? null : qMrr,
          currency: quoteCurrency,
          itemsCount: matchingItems.length,
        });
      }

      for (const item of matchingItems) {
        const pid = item.productId.toString();
        const prod = productMap.get(pid);
        const lineTotal = fromMinorUnits(
          item.netLineTotalMinor || 0,
          quoteCurrency,
        );
        const qty = Number(((item.quantityScaled || 1000) / 1000).toFixed(3));
        const disc = Number(((item.discountBasisPoints || 0) / 100).toFixed(2));

        productSelectionCount += 1;
        mBucket.quoteSelections += 1;
        qCurrencyAcc.quotationValue += lineTotal;
        if (matchesHeadlineQuote) {
          quotationProductValue += lineTotal;
        }
        globalDiscountSum += disc;
        globalDiscountCount += 1;

        const pStat = ensureProductStat(
          pid,
          item.name,
          item.sku,
          quoteCurrency,
        );
        pStat.selectionCount += 1;
        pStat.totalQuantity += qty;
        pStat.quotationIds.add(qIdStr);
        if (pStat.currency.toUpperCase() === quoteCurrency) {
          pStat.quotationValue += lineTotal;
        }
        pStat.discountSum += disc;
        pStat.discountEntries += 1;

        if (prod && prod.type === ProductType.SERVICE) {
          serviceSelectionCount += 1;
          if (matchesHeadlineQuote) serviceQuotationValue += lineTotal;
          const sm = serviceMonthly.get(monthKey) || {
            selections: 0,
            value: 0,
          };
          sm.selections += 1;
          if (matchesHeadlineQuote) sm.value += lineTotal;
          serviceMonthly.set(monthKey, sm);
        }

        if (qOwnerId) {
          const rep = ensureRepStat(qOwnerId);
          rep.selectionsCount += 1;
          if (matchesHeadlineQuote) rep.quotationValue += lineTotal;
          rep.discountSum += disc;
          rep.discountCount += 1;
        }
      }

      monthStats.set(monthKey, mBucket);
    }

    // 4. Discount approval metrics & monthly trends
    let pendingDiscountRequestsCount = 0;
    let approvedDiscountsCount = 0;
    let rejectedDiscountsCount = 0;
    let belowFloorAlertsCount = 0;

    const discountTrendMap = new Map<
      string,
      {
        sum: number;
        count: number;
        approved: number;
        pending: number;
        rejected: number;
      }
    >();

    for (const req of discountApprovals) {
      const mKey = new Date(
        (req as unknown as { createdAt?: Date }).createdAt || Date.now(),
      )
        .toISOString()
        .slice(0, 7);
      const dt = discountTrendMap.get(mKey) || {
        sum: 0,
        count: 0,
        approved: 0,
        pending: 0,
        rejected: 0,
      };
      dt.sum += req.requestedDiscountPercent;
      dt.count += 1;

      if (
        req.status === DiscountApprovalRequestStatus.PENDING ||
        req.status === DiscountApprovalRequestStatus.ESCALATED
      ) {
        pendingDiscountRequestsCount += 1;
        dt.pending += 1;
        const rUid = req.requestedBy.toString();
        ensureRepStat(rUid).pendingDiscounts += 1;
      } else if (req.status === DiscountApprovalRequestStatus.APPROVED) {
        approvedDiscountsCount += 1;
        dt.approved += 1;
      } else if (req.status === DiscountApprovalRequestStatus.REJECTED) {
        rejectedDiscountsCount += 1;
        dt.rejected += 1;
      }

      if (
        req.floorPriceSnapshot > 0 &&
        req.requestedUnitPrice < req.floorPriceSnapshot
      ) {
        belowFloorAlertsCount += 1;
      }

      discountTrendMap.set(mKey, dt);
    }

    const reviewedTotal = approvedDiscountsCount + rejectedDiscountsCount;
    const discountApprovalRate =
      reviewedTotal > 0
        ? round2((approvedDiscountsCount / reviewedTotal) * 100)
        : 0;
    const averageDiscountPercent =
      globalDiscountCount > 0
        ? round2(globalDiscountSum / globalDiscountCount)
        : 0;

    const productMetrics: ProductAnalyticsProductMetric[] = Array.from(
      statsByProduct.values(),
    )
      .map((s) => {
        const totalDeals = s.dealIds.size;
        const wonDeals = s.wonDealIds.size;
        return {
          productId: s.productId,
          name: s.name,
          sku: s.sku,
          type: s.type,
          categoryName: s.categoryName,
          currency: s.currency,
          selectionCount: s.selectionCount,
          totalQuantity: round2(s.totalQuantity),
          dealCount: totalDeals,
          wonDealCount: wonDeals,
          quotationCount: s.quotationIds.size,
          conversionRate:
            totalDeals > 0 ? round2((wonDeals / totalDeals) * 100) : 0,
          pipelineValue: hideFinancial ? null : round2(s.pipelineValue),
          wonDealValue: hideFinancial ? null : round2(s.wonDealValue),
          quotationValue: hideFinancial ? null : round2(s.quotationValue),
          avgDiscountPercent:
            s.discountEntries > 0
              ? round2(s.discountSum / s.discountEntries)
              : 0,
        };
      })
      .sort((a, b) => b.selectionCount - a.selectionCount);

    // 5. Role-conditional Team & Manager rollups (NEVER leaked to SELF)
    let teamMemberPerformance:
      ProductsDashboardResponse['charts']['teamMemberPerformance'] | undefined;
    if (
      scope.scopeLevel === 'TEAM' ||
      scope.scopeLevel === 'SALES_DEPARTMENT' ||
      scope.scopeLevel === 'SALES_ORGANIZATION' ||
      scope.scopeLevel === 'ORGANIZATION'
    ) {
      teamMemberPerformance = effectiveOwnerIds
        .map((oid) => {
          const uid = oid.toString();
          const uInfo = userMap.get(uid) || { name: 'Sales Rep', email: '' };
          const rStat = repStats.get(uid);
          return {
            userId: uid,
            name: uInfo.name,
            email: uInfo.email,
            selectionsCount: rStat?.selectionsCount ?? 0,
            dealsUsingProducts: rStat?.dealIds.size ?? 0,
            wonProductValue: hideFinancial
              ? null
              : round2(rStat?.wonProductValue ?? 0),
            avgDiscountPercent:
              rStat && rStat.discountCount > 0
                ? round2(rStat.discountSum / rStat.discountCount)
                : 0,
            pendingDiscounts: rStat?.pendingDiscounts ?? 0,
          };
        })
        .sort((a, b) => b.selectionsCount - a.selectionsCount);
    }

    let managerComparison:
      ProductsDashboardResponse['charts']['managerComparison'] | undefined;
    if (
      scope.scopeLevel === 'SALES_DEPARTMENT' ||
      scope.scopeLevel === 'SALES_ORGANIZATION' ||
      scope.scopeLevel === 'ORGANIZATION'
    ) {
      const mgrRoles = await this.roleModel
        .find({ key: SystemRole.SALES_MANAGER, isActive: true })
        .select('_id')
        .lean()
        .exec();
      const mgrRoleIds = new Set(mgrRoles.map((r) => r._id.toString()));
      const effectiveOwnerSet = new Set(
        effectiveOwnerIds.map((id) => id.toString()),
      );
      const managers = users.filter(
        (u) =>
          effectiveOwnerSet.has(u._id.toString()) &&
          (u.roleIds || []).some((rid) => mgrRoleIds.has(rid.toString())),
      );

      if (managers.length > 0) {
        const emps = await this.employeeModel
          .find({
            deletedAt: null,
            employmentStatus: { $ne: EmploymentStatus.TERMINATED },
            userId: { $in: effectiveOwnerIds },
          })
          .select('_id userId reportingManagerId')
          .lean()
          .exec();
        const empIdToUserId = new Map<string, string>();
        for (const emp of emps) {
          if (emp.userId) {
            empIdToUserId.set(emp._id.toString(), emp.userId.toString());
          }
        }
        const childrenByMgr = new Map<string, string[]>();
        for (const emp of emps) {
          const mEmpId = emp.reportingManagerId?.toString();
          const mUid = mEmpId ? empIdToUserId.get(mEmpId) : undefined;
          const eUid = emp.userId?.toString();
          if (mUid && eUid) {
            const arr = childrenByMgr.get(mUid) || [];
            arr.push(eUid);
            childrenByMgr.set(mUid, arr);
          }
        }

        const collectManagerSubtree = (rootUid: string): string[] => {
          const visited = new Set<string>([rootUid]);
          const queue = [rootUid];
          while (queue.length > 0) {
            const currentUid = queue.shift()!;
            for (const childUid of childrenByMgr.get(currentUid) || []) {
              if (!visited.has(childUid)) {
                visited.add(childUid);
                queue.push(childUid);
              }
            }
          }
          return Array.from(visited);
        };

        managerComparison = managers.map((mgr) => {
          const mgrId = mgr._id.toString();
          const memberIds = collectManagerSubtree(mgrId);
          let selectionsCount = 0;
          let wonProductValue = 0;
          let quotationValue = 0;
          let discSum = 0;
          let discCount = 0;
          for (const mid of memberIds) {
            const st = repStats.get(mid);
            if (!st) continue;
            selectionsCount += st.selectionsCount;
            wonProductValue += st.wonProductValue;
            quotationValue += st.quotationValue;
            discSum += st.discountSum;
            discCount += st.discountCount;
          }
          return {
            managerId: mgrId,
            managerName: userMap.get(mgrId)?.name || mgr.email,
            email: mgr.email,
            teamSize: memberIds.length,
            selectionsCount,
            wonProductValue: hideFinancial ? null : round2(wonProductValue),
            quotationValue: hideFinancial ? null : round2(quotationValue),
            avgDiscountPercent: discCount > 0 ? round2(discSum / discCount) : 0,
          };
        });
      } else {
        managerComparison = [];
      }
    }

    const underperformingProducts =
      scope.scopeLevel === 'SALES_DEPARTMENT' ||
      scope.scopeLevel === 'SALES_ORGANIZATION' ||
      scope.scopeLevel === 'ORGANIZATION'
        ? Array.from(productMap.values())
            .filter((p) => p.isActive)
            .map((p) => {
              const st = statsByProduct.get(p._id.toString());
              return {
                productId: p._id.toString(),
                name: p.name,
                sku: p.sku,
                type: p.type,
                categoryName: p.categoryName,
                selectionCount: st?.selectionCount ?? 0,
                wonDealValue: hideFinancial
                  ? null
                  : round2(st?.wonDealValue ?? 0),
              };
            })
            .sort((a, b) => a.selectionCount - b.selectionCount)
            .slice(0, 10)
        : undefined;

    const pendingDiscountApprovals = discountApprovals
      .slice(0, 12)
      .map((d) => ({
        id: d._id.toString(),
        requestNumber: d.requestNumber,
        productName: d.productName,
        productSku: d.productSku,
        requestedDiscountPercent: d.requestedDiscountPercent,
        requestedUnitPrice: hideFinancial ? null : d.requestedUnitPrice,
        commercialImpact: hideFinancial ? null : d.commercialImpact,
        ...(!hideFinancial && fieldPermissions.canViewFloorPrice
          ? { floorPriceSnapshot: d.floorPriceSnapshot }
          : {}),
        requiredTier: d.requiredTier,
        status: d.status,
        requestedBy: userMap.get(d.requestedBy.toString())?.name || 'Rep',
        expiresAt: new Date(d.expiresAt).toISOString(),
      }));

    const pricingExceptions =
      !hideFinancial &&
      (fieldPermissions.canViewFloorPrice ||
        fieldPermissions.canApproveDiscount)
        ? discountApprovals
            .filter(
              (d) =>
                d.requestedDiscountPercent > d.repMaxDiscountSnapshot ||
                (d.floorPriceSnapshot > 0 &&
                  d.requestedUnitPrice < d.floorPriceSnapshot),
            )
            .slice(0, 10)
            .map((d) => ({
              requestNumber: d.requestNumber,
              productName: d.productName,
              requestedDiscountPercent: d.requestedDiscountPercent,
              commercialImpact: hideFinancial ? null : d.commercialImpact,
              requiredTier: d.requiredTier,
              status: d.status,
            }))
        : [];

    return {
      scopeLevel: scope.scopeLevel,
      roleView,
      financialDataHidden: hideFinancial,
      fieldPermissions,
      generatedAt: new Date().toISOString(),
      period: {
        preset,
        startDate: startDate ? startDate.toISOString() : null,
        endDate: endDate ? endDate.toISOString() : null,
        currency: currencyUpper || headlineCurrency,
        isMixedCurrency,
        currencies: detectedCurrencies,
      },
      ...(requestedOwner
        ? {
            drillDownContext: {
              targetUserId: requestedOwner.toString(),
              targetName:
                userMap.get(requestedOwner.toString())?.name ||
                `User ${requestedOwner.toString().slice(-6)}`,
              targetEmail: userMap.get(requestedOwner.toString())?.email || '',
              scopeMode,
              effectiveOwnerIdsCount: effectiveOwnerIds.length,
            },
          }
        : {}),
      kpis: {
        availableActiveProducts,
        availableServices,
        availableBundles,
        totalCategories: categories.length,
        averageCatalogGrossMarginPercent,
        dealsUsingProductsCount,
        quotationsUsingProductsCount,
        openPipelineProductValue: hideFinancial
          ? null
          : round2(openPipelineProductValue),
        wonDealProductValue: hideFinancial ? null : round2(wonDealProductValue),
        quotationProductValue: hideFinancial
          ? null
          : round2(quotationProductValue),
        productSelectionCount,
        pendingDiscountRequestsCount,
        discountApprovalRate,
        averageDiscountPercent,
        belowFloorAlertsCount:
          !hideFinancial && fieldPermissions.canViewFloorPrice
            ? belowFloorAlertsCount
            : null,
        recurringMrrTotal: hideFinancial ? null : round2(recurringMrrTotal),
        recurringArrTotal: hideFinancial ? null : round2(recurringArrTotal),
        currencyBreakdown: Array.from(currencyAccum.entries()).map(
          ([curr, vals]) => ({
            currency: curr,
            pipelineValue: hideFinancial ? null : round2(vals.pipelineValue),
            wonDealValue: hideFinancial ? null : round2(vals.wonDealValue),
            quotationValue: hideFinancial ? null : round2(vals.quotationValue),
            recurringMrrTotal: hideFinancial
              ? null
              : round2(vals.recurringMrrTotal),
            recurringArrTotal: hideFinancial
              ? null
              : round2(vals.recurringArrTotal),
          }),
        ),
      },
      charts: {
        selectionByCategory: Array.from(catStats.values()).map((c) => ({
          categoryId: c.categoryId,
          categoryName: c.categoryName,
          selections: c.selections,
          wonValue: hideFinancial ? null : round2(c.wonValue),
          pipelineValue: hideFinancial ? null : round2(c.pipelineValue),
        })),
        usageTrends: Array.from(monthStats.entries())
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([month, m]) => ({
            month,
            dealSelections: m.dealSelections,
            quoteSelections: m.quoteSelections,
            wonValue: hideFinancial ? null : round2(m.wonValue),
          })),
        wonValueByProduct: productMetrics.slice(0, 10),
        productConversion: productMetrics.slice(0, 10).map((p) => ({
          productId: p.productId,
          name: p.name,
          totalDeals: p.dealCount,
          wonDeals: p.wonDealCount,
          conversionRate: p.conversionRate,
        })),
        serviceSales: {
          serviceSelectionCount,
          serviceDealValue: hideFinancial ? null : round2(serviceDealValue),
          serviceQuotationValue: hideFinancial
            ? null
            : round2(serviceQuotationValue),
          estimatedDeliveryHoursTotal: round2(estimatedDeliveryHoursTotal),
          monthlyServiceTrend: Array.from(serviceMonthly.entries())
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([month, s]) => ({
              month,
              selections: s.selections,
              value: hideFinancial ? null : round2(s.value),
            })),
        },
        discountTrends: Array.from(discountTrendMap.entries())
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([month, d]) => ({
            month,
            avgDiscountPercent: d.count > 0 ? round2(d.sum / d.count) : 0,
            approvedCount: d.approved,
            pendingCount: d.pending,
            rejectedCount: d.rejected,
          })),
        ...(teamMemberPerformance ? { teamMemberPerformance } : {}),
        ...(managerComparison ? { managerComparison } : {}),
      },
      tables: {
        mostUsedProducts: productMetrics.slice(0, 10),
        ...(underperformingProducts ? { underperformingProducts } : {}),
        recentProductSelections: recentSelections,
        pendingDiscountApprovals,
        recentProductDeals,
        recentProductQuotations,
        pricingExceptions,
      },
    };
  }

  async exportProductsDashboardCsv(
    scope: DataScope,
    query: ProductsDashboardQueryDto,
    fieldPermissions: ProductAnalyticsFieldPermissions,
    res: Response,
  ): Promise<void> {
    const dashboard = await this.getProductsDashboard(
      scope,
      query,
      fieldPermissions,
    );
    const hideFin = dashboard.financialDataHidden;
    const headers: Array<{ key: string; label: string }> = [
      { key: 'sku', label: 'SKU' },
      { key: 'name', label: 'Product Name' },
      { key: 'type', label: 'Type' },
      { key: 'categoryName', label: 'Category' },
      { key: 'selectionCount', label: 'Selections' },
      { key: 'totalQuantity', label: 'Total Quantity' },
      { key: 'dealCount', label: 'Deals Count' },
      { key: 'wonDealCount', label: 'Won Deals' },
      { key: 'conversionRate', label: 'Conversion %' },
      { key: 'avgDiscountPercent', label: 'Avg Discount %' },
    ];
    if (!hideFin) {
      headers.push(
        { key: 'currency', label: 'Currency' },
        { key: 'pipelineValue', label: 'Open Pipeline Value' },
        { key: 'wonDealValue', label: 'Won Deal Value' },
        { key: 'quotationValue', label: 'Quoted Value' },
      );
    }

    const rows = dashboard.tables.mostUsedProducts.map((p) => ({
      sku: p.sku,
      name: p.name,
      type: p.type,
      categoryName: p.categoryName,
      selectionCount: p.selectionCount,
      totalQuantity: p.totalQuantity,
      dealCount: p.dealCount,
      wonDealCount: p.wonDealCount,
      conversionRate: p.conversionRate,
      avgDiscountPercent: p.avgDiscountPercent,
      ...(!hideFin
        ? {
            currency: p.currency,
            pipelineValue: p.pipelineValue ?? 0,
            wonDealValue: p.wonDealValue ?? 0,
            quotationValue: p.quotationValue ?? 0,
          }
        : {}),
    }));

    const csv = buildCsvDocument(headers, rows);
    const filename = `products-analytics-${scope.scopeLevel.toLowerCase()}-${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }
}
