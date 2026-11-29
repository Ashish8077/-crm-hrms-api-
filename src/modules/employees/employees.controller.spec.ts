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
import { REQUIRE_PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import { Gender } from './constants/employee.constant';
import { EmployeeDocumentCategory } from './constants/employee-document.constant';
import { UploadOnboardingDocumentDto } from './dto/upload-onboarding-document.dto';

describe('EmployeesController', () => {
  let controller: EmployeesController;
  let reflector: Reflector;

  const mockEmployeesService = {
    create: jest.fn(),
    list: jest.fn(),
    getById: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    linkUser: jest.fn(),
    inviteEmployee: jest.fn(),
  };

  const mockEmployeeDocumentsService = {
    uploadDocument: jest.fn(),
    listDocuments: jest.fn(),
    getDocumentDownloadUrl: jest.fn(),
    deleteDocument: jest.fn(),
  };

  const mockEmployeeOnboardingService = {
    getMyOnboardingDetails: jest.fn(),
    completeProfile: jest.fn(),
    submitBankDetails: jest.fn(),
    uploadOnboardingDocument: jest.fn(),
    getAdminEmployeeOnboarding: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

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

      const result = await controller.getEmployeeOnboarding(empId);

      expect(
        mockEmployeeOnboardingService.getAdminEmployeeOnboarding,
      ).toHaveBeenCalledWith(empId);
      expect(result).toEqual({ success: true, data: mockAdminResult });
    });
  });
});
