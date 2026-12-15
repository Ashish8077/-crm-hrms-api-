/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { CompaniesService } from './companies.service';
import {
  CompanyRepository,
  CompanyLean,
} from './repositories/company.repository';
import { ContactRepository } from '../contacts/repositories/contact.repository';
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
import { Quotation } from '../quotations/schemas/quotation.schema';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import {
  COMPANY_CACHE_KEYS,
  COMPANY_MAX_DOCUMENTS,
  COMPANY_MAX_NOTES,
} from './constants/company.constant';
import { CONTACT_CACHE_KEYS } from '../contacts/constants/contact.constant';
import type { AuthenticatedUser } from '../auth/types/auth-request.type';
import {
  CrmActivityLean,
  CrmActivityRepository,
} from '../../common/repositories/crm-activity.repository';
import { ActivityEntityType } from '../../common/schemas/crm-activity.schema';
import { FailedStorageOperation } from '../storage/schemas/failed-storage-operation.schema';
import { CompanyIndustry } from './constants/company-industry.constant';
import { CompanyType } from './constants/company-type.constant';
import { CompanyStatus } from './constants/company-status.constant';
import { CompanyTier } from './constants/company-tier.constant';
import { UserStatus } from '../users/constants/user-status.constant';
import { ErrorCode } from '../../common/errors/error-codes';
import { ClientMetadata } from '../../common/types/client-metadata.type';
import { SystemRole } from '../roles/constants/role.constant';

