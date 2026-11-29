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
import * as fileSigUtil from '../../common/utils/file-signature.util';

describe('Employee Onboarding End-to-End HTTP Flow (8-Step Journey)', () => {
  let app: INestApplication;
  let employeeRepoMock: jest.Mocked<EmployeeRepository>;
  let employeeDocumentRepoMock: jest.Mocked<EmployeeDocumentRepository>;
  let storageServiceMock: jest.Mocked<StorageService>;
  let authorizationServiceMock: jest.Mocked<AuthorizationService>;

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

    const auditLogsServiceMock = {
      createAuditLog: jest.fn().mockResolvedValue({}),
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
        { provide: StorageService, useValue: storageServiceMock },
        { provide: AuditLogsService, useValue: auditLogsServiceMock },
        { provide: AuthorizationService, useValue: authorizationServiceMock },
        { provide: getConnectionToken(), useValue: connectionMock },
        { provide: EmployeesService, useValue: {} },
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
    persistedDocuments = [];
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
      'bank_details',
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
    expect(profileRes.body.data.incompleteSections).toEqual([
      'bank_details',
      'documents',
    ]);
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
    // Still incomplete because RESUME is missing
    expect(idUploadRes.body.data.onboardingChecklist.documentsSubmitted).toBe(
      false,
    );
    expect(idUploadRes.body.data.incompleteSections).toEqual(['documents']);
    expect(idUploadRes.body.data.onboardingStatus).toBe(
      OnboardingStatus.IN_PROGRESS,
    );

    // -------------------------------------------------------------
    // Step 6: Employee uploads resume (second mandatory document)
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
    // Both mandatory documents present -> documentsSubmitted becomes true!
    expect(
      resumeUploadRes.body.data.onboardingChecklist.documentsSubmitted,
    ).toBe(true);
    // All 4 milestones complete -> onboardingStatus becomes COMPLETED!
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
  });
});
