/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { HttpStatus } from '@nestjs/common';
import { Types } from 'mongoose';
import { LeadsService } from './leads.service';
import { LeadRepository, LeadLean } from './repositories/lead.repository';
import {
  UserRepository,
  UserLean,
} from '../users/repositories/user.repository';
import { UserStatus } from '../users/constants/user-status.constant';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { DataScopeService } from '../dashboard/services/data-scope.service';
import { AuthorizationService } from '../authorization/authorization.service';
import type { AuthenticatedUser } from '../auth/types/auth-request.type';
import type { DataScope } from '../dashboard/types/data-scope.types';
import { ErrorCode } from '../../common/errors/error-codes';
import { LeadSource } from './constants/lead-source.constant';
import { LeadStatus } from './constants/lead-status.constant';
import { LeadPriority } from './constants/lead.constant';
import { Company } from '../companies/schemas/company.schema';
import { Contact } from '../contacts/schemas/contact.schema';
import { Deal } from '../deals/schemas/deal.schema';

describe('LeadsService Optional Fields, Naukri Source & Source URLs', () => {
  let service: LeadsService;
  let leadRepository: jest.Mocked<LeadRepository>;
  let userRepository: jest.Mocked<UserRepository>;

  const mockSession = {
    withTransaction: jest
      .fn()
      .mockImplementation(async <T>(cb: (session: unknown) => Promise<T>) => {
        return cb(mockSession);
      }),
    endSession: jest.fn(),
  };

  const mockConnection = {
    startSession: jest.fn().mockResolvedValue(mockSession),
  };

  const actorId = new Types.ObjectId();
  const ownerId = new Types.ObjectId();
  const leadId = new Types.ObjectId();
  const roleId = new Types.ObjectId();

  const caller: AuthenticatedUser = {
    userId: actorId,
    sessionId: new Types.ObjectId(),
    roleIds: [roleId],
  };

  const orgScope: DataScope = {
    scopeLevel: 'ORGANIZATION',
    ownerIds: [actorId, ownerId],
    callerUserId: actorId,
    canViewFinancial: true,
    canAccessHRData: true,
  };

  const mockUserLean: UserLean = {
    _id: actorId,
    email: 'actor@example.com',
    status: UserStatus.ACTIVE,
  } as unknown as UserLean;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LeadsService,
        {
          provide: LeadRepository,
          useValue: {
            create: jest.fn(),
            findById: jest.fn(),
            findByIds: jest.fn(),
            findDeletedById: jest.fn(),
            findList: jest.fn(),
            updateById: jest.fn(),
            softDelete: jest.fn(),
            restore: jest.fn(),
            checkDuplicate: jest.fn(),
            bulkAssign: jest.fn(),
            addNote: jest.fn(),
            deleteNote: jest.fn(),
            addFollowUp: jest.fn(),
            updateFollowUp: jest.fn(),
            addDocument: jest.fn(),
            deleteDocument: jest.fn(),
            findForExport: jest.fn(),
          },
        },
        {
          provide: UserRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue(mockUserLean),
          },
        },
        {
          provide: AuditLogsService,
          useValue: {
            createAuditLog: jest.fn(),
            findByTarget: jest.fn(),
          },
        },
        {
          provide: DataScopeService,
          useValue: {
            resolveCallerDataScope: jest.fn().mockResolvedValue(orgScope),
            resolveScopedAssigneeSummaries: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: AuthorizationService,
          useValue: {
            hasPermission: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: getConnectionToken(),
          useValue: mockConnection,
        },
        {
          provide: getModelToken(Company.name),
          useValue: {
            findOne: jest.fn(),
            create: jest.fn(),
          },
        },
        {
          provide: getModelToken(Contact.name),
          useValue: {
            findOne: jest.fn(),
            create: jest.fn(),
          },
        },
        {
          provide: getModelToken(Deal.name),
          useValue: {
            findOne: jest.fn(),
            create: jest.fn(),
          },
        },
      ],
    }).compile();

    service = module.get<LeadsService>(LeadsService);
    leadRepository = module.get(LeadRepository);
    userRepository = module.get(UserRepository);
  });

  it('creates an empty/partial lead with nullable identity/contact fields and safe defaults', async () => {
    const partialLead: LeadLean = {
      _id: leadId,
      firstName: null,
      lastName: null,
      email: null,
      phone: null,
      companyName: null,
      jobTitle: null,
      source: LeadSource.OTHER,
      websiteUrl: null,
      linkedinUrl: null,
      status: LeadStatus.NEW,
      priority: LeadPriority.MEDIUM,
      industry: null,
      alternatePhone: null,
      estimatedValue: null,
      address: null,
      nextFollowUpDate: null,
      description: null,
      score: 0,
      tags: [],
      ownerId: actorId,
      notes: [],
      followUps: [],
      documents: [],
      deletedAt: null,
      createdBy: actorId,
      updatedBy: actorId,
      deletedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    leadRepository.create.mockResolvedValue(partialLead);

    const created = await service.create({}, caller, {
      ipAddress: '127.0.0.1',
      userAgent: 'jest',
    });

    expect(leadRepository.checkDuplicate).not.toHaveBeenCalled();
    expect(leadRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        firstName: null,
        lastName: null,
        email: null,
        phone: null,
        websiteUrl: null,
        linkedinUrl: null,
        source: LeadSource.OTHER,
        status: LeadStatus.NEW,
      }),
      expect.anything(),
    );
    expect(created.firstName).toBeNull();
    expect(created.email).toBeNull();
    expect(created.websiteUrl).toBeNull();
    expect(created.linkedinUrl).toBeNull();
  });

  it('creates and filters leads with LeadSource.NAUKRI, websiteUrl, and linkedinUrl', async () => {
    const naukriLead: LeadLean = {
      _id: leadId,
      firstName: null,
      lastName: null,
      email: null,
      phone: null,
      companyName: 'Naukri Candidate Co',
      jobTitle: 'Backend Architect',
      source: LeadSource.NAUKRI,
      websiteUrl: 'https://example.com',
      linkedinUrl: 'https://www.linkedin.com/in/candidate',
      status: LeadStatus.NEW,
      priority: LeadPriority.HIGH,
      industry: null,
      alternatePhone: null,
      estimatedValue: null,
      address: null,
      nextFollowUpDate: null,
      description: null,
      score: 20,
      tags: [],
      ownerId: actorId,
      notes: [],
      followUps: [],
      documents: [],
      deletedAt: null,
      createdBy: actorId,
      updatedBy: actorId,
      deletedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    leadRepository.create.mockResolvedValue(naukriLead);
    leadRepository.findList.mockResolvedValue({
      data: [naukriLead],
      meta: {
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    });

    const created = await service.create(
      {
        companyName: 'Naukri Candidate Co',
        source: LeadSource.NAUKRI,
        websiteUrl: 'https://example.com',
        linkedinUrl: 'https://www.linkedin.com/in/candidate',
      },
      caller,
      { ipAddress: '127.0.0.1', userAgent: 'jest' },
    );

    expect(created.source).toBe(LeadSource.NAUKRI);
    expect(created.websiteUrl).toBe('https://example.com');
    expect(created.linkedinUrl).toBe('https://www.linkedin.com/in/candidate');

    const listed = await service.list(
      { source: LeadSource.NAUKRI, page: 1, limit: 20 },
      caller,
    );
    expect(leadRepository.findList).toHaveBeenCalledWith(
      expect.objectContaining({ source: LeadSource.NAUKRI }),
      orgScope,
    );
    expect(listed.data).toHaveLength(1);
    expect(listed.data[0].source).toBe(LeadSource.NAUKRI);
  });

  it('allows importing multiple partial leads without email or phone', async () => {
    const partialLead: LeadLean = {
      _id: leadId,
      firstName: null,
      lastName: null,
      email: null,
      phone: null,
      companyName: 'Prospect A',
      source: LeadSource.NAUKRI,
      websiteUrl: 'https://prospect-a.com',
      linkedinUrl: null,
      status: LeadStatus.NEW,
      priority: LeadPriority.MEDIUM,
      score: 0,
      ownerId: actorId,
      tags: [],
      notes: [],
      followUps: [],
      documents: [],
      deletedAt: null,
      createdBy: actorId,
      updatedBy: actorId,
      deletedBy: null,
    };
    leadRepository.create.mockResolvedValue(partialLead);

    const res = await service.importLeads(
      {
        leads: [
          {
            companyName: 'Prospect A',
            source: LeadSource.NAUKRI,
            websiteUrl: 'https://prospect-a.com',
          },
          {
            companyName: 'Prospect B',
            source: LeadSource.LINKEDIN,
            linkedinUrl: 'https://www.linkedin.com/company/prospect-b',
          },
        ],
      },
      caller,
      { ipAddress: '127.0.0.1', userAgent: 'jest' },
    );

    expect(res.successful).toBe(2);
    expect(res.failed).toBe(0);
    expect(leadRepository.checkDuplicate).not.toHaveBeenCalled();
  });

  it('rejects convertLead cleanly when creating a new contact from a partial lead missing required contact fields', async () => {
    const partialLead: LeadLean = {
      _id: leadId,
      firstName: null,
      lastName: null,
      email: null,
      phone: null,
      companyName: 'Partial Co',
      source: LeadSource.NAUKRI,
      status: LeadStatus.QUALIFIED,
      priority: LeadPriority.MEDIUM,
      score: 0,
      ownerId: actorId,
      tags: [],
      notes: [],
      followUps: [],
      documents: [],
      deletedAt: null,
      createdBy: actorId,
      updatedBy: actorId,
      deletedBy: null,
    };
    leadRepository.findById.mockResolvedValue(partialLead);
    userRepository.findById.mockResolvedValue(mockUserLean);

    await expect(
      service.convertLead(
        leadId,
        { companyMode: 'NONE', createContact: true, createDeal: false },
        caller,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_ERROR,
      statusCode: HttpStatus.BAD_REQUEST,
    });
  });
});
