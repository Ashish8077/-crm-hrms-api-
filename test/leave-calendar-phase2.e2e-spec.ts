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
  HolidayType,
  LeaveRequestStatus,
} from '../src/modules/leaves/constants/leaves.constant';
import {
  PermissionAction,
  PermissionKeys,
  PermissionModule,
} from '../src/modules/permissions/constants/permission.constant';
import { StorageService } from '../src/modules/storage/storage.service';
import { UserStatus } from '../src/modules/users/constants/user-status.constant';

const EXPECTED_QA_DB = 'crm_hrms_leave_calendar_qa';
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

interface Tracker {
  permissionIds: Types.ObjectId[];
  roleIds: Types.ObjectId[];
  userIds: Types.ObjectId[];
  sessionIds: Types.ObjectId[];
  branchIds: Types.ObjectId[];
  departmentIds: Types.ObjectId[];
  designationIds: Types.ObjectId[];
  shiftIds: Types.ObjectId[];
  employeeIds: Types.ObjectId[];
  leaveTypeIds: Types.ObjectId[];
  leaveBalanceIds: Types.ObjectId[];
  holidayIds: Types.ObjectId[];
  weeklyOffIds: Types.ObjectId[];
  leaveRequestIds: Types.ObjectId[];
  leaveTransactionIds: Types.ObjectId[];
  attendanceIds: Types.ObjectId[];
}

