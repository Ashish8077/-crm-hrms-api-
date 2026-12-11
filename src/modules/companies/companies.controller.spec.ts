import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Response } from 'express';
import { CompaniesController } from './companies.controller';
import { CompaniesService } from './companies.service';
import { CompanyIndustry } from './constants/company-industry.constant';
import { CompanyType } from './constants/company-type.constant';
import { CompanyStatus } from './constants/company-status.constant';
import { CompanyTier } from './constants/company-tier.constant';
import {
  REQUIRE_PERMISSIONS_KEY,
  REQUIRE_ANY_PERMISSION_KEY,
} from '../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';

describe('CompaniesController', () => {
  let controller: CompaniesController;

  const mockCompaniesService = {
    create: jest.fn(),
    list: jest.fn(),
    getById: jest.fn(),
    findById: jest.fn(),
    update: jest.fn(),
    assignOwner: jest.fn(),
    getAssignableOwners: jest.fn(),
    getCompanyContacts: jest.fn(),
    getRelatedSummary: jest.fn(),
    getAuditHistory: jest.fn(),
    exportCompanies: jest.fn(),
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
  const companyId = new Types.ObjectId();
  const roleId = new Types.ObjectId();
  const sessionId = new Types.ObjectId();

  const mockReq: AuthenticatedRequest = {
    user: { userId: actorId, roleIds: [roleId], sessionId },
    ip: '127.0.0.1',
    headers: { 'user-agent': 'test-agent' },
  } as unknown as AuthenticatedRequest;

  const mockCompanyResponse = {
    id: companyId.toString(),
    name: 'Acme Corp',
    domain: 'acme.com',
    industry: CompanyIndustry.TECHNOLOGY,
    type: CompanyType.CUSTOMER,
    tier: CompanyTier.TIER_1,
    status: CompanyStatus.ACTIVE,
    tags: [],
    ownerId: null,
    notes: [],
    documents: [],
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [CompaniesController],
      providers: [
        {
          provide: CompaniesService,
          useValue: mockCompaniesService,
        },
      ],
    }).compile();

    controller = module.get<CompaniesController>(CompaniesController);
    jest.clearAllMocks();
  });

  it('POST /companies -> create company', async () => {
    mockCompaniesService.create.mockResolvedValue(mockCompanyResponse);

    const dto = {
      name: 'Acme Corp',
      domain: 'acme.com',
    };

    const res = await controller.create(dto, mockReq);
    expect(res).toEqual({ success: true, data: mockCompanyResponse });
    expect(mockCompaniesService.create).toHaveBeenCalledWith(
      dto,
      mockReq.user,
      {
        ipAddress: '127.0.0.1',
        userAgent: 'test-agent',
      },
    );
  });

  it('GET /companies -> list companies', async () => {
    const listResult = {
      data: [mockCompanyResponse],
      meta: {
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    };
    mockCompaniesService.list.mockResolvedValue(listResult);

    const res = await controller.list({ page: 1, limit: 20 }, mockReq);
    expect(res).toEqual({
      success: true,
      data: [mockCompanyResponse],
      meta: listResult.meta,
    });
    expect(mockCompaniesService.list).toHaveBeenCalledWith(
      { page: 1, limit: 20 },
      mockReq.user,
    );
  });

  it('GET /companies/:id -> get company by ID', async () => {
    mockCompaniesService.getById.mockResolvedValue(mockCompanyResponse);

    const res = await controller.getById(companyId, mockReq);
    expect(res).toEqual({ success: true, data: mockCompanyResponse });
    expect(mockCompaniesService.getById).toHaveBeenCalledWith(
      companyId,
      mockReq.user,
    );
  });

  it('DELETE /companies/:id -> soft delete company', async () => {
    mockCompaniesService.softDelete.mockResolvedValue(undefined);

    const res = await controller.delete(companyId, mockReq);
    expect(res).toEqual({
      success: true,
      message: 'Company successfully deleted',
    });
    expect(mockCompaniesService.softDelete).toHaveBeenCalledWith(
      companyId,
      mockReq.user,
      { ipAddress: '127.0.0.1', userAgent: 'test-agent' },
    );
  });

  it('GET /companies/assignable-owners -> returns scoped assignable owners', async () => {
    const owners = [
      { userId: actorId.toString(), name: 'Sales Rep', email: 'rep@test.com' },
    ];
    mockCompaniesService.getAssignableOwners.mockResolvedValue(owners);

    const res = await controller.getAssignableOwners(mockReq);
    expect(res).toEqual({ success: true, data: owners });
    expect(mockCompaniesService.getAssignableOwners).toHaveBeenCalledWith(
      mockReq.user,
    );
    const targetFn = Object.getOwnPropertyDescriptor(
      CompaniesController.prototype,
      'getAssignableOwners',
    )?.value as object;
    const anyPerms = Reflect.getMetadata(
      REQUIRE_ANY_PERMISSION_KEY,
      targetFn,
    ) as string[] | undefined;
    expect(anyPerms).toEqual(
      expect.arrayContaining([
        PermissionKeys.COMPANIES_VIEW,
        PermissionKeys.COMPANIES_CREATE,
        PermissionKeys.COMPANIES_ASSIGN,
      ]),
    );
  });

  it('GET /companies/export -> supports JSON and CSV export with companies.export permission', async () => {
    const rows = [mockCompanyResponse];
    mockCompaniesService.exportCompanies.mockResolvedValue(rows);
    const mockRes = { json: jest.fn() } as unknown as Response;

    await controller.export({ format: 'json' }, mockReq, mockRes);
    expect(mockCompaniesService.exportCompanies).toHaveBeenCalledWith(
      { format: 'json' },
      mockReq.user,
      { ipAddress: '127.0.0.1', userAgent: 'test-agent' },
    );
    expect(mockRes.json).toHaveBeenCalledWith({ success: true, data: rows });

    await controller.export({ format: 'csv' }, mockReq, mockRes);
    expect(mockCompaniesService.exportCompanies).toHaveBeenCalledWith(
      { format: 'csv' },
      mockReq.user,
      { ipAddress: '127.0.0.1', userAgent: 'test-agent' },
      mockRes,
    );

    const exportFn = Object.getOwnPropertyDescriptor(
      CompaniesController.prototype,
      'export',
    )?.value as object;
    const exportPerms = Reflect.getMetadata(
      REQUIRE_PERMISSIONS_KEY,
      exportFn,
    ) as string[] | undefined;
    expect(exportPerms).toEqual([PermissionKeys.COMPANIES_EXPORT]);
  });

  it('PATCH /companies/:id/owner -> requires companies.assign permission (Bug 4)', async () => {
    const ownerId = new Types.ObjectId().toString();
    mockCompaniesService.assignOwner.mockResolvedValue({
      ...mockCompanyResponse,
      ownerId,
    });

    const assignFn = Object.getOwnPropertyDescriptor(
      CompaniesController.prototype,
      'assignOwner',
    )?.value as object;
    const assignPerms = Reflect.getMetadata(
      REQUIRE_PERMISSIONS_KEY,
      assignFn,
    ) as string[] | undefined;
    expect(assignPerms).toEqual([PermissionKeys.COMPANIES_ASSIGN]);

    const res = await controller.assignOwner(
      companyId,
      { ownerId, reason: 'Territory balance' },
      mockReq,
    );
    expect(res.success).toBe(true);
    expect(mockCompaniesService.assignOwner).toHaveBeenCalledWith(
      companyId,
      { ownerId, reason: 'Territory balance' },
      mockReq.user,
      { ipAddress: '127.0.0.1', userAgent: 'test-agent' },
    );
  });

  it('GET /companies/:id/related and /:id/audit-history -> delegate with user scope and RBAC metadata', async () => {
    mockCompaniesService.getRelatedSummary.mockResolvedValue({ leads: [] });
    mockCompaniesService.getAuditHistory.mockResolvedValue({ logs: [] });

    const relatedRes = await controller.getRelated(companyId, mockReq);
    expect(relatedRes).toEqual({ success: true, data: { leads: [] } });
    expect(mockCompaniesService.getRelatedSummary).toHaveBeenCalledWith(
      companyId,
      mockReq.user,
    );

    const auditRes = await controller.getAuditHistory(companyId, mockReq);
    expect(auditRes).toEqual({ success: true, data: { logs: [] } });
    expect(mockCompaniesService.getAuditHistory).toHaveBeenCalledWith(
      companyId,
      mockReq.user,
    );
    const auditFn = Object.getOwnPropertyDescriptor(
      CompaniesController.prototype,
      'getAuditHistory',
    )?.value as object;
    const auditPerms = Reflect.getMetadata(REQUIRE_PERMISSIONS_KEY, auditFn) as
      string[] | undefined;
    expect(auditPerms).toEqual([
      PermissionKeys.COMPANIES_VIEW,
      PermissionKeys.AUDIT_LOGS_VIEW,
    ]);
  });
});
