/* eslint-disable @typescript-eslint/no-unsafe-member-access */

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

const EXPECTED_QA_DB = 'crm_hrms_leave_allocation_qa';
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
}

describe('Phase 3 — Leave Balance Allocation, Ledger & ESS Integration Real-DB E2E', () => {
  jest.setTimeout(180000);

  const runSuffix = `${Date.now().toString(36).slice(-5).toUpperCase()}${Math.random()
    .toString(36)
    .slice(2, 4)
    .toUpperCase()}`;
  const tag = `QA_P3_${runSuffix}`;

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
  };

  let hrAdminCookie = '';
  let readOnlyHrCookie = '';
  let managerCookie = '';
  let empActiveCookie = '';
  let empOtherCookie = '';
  let crmOnlyCookie = '';
  let multiRoleCookie = '';

  let empActiveId!: Types.ObjectId;
  let empProbationId!: Types.ObjectId;
  let empNoticeId!: Types.ObjectId;
  let empResignedId!: Types.ObjectId;
  let empTerminatedId!: Types.ObjectId;
  let empPendingId!: Types.ObjectId;
  let empOtherId!: Types.ObjectId;
  let empMultiId!: Types.ObjectId;

  let clTypeId!: Types.ObjectId; // Casual Leave: 12d, paid, ACTIVE/PROBATION
  let slTypeId!: Types.ObjectId; // Sick Leave: 8d, paid, ACTIVE/PROBATION
  let elTypeId!: Types.ObjectId; // Earned Leave: 15d, CF enabled unlimited (maxCarryForwardDays=0)
  let noticeAllowedTypeId!: Types.ObjectId; // 5d, allows NOTICE_PERIOD
  let lopTypeId!: Types.ObjectId; // Unpaid LOP: annualAllocation 0, allowNegativeBalance=true
  let zeroCappedTypeId!: Types.ObjectId; // annualAllocation 0, allowNegativeBalance=false
  let inactiveTypeId!: Types.ObjectId; // isActive=false, 10d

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
        `SAFETY STOP: Local MongoDB must be writable rs0 primary. Got: ${JSON.stringify(hello)}`,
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
        PermissionKeys.LEAVES_VIEW,
        PermissionModule.LEAVES,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.LEAVE_TYPES_VIEW,
        PermissionModule.LEAVE_TYPES,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.LEAVE_TYPES_CREATE,
        PermissionModule.LEAVE_TYPES,
        PermissionAction.CREATE,
      ],
      [
        PermissionKeys.LEAVE_BALANCES_VIEW_OWN,
        PermissionModule.LEAVE_BALANCES,
        PermissionAction.VIEW_OWN,
      ],
      [
        PermissionKeys.LEAVE_BALANCES_VIEW_TEAM,
        PermissionModule.LEAVE_BALANCES,
        PermissionAction.VIEW_TEAM,
      ],
      [
        PermissionKeys.LEAVE_BALANCES_ALLOCATE,
        PermissionModule.LEAVE_BALANCES,
        PermissionAction.ALLOCATE,
      ],
      [
        PermissionKeys.LEAVE_BALANCES_ADJUST,
        PermissionModule.LEAVE_BALANCES,
        PermissionAction.ADJUST,
      ],
      [
        PermissionKeys.LEAVE_BALANCES_CARRY_FORWARD,
        PermissionModule.LEAVE_BALANCES,
        PermissionAction.CARRY_FORWARD,
      ],
      [
        PermissionKeys.LEAVE_BALANCES_VIEW_OWN_TRANSACTIONS,
        PermissionModule.LEAVE_BALANCES,
        PermissionAction.VIEW_OWN_TRANSACTIONS,
      ],
      [
        PermissionKeys.LEAVE_BALANCES_VIEW_TEAM_TRANSACTIONS,
        PermissionModule.LEAVE_BALANCES,
        PermissionAction.VIEW_TEAM_TRANSACTIONS,
      ],
      [
        PermissionKeys.LEAVE_REQUESTS_APPLY,
        PermissionModule.LEAVE_REQUESTS,
        PermissionAction.APPLY,
      ],
      [
        PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
        PermissionModule.LEAVE_REQUESTS,
        PermissionAction.VIEW_OWN,
      ],
      [
        PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
        PermissionModule.LEAVE_REQUESTS,
        PermissionAction.VIEW_PENDING_APPROVALS,
      ],
      [
        PermissionKeys.LEAVE_REQUESTS_VIEW,
        PermissionModule.LEAVE_REQUESTS,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.LEAVE_REQUESTS_APPROVE,
        PermissionModule.LEAVE_REQUESTS,
        PermissionAction.APPROVE,
      ],
      [
        PermissionKeys.LEAVE_REQUESTS_REJECT,
        PermissionModule.LEAVE_REQUESTS,
        PermissionAction.REJECT,
      ],
      [
        PermissionKeys.LEAVE_REQUESTS_CANCEL_OWN,
        PermissionModule.LEAVE_REQUESTS,
        PermissionAction.CANCEL_OWN,
      ],
      [
        PermissionKeys.LEAVES_APPROVE,
        PermissionModule.LEAVES,
        PermissionAction.APPROVE,
      ],
      [
        PermissionKeys.EMPLOYEES_VIEW,
        PermissionModule.EMPLOYEES,
        PermissionAction.VIEW,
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
      PermissionKeys.LEAVES_VIEW,
      PermissionKeys.LEAVE_TYPES_VIEW,
      PermissionKeys.LEAVE_TYPES_CREATE,
      PermissionKeys.LEAVE_BALANCES_VIEW_TEAM,
      PermissionKeys.LEAVE_BALANCES_VIEW_TEAM_TRANSACTIONS,
      PermissionKeys.LEAVE_BALANCES_ALLOCATE,
      PermissionKeys.LEAVE_BALANCES_ADJUST,
      PermissionKeys.LEAVE_BALANCES_CARRY_FORWARD,
      PermissionKeys.LEAVE_REQUESTS_VIEW,
      PermissionKeys.LEAVE_REQUESTS_APPROVE,
      PermissionKeys.LEAVE_REQUESTS_REJECT,
      PermissionKeys.LEAVES_APPROVE,
      PermissionKeys.EMPLOYEES_VIEW,
    ]);
    const roHrRoleId = await createRole('hr_ro', [
      PermissionKeys.LEAVES_VIEW,
      PermissionKeys.LEAVE_TYPES_VIEW,
      PermissionKeys.LEAVE_BALANCES_VIEW_TEAM,
      PermissionKeys.LEAVE_BALANCES_VIEW_TEAM_TRANSACTIONS,
      PermissionKeys.EMPLOYEES_VIEW,
    ]);
    const mgrRoleId = await createRole('mgr', [
      PermissionKeys.LEAVE_BALANCES_VIEW_OWN,
      PermissionKeys.LEAVE_BALANCES_VIEW_OWN_TRANSACTIONS,
      PermissionKeys.LEAVE_BALANCES_VIEW_TEAM,
      PermissionKeys.LEAVE_BALANCES_VIEW_TEAM_TRANSACTIONS,
      PermissionKeys.LEAVE_REQUESTS_APPLY,
      PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
      PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
      PermissionKeys.LEAVE_REQUESTS_APPROVE,
      PermissionKeys.LEAVE_REQUESTS_REJECT,
      PermissionKeys.LEAVE_REQUESTS_CANCEL_OWN,
    ]);
    const empRoleId = await createRole('emp', [
      PermissionKeys.LEAVE_BALANCES_VIEW_OWN,
      PermissionKeys.LEAVE_BALANCES_VIEW_OWN_TRANSACTIONS,
      PermissionKeys.LEAVE_REQUESTS_APPLY,
      PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
      PermissionKeys.LEAVE_REQUESTS_CANCEL_OWN,
    ]);
    const crmRoleId = await createRole('crm', [PermissionKeys.LEADS_VIEW]);

    const branchId = new Types.ObjectId();
    tracker.branchIds.push(branchId);
    await branchCol.insertOne({
      _id: branchId,
      name: `${tag} HQ`,
      timezone: 'Asia/Kolkata',
      isActive: true,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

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
    const pwHash = await argon2.hash('QaP3#Pass2026!');

    const createActor = async (opts: {
      code: string;
      roleIds: Types.ObjectId[];
      withEmployee?: boolean;
      employmentStatus?: EmploymentStatus;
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
          phone: '9000000003',
          departmentId: deptId,
          designationId: desigId,
          branchId,
          shiftId,
          reportingManagerId: opts.reportingManagerId ?? null,
          dateOfJoining: new Date('2024-01-01T00:00:00.000Z'),
          employmentType: EmploymentType.FULL_TIME,
          employmentStatus: opts.employmentStatus ?? EmploymentStatus.ACTIVE,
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
    hrAdminCookie = hra.cookie;

    readOnlyHrCookie = (
      await createActor({
        code: 'HRO',
        roleIds: [roHrRoleId],
        withEmployee: false,
      })
    ).cookie;

    const mgr = await createActor({ code: 'MGR', roleIds: [mgrRoleId] });
    managerCookie = mgr.cookie;

    const empActive = await createActor({
      code: 'EMP_ACT',
      roleIds: [empRoleId],
      employmentStatus: EmploymentStatus.ACTIVE,
      reportingManagerId: mgr.empId,
    });
    empActiveId = empActive.empId!;
    empActiveCookie = empActive.cookie;

    const empOther = await createActor({
      code: 'EMP_OTH',
      roleIds: [empRoleId],
      employmentStatus: EmploymentStatus.ACTIVE,
      reportingManagerId: null,
    });
    empOtherId = empOther.empId!;
    empOtherCookie = empOther.cookie;

    empProbationId = (
      await createActor({
        code: 'EMP_PRB',
        roleIds: [empRoleId],
        employmentStatus: EmploymentStatus.PROBATION,
        reportingManagerId: mgr.empId,
      })
    ).empId!;
    empNoticeId = (
      await createActor({
        code: 'EMP_NTC',
        roleIds: [empRoleId],
        employmentStatus: EmploymentStatus.NOTICE_PERIOD,
        reportingManagerId: mgr.empId,
      })
    ).empId!;
    empResignedId = (
      await createActor({
        code: 'EMP_RES',
        roleIds: [empRoleId],
        employmentStatus: EmploymentStatus.RESIGNED,
      })
    ).empId!;
    empTerminatedId = (
      await createActor({
        code: 'EMP_TRM',
        roleIds: [empRoleId],
        employmentStatus: EmploymentStatus.TERMINATED,
      })
    ).empId!;
    empPendingId = (
      await createActor({
        code: 'EMP_PND',
        roleIds: [empRoleId],
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      })
    ).empId!;

    crmOnlyCookie = (
      await createActor({
        code: 'CRM',
        roleIds: [crmRoleId],
        withEmployee: false,
      })
    ).cookie;

    const multi = await createActor({
      code: 'MLT',
      roleIds: [hrAdminRoleId, empRoleId],
      employmentStatus: EmploymentStatus.ACTIVE,
    });
    empMultiId = multi.empId!;
    multiRoleCookie = multi.cookie;

    // Seed Leave Types for Phase 3C matrix
    const mkLt = async (
      doc: Record<string, unknown>,
    ): Promise<Types.ObjectId> => {
      const _id = new Types.ObjectId();
      tracker.leaveTypeIds.push(_id);
      await db.collection('leave_types').insertOne({
        _id,
        deletedAt: null,
        createdBy: hra.userId,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...doc,
      });
      return _id;
    };

    clTypeId = await mkLt({
      name: `${tag} Casual Leave`,
      code: `CL_${runSuffix}`,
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
      maxConsecutiveDays: null,
      requiresAttachment: false,
      isCarryForwardEnabled: false,
      maxCarryForwardDays: 0,
      isActive: true,
    });

    slTypeId = await mkLt({
      name: `${tag} Sick Leave`,
      code: `SL_${runSuffix}`,
      isPaid: true,
      annualAllocation: 8,
      allowHalfDay: true,
      allowNegativeBalance: false,
      allowDuringNoticePeriod: false,
      applicableEmploymentStatuses: [
        EmploymentStatus.ACTIVE,
        EmploymentStatus.PROBATION,
      ],
      deductWeekends: false,
      deductHolidays: false,
      maxConsecutiveDays: null,
      requiresAttachment: false,
      isCarryForwardEnabled: false,
      maxCarryForwardDays: 0,
      isActive: true,
    });

    elTypeId = await mkLt({
      name: `${tag} Earned Leave`,
      code: `EL_${runSuffix}`,
      isPaid: true,
      annualAllocation: 15,
      allowHalfDay: true,
      allowNegativeBalance: false,
      allowDuringNoticePeriod: false,
      applicableEmploymentStatuses: [
        EmploymentStatus.ACTIVE,
        EmploymentStatus.PROBATION,
      ],
      deductWeekends: false,
      deductHolidays: false,
      maxConsecutiveDays: null,
      requiresAttachment: false,
      isCarryForwardEnabled: true,
      maxCarryForwardDays: 0, // unlimited
      isActive: true,
    });

    noticeAllowedTypeId = await mkLt({
      name: `${tag} Notice Eligible`,
      code: `NE_${runSuffix}`,
      isPaid: true,
      annualAllocation: 5,
      allowHalfDay: true,
      allowNegativeBalance: false,
      allowDuringNoticePeriod: true,
      applicableEmploymentStatuses: [
        EmploymentStatus.ACTIVE,
        EmploymentStatus.PROBATION,
        EmploymentStatus.NOTICE_PERIOD,
        EmploymentStatus.RESIGNED,
        EmploymentStatus.TERMINATED,
        EmploymentStatus.PENDING_APPROVAL,
      ],
      deductWeekends: false,
      deductHolidays: false,
      maxConsecutiveDays: null,
      requiresAttachment: false,
      isCarryForwardEnabled: false,
      maxCarryForwardDays: 0,
      isActive: true,
    });

    lopTypeId = await mkLt({
      name: `${tag} Loss of Pay`,
      code: `LOP_${runSuffix}`,
      isPaid: false,
      annualAllocation: 0,
      allowHalfDay: true,
      allowNegativeBalance: true,
      allowDuringNoticePeriod: true,
      applicableEmploymentStatuses: [
        EmploymentStatus.ACTIVE,
        EmploymentStatus.PROBATION,
        EmploymentStatus.NOTICE_PERIOD,
      ],
      deductWeekends: false,
      deductHolidays: false,
      maxConsecutiveDays: null,
      requiresAttachment: false,
      isCarryForwardEnabled: false,
      maxCarryForwardDays: 0,
      isActive: true,
    });

    zeroCappedTypeId = await mkLt({
      name: `${tag} Zero Capped`,
      code: `ZC_${runSuffix}`,
      isPaid: true,
      annualAllocation: 0,
      allowHalfDay: false,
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
    });

    inactiveTypeId = await mkLt({
      name: `${tag} Inactive Leave`,
      code: `INACT_${runSuffix}`,
      isPaid: true,
      annualAllocation: 10,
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
      isActive: false,
    });
  });

  afterAll(async () => {
    if (connection?.db) {
      assertLocalReplicaSetIsolation(connection);
      const db = connection.db;
      // Delete only records belonging to tracked QA employees / users / leave types
      if (tracker.employeeIds.length > 0) {
        await db
          .collection('attendances')
          .deleteMany({ employeeId: { $in: tracker.employeeIds } });
        await db
          .collection('leave_requests')
          .deleteMany({ employeeId: { $in: tracker.employeeIds } });
        await db
          .collection('leave_transactions')
          .deleteMany({ employeeId: { $in: tracker.employeeIds } });
        await db
          .collection('leave_balances')
          .deleteMany({ employeeId: { $in: tracker.employeeIds } });
      }
      if (tracker.userIds.length > 0) {
        await db
          .collection('audit_logs')
          .deleteMany({ actorId: { $in: tracker.userIds } });
      }
      const safeDelete = async (col: string, ids: Types.ObjectId[]) => {
        if (ids.length > 0) {
          await db.collection(col).deleteMany({ _id: { $in: ids } });
        }
      };
      await safeDelete('leave_types', tracker.leaveTypeIds);
      await safeDelete('employees', tracker.employeeIds);
      await safeDelete('shifts', tracker.shiftIds);
      await safeDelete('designations', tracker.designationIds);
      await safeDelete('departments', tracker.departmentIds);
      await safeDelete('branches', tracker.branchIds);
      await safeDelete('sessions', tracker.sessionIds);
      await safeDelete('users', tracker.userIds);
      await safeDelete('roles', tracker.roleIds);
      await safeDelete('permissions', tracker.permissionIds);
    }
    if (app) {
      await app.close();
    }
  });

  it('Phase 3B/3C: Individual allocation, validation, duplicates, multi-year & 6 employment statuses work cleanly', async () => {
    const db = connection!.db!;

    // 1. Allocate CL (12d), SL (8d), EL (15d + 5d CF) for empActive in 2026
    const clAllocRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/balances/allocate')
      .send({
        employeeId: empActiveId.toString(),
        leaveTypeId: clTypeId.toString(),
        year: 2026,
        days: 12,
        remarks: `${tag} Initial CL 2026`,
      });
    expect(clAllocRes.status).toBe(201);
    expect(clAllocRes.body.data).toHaveLength(1);
    expect(clAllocRes.body.data[0].allocatedDays).toBe(12);
    expect(clAllocRes.body.data[0].availableBalance).toBe(12);

    const slAllocRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/balances/allocate')
      .send({
        employeeId: empActiveId.toString(),
        leaveTypeId: slTypeId.toString(),
        year: 2026,
        days: 8,
      });
    expect(slAllocRes.status).toBe(201);

    const elAllocRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/balances/allocate')
      .send({
        employeeId: empActiveId.toString(),
        leaveTypeId: elTypeId.toString(),
        year: 2026,
        days: 15,
        carriedForwardDays: 5,
      });
    expect(elAllocRes.status).toBe(201);
    expect(elAllocRes.body.data[0].carriedForwardDays).toBe(5);
    expect(elAllocRes.body.data[0].availableBalance).toBe(20);

    // Pro-rata CL (6d) for Probation employee
    const prbAllocRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/balances/allocate')
      .send({
        employeeId: empProbationId.toString(),
        leaveTypeId: clTypeId.toString(),
        year: 2026,
        days: 6,
        isProRata: true,
        remarks: `${tag} Pro-rata Probation`,
      });
    expect(prbAllocRes.status).toBe(201);
    expect(prbAllocRes.body.data[0].allocatedDays).toBe(6);

    // 2. Reject invalid payloads: negative, zero (on LOP 0 & ZC 0), excessive >365, >2 decimals, non-matching entitlement, pro-rata > max, inactive type
    expect(
      (
        await authed(hrAdminCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empOtherId.toString(),
            leaveTypeId: clTypeId.toString(),
            year: 2026,
            days: -2,
          })
      ).status,
    ).toBe(400);

    expect(
      (
        await authed(hrAdminCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empOtherId.toString(),
            leaveTypeId: lopTypeId.toString(),
            year: 2026,
            days: 0,
          })
      ).status,
    ).toBe(400);

    expect(
      (
        await authed(hrAdminCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empOtherId.toString(),
            leaveTypeId: clTypeId.toString(),
            year: 2026,
            days: 400,
          })
      ).status,
    ).toBe(400);

    expect(
      (
        await authed(hrAdminCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empOtherId.toString(),
            leaveTypeId: clTypeId.toString(),
            year: 2026,
            days: 10.125,
          })
      ).status,
    ).toBe(400);

    expect(
      (
        await authed(hrAdminCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empOtherId.toString(),
            leaveTypeId: clTypeId.toString(),
            year: 2026,
            days: 10, // mismatch vs annualAllocation=12 when isProRata=false
          })
      ).status,
    ).toBe(400);

    expect(
      (
        await authed(hrAdminCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empOtherId.toString(),
            leaveTypeId: clTypeId.toString(),
            year: 2026,
            days: 13,
            isProRata: true,
          })
      ).status,
    ).toBe(400);

    expect(
      (
        await authed(hrAdminCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empOtherId.toString(),
            leaveTypeId: inactiveTypeId.toString(),
            year: 2026,
            days: 10,
          })
      ).status,
    ).toBe(400);

    // 3. Duplicate allocation same (empActive, CL, 2026) -> 409 Conflict
    const dupRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/balances/allocate')
      .send({
        employeeId: empActiveId.toString(),
        leaveTypeId: clTypeId.toString(),
        year: 2026,
        days: 12,
      });
    expect(dupRes.status).toBe(409);

    const clDocs2026 = await db
      .collection('leave_balances')
      .find({
        employeeId: empActiveId,
        leaveTypeId: clTypeId,
        year: 2026,
        deletedAt: null,
      })
      .toArray();
    expect(clDocs2026).toHaveLength(1);
    expect(clDocs2026[0].availableBalance).toBe(12);

    // 4. Separate year allocation (empActive, CL, 2027) allowed independently
    const cl2027Res = await authed(hrAdminCookie)
      .post('/api/v1/leaves/balances/allocate')
      .send({
        employeeId: empActiveId.toString(),
        leaveTypeId: clTypeId.toString(),
        year: 2027,
        days: 12,
      });
    expect(cl2027Res.status).toBe(201);

    // 5. Eligibility across 6 statuses:
    // Notice period blocked on CL (not in applicableEmploymentStatuses) -> 403, allowed on noticeAllowedTypeId -> 201
    expect(
      (
        await authed(hrAdminCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empNoticeId.toString(),
            leaveTypeId: clTypeId.toString(),
            year: 2026,
            days: 12,
          })
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(hrAdminCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empNoticeId.toString(),
            leaveTypeId: noticeAllowedTypeId.toString(),
            year: 2026,
            days: 5,
          })
      ).status,
    ).toBe(201);

    // Resigned, Terminated, Pending Approval ALWAYS blocked (403) even when noticeAllowedTypeId lists all statuses
    for (const blockedEmpId of [empResignedId, empTerminatedId, empPendingId]) {
      expect(
        (
          await authed(hrAdminCookie)
            .post('/api/v1/leaves/balances/allocate')
            .send({
              employeeId: blockedEmpId.toString(),
              leaveTypeId: noticeAllowedTypeId.toString(),
              year: 2026,
              days: 5,
            })
        ).status,
      ).toBe(403);
    }
  });

  it('Phase 3C/3D: Adjustment preserves used/pending, maintains ledger integrity & prevents concurrent duplicate allocations/overspend', async () => {
    const db = connection!.db!;

    // Apply 2d leave for empOther (CL 2026 -> 12d allocated first) -> pendingDays=2, then adjust CREDIT +3 & DEBIT -1, verifying used/pending preserved
    expect(
      (
        await authed(hrAdminCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empOtherId.toString(),
            leaveTypeId: clTypeId.toString(),
            year: 2026,
            days: 12,
          })
      ).status,
    ).toBe(201);

    // Apply 1d approved (Mon 2026-02-02) + 2d pending (Wed-Thu 2026-02-04..05)
    const req1 = await authed(empOtherCookie)
      .post('/api/v1/leaves/requests')
      .send({
        leaveTypeId: clTypeId.toString(),
        startDate: '2026-02-02',
        endDate: '2026-02-02',
        reason: `${tag} Approved CL day`,
      });
    expect(req1.status).toBe(201);
    expect(
      (
        await authed(hrAdminCookie)
          .patch(`/api/v1/leaves/requests/${req1.body.data.id}/approve`)
          .send({ remarks: 'Approved' })
      ).status,
    ).toBe(200);

    const req2 = await authed(empOtherCookie)
      .post('/api/v1/leaves/requests')
      .send({
        leaveTypeId: clTypeId.toString(),
        startDate: '2026-02-04',
        endDate: '2026-02-05',
        reason: `${tag} Pending CL days`,
      });
    expect(req2.status).toBe(201);

    // Balance now: allocated=12, used=1, pending=2, available=9
    const creditRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/balances/adjust')
      .send({
        employeeId: empOtherId.toString(),
        leaveTypeId: clTypeId.toString(),
        year: 2026,
        adjustmentType: 'CREDIT',
        days: 2.5,
        reason: `${tag} Credit grant validation`,
      });
    expect(creditRes.status).toBe(201);
    expect(creditRes.body.data.allocatedDays).toBe(12);
    expect(creditRes.body.data.usedDays).toBe(1);
    expect(creditRes.body.data.pendingDays).toBe(2);
    expect(creditRes.body.data.creditedDays).toBe(2.5);
    expect(creditRes.body.data.availableBalance).toBe(11.5);

    const debitRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/balances/adjust')
      .send({
        employeeId: empOtherId.toString(),
        leaveTypeId: clTypeId.toString(),
        year: 2026,
        adjustmentType: 'DEBIT',
        days: 1,
        reason: `${tag} Debit correction`,
      });
    expect(debitRes.status).toBe(201);
    expect(debitRes.body.data.debitedDays).toBe(1);
    expect(debitRes.body.data.usedDays).toBe(1);
    expect(debitRes.body.data.pendingDays).toBe(2);
    expect(debitRes.body.data.availableBalance).toBe(10.5);

    // Excessive debit (> 10.5) must fail 400 and leave balance unchanged
    expect(
      (
        await authed(hrAdminCookie)
          .post('/api/v1/leaves/balances/adjust')
          .send({
            employeeId: empOtherId.toString(),
            leaveTypeId: clTypeId.toString(),
            year: 2026,
            adjustmentType: 'DEBIT',
            days: 11,
            reason: `${tag} Excessive debit test`,
          })
      ).status,
    ).toBe(400);

    const balDoc = await db.collection('leave_balances').findOne({
      employeeId: empOtherId,
      leaveTypeId: clTypeId,
      year: 2026,
      deletedAt: null,
    });
    expect(balDoc!.availableBalance).toBe(10.5);

    // Verify ledger transactions & audit logs match
    const txs = await db
      .collection('leave_transactions')
      .find({ employeeId: empOtherId, leaveTypeId: clTypeId, year: 2026 })
      .sort({ createdAt: 1 })
      .toArray();
    expect(txs.map((t) => [String(t.transactionType), Number(t.days)])).toEqual(
      [
        [LeaveTransactionType.ALLOCATION, 12],
        [LeaveTransactionType.RESERVATION, -1],
        [LeaveTransactionType.APPROVAL_DEBIT, -1],
        [LeaveTransactionType.RESERVATION, -2],
        [LeaveTransactionType.MANUAL_CREDIT, 2.5],
        [LeaveTransactionType.MANUAL_DEBIT, -1],
      ],
    );

    // Concurrency test 1: 5 parallel allocate requests for (empOther, SL, 2027) -> exactly 1 succeeds (201), 4 fail (409)
    const allocRace = await Promise.all(
      Array.from({ length: 5 }, () =>
        authed(hrAdminCookie).post('/api/v1/leaves/balances/allocate').send({
          employeeId: empOtherId.toString(),
          leaveTypeId: slTypeId.toString(),
          year: 2027,
          days: 8,
        }),
      ),
    );
    expect(allocRace.filter((r) => r.status === 201)).toHaveLength(1);
    expect(allocRace.filter((r) => r.status === 409)).toHaveLength(4);
    expect(
      await db.collection('leave_balances').countDocuments({
        employeeId: empOtherId,
        leaveTypeId: slTypeId,
        year: 2027,
        deletedAt: null,
      }),
    ).toBe(1);
    expect(
      await db.collection('leave_transactions').countDocuments({
        employeeId: empOtherId,
        leaveTypeId: slTypeId,
        year: 2027,
        transactionType: LeaveTransactionType.ALLOCATION,
      }),
    ).toBe(1);

    // Concurrency test 2: empOther applies two non-overlapping 6d requests simultaneously against SL 2027 (8d) -> only 1 succeeds
    const applyRace = await Promise.all([
      authed(empOtherCookie)
        .post('/api/v1/leaves/requests')
        .send({
          leaveTypeId: slTypeId.toString(),
          startDate: '2027-02-01', // Mon..Mon next week = 6 work days (skipping Sun)
          endDate: '2027-02-08',
          reason: `${tag} Concurrent leave A`,
        }),
      authed(empOtherCookie)
        .post('/api/v1/leaves/requests')
        .send({
          leaveTypeId: slTypeId.toString(),
          startDate: '2027-03-01', // Mon..Mon = 6 work days (skipping Sun)
          endDate: '2027-03-08',
          reason: `${tag} Concurrent leave B`,
        }),
    ]);
    expect(applyRace.filter((r) => r.status === 201)).toHaveLength(1);
    expect(applyRace.filter((r) => r.status === 400)).toHaveLength(1);
    const sl2027Bal = await db.collection('leave_balances').findOne({
      employeeId: empOtherId,
      leaveTypeId: slTypeId,
      year: 2027,
      deletedAt: null,
    });
    expect(sl2027Bal!.availableBalance).toBeGreaterThanOrEqual(0);
  });

  it('Phase 3E/3F/3G: ESS balances, leave apply/approve/reject/cancel lifecycle, zero/LOP negative & carry-forward reconcile cleanly', async () => {
    const db = connection!.db!;

    // ESS balances check for empActive 2026
    const essBalRes = await authed(empActiveCookie).get(
      '/api/v1/leaves/balances/me?year=2026',
    );
    expect(essBalRes.status).toBe(200);
    const essBalances = essBalRes.body.data as Array<Record<string, unknown>>;
    const essCl = essBalances.find(
      (b) => b.leaveTypeId === clTypeId.toString(),
    );
    const essEl = essBalances.find(
      (b) => b.leaveTypeId === elTypeId.toString(),
    );
    expect(essCl).toMatchObject({
      allocatedDays: 12,
      pendingDays: 0,
      usedDays: 0,
      availableBalance: 12,
    });
    expect(essEl).toMatchObject({
      allocatedDays: 15,
      carriedForwardDays: 5,
      availableBalance: 20,
    });

    // ESS dashboard summary returns persisted carriedForwardDays (5) on Earned Leave 2026
    const essDashRes = await authed(empActiveCookie).get(
      '/api/v1/dashboard/employee',
    );
    expect(essDashRes.status).toBe(200);
    const dashBalances = (essDashRes.body.data?.leave?.balances ?? []) as Array<
      Record<string, unknown>
    >;
    const dashEl = dashBalances.find(
      (b) => b.leaveTypeId === elTypeId.toString(),
    );
    expect(dashEl).toMatchObject({
      allocated: 15,
      carriedForward: 5,
      available: 20,
    });

    // Apply > available (15d CL against 12d) -> 400
    expect(
      (
        await authed(empActiveCookie)
          .post('/api/v1/leaves/requests')
          .send({
            leaveTypeId: clTypeId.toString(),
            startDate: '2026-04-06',
            endDate: '2026-04-22', // 15 working days
            reason: `${tag} Over balance CL`,
          })
      ).status,
    ).toBe(400);

    // Zero-capped leave type (0d, allowNegativeBalance=false) -> 400
    expect(
      (
        await authed(empActiveCookie)
          .post('/api/v1/leaves/requests')
          .send({
            leaveTypeId: zeroCappedTypeId.toString(),
            startDate: '2026-04-06',
            endDate: '2026-04-06',
            reason: `${tag} Zero capped leave`,
          })
      ).status,
    ).toBe(400);

    // Unpaid LOP (0d allocation, allowNegativeBalance=true) -> 201 and auto-creates balance (-2 available)
    const lopReqRes = await authed(empActiveCookie)
      .post('/api/v1/leaves/requests')
      .send({
        leaveTypeId: lopTypeId.toString(),
        startDate: '2026-04-06',
        endDate: '2026-04-07',
        reason: `${tag} Unpaid LOP leave`,
      });
    expect(lopReqRes.status).toBe(201);
    const lopBalDoc = await db.collection('leave_balances').findOne({
      employeeId: empActiveId,
      leaveTypeId: lopTypeId,
      year: 2026,
      deletedAt: null,
    });
    expect(lopBalDoc).toMatchObject({
      allocatedDays: 0,
      pendingDays: 2,
      availableBalance: -2,
    });

    // Apply CL 2d -> Approve (Mon-Tue 2026-05-04..05)
    const clReq1 = await authed(empActiveCookie)
      .post('/api/v1/leaves/requests')
      .send({
        leaveTypeId: clTypeId.toString(),
        startDate: '2026-05-04',
        endDate: '2026-05-05',
        reason: `${tag} CL to approve`,
      });
    expect(clReq1.status).toBe(201);
    expect(
      (
        await authed(managerCookie)
          .patch(`/api/v1/leaves/requests/${clReq1.body.data.id}/approve`)
          .send({ remarks: 'Approved by manager' })
      ).status,
    ).toBe(200);

    // Apply CL 1d -> Reject (2026-05-11)
    const clReq2 = await authed(empActiveCookie)
      .post('/api/v1/leaves/requests')
      .send({
        leaveTypeId: clTypeId.toString(),
        startDate: '2026-05-11',
        endDate: '2026-05-11',
        reason: `${tag} CL to reject`,
      });
    expect(clReq2.status).toBe(201);
    expect(
      (
        await authed(managerCookie)
          .patch(`/api/v1/leaves/requests/${clReq2.body.data.id}/reject`)
          .send({ reason: 'Project deadline' })
      ).status,
    ).toBe(200);

    // Apply CL 1d -> Cancel Pending (2026-05-18)
    const clReq3 = await authed(empActiveCookie)
      .post('/api/v1/leaves/requests')
      .send({
        leaveTypeId: clTypeId.toString(),
        startDate: '2026-05-18',
        endDate: '2026-05-18',
        reason: `${tag} CL cancel pending`,
      });
    expect(clReq3.status).toBe(201);
    expect(
      (
        await authed(empActiveCookie)
          .patch(`/api/v1/leaves/requests/${clReq3.body.data.id}/cancel`)
          .send({ reason: 'Plans changed' })
      ).status,
    ).toBe(200);

    // Apply future CL 2d (2027-06-07..08) -> Approve -> Cancel Approved
    const clReq4 = await authed(empActiveCookie)
      .post('/api/v1/leaves/requests')
      .send({
        leaveTypeId: clTypeId.toString(),
        startDate: '2027-06-07',
        endDate: '2027-06-08',
        reason: `${tag} Future CL cancel approved`,
      });
    expect(clReq4.status).toBe(201);
    expect(
      (
        await authed(managerCookie)
          .patch(`/api/v1/leaves/requests/${clReq4.body.data.id}/approve`)
          .send({ remarks: 'OK' })
      ).status,
    ).toBe(200);
    const cancelApprovedRes = await authed(empActiveCookie)
      .patch(`/api/v1/leaves/requests/${clReq4.body.data.id}/cancel`)
      .send({ reason: 'Cancelled before leave starts' });
    expect(cancelApprovedRes.status).toBe(200);
    expect(cancelApprovedRes.body.data.status).toBe(
      LeaveRequestStatus.CANCELLED,
    );

    const cl2026After = await db.collection('leave_balances').findOne({
      employeeId: empActiveId,
      leaveTypeId: clTypeId,
      year: 2026,
      deletedAt: null,
    });
    expect(cl2026After).toMatchObject({
      allocatedDays: 12,
      pendingDays: 0,
      usedDays: 2,
      availableBalance: 10,
    });
    const cl2027After = await db.collection('leave_balances').findOne({
      employeeId: empActiveId,
      leaveTypeId: clTypeId,
      year: 2027,
      deletedAt: null,
    });
    expect(cl2027After).toMatchObject({
      allocatedDays: 12,
      pendingDays: 0,
      usedDays: 0,
      availableBalance: 12,
    });

    // Cross-year carry-forward for EL (unlimited maxCarryForwardDays=0): 2026 had 20d -> 2027 receives 20d CF, repeated call 409
    const cfRes = await authed(hrAdminCookie)
      .post('/api/v1/leaves/balances/carry-forward')
      .send({
        fromYear: 2026,
        toYear: 2027,
        employeeId: empActiveId.toString(),
        leaveTypeId: elTypeId.toString(),
      });
    expect(cfRes.status).toBe(201);
    expect(cfRes.body.data.totalCarriedForwardDays).toBe(20);
    const el2027Bal = await db.collection('leave_balances').findOne({
      employeeId: empActiveId,
      leaveTypeId: elTypeId,
      year: 2027,
      deletedAt: null,
    });
    expect(el2027Bal).toMatchObject({
      allocatedDays: 0,
      carriedForwardDays: 20,
      availableBalance: 20,
    });
    expect(
      (
        await authed(hrAdminCookie)
          .post('/api/v1/leaves/balances/carry-forward')
          .send({
            fromYear: 2026,
            toYear: 2027,
            employeeId: empActiveId.toString(),
            leaveTypeId: elTypeId.toString(),
          })
      ).status,
    ).toBe(409);

    // Year-crossover apply (Dec 30–31 2026 [Wed-Thu = 2d] + Jan 1 2027 [Fri = 1d]) against EL (2026=20d, 2027=20d)
    const crossReq = await authed(empActiveCookie)
      .post('/api/v1/leaves/requests')
      .send({
        leaveTypeId: elTypeId.toString(),
        startDate: '2026-12-30',
        endDate: '2027-01-01',
        reason: `${tag} Cross-year EL`,
      });
    expect(crossReq.status).toBe(201);
    expect(crossReq.body.data.yearBreakdown).toEqual([
      { year: 2026, days: 2 },
      { year: 2027, days: 1 },
    ]);

    // Inspect ESS transactions (returns _id in controller today)
    const myTxRes = await authed(empActiveCookie).get(
      `/api/v1/leaves/balances/me/transactions?year=2026&leaveTypeId=${clTypeId.toString()}`,
    );
    expect(myTxRes.status).toBe(200);
    expect(myTxRes.body.data.length).toBeGreaterThanOrEqual(6);
  });

  it('Phase 3H: Enforces RBAC, employee isolation, manager team scoping, auth 401 & CSRF 403 across all 7 actors', async () => {
    // 1. Unauthenticated -> 401
    expect(
      (await request(app!.getHttpServer()).get('/api/v1/leaves/balances/me'))
        .status,
    ).toBe(401);

    // 2. Bad CSRF Origin -> 403
    expect(
      (
        await request(app!.getHttpServer())
          .post('/api/v1/leaves/balances/allocate')
          .set('Origin', 'https://evil.example.com')
          .set('Cookie', hrAdminCookie)
          .send({})
      ).status,
    ).toBe(403);

    // 3. Employee A (empActive) isolation
    expect(
      (await authed(empActiveCookie).get('/api/v1/leaves/balances/me')).status,
    ).toBe(200);
    expect(
      (
        await authed(empActiveCookie).get(
          `/api/v1/leaves/balances/employees/${empOtherId.toString()}`,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(empActiveCookie).get(
          `/api/v1/leaves/balances/employees/${empOtherId.toString()}/transactions`,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(empActiveCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empActiveId.toString(),
            leaveTypeId: slTypeId.toString(),
            year: 2027,
            days: 8,
          })
      ).status,
    ).toBe(403);

    // 4. Manager team scoping (allowed for direct report empActive, denied for non-report empOther; mutations denied 403)
    expect(
      (
        await authed(managerCookie).get(
          `/api/v1/leaves/balances/employees/${empActiveId.toString()}?year=2026`,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await authed(managerCookie).get(
          `/api/v1/leaves/balances/employees/${empActiveId.toString()}/transactions?year=2026`,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await authed(managerCookie).get(
          `/api/v1/leaves/balances/employees/${empOtherId.toString()}?year=2026`,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(managerCookie).get(
          `/api/v1/leaves/balances/employees/${empOtherId.toString()}/transactions?year=2026`,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(managerCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empActiveId.toString(),
            leaveTypeId: slTypeId.toString(),
            year: 2027,
            days: 8,
          })
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(managerCookie)
          .post('/api/v1/leaves/balances/adjust')
          .send({
            employeeId: empActiveId.toString(),
            leaveTypeId: clTypeId.toString(),
            year: 2026,
            adjustmentType: 'CREDIT',
            days: 1,
            reason: 'Unauthorized manager adjust',
          })
      ).status,
    ).toBe(403);

    // 5. Read-only HR (reads 200, mutations 403)
    expect(
      (
        await authed(readOnlyHrCookie).get(
          `/api/v1/leaves/balances/employees/${empOtherId.toString()}?year=2026`,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await authed(readOnlyHrCookie).get(
          `/api/v1/leaves/balances/employees/${empOtherId.toString()}/transactions?year=2026`,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await authed(readOnlyHrCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empMultiId.toString(),
            leaveTypeId: clTypeId.toString(),
            year: 2026,
            days: 12,
          })
      ).status,
    ).toBe(403);
    expect(
      (
        await authed(readOnlyHrCookie)
          .post('/api/v1/leaves/balances/carry-forward')
          .send({ fromYear: 2026, toYear: 2027 })
      ).status,
    ).toBe(403);

    // 6. CRM-only -> 403 across all balance/ESS endpoints
    expect(
      (await authed(crmOnlyCookie).get('/api/v1/leaves/balances/me')).status,
    ).toBe(403);
    expect(
      (
        await authed(crmOnlyCookie).get(
          `/api/v1/leaves/balances/employees/${empActiveId.toString()}`,
        )
      ).status,
    ).toBe(403);

    // 7. Multi-role (HR Admin + Employee): both admin & ESS endpoints work cleanly
    expect(
      (
        await authed(multiRoleCookie)
          .post('/api/v1/leaves/balances/allocate')
          .send({
            employeeId: empMultiId.toString(),
            leaveTypeId: clTypeId.toString(),
            year: 2026,
            days: 12,
          })
      ).status,
    ).toBe(201);
    const multiEss = await authed(multiRoleCookie).get(
      '/api/v1/leaves/balances/me?year=2026',
    );
    expect(multiEss.status).toBe(200);
    expect(multiEss.body.data).toHaveLength(1);
    expect(multiEss.body.data[0].allocatedDays).toBe(12);
  });
});
