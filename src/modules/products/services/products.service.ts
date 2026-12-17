import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import * as crypto from 'crypto';
import type { Response } from 'express';
import { Model, Types } from 'mongoose';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import {
  calculateSkip,
  buildPaginationMeta,
} from '../../../common/pagination/pagination.util';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { buildCsvDocument } from '../../../common/utils/csv-export.util';
import { escapeRegExp } from '../../../common/utils/regex.util';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { DashboardCacheService } from '../../dashboard/services/dashboard-cache.service';
import { DataScopeService } from '../../dashboard/services/data-scope.service';
import { isUnrestrictedOrgScope } from '../../dashboard/types/data-scope.types';
import { DealStatus } from '../../deals/constants/deal-status.constant';
import { Deal, DealDocumentType } from '../../deals/schemas/deal.schema';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { PermissionRepository } from '../../permissions/repositories/permission.repository';
import {
  Quotation,
  QuotationDocument,
} from '../../quotations/schemas/quotation.schema';
import { fromMinorUnits } from '../../quotations/constants/quotation-financial.constant';
import { SystemRole } from '../../roles/constants/role.constant';
import { RoleRepository } from '../../roles/repositories/role.repository';
import { BillingCycle } from '../constants/billing-cycle.constant';
import { PricingType } from '../constants/pricing-type.constant';
import {
  DEFAULT_CATEGORY_CODE,
  PRODUCT_DEFAULT_CURRENCY,
  PRODUCT_DEFAULT_PAGE,
  PRODUCT_DEFAULT_TAX_RATE,
  PRODUCT_DEFAULT_UNIT,
  SKU_PREFIX_MAP,
} from '../constants/product.constant';
import { ProductType } from '../constants/product-type.constant';
import { BulkUpdateProductStatusDto } from '../dto/bulk-update-product-status.dto';
import { CalculateQuotePriceDto } from '../dto/calculate-quote-price.dto';
import { CreateProductDto } from '../dto/create-product.dto';
import { ListProductsQueryDto } from '../dto/list-products-query.dto';
import { ToggleProductStatusDto } from '../dto/toggle-product-status.dto';
import { UpdateBundleItemsDto } from '../dto/update-bundle-items.dto';
import { UpdateProductPricingDto } from '../dto/update-product-pricing.dto';
import { UpdateProductDto } from '../dto/update-product.dto';
import {
  PriceHistoryResponseItem,
  ProductMapper,
  ProductResponse,
  ProductVisibilityContext,
  normalizeProductVisibility,
} from '../mappers/product.mapper';
import { ProductCategoryRepository } from '../repositories/product-category.repository';
import {
  ProductRepository,
  ProductSummaryResult,
} from '../repositories/product.repository';
import {
  BundleItem,
  PriceHistoryEntry,
  PricingTier,
  ProductLean,
} from '../schemas/product.schema';
import {
  PriceCalculatorService,
  QuoteCalculationSummary,
  roundCurrency,
} from './price-calculator.service';

export interface ProductUsageSummary {
  productId: string;
  scopeLevel: string;
  financialDataHidden: boolean;
  totalScopedDeals: number;
  wonScopedDeals: number;
  totalScopedQuotations: number;
  recentDeals: Array<{
    id: string;
    title: string;
    stage: string;
    status: string;
    amount: number | null;
    currency: string;
  }>;
  recentQuotations: Array<{
    id: string;
    quoteNumber: string;
    status: string;
    grandTotal: number | null;
    currency: string;
  }>;
}

const PRODUCT_SENSITIVE_PERMISSION_KEYS: string[] = [
  PermissionKeys.PRODUCTS_COST_VIEW,
  PermissionKeys.PRODUCTS_FLOOR_PRICE_VIEW,
  PermissionKeys.PRODUCTS_MARGIN_VIEW,
  PermissionKeys.PRODUCTS_DISCOUNT_APPROVE,
  PermissionKeys.PRODUCTS_PRICING_MANAGE,
  PermissionKeys.PRODUCTS_ANALYTICS_VIEW,
  PermissionKeys.PRODUCTS_EXPORT,
  PermissionKeys.PRODUCTS_PRICE_OVERRIDE,
];

@Injectable()
export class ProductsService {
  private readonly logger = new Logger(ProductsService.name);

  constructor(
    private readonly productRepository: ProductRepository,
    private readonly categoryRepository: ProductCategoryRepository,
    private readonly roleRepository: RoleRepository,
    private readonly auditLogsService: AuditLogsService,
    private readonly priceCalculatorService: PriceCalculatorService,
    @Optional() private readonly permissionRepository?: PermissionRepository,
    @Optional() private readonly dataScopeService?: DataScopeService,
    @Optional() private readonly dashboardCacheService?: DashboardCacheService,
    @Optional()
    @InjectModel(Deal.name)
    private readonly dealModel?: Model<DealDocumentType>,
    @Optional()
    @InjectModel(Quotation.name)
    private readonly quotationModel?: Model<QuotationDocument>,
  ) {}