describe('Phase 2 — Holidays, Weekly Offs & Leave Calculation Real-DB E2E', () => {
  jest.setTimeout(180000);

  const runSuffix = `${Date.now().toString(36).slice(-5).toUpperCase()}${Math.random()
    .toString(36)
    .slice(2, 4)
    .toUpperCase()}`;
  const tag = `QA_P2_${runSuffix}`;

  let moduleRef: TestingModule | null = null;
  let app: INestApplication<App> | null = null;
  let connection: Connection | null = null;

  const tracker: Tracker = {
    permissionIds: [],
    roleIds: [],
    userIds: [],
    sessionIds: [],
    branchIds: [],
    departmentIds: [],
    designationIds: [],
    shiftIds: [],
    employeeIds: [],
    leaveTypeIds: [],
    leaveBalanceIds: [],
    holidayIds: [],
    weeklyOffIds: [],
    leaveRequestIds: [],
    leaveTransactionIds: [],
    attendanceIds: [],
  };

  let hrAdminCookie = '';
  let readOnlyHrCookie = '';
  let managerCookie = '';
  let empBranchACookie = '';
  let empBranchBCookie = '';
  let crmOnlyCookie = '';
  let multiRoleCookie = '';

  let hrAdminUserId!: Types.ObjectId;
  let branchAId!: Types.ObjectId;
  let branchBId!: Types.ObjectId;
  let inactiveBranchId!: Types.ObjectId;
  let empBranchAId!: Types.ObjectId;
  let empBranchBId!: Types.ObjectId;

  // Leave Types for Phase 2D calculation matrix
  let stdLeaveTypeId!: Types.ObjectId; // deductWeekends=false, deductHolidays=false
  let countWkndLeaveTypeId!: Types.ObjectId; // deductWeekends=true, deductHolidays=false
  let countHldyLeaveTypeId!: Types.ObjectId; // deductWeekends=false, deductHolidays=true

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
    const shiftCol = db.collection('shifts');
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
      tracker.permissionIds.push(_id);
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
      return _id;
    };

    const permsNeeded: Array<[string, string, string]> = [
      [
        PermissionKeys.HOLIDAYS_VIEW,
        PermissionModule.LEAVES,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.HOLIDAYS_CREATE,
        PermissionModule.LEAVES,
        PermissionAction.CREATE,
      ],
      [
        PermissionKeys.HOLIDAYS_EDIT,
        PermissionModule.LEAVES,
        PermissionAction.EDIT,
      ],
      [
        PermissionKeys.HOLIDAYS_DELETE,
        PermissionModule.LEAVES,
        PermissionAction.DELETE,
      ],
      [
        PermissionKeys.WORK_SCHEDULES_VIEW,
        PermissionModule.WORK_SCHEDULES,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.WORK_SCHEDULES_CREATE,
        PermissionModule.WORK_SCHEDULES,
        PermissionAction.CREATE,
      ],
      [
        PermissionKeys.WORK_SCHEDULES_EDIT,
        PermissionModule.WORK_SCHEDULES,
        PermissionAction.EDIT,
      ],
      [
        PermissionKeys.WORK_SCHEDULES_DELETE,
        PermissionModule.WORK_SCHEDULES,
        PermissionAction.DELETE,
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
        PermissionKeys.LEAVE_REQUESTS_APPROVE,
        PermissionModule.LEAVES,
        PermissionAction.APPROVE,
      ],
      [
        PermissionKeys.LEAVE_REQUESTS_REJECT,
        PermissionModule.LEAVES,
        PermissionAction.REJECT,
      ],
      [
        PermissionKeys.LEAVES_APPROVE,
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
    for (const [k, m, a] of permsNeeded) {
      permMap.set(k, await ensurePerm(k, m, a));
    }
    const pIds = (keys: string[]) => keys.map((k) => permMap.get(k)!);

    const createRole = async (suffix: string, keys: string[]) => {
      const _id = new Types.ObjectId();
      tracker.roleIds.push(_id);
      await roleCol.insertOne({
        _id,
        key: `${tag.toLowerCase()}_${suffix}`,
        name: `${tag} ${suffix}`,
        isSystemRole: false,
        isActive: true,
        permissionIds: pIds(keys),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      return _id;
    };

    const hrAdminRoleId = await createRole('hr_admin', [
      PermissionKeys.HOLIDAYS_VIEW,
      PermissionKeys.HOLIDAYS_CREATE,
      PermissionKeys.HOLIDAYS_EDIT,
      PermissionKeys.HOLIDAYS_DELETE,
      PermissionKeys.WORK_SCHEDULES_VIEW,
      PermissionKeys.WORK_SCHEDULES_CREATE,
      PermissionKeys.WORK_SCHEDULES_EDIT,
      PermissionKeys.WORK_SCHEDULES_DELETE,
      PermissionKeys.LEAVE_REQUESTS_APPROVE,
      PermissionKeys.LEAVE_REQUESTS_REJECT,
      PermissionKeys.LEAVES_APPROVE,
    ]);
    const roHrRoleId = await createRole('hr_ro', [
      PermissionKeys.HOLIDAYS_VIEW,
      PermissionKeys.WORK_SCHEDULES_VIEW,
    ]);
    const mgrRoleId = await createRole('mgr', [
      PermissionKeys.HOLIDAYS_VIEW,
      PermissionKeys.LEAVE_REQUESTS_APPLY,
      PermissionKeys.LEAVE_REQUESTS_APPROVE,
      PermissionKeys.LEAVE_REQUESTS_REJECT,
    ]);
    const empRoleId = await createRole('emp', [
      PermissionKeys.HOLIDAYS_VIEW,
      PermissionKeys.LEAVE_REQUESTS_APPLY,
      PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
    ]);
    const crmRoleId = await createRole('crm', [PermissionKeys.LEADS_VIEW]);

    branchAId = new Types.ObjectId();
    branchBId = new Types.ObjectId();
    inactiveBranchId = new Types.ObjectId();
    tracker.branchIds.push(branchAId, branchBId, inactiveBranchId);
    await branchCol.insertMany([
      {
        _id: branchAId,
        name: `${tag} Branch A`,
        timezone: 'Asia/Kolkata',
        isActive: true,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: branchBId,
        name: `${tag} Branch B`,
        timezone: 'Asia/Kolkata',
        isActive: true,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: inactiveBranchId,
        name: `${tag} Inactive Branch`,
        timezone: 'Asia/Kolkata',
        isActive: false,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    const deptId = new Types.ObjectId();
    tracker.departmentIds.push(deptId);
    await deptCol.insertOne({
      _id: deptId,
      name: `${tag} Dept`,
      code: `${runSuffix}_D`,
      isActive: true,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const desigId = new Types.ObjectId();
    tracker.designationIds.push(desigId);
    await desigCol.insertOne({
      _id: desigId,
      name: `${tag} Desig`,
      isActive: true,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const shiftId = new Types.ObjectId();
    tracker.shiftIds.push(shiftId);
    await shiftCol.insertOne({
      _id: shiftId,
      name: `${tag} Shift`,
      code: `SH_${runSuffix}`,
      startTime: '09:00',
      endTime: '18:00',
      isOvernight: false,
      gracePeriodMinutes: 15,
      breakDurationMinutes: 60,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
      isDefault: false,
      isActive: true,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const jwtService = new JwtService({
      secret: moduleRef.get(ConfigService).getOrThrow<string>('jwt.secret'),
      signOptions: { algorithm: 'HS256' },
    });
    const pwHash = await argon2.hash('QaP2#Pass2026!');

    const createActor = async (opts: {
      code: string;
      roleIds: Types.ObjectId[];
      branchId?: Types.ObjectId;
      withEmployee?: boolean;
      reportingManagerId?: Types.ObjectId | null;
    }) => {
      const userId = new Types.ObjectId();
      tracker.userIds.push(userId);
      const email = `${tag.toLowerCase()}.${opts.code.toLowerCase()}@example.com`;
      await userCol.insertOne({
        _id: userId,
        email,
        passwordHash: pwHash,
        firstName: 'QA',
        lastName: opts.code,
        roleIds: opts.roleIds,
        status: UserStatus.ACTIVE,
        tokenVersion: 0,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      let empId: Types.ObjectId | null = null;
      if (opts.withEmployee !== false) {
        empId = new Types.ObjectId();
        tracker.employeeIds.push(empId);
        await empCol.insertOne({
          _id: empId,
          userId,
          employeeCode: `${runSuffix}_${opts.code}`,
          firstName: 'QA',
          lastName: opts.code,
          workEmail: email,
          phone: '9000000002',
          departmentId: deptId,
          designationId: desigId,
          branchId: opts.branchId ?? branchAId,
          shiftId,
          reportingManagerId: opts.reportingManagerId ?? null,
          dateOfJoining: new Date('2025-01-01T00:00:00.000Z'),
          employmentType: EmploymentType.FULL_TIME,
          employmentStatus: EmploymentStatus.ACTIVE,
          allowRemoteAttendance: false,
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      }

      const sessionId = new Types.ObjectId();
      tracker.sessionIds.push(sessionId);
      await sessionCol.insertOne({
        _id: sessionId,
        userId,
        refreshTokenHash: createHash('sha256')
          .update(`${tag}:${opts.code}:${sessionId.toString()}`)
          .digest('hex'),
        expiresAt: new Date(Date.now() + 86400_000),
        isActive: true,
        revokedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const tok = jwtService.sign({
        sub: userId.toString(),
        sid: sessionId.toString(),
        type: 'access',
      });
      return { userId, empId, cookie: `${ACCESS_TOKEN_COOKIE}=${tok}` };
    };

    const hra = await createActor({
      code: 'HRA',
      roleIds: [hrAdminRoleId],
      withEmployee: false,
    });
    hrAdminUserId = hra.userId;
    hrAdminCookie = hra.cookie;

    readOnlyHrCookie = (
      await createActor({
        code: 'HRO',
        roleIds: [roHrRoleId],
        withEmployee: false,
      })
    ).cookie;

    const mgr = await createActor({
      code: 'MGR',
      roleIds: [mgrRoleId],
      branchId: branchAId,
    });
    managerCookie = mgr.cookie;

    const empA = await createActor({
      code: 'EMPA',
      roleIds: [empRoleId],
      branchId: branchAId,
      reportingManagerId: mgr.empId,
    });
    empBranchAId = empA.empId!;
    empBranchACookie = empA.cookie;

    const empB = await createActor({
      code: 'EMPB',
      roleIds: [empRoleId],
      branchId: branchBId,
      reportingManagerId: mgr.empId,
    });
    empBranchBId = empB.empId!;
    empBranchBCookie = empB.cookie;

    crmOnlyCookie = (
      await createActor({
        code: 'CRM',
        roleIds: [crmRoleId],
        withEmployee: false,
      })
    ).cookie;

    multiRoleCookie = (
      await createActor({
        code: 'MLT',
        roleIds: [hrAdminRoleId, empRoleId],
        branchId: branchAId,
      })
    ).cookie;

    // Seed 3 Leave Types for Phase 2D duration calculation matrix + balances for 2026 & 2027
    stdLeaveTypeId = new Types.ObjectId();
    countWkndLeaveTypeId = new Types.ObjectId();
    countHldyLeaveTypeId = new Types.ObjectId();
    tracker.leaveTypeIds.push(
      stdLeaveTypeId,
      countWkndLeaveTypeId,
      countHldyLeaveTypeId,
    );

    await db.collection('leave_types').insertMany([
      {
        _id: stdLeaveTypeId,
        name: `${tag} Standard`,
        code: `ST_${runSuffix}`,
        isPaid: true,
        annualAllocation: 30,
        allowHalfDay: true,
        allowNegativeBalance: false,
        allowDuringNoticePeriod: false,
        applicableEmploymentStatuses: [EmploymentStatus.ACTIVE],
        deductWeekends: false,
        deductHolidays: false,
        maxConsecutiveDays: null,
        requiresAttachment: false,
        isCarryForwardEnabled: false,
        maxCarryForwardDays: 0,
        isActive: true,
        deletedAt: null,
        createdBy: hrAdminUserId,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: countWkndLeaveTypeId,
        name: `${tag} Deduct Weekends`,
        code: `CW_${runSuffix}`,
        isPaid: true,
        annualAllocation: 30,
        allowHalfDay: true,
        allowNegativeBalance: false,
        allowDuringNoticePeriod: false,
        applicableEmploymentStatuses: [EmploymentStatus.ACTIVE],
        deductWeekends: true,
        deductHolidays: false,
        maxConsecutiveDays: null,
        requiresAttachment: false,
        isCarryForwardEnabled: false,
        maxCarryForwardDays: 0,
        isActive: true,
        deletedAt: null,
        createdBy: hrAdminUserId,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: countHldyLeaveTypeId,
        name: `${tag} Deduct Holidays`,
        code: `CH_${runSuffix}`,
        isPaid: true,
        annualAllocation: 30,
        allowHalfDay: true,
        allowNegativeBalance: false,
        allowDuringNoticePeriod: false,
        applicableEmploymentStatuses: [EmploymentStatus.ACTIVE],
        deductWeekends: false,
        deductHolidays: true,
        maxConsecutiveDays: null,
        requiresAttachment: false,
        isCarryForwardEnabled: false,
        maxCarryForwardDays: 0,
        isActive: true,
        deletedAt: null,
        createdBy: hrAdminUserId,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);

    for (const empId of [empBranchAId, empBranchBId]) {
      for (const ltId of [
        stdLeaveTypeId,
        countWkndLeaveTypeId,
        countHldyLeaveTypeId,
      ]) {
        for (const yr of [2026, 2027]) {
          const balId = new Types.ObjectId();
          tracker.leaveBalanceIds.push(balId);
          await db.collection('leave_balances').insertOne({
            _id: balId,
            employeeId: empId,
            leaveTypeId: ltId,
            year: yr,
            allocatedDays: 30,
            carriedForwardDays: 0,
            creditedDays: 0,
            debitedDays: 0,
            pendingDays: 0,
            usedDays: 0,
            availableBalance: 30,
            deletedAt: null,
            updatedBy: hrAdminUserId,
            createdAt: new Date(),
            updatedAt: new Date(),
          });
        }
      }
    }
  });

  afterAll(async () => {
    if (connection?.db) {
      assertLocalReplicaSetIsolation(connection);
      const db = connection.db;
      const safeDelete = async (col: string, ids: Types.ObjectId[]) => {
        if (ids.length > 0) {
          await db.collection(col).deleteMany({ _id: { $in: ids } });
        }
      };

      // Also collect any leave_requests, leave_transactions, attendances created for QA employees
      const empRequests = await db
        .collection('leave_requests')
        .find({ employeeId: { $in: tracker.employeeIds } })
        .project({ _id: 1 })
        .toArray();
      const allReqIds = Array.from(
        new Set([
          ...tracker.leaveRequestIds.map((id) => id.toString()),
          ...empRequests.map((d) => String(d._id)),
        ]),
      ).map((s) => new Types.ObjectId(s));

      await db.collection('leave_transactions').deleteMany({
        employeeId: { $in: tracker.employeeIds },
      });
      await db.collection('attendances').deleteMany({
        employeeId: { $in: tracker.employeeIds },
      });
      await safeDelete('leave_requests', allReqIds);
      await safeDelete('leave_balances', tracker.leaveBalanceIds);
      await safeDelete('leave_types', tracker.leaveTypeIds);
      await safeDelete('holidays', tracker.holidayIds);
      await safeDelete('weekly_off_configs', tracker.weeklyOffIds);

      const auditTargets = [
        ...tracker.holidayIds,
        ...tracker.weeklyOffIds,
        ...allReqIds,
      ];
      if (auditTargets.length > 0 || tracker.userIds.length > 0) {
        await db.collection('audit_logs').deleteMany({
          $or: [
            ...(auditTargets.length > 0
              ? [{ targetId: { $in: auditTargets } }]
              : []),
            ...(tracker.userIds.length > 0
              ? [{ actorId: { $in: tracker.userIds } }]
              : []),
          ],
        });
      }

      await safeDelete('sessions', tracker.sessionIds);
      await safeDelete('employees', tracker.employeeIds);
      await safeDelete('users', tracker.userIds);
      await safeDelete('roles', tracker.roleIds);
      await safeDelete('permissions', tracker.permissionIds);
      await safeDelete('shifts', tracker.shiftIds);
      await safeDelete('branches', tracker.branchIds);
      await safeDelete('departments', tracker.departmentIds);
      await safeDelete('designations', tracker.designationIds);
    }

    if (app) {
      await app.close();
    } else if (moduleRef) {
      await moduleRef.close();
    }
  });

  // ── Phase 2B: Holiday Management CRUD, Filters, Edit, Status, Delete ──────
  let repDayId = '';
  let diwaliId = '';
  let branchAHolidayId = '';
  let newYear2027Id = '';

  it('Phase 2B: Creates Republic Day, Independence Day, Diwali, branch-specific, optional & cross-year holidays and validates duplicates/invalid inputs', async () => {
    const createHol = async (body: Record<string, unknown>) => {
      const res = await authed(hrAdminCookie)
        .post('/api/v1/leaves/holidays')
        .send(body);
      if (res.status === 201 && res.body?.data?.id) {
        tracker.holidayIds.push(new Types.ObjectId(res.body.data.id as string));
      }
      return res;
    };

    const repRes = await createHol({
      name: `Republic Day ${tag}`,
      date: '2026-01-26',
      type: HolidayType.PUBLIC,
      branchId: null,
      description: 'National Holiday',
      isActive: true,
    });
    expect(repRes.status).toBe(201);
    expect(repRes.body.data.year).toBe(2026);
    expect(repRes.body.data.branchId).toBeNull();
    repDayId = repRes.body.data.id;

    const indepRes = await createHol({
      name: `Independence Day ${tag}`,
      date: '2026-08-15',
      type: HolidayType.PUBLIC,
      branchId: null,
      isActive: true,
    });
    expect(indepRes.status).toBe(201);
    expect(indepRes.body.data.date).toBe('2026-08-15');

    const diwaliRes = await createHol({
      name: `Diwali ${tag}`,
      date: '2026-11-08',
      type: HolidayType.COMPANY,
      branchId: null,
      isActive: true,
    });
    expect(diwaliRes.status).toBe(201);
    diwaliId = diwaliRes.body.data.id;

    const branchARes = await createHol({
      name: `Branch A Regional ${tag}`,
      date: '2026-03-19',
      type: HolidayType.REGIONAL,
      branchId: branchAId.toString(),
      isActive: true,
    });
    expect(branchARes.status).toBe(201);
    expect(branchARes.body.data.branchId).toBe(branchAId.toString());
    branchAHolidayId = branchARes.body.data.id;

    const optRes = await createHol({
      name: `Optional Holiday ${tag}`,
      date: '2026-04-03',
      type: HolidayType.OPTIONAL,
      branchId: null,
      isActive: true,
    });
    expect(optRes.status).toBe(201);
    expect(optRes.body.data.type).toBe(HolidayType.OPTIONAL);

    const ny2027Res = await createHol({
      name: `New Year ${tag}`,
      date: '2027-01-01',
      type: HolidayType.PUBLIC,
      branchId: null,
      isActive: true,
    });
    expect(ny2027Res.status).toBe(201);
    newYear2027Id = ny2027Res.body.data.id;

    // Holiday falling on a Sunday (2026-08-16) for Branch A to test non-duplicate exclusion
    const sunHolRes = await createHol({
      name: `Sunday Festival ${tag}`,
      date: '2026-08-16',
      type: HolidayType.REGIONAL,
      branchId: branchAId.toString(),
      isActive: true,
    });
    expect(sunHolRes.status).toBe(201);
    expect(sunHolRes.body.data.branchId).toBe(branchAId.toString());

    // Duplicate (date + branchId) -> 409 CONFLICT
    const dupRes = await createHol({
      name: `Dup Republic Day ${tag}`,
      date: '2026-01-26',
      type: HolidayType.PUBLIC,
      branchId: null,
    });
    expect(dupRes.status).toBe(409);

    // Same date on DIFFERENT branch (Branch B on 2026-03-19) -> allowed 201!
    const sameDateDiffBranch = await createHol({
      name: `Branch B Regional ${tag}`,
      date: '2026-03-19',
      type: HolidayType.REGIONAL,
      branchId: branchBId.toString(),
    });
    expect(sameDateDiffBranch.status).toBe(201);

    // Validation failures: non-leap date, inactive branch, missing name, unknown field
    expect(
      (
        await createHol({
          name: `Bad Leap ${tag}`,
          date: '2026-02-29',
          type: HolidayType.PUBLIC,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await createHol({
          name: `Inactive Branch Hol ${tag}`,
          date: '2026-07-01',
          branchId: inactiveBranchId.toString(),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await createHol({
          name: '   ',
          date: '2026-07-02',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await createHol({
          name: `Extra Field ${tag}`,
          date: '2026-07-03',
          unsupportedField: true,
        })
      ).status,
    ).toBe(400);

    // Persist check in MongoDB
    const dbRep = await connection!
      .db!.collection('holidays')
      .findOne({ _id: new Types.ObjectId(repDayId) });
    expect(dbRep!.name).toBe(`Republic Day ${tag}`);
    expect(dbRep!.date).toBe('2026-01-26');
    expect(dbRep!.year).toBe(2026);
    expect(dbRep!.branchId).toBeNull();
    expect(dbRep!.deletedAt).toBeNull();
  });

  it('Phase 2B Listing, Edit, Activate/Deactivate & Delete lifecycle work accurately', async () => {
    // Year=2027 filter shows New Year 2027, excludes 2026
    const y2027 = await authed(hrAdminCookie).get(
      '/api/v1/leaves/holidays?year=2027',
    );
    expect(y2027.status).toBe(200);
    const y2027Ids = (y2027.body.data as Array<{ id: string }>).map(
      (h) => h.id,
    );
    expect(y2027Ids).toContain(newYear2027Id);
    expect(y2027Ids).not.toContain(repDayId);

    // branchId=company returns ONLY org-wide holidays (excludes Branch A & B)
    const orgOnly = await authed(hrAdminCookie).get(
      '/api/v1/leaves/holidays?year=2026&branchId=company&limit=100',
    );
    expect(orgOnly.status).toBe(200);
    for (const h of orgOnly.body.data as Array<{ branchId: string | null }>) {
      expect(h.branchId).toBeNull();
    }

    // branchId=<branchAId> includes org-wide + Branch A, excludes Branch B
    const branchAList = await authed(hrAdminCookie).get(
      `/api/v1/leaves/holidays?year=2026&branchId=${branchAId.toString()}&limit=100`,
    );
    expect(branchAList.status).toBe(200);
    const bAIds = (branchAList.body.data as Array<{ id: string }>).map(
      (h) => h.id,
    );
    expect(bAIds).toContain(repDayId);
    expect(bAIds).toContain(branchAHolidayId);
    for (const h of branchAList.body.data as Array<{
      branchId: string | null;
    }>) {
      expect(h.branchId === null || h.branchId === branchAId.toString()).toBe(
        true,
      );
    }

    // Edit: update description, deactivate, reactivate via PATCH
    const patchRes = await authed(hrAdminCookie)
      .patch(`/api/v1/leaves/holidays/${diwaliId}`)
      .send({
        name: `Diwali Edited ${tag}`,
        description: '',
        isActive: false,
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.name).toBe(`Diwali Edited ${tag}`);
    expect(patchRes.body.data.isActive).toBe(false);

    // Filter isActive=false matches edited Diwali
    const inactiveRes = await authed(hrAdminCookie).get(
      '/api/v1/leaves/holidays?year=2026&isActive=false',
    );
    expect(
      (inactiveRes.body.data as Array<{ id: string }>).some(
        (h) => h.id === diwaliId,
      ),
    ).toBe(true);

    // Reactivate Diwali
    const reactRes = await authed(hrAdminCookie)
      .patch(`/api/v1/leaves/holidays/${diwaliId}`)
      .send({ isActive: true });
    expect(reactRes.status).toBe(200);
    expect(reactRes.body.data.isActive).toBe(true);

    // Soft-delete disposable holiday -> 200, then 404 on GET, and date+branch becomes reusable!
    const tmpHol = await authed(hrAdminCookie)
      .post('/api/v1/leaves/holidays')
      .send({ name: `Temp Hol ${tag}`, date: '2026-09-09', branchId: null });
    expect(tmpHol.status).toBe(201);
    const tmpId = tmpHol.body.data.id as string;
    tracker.holidayIds.push(new Types.ObjectId(tmpId));

    const delRes = await authed(hrAdminCookie).delete(
      `/api/v1/leaves/holidays/${tmpId}`,
    );
    expect(delRes.status).toBe(200);
    expect(
      (await authed(hrAdminCookie).get(`/api/v1/leaves/holidays/${tmpId}`))
        .status,
    ).toBe(404);

    // Recreating on 2026-09-09 succeeds due to partial index { deletedAt: null }
    const recreateTmp = await authed(hrAdminCookie)
      .post('/api/v1/leaves/holidays')
      .send({
        name: `Temp Hol Recreated ${tag}`,
        date: '2026-09-09',
        branchId: null,
      });
    expect(recreateTmp.status).toBe(201);
    tracker.holidayIds.push(new Types.ObjectId(recreateTmp.body.data.id));
  });

  // ── Phase 2C: Weekly Off Configuration CRUD, Overlap, Effective & Edit ─────
  let companyWoId = '';
  let branchAWoId = '';

  it('Phase 2C: Creates Company Default (Sun) & Branch A Override (Sun + 2nd/4th Sat), checks effective resolution, enforces overlap & PATCH rules', async () => {
    const createWo = async (body: Record<string, unknown>) => {
      const res = await authed(hrAdminCookie)
        .post('/api/v1/work-schedules/weekly-offs')
        .send(body);
      if (res.status === 201 && res.body?.data?.id) {
        tracker.weeklyOffIds.push(
          new Types.ObjectId(res.body.data.id as string),
        );
      }
      return res;
    };

    // Company-wide default: Every Sunday (2026-01-01 ongoing)
    const compRes = await createWo({
      name: `Company Sunday Off ${tag}`,
      description: 'All Sundays off company-wide',
      branchId: null,
      days: [{ dayOfWeek: 0, occurrences: [1, 2, 3, 4, 5] }],
      effectiveFrom: '2026-01-01',
      effectiveTo: null,
      isActive: true,
    });
    expect(compRes.status).toBe(201);
    companyWoId = compRes.body.data.id;

    // Branch A override: Every Sunday + 2nd & 4th Saturday
    const brARes = await createWo({
      name: `Branch A Alt Sat ${tag}`,
      description: 'Sundays + 2nd/4th Sat',
      branchId: branchAId.toString(),
      days: [
        { dayOfWeek: 0, occurrences: [1, 2, 3, 4, 5] },
        { dayOfWeek: 6, occurrences: [2, 4] },
      ],
      effectiveFrom: '2026-01-01',
      effectiveTo: '2027-12-31',
      isActive: true,
    });
    expect(brARes.status).toBe(201);
    branchAWoId = brARes.body.data.id;

    // Overlapping active rule on same scope -> 409 CONFLICT
    const overlapRes = await createWo({
      name: `Overlap ${tag}`,
      branchId: branchAId.toString(),
      days: [{ dayOfWeek: 0, occurrences: [1, 2, 3, 4, 5] }],
      effectiveFrom: '2026-06-01',
      effectiveTo: '2026-12-31',
      isActive: true,
    });
    expect(overlapRes.status).toBe(409);

    // Check Effective endpoint:
    // 2026-01-10 is 2nd Saturday: Branch A = true (BRANCH_OVERRIDE), Branch B = false (COMPANY_DEFAULT)
    const effA = await authed(hrAdminCookie).get(
      `/api/v1/work-schedules/weekly-offs/effective?date=2026-01-10&branchId=${branchAId.toString()}`,
    );
    expect(effA.status).toBe(200);
    expect(effA.body.data.isWeeklyOff).toBe(true);
    expect(effA.body.data.source).toBe('BRANCH_OVERRIDE');

    const effB = await authed(hrAdminCookie).get(
      `/api/v1/work-schedules/weekly-offs/effective?date=2026-01-10&branchId=${branchBId.toString()}`,
    );
    expect(effB.status).toBe(200);
    expect(effB.body.data.isWeeklyOff).toBe(false);
    expect(effB.body.data.source).toBe('COMPANY_DEFAULT');

    // PATCH with forbidden branchId -> 400
    const badPatch = await authed(hrAdminCookie)
      .patch(`/api/v1/work-schedules/weekly-offs/${branchAWoId}`)
      .send({ name: 'Should Fail', branchId: branchBId.toString() });
    expect(badPatch.status).toBe(400);

    // Valid PATCH without branchId persists and keeps branchId unchanged
    const goodPatch = await authed(hrAdminCookie)
      .patch(`/api/v1/work-schedules/weekly-offs/${companyWoId}`)
      .send({
        name: `Company Sunday Updated ${tag}`,
        days: [{ dayOfWeek: 0, occurrences: [1, 2, 3, 4, 5] }],
        effectiveFrom: '2026-01-01',
        effectiveTo: null,
      });
    expect(goodPatch.status).toBe(200);
    expect(goodPatch.body.data.name).toBe(`Company Sunday Updated ${tag}`);
    expect(goodPatch.body.data.branchId).toBeNull();

    // Verify status toggle + delete on temporary inactive schedule
    const tmpWo = await createWo({
      name: `Temp Schedule ${tag}`,
      branchId: null,
      days: [{ dayOfWeek: 6, occurrences: [1, 2, 3, 4, 5] }],
      effectiveFrom: '2026-01-01',
      isActive: false,
    });
    expect(tmpWo.status).toBe(201);
    const tmpWoId = tmpWo.body.data.id as string;
    const delWo = await authed(hrAdminCookie).delete(
      `/api/v1/work-schedules/weekly-offs/${tmpWoId}`,
    );
    expect(delWo.status).toBe(200);
    expect(
      (
        await authed(hrAdminCookie).get(
          `/api/v1/work-schedules/weekly-offs/${tmpWoId}`,
        )
      ).status,
    ).toBe(404);
  });

  // ── Phase 2D: ALL 10 Leave Calculation Integration Scenarios + Approval/Rejection ──
  it('Phase 2D: Evaluates all 10 Leave + Holiday + Weekly Off calculation scenarios, balances, ledger & approval/rejection', async () => {
    const db = connection!.db!;
    const apply = (cookie: string, body: Record<string, unknown>) =>
      authed(cookie).post('/api/v1/leaves/requests').send(body);

    // 1. Leave on normal working day (Mon 2026-01-05) -> 1 day + test approval & attendance sync!
    const s1 = await apply(empBranchACookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-01-05',
      endDate: '2026-01-05',
      reason: 'Scenario 1 normal working day',
    });
    expect(s1.status).toBe(201);
    expect(s1.body.data.totalDays).toBe(1);
    const s1Id = s1.body.data.id as string;
    tracker.leaveRequestIds.push(new Types.ObjectId(s1Id));

    // Check reserved balance (30 -> pending 1, available 29)
    const balAfterApply = await db.collection('leave_balances').findOne({
      employeeId: empBranchAId,
      leaveTypeId: stdLeaveTypeId,
      year: 2026,
    });
    expect(balAfterApply!.pendingDays).toBe(1);
    expect(balAfterApply!.availableBalance).toBe(29);

    // Approve & verify usedDays=1, pendingDays=0, and Attendance synced ONLY for 2026-01-05
    const appS1 = await authed(hrAdminCookie)
      .patch(`/api/v1/leaves/requests/${s1Id}/approve`)
      .send({ remarks: 'Approved QA S1' });
    expect(appS1.status).toBe(200);
    const balAfterApp = await db.collection('leave_balances').findOne({
      employeeId: empBranchAId,
      leaveTypeId: stdLeaveTypeId,
      year: 2026,
    });
    expect(balAfterApp!.pendingDays).toBe(0);
    expect(balAfterApp!.usedDays).toBe(1);
    const attS1 = await db.collection('attendances').findOne({
      employeeId: empBranchAId,
      attendanceDate: '2026-01-05',
    });
    expect(attS1).toBeTruthy();

    // 2. Leave on configured weekly off:
    // 2a. deductWeekends=false on Sunday 2026-01-18 -> 400
    const s2Blocked = await apply(empBranchACookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-01-18',
      endDate: '2026-01-18',
      reason: 'Scenario 2 weekly off excluded',
    });
    expect(s2Blocked.status).toBe(400);

    // 2b. deductWeekends=true on Sunday 2026-01-18 -> 1 day
    const s2Deducted = await apply(empBranchACookie, {
      leaveTypeId: countWkndLeaveTypeId.toString(),
      startDate: '2026-01-18',
      endDate: '2026-01-18',
      reason: 'Scenario 2 weekly off counted',
    });
    expect(s2Deducted.status).toBe(201);
    expect(s2Deducted.body.data.totalDays).toBe(1);
    tracker.leaveRequestIds.push(new Types.ObjectId(s2Deducted.body.data.id));

    // 3. Leave on configured holiday (Republic Day 2026-01-26):
    // 3a. deductHolidays=false -> 400
    const s3Blocked = await apply(empBranchACookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-01-26',
      endDate: '2026-01-26',
      reason: 'Scenario 3 holiday excluded',
    });
    expect(s3Blocked.status).toBe(400);

    // 3b. deductHolidays=true -> 1 day
    const s3Deducted = await apply(empBranchACookie, {
      leaveTypeId: countHldyLeaveTypeId.toString(),
      startDate: '2026-01-26',
      endDate: '2026-01-26',
      reason: 'Scenario 3 holiday counted',
    });
    expect(s3Deducted.status).toBe(201);
    expect(s3Deducted.body.data.totalDays).toBe(1);
    tracker.leaveRequestIds.push(new Types.ObjectId(s3Deducted.body.data.id));

    // 3c. OPTIONAL holiday (2026-04-03 Fri) is NOT excluded automatically -> 1 day
    const s3Opt = await apply(empBranchACookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-04-03',
      endDate: '2026-04-03',
      reason: 'Scenario 3 optional holiday is working day',
    });
    expect(s3Opt.status).toBe(201);
    expect(s3Opt.body.data.totalDays).toBe(1);
    tracker.leaveRequestIds.push(new Types.ObjectId(s3Opt.body.data.id));

    // 3d. Branch isolation check: Branch A holiday 2026-03-19 ONLY blocks Branch A, Branch B counts 1 day!
    // (Recall we created a Branch B holiday on 2026-03-19 too earlier! Let's check Branch A holiday on Sunday Festival vs Branch B, OR create a Branch-A-only holiday on 2026-03-25 Wed!)
    const brAOnlyHol = await authed(hrAdminCookie)
      .post('/api/v1/leaves/holidays')
      .send({
        name: `Branch A Only ${tag}`,
        date: '2026-03-25',
        type: HolidayType.REGIONAL,
        branchId: branchAId.toString(),
      });
    expect(brAOnlyHol.status).toBe(201);
    tracker.holidayIds.push(new Types.ObjectId(brAOnlyHol.body.data.id));

    const branchABlocked = await apply(empBranchACookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-03-25',
      endDate: '2026-03-25',
      reason: 'Branch A holiday applies to Branch A',
    });
    expect(branchABlocked.status).toBe(400);

    const branchBCounts = await apply(empBranchBCookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-03-25',
      endDate: '2026-03-25',
      reason: 'Branch A holiday must NOT affect Branch B',
    });
    expect(branchBCounts.status).toBe(201);
    expect(branchBCounts.body.data.totalDays).toBe(1);
    tracker.leaveRequestIds.push(
      new Types.ObjectId(branchBCounts.body.data.id),
    );

    // 4. Leave covering a weekend (Fri 2026-01-09 .. Mon 2026-01-12, includes 2nd Sat 2026-01-10 & Sun 2026-01-11)
    // Branch A (Sun + 2nd/4th Sat off), deductWeekends=false -> 2 working days
    const s4A = await apply(empBranchACookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-01-09',
      endDate: '2026-01-12',
      reason: 'Scenario 4 Branch A 2nd Sat + Sun excluded',
    });
    expect(s4A.status).toBe(201);
    expect(s4A.body.data.totalDays).toBe(2);
    tracker.leaveRequestIds.push(new Types.ObjectId(s4A.body.data.id));
    const s4ADb = await db
      .collection('leave_requests')
      .findOne({ _id: new Types.ObjectId(s4A.body.data.id) });
    expect(s4ADb!.excludedDates).toEqual(['2026-01-10', '2026-01-11']);

    // Branch B (Sun off only), deductWeekends=false -> 3 working days (2nd Sat is working!)
    const s4B = await apply(empBranchBCookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-01-09',
      endDate: '2026-01-12',
      reason: 'Scenario 4 Branch B only Sun excluded',
    });
    expect(s4B.status).toBe(201);
    expect(s4B.body.data.totalDays).toBe(3);
    tracker.leaveRequestIds.push(new Types.ObjectId(s4B.body.data.id));
    const s4BDb = await db
      .collection('leave_requests')
      .findOne({ _id: new Types.ObjectId(s4B.body.data.id) });
    expect(s4BDb!.excludedDates).toEqual(['2026-01-11']);

    // Approve S4A and verify attendance records created for Fri 09 & Mon 12 ONLY (NOT Sat 10 or Sun 11!)
    const appS4A = await authed(hrAdminCookie)
      .patch(`/api/v1/leaves/requests/${s4A.body.data.id}/approve`)
      .send({ remarks: 'Approved S4A' });
    expect(appS4A.status).toBe(200);
    const satAtt = await db.collection('attendances').findOne({
      employeeId: empBranchAId,
      attendanceDate: '2026-01-10',
    });
    expect(satAtt).toBeNull();
    const friAtt = await db.collection('attendances').findOne({
      employeeId: empBranchAId,
      attendanceDate: '2026-01-09',
    });
    expect(friAtt).toBeTruthy();

    // 5. Leave covering holiday + overlapping holiday on Sunday (NO duplicate counting!)
    // 2026-08-14 Fri .. 2026-08-17 Mon covers Sat 2026-08-15 (Independence Day) AND Sun 2026-08-16 (Sunday + Sunday Festival)
    // Branch B (Sunday off only): Fri(14) + Mon(17) = 2 days; Sat(15) holiday, Sun(16) weekly off
    const s5 = await apply(empBranchBCookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-08-14',
      endDate: '2026-08-17',
      reason: 'Scenario 5 holiday + weekend no double deduction',
    });
    expect(s5.status).toBe(201);
    expect(s5.body.data.totalDays).toBe(2);
    tracker.leaveRequestIds.push(new Types.ObjectId(s5.body.data.id));

    // Branch A on same 2026-08-14..17 also has Sunday 08-16 as BOTH Holiday AND Weekly Off -> excludedDates deduplicates 08-16!
    const s5A = await apply(empBranchACookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-08-14',
      endDate: '2026-08-17',
      reason: 'Scenario 5 overlap Sunday+Holiday no duplicate excludedDates',
    });
    expect(s5A.status).toBe(201);
    expect(s5A.body.data.totalDays).toBe(2);
    tracker.leaveRequestIds.push(new Types.ObjectId(s5A.body.data.id));
    const s5ADb = await db
      .collection('leave_requests')
      .findOne({ _id: new Types.ObjectId(s5A.body.data.id) });
    expect(s5ADb!.excludedDates).toHaveLength(2);
    expect([...(s5ADb!.excludedDates as string[])].sort()).toEqual([
      '2026-08-15',
      '2026-08-16',
    ]);

    // 6. Leave spanning multiple weeks (Mon 2026-04-06 .. Fri 2026-04-17: 12 days, Sun 2026-04-12 off on Branch B) -> 11 days
    const s6 = await apply(empBranchBCookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-04-06',
      endDate: '2026-04-17',
      reason: 'Scenario 6 multi-week span',
    });
    expect(s6.status).toBe(201);
    expect(s6.body.data.totalDays).toBe(11);
    tracker.leaveRequestIds.push(new Types.ObjectId(s6.body.data.id));

    // 7. Leave spanning multiple months (Fri 2026-05-29 .. Tue 2026-06-02: excludes Sun 2026-05-31) -> 4 days
    const s7 = await apply(empBranchBCookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-05-29',
      endDate: '2026-06-02',
      reason: 'Scenario 7 multi-month span',
    });
    expect(s7.status).toBe(201);
    expect(s7.body.data.totalDays).toBe(4);
    tracker.leaveRequestIds.push(new Types.ObjectId(s7.body.data.id));

    // 8. Year-boundary Dec 2026 -> Jan 2027 (Wed 2026-12-30 .. Mon 2027-01-04)
    // Working days: 2026-12-30, 2026-12-31 (2 in 2026); 2027-01-01 Holiday excluded, 2027-01-02 Sat, 2027-01-03 Sun excluded, 2027-01-04 Mon -> (2 in 2027)
    // Note: Branch B only excludes Sundays on Saturdays, so Sat 2027-01-02 is 1 working day -> yearBreakdown: [{2026:2}, {2027:2}]!
    const bal2026Before = (await db.collection('leave_balances').findOne({
      employeeId: empBranchBId,
      leaveTypeId: stdLeaveTypeId,
      year: 2026,
    }))!.availableBalance as number;
    const bal2027Before = (await db.collection('leave_balances').findOne({
      employeeId: empBranchBId,
      leaveTypeId: stdLeaveTypeId,
      year: 2027,
    }))!.availableBalance as number;

    const s8 = await apply(empBranchBCookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-12-30',
      endDate: '2027-01-04',
      reason: 'Scenario 8 Dec-Jan year crossover',
    });
    expect(s8.status).toBe(201);
    expect(s8.body.data.totalDays).toBe(4);
    expect(s8.body.data.yearBreakdown).toEqual([
      { year: 2026, days: 2 },
      { year: 2027, days: 2 },
    ]);
    const s8Id = s8.body.data.id as string;
    tracker.leaveRequestIds.push(new Types.ObjectId(s8Id));

    const bal2026After = await db.collection('leave_balances').findOne({
      employeeId: empBranchBId,
      leaveTypeId: stdLeaveTypeId,
      year: 2026,
    });
    const bal2027After = await db.collection('leave_balances').findOne({
      employeeId: empBranchBId,
      leaveTypeId: stdLeaveTypeId,
      year: 2027,
    });
    expect(bal2026After!.availableBalance).toBe(bal2026Before - 2);
    expect(bal2027After!.availableBalance).toBe(bal2027Before - 2);

    // Reject S8 & verify BOTH 2026 and 2027 balances are restored cleanly
    const rejS8 = await authed(hrAdminCookie)
      .patch(`/api/v1/leaves/requests/${s8Id}/reject`)
      .send({ reason: 'Rejecting QA S8 to verify release' });
    expect(rejS8.status).toBe(200);
    expect(rejS8.body.data.status).toBe(LeaveRequestStatus.REJECTED);
    const bal2026Restored = await db.collection('leave_balances').findOne({
      employeeId: empBranchBId,
      leaveTypeId: stdLeaveTypeId,
      year: 2026,
    });
    const bal2027Restored = await db.collection('leave_balances').findOne({
      employeeId: empBranchBId,
      leaveTypeId: stdLeaveTypeId,
      year: 2027,
    });
    expect(bal2026Restored!.availableBalance).toBe(bal2026Before);
    expect(bal2027Restored!.availableBalance).toBe(bal2027Before);

    // 9. Half-day on a working day (Mon 2026-02-02) -> 0.5 day
    const s9 = await apply(empBranchACookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-02-02',
      endDate: '2026-02-02',
      isHalfDay: true,
      halfDaySession: HalfDaySession.FIRST_HALF,
      reason: 'Scenario 9 half day working day',
    });
    expect(s9.status).toBe(201);
    expect(s9.body.data.totalDays).toBe(0.5);
    tracker.leaveRequestIds.push(new Types.ObjectId(s9.body.data.id));

    // 10. Half-day on a holiday (2026-01-26) or weekly off (2026-01-11) -> 400
    const s10Hol = await apply(empBranchACookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-01-26',
      endDate: '2026-01-26',
      isHalfDay: true,
      halfDaySession: HalfDaySession.SECOND_HALF,
      reason: 'Scenario 10 half day on holiday',
    });
    expect(s10Hol.status).toBe(400);

    const s10Wo = await apply(empBranchACookie, {
      leaveTypeId: stdLeaveTypeId.toString(),
      startDate: '2026-02-08',
      endDate: '2026-02-08',
      isHalfDay: true,
      halfDaySession: HalfDaySession.FIRST_HALF,
      reason: 'Scenario 10 half day on weekly off',
    });
    expect(s10Wo.status).toBe(400);
  });

  // ── Phase 2E: RBAC across Holidays & Weekly Offs ───────────────────────────
  it('Phase 2E: Enforces RBAC, Auth 401 and CSRF 403 across all 7 actor types on Holidays and Weekly Offs', async () => {
    // Unauthenticated -> 401
    expect(
      (await request(app!.getHttpServer()).get('/api/v1/leaves/holidays'))
        .status,
    ).toBe(401);
    expect(
      (
        await request(app!.getHttpServer()).get(
          '/api/v1/work-schedules/weekly-offs',
        )
      ).status,
    ).toBe(401);

    // Bad CSRF Origin -> 403
    expect(
      (
        await request(app!.getHttpServer())
          .post('/api/v1/leaves/holidays')
          .set('Origin', 'https://evil.example.com')
          .set('Cookie', hrAdminCookie)
          .send({ name: 'Evil', date: '2026-10-10' })
      ).status,
    ).toBe(403);

    // Read-only HR (`holidays.view`, `work_schedules.view`): GET 200, mutations 403
    expect(
      (await authed(readOnlyHrCookie).get('/api/v1/leaves/holidays')).status,
    ).toBe(200);
    expect(
      (await authed(readOnlyHrCookie).get('/api/v1/work-schedules/weekly-offs'))
        .status,
    ).toBe(200);
    expect(
      (
        await authed(readOnlyHrCookie)
          .post('/api/v1/leaves/holidays')
          .send({ name: 'RO Hol', date: '2026-10-10' })
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(readOnlyHrCookie)
          .patch(`/api/v1/leaves/holidays/${repDayId}`)
          .send({ isActive: false })
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(readOnlyHrCookie).delete(
          `/api/v1/leaves/holidays/${repDayId}`,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(readOnlyHrCookie)
          .post('/api/v1/work-schedules/weekly-offs')
          .send({
            name: 'RO WO',
            days: [{ dayOfWeek: 0, occurrences: [1, 2, 3, 4, 5] }],
            effectiveFrom: '2028-01-01',
          })
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(readOnlyHrCookie)
          .patch(`/api/v1/work-schedules/weekly-offs/${companyWoId}/status`)
          .send({ isActive: false })
      ).status,
    ).toBe(403);

    // Manager (`holidays.view`, no `work_schedules.*`, no holiday mutate): Holidays GET 200, mutations 403; Weekly Off GET 403
    expect(
      (await authed(managerCookie).get('/api/v1/leaves/holidays')).status,
    ).toBe(200);
    expect(
      (
        await authed(managerCookie)
          .post('/api/v1/leaves/holidays')
          .send({ name: 'MGR Hol', date: '2026-10-11' })
      ).status,
    ).toBe(403);
    expect(
      (await authed(managerCookie).get('/api/v1/work-schedules/weekly-offs'))
        .status,
    ).toBe(403);

    // Employee (`holidays.view`, no `work_schedules.*`): Holidays GET 200 (for ESS calendar/cockpit), mutations 403; Weekly Off GET 403
    expect(
      (await authed(empBranchACookie).get('/api/v1/leaves/holidays')).status,
    ).toBe(200);
    expect(
      (
        await authed(empBranchACookie).delete(
          `/api/v1/leaves/holidays/${repDayId}`,
        )
      ).status,
    ).toBe(403);
    expect(
      (await authed(empBranchACookie).get('/api/v1/work-schedules/weekly-offs'))
        .status,
    ).toBe(403);

    // CRM-only user: 403 on all HRMS Holiday & Weekly Off routes
    expect(
      (await authed(crmOnlyCookie).get('/api/v1/leaves/holidays')).status,
    ).toBe(403);
    expect(
      (await authed(crmOnlyCookie).get('/api/v1/work-schedules/weekly-offs'))
        .status,
    ).toBe(403);

    // Multi-role (HR Admin + Employee): 200 on both Holiday & Weekly Off admin endpoints
    expect(
      (await authed(multiRoleCookie).get('/api/v1/leaves/holidays')).status,
    ).toBe(200);
    expect(
      (await authed(multiRoleCookie).get('/api/v1/work-schedules/weekly-offs'))
        .status,
    ).toBe(200);
  });
});
