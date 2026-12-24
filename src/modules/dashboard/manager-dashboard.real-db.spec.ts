/* eslint-disable @typescript-eslint/no-unsafe-member-access */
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
import { Connection, ConnectionStates, Model, Types } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types';
import { performance } from 'node:perf_hooks';

// Force process-level isolation to local disposable replica set before importing config
const ISOLATED_LOCAL_QA_URI =
  'mongodb://127.0.0.1:27018/crm_hrms_manager_dashboard_qa?replicaSet=rs0';
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = ISOLATED_LOCAL_QA_URI;
process.env.CORS_ORIGIN = 'http://localhost:3001';
process.env.CORS_DEV_ORIGINS = 'http://localhost:3001';
process.env.REDIS_URL = 'redis://127.0.0.1:6379';
process.env.REDIS_KEY_HMAC_SECRET =
  'qa-local-only-redis-hmac-secret-key-2026-32chars';
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  process.env.JWT_SECRET =
    'qa-local-only-manager-dashboard-jwt-secret-key-2026';
}

import configuration from '../../config/configuration';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { RedisModule } from '../../common/redis/redis.module';
import { RedisService } from '../../common/redis/redis.service';
import { mapValidationErrors } from '../../common/validation/validation-error.mapper';
import { AttendanceModule } from '../attendance/attendance.module';
import {
  AttendanceSource,
  AttendanceStatus,
  BreakType,
  RegularizationStatus,
  WorkMode,
  WorkModeRequestStatus,
  WorkModeRequestType,
} from '../attendance/constants/attendance.constant';
import {
  AttendanceRegularization,
  AttendanceRegularizationDocument,
} from '../attendance/schemas/attendance-regularization.schema';
import {
  Attendance,
  AttendanceDocument,
} from '../attendance/schemas/attendance.schema';
import { Shift, ShiftDocument } from '../attendance/schemas/shift.schema';
import {
  WorkModeRequest,
  WorkModeRequestDocument,
} from '../attendance/schemas/work-mode-request.schema';
import { AttendanceCalculationUtil } from '../attendance/utils/attendance-calculation.util';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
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
import {
  EmploymentStatus,
  EmploymentType,
} from '../employees/constants/employee.constant';
import { EmployeesModule } from '../employees/employees.module';
import { HrmsAccessGuard } from '../employees/guards/hrms-access.guard';
import {
  Employee,
  EmployeeDocument,
} from '../employees/schemas/employee.schema';
import {
  ExpenseApprovalDecision,
  ExpenseCategory,
  ExpenseStatus,
} from '../expenses/constants/expense.constant';
import { ExpensesModule } from '../expenses/expenses.module';
import { Expense, ExpenseDocument } from '../expenses/schemas/expense.schema';
import { ExpensesService } from '../expenses/services/expenses.service';
import {
  CompOffStatus,
  LeaveRequestStatus,
} from '../leaves/constants/leaves.constant';
import { LeavesModule } from '../leaves/leaves.module';
import {
  CompOffRecord,
  CompOffRecordDocument,
} from '../leaves/schemas/comp-off-record.schema';
import { Holiday, HolidayDocument } from '../leaves/schemas/holiday.schema';
import {
  LeaveRequest,
  LeaveRequestDocument,
} from '../leaves/schemas/leave-request.schema';
import {
  LeaveBalance,
  LeaveBalanceDocument,
} from '../leaves/schemas/leave-balance.schema';
import {
  LeaveTransaction,
  LeaveTransactionDocument,
} from '../leaves/schemas/leave-transaction.schema';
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
  PermissionAction,
  PermissionKeys,
  PermissionModule,
} from '../permissions/constants/permission.constant';
import {
  Permission,
  PermissionDocument,
} from '../permissions/schemas/permission.schema';
import { Role, RoleDocument } from '../roles/schemas/role.schema';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { UserStatus } from '../users/constants/user-status.constant';
import { User, UserDocument } from '../users/schemas/user.schema';
import { WorkSchedulesModule } from '../work-schedules/work-schedules.module';
import {
  WeeklyOffConfig,
  WeeklyOffConfigDocument,
} from '../work-schedules/schemas/weekly-off-config.schema';
import { DashboardModule } from './dashboard.module';
import {
  ManagerDashboardResponseDto,
  ManagerTeamAttendanceItemDto,
  ManagerTodayAttendanceDto,
} from './dto/manager-dashboard-response.dto';
import { ManagerDashboardService } from './services/manager-dashboard.service';

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  message?: string;
}

function assertIsolatedLocalQaUri(uri: string): void {
  if (
    !uri.startsWith(
      'mongodb://127.0.0.1:27018/crm_hrms_manager_dashboard_qa',
    ) ||
    uri.includes('mongodb+srv://') ||
    uri.includes('mongodb.net')
  ) {
    throw new Error(
      `Refusing to connect to non-isolated MongoDB URI "${uri}". Expected local 127.0.0.1:27018/crm_hrms_manager_dashboard_qa.`,
    );
  }
}

async function assertIsolatedLocalQaConnection(
  connection: Connection,
): Promise<void> {
  const host = connection.host;
  const port = connection.port;
  const dbName = connection.name || connection.db?.databaseName;
  if (
    host !== '127.0.0.1' ||
    port !== 27018 ||
    dbName !== 'crm_hrms_manager_dashboard_qa' ||
    !connection.db
  ) {
    throw new Error(
      `Refusing DB operations on non-isolated connection (${host}:${String(port)}/${String(dbName)}).`,
    );
  }

  const hello = await connection.db.admin().command({ hello: 1 });
  if (!hello?.isWritablePrimary || hello?.setName !== 'rs0') {
    throw new Error(
      `Expected writable primary on replica set rs0; got isWritablePrimary=${String(hello?.isWritablePrimary)}, setName=${String(hello?.setName)}.`,
    );
  }
}

function planUsesIxScanWithoutCollScan(explainDoc: unknown): {
  hasIxScan: boolean;
  hasCollScan: boolean;
} {
  const json = JSON.stringify(explainDoc);
  return {
    hasIxScan: json.includes('"IXSCAN"'),
    hasCollScan: json.includes('"COLLSCAN"'),
  };
}

function extractTotalDocsExamined(explainDoc: unknown): number {
  const doc = explainDoc as {
    executionStats?: { totalDocsExamined?: number };
  };
  return typeof doc?.executionStats?.totalDocsExamined === 'number'
    ? doc.executionStats.totalDocsExamined
    : -1;
}

