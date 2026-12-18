/* eslint-disable @typescript-eslint/no-unsafe-member-access */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
/* eslint-disable @typescript-eslint/no-unsafe-argument */
import {
  HttpStatus,
  INestApplication,
  ValidationError,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { createHash } from 'crypto';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Connection, Types } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { AppError } from '../src/common/errors/app-error';
import { ErrorCode } from '../src/common/errors/error-codes';
import { GlobalExceptionFilter } from '../src/common/filters/global-exception.filter';
import { mapValidationErrors } from '../src/common/validation/validation-error.mapper';
import { ACCESS_TOKEN_COOKIE } from '../src/modules/auth/constants/auth.constants';
import {
  EmploymentStatus,
  EmploymentType,
} from '../src/modules/employees/constants/employee.constant';
import {
  HalfDaySession,
  LeaveRequestStatus,
  LeaveTransactionType,
} from '../src/modules/leaves/constants/leaves.constant';
import {
  PermissionAction,
  PermissionKeys,
  PermissionModule,
} from '../src/modules/permissions/constants/permission.constant';
import { StorageService } from '../src/modules/storage/storage.service';
import { UserStatus } from '../src/modules/users/constants/user-status.constant';

const EXPECTED_QA_DB = 'crm_hrms_leave_config_qa';
const EXPECTED_LOCAL_HOST = '127.0.0.1:27018';
const ORIGIN = 'http://localhost:3001';

function assertLocalReplicaSetIsolation(connection: Connection): void {
  const envUri = process.env.MONGODB_URI ?? '';
  if (
    !envUri ||
    envUri.includes('mongodb+srv://') ||
    envUri.includes('.mongodb.net')
  ) {
    throw new Error(
      'SAFETY STOP: Refusing execution because MONGODB_URI is missing or points to Atlas.',
    );
  }
  const parsedEnv = new URL(envUri);
  const envDb = decodeURIComponent(parsedEnv.pathname.replace(/^\/+/, ''));
  if (parsedEnv.host !== EXPECTED_LOCAL_HOST || envDb !== EXPECTED_QA_DB) {
    throw new Error(
      `SAFETY STOP: Expected ${EXPECTED_LOCAL_HOST}/${EXPECTED_QA_DB}, got ${parsedEnv.host}/${envDb}.`,
    );
  }
  const dbName = connection.name || connection.db?.databaseName;
  if (dbName !== EXPECTED_QA_DB) {
    throw new Error(
      `SAFETY STOP: Connected DB name "${String(dbName)}" !== "${EXPECTED_QA_DB}".`,
    );
  }
  const hostField = String(connection.host ?? '');
  if (hostField !== '127.0.0.1' && hostField !== 'localhost') {
    throw new Error(
      `SAFETY STOP: Connected host "${hostField}" is not local loopback.`,
    );
  }
}

interface CreatedTracker {
  permissionIds: Types.ObjectId[];
  roleIds: Types.ObjectId[];
  userIds: Types.ObjectId[];
  sessionIds: Types.ObjectId[];
  branchIds: Types.ObjectId[];
  departmentIds: Types.ObjectId[];
  designationIds: Types.ObjectId[];
  employeeIds: Types.ObjectId[];
  leaveTypeIds: Types.ObjectId[];
  leaveBalanceIds: Types.ObjectId[];
  leaveRequestIds: Types.ObjectId[];
  leaveTransactionIds: Types.ObjectId[];
}

