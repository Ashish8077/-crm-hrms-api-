/* eslint-disable @typescript-eslint/unbound-method */
import { HttpStatus } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { Model, Types } from 'mongoose';
import { AppError } from '../../../common/errors/app-error';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { AuthorizationService } from '../../authorization/authorization.service';
import { CompanyRepository } from '../../companies/repositories/company.repository';
import { ContactRepository } from '../../contacts/repositories/contact.repository';
import { DashboardCacheService } from '../../dashboard/services/dashboard-cache.service';
import { DataScopeService } from '../../dashboard/services/data-scope.service';
import type { DataScope } from '../../dashboard/types/data-scope.types';
import { DealsService } from '../../deals/deals.service';
import { DealRepository } from '../../deals/repositories/deal.repository';
import { LeadRepository } from '../../leads/repositories/lead.repository';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { CalculateQuotePriceDto } from '../../products/dto/calculate-quote-price.dto';
import { DiscountApprovalRepository } from '../../products/repositories/discount-approval.repository';
import { ProductRepository } from '../../products/repositories/product.repository';
import {
  DiscountApprovalLean,
  DiscountApprovalRequestStatus,
  DiscountApprovalTier,
} from '../../products/schemas/discount-approval.schema';
import type { ProductLean } from '../../products/schemas/product.schema';
import { BillingCycle } from '../../products/constants/billing-cycle.constant';
import { PricingType } from '../../products/constants/pricing-type.constant';
import { ProductType } from '../../products/constants/product-type.constant';
import { PriceCalculatorService } from '../../products/services/price-calculator.service';
import { RoleRepository } from '../../roles/repositories/role.repository';
import { SystemRole } from '../../roles/constants/role.constant';
import { StorageService } from '../../storage/storage.service';
import { UserStatus } from '../../users/constants/user-status.constant';
import { UserRepository } from '../../users/repositories/user.repository';
import { RedisService } from '../../../common/redis/redis.service';
import {
  CustomerResponseAction,
  QuotationApprovalStatus,
  QuotationStatus,
  SalesOrderStatus,
} from '../constants/quotation-status.constant';
import { ApprovalReviewAction } from '../dto/review-approval.dto';
import { QuotationMapper } from '../mappers/quotation.mapper';
import { EmailOutboxRepository } from '../repositories/email-outbox.repository';
import { QuotationActivityLogRepository } from '../repositories/quotation-activity-log.repository';
import {
  QuotationLean,
  QuotationRepository,
} from '../repositories/quotation.repository';
import { QuotationSequenceRepository } from '../repositories/quotation-sequence.repository';
import { SalesOrderRepository } from '../repositories/sales-order.repository';
import { SalesOrderSequenceRepository } from '../repositories/sales-order-sequence.repository';
import { SalesOrderDocument } from '../schemas/sales-order.schema';
import { EmailOutboxProcessorService } from '../services/email-outbox-processor.service';
import { PdfGeneratorService } from '../services/pdf-generator.service';
import { QuotationsService } from '../services/quotations.service';

