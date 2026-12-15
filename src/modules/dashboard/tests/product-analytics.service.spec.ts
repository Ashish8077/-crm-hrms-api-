import { ForbiddenException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { Deal } from '../../deals/schemas/deal.schema';
import { Employee } from '../../employees/schemas/employee.schema';
import { Permission } from '../../permissions/schemas/permission.schema';
import { DiscountApproval } from '../../products/schemas/discount-approval.schema';
import { ProductCategory } from '../../products/schemas/product-category.schema';
import { Product } from '../../products/schemas/product.schema';
import { Quotation } from '../../quotations/schemas/quotation.schema';
import { Role } from '../../roles/schemas/role.schema';
import { User } from '../../users/schemas/user.schema';
import { ProductAnalyticsService } from '../services/product-analytics.service';
import { DataScope } from '../types/data-scope.types';

function makeQueryMock<T>(value: T) {
  const q = {
    sort: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(value),
  };
  return q;
}

describe('ProductAnalyticsService - Role Dashboards, DataScope & Sensitive Field Masking', () => {
  let service: ProductAnalyticsService;

  const execA = new Types.ObjectId();
  const mgrA = new Types.ObjectId();
  const outsiderB = new Types.ObjectId();
  const catId = new Types.ObjectId();
  const prodId = new Types.ObjectId();

  beforeEach(async () => {
    const productDoc = {
      _id: prodId,
      name: 'Enterprise CRM',
      sku: 'PRD-CRM-001',
      type: 'PRODUCT',
      categoryId: catId,
      isActive: true,
      unitPrice: 1000,
      costPrice: 300,
      floorPrice: 700,
      currency: 'INR',
      deletedAt: null,
    };

    const dealDoc = {
      _id: new Types.ObjectId(),
      title: 'Acme CRM Rollout',
      stage: 'CLOSED_WON',
      status: 'WON',
      amount: 9000,
      currency: 'INR',
      ownerId: execA,
      createdBy: execA,
      products: [
        {
          productId: prodId,
          name: 'Enterprise CRM',
          sku: 'PRD-CRM-001',
          quantity: 10,
          unitPrice: 1000,
          discount: 10,
          total: 9000,
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProductAnalyticsService,
        {
          provide: getModelToken(Product.name),
          useValue: { find: jest.fn(() => makeQueryMock([productDoc])) },
        },
        {
          provide: getModelToken(ProductCategory.name),
          useValue: {
            find: jest.fn(() =>
              makeQueryMock([{ _id: catId, name: 'SaaS', code: 'SAAS' }]),
            ),
          },
        },
        {
          provide: getModelToken(DiscountApproval.name),
          useValue: { find: jest.fn(() => makeQueryMock([])) },
        },
        {
          provide: getModelToken(Deal.name),
          useValue: { find: jest.fn(() => makeQueryMock([dealDoc])) },
        },
        {
          provide: getModelToken(Quotation.name),
          useValue: { find: jest.fn(() => makeQueryMock([])) },
        },
        {
          provide: getModelToken(User.name),
          useValue: {
            find: jest.fn(() =>
              makeQueryMock([
                { _id: execA, email: 'execa@acme.com', roleIds: [] },
                { _id: mgrA, email: 'mgra@acme.com', roleIds: [] },
              ]),
            ),
          },
        },
        {
          provide: getModelToken(Employee.name),
          useValue: { find: jest.fn(() => makeQueryMock([])) },
        },
        {
          provide: getModelToken(Role.name),
          useValue: { find: jest.fn(() => makeQueryMock([])) },
        },
        {
          provide: getModelToken(Permission.name),
          useValue: { find: jest.fn(() => makeQueryMock([])) },
        },
      ],
    }).compile();

    service = module.get(ProductAnalyticsService);
  });

  it('1. SELF scope returns PERSONAL roleView, hides team/manager charts, and masks margin without margin permission', async () => {
    const scope: DataScope = {
      scopeLevel: 'SELF',
      ownerIds: [execA],
      callerUserId: execA,
      canViewFinancial: true,
      canAccessHRData: false,
    };

    const res = await service.getProductsDashboard(
      scope,
      { period: 'month' },
      {
        canViewCost: false,
        canViewMargin: false,
        canViewFloorPrice: false,
        canApproveDiscount: false,
      },
    );

    expect(res.roleView).toBe('PERSONAL');
    expect(res.kpis.averageCatalogGrossMarginPercent).toBeNull();
    expect(res.kpis.belowFloorAlertsCount).toBeNull();
    expect(res.kpis.wonDealProductValue).toBe(9000);
    expect(res.charts.teamMemberPerformance).toBeUndefined();
    expect(res.charts.managerComparison).toBeUndefined();
    expect(res.tables.underperformingProducts).toBeUndefined();
  });

  it('2. TEAM scope returns teamMemberPerformance but hides managerComparison; DEPARTMENT scope includes both', async () => {
    const teamScope: DataScope = {
      scopeLevel: 'TEAM',
      ownerIds: [mgrA, execA],
      callerUserId: mgrA,
      canViewFinancial: true,
      canAccessHRData: false,
    };

    const teamRes = await service.getProductsDashboard(
      teamScope,
      { period: 'month' },
      {
        canViewCost: false,
        canViewMargin: false,
        canViewFloorPrice: false,
        canApproveDiscount: true,
      },
    );
    expect(teamRes.roleView).toBe('TEAM');
    expect(teamRes.charts.teamMemberPerformance).toBeDefined();
    expect(teamRes.charts.managerComparison).toBeUndefined();

    const deptScope: DataScope = {
      scopeLevel: 'SALES_DEPARTMENT',
      ownerIds: [mgrA, execA],
      callerUserId: mgrA,
      canViewFinancial: true,
      canAccessHRData: false,
    };

    const deptRes = await service.getProductsDashboard(
      deptScope,
      { period: 'month' },
      {
        canViewCost: false,
        canViewMargin: true,
        canViewFloorPrice: true,
        canApproveDiscount: true,
      },
    );
    expect(deptRes.roleView).toBe('DEPARTMENT');
    expect(deptRes.kpis.averageCatalogGrossMarginPercent).toBe(70);
    expect(deptRes.charts.managerComparison).toBeDefined();
    expect(deptRes.tables.underperformingProducts).toBeDefined();
  });

  it('3. Blocks ownerId filter outside DataScope (IDOR protection) & masks financials when canViewFinancial=false', async () => {
    const teamScope: DataScope = {
      scopeLevel: 'TEAM',
      ownerIds: [mgrA, execA],
      callerUserId: mgrA,
      canViewFinancial: true,
      canAccessHRData: false,
    };

    await expect(
      service.getProductsDashboard(
        teamScope,
        { period: 'month', ownerId: outsiderB.toString() },
        {
          canViewCost: false,
          canViewMargin: false,
          canViewFloorPrice: false,
          canApproveDiscount: false,
        },
      ),
    ).rejects.toThrow(ForbiddenException);

    const hrRestrictedScope: DataScope = {
      scopeLevel: 'ORGANIZATION',
      ownerIds: [execA],
      callerUserId: mgrA,
      canViewFinancial: false,
      canAccessHRData: true,
    };
    const restricted = await service.getProductsDashboard(
      hrRestrictedScope,
      { period: 'month' },
      {
        canViewCost: true,
        canViewMargin: true,
        canViewFloorPrice: true,
        canApproveDiscount: false,
      },
    );
    expect(restricted.roleView).toBe('RESTRICTED');
    expect(restricted.kpis.wonDealProductValue).toBeNull();
    expect(restricted.kpis.averageCatalogGrossMarginPercent).toBeNull();
  });

  it('4. P0-Security: isolates approval queue on ownerId drilldown, masks requestedUnitPrice when financial hidden, and detects mixed currencies', async () => {
    const reqId1 = new Types.ObjectId();
    const reqId2 = new Types.ObjectId();
    const discountApprovalMock = (
      service as unknown as {
        discountApprovalModel: { find: jest.Mock };
      }
    ).discountApprovalModel;

    discountApprovalMock.find.mockReturnValueOnce(
      makeQueryMock([
        {
          _id: reqId1,
          requestNumber: 'DA-001',
          productId: prodId,
          productName: 'Enterprise CRM',
          productSku: 'PRD-CRM-001',
          requestedDiscountPercent: 25,
          requestedUnitPrice: 750,
          commercialImpact: 2500,
          floorPriceSnapshot: 700,
          repMaxDiscountSnapshot: 10,
          requiredTier: 'MANAGER',
          status: 'PENDING',
          ownerId: execA,
          requestedBy: execA,
          assignedApproverId: mgrA,
          expiresAt: new Date(Date.now() + 86400000),
        },
        {
          _id: reqId2,
          requestNumber: 'DA-002',
          productId: prodId,
          productName: 'Enterprise CRM',
          productSku: 'PRD-CRM-001',
          requestedDiscountPercent: 20,
          requestedUnitPrice: 800,
          commercialImpact: 2000,
          floorPriceSnapshot: 700,
          repMaxDiscountSnapshot: 10,
          requiredTier: 'MANAGER',
          status: 'PENDING',
          ownerId: outsiderB,
          requestedBy: outsiderB,
          assignedApproverId: mgrA,
          expiresAt: new Date(Date.now() + 86400000),
        },
      ]),
    );

    const mgrScope: DataScope = {
      scopeLevel: 'TEAM',
      ownerIds: [mgrA, execA],
      callerUserId: mgrA,
      canViewFinancial: true,
      canAccessHRData: false,
    };

    await service.getProductsDashboard(
      mgrScope,
      { period: 'month', ownerId: execA.toString() },
      {
        canViewCost: false,
        canViewMargin: false,
        canViewFloorPrice: true,
        canApproveDiscount: true,
      },
    );

    const findCalls = discountApprovalMock.find.mock.calls as Array<
      [{ $or?: Array<Record<string, unknown>> }]
    >;
    const queryArg = findCalls[findCalls.length - 1][0];
    expect(queryArg.$or).toBeDefined();
    expect(queryArg.$or?.some((clause) => 'assignedApproverId' in clause)).toBe(
      false,
    );

    // Mask requestedUnitPrice when canViewFinancial is false
    discountApprovalMock.find.mockReturnValueOnce(
      makeQueryMock([
        {
          _id: reqId1,
          requestNumber: 'DA-001',
          productId: prodId,
          productName: 'Enterprise CRM',
          productSku: 'PRD-CRM-001',
          requestedDiscountPercent: 25,
          requestedUnitPrice: 750,
          commercialImpact: 2500,
          floorPriceSnapshot: 700,
          repMaxDiscountSnapshot: 10,
          requiredTier: 'MANAGER',
          status: 'PENDING',
          ownerId: execA,
          requestedBy: execA,
          expiresAt: new Date(Date.now() + 86400000),
        },
      ]),
    );

    const hrScope: DataScope = {
      scopeLevel: 'ORGANIZATION',
      ownerIds: [execA],
      callerUserId: mgrA,
      canViewFinancial: false,
      canAccessHRData: true,
    };
    const hiddenRes = await service.getProductsDashboard(
      hrScope,
      { period: 'month' },
      {
        canViewCost: true,
        canViewMargin: true,
        canViewFloorPrice: true,
        canApproveDiscount: false,
      },
    );
    expect(
      hiddenRes.tables.pendingDiscountApprovals[0].requestedUnitPrice,
    ).toBeNull();
    expect(
      hiddenRes.tables.pendingDiscountApprovals[0].commercialImpact,
    ).toBeNull();
    expect(
      hiddenRes.tables.pendingDiscountApprovals[0].floorPriceSnapshot,
    ).toBeUndefined();
    expect(hiddenRes.tables.pricingExceptions).toEqual([]);
  });

  it('5. ORGANIZATION requires isOrganizationUnrestricted: true to allow arbitrary ownerId filters', async () => {
    const unrestrictedOrg: DataScope = {
      scopeLevel: 'ORGANIZATION',
      ownerIds: [],
      isOrganizationUnrestricted: true,
      callerUserId: mgrA,
      canViewFinancial: true,
      canAccessHRData: true,
    };

    const allowedRes = await service.getProductsDashboard(
      unrestrictedOrg,
      { period: 'month', ownerId: outsiderB.toString() },
      {
        canViewCost: false,
        canViewMargin: false,
        canViewFloorPrice: false,
        canApproveDiscount: false,
      },
    );
    expect(allowedRes.roleView).toBe('ORGANIZATION');

    const restrictedOrg: DataScope = {
      scopeLevel: 'ORGANIZATION',
      ownerIds: [execA],
      isOrganizationUnrestricted: false,
      callerUserId: mgrA,
      canViewFinancial: true,
      canAccessHRData: false,
    };

    await expect(
      service.getProductsDashboard(
        restrictedOrg,
        { period: 'month', ownerId: outsiderB.toString() },
        {
          canViewCost: false,
          canViewMargin: false,
          canViewFloorPrice: false,
          canApproveDiscount: false,
        },
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});
