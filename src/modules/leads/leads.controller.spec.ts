import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { LeadsController } from './leads.controller';
import { LeadsService } from './leads.service';
import { LeadSource } from './constants/lead-source.constant';
import { LeadStatus } from './constants/lead-status.constant';
import type {
  AuthenticatedRequest,
  AuthenticatedUser,
} from '../auth/types/auth-request.type';

describe('LeadsController', () => {
  let controller: LeadsController;

  const mockLeadsService = {
    create: jest.fn(),
    list: jest.fn(),
    getAssignableOwners: jest.fn(),
    findById: jest.fn(),
    update: jest.fn(),
    updateStatus: jest.fn(),
    updateScore: jest.fn(),
    assignOwner: jest.fn(),
    transferOwner: jest.fn(),
    bulkAssign: jest.fn(),
    softDelete: jest.fn(),
    restore: jest.fn(),
    checkDuplicate: jest.fn(),
    addNote: jest.fn(),
    deleteNote: jest.fn(),
    addFollowUp: jest.fn(),
    updateFollowUp: jest.fn(),
    addDocument: jest.fn(),
    deleteDocument: jest.fn(),
    importLeads: jest.fn(),
    exportLeads: jest.fn(),
    getTimeline: jest.fn(),
    convertLead: jest.fn(),
  };

  const actorId = new Types.ObjectId();
  const leadId = new Types.ObjectId();
  const mockUser: AuthenticatedUser = {
    userId: actorId,
    sessionId: new Types.ObjectId(),
    roleIds: [new Types.ObjectId()],
  };

  const mockReq: AuthenticatedRequest = {
    user: mockUser,
    ip: '127.0.0.1',
    headers: { 'user-agent': 'test-agent' },
  } as unknown as AuthenticatedRequest;

  const mockLeadResponse = {
    id: leadId.toString(),
    firstName: 'John',
    lastName: 'Doe',
    email: 'john.doe@example.com',
    phone: '+1234567890',
    source: LeadSource.WEBSITE,
    status: LeadStatus.NEW,
    score: 0,
    tags: [],
    ownerId: null,
    notes: [],
    followUps: [],
    documents: [],
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [LeadsController],
      providers: [
        {
          provide: LeadsService,
          useValue: mockLeadsService,
        },
      ],
    }).compile();

    controller = module.get<LeadsController>(LeadsController);
    jest.clearAllMocks();
  });

  it('POST /leads -> create lead with authenticated caller context', async () => {
    mockLeadsService.create.mockResolvedValue(mockLeadResponse);

    const dto = {
      firstName: 'John',
      lastName: 'Doe',
      email: 'john.doe@example.com',
      phone: '+1234567890',
    };

    const res = await controller.create(dto, mockReq);
    expect(res).toEqual({ success: true, data: mockLeadResponse });
    expect(mockLeadsService.create).toHaveBeenCalledWith(dto, mockUser, {
      ipAddress: '127.0.0.1',
      userAgent: 'test-agent',
    });
  });

  it('GET /leads -> list leads with caller scope context', async () => {
    const listResult = {
      data: [mockLeadResponse],
      meta: {
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    };
    mockLeadsService.list.mockResolvedValue(listResult);

    const res = await controller.list({ page: 1, limit: 20 }, mockReq);
    expect(res).toEqual({
      success: true,
      data: [mockLeadResponse],
      meta: listResult.meta,
    });
    expect(mockLeadsService.list).toHaveBeenCalledWith(
      { page: 1, limit: 20 },
      mockUser,
    );
  });

  it('GET /leads/:id -> get lead by ID with caller scope context', async () => {
    mockLeadsService.findById.mockResolvedValue(mockLeadResponse);

    const res = await controller.getById(leadId, mockReq);
    expect(res).toEqual({ success: true, data: mockLeadResponse });
    expect(mockLeadsService.findById).toHaveBeenCalledWith(leadId, mockUser);
  });

  it('DELETE /leads/:id -> soft delete lead', async () => {
    mockLeadsService.softDelete.mockResolvedValue(undefined);

    const res = await controller.delete(leadId, mockReq);
    expect(res).toEqual({
      success: true,
      message: 'Lead successfully deleted',
    });
    expect(mockLeadsService.softDelete).toHaveBeenCalledWith(leadId, mockUser, {
      ipAddress: '127.0.0.1',
      userAgent: 'test-agent',
    });
  });

  it('POST /leads/:id/restore -> restore soft-deleted lead', async () => {
    mockLeadsService.restore.mockResolvedValue(mockLeadResponse);

    const res = await controller.restore(leadId, mockReq);
    expect(res).toEqual({ success: true, data: mockLeadResponse });
    expect(mockLeadsService.restore).toHaveBeenCalledWith(leadId, mockUser, {
      ipAddress: '127.0.0.1',
      userAgent: 'test-agent',
    });
  });

  it('POST /leads/check-duplicate -> duplicate check with caller context', async () => {
    mockLeadsService.checkDuplicate.mockResolvedValue({
      isDuplicate: false,
      duplicate: null,
    });

    const res = await controller.checkDuplicate(
      { email: 'test@example.com' },
      mockReq,
    );
    expect(res).toEqual({
      success: true,
      data: { isDuplicate: false, duplicate: null },
    });
    expect(mockLeadsService.checkDuplicate).toHaveBeenCalledWith(
      { email: 'test@example.com' },
      mockUser,
    );
  });

  it('GET /leads/assignable-owners -> scoped assignable owners list', async () => {
    const owners = [
      {
        id: actorId.toString(),
        email: 'rep@test.com',
        name: 'Rep User',
        employeeCode: 'EMP-001',
        roles: [],
      },
    ];
    mockLeadsService.getAssignableOwners.mockResolvedValue(owners);

    const res = await controller.getAssignableOwners(mockReq);
    expect(res).toEqual({ success: true, data: owners });
    expect(mockLeadsService.getAssignableOwners).toHaveBeenCalledWith(mockUser);
  });

  it('GET /leads/:id/timeline -> activity timeline with caller context', async () => {
    mockLeadsService.getTimeline.mockResolvedValue([
      { action: 'LEAD_CREATED' },
    ]);

    const res = await controller.getTimeline(leadId, mockReq);
    expect(res).toEqual({ success: true, data: [{ action: 'LEAD_CREATED' }] });
    expect(mockLeadsService.getTimeline).toHaveBeenCalledWith(leadId, mockUser);
  });

  it('POST /leads/:id/convert -> converts lead with optional deal creation flag', async () => {
    const conversionPayload = {
      lead: { ...mockLeadResponse, status: LeadStatus.WON },
      company: {
        id: new Types.ObjectId().toString(),
        name: 'Acme',
        created: true,
      },
      contact: {
        id: new Types.ObjectId().toString(),
        firstName: 'John',
        lastName: 'Doe',
        email: 'john.doe@example.com',
        created: true,
      },
      deal: null,
    };
    mockLeadsService.convertLead.mockResolvedValue(conversionPayload);

    const dto = {
      companyMode: 'CREATE' as const,
      createContact: true,
      createDeal: false,
    };
    const res = await controller.convertLead(leadId, dto, mockReq);

    expect(res).toEqual({ success: true, data: conversionPayload });
    expect(mockLeadsService.convertLead).toHaveBeenCalledWith(
      leadId,
      dto,
      mockUser,
      { ipAddress: '127.0.0.1', userAgent: 'test-agent' },
    );
  });
});
