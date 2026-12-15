/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { QuotationsController } from '../quotations.controller';
import { QuotationsService } from '../services/quotations.service';
import {
  CustomerResponseAction,
  QuotationStatus,
} from '../constants/quotation-status.constant';
import type { AuthenticatedRequest } from '../../auth/types/auth-request.type';
import type { CreateQuotationDto } from '../dto/create-quotation.dto';
import type { QuotationResponse } from '../mappers/quotation.mapper';

describe('QuotationsController', () => {
  let controller: QuotationsController;
  let service: jest.Mocked<QuotationsService>;

  const userId = new Types.ObjectId();
  const quoteId = new Types.ObjectId();
  const spoofedOtherCompanyId = new Types.ObjectId();

  const mockAuthenticatedReq = {
    user: {
      userId,
      sessionId: new Types.ObjectId(),
      roleIds: [new Types.ObjectId()],
    },
    headers: {
      'x-company-id': spoofedOtherCompanyId.toString(),
    },
  } as unknown as AuthenticatedRequest;

  const mockQuoteResponse = {
    id: quoteId.toString(),
    quoteNumber: 'QT-ORG-2026-0001',
    status: QuotationStatus.DRAFT,
    grandTotal: 1000,
    items: [],
  } as unknown as QuotationResponse;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [QuotationsController],
      providers: [
        {
          provide: QuotationsService,
          useValue: {
            create: jest.fn().mockResolvedValue(mockQuoteResponse),
            findAll: jest
              .fn()
              .mockResolvedValue({ data: [mockQuoteResponse], meta: {} }),
            findExpired: jest.fn().mockResolvedValue({ data: [], meta: {} }),
            findSummary: jest.fn().mockResolvedValue({ byStatus: [] }),
            findById: jest.fn().mockResolvedValue(mockQuoteResponse),
            update: jest.fn().mockResolvedValue(mockQuoteResponse),
            updateStatus: jest.fn().mockResolvedValue(mockQuoteResponse),
            generatePdf: jest.fn().mockResolvedValue(Buffer.from('PDF')),
            downloadPdf: jest.fn().mockResolvedValue({
              buffer: Buffer.from('PDF'),
              filename: 'quote.pdf',
            }),
            sendEmail: jest
              .fn()
              .mockResolvedValue({ message: 'Sent', outboxId: 'outbox-1' }),
            resendEmail: jest
              .fn()
              .mockResolvedValue({ message: 'Resent', outboxId: 'outbox-2' }),
            duplicate: jest.fn().mockResolvedValue(mockQuoteResponse),
            findRevisions: jest.fn().mockResolvedValue([mockQuoteResponse]),
            spawnRevision: jest.fn().mockResolvedValue(mockQuoteResponse),
            extendValidity: jest.fn().mockResolvedValue(mockQuoteResponse),
            submitApproval: jest.fn().mockResolvedValue(mockQuoteResponse),
            reviewApproval: jest.fn().mockResolvedValue(mockQuoteResponse),
            getPortalView: jest
              .fn()
              .mockResolvedValue({ quoteNumber: 'QT-ORG-2026-0001' }),
            respondPortal: jest
              .fn()
              .mockResolvedValue({ success: true, message: 'Accepted' }),
            convertToOrder: jest.fn().mockResolvedValue({
              salesOrder: {},
              quotation: mockQuoteResponse,
            }),
            getEmailHistory: jest.fn().mockResolvedValue([]),
            getActivityHistory: jest.fn().mockResolvedValue([]),
            softDelete: jest.fn().mockResolvedValue({ message: 'Deleted' }),
            handleEmailWebhook: jest.fn().mockResolvedValue({ success: true }),
          },
        },
      ],
    }).compile();

    controller = module.get<QuotationsController>(QuotationsController);
    service = module.get(QuotationsService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('Portal Endpoints', () => {
    it('getPortalView should call service.getPortalView without auth context', async () => {
      const result = await controller.getPortalView('valid-token');
      expect(service.getPortalView).toHaveBeenCalledWith('valid-token');
      expect(result.quoteNumber).toBe('QT-ORG-2026-0001');
    });

    it('respondPortal should call service.respondPortal', async () => {
      const dto = {
        action: CustomerResponseAction.ACCEPT,
        digitalSignatureName: 'CEO',
      };
      const result = await controller.respondPortal(
        'valid-token',
        dto,
        '127.0.0.1',
      );
      expect(service.respondPortal).toHaveBeenCalledWith(
        'valid-token',
        dto,
        '127.0.0.1',
      );
      expect(result.success).toBe(true);
    });
  });

  describe('CRUD & Security Endpoints', () => {
    it('create should pass req.user without trusting x-company-id header', async () => {
      const dto: CreateQuotationDto = {
        contactId: new Types.ObjectId().toString(),
        buyerState: 'DL',
        expiryDate: new Date(Date.now() + 86400000).toISOString(),
        items: [],
      };
      const result = await controller.create(dto, mockAuthenticatedReq);
      expect(service.create).toHaveBeenCalledWith(
        dto,
        mockAuthenticatedReq.user,
        { ipAddress: null, userAgent: null },
      );
      expect(result.id).toBe(quoteId.toString());
    });

    it('findAll and findSummary should pass authenticated caller rather than x-company-id', async () => {
      await controller.findAll(
        { companyId: spoofedOtherCompanyId.toString() },
        mockAuthenticatedReq,
      );
      expect(service.findAll).toHaveBeenCalledWith(
        { companyId: spoofedOtherCompanyId.toString() },
        mockAuthenticatedReq.user,
      );

      await controller.findSummary(mockAuthenticatedReq);
      expect(service.findSummary).toHaveBeenCalledWith(
        mockAuthenticatedReq.user,
      );
    });

    it('findById should call service.findById with id and authenticated caller', async () => {
      const result = await controller.findById(quoteId, mockAuthenticatedReq);
      expect(service.findById).toHaveBeenCalledWith(
        quoteId,
        mockAuthenticatedReq.user,
      );
      expect(result.id).toBe(quoteId.toString());
    });

    it('convertToOrder should call service.convertToOrder with id and authenticated caller', async () => {
      const result = await controller.convertToOrder(
        quoteId,
        {},
        mockAuthenticatedReq,
      );
      expect(service.convertToOrder).toHaveBeenCalledWith(
        quoteId,
        {},
        mockAuthenticatedReq.user,
        { ipAddress: null, userAgent: null },
      );
      expect(result.quotation).toBeDefined();
    });

    it('softDelete should call service.softDelete with id and authenticated caller', async () => {
      const result = await controller.softDelete(quoteId, mockAuthenticatedReq);
      expect(service.softDelete).toHaveBeenCalledWith(
        quoteId,
        mockAuthenticatedReq.user,
        { ipAddress: null, userAgent: null },
      );
      expect(result.message).toBe('Deleted');
    });

    it('handleEmailWebhook should forward signature and timestamp headers', async () => {
      const payload = { messageId: 'm1', event: 'delivered' };
      await controller.handleEmailWebhook(payload, 'sig-abc', '1700000000');
      expect(service.handleEmailWebhook).toHaveBeenCalledWith(
        payload,
        'sig-abc',
        '1700000000',
      );
    });
  });
});
