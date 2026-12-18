/* eslint-disable @typescript-eslint/unbound-method */
import { HttpStatus } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { AppError } from '../../../common/errors/app-error';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { DataScopeService } from '../../dashboard/services/data-scope.service';
import { Deal } from '../../deals/schemas/deal.schema';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { PermissionRepository } from '../../permissions/repositories/permission.repository';
import { Quotation } from '../../quotations/schemas/quotation.schema';
import { SystemRole } from '../../roles/constants/role.constant';
import { RoleRepository } from '../../roles/repositories/role.repository';
import { BillingCycle } from '../constants/billing-cycle.constant';
import { PricingType } from '../constants/pricing-type.constant';
import { ProductType } from '../constants/product-type.constant';
import { DiscountApprovalStatus } from '../constants/product.constant';
import { ReviewDiscountAction } from '../dto/discount-approval.dto';
import { ProductMapper } from '../mappers/product.mapper';
import { DiscountApprovalRepository } from '../repositories/discount-approval.repository';
import { ProductCategoryRepository } from '../repositories/product-category.repository';
import { ProductRepository } from '../repositories/product.repository';
import {
  DiscountApprovalRequestStatus,
  DiscountApprovalTier,
} from '../schemas/discount-approval.schema';
import { ProductLean } from '../schemas/product.schema';
import { DiscountApprovalsService } from '../services/discount-approvals.service';
import { PriceCalculatorService } from '../services/price-calculator.service';
import { ProductsService } from '../services/products.service';
import { UserRepository } from '../../users/repositories/user.repository';
import { UserStatus } from '../../users/constants/user-status.constant';