describe('Manager Dashboard — Isolated Real MongoDB, RBAC, Lifecycle & 5,000-Employee Scale', () => {
  jest.setTimeout(180000);

  let moduleRef: TestingModule | null = null;
  let app: INestApplication<App> | null = null;
  let connection: Connection | null = null;
  let managerDashboardService!: ManagerDashboardService;
  let expensesService!: ExpensesService;

  let branchModel!: Model<BranchDocument>;
  let shiftModel!: Model<ShiftDocument>;
  let employeeModel!: Model<EmployeeDocument>;
  let attendanceModel!: Model<AttendanceDocument>;
  let regularizationModel!: Model<AttendanceRegularizationDocument>;
  let workModeModel!: Model<WorkModeRequestDocument>;
  let leaveTypeModel!: Model<LeaveTypeDocument>;
  let leaveBalanceModel!: Model<LeaveBalanceDocument>;
  let leaveTransactionModel!: Model<LeaveTransactionDocument>;
  let leaveRequestModel!: Model<LeaveRequestDocument>;
  let auditLogModel!: Model<AuditLogDocument>;
  let compOffModel!: Model<CompOffRecordDocument>;
  let expenseModel!: Model<ExpenseDocument>;
  let holidayModel!: Model<HolidayDocument>;
  let weeklyOffModel!: Model<WeeklyOffConfigDocument>;
  let payrollPeriodModel!: Model<PayrollPeriodDocument>;
  let permissionModel!: Model<PermissionDocument>;
  let roleModel!: Model<RoleDocument>;
  let userModel!: Model<UserDocument>;
  let sessionModel!: Model<SessionDocument>;

  const runTag = `QA_MGR_${Date.now().toString(36).toUpperCase()}`;

  // Track ONLY records created during this QA run so afterAll performs exact cleanup
  const trackedIds = {
    branchIds: [] as Types.ObjectId[],
    shiftIds: [] as Types.ObjectId[],
    employeeIds: [] as Types.ObjectId[],
    attendanceIds: [] as Types.ObjectId[],
    regularizationIds: [] as Types.ObjectId[],
    workModeIds: [] as Types.ObjectId[],
    leaveTypeIds: [] as Types.ObjectId[],
    leaveRequestIds: [] as Types.ObjectId[],
    compOffIds: [] as Types.ObjectId[],
    expenseIds: [] as Types.ObjectId[],
    holidayIds: [] as Types.ObjectId[],
    weeklyOffIds: [] as Types.ObjectId[],
    permissionIds: [] as Types.ObjectId[],
    roleIds: [] as Types.ObjectId[],
    userIds: [] as Types.ObjectId[],
    sessionIds: [] as Types.ObjectId[],
  };

  let jwtService!: JwtService;
  let sharedBranch!: BranchDocument;
  let secondBranch!: BranchDocument;
  let thirdBranch!: BranchDocument;
  let sharedShift!: ShiftDocument;
  let sharedLeaveType!: LeaveTypeDocument;

  let todayIst!: string;

  let mgrAUser!: UserDocument;
  let mgrACookie!: string;
  let mgrAEmp!: EmployeeDocument;

  let mgrBCookie!: string;
  let mgrBEmp!: EmployeeDocument;

  let mgrExpOnlyCookie!: string;
  let mgrExpOnlyEmp!: EmployeeDocument;

  let hrStandaloneCookie!: string;
  let essCookie!: string;
  let resignedMgrCookie!: string;

  let activeDirectReport1!: EmployeeDocument;
  let reassignedTargetEmp!: EmployeeDocument;
  let resignedSubEmp!: EmployeeDocument;
  let activePendingLeaveId!: Types.ObjectId;
  let resignedPendingRegId!: Types.ObjectId;
  let resignedPendingExpenseId!: Types.ObjectId;

  let seq = 0;
  const nextSeq = (): number => {
    seq += 1;
    return seq;
  };

  const signCookie = async (
    userId: Types.ObjectId,
    sessionId: Types.ObjectId,
  ): Promise<string> =>
    `${ACCESS_TOKEN_COOKIE}=${await jwtService.signAsync({
      sub: userId.toHexString(),
      sid: sessionId.toHexString(),
      type: 'access',
    })}`;

  async function ensurePermission(key: string): Promise<PermissionDocument> {
    const existing = await permissionModel.findOne({ key }).exec();
    if (existing) {
      return existing;
    }
    const [moduleName, actionRaw] = key.split('.');
    const doc = await permissionModel.create({
      module: moduleName || PermissionModule.LEAVES,
      action:
        Object.values(PermissionAction).find((a) => String(a) === actionRaw) ??
        PermissionAction.VIEW,
      key,
      isActive: true,
    });
    trackedIds.permissionIds.push(doc._id);
    return doc;
  }

  async function createAuthActor(permissionKeys: string[]): Promise<{
    user: UserDocument;
    session: SessionDocument;
    role: RoleDocument;
    cookie: string;
  }> {
    const permIds: Types.ObjectId[] = [];
    for (const key of permissionKeys) {
      const p = await ensurePermission(key);
      permIds.push(p._id);
    }
    const idx = nextSeq();
    const role = await roleModel.create({
      name: `${runTag} Role ${idx}`,
      key: `${runTag.toLowerCase()}_role_${idx}`,
      permissionIds: permIds,
      isSystemRole: false,
      isActive: true,
    });
    trackedIds.roleIds.push(role._id);

    const user = await userModel.create({
      email: `${runTag.toLowerCase()}.actor.${idx}@qa-local.example.test`,
      passwordHash: '$argon2id$v=19$m=65536,t=3,p=1$qa-local-test-only',
      roleIds: [role._id],
      status: UserStatus.ACTIVE,
      deletedAt: null,
    });
    trackedIds.userIds.push(user._id);

    const session = await sessionModel.create({
      userId: user._id,
      refreshTokenHash: `${runTag}-session-${idx}`,
      expiresAt: new Date('2099-12-31T23:59:59.000Z'),
      revokedAt: null,
    });
    trackedIds.sessionIds.push(session._id);

    const cookie = await signCookie(user._id, session._id);
    return { user, session, role, cookie };
  }

  async function createEmployeeDoc(
    overrides: Partial<Employee> & { branchId: Types.ObjectId },
  ): Promise<EmployeeDocument> {
    const idx = nextSeq();
    const code = `${runTag}-E${String(idx).padStart(4, '0')}`;
    const doc = await employeeModel.create({
      userId: null,
      employeeCode: code,
      firstName: `QAFirst${idx}`,
      lastName: `QALast${idx}`,
      workEmail: `${code.toLowerCase()}@qa-local.example.test`,
      dateOfJoining: new Date('2025-01-01T00:00:00.000Z'),
      lastWorkingDate: null,
      terminationDate: null,
      departmentId: new Types.ObjectId(),
      designationId: new Types.ObjectId(),
      shiftId: sharedShift._id,
      employmentType: EmploymentType.FULL_TIME,
      employmentStatus: EmploymentStatus.ACTIVE,
      isRemoteAllowed: false,
      deletedAt: null,
      ...overrides,
    });
    trackedIds.employeeIds.push(doc._id);
    return doc;
  }

  beforeAll(async () => {
    assertIsolatedLocalQaUri(ISOLATED_LOCAL_QA_URI);

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [configuration],
        }),
        MongooseModule.forRoot(ISOLATED_LOCAL_QA_URI, {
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
        DashboardModule,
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
      .useValue({
        uploadFile: jest.fn(),
        deleteFile: jest.fn(),
        getSignedDownloadUrl: jest.fn(),
      })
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
    await assertIsolatedLocalQaConnection(connection);

    managerDashboardService = moduleRef.get<ManagerDashboardService>(
      ManagerDashboardService,
    );
    expensesService = moduleRef.get<ExpensesService>(ExpensesService);

    branchModel = moduleRef.get<Model<BranchDocument>>(
      getModelToken(Branch.name),
    );
    shiftModel = moduleRef.get<Model<ShiftDocument>>(getModelToken(Shift.name));
    employeeModel = moduleRef.get<Model<EmployeeDocument>>(
      getModelToken(Employee.name),
    );
    attendanceModel = moduleRef.get<Model<AttendanceDocument>>(
      getModelToken(Attendance.name),
    );
    regularizationModel = moduleRef.get<
      Model<AttendanceRegularizationDocument>
    >(getModelToken(AttendanceRegularization.name));
    workModeModel = moduleRef.get<Model<WorkModeRequestDocument>>(
      getModelToken(WorkModeRequest.name),
    );
    leaveTypeModel = moduleRef.get<Model<LeaveTypeDocument>>(
      getModelToken(LeaveType.name),
    );
    leaveBalanceModel = moduleRef.get<Model<LeaveBalanceDocument>>(
      getModelToken(LeaveBalance.name),
    );
    leaveTransactionModel = moduleRef.get<Model<LeaveTransactionDocument>>(
      getModelToken(LeaveTransaction.name),
    );
    leaveRequestModel = moduleRef.get<Model<LeaveRequestDocument>>(
      getModelToken(LeaveRequest.name),
    );
    auditLogModel = moduleRef.get<Model<AuditLogDocument>>(
      getModelToken(AuditLog.name),
    );
    compOffModel = moduleRef.get<Model<CompOffRecordDocument>>(
      getModelToken(CompOffRecord.name),
    );
    expenseModel = moduleRef.get<Model<ExpenseDocument>>(
      getModelToken(Expense.name),
    );
    holidayModel = moduleRef.get<Model<HolidayDocument>>(
      getModelToken(Holiday.name),
    );
    weeklyOffModel = moduleRef.get<Model<WeeklyOffConfigDocument>>(
      getModelToken(WeeklyOffConfig.name),
    );
    payrollPeriodModel = moduleRef.get<Model<PayrollPeriodDocument>>(
      getModelToken(PayrollPeriod.name),
    );
    permissionModel = moduleRef.get<Model<PermissionDocument>>(
      getModelToken(Permission.name),
    );
    roleModel = moduleRef.get<Model<RoleDocument>>(getModelToken(Role.name));
    userModel = moduleRef.get<Model<UserDocument>>(getModelToken(User.name));
    sessionModel = moduleRef.get<Model<SessionDocument>>(
      getModelToken(Session.name),
    );

    await Promise.all([
      employeeModel.syncIndexes(),
      attendanceModel.syncIndexes(),
      leaveRequestModel.syncIndexes(),
      regularizationModel.syncIndexes(),
      workModeModel.syncIndexes(),
      compOffModel.syncIndexes(),
      expenseModel.syncIndexes(),
    ]);

    jwtService = new JwtService({
      secret: moduleRef.get(ConfigService).getOrThrow<string>('jwt.secret'),
      signOptions: { algorithm: 'HS256' },
    });

    const now = new Date();
    todayIst = AttendanceCalculationUtil.getAttendanceDateString(
      now,
      'Asia/Kolkata',
    );

    sharedBranch = await branchModel.create({
      name: `${runTag}-HQ-IST`,
      timezone: 'Asia/Kolkata',
      allowedIps: ['10.20.0.0/16'],
      enforceIpCheck: false,
      isActive: true,
      deletedAt: null,
    });
    secondBranch = await branchModel.create({
      name: `${runTag}-BLR-IST`,
      timezone: 'Asia/Kolkata',
      allowedIps: ['10.30.0.0/16'],
      enforceIpCheck: false,
      isActive: true,
      deletedAt: null,
    });
    thirdBranch = await branchModel.create({
      name: `${runTag}-PUNE-IST`,
      timezone: 'Asia/Kolkata',
      allowedIps: ['10.40.0.0/16'],
      enforceIpCheck: false,
      isActive: true,
      deletedAt: null,
    });
    trackedIds.branchIds.push(
      sharedBranch._id,
      secondBranch._id,
      thirdBranch._id,
    );

    // Ensure grace period has definitely elapsed on Asia/Kolkata today for real-clock HTTP checks
    sharedShift = await shiftModel.create({
      name: `${runTag} Early Day Shift`,
      code: `${runTag.replace(/[^A-Z0-9]/gi, '').slice(-6)}EDS`,
      startTime: '00:05',
      endTime: '23:55',
      isOvernight: false,
      gracePeriodMinutes: 5,
      breakDurationMinutes: 60,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
      isDefault: false,
      isActive: true,
      deletedAt: null,
    });
    trackedIds.shiftIds.push(sharedShift._id);

    // Configure an explicit WeeklyOffConfig for all branches with ZERO weekly offs today
    // so day-of-week tests never flake depending on whether QA executes on Sunday.
    const weeklyOffAllWorking = await weeklyOffModel.create({
      name: `${runTag} Working-Today QA Policy`,
      description: null,
      branchId: null,
      days: [
        {
          dayOfWeek: (now.getUTCDay() + 3) % 7,
          occurrences: [1, 2, 3, 4, 5],
        },
      ],
      effectiveFrom: '2024-01-01',
      effectiveTo: null,
      isActive: true,
      deletedAt: null,
    });
    trackedIds.weeklyOffIds.push(weeklyOffAllWorking._id);

    sharedLeaveType = await leaveTypeModel.create({
      name: `${runTag} Casual Leave`,
      code: `${runTag.replace(/[^A-Z0-9]/gi, '').slice(-6)}CL`,
      isPaid: true,
      annualAllocation: 12,
      allowHalfDay: true,
      allowNegativeBalance: false,
      allowDuringNoticePeriod: true,
      deductWeekends: false,
      deductHolidays: false,
      isActive: true,
      deletedAt: null,
    });
    trackedIds.leaveTypeIds.push(sharedLeaveType._id);

    // Ensure payroll period isn't locked for today; ensure payrollModel is touched/unused cleanly
    void payrollPeriodModel;

    const reportingManagerPerms = [
      PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
      PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
      PermissionKeys.LEAVE_REQUESTS_APPROVE,
      PermissionKeys.LEAVE_REQUESTS_REJECT,
      PermissionKeys.COMP_OFF_VIEW_TEAM,
      PermissionKeys.COMP_OFF_REVIEW,
      PermissionKeys.ATTENDANCE_CREATE,
      PermissionKeys.EXPENSES_MANAGER_APPROVE,
    ];

    const fullManagerPerms = [
      ...reportingManagerPerms,
      PermissionKeys.ATTENDANCE_APPROVE,
      PermissionKeys.ATTENDANCE_VIEW,
    ];

    const mgrAAuth = await createAuthActor(reportingManagerPerms);
    mgrAUser = mgrAAuth.user;
    mgrACookie = mgrAAuth.cookie;
    mgrAEmp = await createEmployeeDoc({
      branchId: sharedBranch._id,
      userId: mgrAAuth.user._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });

    const mgrBAuth = await createAuthActor(fullManagerPerms);
    mgrBCookie = mgrBAuth.cookie;
    mgrBEmp = await createEmployeeDoc({
      branchId: secondBranch._id,
      userId: mgrBAuth.user._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });

    const mgrExpOnlyAuth = await createAuthActor([
      PermissionKeys.EXPENSES_MANAGER_APPROVE,
    ]);
    mgrExpOnlyCookie = mgrExpOnlyAuth.cookie;
    mgrExpOnlyEmp = await createEmployeeDoc({
      branchId: sharedBranch._id,
      userId: mgrExpOnlyAuth.user._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });

    const hrStandaloneAuth = await createAuthActor([
      PermissionKeys.ATTENDANCE_APPROVE,
      PermissionKeys.LEAVE_REQUESTS_APPROVE,
      PermissionKeys.EMPLOYEES_VIEW,
    ]);
    hrStandaloneCookie = hrStandaloneAuth.cookie;
    await createEmployeeDoc({
      branchId: sharedBranch._id,
      userId: hrStandaloneAuth.user._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });

    const essAuth = await createAuthActor([
      PermissionKeys.ATTENDANCE_CREATE,
      PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
    ]);
    essCookie = essAuth.cookie;
    await createEmployeeDoc({
      branchId: sharedBranch._id,
      userId: essAuth.user._id,
      reportingManagerId: null,
      employmentStatus: EmploymentStatus.ACTIVE,
    });

    const resignedMgrAuth = await createAuthActor(fullManagerPerms);
    resignedMgrCookie = resignedMgrAuth.cookie;
    const resignedMgrEmp = await createEmployeeDoc({
      branchId: sharedBranch._id,
      userId: resignedMgrAuth.user._id,
      employmentStatus: EmploymentStatus.RESIGNED,
    });
    await createEmployeeDoc({
      branchId: sharedBranch._id,
      reportingManagerId: resignedMgrEmp._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });

    // Manager A team composition (7 total direct reports: 5 active, 1 pending, 1 resigned):
    const shiftSnapshot = {
      name: sharedShift.name,
      code: sharedShift.code,
      startTime: sharedShift.startTime,
      endTime: sharedShift.endTime,
      isOvernight: sharedShift.isOvernight,
      gracePeriodMinutes: sharedShift.gracePeriodMinutes,
      breakDurationMinutes: sharedShift.breakDurationMinutes,
      minWorkMinutesForFullDay: sharedShift.minWorkMinutesForFullDay,
      minWorkMinutesForHalfDay: sharedShift.minWorkMinutesForHalfDay,
      overtimeThresholdMinutes: sharedShift.overtimeThresholdMinutes,
    };

    // 1. Active direct report: CHECKED_IN + isLate: true -> counted in Present AND Late AND CheckedIn
    activeDirectReport1 = await createEmployeeDoc({
      branchId: sharedBranch._id,
      reportingManagerId: mgrAEmp._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });
    const att1 = await attendanceModel.create({
      employeeId: activeDirectReport1._id,
      attendanceDate: todayIst,
      date: new Date(`${todayIst}T00:00:00.000Z`),
      shiftId: sharedShift._id,
      shiftSnapshot,
      status: AttendanceStatus.CHECKED_IN,
      workMode: WorkMode.OFFICE,
      checkInSource: AttendanceSource.WEB,
      checkInTime: now,
      isLate: true,
      lateMinutes: 15,
      deletedAt: null,
    });
    trackedIds.attendanceIds.push(att1._id);

    // 2. Probation direct report: ON_BREAK (on-time) -> counted in Present AND OnBreak
    const empProbationBreak = await createEmployeeDoc({
      branchId: sharedBranch._id,
      reportingManagerId: mgrAEmp._id,
      employmentStatus: EmploymentStatus.PROBATION,
    });
    const att2 = await attendanceModel.create({
      employeeId: empProbationBreak._id,
      attendanceDate: todayIst,
      date: new Date(`${todayIst}T00:00:00.000Z`),
      shiftId: sharedShift._id,
      shiftSnapshot,
      status: AttendanceStatus.ON_BREAK,
      workMode: WorkMode.OFFICE,
      checkInSource: AttendanceSource.WEB,
      checkInTime: now,
      isLate: false,
      deletedAt: null,
    });
    trackedIds.attendanceIds.push(att2._id);

    // 3. Notice period direct report: INCOMPLETE + isLate: true -> counted in Incomplete + Late (NOT Present/Absent)
    const empNoticeIncomplete = await createEmployeeDoc({
      branchId: sharedBranch._id,
      reportingManagerId: mgrAEmp._id,
      employmentStatus: EmploymentStatus.NOTICE_PERIOD,
    });
    const att3 = await attendanceModel.create({
      employeeId: empNoticeIncomplete._id,
      attendanceDate: todayIst,
      date: new Date(`${todayIst}T00:00:00.000Z`),
      shiftId: sharedShift._id,
      shiftSnapshot,
      status: AttendanceStatus.INCOMPLETE,
      workMode: WorkMode.OFFICE,
      checkInSource: AttendanceSource.WEB,
      checkInTime: now,
      isLate: true,
      deletedAt: null,
    });
    trackedIds.attendanceIds.push(att3._id);

    // 4. Active direct report on APPROVED leave today (excludedDates: []) + pending WFH + Reg + CompOff
    const empOnLeave = await createEmployeeDoc({
      branchId: sharedBranch._id,
      reportingManagerId: mgrAEmp._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });
    const leaveSnap = {
      name: sharedLeaveType.name,
      code: sharedLeaveType.code,
      isPaid: sharedLeaveType.isPaid,
      allowHalfDay: sharedLeaveType.allowHalfDay,
      deductWeekends: sharedLeaveType.deductWeekends,
      deductHolidays: sharedLeaveType.deductHolidays,
    };
    const approvedLeave = await leaveRequestModel.create({
      employeeId: empOnLeave._id,
      leaveTypeId: sharedLeaveType._id,
      leaveTypeSnapshot: leaveSnap,
      startDate: todayIst,
      endDate: todayIst,
      totalDays: 1,
      isHalfDay: false,
      halfDaySession: null,
      yearBreakdown: [{ year: Number(todayIst.slice(0, 4)), days: 1 }],
      excludedDates: [],
      reason: 'Scheduled annual leave',
      reportingManagerId: mgrAEmp._id,
      status: LeaveRequestStatus.APPROVED,
      deletedAt: null,
    });
    trackedIds.leaveRequestIds.push(approvedLeave._id);

    const activePendingLeave = await leaveRequestModel.create({
      employeeId: activeDirectReport1._id,
      leaveTypeId: sharedLeaveType._id,
      leaveTypeSnapshot: leaveSnap,
      startDate: '2099-05-10',
      endDate: '2099-05-11',
      totalDays: 2,
      isHalfDay: false,
      halfDaySession: null,
      yearBreakdown: [{ year: 2099, days: 2 }],
      excludedDates: [],
      reason: 'Planned vacation',
      reportingManagerId: mgrAEmp._id,
      status: LeaveRequestStatus.PENDING,
      deletedAt: null,
    });
    trackedIds.leaveRequestIds.push(activePendingLeave._id);
    activePendingLeaveId = activePendingLeave._id;

    const wmrPending = await workModeModel.create({
      employeeId: activeDirectReport1._id,
      reportingManagerId: mgrAEmp._id,
      requestType: WorkModeRequestType.WFH,
      startDate: '2099-05-12',
      endDate: '2099-05-12',
      totalDays: 1,
      reason: 'Remote focus sprint',
      status: WorkModeRequestStatus.PENDING,
      deletedAt: null,
    });
    trackedIds.workModeIds.push(wmrPending._id);

    const regPending = await regularizationModel.create({
      employeeId: empProbationBreak._id,
      attendanceId: null,
      attendanceDate: '2099-04-01',
      reason: 'Missed afternoon punch',
      status: RegularizationStatus.PENDING,
      deletedAt: null,
    });
    trackedIds.regularizationIds.push(regPending._id);

    const compOffPending = await compOffModel.create({
      employeeId: activeDirectReport1._id,
      attendanceDate: '2099-03-15',
      overtimeMinutes: 480,
      earnedDays: 1,
      expiryDate: '2099-06-15',
      reason: 'Release deployment support',
      status: CompOffStatus.PENDING,
      deletedAt: null,
    });
    trackedIds.compOffIds.push(compOffPending._id);

    const activePendingExpense = await expenseModel.create({
      employeeId: activeDirectReport1._id,
      reportingManagerId: mgrAEmp._id,
      title: `${runTag} Client Cab`,
      category: ExpenseCategory.TRAVEL,
      amount: Types.Decimal128.fromString('500.00'),
      currency: 'INR',
      expenseDate: now,
      status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
      deletedAt: null,
      createdBy: mgrAUser._id,
      updatedBy: mgrAUser._id,
    });
    trackedIds.expenseIds.push(activePendingExpense._id);

    // 5. Active direct report (will later be reassigned to Manager B) whose approved leave EXCLUDES today -> Not Checked In!
    reassignedTargetEmp = await createEmployeeDoc({
      branchId: sharedBranch._id,
      reportingManagerId: mgrAEmp._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });
    const excludedLeave = await leaveRequestModel.create({
      employeeId: reassignedTargetEmp._id,
      leaveTypeId: sharedLeaveType._id,
      leaveTypeSnapshot: leaveSnap,
      startDate: todayIst,
      endDate: todayIst,
      totalDays: 1,
      isHalfDay: false,
      halfDaySession: null,
      yearBreakdown: [{ year: Number(todayIst.slice(0, 4)), days: 1 }],
      excludedDates: [todayIst],
      reason: 'Leave with today excluded',
      reportingManagerId: mgrAEmp._id,
      status: LeaveRequestStatus.APPROVED,
      deletedAt: null,
    });
    trackedIds.leaveRequestIds.push(excludedLeave._id);

    // 6. PENDING_APPROVAL direct report WITH pre-existing pending leave -> excluded from operational queues!
    const pendingEmp = await createEmployeeDoc({
      branchId: sharedBranch._id,
      reportingManagerId: mgrAEmp._id,
      employmentStatus: EmploymentStatus.PENDING_APPROVAL,
    });
    const pendingEmpLeave = await leaveRequestModel.create({
      employeeId: pendingEmp._id,
      leaveTypeId: sharedLeaveType._id,
      leaveTypeSnapshot: leaveSnap,
      startDate: '2099-07-01',
      endDate: '2099-07-01',
      totalDays: 1,
      isHalfDay: false,
      halfDaySession: null,
      yearBreakdown: [{ year: 2099, days: 1 }],
      excludedDates: [],
      reason: 'Pre-existing pending onboarding leave',
      reportingManagerId: mgrAEmp._id,
      status: LeaveRequestStatus.PENDING,
      deletedAt: null,
    });
    trackedIds.leaveRequestIds.push(pendingEmpLeave._id);

    // 7. RESIGNED direct report WITH pre-existing pending leave, reg, comp-off, expense -> preserved in DB, excluded from operational queues & manager approval!
    resignedSubEmp = await createEmployeeDoc({
      branchId: sharedBranch._id,
      reportingManagerId: mgrAEmp._id,
      employmentStatus: EmploymentStatus.RESIGNED,
    });
    const resignedLeave = await leaveRequestModel.create({
      employeeId: resignedSubEmp._id,
      leaveTypeId: sharedLeaveType._id,
      leaveTypeSnapshot: leaveSnap,
      startDate: '2099-08-01',
      endDate: '2099-08-01',
      totalDays: 1,
      isHalfDay: false,
      halfDaySession: null,
      yearBreakdown: [{ year: 2099, days: 1 }],
      excludedDates: [],
      reason: 'Historical resigned pending leave',
      reportingManagerId: mgrAEmp._id,
      status: LeaveRequestStatus.PENDING,
      deletedAt: null,
    });
    trackedIds.leaveRequestIds.push(resignedLeave._id);

    const resignedReg = await regularizationModel.create({
      employeeId: resignedSubEmp._id,
      attendanceId: null,
      attendanceDate: '2099-08-02',
      reason: 'Historical resigned pending regularization',
      status: RegularizationStatus.PENDING,
      deletedAt: null,
    });
    trackedIds.regularizationIds.push(resignedReg._id);
    resignedPendingRegId = resignedReg._id;

    const resignedCompOff = await compOffModel.create({
      employeeId: resignedSubEmp._id,
      attendanceDate: '2099-08-03',
      overtimeMinutes: 480,
      earnedDays: 1,
      expiryDate: '2099-11-01',
      reason: 'Historical resigned comp-off claim',
      status: CompOffStatus.PENDING,
      deletedAt: null,
    });
    trackedIds.compOffIds.push(resignedCompOff._id);

    const resignedExpense = await expenseModel.create({
      employeeId: resignedSubEmp._id,
      reportingManagerId: mgrAEmp._id,
      title: `${runTag} Historical Resigned Expense`,
      category: ExpenseCategory.OTHER,
      amount: Types.Decimal128.fromString('250.00'),
      currency: 'INR',
      expenseDate: now,
      status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
      deletedAt: null,
      createdBy: mgrAUser._id,
      updatedBy: mgrAUser._id,
    });
    trackedIds.expenseIds.push(resignedExpense._id);
    resignedPendingExpenseId = resignedExpense._id;

    // Manager B separate isolated team (1 active employee with pending leave + 1 active expense under mgrExpOnly)
    const mgrBReport = await createEmployeeDoc({
      branchId: secondBranch._id,
      reportingManagerId: mgrBEmp._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });
    const mgrBLeave = await leaveRequestModel.create({
      employeeId: mgrBReport._id,
      leaveTypeId: sharedLeaveType._id,
      leaveTypeSnapshot: leaveSnap,
      startDate: '2099-09-01',
      endDate: '2099-09-02',
      totalDays: 2,
      isHalfDay: false,
      halfDaySession: null,
      yearBreakdown: [{ year: 2099, days: 2 }],
      excludedDates: [],
      reason: 'Manager B direct report leave',
      reportingManagerId: mgrBEmp._id,
      status: LeaveRequestStatus.PENDING,
      deletedAt: null,
    });
    trackedIds.leaveRequestIds.push(mgrBLeave._id);

    // Expense-only manager direct report
    const expOnlyReport = await createEmployeeDoc({
      branchId: sharedBranch._id,
      reportingManagerId: mgrExpOnlyEmp._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });
    const expOnlyClaim = await expenseModel.create({
      employeeId: expOnlyReport._id,
      reportingManagerId: mgrExpOnlyEmp._id,
      title: `${runTag} ExpenseOnly Team Claim`,
      category: ExpenseCategory.MEALS,
      amount: Types.Decimal128.fromString('300.00'),
      currency: 'INR',
      expenseDate: now,
      status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
      deletedAt: null,
      createdBy: mgrAUser._id,
      updatedBy: mgrAUser._id,
    });
    trackedIds.expenseIds.push(expOnlyClaim._id);
  });

  afterAll(async () => {
    if (connection && connection.readyState === ConnectionStates.connected) {
      await assertIsolatedLocalQaConnection(connection);

      if (trackedIds.expenseIds.length > 0) {
        await expenseModel.deleteMany({ _id: { $in: trackedIds.expenseIds } });
      }
      if (trackedIds.compOffIds.length > 0) {
        await compOffModel.deleteMany({ _id: { $in: trackedIds.compOffIds } });
      }
      if (trackedIds.workModeIds.length > 0) {
        await workModeModel.deleteMany({
          _id: { $in: trackedIds.workModeIds },
        });
      }
      if (trackedIds.regularizationIds.length > 0) {
        await regularizationModel.deleteMany({
          _id: { $in: trackedIds.regularizationIds },
        });
      }
      if (trackedIds.employeeIds.length > 0) {
        await leaveBalanceModel.deleteMany({
          employeeId: { $in: trackedIds.employeeIds },
        });
        await leaveTransactionModel.deleteMany({
          employeeId: { $in: trackedIds.employeeIds },
        });
        await attendanceModel.deleteMany({
          employeeId: { $in: trackedIds.employeeIds },
        });
      }
      const auditTargetIds = [
        ...trackedIds.leaveRequestIds,
        ...trackedIds.regularizationIds,
        ...trackedIds.compOffIds,
        ...trackedIds.workModeIds,
        ...trackedIds.expenseIds,
        ...trackedIds.employeeIds,
      ];
      if (auditTargetIds.length > 0) {
        await auditLogModel.deleteMany({
          targetId: { $in: auditTargetIds },
        });
      }
      if (trackedIds.leaveRequestIds.length > 0) {
        await leaveRequestModel.deleteMany({
          _id: { $in: trackedIds.leaveRequestIds },
        });
      }
      if (trackedIds.attendanceIds.length > 0) {
        await attendanceModel.deleteMany({
          _id: { $in: trackedIds.attendanceIds },
        });
      }
      if (trackedIds.employeeIds.length > 0) {
        await employeeModel.deleteMany({
          _id: { $in: trackedIds.employeeIds },
        });
      }
      if (trackedIds.leaveTypeIds.length > 0) {
        await leaveTypeModel.deleteMany({
          _id: { $in: trackedIds.leaveTypeIds },
        });
      }
      if (trackedIds.holidayIds.length > 0) {
        await holidayModel.deleteMany({ _id: { $in: trackedIds.holidayIds } });
      }
      if (trackedIds.weeklyOffIds.length > 0) {
        await weeklyOffModel.deleteMany({
          _id: { $in: trackedIds.weeklyOffIds },
        });
      }
      if (trackedIds.shiftIds.length > 0) {
        await shiftModel.deleteMany({ _id: { $in: trackedIds.shiftIds } });
      }
      if (trackedIds.branchIds.length > 0) {
        await branchModel.deleteMany({ _id: { $in: trackedIds.branchIds } });
      }
      if (trackedIds.sessionIds.length > 0) {
        await sessionModel.deleteMany({ _id: { $in: trackedIds.sessionIds } });
      }
      if (trackedIds.userIds.length > 0) {
        await userModel.deleteMany({ _id: { $in: trackedIds.userIds } });
      }
      if (trackedIds.roleIds.length > 0) {
        await roleModel.deleteMany({ _id: { $in: trackedIds.roleIds } });
      }
      if (trackedIds.permissionIds.length > 0) {
        await permissionModel.deleteMany({
          _id: { $in: trackedIds.permissionIds },
        });
      }
    }

    if (app) {
      await app.close();
    } else if (moduleRef) {
      await moduleRef.close();
    }
    if (connection && connection.readyState !== ConnectionStates.disconnected) {
      await connection.close();
    }
  });

  it('verifies all required MongoDB compound indexes and transaction capability on isolated local replica set', async () => {
    await assertIsolatedLocalQaConnection(connection!);

    const session = await connection!.startSession();
    try {
      await session.withTransaction(async () => {
        const count = await employeeModel
          .countDocuments({ _id: mgrAEmp._id })
          .session(session);
        expect(count).toBe(1);
      });
    } finally {
      await session.endSession();
    }

    const empIndexes = await employeeModel.collection.indexes();
    const attIndexes = await attendanceModel.collection.indexes();
    const leaveIndexes = await leaveRequestModel.collection.indexes();
    const regIndexes = await regularizationModel.collection.indexes();
    const wmrIndexes = await workModeModel.collection.indexes();
    const compOffIndexes = await compOffModel.collection.indexes();
    const expIndexes = await expenseModel.collection.indexes();

    expect(
      empIndexes.some((i) => i.name === 'ix_employees_manager_status_deleted'),
    ).toBe(true);
    expect(attIndexes.some((i) => i.name === 'uq_attendance_emp_date')).toBe(
      true,
    );
    expect(
      leaveIndexes.some(
        (i) => i.name === 'ix_leave_requests_emp_status_deleted_created',
      ),
    ).toBe(true);
    expect(
      regIndexes.some(
        (i) => i.name === 'ix_regularization_emp_status_deleted_created',
      ),
    ).toBe(true);
    expect(
      wmrIndexes.some((i) => i.name === 'ix_wmr_emp_status_deleted_created'),
    ).toBe(true);
    expect(
      compOffIndexes.some(
        (i) => i.name === 'ix_comp_off_emp_status_deleted_created',
      ),
    ).toBe(true);
    expect(
      expIndexes.some((i) => i.name === 'idx_expenses_emp_status_created'),
    ).toBe(true);
  });

  it('serves accurate Manager Dashboard HTTP overview, enforces lifecycle isolation, preserves historical records, and respects least-privilege RBAC', async () => {
    const httpServer = app!.getHttpServer();

    // 1. Manager A GET /api/v1/dashboard/manager (even with spoofed ?managerId=mgrB query param)
    const resA = await request(httpServer)
      .get(`/api/v1/dashboard/manager?managerId=${mgrBEmp._id.toHexString()}`)
      .set('Cookie', mgrACookie)
      .expect(HttpStatus.OK);

    const bodyA = resA.body as ApiEnvelope<ManagerDashboardResponseDto>;
    expect(bodyA.success).toBe(true);
    expect(bodyA.data.teamOverview).toEqual({
      totalDirectReports: 7,
      activeTeamMembers: 5,
      pendingApprovalEmployees: 1,
      separatedEmployees: 1,
    });
    expect(bodyA.data.todayAttendance).toMatchObject({
      attendanceDate: todayIst,
      activeTeamMembers: 5,
      eligibleTeamMembers: 5,
      present: 2, // activeDirectReport1 (CHECKED_IN late) + empProbationBreak (ON_BREAK)
      currentlyCheckedIn: 1,
      onBreak: 1,
      late: 2, // activeDirectReport1 (CHECKED_IN late) + empNoticeIncomplete (INCOMPLETE late)
      incomplete: 1,
      absent: 0,
      onLeave: 1, // empOnLeave (approved leave without excludedDates)
      notCheckedIn: 1, // reassignedTargetEmp (excludedDates=[todayIst])
      weeklyOffOrHoliday: 0,
    });
    // Excludes PENDING_APPROVAL and RESIGNED subordinates' pending requests
    expect(bodyA.data.pendingApprovals).toEqual({
      leaveRequests: 1,
      workModeRequests: 1,
      regularizations: 1,
      compOffRequests: 1,
      expenseApprovals: 1,
    });

    // Historical pending requests for RESIGNED subordinate are intact in MongoDB (not deleted/auto-rejected)
    const regStillIntact = await regularizationModel
      .findById(resignedPendingRegId)
      .lean();
    expect(regStillIntact).toBeTruthy();
    expect(regStillIntact?.deletedAt).toBeNull();
    expect(regStillIntact?.status).toBe(RegularizationStatus.PENDING);

    // Manager attempting to approve pre-existing pending regularization of RESIGNED subordinate gets 403 FORBIDDEN
    await request(httpServer)
      .patch(
        `/api/v1/attendance/regularizations/${resignedPendingRegId.toHexString()}/approve`,
      )
      .set('Cookie', mgrACookie)
      .send({
        reviewRemarks: 'Attempting manager approval on resigned employee',
      })
      .expect(HttpStatus.FORBIDDEN);

    // Manager attempting to approve pre-existing expense of RESIGNED subordinate gets 403 FORBIDDEN
    await expect(
      expensesService.processManagerApproval(
        mgrAUser._id,
        resignedPendingExpenseId,
        {
          decision: ExpenseApprovalDecision.APPROVE,
          remarks: 'Attempt on resigned',
        },
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

    // Manager A can view pending leave detail with leave_requests.view_pending_approvals
    await request(httpServer)
      .get(`/api/v1/leaves/requests/${activePendingLeaveId.toHexString()}`)
      .set('Cookie', mgrACookie)
      .expect(HttpStatus.OK);

    // 2. Manager Expense-Only sees null for todayAttendance & non-expense approvals
    const resExpOnly = await request(httpServer)
      .get('/api/v1/dashboard/manager')
      .set('Cookie', mgrExpOnlyCookie)
      .expect(HttpStatus.OK);
    const bodyExp = resExpOnly.body as ApiEnvelope<ManagerDashboardResponseDto>;
    expect(bodyExp.data.teamOverview.activeTeamMembers).toBe(1);
    expect(bodyExp.data.todayAttendance).toBeNull();
    expect(bodyExp.data.pendingApprovals).toEqual({
      leaveRequests: null,
      workModeRequests: null,
      regularizations: null,
      compOffRequests: null,
      expenseApprovals: 1,
    });

    // 3. Cross-manager isolation: Manager B sees ONLY Manager B's team
    const resB = await request(httpServer)
      .get('/api/v1/dashboard/manager')
      .set('Cookie', mgrBCookie)
      .expect(HttpStatus.OK);
    const bodyB = resB.body as ApiEnvelope<ManagerDashboardResponseDto>;
    expect(bodyB.data.teamOverview.totalDirectReports).toBe(1);
    expect(bodyB.data.pendingApprovals.leaveRequests).toBe(1);

    // 4. Standalone HR with 0 direct reports -> 403 FORBIDDEN on both endpoints
    await request(httpServer)
      .get('/api/v1/dashboard/manager')
      .set('Cookie', hrStandaloneCookie)
      .expect(HttpStatus.FORBIDDEN);
    await request(httpServer)
      .get('/api/v1/dashboard/manager/attendance/today')
      .set('Cookie', hrStandaloneCookie)
      .expect(HttpStatus.FORBIDDEN);

    // 5. Pure ESS -> 403 FORBIDDEN; Resigned manager -> 403 FORBIDDEN; Unauthenticated -> 401
    await request(httpServer)
      .get('/api/v1/dashboard/manager')
      .set('Cookie', essCookie)
      .expect(HttpStatus.FORBIDDEN);
    await request(httpServer)
      .get('/api/v1/dashboard/manager')
      .set('Cookie', resignedMgrCookie)
      .expect(HttpStatus.FORBIDDEN);
    await request(httpServer)
      .get('/api/v1/dashboard/manager')
      .expect(HttpStatus.UNAUTHORIZED);

    // 6. Reporting manager reassignment updates BOTH managers' counts immediately
    await employeeModel.updateOne(
      { _id: reassignedTargetEmp._id },
      { $set: { reportingManagerId: mgrBEmp._id } },
    );

    const [resAAfter, resBAfter] = await Promise.all([
      request(httpServer)
        .get('/api/v1/dashboard/manager')
        .set('Cookie', mgrACookie)
        .expect(HttpStatus.OK),
      request(httpServer)
        .get('/api/v1/dashboard/manager')
        .set('Cookie', mgrBCookie)
        .expect(HttpStatus.OK),
    ]);
    expect(resAAfter.body.data.teamOverview.activeTeamMembers).toBe(4);
    expect(resAAfter.body.data.todayAttendance.notCheckedIn).toBe(0);
    expect(resBAfter.body.data.teamOverview.activeTeamMembers).toBe(2);
  });

  it('scales cleanly across 1,000 and 5,000 employees using IXSCAN (zero COLLSCAN) with bounded query count, docs examined, and low latency', async () => {
    const scaleAuth1K = await createAuthActor([
      PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
      PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
      PermissionKeys.ATTENDANCE_APPROVE,
      PermissionKeys.COMP_OFF_VIEW_TEAM,
      PermissionKeys.EXPENSES_MANAGER_APPROVE,
    ]);
    const scaleMgr1K = await createEmployeeDoc({
      branchId: sharedBranch._id,
      userId: scaleAuth1K.user._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });

    const scaleAuth5K = await createAuthActor([
      PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
      PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
      PermissionKeys.ATTENDANCE_APPROVE,
      PermissionKeys.COMP_OFF_VIEW_TEAM,
      PermissionKeys.EXPENSES_MANAGER_APPROVE,
    ]);
    const scaleMgr5K = await createEmployeeDoc({
      branchId: sharedBranch._id,
      userId: scaleAuth5K.user._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });

    const branches = [sharedBranch._id, secondBranch._id, thirdBranch._id];
    const otherMgrIds = Array.from({ length: 99 }, () => new Types.ObjectId());
    const futureYearDate = '2098-11-15';
    const shiftSnapshot = {
      name: sharedShift.name,
      code: sharedShift.code,
      startTime: sharedShift.startTime,
      endTime: sharedShift.endTime,
      isOvernight: sharedShift.isOvernight,
      gracePeriodMinutes: sharedShift.gracePeriodMinutes,
      breakDurationMinutes: sharedShift.breakDurationMinutes,
      minWorkMinutesForFullDay: sharedShift.minWorkMinutesForFullDay,
      minWorkMinutesForHalfDay: sharedShift.minWorkMinutesForHalfDay,
      overtimeThresholdMinutes: sharedShift.overtimeThresholdMinutes,
    };
    const leaveSnap = {
      name: sharedLeaveType.name,
      code: sharedLeaveType.code,
      isPaid: sharedLeaveType.isPaid,
      allowHalfDay: sharedLeaveType.allowHalfDay,
      deductWeekends: sharedLeaveType.deductWeekends,
      deductHolidays: sharedLeaveType.deductHolidays,
    };

    const seedBatch = async (
      startIndex: number,
      count: number,
      reportOwnerId: Types.ObjectId,
      reportCount: number,
    ): Promise<Types.ObjectId[]> => {
      const batchEmployees: Array<Record<string, unknown>> = [];
      const reportIds: Types.ObjectId[] = [];
      const allBatchEmpIds: Types.ObjectId[] = [];

      for (let offset = 0; offset < count; offset++) {
        const i = startIndex + offset;
        const empId = new Types.ObjectId();
        allBatchEmpIds.push(empId);
        const isTargetReport = offset < reportCount;
        if (isTargetReport) {
          reportIds.push(empId);
        }
        const code = `${runTag}-S${String(i).padStart(4, '0')}`;
        batchEmployees.push({
          _id: empId,
          userId: null,
          employeeCode: code,
          firstName: `ScaleF${i}`,
          lastName: `ScaleL${i}`,
          workEmail: `${code.toLowerCase()}@scale-qa.example.test`,
          dateOfJoining: new Date('2025-01-01T00:00:00.000Z'),
          lastWorkingDate: null,
          terminationDate: null,
          departmentId: new Types.ObjectId(),
          designationId: new Types.ObjectId(),
          branchId: branches[i % branches.length],
          shiftId: sharedShift._id,
          reportingManagerId: isTargetReport
            ? reportOwnerId
            : otherMgrIds[i % otherMgrIds.length],
          employmentType: EmploymentType.FULL_TIME,
          employmentStatus: EmploymentStatus.ACTIVE,
          isRemoteAllowed: false,
          deletedAt: null,
        });
      }

      await employeeModel.insertMany(batchEmployees, { ordered: false });
      trackedIds.employeeIds.push(...allBatchEmpIds);

      const bulkAttIds: Types.ObjectId[] = [];
      const bulkAttendance = allBatchEmpIds.map((empId, idx) => {
        const id = new Types.ObjectId();
        bulkAttIds.push(id);
        return {
          _id: id,
          employeeId: empId,
          attendanceDate: futureYearDate,
          date: new Date(`${futureYearDate}T00:00:00.000Z`),
          shiftId: sharedShift._id,
          shiftSnapshot,
          status:
            idx % 3 === 0
              ? AttendanceStatus.CHECKED_IN
              : AttendanceStatus.PRESENT,
          workMode: WorkMode.OFFICE,
          checkInSource: AttendanceSource.WEB,
          checkInTime: new Date(`${futureYearDate}T03:45:00.000Z`),
          isLate: idx % 5 === 0,
          deletedAt: null,
        };
      });
      await attendanceModel.insertMany(bulkAttendance, { ordered: false });
      trackedIds.attendanceIds.push(...bulkAttIds);

      const leaveSliceCount = Math.min(allBatchEmpIds.length, 250);
      const bulkLeaves = Array.from({ length: leaveSliceCount }, (_, idx) => {
        const id = new Types.ObjectId();
        trackedIds.leaveRequestIds.push(id);
        return {
          _id: id,
          employeeId: allBatchEmpIds[idx],
          leaveTypeId: sharedLeaveType._id,
          leaveTypeSnapshot: leaveSnap,
          startDate: '2098-12-10',
          endDate: '2098-12-10',
          totalDays: 1,
          isHalfDay: false,
          halfDaySession: null,
          yearBreakdown: [{ year: 2098, days: 1 }],
          excludedDates: [],
          reason: `Scale leave ${startIndex + idx}`,
          reportingManagerId:
            idx < reportCount ? reportOwnerId : otherMgrIds[idx % 99],
          status: LeaveRequestStatus.PENDING,
          deletedAt: null,
        };
      });
      await leaveRequestModel.insertMany(bulkLeaves, { ordered: false });

      return reportIds;
    };

    // Phase A: 1,000-employee org baseline (team=20 under scaleMgr1K across 3 branches)
    await seedBatch(0, 1000, scaleMgr1K._id, 20);
    const db = connection!.db!;
    await db.setProfilingLevel('all');
    const started1K = new Date();
    const t0_1k = performance.now();
    const res1K = await managerDashboardService.getOverview(
      scaleAuth1K.user._id,
      scaleAuth1K.user.roleIds,
      {
        targetDate: futureYearDate,
        referenceNow: new Date(`${futureYearDate}T08:00:00.000Z`),
      },
    );
    const elapsed1K = performance.now() - t0_1k;
    const ops1K = await db
      .collection('system.profile')
      .find({
        ts: { $gte: started1K },
        ns: { $regex: /^crm_hrms_manager_dashboard_qa\./ },
        op: { $in: ['query', 'command'] },
        'command.aggregate': { $ne: 'system.profile' },
        'command.profile': { $exists: false },
      })
      .toArray();
    await db.setProfilingLevel('off');

    expect(res1K.teamOverview.activeTeamMembers).toBe(20);
    expect(res1K.todayAttendance?.present).toBe(20);
    expect(res1K.pendingApprovals.leaveRequests).toBe(20);
    expect(ops1K.length).toBeLessThanOrEqual(25);
    console.info(
      `[1K_BENCHMARK] getOverview(team=20, orgEmployees=1000): elapsedMs=${elapsed1K.toFixed(2)}, mongoOps=${ops1K.length}`,
    );

    // Phase B: Add 4,000 more employees -> 5,000-employee org (team=50 under scaleMgr5K)
    const scaleReportIds = await seedBatch(1000, 4000, scaleMgr5K._id, 50);

    // 1. Verify IXSCAN + strict totalDocsExamined bounds across 5,000 documents (zero COLLSCAN)
    const empExplain = await employeeModel
      .find({
        reportingManagerId: scaleMgr5K._id,
        _id: { $ne: scaleMgr5K._id },
        employmentStatus: {
          $in: [
            EmploymentStatus.ACTIVE,
            EmploymentStatus.PROBATION,
            EmploymentStatus.NOTICE_PERIOD,
          ],
        },
        deletedAt: null,
      })
      .explain('executionStats');
    const empPlan = planUsesIxScanWithoutCollScan(empExplain);
    expect(empPlan.hasIxScan).toBe(true);
    expect(empPlan.hasCollScan).toBe(false);
    expect(extractTotalDocsExamined(empExplain)).toBeLessThanOrEqual(60);

    const attExplain = await attendanceModel
      .find({
        employeeId: { $in: scaleReportIds },
        attendanceDate: { $in: [futureYearDate] },
        deletedAt: null,
      })
      .explain('executionStats');
    const attPlan = planUsesIxScanWithoutCollScan(attExplain);
    expect(attPlan.hasIxScan).toBe(true);
    expect(attPlan.hasCollScan).toBe(false);
    expect(extractTotalDocsExamined(attExplain)).toBeLessThanOrEqual(60);

    const leaveExplain = await leaveRequestModel
      .find({
        employeeId: { $in: scaleReportIds },
        status: LeaveRequestStatus.PENDING,
        deletedAt: null,
      })
      .explain('executionStats');
    const leavePlan = planUsesIxScanWithoutCollScan(leaveExplain);
    expect(leavePlan.hasIxScan).toBe(true);
    expect(leavePlan.hasCollScan).toBe(false);
    expect(extractTotalDocsExamined(leaveExplain)).toBeLessThanOrEqual(60);

    // 2. Measure 5K latency and exact query execution count
    await db.setProfilingLevel('all');
    const started5K = new Date();
    const t0_5k = performance.now();
    const scaleRes = await managerDashboardService.getOverview(
      scaleAuth5K.user._id,
      scaleAuth5K.user.roleIds,
      {
        targetDate: futureYearDate,
        referenceNow: new Date(`${futureYearDate}T08:00:00.000Z`),
      },
    );
    const elapsedMs = performance.now() - t0_5k;

    const profiledOps = await db
      .collection('system.profile')
      .find({
        ts: { $gte: started5K },
        ns: { $regex: /^crm_hrms_manager_dashboard_qa\./ },
        op: { $in: ['query', 'command'] },
        'command.aggregate': { $ne: 'system.profile' },
        'command.profile': { $exists: false },
      })
      .toArray();
    await db.setProfilingLevel('off');

    console.info(
      `[5K_BENCHMARK] getOverview(team=50, orgEmployees=5000): elapsedMs=${elapsedMs.toFixed(2)}, mongoOps=${profiledOps.length}`,
    );

    expect(scaleRes.teamOverview.totalDirectReports).toBe(50);
    expect(scaleRes.teamOverview.activeTeamMembers).toBe(50);
    expect(scaleRes.todayAttendance?.present).toBe(50);
    expect(scaleRes.pendingApprovals.leaveRequests).toBe(50);
    expect(elapsedMs).toBeLessThan(1000);
    // Bounded O(branches + domains) query count unchanged from 1K -> 5K (zero N+1 per-employee queries)
    expect(profiledOps.length).toBeLessThanOrEqual(25);
    expect(Math.abs(profiledOps.length - ops1K.length)).toBeLessThanOrEqual(2);

    // Also measure HTTP route latency under 5,000-employee load
    const httpT0 = performance.now();
    await request(app!.getHttpServer())
      .get('/api/v1/dashboard/manager')
      .set('Cookie', scaleAuth5K.cookie)
      .expect(HttpStatus.OK);
    const httpElapsedMs = performance.now() - httpT0;
    console.info(
      `[5K_BENCHMARK] HTTP GET /api/v1/dashboard/manager: elapsedMs=${httpElapsedMs.toFixed(2)}`,
    );
    expect(httpElapsedMs).toBeLessThan(1000);

    const empHttpT0 = performance.now();
    const empScaleRes = await request(app!.getHttpServer())
      .get(
        '/api/v1/dashboard/manager/attendance/today/employees?page=1&limit=25',
      )
      .set('Cookie', scaleAuth5K.cookie)
      .expect(HttpStatus.OK);
    const empHttpElapsedMs = performance.now() - empHttpT0;
    console.info(
      `[5K_BENCHMARK] HTTP GET /api/v1/dashboard/manager/attendance/today/employees: elapsedMs=${empHttpElapsedMs.toFixed(2)}`,
    );
    expect(empHttpElapsedMs).toBeLessThan(1000);
    expect(empScaleRes.body.data.meta.total).toBe(50);
    expect(empScaleRes.body.data.items).toHaveLength(25);
  });

  it('verifies half-day unpunched leave placeholder handling, leave-only RBAC isolation, and concurrent approval race protection + AuditLog across all workflows', async () => {
    const httpServer = app!.getHttpServer();
    const mgrAuth = await createAuthActor([
      PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
      PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
      PermissionKeys.LEAVE_REQUESTS_APPROVE,
      PermissionKeys.LEAVE_REQUESTS_REJECT,
      PermissionKeys.COMP_OFF_VIEW_TEAM,
      PermissionKeys.COMP_OFF_REVIEW,
      PermissionKeys.ATTENDANCE_APPROVE,
      PermissionKeys.ATTENDANCE_CREATE,
      PermissionKeys.EXPENSES_MANAGER_APPROVE,
    ]);
    const mgrEmp = await createEmployeeDoc({
      branchId: sharedBranch._id,
      userId: mgrAuth.user._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });

    const leaveOnlyMgrAuth = await createAuthActor([
      PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
      PermissionKeys.LEAVE_REQUESTS_APPROVE,
    ]);
    const leaveOnlyMgrEmp = await createEmployeeDoc({
      branchId: sharedBranch._id,
      userId: leaveOnlyMgrAuth.user._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });

    const report = await createEmployeeDoc({
      branchId: sharedBranch._id,
      reportingManagerId: mgrEmp._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });
    await createEmployeeDoc({
      branchId: sharedBranch._id,
      reportingManagerId: leaveOnlyMgrEmp._id,
      employmentStatus: EmploymentStatus.ACTIVE,
    });

    // 1. Half-day approved leave placeholder (checkInTime: null, leaveRequestId present) must count onLeave, NOT present
    const hdDate = '2099-03-10';
    const hdLeaveId = new Types.ObjectId();
    const shiftSnapshot = {
      name: sharedShift.name,
      code: sharedShift.code,
      startTime: sharedShift.startTime,
      endTime: sharedShift.endTime,
      isOvernight: sharedShift.isOvernight,
      gracePeriodMinutes: sharedShift.gracePeriodMinutes,
      breakDurationMinutes: sharedShift.breakDurationMinutes,
      minWorkMinutesForFullDay: sharedShift.minWorkMinutesForFullDay,
      minWorkMinutesForHalfDay: sharedShift.minWorkMinutesForHalfDay,
      overtimeThresholdMinutes: sharedShift.overtimeThresholdMinutes,
    };
    const hdAtt = await attendanceModel.create({
      employeeId: report._id,
      attendanceDate: hdDate,
      date: new Date(`${hdDate}T00:00:00.000Z`),
      shiftId: sharedShift._id,
      shiftSnapshot,
      status: AttendanceStatus.HALF_DAY,
      leaveRequestId: hdLeaveId,
      checkInTime: null,
      checkOutTime: null,
      deletedAt: null,
    });
    trackedIds.attendanceIds.push(hdAtt._id);

    const beforePunch = await managerDashboardService.getOverview(
      mgrAuth.user._id,
      mgrAuth.user.roleIds,
      {
        targetDate: hdDate,
        referenceNow: new Date(`${hdDate}T12:00:00+05:30`),
      },
    );
    expect(beforePunch.todayAttendance?.onLeave).toBe(1);
    expect(beforePunch.todayAttendance?.present).toBe(0);

    // Leave-only manager gets todayAttendance=null and 403 on /dashboard/manager/attendance/today
    const resLeaveOnly = await request(httpServer)
      .get('/api/v1/dashboard/manager')
      .set('Cookie', leaveOnlyMgrAuth.cookie)
      .expect(HttpStatus.OK);
    expect(resLeaveOnly.body.data.todayAttendance).toBeNull();
    expect(resLeaveOnly.body.data.pendingApprovals.leaveRequests).toBe(0);

    await request(httpServer)
      .get('/api/v1/dashboard/manager/attendance/today')
      .set('Cookie', leaveOnlyMgrAuth.cookie)
      .expect(HttpStatus.FORBIDDEN);

    // 2. Concurrent approval race tests with real MongoDB replica-set transactions
    const bal = await leaveBalanceModel.create({
      employeeId: report._id,
      leaveTypeId: sharedLeaveType._id,
      year: 2099,
      allocatedDays: 10,
      carriedForwardDays: 0,
      creditedDays: 0,
      debitedDays: 0,
      pendingDays: 1,
      usedDays: 0,
      availableBalance: 9,
      deletedAt: null,
    });
    const leaveSnap = {
      name: sharedLeaveType.name,
      code: sharedLeaveType.code,
      isPaid: sharedLeaveType.isPaid,
      allowHalfDay: sharedLeaveType.allowHalfDay,
      deductWeekends: sharedLeaveType.deductWeekends,
      deductHolidays: sharedLeaveType.deductHolidays,
    };
    const raceLeave = await leaveRequestModel.create({
      employeeId: report._id,
      leaveTypeId: sharedLeaveType._id,
      leaveTypeSnapshot: leaveSnap,
      startDate: '2099-04-15',
      endDate: '2099-04-15',
      totalDays: 1,
      isHalfDay: false,
      halfDaySession: null,
      yearBreakdown: [{ year: 2099, days: 1 }],
      excludedDates: [],
      reason: 'Race test leave',
      reportingManagerId: mgrEmp._id,
      status: LeaveRequestStatus.PENDING,
      deletedAt: null,
    });
    trackedIds.leaveRequestIds.push(raceLeave._id);

    const [lr1, lr2] = await Promise.all([
      request(httpServer)
        .patch(`/api/v1/leaves/requests/${raceLeave._id.toHexString()}/approve`)
        .set('Cookie', mgrAuth.cookie)
        .send({ remarks: 'Approve race 1' }),
      request(httpServer)
        .patch(`/api/v1/leaves/requests/${raceLeave._id.toHexString()}/approve`)
        .set('Cookie', mgrAuth.cookie)
        .send({ remarks: 'Approve race 2' }),
    ]);
    expect([lr1.status, lr2.status].sort()).toEqual([200, 409]);

    const updatedBal = await leaveBalanceModel.findById(bal._id).lean();
    expect(updatedBal?.usedDays).toBe(1);
    expect(updatedBal?.pendingDays).toBe(0);
    expect(
      await auditLogModel.countDocuments({ targetId: raceLeave._id }),
    ).toBe(1);

    // Concurrent Regularization approve vs reject
    const raceReg = await regularizationModel.create({
      employeeId: report._id,
      attendanceId: null,
      attendanceDate: '2099-04-16',
      requestedCheckInTime: new Date('2099-04-16T03:30:00.000Z'),
      requestedCheckOutTime: new Date('2099-04-16T12:30:00.000Z'),
      reason: 'Race test regularization',
      status: RegularizationStatus.PENDING,
      deletedAt: null,
    });
    trackedIds.regularizationIds.push(raceReg._id);

    const [rr1, rr2] = await Promise.all([
      request(httpServer)
        .patch(
          `/api/v1/attendance/regularizations/${raceReg._id.toHexString()}/approve`,
        )
        .set('Cookie', mgrAuth.cookie)
        .send({ reviewRemarks: 'Approved by manager' }),
      request(httpServer)
        .patch(
          `/api/v1/attendance/regularizations/${raceReg._id.toHexString()}/reject`,
        )
        .set('Cookie', mgrAuth.cookie)
        .send({ reason: 'Rejected in race' }),
    ]);
    expect([rr1.status, rr2.status].sort()).toEqual([200, 409]);
    expect(await auditLogModel.countDocuments({ targetId: raceReg._id })).toBe(
      1,
    );

    // Concurrent On-Duty approve x2 + invalid status transition reject
    const raceWmr = await workModeModel.create({
      employeeId: report._id,
      reportingManagerId: mgrEmp._id,
      requestType: WorkModeRequestType.ON_DUTY,
      startDate: '2099-04-18',
      endDate: '2099-04-18',
      totalDays: 1,
      reason: 'On duty race test',
      status: WorkModeRequestStatus.PENDING,
      deletedAt: null,
    });
    trackedIds.workModeIds.push(raceWmr._id);

    const [wr1, wr2] = await Promise.all([
      request(httpServer)
        .patch(
          `/api/v1/attendance/work-mode-requests/${raceWmr._id.toHexString()}/approve`,
        )
        .set('Cookie', mgrAuth.cookie)
        .send({ reviewRemarks: 'Approve on-duty' }),
      request(httpServer)
        .patch(
          `/api/v1/attendance/work-mode-requests/${raceWmr._id.toHexString()}/approve`,
        )
        .set('Cookie', mgrAuth.cookie)
        .send({ reviewRemarks: 'Duplicate approve on-duty' }),
    ]);
    expect([wr1.status, wr2.status].sort()).toEqual([200, 409]);
    await request(httpServer)
      .patch(
        `/api/v1/attendance/work-mode-requests/${raceWmr._id.toHexString()}/reject`,
      )
      .set('Cookie', mgrAuth.cookie)
      .send({ reason: 'Cannot reject approved' })
      .expect(HttpStatus.CONFLICT);
    expect(await auditLogModel.countDocuments({ targetId: raceWmr._id })).toBe(
      1,
    );

    // Concurrent Comp-Off review x2
    const raceCompOff = await compOffModel.create({
      employeeId: report._id,
      attendanceDate: '2099-04-19',
      overtimeMinutes: 480,
      earnedDays: 1,
      expiryDate: '2099-07-18',
      reason: 'Comp-off race test',
      status: CompOffStatus.PENDING,
      deletedAt: null,
    });
    trackedIds.compOffIds.push(raceCompOff._id);

    const [cr1, cr2] = await Promise.all([
      request(httpServer)
        .patch(
          `/api/v1/leaves/comp-off/${raceCompOff._id.toHexString()}/review`,
        )
        .set('Cookie', mgrAuth.cookie)
        .send({ status: 'APPROVED', earnedDays: 1, remarks: 'Race 1' }),
      request(httpServer)
        .patch(
          `/api/v1/leaves/comp-off/${raceCompOff._id.toHexString()}/review`,
        )
        .set('Cookie', mgrAuth.cookie)
        .send({ status: 'APPROVED', earnedDays: 1, remarks: 'Race 2' }),
    ]);
    const compOffStatuses = [cr1.status, cr2.status].sort((a, b) => a - b);
    expect(compOffStatuses[0]).toBe(200);
    expect([400, 409]).toContain(compOffStatuses[1]);
    expect(
      await auditLogModel.countDocuments({ targetId: raceCompOff._id }),
    ).toBe(1);

    // Concurrent Expense manager approval race
    const raceExpense = await expenseModel.create({
      employeeId: report._id,
      reportingManagerId: mgrEmp._id,
      title: `${runTag} Race Expense`,
      category: ExpenseCategory.TRAVEL,
      amount: Types.Decimal128.fromString('450.00'),
      currency: 'INR',
      expenseDate: new Date(),
      status: ExpenseStatus.PENDING_MANAGER_APPROVAL,
      deletedAt: null,
      createdBy: mgrAuth.user._id,
      updatedBy: mgrAuth.user._id,
    });
    trackedIds.expenseIds.push(raceExpense._id);

    const expResults = await Promise.allSettled([
      expensesService.processManagerApproval(
        mgrAuth.user._id,
        raceExpense._id,
        {
          decision: ExpenseApprovalDecision.APPROVE,
          remarks: 'Approve expense 1',
        },
      ),
      expensesService.processManagerApproval(
        mgrAuth.user._id,
        raceExpense._id,
        {
          decision: ExpenseApprovalDecision.APPROVE,
          remarks: 'Approve expense 2',
        },
      ),
    ]);
    expect(expResults.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(expResults.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(
      await auditLogModel.countDocuments({ targetId: raceExpense._id }),
    ).toBe(1);
  });

  it('verifies GET /api/v1/dashboard/manager/attendance/today/employees HTTP KPI parity, active break elapsed time, search/pagination, privacy, dept/desig lookup without HR perms, and cross-manager isolation', async () => {
    const httpServer = app!.getHttpServer();

    const tempDeptId = new Types.ObjectId();
    const tempDesigId = new Types.ObjectId();
    await Promise.all([
      connection!.collection('departments').insertOne({
        _id: tempDeptId,
        name: `${runTag} Platform Eng`,
        code: `${runTag.slice(-6)}ENG`,
        isActive: true,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      connection!.collection('designations').insertOne({
        _id: tempDesigId,
        name: `${runTag} Senior Engineer`,
        code: `${runTag.slice(-6)}SEN`,
        isActive: true,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    ]);

    try {
      const mgrTeamAuth = await createAuthActor([
        PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
      ]);
      const mgrTeamEmp = await createEmployeeDoc({
        branchId: sharedBranch._id,
        userId: mgrTeamAuth.user._id,
        employmentStatus: EmploymentStatus.ACTIVE,
      });

      const leaveOnlyAuth = await createAuthActor([
        PermissionKeys.LEAVE_REQUESTS_APPROVE,
      ]);
      const leaveOnlyEmp = await createEmployeeDoc({
        branchId: sharedBranch._id,
        userId: leaveOnlyAuth.user._id,
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      await createEmployeeDoc({
        branchId: sharedBranch._id,
        reportingManagerId: leaveOnlyEmp._id,
        employmentStatus: EmploymentStatus.ACTIVE,
      });

      const empBreak = await createEmployeeDoc({
        branchId: sharedBranch._id,
        reportingManagerId: mgrTeamEmp._id,
        departmentId: tempDeptId,
        designationId: tempDesigId,
        firstName: 'Zoya',
        lastName: 'BreakTester',
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      const empLate = await createEmployeeDoc({
        branchId: sharedBranch._id,
        reportingManagerId: mgrTeamEmp._id,
        departmentId: tempDeptId,
        designationId: tempDesigId,
        firstName: 'Yash',
        lastName: 'LateTester',
        employmentStatus: EmploymentStatus.PROBATION,
      });
      const empNotIn = await createEmployeeDoc({
        branchId: sharedBranch._id,
        reportingManagerId: mgrTeamEmp._id,
        firstName: 'Vikram',
        lastName: 'MissingPunch',
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      const empHalfLeave = await createEmployeeDoc({
        branchId: sharedBranch._id,
        reportingManagerId: mgrTeamEmp._id,
        firstName: 'Tara',
        lastName: 'HalfLeave',
        employmentStatus: EmploymentStatus.ACTIVE,
      });

      const shiftSnap = {
        name: sharedShift.name,
        code: sharedShift.code,
        startTime: sharedShift.startTime,
        endTime: sharedShift.endTime,
        isOvernight: sharedShift.isOvernight,
        gracePeriodMinutes: sharedShift.gracePeriodMinutes,
        breakDurationMinutes: sharedShift.breakDurationMinutes,
        minWorkMinutesForFullDay: sharedShift.minWorkMinutesForFullDay,
        minWorkMinutesForHalfDay: sharedShift.minWorkMinutesForHalfDay,
        overtimeThresholdMinutes: sharedShift.overtimeThresholdMinutes,
      };
      const breakStart = new Date(Date.now() - 18 * 60 * 1000);
      const breakAtt = await attendanceModel.create({
        employeeId: empBreak._id,
        attendanceDate: todayIst,
        date: new Date(`${todayIst}T00:00:00.000Z`),
        shiftId: sharedShift._id,
        shiftSnapshot: shiftSnap,
        status: AttendanceStatus.ON_BREAK,
        workMode: WorkMode.OFFICE,
        checkInSource: AttendanceSource.WEB,
        checkInTime: new Date(Date.now() - 90 * 60 * 1000),
        checkInIp: '192.168.1.50',
        checkInLocation: { latitude: 19.07, longitude: 72.87 },
        checkInNotes: 'Internal check-in note must not leak',
        isLate: false,
        lateMinutes: 0,
        totalBreakMinutes: 15,
        breaks: [
          {
            startTime: new Date(Date.now() - 50 * 60 * 1000),
            endTime: new Date(Date.now() - 35 * 60 * 1000),
            durationMinutes: 15,
            type: BreakType.TEA,
          },
          {
            startTime: breakStart,
            endTime: null,
            durationMinutes: null,
            type: BreakType.LUNCH,
          },
        ],
        deletedAt: null,
      });
      const lateAtt = await attendanceModel.create({
        employeeId: empLate._id,
        attendanceDate: todayIst,
        date: new Date(`${todayIst}T00:00:00.000Z`),
        shiftId: sharedShift._id,
        shiftSnapshot: shiftSnap,
        status: AttendanceStatus.CHECKED_IN,
        workMode: WorkMode.OFFICE,
        checkInSource: AttendanceSource.WEB,
        checkInTime: new Date(Date.now() - 60 * 60 * 1000),
        isLate: true,
        lateMinutes: 22,
        deletedAt: null,
      });
      const halfLeaveAtt = await attendanceModel.create({
        employeeId: empHalfLeave._id,
        attendanceDate: todayIst,
        date: new Date(`${todayIst}T00:00:00.000Z`),
        shiftId: sharedShift._id,
        shiftSnapshot: shiftSnap,
        status: AttendanceStatus.HALF_DAY,
        workMode: WorkMode.OFFICE,
        checkInSource: AttendanceSource.SYSTEM,
        checkInTime: null,
        checkOutTime: null,
        leaveRequestId: new Types.ObjectId(),
        deletedAt: null,
      });
      trackedIds.attendanceIds.push(
        breakAtt._id,
        lateAtt._id,
        halfLeaveAtt._id,
      );

      const summaryRes = await request(httpServer)
        .get('/api/v1/dashboard/manager')
        .set('Cookie', mgrTeamAuth.cookie)
        .expect(HttpStatus.OK);
      const summary = (
        summaryRes.body as {
          data: { todayAttendance: ManagerTodayAttendanceDto };
        }
      ).data.todayAttendance;
      expect(summary).toMatchObject({
        activeTeamMembers: 4,
        present: 2,
        currentlyCheckedIn: 1,
        onBreak: 1,
        late: 1,
        onLeave: 1,
        notCheckedIn: 1,
      });

      // ON_BREAK returns Zoya with dept/desig without departments.view, active break elapsed ~18m, closed break 15m, and zero PII/geo/IP fields
      const breakListRes = await request(httpServer)
        .get(
          '/api/v1/dashboard/manager/attendance/today/employees?category=ON_BREAK',
        )
        .set('Cookie', mgrTeamAuth.cookie)
        .expect(HttpStatus.OK);
      const breakBody = breakListRes.body as {
        data: {
          items: ManagerTeamAttendanceItemDto[];
          meta: { total: number };
        };
      };
      expect(breakBody.data.meta.total).toBe(1);
      const zoyaRow = breakBody.data.items[0];
      expect(zoyaRow.employee).toMatchObject({
        employeeCode: empBreak.employeeCode,
        fullName: 'Zoya BreakTester',
        department: {
          id: tempDeptId.toHexString(),
          name: `${runTag} Platform Eng`,
        },
        designation: {
          id: tempDesigId.toHexString(),
          name: `${runTag} Senior Engineer`,
        },
      });
      expect(zoyaRow.totalBreakMinutes).toBe(15);
      expect(zoyaRow.activeBreak?.type).toBe(BreakType.LUNCH);
      expect(zoyaRow.activeBreak?.elapsedMinutes).toBeGreaterThanOrEqual(17);
      expect(zoyaRow.activeBreak?.elapsedMinutes).toBeLessThanOrEqual(20);
      const zoyaRaw = zoyaRow as unknown as Record<string, unknown>;
      expect(zoyaRaw.checkInLocation).toBeUndefined();
      expect(zoyaRaw.checkInIp).toBeUndefined();
      expect(zoyaRaw.checkInNotes).toBeUndefined();

      // KPI parity for remaining categories + search + pagination + validation
      for (const [cat, expectedTotal] of [
        ['PRESENT', summary.present],
        ['ARRIVED_LATE', summary.late],
        ['CHECKED_IN_NOW', summary.currentlyCheckedIn],
        ['ON_LEAVE', summary.onLeave],
        ['NOT_CHECKED_IN', summary.notCheckedIn],
        ['ALL', 4],
      ] as const) {
        const res = await request(httpServer)
          .get(
            `/api/v1/dashboard/manager/attendance/today/employees?category=${cat}`,
          )
          .set('Cookie', mgrTeamAuth.cookie)
          .expect(HttpStatus.OK);
        expect(res.body.data.meta.total).toBe(expectedTotal);
      }

      const searchRes = await request(httpServer)
        .get(
          `/api/v1/dashboard/manager/attendance/today/employees?search=${encodeURIComponent(empNotIn.employeeCode.toLowerCase())}`,
        )
        .set('Cookie', mgrTeamAuth.cookie)
        .expect(HttpStatus.OK);
      expect(searchRes.body.data.meta.total).toBe(1);
      expect(searchRes.body.data.items[0].category).toBe('NOT_CHECKED_IN');

      const pagedRes = await request(httpServer)
        .get(
          '/api/v1/dashboard/manager/attendance/today/employees?page=2&limit=2',
        )
        .set('Cookie', mgrTeamAuth.cookie)
        .expect(HttpStatus.OK);
      expect(pagedRes.body.data.items).toHaveLength(2);
      expect(pagedRes.body.data.meta).toMatchObject({
        page: 2,
        limit: 2,
        total: 4,
        totalPages: 2,
      });

      // Invalid query params & RBAC checks
      await request(httpServer)
        .get(
          '/api/v1/dashboard/manager/attendance/today/employees?category=BOGUS',
        )
        .set('Cookie', mgrTeamAuth.cookie)
        .expect(HttpStatus.BAD_REQUEST);
      await request(httpServer)
        .get('/api/v1/dashboard/manager/attendance/today/employees?limit=101')
        .set('Cookie', mgrTeamAuth.cookie)
        .expect(HttpStatus.BAD_REQUEST);
      await request(httpServer)
        .get('/api/v1/dashboard/manager/attendance/today/employees')
        .set('Cookie', leaveOnlyAuth.cookie)
        .expect(HttpStatus.FORBIDDEN);

      // Cross-manager isolation: mgrB does not see mgrTeamEmp's reports
      const mgrBTeamRes = await request(httpServer)
        .get(
          '/api/v1/dashboard/manager/attendance/today/employees?search=BreakTester',
        )
        .set('Cookie', mgrBCookie)
        .expect(HttpStatus.OK);
      expect(mgrBTeamRes.body.data.meta.total).toBe(0);
    } finally {
      await Promise.all([
        connection!.collection('departments').deleteOne({ _id: tempDeptId }),
        connection!.collection('designations').deleteOne({ _id: tempDesigId }),
      ]);
    }
  });

  it('verifies GET /api/v1/dashboard/manager/team & :employeeId real-DB pagination, search, filters, zero-active roster access, safe allowlisted profile, IXSCAN, and RBAC isolation', async () => {
    const httpServer = app!.getHttpServer();

    const deptAId = new Types.ObjectId();
    const deptBId = new Types.ObjectId();
    const desigId = new Types.ObjectId();
    const teamId = new Types.ObjectId();
    const shiftId = new Types.ObjectId();

    await Promise.all([
      connection!.collection('departments').insertMany([
        {
          _id: deptAId,
          name: `${runTag} Core Platform`,
          code: `${runTag.slice(-5)}PA`,
          isActive: true,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          _id: deptBId,
          name: `${runTag} Quality Ops`,
          code: `${runTag.slice(-5)}QB`,
          isActive: true,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
      connection!.collection('designations').insertOne({
        _id: desigId,
        name: `${runTag} Staff Engineer`,
        code: `${runTag.slice(-5)}STF`,
        isActive: true,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      connection!.collection('teams').insertOne({
        _id: teamId,
        name: `${runTag} Alpha Squad`,
        code: `${runTag.slice(-5)}ALF`,
        departmentId: deptAId,
        isActive: true,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      connection!.collection('shifts').insertOne({
        _id: shiftId,
        name: `${runTag} Custom Shift`,
        code: `${runTag.slice(-5)}CUS`,
        startTime: '10:00',
        endTime: '19:00',
        isOvernight: false,
        gracePeriodMinutes: 15,
        breakDurationMinutes: 60,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 540,
        isDefault: false,
        isActive: true,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    ]);

    try {
      // Manager WITHOUT leave_calendar.view_team (holds only leave_requests.approve)
      const mgrAuth = await createAuthActor([
        PermissionKeys.LEAVE_REQUESTS_APPROVE,
      ]);
      const mgrEmp = await createEmployeeDoc({
        branchId: sharedBranch._id,
        userId: mgrAuth.user._id,
        employmentStatus: EmploymentStatus.ACTIVE,
      });

      // Other manager (cross-manager isolation)
      const otherMgrAuth = await createAuthActor([
        PermissionKeys.LEAVE_REQUESTS_APPROVE,
      ]);
      const otherMgrEmp = await createEmployeeDoc({
        branchId: sharedBranch._id,
        userId: otherMgrAuth.user._id,
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      const otherReport = await createEmployeeDoc({
        branchId: sharedBranch._id,
        reportingManagerId: otherMgrEmp._id,
        firstName: 'OtherManager',
        lastName: 'Report',
        employmentStatus: EmploymentStatus.ACTIVE,
      });

      // Zero-active-team manager (only RESIGNED direct report)
      const separatedOnlyMgrAuth = await createAuthActor([
        PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
      ]);
      const separatedOnlyMgrEmp = await createEmployeeDoc({
        branchId: sharedBranch._id,
        userId: separatedOnlyMgrAuth.user._id,
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      await createEmployeeDoc({
        branchId: sharedBranch._id,
        reportingManagerId: separatedOnlyMgrEmp._id,
        firstName: 'SeparatedOnly',
        lastName: 'Direct',
        employmentStatus: EmploymentStatus.RESIGNED,
      });

      // Ordinary ESS user (ATTENDANCE_CREATE only)
      const essAuth = await createAuthActor([PermissionKeys.ATTENDANCE_CREATE]);
      const essEmp = await createEmployeeDoc({
        branchId: sharedBranch._id,
        userId: essAuth.user._id,
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      await createEmployeeDoc({
        branchId: sharedBranch._id,
        reportingManagerId: essEmp._id,
        employmentStatus: EmploymentStatus.ACTIVE,
      });

      // Inactive manager
      const resignedMgrAuth = await createAuthActor([
        PermissionKeys.LEAVE_REQUESTS_APPROVE,
      ]);
      const resignedMgrEmp = await createEmployeeDoc({
        branchId: sharedBranch._id,
        userId: resignedMgrAuth.user._id,
        employmentStatus: EmploymentStatus.RESIGNED,
      });
      const resignedMgrReport = await createEmployeeDoc({
        branchId: sharedBranch._id,
        reportingManagerId: resignedMgrEmp._id,
        employmentStatus: EmploymentStatus.ACTIVE,
      });

      // Direct reports for mgrEmp (plus soft-deleted report + PII seeded in DB)
      const empAlice = await createEmployeeDoc({
        branchId: sharedBranch._id,
        reportingManagerId: mgrEmp._id,
        departmentId: deptAId,
        designationId: desigId,
        firstName: 'Alice',
        lastName: 'Alpha',
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      await connection!.collection('employees').updateOne(
        { _id: empAlice._id },
        {
          $set: {
            teamId,
            shiftId,
            isRemoteAllowed: true,
            phoneNumber: '+91-9000000001',
            address: '123 Secret Street',
            emergencyContact: { name: 'Secret Contact', phoneNumber: '111' },
            bankDetails: {
              bankName: 'Secret Bank',
              accountNumber: '1234567890',
              ifscCode: 'ABCD0001234',
            },
            skills: ['NestJS'],
          },
        },
      );

      const empBhavna = await createEmployeeDoc({
        branchId: sharedBranch._id,
        reportingManagerId: mgrEmp._id,
        departmentId: deptBId,
        designationId: desigId,
        firstName: 'Bhavna',
        lastName: 'Beta',
        employmentStatus: EmploymentStatus.PROBATION,
      });
      await createEmployeeDoc({
        branchId: sharedBranch._id,
        reportingManagerId: mgrEmp._id,
        departmentId: deptAId,
        designationId: desigId,
        firstName: 'Chirag',
        lastName: 'Gamma',
        employmentStatus: EmploymentStatus.RESIGNED,
      });
      const empDeleted = await createEmployeeDoc({
        branchId: sharedBranch._id,
        reportingManagerId: mgrEmp._id,
        departmentId: deptAId,
        designationId: desigId,
        firstName: 'Deleted',
        lastName: 'Member',
        employmentStatus: EmploymentStatus.ACTIVE,
      });
      await connection!
        .collection('employees')
        .updateOne(
          { _id: empDeleted._id },
          { $set: { deletedAt: new Date() } },
        );

      // 1) Roster loads without leave_calendar.view_team, excludes self/deleted/other-manager, sorts deterministically
      const rosterP1 = await request(httpServer)
        .get('/api/v1/dashboard/manager/team?page=1&limit=2')
        .set('Cookie', mgrAuth.cookie)
        .expect(HttpStatus.OK);
      expect(rosterP1.body.data.meta).toMatchObject({
        page: 1,
        limit: 2,
        total: 3,
        totalPages: 2,
        hasNextPage: true,
        hasPreviousPage: false,
      });
      expect(
        (rosterP1.body.data.items as Array<{ firstName: string }>).map(
          (i) => i.firstName,
        ),
      ).toEqual(['Alice', 'Bhavna']);
      expect(rosterP1.body.data.items[0]).toMatchObject({
        employeeId: empAlice._id.toString(),
        fullName: 'Alice Alpha',
        department: { id: deptAId.toString(), name: `${runTag} Core Platform` },
        designation: {
          id: desigId.toString(),
          name: `${runTag} Staff Engineer`,
        },
        branch: { id: sharedBranch._id.toString(), name: sharedBranch.name },
        team: { id: teamId.toString(), name: `${runTag} Alpha Squad` },
        employmentStatus: EmploymentStatus.ACTIVE,
        employmentType: EmploymentType.FULL_TIME,
      });
      expect(rosterP1.body.data.availableDepartments).toHaveLength(2);
      const aliceRosterRaw = rosterP1.body.data.items[0] as Record<
        string,
        unknown
      >;
      expect(aliceRosterRaw.bankDetails).toBeUndefined();
      expect(aliceRosterRaw.phoneNumber).toBeUndefined();
      expect(aliceRosterRaw.emergencyContact).toBeUndefined();

      const rosterP2 = await request(httpServer)
        .get('/api/v1/dashboard/manager/team?page=2&limit=2')
        .set('Cookie', mgrAuth.cookie)
        .expect(HttpStatus.OK);
      expect(
        (rosterP2.body.data.items as Array<{ firstName: string }>).map(
          (i) => i.firstName,
        ),
      ).toEqual(['Chirag']);

      // 2) Search & filters (name, code, workEmail, regex special chars, status, departmentId)
      const searchCodeRes = await request(httpServer)
        .get(
          `/api/v1/dashboard/manager/team?search=${encodeURIComponent(empBhavna.employeeCode.toLowerCase())}`,
        )
        .set('Cookie', mgrAuth.cookie)
        .expect(HttpStatus.OK);
      expect(searchCodeRes.body.data.meta.total).toBe(1);
      expect(searchCodeRes.body.data.items[0].employeeId).toBe(
        empBhavna._id.toString(),
      );

      const searchRegexSafe = await request(httpServer)
        .get('/api/v1/dashboard/manager/team?search=%5B%5E%2A%2B')
        .set('Cookie', mgrAuth.cookie)
        .expect(HttpStatus.OK);
      expect(searchRegexSafe.body.data.meta.total).toBe(0);

      const statusRes = await request(httpServer)
        .get(
          `/api/v1/dashboard/manager/team?employmentStatus=${EmploymentStatus.RESIGNED}&departmentId=${deptAId.toString()}`,
        )
        .set('Cookie', mgrAuth.cookie)
        .expect(HttpStatus.OK);
      expect(statusRes.body.data.meta.total).toBe(1);
      expect(statusRes.body.data.items[0].firstName).toBe('Chirag');

      // 3) Zero-active-team manager gets 403 on overview, 200 on My Team roster
      await request(httpServer)
        .get('/api/v1/dashboard/manager')
        .set('Cookie', separatedOnlyMgrAuth.cookie)
        .expect(HttpStatus.FORBIDDEN);

      const sepRosterRes = await request(httpServer)
        .get('/api/v1/dashboard/manager/team')
        .set('Cookie', separatedOnlyMgrAuth.cookie)
        .expect(HttpStatus.OK);
      expect(sepRosterRes.body.data.meta.total).toBe(1);
      expect(sepRosterRes.body.data.items[0].employmentStatus).toBe(
        EmploymentStatus.RESIGNED,
      );

      // 4) Basic profile endpoint: valid direct report + sensitive PII exclusion + isolation
      const profileRes = await request(httpServer)
        .get(`/api/v1/dashboard/manager/team/${empAlice._id.toString()}`)
        .set('Cookie', mgrAuth.cookie)
        .expect(HttpStatus.OK);
      expect(profileRes.body.data).toMatchObject({
        employeeId: empAlice._id.toString(),
        fullName: 'Alice Alpha',
        isRemoteAllowed: true,
        shift: {
          id: shiftId.toString(),
          name: `${runTag} Custom Shift`,
          code: `${runTag.slice(-5)}CUS`.toUpperCase(),
          startTime: '10:00',
          endTime: '19:00',
          isOvernight: false,
          isDefaultFallback: false,
        },
      });
      const profileRaw = profileRes.body.data as Record<string, unknown>;
      for (const forbidden of [
        'phoneNumber',
        'dateOfBirth',
        'address',
        'emergencyContact',
        'bankDetails',
        'onboardingChecklist',
        'skills',
        'certifications',
      ]) {
        expect(profileRaw[forbidden]).toBeUndefined();
      }

      // Cross-manager / deleted / self / nonexistent -> 404; invalid id -> 400; ESS & inactive -> 403
      await request(httpServer)
        .get(`/api/v1/dashboard/manager/team/${otherReport._id.toString()}`)
        .set('Cookie', mgrAuth.cookie)
        .expect(HttpStatus.NOT_FOUND);
      await request(httpServer)
        .get(`/api/v1/dashboard/manager/team/${empDeleted._id.toString()}`)
        .set('Cookie', mgrAuth.cookie)
        .expect(HttpStatus.NOT_FOUND);
      await request(httpServer)
        .get(`/api/v1/dashboard/manager/team/${mgrEmp._id.toString()}`)
        .set('Cookie', mgrAuth.cookie)
        .expect(HttpStatus.NOT_FOUND);
      await request(httpServer)
        .get(
          `/api/v1/dashboard/manager/team/${new Types.ObjectId().toString()}`,
        )
        .set('Cookie', mgrAuth.cookie)
        .expect(HttpStatus.NOT_FOUND);
      await request(httpServer)
        .get('/api/v1/dashboard/manager/team/not-an-objectid')
        .set('Cookie', mgrAuth.cookie)
        .expect(HttpStatus.BAD_REQUEST);

      // Invalid query params -> 400
      await request(httpServer)
        .get('/api/v1/dashboard/manager/team?limit=101')
        .set('Cookie', mgrAuth.cookie)
        .expect(HttpStatus.BAD_REQUEST);
      await request(httpServer)
        .get('/api/v1/dashboard/manager/team?departmentId=bad-id')
        .set('Cookie', mgrAuth.cookie)
        .expect(HttpStatus.BAD_REQUEST);

      // ESS & inactive manager -> 403
      await request(httpServer)
        .get('/api/v1/dashboard/manager/team')
        .set('Cookie', essAuth.cookie)
        .expect(HttpStatus.FORBIDDEN);
      await request(httpServer)
        .get(
          `/api/v1/dashboard/manager/team/${resignedMgrReport._id.toString()}`,
        )
        .set('Cookie', resignedMgrAuth.cookie)
        .expect(HttpStatus.FORBIDDEN);

      // 5) Explain plan verification on My Team index usage (IXSCAN, no COLLSCAN)
      const explainResult = (await connection!
        .collection('employees')
        .find({
          reportingManagerId: mgrEmp._id,
          _id: { $ne: mgrEmp._id },
          deletedAt: null,
        })
        .explain('executionStats')) as Record<string, any>;
      const planStr = JSON.stringify(explainResult.queryPlanner?.winningPlan);
      expect(planStr).toContain('IXSCAN');
      expect(planStr).toContain('ix_employees_manager_status_deleted');
      expect(planStr).not.toContain('COLLSCAN');
    } finally {
      await Promise.all([
        connection!.collection('departments').deleteMany({
          _id: { $in: [deptAId, deptBId] },
        }),
        connection!.collection('designations').deleteOne({ _id: desigId }),
        connection!.collection('teams').deleteOne({ _id: teamId }),
        connection!.collection('shifts').deleteOne({ _id: shiftId }),
      ]);
    }
  });
});
