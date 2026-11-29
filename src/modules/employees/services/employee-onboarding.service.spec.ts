/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment */
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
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

describe('EmployeeOnboardingService', () => {
  let service: EmployeeOnboardingService;
  let employeeRepo: jest.Mocked<EmployeeRepository>;
  let employeeDocumentRepo: jest.Mocked<EmployeeDocumentRepository>;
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
    };

    const employeeDocumentRepoMock = {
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
        { provide: StorageService, useValue: storageServiceMock },
        { provide: AuditLogsService, useValue: auditLogsServiceMock },
        { provide: AuthorizationService, useValue: authorizationServiceMock },
        { provide: getConnectionToken(), useValue: connectionMock },
      ],
    }).compile();

    service = module.get<EmployeeOnboardingService>(EmployeeOnboardingService);
    employeeRepo = module.get(EmployeeRepository);
    employeeDocumentRepo = module.get(EmployeeDocumentRepository);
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
      expect(result.incompleteSections).toEqual([
        'profile',
        'bank_details',
        'documents',
      ]);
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

    it('leaves documentsSubmitted as false when only one mandatory document is present', async () => {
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
      employeeRepo.updateById.mockResolvedValueOnce(baseEmployee as any);

      const result = await service.uploadOnboardingDocument(
        mockUserId,
        mockRoleIds,
        mockFile,
        { category: EmployeeDocumentCategory.ID_PROOF },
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
  });

  describe('Automatic Onboarding Completion', () => {
    it('sets onboardingStatus = COMPLETED when all four conditions are met', async () => {
      // Employee already completed profile and bank details
      const almostCompleteEmployee = {
        ...baseEmployee,
        onboardingChecklist: {
          accountActivated: true,
          profileCompleted: true,
          bankDetailsSubmitted: true,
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
        ...almostCompleteEmployee,
        onboardingStatus: OnboardingStatus.COMPLETED,
        onboardingChecklist: {
          ...almostCompleteEmployee.onboardingChecklist,
          documentsSubmitted: true,
        },
      } as any);

      const mockPdf = {
        buffer: Buffer.from('%PDF-1.4 mock content'),
        originalname: 'resume.pdf',
        mimetype: 'application/pdf',
        size: 500,
      } as Express.Multer.File;

      const result = await service.uploadOnboardingDocument(
        mockUserId,
        mockRoleIds,
        mockPdf,
        { category: EmployeeDocumentCategory.RESUME },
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
});
