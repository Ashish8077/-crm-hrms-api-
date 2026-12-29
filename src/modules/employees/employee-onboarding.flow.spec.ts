/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return */
import {
  INestApplication,
  ValidationPipe,
  VersioningType,
  HttpStatus,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import request from 'supertest';
import { EmployeesController } from './employees.controller';
import { EmployeesService } from './employees.service';
import { EmployeeDocumentsService } from './employee-documents.service';
import { EmployeeOnboardingService } from './services/employee-onboarding.service';
import { EmployeeRepository } from './repositories/employee.repository';
import { EmployeeDocumentRepository } from './repositories/employee-document.repository';
import { StorageService } from '../storage/storage.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuthorizationService } from '../authorization/authorization.service';
import {
  EmploymentStatus,
  EmploymentType,
  Gender,
} from './constants/employee.constant';
import { OnboardingStatus } from './constants/onboarding.constant';
import { EmployeeDocumentCategory } from './constants/employee-document.constant';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import * as fileSigUtil from '../../common/utils/file-signature.util';
import { EmployeeStatusHistoryRepository } from './repositories/employee-status-history.repository';
import { UserRepository } from '../users/repositories/user.repository';
import { UserStatus } from '../users/constants/user-status.constant';
import { AllowedOnboardingApprovalStatus } from './dto/approve-onboarding.dto';

describe('Employee Onboarding End-to-End HTTP Flow (8-Step Journey)', () => {
  let app: INestApplication;
  let employeeRepoMock: jest.Mocked<EmployeeRepository>;
  let employeeDocumentRepoMock: jest.Mocked<EmployeeDocumentRepository>;
  let storageServiceMock: jest.Mocked<StorageService>;
  let authorizationServiceMock: jest.Mocked<AuthorizationService>;
  let employeesServiceMock: {
    assertHrDirectoryAccessForActor: jest.Mock<Promise<void>, [any]>;
  };

  const employeeUserId = new Types.ObjectId();
  const employeeRoleIds = [new Types.ObjectId()];
  const employeeId = new Types.ObjectId();
  const departmentId = new Types.ObjectId();
  const designationId = new Types.ObjectId();
  const branchId = new Types.ObjectId();

  // Dynamic in-memory state representing the employee record in MongoDB across the 8-step journey
  let persistedEmployee: any;
  let persistedDocuments: any[] = [];

  const dbSessionMock: any = {
    startTransaction: jest.fn(),
    commitTransaction: jest.fn(),
    abortTransaction: jest.fn(),
    endSession: jest.fn().mockResolvedValue(undefined),
    inTransaction: jest.fn().mockReturnValue(false),
    withTransaction: jest.fn(
      async (cb: (session: any) => Promise<any>): Promise<any> => {
        return await cb(dbSessionMock);
      },
    ),
  };

  const connectionMock = {
    startSession: jest.fn().mockResolvedValue(dbSessionMock),
  };

  beforeAll(async () => {
    employeeRepoMock = {
      findById: jest.fn().mockImplementation(async (id: Types.ObjectId) => {
        if (
          id.toString() === employeeId.toString() &&
          !persistedEmployee.deletedAt
        ) {
          return persistedEmployee;
        }
        return null;
      }),
      findByUserId: jest
        .fn()
        .mockImplementation(async (userId: Types.ObjectId) => {
          if (
            userId.toString() === employeeUserId.toString() &&
            !persistedEmployee.deletedAt
          ) {
            return persistedEmployee;
          }
          return null;
        }),
      updateById: jest
        .fn()
        .mockImplementation(async (id: Types.ObjectId, updates: any) => {
          if (id.toString() !== employeeId.toString()) return null;

          // Apply nested updates safely
          const updated = { ...persistedEmployee };
          for (const [key, val] of Object.entries(updates)) {
            if (key.includes('.')) {
              const [parent, child] = key.split('.');
              updated[parent] = { ...updated[parent], [child]: val };
            } else {
              updated[key] = val;
            }
          }
          persistedEmployee = updated;
          return persistedEmployee;
        }),
      approveOnboarding: jest
        .fn()
        .mockImplementation(
          async (
            id: Types.ObjectId,
            employmentStatus: string,
            actorId: Types.ObjectId,
            remarks: string | null,
          ) => {
            if (id.toString() !== employeeId.toString()) return null;
            if (persistedEmployee.onboardingChecklist?.verifiedAt) return null;
            persistedEmployee = {
              ...persistedEmployee,
              employmentStatus,
              onboardingChecklist: {
                ...persistedEmployee.onboardingChecklist,
                verifiedAt: new Date(),
                verifiedBy: actorId,
                remarks: remarks || null,
              },
            };
            return persistedEmployee;
          },
        ),
      rejectOnboarding: jest
        .fn()
        .mockImplementation(
          async (
            id: Types.ObjectId,
            actorId: Types.ObjectId,
            reason: string,
          ) => {
            if (id.toString() !== employeeId.toString()) return null;
            if (persistedEmployee.onboardingChecklist?.verifiedAt) return null;
            persistedEmployee = {
              ...persistedEmployee,
              onboardingChecklist: {
                ...persistedEmployee.onboardingChecklist,
                rejectedAt: new Date(),
                rejectedBy: actorId,
                rejectionReason: reason,
              },
            };
            return persistedEmployee;
          },
        ),
    } as any;

    employeeDocumentRepoMock = {
      create: jest.fn().mockImplementation(async (data: any) => {
        const newDoc = {
          _id: new Types.ObjectId(),
          ...data,
          createdAt: new Date(),
        };
        persistedDocuments.push(newDoc);
        return newDoc;
      }),
      findActiveByEmployeeId: jest.fn().mockImplementation(async () => {
        return persistedDocuments.filter((d) => !d.deletedAt);
      }),
      findActiveByCategory: jest
        .fn()
        .mockImplementation(async (_empId: any, category: string) => {
          return persistedDocuments.filter(
            (d) => d.category === category && !d.deletedAt,
          );
        }),
      softDeleteByCategory: jest
        .fn()
        .mockImplementation(
          async (_empId: any, category: string, deletedBy: any) => {
            let count = 0;
            for (const doc of persistedDocuments) {
              if (doc.category === category && !doc.deletedAt) {
                doc.deletedAt = new Date();
                doc.deletedBy = deletedBy;
                count++;
              }
            }
            return count;
          },
        ),
    } as any;

    storageServiceMock = {
      uploadFile: jest
        .fn()
        .mockImplementation(
          async (
            _file: any,
            folder: string,
            _mimes: any,
            _size: any,
            ext: string,
          ) => {
            return { key: `${folder}/test-file-${Date.now()}.${ext}` };
          },
        ),
      deleteFile: jest.fn().mockResolvedValue(undefined),
    } as any;

    authorizationServiceMock = {
      resolveUserModuleAccess: jest.fn().mockResolvedValue({
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms/dashboard',
      }),
    } as any;

    employeesServiceMock = {
      assertHrDirectoryAccessForActor: jest.fn().mockResolvedValue(undefined),
    };

    const auditLogsServiceMock = {
      createAuditLog: jest.fn().mockResolvedValue({}),
    };

    const userRepoMock = {
      findById: jest.fn().mockImplementation(async (id: Types.ObjectId) => ({
        _id: id,
        status: UserStatus.ACTIVE,
        deletedAt: null,
      })),
    };

    const employeeStatusHistoryRepoMock = {
      create: jest.fn().mockResolvedValue({}),
    };

    const moduleFixture: TestingModule = await Test.createTestingModule({
      controllers: [EmployeesController],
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
        { provide: EmployeesService, useValue: employeesServiceMock },
        { provide: EmployeeDocumentsService, useValue: {} },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());

    // Middleware injecting authenticated user (simulating JwtAuthGuard)
    app.use((req: any, _res: any, next: () => void) => {
      req.user = {
        userId: employeeUserId,
        roleIds: employeeRoleIds,
        email: 'john.doe@company.com',
      };
      next();
    });

    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    // Reset initial state: An employee who accepted the invitation, account activated, but no profile/bank/documents
    persistedEmployee = {
      _id: employeeId,
      userId: employeeUserId,
      employeeCode: 'EMP-0001',
      firstName: 'John',
      lastName: 'Doe',
      workEmail: 'john.doe@company.com',
      phoneNumber: null,
      dateOfBirth: null,
      gender: null,
      address: null,
      dateOfJoining: new Date('2026-02-01'),
      departmentId,
      designationId,
      branchId,
      teamId: null,
      reportingManagerId: null,
      employmentType: EmploymentType.FULL_TIME,
      employmentStatus: EmploymentStatus.PENDING_APPROVAL,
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
    persistedDocuments = [];
    employeesServiceMock.assertHrDirectoryAccessForActor.mockReset();
    employeesServiceMock.assertHrDirectoryAccessForActor.mockResolvedValue(
      undefined,
    );
  });

  it('enforces HR directory access authorization on onboarding approval endpoints', async () => {
    employeesServiceMock.assertHrDirectoryAccessForActor.mockRejectedValueOnce(
      new AppError(
        ErrorCode.FORBIDDEN,
        'HR employee directory access is restricted to authorized HR personnel',
        HttpStatus.FORBIDDEN,
      ),
    );

    const res = await request(app.getHttpServer())
      .patch(`/api/v1/employees/${employeeId.toString()}/onboarding/approve`)
      .send({ employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE })
      .expect(HttpStatus.FORBIDDEN);

    expect(res.body.success).toBe(false);
    expect(
      employeesServiceMock.assertHrDirectoryAccessForActor,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: employeeUserId,
        roleIds: employeeRoleIds,
      }),
    );
  });

  it('executes the full 8-step onboarding journey end-to-end', async () => {
    // -------------------------------------------------------------
    // Step 1: Employee authenticates (JWT payload simulated via middleware)
    // -------------------------------------------------------------

    // -------------------------------------------------------------
    // Step 2: Employee retrieves initial onboarding details
    // -------------------------------------------------------------
    const getInitialRes = await request(app.getHttpServer())
      .get('/api/v1/employees/me/onboarding')
      .expect(HttpStatus.OK);

    expect(getInitialRes.body.success).toBe(true);
    expect(getInitialRes.body.data.onboardingStatus).toBe(
      OnboardingStatus.IN_PROGRESS,
    );
    expect(getInitialRes.body.data.onboardingChecklist.accountActivated).toBe(
      true,
    );
    expect(getInitialRes.body.data.onboardingChecklist.profileCompleted).toBe(
      false,
    );
    expect(
      getInitialRes.body.data.onboardingChecklist.bankDetailsSubmitted,
    ).toBe(false);
    expect(getInitialRes.body.data.onboardingChecklist.documentsSubmitted).toBe(
      false,
    );
    expect(getInitialRes.body.data.incompleteSections).toEqual([
      'profile',
      'documents',
    ]);
    expect(getInitialRes.body.data.bankDetails).toBeNull();
    expect(getInitialRes.body.data.documents).toEqual([]);

    // -------------------------------------------------------------
    // Step 3: Employee submits profile information
    // -------------------------------------------------------------
    const profilePayload = {
      dateOfBirth: '1995-08-20',
      gender: Gender.MALE,
      phoneNumber: '+91 9876543210',
      address: '456 Tech Park Boulevard, Sector 5, Bangalore 560100',
    };

    const profileRes = await request(app.getHttpServer())
      .patch('/api/v1/employees/me/onboarding/profile')
      .send(profilePayload)
      .expect(HttpStatus.OK);

    expect(profileRes.body.success).toBe(true);
    expect(profileRes.body.data.profile.gender).toBe(Gender.MALE);
    expect(profileRes.body.data.profile.phoneNumber).toBe('+91 9876543210');
    expect(profileRes.body.data.profile.address).toBe(profilePayload.address);
    expect(profileRes.body.data.onboardingChecklist.profileCompleted).toBe(
      true,
    );
    expect(profileRes.body.data.incompleteSections).toEqual(['documents']);
    expect(profileRes.body.data.onboardingStatus).toBe(
      OnboardingStatus.IN_PROGRESS,
    );

    // -------------------------------------------------------------
    // Step 4: Employee submits bank details
    // -------------------------------------------------------------
    const bankPayload = {
      accountHolderName: 'John Doe',
      accountNumber: '987654321012',
      ifscCode: 'HDFC0001234',
      bankName: 'HDFC Bank Ltd',
      branchName: 'Koramangala',
    };

    const bankRes = await request(app.getHttpServer())
      .patch('/api/v1/employees/me/onboarding/bank-details')
      .send(bankPayload)
      .expect(HttpStatus.OK);

    expect(bankRes.body.success).toBe(true);
    expect(bankRes.body.data.bankDetails.accountHolderName).toBe('John Doe');
    expect(bankRes.body.data.bankDetails.bankName).toBe('HDFC Bank Ltd');
    expect(bankRes.body.data.bankDetails.ifscCode).toBe('HDFC0001234');
    // Account number must be masked in API response
    expect(bankRes.body.data.bankDetails.accountNumber).toBe('********1012');
    expect(bankRes.body.data.onboardingChecklist.bankDetailsSubmitted).toBe(
      true,
    );
    expect(bankRes.body.data.incompleteSections).toEqual(['documents']);
    expect(bankRes.body.data.onboardingStatus).toBe(
      OnboardingStatus.IN_PROGRESS,
    );

    // -------------------------------------------------------------
    // Step 5: Employee uploads ID proof (first mandatory document)
    // -------------------------------------------------------------
    jest.spyOn(fileSigUtil, 'validateFileContent').mockReturnValue({
      isValid: true,
      detectedMime: 'application/pdf',
    });
    jest.spyOn(fileSigUtil, 'getTrustedExtension').mockReturnValue('pdf');

    const pdfBuffer = Buffer.from('%PDF-1.4 ID Proof Document Content');

    const idUploadRes = await request(app.getHttpServer())
      .post('/api/v1/employees/me/onboarding/documents')
      .field('category', EmployeeDocumentCategory.ID_PROOF)
      .attach('file', pdfBuffer, {
        filename: 'national_id.pdf',
        contentType: 'application/pdf',
      })
      .expect(HttpStatus.CREATED);

    expect(idUploadRes.body.success).toBe(true);
    expect(idUploadRes.body.data.documents.length).toBe(1);
    expect(idUploadRes.body.data.documents[0].category).toBe(
      EmployeeDocumentCategory.ID_PROOF,
    );
    // ID_PROOF is the sole mandatory document -> documentsSubmitted becomes true!
    expect(idUploadRes.body.data.onboardingChecklist.documentsSubmitted).toBe(
      true,
    );
    // All 4 milestones complete -> onboardingStatus becomes COMPLETED!
    expect(idUploadRes.body.data.onboardingStatus).toBe(
      OnboardingStatus.COMPLETED,
    );
    expect(idUploadRes.body.data.incompleteSections).toEqual([]);

    // -------------------------------------------------------------
    // Step 6: Employee uploads resume (optional document)
    // -------------------------------------------------------------
    const resumeBuffer = Buffer.from('%PDF-1.4 Resume Document Content');

    const resumeUploadRes = await request(app.getHttpServer())
      .post('/api/v1/employees/me/onboarding/documents')
      .field('category', EmployeeDocumentCategory.RESUME)
      .attach('file', resumeBuffer, {
        filename: 'cv_2026.pdf',
        contentType: 'application/pdf',
      })
      .expect(HttpStatus.CREATED);

    expect(resumeUploadRes.body.success).toBe(true);
    expect(resumeUploadRes.body.data.documents.length).toBe(2);
    // Optional document upload does not disturb documentsSubmitted or COMPLETED status
    expect(
      resumeUploadRes.body.data.onboardingChecklist.documentsSubmitted,
    ).toBe(true);
    expect(resumeUploadRes.body.data.onboardingStatus).toBe(
      OnboardingStatus.COMPLETED,
    );
    expect(resumeUploadRes.body.data.incompleteSections).toEqual([]);

    // -------------------------------------------------------------
    // Step 7: Employee retrieves onboarding details and sees COMPLETED
    // -------------------------------------------------------------
    const finalMyRes = await request(app.getHttpServer())
      .get('/api/v1/employees/me/onboarding')
      .expect(HttpStatus.OK);

    expect(finalMyRes.body.success).toBe(true);
    expect(finalMyRes.body.data.onboardingStatus).toBe(
      OnboardingStatus.COMPLETED,
    );
    expect(finalMyRes.body.data.onboardingChecklist).toEqual({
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
      resubmittedAt: null,
    });
    expect(finalMyRes.body.data.incompleteSections).toEqual([]);
    expect(finalMyRes.body.data.bankDetails.accountNumber).toBe('********1012');
    expect(finalMyRes.body.data.documents.length).toBe(2);

    // -------------------------------------------------------------
    // Step 8: HR retrieves the employee's onboarding details
    // -------------------------------------------------------------
    const hrAdminRes = await request(app.getHttpServer())
      .get(`/api/v1/employees/${employeeId.toString()}/onboarding`)
      .expect(HttpStatus.OK);

    expect(hrAdminRes.body.success).toBe(true);
    expect(hrAdminRes.body.data.employeeId).toBe(employeeId.toString());
    expect(hrAdminRes.body.data.onboardingStatus).toBe(
      OnboardingStatus.COMPLETED,
    );
    expect(hrAdminRes.body.data.onboardingChecklist.accountActivated).toBe(
      true,
    );
    expect(hrAdminRes.body.data.onboardingChecklist.profileCompleted).toBe(
      true,
    );
    expect(hrAdminRes.body.data.onboardingChecklist.bankDetailsSubmitted).toBe(
      true,
    );
    expect(hrAdminRes.body.data.onboardingChecklist.documentsSubmitted).toBe(
      true,
    );
    expect(hrAdminRes.body.data.bankDetails.accountNumber).toBe('********1012');
    expect(hrAdminRes.body.data.documents.length).toBe(2);

    // -------------------------------------------------------------
    // Bonus Step: Document Replacement & S3 Consistency Check
    // Employee replaces ID proof with an updated copy
    // -------------------------------------------------------------
    const updatedIdBuffer = Buffer.from('%PDF-1.4 Updated ID Proof Content');
    const replaceIdRes = await request(app.getHttpServer())
      .post('/api/v1/employees/me/onboarding/documents')
      .field('category', EmployeeDocumentCategory.ID_PROOF)
      .attach('file', updatedIdBuffer, {
        filename: 'new_id_2026.pdf',
        contentType: 'application/pdf',
      })
      .expect(HttpStatus.CREATED);

    expect(replaceIdRes.body.success).toBe(true);
    // Active document list still has 2 documents (old ID proof was soft-deleted)
    expect(replaceIdRes.body.data.documents.length).toBe(2);
    // Old S3 file was deleted via storageService.deleteFile post-commit
    expect(storageServiceMock.deleteFile).toHaveBeenCalled();
    // Status remains COMPLETED
    expect(replaceIdRes.body.data.onboardingStatus).toBe(
      OnboardingStatus.COMPLETED,
    );

    // -------------------------------------------------------------
    // Step 9: HR reviews and rejects onboarding with feedback reason
    // -------------------------------------------------------------
    const rejectRes = await request(app.getHttpServer())
      .patch(`/api/v1/employees/${employeeId.toString()}/onboarding/reject`)
      .send({
        reason:
          'ID Proof scan is slightly blurry. Please re-upload a clear copy.',
      })
      .expect(HttpStatus.OK);

    expect(rejectRes.body.success).toBe(true);
    expect(rejectRes.body.data.employmentStatus).toBe(
      EmploymentStatus.PENDING_APPROVAL,
    );
    expect(rejectRes.body.data.onboardingChecklist.rejectionReason).toBe(
      'ID Proof scan is slightly blurry. Please re-upload a clear copy.',
    );
    expect(rejectRes.body.data.onboardingChecklist.rejectedAt).toBeDefined();

    // -------------------------------------------------------------
    // Step 9b: Attempting approval before resubmission fails (400 Bad Request)
    // -------------------------------------------------------------
    const prematureApproveRes = await request(app.getHttpServer())
      .patch(`/api/v1/employees/${employeeId.toString()}/onboarding/approve`)
      .send({
        employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE,
      })
      .expect(HttpStatus.BAD_REQUEST);

    expect(prematureApproveRes.body.success).toBe(false);

    // -------------------------------------------------------------
    // Step 9c: Employee resubmits corrected profile
    // -------------------------------------------------------------
    await request(app.getHttpServer())
      .patch('/api/v1/employees/me/onboarding/profile')
      .send({
        dateOfBirth: '1995-05-15',
        gender: Gender.MALE,
        phoneNumber: '+91 9876543210',
        address: '123 Corrected Main Street',
      })
      .expect(HttpStatus.OK);

    // -------------------------------------------------------------
    // Step 10: HR approves and activates employee onboarding after resubmission
    // -------------------------------------------------------------
    const approveRes = await request(app.getHttpServer())
      .patch(`/api/v1/employees/${employeeId.toString()}/onboarding/approve`)
      .send({
        employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE,
        remarks: 'Verification completed successfully. Welcome to the company!',
      })
      .expect(HttpStatus.OK);

    expect(approveRes.body.success).toBe(true);
    expect(approveRes.body.data.employmentStatus).toBe(EmploymentStatus.ACTIVE);
    expect(approveRes.body.data.onboardingChecklist.verifiedAt).toBeDefined();
    expect(approveRes.body.data.onboardingChecklist.remarks).toBe(
      'Verification completed successfully. Welcome to the company!',
    );
    // Rejection metadata is preserved
    expect(approveRes.body.data.onboardingChecklist.rejectionReason).toBe(
      'ID Proof scan is slightly blurry. Please re-upload a clear copy.',
    );
    expect(approveRes.body.data.onboardingChecklist.rejectedAt).toBeDefined();

    // -------------------------------------------------------------
    // Step 11: Attempting to approve again fails with 409 Conflict
    // -------------------------------------------------------------
    const duplicateApproveRes = await request(app.getHttpServer())
      .patch(`/api/v1/employees/${employeeId.toString()}/onboarding/approve`)
      .send({
        employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE,
      })
      .expect(HttpStatus.CONFLICT);

    expect(duplicateApproveRes.body.success).toBe(false);
  });

  it('Completes and approves onboarding without bank details, rejects invalid bank details, and allows employee to add bank details afterward', async () => {
    // Step 1: Complete profile without submitting bank details
    const profileRes = await request(app.getHttpServer())
      .patch('/api/v1/employees/me/onboarding/profile')
      .send({
        dateOfBirth: '1996-03-10',
        gender: Gender.FEMALE,
        phoneNumber: '+91 9876543219',
        address: '789 Optional Bank Avenue, Pune',
      })
      .expect(HttpStatus.OK);

    expect(profileRes.body.data.onboardingChecklist.bankDetailsSubmitted).toBe(
      false,
    );
    expect(profileRes.body.data.incompleteSections).toEqual(['documents']);

    // Step 2: Upload mandatory ID_PROOF without bank details -> COMPLETED
    jest.spyOn(fileSigUtil, 'validateFileContent').mockReturnValue({
      isValid: true,
      detectedMime: 'application/pdf',
    });
    jest.spyOn(fileSigUtil, 'getTrustedExtension').mockReturnValue('pdf');

    const idUploadRes = await request(app.getHttpServer())
      .post('/api/v1/employees/me/onboarding/documents')
      .field('category', EmployeeDocumentCategory.ID_PROOF)
      .attach('file', Buffer.from('%PDF-1.4 ID Proof'), {
        filename: 'id_without_bank.pdf',
        contentType: 'application/pdf',
      })
      .expect(HttpStatus.CREATED);

    expect(idUploadRes.body.data.onboardingStatus).toBe(
      OnboardingStatus.COMPLETED,
    );
    expect(idUploadRes.body.data.incompleteSections).toEqual([]);
    expect(idUploadRes.body.data.onboardingChecklist.bankDetailsSubmitted).toBe(
      false,
    );

    // Step 3: HR approves onboarding even with bankDetailsSubmitted = false
    const approveRes = await request(app.getHttpServer())
      .patch(`/api/v1/employees/${employeeId.toString()}/onboarding/approve`)
      .send({
        employmentStatus: AllowedOnboardingApprovalStatus.ACTIVE,
        remarks: 'Approved without bank details',
      })
      .expect(HttpStatus.OK);

    expect(approveRes.body.data.employmentStatus).toBe(EmploymentStatus.ACTIVE);
    expect(approveRes.body.data.onboardingChecklist.bankDetailsSubmitted).toBe(
      false,
    );

    // Step 4: Invalid bank details submitted afterward are still rejected (400 Bad Request)
    await request(app.getHttpServer())
      .patch('/api/v1/employees/me/onboarding/bank-details')
      .send({
        accountHolderName: 'J',
        accountNumber: '123',
        ifscCode: 'INVALID',
        bankName: '',
      })
      .expect(HttpStatus.BAD_REQUEST);

    // Step 5: Valid bank details submitted afterward by the approved employee succeed and mask account number
    const bankLaterRes = await request(app.getHttpServer())
      .patch('/api/v1/employees/me/onboarding/bank-details')
      .send({
        accountHolderName: 'John Doe',
        accountNumber: '112233445566',
        ifscCode: 'HDFC0001234',
        bankName: 'HDFC Bank',
        branchName: 'MG Road',
      })
      .expect(HttpStatus.OK);

    expect(bankLaterRes.body.success).toBe(true);
    expect(bankLaterRes.body.data.bankDetails.accountNumber).toBe(
      '********5566',
    );
    expect(
      bankLaterRes.body.data.onboardingChecklist.bankDetailsSubmitted,
    ).toBe(true);
  });
});
