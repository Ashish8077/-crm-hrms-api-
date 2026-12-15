import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Response } from 'express';
import { SalesOrdersController } from '../sales-orders.controller';
import { QuotationsService } from '../services/quotations.service';
import { QuotationRepository } from '../repositories/quotation.repository';
import { QuotationSequenceRepository } from '../repositories/quotation-sequence.repository';
import { SalesOrderRepository } from '../repositories/sales-order.repository';
import { SalesOrderSequenceRepository } from '../repositories/sales-order-sequence.repository';
import { EmailOutboxRepository } from '../repositories/email-outbox.repository';
import { QuotationActivityLogRepository } from '../repositories/quotation-activity-log.repository';
import { ProductRepository } from '../../products/repositories/product.repository';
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
import { DashboardCacheService } from '../../dashboard/services/dashboard-cache.service';
import { SalesOrderStatus } from '../constants/quotation-status.constant';
import { SystemRole } from '../../roles/constants/role.constant';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { AuditAction } from '../../audit-logs/constants/audit-log.constant';
import {
  AuthenticatedUser,
  AuthenticatedRequest,
} from '../../auth/types/auth-request.type';

describe('SalesOrdersController & QuotationsService SalesOrder Security', () => {
  let controller: SalesOrdersController;
  let service: QuotationsService;
  let salesOrderRepository: Record<string, jest.Mock>;
  let dataScopeService: Record<string, jest.Mock>;
  let authorizationService: Record<string, jest.Mock>;
  let roleRepository: Record<string, jest.Mock>;
  let auditLogsService: Record<string, jest.Mock>;

  const actorId = new Types.ObjectId();
  const peerUserId = new Types.ObjectId();
  const orderId = new Types.ObjectId();
  const quoteId = new Types.ObjectId();
  const companyId = new Types.ObjectId();
  const contactId = new Types.ObjectId();
  const roleId = new Types.ObjectId();

  const caller: AuthenticatedUser = {
    userId: actorId,
    roleIds: [roleId],
    sessionId: new Types.ObjectId(),
  };

  const makeSampleOrder = (status = SalesOrderStatus.CONFIRMED) => ({
    _id: orderId,
    orderNumber: 'SO-ORG-2026-0001',
    quotationId: quoteId,
    companyId: { _id: companyId, name: '=FORMULA_INJECTION_CO' },
    contactId: {
      _id: contactId,
      firstName: '+Alice',
      lastName: 'Smith',
      email: 'alice@example.com',
    },
    dealId: null,
    ownerId: {
      _id: actorId,
      email: 'rep@corp.com',
      firstName: 'Rep',
      lastName: 'One',
    },
    status,
    items: [
      {
        productId: new Types.ObjectId(),
        name: 'CRM Suite',
        sku: 'CRM-1',
        type: 'PRODUCT',
        quantityScaled: 1000,
        unitPriceMinor: 100000,
        costPriceMinor: 40000,
        discountBasisPoints: 0,
        discountMinor: 0,
        netLineTotalMinor: 100000,
        taxBasisPoints: 1800,
        cgstMinor: 9000,
        sgstMinor: 9000,
        igstMinor: 0,
        totalTaxMinor: 18000,
        lineGrandTotalMinor: 118000,
      },
    ],
    subtotalMinor: 100000,
    totalDiscountMinor: 0,
    taxableAmountMinor: 100000,
    cgstAmountMinor: 9000,
    sgstAmountMinor: 9000,
    igstAmountMinor: 0,
    totalTaxAmountMinor: 18000,
    grandTotalMinor: 118000,
    currency: 'INR',
    createdBy: actorId,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
  });

  beforeEach(async () => {
    jest.resetAllMocks();

    salesOrderRepository = {
      findList: jest.fn(),
      findScopedById: jest.fn(),
      updateStatus: jest.fn(),
      findForExport: jest.fn(),
    };
    dataScopeService = {
      resolveCallerDataScope: jest.fn().mockResolvedValue({
        callerUserId: actorId,
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        canViewFinancial: true,
        canAccessHRData: false,
      }),
    };
    authorizationService = {
      hasPermissions: jest
        .fn()
        .mockImplementation((_roles: unknown, keys: string[]) =>
          Promise.resolve(keys.includes(PermissionKeys.QUOTES_APPROVE)),
        ),
    };
    roleRepository = {
      findActiveByIds: jest
        .fn()
        .mockResolvedValue([{ _id: roleId, key: SystemRole.SALES_EXECUTIVE }]),
    };
    auditLogsService = {
      createAuditLog: jest.fn().mockResolvedValue({}),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [SalesOrdersController],
      providers: [
        QuotationsService,
        { provide: getConnectionToken(), useValue: {} },
        { provide: QuotationRepository, useValue: {} },
        { provide: QuotationSequenceRepository, useValue: {} },
        { provide: SalesOrderRepository, useValue: salesOrderRepository },
        { provide: SalesOrderSequenceRepository, useValue: {} },
        { provide: EmailOutboxRepository, useValue: {} },
        { provide: QuotationActivityLogRepository, useValue: {} },
        { provide: ProductRepository, useValue: {} },
        PriceCalculatorService,
        { provide: DealsService, useValue: {} },
        { provide: DealRepository, useValue: {} },
        { provide: RoleRepository, useValue: roleRepository },
        { provide: AuditLogsService, useValue: auditLogsService },
        { provide: RedisService, useValue: {} },
        { provide: StorageService, useValue: {} },
        { provide: PdfGeneratorService, useValue: {} },
        { provide: EmailOutboxProcessorService, useValue: {} },
        { provide: DataScopeService, useValue: dataScopeService },
        { provide: AuthorizationService, useValue: authorizationService },
        { provide: ContactRepository, useValue: {} },
        { provide: CompanyRepository, useValue: {} },
        { provide: LeadRepository, useValue: {} },
        { provide: UserRepository, useValue: {} },
        { provide: DashboardCacheService, useValue: {} },
      ],
    }).compile();

    controller = module.get(SalesOrdersController);
    service = module.get(QuotationsService);
  });

  it('rejects out-of-scope ownerId filter in listSalesOrders with 403 FORBIDDEN', async () => {
    await expect(
      service.listSalesOrders({ ownerId: peerUserId.toString() }, caller),
    ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    expect(salesOrderRepository.findList).not.toHaveBeenCalled();
  });

  it('redacts financial & cost fields in getSalesOrderById when caller lacks financial/cost permission', async () => {
    dataScopeService.resolveCallerDataScope.mockResolvedValue({
      callerUserId: actorId,
      scopeLevel: 'ORGANIZATION',
      ownerIds: [actorId],
      canViewFinancial: false,
      canAccessHRData: true,
    });
    authorizationService.hasPermissions.mockResolvedValue(false);
    salesOrderRepository.findScopedById.mockResolvedValue(makeSampleOrder());

    const result = await service.getSalesOrderById(orderId, caller);
    expect(result.orderNumber).toBe('SO-ORG-2026-0001');
    expect(result.grandTotal).toBeUndefined();
    expect(result.subtotalAmount).toBeUndefined();
    expect(result.items[0]?.costPrice).toBeUndefined();
    expect(result.items[0]?.unitPrice).toBeUndefined();
  });

  it('validates SalesOrderStatus transitions and records AuditAction.SALES_ORDER_STATUS_CHANGED', async () => {
    salesOrderRepository.findScopedById
      .mockResolvedValueOnce(makeSampleOrder(SalesOrderStatus.CONFIRMED))
      .mockResolvedValueOnce(
        makeSampleOrder(SalesOrderStatus.PENDING_FULFILLMENT),
      );
    salesOrderRepository.updateStatus.mockResolvedValueOnce(
      makeSampleOrder(SalesOrderStatus.PENDING_FULFILLMENT),
    );

    const updated = await controller.updateStatus(
      orderId,
      { status: SalesOrderStatus.PENDING_FULFILLMENT, orderNotes: 'Packing' },
      {
        user: caller,
        ip: '127.0.0.1',
        headers: { 'user-agent': 'jest' },
      } as unknown as AuthenticatedRequest,
    );

    expect(updated.status).toBe(SalesOrderStatus.PENDING_FULFILLMENT);
    expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: AuditAction.SALES_ORDER_STATUS_CHANGED,
        targetId: orderId,
      }),
    );

    // Terminal COMPLETED -> CANCELLED blocked 400
    salesOrderRepository.findScopedById.mockResolvedValueOnce(
      makeSampleOrder(SalesOrderStatus.COMPLETED),
    );
    await expect(
      service.updateSalesOrderStatus(
        orderId,
        { status: SalesOrderStatus.CANCELLED },
        caller,
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
  });

  it('neutralizes CSV formula injection and strips financial columns for restricted exports', async () => {
    dataScopeService.resolveCallerDataScope.mockResolvedValue({
      callerUserId: actorId,
      scopeLevel: 'ORGANIZATION',
      ownerIds: [actorId],
      canViewFinancial: false,
      canAccessHRData: true,
    });
    salesOrderRepository.findForExport.mockResolvedValueOnce([
      makeSampleOrder(),
    ]);
    const mockRes = { setHeader: jest.fn() } as unknown as Response;

    const csv = await controller.exportCsv(
      {},
      {
        user: caller,
        ip: '127.0.0.1',
        headers: { 'user-agent': 'jest' },
      } as unknown as AuthenticatedRequest,
      mockRes,
    );

    expect(csv).toContain("'=FORMULA_INJECTION_CO");
    expect(csv).toContain("'+Alice Smith");
    expect(csv).not.toContain('Grand Total');
    const auditCalls = auditLogsService.createAuditLog.mock.calls as Array<
      [{ action: AuditAction; details: Record<string, unknown> }]
    >;
    expect(auditCalls[0]?.[0]).toMatchObject({
      action: AuditAction.SALES_ORDER_EXPORTED,
      details: { financialIncluded: false },
    });
  });

  it('convertToOrder extracts BSON Types.ObjectId from populated lean quotation refs', async () => {
    const localQuotationRepo = {
      findById: jest.fn().mockResolvedValueOnce({
        _id: quoteId,
        quoteNumber: 'QT-ORG-2026-9999',
        companyId: { _id: companyId, name: 'Populated Co' },
        contactId: { _id: contactId, firstName: 'Jane' },
        ownerId: { _id: actorId, email: 'owner@test.com' },
        dealId: null,
        status: 'ACCEPTED',
        convertedToOrder: false,
        items: [],
        subtotalMinor: 1000,
        totalDiscountMinor: 0,
        taxableAmountMinor: 1000,
        cgstAmountMinor: 0,
        sgstAmountMinor: 0,
        igstAmountMinor: 180,
        totalTaxAmountMinor: 180,
        grandTotalMinor: 1180,
        currency: 'INR',
        requiredApprovalTiers: [],
      }),
      markConvertedToOrder: jest.fn().mockResolvedValueOnce({
        _id: quoteId,
        quoteNumber: 'QT-ORG-2026-9999',
        ownerId: actorId,
        contactId,
        companyId,
        items: [],
        requiredApprovalTiers: [],
        convertedToOrder: true,
        salesOrderId: orderId,
        status: 'ACCEPTED',
      }),
    };
    const localOrderSeqRepo = {
      getNextSequence: jest.fn().mockResolvedValueOnce('SO-ORG-2026-9999'),
    };
    const capturedOrderPayloads: Array<Record<string, unknown>> = [];
    const localOrderRepo = {
      createSalesOrder: jest
        .fn()
        .mockImplementation((doc: Record<string, unknown>) => {
          capturedOrderPayloads.push(doc);
          return Promise.resolve({
            ...doc,
            _id: orderId,
            status: SalesOrderStatus.CONFIRMED,
          });
        }),
    };
    const localActivityRepo = {
      logActivity: jest.fn().mockResolvedValueOnce({}),
    };
    const localConnection = {
      startSession: jest.fn().mockResolvedValue({
        withTransaction: jest.fn((fn: (s: unknown) => Promise<unknown>) =>
          fn({}),
        ),
        endSession: jest.fn().mockResolvedValue(undefined),
      }),
    };

    const localModule: TestingModule = await Test.createTestingModule({
      providers: [
        QuotationsService,
        { provide: getConnectionToken(), useValue: localConnection },
        { provide: QuotationRepository, useValue: localQuotationRepo },
        { provide: QuotationSequenceRepository, useValue: {} },
        { provide: SalesOrderRepository, useValue: localOrderRepo },
        { provide: SalesOrderSequenceRepository, useValue: localOrderSeqRepo },
        { provide: EmailOutboxRepository, useValue: {} },
        {
          provide: QuotationActivityLogRepository,
          useValue: localActivityRepo,
        },
        { provide: ProductRepository, useValue: {} },
        PriceCalculatorService,
        { provide: DealsService, useValue: {} },
        { provide: DealRepository, useValue: {} },
        { provide: RoleRepository, useValue: roleRepository },
        { provide: AuditLogsService, useValue: auditLogsService },
        { provide: RedisService, useValue: {} },
        { provide: StorageService, useValue: {} },
        { provide: PdfGeneratorService, useValue: {} },
        { provide: EmailOutboxProcessorService, useValue: {} },
        { provide: DataScopeService, useValue: dataScopeService },
        { provide: AuthorizationService, useValue: authorizationService },
        { provide: ContactRepository, useValue: {} },
        { provide: CompanyRepository, useValue: {} },
        { provide: LeadRepository, useValue: {} },
        { provide: UserRepository, useValue: {} },
        { provide: DashboardCacheService, useValue: {} },
      ],
    }).compile();

    const localService = localModule.get(QuotationsService);
    await localService.convertToOrder(quoteId, {}, caller);

    const savedPayload = capturedOrderPayloads[0];
    expect(savedPayload).toBeDefined();
    expect(savedPayload.companyId).toBeInstanceOf(Types.ObjectId);
    expect(savedPayload.contactId).toBeInstanceOf(Types.ObjectId);
    expect(savedPayload.ownerId).toBeInstanceOf(Types.ObjectId);
    expect(String(savedPayload.ownerId)).toBe(actorId.toHexString());
  });
});