describe('Quotations Price Override, Approval Send Blocking & SalesOrder Integrity', () => {
  const actorId = new Types.ObjectId();
  const approverId = new Types.ObjectId();
  const roleId = new Types.ObjectId();
  const companyId = new Types.ObjectId();
  const contactId = new Types.ObjectId();
  const dealId = new Types.ObjectId();
  const productId = new Types.ObjectId();
  const otherProductId = new Types.ObjectId();
  const quoteId = new Types.ObjectId();
  const otherQuoteId = new Types.ObjectId();
  const approvalReqId = new Types.ObjectId();

  const caller: AuthenticatedUser = {
    userId: actorId,
    roleIds: [roleId],
    sessionId: new Types.ObjectId(),
  };

  const mockProduct: ProductLean = {
    _id: productId,
    name: 'Enterprise CRM Core',
    sku: 'CRM-ENT-1',
    type: ProductType.PRODUCT,
    categoryId: new Types.ObjectId(),
    isActive: true,
    pricingType: PricingType.RECURRING,
    billingCycle: BillingCycle.ANNUALLY,
    currency: 'INR',
    unit: 'SEAT',
    unitPrice: 1000,
    costPrice: 400,
    floorPrice: 850,
    repMaxDiscountPercent: 10,
    managerMaxDiscountPercent: 20,
    taxRate: 18,
    isTaxInclusive: false,
    hsnSacCode: '998314',
    pricingTiers: [],
    bundleItems: [],
    priceHistory: [],
    tags: [],
    createdBy: actorId,
    deletedAt: null,
  };

  const buildValidOverrideDoc = (
    overrides: Partial<DiscountApprovalLean> = {},
  ): DiscountApprovalLean => ({
    _id: approvalReqId,
    requestNumber: 'DSC-2026-0042',
    productId,
    productName: mockProduct.name,
    productSku: mockProduct.sku,
    currency: 'INR',
    quantity: 1,
    baseUnitPrice: 1000,
    effectiveUnitPrice: 1000,
    requestedDiscountPercent: 30, // 700.00 INR (< floor 850.00!)
    requestedUnitPrice: 700,
    discountAmountPerUnit: 300,
    commercialImpact: 300,
    floorPriceSnapshot: 850,
    repMaxDiscountSnapshot: 10,
    managerMaxDiscountSnapshot: 20,
    requiredTier: DiscountApprovalTier.PRICE_OVERRIDE,
    status: DiscountApprovalRequestStatus.APPROVED,
    requestedBy: actorId,
    ownerId: actorId,
    reviewedBy: approverId,
    dealId,
    companyId,
    quotationId: quoteId,
    expiresAt: new Date(Date.now() + 7 * 86400000),
    requestReason: 'Strategic annual enterprise deal',
    approvalHistory: [],
    ...overrides,
  });

  const buildQuoteLean = (
    overrides: Partial<QuotationLean> = {},
  ): QuotationLean => ({
    _id: quoteId,
    quoteNumber: 'QT-ORG-2026-0010',
    parentQuoteId: null,
    rootQuoteId: quoteId,
    revisionNumber: 1,
    isLatestRevision: true,
    title: 'Enterprise Proposal',
    ownerId: actorId,
    companyId,
    contactId,
    dealId,
    leadId: null,
    status: QuotationStatus.DRAFT,
    approvalStatus: QuotationApprovalStatus.NOT_REQUIRED,
    requiredApprovalTiers: [],
    currentApprovalTier: 1,
    quoteDate: new Date(),
    expiryDate: new Date(Date.now() + 30 * 86400000),
    items: [
      {
        _id: new Types.ObjectId(),
        productId,
        name: mockProduct.name,
        sku: mockProduct.sku,
        hsnSacCode: '998314',
        type: ProductType.PRODUCT,
        quantityScaled: 1000,
        unitPriceMinor: 100000,
        discountBasisPoints: 500,
        discountMinor: 5000,
        netLineTotalMinor: 95000,
        taxBasisPoints: 1800,
        cgstMinor: 8550,
        sgstMinor: 8550,
        igstMinor: 0,
        totalTaxMinor: 17100,
        lineGrandTotalMinor: 112100,
      },
    ],
    currency: 'INR',
    sellerState: 'DL',
    buyerState: 'DL',
    isInterState: false,
    subtotalMinor: 100000,
    totalDiscountMinor: 5000,
    taxableAmountMinor: 95000,
    cgstAmountMinor: 8550,
    sgstAmountMinor: 8550,
    igstAmountMinor: 0,
    totalTaxAmountMinor: 17100,
    grandTotalMinor: 112100,
    totalMrrMinor: 0,
    totalArrMinor: 0,
    portalTokenHash: 'hash',
    portalTokenExpiresAt: new Date(Date.now() + 86400000),
    portalTokenUsed: false,
    portalTokenRevoked: false,
    convertedToOrder: false,
    createdBy: actorId,
    updatedBy: actorId,
    version: 1,
    deletedAt: null,
    ...overrides,
  });

  let service: QuotationsService;
  let quotationRepository: jest.Mocked<QuotationRepository>;
  let discountApprovalRepository: { findById: jest.Mock };
  let authorizationService: { hasPermissions: jest.Mock };
  let activityLogRepository: { logActivity: jest.Mock };
  let roleRepository: { findActiveByIds: jest.Mock };

  const mockSession = {
    withTransaction: jest
      .fn()
      .mockImplementation(async (cb: (s: unknown) => Promise<unknown>) =>
        cb(mockSession),
      ),
    endSession: jest.fn(),
  };

  beforeEach(async () => {
    const scope: DataScope = {
      scopeLevel: 'TEAM',
      isOrganizationUnrestricted: false,
      ownerIds: [actorId, approverId],
      callerUserId: actorId,
      canViewFinancial: true,
      canAccessHRData: false,
    };

    discountApprovalRepository = {
      findById: jest.fn().mockResolvedValue(buildValidOverrideDoc()),
    };

    authorizationService = {
      hasPermissions: jest.fn().mockImplementation((_r, keys: string[]) => {
        if (keys.includes(PermissionKeys.PRODUCTS_PRICE_OVERRIDE)) {
          return Promise.resolve(true);
        }
        return Promise.resolve(true);
      }),
    };

    activityLogRepository = {
      logActivity: jest.fn().mockResolvedValue({}),
    };

    roleRepository = {
      findActiveByIds: jest
        .fn()
        .mockResolvedValue([{ _id: roleId, key: SystemRole.SALES_HEAD }]),
    };

    let latestStoredQuote: QuotationLean = buildQuoteLean();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QuotationsService,
        PriceCalculatorService,
        {
          provide: getConnectionToken(),
          useValue: { startSession: jest.fn().mockResolvedValue(mockSession) },
        },
        {
          provide: QuotationRepository,
          useValue: {
            create: jest
              .fn()
              .mockImplementation((doc: Partial<QuotationLean>) => {
                latestStoredQuote = { ...buildQuoteLean(), ...doc };
                return Promise.resolve(latestStoredQuote);
              }),
            findById: jest
              .fn()
              .mockImplementation(() => Promise.resolve(latestStoredQuote)),
            findByPortalTokenHash: jest
              .fn()
              .mockResolvedValue(
                buildQuoteLean({ status: QuotationStatus.SENT }),
              ),
            updatePortalByIdAndTokenHash: jest
              .fn()
              .mockImplementation(
                (_id: unknown, _h: unknown, update: Partial<QuotationLean>) =>
                  Promise.resolve({
                    ...buildQuoteLean({ status: QuotationStatus.SENT }),
                    ...update,
                  }),
              ),
            updateById: jest
              .fn()
              .mockImplementation(
                (_id: unknown, _s: unknown, update: Partial<QuotationLean>) => {
                  latestStoredQuote = { ...latestStoredQuote, ...update };
                  return Promise.resolve(latestStoredQuote);
                },
              ),
          },
        },
        {
          provide: QuotationSequenceRepository,
          useValue: {
            getNextSequence: jest.fn().mockResolvedValue('QT-ORG-2026-0099'),
          },
        },
        { provide: SalesOrderRepository, useValue: {} },
        {
          provide: SalesOrderSequenceRepository,
          useValue: { getNextSequence: jest.fn().mockResolvedValue('SO-1') },
        },
        {
          provide: EmailOutboxRepository,
          useValue: {
            createOutboxRecord: jest
              .fn()
              .mockResolvedValue({ _id: new Types.ObjectId() }),
          },
        },
        {
          provide: QuotationActivityLogRepository,
          useValue: activityLogRepository,
        },
        {
          provide: ProductRepository,
          useValue: { findById: jest.fn().mockResolvedValue(mockProduct) },
        },
        { provide: DealsService, useValue: {} },
        {
          provide: DealRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue({
              _id: dealId,
              ownerId: actorId,
              companyId,
              title: 'Enterprise Deal',
            }),
            closeDeal: jest.fn(),
          },
        },
        { provide: RoleRepository, useValue: roleRepository },
        {
          provide: AuditLogsService,
          useValue: { createAuditLog: jest.fn().mockResolvedValue({}) },
        },
        {
          provide: RedisService,
          useValue: {
            del: jest.fn().mockResolvedValue(1),
            getClient: jest.fn().mockReturnValue({
              set: jest.fn().mockResolvedValue('OK'),
              eval: jest.fn().mockResolvedValue(1),
            }),
          },
        },
        { provide: StorageService, useValue: {} },
        { provide: PdfGeneratorService, useValue: {} },
        { provide: EmailOutboxProcessorService, useValue: {} },
        {
          provide: DataScopeService,
          useValue: {
            resolveCallerDataScope: jest.fn().mockResolvedValue(scope),
          },
        },
        { provide: AuthorizationService, useValue: authorizationService },
        {
          provide: ContactRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue({
              _id: contactId,
              ownerId: actorId,
              companyId,
              firstName: 'A',
              lastName: 'Client',
              email: 'client@example.com',
            }),
          },
        },
        {
          provide: CompanyRepository,
          useValue: {
            findById: jest
              .fn()
              .mockResolvedValue({ _id: companyId, ownerId: actorId }),
          },
        },
        { provide: LeadRepository, useValue: { findById: jest.fn() } },
        {
          provide: UserRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue({
              _id: actorId,
              status: UserStatus.ACTIVE,
              deletedAt: null,
            }),
          },
        },
        {
          provide: DashboardCacheService,
          useValue: { bumpDealsEpoch: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: DiscountApprovalRepository,
          useValue: discountApprovalRepository,
        },
      ],
    }).compile();

    service = module.get(QuotationsService);
    quotationRepository = module.get(QuotationRepository);
  });

  describe('Scenarios 3 & 4: Quotation PRICE_OVERRIDE Enforcement Across Create, Update, Duplicate & Revise', () => {
    it('Scenario 3: accepts a valid approved PRICE_OVERRIDE request across create, update, duplicate and spawnRevision and persists discountApprovalId', async () => {
      discountApprovalRepository.findById.mockResolvedValue(
        buildValidOverrideDoc({ quotationId: null }),
      );

      const created = await service.create(
        {
          contactId: contactId.toString(),
          dealId: dealId.toString(),
          companyId: companyId.toString(),
          expiryDate: new Date(Date.now() + 30 * 86400000).toISOString(),
          sellerState: 'DL',
          buyerState: 'DL',
          items: [
            {
              productId: productId.toString(),
              quantity: 1,
              discountPercent: 30,
              discountApprovalId: approvalReqId.toString(),
            },
          ],
        },
        caller,
      );

      expect(created.items[0]?.discountApprovalId).toBe(
        approvalReqId.toString(),
      );
      expect(created.grandTotal).toBe(826); // 700 + 18% GST

      // Update with valid scoped override matching newly created quotation
      const createdId = new Types.ObjectId(created.id);
      discountApprovalRepository.findById.mockResolvedValue(
        buildValidOverrideDoc({ quotationId: createdId }),
      );
      const updated = await service.update(
        createdId,
        {
          items: [
            {
              productId: productId.toString(),
              quantity: 1,
              discountPercent: 30,
              discountApprovalId: approvalReqId.toString(),
            },
          ],
        },
        caller,
      );
      expect(updated.items[0]?.discountApprovalId).toBe(
        approvalReqId.toString(),
      );

      // Duplicate reuses approved override in matching deal/company scope
      quotationRepository.findById.mockResolvedValueOnce(
        buildQuoteLean({
          items: [
            {
              _id: new Types.ObjectId(),
              productId,
              name: mockProduct.name,
              sku: mockProduct.sku,
              hsnSacCode: '998314',
              type: ProductType.PRODUCT,
              quantityScaled: 1000,
              unitPriceMinor: 100000,
              discountBasisPoints: 3000,
              discountMinor: 30000,
              netLineTotalMinor: 70000,
              taxBasisPoints: 1800,
              cgstMinor: 6300,
              sgstMinor: 6300,
              igstMinor: 0,
              totalTaxMinor: 12600,
              lineGrandTotalMinor: 82600,
              discountApprovalId: approvalReqId,
            },
          ],
        }),
      );
      discountApprovalRepository.findById.mockResolvedValueOnce(
        buildValidOverrideDoc({ quotationId: null }),
      );
      const dup = await service.duplicate(quoteId, caller);
      expect(dup.items[0]?.discountApprovalId).toBe(approvalReqId.toString());

      // Revision reuses approved override
      quotationRepository.findById.mockResolvedValueOnce(
        buildQuoteLean({ status: QuotationStatus.SENT }),
      );
      discountApprovalRepository.findById.mockResolvedValueOnce(
        buildValidOverrideDoc({ quotationId: quoteId }),
      );
      const rev = await service.spawnRevision(
        quoteId,
        {
          items: [
            {
              productId: productId.toString(),
              quantity: 1,
              discountPercent: 30,
              discountApprovalId: approvalReqId.toString(),
            },
          ],
        },
        caller,
      );
      expect(rev.items[0]?.discountApprovalId).toBe(approvalReqId.toString());
    });

    it('Scenario 4: rejects floor violation when caller merely holds products.price.override without a valid approved override', async () => {
      await expect(
        service.create(
          {
            contactId: contactId.toString(),
            expiryDate: new Date(Date.now() + 30 * 86400000).toISOString(),
            sellerState: 'DL',
            buyerState: 'DL',
            items: [
              {
                productId: productId.toString(),
                quantity: 1,
                discountPercent: 30,
              },
            ],
          },
          caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
    });

    it('Scenario 4: rejects unapproved, expired, cancelled, self-approved, wrong-product, wrong-currency, wrong-requester, and wrong-quotation-scope overrides', async () => {
      const invalidCases: Array<Partial<DiscountApprovalLean>> = [
        { status: DiscountApprovalRequestStatus.PENDING },
        { status: DiscountApprovalRequestStatus.CANCELLED },
        { status: DiscountApprovalRequestStatus.EXPIRED },
        { expiresAt: new Date(Date.now() - 60000) },
        { requiredTier: DiscountApprovalTier.SALES_MANAGER },
        { productId: otherProductId },
        { currency: 'USD' },
        { reviewedBy: actorId }, // Self-approved override
        { requestedBy: approverId, ownerId: approverId }, // Requested by someone else
        { quotationId: otherQuoteId }, // Scoped to a different quotation
      ];

      for (const badDoc of invalidCases) {
        discountApprovalRepository.findById.mockResolvedValueOnce(
          buildValidOverrideDoc(badDoc),
        );
        let capturedErr: unknown;
        try {
          await service.update(
            quoteId,
            {
              items: [
                {
                  productId: productId.toString(),
                  quantity: 1,
                  discountPercent: 30,
                  discountApprovalId: approvalReqId.toString(),
                },
              ],
            },
            caller,
          );
        } catch (err) {
          capturedErr = err;
        }
        expect(capturedErr).toBeInstanceOf(AppError);
        expect([HttpStatus.BAD_REQUEST, HttpStatus.FORBIDDEN]).toContain(
          (capturedErr as AppError).statusCode,
        );
      }
    });
  });

  describe('Scenario 5: Quotation Approval & Send Workflow Blocking', () => {
    it('blocks sendEmail and updateStatus(SENT) while PENDING_APPROVAL, NOT_SUBMITTED, or REJECTED, and prevents tier-skip or post-order cancellation', async () => {
      for (const blockedState of [
        {
          status: QuotationStatus.PENDING_APPROVAL,
          approvalStatus: QuotationApprovalStatus.PENDING_APPROVAL,
          requiredApprovalTiers: [1, 2],
        },
        {
          status: QuotationStatus.DRAFT,
          approvalStatus: QuotationApprovalStatus.NOT_SUBMITTED,
          requiredApprovalTiers: [1],
        },
        {
          status: QuotationStatus.DRAFT,
          approvalStatus: QuotationApprovalStatus.REJECTED,
          requiredApprovalTiers: [1],
        },
      ]) {
        quotationRepository.findById.mockResolvedValueOnce(
          buildQuoteLean(blockedState),
        );
        await expect(
          service.sendEmail(quoteId, {}, caller),
        ).rejects.toMatchObject({
          statusCode: HttpStatus.BAD_REQUEST,
        });

        quotationRepository.findById.mockResolvedValueOnce(
          buildQuoteLean(blockedState),
        );
        await expect(
          service.updateStatus(
            quoteId,
            { status: QuotationStatus.SENT },
            caller,
          ),
        ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
      }

      // Sequential T1->T3 tier skip blocked for Sales Manager (T1 only) even via status update
      roleRepository.findActiveByIds.mockResolvedValueOnce([
        { _id: roleId, key: SystemRole.SALES_MANAGER },
      ]);
      quotationRepository.findById.mockResolvedValueOnce(
        buildQuoteLean({
          ownerId: approverId,
          status: QuotationStatus.PENDING_APPROVAL,
          approvalStatus: QuotationApprovalStatus.PENDING_APPROVAL,
          requiredApprovalTiers: [1, 2, 3],
          currentApprovalTier: 1,
        }),
      );
      await expect(
        service.reviewApproval(
          quoteId,
          { action: ApprovalReviewAction.APPROVE },
          caller,
        ),
      ).resolves.toBeDefined();

      // Skipping pending T2/T3 directly via updateStatus(APPROVED) is blocked
      quotationRepository.findById.mockResolvedValueOnce(
        buildQuoteLean({
          ownerId: approverId,
          status: QuotationStatus.PENDING_APPROVAL,
          approvalStatus: QuotationApprovalStatus.PENDING_APPROVAL,
          requiredApprovalTiers: [1, 2, 3],
          currentApprovalTier: 2,
        }),
      );
      await expect(
        service.updateStatus(
          quoteId,
          { status: QuotationStatus.APPROVED },
          caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      // Cancel blocked after order conversion
      quotationRepository.findById.mockResolvedValueOnce(
        buildQuoteLean({
          status: QuotationStatus.ACCEPTED,
          convertedToOrder: true,
        }),
      );
      await expect(
        service.updateStatus(
          quoteId,
          { status: QuotationStatus.CANCELLED },
          caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
    });
  });

  describe('Scenario 12: Portal Mapper, Customer Info Persistence, Fractional Qty & SalesOrder Soft-Delete', () => {
    it('returns title, line discount & GST split in toPortalResponse and persists customerName/customerEmail in respondPortal', async () => {
      const portalRes = await service.respondPortal(
        'valid-raw-token',
        {
          action: CustomerResponseAction.ACCEPT,
          customerName: 'Neha Verma',
          customerEmail: 'neha@enterprise.in',
          digitalSignatureName: 'Neha Verma',
        },
        '127.0.0.1',
      );
      expect(portalRes.status).toBe(QuotationStatus.ACCEPTED);
      expect(
        quotationRepository.updatePortalByIdAndTokenHash,
      ).toHaveBeenCalledWith(
        quoteId,
        expect.any(String),
        expect.objectContaining({
          customerName: 'Neha Verma',
          customerEmail: 'neha@enterprise.in',
          digitalSignatureName: 'Neha Verma',
        }),
        expect.anything(),
        expect.anything(),
      );

      const publicView = QuotationMapper.toPortalResponse(
        buildQuoteLean({
          title: 'Q4 Strategic Proposal',
          customerName: 'Neha Verma',
          customerEmail: 'neha@enterprise.in',
        }),
      );
      expect(publicView.title).toBe('Q4 Strategic Proposal');
      expect(publicView.customerName).toBe('Neha Verma');
      expect(publicView.customerEmail).toBe('neha@enterprise.in');
      expect(publicView.items[0]?.discountAmount).toBe(50);
      expect(publicView.items[0]?.cgstAmount).toBe(85.5);
      expect(publicView.items[0]?.sgstAmount).toBe(85.5);
      expect(publicView.items[0]?.igstAmount).toBe(0);
    });

    it('validates fractional quantity 0.001 on CalculateQuotePriceDto and rejects 0', () => {
      const okDto = plainToInstance(CalculateQuotePriceDto, {
        lineItems: [{ productId: productId.toString(), quantity: 0.001 }],
        sellerState: 'DL',
        buyerState: 'DL',
      });
      expect(validateSync(okDto)).toHaveLength(0);

      const badDto = plainToInstance(CalculateQuotePriceDto, {
        lineItems: [{ productId: productId.toString(), quantity: 0 }],
        sellerState: 'DL',
        buyerState: 'DL',
      });
      expect(validateSync(badDto).length).toBeGreaterThan(0);
    });

    it('enforces deletedAt: null in SalesOrderRepository findScopedById, findByQuotationId, findList, and updateStatus', async () => {
      const chain = {
        populate: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      const oneChain = {
        populate: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(null),
      };
      const capturedFindQueries: Array<{
        $and?: Array<Record<string, unknown>>;
      }> = [];
      const orderModel = {
        findOne: jest.fn(() => oneChain),
        find: jest.fn((query: { $and?: Array<Record<string, unknown>> }) => {
          capturedFindQueries.push(query);
          return chain;
        }),
        countDocuments: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
        findOneAndUpdate: jest.fn(() => oneChain),
      } as unknown as Model<SalesOrderDocument>;

      const repo = new SalesOrderRepository(orderModel);
      const scope: DataScope = {
        scopeLevel: 'ORGANIZATION',
        isOrganizationUnrestricted: true,
        ownerIds: [],
        callerUserId: actorId,
        canViewFinancial: true,
      };
      const orderId = new Types.ObjectId();

      await repo.findScopedById(orderId, scope);
      expect(orderModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ _id: orderId, deletedAt: null }),
      );

      await repo.findByQuotationId(quoteId, scope);
      expect(orderModel.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ quotationId: quoteId, deletedAt: null }),
      );

      await repo.findList(scope, { page: 1, limit: 10 });
      expect(capturedFindQueries[0]?.$and).toContainEqual({ deletedAt: null });

      await repo.updateStatus(orderId, scope, {
        status: SalesOrderStatus.PENDING_FULFILLMENT,
        updatedBy: actorId,
      });
      expect(orderModel.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ _id: orderId, deletedAt: null }),
        expect.anything(),
        expect.anything(),
      );
    });
  });
});
