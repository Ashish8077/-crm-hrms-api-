import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { EmployeesController } from './employees.controller';
import { EmployeesService } from './employees.service';
import { EmployeeDocumentsService } from './employee-documents.service';
import { EmployeeOnboardingService } from './services/employee-onboarding.service';
import {
  InvitationTokenStatus,
  OnboardingStatus,
} from './constants/onboarding.constant';
import {
  PermissionAction,
  PermissionKey,
  PermissionModule,
} from '../permissions/constants/permission.constant';
import {
  REQUIRE_ANY_PERMISSION_KEY,
  REQUIRE_PERMISSIONS_KEY,
} from '../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import { Gender } from './constants/employee.constant';
import { EmployeeDocumentCategory } from './constants/employee-document.constant';
import { UploadOnboardingDocumentDto } from './dto/upload-onboarding-document.dto';
import {
  AllowedOnboardingApprovalStatus,
  ApproveOnboardingDto,
} from './dto/approve-onboarding.dto';
import { RejectOnboardingDto } from './dto/reject-onboarding.dto';

describe('EmployeesController', () => {
  let controller: EmployeesController;
  let reflector: Reflector;

  const mockEmployeesService = {
    create: jest.fn(),
    list: jest.fn(),
    lookup: jest.fn(),
    lookupForActor: jest.fn(),
    getById: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    inviteEmployee: jest.fn(),
    resendInvite: jest.fn(),
    revokeInvite: jest.fn(),
    getOwnProfile: jest.fn(),
    getBankDetails: jest.fn(),
    updateBankDetails: jest.fn(),
    assertHrDirectoryAccessForActor: jest.fn().mockResolvedValue(undefined),
  };

  const mockEmployeeDocumentsService = {
    uploadDocument: jest.fn(),
    listDocuments: jest.fn(),
    getDocumentDownloadUrl: jest.fn(),
    deleteDocument: jest.fn(),
    listOwnDocuments: jest.fn(),
    getOwnDocumentDownloadUrl: jest.fn(),
  };

  const mockEmployeeOnboardingService = {
    getMyOnboardingDetails: jest.fn(),
    completeProfile: jest.fn(),
    submitBankDetails: jest.fn(),
    uploadOnboardingDocument: jest.fn(),
    getOnboardingDocumentDownloadUrl: jest.fn(),
    getAdminEmployeeOnboarding: jest.fn(),
    approveOnboarding: jest.fn(),
    rejectOnboarding: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockEmployeesService.assertHrDirectoryAccessForActor.mockResolvedValue(
      undefined,
    );

    const module: TestingModule = await Test.createTestingModule({
      controllers: [EmployeesController],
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
      ],
    }).compile();

    controller = module.get<EmployeesController>(EmployeesController);
    reflector = module.get<Reflector>(Reflector);
  });

  describe('POST /employees/:id/invite', () => {
    it('should have RequirePermissions decorator with employees.assign permission', () => {
      const inviteHandler = Object.getOwnPropertyDescriptor(
        EmployeesController.prototype,
        'invite',
      )?.value as (...args: unknown[]) => unknown;

      const requiredPermissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        inviteHandler,
      );

      const expectedPermission = PermissionKey.of(
        PermissionModule.EMPLOYEES,
        PermissionAction.ASSIGN,
      );

      expect(requiredPermissions).toBeDefined();
      expect(requiredPermissions).toContain(expectedPermission);
      expect(expectedPermission).toBe('employees.assign');
    });

    it('should call employeesService.inviteEmployee with correct parameters and return formatted response', async () => {
      const empId = new Types.ObjectId();
      const userId = new Types.ObjectId();

      const mockRequest = {
        ip: '192.168.1.100',
        headers: { 'user-agent': 'Chrome/TestAgent' },
        user: { userId },
      } as unknown as AuthenticatedRequest;

      const mockServiceResult = {
        employeeId: empId.toString(),
        email: 'emp@example.com',
        onboardingStatus: OnboardingStatus.INVITED,
        invitationStatus: InvitationTokenStatus.PENDING,
        expiresAt: new Date(),
        emailSent: true,
        message: 'Invitation created and email sent successfully.',
      };

      mockEmployeesService.inviteEmployee.mockResolvedValue(mockServiceResult);

      const response = await controller.invite(empId, mockRequest);

      expect(mockEmployeesService.inviteEmployee).toHaveBeenCalledWith(
        empId,
        userId,
        {
          ipAddress: '192.168.1.100',
          userAgent: 'Chrome/TestAgent',
        },
      );

      expect(response).toEqual({
        success: true,
        data: mockServiceResult,
        message: 'Invitation created and email sent successfully.',
      });
    });
  });

  describe('POST /employees/:id/invite/resend & DELETE /employees/:id/invite', () => {
    it('enforces employees.assign permission on resendInvite and revokeInvite handlers', () => {
      const expectedPermission = PermissionKey.of(
        PermissionModule.EMPLOYEES,
        PermissionAction.ASSIGN,
      );

      for (const methodName of ['resendInvite', 'revokeInvite'] as const) {
        const handler = Object.getOwnPropertyDescriptor(
          EmployeesController.prototype,
          methodName,
        )?.value as (...args: unknown[]) => unknown;
        const requiredPermissions = reflector.get<string[]>(
          REQUIRE_PERMISSIONS_KEY,
          handler,
        );
        expect(requiredPermissions).toContain(expectedPermission);
      }
    });

    it('delegates resendInvite to employeesService.resendInvite', async () => {
      const empId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      const mockRequest = {
        ip: '192.168.1.100',
        headers: { 'user-agent': 'Chrome/TestAgent' },
        user: { userId },
      } as unknown as AuthenticatedRequest;
      const mockServiceResult = {
        employeeId: empId.toString(),
        email: 'emp@example.com',
        onboardingStatus: OnboardingStatus.INVITED,
        invitationStatus: InvitationTokenStatus.PENDING,
        expiresAt: new Date(),
        emailSent: true,
        message: 'Invitation created and email sent successfully.',
      };
      mockEmployeesService.resendInvite.mockResolvedValue(mockServiceResult);

      const response = await controller.resendInvite(empId, mockRequest);

      expect(mockEmployeesService.resendInvite).toHaveBeenCalledWith(
        empId,
        userId,
        { ipAddress: '192.168.1.100', userAgent: 'Chrome/TestAgent' },
      );
      expect(response).toEqual({
        success: true,
        data: mockServiceResult,
        message: 'Invitation created and email sent successfully.',
      });
    });

    it('delegates revokeInvite to employeesService.revokeInvite', async () => {
      const empId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      const mockRequest = {
        ip: '192.168.1.100',
        headers: { 'user-agent': 'Chrome/TestAgent' },
        user: { userId },
      } as unknown as AuthenticatedRequest;
      const mockServiceResult = {
        employeeId: empId.toString(),
        onboardingStatus: OnboardingStatus.PENDING_INVITE,
        invitationStatus: InvitationTokenStatus.REVOKED,
        message: 'Invitation revoked successfully.',
      };
      mockEmployeesService.revokeInvite.mockResolvedValue(mockServiceResult);

      const response = await controller.revokeInvite(empId, mockRequest);

      expect(mockEmployeesService.revokeInvite).toHaveBeenCalledWith(
        empId,
        userId,
        { ipAddress: '192.168.1.100', userAgent: 'Chrome/TestAgent' },
      );
      expect(response).toEqual({
        success: true,
        data: mockServiceResult,
        message: 'Invitation revoked successfully.',
      });
    });
  });

  describe('Self-Service Onboarding Endpoints', () => {
    const userId = new Types.ObjectId();
    const roleIds = [new Types.ObjectId()];
    const mockRequest = {
      ip: '10.0.0.1',
      headers: { 'user-agent': 'Browser/Test' },
      user: { userId, roleIds },
    } as unknown as AuthenticatedRequest;

    const mockOnboardingResponse = {
      employeeId: '507f1f77bcf86cd799439011',
      employeeCode: 'EMP-0001',
      firstName: 'Jane',
      lastName: 'Smith',
      workEmail: 'jane@company.com',
      onboardingStatus: OnboardingStatus.IN_PROGRESS,
      onboardingChecklist: {
        accountActivated: true,
        profileCompleted: false,
        bankDetailsSubmitted: false,
        documentsSubmitted: false,
        verifiedAt: null,
        verifiedBy: null,
        remarks: null,
      },
      incompleteSections: ['profile', 'bank_details', 'documents'],
      profile: {
        dateOfJoining: new Date(),
        departmentId: 'dept1',
        designationId: 'desig1',
        branchId: 'branch1',
      },
      bankDetails: null,
      documents: [],
    };

    it('GET /employees/me/onboarding delegates to employeeOnboardingService.getMyOnboardingDetails', async () => {
      mockEmployeeOnboardingService.getMyOnboardingDetails.mockResolvedValue(
        mockOnboardingResponse,
      );

      const result = await controller.getMyOnboarding(mockRequest);

      expect(
        mockEmployeeOnboardingService.getMyOnboardingDetails,
      ).toHaveBeenCalledWith(userId, roleIds);
      expect(result).toEqual({ success: true, data: mockOnboardingResponse });
    });

    it('PATCH /employees/me/onboarding/profile delegates to completeProfile with client metadata', async () => {
      const profileDto = {
        dateOfBirth: '1995-05-15',
        gender: Gender.FEMALE,
        phoneNumber: '+91 9876543210',
        address: '123 Main St, Mumbai',
      };

      mockEmployeeOnboardingService.completeProfile.mockResolvedValue({
        ...mockOnboardingResponse,
        profile: {
          ...mockOnboardingResponse.profile,
          ...profileDto,
        },
      });

      const result = await controller.completeMyProfile(
        profileDto,
        mockRequest,
      );

      expect(
        mockEmployeeOnboardingService.completeProfile,
      ).toHaveBeenCalledWith(userId, roleIds, profileDto, {
        ipAddress: '10.0.0.1',
        userAgent: 'Browser/Test',
      });
      expect(result.success).toBe(true);
    });

    it('PATCH /employees/me/onboarding/bank-details delegates to submitBankDetails with client metadata', async () => {
      const bankDto = {
        accountHolderName: 'Jane Smith',
        accountNumber: '123456789012',
        ifscCode: 'HDFC0001234',
        bankName: 'HDFC Bank',
      };

      mockEmployeeOnboardingService.submitBankDetails.mockResolvedValue({
        ...mockOnboardingResponse,
        bankDetails: {
          accountHolderName: 'Jane Smith',
          bankName: 'HDFC Bank',
          ifscCode: 'HDFC0001234',
          accountNumber: '********9012',
        },
      });

      const result = await controller.submitMyBankDetails(bankDto, mockRequest);

      expect(
        mockEmployeeOnboardingService.submitBankDetails,
      ).toHaveBeenCalledWith(userId, roleIds, bankDto, {
        ipAddress: '10.0.0.1',
        userAgent: 'Browser/Test',
      });
      expect(result.success).toBe(true);
    });

    it('POST /employees/me/onboarding/documents delegates to uploadOnboardingDocument with file and metadata', async () => {
      const mockFile = {
        buffer: Buffer.from('%PDF-1.4 test'),
        originalname: 'id.pdf',
        mimetype: 'application/pdf',
        size: 100,
      } as Express.Multer.File;

      const docDto: UploadOnboardingDocumentDto = {
        category: EmployeeDocumentCategory.ID_PROOF,
      };

      mockEmployeeOnboardingService.uploadOnboardingDocument.mockResolvedValue(
        mockOnboardingResponse,
      );

      const result = await controller.uploadMyOnboardingDocument(
        mockFile,
        docDto,
        mockRequest,
      );

      expect(
        mockEmployeeOnboardingService.uploadOnboardingDocument,
      ).toHaveBeenCalledWith(userId, roleIds, mockFile, docDto, {
        ipAddress: '10.0.0.1',
        userAgent: 'Browser/Test',
      });
      expect(result.success).toBe(true);
    });

    it('GET /employees/me/onboarding/documents/:documentId/download delegates to getOnboardingDocumentDownloadUrl with metadata', async () => {
      const mockDocId = new Types.ObjectId();
      const mockDownloadResult = {
        url: 'https://s3.bucket/download-signed-url',
      };

      mockEmployeeOnboardingService.getOnboardingDocumentDownloadUrl.mockResolvedValue(
        mockDownloadResult,
      );

      const result = await controller.downloadMyOnboardingDocument(
        mockDocId,
        mockRequest,
      );

      expect(
        mockEmployeeOnboardingService.getOnboardingDocumentDownloadUrl,
      ).toHaveBeenCalledWith(userId, roleIds, mockDocId, {
        ipAddress: '10.0.0.1',
        userAgent: 'Browser/Test',
      });
      expect(result).toEqual({ success: true, data: mockDownloadResult });
    });
  });

  describe('Admin Visibility: GET /employees/:id/onboarding', () => {
    it('has RequirePermissions decorator with employees.view permission', () => {
      const adminHandler = Object.getOwnPropertyDescriptor(
        EmployeesController.prototype,
        'getEmployeeOnboarding',
      )?.value as (...args: unknown[]) => unknown;

      const requiredPermissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        adminHandler,
      );

      const expectedPermission = PermissionKey.of(
        PermissionModule.EMPLOYEES,
        PermissionAction.VIEW,
      );

      expect(requiredPermissions).toBeDefined();
      expect(requiredPermissions).toContain(expectedPermission);
    });

    it('delegates to employeeOnboardingService.getAdminEmployeeOnboarding', async () => {
      const empId = new Types.ObjectId();
      const mockAdminResult = {
        employeeId: empId.toString(),
        employeeCode: 'EMP-0001',
        firstName: 'Jane',
        lastName: 'Smith',
        workEmail: 'jane@company.com',
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
        onboardingChecklist: {
          accountActivated: true,
          profileCompleted: false,
          bankDetailsSubmitted: false,
          documentsSubmitted: false,
          verifiedAt: null,
          verifiedBy: null,
          remarks: null,
        },
        incompleteSections: ['profile', 'bank_details', 'documents'],
        profile: {
          dateOfJoining: new Date(),
          departmentId: 'dept1',
          designationId: 'desig1',
          branchId: 'branch1',
        },
        bankDetails: null,
        documents: [],
      };

      mockEmployeeOnboardingService.getAdminEmployeeOnboarding.mockResolvedValue(
        mockAdminResult,
      );

      const req = {
        user: { userId: new Types.ObjectId(), roleIds: [] },
      } as unknown as AuthenticatedRequest;
      const result = await controller.getEmployeeOnboarding(empId, req);

      expect(
        mockEmployeesService.assertHrDirectoryAccessForActor,
      ).toHaveBeenCalledWith(req.user);
      expect(
        mockEmployeeOnboardingService.getAdminEmployeeOnboarding,
      ).toHaveBeenCalledWith(empId);
      expect(result).toEqual({ success: true, data: mockAdminResult });
    });

    it('fails closed with 401 UNAUTHORIZED when request.user is missing on HR directory endpoints', async () => {
      const empId = new Types.ObjectId();
      const docId = new Types.ObjectId();

      await expect(
        controller.getEmployeeOnboarding(empId, undefined),
      ).rejects.toMatchObject({ statusCode: 401 });
      await expect(
        controller.listDocuments(empId, {}, undefined),
      ).rejects.toMatchObject({ statusCode: 401 });
      await expect(
        controller.downloadDocument(empId, docId, {} as AuthenticatedRequest),
      ).rejects.toMatchObject({ statusCode: 401 });
      await expect(controller.lookup({}, undefined)).rejects.toMatchObject({
        statusCode: 401,
      });
      expect(mockEmployeesService.lookup).not.toHaveBeenCalled();
    });

    it('enforces assertHrDirectoryAccessForActor on HR document, onboarding mutation, and employee CRUD endpoints', async () => {
      const empId = new Types.ObjectId();
      const docId = new Types.ObjectId();
      const actorId = new Types.ObjectId();
      const req = {
        user: { userId: actorId, roleIds: [] },
        ip: '127.0.0.1',
        headers: { 'user-agent': 'Jest' },
      } as unknown as AuthenticatedRequest;

      mockEmployeesService.create.mockResolvedValue({ id: empId.toString() });
      mockEmployeesService.delete.mockResolvedValue({ deleted: true });
      mockEmployeeDocumentsService.listDocuments.mockResolvedValue({
        data: [],
        meta: { total: 0, page: 1, limit: 10, totalPages: 0 },
      });
      mockEmployeeDocumentsService.getDocumentDownloadUrl.mockResolvedValue({
        url: 'https://signed.example/doc',
      });
      mockEmployeeDocumentsService.uploadDocument.mockResolvedValue({
        id: docId.toString(),
      });
      mockEmployeeDocumentsService.deleteDocument.mockResolvedValue({
        deleted: true,
      });

      await controller.create({} as never, req);
      await controller.delete(empId, req);
      await controller.listDocuments(
        empId,
        { page: 1, limit: 10, category: EmployeeDocumentCategory.SALARY_SLIP },
        req,
      );
      expect(mockEmployeeDocumentsService.listDocuments).toHaveBeenCalledWith(
        empId,
        { page: 1, limit: 10, category: EmployeeDocumentCategory.SALARY_SLIP },
      );
      await controller.downloadDocument(empId, docId, req);
      await controller.uploadDocument(
        empId,
        { buffer: Buffer.from('x') } as Express.Multer.File,
        {} as never,
        req,
      );
      await controller.deleteDocument(empId, docId, req);

      expect(
        mockEmployeesService.assertHrDirectoryAccessForActor,
      ).toHaveBeenCalledTimes(6);
    });
  });

  describe('HR Approval: PATCH /employees/:id/onboarding/approve', () => {
    it('has RequirePermissions decorator with onboarding.approve permission', () => {
      const approveHandler = Object.getOwnPropertyDescriptor(
        EmployeesController.prototype,
        'approveOnboarding',
      )?.value as (...args: unknown[]) => unknown;

      const requiredPermissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        approveHandler,
      );

      const expectedPermission = PermissionKey.of(
        PermissionModule.ONBOARDING,
        PermissionAction.APPROVE,
      );

      expect(requiredPermissions).toBeDefined();
      expect(requiredPermissions).toContain(expectedPermission);
      expect(expectedPermission).toBe('onboarding.approve');
    });

    it('delegates to employeeOnboardingService.approveOnboarding with caller context', async () => {
      const empId = new Types.ObjectId();
      const actorId = new Types.ObjectId().toString();
      const dto: ApproveOnboardingDto = {
        employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE,
        remarks: 'All documents verified',
      };
      const mockResult = {
        id: empId.toString(),
        employmentStatus: 'ACTIVE',
      };
      mockEmployeeOnboardingService.approveOnboarding.mockResolvedValue(
        mockResult,
      );

      const req = {
        user: { userId: actorId, roleIds: [] },
        ip: '127.0.0.1',
        headers: { 'user-agent': 'Jest' },
      } as unknown as AuthenticatedRequest;

      const result = await controller.approveOnboarding(empId, dto, req);

      expect(
        mockEmployeeOnboardingService.approveOnboarding,
      ).toHaveBeenCalledWith(empId, dto, actorId, {
        ipAddress: '127.0.0.1',
        userAgent: 'Jest',
      });
      expect(result).toEqual({ success: true, data: mockResult });
    });
  });

  describe('HR Rejection: PATCH /employees/:id/onboarding/reject', () => {
    it('has RequirePermissions decorator with onboarding.approve permission', () => {
      const rejectHandler = Object.getOwnPropertyDescriptor(
        EmployeesController.prototype,
        'rejectOnboarding',
      )?.value as (...args: unknown[]) => unknown;

      const requiredPermissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        rejectHandler,
      );

      const expectedPermission = PermissionKey.of(
        PermissionModule.ONBOARDING,
        PermissionAction.APPROVE,
      );

      expect(requiredPermissions).toBeDefined();
      expect(requiredPermissions).toContain(expectedPermission);
      expect(expectedPermission).toBe('onboarding.approve');
    });

    it('delegates to employeeOnboardingService.rejectOnboarding with caller context', async () => {
      const empId = new Types.ObjectId();
      const actorId = new Types.ObjectId().toString();
      const dto: RejectOnboardingDto = {
        reason: 'ID Proof copy is blurry, please re-upload clear scan',
      };
      const mockResult = {
        id: empId.toString(),
        employmentStatus: 'PENDING_APPROVAL',
      };
      mockEmployeeOnboardingService.rejectOnboarding.mockResolvedValue(
        mockResult,
      );

      const req = {
        user: { userId: actorId, roleIds: [] },
        ip: '10.0.0.1',
        headers: { 'user-agent': 'Chrome' },
      } as unknown as AuthenticatedRequest;

      const result = await controller.rejectOnboarding(empId, dto, req);

      expect(
        mockEmployeeOnboardingService.rejectOnboarding,
      ).toHaveBeenCalledWith(empId, dto, actorId, {
        ipAddress: '10.0.0.1',
        userAgent: 'Chrome',
      });
      expect(result).toEqual({ success: true, data: mockResult });
    });
  });

  describe('getMyProfile', () => {
    it('delegates to employeesService.getOwnProfile using request.user.userId', async () => {
      const actorUserId = new Types.ObjectId();
      const mockProfile = {
        id: new Types.ObjectId().toString(),
        employeeCode: 'EMP-001',
        firstName: 'John',
        lastName: 'Doe',
        workEmail: 'john.doe@company.com',
        departmentName: 'Engineering',
        designationName: 'Software Engineer',
        branchName: 'HQ',
        reportingManagerName: null,
        employmentType: 'FULL_TIME',
        employmentStatus: 'ACTIVE',
      };
      mockEmployeesService.getOwnProfile.mockResolvedValue(mockProfile);

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      const result = await controller.getMyProfile(req);

      expect(mockEmployeesService.getOwnProfile).toHaveBeenCalledWith(
        actorUserId,
      );
      expect(result).toEqual({ success: true, data: mockProfile });
    });

    it('does not require administrative permissions (accessible to all authenticated employees)', () => {
      const handler = Object.getOwnPropertyDescriptor(
        EmployeesController.prototype,
        'getMyProfile',
      )?.value as (...args: unknown[]) => unknown;
      const permissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        handler,
      );
      expect(permissions).toBeUndefined();
    });
  });

  describe('listMyDocuments', () => {
    it('delegates to employeeDocumentsService.listOwnDocuments using request.user.userId', async () => {
      const actorUserId = new Types.ObjectId();
      const mockResult = {
        data: [
          {
            id: new Types.ObjectId().toString(),
            category: EmployeeDocumentCategory.CONTRACT,
            originalFileName: 'contract.pdf',
            fileSize: 2048,
            mimeType: 'application/pdf',
            uploadedBy: actorUserId.toString(),
            createdAt: new Date(),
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
      mockEmployeeDocumentsService.listOwnDocuments.mockResolvedValue(
        mockResult,
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      const query = {
        page: 1,
        limit: 10,
        category: EmployeeDocumentCategory.CONTRACT,
      };
      const result = await controller.listMyDocuments(req, query);

      expect(
        mockEmployeeDocumentsService.listOwnDocuments,
      ).toHaveBeenCalledWith(actorUserId, query);
      expect(result).toEqual({ success: true, ...mockResult });
    });

    it('does not require administrative permissions (accessible to all authenticated employees)', () => {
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
  });

  describe('downloadMyDocument', () => {
    it('delegates to employeeDocumentsService.getOwnDocumentDownloadUrl with user id, documentId, and metadata', async () => {
      const actorUserId = new Types.ObjectId();
      const docId = new Types.ObjectId();
      const mockDownloadUrl = { url: 'https://s3.aws.com/signed-url' };
      mockEmployeeDocumentsService.getOwnDocumentDownloadUrl.mockResolvedValue(
        mockDownloadUrl,
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
        ip: '127.0.0.1',
        headers: { 'user-agent': 'Chrome-ESS' },
      } as unknown as AuthenticatedRequest;

      const result = await controller.downloadMyDocument(docId, req);

      expect(
        mockEmployeeDocumentsService.getOwnDocumentDownloadUrl,
      ).toHaveBeenCalledWith(actorUserId, docId, {
        ipAddress: '127.0.0.1',
        userAgent: 'Chrome-ESS',
      });
      expect(result).toEqual({ success: true, data: mockDownloadUrl });
    });

    it('does not require administrative permissions (accessible to all authenticated employees)', () => {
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
  });

  describe('GET / PATCH /employees/:id/bank-details', () => {
    it('requires employees.view on GET :id/bank-details and employees.edit on PATCH :id/bank-details', () => {
      const getHandler = Object.getOwnPropertyDescriptor(
        EmployeesController.prototype,
        'getBankDetails',
      )?.value as (...args: unknown[]) => unknown;
      const patchHandler = Object.getOwnPropertyDescriptor(
        EmployeesController.prototype,
        'updateBankDetails',
      )?.value as (...args: unknown[]) => unknown;

      expect(
        reflector.get<string[]>(REQUIRE_PERMISSIONS_KEY, getHandler),
      ).toContain('employees.view');
      expect(
        reflector.get<string[]>(REQUIRE_PERMISSIONS_KEY, patchHandler),
      ).toContain('employees.edit');
    });

    it('PATCH /employees/:id/bank-details delegates to employeesService.updateBankDetails with client metadata', async () => {
      const empId = new Types.ObjectId();
      const actorId = new Types.ObjectId();
      const dto = {
        accountHolderName: 'John Doe',
        accountNumber: '123456789012',
        ifscCode: 'hdfc0001234',
        bankName: 'HDFC Bank',
        branchName: 'Koramangala',
      };
      const masked = {
        accountHolderName: 'John Doe',
        accountNumber: '********9012',
        ifscCode: 'HDFC0001234',
        bankName: 'HDFC Bank',
        branchName: 'Koramangala',
      };
      mockEmployeesService.updateBankDetails.mockResolvedValue(masked);

      const req = {
        user: { userId: actorId },
        ip: '10.10.1.5',
        headers: { 'user-agent': 'HR-Portal' },
      } as unknown as AuthenticatedRequest;

      const result = await controller.updateBankDetails(empId, dto, req);

      expect(mockEmployeesService.updateBankDetails).toHaveBeenCalledWith(
        empId,
        dto,
        actorId,
        { ipAddress: '10.10.1.5', userAgent: 'HR-Portal' },
      );
      expect(result).toEqual({ success: true, data: masked });
    });
  });

  describe('GET /employees/lookup', () => {
    it('guards lookup with non-ESS management permissions and delegates to lookupForActor with user context', async () => {
      const handler = Object.getOwnPropertyDescriptor(
        EmployeesController.prototype,
        'lookup',
      )?.value as (...args: unknown[]) => unknown;
      const anyPermissions = reflector.get<string[]>(
        REQUIRE_ANY_PERMISSION_KEY,
        handler,
      );
      expect(anyPermissions).toContain(PermissionKeys.EMPLOYEES_VIEW);
      expect(anyPermissions).toContain(PermissionKeys.EMPLOYEES_ASSIGN);
      expect(anyPermissions).toContain(PermissionKeys.ATTENDANCE_VIEW);
      expect(anyPermissions).toContain(PermissionKeys.LEAVE_BALANCES_ALLOCATE);
      expect(anyPermissions).toContain(PermissionKeys.EMPLOYEE_SALARIES_ASSIGN);
      expect(anyPermissions).not.toContain(PermissionKeys.ATTENDANCE_CREATE);
      expect(anyPermissions).not.toContain(PermissionKeys.LEAVE_REQUESTS_APPLY);
      expect(anyPermissions).not.toContain(PermissionKeys.PAYSLIPS_VIEW_OWN);

      const lookupResult = {
        data: [
          {
            id: '65b1c9e8d4a3e2f1a8b9c111',
            employeeId: '65b1c9e8d4a3e2f1a8b9c111',
            employeeCode: 'EMP-101',
            firstName: 'Aarav',
            lastName: 'Sharma',
            employmentStatus: 'active',
          },
        ],
        meta: { page: 1, limit: 25, total: 1500, totalPages: 60 },
      };
      mockEmployeesService.lookupForActor.mockResolvedValue(lookupResult);

      const userId = new Types.ObjectId();
      const roleIds = [new Types.ObjectId()];
      const mockRequest = {
        user: { userId, roleIds },
      } as unknown as AuthenticatedRequest;
      const query = {
        search: 'aarav',
        purpose: 'attendance' as never,
        page: 1,
        limit: 25,
      };
      const response = await controller.lookup(query, mockRequest);
      expect(mockEmployeesService.lookupForActor).toHaveBeenCalledWith(
        userId,
        roleIds,
        query,
      );
      expect(response).toEqual({
        success: true,
        data: lookupResult.data,
        meta: lookupResult.meta,
      });
    });
  });

  describe('PATCH /employees/:id', () => {
    it('requires employees.edit permission and delegates Edit Employee payload to employeesService.update', async () => {
      const handler = Object.getOwnPropertyDescriptor(
        EmployeesController.prototype,
        'update',
      )?.value as (...args: unknown[]) => unknown;
      const permissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        handler,
      );
      expect(permissions).toContain('employees.edit');

      const empId = new Types.ObjectId();
      const actorId = new Types.ObjectId();
      const dto = {
        firstName: 'Disha',
        lastName: 'Updated',
        workEmail: 'disha.updated@company.com',
        dateOfJoining: new Date('2026-04-15'),
        isRemoteAllowed: true,
      };
      const updated = {
        id: empId.toString(),
        employeeCode: 'SMS/2026/08',
        ...dto,
      };
      mockEmployeesService.update.mockResolvedValue(updated);

      const req = {
        user: { userId: actorId },
        ip: '127.0.0.1',
        headers: { 'user-agent': 'Jest' },
      } as unknown as AuthenticatedRequest;

      const response = await controller.update(empId, dto, req);

      expect(mockEmployeesService.update).toHaveBeenCalledWith(
        empId,
        dto,
        actorId,
        {
          ipAddress: '127.0.0.1',
          userAgent: 'Jest',
        },
      );
      expect(response).toEqual({ success: true, data: updated });
    });
  });
});