describe('CompaniesService', () => {
  let service: CompaniesService;
  let companyRepository: jest.Mocked<CompanyRepository>;
  let contactRepository: jest.Mocked<ContactRepository>;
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

  const clientMetadata: ClientMetadata = {
    ipAddress: '127.0.0.1',
    userAgent: 'jest-test-agent',
  };

  const mockCompanyLean: CompanyLean = {
    _id: companyId,
    name: 'Acme Technologies Inc.',
    legalName: 'Acme Technologies Incorporated',
    domain: 'acme.com',
    website: 'https://acme.com',
    industry: CompanyIndustry.TECHNOLOGY,
    type: CompanyType.CUSTOMER,
    tier: CompanyTier.TIER_1,
    status: CompanyStatus.ACTIVE,
    annualRevenue: 5000000,
    currency: 'USD',
    employeeCount: 150,
    registrationNumber: 'US12345678',
    taxId: 'TX-998877',
    email: 'contact@acme.com',
    phone: '+1-555-0100',
    additionalPhones: [],
    additionalEmails: [],
    address: {},
    socialLinks: {},
    parentCompanyId: null,
    ownerId: ownerId,
    tags: ['enterprise'],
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
        CompaniesService,
        {
          provide: CompanyRepository,
          useValue: {
            create: jest.fn(),
            findById: jest.fn(),
            findByIdIncludingDeleted: jest.fn(),
            findByIds: jest.fn(),
            findList: jest.fn(),
            findForExport: jest.fn(),
            updateById: jest.fn(),
            softDelete: jest.fn(),
            checkDuplicate: jest.fn(),
            findByRegistrationNumber: jest.fn(),
            findDescendantIds: jest.fn(),
            addNote: jest.fn(),
            deleteNote: jest.fn(),
            softDeleteNote: jest.fn(),
            addDocument: jest.fn(),
            deleteDocument: jest.fn(),
          },
        },
        {
          provide: ContactRepository,
          useValue: {
            findByCompanyId: jest.fn().mockResolvedValue([]),
            findIdsByCompanyId: jest.fn().mockResolvedValue([]),
            findPrimaryContactByCompanyId: jest.fn().mockResolvedValue(null),
            clearPrimaryForCompanyContacts: jest.fn().mockResolvedValue(0),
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
          provide: getModelToken(Quotation.name),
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

    service = module.get<CompaniesService>(CompaniesService);
    companyRepository = module.get(CompanyRepository);
    contactRepository = module.get(ContactRepository);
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

  describe('create company', () => {
    it('creates company successfully when registration number is unique', async () => {
      userRepository.findById.mockResolvedValue({
        _id: ownerId,
        status: UserStatus.ACTIVE,
      } as unknown as UserLean);
      companyRepository.checkDuplicate.mockResolvedValue(null);
      companyRepository.create.mockResolvedValue(mockCompanyLean);

      const dto = {
        name: 'Acme Technologies Inc.',
        registrationNumber: 'US-1234 5678',
        ownerId: ownerId.toString(),
      };

      const result = await service.create(dto, actorId, clientMetadata);
      expect(result.id).toBe(companyId.toString());
      expect(companyRepository.create).toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).toHaveBeenCalled();
    });

    it('throws CONFLICT when registration number already exists', async () => {
      companyRepository.checkDuplicate.mockResolvedValue(mockCompanyLean);

      const dto = {
        name: 'Another Company',
        registrationNumber: 'US 1234-5678',
      };

      await expect(
        service.create(dto, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      });
    });

    it('throws RESOURCE_NOT_FOUND when parent company does not exist', async () => {
      const parentId = new Types.ObjectId();
      companyRepository.checkDuplicate.mockResolvedValue(null);
      companyRepository.findById.mockResolvedValue(null);

      const dto = {
        name: 'Child Company',
        parentCompanyId: parentId.toString(),
      };

      await expect(
        service.create(dto, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
      });
    });
  });

  describe('update company hierarchy validation', () => {
    it('prevents company from being its own parent', async () => {
      companyRepository.findById.mockResolvedValue(mockCompanyLean);

      const dto = {
        parentCompanyId: companyId.toString(),
      };

      await expect(
        service.update(companyId, dto, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });

    it('prevents setting an ancestor company as parent to avoid cycles', async () => {
      const parentId = new Types.ObjectId();
      companyRepository.findById.mockResolvedValueOnce(mockCompanyLean); // for update target
      companyRepository.findById.mockResolvedValueOnce({
        _id: parentId,
        name: 'Parent',
        parentCompanyId: companyId,
      } as unknown as CompanyLean); // for proposed parent check

      const dto = {
        parentCompanyId: parentId.toString(),
      };

      await expect(
        service.update(companyId, dto, actorId, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
      });
    });
  });

  describe('notes limits', () => {
    it('throws when company already reached max notes cap (100)', async () => {
      const hundredNotes = Array.from({ length: 100 }, (_, i) => ({
        _id: new Types.ObjectId(),
        content: `Note ${i}`,
        createdBy: actorId,
        createdAt: new Date(),
        updatedAt: new Date(),
      }));

      companyRepository.findById.mockResolvedValue({
        ...mockCompanyLean,
        notes: hundredNotes as unknown as NonNullable<CompanyLean['notes']>,
      });

      await expect(
        service.addNote(
          companyId,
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
      companyRepository.findById.mockResolvedValue(mockCompanyLean);
      crmActivityRepository.findById.mockResolvedValue({
        _id: activityId,
        entityType: ActivityEntityType.COMPANY,
        entityId: companyId,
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
        companyId,
        activityId,
        { subject: 'Updated subject' },
        actorId,
      );

      expect(result.subject).toBe('Updated subject');
    });

    it('allows admin to delete another user activity', async () => {
      companyRepository.findById.mockResolvedValue(mockCompanyLean);
      crmActivityRepository.findById.mockResolvedValue({
        _id: activityId,
        entityType: ActivityEntityType.COMPANY,
        entityId: companyId,
        performedBy: otherUserId,
      } as unknown as CrmActivityLean);
      const adminRoleId = new Types.ObjectId();
      userRepository.findById.mockResolvedValue({
        _id: actorId,
        roleIds: [adminRoleId],
      } as unknown as UserLean);
      roleRepository.findActiveByIds.mockResolvedValue([
        { _id: adminRoleId, key: SystemRole.SUPER_ADMIN },
      ] as unknown as RoleLean[]);

      await expect(
        service.deleteActivity(companyId, activityId, actorId),
      ).resolves.not.toThrow();

      expect(crmActivityRepository.softDelete).toHaveBeenCalledWith(
        activityId,
        actorId,
      );
    });

    it('rejects non-author non-admin user from deleting activity', async () => {
      companyRepository.findById.mockResolvedValue(mockCompanyLean);
      crmActivityRepository.findById.mockResolvedValue({
        _id: activityId,
        entityType: ActivityEntityType.COMPANY,
        entityId: companyId,
        performedBy: otherUserId,
      } as unknown as CrmActivityLean);
      userRepository.findById.mockResolvedValue({
        _id: actorId,
        roleIds: [],
      } as unknown as UserLean);

      await expect(
        service.deleteActivity(companyId, activityId, actorId),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
    });
  });

  describe('Module 5.6 enterprise RBAC, DataScope, Bug fixes & Export', () => {
    const execUser: AuthenticatedUser = {
      userId: actorId,
      roleIds: [new Types.ObjectId()],
      sessionId: new Types.ObjectId(),
    };
    const otherExecId = new Types.ObjectId();

    it('enforces SELF scope on getById including Redis v2 cache entries', async () => {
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
          company: {
            ...mockCompanyLean,
            ownerId: otherExecId,
            createdBy: otherExecId,
          },
          owner: { id: otherExecId.toString(), email: 'other@test.com' },
          parentCompany: null,
        }),
      );

      await expect(service.getById(companyId, execUser)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
    });

    it('blocks IDOR ownerId assignment in create/update without companies.assign or outside scope', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      authorizationService.hasPermission.mockImplementation(
        (_roleIds: Types.ObjectId | Types.ObjectId[], perm: string) =>
          Promise.resolve(perm !== PermissionKeys.COMPANIES_ASSIGN),
      );
      companyRepository.checkDuplicate.mockResolvedValue(null);

      await expect(
        service.create(
          { name: 'Attempt Assign', ownerId: otherExecId.toString() },
          execUser,
          clientMetadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });
    });

    it('checkDuplicate does not leak out-of-scope company IDs', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      companyRepository.checkDuplicate.mockResolvedValue({
        ...mockCompanyLean,
        ownerId: otherExecId,
        createdBy: otherExecId,
      });

      const res = await service.checkDuplicate(
        { domain: 'acme.com' },
        execUser,
      );
      expect(res.exists).toBe(true);
      expect(res.outsideScope).toBe(true);
      expect(res.duplicateId).toBeUndefined();
    });

    it('Bug 2: ignores soft-deleted notes/documents when enforcing active caps', async () => {
      const deletedNotes = Array.from(
        { length: COMPANY_MAX_NOTES },
        (_, i) => ({
          _id: new Types.ObjectId(),
          content: `Deleted ${i}`,
          createdBy: actorId,
          deletedAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      );
      const companyWithDeletedNotes = {
        ...mockCompanyLean,
        ownerId: actorId,
        notes: deletedNotes as unknown as NonNullable<CompanyLean['notes']>,
      };
      companyRepository.findById.mockResolvedValue(companyWithDeletedNotes);
      companyRepository.addNote.mockResolvedValue({
        ...companyWithDeletedNotes,
        notes: [
          ...deletedNotes,
          {
            _id: new Types.ObjectId(),
            content: 'Active note',
            createdBy: actorId,
            deletedAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ] as unknown as NonNullable<CompanyLean['notes']>,
      });

      const updated = await service.addNote(
        companyId,
        { content: 'Active note' },
        execUser,
        clientMetadata,
      );
      expect(companyRepository.addNote).toHaveBeenCalled();
      expect(updated.notes?.length).toBeGreaterThan(0);

      // Verify documents cap uses !deletedAt filter too
      const deletedDocs = Array.from(
        { length: COMPANY_MAX_DOCUMENTS },
        (_, i) => ({
          _id: new Types.ObjectId(),
          fileName: `old-${i}.pdf`,
          fileKey: `crm/companies/${companyId.toString()}/old-${i}.pdf`,
          fileType: 'application/pdf',
          fileSize: 100,
          uploadedBy: actorId,
          uploadedAt: new Date(),
          deletedAt: new Date(),
        }),
      );
      const companyWithDeletedDocs = {
        ...mockCompanyLean,
        ownerId: actorId,
        documents: deletedDocs as unknown as NonNullable<
          CompanyLean['documents']
        >,
      };
      companyRepository.findById.mockResolvedValue(companyWithDeletedDocs);
      storageService.uploadFile.mockResolvedValue({
        key: `crm/companies/${companyId.toString()}/new.pdf`,
        url: 'https://s3.test/new.pdf',
      } as unknown as Awaited<ReturnType<StorageService['uploadFile']>>);
      companyRepository.addDocument.mockResolvedValue(companyWithDeletedDocs);

      await service.uploadDocument(
        companyId,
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
      expect(companyRepository.addDocument).toHaveBeenCalled();
    });

    it('Bug 6: softDelete preserves contact historical link, clears isPrimaryContact, invalidates linked contact caches and audits', async () => {
      const linkedContactId = new Types.ObjectId();
      companyRepository.findById.mockResolvedValue(mockCompanyLean);
      contactRepository.findIdsByCompanyId.mockResolvedValue([linkedContactId]);
      contactRepository.clearPrimaryForCompanyContacts.mockResolvedValue(1);
      companyRepository.softDelete.mockResolvedValue(mockCompanyLean);

      await service.softDelete(companyId, execUser, clientMetadata);

      expect(
        contactRepository.clearPrimaryForCompanyContacts,
      ).toHaveBeenCalledWith(companyId, actorId, mockSession);
      expect(companyRepository.softDelete).toHaveBeenCalledWith(
        companyId,
        actorId,
        mockSession,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.COMPANY_CONTACTS_UPDATED,
        }),
        mockSession,
      );
      expect(redisService.del).toHaveBeenCalledWith(
        COMPANY_CACHE_KEYS.DETAIL(companyId.toString()),
      );
      expect(redisService.del).toHaveBeenCalledWith(
        COMPANY_CACHE_KEYS.CONTACTS(companyId.toString()),
      );
      expect(redisService.del).toHaveBeenCalledWith(
        CONTACT_CACHE_KEYS.DETAIL(linkedContactId.toString()),
      );
      expect(redisService.del).toHaveBeenCalledTimes(3);
    });

    it('Bug 5: exportCompanies applies DataScope, neutralizes CSV formula injection, and creates audit log', async () => {
      companyRepository.findForExport.mockResolvedValue([
        {
          ...mockCompanyLean,
          name: '=CMD("calc")',
          domain: '+evil.com',
          email: '@bad@example.com',
        },
      ]);

      const mockHeaders: Record<string, string> = {};
      const sentPayloads: string[] = [];
      const mockRes = {
        setHeader: jest.fn((k: string, v: string) => {
          mockHeaders[k] = v;
        }),
        status: jest.fn().mockReturnThis(),
        send: jest.fn((body: string) => {
          sentPayloads.push(body);
        }),
      };

      await service.exportCompanies(
        { format: 'csv' },
        execUser,
        clientMetadata,
        mockRes as unknown as import('express').Response,
      );

      expect(companyRepository.findForExport).toHaveBeenCalled();
      expect(sentPayloads[0]).toContain("'=CMD");
      expect(sentPayloads[0]).toContain("'+evil.com");
      expect(sentPayloads[0]).toContain("'@bad@example.com");
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.COMPANY_EXPORTED,
        }),
      );
    });

    it('Bug 7: maps legacy size field to employeeCountRange cleanly on update', async () => {
      companyRepository.findById.mockResolvedValue(mockCompanyLean);
      companyRepository.checkDuplicate.mockResolvedValue(null);
      companyRepository.updateById.mockResolvedValue({
        ...mockCompanyLean,
        employeeCountRange: '201-500',
      });

      const updated = await service.update(
        companyId,
        { size: '201-500' },
        execUser,
        clientMetadata,
      );
      expect(updated.employeeCountRange).toBe('201-500');
      expect(updated.size).toBe('201-500');
    });

    it('Phase 1.6: update persists validated ownerId and blocks unauthorized empty/null owner clear', async () => {
      const targetExecId = new Types.ObjectId();
      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      companyRepository.findById.mockResolvedValue({
        ...mockCompanyLean,
        ownerId: actorId,
        createdBy: actorId,
      });

      await expect(
        service.update(companyId, { ownerId: '' }, execUser, clientMetadata),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
      });

      dataScopeService.resolveCallerDataScope.mockResolvedValue({
        scopeLevel: 'ORGANIZATION',
        ownerIds: [actorId, targetExecId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: false,
      });
      userRepository.findById.mockResolvedValue({
        _id: targetExecId,
        status: UserStatus.ACTIVE,
      } as unknown as UserLean);
      companyRepository.checkDuplicate.mockResolvedValue(null);
      companyRepository.updateById.mockResolvedValue({
        ...mockCompanyLean,
        ownerId: targetExecId,
      });

      const reassigned = await service.update(
        companyId,
        { ownerId: targetExecId.toString() },
        execUser,
        clientMetadata,
      );
      expect(companyRepository.updateById).toHaveBeenCalledWith(
        companyId,
        expect.objectContaining({ ownerId: targetExecId }),
        mockSession,
      );
      expect(reassigned.ownerId).toBe(targetExecId.toString());
    });
  });
});
