import {
  HttpStatus,
  INestApplication,
  ValidationError,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  MongooseModule,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { Connection, Model, Types } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { RedisModule } from '../../common/redis/redis.module';
import { RedisService } from '../../common/redis/redis.service';
import { mapValidationErrors } from '../../common/validation/validation-error.mapper';
import configuration from '../../config/configuration';
import { AttendanceModule } from '../attendance/attendance.module';
import {
  Attendance,
  AttendanceDocument,
} from '../attendance/schemas/attendance.schema';
import { AttendanceCalculationUtil } from '../attendance/utils/attendance-calculation.util';
import {
  AttendanceRegularization,
  AttendanceRegularizationDocument,
} from '../attendance/schemas/attendance-regularization.schema';
import { Shift, ShiftDocument } from '../attendance/schemas/shift.schema';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuditAction } from '../audit-logs/constants/audit-log.constant';
import {
  AuditLog,
  AuditLogDocument,
} from '../audit-logs/schemas/audit-log.schema';
import { AuthModule } from '../auth/auth.module';
import { ACCESS_TOKEN_COOKIE } from '../auth/constants/auth.constants';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Session, SessionDocument } from '../auth/schemas/session.schema';
import { AuthorizationModule } from '../authorization/authorization.module';
import { PermissionsGuard } from '../authorization/guards/permissions.guard';
import { BranchesModule } from '../branches/branches.module';
import { Branch, BranchDocument } from '../branches/schemas/branch.schema';
import { DepartmentsModule } from '../departments/departments.module';
import { DesignationsModule } from '../designations/designations.module';
import { EmploymentStatus } from '../employees/constants/employee.constant';
import { EmployeesModule } from '../employees/employees.module';
import { HrmsAccessGuard } from '../employees/guards/hrms-access.guard';
import {
  Employee,
  EmployeeDocument,
} from '../employees/schemas/employee.schema';
import { LeavesModule } from '../leaves/leaves.module';
import { Holiday, HolidayDocument } from '../leaves/schemas/holiday.schema';
import {
  LeaveRequest,
  LeaveRequestDocument,
} from '../leaves/schemas/leave-request.schema';
import {
  LeaveType,
  LeaveTypeDocument,
} from '../leaves/schemas/leave-type.schema';
import { PayrollConfigurationModule } from '../payroll-configuration/payroll-configuration.module';
import { PayrollPeriodsModule } from '../payroll-periods/payroll-periods.module';
import {
  PayrollPeriod,
  PayrollPeriodDocument,
} from '../payroll-periods/schemas/payroll-period.schema';
import {
  PayrollAttendanceRealDbFactory,
  RealDbModels,
  TestCleanupTracker,
  assertMongoSrvReachable,
  assertTestDatabaseConnection,
  resolveTestMongoUri,
} from '../payroll-periods/testing/payroll-attendance-real-db.factory';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import {
  Permission,
  PermissionDocument,
} from '../permissions/schemas/permission.schema';
import { Role, RoleDocument } from '../roles/schemas/role.schema';
import {
  FailedStorageOperation,
  FailedStorageOperationDocument,
  FailedStorageStatus,
  StorageOperationType,
} from '../storage/schemas/failed-storage-operation.schema';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { User, UserDocument } from '../users/schemas/user.schema';
import { WorkSchedulesModule } from '../work-schedules/work-schedules.module';
import {
  WeeklyOffConfig,
  WeeklyOffConfigDocument,
} from '../work-schedules/schemas/weekly-off-config.schema';
import {
  ExpenseApprovalDecision,
  ExpenseCategory,
  ExpenseStatus,
} from './constants/expense.constant';
import { ExpenseResponseDto } from './dto/expense.dto';
import { ExpensesModule } from './expenses.module';

interface ApiItemBody<T> {
  success: boolean;
  data: T;
}

interface ApiListBody<T> {
  success: boolean;
  data: T[];
}
import { Expense, ExpenseDocument } from './schemas/expense.schema';

