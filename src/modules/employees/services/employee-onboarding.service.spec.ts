/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment */
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
import { ClientSession, Types } from 'mongoose';
import { HttpStatus } from '@nestjs/common';
import { EmployeeOnboardingService } from './employee-onboarding.service';
import { EmployeeRepository } from '../repositories/employee.repository';
import { EmployeeDocumentRepository } from '../repositories/employee-document.repository';
import { StorageService } from '../../storage/storage.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuthorizationService } from '../../authorization/authorization.service';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import {
  EmploymentStatus,
  EmploymentType,
  Gender,
} from '../constants/employee.constant';
import { OnboardingStatus } from '../constants/onboarding.constant';
import { EmployeeDocumentCategory } from '../constants/employee-document.constant';
import * as fileSigUtil from '../../../common/utils/file-signature.util';
import { EmployeeStatusHistoryRepository } from '../repositories/employee-status-history.repository';
import { UserRepository } from '../../users/repositories/user.repository';
import { AllowedOnboardingApprovalStatus } from '../dto/approve-onboarding.dto';
import { UserStatus } from '../../users/constants/user-status.constant';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';

describe('EmployeeOnboardingService', () => {
  let service: EmployeeOnboardingService;
  let employeeRepo: jest.Mocked<EmployeeRepository>;
  let employeeDocumentRepo: jest.Mocked<EmployeeDocumentRepository>;
  let employeeStatusHistoryRepo: jest.Mocked<EmployeeStatusHistoryRepository>;
  let userRepo: jest.Mocked<UserRepository>;
  let storageService: jest.Mocked<StorageService>;
  let auditLogsService: jest.Mocked<AuditLogsService>;
  let authorizationService: jest.Mocked<AuthorizationService>;

  const mockEmployeeId = new Types.ObjectId();
  const mockUserId = new Types.ObjectId();
  const mockDepartmentId = new Types.ObjectId();
  const mockDesignationId = new Types.ObjectId();
  const mockBranchId = new Types.ObjectId();
  const mockRoleIds = [new Types.ObjectId()];

  const clientMetadata = {
    ipAddress: '127.0.0.1',
    userAgent: 'test-agent',
  };

  const baseEmployee = {
    _id: mockEmployeeId,
    userId: mockUserId,
    employeeCode: 'EMP-0001',
    firstName: 'John',
    lastName: 'Doe',
    workEmail: 'john.doe@company.com',
    phoneNumber: '+91 9876543210',
    dateOfBirth: new Date('1995-05-15'),
    gender: Gender.MALE,
    address: '123 Main Street',
    dateOfJoining: new Date('2026-01-15'),
    departmentId: mockDepartmentId,
    designationId: mockDesignationId,
    branchId: mockBranchId,
    teamId: null,
    reportingManagerId: null,
    employmentType: EmploymentType.FULL_TIME,
    employmentStatus: EmploymentStatus.PROBATION,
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
    bankDetails: null,
    deletedAt: null,
  };

  let dbSessionMock: {
    startTransaction: jest.Mock;
    commitTransaction: jest.Mock;
    abortTransaction: jest.Mock;
    endSession: jest.Mock;
    inTransaction: jest.Mock;
    withTransaction: jest.Mock;
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const employeeRepoMock = {
      findById: jest.fn(),
      findByUserId: jest.fn(),
      updateById: jest.fn(),
      approveOnboarding: jest.fn(),
      rejectOnboarding: jest.fn(),
    };

    const employeeStatusHistoryRepoMock = {
      create: jest.fn(),
    };

    const userRepoMock = {
      findById: jest.fn(),
    };

    const employeeDocumentRepoMock = {
      findById: jest.fn(),
      create: jest.fn(),
      findActiveByEmployeeId: jest.fn().mockResolvedValue([]),
      findActiveByCategory: jest.fn().mockResolvedValue([]),
      softDeleteByCategory: jest.fn().mockResolvedValue(0),
    };

    const storageServiceMock = {
      uploadFile: jest
        .fn()
        .mockResolvedValue({ key: 'hrms/employees/key.pdf' }),
      deleteFile: jest.fn().mockResolvedValue(undefined),
      getSignedDownloadUrl: jest.fn(),
    };

    const auditLogsServiceMock = {
      createAuditLog: jest.fn().mockResolvedValue({}),
    };

    const authorizationServiceMock = {
      resolveUserModuleAccess: jest.fn().mockResolvedValue({
        hasCrmAccess: true,
        hasHrmsAccess: true,
        defaultRoute: null,
      }),
    };

    dbSessionMock = {
      startTransaction: jest.fn(),
      commitTransaction: jest.fn(),
      abortTransaction: jest.fn(),
      endSession: jest.fn(),
      inTransaction: jest.fn().mockReturnValue(true),
      withTransaction: jest
        .fn()
        .mockImplementation((cb: (s: unknown) => unknown) => cb(dbSessionMock)),
    };

    const connectionMock = {
      startSession: jest.fn().mockResolvedValue(dbSessionMock),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmployeeOnboardingService,
        { provide: EmployeeRepository, useValue: employeeRepoMock },
        {
          provide: EmployeeDocumentRepository,
          useValue: employeeDocumentRepoMock,
        },
        {
          provide: EmployeeStatusHistoryRepository,
          useValue: employeeStatusHistoryRepoMock,
        },
        {
          provide: UserRepository,
          useValue: userRepoMock,
        },
        { provide: StorageService, useValue: storageServiceMock },
        { provide: AuditLogsService, useValue: auditLogsServiceMock },
        { provide: AuthorizationService, useValue: authorizationServiceMock },
        { provide: getConnectionToken(), useValue: connectionMock },
      ],
    }).compile();

    service = module.get<EmployeeOnboardingService>(EmployeeOnboardingService);
    employeeRepo = module.get(EmployeeRepository);
    employeeDocumentRepo = module.get(EmployeeDocumentRepository);
    employeeStatusHistoryRepo = module.get(EmployeeStatusHistoryRepository);
    userRepo = module.get(UserRepository);
    storageService = module.get(StorageService);
    auditLogsService = module.get(AuditLogsService);
    authorizationService = module.get(AuthorizationService);
  });

  describe('Self-Service Access Authorization', () => {
    it('allows an active employee with HRMS access to retrieve onboarding details', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([]);

      const result = await service.getMyOnboardingDetails(
        mockUserId,
        mockRoleIds,
      );

      expect(result.employeeId).toBe(mockEmployeeId.toString());
      expect(result.employeeCode).toBe('EMP-0001');
      expect(result.onboardingStatus).toBe(OnboardingStatus.IN_PROGRESS);
      expect(result.onboardingChecklist.accountActivated).toBe(true);
      expect(result.incompleteSections).toEqual(['profile', 'documents']);
    });

    it('rejects CRM-only users with FORBIDDEN (403)', async () => {
      authorizationService.resolveUserModuleAccess.mockResolvedValueOnce({
        hasCrmAccess: true,
        hasHrmsAccess: false,
        defaultRoute: '/crm',
      });

      await expect(
        service.getMyOnboardingDetails(mockUserId, mockRoleIds),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'HRMS access required for employee onboarding',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('permits linked pending_approval employees to access ESS onboarding even when hasHrmsAccess is false', async () => {
      authorizationService.resolveUserModuleAccess.mockResolvedValueOnce({
        hasCrmAccess: true,
        hasHrmsAccess: false,
        defaultRoute: '/crm',
      });
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
      } as any);
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([]);

      const details = await service.getMyOnboardingDetails(
        mockUserId,
        mockRoleIds,
      );

      expect(details.employeeId).toBe(mockEmployeeId.toString());
      expect(details.onboardingStatus).toBe(OnboardingStatus.IN_PROGRESS);
    });

    it('still rejects linked non-pending employees lacking HRMS access with FORBIDDEN (403)', async () => {
      authorizationService.resolveUserModuleAccess.mockResolvedValueOnce({
        hasCrmAccess: true,
        hasHrmsAccess: false,
        defaultRoute: '/crm',
      });
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      } as any);

      await expect(
        service.getMyOnboardingDetails(mockUserId, mockRoleIds),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'HRMS access required for employee onboarding',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('rejects users without a linked employee record with NOT_FOUND (404)', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(null);

      await expect(
        service.getMyOnboardingDetails(mockUserId, mockRoleIds),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'No linked employee record found for authenticated user',
          HttpStatus.NOT_FOUND,
        ),
      );
    });

    it('rejects soft-deleted employees with NOT_FOUND (404)', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        deletedAt: new Date(),
      } as any);

      await expect(
        service.getMyOnboardingDetails(mockUserId, mockRoleIds),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'No linked employee record found for authenticated user',
          HttpStatus.NOT_FOUND,
        ),
      );
    });

    it('rejects resigned employees with FORBIDDEN (403)', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
      } as any);

      await expect(
        service.getMyOnboardingDetails(mockUserId, mockRoleIds),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Resigned or terminated employees cannot access or update onboarding',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('rejects terminated employees with FORBIDDEN (403)', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
      } as any);

      await expect(
        service.getMyOnboardingDetails(mockUserId, mockRoleIds),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Resigned or terminated employees cannot access or update onboarding',
          HttpStatus.FORBIDDEN,
        ),
      );
    });
  });

  describe('Profile Completion', () => {
    const validProfileDto = {
      dateOfBirth: '1995-05-15',
      gender: Gender.FEMALE,
      phoneNumber: '+91 9876543210',
      address: '456 Elm Avenue, Suite 2B, Mumbai, MH 400001',
    };

    it('successfully updates profile fields and marks profileCompleted as true', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      employeeRepo.updateById.mockResolvedValueOnce({
        ...baseEmployee,
        dateOfBirth: new Date('1995-05-15'),
        gender: Gender.FEMALE,
        phoneNumber: '+91 9876543210',
        address: '456 Elm Avenue, Suite 2B, Mumbai, MH 400001',
        onboardingChecklist: {
          ...baseEmployee.onboardingChecklist,
          profileCompleted: true,
        },
      } as any);
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([]);

      const result = await service.completeProfile(
        mockUserId,
        mockRoleIds,
        validProfileDto,
        clientMetadata,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        mockEmployeeId,
        expect.objectContaining({
          dateOfBirth: new Date('1995-05-15'),
          gender: Gender.FEMALE,
          phoneNumber: '+91 9876543210',
          address: '456 Elm Avenue, Suite 2B, Mumbai, MH 400001',
          'onboardingChecklist.profileCompleted': true,
          updatedBy: mockUserId,
        }),
      );
      expect(result.onboardingChecklist.profileCompleted).toBe(true);
      expect(result.incompleteSections).not.toContain('profile');
    });

    it('successfully updates profile fields with emergencyContact, skills, and certifications', async () => {
      const fullProfileDto = {
        dateOfBirth: '1995-05-15',
        gender: Gender.FEMALE,
        phoneNumber: '+91 9876543210',
        address: '456 Elm Avenue, Suite 2B, Mumbai, MH 400001',
        emergencyContact: {
          name: 'Jane Doe',
          relationship: 'Sister',
          phoneNumber: '+91 9876543211',
        },
        skills: ['TypeScript', 'NestJS'],
        certifications: ['AWS Certified Developer'],
      };

      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      employeeRepo.updateById.mockResolvedValueOnce({
        ...baseEmployee,
        dateOfBirth: new Date('1995-05-15'),
        gender: Gender.FEMALE,
        phoneNumber: '+91 9876543210',
        address: '456 Elm Avenue, Suite 2B, Mumbai, MH 400001',
        emergencyContact: {
          name: 'Jane Doe',
          relationship: 'Sister',
          phoneNumber: '+91 9876543211',
        },
        skills: ['TypeScript', 'NestJS'],
        certifications: ['AWS Certified Developer'],
        onboardingChecklist: {
          ...baseEmployee.onboardingChecklist,
          profileCompleted: true,
        },
      } as any);
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([]);

      const result = await service.completeProfile(
        mockUserId,
        mockRoleIds,
        fullProfileDto,
        clientMetadata,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        mockEmployeeId,
        expect.objectContaining({
          emergencyContact: {
            name: 'Jane Doe',
            relationship: 'Sister',
            phoneNumber: '+91 9876543211',
          },
          skills: ['TypeScript', 'NestJS'],
          certifications: ['AWS Certified Developer'],
        }),
      );
      expect(result.profile.emergencyContact).toEqual({
        name: 'Jane Doe',
        relationship: 'Sister',
        phoneNumber: '+91 9876543211',
      });
      expect(result.profile.skills).toEqual(['TypeScript', 'NestJS']);
      expect(result.profile.certifications).toEqual([
        'AWS Certified Developer',
      ]);
    });

    it('rejects future date of birth with BAD_REQUEST (400)', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);

      await expect(
        service.completeProfile(
          mockUserId,
          mockRoleIds,
          {
            ...validProfileDto,
            dateOfBirth: '2099-01-01',
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Date of birth must be a past date',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('rejects invalid date of birth format with BAD_REQUEST (400)', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);

      await expect(
        service.completeProfile(
          mockUserId,
          mockRoleIds,
          {
            ...validProfileDto,
            dateOfBirth: 'not-a-date',
          },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Invalid date of birth format',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });
  });

  describe('Bank Details Submission', () => {
    const validBankDto = {
      accountHolderName: 'John Doe',
      accountNumber: '123456789012',
      ifscCode: 'HDFC0001234',
      bankName: 'HDFC Bank',
      branchName: 'Koramangala',
    };

    it('successfully submits bank details, masks account number in response, and sets bankDetailsSubmitted', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      employeeRepo.updateById.mockResolvedValueOnce({
        ...baseEmployee,
        bankDetails: {
          accountHolderName: 'John Doe',
          accountNumber: '123456789012',
          ifscCode: 'HDFC0001234',
          bankName: 'HDFC Bank',
          branchName: 'Koramangala',
        },
        onboardingChecklist: {
          ...baseEmployee.onboardingChecklist,
          bankDetailsSubmitted: true,
        },
      } as any);
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([]);

      const result = await service.submitBankDetails(
        mockUserId,
        mockRoleIds,
        validBankDto,
        clientMetadata,
      );

      // Verify persistence had raw values
      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        mockEmployeeId,
        expect.objectContaining({
          bankDetails: expect.objectContaining({
            accountHolderName: 'John Doe',
            accountNumber: '123456789012',
            ifscCode: 'HDFC0001234',
            bankName: 'HDFC Bank',
          }),
          'onboardingChecklist.bankDetailsSubmitted': true,
        }),
      );

      // Verify response masked account number (e.g. ********9012)
      expect(result.bankDetails?.accountNumber).toBe('********9012');
      expect(result.bankDetails?.accountNumber).not.toBe('123456789012');
      expect(result.onboardingChecklist.bankDetailsSubmitted).toBe(true);

      // Verify audit log did NOT record raw account number
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({
            maskedAccountNumber: '********9012',
          }),
        }),
      );
    });
  });

  describe('Mandatory Document Upload', () => {
    const pdfBuffer = Buffer.from('%PDF-1.4 mock pdf content');
    const mockFile = {
      buffer: pdfBuffer,
      originalname: 'id_card.pdf',
      mimetype: 'application/pdf',
      size: pdfBuffer.length,
    } as Express.Multer.File;

    it('rejects disallowed administrative category with BAD_REQUEST (400)', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);

      await expect(
        service.uploadOnboardingDocument(
          mockUserId,
          mockRoleIds,
          mockFile,
          { category: EmployeeDocumentCategory.OFFER_LETTER },
          clientMetadata,
        ),
      ).rejects.toThrow(
        expect.objectContaining({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        }),
      );
      expect(storageService.uploadFile).not.toHaveBeenCalled();
    });

    it('rejects empty or missing file buffer with BAD_REQUEST (400)', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);

      await expect(
        service.uploadOnboardingDocument(
          mockUserId,
          mockRoleIds,
          { ...mockFile, buffer: Buffer.alloc(0) },
          { category: EmployeeDocumentCategory.ID_PROOF },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'File buffer is required and cannot be empty',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('rejects oversized files exceeding 10MB with BAD_REQUEST (400)', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      const oversizedBuffer = Buffer.alloc(11 * 1024 * 1024);

      await expect(
        service.uploadOnboardingDocument(
          mockUserId,
          mockRoleIds,
          { ...mockFile, buffer: oversizedBuffer },
          { category: EmployeeDocumentCategory.ID_PROOF },
          clientMetadata,
        ),
      ).rejects.toThrow(
        expect.objectContaining({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        }),
      );
    });

    it('rejects file when magic bytes verification fails', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      jest.spyOn(fileSigUtil, 'validateFileContent').mockReturnValueOnce({
        isValid: false,
        detectedMime: null,
        error:
          'Spoofed file detected: content signature does not match MIME type',
      });

      await expect(
        service.uploadOnboardingDocument(
          mockUserId,
          mockRoleIds,
          mockFile,
          { category: EmployeeDocumentCategory.ID_PROOF },
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Spoofed file detected: content signature does not match MIME type',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('replaces an existing document of the same category safely, deleting old S3 object post-commit', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      jest.spyOn(fileSigUtil, 'validateFileContent').mockReturnValueOnce({
        isValid: true,
        detectedMime: 'application/pdf',
      });
      jest.spyOn(fileSigUtil, 'getTrustedExtension').mockReturnValueOnce('pdf');

      const oldDoc = {
        _id: new Types.ObjectId(),
        category: EmployeeDocumentCategory.ID_PROOF,
        originalFileName: 'old_id.pdf',
        storageKey: 'hrms/employees/old_id.pdf',
        mimeType: 'application/pdf',
        fileSize: 900,
        createdAt: new Date(),
      };
      employeeDocumentRepo.findActiveByCategory.mockResolvedValueOnce([
        oldDoc as any,
      ]);

      const newIdProofDoc = {
        _id: new Types.ObjectId(),
        category: EmployeeDocumentCategory.ID_PROOF,
        originalFileName: 'new_id.pdf',
        storageKey: 'hrms/employees/new_id.pdf',
        mimeType: 'application/pdf',
        fileSize: 1000,
        createdAt: new Date(),
      };
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([
        newIdProofDoc as any,
      ]);
      employeeRepo.updateById.mockResolvedValueOnce(baseEmployee as any);

      await service.uploadOnboardingDocument(
        mockUserId,
        mockRoleIds,
        mockFile,
        { category: EmployeeDocumentCategory.ID_PROOF },
        clientMetadata,
      );

      // Verify softDeleteByCategory called before creation
      expect(employeeDocumentRepo.softDeleteByCategory).toHaveBeenCalledWith(
        mockEmployeeId,
        EmployeeDocumentCategory.ID_PROOF,
        mockUserId,
        dbSessionMock,
      );
      expect(employeeDocumentRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          category: EmployeeDocumentCategory.ID_PROOF,
        }),
        dbSessionMock,
      );
      expect(storageService.uploadFile).toHaveBeenCalled();
      // Verify post-commit cleanup of old storage object
      expect(storageService.deleteFile).toHaveBeenCalledWith(
        'hrms/employees/old_id.pdf',
      );
    });

    it('logs safe warning and succeeds if old S3 object cleanup fails after commit', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      jest.spyOn(fileSigUtil, 'validateFileContent').mockReturnValueOnce({
        isValid: true,
        detectedMime: 'application/pdf',
      });
      jest.spyOn(fileSigUtil, 'getTrustedExtension').mockReturnValueOnce('pdf');

      const oldDoc = {
        _id: new Types.ObjectId(),
        category: EmployeeDocumentCategory.ID_PROOF,
        originalFileName: 'old_id.pdf',
        storageKey: 'hrms/employees/old_id.pdf',
        mimeType: 'application/pdf',
        fileSize: 900,
        createdAt: new Date(),
      };
      employeeDocumentRepo.findActiveByCategory.mockResolvedValueOnce([
        oldDoc as any,
      ]);

      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([
        {
          _id: new Types.ObjectId(),
          category: EmployeeDocumentCategory.ID_PROOF,
          originalFileName: 'new_id.pdf',
          storageKey: 'hrms/employees/new_id.pdf',
          mimeType: 'application/pdf',
          fileSize: 1000,
          createdAt: new Date(),
        } as any,
      ]);
      employeeRepo.updateById.mockResolvedValueOnce(baseEmployee as any);

      // Storage delete fails for old key
      storageService.deleteFile.mockRejectedValueOnce(
        new Error('S3 Access Denied'),
      );

      const result = await service.uploadOnboardingDocument(
        mockUserId,
        mockRoleIds,
        mockFile,
        { category: EmployeeDocumentCategory.ID_PROOF },
        clientMetadata,
      );

      expect(result).toBeDefined();
      expect(storageService.deleteFile).toHaveBeenCalledWith(
        'hrms/employees/old_id.pdf',
      );
    });

    it('does not delete previous S3 object if transaction aborts, and cleans up new S3 object', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      jest.spyOn(fileSigUtil, 'validateFileContent').mockReturnValueOnce({
        isValid: true,
        detectedMime: 'application/pdf',
      });
      jest.spyOn(fileSigUtil, 'getTrustedExtension').mockReturnValueOnce('pdf');

      const oldDoc = {
        _id: new Types.ObjectId(),
        category: EmployeeDocumentCategory.ID_PROOF,
        originalFileName: 'old_id.pdf',
        storageKey: 'hrms/employees/old_id.pdf',
        mimeType: 'application/pdf',
        fileSize: 900,
        createdAt: new Date(),
      };
      employeeDocumentRepo.findActiveByCategory.mockResolvedValueOnce([
        oldDoc as any,
      ]);

      // Transaction fails
      dbSessionMock.withTransaction.mockRejectedValueOnce(
        new Error('DB connection drop'),
      );

      await expect(
        service.uploadOnboardingDocument(
          mockUserId,
          mockRoleIds,
          mockFile,
          { category: EmployeeDocumentCategory.ID_PROOF },
          clientMetadata,
        ),
      ).rejects.toThrow(AppError);

      // New key cleaned up
      expect(storageService.deleteFile).toHaveBeenCalledWith(
        'hrms/employees/key.pdf',
      );
      // Old key NOT deleted
      expect(storageService.deleteFile).not.toHaveBeenCalledWith(
        'hrms/employees/old_id.pdf',
      );
    });

    it('marks documentsSubmitted as true when mandatory ID_PROOF is uploaded alone', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      jest.spyOn(fileSigUtil, 'validateFileContent').mockReturnValueOnce({
        isValid: true,
        detectedMime: 'application/pdf',
      });
      jest.spyOn(fileSigUtil, 'getTrustedExtension').mockReturnValueOnce('pdf');

      const onlyIdDoc = {
        _id: new Types.ObjectId(),
        category: EmployeeDocumentCategory.ID_PROOF,
        originalFileName: 'id.pdf',
        mimeType: 'application/pdf',
        fileSize: 1000,
        createdAt: new Date(),
      };
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([
        onlyIdDoc as any,
      ]);
      employeeRepo.updateById.mockResolvedValueOnce({
        ...baseEmployee,
        onboardingChecklist: {
          ...baseEmployee.onboardingChecklist,
          documentsSubmitted: true,
        },
      } as any);

      const result = await service.uploadOnboardingDocument(
        mockUserId,
        mockRoleIds,
        mockFile,
        { category: EmployeeDocumentCategory.ID_PROOF },
        clientMetadata,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        mockEmployeeId,
        expect.objectContaining({
          'onboardingChecklist.documentsSubmitted': true,
        }),
        dbSessionMock,
      );
      expect(result.onboardingChecklist.documentsSubmitted).toBe(true);
      expect(result.incompleteSections).not.toContain('documents');
      expect(result.onboardingChecklist.verifiedAt).toBeNull();
      expect(result.onboardingChecklist.verifiedBy).toBeNull();
    });

    it('leaves documentsSubmitted as false when optional RESUME is uploaded without ID_PROOF', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      jest.spyOn(fileSigUtil, 'validateFileContent').mockReturnValueOnce({
        isValid: true,
        detectedMime: 'application/pdf',
      });
      jest.spyOn(fileSigUtil, 'getTrustedExtension').mockReturnValueOnce('pdf');

      const onlyResumeDoc = {
        _id: new Types.ObjectId(),
        category: EmployeeDocumentCategory.RESUME,
        originalFileName: 'resume.pdf',
        mimeType: 'application/pdf',
        fileSize: 2000,
        createdAt: new Date(),
      };
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([
        onlyResumeDoc as any,
      ]);
      employeeRepo.updateById.mockResolvedValueOnce(baseEmployee as any);

      const result = await service.uploadOnboardingDocument(
        mockUserId,
        mockRoleIds,
        mockFile,
        { category: EmployeeDocumentCategory.RESUME },
        clientMetadata,
      );

      expect(result.onboardingChecklist.documentsSubmitted).toBe(false);
      expect(result.incompleteSections).toContain('documents');
    });

    it('leaves documentsSubmitted as false when optional document is uploaded without ID_PROOF', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      jest.spyOn(fileSigUtil, 'validateFileContent').mockReturnValueOnce({
        isValid: true,
        detectedMime: 'application/pdf',
      });
      jest.spyOn(fileSigUtil, 'getTrustedExtension').mockReturnValueOnce('pdf');

      const onlyAddressDoc = {
        _id: new Types.ObjectId(),
        category: EmployeeDocumentCategory.ADDRESS_PROOF,
        originalFileName: 'address.pdf',
        mimeType: 'application/pdf',
        fileSize: 1500,
        createdAt: new Date(),
      };
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([
        onlyAddressDoc as any,
      ]);
      employeeRepo.updateById.mockResolvedValueOnce(baseEmployee as any);

      const result = await service.uploadOnboardingDocument(
        mockUserId,
        mockRoleIds,
        mockFile,
        { category: EmployeeDocumentCategory.ADDRESS_PROOF },
        clientMetadata,
      );

      expect(result.onboardingChecklist.documentsSubmitted).toBe(false);
      expect(result.incompleteSections).toContain('documents');
    });

    it('marks documentsSubmitted as true when both ID_PROOF and RESUME have been uploaded', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      jest.spyOn(fileSigUtil, 'validateFileContent').mockReturnValueOnce({
        isValid: true,
        detectedMime: 'application/pdf',
      });
      jest.spyOn(fileSigUtil, 'getTrustedExtension').mockReturnValueOnce('pdf');

      const bothDocs = [
        {
          _id: new Types.ObjectId(),
          category: EmployeeDocumentCategory.ID_PROOF,
          originalFileName: 'id.pdf',
          mimeType: 'application/pdf',
          fileSize: 1000,
          createdAt: new Date(),
        },
        {
          _id: new Types.ObjectId(),
          category: EmployeeDocumentCategory.RESUME,
          originalFileName: 'resume.pdf',
          mimeType: 'application/pdf',
          fileSize: 2000,
          createdAt: new Date(),
        },
      ];
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce(
        bothDocs as any,
      );

      employeeRepo.updateById.mockResolvedValueOnce({
        ...baseEmployee,
        onboardingChecklist: {
          ...baseEmployee.onboardingChecklist,
          documentsSubmitted: true,
        },
      } as any);

      const result = await service.uploadOnboardingDocument(
        mockUserId,
        mockRoleIds,
        mockFile,
        { category: EmployeeDocumentCategory.RESUME },
        clientMetadata,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        mockEmployeeId,
        expect.objectContaining({
          'onboardingChecklist.documentsSubmitted': true,
        }),
        dbSessionMock,
      );
      expect(result.onboardingChecklist.documentsSubmitted).toBe(true);
      expect(result.onboardingChecklist.verifiedAt).toBeNull();
      expect(result.onboardingChecklist.verifiedBy).toBeNull();
    });

    it('re-uploading ID_PROOF soft-deletes previous document and maintains documentsSubmitted = true', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        onboardingChecklist: {
          ...baseEmployee.onboardingChecklist,
          documentsSubmitted: true,
        },
      } as any);
      jest.spyOn(fileSigUtil, 'validateFileContent').mockReturnValueOnce({
        isValid: true,
        detectedMime: 'application/pdf',
      });
      jest.spyOn(fileSigUtil, 'getTrustedExtension').mockReturnValueOnce('pdf');

      const newIdDoc = {
        _id: new Types.ObjectId(),
        category: EmployeeDocumentCategory.ID_PROOF,
        originalFileName: 'new_id.pdf',
        mimeType: 'application/pdf',
        fileSize: 1200,
        createdAt: new Date(),
      };
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([
        newIdDoc as any,
      ]);
      employeeRepo.updateById.mockResolvedValueOnce({
        ...baseEmployee,
        onboardingChecklist: {
          ...baseEmployee.onboardingChecklist,
          documentsSubmitted: true,
        },
      } as any);

      const result = await service.uploadOnboardingDocument(
        mockUserId,
        mockRoleIds,
        mockFile,
        { category: EmployeeDocumentCategory.ID_PROOF },
        clientMetadata,
      );

      expect(employeeDocumentRepo.softDeleteByCategory).toHaveBeenCalledWith(
        mockEmployeeId,
        EmployeeDocumentCategory.ID_PROOF,
        mockUserId,
        dbSessionMock,
      );
      expect(result.onboardingChecklist.documentsSubmitted).toBe(true);
    });
  });

  describe('Automatic Onboarding Completion', () => {
    it('sets onboardingStatus = COMPLETED when mandatory conditions (accountActivated, profileCompleted, documentsSubmitted) are met without bank details', async () => {
      // Employee already completed profile, bank details NOT submitted yet
      const almostCompleteEmployee = {
        ...baseEmployee,
        onboardingChecklist: {
          accountActivated: true,
          profileCompleted: true,
          bankDetailsSubmitted: false,
          documentsSubmitted: false,
          verifiedAt: null,
          verifiedBy: null,
          remarks: null,
        },
      };

      employeeRepo.findByUserId.mockResolvedValueOnce(
        almostCompleteEmployee as any,
      );
      jest.spyOn(fileSigUtil, 'validateFileContent').mockReturnValueOnce({
        isValid: true,
        detectedMime: 'application/pdf',
      });
      jest.spyOn(fileSigUtil, 'getTrustedExtension').mockReturnValueOnce('pdf');

      const activeIdDoc = {
        _id: new Types.ObjectId(),
        category: EmployeeDocumentCategory.ID_PROOF,
        originalFileName: 'id.pdf',
        mimeType: 'application/pdf',
        fileSize: 1000,
        createdAt: new Date(),
      };
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([
        activeIdDoc as any,
      ]);

      employeeRepo.updateById.mockResolvedValueOnce({
        ...almostCompleteEmployee,
        onboardingStatus: OnboardingStatus.COMPLETED,
        onboardingChecklist: {
          ...almostCompleteEmployee.onboardingChecklist,
          documentsSubmitted: true,
        },
      } as any);

      const mockPdf = {
        buffer: Buffer.from('%PDF-1.4 mock content'),
        originalname: 'id_proof.pdf',
        mimetype: 'application/pdf',
        size: 500,
      } as Express.Multer.File;

      const result = await service.uploadOnboardingDocument(
        mockUserId,
        mockRoleIds,
        mockPdf,
        { category: EmployeeDocumentCategory.ID_PROOF },
        clientMetadata,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        mockEmployeeId,
        expect.objectContaining({
          onboardingStatus: OnboardingStatus.COMPLETED,
        }),
        dbSessionMock,
      );
      expect(result.onboardingStatus).toBe(OnboardingStatus.COMPLETED);
      expect(result.incompleteSections).toEqual([]);
      // Verified fields must NOT be set automatically
      expect(result.onboardingChecklist.verifiedAt).toBeNull();
      expect(result.onboardingChecklist.verifiedBy).toBeNull();
    });

    it('retains COMPLETED status safely on repeated requests', async () => {
      const completedEmployee = {
        ...baseEmployee,
        onboardingStatus: OnboardingStatus.COMPLETED,
        onboardingChecklist: {
          accountActivated: true,
          profileCompleted: true,
          bankDetailsSubmitted: true,
          documentsSubmitted: true,
          verifiedAt: null,
          verifiedBy: null,
          remarks: null,
        },
      };

      employeeRepo.findByUserId.mockResolvedValueOnce(completedEmployee as any);
      employeeRepo.updateById.mockResolvedValueOnce(completedEmployee as any);
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([]);

      const result = await service.completeProfile(
        mockUserId,
        mockRoleIds,
        {
          dateOfBirth: '1995-05-15',
          gender: Gender.OTHER,
          phoneNumber: '+91 9876543210',
          address: 'Updated Address',
        },
        clientMetadata,
      );

      expect(result.onboardingStatus).toBe(OnboardingStatus.COMPLETED);
    });
  });

  describe('syncDocumentSubmissionStatus: Document Deletion & Recalculation', () => {
    it('sets documentsSubmitted to false and reverts status from COMPLETED to IN_PROGRESS when the only active ID_PROOF is deleted', async () => {
      const completedEmployee = {
        ...baseEmployee,
        onboardingStatus: OnboardingStatus.COMPLETED,
        onboardingChecklist: {
          accountActivated: true,
          profileCompleted: true,
          bankDetailsSubmitted: true,
          documentsSubmitted: true,
        },
      };

      employeeRepo.findById.mockResolvedValueOnce(completedEmployee as any);
      // No active documents left after deletion
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([]);
      employeeRepo.updateById.mockResolvedValueOnce({
        ...completedEmployee,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
        onboardingChecklist: {
          ...completedEmployee.onboardingChecklist,
          documentsSubmitted: false,
        },
      } as any);

      await service.syncDocumentSubmissionStatus(
        mockEmployeeId,
        dbSessionMock as unknown as ClientSession,
        mockUserId,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        mockEmployeeId,
        {
          'onboardingChecklist.documentsSubmitted': false,
          onboardingStatus: OnboardingStatus.IN_PROGRESS,
          updatedBy: mockUserId,
        },
        dbSessionMock,
      );
    });

    it('keeps documentsSubmitted as true when another active ID_PROOF exists after deletion', async () => {
      const completedEmployee = {
        ...baseEmployee,
        onboardingStatus: OnboardingStatus.COMPLETED,
        onboardingChecklist: {
          accountActivated: true,
          profileCompleted: true,
          bankDetailsSubmitted: true,
          documentsSubmitted: true,
        },
      };

      employeeRepo.findById.mockResolvedValueOnce(completedEmployee as any);
      // Another active ID_PROOF still exists
      const remainingIdDoc = {
        _id: new Types.ObjectId(),
        category: EmployeeDocumentCategory.ID_PROOF,
        originalFileName: 'secondary_id.pdf',
        deletedAt: null,
      };
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([
        remainingIdDoc as any,
      ]);

      await service.syncDocumentSubmissionStatus(
        mockEmployeeId,
        dbSessionMock as unknown as ClientSession,
        mockUserId,
      );

      // No update needed because checklist and status are already true & COMPLETED
      expect(employeeRepo.updateById).not.toHaveBeenCalled();
    });

    it('has no impact on documentsSubmitted when an optional document (RESUME) is deleted while ID_PROOF is active', async () => {
      const activeEmployee = {
        ...baseEmployee,
        onboardingStatus: OnboardingStatus.COMPLETED,
        onboardingChecklist: {
          accountActivated: true,
          profileCompleted: true,
          bankDetailsSubmitted: true,
          documentsSubmitted: true,
        },
      };

      employeeRepo.findById.mockResolvedValueOnce(activeEmployee as any);
      const activeIdDoc = {
        _id: new Types.ObjectId(),
        category: EmployeeDocumentCategory.ID_PROOF,
        originalFileName: 'id.pdf',
        deletedAt: null,
      };
      // ID_PROOF is still active even though RESUME was deleted
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([
        activeIdDoc as any,
      ]);

      await service.syncDocumentSubmissionStatus(
        mockEmployeeId,
        dbSessionMock as unknown as ClientSession,
        mockUserId,
      );

      expect(employeeRepo.updateById).not.toHaveBeenCalled();
    });

    it('has no impact on onboarding completion when an optional document (ADDRESS_PROOF) is deleted', async () => {
      const activeEmployee = {
        ...baseEmployee,
        onboardingStatus: OnboardingStatus.COMPLETED,
        onboardingChecklist: {
          accountActivated: true,
          profileCompleted: true,
          bankDetailsSubmitted: true,
          documentsSubmitted: true,
        },
      };

      employeeRepo.findById.mockResolvedValueOnce(activeEmployee as any);
      const activeIdDoc = {
        _id: new Types.ObjectId(),
        category: EmployeeDocumentCategory.ID_PROOF,
        originalFileName: 'passport.pdf',
        deletedAt: null,
      };
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([
        activeIdDoc as any,
      ]);

      await service.syncDocumentSubmissionStatus(
        mockEmployeeId,
        dbSessionMock as unknown as ClientSession,
        mockUserId,
      );

      expect(employeeRepo.updateById).not.toHaveBeenCalled();
    });

    it('does not modify unrelated employee profile or bank details during recalculation', async () => {
      const employeeWithDetails = {
        ...baseEmployee,
        firstName: 'Alice',
        lastName: 'Wonderland',
        bankDetails: {
          accountNumber: '1234567890',
          bankName: 'National Bank',
        },
        onboardingStatus: OnboardingStatus.COMPLETED,
        onboardingChecklist: {
          accountActivated: true,
          profileCompleted: true,
          bankDetailsSubmitted: true,
          documentsSubmitted: true,
        },
      };

      employeeRepo.findById.mockResolvedValueOnce(employeeWithDetails as any);
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([]);
      employeeRepo.updateById.mockResolvedValueOnce({} as any);

      await service.syncDocumentSubmissionStatus(
        mockEmployeeId,
        dbSessionMock as unknown as ClientSession,
        mockUserId,
      );

      // Verify that updateById only passes checklist and status fields, never touching profile/bank details
      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        mockEmployeeId,
        {
          'onboardingChecklist.documentsSubmitted': false,
          onboardingStatus: OnboardingStatus.IN_PROGRESS,
          updatedBy: mockUserId,
        },
        dbSessionMock,
      );
    });
  });

  describe('Admin Visibility', () => {
    it('returns employee onboarding details with masked bank details and document metadata for authorized admin', async () => {
      const adminEmployee = {
        ...baseEmployee,
        bankDetails: {
          accountHolderName: 'John Doe',
          accountNumber: '987654321098',
          ifscCode: 'ICIC0001234',
          bankName: 'ICICI Bank',
          branchName: 'Main',
        },
      };

      employeeRepo.findById.mockResolvedValueOnce(adminEmployee as any);
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([
        {
          _id: new Types.ObjectId(),
          category: EmployeeDocumentCategory.ID_PROOF,
          originalFileName: 'national_id.pdf',
          mimeType: 'application/pdf',
          fileSize: 5000,
          createdAt: new Date(),
        } as any,
      ]);

      const result = await service.getAdminEmployeeOnboarding(mockEmployeeId);

      expect(result.employeeId).toBe(mockEmployeeId.toString());
      expect(result.bankDetails?.accountNumber).toBe('********1098');
      expect(result.bankDetails?.accountNumber).not.toBe('987654321098');
      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].originalFileName).toBe('national_id.pdf');
    });

    it('returns NOT_FOUND (404) if employee does not exist or is soft-deleted', async () => {
      employeeRepo.findById.mockResolvedValueOnce(null);

      await expect(
        service.getAdminEmployeeOnboarding(new Types.ObjectId()),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Employee not found',
          HttpStatus.NOT_FOUND,
        ),
      );
    });
  });

  describe('Resubmission & Rejection Reset', () => {
    it('resets rejection metadata when employee resubmits profile', async () => {
      const rejectedEmployee = {
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingChecklist: {
          ...baseEmployee.onboardingChecklist,
          rejectedAt: new Date(),
          rejectedBy: new Types.ObjectId(),
          rejectionReason: 'Address details incorrect',
        },
      };

      employeeRepo.findByUserId.mockResolvedValueOnce(rejectedEmployee as any);
      employeeRepo.updateById.mockResolvedValueOnce({
        ...rejectedEmployee,
        onboardingChecklist: {
          ...rejectedEmployee.onboardingChecklist,
          profileCompleted: true,
          rejectedAt: null,
          rejectedBy: null,
          rejectionReason: null,
        },
      } as any);
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([]);

      await service.completeProfile(
        mockUserId,
        mockRoleIds,
        {
          phoneNumber: '+91 9123456780',
          gender: Gender.MALE,
          address: '456 Corrected Street',
          dateOfBirth: '1995-05-15',
        },
        clientMetadata,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        mockEmployeeId,
        expect.objectContaining({
          'onboardingChecklist.resubmittedAt': expect.any(Date),
        }),
      );
    });

    it('sets resubmittedAt when employee resubmits bank details after rejection', async () => {
      const rejectedEmployee = {
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingChecklist: {
          ...baseEmployee.onboardingChecklist,
          rejectedAt: new Date(),
          rejectedBy: new Types.ObjectId(),
          rejectionReason: 'Invalid IFSC code',
        },
      };

      employeeRepo.findByUserId.mockResolvedValueOnce(rejectedEmployee as any);
      employeeRepo.updateById.mockResolvedValueOnce({
        ...rejectedEmployee,
        onboardingChecklist: {
          ...rejectedEmployee.onboardingChecklist,
          bankDetailsSubmitted: true,
          resubmittedAt: new Date(),
        },
      } as any);
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValueOnce([]);

      await service.submitBankDetails(
        mockUserId,
        mockRoleIds,
        {
          accountHolderName: 'John Doe',
          accountNumber: '123456789012',
          ifscCode: 'HDFC0001234',
          bankName: 'HDFC Bank',
          branchName: 'Main Branch',
        },
        clientMetadata,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        mockEmployeeId,
        expect.objectContaining({
          'onboardingChecklist.resubmittedAt': expect.any(Date),
        }),
      );
    });

    it('sets resubmittedAt when employee resubmits onboarding document after rejection', async () => {
      const rejectedEmployee = {
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingChecklist: {
          ...baseEmployee.onboardingChecklist,
          rejectedAt: new Date(),
          rejectedBy: new Types.ObjectId(),
          rejectionReason: 'ID proof scan unclear',
        },
      };

      employeeRepo.findByUserId.mockResolvedValueOnce(rejectedEmployee as any);
      employeeDocumentRepo.findActiveByCategory.mockResolvedValueOnce([]);
      employeeDocumentRepo.softDeleteByCategory.mockResolvedValueOnce(0);
      employeeDocumentRepo.create.mockResolvedValueOnce({} as any);
      employeeDocumentRepo.findActiveByEmployeeId.mockResolvedValue([
        {
          _id: new Types.ObjectId(),
          category: EmployeeDocumentCategory.ID_PROOF,
        } as any,
        {
          _id: new Types.ObjectId(),
          category: EmployeeDocumentCategory.RESUME,
        } as any,
      ]);
      employeeRepo.updateById.mockResolvedValueOnce({
        ...rejectedEmployee,
        onboardingChecklist: {
          ...rejectedEmployee.onboardingChecklist,
          documentsSubmitted: true,
          resubmittedAt: new Date(),
        },
      } as any);

      jest.spyOn(fileSigUtil, 'validateFileContent').mockReturnValueOnce({
        isValid: true,
        detectedMime: 'application/pdf',
      });

      const mockFile = {
        buffer: Buffer.from('%PDF-1.4 test file content'),
        mimetype: 'application/pdf',
        originalname: 'id_proof.pdf',
        size: 26,
      } as Express.Multer.File;

      await service.uploadOnboardingDocument(
        mockUserId,
        mockRoleIds,
        mockFile,
        { category: EmployeeDocumentCategory.ID_PROOF },
        clientMetadata,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        mockEmployeeId,
        expect.objectContaining({
          'onboardingChecklist.resubmittedAt': expect.any(Date),
        }),
        expect.anything(),
      );
    });
  });

  describe('HR Review & Approval: approveOnboarding', () => {
    const actorId = new Types.ObjectId();
    const readyEmployee = {
      ...baseEmployee,
      employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      onboardingStatus: OnboardingStatus.COMPLETED,
      onboardingChecklist: {
        accountActivated: true,
        profileCompleted: true,
        bankDetailsSubmitted: true,
        documentsSubmitted: true,
        verifiedAt: null,
        verifiedBy: null,
        remarks: null,
        rejectedAt: null,
        rejectedBy: null,
        rejectionReason: null,
      },
    };

    const mockActiveUser = {
      _id: mockUserId,
      email: 'john.doe@company.com',
      status: UserStatus.ACTIVE,
      deletedAt: null,
    };

    it('approves completed onboarding to ACTIVE status inside transaction', async () => {
      employeeRepo.findById.mockResolvedValueOnce(readyEmployee as any);
      userRepo.findById.mockResolvedValueOnce(mockActiveUser as any);

      const verifiedAtDate = new Date();
      const updatedApprovedEmployee = {
        ...readyEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
        onboardingChecklist: {
          ...readyEmployee.onboardingChecklist,
          verifiedAt: verifiedAtDate,
          verifiedBy: actorId,
          remarks: 'Approved by HR',
        },
      };

      employeeRepo.approveOnboarding.mockResolvedValueOnce(
        updatedApprovedEmployee as any,
      );
      employeeStatusHistoryRepo.create.mockResolvedValueOnce({} as any);

      const result = await service.approveOnboarding(
        mockEmployeeId,
        {
          employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE,
          remarks: 'Approved by HR',
        },
        actorId,
        clientMetadata,
      );

      expect(employeeRepo.findById).toHaveBeenCalledWith(mockEmployeeId);
      expect(userRepo.findById).toHaveBeenCalledWith(mockUserId);
      expect(employeeRepo.approveOnboarding).toHaveBeenCalledWith(
        mockEmployeeId,
        EmploymentStatus.ACTIVE,
        actorId,
        'Approved by HR',
        dbSessionMock,
      );
      expect(employeeStatusHistoryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: mockEmployeeId,
          previousStatus: EmploymentStatus.PENDING_APPROVAL,
          newStatus: EmploymentStatus.ACTIVE,
          reason: 'Approved by HR',
          changedBy: actorId,
        }),
        dbSessionMock,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.EMPLOYEE_STATUS_CHANGED,
          targetId: mockEmployeeId,
          actorId,
          details: expect.objectContaining({
            from: EmploymentStatus.PENDING_APPROVAL,
            to: EmploymentStatus.ACTIVE,
            remarks: 'Approved by HR',
          }),
        }),
        dbSessionMock,
      );
      expect(result.employmentStatus).toBe(EmploymentStatus.ACTIVE);
      expect(result.onboardingChecklist?.verifiedBy).toBe(actorId.toString());
    });

    it('approves completed onboarding to PROBATION status', async () => {
      employeeRepo.findById.mockResolvedValueOnce(readyEmployee as any);
      userRepo.findById.mockResolvedValueOnce(mockActiveUser as any);

      const updatedApprovedEmployee = {
        ...readyEmployee,
        employmentStatus: EmploymentStatus.PROBATION,
        onboardingChecklist: {
          ...readyEmployee.onboardingChecklist,
          verifiedAt: new Date(),
          verifiedBy: actorId,
          remarks: 'Probation 3 months',
        },
      };

      employeeRepo.approveOnboarding.mockResolvedValueOnce(
        updatedApprovedEmployee as any,
      );
      employeeStatusHistoryRepo.create.mockResolvedValueOnce({} as any);

      const result = await service.approveOnboarding(
        mockEmployeeId,
        {
          employmentStatus: AllowedOnboardingApprovalStatus.PROBATION,
          remarks: 'Probation 3 months',
        },
        actorId,
        clientMetadata,
      );

      expect(employeeRepo.approveOnboarding).toHaveBeenCalledWith(
        mockEmployeeId,
        EmploymentStatus.PROBATION,
        actorId,
        'Probation 3 months',
        dbSessionMock,
      );
      expect(result.employmentStatus).toBe(EmploymentStatus.PROBATION);
    });

    it('rejects approval if employee was rejected and has not resubmitted', async () => {
      employeeRepo.findById.mockResolvedValueOnce({
        ...readyEmployee,
        onboardingChecklist: {
          ...readyEmployee.onboardingChecklist,
          rejectedAt: new Date('2026-11-29T10:00:00.000Z'),
          rejectedBy: actorId,
          rejectionReason: 'ID scan unclear',
          resubmittedAt: null,
        },
      } as any);

      await expect(
        service.approveOnboarding(
          mockEmployeeId,
          { employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot approve onboarding: submission was rejected and employee has not yet resubmitted corrected information.',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('rejects approval if resubmittedAt is not later than rejectedAt', async () => {
      employeeRepo.findById.mockResolvedValueOnce({
        ...readyEmployee,
        onboardingChecklist: {
          ...readyEmployee.onboardingChecklist,
          rejectedAt: new Date('2026-11-29T12:00:00.000Z'),
          rejectedBy: actorId,
          rejectionReason: 'ID scan unclear',
          resubmittedAt: new Date('2026-11-29T10:00:00.000Z'),
        },
      } as any);

      await expect(
        service.approveOnboarding(
          mockEmployeeId,
          { employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot approve onboarding: submission was rejected and employee has not yet resubmitted corrected information.',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('allows approval after employee has resubmitted corrected information', async () => {
      const resubmittedEmployee = {
        ...readyEmployee,
        onboardingChecklist: {
          ...readyEmployee.onboardingChecklist,
          rejectedAt: new Date('2026-11-29T10:00:00.000Z'),
          rejectedBy: actorId,
          rejectionReason: 'ID scan unclear',
          resubmittedAt: new Date('2026-11-29T14:00:00.000Z'),
        },
      };

      employeeRepo.findById.mockResolvedValueOnce(resubmittedEmployee as any);
      userRepo.findById.mockResolvedValueOnce(mockActiveUser as any);

      const approvedEmployee = {
        ...resubmittedEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
        onboardingChecklist: {
          ...resubmittedEmployee.onboardingChecklist,
          verifiedAt: new Date(),
          verifiedBy: actorId,
          remarks: 'Corrections verified and accepted',
        },
      };

      employeeRepo.approveOnboarding.mockResolvedValueOnce(
        approvedEmployee as any,
      );
      employeeStatusHistoryRepo.create.mockResolvedValueOnce({} as any);

      const result = await service.approveOnboarding(
        mockEmployeeId,
        {
          employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE,
          remarks: 'Corrections verified and accepted',
        },
        actorId,
        clientMetadata,
      );

      expect(result.employmentStatus).toBe(EmploymentStatus.ACTIVE);
      expect(result.onboardingChecklist?.rejectedAt).toBeDefined();
      expect(result.onboardingChecklist?.rejectionReason).toBe(
        'ID scan unclear',
      );
    });

    it('rejects if employee does not exist', async () => {
      employeeRepo.findById.mockResolvedValueOnce(null);

      await expect(
        service.approveOnboarding(
          mockEmployeeId,
          { employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Employee not found',
          HttpStatus.NOT_FOUND,
        ),
      );
    });

    it('rejects if employee is soft deleted', async () => {
      employeeRepo.findById.mockResolvedValueOnce({
        ...readyEmployee,
        deletedAt: new Date(),
      } as any);

      await expect(
        service.approveOnboarding(
          mockEmployeeId,
          { employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Employee not found',
          HttpStatus.NOT_FOUND,
        ),
      );
    });

    it('rejects if employee has already been verified', async () => {
      employeeRepo.findById.mockResolvedValueOnce({
        ...readyEmployee,
        onboardingChecklist: {
          ...readyEmployee.onboardingChecklist,
          verifiedAt: new Date(),
          verifiedBy: new Types.ObjectId(),
        },
      } as any);

      await expect(
        service.approveOnboarding(
          mockEmployeeId,
          { employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Employee onboarding has already been approved and verified',
          HttpStatus.CONFLICT,
        ),
      );
    });

    it('rejects if employee status is not PENDING_APPROVAL', async () => {
      employeeRepo.findById.mockResolvedValueOnce({
        ...readyEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      } as any);

      await expect(
        service.approveOnboarding(
          mockEmployeeId,
          { employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Cannot approve onboarding: employee is currently in '${EmploymentStatus.ACTIVE}' status. Expected '${EmploymentStatus.PENDING_APPROVAL}'.`,
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('rejects if onboardingStatus is not COMPLETED', async () => {
      employeeRepo.findById.mockResolvedValueOnce({
        ...readyEmployee,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
      } as any);

      await expect(
        service.approveOnboarding(
          mockEmployeeId,
          { employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Cannot approve onboarding: onboardingStatus is '${OnboardingStatus.IN_PROGRESS}'. Expected '${OnboardingStatus.COMPLETED}'.`,
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('approves onboarding cleanly even when optional bankDetailsSubmitted is false', async () => {
      const readyWithoutBank = {
        ...readyEmployee,
        bankDetails: null,
        onboardingChecklist: {
          ...readyEmployee.onboardingChecklist,
          bankDetailsSubmitted: false,
        },
      };
      employeeRepo.findById.mockResolvedValueOnce(readyWithoutBank as any);
      userRepo.findById.mockResolvedValueOnce({
        _id: mockUserId,
        status: UserStatus.ACTIVE,
        deletedAt: null,
      } as any);
      employeeRepo.approveOnboarding.mockResolvedValueOnce({
        ...readyWithoutBank,
        employmentStatus: EmploymentStatus.ACTIVE,
        onboardingChecklist: {
          ...readyWithoutBank.onboardingChecklist,
          verifiedAt: new Date(),
          verifiedBy: actorId,
        },
      } as any);

      const result = await service.approveOnboarding(
        mockEmployeeId,
        { employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE },
        actorId,
        clientMetadata,
      );

      expect(result.employmentStatus).toBe(EmploymentStatus.ACTIVE);
      expect(employeeRepo.approveOnboarding).toHaveBeenCalled();
    });

    it('rejects if any mandatory checklist milestone is incomplete', async () => {
      const incompleteChecklist = {
        ...readyEmployee,
        onboardingChecklist: {
          ...readyEmployee.onboardingChecklist,
          documentsSubmitted: false,
        },
      };
      employeeRepo.findById.mockResolvedValueOnce(incompleteChecklist as any);

      await expect(
        service.approveOnboarding(
          mockEmployeeId,
          { employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot approve onboarding: all mandatory onboarding milestones (accountActivated, profileCompleted, documentsSubmitted) must be completed.',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('rejects if employee has no linked userId', async () => {
      employeeRepo.findById.mockResolvedValueOnce({
        ...readyEmployee,
        userId: null,
      } as any);

      await expect(
        service.approveOnboarding(
          mockEmployeeId,
          { employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot approve onboarding: employee has no linked user account.',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('rejects if linked user account does not exist or is deleted', async () => {
      employeeRepo.findById.mockResolvedValueOnce(readyEmployee as any);
      userRepo.findById.mockResolvedValueOnce(null);

      await expect(
        service.approveOnboarding(
          mockEmployeeId,
          { employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Linked user account not found',
          HttpStatus.NOT_FOUND,
        ),
      );
    });

    it('rejects if linked user account is not active', async () => {
      employeeRepo.findById.mockResolvedValueOnce(readyEmployee as any);
      userRepo.findById.mockResolvedValueOnce({
        ...mockActiveUser,
        status: UserStatus.INACTIVE,
      } as any);

      await expect(
        service.approveOnboarding(
          mockEmployeeId,
          { employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot approve onboarding: linked user account is not active.',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('throws 409 Conflict if concurrent approval or modification occurred in repository', async () => {
      employeeRepo.findById.mockResolvedValueOnce(readyEmployee as any);
      userRepo.findById.mockResolvedValueOnce(mockActiveUser as any);
      employeeRepo.approveOnboarding.mockResolvedValueOnce(null);

      await expect(
        service.approveOnboarding(
          mockEmployeeId,
          { employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Employee onboarding was modified or approved concurrently by another user',
          HttpStatus.CONFLICT,
        ),
      );
    });
  });

  describe('HR Review & Rejection: rejectOnboarding', () => {
    const actorId = new Types.ObjectId();
    const readyEmployee = {
      ...baseEmployee,
      employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      onboardingStatus: OnboardingStatus.COMPLETED,
      onboardingChecklist: {
        accountActivated: true,
        profileCompleted: true,
        bankDetailsSubmitted: true,
        documentsSubmitted: true,
        verifiedAt: null,
        verifiedBy: null,
        remarks: null,
        rejectedAt: null,
        rejectedBy: null,
        rejectionReason: null,
      },
    };

    it('successfully rejects onboarding with feedback reason and records audit log', async () => {
      employeeRepo.findById.mockResolvedValueOnce(readyEmployee as any);

      const rejectedDate = new Date();
      const updatedRejectedEmployee = {
        ...readyEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingChecklist: {
          ...readyEmployee.onboardingChecklist,
          rejectedAt: rejectedDate,
          rejectedBy: actorId,
          rejectionReason:
            'ID proof scan is blurry, please provide a clear image.',
        },
      };

      employeeRepo.rejectOnboarding.mockResolvedValueOnce(
        updatedRejectedEmployee as any,
      );

      const result = await service.rejectOnboarding(
        mockEmployeeId,
        { reason: 'ID proof scan is blurry, please provide a clear image.' },
        actorId,
        clientMetadata,
      );

      expect(employeeRepo.findById).toHaveBeenCalledWith(mockEmployeeId);
      expect(employeeRepo.rejectOnboarding).toHaveBeenCalledWith(
        mockEmployeeId,
        actorId,
        'ID proof scan is blurry, please provide a clear image.',
        dbSessionMock,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.EMPLOYEE_UPDATED,
          targetId: mockEmployeeId,
          actorId,
          details: expect.objectContaining({
            reason: 'ONBOARDING_REJECTED',
            rejectionReason:
              'ID proof scan is blurry, please provide a clear image.',
          }),
        }),
        dbSessionMock,
      );
      expect(result.employmentStatus).toBe(EmploymentStatus.PENDING_APPROVAL);
      expect(result.onboardingChecklist?.rejectionReason).toBe(
        'ID proof scan is blurry, please provide a clear image.',
      );
      expect(result.onboardingChecklist?.rejectedBy).toBe(actorId.toString());
    });

    it('rejects if employee not found', async () => {
      employeeRepo.findById.mockResolvedValueOnce(null);

      await expect(
        service.rejectOnboarding(
          mockEmployeeId,
          { reason: 'Invalid documents' },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Employee not found',
          HttpStatus.NOT_FOUND,
        ),
      );
    });

    it('rejects if employee has already been verified', async () => {
      employeeRepo.findById.mockResolvedValueOnce({
        ...readyEmployee,
        onboardingChecklist: {
          ...readyEmployee.onboardingChecklist,
          verifiedAt: new Date(),
        },
      } as any);

      await expect(
        service.rejectOnboarding(
          mockEmployeeId,
          { reason: 'Invalid documents' },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot reject onboarding: employee has already been approved and verified.',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('rejects if employee is not in PENDING_APPROVAL status', async () => {
      employeeRepo.findById.mockResolvedValueOnce({
        ...readyEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      } as any);

      await expect(
        service.rejectOnboarding(
          mockEmployeeId,
          { reason: 'Invalid documents' },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Cannot reject onboarding: employee is currently in '${EmploymentStatus.ACTIVE}' status. Expected '${EmploymentStatus.PENDING_APPROVAL}'.`,
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('rejects if onboarding is not COMPLETED', async () => {
      employeeRepo.findById.mockResolvedValueOnce({
        ...readyEmployee,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
      } as any);

      await expect(
        service.rejectOnboarding(
          mockEmployeeId,
          { reason: 'Invalid documents' },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Cannot reject onboarding: onboardingStatus is '${OnboardingStatus.IN_PROGRESS}'. Expected '${OnboardingStatus.COMPLETED}'.`,
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('rejects if reason is empty or whitespace', async () => {
      employeeRepo.findById.mockResolvedValueOnce(readyEmployee as any);

      await expect(
        service.rejectOnboarding(
          mockEmployeeId,
          { reason: '   ' },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Rejection reason is required and cannot be empty.',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('throws 409 Conflict if concurrent rejection or modification occurred in repository', async () => {
      employeeRepo.findById.mockResolvedValueOnce(readyEmployee as any);
      employeeRepo.rejectOnboarding.mockResolvedValueOnce(null);

      await expect(
        service.rejectOnboarding(
          mockEmployeeId,
          { reason: 'Documents not clear' },
          actorId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Employee onboarding was modified or approved concurrently by another user',
          HttpStatus.CONFLICT,
        ),
      );
    });
  });

  describe('getOnboardingDocumentDownloadUrl (Self-Service Download)', () => {
    const mockDocId = new Types.ObjectId();
    const mockRoleIds = [new Types.ObjectId()];
    const clientMetadata = { ipAddress: '127.0.0.1', userAgent: 'Jest/Test' };

    it('returns pre-signed download URL for a valid document owned by the employee', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      employeeDocumentRepo.findById.mockResolvedValueOnce({
        _id: mockDocId,
        employeeId: mockEmployeeId,
        category: EmployeeDocumentCategory.ID_PROOF,
        originalFileName: 'passport.pdf',
        storageKey: 'hrms/employees/key.pdf',
        deletedAt: null,
      } as any);
      storageService.getSignedDownloadUrl.mockResolvedValueOnce(
        'https://s3.bucket/download-signed-url',
      );

      const result = await service.getOnboardingDocumentDownloadUrl(
        mockUserId,
        mockRoleIds,
        mockDocId,
        clientMetadata,
      );

      expect(result).toEqual({ url: 'https://s3.bucket/download-signed-url' });
      expect(storageService.getSignedDownloadUrl).toHaveBeenCalledWith(
        'hrms/employees/key.pdf',
        300,
        null,
        { originalFileName: 'passport.pdf', disposition: 'attachment' },
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: mockUserId,
          action: AuditAction.DOCUMENT_DOWNLOADED,
          targetModel: AuditTargetModel.EMPLOYEE_DOCUMENT,
          targetId: mockDocId,
          details: expect.objectContaining({
            employeeId: mockEmployeeId.toString(),
            isSelfService: true,
            category: EmployeeDocumentCategory.ID_PROOF,
            originalFileName: 'passport.pdf',
          }),
        }),
      );
      expect(auditLogsService.createAuditLog).not.toHaveBeenCalledWith(
        expect.objectContaining({
          details: expect.objectContaining({
            url: expect.anything(),
          }),
        }),
      );
    });

    it.each([
      EmployeeDocumentCategory.ID_PROOF,
      EmployeeDocumentCategory.RESUME,
      EmployeeDocumentCategory.ADDRESS_PROOF,
      EmployeeDocumentCategory.EDUCATION_CERTIFICATE,
      EmployeeDocumentCategory.EXPERIENCE_LETTER,
    ])(
      'allows download for permitted onboarding category %s',
      async (category) => {
        employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
        employeeDocumentRepo.findById.mockResolvedValueOnce({
          _id: mockDocId,
          employeeId: mockEmployeeId,
          category,
          originalFileName: 'doc.pdf',
          storageKey: 'hrms/employees/doc.pdf',
          deletedAt: null,
        } as any);
        storageService.getSignedDownloadUrl.mockResolvedValueOnce(
          'https://s3.bucket/download-signed-url',
        );

        const result = await service.getOnboardingDocumentDownloadUrl(
          mockUserId,
          mockRoleIds,
          mockDocId,
          clientMetadata,
        );

        expect(result).toEqual({
          url: 'https://s3.bucket/download-signed-url',
        });
        expect(storageService.getSignedDownloadUrl).toHaveBeenCalledWith(
          'hrms/employees/doc.pdf',
          300,
          null,
          { originalFileName: 'doc.pdf', disposition: 'attachment' },
        );
      },
    );

    it.each([
      EmployeeDocumentCategory.OFFER_LETTER,
      EmployeeDocumentCategory.CONTRACT,
      EmployeeDocumentCategory.SALARY_SLIP,
      EmployeeDocumentCategory.TAX_DOCUMENT,
      EmployeeDocumentCategory.OTHER,
    ])(
      'throws 404 NOT FOUND if document is an HR-only category (%s)',
      async (category) => {
        employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
        employeeDocumentRepo.findById.mockResolvedValueOnce({
          _id: mockDocId,
          employeeId: mockEmployeeId,
          category,
          originalFileName: 'hr-confidential.pdf',
          storageKey: 'hrms/employees/hr.pdf',
          deletedAt: null,
        } as any);

        await expect(
          service.getOnboardingDocumentDownloadUrl(
            mockUserId,
            mockRoleIds,
            mockDocId,
            clientMetadata,
          ),
        ).rejects.toThrow(
          new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Document not found',
            HttpStatus.NOT_FOUND,
          ),
        );
        expect(storageService.getSignedDownloadUrl).not.toHaveBeenCalled();
      },
    );

    it('throws 404 NOT FOUND if document does not exist', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      employeeDocumentRepo.findById.mockResolvedValueOnce(null);

      await expect(
        service.getOnboardingDocumentDownloadUrl(
          mockUserId,
          mockRoleIds,
          mockDocId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Document not found',
          HttpStatus.NOT_FOUND,
        ),
      );
    });

    it('throws 404 NOT FOUND if document is soft-deleted', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      employeeDocumentRepo.findById.mockResolvedValueOnce({
        _id: mockDocId,
        employeeId: mockEmployeeId,
        category: EmployeeDocumentCategory.ID_PROOF,
        storageKey: 'hrms/employees/key.pdf',
        deletedAt: new Date(),
      } as any);

      await expect(
        service.getOnboardingDocumentDownloadUrl(
          mockUserId,
          mockRoleIds,
          mockDocId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Document not found',
          HttpStatus.NOT_FOUND,
        ),
      );
      expect(storageService.getSignedDownloadUrl).not.toHaveBeenCalled();
    });

    it('throws 404 NOT FOUND if document belongs to another employee (IDOR protection)', async () => {
      const otherEmployeeId = new Types.ObjectId();
      employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee as any);
      employeeDocumentRepo.findById.mockResolvedValueOnce({
        _id: mockDocId,
        employeeId: otherEmployeeId,
        category: EmployeeDocumentCategory.ID_PROOF,
        storageKey: 'hrms/employees/other/key.pdf',
        deletedAt: null,
      } as any);

      await expect(
        service.getOnboardingDocumentDownloadUrl(
          mockUserId,
          mockRoleIds,
          mockDocId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Document not found',
          HttpStatus.NOT_FOUND,
        ),
      );
      expect(storageService.getSignedDownloadUrl).not.toHaveBeenCalled();
    });

    it('throws 404 NOT FOUND if authenticated user has no linked employee record', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce(null);

      await expect(
        service.getOnboardingDocumentDownloadUrl(
          mockUserId,
          mockRoleIds,
          mockDocId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'No linked employee record found for authenticated user',
          HttpStatus.NOT_FOUND,
        ),
      );
    });

    it('throws 403 FORBIDDEN if employee is offboarded (RESIGNED/TERMINATED)', async () => {
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
      } as any);

      await expect(
        service.getOnboardingDocumentDownloadUrl(
          mockUserId,
          mockRoleIds,
          mockDocId,
          clientMetadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Resigned or terminated employees cannot access or update onboarding',
          HttpStatus.FORBIDDEN,
        ),
      );
    });
  });
});
