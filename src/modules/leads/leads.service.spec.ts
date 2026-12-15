/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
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
import { ClientMetadata } from '../../common/types/client-metadata.type';
import { LeadSource } from './constants/lead-source.constant';
import { LeadStatus } from './constants/lead-status.constant';
import { FollowUpStatus, LeadPriority } from './constants/lead.constant';
import { CompanyIndustry } from '../companies/constants/company-industry.constant';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import { AuditAction } from '../audit-logs/constants/audit-log.constant';

describe('LeadsService', () => {
  let service: LeadsService;
  let leadRepository: jest.Mocked<LeadRepository>;
  let userRepository: jest.Mocked<UserRepository>;
  let auditLogsService: jest.Mocked<AuditLogsService>;
  let dataScopeService: jest.Mocked<DataScopeService>;
  let authorizationService: jest.Mocked<AuthorizationService>;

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
  const otherUserId = new Types.ObjectId();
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

  const clientMetadata: ClientMetadata = {
    ipAddress: '127.0.0.1',
    userAgent: 'jest-test-agent',
  };

  const mockLeadLean: LeadLean = {
    _id: leadId,
    firstName: 'Alice',
    lastName: 'Smith',
    email: 'alice@example.com',
    phone: '+1234567890',
    companyName: 'Acme Corp',
    jobTitle: 'VP Sales',
    source: LeadSource.WEBSITE,
    status: LeadStatus.NEW,
    priority: LeadPriority.MEDIUM,
    industry: null,
    alternatePhone: null,
    estimatedValue: null,
    address: null,
    nextFollowUpDate: null,
    description: null,
    score: 50,
    tags: ['hot', 'enterprise'],
    ownerId: ownerId,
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

  const mockUserLean: UserLean = {
    _id: ownerId,
    email: 'owner@example.com',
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
            findById: jest.fn(),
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
      ],
    }).compile();

    service = module.get<LeadsService>(LeadsService);
    leadRepository = module.get(LeadRepository);
    userRepository = module.get(UserRepository);
    auditLogsService = module.get(AuditLogsService);
    dataScopeService = module.get(DataScopeService);
    authorizationService = module.get(AuthorizationService);

    jest.clearAllMocks();
    dataScopeService.resolveCallerDataScope.mockResolvedValue(orgScope);
    authorizationService.hasPermission.mockResolvedValue(true);
  });

  describe('1. CRUD - Create Lead', () => {
    it('should create lead successfully and record audit log', async () => {
      leadRepository.checkDuplicate.mockResolvedValue(null);
      userRepository.findById.mockResolvedValue(mockUserLean);
      leadRepository.create.mockResolvedValue(mockLeadLean);

      const result = await service.create(
        {
          firstName: 'Alice',
          lastName: 'Smith',
          email: 'alice@example.com',
          phone: '+1234567890',
          source: LeadSource.WEBSITE,
          status: LeadStatus.NEW,
          score: 50,
          ownerId: ownerId.toString(),
        },
        caller,
        clientMetadata,
      );

      expect(result.id).toBe(leadId.toString());
      expect(result.email).toBe('alice@example.com');
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('should throw CONFLICT if duplicate email or phone exists', async () => {
      leadRepository.checkDuplicate.mockResolvedValue(mockLeadLean);

      await expect(
        service.create(
          {
            firstName: 'Alice',
            lastName: 'Smith',
            email: 'alice@example.com',
            phone: '+1234567890',
          },
          caller,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      });
    });

    it('should throw NOT_FOUND if assigned owner user does not exist', async () => {
      leadRepository.checkDuplicate.mockResolvedValue(null);
      userRepository.findById.mockResolvedValue(null);

      await expect(
        service.create(
          {
            firstName: 'Alice',
            lastName: 'Smith',
            email: 'alice@example.com',
            phone: '+1234567890',
            ownerId: ownerId.toString(),
          },
          caller,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
      });
    });

    it('should throw VALIDATION_ERROR if assigned owner user is inactive', async () => {
      leadRepository.checkDuplicate.mockResolvedValue(null);
      userRepository.findById.mockResolvedValue({
        ...mockUserLean,
        status: UserStatus.INACTIVE,
      });

      await expect(
        service.create(
          {
            firstName: 'Alice',
            lastName: 'Smith',
            email: 'alice@example.com',
            phone: '+1234567890',
            ownerId: ownerId.toString(),
          },
          caller,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('should auto-assign ownerId to caller on create when SELF scope omits ownerId', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      leadRepository.checkDuplicate.mockResolvedValue(null);
      userRepository.findById.mockResolvedValue({
        ...mockUserLean,
        _id: actorId,
      });
      leadRepository.create.mockImplementation((data) =>
        Promise.resolve({ ...mockLeadLean, ...data } as LeadLean),
      );

      const res = await service.create(
        {
          firstName: 'Self',
          lastName: 'Lead',
          email: 'self@example.com',
          phone: '+1999999999',
        },
        caller,
        clientMetadata,
      );

      expect(res.ownerId).toBe(actorId.toString());
    });

    it('should block creating a lead assigned to another user without leads.assign', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      authorizationService.hasPermission.mockResolvedValue(false);
      leadRepository.checkDuplicate.mockResolvedValue(null);

      await expect(
        service.create(
          {
            firstName: 'Blocked',
            lastName: 'Assign',
            email: 'blocked@example.com',
            phone: '+1888888888',
            ownerId: otherUserId.toString(),
          },
          caller,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });
  });

  describe('1. CRUD - Read & List', () => {
    it('should get lead by ID within scope', async () => {
      leadRepository.findById.mockResolvedValue(mockLeadLean);

      const result = await service.findById(leadId, caller);
      expect(result.id).toBe(leadId.toString());
      expect(result.firstName).toBe('Alice');
    });

    it('should throw NOT_FOUND if lead does not exist', async () => {
      leadRepository.findById.mockResolvedValue(null);

      await expect(service.findById(leadId, caller)).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
      });
    });

    it('should list leads intersecting resolved DataScope', async () => {
      leadRepository.findList.mockResolvedValue({
        data: [mockLeadLean],
        meta: {
          total: 1,
          page: 1,
          limit: 20,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const result = await service.list(
        {
          page: 1,
          limit: 20,
          search: 'Alice',
        },
        caller,
      );
      expect(result.data).toHaveLength(1);
      expect(result.meta.total).toBe(1);
      expect(leadRepository.findList).toHaveBeenCalledWith(
        { page: 1, limit: 20, search: 'Alice' },
        orgScope,
      );
    });
  });

  describe('1. CRUD - Update, Soft Delete & Restore', () => {
    it('should update lead and log audit event', async () => {
      leadRepository.findById.mockResolvedValue(mockLeadLean);
      const updatedLean = { ...mockLeadLean, firstName: 'Alicia' };
      leadRepository.updateById.mockResolvedValue(updatedLean);

      const result = await service.update(
        leadId,
        { firstName: 'Alicia' },
        caller,
        clientMetadata,
      );

      expect(result.firstName).toBe('Alicia');
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('should soft delete lead and log audit event', async () => {
      leadRepository.findById.mockResolvedValue(mockLeadLean);
      leadRepository.softDelete.mockResolvedValue({
        ...mockLeadLean,
        deletedAt: new Date(),
        deletedBy: actorId,
      });

      await service.softDelete(leadId, caller, clientMetadata);

      expect(leadRepository.softDelete).toHaveBeenCalledWith(
        leadId,
        actorId,
        mockSession,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('should restore soft-deleted lead within scope and log LEAD_RESTORED', async () => {
      leadRepository.findDeletedById.mockResolvedValue({
        ...mockLeadLean,
        deletedAt: new Date(),
        deletedBy: actorId,
      });
      leadRepository.restore.mockResolvedValue(mockLeadLean);

      const result = await service.restore(leadId, caller, clientMetadata);

      expect(result.id).toBe(leadId.toString());
      expect(leadRepository.restore).toHaveBeenCalledWith(
        leadId,
        actorId,
        mockSession,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.LEAD_RESTORED,
          targetId: leadId,
        }),
        mockSession,
      );
    });
  });

  describe('2 & 3. Lead Source & Status', () => {
    it('should update status and create status changed audit log', async () => {
      leadRepository.findById.mockResolvedValue(mockLeadLean);
      leadRepository.updateById.mockResolvedValue({
        ...mockLeadLean,
        status: LeadStatus.QUALIFIED,
      });

      const result = await service.updateStatus(
        leadId,
        LeadStatus.QUALIFIED,
        caller,
        clientMetadata,
      );

      expect(result.status).toBe(LeadStatus.QUALIFIED);
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });
  });

  describe('4 & 5. Assignment & Transfer', () => {
    const newOwnerId = ownerId;
    const newOwnerLean = {
      _id: newOwnerId,
      email: 'newowner@example.com',
      status: UserStatus.ACTIVE,
    } as unknown as UserLean;

    it('should assign owner successfully within scope', async () => {
      leadRepository.findById.mockResolvedValue(mockLeadLean);
      userRepository.findById.mockResolvedValue(newOwnerLean);
      leadRepository.updateById.mockResolvedValue({
        ...mockLeadLean,
        ownerId: newOwnerId,
      });

      const result = await service.assignOwner(
        leadId,
        newOwnerId,
        caller,
        clientMetadata,
      );

      expect(result.ownerId).toBe(newOwnerId.toString());
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('should transfer ownership with reason preserved in audit', async () => {
      leadRepository.findById.mockResolvedValue(mockLeadLean);
      userRepository.findById.mockResolvedValue(newOwnerLean);
      leadRepository.updateById.mockResolvedValue({
        ...mockLeadLean,
        ownerId: newOwnerId,
      });

      const result = await service.transferOwner(
        leadId,
        newOwnerId,
        'Territory reassignment',
        caller,
        clientMetadata,
      );

      expect(result.ownerId).toBe(newOwnerId.toString());
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });
  });

  describe('6. Lead Scoring', () => {
    it('should update lead score and create audit log', async () => {
      leadRepository.findById.mockResolvedValue(mockLeadLean);
      leadRepository.updateById.mockResolvedValue({
        ...mockLeadLean,
        score: 95,
      });

      const result = await service.updateScore(
        leadId,
        95,
        caller,
        clientMetadata,
      );

      expect(result.score).toBe(95);
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });
  });

  describe('7. Tags', () => {
    it('should deduplicate tags when updating lead', async () => {
      leadRepository.findById.mockResolvedValue(mockLeadLean);
      leadRepository.updateById.mockImplementation((_id, data) => {
        const updateData = data as { tags?: string[] };
        return Promise.resolve({
          ...mockLeadLean,
          tags: updateData.tags ?? [],
        });
      });

      const result = await service.update(
        leadId,
        { tags: ['vip', 'vip', 'priority', 'vip'] },
        caller,
        clientMetadata,
      );

      expect(result.tags).toEqual(['vip', 'priority']);
    });
  });

  describe('8. Notes', () => {
    const noteId = new Types.ObjectId();

    it('should add note to lead and create audit log', async () => {
      leadRepository.findById.mockResolvedValue(mockLeadLean);
      leadRepository.addNote.mockResolvedValue({
        ...mockLeadLean,
        notes: [
          {
            _id: noteId,
            content: 'Discussed Q4 roadmap',
            createdBy: actorId,
            deletedAt: null,
            deletedBy: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      });

      const result = await service.addNote(
        leadId,
        { content: 'Discussed Q4 roadmap' },
        caller,
        clientMetadata,
      );

      expect(result.notes).toHaveLength(1);
      expect(result.notes[0].content).toBe('Discussed Q4 roadmap');
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('should delete note from lead', async () => {
      const leadWithNote: LeadLean = {
        ...mockLeadLean,
        notes: [
          {
            _id: noteId,
            content: 'Old note',
            createdBy: actorId,
            deletedAt: null,
            deletedBy: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      };

      leadRepository.findById.mockResolvedValue(leadWithNote);
      leadRepository.deleteNote.mockResolvedValue({
        ...mockLeadLean,
        notes: [],
      });

      const result = await service.deleteNote(
        leadId,
        noteId,
        caller,
        clientMetadata,
      );

      expect(result.notes).toHaveLength(0);
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });
  });

  describe('9. Follow-ups', () => {
    const followUpId = new Types.ObjectId();

    it('should schedule follow-up and validate assigned user', async () => {
      leadRepository.findById.mockResolvedValue(mockLeadLean);
      userRepository.findById.mockResolvedValue(mockUserLean);
      leadRepository.addFollowUp.mockResolvedValue({
        ...mockLeadLean,
        followUps: [
          {
            _id: followUpId,
            scheduledAt: new Date(),
            assignedTo: ownerId,
            status: FollowUpStatus.PENDING,
            notes: 'Contract review call',
            createdBy: actorId,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      });

      const result = await service.addFollowUp(
        leadId,
        {
          scheduledAt: new Date(),
          assignedTo: ownerId.toString(),
          notes: 'Contract review call',
        },
        caller,
        clientMetadata,
      );

      expect(result.followUps).toHaveLength(1);
      expect(result.followUps[0].notes).toBe('Contract review call');
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('should update follow-up status to completed', async () => {
      const leadWithFU: LeadLean = {
        ...mockLeadLean,
        followUps: [
          {
            _id: followUpId,
            scheduledAt: new Date(),
            assignedTo: ownerId,
            status: FollowUpStatus.PENDING,
            notes: 'Contract review call',
            createdBy: actorId,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      };

      leadRepository.findById.mockResolvedValue(leadWithFU);
      leadRepository.updateFollowUp.mockResolvedValue({
        ...mockLeadLean,
        followUps: [
          {
            ...leadWithFU.followUps[0],
            status: FollowUpStatus.COMPLETED,
          },
        ],
      });

      const result = await service.updateFollowUp(
        leadId,
        followUpId,
        { status: FollowUpStatus.COMPLETED },
        caller,
        clientMetadata,
      );

      expect(result.followUps[0].status).toBe(FollowUpStatus.COMPLETED);
    });
  });

  describe('10. Documents', () => {
    const documentId = new Types.ObjectId();

    it('should add document metadata reference to lead', async () => {
      leadRepository.findById.mockResolvedValue(mockLeadLean);
      leadRepository.addDocument.mockResolvedValue({
        ...mockLeadLean,
        documents: [
          {
            _id: documentId,
            fileName: 'agreement.pdf',
            fileUrl: 'https://storage.example.com/agreement.pdf',
            fileType: 'application/pdf',
            fileSize: 1024,
            uploadedBy: actorId,
            uploadedAt: new Date(),
            deletedAt: null,
            deletedBy: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      });

      const result = await service.addDocument(
        leadId,
        {
          fileName: 'agreement.pdf',
          fileUrl: 'https://storage.example.com/agreement.pdf',
        },
        caller,
        clientMetadata,
      );

      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].fileName).toBe('agreement.pdf');
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('should delete document metadata reference from lead', async () => {
      const leadWithDoc: LeadLean = {
        ...mockLeadLean,
        documents: [
          {
            _id: documentId,
            fileName: 'agreement.pdf',
            fileUrl: 'https://storage.example.com/agreement.pdf',
            uploadedBy: actorId,
            uploadedAt: new Date(),
            deletedAt: null,
            deletedBy: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      };

      leadRepository.findById.mockResolvedValue(leadWithDoc);
      leadRepository.deleteDocument.mockResolvedValue({
        ...mockLeadLean,
        documents: [],
      });

      const result = await service.deleteDocument(
        leadId,
        documentId,
        caller,
        clientMetadata,
      );

      expect(result.documents).toHaveLength(0);
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });
  });

  describe('11 & 12. Import & Export', () => {
    it('should import leads batch, skipping or erroring invalid/duplicate items safely', async () => {
      leadRepository.checkDuplicate
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(mockLeadLean);
      leadRepository.create.mockResolvedValue(mockLeadLean);

      const importResult = await service.importLeads(
        {
          leads: [
            {
              firstName: 'Lead1',
              lastName: 'User',
              email: 'lead1@example.com',
              phone: '+1111111111',
            },
            {
              firstName: 'Lead2',
              lastName: 'User',
              email: 'lead2@example.com',
              phone: '+2222222222',
            },
          ],
        },
        caller,
        clientMetadata,
      );

      expect(importResult.total).toBe(2);
      expect(importResult.successful).toBe(1);
      expect(importResult.failed).toBe(1);
      expect(importResult.errors[0].row).toBe(2);
    });

    it('should export leads matching query filters with scope enforcement and audit log', async () => {
      leadRepository.findForExport.mockResolvedValue([mockLeadLean]);

      const result = await service.exportLeads(
        { status: LeadStatus.NEW },
        caller,
        clientMetadata,
      );
      expect(result).toHaveLength(1);
      expect(result[0].email).toBe('alice@example.com');
      expect(leadRepository.findForExport).toHaveBeenCalledWith(
        { status: LeadStatus.NEW },
        orgScope,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.LEAD_EXPORTED,
        }),
      );
    });
  });

  describe('13. Bulk Assignment', () => {
    it('should bulk assign scoped leads to active authorized owner', async () => {
      const id1 = new Types.ObjectId();
      const id2 = new Types.ObjectId();
      userRepository.findById.mockResolvedValue(mockUserLean);
      leadRepository.findByIds.mockResolvedValue([
        { ...mockLeadLean, _id: id1 },
        { ...mockLeadLean, _id: id2 },
      ]);
      leadRepository.bulkAssign.mockResolvedValue(2);

      const leadIds = [id1.toString(), id2.toString()];

      const result = await service.bulkAssign(
        { leadIds, ownerId: ownerId.toString() },
        caller,
        clientMetadata,
      );

      expect(result.assignedCount).toBe(2);
      expect(auditLogsService.createAuditLog).toHaveBeenCalledTimes(2);
    });
  });

  describe('14. Duplicate Detection', () => {
    it('should return isDuplicate: true with details when matching lead is inside scope', async () => {
      leadRepository.checkDuplicate.mockResolvedValue(mockLeadLean);

      const res = await service.checkDuplicate(
        { email: 'alice@example.com' },
        caller,
      );
      expect(res.isDuplicate).toBe(true);
      expect(res.duplicate?.email).toBe('alice@example.com');
    });

    it('should redact duplicate payload when matching lead belongs to another rep outside scope', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      leadRepository.checkDuplicate.mockResolvedValue({
        ...mockLeadLean,
        ownerId: otherUserId,
      });

      const res = await service.checkDuplicate(
        { email: 'alice@example.com' },
        caller,
      );
      expect(res.isDuplicate).toBe(true);
      expect(res.duplicate).toBeNull();
      expect(res.outsideScope).toBe(true);
    });

    it('should return isDuplicate: false when no duplicate found', async () => {
      leadRepository.checkDuplicate.mockResolvedValue(null);

      const res = await service.checkDuplicate(
        { email: 'unique@example.com' },
        caller,
      );
      expect(res.isDuplicate).toBe(false);
      expect(res.duplicate).toBeNull();
    });
  });

  describe('15. Activity Timeline', () => {
    it('should return timeline events from audit logs for scoped lead', async () => {
      leadRepository.findById.mockResolvedValue(mockLeadLean);
      auditLogsService.findByTarget.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          action: 'LEAD_CREATED',
          targetId: leadId,
          targetModel: 'Lead',
          actorId,
          details: { email: 'alice@example.com' },
          createdAt: new Date(),
        } as unknown as import('../audit-logs/schemas/audit-log.schema').AuditLogDocument,
      ]);

      const timeline = await service.getTimeline(leadId, caller);
      expect(timeline).toHaveLength(1);
      expect(timeline[0]?.action).toBe('LEAD_CREATED');
    });
  });

  describe('16. Enterprise RBAC Data-Scope & IDOR Security Boundaries', () => {
    it('Scenario 1: Sales Executive (SELF) cannot view another executive lead (IDOR blocked)', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      leadRepository.findById.mockResolvedValue({
        ...mockLeadLean,
        ownerId: otherUserId,
      });

      await expect(service.findById(leadId, caller)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('Scenario 1b/12: Sales Executive cannot update, softDelete, restore, addNote, or view timeline of out-of-scope lead', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      const foreignLead = { ...mockLeadLean, ownerId: otherUserId };
      leadRepository.findById.mockResolvedValue(foreignLead);
      leadRepository.findDeletedById.mockResolvedValue({
        ...foreignLead,
        deletedAt: new Date(),
      });

      await expect(
        service.update(leadId, { firstName: 'Hack' }, caller, clientMetadata),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(
        service.softDelete(leadId, caller, clientMetadata),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(
        service.restore(leadId, caller, clientMetadata),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(
        service.addNote(
          leadId,
          { content: 'Injected' },
          caller,
          clientMetadata,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
      await expect(service.getTimeline(leadId, caller)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
    });

    it('Scenario 3 & 4: Sales Manager (TEAM) can access subordinate lead but blocked from another manager team lead', async () => {
      const subId = new Types.ObjectId();
      const otherMgrExecId = new Types.ObjectId();
      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'TEAM',
        ownerIds: [actorId, subId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });

      leadRepository.findById.mockResolvedValueOnce({
        ...mockLeadLean,
        ownerId: subId,
      });
      const teamLead = await service.findById(leadId, caller);
      expect(teamLead.ownerId).toBe(subId.toString());

      leadRepository.findById.mockResolvedValueOnce({
        ...mockLeadLean,
        ownerId: otherMgrExecId,
      });
      await expect(service.findById(leadId, caller)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
    });

    it('Scenario 5: Sales Manager cannot assign, transfer, or bulkAssign across teams', async () => {
      const subId = new Types.ObjectId();
      const outsideTeamExecId = new Types.ObjectId();
      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'TEAM',
        ownerIds: [actorId, subId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      leadRepository.findById.mockResolvedValue({
        ...mockLeadLean,
        ownerId: subId,
      });
      userRepository.findById.mockResolvedValue({
        ...mockUserLean,
        _id: outsideTeamExecId,
      });

      await expect(
        service.assignOwner(leadId, outsideTeamExecId, caller, clientMetadata),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

      await expect(
        service.transferOwner(
          leadId,
          outsideTeamExecId,
          'cross-team attempt',
          caller,
          clientMetadata,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

      leadRepository.findByIds.mockResolvedValue([
        { ...mockLeadLean, ownerId: subId },
        {
          ...mockLeadLean,
          _id: new Types.ObjectId(),
          ownerId: outsideTeamExecId,
        },
      ]);
      userRepository.findById.mockResolvedValue({
        ...mockUserLean,
        _id: subId,
      });

      await expect(
        service.bulkAssign(
          {
            leadIds: [leadId.toString(), new Types.ObjectId().toString()],
            ownerId: subId.toString(),
          },
          caller,
          clientMetadata,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });
    });

    it('Scenario 6 & 13: Sales Head (SALES_DEPARTMENT) accesses Sales Dept leads but is blocked from non-Sales department leads', async () => {
      const salesRepId = new Types.ObjectId();
      const engineeringUserId = new Types.ObjectId();

      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'SALES_DEPARTMENT',
        ownerIds: [actorId, salesRepId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });

      leadRepository.findById.mockResolvedValueOnce({
        ...mockLeadLean,
        ownerId: salesRepId,
      });
      const deptLead = await service.findById(leadId, caller);
      expect(deptLead.id).toBe(leadId.toString());

      leadRepository.findById.mockResolvedValueOnce({
        ...mockLeadLean,
        ownerId: engineeringUserId,
      });
      await expect(service.findById(leadId, caller)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
    });

    it('should create lead with extended classification, address, follow-up, and initial note fields', async () => {
      leadRepository.checkDuplicate.mockResolvedValue(null);
      userRepository.findById.mockResolvedValue(mockUserLean);
      leadRepository.create.mockImplementation((data) =>
        Promise.resolve({ _id: leadId, ...data } as LeadLean),
      );

      const followUpDate = new Date('2026-12-05T10:00:00.000Z');
      const res = await service.create(
        {
          firstName: 'Rahul',
          lastName: 'Sharma',
          email: 'rahul.sharma@company.com',
          phone: '+919876543210',
          alternatePhone: '+919876500000',
          companyName: 'TechNova India',
          jobTitle: 'Manager',
          industry: CompanyIndustry.TECHNOLOGY,
          source: LeadSource.WEBSITE,
          status: LeadStatus.NEW,
          priority: LeadPriority.HIGH,
          estimatedValue: 50000,
          address: {
            street: 'MG Road',
            city: 'Bengaluru',
            state: 'Karnataka',
            country: 'India',
            postalCode: '560001',
          },
          nextFollowUpDate: followUpDate,
          description: 'Interested in annual CRM + HRMS bundle',
          ownerId: ownerId.toString(),
        },
        caller,
        clientMetadata,
      );

      expect(res.industry).toBe(CompanyIndustry.TECHNOLOGY);
      expect(res.alternatePhone).toBe('+919876500000');
      expect(res.priority).toBe(LeadPriority.HIGH);
      expect(res.estimatedValue).toBe(50000);
      expect(res.address?.city).toBe('Bengaluru');
      expect(res.notes).toHaveLength(1);
      expect(res.notes[0].content).toBe(
        'Interested in annual CRM + HRMS bundle',
      );
      expect(res.followUps).toHaveLength(1);
      expect(res.followUps[0].scheduledAt).toEqual(followUpDate);
      expect(res.followUps[0].assignedTo).toBe(ownerId.toString());
    });

    it('should verify all Lead & Sales permission keys are defined', () => {
      expect(PermissionKeys.LEADS_VIEW).toBe('leads.view');
      expect(PermissionKeys.LEADS_CREATE).toBe('leads.create');
      expect(PermissionKeys.LEADS_EDIT).toBe('leads.edit');
      expect(PermissionKeys.LEADS_DELETE).toBe('leads.delete');
      expect(PermissionKeys.LEADS_ASSIGN).toBe('leads.assign');
      expect(PermissionKeys.LEADS_TRANSFER).toBe('leads.transfer');
      expect(PermissionKeys.LEADS_BULK_ASSIGN).toBe('leads.bulk_assign');
      expect(PermissionKeys.LEADS_IMPORT).toBe('leads.import');
      expect(PermissionKeys.LEADS_EXPORT).toBe('leads.export');
      expect(PermissionKeys.LEADS_RESTORE).toBe('leads.restore');
      expect(PermissionKeys.SALES_REPORTS_VIEW).toBe('sales.reports.view');
      expect(PermissionKeys.SALES_PERFORMANCE_VIEW).toBe(
        'sales.performance.view',
      );
      expect(PermissionKeys.SALES_TARGETS_VIEW).toBe('sales.targets.view');
      expect(PermissionKeys.SALES_TARGETS_MANAGE).toBe('sales.targets.manage');
    });

    it('Phase 1.6: create() redacts out-of-scope duplicate lead ID and PII from conflict details', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValueOnce({
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      leadRepository.checkDuplicate.mockResolvedValueOnce({
        ...mockLeadLean,
        ownerId: otherUserId,
        createdBy: otherUserId,
        email: 'secret@other-rep.com',
      });

      let caught: unknown;
      try {
        await service.create(
          {
            firstName: 'Secret',
            lastName: 'Prospect',
            email: 'secret@other-rep.com',
            phone: '+1234567890',
          },
          caller,
          clientMetadata,
        );
      } catch (err) {
        caught = err;
      }

      expect(caught).toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      });
      const details = (caught as { details?: Record<string, unknown> }).details;
      expect(details?.duplicateId).toBeUndefined();
      expect(details?.email).toBeUndefined();
      expect(details?.phone).toBeUndefined();
    });

    it('F-10: masks estimatedValue in findById when canViewFinancial is false', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValueOnce({
        scopeLevel: 'ORGANIZATION',
        isOrganizationUnrestricted: true,
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: false,
        canAccessHRData: true,
      });
      leadRepository.findById.mockResolvedValueOnce({
        ...mockLeadLean,
        estimatedValue: 250000,
      });

      const res = await service.findById(leadId, caller);
      expect(res.estimatedValue).toBeNull();
    });

    it('P3.11: rejects deletedOnly listing when caller lacks leads.restore permission', async () => {
      authorizationService.hasPermission.mockResolvedValueOnce(false);

      await expect(
        service.list({ page: 1, limit: 20, deletedOnly: true }, caller),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
      expect(leadRepository.findList).not.toHaveBeenCalled();
    });

    it('P3.11: forwards deletedOnly=true and maps deletedAt when caller holds leads.restore', async () => {
      const deletedTimestamp = new Date('2026-12-01T10:00:00.000Z');
      authorizationService.hasPermission.mockResolvedValueOnce(true);
      leadRepository.findList.mockResolvedValueOnce({
        data: [
          {
            ...mockLeadLean,
            deletedAt: deletedTimestamp,
            deletedBy: actorId,
          },
        ],
        meta: {
          total: 1,
          page: 1,
          limit: 20,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const res = await service.list(
        { page: 1, limit: 20, deletedOnly: true },
        caller,
      );

      expect(leadRepository.findList).toHaveBeenCalledWith(
        expect.objectContaining({ deletedOnly: true }),
        orgScope,
      );
      expect(res.data[0].deletedAt).toEqual(deletedTimestamp);
      expect(res.data[0].deletedBy).toBe(actorId.toHexString());
    });

    it('rejects lead restore with 409 CONFLICT when another active lead holds the same email or phone', async () => {
      leadRepository.findDeletedById.mockResolvedValueOnce({
        ...mockLeadLean,
        deletedAt: new Date(),
        deletedBy: actorId,
      });
      leadRepository.checkDuplicate.mockResolvedValueOnce({
        ...mockLeadLean,
        _id: new Types.ObjectId(),
      });

      await expect(
        service.restore(leadId, caller, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });
      expect(leadRepository.restore).not.toHaveBeenCalled();
    });
  });
});