describe('ExpensesModule — Real MongoDB Integration, Workflow, RBAC & Concurrency', () => {
  jest.setTimeout(120000);

  let moduleRef: TestingModule | null = null;
  let app: INestApplication<App> | null = null;
  let connection: Connection | null = null;
  let isConnected = false;

  let models!: RealDbModels;
  let tracker!: TestCleanupTracker;
  let factory!: PayrollAttendanceRealDbFactory;

  let expenseModel!: Model<ExpenseDocument>;
  let auditLogModel!: Model<AuditLogDocument>;
  let failedStorageModel!: Model<FailedStorageOperationDocument>;

  const runTag = `EXP_${Date.now().toString(36).toUpperCase()}`;
  const createdExpenseIds: Types.ObjectId[] = [];
  const createdUserIdsForAuditCleanup: Types.ObjectId[] = [];
  const createdFailedKeys: string[] = [];

  const uploadFileMock = jest.fn<
    Promise<{ key: string }>,
    [Express.Multer.File, string, string[]?, number?, string?]
  >((_file, folder, _allowedMimeTypes, _maxSizeBytes, trustedExtension) =>
    Promise.resolve({
      key: `${folder}/test-${new Types.ObjectId().toHexString()}${trustedExtension ?? '.pdf'}`,
    }),
  );

  const deleteFileMock = jest
    .fn<Promise<void>, [string, (string | null)?]>()
    .mockResolvedValue(undefined);

  const getSignedDownloadUrlMock = jest.fn<
    Promise<string>,
    [string, number?, (string | null)?]
  >((key) =>
    Promise.resolve(
      `https://signed.example.test/${encodeURIComponent(key)}?expires=300`,
    ),
  );

  const mockStorageService = {
    uploadFile: uploadFileMock,
    deleteFile: deleteFileMock,
    getSignedDownloadUrl: getSignedDownloadUrlMock,
  };

  let emp1Cookie!: string;
  let emp2Cookie!: string;
  let terminatedEmpCookie!: string;
  let manager1Cookie!: string;
  let manager2Cookie!: string;
  let hrApproverCookie!: string;
  let hrViewerCookie!: string;
  let noPermsCookie!: string;

  let emp1!: EmployeeDocument;
  let emp2!: EmployeeDocument;
  let terminatedEmp!: EmployeeDocument;
  let manager1!: EmployeeDocument;
  let manager2!: EmployeeDocument;
  let hrEmployee!: EmployeeDocument;

  let manager1UserId!: Types.ObjectId;
  let hrApproverUserId!: Types.ObjectId;

  const validPdfBuffer = Buffer.from('%PDF-1.4\n1 0 obj\n%%EOF\n', 'ascii');
  const todayStr = (timeZone = 'Asia/Kolkata'): string =>
    AttendanceCalculationUtil.getAttendanceDateString(new Date(), timeZone);
  const shiftCalendarDays = (baseYmd: string, deltaDays: number): string => {
    const [y, m, d] = baseYmd.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + deltaDays);
    return dt.toISOString().slice(0, 10);
  };

  beforeAll(async () => {
    const uri = resolveTestMongoUri();
    if (!uri) {
      throw new Error('Test MongoDB URI not configured in .env.test');
    }
    await assertMongoSrvReachable(uri);

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [configuration],
          envFilePath: '.env.test',
        }),
        MongooseModule.forRoot(uri, {
          serverSelectionTimeoutMS: 5000,
          connectTimeoutMS: 5000,
        }),
        RedisModule,
        StorageModule,
        AuthModule,
        AuthorizationModule,
        AuditLogsModule,
        BranchesModule,
        DepartmentsModule,
        DesignationsModule,
        EmployeesModule,
        AttendanceModule,
        LeavesModule,
        WorkSchedulesModule,
        PayrollPeriodsModule,
        PayrollConfigurationModule,
        ExpensesModule,
      ],
      providers: [
        Reflector,
        { provide: APP_GUARD, useExisting: JwtAuthGuard },
        { provide: APP_GUARD, useExisting: PermissionsGuard },
        { provide: APP_GUARD, useExisting: HrmsAccessGuard },
      ],
    })
      .overrideProvider(RedisService)
      .useValue({
        exists: jest.fn().mockResolvedValue(false),
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn().mockResolvedValue('OK'),
        del: jest.fn().mockResolvedValue(0),
      })
      .overrideProvider(StorageService)
      .useValue(mockStorageService)
      .compile();

    app = moduleRef.createNestApplication<INestApplication<App>>();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        exceptionFactory: (errors: ValidationError[]) =>
          new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Validation failed',
            HttpStatus.BAD_REQUEST,
            mapValidationErrors(errors),
          ),
      }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();

    connection = moduleRef.get<Connection>(getConnectionToken());
    assertTestDatabaseConnection(connection);

    models = {
      branchModel: moduleRef.get<Model<BranchDocument>>(
        getModelToken(Branch.name),
      ),
      shiftModel: moduleRef.get<Model<ShiftDocument>>(
        getModelToken(Shift.name),
      ),
      employeeModel: moduleRef.get<Model<EmployeeDocument>>(
        getModelToken(Employee.name),
      ),
      payrollPeriodModel: moduleRef.get<Model<PayrollPeriodDocument>>(
        getModelToken(PayrollPeriod.name),
      ),
      attendanceModel: moduleRef.get<Model<AttendanceDocument>>(
        getModelToken(Attendance.name),
      ),
      regularizationModel: moduleRef.get<
        Model<AttendanceRegularizationDocument>
      >(getModelToken(AttendanceRegularization.name)),
      leaveTypeModel: moduleRef.get<Model<LeaveTypeDocument>>(
        getModelToken(LeaveType.name),
      ),
      leaveRequestModel: moduleRef.get<Model<LeaveRequestDocument>>(
        getModelToken(LeaveRequest.name),
      ),
      holidayModel: moduleRef.get<Model<HolidayDocument>>(
        getModelToken(Holiday.name),
      ),
      weeklyOffModel: moduleRef.get<Model<WeeklyOffConfigDocument>>(
        getModelToken(WeeklyOffConfig.name),
      ),
      permissionModel: moduleRef.get<Model<PermissionDocument>>(
        getModelToken(Permission.name),
      ),
      roleModel: moduleRef.get<Model<RoleDocument>>(getModelToken(Role.name)),
      userModel: moduleRef.get<Model<UserDocument>>(getModelToken(User.name)),
      sessionModel: moduleRef.get<Model<SessionDocument>>(
        getModelToken(Session.name),
      ),
    };

    expenseModel = moduleRef.get<Model<ExpenseDocument>>(
      getModelToken(Expense.name),
    );
    auditLogModel = moduleRef.get<Model<AuditLogDocument>>(
      getModelToken(AuditLog.name),
    );
    failedStorageModel = moduleRef.get<Model<FailedStorageOperationDocument>>(
      getModelToken(FailedStorageOperation.name),
    );

    await expenseModel.syncIndexes();

    tracker = new TestCleanupTracker();
    factory = new PayrollAttendanceRealDbFactory(runTag, models, tracker);
    isConnected = true;

    const jwtService = new JwtService({
      secret: moduleRef.get(ConfigService).getOrThrow<string>('jwt.secret'),
      signOptions: { algorithm: 'HS256' },
    });

    const signCookie = async (
      userId: Types.ObjectId,
      sessionId: Types.ObjectId,
    ): Promise<string> =>
      `${ACCESS_TOKEN_COOKIE}=${await jwtService.signAsync({
        sub: userId.toHexString(),
        sid: sessionId.toHexString(),
        type: 'access',
      })}`;

    const branch = await factory.createBranch({ name: `HQ_${runTag}` });

    const employeePermKeys = [
      PermissionKeys.EXPENSES_VIEW_OWN,
      PermissionKeys.EXPENSES_CREATE,
      PermissionKeys.EXPENSES_EDIT,
      PermissionKeys.EXPENSES_DELETE,
    ];
    const managerPermKeys = [
      ...employeePermKeys,
      PermissionKeys.EXPENSES_MANAGER_APPROVE,
    ];
    const hrPermKeys = [
      ...employeePermKeys,
      PermissionKeys.EXPENSES_VIEW,
      PermissionKeys.EXPENSES_HR_APPROVE,
      PermissionKeys.EXPENSES_REIMBURSE,
    ];

    const mgr2Auth = await factory.createUserWithRole(managerPermKeys);
    manager2Cookie = await signCookie(mgr2Auth.user._id, mgr2Auth.session._id);
    manager2 = await factory.createEmployee({
      branchId: branch._id,
      userId: mgr2Auth.user._id,
      employmentStatus: EmploymentStatus.ACTIVE,
      dateOfJoining: new Date('2023-01-01T00:00:00.000Z'),
    });

    const mgr1Auth = await factory.createUserWithRole(managerPermKeys);
    manager1UserId = mgr1Auth.user._id;
    manager1Cookie = await signCookie(mgr1Auth.user._id, mgr1Auth.session._id);
    manager1 = await factory.createEmployee({
      branchId: branch._id,
      userId: mgr1Auth.user._id,
      reportingManagerId: manager2._id,
      employmentStatus: EmploymentStatus.ACTIVE,
      dateOfJoining: new Date('2023-01-01T00:00:00.000Z'),
    });

    const emp1Auth = await factory.createUserWithRole(employeePermKeys);
    emp1Cookie = await signCookie(emp1Auth.user._id, emp1Auth.session._id);
    emp1 = await factory.createEmployee({
      branchId: branch._id,
      userId: emp1Auth.user._id,
      reportingManagerId: manager1._id,
      employmentStatus: EmploymentStatus.ACTIVE,
      dateOfJoining: new Date('2024-06-01T00:00:00.000Z'),
    });

    const emp2Auth = await factory.createUserWithRole(employeePermKeys);
    emp2Cookie = await signCookie(emp2Auth.user._id, emp2Auth.session._id);
    emp2 = await factory.createEmployee({
      branchId: branch._id,
      userId: emp2Auth.user._id,
      reportingManagerId: manager2._id,
      employmentStatus: EmploymentStatus.ACTIVE,
      dateOfJoining: new Date('2024-06-01T00:00:00.000Z'),
    });

    const termAuth = await factory.createUserWithRole(employeePermKeys);
    terminatedEmpCookie = await signCookie(
      termAuth.user._id,
      termAuth.session._id,
    );
    terminatedEmp = await factory.createEmployee({
      branchId: branch._id,
      userId: termAuth.user._id,
      reportingManagerId: manager1._id,
      employmentStatus: EmploymentStatus.TERMINATED,
      dateOfJoining: new Date('2024-01-01T00:00:00.000Z'),
    });

    const hrAuth = await factory.createUserWithRole(hrPermKeys);
    hrApproverUserId = hrAuth.user._id;
    hrApproverCookie = await signCookie(hrAuth.user._id, hrAuth.session._id);
    hrEmployee = await factory.createEmployee({
      branchId: branch._id,
      userId: hrAuth.user._id,
      reportingManagerId: manager1._id,
      employmentStatus: EmploymentStatus.ACTIVE,
      dateOfJoining: new Date('2023-01-01T00:00:00.000Z'),
    });

    const hrViewOnlyAuth = await factory.createUserWithRole([
      PermissionKeys.EXPENSES_VIEW,
    ]);
    hrViewerCookie = await signCookie(
      hrViewOnlyAuth.user._id,
      hrViewOnlyAuth.session._id,
    );

    const noPermsAuth = await factory.createUserWithRole([
      PermissionKeys.EMPLOYEES_VIEW,
    ]);
    noPermsCookie = await signCookie(
      noPermsAuth.user._id,
      noPermsAuth.session._id,
    );

    createdUserIdsForAuditCleanup.push(
      mgr1Auth.user._id,
      mgr2Auth.user._id,
      emp1Auth.user._id,
      emp2Auth.user._id,
      termAuth.user._id,
      hrAuth.user._id,
      hrViewOnlyAuth.user._id,
      noPermsAuth.user._id,
    );
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterAll(async () => {
    try {
      if (isConnected && connection) {
        if (createdExpenseIds.length > 0) {
          await Promise.all([
            expenseModel.deleteMany({ _id: { $in: createdExpenseIds } }).exec(),
            auditLogModel
              .deleteMany({ targetId: { $in: createdExpenseIds } })
              .exec(),
          ]);
        }
        if (createdUserIdsForAuditCleanup.length > 0) {
          await auditLogModel
            .deleteMany({ actorId: { $in: createdUserIdsForAuditCleanup } })
            .exec();
        }
        if (createdFailedKeys.length > 0) {
          await failedStorageModel
            .deleteMany({ fileKey: { $in: createdFailedKeys } })
            .exec();
        }
        await tracker.cleanupAll(connection, models);
      }
    } finally {
      if (app) {
        await app.close();
      } else if (moduleRef) {
        await moduleRef.close();
      }
    }
  });

  it('verifies all expected Expense indexes exist on MongoDB collection', async () => {
    const indexes = await expenseModel.collection.indexes();
    const indexNames = indexes.map((idx) => idx.name);
    expect(indexNames).toEqual(
      expect.arrayContaining([
        'idx_expenses_emp_created',
        'idx_expenses_status_created',
        'idx_expenses_emp_status_created',
        'idx_expenses_deleted_date',
        'idx_expenses_deleted_created',
      ]),
    );
  });

  it('executes complete happy path: Submit (with PDF receipt) -> Manager Approve -> HR Approve -> HR Reimburse, audit logs, and secure receipt download', async () => {
    const server = app!.getHttpServer();

    // 1. Submit with multipart receipt
    const submitRes = await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', emp1Cookie)
      .field('title', `Travel Flight ${runTag}`)
      .field('category', ExpenseCategory.TRAVEL)
      .field('amount', '3250.75')
      .field('currency', 'INR')
      .field('expenseDate', todayStr())
      .field('description', 'Client onsite visit flight')
      .attach('receipt', validPdfBuffer, {
        filename: 'flight-ticket.pdf',
        contentType: 'application/pdf',
      })
      .expect(HttpStatus.CREATED);

    const submitBody = submitRes.body as ApiItemBody<ExpenseResponseDto>;
    const createdId = submitBody.data.id;
    createdExpenseIds.push(new Types.ObjectId(createdId));

    expect(submitBody.success).toBe(true);
    expect(submitBody.data.status).toBe(ExpenseStatus.PENDING_MANAGER_APPROVAL);
    expect(submitBody.data.amount).toBe('3250.75');
    expect(submitBody.data.receipt).toEqual(
      expect.objectContaining({
        fileName: 'flight-ticket.pdf',
        mimeType: 'application/pdf',
      }),
    );
    expect(submitBody.data.receipt).not.toHaveProperty('fileKey');

    // 2. Manager queue contains emp1 claim with batched employee & branch display context (and NOT emp2's claims)
    const mgrQueueRes = await request(server)
      .get('/api/v1/expenses/manager/pending')
      .set('Cookie', manager1Cookie)
      .query({ employeeId: emp1._id.toHexString() })
      .expect(HttpStatus.OK);
    const mgrQueueBody = mgrQueueRes.body as ApiListBody<ExpenseResponseDto>;
    const mgrQueuedClaim = mgrQueueBody.data.find(
      (item) => item.id === createdId,
    );
    expect(mgrQueuedClaim).toBeDefined();
    expect(mgrQueuedClaim).toMatchObject({
      id: createdId,
      employeeId: emp1._id.toHexString(),
      employeeCode: emp1.employeeCode,
      employeeName: `${emp1.firstName} ${emp1.lastName}`.trim(),
      branchId: emp1.branchId?.toHexString(),
      branchName: `HQ_${runTag}`,
    });

    // Tampered employeeId belonging to unrelated manager returns 403
    await request(server)
      .get('/api/v1/expenses/manager/pending')
      .set('Cookie', manager1Cookie)
      .query({ employeeId: emp2._id.toHexString() })
      .expect(HttpStatus.FORBIDDEN);

    // 3. Manager approves -> PENDING_HR_APPROVAL (backend-managed version, with enriched display fields)
    const mgrApproveRes = await request(server)
      .patch(`/api/v1/expenses/${createdId}/manager-approval`)
      .set('Cookie', manager1Cookie)
      .send({
        decision: ExpenseApprovalDecision.APPROVE,
        remarks: 'Verified travel itinerary',
      })
      .expect(HttpStatus.OK);
    const mgrApproveBody =
      mgrApproveRes.body as ApiItemBody<ExpenseResponseDto>;
    expect(mgrApproveBody.data.status).toBe(ExpenseStatus.PENDING_HR_APPROVAL);
    expect(mgrApproveBody.data.version).toBe(1);
    expect(mgrApproveBody.data.managerApproval?.actionBy).toBe(
      manager1UserId.toHexString(),
    );
    expect(mgrApproveBody.data).toMatchObject({
      employeeCode: emp1.employeeCode,
      employeeName: `${emp1.firstName} ${emp1.lastName}`.trim(),
      branchId: emp1.branchId?.toHexString(),
      branchName: `HQ_${runTag}`,
    });

    // 4. HR queue lists claim
    const hrQueueRes = await request(server)
      .get('/api/v1/expenses/hr/pending')
      .set('Cookie', hrApproverCookie)
      .query({ employeeId: emp1._id.toHexString() })
      .expect(HttpStatus.OK);
    const hrQueueBody = hrQueueRes.body as ApiListBody<ExpenseResponseDto>;
    expect(hrQueueBody.data.some((item) => item.id === createdId)).toBe(true);

    // 5. HR approves -> APPROVED
    const hrApproveRes = await request(server)
      .patch(`/api/v1/expenses/${createdId}/hr-approval`)
      .set('Cookie', hrApproverCookie)
      .send({
        decision: ExpenseApprovalDecision.APPROVE,
        remarks: 'Approved under travel policy',
      })
      .expect(HttpStatus.OK);
    const hrApproveBody = hrApproveRes.body as ApiItemBody<ExpenseResponseDto>;
    expect(hrApproveBody.data.status).toBe(ExpenseStatus.APPROVED);
    expect(hrApproveBody.data.version).toBe(2);
    expect(hrApproveBody.data.hrApproval?.actionBy).toBe(
      hrApproverUserId.toHexString(),
    );

    // 6. HR reimburses -> PAID (exact full amount + required reimbursementDate & paymentReference)
    const reimburseRes = await request(server)
      .patch(`/api/v1/expenses/${createdId}/reimbursement`)
      .set('Cookie', hrApproverCookie)
      .send({
        paidAmount: 3250.75,
        reimbursementDate: todayStr(),
        paymentReference: `UTR-${runTag}-01`,
        remarks: 'Settled via NEFT',
      })
      .expect(HttpStatus.OK);
    const reimburseBody = reimburseRes.body as ApiItemBody<ExpenseResponseDto>;
    expect(reimburseBody.data.status).toBe(ExpenseStatus.PAID);
    expect(reimburseBody.data.version).toBe(3);
    expect(reimburseBody.data.reimbursement).toEqual(
      expect.objectContaining({
        reimbursedBy: hrApproverUserId.toHexString(),
        paidAmount: '3250.75',
        paymentReference: `UTR-${runTag}-01`,
      }),
    );

    // Duplicate reimbursement request after PAID must fail with 409 CONFLICT
    await request(server)
      .patch(`/api/v1/expenses/${createdId}/reimbursement`)
      .set('Cookie', hrApproverCookie)
      .send({
        paidAmount: 3250.75,
        reimbursementDate: todayStr(),
        paymentReference: `UTR-${runTag}-DUP`,
      })
      .expect(HttpStatus.CONFLICT);

    // 7. Signed receipt download allowed for owner & HR, denied for unrelated employee
    const receiptRes = await request(server)
      .get(`/api/v1/expenses/${createdId}/receipt`)
      .set('Cookie', emp1Cookie)
      .expect(HttpStatus.OK);
    const receiptBody = receiptRes.body as ApiItemBody<{ url: string }>;
    expect(receiptBody.data.url).toContain('https://signed.example.test/');

    await request(server)
      .get(`/api/v1/expenses/${createdId}/receipt`)
      .set('Cookie', emp2Cookie)
      .expect(HttpStatus.FORBIDDEN);

    // 8. Verify complete immutable audit trail in MongoDB
    const audits = await auditLogModel
      .find({ targetId: new Types.ObjectId(createdId) })
      .sort({ createdAt: 1 })
      .lean()
      .exec();
    expect(audits.map((a) => a.action)).toEqual([
      AuditAction.EXPENSE_SUBMITTED,
      AuditAction.EXPENSE_MANAGER_APPROVED,
      AuditAction.EXPENSE_HR_APPROVED,
      AuditAction.EXPENSE_REIMBURSED,
    ]);
  });

  it('enforces authentication (401), RBAC permissions (403), DTO whitelist, validation rules, and terminated employee blocks', async () => {
    const server = app!.getHttpServer();

    await request(server)
      .get('/api/v1/expenses/my')
      .expect(HttpStatus.UNAUTHORIZED);

    await request(server)
      .get('/api/v1/expenses')
      .set('Cookie', noPermsCookie)
      .expect(HttpStatus.FORBIDDEN);

    await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', noPermsCookie)
      .send({
        title: 'No permission claim',
        category: ExpenseCategory.MEALS,
        amount: 100,
        expenseDate: todayStr(),
      })
      .expect(HttpStatus.FORBIDDEN);

    // Client-supplied internal status/employeeId rejected by whitelist pipe
    await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', emp1Cookie)
      .send({
        title: 'Tampered claim',
        category: ExpenseCategory.MEALS,
        amount: 100,
        expenseDate: todayStr(),
        status: ExpenseStatus.PAID,
        employeeId: emp2._id.toHexString(),
      })
      .expect(HttpStatus.BAD_REQUEST);

    // Terminated employee blocked
    expect(terminatedEmp.employmentStatus).toBe(EmploymentStatus.TERMINATED);
    await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', terminatedEmpCookie)
      .send({
        title: 'Terminated emp claim',
        category: ExpenseCategory.MEALS,
        amount: 100,
        expenseDate: todayStr(),
      })
      .expect(HttpStatus.FORBIDDEN);

    // Pre-joining date blocked (emp1 joined 2024-06-01)
    await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', emp1Cookie)
      .send({
        title: 'Old claim',
        category: ExpenseCategory.MEALS,
        amount: 100,
        expenseDate: '2024-05-15',
      })
      .expect(HttpStatus.BAD_REQUEST);

    // Spoofed PDF magic bytes rejected
    await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', emp1Cookie)
      .field('title', `Bad Magic ${runTag}`)
      .field('category', ExpenseCategory.OFFICE_SUPPLIES)
      .field('amount', '250')
      .field('expenseDate', todayStr())
      .attach('receipt', Buffer.from('NOT-A-PDF-HEADER'), {
        filename: 'fake.pdf',
        contentType: 'application/pdf',
      })
      .expect(HttpStatus.BAD_REQUEST);
    expect(mockStorageService.uploadFile).not.toHaveBeenCalled();
  });

  it('allows employee edit/cancel while PENDING_MANAGER_APPROVAL and locks both once approved by manager', async () => {
    const server = app!.getHttpServer();

    const createRes = await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', emp1Cookie)
      .send({
        title: `Hotel Stay ${runTag}`,
        category: ExpenseCategory.ACCOMMODATION,
        amount: 2000,
        expenseDate: todayStr(),
      })
      .expect(HttpStatus.CREATED);
    const id = (createRes.body as ApiItemBody<ExpenseResponseDto>).data.id;
    createdExpenseIds.push(new Types.ObjectId(id));

    // Edit while pending
    const editRes = await request(server)
      .patch(`/api/v1/expenses/my/${id}`)
      .set('Cookie', emp1Cookie)
      .send({ amount: 2200.5, title: `Hotel Stay Updated ${runTag}` })
      .expect(HttpStatus.OK);
    expect((editRes.body as ApiItemBody<ExpenseResponseDto>).data.amount).toBe(
      '2200.50',
    );

    // Other employee cannot view or edit
    await request(server)
      .get(`/api/v1/expenses/my/${id}`)
      .set('Cookie', emp2Cookie)
      .expect(HttpStatus.FORBIDDEN);
    await request(server)
      .patch(`/api/v1/expenses/my/${id}`)
      .set('Cookie', emp2Cookie)
      .send({ title: 'Cross tenant hijack' })
      .expect(HttpStatus.FORBIDDEN);

    // Manager approves -> moves to PENDING_HR_APPROVAL
    await request(server)
      .patch(`/api/v1/expenses/${id}/manager-approval`)
      .set('Cookie', manager1Cookie)
      .send({ decision: ExpenseApprovalDecision.APPROVE })
      .expect(HttpStatus.OK);

    // Edit and cancel now blocked with 409 CONFLICT
    await request(server)
      .patch(`/api/v1/expenses/my/${id}`)
      .set('Cookie', emp1Cookie)
      .send({ title: 'After approval edit' })
      .expect(HttpStatus.CONFLICT);
    await request(server)
      .delete(`/api/v1/expenses/my/${id}`)
      .set('Cookie', emp1Cookie)
      .expect(HttpStatus.CONFLICT);

    // Separate pending claim can be soft-deleted/cancelled cleanly
    const cancelCreateRes = await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', emp1Cookie)
      .send({
        title: `Cancelable Claim ${runTag}`,
        category: ExpenseCategory.COMMUNICATION,
        amount: 499,
        expenseDate: todayStr(),
      })
      .expect(HttpStatus.CREATED);
    const cancelId = (cancelCreateRes.body as ApiItemBody<ExpenseResponseDto>)
      .data.id;
    createdExpenseIds.push(new Types.ObjectId(cancelId));

    await request(server)
      .delete(`/api/v1/expenses/my/${cancelId}`)
      .set('Cookie', emp1Cookie)
      .expect(HttpStatus.OK);

    await request(server)
      .get(`/api/v1/expenses/my/${cancelId}`)
      .set('Cookie', emp1Cookie)
      .expect(HttpStatus.NOT_FOUND);
  });

  it('enforces self-action blocks, manager reassignment revocation, rejection rules, and reimbursement amount caps', async () => {
    const server = app!.getHttpServer();

    // Manager1 submits their own claim (reports to manager2) -> cannot self-approve even with MANAGER_APPROVE perm
    const mgrOwnRes = await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', manager1Cookie)
      .send({
        title: `Manager Own Claim ${runTag}`,
        category: ExpenseCategory.TRAINING,
        amount: 1500,
        expenseDate: todayStr(),
      })
      .expect(HttpStatus.CREATED);
    const mgrOwnId = (mgrOwnRes.body as ApiItemBody<ExpenseResponseDto>).data
      .id;
    createdExpenseIds.push(new Types.ObjectId(mgrOwnId));

    await request(server)
      .patch(`/api/v1/expenses/${mgrOwnId}/manager-approval`)
      .set('Cookie', manager1Cookie)
      .send({ decision: ExpenseApprovalDecision.APPROVE })
      .expect(HttpStatus.FORBIDDEN);

    // HR employee submits own claim, manager1 approves, then HR employee cannot self-approve at HR stage
    const hrOwnRes = await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', hrApproverCookie)
      .send({
        title: `HR Own Claim ${runTag}`,
        category: ExpenseCategory.MEDICAL,
        amount: 900,
        expenseDate: todayStr(),
      })
      .expect(HttpStatus.CREATED);
    const hrOwnId = (hrOwnRes.body as ApiItemBody<ExpenseResponseDto>).data.id;
    createdExpenseIds.push(new Types.ObjectId(hrOwnId));
    expect(hrEmployee.reportingManagerId?.equals(manager1._id)).toBe(true);

    await request(server)
      .patch(`/api/v1/expenses/${hrOwnId}/manager-approval`)
      .set('Cookie', manager1Cookie)
      .send({ decision: ExpenseApprovalDecision.APPROVE })
      .expect(HttpStatus.OK);

    await request(server)
      .patch(`/api/v1/expenses/${hrOwnId}/hr-approval`)
      .set('Cookie', hrApproverCookie)
      .send({ decision: ExpenseApprovalDecision.APPROVE })
      .expect(HttpStatus.FORBIDDEN);

    // Emp1 submits a claim, unrelated manager2 is blocked, then emp1 is reassigned to manager2 -> manager1 loses authority immediately!
    const reassignRes = await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', emp1Cookie)
      .send({
        title: `Reassignment Test ${runTag}`,
        category: ExpenseCategory.MEALS,
        amount: 600,
        expenseDate: todayStr(),
      })
      .expect(HttpStatus.CREATED);
    const reassignId = (reassignRes.body as ApiItemBody<ExpenseResponseDto>)
      .data.id;
    createdExpenseIds.push(new Types.ObjectId(reassignId));

    // Skip manager -> HR approve blocked (409)
    await request(server)
      .patch(`/api/v1/expenses/${reassignId}/hr-approval`)
      .set('Cookie', hrApproverCookie)
      .send({ decision: ExpenseApprovalDecision.APPROVE })
      .expect(HttpStatus.CONFLICT);

    // Unrelated manager2 blocked (403)
    await request(server)
      .patch(`/api/v1/expenses/${reassignId}/manager-approval`)
      .set('Cookie', manager2Cookie)
      .send({ decision: ExpenseApprovalDecision.APPROVE })
      .expect(HttpStatus.FORBIDDEN);

    // Reassign emp1 -> manager2 in MongoDB, then restore in finally
    await models.employeeModel
      .updateOne(
        { _id: emp1._id },
        { $set: { reportingManagerId: manager2._id } },
      )
      .exec();
    try {
      // Former manager1 loses approval & read access
      await request(server)
        .patch(`/api/v1/expenses/${reassignId}/manager-approval`)
        .set('Cookie', manager1Cookie)
        .send({ decision: ExpenseApprovalDecision.APPROVE })
        .expect(HttpStatus.FORBIDDEN);

      // New manager2 rejects cleanly
      const rejRes = await request(server)
        .patch(`/api/v1/expenses/${reassignId}/manager-approval`)
        .set('Cookie', manager2Cookie)
        .send({
          decision: ExpenseApprovalDecision.REJECT,
          reason: 'Out of policy meal threshold',
        })
        .expect(HttpStatus.OK);
      const rejBody = rejRes.body as ApiItemBody<ExpenseResponseDto>;
      expect(rejBody.data.status).toBe(ExpenseStatus.REJECTED);
      expect(rejBody.data.rejection?.stage).toBe('MANAGER');

      // Cannot HR-approve or reimburse a rejected claim
      await request(server)
        .patch(`/api/v1/expenses/${reassignId}/hr-approval`)
        .set('Cookie', hrApproverCookie)
        .send({ decision: ExpenseApprovalDecision.APPROVE })
        .expect(HttpStatus.CONFLICT);
    } finally {
      await models.employeeModel
        .updateOne(
          { _id: emp1._id },
          { $set: { reportingManagerId: manager1._id } },
        )
        .exec();
    }

    // Reimbursement requires valid date, paymentReference, and exact approved amount (no partial or excess)
    const capRes = await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', emp1Cookie)
      .send({
        title: `Reimburse Exact ${runTag}`,
        category: ExpenseCategory.OTHER,
        amount: 500.25,
        expenseDate: todayStr(),
      })
      .expect(HttpStatus.CREATED);
    const capId = (capRes.body as ApiItemBody<ExpenseResponseDto>).data.id;
    createdExpenseIds.push(new Types.ObjectId(capId));

    await request(server)
      .patch(`/api/v1/expenses/${capId}/manager-approval`)
      .set('Cookie', manager1Cookie)
      .send({ decision: ExpenseApprovalDecision.APPROVE })
      .expect(HttpStatus.OK);

    await request(server)
      .patch(`/api/v1/expenses/${capId}/hr-approval`)
      .set('Cookie', hrApproverCookie)
      .send({ decision: ExpenseApprovalDecision.APPROVE })
      .expect(HttpStatus.OK);

    // Missing reimbursementDate -> 400
    await request(server)
      .patch(`/api/v1/expenses/${capId}/reimbursement`)
      .set('Cookie', hrApproverCookie)
      .send({
        paidAmount: 500.25,
        paymentReference: `UTR-${runTag}-MISS-DATE`,
      })
      .expect(HttpStatus.BAD_REQUEST);

    // Blank / missing paymentReference -> 400
    await request(server)
      .patch(`/api/v1/expenses/${capId}/reimbursement`)
      .set('Cookie', hrApproverCookie)
      .send({
        paidAmount: 500.25,
        reimbursementDate: todayStr(),
        paymentReference: '   ',
      })
      .expect(HttpStatus.BAD_REQUEST);

    // Lower (partial) amount rejected -> 400
    await request(server)
      .patch(`/api/v1/expenses/${capId}/reimbursement`)
      .set('Cookie', hrApproverCookie)
      .send({
        paidAmount: 500.24,
        reimbursementDate: todayStr(),
        paymentReference: `UTR-${runTag}-LOW`,
      })
      .expect(HttpStatus.BAD_REQUEST);

    // Higher amount rejected -> 400
    await request(server)
      .patch(`/api/v1/expenses/${capId}/reimbursement`)
      .set('Cookie', hrApproverCookie)
      .send({
        paidAmount: 500.26,
        reimbursementDate: todayStr(),
        paymentReference: `UTR-${runTag}-HIGH`,
      })
      .expect(HttpStatus.BAD_REQUEST);

    // Exact amount succeeds -> 200 PAID
    const exactPaidRes = await request(server)
      .patch(`/api/v1/expenses/${capId}/reimbursement`)
      .set('Cookie', hrApproverCookie)
      .send({
        paidAmount: 500.25,
        reimbursementDate: todayStr(),
        paymentReference: `UTR-${runTag}-EXACT`,
      })
      .expect(HttpStatus.OK);
    const exactPaidBody = exactPaidRes.body as ApiItemBody<ExpenseResponseDto>;
    expect(exactPaidBody.data.status).toBe(ExpenseStatus.PAID);
    expect(exactPaidBody.data.reimbursement?.paidAmount).toBe('500.25');

    // Duplicate reimbursement blocked -> 409 CONFLICT
    await request(server)
      .patch(`/api/v1/expenses/${capId}/reimbursement`)
      .set('Cookie', hrApproverCookie)
      .send({
        paidAmount: 500.25,
        reimbursementDate: todayStr(),
        paymentReference: `UTR-${runTag}-DUP-2`,
      })
      .expect(HttpStatus.CONFLICT);

    const exactReimburseAudits = await auditLogModel
      .countDocuments({
        targetId: new Types.ObjectId(capId),
        action: AuditAction.EXPENSE_REIMBURSED,
      })
      .exec();
    expect(exactReimburseAudits).toBe(1);

    // HR viewer can list and inspect claims via general GET endpoints
    const hrListRes = await request(server)
      .get('/api/v1/expenses')
      .set('Cookie', hrViewerCookie)
      .query({
        employeeId: emp1._id.toHexString(),
        search: `Reimburse Exact ${runTag}`,
      })
      .expect(HttpStatus.OK);
    const hrListBody = hrListRes.body as ApiListBody<ExpenseResponseDto>;
    expect(hrListBody.data.length).toBeGreaterThanOrEqual(1);
    expect(hrListBody.data.some((d) => d.id === capId)).toBe(true);
  });

  it('records FailedStorageOperation outbox entry when transaction aborts after upload and compensating S3 delete fails', async () => {
    const server = app!.getHttpServer();
    const saveSpy = jest
      .spyOn(expenseModel.prototype, 'save')
      .mockRejectedValueOnce(new Error('Simulated DB transaction failure'));
    deleteFileMock.mockRejectedValueOnce(
      new Error('Simulated S3 delete failure'),
    );

    try {
      const res = await request(server)
        .post('/api/v1/expenses')
        .set('Cookie', emp1Cookie)
        .field('title', `Comp Outbox ${runTag}`)
        .field('category', ExpenseCategory.TRAVEL)
        .field('amount', '199.00')
        .field('expenseDate', todayStr())
        .attach('receipt', validPdfBuffer, {
          filename: 'comp-test.pdf',
          contentType: 'application/pdf',
        })
        .expect(HttpStatus.INTERNAL_SERVER_ERROR);

      expect((res.body as { success: boolean }).success).toBe(false);
      expect(uploadFileMock).toHaveBeenCalledTimes(1);
      expect(deleteFileMock).toHaveBeenCalledTimes(1);

      const deletedKey = deleteFileMock.mock.calls[0]?.[0];
      if (!deletedKey) {
        throw new Error('Expected deletedKey to be recorded');
      }
      createdFailedKeys.push(deletedKey);

      const outboxEntry = await failedStorageModel
        .findOne({ fileKey: deletedKey })
        .lean()
        .exec();
      expect(outboxEntry).toBeTruthy();
      expect(outboxEntry?.operation).toBe(StorageOperationType.DELETE);
      expect(outboxEntry?.status).toBe(FailedStorageStatus.PENDING);
      expect(outboxEntry?.lastError).toContain('Simulated S3 delete failure');
    } finally {
      saveSpy.mockRestore();
    }
  });

  it('handles concurrent manager approval, HR approval, and reimbursement atomically (1 succeeds, 1 receives 409 CONFLICT)', async () => {
    const server = app!.getHttpServer();

    const createRes = await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', emp1Cookie)
      .send({
        title: `Race Condition Claim ${runTag}`,
        category: ExpenseCategory.TRAVEL,
        amount: 1000,
        expenseDate: todayStr(),
      })
      .expect(HttpStatus.CREATED);
    const id = (createRes.body as ApiItemBody<ExpenseResponseDto>).data.id;
    createdExpenseIds.push(new Types.ObjectId(id));

    // Concurrent manager approvals
    const [m1, m2] = await Promise.all([
      request(server)
        .patch(`/api/v1/expenses/${id}/manager-approval`)
        .set('Cookie', manager1Cookie)
        .send({ decision: ExpenseApprovalDecision.APPROVE }),
      request(server)
        .patch(`/api/v1/expenses/${id}/manager-approval`)
        .set('Cookie', manager1Cookie)
        .send({ decision: ExpenseApprovalDecision.APPROVE }),
    ]);
    const managerStatuses = [m1.status, m2.status].sort((a, b) => a - b);
    expect(managerStatuses).toEqual([HttpStatus.OK, HttpStatus.CONFLICT]);

    // Concurrent HR approvals
    const [h1, h2] = await Promise.all([
      request(server)
        .patch(`/api/v1/expenses/${id}/hr-approval`)
        .set('Cookie', hrApproverCookie)
        .send({ decision: ExpenseApprovalDecision.APPROVE }),
      request(server)
        .patch(`/api/v1/expenses/${id}/hr-approval`)
        .set('Cookie', hrApproverCookie)
        .send({ decision: ExpenseApprovalDecision.APPROVE }),
    ]);
    const hrStatuses = [h1.status, h2.status].sort((a, b) => a - b);
    expect(hrStatuses).toEqual([HttpStatus.OK, HttpStatus.CONFLICT]);

    // Concurrent reimbursements
    const [r1, r2] = await Promise.all([
      request(server)
        .patch(`/api/v1/expenses/${id}/reimbursement`)
        .set('Cookie', hrApproverCookie)
        .send({
          paidAmount: 1000,
          reimbursementDate: todayStr(),
          paymentReference: `RACE-${runTag}-1`,
        }),
      request(server)
        .patch(`/api/v1/expenses/${id}/reimbursement`)
        .set('Cookie', hrApproverCookie)
        .send({
          paidAmount: 1000,
          reimbursementDate: todayStr(),
          paymentReference: `RACE-${runTag}-2`,
        }),
    ]);
    const reimburseStatuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(reimburseStatuses).toEqual([HttpStatus.OK, HttpStatus.CONFLICT]);

    const raceReimburseAudits = await auditLogModel
      .countDocuments({
        targetId: new Types.ObjectId(id),
        action: AuditAction.EXPENSE_REIMBURSED,
      })
      .exec();
    expect(raceReimburseAudits).toBe(1);

    // Concurrent pending claim edits (no client version) -> 1 succeeds, 1 gets 409, and __v increments once
    const editRaceCreate = await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', emp1Cookie)
      .send({
        title: `Concurrent Edit Claim ${runTag}`,
        category: ExpenseCategory.MEALS,
        amount: 500,
        expenseDate: todayStr(),
      })
      .expect(HttpStatus.CREATED);
    const editRaceId = (editRaceCreate.body as ApiItemBody<ExpenseResponseDto>)
      .data.id;
    createdExpenseIds.push(new Types.ObjectId(editRaceId));

    // Client-supplied version must be rejected by strict ValidationPipe
    await request(server)
      .patch(`/api/v1/expenses/my/${editRaceId}`)
      .set('Cookie', emp1Cookie)
      .send({ title: 'With Version', version: 0 })
      .expect(HttpStatus.BAD_REQUEST);

    const [e1, e2] = await Promise.all([
      request(server)
        .patch(`/api/v1/expenses/my/${editRaceId}`)
        .set('Cookie', emp1Cookie)
        .send({ title: `Concurrent Edit A ${runTag}` }),
      request(server)
        .patch(`/api/v1/expenses/my/${editRaceId}`)
        .set('Cookie', emp1Cookie)
        .send({ title: `Concurrent Edit B ${runTag}` }),
    ]);
    const editStatuses = [e1.status, e2.status].sort((a, b) => a - b);
    expect(editStatuses).toEqual([HttpStatus.OK, HttpStatus.CONFLICT]);

    const afterEditDoc = await expenseModel.findById(editRaceId).lean().exec();
    expect(afterEditDoc?.__v).toBe(1);
    const editAudits = await auditLogModel
      .countDocuments({
        targetId: new Types.ObjectId(editRaceId),
        action: AuditAction.EXPENSE_UPDATED,
      })
      .exec();
    expect(editAudits).toBe(1);
  });

  it('enforces expense date business rules across Create & Update (today/yesterday/90d allowed; tomorrow/91d/pre-joining/invalid/impossible rejected; New York TZ)', async () => {
    const server = app!.getHttpServer();
    const istToday = todayStr('Asia/Kolkata');
    const istYesterday = shiftCalendarDays(istToday, -1);
    const istTomorrow = shiftCalendarDays(istToday, 1);
    const ist90DaysAgo = shiftCalendarDays(istToday, -90);
    const ist91DaysAgo = shiftCalendarDays(istToday, -91);

    // 1. Today, Yesterday, and Exactly 90 days ago -> Allowed on Create
    for (const allowedDate of [istToday, istYesterday, ist90DaysAgo]) {
      const okRes = await request(server)
        .post('/api/v1/expenses')
        .set('Cookie', emp1Cookie)
        .send({
          title: `Valid Date ${allowedDate} ${runTag}`,
          category: ExpenseCategory.MEALS,
          amount: 120,
          expenseDate: allowedDate,
        })
        .expect(HttpStatus.CREATED);
      const okBody = okRes.body as ApiItemBody<ExpenseResponseDto>;
      createdExpenseIds.push(new Types.ObjectId(okBody.data.id));
      expect(okBody.data.expenseDate).toBe(allowedDate);
    }

    // 2. Tomorrow rejected on Create (400)
    await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', emp1Cookie)
      .send({
        title: `Tomorrow Rejected ${runTag}`,
        category: ExpenseCategory.MEALS,
        amount: 120,
        expenseDate: istTomorrow,
      })
      .expect(HttpStatus.BAD_REQUEST);

    // 3. 91 days ago rejected on Create (400)
    await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', emp1Cookie)
      .send({
        title: `91 Days Rejected ${runTag}`,
        category: ExpenseCategory.MEALS,
        amount: 120,
        expenseDate: ist91DaysAgo,
      })
      .expect(HttpStatus.BAD_REQUEST);

    // 4. Invalid format & timestamps & impossible calendar date rejected (400)
    for (const invalidDate of [
      '2026/11/28',
      '2026-11-28T10:00:00Z',
      '2026-02-30',
    ]) {
      await request(server)
        .post('/api/v1/expenses')
        .set('Cookie', emp1Cookie)
        .send({
          title: `Bad Date ${runTag}`,
          category: ExpenseCategory.MEALS,
          amount: 120,
          expenseDate: invalidDate,
        })
        .expect(HttpStatus.BAD_REQUEST);
    }

    // 5. Update API enforces identical rules (today/90d allowed; tomorrow/91d/invalid/impossible rejected)
    const editTargetRes = await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', emp1Cookie)
      .send({
        title: `Update Date Target ${runTag}`,
        category: ExpenseCategory.TRAVEL,
        amount: 300,
        expenseDate: istToday,
      })
      .expect(HttpStatus.CREATED);
    const editId = (editTargetRes.body as ApiItemBody<ExpenseResponseDto>).data
      .id;
    createdExpenseIds.push(new Types.ObjectId(editId));

    const updated90Res = await request(server)
      .patch(`/api/v1/expenses/my/${editId}`)
      .set('Cookie', emp1Cookie)
      .send({ expenseDate: ist90DaysAgo })
      .expect(HttpStatus.OK);
    expect(
      (updated90Res.body as ApiItemBody<ExpenseResponseDto>).data.expenseDate,
    ).toBe(ist90DaysAgo);

    for (const badUpdateDate of [
      istTomorrow,
      ist91DaysAgo,
      '2026-11-28T00:00:00Z',
      '2026-02-30',
    ]) {
      await request(server)
        .patch(`/api/v1/expenses/my/${editId}`)
        .set('Cookie', emp1Cookie)
        .send({ expenseDate: badUpdateDate })
        .expect(HttpStatus.BAD_REQUEST);
    }

    // 6. Date earlier than employee.dateOfJoining (within 90 days) still rejected on Create & Update
    const branch = emp1.branchId;
    const recentJoiningDate = shiftCalendarDays(istToday, -5);
    const recentEmpAuth = await factory.createUserWithRole([
      PermissionKeys.EXPENSES_CREATE,
      PermissionKeys.EXPENSES_EDIT,
      PermissionKeys.EXPENSES_VIEW_OWN,
    ]);
    createdUserIdsForAuditCleanup.push(recentEmpAuth.user._id);
    const recentJwt = new JwtService({
      secret: moduleRef!.get(ConfigService).getOrThrow<string>('jwt.secret'),
      signOptions: { algorithm: 'HS256' },
    });
    const recentCookie = `${ACCESS_TOKEN_COOKIE}=${await recentJwt.signAsync({
      sub: recentEmpAuth.user._id.toHexString(),
      sid: recentEmpAuth.session._id.toHexString(),
      type: 'access',
    })}`;
    await factory.createEmployee({
      branchId: branch,
      userId: recentEmpAuth.user._id,
      reportingManagerId: manager1._id,
      employmentStatus: EmploymentStatus.ACTIVE,
      dateOfJoining: new Date(`${recentJoiningDate}T00:00:00.000Z`),
    });

    await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', recentCookie)
      .send({
        title: `Before Joining Within 90d ${runTag}`,
        category: ExpenseCategory.MEALS,
        amount: 50,
        expenseDate: shiftCalendarDays(istToday, -10),
      })
      .expect(HttpStatus.BAD_REQUEST);

    // 7. Negative-UTC branch (America/New_York): allows NY today, rejects NY tomorrow
    const nyBranch = await factory.createBranch({
      name: `NY_${runTag}`,
      timezone: 'America/New_York',
    });
    const nyAuth = await factory.createUserWithRole([
      PermissionKeys.EXPENSES_CREATE,
      PermissionKeys.EXPENSES_VIEW_OWN,
    ]);
    createdUserIdsForAuditCleanup.push(nyAuth.user._id);
    const nyCookie = `${ACCESS_TOKEN_COOKIE}=${await recentJwt.signAsync({
      sub: nyAuth.user._id.toHexString(),
      sid: nyAuth.session._id.toHexString(),
      type: 'access',
    })}`;
    await factory.createEmployee({
      branchId: nyBranch._id,
      userId: nyAuth.user._id,
      reportingManagerId: manager1._id,
      employmentStatus: EmploymentStatus.ACTIVE,
      dateOfJoining: new Date('2024-01-01T00:00:00.000Z'),
    });

    const nyToday = todayStr('America/New_York');
    const nyTomorrow = shiftCalendarDays(nyToday, 1);

    const nyCreateRes = await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', nyCookie)
      .send({
        title: `NY Today ${runTag}`,
        category: ExpenseCategory.TRAVEL,
        amount: 85,
        expenseDate: nyToday,
      })
      .expect(HttpStatus.CREATED);
    createdExpenseIds.push(
      new Types.ObjectId(
        (nyCreateRes.body as ApiItemBody<ExpenseResponseDto>).data.id,
      ),
    );

    await request(server)
      .post('/api/v1/expenses')
      .set('Cookie', nyCookie)
      .send({
        title: `NY Tomorrow ${runTag}`,
        category: ExpenseCategory.TRAVEL,
        amount: 85,
        expenseDate: nyTomorrow,
      })
      .expect(HttpStatus.BAD_REQUEST);
  });

  describe('P0 Security & Business-Rule Integration Cases (7.1 - 7.8)', () => {
    const validBasePayload = () => ({
      title: `P0 Expense ${runTag}`,
      category: ExpenseCategory.TRAVEL,
      amount: 550.25,
      currency: 'INR',
      expenseDate: todayStr(),
      description: 'Client travel reimbursement test',
    });

    it('7.1 Missing JWT: rejects unauthenticated POST /api/v1/expenses with 401 and creates no DB record', async () => {
      const server = app!.getHttpServer();
      const markerTitle = `P0_NO_JWT_${runTag}`;

      await request(server)
        .post('/api/v1/expenses')
        .send({ ...validBasePayload(), title: markerTitle })
        .expect(HttpStatus.UNAUTHORIZED);

      const persisted = await expenseModel
        .countDocuments({ title: markerTitle })
        .exec();
      expect(persisted).toBe(0);
    });

    it('7.2 Missing Permission: rejects authenticated employee lacking expenses.create with 403 and creates no DB record', async () => {
      const server = app!.getHttpServer();
      const auth = await factory.createUserWithRole([
        PermissionKeys.EXPENSES_VIEW_OWN,
      ]);
      createdUserIdsForAuditCleanup.push(auth.user._id);
      const emp = await factory.createEmployee({
        branchId: emp1.branchId,
        userId: auth.user._id,
        reportingManagerId: manager1._id,
        employmentStatus: EmploymentStatus.ACTIVE,
        dateOfJoining: new Date('2024-01-01T00:00:00.000Z'),
      });
      const jwtService = new JwtService({
        secret: moduleRef!.get(ConfigService).getOrThrow<string>('jwt.secret'),
        signOptions: { algorithm: 'HS256' },
      });
      const cookie = `${ACCESS_TOKEN_COOKIE}=${await jwtService.signAsync({
        sub: auth.user._id.toHexString(),
        sid: auth.session._id.toHexString(),
        type: 'access',
      })}`;
      const markerTitle = `P0_NO_CREATE_PERM_${runTag}`;

      await request(server)
        .post('/api/v1/expenses')
        .set('Cookie', cookie)
        .send({ ...validBasePayload(), title: markerTitle })
        .expect(HttpStatus.FORBIDDEN);

      const persisted = await expenseModel
        .countDocuments({ employeeId: emp._id, title: markerTitle })
        .exec();
      expect(persisted).toBe(0);
    });

    it('7.3 - 7.6 Whitelist Anti-Tampering: rejects client-supplied employeeId, status, managerApproval, and reimbursement with 400 and creates no DB records', async () => {
      const server = app!.getHttpServer();

      const tamperedCases: Array<{
        label: string;
        extra: Record<string, unknown>;
      }> = [
        {
          label: 'client employeeId',
          extra: { employeeId: emp2._id.toHexString() },
        },
        {
          label: 'client status',
          extra: { status: ExpenseStatus.APPROVED },
        },
        {
          label: 'forged managerApproval',
          extra: {
            managerApproval: {
              actionBy: manager1UserId.toHexString(),
              actionAt: new Date().toISOString(),
              remarks: 'Forged manager approval',
            },
          },
        },
        {
          label: 'forged reimbursement',
          extra: {
            reimbursement: {
              reimbursedBy: hrApproverUserId.toHexString(),
              reimbursementDate: todayStr(),
              paidAmount: 550.25,
              paymentReference: 'FORGED-UTR-1',
            },
          },
        },
      ];

      for (const tc of tamperedCases) {
        const markerTitle = `P0_TAMPER_${tc.label.replace(/\s+/g, '_')}_${runTag}`;
        await request(server)
          .post('/api/v1/expenses')
          .set('Cookie', emp1Cookie)
          .send({
            ...validBasePayload(),
            title: markerTitle,
            ...tc.extra,
          })
          .expect(HttpStatus.BAD_REQUEST);

        const count = await expenseModel
          .countDocuments({ title: markerTitle })
          .exec();
        expect(count).toBe(0);
      }
    });

    it('7.7 Resigned / Terminated Employee: rejects creation with 403 for both statuses and creates no DB records', async () => {
      const server = app!.getHttpServer();
      const resignedAuth = await factory.createUserWithRole([
        PermissionKeys.EXPENSES_VIEW_OWN,
        PermissionKeys.EXPENSES_CREATE,
      ]);
      createdUserIdsForAuditCleanup.push(resignedAuth.user._id);
      const resignedEmp = await factory.createEmployee({
        branchId: emp1.branchId,
        userId: resignedAuth.user._id,
        reportingManagerId: manager1._id,
        employmentStatus: EmploymentStatus.RESIGNED,
        dateOfJoining: new Date('2024-01-01T00:00:00.000Z'),
      });
      const jwtService = new JwtService({
        secret: moduleRef!.get(ConfigService).getOrThrow<string>('jwt.secret'),
        signOptions: { algorithm: 'HS256' },
      });
      const resignedCookie = `${ACCESS_TOKEN_COOKIE}=${await jwtService.signAsync(
        {
          sub: resignedAuth.user._id.toHexString(),
          sid: resignedAuth.session._id.toHexString(),
          type: 'access',
        },
      )}`;

      const termTitle = `P0_TERMINATED_${runTag}`;
      await request(server)
        .post('/api/v1/expenses')
        .set('Cookie', terminatedEmpCookie)
        .send({ ...validBasePayload(), title: termTitle })
        .expect(HttpStatus.FORBIDDEN);

      const resignedTitle = `P0_RESIGNED_${runTag}`;
      await request(server)
        .post('/api/v1/expenses')
        .set('Cookie', resignedCookie)
        .send({ ...validBasePayload(), title: resignedTitle })
        .expect(HttpStatus.FORBIDDEN);

      const [termCount, resignedCount] = await Promise.all([
        expenseModel.countDocuments({ employeeId: terminatedEmp._id }).exec(),
        expenseModel.countDocuments({ employeeId: resignedEmp._id }).exec(),
      ]);
      expect(termCount).toBe(0);
      expect(resignedCount).toBe(0);
    });

    it('7.8 Employee Without Reporting Manager: rejects creation with HTTP 400 and allows employee with valid reportingManagerId', async () => {
      const server = app!.getHttpServer();
      const noMgrAuth = await factory.createUserWithRole([
        PermissionKeys.EXPENSES_VIEW_OWN,
        PermissionKeys.EXPENSES_CREATE,
      ]);
      createdUserIdsForAuditCleanup.push(noMgrAuth.user._id);
      const noMgrEmp = await factory.createEmployee({
        branchId: emp1.branchId,
        userId: noMgrAuth.user._id,
        reportingManagerId: null,
        employmentStatus: EmploymentStatus.ACTIVE,
        dateOfJoining: new Date('2024-01-01T00:00:00.000Z'),
      });
      const jwtService = new JwtService({
        secret: moduleRef!.get(ConfigService).getOrThrow<string>('jwt.secret'),
        signOptions: { algorithm: 'HS256' },
      });
      const noMgrCookie = `${ACCESS_TOKEN_COOKIE}=${await jwtService.signAsync({
        sub: noMgrAuth.user._id.toHexString(),
        sid: noMgrAuth.session._id.toHexString(),
        type: 'access',
      })}`;

      const rejectRes = await request(server)
        .post('/api/v1/expenses')
        .set('Cookie', noMgrCookie)
        .send({
          ...validBasePayload(),
          title: `P0_NO_MANAGER_${runTag}`,
        })
        .expect(HttpStatus.BAD_REQUEST);

      expect((rejectRes.body as { success: boolean }).success).toBe(false);
      const noMgrCount = await expenseModel
        .countDocuments({ employeeId: noMgrEmp._id })
        .exec();
      expect(noMgrCount).toBe(0);

      // Employee with a valid reportingManagerId still creates successfully
      const okRes = await request(server)
        .post('/api/v1/expenses')
        .set('Cookie', emp1Cookie)
        .send({
          ...validBasePayload(),
          title: `P0_WITH_MANAGER_${runTag}`,
        })
        .expect(HttpStatus.CREATED);

      const created = (okRes.body as ApiItemBody<ExpenseResponseDto>).data;
      createdExpenseIds.push(new Types.ObjectId(created.id));
      expect(created.reportingManagerId).toBe(manager1._id.toHexString());
      expect(created.status).toBe(ExpenseStatus.PENDING_MANAGER_APPROVAL);
    });

    it('7.9 PENDING_APPROVAL Employee: rejects both creation and historical reading with 403', async () => {
      const server = app!.getHttpServer();
      const pendingAuth = await factory.createUserWithRole([
        PermissionKeys.EXPENSES_VIEW_OWN,
        PermissionKeys.EXPENSES_CREATE,
      ]);
      createdUserIdsForAuditCleanup.push(pendingAuth.user._id);
      const pendingEmp = await factory.createEmployee({
        branchId: emp1.branchId,
        userId: pendingAuth.user._id,
        reportingManagerId: manager1._id,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        dateOfJoining: new Date('2024-01-01T00:00:00.000Z'),
      });
      const jwtService = new JwtService({
        secret: moduleRef!.get(ConfigService).getOrThrow<string>('jwt.secret'),
        signOptions: { algorithm: 'HS256' },
      });
      const pendingCookie = `${ACCESS_TOKEN_COOKIE}=${await jwtService.signAsync(
        {
          sub: pendingAuth.user._id.toHexString(),
          sid: pendingAuth.session._id.toHexString(),
          type: 'access',
        },
      )}`;

      // POST /api/v1/expenses blocked
      await request(server)
        .post('/api/v1/expenses')
        .set('Cookie', pendingCookie)
        .send({ ...validBasePayload(), title: `P0_PENDING_CREATE_${runTag}` })
        .expect(HttpStatus.FORBIDDEN);

      const pendingCount = await expenseModel
        .countDocuments({ employeeId: pendingEmp._id })
        .exec();
      expect(pendingCount).toBe(0);

      // GET /api/v1/expenses/my blocked
      await request(server)
        .get('/api/v1/expenses/my')
        .set('Cookie', pendingCookie)
        .expect(HttpStatus.FORBIDDEN);
    });

    it('7.10 Separated Employee Historical Access: allows RESIGNED and TERMINATED employees to view own historical claims via GET /api/v1/expenses/my and GET /api/v1/expenses/my/:id, and prevents cross-employee access', async () => {
      const server = app!.getHttpServer();

      // Seed an approved historical expense belonging to terminatedEmp
      const termUserId = terminatedEmp.userId as Types.ObjectId;
      const histDoc = await expenseModel.create({
        employeeId: terminatedEmp._id,
        reportingManagerId: manager1._id,
        title: `P0_HISTORICAL_${runTag}`,
        category: ExpenseCategory.TRAVEL,
        amount: Types.Decimal128.fromString('420.00'),
        currency: 'INR',
        expenseDate: new Date('2024-03-01T00:00:00.000Z'),
        status: ExpenseStatus.APPROVED,
        createdBy: termUserId,
        updatedBy: termUserId,
      });
      createdExpenseIds.push(histDoc._id);

      // 1. GET /api/v1/expenses/my succeeds for terminated employee and returns their record
      const listRes = await request(server)
        .get('/api/v1/expenses/my')
        .set('Cookie', terminatedEmpCookie)
        .expect(HttpStatus.OK);

      const listBody = listRes.body as ApiListBody<ExpenseResponseDto>;
      expect(listBody.success).toBe(true);
      const returnedIds = listBody.data.map((item) => item.id);
      expect(returnedIds).toContain(histDoc._id.toHexString());

      // 2. GET /api/v1/expenses/my/:id succeeds for terminated employee fetching own record
      const singleRes = await request(server)
        .get(`/api/v1/expenses/my/${histDoc._id.toHexString()}`)
        .set('Cookie', terminatedEmpCookie)
        .expect(HttpStatus.OK);

      const singleBody = singleRes.body as ApiItemBody<ExpenseResponseDto>;
      expect(singleBody.success).toBe(true);
      expect(singleBody.data.id).toBe(histDoc._id.toHexString());
      expect(singleBody.data.title).toBe(`P0_HISTORICAL_${runTag}`);

      // 3. GET /api/v1/expenses/my/:id rejects another active employee (IDOR protection)
      await request(server)
        .get(`/api/v1/expenses/my/${histDoc._id.toHexString()}`)
        .set('Cookie', emp1Cookie)
        .expect(HttpStatus.FORBIDDEN);
    });

    it('supports HR organization search (employee name, code, title, description), combined filters, and server-side sorting', async () => {
      const server = app!.getHttpServer();
      const emp1UserId = emp1.userId as Types.ObjectId;
      const emp2UserId = emp2.userId as Types.ObjectId;
      const expDate1 = shiftCalendarDays(todayStr(), -1);
      const expDate2 = todayStr();

      const claimA = await expenseModel.create({
        employeeId: emp1._id,
        reportingManagerId: manager1._id,
        title: `HR_SORT_A_${runTag}`,
        category: ExpenseCategory.TRAVEL,
        description: `Airport shuttle ${runTag}`,
        amount: Types.Decimal128.fromString('950.00'),
        currency: 'INR',
        expenseDate: new Date(`${expDate1}T00:00:00.000Z`),
        status: ExpenseStatus.PENDING_HR_APPROVAL,
        createdBy: emp1UserId,
        updatedBy: emp1UserId,
      });
      const claimB = await expenseModel.create({
        employeeId: emp2._id,
        reportingManagerId: manager2._id,
        title: `HR_SORT_B_${runTag}`,
        category: ExpenseCategory.MEALS,
        description: `Team working dinner ${runTag}`,
        amount: Types.Decimal128.fromString('250.00'),
        currency: 'INR',
        expenseDate: new Date(`${expDate2}T00:00:00.000Z`),
        status: ExpenseStatus.APPROVED,
        createdBy: emp2UserId,
        updatedBy: emp2UserId,
      });
      const softDeleted = await expenseModel.create({
        employeeId: emp1._id,
        reportingManagerId: manager1._id,
        title: `HR_SOFT_DEL_${runTag}`,
        category: ExpenseCategory.TRAVEL,
        amount: Types.Decimal128.fromString('9999.00'),
        currency: 'INR',
        expenseDate: new Date(`${expDate2}T00:00:00.000Z`),
        status: ExpenseStatus.PENDING_HR_APPROVAL,
        deletedAt: new Date(),
        deletedBy: emp1UserId,
        createdBy: emp1UserId,
        updatedBy: emp1UserId,
      });
      createdExpenseIds.push(claimA._id, claimB._id, softDeleted._id);

      // 1. Search by employeeCode returns matched employee claims only
      const codeSearchRes = await request(server)
        .get('/api/v1/expenses')
        .query({
          search: emp1.employeeCode,
          startDate: expDate1,
          endDate: expDate2,
        })
        .set('Cookie', hrViewerCookie)
        .expect(HttpStatus.OK);
      const codeBody = codeSearchRes.body as ApiListBody<ExpenseResponseDto>;
      const codeIds = codeBody.data.map((d) => d.id);
      expect(codeIds).toContain(claimA._id.toHexString());
      expect(codeIds).not.toContain(softDeleted._id.toHexString());
      expect(codeBody.data[0].employeeCode).toBe(emp1.employeeCode);

      // 2. Search by employee firstName + combined category filter + HR pending queue
      const pendingEmpSearchRes = await request(server)
        .get('/api/v1/expenses/hr/pending')
        .query({
          search: emp1.firstName,
          category: ExpenseCategory.TRAVEL,
          startDate: expDate1,
          endDate: expDate2,
        })
        .set('Cookie', hrApproverCookie)
        .expect(HttpStatus.OK);
      const pendingBody =
        pendingEmpSearchRes.body as ApiListBody<ExpenseResponseDto>;
      expect(pendingBody.data.map((d) => d.id)).toContain(
        claimA._id.toHexString(),
      );
      expect(pendingBody.data.map((d) => d.id)).not.toContain(
        claimB._id.toHexString(),
      );

      // 3. Server-side numeric sorting on Decimal128 amount (asc vs desc) across filtered scope
      const ascRes = await request(server)
        .get('/api/v1/expenses')
        .query({
          search: `HR_SORT_`,
          startDate: expDate1,
          endDate: expDate2,
          sortBy: 'amount',
          sortOrder: 'asc',
        })
        .set('Cookie', hrViewerCookie)
        .expect(HttpStatus.OK);
      const ascBody = ascRes.body as ApiListBody<ExpenseResponseDto>;
      const scopedAscIds = ascBody.data.map((d) => d.id);
      expect(scopedAscIds.indexOf(claimB._id.toHexString())).toBeLessThan(
        scopedAscIds.indexOf(claimA._id.toHexString()),
      );

      // 4. Rejects startDate > endDate and blocks unauthorized caller
      await request(server)
        .get('/api/v1/expenses')
        .query({ startDate: expDate2, endDate: expDate1 })
        .set('Cookie', hrViewerCookie)
        .expect(HttpStatus.BAD_REQUEST);

      await request(server)
        .get('/api/v1/expenses')
        .set('Cookie', noPermsCookie)
        .expect(HttpStatus.FORBIDDEN);
    });
  });
});
