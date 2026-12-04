import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Response } from 'express';
import { ContactsController } from './contacts.controller';
import { ContactsService } from './contacts.service';
import { ContactStatus } from './constants/contact-status.constant';
import { DecisionRole } from './constants/decision-role.constant';
import {
  REQUIRE_PERMISSIONS_KEY,
  REQUIRE_ANY_PERMISSION_KEY,
} from '../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';

describe('ContactsController', () => {
  let controller: ContactsController;

  const mockContactsService = {
    create: jest.fn(),
    list: jest.fn(),
    getById: jest.fn(),
    findById: jest.fn(),
    update: jest.fn(),
    linkCompany: jest.fn(),
    unlinkCompany: jest.fn(),
    assignOwner: jest.fn(),
    getAssignableOwners: jest.fn(),
    getRelatedSummary: jest.fn(),
    getAuditHistory: jest.fn(),
    exportContacts: jest.fn(),
    softDelete: jest.fn(),
    checkDuplicate: jest.fn(),
    addNote: jest.fn(),
    deleteNote: jest.fn(),
    createDocumentUploadUrl: jest.fn(),
    confirmDocumentUploaded: jest.fn(),
    getDocumentDownloadUrl: jest.fn(),
    deleteDocument: jest.fn(),
    logActivity: jest.fn(),
    getActivityTimeline: jest.fn(),
    updateActivity: jest.fn(),
    deleteActivity: jest.fn(),
  };

  const actorId = new Types.ObjectId();
  const contactId = new Types.ObjectId();
  const roleId = new Types.ObjectId();
  const sessionId = new Types.ObjectId();

  const mockReq: AuthenticatedRequest = {
    user: { userId: actorId, roleIds: [roleId], sessionId },
    ip: '127.0.0.1',
    headers: { 'user-agent': 'test-agent' },
  } as unknown as AuthenticatedRequest;

  const mockContactResponse = {
    id: contactId.toString(),
    firstName: 'Sarah',
    lastName: 'Connor',
    fullName: 'Sarah Connor',
    email: 'sarah@example.com',
    phone: '+1-555-0199',
    additionalPhones: [],
    additionalEmails: [],
    companyId: null,
    isPrimaryContact: false,
    decisionRole: DecisionRole.DECISION_MAKER,
    status: ContactStatus.ACTIVE,
    tags: [],
    notes: [],
    documents: [],
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ContactsController],
      providers: [
        {
          provide: ContactsService,
          useValue: mockContactsService,
        },
      ],
    }).compile();

    controller = module.get<ContactsController>(ContactsController);
    jest.clearAllMocks();
  });

  it('POST /contacts -> create contact', async () => {
    mockContactsService.create.mockResolvedValue(mockContactResponse);

    const dto = {
      firstName: 'Sarah',
      lastName: 'Connor',
      email: 'sarah@example.com',
      phone: '+1-555-0199',
    };

    const res = await controller.create(dto, mockReq);
    expect(res).toEqual({ success: true, data: mockContactResponse });
    expect(mockContactsService.create).toHaveBeenCalledWith(dto, mockReq.user, {
      ipAddress: '127.0.0.1',
      userAgent: 'test-agent',
    });
  });

  it('GET /contacts -> list contacts', async () => {
    const listResult = {
      data: [mockContactResponse],
      meta: {
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    };
    mockContactsService.list.mockResolvedValue(listResult);

    const res = await controller.list({ page: 1, limit: 20 }, mockReq);
    expect(res).toEqual({
      success: true,
      data: [mockContactResponse],
      meta: listResult.meta,
    });
    expect(mockContactsService.list).toHaveBeenCalledWith(
      { page: 1, limit: 20 },
      mockReq.user,
    );
  });

  it('POST /contacts/:id/link-company -> link contact to company', async () => {
    const companyId = new Types.ObjectId();
    const linkedContact = {
      ...mockContactResponse,
      companyId: companyId.toString(),
      isPrimaryContact: true,
    };
    mockContactsService.linkCompany.mockResolvedValue(linkedContact);

    const dto = {
      companyId: companyId.toString(),
      isPrimaryContact: true,
    };

    const res = await controller.linkCompany(contactId, dto, mockReq);
    expect(res).toEqual({ success: true, data: linkedContact });
    expect(mockContactsService.linkCompany).toHaveBeenCalledWith(
      contactId,
      dto,
      mockReq.user,
      { ipAddress: '127.0.0.1', userAgent: 'test-agent' },
    );
  });

  it('DELETE /contacts/:id -> soft delete contact', async () => {
    mockContactsService.softDelete.mockResolvedValue(undefined);

    const res = await controller.delete(contactId, mockReq);
    expect(res).toEqual({
      success: true,
      message: 'Contact successfully deleted',
    });
    expect(mockContactsService.softDelete).toHaveBeenCalledWith(
      contactId,
      mockReq.user,
      { ipAddress: '127.0.0.1', userAgent: 'test-agent' },
    );
  });

  it('GET /contacts/assignable-owners -> returns scoped assignable owners', async () => {
    const owners = [
      { userId: actorId.toString(), name: 'Sales Rep', email: 'rep@test.com' },
    ];
    mockContactsService.getAssignableOwners.mockResolvedValue(owners);

    const res = await controller.getAssignableOwners(mockReq);
    expect(res).toEqual({ success: true, data: owners });
    expect(mockContactsService.getAssignableOwners).toHaveBeenCalledWith(
      mockReq.user,
    );
    const targetFn = Object.getOwnPropertyDescriptor(
      ContactsController.prototype,
      'getAssignableOwners',
    )?.value as object;
    const anyPerms = Reflect.getMetadata(
      REQUIRE_ANY_PERMISSION_KEY,
      targetFn,
    ) as string[] | undefined;
    expect(anyPerms).toEqual(
      expect.arrayContaining([
        PermissionKeys.CONTACTS_VIEW,
        PermissionKeys.CONTACTS_CREATE,
        PermissionKeys.CONTACTS_ASSIGN,
      ]),
    );
  });

  it('GET /contacts/export -> supports JSON and CSV export with contacts.export permission', async () => {
    const rows = [mockContactResponse];
    mockContactsService.exportContacts.mockResolvedValue(rows);
    const mockRes = { json: jest.fn() } as unknown as Response;

    await controller.export({ format: 'json' }, mockReq, mockRes);
    expect(mockContactsService.exportContacts).toHaveBeenCalledWith(
      { format: 'json' },
      mockReq.user,
      { ipAddress: '127.0.0.1', userAgent: 'test-agent' },
    );
    expect(mockRes.json).toHaveBeenCalledWith({ success: true, data: rows });

    await controller.export({ format: 'csv' }, mockReq, mockRes);
    expect(mockContactsService.exportContacts).toHaveBeenCalledWith(
      { format: 'csv' },
      mockReq.user,
      { ipAddress: '127.0.0.1', userAgent: 'test-agent' },
      mockRes,
    );

    const exportFn = Object.getOwnPropertyDescriptor(
      ContactsController.prototype,
      'export',
    )?.value as object;
    const exportPerms = Reflect.getMetadata(
      REQUIRE_PERMISSIONS_KEY,
      exportFn,
    ) as string[] | undefined;
    expect(exportPerms).toEqual([PermissionKeys.CONTACTS_EXPORT]);
  });

  it('PATCH /contacts/:id/owner -> requires contacts.assign permission (Bug 4)', async () => {
    const ownerId = new Types.ObjectId().toString();
    mockContactsService.assignOwner.mockResolvedValue({
      ...mockContactResponse,
      ownerId,
    });

    const assignFn = Object.getOwnPropertyDescriptor(
      ContactsController.prototype,
      'assignOwner',
    )?.value as object;
    const assignPerms = Reflect.getMetadata(
      REQUIRE_PERMISSIONS_KEY,
      assignFn,
    ) as string[] | undefined;
    expect(assignPerms).toEqual([PermissionKeys.CONTACTS_ASSIGN]);

    const res = await controller.assignOwner(
      contactId,
      { ownerId, reason: 'Account handoff' },
      mockReq,
    );
    expect(res.success).toBe(true);
    expect(mockContactsService.assignOwner).toHaveBeenCalledWith(
      contactId,
      { ownerId, reason: 'Account handoff' },
      mockReq.user,
      { ipAddress: '127.0.0.1', userAgent: 'test-agent' },
    );
  });

  it('GET /contacts/:id/related and /:id/audit-history -> delegate with user scope and RBAC metadata', async () => {
    mockContactsService.getRelatedSummary.mockResolvedValue({ deals: [] });
    mockContactsService.getAuditHistory.mockResolvedValue({ logs: [] });

    const relatedRes = await controller.getRelated(contactId, mockReq);
    expect(relatedRes).toEqual({ success: true, data: { deals: [] } });
    expect(mockContactsService.getRelatedSummary).toHaveBeenCalledWith(
      contactId,
      mockReq.user,
    );

    const auditRes = await controller.getAuditHistory(contactId, mockReq);
    expect(auditRes).toEqual({ success: true, data: { logs: [] } });
    expect(mockContactsService.getAuditHistory).toHaveBeenCalledWith(
      contactId,
      mockReq.user,
    );
    const auditFn = Object.getOwnPropertyDescriptor(
      ContactsController.prototype,
      'getAuditHistory',
    )?.value as object;
    const auditPerms = Reflect.getMetadata(REQUIRE_PERMISSIONS_KEY, auditFn) as
      string[] | undefined;
    expect(auditPerms).toEqual([
      PermissionKeys.CONTACTS_VIEW,
      PermissionKeys.AUDIT_LOGS_VIEW,
    ]);
  });
});