describe('Products & CPQ Security, Field Masking & Discount Approvals RBAC', () => {
  let productsService: ProductsService;
  let discountService: DiscountApprovalsService;
  let roleRepo: jest.Mocked<RoleRepository>;
  let permRepo: jest.Mocked<PermissionRepository>;
  let productRepo: jest.Mocked<ProductRepository>;
  let approvalRepo: jest.Mocked<DiscountApprovalRepository>;
  let dataScopeService: jest.Mocked<DataScopeService>;
  let userRepo: jest.Mocked<UserRepository>;

  const catId = new Types.ObjectId();
  const prodId = new Types.ObjectId();
  const execId = new Types.ObjectId();
  const mgrId = new Types.ObjectId();
  const headId = new Types.ObjectId();
  const otherExecId = new Types.ObjectId();

  const costPermId = new Types.ObjectId();
  const floorPermId = new Types.ObjectId();
  const marginPermId = new Types.ObjectId();
  const discApprovePermId = new Types.ObjectId();
  const pricingManagePermId = new Types.ObjectId();
  const analyticsPermId = new Types.ObjectId();

  const allPermDocs = [
    { _id: costPermId, key: PermissionKeys.PRODUCTS_COST_VIEW, isActive: true },
    {
      _id: floorPermId,
      key: PermissionKeys.PRODUCTS_FLOOR_PRICE_VIEW,
      isActive: true,
    },
    {
      _id: marginPermId,
      key: PermissionKeys.PRODUCTS_MARGIN_VIEW,
      isActive: true,
    },
    {
      _id: discApprovePermId,
      key: PermissionKeys.PRODUCTS_DISCOUNT_APPROVE,
      isActive: true,
    },
    {
      _id: pricingManagePermId,
      key: PermissionKeys.PRODUCTS_PRICING_MANAGE,
      isActive: true,
    },
    {
      _id: analyticsPermId,
      key: PermissionKeys.PRODUCTS_ANALYTICS_VIEW,
      isActive: true,
    },
  ];

  const sampleProduct: ProductLean = {
    _id: prodId,
    name: 'CRM Enterprise Suite',
    sku: 'PRD-SAAS-991A',
    type: ProductType.PRODUCT,
    categoryId: catId,
    isActive: true,
    unitPrice: 10000,
    costPrice: 4000,
    floorPrice: 7000,
    currency: 'INR',
    pricingType: PricingType.RECURRING,
    billingCycle: BillingCycle.ANNUALLY,
    unit: 'USER',
    pricingTiers: [],
    repMaxDiscountPercent: 10,
    managerMaxDiscountPercent: 25,
    hsnSacCode: '997331',
    taxRate: 18,
    isTaxInclusive: false,
    bundleItems: [],
    priceHistory: [
      {
        oldUnitPrice: 9000,
        newUnitPrice: 10000,
        oldCostPrice: 3500,
        newCostPrice: 4000,
        oldFloorPrice: 6500,
        newFloorPrice: 7000,
        reason: 'Annual revision',
        changedBy: headId,
        changedAt: new Date(),
      },
    ],
    tags: [],
    createdBy: headId,
  };

  beforeEach(async () => {
    const mockProductRepo = {
      findById: jest.fn().mockResolvedValue(sampleProduct),
      findByIdWithHistory: jest.fn().mockResolvedValue(sampleProduct),
      getPriceHistory: jest.fn().mockResolvedValue(sampleProduct.priceHistory),
      getSummary: jest.fn().mockResolvedValue({
        totalProducts: 5,
        activeCount: 4,
        inactiveCount: 1,
        byType: { product: 3, service: 1, bundle: 1 },
        byBillingCycle: { oneOff: 1, monthly: 2, quarterly: 1, annually: 1 },
        averageGrossMarginPercent: 60,
      }),
      updatePricing: jest.fn().mockResolvedValue(sampleProduct),
      updateById: jest.fn().mockResolvedValue(sampleProduct),
      findActiveByIds: jest.fn().mockResolvedValue([sampleProduct]),
    };
    const mockRoleRepo = {
      findActiveByIds: jest.fn(),
      findAll: jest.fn().mockResolvedValue([]),
    };
    const mockPermRepo = {
      findActiveByKeys: jest.fn().mockResolvedValue(allPermDocs),
    };
    const mockApprovalRepo = {
      create: jest.fn(),
      findById: jest.fn(),
      findDuplicatePending: jest.fn().mockResolvedValue(null),
      markExpiredPending: jest.fn().mockResolvedValue(undefined),
      findAll: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      updateById: jest.fn(),
    };
    const mockDataScope = { resolveCallerDataScope: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductsService,
        DiscountApprovalsService,
        PriceCalculatorService,
        { provide: ProductRepository, useValue: mockProductRepo },
        { provide: ProductCategoryRepository, useValue: {} },
        { provide: RoleRepository, useValue: mockRoleRepo },
        { provide: PermissionRepository, useValue: mockPermRepo },
        { provide: AuditLogsService, useValue: { createAuditLog: jest.fn() } },
        { provide: DiscountApprovalRepository, useValue: mockApprovalRepo },
        { provide: DataScopeService, useValue: mockDataScope },
        {
          provide: UserRepository,
          useValue: {
            findById: jest.fn(),
            findByRoleIds: jest.fn().mockResolvedValue([]),
          },
        },
      ],
    }).compile();

    productsService = module.get(ProductsService);
    discountService = module.get(DiscountApprovalsService);
    roleRepo = module.get(RoleRepository);
    permRepo = module.get(PermissionRepository);
    productRepo = module.get(ProductRepository);
    approvalRepo = module.get(DiscountApprovalRepository);
    dataScopeService = module.get(DataScopeService);
    userRepo = module.get(UserRepository);
    void permRepo;
  });

  it('1. Permission-based visibility: Sales Manager WITHOUT cost/margin/floor perms does NOT see sensitive fields automatically', async () => {
    const mgrRoleId = new Types.ObjectId();
    roleRepo.findActiveByIds.mockResolvedValue([
      {
        _id: mgrRoleId,
        key: SystemRole.SALES_MANAGER,
        permissionIds: [discApprovePermId, analyticsPermId],
      } as never,
    ]);

    const caller: AuthenticatedUser = {
      userId: mgrId,
      sessionId: new Types.ObjectId(),
      roleIds: [mgrRoleId],
    };

    const vis = await productsService.resolveVisibilityContext(caller);
    expect(vis.canApproveDiscount).toBe(true);
    expect(vis.canViewCost).toBe(false);
    expect(vis.canViewMargin).toBe(false);
    expect(vis.canViewFloorPrice).toBe(false);

    const mapped = await productsService.findById(prodId, vis);
    expect(mapped.costPrice).toBeUndefined();
    expect(mapped.floorPrice).toBeUndefined();
    expect(mapped.grossMarginPercent).toBeUndefined();

    const summary = await productsService.getSummary(vis);
    expect(summary.averageGrossMarginPercent).toBeUndefined();
  });

  it('2. Sales Head WITH floor_price.view & pricing.manage sees floorPrice & priceHistory floorPrice while cost/margin remain masked unless granted', async () => {
    const headRoleId = new Types.ObjectId();
    roleRepo.findActiveByIds.mockResolvedValue([
      {
        _id: headRoleId,
        key: SystemRole.SALES_HEAD,
        permissionIds: [floorPermId, pricingManagePermId, discApprovePermId],
      } as never,
    ]);

    const caller: AuthenticatedUser = {
      userId: headId,
      sessionId: new Types.ObjectId(),
      roleIds: [headRoleId],
    };

    const vis = await productsService.resolveVisibilityContext(caller);
    expect(vis.canViewFloorPrice).toBe(true);
    expect(vis.canViewCost).toBe(false);
    expect(vis.canViewMargin).toBe(false);

    const product = await productsService.findById(prodId, vis);
    expect(product.floorPrice).toBe(7000);
    expect(product.costPrice).toBeUndefined();
    expect(product.grossMarginPercent).toBeUndefined();

    const history = await productsService.getPriceHistory(prodId, vis);
    expect(history[0].newFloorPrice).toBe(7000);
    expect(history[0].newCostPrice).toBeUndefined();
  });

  it('3. Product Summary exposes averageGrossMarginPercent ONLY when products.margin.view or super-admin is held', async () => {
    const withMargin = ProductMapper.toResponse(sampleProduct, {
      canViewCost: false,
      canViewFloorPrice: false,
      canViewMargin: true,
      canApproveDiscount: false,
      canManagePricing: false,
      canViewAnalytics: true,
      canExport: false,
      canOverridePrice: false,
      isSuperAdmin: false,
    });
    expect(withMargin.grossMarginPercent).toBe(60);
    expect(withMargin.costPrice).toBeUndefined();

    const summaryAllowed = await productsService.getSummary({
      canViewCost: false,
      canViewFloorPrice: false,
      canViewMargin: true,
      canApproveDiscount: false,
      canManagePricing: false,
      canViewAnalytics: false,
      canExport: false,
      canOverridePrice: false,
      isSuperAdmin: false,
    });
    expect(summaryAllowed.averageGrossMarginPercent).toBe(60);
  });

  it('4. updatePricing blocks modifying costPrice without products.cost.view (403 Forbidden)', async () => {
    await expect(
      productsService.updatePricing(
        prodId,
        { unitPrice: 11000, costPrice: 2000, reason: 'Attempt cost change' },
        headId,
        {
          canViewCost: false,
          canViewFloorPrice: true,
          canViewMargin: false,
          canApproveDiscount: true,
          canManagePricing: true,
          canViewAnalytics: true,
          canExport: false,
          canOverridePrice: false,
          isSuperAdmin: false,
        },
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
  });

  it('5. Discount Approval blocks self-approval, enforces DataScope isolation, and blocks floor breach without override', async () => {
    const reqId = new Types.ObjectId();
    const pendingDoc = {
      _id: reqId,
      requestNumber: 'DSC-2026-AB12',
      productId: prodId,
      productName: 'CRM Enterprise Suite',
      productSku: 'PRD-SAAS-991A',
      quantity: 5,
      currency: 'INR',
      baseUnitPrice: 10000,
      effectiveUnitPrice: 10000,
      requestedDiscountPercent: 15,
      requestedUnitPrice: 8500,
      discountAmountPerUnit: 1500,
      commercialImpact: 7500,
      floorPriceSnapshot: 7000,
      repMaxDiscountSnapshot: 10,
      managerMaxDiscountSnapshot: 25,
      requiredTier: DiscountApprovalTier.SALES_MANAGER,
      requestReason: 'Multi-year enterprise client',
      status: DiscountApprovalRequestStatus.PENDING,
      requestedBy: execId,
      ownerId: execId,
      expiresAt: new Date(Date.now() + 86400000),
      approvalHistory: [],
    };
    approvalRepo.findById.mockResolvedValue(pendingDoc);
    roleRepo.findActiveByIds.mockResolvedValue([
      { _id: new Types.ObjectId(), key: SystemRole.SALES_MANAGER } as never,
    ]);

    const visMgr = {
      canViewCost: false,
      canViewFloorPrice: false,
      canViewMargin: false,
      canApproveDiscount: true,
      canManagePricing: false,
      canViewAnalytics: true,
      canExport: false,
      canOverridePrice: false,
      isSuperAdmin: false,
    };

    // Self-approval attempt by requester (even if granted discount.approve) MUST fail 403
    dataScopeService.resolveCallerDataScope.mockResolvedValue({
      scopeLevel: 'SELF',
      ownerIds: [execId],
      callerUserId: execId,
      canViewFinancial: true,
      canAccessHRData: false,
    });
    await expect(
      discountService.reviewRequest(
        reqId,
        { action: ReviewDiscountAction.APPROVE, comment: 'Self approve' },
        { userId: execId, sessionId: new Types.ObjectId(), roleIds: [] },
        visMgr,
      ),
    ).rejects.toThrow(AppError);

    // Cross-team manager attempt MUST fail 403
    dataScopeService.resolveCallerDataScope.mockResolvedValue({
      scopeLevel: 'TEAM',
      ownerIds: [mgrId, otherExecId],
      callerUserId: mgrId,
      canViewFinancial: true,
      canAccessHRData: false,
    });
    await expect(
      discountService.getRequestById(
        reqId,
        { userId: mgrId, sessionId: new Types.ObjectId(), roleIds: [] },
        visMgr,
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

    // In-scope manager approves & receives masked response (floorPriceSnapshot undefined)
    dataScopeService.resolveCallerDataScope.mockResolvedValue({
      scopeLevel: 'TEAM',
      ownerIds: [mgrId, execId],
      callerUserId: mgrId,
      canViewFinancial: true,
      canAccessHRData: false,
    });
    approvalRepo.updateById.mockResolvedValue({
      ...pendingDoc,
      status: DiscountApprovalRequestStatus.APPROVED,
      reviewedBy: mgrId,
    });

    const approved = await discountService.reviewRequest(
      reqId,
      {
        action: ReviewDiscountAction.APPROVE,
        comment: 'Approved by Team Alpha',
      },
      { userId: mgrId, sessionId: new Types.ObjectId(), roleIds: [] },
      visMgr,
    );
    expect(approved.status).toBe(DiscountApprovalRequestStatus.APPROVED);
    expect(approved.floorPriceSnapshot).toBeUndefined();

    // Rep requesting 50% (floor breach: 5000 < 7000) without override permission MUST be rejected 400
    productRepo.findById.mockResolvedValue(sampleProduct);
    await expect(
      discountService.createRequest(
        {
          productId: prodId.toString(),
          quantity: 2,
          requestedDiscountPercent: 50,
          requestReason: 'Attempt below floor',
        },
        { userId: execId, sessionId: new Types.ObjectId(), roleIds: [] },
        { ...visMgr, canApproveDiscount: false },
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

    expect(DiscountApprovalStatus.APPROVED).toBe('APPROVED');
  });

  it('7. Phase 1.7: PriceCalculator hides numeric floorPrice from guardrail message & escalation preserves PRICE_OVERRIDE tier and validates target user role', async () => {
    const calculator = new PriceCalculatorService();
    const guardrail = calculator.evaluateDiscountGuardrail(
      {
        floorPrice: 700,
        repMaxDiscountPercent: 20,
        managerMaxDiscountPercent: 30,
      },
      35,
      1000,
      true,
    );
    expect(guardrail.status).toBe(DiscountApprovalStatus.REJECTED_FLOOR_BREACH);
    expect(guardrail.reason).not.toContain('700');

    const reqId = new Types.ObjectId();
    const overrideDoc = {
      _id: reqId,
      requestNumber: 'DSC-2026-OVRD',
      productId: prodId,
      productName: 'CRM Enterprise Suite',
      productSku: 'PRD-SAAS-991A',
      quantity: 5,
      currency: 'INR',
      baseUnitPrice: 10000,
      effectiveUnitPrice: 10000,
      requestedDiscountPercent: 40,
      requestedUnitPrice: 6000,
      discountAmountPerUnit: 4000,
      commercialImpact: 20000,
      floorPriceSnapshot: 7000,
      repMaxDiscountSnapshot: 10,
      managerMaxDiscountSnapshot: 25,
      requiredTier: DiscountApprovalTier.PRICE_OVERRIDE,
      requestReason: 'Executive price override',
      status: DiscountApprovalRequestStatus.PENDING,
      requestedBy: execId,
      ownerId: execId,
      expiresAt: new Date(Date.now() + 86400000),
      approvalHistory: [],
    };
    approvalRepo.findById.mockResolvedValue(overrideDoc);
    dataScopeService.resolveCallerDataScope.mockResolvedValue({
      scopeLevel: 'TEAM',
      ownerIds: [mgrId, execId],
      callerUserId: mgrId,
      canViewFinancial: true,
      canAccessHRData: false,
    });

    // Target holding only EMPLOYEE role (no senior discount approval leadership role) -> 403
    const nonSeniorUserId = new Types.ObjectId();
    const empRoleId = new Types.ObjectId();
    const bhRoleId = new Types.ObjectId();
    userRepo.findById.mockResolvedValueOnce({
      _id: nonSeniorUserId,
      status: UserStatus.ACTIVE,
      roleIds: [empRoleId],
    } as never);
    roleRepo.findActiveByIds.mockResolvedValueOnce([
      { _id: empRoleId, key: SystemRole.EMPLOYEE } as never,
    ]);
    await expect(
      discountService.escalateRequest(
        reqId,
        { escalateToUserId: nonSeniorUserId.toString(), reason: 'Escalate' },
        { userId: mgrId, sessionId: new Types.ObjectId(), roleIds: [] },
        {
          canViewCost: false,
          canViewFloorPrice: false,
          canViewMargin: false,
          canApproveDiscount: true,
          canManagePricing: false,
          canViewAnalytics: true,
          canExport: false,
          canOverridePrice: false,
          isSuperAdmin: false,
        },
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

    // Valid BUSINESS_HEAD target succeeds and preserves PRICE_OVERRIDE tier (not downgraded to SALES_HEAD)
    userRepo.findById.mockResolvedValueOnce({
      _id: headId,
      status: UserStatus.ACTIVE,
      roleIds: [bhRoleId],
    } as never);
    roleRepo.findActiveByIds.mockResolvedValueOnce([
      { _id: bhRoleId, key: 'business-head' } as never,
    ]);
    approvalRepo.updateById.mockResolvedValueOnce({
      ...overrideDoc,
      status: DiscountApprovalRequestStatus.ESCALATED,
      requiredTier: DiscountApprovalTier.PRICE_OVERRIDE,
      escalatedTo: headId,
    });
    const escalated = await discountService.escalateRequest(
      reqId,
      { escalateToUserId: headId.toString(), reason: 'Needs BH signoff' },
      { userId: mgrId, sessionId: new Types.ObjectId(), roleIds: [] },
      {
        canViewCost: false,
        canViewFloorPrice: false,
        canViewMargin: false,
        canApproveDiscount: true,
        canManagePricing: false,
        canViewAnalytics: true,
        canExport: false,
        canOverridePrice: false,
        isSuperAdmin: false,
      },
    );
    expect(escalated.requiredTier).toBe(DiscountApprovalTier.PRICE_OVERRIDE);
    const updateCalls = approvalRepo.updateById.mock.calls;
    expect(updateCalls.length).toBeGreaterThan(0);
    const updatePayload = updateCalls[updateCalls.length - 1][1] as {
      $set?: { requiredTier?: DiscountApprovalTier };
    };
    expect(updatePayload.$set?.requiredTier).toBe(
      DiscountApprovalTier.PRICE_OVERRIDE,
    );
  });

  it('5. DiscountApprovals & Product usage enforce isOrganizationUnrestricted rather than raw ORGANIZATION scopeLevel', async () => {
    const outsiderDoc = {
      _id: new Types.ObjectId(),
      requestNumber: 'DSC-2026-9999',
      productId: prodId,
      ownerId: otherExecId,
      requestedBy: otherExecId,
      assignedApproverId: headId,
      escalatedTo: null,
      quantity: 1,
      unitPriceSnapshot: 10000,
      costPriceSnapshot: 4000,
      floorPriceSnapshot: 7000,
      requestedDiscountPercent: 20,
      requestedUnitPrice: 8000,
      commercialImpact: 2000,
      requiredTier: DiscountApprovalTier.SALES_MANAGER,
      status: DiscountApprovalRequestStatus.PENDING,
      requestReason: 'Volume deal',
      expiresAt: new Date(Date.now() + 86400000),
      createdAt: new Date(),
    };

    approvalRepo.findById.mockResolvedValue(outsiderDoc as never);

    const baseVis = {
      canViewCost: true,
      canViewMargin: true,
      canViewFloorPrice: true,
      canApproveDiscount: true,
      canManagePricing: true,
      canViewAnalytics: true,
      canExport: true,
      canOverridePrice: true,
      isSuperAdmin: false,
    };

    // Restricted ORGANIZATION (isOrganizationUnrestricted: false, empty ownerIds) must deny out-of-scope request
    dataScopeService.resolveCallerDataScope.mockResolvedValueOnce({
      scopeLevel: 'ORGANIZATION',
      ownerIds: [],
      isOrganizationUnrestricted: false,
      callerUserId: execId,
      canViewFinancial: true,
      canAccessHRData: false,
    });
    await expect(
      discountService.getRequestById(
        outsiderDoc._id,
        { userId: execId, sessionId: new Types.ObjectId(), roleIds: [] },
        baseVis,
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

    // Restricted ORGANIZATION in listRequests must include ownership $or filter
    dataScopeService.resolveCallerDataScope.mockResolvedValueOnce({
      scopeLevel: 'ORGANIZATION',
      ownerIds: [],
      isOrganizationUnrestricted: false,
      callerUserId: execId,
      canViewFinancial: true,
      canAccessHRData: false,
    });
    await discountService.listRequests(
      {},
      { userId: execId, sessionId: new Types.ObjectId(), roleIds: [] },
      baseVis,
    );
    expect(approvalRepo.findAll).toHaveBeenLastCalledWith(
      expect.objectContaining({
        $or: expect.any(Array) as unknown[],
      }),
      0,
      20,
    );

    // Explicitly unrestricted ORGANIZATION omits ownership $or filter and allows access
    dataScopeService.resolveCallerDataScope.mockResolvedValueOnce({
      scopeLevel: 'ORGANIZATION',
      ownerIds: [],
      isOrganizationUnrestricted: true,
      callerUserId: headId,
      canViewFinancial: true,
      canAccessHRData: true,
    });
    const allowed = await discountService.getRequestById(
      outsiderDoc._id,
      { userId: headId, sessionId: new Types.ObjectId(), roleIds: [] },
      baseVis,
    );
    expect(allowed.requestNumber).toBe('DSC-2026-9999');

    dataScopeService.resolveCallerDataScope.mockResolvedValueOnce({
      scopeLevel: 'ORGANIZATION',
      ownerIds: [],
      isOrganizationUnrestricted: true,
      callerUserId: headId,
      canViewFinancial: true,
      canAccessHRData: true,
    });
    await discountService.listRequests(
      {},
      { userId: headId, sessionId: new Types.ObjectId(), roleIds: [] },
      baseVis,
    );
    expect(approvalRepo.findAll).toHaveBeenLastCalledWith({}, 0, 20);
  });

  it('6. ProductsService.getProductUsageSummary omits owner filter ONLY when isOrganizationUnrestricted: true', async () => {
    const dealFindChain = {
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    };
    const quoteFindChain = {
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    };
    const mockDealModel = {
      find: jest.fn(() => dealFindChain),
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
    };
    const mockQuotationModel = {
      find: jest.fn(() => quoteFindChain),
      countDocuments: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
    };
    const mockScopedDataScope = { resolveCallerDataScope: jest.fn() };

    const scopedModule: TestingModule = await Test.createTestingModule({
      providers: [
        ProductsService,
        PriceCalculatorService,
        { provide: ProductRepository, useValue: productRepo },
        { provide: ProductCategoryRepository, useValue: {} },
        { provide: RoleRepository, useValue: roleRepo },
        { provide: PermissionRepository, useValue: permRepo },
        { provide: AuditLogsService, useValue: { createAuditLog: jest.fn() } },
        { provide: DataScopeService, useValue: mockScopedDataScope },
        { provide: getModelToken(Deal.name), useValue: mockDealModel },
        {
          provide: getModelToken(Quotation.name),
          useValue: mockQuotationModel,
        },
      ],
    }).compile();

    const scopedProductsService = scopedModule.get(ProductsService);
    const caller: AuthenticatedUser = {
      userId: execId,
      sessionId: new Types.ObjectId(),
      roleIds: [],
    };

    mockScopedDataScope.resolveCallerDataScope.mockResolvedValueOnce({
      scopeLevel: 'ORGANIZATION',
      ownerIds: [],
      isOrganizationUnrestricted: false,
      callerUserId: execId,
      canViewFinancial: true,
      canAccessHRData: false,
    });
    await scopedProductsService.getProductUsage(prodId, caller);

    expect(mockDealModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        deletedAt: null,
        'products.productId': prodId,
        $or: [
          { ownerId: { $in: [] } },
          { ownerId: null, createdBy: { $in: [] } },
        ],
      }),
    );
    expect(mockQuotationModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        deletedAt: null,
        'items.productId': prodId,
        ownerId: { $in: [] },
      }),
    );

    mockDealModel.find.mockClear();
    mockQuotationModel.find.mockClear();

    mockScopedDataScope.resolveCallerDataScope.mockResolvedValueOnce({
      scopeLevel: 'ORGANIZATION',
      ownerIds: [],
      isOrganizationUnrestricted: true,
      callerUserId: headId,
      canViewFinancial: true,
      canAccessHRData: true,
    });
    await scopedProductsService.getProductUsage(prodId, caller);

    expect(mockDealModel.find).toHaveBeenCalledWith({
      deletedAt: null,
      'products.productId': prodId,
    });
    expect(mockQuotationModel.find).toHaveBeenCalledWith({
      deletedAt: null,
      isLatestRevision: true,
      'items.productId': prodId,
    });
  });

  it('7. Persists pricingType/billingCycle on update, uses minor-unit precision for JPY/KWD usage, and lists active senior escalation targets', async () => {
    const actor = {
      userId: execId,
      sessionId: new Types.ObjectId(),
      roleIds: [],
    };
    const kwdRoleId = new Types.ObjectId();
    roleRepo.findActiveByIds.mockResolvedValue([
      {
        _id: kwdRoleId,
        key: SystemRole.SALES_HEAD,
        isActive: true,
        permissionIds: [],
      } as never,
    ]);

    await productsService.update(
      prodId,
      {
        pricingType: PricingType.RECURRING,
        billingCycle: BillingCycle.ANNUALLY,
      },
      execId,
      true,
    );
    expect(productRepo.updateById).toHaveBeenCalledWith(
      prodId,
      expect.objectContaining({
        pricingType: PricingType.RECURRING,
        billingCycle: BillingCycle.ANNUALLY,
      }),
    );

    const dealFindChain = {
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    };
    const quoteFindChain = {
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          quoteNumber: 'QT-KWD-1',
          title: 'Kuwait Rollout',
          status: 'SENT',
          currency: 'KWD',
          grandTotalMinor: 12345, // 12.345 KWD (3 decimals)
        },
        {
          _id: new Types.ObjectId(),
          quoteNumber: 'QT-JPY-1',
          title: 'Tokyo Rollout',
          status: 'SENT',
          currency: 'JPY',
          grandTotalMinor: 50000, // 50000 JPY (0 decimals)
        },
      ]),
    };
    const usageModule: TestingModule = await Test.createTestingModule({
      providers: [
        ProductsService,
        PriceCalculatorService,
        { provide: ProductRepository, useValue: productRepo },
        { provide: ProductCategoryRepository, useValue: {} },
        { provide: RoleRepository, useValue: roleRepo },
        { provide: PermissionRepository, useValue: permRepo },
        { provide: AuditLogsService, useValue: { createAuditLog: jest.fn() } },
        {
          provide: DataScopeService,
          useValue: {
            resolveCallerDataScope: jest.fn().mockResolvedValue({
              scopeLevel: 'ORGANIZATION',
              ownerIds: [],
              isOrganizationUnrestricted: true,
              callerUserId: headId,
              canViewFinancial: true,
              canAccessHRData: true,
            }),
          },
        },
        {
          provide: getModelToken(Deal.name),
          useValue: {
            find: jest.fn(() => dealFindChain),
            countDocuments: jest
              .fn()
              .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
          },
        },
        {
          provide: getModelToken(Quotation.name),
          useValue: {
            find: jest.fn(() => quoteFindChain),
            countDocuments: jest
              .fn()
              .mockReturnValue({ exec: jest.fn().mockResolvedValue(2) }),
          },
        },
      ],
    }).compile();

    const usageSvc = usageModule.get(ProductsService);
    const usage = await usageSvc.getProductUsage(prodId, actor);
    expect(usage.recentQuotations[0]?.grandTotal).toBe(12.345);
    expect(usage.recentQuotations[1]?.grandTotal).toBe(50000);

    const salesHeadRoleId = new Types.ObjectId();
    (roleRepo.findAll as jest.Mock).mockResolvedValueOnce([
      { _id: salesHeadRoleId, key: SystemRole.SALES_HEAD, isActive: true },
    ]);
    (userRepo.findByRoleIds as jest.Mock).mockResolvedValueOnce([
      {
        _id: execId,
        email: 'caller@test.com',
        firstName: 'Caller',
        lastName: 'Self',
        status: UserStatus.ACTIVE,
        deletedAt: null,
        roleIds: [salesHeadRoleId],
      },
      {
        _id: headId,
        email: 'head@test.com',
        firstName: 'Priya',
        lastName: 'Rao',
        status: UserStatus.ACTIVE,
        deletedAt: null,
        roleIds: [salesHeadRoleId],
      },
    ]);

    const targets = await discountService.listEscalationTargets(actor);
    expect(targets).toEqual([
      {
        id: headId.toString(),
        email: 'head@test.com',
        name: 'Priya Rao',
        roleKeys: [SystemRole.SALES_HEAD],
      },
    ]);
  });
});