  /**
   * Resolves explicit, permission-driven field sensitivity and action authority.
   * Role names NEVER expose sensitive cost/margin/floor fields on their own
   * (except canonical system SUPER_ADMIN bypass).
   */
  async resolveVisibilityContext(
    user: AuthenticatedUser,
  ): Promise<ProductVisibilityContext> {
    if (!user || !user.roleIds || user.roleIds.length === 0) {
      return normalizeProductVisibility(false);
    }

    const activeRoles = await this.roleRepository.findActiveByIds(user.roleIds);
    if (activeRoles.some((r) => r.key === (SystemRole.SUPER_ADMIN as string))) {
      return normalizeProductVisibility(true);
    }

    if (!this.permissionRepository) {
      return normalizeProductVisibility(false);
    }

    const grantedPermIds = new Set<string>();
    for (const role of activeRoles) {
      for (const pid of role.permissionIds || []) {
        grantedPermIds.add(pid.toString());
      }
    }

    if (grantedPermIds.size === 0) {
      return normalizeProductVisibility(false);
    }

    const activePermDocs = await this.permissionRepository.findActiveByKeys(
      PRODUCT_SENSITIVE_PERMISSION_KEYS,
    );
    const heldKeys = new Set<string>();
    for (const p of activePermDocs) {
      if (grantedPermIds.has(p._id.toString())) {
        heldKeys.add(p.key);
      }
    }

    return {
      canViewCost: heldKeys.has(PermissionKeys.PRODUCTS_COST_VIEW),
      canViewFloorPrice: heldKeys.has(PermissionKeys.PRODUCTS_FLOOR_PRICE_VIEW),
      canViewMargin: heldKeys.has(PermissionKeys.PRODUCTS_MARGIN_VIEW),
      canApproveDiscount: heldKeys.has(
        PermissionKeys.PRODUCTS_DISCOUNT_APPROVE,
      ),
      canManagePricing: heldKeys.has(PermissionKeys.PRODUCTS_PRICING_MANAGE),
      canViewAnalytics: heldKeys.has(PermissionKeys.PRODUCTS_ANALYTICS_VIEW),
      canExport: heldKeys.has(PermissionKeys.PRODUCTS_EXPORT),
      canOverridePrice: heldKeys.has(PermissionKeys.PRODUCTS_PRICE_OVERRIDE),
      isSuperAdmin: false,
    };
  }

  async isUserAdminOrManager(user: AuthenticatedUser): Promise<boolean> {
    const ctx = await this.resolveVisibilityContext(user);
    return (
      ctx.isSuperAdmin ||
      ctx.canApproveDiscount ||
      ctx.canViewCost ||
      ctx.canViewFloorPrice ||
      ctx.canViewMargin
    );
  }

  async generateUniqueSku(
    type: ProductType,
    categoryCode: string,
  ): Promise<string> {
    const prefix = SKU_PREFIX_MAP[type] || 'PRD';
    const cleanCode =
      categoryCode
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 4) || DEFAULT_CATEGORY_CODE;

    for (let attempt = 0; attempt < 5; attempt++) {
      const randomHex = crypto.randomBytes(2).toString('hex').toUpperCase(); // 4 chars
      const candidateSku = `${prefix}-${cleanCode}-${randomHex}`;
      const exists = await this.productRepository.findBySku(candidateSku);
      if (!exists) return candidateSku;
    }

