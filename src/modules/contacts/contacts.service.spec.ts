/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { ContactsService } from './contacts.service';
import {
  ContactRepository,
  ContactLean,
} from './repositories/contact.repository';
import {
  CompanyRepository,
  CompanyLean,
} from '../companies/repositories/company.repository';
import {
  UserRepository,
  UserLean,
} from '../users/repositories/user.repository';
import { RoleRepository } from '../roles/repositories/role.repository';
import { RoleLean } from '../roles/types/role.repository.types';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuditAction } from '../audit-logs/constants/audit-log.constant';
import { StorageService } from '../storage/storage.service';
import { RedisService } from '../../common/redis/redis.service';
import { DataScopeService } from '../dashboard/services/data-scope.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { Lead } from '../leads/schemas/lead.schema';
import { Deal } from '../deals/schemas/deal.schema';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import {
  CONTACT_MAX_DOCUMENTS,
  CONTACT_MAX_NOTES,
} from './constants/contact.constant';
import type { AuthenticatedUser } from '../auth/types/auth-request.type';
import {
  CrmActivityLean,
  CrmActivityRepository,
} from '../../common/repositories/crm-activity.repository';
import { ActivityEntityType } from '../../common/schemas/crm-activity.schema';
import { FailedStorageOperation } from '../storage/schemas/failed-storage-operation.schema';
import { ContactStatus } from './constants/contact-status.constant';
import { DecisionRole } from './constants/decision-role.constant';
import { UserStatus } from '../users/constants/user-status.constant';
import { ErrorCode } from '../../common/errors/error-codes';
import { ClientMetadata } from '../../common/types/client-metadata.type';
import { SystemRole } from '../roles/constants/role.constant';