describe('Phase 1 — HR Leave Configuration Real-DB API, Persistence, Transactions & RBAC E2E', () => {
  jest.setTimeout(180000);

  const runSuffix = `${Date.now().toString(36).slice(-5).toUpperCase()}${Math.random()
    .toString(36)
    .slice(2, 4)
    .toUpperCase()}`;
  const tag = `QA_LEAVE_TYPE_${runSuffix}`;
  const codePrefix = `QALT_${runSuffix}`;

  let moduleRef: TestingModule | null = null;
  let app: INestApplication<App> | null = null;
  let connection: Connection | null = null;

  const tracker: CreatedTracker = {
    permissionIds: [],
    roleIds: [],
    userIds: [],
    sessionIds: [],
    branchIds: [],
    departmentIds: [],
    designationIds: [],
    employeeIds: [],
    leaveTypeIds: [],
    leaveBalanceIds: [],
    leaveRequestIds: [],
    leaveTransactionIds: [],
  };

  let hrAdminUserId!: Types.ObjectId;
  let hrAdminCookie = '';
  let readOnlyHrCookie = '';
  let managerCookie = '';
  let empApplyOnlyCookie = '';
  let empDefaultViewCookie = '';
  let probationEmpCookie = '';
  let noticeEmpCookie = '';
  let crmOnlyCookie = '';
  let multiRoleCookie = '';

  let activeEmpId!: Types.ObjectId;
  let probationEmpId!: Types.ObjectId;

  // Scenario Leave Type IDs populated during Scenario creation
  let casualLeaveId = '';
  let sickLeaveId = '';
  let earnedLeaveId = '';
  let lopLeaveId = '';

  const s3Mock = {
    uploadFile: jest.fn().mockResolvedValue({ key: 'qa/mock.pdf' }),
    getSignedDownloadUrl: jest
      .fn()
      .mockResolvedValue('https://mock.local/file'),
    deleteFile: jest.fn().mockResolvedValue(undefined),
  };

  const authed = (cookie: string) => ({
    get: (url: string) =>
      request(app!.getHttpServer()).get(url).set('Cookie', cookie),
    post: (url: string) =>
      request(app!.getHttpServer())
        .post(url)
        .set('Origin', ORIGIN)
        .set('Cookie', cookie),
    patch: (url: string) =>
      request(app!.getHttpServer())
        .patch(url)
        .set('Origin', ORIGIN)
        .set('Cookie', cookie),
    delete: (url: string) =>
      request(app!.getHttpServer())
        .delete(url)
        .set('Origin', ORIGIN)
        .set('Cookie', cookie),
  });

  beforeAll(async () => {
    process.env.CORS_ORIGIN = ORIGIN;

    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(StorageService)
      .useValue(s3Mock)
      .compile();

    app = moduleRef.createNestApplication<INestApplication<App>>();
    app.use(helmet());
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
            'Request validation failed',
            HttpStatus.BAD_REQUEST,
            mapValidationErrors(errors),
          ),
      }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();

    connection = moduleRef.get<Connection>(getConnectionToken());
    assertLocalReplicaSetIsolation(connection);

    const hello = await connection.db!.admin().command({ hello: 1 });
    if (!hello?.setName || !hello?.isWritablePrimary) {
      throw new Error(
        `SAFETY STOP: Local MongoDB must be a writable replica set primary. Got: ${JSON.stringify(hello)}`,
      );
    }

    const db = connection.db!;
    const permCol = db.collection('permissions');
    const roleCol = db.collection('roles');
    const userCol = db.collection('users');
    const sessionCol = db.collection('sessions');
    const branchCol = db.collection('branches');
    const deptCol = db.collection('departments');
    const desigCol = db.collection('designations');
    const empCol = db.collection('employees');

    const ensurePerm = async (
      key: string,
      mod: string,
      action: string,
    ): Promise<Types.ObjectId> => {
      const existing = await permCol.findOne({ key });
      if (existing?._id) {
        if (existing.isActive !== true) {
          await permCol.updateOne(
            { _id: existing._id },
            { $set: { isActive: true } },
          );
        }
        return new Types.ObjectId(String(existing._id));
      }
      const _id = new Types.ObjectId();
      await permCol.insertOne({
        _id,
        key,
        module: mod,
        action,
        description: `${tag} ${key}`,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      tracker.permissionIds.push(_id);
      return _id;
    };

    const requiredPerms: Array<[string, string, string]> = [
      [
        PermissionKeys.LEAVE_TYPES_VIEW,
        PermissionModule.LEAVES,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.LEAVE_TYPES_CREATE,
        PermissionModule.LEAVES,
        PermissionAction.CREATE,
      ],
      [
        PermissionKeys.LEAVE_TYPES_EDIT,
        PermissionModule.LEAVES,
        PermissionAction.EDIT,
      ],
      [
        PermissionKeys.LEAVE_TYPES_DELETE,
        PermissionModule.LEAVES,
        PermissionAction.DELETE,
      ],
      [
        PermissionKeys.LEAVE_BALANCES_ALLOCATE,
        PermissionModule.LEAVES,
        PermissionAction.CREATE,
      ],
      [
        PermissionKeys.LEAVE_BALANCES_VIEW_TEAM,
        PermissionModule.LEAVES,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.LEAVE_REQUESTS_APPLY,
        PermissionModule.LEAVES,
        PermissionAction.CREATE,
      ],
      [
        PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
        PermissionModule.LEAVES,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
        PermissionModule.LEAVES,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
        PermissionModule.LEAVES,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.LEAVE_REQUESTS_APPROVE,
        PermissionModule.LEAVES,
        PermissionAction.APPROVE,
      ],
      [
        PermissionKeys.LEADS_VIEW,
        PermissionModule.LEADS,
        PermissionAction.VIEW,
      ],
    ];

    const permMap = new Map<string, Types.ObjectId>();
    for (const [key, mod, act] of requiredPerms) {
      permMap.set(key, await ensurePerm(key, mod, act));
    }
    const pIds = (keys: string[]) => keys.map((k) => permMap.get(k)!);

    const createQaRole = async (
      keySuffix: string,
      name: string,
      permKeys: string[],
    ): Promise<Types.ObjectId> => {
      const _id = new Types.ObjectId();
      await roleCol.insertOne({
        _id,
        key: `${tag.toLowerCase()}_${keySuffix}`,
        name: `${tag} ${name}`,
        isSystemRole: false,
        isActive: true,
        permissionIds: pIds(permKeys),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      tracker.roleIds.push(_id);
      return _id;
    };

    const hrAdminRoleId = await createQaRole('hr_admin', 'HR Admin', [
      PermissionKeys.LEAVE_TYPES_VIEW,
      PermissionKeys.LEAVE_TYPES_CREATE,
      PermissionKeys.LEAVE_TYPES_EDIT,
      PermissionKeys.LEAVE_TYPES_DELETE,
      PermissionKeys.LEAVE_BALANCES_ALLOCATE,
      PermissionKeys.LEAVE_REQUESTS_APPLY,
    ]);
    const readOnlyHrRoleId = await createQaRole('hr_readonly', 'HR Read Only', [
      PermissionKeys.LEAVE_TYPES_VIEW,
    ]);
    const managerRoleId = await createQaRole('manager', 'Manager', [
      PermissionKeys.LEAVE_TYPES_VIEW,
      PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
      PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
      PermissionKeys.LEAVE_REQUESTS_APPROVE,
      PermissionKeys.LEAVE_BALANCES_VIEW_TEAM,
    ]);
    const empApplyOnlyRoleId = await createQaRole(
      'emp_apply_only',
      'Employee Apply Only',
      [
        PermissionKeys.LEAVE_REQUESTS_APPLY,
        PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
      ],
    );
    const empDefaultViewRoleId = await createQaRole(
      'emp_default_view',
      'Employee Default View',
      [
        PermissionKeys.LEAVE_TYPES_VIEW,
        PermissionKeys.LEAVE_REQUESTS_APPLY,
        PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
      ],
    );
    const crmOnlyRoleId = await createQaRole('crm_only', 'CRM Only', [
      PermissionKeys.LEADS_VIEW,
    ]);

    const branchId = new Types.ObjectId();
    await branchCol.insertOne({
      _id: branchId,
      name: `${tag} Branch`,
      timezone: 'Asia/Kolkata',
      isActive: true,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    tracker.branchIds.push(branchId);

    const deptId = new Types.ObjectId();
    await deptCol.insertOne({
      _id: deptId,
      name: `${tag} Dept`,
      code: `${codePrefix}_D`,
      isActive: true,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    tracker.departmentIds.push(deptId);

    const desigId = new Types.ObjectId();
    await desigCol.insertOne({
      _id: desigId,
      name: `${tag} Role`,
      isActive: true,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    tracker.designationIds.push(desigId);

    const jwtService = new JwtService({
      secret: moduleRef.get(ConfigService).getOrThrow<string>('jwt.secret'),
      signOptions: { algorithm: 'HS256' },
    });
    const dummyHash = await argon2.hash('QaTest#Pass2026!');

    const createActor = async (opts: {
      code: string;
      email: string;
      roleIds: Types.ObjectId[];
      withEmployee?: boolean;
      employmentStatus?: EmploymentStatus;
      reportingManagerId?: Types.ObjectId | null;
    }) => {
      const userId = new Types.ObjectId();
      await userCol.insertOne({
        _id: userId,
        email: opts.email.toLowerCase(),
        passwordHash: dummyHash,
        firstName: 'QA',
        lastName: opts.code,
        roleIds: opts.roleIds,
        status: UserStatus.ACTIVE,
        tokenVersion: 0,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      tracker.userIds.push(userId);

      let empId: Types.ObjectId | null = null;
      if (opts.withEmployee !== false) {
        empId = new Types.ObjectId();
        tracker.employeeIds.push(empId);
        await empCol.insertOne({
          _id: empId,
          userId,
          employeeCode: `${codePrefix}_${opts.code}`,
          firstName: 'QA',
          lastName: opts.code,
          workEmail: opts.email.toLowerCase(),
          phone: '9000000000',
          departmentId: deptId,
          designationId: desigId,
          branchId,
          reportingManagerId: opts.reportingManagerId ?? null,
          dateOfJoining: new Date('2025-01-01T00:00:00.000Z'),
          employmentType: EmploymentType.FULL_TIME,
          employmentStatus: opts.employmentStatus ?? EmploymentStatus.ACTIVE,
          allowRemoteAttendance: false,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      }

      const sessionId = new Types.ObjectId();
      const refreshTokenHash = createHash('sha256')
        .update(`${tag}:${opts.code}:${sessionId.toString()}`)
        .digest('hex');
      await sessionCol.insertOne({
        _id: sessionId,
        userId,
        refreshTokenHash,
        expiresAt: new Date(Date.now() + 86400_000),
        isActive: true,
        revokedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      tracker.sessionIds.push(sessionId);

      const token = jwtService.sign({
        sub: userId.toString(),
        sid: sessionId.toString(),
        type: 'access',
      });
      return {
        userId,
        empId,
        cookie: `${ACCESS_TOKEN_COOKIE}=${token}`,
      };
    };

    const hrAdmin = await createActor({
      code: 'HRA',
      email: `${tag.toLowerCase()}.hra@example.com`,
      roleIds: [hrAdminRoleId],
      withEmployee: false,
    });
    hrAdminUserId = hrAdmin.userId;
    hrAdminCookie = hrAdmin.cookie;

    const readOnlyHr = await createActor({
      code: 'HRO',
      email: `${tag.toLowerCase()}.hro@example.com`,
      roleIds: [readOnlyHrRoleId],
      withEmployee: false,
    });
    readOnlyHrCookie = readOnlyHr.cookie;

    const manager = await createActor({
      code: 'MGR',
      email: `${tag.toLowerCase()}.mgr@example.com`,
      roleIds: [managerRoleId],
      employmentStatus: EmploymentStatus.ACTIVE,
    });
    managerCookie = manager.cookie;

    const empApplyOnly = await createActor({
      code: 'EMPA',
      email: `${tag.toLowerCase()}.empa@example.com`,
      roleIds: [empApplyOnlyRoleId],
      employmentStatus: EmploymentStatus.ACTIVE,
      reportingManagerId: manager.empId,
    });
    empApplyOnlyCookie = empApplyOnly.cookie;
    activeEmpId = empApplyOnly.empId!;

    const empDefaultView = await createActor({
      code: 'EMPV',
      email: `${tag.toLowerCase()}.empv@example.com`,
      roleIds: [empDefaultViewRoleId],
      employmentStatus: EmploymentStatus.ACTIVE,
      reportingManagerId: manager.empId,
    });
    empDefaultViewCookie = empDefaultView.cookie;

    const probationEmp = await createActor({
      code: 'PROB',
      email: `${tag.toLowerCase()}.prob@example.com`,
      roleIds: [empApplyOnlyRoleId],
      employmentStatus: EmploymentStatus.PROBATION,
      reportingManagerId: manager.empId,
    });
    probationEmpCookie = probationEmp.cookie;
    probationEmpId = probationEmp.empId!;

    const noticeEmp = await createActor({
      code: 'NOTC',
      email: `${tag.toLowerCase()}.notc@example.com`,
      roleIds: [empApplyOnlyRoleId],
      employmentStatus: EmploymentStatus.NOTICE_PERIOD,
      reportingManagerId: manager.empId,
    });
    noticeEmpCookie = noticeEmp.cookie;

    const crmOnly = await createActor({
      code: 'CRMO',
      email: `${tag.toLowerCase()}.crmo@example.com`,
      roleIds: [crmOnlyRoleId],
      withEmployee: false,
    });
    crmOnlyCookie = crmOnly.cookie;

    const multiRole = await createActor({
      code: 'MULTI',
      email: `${tag.toLowerCase()}.multi@example.com`,
      roleIds: [hrAdminRoleId, empApplyOnlyRoleId],
      employmentStatus: EmploymentStatus.ACTIVE,
    });
    multiRoleCookie = multiRole.cookie;
  });

  afterAll(async () => {
    if (connection?.db) {
      assertLocalReplicaSetIsolation(connection);
      const db = connection.db;
      const safeDeleteByIds = async (
        colName: string,
        ids: Types.ObjectId[],
      ) => {
        if (ids.length > 0) {
          await db.collection(colName).deleteMany({ _id: { $in: ids } });
        }
      };

      // Delete audit logs created specifically for our tracked target leaveTypes or actors
      const auditTargetIds = [
        ...tracker.leaveTypeIds,
        ...tracker.leaveRequestIds,
      ];
      if (auditTargetIds.length > 0) {
        await db.collection('audit_logs').deleteMany({
          targetId: { $in: auditTargetIds },
        });
      }

      await safeDeleteByIds('leave_transactions', tracker.leaveTransactionIds);
      await safeDeleteByIds('leave_requests', tracker.leaveRequestIds);
      await safeDeleteByIds('leave_balances', tracker.leaveBalanceIds);
      await safeDeleteByIds('leave_types', tracker.leaveTypeIds);
      await safeDeleteByIds('sessions', tracker.sessionIds);
      await safeDeleteByIds('employees', tracker.employeeIds);
      await safeDeleteByIds('users', tracker.userIds);
      await safeDeleteByIds('roles', tracker.roleIds);
      await safeDeleteByIds('permissions', tracker.permissionIds);
      await safeDeleteByIds('branches', tracker.branchIds);
      await safeDeleteByIds('departments', tracker.departmentIds);
      await safeDeleteByIds('designations', tracker.designationIds);
    }

    if (app) {
      await app.close();
    } else if (moduleRef) {
      await moduleRef.close();
    }
  });

  // ── 1. Scenarios A–D Creation + MongoDB Persistence ────────────────────────
  it('Scenario A: Creates QA Casual Leave (paid, carryForward=true, max=5, annual=12) and persists exact MongoDB document', async () => {
    const code = `${codePrefix}_CL`;
    const res = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `  ${tag} Casual Leave  `,
        code: `  ${code.toLowerCase()}  `,
        description: '  Casual leave for personal needs  ',
        isPaid: true,
        annualAllocation: 12,
        allowHalfDay: true,
        allowNegativeBalance: false,
        allowDuringNoticePeriod: false,
        applicableEmploymentStatuses: [
          EmploymentStatus.ACTIVE,
          EmploymentStatus.PROBATION,
        ],
        deductWeekends: false,
        deductHolidays: false,
        maxConsecutiveDays: 5,
        requiresAttachment: false,
        isCarryForwardEnabled: true,
        maxCarryForwardDays: 5,
        isActive: true,
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    const data = res.body.data;
    expect(data.name).toBe(`${tag} Casual Leave`);
    expect(data.code).toBe(code);
    expect(data.isPaid).toBe(true);
    expect(data.annualAllocation).toBe(12);
    expect(data.isCarryForwardEnabled).toBe(true);
    expect(data.maxCarryForwardDays).toBe(5);
    expect(data.maxConsecutiveDays).toBe(5);
    expect(data.isActive).toBe(true);

    casualLeaveId = data.id;
    tracker.leaveTypeIds.push(new Types.ObjectId(casualLeaveId));

    const dbDoc = await connection!
      .db!.collection('leave_types')
      .findOne({ _id: new Types.ObjectId(casualLeaveId) });
    expect(dbDoc).toBeTruthy();
    expect(dbDoc!.name).toBe(`${tag} Casual Leave`);
    expect(dbDoc!.code).toBe(code);
    expect(dbDoc!.isPaid).toBe(true);
    expect(dbDoc!.annualAllocation).toBe(12);
    expect(dbDoc!.isCarryForwardEnabled).toBe(true);
    expect(dbDoc!.maxCarryForwardDays).toBe(5);
    expect(dbDoc!.deletedAt).toBeNull();
    expect(String(dbDoc!.createdBy)).toBe(hrAdminUserId.toString());
  });

  it('Scenario B: Creates QA Sick Leave (paid, carryForward=false, annual=12) and normalizes maxCarryForwardDays to 0', async () => {
    const code = `${codePrefix}_SL`;
    const res = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} Sick Leave`,
        code,
        isPaid: true,
        annualAllocation: 12,
        allowHalfDay: true,
        allowNegativeBalance: false,
        allowDuringNoticePeriod: true,
        applicableEmploymentStatuses: [
          EmploymentStatus.ACTIVE,
          EmploymentStatus.PROBATION,
        ],
        isCarryForwardEnabled: false,
        maxCarryForwardDays: 4, // Must normalize to 0 when disabled
        isActive: true,
      });

    expect(res.status).toBe(201);
    expect(res.body.data.isCarryForwardEnabled).toBe(false);
    expect(res.body.data.maxCarryForwardDays).toBe(0);
    sickLeaveId = res.body.data.id;
    tracker.leaveTypeIds.push(new Types.ObjectId(sickLeaveId));

    const dbDoc = await connection!
      .db!.collection('leave_types')
      .findOne({ _id: new Types.ObjectId(sickLeaveId) });
    expect(dbDoc!.isCarryForwardEnabled).toBe(false);
    expect(dbDoc!.maxCarryForwardDays).toBe(0);
  });

  it('Scenario C (CRITICAL): Creates QA Earned Leave with unlimited carry-forward (isCarryForwardEnabled=true, maxCarryForwardDays=0, annual=15) and retains numeric 0', async () => {
    const code = `${codePrefix}_EL`;
    const res = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} Earned Leave`,
        code,
        isPaid: true,
        annualAllocation: 15,
        allowHalfDay: true,
        applicableEmploymentStatuses: [EmploymentStatus.ACTIVE],
        isCarryForwardEnabled: true,
        maxCarryForwardDays: 0,
        isActive: true,
      });

    expect(res.status).toBe(201);
    expect(res.body.data.isCarryForwardEnabled).toBe(true);
    expect(res.body.data.maxCarryForwardDays).toBe(0);
    expect(typeof res.body.data.maxCarryForwardDays).toBe('number');
    earnedLeaveId = res.body.data.id;
    tracker.leaveTypeIds.push(new Types.ObjectId(earnedLeaveId));

    const dbDoc = await connection!
      .db!.collection('leave_types')
      .findOne({ _id: new Types.ObjectId(earnedLeaveId) });
    expect(dbDoc!.isCarryForwardEnabled).toBe(true);
    expect(dbDoc!.maxCarryForwardDays).toBe(0);
    expect(typeof dbDoc!.maxCarryForwardDays).toBe('number');

    const getRes = await authed(hrAdminCookie).get(
      `/api/v1/leaves/types/${earnedLeaveId}`,
    );
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.isCarryForwardEnabled).toBe(true);
    expect(getRes.body.data.maxCarryForwardDays).toBe(0);
  });

  it('Scenario D: Creates QA Loss of Pay (isPaid=false, carryForward=false, annual=0) and persists unpaid state', async () => {
    const code = `${codePrefix}_LOP`;
    const res = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} Loss of Pay`,
        code,
        isPaid: false,
        annualAllocation: 0,
        allowHalfDay: false,
        allowNegativeBalance: true,
        applicableEmploymentStatuses: [
          EmploymentStatus.ACTIVE,
          EmploymentStatus.PROBATION,
        ],
        isCarryForwardEnabled: false,
        maxCarryForwardDays: 0,
        isActive: true,
      });

    expect(res.status).toBe(201);
    expect(res.body.data.isPaid).toBe(false);
    expect(res.body.data.annualAllocation).toBe(0);
    expect(res.body.data.allowHalfDay).toBe(false);
    expect(res.body.data.allowNegativeBalance).toBe(true);
    lopLeaveId = res.body.data.id;
    tracker.leaveTypeIds.push(new Types.ObjectId(lopLeaveId));

    const dbDoc = await connection!
      .db!.collection('leave_types')
      .findOne({ _id: new Types.ObjectId(lopLeaveId) });
    expect(dbDoc!.isPaid).toBe(false);
    expect(dbDoc!.annualAllocation).toBe(0);
  });

  // ── 2. DTO Validation, Sanitization & Duplicate Checks ─────────────────────
  it('Phase 2: Rejects invalid payloads, strips HTML, enforces duplicate code 409, and documents duplicate name allowance', async () => {
    // Missing required fields
    const missingRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({ isPaid: true });
    expect(missingRes.status).toBe(400);

    // Non-whitelisted unknown property (forbidNonWhitelisted: true)
    const unknownRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} UnknownProp`,
        code: `${codePrefix}_UNK`,
        unexpectedField: 'hack',
      });
    expect(unknownRes.status).toBe(400);

    // Invalid enum in applicableEmploymentStatuses
    const badEnumRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} BadEnum`,
        code: `${codePrefix}_ENUM`,
        applicableEmploymentStatuses: ['contractor_invalid'],
      });
    expect(badEnumRes.status).toBe(400);

    // Invalid numeric constraints & cross-field carry-forward limit
    const negAllocRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} NegAlloc`,
        code: `${codePrefix}_NEG`,
        annualAllocation: -1,
      });
    expect(negAllocRes.status).toBe(400);

    const overMaxAllocRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} OverMax`,
        code: `${codePrefix}_MAX`,
        annualAllocation: 366,
      });
    expect(overMaxAllocRes.status).toBe(400);

    const cfExceedsAllocRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} ExceedsCF`,
        code: `${codePrefix}_CFX`,
        annualAllocation: 5,
        isCarryForwardEnabled: true,
        maxCarryForwardDays: 10,
      });
    expect(cfExceedsAllocRes.status).toBe(400);

    const badConsecRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} BadConsec`,
        code: `${codePrefix}_CON0`,
        maxConsecutiveDays: 0,
      });
    expect(badConsecRes.status).toBe(400);

    // Duplicate code -> 409 CONFLICT
    const dupCodeRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} Duplicate Code`,
        code: `${codePrefix}_CL`.toLowerCase(), // verifies uppercase check
      });
    expect(dupCodeRes.status).toBe(409);

    // HTML tag stripping + duplicate name with unique code (backend allows duplicate name)
    const htmlAndDupNameRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `<b>${tag} Casual Leave</b>`,
        code: `${codePrefix}_CL2`,
        description: `<script>alert(1)</script> Clean note`,
      });
    expect(htmlAndDupNameRes.status).toBe(201);
    expect(htmlAndDupNameRes.body.data.name).toBe(`${tag} Casual Leave`);
    expect(htmlAndDupNameRes.body.data.description).toBe('alert(1) Clean note');
    tracker.leaveTypeIds.push(
      new Types.ObjectId(htmlAndDupNameRes.body.data.id),
    );
  });

  // ── 3. Edit Leave Type (Partial PATCH, 0/false/null semantics) ─────────────
  it('Phase 4: Partial PATCH updates preserve omitted fields, numeric 0, boolean false, and clear maxConsecutiveDays via null', async () => {
    // Clear maxConsecutiveDays on Casual Leave, verify all other fields preserved
    const patchRes = await authed(hrAdminCookie)
      .patch(`/api/v1/leaves/types/${casualLeaveId}`)
      .send({
        maxConsecutiveDays: null,
        description: 'Updated casual leave notes',
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.maxConsecutiveDays).toBeNull();
    expect(patchRes.body.data.description).toBe('Updated casual leave notes');
    expect(patchRes.body.data.annualAllocation).toBe(12);
    expect(patchRes.body.data.isCarryForwardEnabled).toBe(true);
    expect(patchRes.body.data.maxCarryForwardDays).toBe(5);

    // Partial update on Earned Leave retains maxCarryForwardDays = 0
    const patchElRes = await authed(hrAdminCookie)
      .patch(`/api/v1/leaves/types/${earnedLeaveId}`)
      .send({ annualAllocation: 18 });
    expect(patchElRes.status).toBe(200);
    expect(patchElRes.body.data.annualAllocation).toBe(18);
    expect(patchElRes.body.data.maxCarryForwardDays).toBe(0);
    expect(patchElRes.body.data.isCarryForwardEnabled).toBe(true);

    // Partial update on LOP preserves isPaid = false and annualAllocation = 0
    const patchLopRes = await authed(hrAdminCookie)
      .patch(`/api/v1/leaves/types/${lopLeaveId}`)
      .send({ description: 'Unpaid LOP' });
    expect(patchLopRes.status).toBe(200);
    expect(patchLopRes.body.data.isPaid).toBe(false);
    expect(patchLopRes.body.data.annualAllocation).toBe(0);

    // Duplicate code on PATCH -> 409
    const dupPatchRes = await authed(hrAdminCookie)
      .patch(`/api/v1/leaves/types/${sickLeaveId}`)
      .send({ code: `${codePrefix}_CL` });
    expect(dupPatchRes.status).toBe(409);

    // Edit validation: setting maxCarryForwardDays > existing annualAllocation (12) rejected
    const badCfPatch = await authed(hrAdminCookie)
      .patch(`/api/v1/leaves/types/${casualLeaveId}`)
      .send({ maxCarryForwardDays: 15 });
    expect(badCfPatch.status).toBe(400);
  });

  // ── 4. Business Rules: Probation, Notice Period, Half Day, Consecutive, Attachment ──
  it('Phase 3: Leave Type business rules govern /types/me and POST /leaves/requests accurately', async () => {
    // Earned Leave allows ONLY ACTIVE (not PROBATION) and allowsDuringNoticePeriod=false
    // Sick Leave allows ACTIVE + PROBATION and allowDuringNoticePeriod=true
    const probTypesRes = await authed(probationEmpCookie).get(
      '/api/v1/leaves/types/me',
    );
    expect(probTypesRes.status).toBe(200);
    const probIds = (probTypesRes.body.data as Array<{ id: string }>).map(
      (t) => t.id,
    );
    expect(probIds).toContain(sickLeaveId);
    expect(probIds).not.toContain(earnedLeaveId);

    const noticeTypesRes = await authed(noticeEmpCookie).get(
      '/api/v1/leaves/types/me',
    );
    expect(noticeTypesRes.status).toBe(200);
    const noticeIds = (noticeTypesRes.body.data as Array<{ id: string }>).map(
      (t) => t.id,
    );
    expect(noticeIds).toContain(sickLeaveId);
    expect(noticeIds).not.toContain(earnedLeaveId);

    // LOP has allowHalfDay=false -> half-day apply must fail with 400
    const halfDayLopRes = await authed(empApplyOnlyCookie)
      .post('/api/v1/leaves/requests')
      .send({
        leaveTypeId: lopLeaveId,
        startDate: '2026-12-21',
        endDate: '2026-12-21',
        isHalfDay: true,
        halfDaySession: HalfDaySession.FIRST_HALF,
        reason: 'Half day test against disallow',
      });
    expect(halfDayLopRes.status).toBe(400);

    // Probation employee applying for ACTIVE-only Earned Leave must be rejected (403)
    const probApplyElRes = await authed(probationEmpCookie)
      .post('/api/v1/leaves/requests')
      .send({
        leaveTypeId: earnedLeaveId,
        startDate: '2026-12-21',
        endDate: '2026-12-21',
        isHalfDay: false,
        reason: 'Probation user attempting active only',
      });
    expect(probApplyElRes.status).toBe(403);

    // Create a policy with maxConsecutiveDays=1 & requiresAttachment=true to verify constraints
    const restrictedRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} Restricted Leave`,
        code: `${codePrefix}_RST`,
        annualAllocation: 5,
        maxConsecutiveDays: 1,
        requiresAttachment: true,
        allowNegativeBalance: true,
      });
    expect(restrictedRes.status).toBe(201);
    const restrictedId = restrictedRes.body.data.id as string;
    tracker.leaveTypeIds.push(new Types.ObjectId(restrictedId));

    // Missing attachment -> 400
    const noAttachRes = await authed(empApplyOnlyCookie)
      .post('/api/v1/leaves/requests')
      .send({
        leaveTypeId: restrictedId,
        startDate: '2026-12-21',
        endDate: '2026-12-21',
        reason: 'Testing attachment requirement guard',
      });
    expect(noAttachRes.status).toBe(400);

    // Exceeds maxConsecutiveDays=1 (2 weekdays Mon-Tue) -> 400
    const consecRes = await authed(empApplyOnlyCookie)
      .post('/api/v1/leaves/requests')
      .send({
        leaveTypeId: restrictedId,
        startDate: '2026-12-21',
        endDate: '2026-12-22',
        attachmentUrl: 'https://example.com/doc.pdf',
        reason: 'Testing max consecutive days limit',
      });
    expect(consecRes.status).toBe(400);
  });

  // ── 5. Activate / Deactivate Lifecycle ─────────────────────────────────────
  it('Phase 5: Deactivates and reactivates Leave Type, blocks new applications while inactive, and preserves history', async () => {
    const deactRes = await authed(hrAdminCookie)
      .patch(`/api/v1/leaves/types/${sickLeaveId}/status`)
      .send({ isActive: false });
    expect(deactRes.status).toBe(200);
    expect(deactRes.body.data.isActive).toBe(false);

    const dbDeact = await connection!
      .db!.collection('leave_types')
      .findOne({ _id: new Types.ObjectId(sickLeaveId) });
    expect(dbDeact!.isActive).toBe(false);

    // Excluded from /types/me
    const meRes = await authed(empApplyOnlyCookie).get(
      '/api/v1/leaves/types/me',
    );
    const meIds = (meRes.body.data as Array<{ id: string }>).map((t) => t.id);
    expect(meIds).not.toContain(sickLeaveId);

    // Rejected on applyLeave
    const applyInactiveRes = await authed(empApplyOnlyCookie)
      .post('/api/v1/leaves/requests')
      .send({
        leaveTypeId: sickLeaveId,
        startDate: '2026-12-21',
        endDate: '2026-12-21',
        reason: 'Applying to deactivated leave type',
      });
    expect(applyInactiveRes.status).toBe(400);

    // Toggle without body restores isActive: true
    const toggleRes = await authed(hrAdminCookie)
      .patch(`/api/v1/leaves/types/${sickLeaveId}/status`)
      .send({});
    expect(toggleRes.status).toBe(200);
    expect(toggleRes.body.data.isActive).toBe(true);
  });

  // ── 6. Delete Protection (Real MongoDB Transactions — Cases A–D) ──────────
  it('Phase 6 Case A: Soft-deletes Leave Type with zero dependencies and allows reusing its code', async () => {
    const reusableCode = `${codePrefix}_DELA`;
    const created = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} Deletable`,
        code: reusableCode,
        annualAllocation: 4,
      });
    expect(created.status).toBe(201);
    const delId = created.body.data.id as string;
    tracker.leaveTypeIds.push(new Types.ObjectId(delId));

    const delRes = await authed(hrAdminCookie).delete(
      `/api/v1/leaves/types/${delId}`,
    );
    expect(delRes.status).toBe(200);
    expect(delRes.body.success).toBe(true);

    const dbDeleted = await connection!
      .db!.collection('leave_types')
      .findOne({ _id: new Types.ObjectId(delId) });
    expect(dbDeleted!.deletedAt).toBeTruthy();
    expect(dbDeleted!.isActive).toBe(false);

    const getDeleted = await authed(hrAdminCookie).get(
      `/api/v1/leaves/types/${delId}`,
    );
    expect(getDeleted.status).toBe(404);

    // Partial unique index allows recreating with same code once soft-deleted
    const recreated = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} Recreated`,
        code: reusableCode,
        annualAllocation: 4,
      });
    expect(recreated.status).toBe(201);
    tracker.leaveTypeIds.push(new Types.ObjectId(recreated.body.data.id));
  });

  it('Phase 6 Cases B, C, D: Blocks deletion via real MongoDB TX when LeaveBalance, LeaveRequest, or LeaveTransaction exists (including inactive LeaveTypes)', async () => {
    const db = connection!.db!;

    // Case B: LeaveBalance dependency
    const balTypeRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} Dep Balance`,
        code: `${codePrefix}_DEPB`,
        annualAllocation: 6,
      });
    expect(balTypeRes.status).toBe(201);
    const balTypeId = new Types.ObjectId(balTypeRes.body.data.id as string);
    tracker.leaveTypeIds.push(balTypeId);

    const balId = new Types.ObjectId();
    await db.collection('leave_balances').insertOne({
      _id: balId,
      employeeId: activeEmpId,
      leaveTypeId: balTypeId,
      year: 2026,
      allocatedDays: 6,
      carriedForwardDays: 0,
      creditedDays: 0,
      debitedDays: 0,
      pendingDays: 0,
      usedDays: 0,
      availableBalance: 6,
      deletedAt: null,
      updatedBy: hrAdminUserId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    tracker.leaveBalanceIds.push(balId);

    const delBalRes = await authed(hrAdminCookie).delete(
      `/api/v1/leaves/types/${balTypeId.toString()}`,
    );
    expect(delBalRes.status).toBe(400);
    expect(delBalRes.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);
    expect(String(delBalRes.body.error.message)).toContain('leave balances');
    const balTypeAfter = await db
      .collection('leave_types')
      .findOne({ _id: balTypeId });
    expect(balTypeAfter!.deletedAt).toBeNull();

    // Case C: LeaveRequest dependency
    const reqTypeRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} Dep Request`,
        code: `${codePrefix}_DEPR`,
        annualAllocation: 5,
      });
    expect(reqTypeRes.status).toBe(201);
    const reqTypeId = new Types.ObjectId(reqTypeRes.body.data.id as string);
    tracker.leaveTypeIds.push(reqTypeId);

    const reqId = new Types.ObjectId();
    await db.collection('leave_requests').insertOne({
      _id: reqId,
      employeeId: probationEmpId,
      leaveTypeId: reqTypeId,
      leaveTypeSnapshot: {
        name: `${tag} Dep Request`,
        code: `${codePrefix}_DEPR`,
        isPaid: true,
        allowHalfDay: true,
        deductWeekends: false,
        deductHolidays: false,
      },
      startDate: '2026-12-23',
      endDate: '2026-12-23',
      totalDays: 1,
      isHalfDay: false,
      yearBreakdown: [{ year: 2026, days: 1 }],
      reason: 'Historical request fixture',
      status: LeaveRequestStatus.APPROVED,
      appliedAt: new Date(),
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    tracker.leaveRequestIds.push(reqId);

    const delReqRes = await authed(hrAdminCookie).delete(
      `/api/v1/leaves/types/${reqTypeId.toString()}`,
    );
    expect(delReqRes.status).toBe(400);
    expect(delReqRes.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);
    expect(String(delReqRes.body.error.message)).toContain('leave requests');

    // Case D: LeaveTransaction dependency even on an INACTIVE LeaveType -> still blocked, deactivate works
    const txTypeRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/types')
      .send({
        name: `${tag} Dep Tx`,
        code: `${codePrefix}_DEPT`,
        annualAllocation: 8,
      });
    expect(txTypeRes.status).toBe(201);
    const txTypeId = new Types.ObjectId(txTypeRes.body.data.id as string);
    tracker.leaveTypeIds.push(txTypeId);

    const txId = new Types.ObjectId();
    await db.collection('leave_transactions').insertOne({
      _id: txId,
      employeeId: activeEmpId,
      leaveTypeId: txTypeId,
      year: 2026,
      transactionType: LeaveTransactionType.ALLOCATION,
      days: 8,
      previousAvailable: 0,
      newAvailable: 8,
      referenceId: null,
      referenceType: 'Allocation',
      actorId: hrAdminUserId,
      createdAt: new Date(),
    });
    tracker.leaveTransactionIds.push(txId);

    // Deactivate Instead works cleanly
    const deactTxType = await authed(hrAdminCookie)
      .patch(`/api/v1/leaves/types/${txTypeId.toString()}/status`)
      .send({ isActive: false });
    expect(deactTxType.status).toBe(200);
    expect(deactTxType.body.data.isActive).toBe(false);

    // Even while inactive, deletion remains blocked to preserve ledger integrity
    const delTxRes = await authed(hrAdminCookie).delete(
      `/api/v1/leaves/types/${txTypeId.toString()}`,
    );
    expect(delTxRes.status).toBe(400);
    expect(delTxRes.body.error.code).toBe(ErrorCode.VALIDATION_ERROR);
    expect(String(delTxRes.body.error.message)).toContain(
      'balance transactions',
    );
    // Confirm historical transaction remains intact
    const txDocAfter = await db
      .collection('leave_transactions')
      .findOne({ _id: txId });
    expect(txDocAfter).toBeTruthy();
    expect(txDocAfter!.days).toBe(8);
    // Confirm audit trail exists for Casual Leave create/update
    const casualAuditCount = await db
      .collection('audit_logs')
      .countDocuments({ targetId: new Types.ObjectId(casualLeaveId) });
    expect(casualAuditCount).toBeGreaterThanOrEqual(2);
  });

  // ── 7. Real RBAC, HrmsAccessGuard, Authentication & CSRF Guard ───────────
  it('Phase 7: Enforces RBAC, HRMS guard, Auth 401 and CSRF 403 across HR, Read-Only HR, Manager, Employee, CRM-Only, and Multi-Role actors', async () => {
    // Unauthenticated -> 401
    const unauthRes = await request(app!.getHttpServer()).get(
      '/api/v1/leaves/types',
    );
    expect(unauthRes.status).toBe(401);

    // Disallowed CSRF Origin on mutation -> 403
    const badCsrfRes = await request(app!.getHttpServer())
      .post('/api/v1/leaves/types')
      .set('Origin', 'https://evil.example.com')
      .set('Cookie', hrAdminCookie)
      .send({ name: `${tag} CSRF`, code: `${codePrefix}_CSRF` });
    expect(badCsrfRes.status).toBe(403);

    // Read-only HR (`leave_types.view` only): GET 200, POST/PATCH/DELETE 403
    expect(
      (await authed(readOnlyHrCookie).get('/api/v1/leaves/types')).status,
    ).toBe(200);
    expect(
      (
        await authed(readOnlyHrCookie)
          .post('/api/v1/leaves/types')
          .send({ name: `${tag} RO`, code: `${codePrefix}_RO` })
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(readOnlyHrCookie)
          .patch(`/api/v1/leaves/types/${casualLeaveId}`)
          .send({ description: 'blocked' })
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(readOnlyHrCookie)
          .patch(`/api/v1/leaves/types/${casualLeaveId}/status`)
          .send({ isActive: false })
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(readOnlyHrCookie).delete(
          `/api/v1/leaves/types/${casualLeaveId}`,
        )
      ).status,
    ).toBe(403);

    // Manager without HR leave_types mutate perms: GET 200, mutations 403
    expect(
      (await authed(managerCookie).get('/api/v1/leaves/types')).status,
    ).toBe(200);
    expect(
      (
        await authed(managerCookie)
          .post('/api/v1/leaves/types')
          .send({ name: `${tag} MGR`, code: `${codePrefix}_MGR` })
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(managerCookie).delete(
          `/api/v1/leaves/types/${casualLeaveId}`,
        )
      ).status,
    ).toBe(403);

    // Employee apply-only (`leave_requests.apply`, no `leave_types.view`): /types/me 200, /types* 403
    expect(
      (await authed(empApplyOnlyCookie).get('/api/v1/leaves/types/me')).status,
    ).toBe(200);
    expect(
      (await authed(empApplyOnlyCookie).get('/api/v1/leaves/types')).status,
    ).toBe(403);
    expect(
      (
        await authed(empApplyOnlyCookie).get(
          `/api/v1/leaves/types/${casualLeaveId}`,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(empApplyOnlyCookie)
          .post('/api/v1/leaves/types')
          .send({ name: `${tag} EMP`, code: `${codePrefix}_EMP` })
      ).status,
    ).toBe(403);

    // Employee with default `leave_types.view` (per role.seed.ts): GET 200, ALL mutations 403
    expect(
      (await authed(empDefaultViewCookie).get('/api/v1/leaves/types')).status,
    ).toBe(200);
    expect(
      (
        await authed(empDefaultViewCookie)
          .patch(`/api/v1/leaves/types/${casualLeaveId}`)
          .send({ description: 'hack' })
      ).status,
    ).toBe(403);

    // CRM-only user (no leave permissions): 403
    expect(
      (await authed(crmOnlyCookie).get('/api/v1/leaves/types')).status,
    ).toBe(403);
    expect(
      (await authed(crmOnlyCookie).get('/api/v1/leaves/types/me')).status,
    ).toBe(403);

    // Multi-role (HR Admin + Employee): permitted to manage AND query applicable ESS types
    expect(
      (await authed(multiRoleCookie).get('/api/v1/leaves/types')).status,
    ).toBe(200);
    expect(
      (await authed(multiRoleCookie).get('/api/v1/leaves/types/me')).status,
    ).toBe(200);
    const multiCreate = await authed(multiRoleCookie)
      .post('/api/v1/leaves/types')
      .send({ name: `${tag} MultiRole`, code: `${codePrefix}_MR` });
    expect(multiCreate.status).toBe(201);
    tracker.leaveTypeIds.push(new Types.ObjectId(multiCreate.body.data.id));
  });

  // ── 8. Pagination & Filters ────────────────────────────────────────────────
  it('Phase 8: Supports server-side pagination and isActive/isPaid filters accurately', async () => {
    const unpaidRes = await authed(hrAdminCookie).get(
      '/api/v1/leaves/types?isPaid=false&page=1&limit=10',
    );
    expect(unpaidRes.status).toBe(200);
    const unpaidIds = (
      unpaidRes.body.data as Array<{ id: string; isPaid: boolean }>
    ).map((t) => {
      expect(t.isPaid).toBe(false);
      return t.id;
    });
    expect(unpaidIds).toContain(lopLeaveId);

    const page1 = await authed(hrAdminCookie).get(
      '/api/v1/leaves/types?page=1&limit=2',
    );
    const page2 = await authed(hrAdminCookie).get(
      '/api/v1/leaves/types?page=2&limit=2',
    );
    expect(page1.status).toBe(200);
    expect(page2.status).toBe(200);
    expect(page1.body.meta.limit).toBe(2);
    expect(page1.body.meta.total).toBeGreaterThanOrEqual(4);
    expect(page1.body.meta.totalPages).toBeGreaterThanOrEqual(2);
    expect(page1.body.data).toHaveLength(2);
    const p1Ids = new Set(
      (page1.body.data as Array<{ id: string }>).map((r) => r.id),
    );
    for (const r of page2.body.data as Array<{ id: string }>) {
      expect(p1Ids.has(r.id)).toBe(false);
    }
  });
});
