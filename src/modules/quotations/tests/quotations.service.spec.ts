/* eslint-disable @typescript-eslint/unbound-method */
import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { createHmac } from 'crypto';
import { QuotationsService } from '../services/quotations.service';
import {
  QuotationRepository,
  QuotationLean,
} from '../repositories/quotation.repository';
import { QuotationSequenceRepository } from '../repositories/quotation-sequence.repository';
import { SalesOrderRepository } from '../repositories/sales-order.repository';
import { SalesOrderSequenceRepository } from '../repositories/sales-order-sequence.repository';
import { EmailOutboxRepository } from '../repositories/email-outbox.repository';
import { QuotationActivityLogRepository } from '../repositories/quotation-activity-log.repository';
import { ProductRepository } from '../../products/repositories/product.repository';
import type { ProductLean } from '../../products/schemas/product.schema';
import { PriceCalculatorService } from '../../products/services/price-calculator.service';
import { DealsService } from '../../deals/deals.service';
import { DealRepository } from '../../deals/repositories/deal.repository';
import { RoleRepository } from '../../roles/repositories/role.repository';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { RedisService } from '../../../common/redis/redis.service';
import { StorageService } from '../../storage/storage.service';
import { PdfGeneratorService } from '../services/pdf-generator.service';
import { EmailOutboxProcessorService } from '../services/email-outbox-processor.service';
import { DataScopeService } from '../../dashboard/services/data-scope.service';
import { AuthorizationService } from '../../authorization/authorization.service';
import { ContactRepository } from '../../contacts/repositories/contact.repository';
import { CompanyRepository } from '../../companies/repositories/company.repository';
import { LeadRepository } from '../../leads/repositories/lead.repository';
import { UserRepository } from '../../users/repositories/user.repository';
import { UserStatus } from '../../users/constants/user-status.constant';
import { SystemRole } from '../../roles/constants/role.constant';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import type { DataScope } from '../../dashboard/types/data-scope.types';
import type { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { AppError } from '../../../common/errors/app-error';
import type { CreateQuotationDto } from '../dto/create-quotation.dto';
import type { UpdateQuotationStatusDto } from '../dto/update-quotation-status.dto';
import {
  ApprovalReviewAction,
  ReviewApprovalDto,
} from '../dto/review-approval.dto';
import {
  ApprovalTierLevel,
  CustomerResponseAction,
  QuotationApprovalStatus,
  QuotationStatus,
} from '../constants/quotation-status.constant';

describe('QuotationsService (P0 Security & Core Lifecycle)', () => {
  let service: QuotationsService;
  let quotationRepository: jest.Mocked<QuotationRepository>;
  let quotationSequenceRepository: jest.Mocked<QuotationSequenceRepository>;
  let salesOrderRepository: jest.Mocked<SalesOrderRepository>;
  let salesOrderSequenceRepository: jest.Mocked<SalesOrderSequenceRepository>;
  let emailOutboxRepository: jest.Mocked<EmailOutboxRepository>;
  let activityLogRepository: jest.Mocked<QuotationActivityLogRepository>;
  let productRepository: jest.Mocked<ProductRepository>;
  let dealRepository: jest.Mocked<DealRepository>;
  let contactRepository: jest.Mocked<ContactRepository>;
  let companyRepository: jest.Mocked<CompanyRepository>;
  let authorizationService: jest.Mocked<AuthorizationService>;
  let dataScopeService: jest.Mocked<DataScopeService>;
  let roleRepository: jest.Mocked<RoleRepository>;
  let auditLogsService: jest.Mocked<AuditLogsService>;
  let pdfGeneratorService: jest.Mocked<PdfGeneratorService>;

  const companyId = new Types.ObjectId();
  const otherCompanyId = new Types.ObjectId();
  const actorId = new Types.ObjectId();
  const ownerId = new Types.ObjectId();
  const outsiderId = new Types.ObjectId();
  const quoteId = new Types.ObjectId();
  const productId = new Types.ObjectId();
  const contactId = new Types.ObjectId();
  const dealId = new Types.ObjectId();
  const managerRoleId = new Types.ObjectId();

  const caller: AuthenticatedUser = {
    userId: actorId,
    roleIds: [managerRoleId],
    sessionId: new Types.ObjectId(),
  };

  const selfScope = (uid: Types.ObjectId): DataScope => ({
    scopeLevel: 'SELF',
    isOrganizationUnrestricted: false,
    ownerIds: [uid],
    callerUserId: uid,
    canViewFinancial: false,
  });

  const mockProduct = {
    _id: productId,
    name: 'Enterprise Cloud License',
    sku: 'SKU-CLOUD-01',
    unitPrice: 1000,
    costPrice: 500,
    taxRate: 18,
    type: 'PRODUCT',
    isActive: true,
  } as unknown as ProductLean;

  const mockQuoteLean = {
    _id: quoteId,
    quoteNumber: 'QT-ORG-2026-0001',
    title: 'Enterprise Proposal',
    rootQuoteId: quoteId,
    parentQuoteId: null,
    revisionNumber: 1,
    isLatestRevision: true,
    companyId,
    contactId,
    ownerId,
    dealId,
    status: QuotationStatus.DRAFT,
    approvalStatus: QuotationApprovalStatus.NOT_REQUIRED,
    requiredApprovalTiers: [],
    currentApprovalTier: 1,
    quoteDate: new Date(),
    expiryDate: new Date(Date.now() + 86400000 * 30),
    items: [
      {
        _id: new Types.ObjectId(),
        productId,
        name: 'Enterprise Cloud License',
        sku: 'SKU-CLOUD-01',
        type: 'PRODUCT',
        quantityScaled: 2000,
        unitPriceMinor: 100000,
        costPriceMinor: 50000,
        discountBasisPoints: 1000,
        discountMinor: 20000,
        netLineTotalMinor: 180000,
        taxBasisPoints: 1800,
        cgstMinor: 16200,
        sgstMinor: 16200,
        igstMinor: 0,
        totalTaxMinor: 32400,
        lineGrandTotalMinor: 212400,
      },
    ],
    subtotalMinor: 200000,
    totalDiscountMinor: 20000,
    taxableAmountMinor: 180000,
    cgstAmountMinor: 16200,
    sgstAmountMinor: 16200,
    igstAmountMinor: 0,
    totalTaxAmountMinor: 32400,
    grandTotalMinor: 212400,
    currency: 'INR',
    sellerState: 'DL',
    buyerState: 'DL',
    isInterState: false,
    convertedToOrder: false,
    portalTokenHash: 'mock-hash-12345',
    portalTokenExpiresAt: new Date(Date.now() + 86400000 * 30),
    portalTokenUsed: false,
    portalTokenRevoked: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as unknown as QuotationLean;

  const mockSession = {
    startTransaction: jest.fn(),
    commitTransaction: jest.fn(),
    abortTransaction: jest.fn(),
    endSession: jest.fn(),
    withTransaction: jest
      .fn()
      .mockImplementation(
        (cb: (session: typeof mockSession) => Promise<unknown>) =>
          cb(mockSession),
      ),
  };

  const mockConnection = {
    startSession: jest.fn().mockResolvedValue(mockSession),
  };

  beforeEach(async () => {
    process.env.EMAIL_WEBHOOK_SECRET = 'test-webhook-secret-key-min-32-chars';

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QuotationsService,
        { provide: getConnectionToken(), useValue: mockConnection },
        {
          provide: QuotationRepository,
          useValue: {
            create: jest.fn().mockResolvedValue(mockQuoteLean),
            findById: jest.fn().mockResolvedValue(mockQuoteLean),
            findByPortalTokenHash: jest.fn().mockResolvedValue(mockQuoteLean),
            updatePortalByIdAndTokenHash: jest
              .fn()
              .mockResolvedValue(mockQuoteLean),
            findAllWithPagination: jest.fn().mockResolvedValue({
              data: [mockQuoteLean],
              meta: {
                page: 1,
                limit: 20,
                totalItems: 1,
                totalPages: 1,
                hasNextPage: false,
                hasPreviousPage: false,
              },
            }),
            findExpired: jest.fn().mockResolvedValue({
              data: [],
              meta: {
                page: 1,
                limit: 20,
                totalItems: 0,
                totalPages: 0,
                hasNextPage: false,
                hasPreviousPage: false,
              },
            }),
            findSummary: jest.fn().mockResolvedValue({
              byStatus: [],
              byApprovalStatus: [],
              pipelineMetrics: [],
            }),
            getSummary: jest.fn().mockResolvedValue({
              byStatus: [],
              byApprovalStatus: [],
              pipelineMetrics: [],
            }),
            findRevisionsByRootId: jest.fn().mockResolvedValue([mockQuoteLean]),
            updateById: jest.fn().mockResolvedValue(mockQuoteLean),
            markConvertedToOrder: jest
              .fn()
              .mockResolvedValue({ ...mockQuoteLean, convertedToOrder: true }),
            softDelete: jest.fn().mockResolvedValue(mockQuoteLean),
          },
        },
        {
          provide: QuotationSequenceRepository,
          useValue: {
            getNextSequence: jest.fn().mockResolvedValue('QT-ORG-2026-0001'),
          },
        },
        {
          provide: SalesOrderRepository,
          useValue: {
            createSalesOrder: jest
              .fn()
              .mockImplementation((data) => Promise.resolve(data)),
          },
        },
        {
          provide: SalesOrderSequenceRepository,
          useValue: {
            getNextSequence: jest.fn().mockResolvedValue('SO-ORG-2026-0001'),
          },
        },
        {
          provide: EmailOutboxRepository,
          useValue: {
            createOutboxRecord: jest
              .fn()
              .mockResolvedValue({ _id: new Types.ObjectId() }),
            findByQuotationId: jest.fn().mockResolvedValue([]),
            updateDeliveryStatusByMessageId: jest.fn().mockResolvedValue({}),
          },
        },
        {
          provide: QuotationActivityLogRepository,
          useValue: {
            logActivity: jest.fn().mockResolvedValue({}),
            findByQuotationId: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: ProductRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue(mockProduct),
          },
        },
        PriceCalculatorService,
        { provide: DealsService, useValue: {} },
        {
          provide: DealRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue({
              _id: dealId,
              title: 'Big Deal',
              ownerId,
              companyId,
              approvalStatus: 'NOT_REQUIRED',
              status: 'OPEN',
              stage: 'NEGOTIATION',
            }),
            closeDeal: jest.fn().mockResolvedValue({ _id: dealId }),
            updateStage: jest.fn().mockResolvedValue({}),
          },
        },
        {
          provide: RoleRepository,
          useValue: {
            findActiveByIds: jest
              .fn()
              .mockResolvedValue([
                { _id: managerRoleId, key: SystemRole.SALES_MANAGER },
              ]),
          },
        },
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
        {
          provide: StorageService,
          useValue: {
            uploadFile: jest
              .fn()
              .mockResolvedValue({ key: 'quotations/test.pdf' }),
            getSignedDownloadUrl: jest
              .fn()
              .mockResolvedValue('https://s3.local/test.pdf'),
          },
        },
        {
          provide: PdfGeneratorService,
          useValue: {
            generatePdfBuffer: jest
              .fn()
              .mockResolvedValue(Buffer.from('PDF_CONTENT')),
          },
        },
        {
          provide: EmailOutboxProcessorService,
          useValue: { processPendingOutbox: jest.fn().mockResolvedValue(1) },
        },
        {
          provide: DataScopeService,
          useValue: {
            resolveCallerDataScope: jest.fn().mockResolvedValue({
              scopeLevel: 'TEAM',
              ownerIds: [actorId, ownerId],
              callerUserId: actorId,
              canViewFinancial: true,
              canAccessHRData: false,
            }),
          },
        },
        {
          provide: AuthorizationService,
          useValue: {
            hasPermissions: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: ContactRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue({
              _id: contactId,
              ownerId,
              companyId,
            }),
          },
        },
        {
          provide: CompanyRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue({
              _id: companyId,
              ownerId,
            }),
          },
        },
        {
          provide: LeadRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue(null),
          },
        },
        {
          provide: UserRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue({
              _id: ownerId,
              status: UserStatus.ACTIVE,
              deletedAt: null,
            }),
          },
        },
        {
          provide: DataScopeService,
          useValue: {
            resolveCallerDataScope: jest.fn().mockResolvedValue({
              scopeLevel: 'TEAM',
              isOrganizationUnrestricted: false,
              ownerIds: [actorId, ownerId],
              callerUserId: actorId,
              canViewFinancial: true,
              canAccessHRData: false,
            }),
          },
        },
      ],
    }).compile();

    service = module.get<QuotationsService>(QuotationsService);
    quotationRepository = module.get(QuotationRepository);
    quotationSequenceRepository = module.get(QuotationSequenceRepository);
    salesOrderRepository = module.get(SalesOrderRepository);
    salesOrderSequenceRepository = module.get(SalesOrderSequenceRepository);
    emailOutboxRepository = module.get(EmailOutboxRepository);
    activityLogRepository = module.get(QuotationActivityLogRepository);
    productRepository = module.get(ProductRepository);
    dealRepository = module.get(DealRepository);
    contactRepository = module.get(ContactRepository);
    companyRepository = module.get(CompanyRepository);
    authorizationService = module.get(AuthorizationService);
    dataScopeService = module.get(DataScopeService);
    roleRepository = module.get(RoleRepository);
    auditLogsService = module.get(AuditLogsService);
    pdfGeneratorService = module.get(PdfGeneratorService);
  });

  describe('create', () => {
    it('creates a quotation draft with global sequence and derived companyId', async () => {
      const dto: CreateQuotationDto = {
        title: 'Enterprise Proposal',
        companyId: companyId.toString(),
        contactId: contactId.toString(),
        dealId: dealId.toString(),
        expiryDate: new Date(Date.now() + 86400000 * 30).toISOString(),
        buyerState: 'DL',
        sellerState: 'DL',
        currency: 'INR',
        items: [
          { productId: productId.toString(), quantity: 2, discountPercent: 10 },
        ],
      };

      const result = await service.create(dto, caller);

      expect(result.quoteNumber).toBe('QT-ORG-2026-0001');
      expect(quotationSequenceRepository.getNextSequence).toHaveBeenCalled();
      expect(quotationRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({ companyId }),
      );
      expect(activityLogRepository.logActivity).toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('rejects linking a contact outside caller DataScope', async () => {
      const outsiderId = new Types.ObjectId();
      contactRepository.findById.mockResolvedValueOnce({
        _id: contactId,
        ownerId: outsiderId,
        companyId,
      } as never);

      await expect(
        service.create(
          {
            contactId: contactId.toString(),
            expiryDate: new Date(Date.now() + 86400000).toISOString(),
            buyerState: 'DL',
            items: [{ productId: productId.toString(), quantity: 1 }],
          },
          caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('rejects linking an out-of-scope companyId even if caller sends valid contact', async () => {
      companyRepository.findById.mockResolvedValueOnce({
        _id: companyId,
        ownerId: new Types.ObjectId(),
      } as never);

      await expect(
        service.create(
          {
            contactId: contactId.toString(),
            companyId: companyId.toString(),
            expiryDate: new Date(Date.now() + 86400000).toISOString(),
            buyerState: 'DL',
            items: [{ productId: productId.toString(), quantity: 1 }],
          },
          caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('throws BAD_REQUEST if expiryDate is in the past', async () => {
      await expect(
        service.create(
          {
            contactId: contactId.toString(),
            expiryDate: new Date(Date.now() - 86400000).toISOString(),
            buyerState: 'DL',
            items: [{ productId: productId.toString(), quantity: 1 }],
          },
          caller,
        ),
      ).rejects.toThrow(AppError);
    });

    it('throws NOT_FOUND if product does not exist', async () => {
      productRepository.findById.mockResolvedValueOnce(null);

      await expect(
        service.create(
          {
            contactId: contactId.toString(),
            expiryDate: new Date(Date.now() + 86400000).toISOString(),
            buyerState: 'DL',
            items: [{ productId: productId.toString(), quantity: 1 }],
          },
          caller,
        ),
      ).rejects.toThrow(AppError);
    });

    it('P0.1: applies volume pricingTiers, isTaxInclusive, currency precision (JPY/KWD), and floorPrice guardrails', async () => {
      // 1. Volume pricingTier + isTaxInclusive + INR
      productRepository.findById.mockResolvedValueOnce({
        ...mockProduct,
        unitPrice: 1180,
        floorPrice: 500,
        isTaxInclusive: true,
        taxRate: 18,
        pricingTiers: [{ minQuantity: 5, maxQuantity: null, unitPrice: 1180 }],
      });

      await service.create(
        {
          contactId: contactId.toString(),
          expiryDate: new Date(Date.now() + 86400000).toISOString(),
          sellerState: 'DL',
          buyerState: 'DL',
          currency: 'INR',
          items: [
            {
              productId: productId.toString(),
              quantity: 5,
              discountPercent: 0,
            },
          ],
        },
        caller,
      );

      const inclusiveDoc = quotationRepository.create.mock.calls.at(-1)?.[0];
      expect(inclusiveDoc).toBeDefined();
      expect(inclusiveDoc?.grandTotalMinor).toBe(590000);
      expect(inclusiveDoc?.taxableAmountMinor).toBe(500000);
      expect(inclusiveDoc?.totalTaxAmountMinor).toBe(90000);

      // 2. JPY zero-decimal minor units (no * 100 drift)
      productRepository.findById.mockResolvedValueOnce({
        ...mockProduct,
        unitPrice: 1000,
        costPrice: 400,
        taxRate: 10,
        isTaxInclusive: false,
      });
      await service.create(
        {
          contactId: contactId.toString(),
          expiryDate: new Date(Date.now() + 86400000).toISOString(),
          sellerState: 'DL',
          buyerState: 'DL',
          currency: 'JPY',
          items: [
            {
              productId: productId.toString(),
              quantity: 2,
              discountPercent: 0,
            },
          ],
        },
        caller,
      );
      const jpyDoc = quotationRepository.create.mock.calls.at(-1)?.[0];
      expect(jpyDoc?.subtotalMinor).toBe(2000);
      expect(jpyDoc?.totalTaxAmountMinor).toBe(200);
      expect(jpyDoc?.grandTotalMinor).toBe(2200);

      // 3. Floor price breach rejected with 400 VALIDATION_ERROR
      productRepository.findById.mockResolvedValueOnce({
        ...mockProduct,
        unitPrice: 1000,
        floorPrice: 950,
        repMaxDiscountPercent: 10,
        managerMaxDiscountPercent: 25,
      });
      await expect(
        service.create(
          {
            contactId: contactId.toString(),
            expiryDate: new Date(Date.now() + 86400000).toISOString(),
            sellerState: 'DL',
            buyerState: 'DL',
            currency: 'INR',
            items: [
              {
                productId: productId.toString(),
                quantity: 1,
                discountPercent: 10,
              },
            ],
          },
          caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
    });

    it('P0.1: recalculates CPQ totals via PriceCalculatorService on update and spawnRevision', async () => {
      productRepository.findById.mockResolvedValueOnce({
        ...mockProduct,
        unitPrice: 2000,
        pricingTiers: [{ minQuantity: 10, maxQuantity: null, unitPrice: 1500 }],
        isTaxInclusive: false,
        taxRate: 18,
      });
      quotationRepository.findById.mockResolvedValueOnce({
        ...mockQuoteLean,
        status: QuotationStatus.DRAFT,
      });
      quotationRepository.updateById.mockResolvedValueOnce({
        ...mockQuoteLean,
        grandTotalMinor: 1770000,
      });

      await service.update(
        quoteId,
        {
          items: [
            {
              productId: productId.toString(),
              quantity: 10,
              discountPercent: 0,
            },
          ],
        },
        caller,
      );

      const updatePayload =
        quotationRepository.updateById.mock.calls.at(-1)?.[2];
      expect(updatePayload?.subtotalMinor).toBe(1500000);
      expect(updatePayload?.totalTaxAmountMinor).toBe(270000);
      expect(updatePayload?.grandTotalMinor).toBe(1770000);

      // spawnRevision with tiered KWD product (3 decimal precision)
      quotationRepository.findById.mockResolvedValueOnce({
        ...mockQuoteLean,
        status: QuotationStatus.SENT,
        currency: 'KWD',
        sellerState: 'DL',
        buyerState: 'DL',
        isInterState: false,
      });
      productRepository.findById.mockResolvedValueOnce({
        ...mockProduct,
        unitPrice: 10.5,
        taxRate: 10,
        isTaxInclusive: false,
      });
      quotationRepository.create.mockResolvedValueOnce({
        ...mockQuoteLean,
        revisionNumber: 2,
      });

      await service.spawnRevision(
        quoteId,
        {
          items: [
            {
              productId: productId.toString(),
              quantity: 1,
              discountPercent: 0,
            },
          ],
        },
        caller,
      );

      const revDoc = quotationRepository.create.mock.calls.at(-1)?.[0];
      expect(revDoc?.subtotalMinor).toBe(10500);
      expect(revDoc?.totalTaxAmountMinor).toBe(1050);
      expect(revDoc?.grandTotalMinor).toBe(11550);
    });
  });

  describe('findById & Cost/Financial Masking', () => {
    it('strips costPrice when caller lacks PRODUCTS_COST_VIEW permission', async () => {
      authorizationService.hasPermissions.mockImplementation((_roleIds, keys) =>
        Promise.resolve(!keys.includes(PermissionKeys.PRODUCTS_COST_VIEW)),
      );

      const result = await service.findById(quoteId, caller);
      expect(result.items[0].costPrice).toBeUndefined();
    });

    it('includes costPrice when caller holds PRODUCTS_COST_VIEW and canViewFinancial', async () => {
      const result = await service.findById(quoteId, caller);
      expect(result.items[0].costPrice).toBeDefined();
    });

    it('redacts financial totals and cost when DataScope has canViewFinancial=false', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValueOnce({
        scopeLevel: 'ORGANIZATION',
        ownerIds: [actorId, ownerId],
        callerUserId: actorId,
        canViewFinancial: false,
        canAccessHRData: true,
      });

      const result = await service.findById(quoteId, caller);
      expect(result.grandTotal).toBeUndefined();
      expect(result.items[0].unitPrice).toBeUndefined();
      expect(result.items[0].costPrice).toBeUndefined();
    });
  });

  describe('updateStatus & Approval/Deal Gates', () => {
    it('allows valid transition from DRAFT to SENT when approval not required', async () => {
      quotationRepository.updateById.mockResolvedValueOnce({
        ...mockQuoteLean,
        status: QuotationStatus.SENT,
      });

      const result = await service.updateStatus(
        quoteId,
        { status: QuotationStatus.SENT },
        caller,
      );

      expect(result.status).toBe(QuotationStatus.SENT);
      expect(activityLogRepository.logActivity).toHaveBeenCalled();
    });

    it('blocks dispatching to SENT if approval tier is required and unapproved', async () => {
      quotationRepository.findById.mockResolvedValueOnce({
        ...mockQuoteLean,
        status: QuotationStatus.DRAFT,
        requiredApprovalTiers: [ApprovalTierLevel.TIER_1_MANAGER],
        approvalStatus: QuotationApprovalStatus.NOT_SUBMITTED,
      });

      await expect(
        service.updateStatus(quoteId, { status: QuotationStatus.SENT }, caller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
    });

    it('requires DEALS_EDIT when accepting a deal-linked quotation', async () => {
      quotationRepository.findById.mockResolvedValueOnce({
        ...mockQuoteLean,
        status: QuotationStatus.VIEWED,
      });
      authorizationService.hasPermissions.mockImplementation((_roleIds, keys) =>
        Promise.resolve(!keys.includes(PermissionKeys.DEALS_EDIT)),
      );

      await expect(
        service.updateStatus(
          quoteId,
          { status: QuotationStatus.ACCEPTED },
          caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('rejects invalid transition from DRAFT directly to EXPIRED', async () => {
      const dto: UpdateQuotationStatusDto = { status: QuotationStatus.EXPIRED };
      await expect(service.updateStatus(quoteId, dto, caller)).rejects.toThrow(
        AppError,
      );
    });

    it('triggers deal closed won when quotation is ACCEPTED by authorized actor', async () => {
      quotationRepository.findById.mockResolvedValueOnce({
        ...mockQuoteLean,
        status: QuotationStatus.VIEWED,
      });
      quotationRepository.updateById.mockResolvedValueOnce({
        ...mockQuoteLean,
        status: QuotationStatus.ACCEPTED,
        acceptedAt: new Date(),
      });

      const result = await service.updateStatus(
        quoteId,
        { status: QuotationStatus.ACCEPTED },
        caller,
      );

      expect(result.status).toBe(QuotationStatus.ACCEPTED);
      expect(dealRepository.closeDeal).toHaveBeenCalled();
    });
  });

  describe('reviewApproval & Tier Hierarchy', () => {
    it('prohibits self-approval (actorId === ownerId)', async () => {
      quotationRepository.findById.mockResolvedValueOnce({
        ...mockQuoteLean,
        ownerId: actorId,
        approvalStatus: QuotationApprovalStatus.PENDING_APPROVAL,
      });

      const dto: ReviewApprovalDto = { action: ApprovalReviewAction.APPROVE };
      await expect(
        service.reviewApproval(quoteId, dto, caller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('blocks Sales Manager from approving a Tier-2/Tier-3 quotation', async () => {
      quotationRepository.findById.mockResolvedValueOnce({
        ...mockQuoteLean,
        ownerId,
        requiredApprovalTiers: [ApprovalTierLevel.TIER_3_DIRECTOR],
        approvalStatus: QuotationApprovalStatus.PENDING_APPROVAL,
      });

      await expect(
        service.reviewApproval(
          quoteId,
          { action: ApprovalReviewAction.APPROVE },
          caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('approves Tier-3 quotation when reviewed by Business Head', async () => {
      roleRepository.findActiveByIds.mockResolvedValueOnce([
        { _id: managerRoleId, key: 'business-head' } as never,
      ]);
      const pendingQuote = {
        ...mockQuoteLean,
        ownerId,
        requiredApprovalTiers: [ApprovalTierLevel.TIER_3_DIRECTOR],
        approvalStatus: QuotationApprovalStatus.PENDING_APPROVAL,
      };
      quotationRepository.findById.mockResolvedValueOnce(pendingQuote);
      quotationRepository.updateById.mockResolvedValueOnce({
        ...pendingQuote,
        approvalStatus: QuotationApprovalStatus.APPROVED,
        status: QuotationStatus.APPROVED,
      });

      const result = await service.reviewApproval(
        quoteId,
        { action: ApprovalReviewAction.APPROVE },
        caller,
      );

      expect(result.approvalStatus).toBe(QuotationApprovalStatus.APPROVED);
    });
  });

  describe('sendEmail & Customer Portal Response', () => {
    it('sanitizes HTML in customMessage and omits raw portalToken from JSON response', async () => {
      quotationRepository.findById.mockResolvedValueOnce({
        ...mockQuoteLean,
        contactId: {
          _id: contactId,
          firstName: 'A',
          lastName: 'B',
          email: 'client@example.com',
        } as never,
      });

      const res = await service.sendEmail(
        quoteId,
        { customMessage: '<script>alert(1)</script>Hello\nWorld' },
        caller,
      );

      expect(res.outboxId).toBeDefined();
      expect((res as Record<string, unknown>).portalToken).toBeUndefined();
      const outboxCalls = emailOutboxRepository.createOutboxRecord.mock.calls;
      expect(outboxCalls.length).toBeGreaterThan(0);
      expect(outboxCalls[outboxCalls.length - 1][0].htmlBody).not.toContain(
        '<script>',
      );
    });

    it('accepts quotation atomically via portal CAS and closes linked deal', async () => {
      const sentQuote = {
        ...mockQuoteLean,
        status: QuotationStatus.SENT,
        portalTokenUsed: false,
        portalTokenRevoked: false,
        portalTokenExpiresAt: new Date(Date.now() + 86400000),
      };
      quotationRepository.findByPortalTokenHash.mockResolvedValueOnce(
        sentQuote,
      );
      quotationRepository.updatePortalByIdAndTokenHash.mockResolvedValueOnce({
        ...sentQuote,
        status: QuotationStatus.ACCEPTED,
        portalTokenUsed: true,
      });

      const result = await service.respondPortal(
        'valid-token-secret',
        {
          action: CustomerResponseAction.ACCEPT,
          digitalSignatureName: 'Jane Smith, VP',
        },
        '192.168.1.1',
      );

      expect(result.success).toBe(true);
      expect(result.status).toBe(QuotationStatus.ACCEPTED);
      expect(
        quotationRepository.updatePortalByIdAndTokenHash,
      ).toHaveBeenCalled();
    });

    it('rejects portal response when quotation is SUPERSEDED or REVOKED', async () => {
      quotationRepository.findByPortalTokenHash.mockResolvedValueOnce({
        ...mockQuoteLean,
        status: QuotationStatus.SUPERSEDED,
        portalTokenRevoked: true,
      });

      await expect(
        service.respondPortal(
          'old-token',
          {
            action: CustomerResponseAction.ACCEPT,
            digitalSignatureName: 'Jane Smith',
          },
          '127.0.0.1',
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.GONE });
    });
  });

  describe('convertToOrder (O2C) & Cost Redaction', () => {
    it('strips costPrice from returned salesOrder and quotation when caller lacks PRODUCTS_COST_VIEW', async () => {
      quotationRepository.findById.mockResolvedValueOnce({
        ...mockQuoteLean,
        status: QuotationStatus.ACCEPTED,
        convertedToOrder: false,
      });
      authorizationService.hasPermissions.mockImplementation((_roleIds, keys) =>
        Promise.resolve(!keys.includes(PermissionKeys.PRODUCTS_COST_VIEW)),
      );

      const result = await service.convertToOrder(
        quoteId,
        { orderNotes: 'Deliver to Mumbai data center' },
        caller,
      );

      expect(result.salesOrder.orderNumber).toBe('SO-ORG-2026-0001');
      expect(result.salesOrder.items[0].costPrice).toBeUndefined();
      expect(
        (result.salesOrder.items[0] as unknown as Record<string, unknown>)
          .costPriceMinor,
      ).toBeUndefined();
      expect(salesOrderSequenceRepository.getNextSequence).toHaveBeenCalled();
      expect(salesOrderRepository.createSalesOrder).toHaveBeenCalled();
      expect(quotationRepository.markConvertedToOrder).toHaveBeenCalled();
    });
  });

  describe('handleEmailWebhook HMAC Verification', () => {
    it('rejects forged webhook requests without valid HMAC signature', async () => {
      await expect(
        service.handleEmailWebhook(
          { messageId: 'msg-1', event: 'delivered' },
          'forged-signature',
          String(Date.now()),
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.UNAUTHORIZED });
    });

    it('accepts properly HMAC-signed webhook within replay window', async () => {
      const payload = { messageId: 'msg-1', event: 'delivered' };
      const ts = String(Date.now());
      const sig = createHmac('sha256', process.env.EMAIL_WEBHOOK_SECRET!)
        .update(`${ts}.${JSON.stringify(payload)}`)
        .digest('hex');

      const res = await service.handleEmailWebhook(payload, sig, ts);
      expect(res).toEqual({ success: true });
    });

    it('F-12: masks pricing in generated PDF buffer when caller lacks quotes.financial permission', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValueOnce({
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: false,
        canAccessHRData: false,
      });
      quotationRepository.findById.mockResolvedValueOnce({
        ...mockQuoteLean,
        ownerId: actorId,
      });

      await service.downloadPdf(quoteId, caller);
      expect(pdfGeneratorService.generatePdfBuffer).toHaveBeenCalledWith(
        expect.anything(),
        'Enterprise CRM',
        { canViewFinancial: false },
      );
    });
  });

  describe('Sequential Multi-Tier Approval Progression (P3.11)', () => {
    it('sorts required approval tiers ascending during creation so Tier 1 starts first', async () => {
      productRepository.findById.mockResolvedValueOnce({
        ...mockProduct,
        unitPrice: 6000000,
        taxRate: 18,
        isTaxInclusive: false,
      });

      await service.create(
        {
          contactId: contactId.toHexString(),
          expiryDate: new Date(Date.now() + 86400000).toISOString(),
          items: [
            {
              productId: productId.toHexString(),
              quantity: 1,
              discountPercent: 0,
            },
          ],
          buyerState: 'Maharashtra',
        },
        caller,
      );

      expect(quotationRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          requiredApprovalTiers: [
            ApprovalTierLevel.TIER_1_MANAGER,
            ApprovalTierLevel.TIER_2_VP_FINANCE,
            ApprovalTierLevel.TIER_3_DIRECTOR,
          ],
          currentApprovalTier: ApprovalTierLevel.TIER_1_MANAGER,
        }),
      );
    });

    it('advances Tier 1 -> Tier 2 -> Tier 3 sequentially and blocks skipped tiers', async () => {
      const multiTierStep1Quote = {
        ...mockQuoteLean,
        ownerId,
        status: QuotationStatus.PENDING_APPROVAL,
        approvalStatus: QuotationApprovalStatus.PENDING_APPROVAL,
        requiredApprovalTiers: [
          ApprovalTierLevel.TIER_1_MANAGER,
          ApprovalTierLevel.TIER_2_VP_FINANCE,
          ApprovalTierLevel.TIER_3_DIRECTOR,
        ],
        currentApprovalTier: ApprovalTierLevel.TIER_1_MANAGER,
      };

      quotationRepository.findById.mockResolvedValueOnce(multiTierStep1Quote);
      quotationRepository.updateById.mockResolvedValueOnce({
        ...multiTierStep1Quote,
        currentApprovalTier: ApprovalTierLevel.TIER_2_VP_FINANCE,
      });

      const step1Result = await service.reviewApproval(
        quoteId,
        { action: ApprovalReviewAction.APPROVE },
        caller,
      );
      expect(step1Result.approvalStatus).toBe(
        QuotationApprovalStatus.PENDING_APPROVAL,
      );
      expect(step1Result.currentApprovalTier).toBe(
        ApprovalTierLevel.TIER_2_VP_FINANCE,
      );
      expect(activityLogRepository.logActivity).toHaveBeenCalledWith(
        expect.anything(),
        quoteId,
        'APPROVAL_TIER_APPROVED',
        expect.stringContaining('tier 1'),
        actorId,
        expect.objectContaining({
          tierLevel: ApprovalTierLevel.TIER_1_MANAGER,
        }),
      );

      const multiTierStep2Quote = {
        ...multiTierStep1Quote,
        currentApprovalTier: ApprovalTierLevel.TIER_2_VP_FINANCE,
      };
      quotationRepository.findById.mockResolvedValueOnce(multiTierStep2Quote);
      await expect(
        service.reviewApproval(
          quoteId,
          { action: ApprovalReviewAction.APPROVE },
          caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      roleRepository.findActiveByIds.mockResolvedValueOnce([
        { _id: managerRoleId, key: SystemRole.SALES_HEAD } as never,
      ]);
      quotationRepository.findById.mockResolvedValueOnce(multiTierStep2Quote);
      quotationRepository.updateById.mockResolvedValueOnce({
        ...multiTierStep2Quote,
        currentApprovalTier: ApprovalTierLevel.TIER_3_DIRECTOR,
      });

      const step2Result = await service.reviewApproval(
        quoteId,
        { action: ApprovalReviewAction.APPROVE },
        caller,
      );
      expect(step2Result.approvalStatus).toBe(
        QuotationApprovalStatus.PENDING_APPROVAL,
      );
      expect(step2Result.currentApprovalTier).toBe(
        ApprovalTierLevel.TIER_3_DIRECTOR,
      );

      const multiTierStep3Quote = {
        ...multiTierStep1Quote,
        currentApprovalTier: ApprovalTierLevel.TIER_3_DIRECTOR,
      };
      roleRepository.findActiveByIds.mockResolvedValueOnce([
        { _id: managerRoleId, key: 'business-head' } as never,
      ]);
      quotationRepository.findById.mockResolvedValueOnce(multiTierStep3Quote);
      quotationRepository.updateById.mockResolvedValueOnce({
        ...multiTierStep3Quote,
        status: QuotationStatus.APPROVED,
        approvalStatus: QuotationApprovalStatus.APPROVED,
      });

      const step3Result = await service.reviewApproval(
        quoteId,
        { action: ApprovalReviewAction.APPROVE },
        caller,
      );
      expect(step3Result.status).toBe(QuotationStatus.APPROVED);
      expect(step3Result.approvalStatus).toBe(QuotationApprovalStatus.APPROVED);
    });
  });

  describe('DataScope & Cross-Company Authorization Hardening (H1)', () => {
    it('denies cross-company and out-of-scope quotation reads (findById, findRevisions, getEmailHistory, getActivityHistory, downloadPdf)', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue(
        selfScope(outsiderId),
      );
      quotationRepository.findById.mockResolvedValue({
        ...mockQuoteLean,
        companyId: otherCompanyId,
        ownerId,
      });

      const outsiderCaller: AuthenticatedUser = {
        userId: outsiderId,
        sessionId: new Types.ObjectId(),
        roleIds: [],
      };

      await expect(
        service.findById(quoteId, outsiderCaller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      await expect(
        service.findRevisions(quoteId, outsiderCaller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      await expect(
        service.getEmailHistory(quoteId, outsiderCaller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      await expect(
        service.getActivityHistory(quoteId, outsiderCaller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      await expect(
        service.downloadPdf(quoteId, outsiderCaller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('denies unauthorized quotation mutations across companies/owners (update, updateStatus, spawnRevision, extendValidity, submitApproval, reviewApproval, convertToOrder, softDelete)', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue(
        selfScope(outsiderId),
      );
      quotationRepository.findById.mockResolvedValue({
        ...mockQuoteLean,
        companyId: otherCompanyId,
        ownerId,
        status: QuotationStatus.ACCEPTED,
      });

      const outsiderCaller: AuthenticatedUser = {
        userId: outsiderId,
        sessionId: new Types.ObjectId(),
        roleIds: [],
      };

      await expect(
        service.update(quoteId, { notes: 'tamper' }, outsiderCaller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      await expect(
        service.updateStatus(
          quoteId,
          { status: QuotationStatus.CANCELLED },
          outsiderCaller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      await expect(
        service.spawnRevision(quoteId, {}, outsiderCaller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      await expect(
        service.extendValidity(
          quoteId,
          {
            newExpiryDate: new Date(Date.now() + 86400000).toISOString(),
            reason: 'unauthorized test',
          },
          outsiderCaller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      await expect(
        service.submitApproval(quoteId, {}, outsiderCaller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      await expect(
        service.reviewApproval(
          quoteId,
          { action: ApprovalReviewAction.APPROVE },
          outsiderCaller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      await expect(
        service.convertToOrder(quoteId, {}, outsiderCaller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      await expect(
        service.softDelete(quoteId, outsiderCaller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      expect(quotationRepository.updateById).not.toHaveBeenCalled();
      expect(quotationRepository.softDelete).not.toHaveBeenCalled();
      expect(quotationRepository.markConvertedToOrder).not.toHaveBeenCalled();
    });

    it('rejects assigning quotation to an out-of-scope ownerId or linking an out-of-scope dealId on create', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue(
        selfScope(actorId),
      );

      await expect(
        service.create(
          {
            contactId: contactId.toString(),
            ownerId: ownerId.toString(),
            buyerState: 'DL',
            expiryDate: new Date(Date.now() + 86400000).toISOString(),
            items: [{ productId: productId.toString(), quantity: 1 }],
          },
          caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      (dealRepository.findById as jest.Mock).mockResolvedValueOnce({
        _id: dealId,
        ownerId: outsiderId,
      });

      await expect(
        service.create(
          {
            contactId: contactId.toString(),
            dealId: dealId.toString(),
            buyerState: 'DL',
            expiryDate: new Date(Date.now() + 86400000).toISOString(),
            items: [{ productId: productId.toString(), quantity: 1 }],
          },
          caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('passes resolved DataScope to repository for findAll, findExpired, and findSummary', async () => {
      const scoped = selfScope(actorId);
      dataScopeService.resolveCallerDataScope.mockResolvedValue(scoped);

      await service.findAll({ companyId: otherCompanyId.toString() }, caller);
      await service.findExpired({}, caller);
      await service.findSummary(caller);

      expect(quotationRepository.findAllWithPagination).toHaveBeenCalledWith(
        scoped,
        { companyId: otherCompanyId.toString() },
      );
      expect(quotationRepository.findExpired).toHaveBeenCalledWith(scoped, {});
      expect(quotationRepository.getSummary).toHaveBeenCalledWith(scoped);
    });
  });
});