    return `${prefix}-${cleanCode}-${Date.now().toString(36).toUpperCase().slice(-4)}`;
  }

  async validateBundleItems(
    bundleId: Types.ObjectId | null,
    items: Array<{
      productId: string;
      quantity: number;
      discountPercent?: number;
    }>,
  ): Promise<BundleItem[]> {
    const childObjectIds: Types.ObjectId[] = [];

    for (const item of items) {
      const childId = new Types.ObjectId(item.productId);
      if (bundleId && childId.equals(bundleId)) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'A bundle cannot include itself as a component',
          HttpStatus.BAD_REQUEST,
        );
      }
      childObjectIds.push(childId);
    }

    // Check all child products exist and are active
    const childProducts =
      await this.productRepository.findActiveByIds(childObjectIds);
    if (childProducts.length !== childObjectIds.length) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'One or more bundle component products were not found or are inactive/deleted',
        HttpStatus.NOT_FOUND,
      );
    }

    // Max Depth = 1 enforcement: nested bundles are prohibited
    for (const child of childProducts) {
      if (child.type === ProductType.BUNDLE) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Nested bundles are prohibited (Max Depth = 1): Component '${child.name}' is already a bundle`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    return items.map((i) => ({
      productId: new Types.ObjectId(i.productId),
      quantity: i.quantity,
      discountPercent: i.discountPercent || 0,
    }));
  }

  async create(
    dto: CreateProductDto,
    actorId: Types.ObjectId,
    access: boolean | ProductVisibilityContext,
  ): Promise<ProductResponse> {
    const vis = normalizeProductVisibility(access);
    if (dto.costPrice !== undefined && !vis.canViewCost && !vis.isSuperAdmin) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permission: products.cost.view is required to set cost price',
        HttpStatus.FORBIDDEN,
      );
    }
    if (
      dto.floorPrice !== undefined &&
      !vis.canViewFloorPrice &&
      !vis.canManagePricing &&
      !vis.isSuperAdmin
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permission: products.floor_price.view or products.pricing.manage is required to set floor price',
        HttpStatus.FORBIDDEN,
      );
    }

    const categoryObjectId = new Types.ObjectId(dto.categoryId);
    const category = await this.categoryRepository.findById(categoryObjectId);
    if (!category || !category.isActive) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Category not found or is inactive',
        HttpStatus.NOT_FOUND,
      );
    }

    // Financial validation: floorPrice <= unitPrice
    const unitPrice = roundCurrency(dto.unitPrice);
    const costPrice = roundCurrency(dto.costPrice ?? 0);
    const floorPrice = roundCurrency(dto.floorPrice ?? 0);

    if (floorPrice > unitPrice) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `floorPrice (${floorPrice}) cannot exceed unitPrice (${unitPrice})`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // Discount guardrails validation: rep <= manager
    const repDiscount = dto.repMaxDiscountPercent ?? 10;
    const managerDiscount = dto.managerMaxDiscountPercent ?? 25;
    if (repDiscount > managerDiscount) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `repMaxDiscountPercent (${repDiscount}%) cannot exceed managerMaxDiscountPercent (${managerDiscount}%)`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // Validate pricing tiers if provided
    let pricingTiers: PricingTier[] = [];
    if (dto.pricingTiers && dto.pricingTiers.length > 0) {
      pricingTiers = this.priceCalculatorService.validateAndSortPricingTiers(
        dto.pricingTiers.map((t) => ({
          minQuantity: t.minQuantity,
          maxQuantity: t.maxQuantity ?? null,
          unitPrice: roundCurrency(t.unitPrice),
        })),
      );
    }

    // Bundle validation
    let bundleItems: BundleItem[] = [];
    if (dto.type === ProductType.BUNDLE) {
      if (dto.bundleItems && dto.bundleItems.length > 0) {
        bundleItems = await this.validateBundleItems(null, dto.bundleItems);
      }
    } else if (dto.bundleItems && dto.bundleItems.length > 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Only products of type BUNDLE can specify bundle items',
        HttpStatus.BAD_REQUEST,
      );
    }

    // SKU generation / validation
    let finalSku: string;
    if (dto.sku) {
      finalSku = dto.sku.trim().toUpperCase();
      const existingSku = await this.productRepository.findBySku(finalSku);
      if (existingSku) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Product with SKU '${finalSku}' already exists`,
          HttpStatus.CONFLICT,
        );
      }
    } else {
      finalSku = await this.generateUniqueSku(dto.type, category.code);
    }

    // Initial price ledger entry
    const initialPriceHistoryEntry: PriceHistoryEntry = {
      oldUnitPrice: unitPrice,
      newUnitPrice: unitPrice,
      oldCostPrice: costPrice,
      newCostPrice: costPrice,
      oldFloorPrice: floorPrice,
      newFloorPrice: floorPrice,
      reason: 'Initial product creation',
      changedBy: actorId,
      changedAt: new Date(),
    };

    const created = await this.productRepository.create({
      name: dto.name.trim(),
      sku: finalSku,
      type: dto.type,
      categoryId: categoryObjectId,
      description: dto.description?.trim() || null,
      isActive: true,
      unitPrice,
      costPrice,
      floorPrice,
      currency: (dto.currency || PRODUCT_DEFAULT_CURRENCY).trim().toUpperCase(),
      pricingType: dto.pricingType || PricingType.ONE_TIME,
      billingCycle: dto.billingCycle || BillingCycle.ONE_OFF,
      unit: (dto.unit || PRODUCT_DEFAULT_UNIT).trim().toUpperCase(),
      pricingTiers,
      repMaxDiscountPercent: repDiscount,
      managerMaxDiscountPercent: managerDiscount,
      hsnSacCode: dto.hsnSacCode?.trim().toUpperCase() || null,
      taxRate: dto.taxRate ?? PRODUCT_DEFAULT_TAX_RATE,
      isTaxInclusive: dto.isTaxInclusive ?? false,
      estimatedDeliveryHours: dto.estimatedDeliveryHours ?? null,
      requiredSkillRole: dto.requiredSkillRole?.trim() || null,
      bundleItems,
      priceHistory: [initialPriceHistoryEntry],
      tags: dto.tags || [],
      createdBy: actorId,
    });

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.PRODUCT_CREATED,
      targetId: created._id,
      targetModel: AuditTargetModel.PRODUCT,
      details: { name: created.name, sku: created.sku, type: created.type },
      ipAddress: null,
      userAgent: null,
    });

    const populated = await this.productRepository.findById(created._id);
    await this.dashboardCacheService?.bumpDealsEpoch();
    return ProductMapper.toResponse(populated || created, access);
  }

  private buildListFilter(
    queryDto: ListProductsQueryDto,
  ): Record<string, unknown> {
    const filter: Record<string, unknown> = { deletedAt: null };

    if (queryDto.type) {
      filter.type = queryDto.type;
    }

    if (queryDto.categoryId) {
      filter.categoryId = new Types.ObjectId(queryDto.categoryId);
    }

    if (queryDto.isActive !== undefined) {
      filter.isActive = queryDto.isActive;
    }

    if (queryDto.billingCycle) {
      filter.billingCycle = queryDto.billingCycle;
    }

    if (queryDto.tag) {
      filter.tags = queryDto.tag.trim();
    }

    if (queryDto.minPrice !== undefined || queryDto.maxPrice !== undefined) {
      const priceFilter: Record<string, number> = {};
      if (queryDto.minPrice !== undefined) priceFilter.$gte = queryDto.minPrice;
      if (queryDto.maxPrice !== undefined) priceFilter.$lte = queryDto.maxPrice;
      filter.unitPrice = priceFilter;
    }

    if (queryDto.search) {
      const regex = new RegExp(escapeRegExp(queryDto.search.trim()), 'i');
      filter.$or = [
        { name: regex },
        { sku: regex },
        { description: regex },
        { hsnSacCode: regex },
      ];
    }

    return filter;
  }

  async findAll(
    queryDto: ListProductsQueryDto,
    access: boolean | ProductVisibilityContext,
  ): Promise<PaginatedResult<ProductResponse>> {
    const filter = this.buildListFilter(queryDto);

    const page = queryDto.page || PRODUCT_DEFAULT_PAGE;
    const limit = queryDto.limit || 20;
    const skip = calculateSkip(page, limit);
    const sortField = queryDto.sortBy || 'createdAt';
    const sortDir: 1 | -1 = queryDto.sortOrder === 'asc' ? 1 : -1;

    const [items, total] = await Promise.all([
      this.productRepository.findAll(filter, skip, limit, {
        [sortField]: sortDir,
      }),
      this.productRepository.count(filter),
    ]);

    const mapped = items.map((doc) => ProductMapper.toResponse(doc, access));

    return {
      data: mapped,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async findActiveCatalog(
    queryDto: ListProductsQueryDto,
    access: boolean | ProductVisibilityContext,
  ): Promise<ProductResponse[]> {
    const filter: Record<string, unknown> = {};

    if (queryDto.type) {
      filter.type = queryDto.type;
    }

    if (queryDto.categoryId) {
      filter.categoryId = new Types.ObjectId(queryDto.categoryId);
    }

    if (queryDto.search) {
      const regex = new RegExp(escapeRegExp(queryDto.search.trim()), 'i');
      filter.$or = [{ name: regex }, { sku: regex }, { description: regex }];
    }

    const page = queryDto.page || 1;
    const limit = queryDto.limit || 100;
    const skip = calculateSkip(page, limit);

    const items = await this.productRepository.findActiveCatalog(
      filter,
      skip,
      limit,
    );

    return items.map((doc) => ProductMapper.toResponse(doc, access));
  }

  async findBundles(
    page: number = 1,
    limit: number = 20,
    access: boolean | ProductVisibilityContext = false,
  ): Promise<ProductResponse[]> {
    const skip = calculateSkip(page, limit);
    const items = await this.productRepository.findBundles(skip, limit);
    return items.map((doc) => ProductMapper.toResponse(doc, access));
  }

  async getSummary(
    access: boolean | ProductVisibilityContext = false,
  ): Promise<ProductSummaryResult> {
    const summary = await this.productRepository.getSummary();
    const vis = normalizeProductVisibility(access);
    if (!vis.canViewMargin) {
      const masked: ProductSummaryResult = {
        totalProducts: summary.totalProducts,
        activeCount: summary.activeCount,
        inactiveCount: summary.inactiveCount,
        byType: summary.byType,
        byBillingCycle: summary.byBillingCycle,
      };
      return masked;
    }
    return summary;
  }

  async findBySku(
    sku: string,
    access: boolean | ProductVisibilityContext,
  ): Promise<ProductResponse> {
    const product = await this.productRepository.findBySku(sku);
    if (!product) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        `Product with SKU '${sku}' not found`,
        HttpStatus.NOT_FOUND,
      );
    }
    return ProductMapper.toResponse(product, access);
  }

  async findById(
    id: Types.ObjectId,
    access: boolean | ProductVisibilityContext,
  ): Promise<ProductResponse> {
    const product = await this.productRepository.findById(id);
    if (!product) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return ProductMapper.toResponse(product, access);
  }

  async getPriceHistory(
    id: Types.ObjectId,
    access: boolean | ProductVisibilityContext,
  ): Promise<PriceHistoryResponseItem[]> {
    const product = await this.productRepository.findById(id);
    if (!product) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found',
        HttpStatus.NOT_FOUND,
      );
    }
    const history = (await this.productRepository.getPriceHistory(id)) || [];
    return ProductMapper.toPriceHistoryResponse(history, access);
  }

  async update(
    id: Types.ObjectId,
    dto: UpdateProductDto,
    actorId: Types.ObjectId,
    access: boolean | ProductVisibilityContext,
  ): Promise<ProductResponse> {
    const product = await this.productRepository.findById(id);
    if (!product) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const updateFields: Record<string, unknown> = { updatedBy: actorId };

    if (dto.name !== undefined) {
      updateFields.name = dto.name.trim();
    }

    if (dto.description !== undefined) {
      updateFields.description = dto.description?.trim() || null;
    }

    if (dto.categoryId !== undefined) {
      const catId = new Types.ObjectId(dto.categoryId);
      const category = await this.categoryRepository.findById(catId);
      if (!category || !category.isActive) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Category not found or is inactive',
          HttpStatus.NOT_FOUND,
        );
      }
      updateFields.categoryId = catId;
    }

    if (dto.unit !== undefined) {
      updateFields.unit = dto.unit.trim().toUpperCase();
    }

    if (dto.hsnSacCode !== undefined) {
      updateFields.hsnSacCode = dto.hsnSacCode?.trim().toUpperCase() || null;
    }

    if (dto.estimatedDeliveryHours !== undefined) {
      updateFields.estimatedDeliveryHours = dto.estimatedDeliveryHours;
    }

    if (dto.requiredSkillRole !== undefined) {
      updateFields.requiredSkillRole = dto.requiredSkillRole?.trim() || null;
    }

    if (dto.tags !== undefined) {
      updateFields.tags = dto.tags;
    }

    if (dto.pricingType !== undefined) {
      updateFields.pricingType = dto.pricingType;
    }

    if (dto.billingCycle !== undefined) {
      updateFields.billingCycle = dto.billingCycle;
    }

    const updated = await this.productRepository.updateById(id, updateFields);
    if (!updated) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found after update',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.PRODUCT_UPDATED,
      targetId: id,
      targetModel: AuditTargetModel.PRODUCT,
      details: updateFields,
      ipAddress: null,
      userAgent: null,
    });

    await this.dashboardCacheService?.bumpDealsEpoch();
    return ProductMapper.toResponse(updated, access);
  }

  async updatePricing(
    id: Types.ObjectId,
    dto: UpdateProductPricingDto,
    actorId: Types.ObjectId,
    access: boolean | ProductVisibilityContext,
  ): Promise<ProductResponse> {
    const vis = normalizeProductVisibility(access);
    if (dto.costPrice !== undefined && !vis.canViewCost && !vis.isSuperAdmin) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permission: products.cost.view is required to modify cost price',
        HttpStatus.FORBIDDEN,
      );
    }
    if (
      dto.floorPrice !== undefined &&
      !vis.canViewFloorPrice &&
      !vis.canManagePricing &&
      !vis.isSuperAdmin
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Insufficient permission: products.floor_price.view or products.pricing.manage is required to modify floor price',
        HttpStatus.FORBIDDEN,
      );
    }

    const product = await this.productRepository.findByIdWithHistory(id);
    if (!product) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const newUnitPrice = roundCurrency(dto.unitPrice);
    const newCostPrice =
      dto.costPrice !== undefined
        ? roundCurrency(dto.costPrice)
        : product.costPrice;
    const newFloorPrice =
      dto.floorPrice !== undefined
        ? roundCurrency(dto.floorPrice)
        : product.floorPrice;

    // Enforce floorPrice <= unitPrice
    if (newFloorPrice > newUnitPrice) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `floorPrice (${newFloorPrice}) cannot exceed unitPrice (${newUnitPrice})`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // Enforce repMaxDiscountPercent <= managerMaxDiscountPercent
    const newRep =
      dto.repMaxDiscountPercent !== undefined
        ? dto.repMaxDiscountPercent
        : product.repMaxDiscountPercent;
    const newMgr =
      dto.managerMaxDiscountPercent !== undefined
        ? dto.managerMaxDiscountPercent
        : product.managerMaxDiscountPercent;

    if (newRep > newMgr) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `repMaxDiscountPercent (${newRep}%) cannot exceed managerMaxDiscountPercent (${newMgr}%)`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // Validate pricing tiers if provided
    let newPricingTiers = product.pricingTiers;
    if (dto.pricingTiers !== undefined) {
      newPricingTiers = this.priceCalculatorService.validateAndSortPricingTiers(
        dto.pricingTiers.map((t) => ({
          minQuantity: t.minQuantity,
          maxQuantity: t.maxQuantity ?? null,
          unitPrice: roundCurrency(t.unitPrice),
        })),
      );
    }

    const updateFields: Record<string, unknown> = {
      unitPrice: newUnitPrice,
      costPrice: newCostPrice,
      floorPrice: newFloorPrice,
      repMaxDiscountPercent: newRep,
      managerMaxDiscountPercent: newMgr,
      pricingTiers: newPricingTiers,
      updatedBy: actorId,
    };

    if (dto.taxRate !== undefined) {
      updateFields.taxRate = dto.taxRate;
    }

    if (dto.isTaxInclusive !== undefined) {
      updateFields.isTaxInclusive = dto.isTaxInclusive;
    }

    const historyEntry: PriceHistoryEntry = {
      oldUnitPrice: product.unitPrice,
      newUnitPrice,
      oldCostPrice: product.costPrice,
      newCostPrice,
      oldFloorPrice: product.floorPrice,
      newFloorPrice,
      reason: dto.reason.trim(),
      changedBy: actorId,
      changedAt: new Date(),
    };

    const updated = await this.productRepository.updatePricing(
      id,
      updateFields,
      historyEntry,
    );

    if (!updated) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found after pricing update',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.PRODUCT_PRICE_UPDATED,
      targetId: id,
      targetModel: AuditTargetModel.PRODUCT,
      details: {
        oldUnitPrice: product.unitPrice,
        newUnitPrice,
        oldFloorPrice: product.floorPrice,
        newFloorPrice,
        oldCostPrice: product.costPrice,
        newCostPrice,
        reason: dto.reason,
      },
      ipAddress: null,
      userAgent: null,
    });

    await this.dashboardCacheService?.bumpDealsEpoch();
    return ProductMapper.toResponse(updated, vis);
  }

  async updateBundleItems(
    id: Types.ObjectId,
    dto: UpdateBundleItemsDto,
    actorId: Types.ObjectId,
    access: boolean | ProductVisibilityContext,
  ): Promise<ProductResponse> {
    const product = await this.productRepository.findById(id);
    if (!product) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (product.type !== ProductType.BUNDLE) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Only products of type BUNDLE can have bundle child items configured',
        HttpStatus.BAD_REQUEST,
      );
    }

    const validatedItems = await this.validateBundleItems(id, dto.bundleItems);

    const updated = await this.productRepository.updateById(id, {
      bundleItems: validatedItems,
      updatedBy: actorId,
    });

    if (!updated) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found after bundle update',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.PRODUCT_UPDATED,
      targetId: id,
      targetModel: AuditTargetModel.PRODUCT,
      details: { bundleItemsCount: validatedItems.length },
      ipAddress: null,
      userAgent: null,
    });

    await this.dashboardCacheService?.bumpDealsEpoch();
    return ProductMapper.toResponse(updated, access);
  }

  async toggleStatus(
    id: Types.ObjectId,
    dto: ToggleProductStatusDto,
    actorId: Types.ObjectId,
    access: boolean | ProductVisibilityContext,
  ): Promise<ProductResponse> {
    const product = await this.productRepository.findById(id);
    if (!product) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const updated = await this.productRepository.updateById(id, {
      isActive: dto.isActive,
      updatedBy: actorId,
    });

    if (!updated) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found after status change',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.PRODUCT_STATUS_CHANGED,
      targetId: id,
      targetModel: AuditTargetModel.PRODUCT,
      details: { isActive: dto.isActive },
      ipAddress: null,
      userAgent: null,
    });

    await this.dashboardCacheService?.bumpDealsEpoch();
    return ProductMapper.toResponse(updated, access);
  }

  async bulkUpdateStatus(
    dto: BulkUpdateProductStatusDto,
    actorId: Types.ObjectId,
  ): Promise<{ modifiedCount: number }> {
    const objectIds = dto.productIds.map((id) => new Types.ObjectId(id));
    const result = await this.productRepository.bulkUpdateStatus(
      objectIds,
      dto.isActive,
      actorId,
    );

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.PRODUCT_STATUS_CHANGED,
      targetId: null,
      targetModel: AuditTargetModel.PRODUCT,
      details: {
        productIds: dto.productIds,
        isActive: dto.isActive,
        modifiedCount: result.modifiedCount,
      },
      ipAddress: null,
      userAgent: null,
    });

    await this.dashboardCacheService?.bumpDealsEpoch();
    return result;
  }

  async delete(id: Types.ObjectId, actorId: Types.ObjectId): Promise<void> {
    const product = await this.productRepository.findById(id);
    if (!product) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found',
        HttpStatus.NOT_FOUND,
      );
    }

    // Guard rule: check if product is an active component in any bundles
    const bundleRefCount =
      await this.productRepository.countActiveBundleReferences(id);
    if (bundleRefCount > 0) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Cannot delete product: It is referenced as an active component in ${bundleRefCount} bundle(s)`,
        HttpStatus.CONFLICT,
      );
    }

    await this.productRepository.updateById(id, {
      deletedAt: new Date(),
      deletedBy: actorId,
      isActive: false,
    });

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.PRODUCT_DELETED,
      targetId: id,
      targetModel: AuditTargetModel.PRODUCT,
      details: { name: product.name, sku: product.sku },
      ipAddress: null,
      userAgent: null,
    });
    await this.dashboardCacheService?.bumpDealsEpoch();
  }

  async calculatePrice(
    dto: CalculateQuotePriceDto,
    access: boolean | ProductVisibilityContext,
  ): Promise<QuoteCalculationSummary> {
    const vis = normalizeProductVisibility(access);
    const productIds = dto.lineItems.map(
      (item) => new Types.ObjectId(item.productId),
    );
    const activeProducts =
      await this.productRepository.findActiveByIds(productIds);

    const productMap = new Map<string, ProductLean>();
    for (const prod of activeProducts) {
      productMap.set(prod._id.toString(), prod);
    }

    // Verify all products were found and are active
    for (const item of dto.lineItems) {
      if (!productMap.has(item.productId)) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          `Product with ID '${item.productId}' was not found or is inactive/deleted`,
          HttpStatus.NOT_FOUND,
        );
      }
    }

    const itemsForCalculation = dto.lineItems.map((item) => ({
      product: productMap.get(item.productId)!,
      quantity: item.quantity,
      requestedDiscountPercent: item.requestedDiscountPercent || 0,
    }));

    return this.priceCalculatorService.calculateQuote(
      itemsForCalculation,
      dto.sellerState,
      dto.buyerState,
      vis.canApproveDiscount || vis.isSuperAdmin,
    );
  }

  async duplicateProduct(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    access: boolean | ProductVisibilityContext,
  ): Promise<ProductResponse> {
    const existing = await this.productRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const categoryRaw = existing.categoryId as unknown as {
      _id?: Types.ObjectId;
      code?: string;
    };
    const catId =
      categoryRaw && categoryRaw._id ? categoryRaw._id : existing.categoryId;
    const catCode = categoryRaw?.code || DEFAULT_CATEGORY_CODE;
    const newSku = await this.generateUniqueSku(existing.type, catCode);

    const duplicated = await this.productRepository.create({
      name: `${existing.name} (Copy)`,
      sku: newSku,
      type: existing.type,
      categoryId: catId,
      description: existing.description ?? null,
      isActive: false,
      unitPrice: existing.unitPrice,
      costPrice: existing.costPrice,
      floorPrice: existing.floorPrice,
      currency: existing.currency,
      pricingType: existing.pricingType,
      billingCycle: existing.billingCycle,
      unit: existing.unit,
      pricingTiers: existing.pricingTiers || [],
      repMaxDiscountPercent: existing.repMaxDiscountPercent,
      managerMaxDiscountPercent: existing.managerMaxDiscountPercent,
      hsnSacCode: existing.hsnSacCode ?? null,
      taxRate: existing.taxRate,
      isTaxInclusive: existing.isTaxInclusive,
      estimatedDeliveryHours: existing.estimatedDeliveryHours ?? null,
      requiredSkillRole: existing.requiredSkillRole ?? null,
      bundleItems: existing.bundleItems || [],
      priceHistory: [
        {
          oldUnitPrice: existing.unitPrice,
          newUnitPrice: existing.unitPrice,
          oldCostPrice: existing.costPrice,
          newCostPrice: existing.costPrice,
          oldFloorPrice: existing.floorPrice,
          newFloorPrice: existing.floorPrice,
          reason: `Duplicated from SKU ${existing.sku}`,
          changedBy: actorId,
          changedAt: new Date(),
        },
      ],
      tags: existing.tags || [],
      createdBy: actorId,
    });

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.PRODUCT_DUPLICATED,
      targetId: duplicated._id,
      targetModel: AuditTargetModel.PRODUCT,
      details: {
        sourceProductId: existing._id.toString(),
        sourceSku: existing.sku,
        newSku,
      },
      ipAddress: null,
      userAgent: null,
    });

    await this.dashboardCacheService?.bumpDealsEpoch();
    const populated = await this.productRepository.findById(duplicated._id);
    return ProductMapper.toResponse(populated || duplicated, access);
  }

  async getProductUsage(
    id: Types.ObjectId,
    caller: AuthenticatedUser,
  ): Promise<ProductUsageSummary> {
    const product = await this.productRepository.findById(id);
    if (!product) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const callerId = new Types.ObjectId(caller.userId);
    const scope = this.dataScopeService
      ? await this.dataScopeService.resolveCallerDataScope(caller)
      : {
          scopeLevel: 'SELF' as const,
          ownerIds: [callerId],
          callerUserId: callerId,
          canViewFinancial: true,
          canAccessHRData: false,
        };

    const ownerFilter = isUnrestrictedOrgScope(scope)
      ? {}
      : {
          $or: [
            { ownerId: { $in: scope.ownerIds } },
            { ownerId: null, createdBy: { $in: scope.ownerIds } },
          ],
        };

    const [deals, totalDeals, wonDeals, quotes, totalQuotes] =
      await Promise.all([
        this.dealModel
          ? this.dealModel
              .find({
                deletedAt: null,
                'products.productId': id,
                ...ownerFilter,
              })
              .select('_id title stage status amount currency')
              .sort({ updatedAt: -1 })
              .limit(10)
              .lean()
              .exec()
          : Promise.resolve([]),
        this.dealModel
          ? this.dealModel.countDocuments({
              deletedAt: null,
              'products.productId': id,
              ...ownerFilter,
            })
          : Promise.resolve(0),
        this.dealModel
          ? this.dealModel.countDocuments({
              deletedAt: null,
              'products.productId': id,
              status: DealStatus.WON,
              ...ownerFilter,
            })
          : Promise.resolve(0),
        this.quotationModel
          ? this.quotationModel
              .find({
                deletedAt: null,
                isLatestRevision: true,
                'items.productId': id,
                ...(isUnrestrictedOrgScope(scope)
                  ? {}
                  : { ownerId: { $in: scope.ownerIds } }),
              })
              .select('_id quoteNumber status grandTotalMinor currency')
              .sort({ updatedAt: -1 })
              .limit(10)
              .lean()
              .exec()
          : Promise.resolve([]),
        this.quotationModel
          ? this.quotationModel.countDocuments({
              deletedAt: null,
              isLatestRevision: true,
              'items.productId': id,
              ...(isUnrestrictedOrgScope(scope)
                ? {}
                : { ownerId: { $in: scope.ownerIds } }),
            })
          : Promise.resolve(0),
      ]);

    const hideFin = !scope.canViewFinancial;

    return {
      productId: id.toString(),
      scopeLevel: scope.scopeLevel,
      financialDataHidden: hideFin,
      totalScopedDeals: totalDeals,
      wonScopedDeals: wonDeals,
      totalScopedQuotations: totalQuotes,
      recentDeals: deals.map((d) => ({
        id: d._id.toString(),
        title: d.title,
        stage: d.stage,
        status: d.status,
        amount: hideFin ? null : d.amount,
        currency: d.currency,
      })),
      recentQuotations: quotes.map((q) => ({
        id: q._id.toString(),
        quoteNumber: q.quoteNumber,
        status: q.status,
        grandTotal: hideFin
          ? null
          : fromMinorUnits(q.grandTotalMinor || 0, q.currency || 'INR'),
        currency: q.currency,
      })),
    };
  }

  async getAuditHistory(
    id: Types.ObjectId,
    access: boolean | ProductVisibilityContext,
  ) {
    const product = await this.productRepository.findById(id);
    if (!product) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Product not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const vis = normalizeProductVisibility(access);
    const logs = await this.auditLogsService.listLogs({
      targetModels: [AuditTargetModel.PRODUCT],
      targetId: id,
      page: 1,
      limit: 50,
    });

    const sanitizedData = logs.data.map((entry) => {
      const details = { ...(entry.details || {}) };
      if (!vis.canViewCost) {
        delete details.costPrice;
        delete details.oldCostPrice;
        delete details.newCostPrice;
      }
      if (!vis.canViewFloorPrice) {
        delete details.floorPrice;
        delete details.oldFloorPrice;
        delete details.newFloorPrice;
      }
      return { ...entry, details };
    });

    return { data: sanitizedData, meta: logs.meta };
  }

  async exportCatalogCsv(
    queryDto: ListProductsQueryDto,
    actorId: Types.ObjectId,
    access: boolean | ProductVisibilityContext,
    res: Response,
  ): Promise<void> {
    const vis = normalizeProductVisibility(access);
    const filter = this.buildListFilter(queryDto);
    const docs = await this.productRepository.findAll(filter, 0, 1000, {
      name: 1,
    });
    const mapped = docs.map((d) => ProductMapper.toResponse(d, vis));

    const headers: Array<{ key: string; label: string }> = [
      { key: 'sku', label: 'SKU' },
      { key: 'name', label: 'Product Name' },
      { key: 'type', label: 'Type' },
      { key: 'category', label: 'Category' },
      { key: 'pricingType', label: 'Pricing Type' },
      { key: 'billingCycle', label: 'Billing Cycle' },
      { key: 'currency', label: 'Currency' },
      { key: 'unitPrice', label: 'Unit Price' },
    ];
    if (vis.canViewCost) {
      headers.push({ key: 'costPrice', label: 'Cost Price' });
    }
    if (vis.canViewFloorPrice) {
      headers.push({ key: 'floorPrice', label: 'Floor Price' });
    }
    if (vis.canViewMargin) {
      headers.push({ key: 'grossMarginPercent', label: 'Gross Margin %' });
    }
    headers.push(
      { key: 'repMaxDiscountPercent', label: 'Rep Max Discount %' },
      { key: 'managerMaxDiscountPercent', label: 'Manager Max Discount %' },
      { key: 'taxRate', label: 'Tax Rate %' },
      { key: 'hsnSacCode', label: 'HSN/SAC' },
      { key: 'status', label: 'Status' },
    );

    const rows = mapped.map((p) => ({
      sku: p.sku,
      name: p.name,
      type: p.type,
      category: p.category?.name || p.categoryId,
      pricingType: p.pricingType,
      billingCycle: p.billingCycle,
      currency: p.currency,
      unitPrice: p.unitPrice,
      ...(vis.canViewCost ? { costPrice: p.costPrice ?? '' } : {}),
      ...(vis.canViewFloorPrice ? { floorPrice: p.floorPrice ?? '' } : {}),
      ...(vis.canViewMargin
        ? { grossMarginPercent: p.grossMarginPercent ?? '' }
        : {}),
      repMaxDiscountPercent: p.repMaxDiscountPercent,
      managerMaxDiscountPercent: p.managerMaxDiscountPercent,
      taxRate: p.taxRate,
      hsnSacCode: p.hsnSacCode || '',
      status: p.isActive ? 'ACTIVE' : 'INACTIVE',
    }));

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.PRODUCT_EXPORTED,
      targetId: null,
      targetModel: AuditTargetModel.PRODUCT,
      details: { exportedCount: rows.length },
      ipAddress: null,
      userAgent: null,
    });

    const csv = buildCsvDocument(headers, rows);
    const filename = `products-catalog-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }
}
