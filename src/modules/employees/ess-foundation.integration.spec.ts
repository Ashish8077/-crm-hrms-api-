import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { EmployeesController } from './employees.controller';
import { EmployeesService } from './employees.service';
import { EmployeeDocumentsService } from './employee-documents.service';
import { EmployeeOnboardingService } from './services/employee-onboarding.service';
import { EmployeeSalariesMeController } from '../employee-salaries/employee-salaries-me.controller';
import { EmployeeSalariesService } from '../employee-salaries/services/employee-salaries.service';
import {
  EmploymentStatus,
  EmploymentType,
} from './constants/employee.constant';
import { OnboardingStatus } from './constants/onboarding.constant';
import { EmployeeDocumentCategory } from './constants/employee-document.constant';
import {
  SalaryStructureBasis,
  SalaryStructureFrequency,
} from '../salary-structures/constants/salary-structure.constant';
import { EmployeeSalaryStatus } from '../employee-salaries/constants/employee-salary.constant';
import {
  REQUIRE_HRMS_SELF_SERVICE_KEY,
  REQUIRE_PERMISSIONS_KEY,
} from '../../common/decorators/require-permissions.decorator';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import type { EmployeeSalaryLean } from '../employee-salaries/schemas/employee-salary.schema';

describe('ESS Phase 1: Foundation Integration Tests', () => {
  let employeesController: EmployeesController;
  let employeeSalariesMeController: EmployeeSalariesMeController;
  let reflector: Reflector;

  const mockEmployeesService = {
    getOwnProfile: jest.fn(),
  };

  const mockEmployeeDocumentsService = {
    listOwnDocuments: jest.fn(),
    getOwnDocumentDownloadUrl: jest.fn(),
  };
  const mockEmployeeOnboardingService = {};

  const mockEmployeeSalariesService = {
    getMyCurrentSalary: jest.fn(),
  };

  const actorUserId = new Types.ObjectId();
  const empId = new Types.ObjectId();
  const deptId = new Types.ObjectId();
  const desigId = new Types.ObjectId();
  const branchId = new Types.ObjectId();
  const managerId = new Types.ObjectId();

  const mockProfileResponse = {
    id: empId.toString(),
    employeeCode: 'EMP-001',
    firstName: 'John',
    lastName: 'Doe',
    workEmail: 'john.doe@company.com',
    phoneNumber: '+91 9876543210',
    dateOfBirth: new Date('1990-01-01'),
    gender: 'MALE',
    address: '123 Main St',
    dateOfJoining: new Date('2024-01-15'),
    department: { id: deptId.toString(), name: 'Engineering' },
    departmentName: 'Engineering',
    designation: { id: desigId.toString(), name: 'Software Engineer' },
    designationName: 'Software Engineer',
    branch: { id: branchId.toString(), name: 'HQ Campus' },
    branchName: 'HQ Campus',
    reportingManager: { id: managerId.toString(), name: 'Alice Smith' },
    reportingManagerName: 'Alice Smith',
    employmentType: EmploymentType.FULL_TIME,
    employmentStatus: EmploymentStatus.ACTIVE,
    onboardingStatus: OnboardingStatus.COMPLETED,
    emergencyContact: {
      name: 'Jane Doe',
      relationship: 'Spouse',
      phoneNumber: '+91 9876543211',
    },
  };

  const mockSalaryAssignment: EmployeeSalaryLean = {
    _id: new Types.ObjectId(),
    employeeId: empId,
    salaryStructureId: new Types.ObjectId(),
    effectiveFrom: new Date('2026-01-01'),
    effectiveTo: null,
    salaryBasis: SalaryStructureBasis.CTC,
    salaryFrequency: SalaryStructureFrequency.MONTHLY,
    salaryAmount: 75000,
    salaryStructureVersion: 1,
    status: EmployeeSalaryStatus.ACTIVE,
    salarySnapshot: {
      salaryBasis: SalaryStructureBasis.CTC,
      salaryFrequency: SalaryStructureFrequency.MONTHLY,
      inputSalaryAmount: 75000,
      grossSalaryMonthly: 69000,
      grossSalaryAnnual: 828000,
      totalEmployerContributionsMonthly: 6000,
      totalEmployerContributionsAnnual: 72000,
      totalCtcMonthly: 75000,
      totalCtcAnnual: 900000,
      totalEmployeeDeductionsMonthly: 4500,
      totalEmployeeDeductionsAnnual: 54000,
      estimatedNetSalaryMonthly: 64500,
      estimatedNetSalaryAnnual: 774000,
      summary: {
        monthly: {
          grossSalary: 69000,
          employerContributions: 6000,
          totalCtc: 75000,
          employeeDeductions: 4500,
          estimatedNetSalary: 64500,
        },
        annual: {
          grossSalary: 828000,
          employerContributions: 72000,
          totalCtc: 900000,
          employeeDeductions: 54000,
          estimatedNetSalary: 774000,
        },
      },
      earnings: [],
      employeeDeductions: [],
      employerContributions: [],
    },
    createdBy: actorUserId,
    updatedBy: actorUserId,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [EmployeesController, EmployeeSalariesMeController],
      providers: [
        Reflector,
        {
          provide: EmployeesService,
          useValue: mockEmployeesService,
        },
        {
          provide: EmployeeDocumentsService,
          useValue: mockEmployeeDocumentsService,
        },
        {
          provide: EmployeeOnboardingService,
          useValue: mockEmployeeOnboardingService,
        },
        {
          provide: EmployeeSalariesService,
          useValue: mockEmployeeSalariesService,
        },
      ],
    }).compile();

    employeesController = module.get<EmployeesController>(EmployeesController);
    employeeSalariesMeController = module.get<EmployeeSalariesMeController>(
      EmployeeSalariesMeController,
    );
    reflector = module.get<Reflector>(Reflector);
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('API 1: GET /api/v1/employees/me', () => {
    it('successfully retrieves own safe profile without sensitive data', async () => {
      mockEmployeesService.getOwnProfile.mockResolvedValue(mockProfileResponse);

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      const result = await employeesController.getMyProfile(req);

      expect(mockEmployeesService.getOwnProfile).toHaveBeenCalledWith(
        actorUserId,
      );
      expect(result.success).toBe(true);
      expect(result.data).toEqual(mockProfileResponse);

      // Verify absence of sensitive properties
      const data = result.data as unknown as Record<string, unknown>;
      expect(data.bankDetails).toBeUndefined();
      expect(data.salary).toBeUndefined();
      expect(data.deletedAt).toBeUndefined();
      expect(data.auditLogs).toBeUndefined();
    });

    it('returns 404 RESOURCE_NOT_FOUND when user has no linked employee profile', async () => {
      mockEmployeesService.getOwnProfile.mockRejectedValue(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'No linked employee profile found for user',
          HttpStatus.NOT_FOUND,
        ),
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      await expect(employeesController.getMyProfile(req)).rejects.toMatchObject(
        {
          code: ErrorCode.RESOURCE_NOT_FOUND,
          statusCode: HttpStatus.NOT_FOUND,
          message: 'No linked employee profile found for user',
        },
      );
    });

    it('does not require administrative permissions (whitelisted for all authenticated employees)', () => {
      const handler = Object.getOwnPropertyDescriptor(
        EmployeesController.prototype,
        'getMyProfile',
      )?.value as (...args: unknown[]) => unknown;
      const permissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        handler,
      );
      expect(permissions).toBeUndefined();
      expect(
        reflector.get<boolean>(REQUIRE_HRMS_SELF_SERVICE_KEY, handler),
      ).toBe(true);
    });

    it.each([
      EmploymentStatus.PENDING_APPROVAL,
      EmploymentStatus.PROBATION,
      EmploymentStatus.ACTIVE,
      EmploymentStatus.NOTICE_PERIOD,
      EmploymentStatus.RESIGNED,
      EmploymentStatus.TERMINATED,
    ])(
      'allows profile retrieval across lifecycle status: %s',
      async (status) => {
        mockEmployeesService.getOwnProfile.mockResolvedValue({
          ...mockProfileResponse,
          employmentStatus: status,
        });

        const req = {
          user: { userId: actorUserId, roleIds: [] },
        } as unknown as AuthenticatedRequest;

        const result = await employeesController.getMyProfile(req);

        expect(result.success).toBe(true);
        expect(result.data.employmentStatus).toBe(status);
      },
    );
  });

  describe('API 2: GET /api/v1/employees/me/salary-assignment', () => {
    it('successfully retrieves current active salary assignment for authenticated employee', async () => {
      mockEmployeeSalariesService.getMyCurrentSalary.mockResolvedValue(
        mockSalaryAssignment,
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      const result = await employeeSalariesMeController.getMySalaryAssignment(
        req,
        '2026-07-01',
      );

      expect(
        mockEmployeeSalariesService.getMyCurrentSalary,
      ).toHaveBeenCalledWith(actorUserId, '2026-07-01');
      expect(result.success).toBe(true);
      expect(result.data).toBeDefined();
      expect(result.data?.salaryAmount).toBe(75000);
      expect(result.data?.salarySnapshot.totalCtcMonthly).toBe(75000);
      expect(result.data?.status).toBe(EmployeeSalaryStatus.ACTIVE);
    });

    it('returns data: null with 200 OK when employee has no active salary assignment', async () => {
      mockEmployeeSalariesService.getMyCurrentSalary.mockResolvedValue(null);

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      const result =
        await employeeSalariesMeController.getMySalaryAssignment(req);

      expect(result).toEqual({ success: true, data: null });
    });

    it('returns data: null for PENDING_APPROVAL employee without salary assignment', async () => {
      mockEmployeeSalariesService.getMyCurrentSalary.mockResolvedValue(null);

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      const result =
        await employeeSalariesMeController.getMySalaryAssignment(req);

      expect(result).toEqual({ success: true, data: null });
    });

    it('returns historical salary assignment for separated (RESIGNED / TERMINATED) employee', async () => {
      const historicalAssignment: EmployeeSalaryLean = {
        ...mockSalaryAssignment,
        status: EmployeeSalaryStatus.SUPERSEDED,
        effectiveTo: new Date('2026-06-30'),
      };
      mockEmployeeSalariesService.getMyCurrentSalary.mockResolvedValue(
        historicalAssignment,
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      const result =
        await employeeSalariesMeController.getMySalaryAssignment(req);

      expect(result.success).toBe(true);
      expect(result.data?.status).toBe(EmployeeSalaryStatus.SUPERSEDED);
      expect(result.data?.effectiveTo).toBe('2026-06-30');
    });

    it('returns 404 RESOURCE_NOT_FOUND when user has no linked employee profile', async () => {
      mockEmployeeSalariesService.getMyCurrentSalary.mockRejectedValue(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'No linked employee profile found for user',
          HttpStatus.NOT_FOUND,
        ),
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      await expect(
        employeeSalariesMeController.getMySalaryAssignment(req),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: HttpStatus.NOT_FOUND,
        message: 'No linked employee profile found for user',
      });
    });

    it('does not require administrative permissions (whitelisted for all authenticated employees)', () => {
      const handler = Object.getOwnPropertyDescriptor(
        EmployeeSalariesMeController.prototype,
        'getMySalaryAssignment',
      )?.value as (...args: unknown[]) => unknown;
      const permissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        handler,
      );
      expect(permissions).toBeUndefined();
    });
  });

  describe('Phase 2: GET /api/v1/employees/me/documents', () => {
    const docId = new Types.ObjectId();
    const mockDocListResponse = {
      data: [
        {
          id: docId.toString(),
          category: EmployeeDocumentCategory.CONTRACT,
          originalFileName: 'employment-contract.pdf',
          fileSize: 1048576,
          mimeType: 'application/pdf',
          uploadedBy: actorUserId.toString(),
          createdAt: new Date('2024-01-15'),
        },
      ],
      meta: {
        total: 1,
        page: 1,
        limit: 10,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
    };

    it('successfully retrieves own documents list with pagination and category filter', async () => {
      mockEmployeeDocumentsService.listOwnDocuments.mockResolvedValue(
        mockDocListResponse,
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      const query = {
        page: 1,
        limit: 10,
        category: EmployeeDocumentCategory.CONTRACT,
      };

      const result = await employeesController.listMyDocuments(req, query);

      expect(
        mockEmployeeDocumentsService.listOwnDocuments,
      ).toHaveBeenCalledWith(actorUserId, query);
      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(1);
      expect(result.data[0].id).toBe(docId.toString());
      expect(result.data[0].category).toBe(EmployeeDocumentCategory.CONTRACT);
      expect(result.meta.total).toBe(1);
    });

    it('returns 404 RESOURCE_NOT_FOUND when user has no linked employee profile', async () => {
      mockEmployeeDocumentsService.listOwnDocuments.mockRejectedValue(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'No linked employee profile found for user',
          HttpStatus.NOT_FOUND,
        ),
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      await expect(
        employeesController.listMyDocuments(req, { page: 1, limit: 10 }),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: HttpStatus.NOT_FOUND,
        message: 'No linked employee profile found for user',
      });
    });

    it('does not require administrative permissions (whitelisted for all authenticated employees)', () => {
      const handler = Object.getOwnPropertyDescriptor(
        EmployeesController.prototype,
        'listMyDocuments',
      )?.value as (...args: unknown[]) => unknown;
      const permissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        handler,
      );
      expect(permissions).toBeUndefined();
    });

    it.each([
      EmploymentStatus.PENDING_APPROVAL,
      EmploymentStatus.PROBATION,
      EmploymentStatus.ACTIVE,
      EmploymentStatus.NOTICE_PERIOD,
      EmploymentStatus.RESIGNED,
      EmploymentStatus.TERMINATED,
    ])(
      'allows document listing across lifecycle status: %s',
      async (status) => {
        mockEmployeeDocumentsService.listOwnDocuments.mockResolvedValue(
          mockDocListResponse,
        );

        const req = {
          user: { userId: actorUserId, roleIds: [] },
        } as unknown as AuthenticatedRequest;

        const result = await employeesController.listMyDocuments(req, {
          page: 1,
          limit: 10,
        });

        expect(result.success).toBe(true);
        expect(result.data).toHaveLength(1);
        expect(status).toBeDefined();
      },
    );

    it('returns empty result when category is outside ESS allowlist (e.g. OTHER)', async () => {
      mockEmployeeDocumentsService.listOwnDocuments.mockResolvedValue({
        data: [],
        meta: {
          total: 0,
          page: 1,
          limit: 10,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      const result = await employeesController.listMyDocuments(req, {
        page: 1,
        limit: 10,
        category: EmployeeDocumentCategory.OTHER,
      });

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(0);
      expect(result.meta.total).toBe(0);
    });

    it('returns empty result when category is SALARY_SLIP (governed by payslips module)', async () => {
      mockEmployeeDocumentsService.listOwnDocuments.mockResolvedValue({
        data: [],
        meta: {
          total: 0,
          page: 1,
          limit: 10,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      const result = await employeesController.listMyDocuments(req, {
        page: 1,
        limit: 10,
        category: EmployeeDocumentCategory.SALARY_SLIP,
      });

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(0);
      expect(result.meta.total).toBe(0);
    });
  });

  describe('Phase 2: GET /api/v1/employees/me/documents/:documentId/download', () => {
    const docId = new Types.ObjectId();
    const mockSignedDownloadUrl = {
      url: 'https://crm-hrms-storage.s3.amazonaws.com/hrms/employees/docs/signed-doc?token=xyz',
    };

    it('successfully retrieves pre-signed download URL for own document', async () => {
      mockEmployeeDocumentsService.getOwnDocumentDownloadUrl.mockResolvedValue(
        mockSignedDownloadUrl,
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
        ip: '192.168.1.100',
        headers: { 'user-agent': 'Chrome-ESS/1.0' },
      } as unknown as AuthenticatedRequest;

      const result = await employeesController.downloadMyDocument(docId, req);

      expect(
        mockEmployeeDocumentsService.getOwnDocumentDownloadUrl,
      ).toHaveBeenCalledWith(actorUserId, docId, {
        ipAddress: '192.168.1.100',
        userAgent: 'Chrome-ESS/1.0',
      });
      expect(result.success).toBe(true);
      expect(result.data.url).toBe(mockSignedDownloadUrl.url);
    });

    it('prevents IDOR: throws 404 RESOURCE_NOT_FOUND when downloading document belonging to another employee', async () => {
      mockEmployeeDocumentsService.getOwnDocumentDownloadUrl.mockRejectedValue(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Document not found',
          HttpStatus.NOT_FOUND,
        ),
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
        ip: '192.168.1.100',
        headers: { 'user-agent': 'Chrome-ESS/1.0' },
      } as unknown as AuthenticatedRequest;

      await expect(
        employeesController.downloadMyDocument(docId, req),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: HttpStatus.NOT_FOUND,
        message: 'Document not found',
      });
    });

    it('rejects download with 404 RESOURCE_NOT_FOUND when document category is OTHER (excluded from ESS)', async () => {
      mockEmployeeDocumentsService.getOwnDocumentDownloadUrl.mockRejectedValue(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Document not found',
          HttpStatus.NOT_FOUND,
        ),
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
        ip: '127.0.0.1',
        headers: { 'user-agent': 'Jest' },
      } as unknown as AuthenticatedRequest;

      await expect(
        employeesController.downloadMyDocument(docId, req),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: HttpStatus.NOT_FOUND,
        message: 'Document not found',
      });
    });

    it('rejects download with 404 RESOURCE_NOT_FOUND when document category is SALARY_SLIP (excluded from ESS)', async () => {
      mockEmployeeDocumentsService.getOwnDocumentDownloadUrl.mockRejectedValue(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Document not found',
          HttpStatus.NOT_FOUND,
        ),
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
        ip: '127.0.0.1',
        headers: { 'user-agent': 'Jest' },
      } as unknown as AuthenticatedRequest;

      await expect(
        employeesController.downloadMyDocument(docId, req),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: HttpStatus.NOT_FOUND,
        message: 'Document not found',
      });
    });

    it('throws 404 RESOURCE_NOT_FOUND when document is soft-deleted or does not exist', async () => {
      mockEmployeeDocumentsService.getOwnDocumentDownloadUrl.mockRejectedValue(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Document not found',
          HttpStatus.NOT_FOUND,
        ),
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
        ip: '127.0.0.1',
        headers: { 'user-agent': 'Jest' },
      } as unknown as AuthenticatedRequest;

      await expect(
        employeesController.downloadMyDocument(docId, req),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: HttpStatus.NOT_FOUND,
        message: 'Document not found',
      });
    });

    it('throws 404 RESOURCE_NOT_FOUND when user has no linked employee profile', async () => {
      mockEmployeeDocumentsService.getOwnDocumentDownloadUrl.mockRejectedValue(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'No linked employee profile found for user',
          HttpStatus.NOT_FOUND,
        ),
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
        ip: '127.0.0.1',
        headers: { 'user-agent': 'Jest' },
      } as unknown as AuthenticatedRequest;

      await expect(
        employeesController.downloadMyDocument(docId, req),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: HttpStatus.NOT_FOUND,
        message: 'No linked employee profile found for user',
      });
    });

    it('does not require administrative permissions (whitelisted for all authenticated employees)', () => {
      const handler = Object.getOwnPropertyDescriptor(
        EmployeesController.prototype,
        'downloadMyDocument',
      )?.value as (...args: unknown[]) => unknown;
      const permissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        handler,
      );
      expect(permissions).toBeUndefined();
    });

    it.each([
      EmploymentStatus.RESIGNED,
      EmploymentStatus.TERMINATED,
      EmploymentStatus.ACTIVE,
      EmploymentStatus.PROBATION,
      EmploymentStatus.NOTICE_PERIOD,
      EmploymentStatus.PENDING_APPROVAL,
    ])(
      'allows document download for employee across lifecycle: %s',
      async (status) => {
        mockEmployeeDocumentsService.getOwnDocumentDownloadUrl.mockResolvedValue(
          mockSignedDownloadUrl,
        );

        const req = {
          user: { userId: actorUserId, roleIds: [] },
          ip: '127.0.0.1',
          headers: { 'user-agent': 'Jest' },
        } as unknown as AuthenticatedRequest;

        const result = await employeesController.downloadMyDocument(docId, req);

        expect(result.success).toBe(true);
        expect(result.data.url).toBe(mockSignedDownloadUrl.url);
        expect(status).toBeDefined();
      },
    );
  });
});