describe('ContactsService', () => {
  let service: ContactsService;
  let contactRepository: jest.Mocked<ContactRepository>;
  let companyRepository: jest.Mocked<CompanyRepository>;
  let userRepository: jest.Mocked<UserRepository>;
  let roleRepository: jest.Mocked<RoleRepository>;
  let auditLogsService: jest.Mocked<AuditLogsService>;
  let storageService: jest.Mocked<StorageService>;
  let redisService: jest.Mocked<RedisService>;
  let dataScopeService: jest.Mocked<DataScopeService>;
  let authorizationService: jest.Mocked<AuthorizationService>;
  let crmActivityRepository: jest.Mocked<CrmActivityRepository>;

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
  const companyId = new Types.ObjectId();
  const contactId = new Types.ObjectId();

  const clientMetadata: ClientMetadata = {
    ipAddress: '127.0.0.1',
    userAgent: 'jest-test-agent',
  };

  const mockContactLean: ContactLean = {
    _id: contactId,
    firstName: 'Sarah',
    lastName: 'Connor',
    email: 'sarah.connor@cyberdyne.com',
    phone: '+1-555-0199',
    mobilePhone: '+1-555-0198',
    workPhone: '+1-555-0100',
    additionalPhones: [],
    alternateEmail: 'sarah.personal@gmail.com',
    additionalEmails: [],
    companyId: companyId,
    jobTitle: 'Chief of Security',
    department: 'Operations',
    isPrimaryContact: true,
    decisionRole: DecisionRole.DECISION_MAKER,
    address: {},
    socialLinks: {},
    ownerId: ownerId,
    leadId: null,
    status: ContactStatus.ACTIVE,
    tags: ['vip'],
    notes: [],
    documents: [],
    deletedAt: null,
    createdBy: actorId,
    updatedBy: actorId,
    deletedBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ContactsService,
        {
          provide: ContactRepository,
          useValue: {
            create: jest.fn(),
            findById: jest.fn(),
            findList: jest.fn(),
            findForExport: jest.fn(),
            updateById: jest.fn(),
            softDelete: jest.fn(),
            findByEmail: jest.fn(),
            checkDuplicate: jest.fn(),
            checkEmailCollision: jest.fn(),
            transferCompanyAndPrimary: jest.fn(),
            unsetPrimaryContactForCompany: jest.fn(),
            unlinkCompany: jest.fn(),
            addNote: jest.fn(),
            deleteNote: jest.fn(),
            softDeleteNote: jest.fn(),
            addDocument: jest.fn(),
            findDocumentById: jest.fn(),
            deleteDocument: jest.fn(),
          },
        },
        {
          provide: CompanyRepository,
          useValue: {
            findById: jest.fn(),
            findByIdIncludingDeleted: jest.fn(),
            findByIds: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: UserRepository,
          useValue: {
            findById: jest.fn(),
            findByIds: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: RoleRepository,
          useValue: {
            findActiveByIds: jest.fn(),
          },
        },
        {
          provide: AuditLogsService,
          useValue: {
            createAuditLog: jest.fn(),
          },
        },
        {
          provide: StorageService,
          useValue: {
            uploadFile: jest.fn(),
            getPresignedUploadUrl: jest.fn(),
            getPresignedDownloadUrl: jest.fn(),
            getSignedDownloadUrl: jest.fn(),
            deleteFile: jest.fn(),
          },
        },
        {
          provide: RedisService,
          useValue: {
            get: jest.fn(),
            set: jest.fn(),
            del: jest.fn(),
          },
        },
        {
          provide: CrmActivityRepository,
          useValue: {
            create: jest.fn(),
            findById: jest.fn(),
            findTimeline: jest.fn(),
            updateById: jest.fn(),
            softDelete: jest.fn(),
          },
        },
        {
          provide: DataScopeService,
          useValue: {
            resolveCallerDataScope: jest.fn().mockResolvedValue({
              scopeLevel: 'ORGANIZATION',
              ownerIds: [actorId, ownerId],
              callerUserId: actorId,
              canViewFinancial: true,
              canAccessHRData: false,
            }),
            resolveScopedAssigneeSummaries: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: AuthorizationService,
          useValue: {
            hasPermission: jest.fn().mockResolvedValue(true),
            hasAnyPermission: jest.fn().mockResolvedValue(true),
          },
        },
        {
          provide: getModelToken(FailedStorageOperation.name),
          useValue: {
            create: jest.fn(),
          },
        },
        {
          provide: getModelToken(Lead.name),
          useValue: {
            find: jest.fn().mockReturnValue({
              select: () => ({
                sort: () => ({
                  limit: () => ({
                    lean: () => ({ exec: jest.fn().mockResolvedValue([]) }),
                  }),
                }),
              }),
            }),
          },
        },
        {
          provide: getModelToken(Deal.name),
          useValue: {
            find: jest.fn().mockReturnValue({
              select: () => ({
                sort: () => ({
                  limit: () => ({
                    lean: () => ({ exec: jest.fn().mockResolvedValue([]) }),
                  }),
                }),
              }),
            }),
          },
        },
        {
          provide: getConnectionToken(),
          useValue: mockConnection,
        },
      ],
    }).compile();

    service = module.get<ContactsService>(ContactsService);
    contactRepository = module.get(ContactRepository);
    companyRepository = module.get(CompanyRepository);
    userRepository = module.get(UserRepository);
    roleRepository = module.get(RoleRepository);
    auditLogsService = module.get(AuditLogsService);
    storageService = module.get(StorageService);
    redisService = module.get(RedisService);
    dataScopeService = module.get(DataScopeService);
    authorizationService = module.get(AuthorizationService);
    crmActivityRepository = module.get(CrmActivityRepository);

    jest.clearAllMocks();
    dataScopeService.resolveCallerDataScope.mockResolvedValue({
      scopeLevel: 'ORGANIZATION',
      ownerIds: [actorId, ownerId],
      callerUserId: actorId,
      canViewFinancial: true,
      canAccessHRData: false,
    });
    authorizationService.hasPermission.mockResolvedValue(true);
    authorizationService.hasAnyPermission.mockResolvedValue(true);
  });

  describe('create contact', () => {
    it('creates contact successfully with company linkage', async () => {
      userRepository.findById.mockResolvedValue({
        _id: ownerId,
        status: UserStatus.ACTIVE,
      } as unknown as UserLean);
      companyRepository.findById.mockResolvedValue({
        _id: companyId,
        deletedAt: null,
      } as unknown as CompanyLean);
      contactRepository.checkEmailCollision.mockResolvedValue(null);
      contactRepository.checkDuplicate.mockResolvedValue(null);
      contactRepository.create.mockResolvedValue(mockContactLean);

      const dto = {
        firstName: 'Sarah',
        lastName: 'Connor',
        email: 'SARAH.CONNOR@CYBERDYNE.COM',
        phone: '+1-555-0199',
        companyId: companyId.toString(),
        ownerId: ownerId.toString(),
      };

      const result = await service.create(dto, actorId, clientMetadata);
      expect(result.id).toBe(contactId.toString());
      expect(contactRepository.create).toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
      expect(redisService.del).toHaveBeenCalled();
    });

    it('rejects duplicate contact when email matches an active contact', async () => {
      contactRepository.checkEmailCollision.mockResolvedValue(mockContactLean);

      const dto = {
        firstName: 'Duplicate',
        lastName: 'Contact',
        email: 'sarah.connor@cyberdyne.com',
        phone: '+1-555-9999',
      };

      await expect(
        service.create(dto, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      });
    });
  });

  describe('primary contact and company transfer', () => {
    it('calls transferCompanyAndPrimary inside transaction when linking company', async () => {
      const newCompanyId = new Types.ObjectId();
      contactRepository.findById.mockResolvedValue(mockContactLean);
      companyRepository.findById.mockResolvedValue({
        _id: newCompanyId,
        deletedAt: null,
      } as unknown as CompanyLean);
      contactRepository.transferCompanyAndPrimary.mockResolvedValue({
        ...mockContactLean,
        companyId: newCompanyId,
        isPrimaryContact: true,
      });

      const result = await service.linkCompany(
        contactId,
        {
          companyId: newCompanyId.toString(),
          isPrimaryContact: true,
        },
        actorId,
        clientMetadata,
      );

      expect(contactRepository.transferCompanyAndPrimary).toHaveBeenCalledWith(
        contactId,
        expect.any(Types.ObjectId),
        true,
        undefined,
        undefined,
        actorId,
        mockSession,
      );
      expect(result.companyId).toBe(newCompanyId.toString());
    });

    it('unlinks company atomically', async () => {
      contactRepository.findById.mockResolvedValue(mockContactLean);
      contactRepository.unlinkCompany.mockResolvedValue({
        ...mockContactLean,
        companyId: null,
        isPrimaryContact: false,
      });

      const result = await service.unlinkCompany(
        contactId,
        actorId,
        clientMetadata,
      );
      expect(result.companyId).toBeNull();
      expect(contactRepository.unlinkCompany).toHaveBeenCalledWith(
        contactId,
        actorId,
        mockSession,
      );
    });
  });

  describe('notes limits', () => {
    it('throws VALIDATION_ERROR when contact already has 100 notes', async () => {
      const hundredNotes = Array.from({ length: 100 }, (_, i) => ({
        _id: new Types.ObjectId(),
        content: `Note ${i}`,
        createdBy: actorId,
        createdAt: new Date(),
        updatedAt: new Date(),
      }));

      contactRepository.findById.mockResolvedValue({
        ...mockContactLean,
        notes: hundredNotes as unknown as NonNullable<ContactLean['notes']>,
      });

      await expect(
        service.addNote(
          contactId,
          { content: 'Exceeding note' },
          actorId,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });
  });

  describe('activity authorization', () => {
    const activityId = new Types.ObjectId();
    const otherUserId = new Types.ObjectId();

    it('allows author to update activity', async () => {
      contactRepository.findById.mockResolvedValue(mockContactLean);
      crmActivityRepository.findById.mockResolvedValue({
        _id: activityId,
        entityType: ActivityEntityType.CONTACT,
        entityId: contactId,
        performedBy: actorId,
      } as unknown as CrmActivityLean);
      userRepository.findById.mockResolvedValue({
        _id: actorId,
        roleIds: [],
      } as unknown as UserLean);
      crmActivityRepository.updateById.mockResolvedValue({
        _id: activityId,
        subject: 'Updated subject',
      } as unknown as CrmActivityLean);

      const result = await service.updateActivity(
        contactId,
        activityId,
        { subject: 'Updated subject' },
        actorId,
      );

      expect(result.subject).toBe('Updated subject');
    });

    it('allows admin to delete another user activity', async () => {
      contactRepository.findById.mockResolvedValue(mockContactLean);
      crmActivityRepository.findById.mockResolvedValue({
        _id: activityId,
        entityType: ActivityEntityType.CONTACT,
        entityId: contactId,
        performedBy: otherUserId,
      } as unknown as CrmActivityLean);
      const adminRoleId = new Types.ObjectId();
      userRepository.findById.mockResolvedValue({
        _id: actorId,
        roleIds: [adminRoleId],
      } as unknown as UserLean);
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: adminRoleId, key: SystemRole.ADMIN },
      ] as unknown as RoleLean[]);

      await expect(
        service.deleteActivity(contactId, activityId, actorId),
      ).resolves.not.toThrow();

      expect(crmActivityRepository.softDelete).toHaveBeenCalledWith(
        activityId,
        actorId,
      );
    });

    it('rejects non-author non-admin from updating activity', async () => {
      contactRepository.findById.mockResolvedValue(mockContactLean);
      crmActivityRepository.findById.mockResolvedValue({
        _id: activityId,
        entityType: ActivityEntityType.CONTACT,
        entityId: contactId,
        performedBy: otherUserId,
      } as unknown as CrmActivityLean);
      userRepository.findById.mockResolvedValue({
        _id: actorId,
        roleIds: [],
      } as unknown as UserLean);

      await expect(
        service.updateActivity(
          contactId,
          activityId,
          { subject: 'Malicious update' },
          actorId,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
    });
  });

  describe('Module 5.6 enterprise RBAC, DataScope & Bug fixes', () => {
    const execUser: AuthenticatedUser = {
      userId: actorId,
      roleIds: [new Types.ObjectId()],
      sessionId: new Types.ObjectId(),
    };
    const otherExecId = new Types.ObjectId();

    it('Bug 1: create() with isPrimaryContact=true unsets existing primary inside transaction and retries conflict', async () => {
      userRepository.findById.mockResolvedValue({
        _id: ownerId,
        status: UserStatus.ACTIVE,
      } as unknown as UserLean);
      companyRepository.findById.mockResolvedValue({
        _id: companyId,
        name: 'Cyberdyne',
        deletedAt: null,
      } as unknown as CompanyLean);
      contactRepository.checkEmailCollision.mockResolvedValue(null);
      contactRepository.checkDuplicate.mockResolvedValue(null);
      contactRepository.unsetPrimaryContactForCompany
        .mockRejectedValueOnce({ code: 112, message: 'WriteConflict' })
        .mockResolvedValueOnce(1);
      contactRepository.create.mockResolvedValue(mockContactLean);

      const res = await service.create(
        {
          firstName: 'Sarah',
          lastName: 'Connor',
          email: 'sarah.connor@cyberdyne.com',
          phone: '+1-555-0199',
          companyId: companyId.toString(),
          isPrimaryContact: true,
        },
        execUser,
        clientMetadata,
      );

      expect(res.id).toBe(contactId.toString());
      expect(
        contactRepository.unsetPrimaryContactForCompany,
      ).toHaveBeenCalledWith(expect.any(Types.ObjectId), actorId, mockSession);
      expect(
        contactRepository.unsetPrimaryContactForCompany,
      ).toHaveBeenCalledTimes(2);
    });

    it('Bug 1: update() setting isPrimaryContact=true runs atomically inside transaction', async () => {
      const existingNonPrimary = {
        ...mockContactLean,
        isPrimaryContact: false,
      };
      contactRepository.findById.mockResolvedValue(existingNonPrimary);
      companyRepository.findById.mockResolvedValue({
        _id: companyId,
        name: 'Cyberdyne',
        deletedAt: null,
      } as unknown as CompanyLean);
      contactRepository.checkDuplicate.mockResolvedValue(null);
      contactRepository.updateById.mockResolvedValue({
        ...existingNonPrimary,
        isPrimaryContact: true,
      });

      const res = await service.update(
        contactId,
        { isPrimaryContact: true },
        execUser,
        clientMetadata,
      );

      expect(res.isPrimaryContact).toBe(true);
      expect(
        contactRepository.unsetPrimaryContactForCompany,
      ).toHaveBeenCalledWith(companyId, actorId, mockSession, contactId);
      expect(contactRepository.updateById).toHaveBeenCalledWith(
        contactId,
        expect.objectContaining({ isPrimaryContact: true }),
        mockSession,
      );
    });

    it('enforces SELF scope on getById including Redis v2 cached entries and blocks IDOR ownerId escalation', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      redisService.get.mockResolvedValue(
        JSON.stringify({
          _v: 2,
          contact: {
            ...mockContactLean,
            ownerId: otherExecId,
            createdBy: otherExecId,
          },
          company: null,
          owner: null,
        }),
      );

      await expect(service.getById(contactId, execUser)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });

      authorizationService.hasPermission.mockImplementation(
        (_roleIds: Types.ObjectId | Types.ObjectId[], perm: string) =>
          Promise.resolve(perm !== PermissionKeys.CONTACTS_ASSIGN),
      );
      await expect(
        service.create(
          {
            firstName: 'X',
            lastName: 'Y',
            email: 'xy@test.com',
            phone: '+1-555-9000',
            ownerId: otherExecId.toString(),
          },
          execUser,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
    });

    it('checkDuplicate hides out-of-scope duplicateId', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      contactRepository.checkDuplicate.mockResolvedValue({
        ...mockContactLean,
        ownerId: otherExecId,
        createdBy: otherExecId,
      });

      const res = await service.checkDuplicate(
        { email: 'sarah.connor@cyberdyne.com' },
        execUser,
      );
      expect(res.exists).toBe(true);
      expect(res.outsideScope).toBe(true);
      expect(res.duplicateId).toBeUndefined();
    });

    it('Bug 2: enforces active-only caps on notes (100) and documents (50)', async () => {
      const deletedNotes = Array.from(
        { length: CONTACT_MAX_NOTES },
        (_, i) => ({
          _id: new Types.ObjectId(),
          content: `Deleted ${i}`,
          createdBy: actorId,
          deletedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      );
      contactRepository.findById.mockResolvedValue({
        ...mockContactLean,
        notes: deletedNotes as unknown as NonNullable<ContactLean['notes']>,
      });
      contactRepository.addNote.mockResolvedValue({
        ...mockContactLean,
        notes: deletedNotes as unknown as NonNullable<ContactLean['notes']>,
      });

      await expect(
        service.addNote(
          contactId,
          { content: 'Allowed active note' },
          execUser,
          clientMetadata,
        ),
      ).resolves.toBeDefined();
      expect(contactRepository.addNote).toHaveBeenCalled();

      const deletedDocs = Array.from(
        { length: CONTACT_MAX_DOCUMENTS },
        (_, i) => ({
          _id: new Types.ObjectId(),
          fileName: `doc-${i}.pdf`,
          fileKey: `crm/contacts/${contactId.toString()}/doc-${i}.pdf`,
          fileType: 'application/pdf',
          fileSize: 100,
          uploadedBy: actorId,
          uploadedAt: new Date(),
          deletedAt: new Date(),
        }),
      );
      const contactWithDeletedDocs = {
        ...mockContactLean,
        documents: deletedDocs as unknown as NonNullable<
          ContactLean['documents']
        >,
      };
      contactRepository.findById.mockResolvedValue(contactWithDeletedDocs);
      storageService.uploadFile.mockResolvedValue({
        key: `crm/contacts/${contactId.toString()}/new.pdf`,
        url: 'https://s3.test/new.pdf',
      } as unknown as Awaited<ReturnType<StorageService['uploadFile']>>);
      contactRepository.addDocument.mockResolvedValue(contactWithDeletedDocs);

      await service.uploadDocument(
        contactId,
        {
          originalname: 'new.pdf',
          mimetype: 'application/pdf',
          size: 1024,
          buffer: Buffer.from('%PDF-1.4'),
        } as Express.Multer.File,
        { fileName: 'new.pdf' },
        execUser,
        clientMetadata,
      );
      expect(contactRepository.addDocument).toHaveBeenCalled();
    });

    it('Bug 6: represents soft-deleted company cleanly on read and rejects linking/primary updates to deleted companies', async () => {
      contactRepository.findById.mockResolvedValue(mockContactLean);
      companyRepository.findByIdIncludingDeleted.mockResolvedValue({
        _id: companyId,
        name: 'Old SoftDeleted Co',
        deletedAt: new Date(),
      } as unknown as CompanyLean);

      const readRes = await service.getById(contactId, execUser);
      expect(readRes.company).toMatchObject({
        id: companyId.toString(),
        name: 'Old SoftDeleted Co',
        isDeleted: true,
      });

      companyRepository.findById.mockResolvedValue(null);
      await expect(
        service.linkCompany(
          contactId,
          { companyId: companyId.toString(), isPrimaryContact: true },
          execUser,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('Bug 5: exportContacts neutralizes CSV formula injection and writes audit log', async () => {
      contactRepository.findForExport.mockResolvedValue([
        {
          ...mockContactLean,
          firstName: '=HYPERLINK("http://evil")',
          email: '+cmd@test.com',
        },
      ]);

      const sentBodies: string[] = [];
      const mockRes = {
        setHeader: jest.fn(),
        status: jest.fn().mockReturnThis(),
        send: jest.fn((b: string) => {
          sentBodies.push(b);
        }),
      };

      await service.exportContacts(
        { format: 'csv' },
        execUser,
        clientMetadata,
        mockRes as unknown as import('express').Response,
      );

      expect(sentBodies[0]).toContain("'=HYPERLINK");
      expect(sentBodies[0]).toContain("'+cmd@test.com");
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.CONTACT_EXPORTED,
        }),
      );
    });

    it('Phase 1.6: getById cache stores canonical company so restricted reader cannot poison manager read', async () => {
      const store = new Map<string, string>();
      redisService.get.mockImplementation((k: string) =>
        Promise.resolve(store.get(k) ?? null),
      );
      redisService.set.mockImplementation((k: string, v: string) => {
        store.set(k, v);
        return Promise.resolve('OK');
      });

      contactRepository.findById.mockResolvedValue({
        ...mockContactLean,
        ownerId: actorId,
        createdBy: actorId,
      });
      companyRepository.findById.mockResolvedValue({
        _id: companyId,
        name: 'Foreign Exec Co',
        domain: 'foreign.io',
        ownerId: otherExecId,
        createdBy: otherExecId,
        deletedAt: null,
      } as unknown as CompanyLean);
      userRepository.findById.mockResolvedValue({
        _id: actorId,
        email: 'exec@test.com',
      } as unknown as UserLean);

      // Step 1: Restricted exec reads first -> company hidden (null), canonical stored in Redis
      dataScopeService.resolveCallerDataScope.mockResolvedValueOnce({
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      const restrictedRes = await service.getById(contactId, execUser);
      expect(restrictedRes.company).toBeNull();
      expect(store.size).toBe(1);

      // Step 2: Manager reads cached entry -> still gets company populated from canonical cache
      dataScopeService.resolveCallerDataScope.mockResolvedValueOnce({
        scopeLevel: 'TEAM',
        ownerIds: [actorId, otherExecId],
        callerUserId: new Types.ObjectId(),
        canViewFinancial: true,
        canAccessHRData: false,
      });
      const managerRes = await service.getById(contactId, {
        userId: new Types.ObjectId(),
        roleIds: [new Types.ObjectId()],
        sessionId: new Types.ObjectId(),
      });
      expect(managerRes.company).toMatchObject({
        id: companyId.toString(),
        name: 'Foreign Exec Co',
      });
    });

    it('P0 CRM File Security: blocks MIME-spoofed uploads before S3 and blocks unauthorized cross-scope document downloads', async () => {
      const docId = new Types.ObjectId();
      contactRepository.findById.mockResolvedValue({
        ...mockContactLean,
        ownerId: actorId,
        createdBy: actorId,
        documents: [
          {
            _id: docId,
            fileName: 'nda.pdf',
            fileKey: `crm/contacts/${contactId.toString()}/nda.pdf`,
            fileType: 'application/pdf',
            fileSize: 512,
            uploadedBy: actorId,
            uploadedAt: new Date(),
            deletedAt: null,
          } as unknown as NonNullable<ContactLean['documents']>[number],
        ],
      });

      // Authorized caller gets pre-signed attachment URL
      contactRepository.findDocumentById.mockResolvedValue({
        _id: docId,
        fileName: 'nda.pdf',
        fileKey: `crm/contacts/${contactId.toString()}/nda.pdf`,
        fileType: 'application/pdf',
        fileSize: 512,
        uploadedBy: actorId,
        uploadedAt: new Date(),
        deletedAt: null,
      } as unknown as NonNullable<ContactLean['documents']>[number]);
      storageService.getSignedDownloadUrl.mockResolvedValue(
        'https://s3.test/signed-nda.pdf',
      );
      const dlRes = await service.getDocumentDownloadUrl(
        contactId,
        docId,
        execUser,
      );
      expect(dlRes.downloadUrl).toBe('https://s3.test/signed-nda.pdf');
      expect(storageService.getSignedDownloadUrl).toHaveBeenCalledWith(
        `crm/contacts/${contactId.toString()}/nda.pdf`,
        3600,
        undefined,
        { originalFileName: 'nda.pdf', disposition: 'attachment' },
      );

      // Cross-scope unauthorized caller is blocked from downloading
      dataScopeService.resolveCallerDataScope.mockResolvedValueOnce({
        scopeLevel: 'SELF',
        ownerIds: [otherExecId],
        callerUserId: otherExecId,
        canViewFinancial: false,
        canAccessHRData: false,
      });
      await expect(
        service.getDocumentDownloadUrl(contactId, docId, {
          userId: otherExecId,
          roleIds: [new Types.ObjectId()],
          sessionId: new Types.ObjectId(),
        }),
      ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

      // Spoofed executable disguised as PDF is rejected before calling StorageService
      storageService.uploadFile.mockClear();
      await expect(
        service.uploadDocument(
          contactId,
          {
            originalname: 'fake.pdf',
            mimetype: 'application/pdf',
            size: 16,
            buffer: Buffer.from('MZ\x90\x00not-a-pdf'),
          } as Express.Multer.File,
          { fileName: 'fake.pdf' },
          execUser,
          clientMetadata,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });
      expect(storageService.uploadFile).not.toHaveBeenCalled();
    });
  });
});
