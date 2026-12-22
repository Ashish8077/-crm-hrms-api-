/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import {
  HttpStatus,
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Connection, Model, Types } from 'mongoose';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { RedisModule } from '../../common/redis/redis.module';
import { RedisService } from '../../common/redis/redis.service';
import { parseTrustedProxyConfig } from '../../common/utils/ip-validation.util';
import { mapValidationErrors } from '../../common/validation/validation-error.mapper';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  AuditLog,
  AuditLogDocument,
} from '../audit-logs/schemas/audit-log.schema';
import { OfficeVerificationMode } from '../branches/constants/branch.constant';
import { Branch, BranchDocument } from '../branches/schemas/branch.schema';
import {
  EmploymentStatus,
  EmploymentType,
} from '../employees/constants/employee.constant';
import { OnboardingStatus } from '../employees/constants/onboarding.constant';
import {
  Employee,
  EmployeeDocument,
} from '../employees/schemas/employee.schema';
import { AttendanceModule } from './attendance.module';
import {
  AttendanceSource,
  AttendanceStatus,
  BreakType,
  WorkMode,
  WorkModeRequestStatus,
  WorkModeRequestType,
} from './constants/attendance.constant';
import { Attendance, AttendanceDocument } from './schemas/attendance.schema';
import { Shift, ShiftDocument } from './schemas/shift.schema';
import {
  WorkModeRequest,
  WorkModeRequestDocument,
} from './schemas/work-mode-request.schema';
import { ATTENDANCE_IP_POLICY_MESSAGES } from './utils/attendance-ip-policy.util';

const EXPECTED_QA_DB = 'crm_hrms_attendance_ip_qa';

const FAKE_TIMERS_OPTIONS = {
  doNotFake: [
    'nextTick',
    'setImmediate',
    'setTimeout',
    'clearTimeout',
    'setInterval',
    'clearInterval',
    'performance',
    'hrtime',
    'queueMicrotask',
  ] as Array<
    | 'nextTick'
    | 'setImmediate'
    | 'setTimeout'
    | 'clearTimeout'
    | 'setInterval'
    | 'clearInterval'
    | 'performance'
    | 'hrtime'
    | 'queueMicrotask'
  >,
};

function resolveVerifiedLoopbackQaUri(): string | null {
  const rawUri = process.env.MONGODB_URI?.trim();
  if (!rawUri) return null;

  let parsed: URL;
  try {
    parsed = new URL(rawUri);
  } catch {
    throw new Error('Invalid MONGODB_URI for attendance IP QA suite');
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') {
    throw new Error(
      `Refusing non-loopback MongoDB host '${host}' in attendance IP QA suite`,
    );
  }

  const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  if (dbName !== EXPECTED_QA_DB) {
    throw new Error(
      `Refusing database '${dbName}'. Expected isolated QA database '${EXPECTED_QA_DB}'`,
    );
  }

  return rawUri;
}

describe('Attendance IP Authorization Lifecycle - Real MongoDB + HTTP API E2E', () => {
  jest.setTimeout(60000);

  let moduleRef: TestingModule | null = null;
  let app: INestApplication<App> | null = null;
  let connection: Connection | null = null;
  let branchModel: Model<BranchDocument>;
  let shiftModel: Model<ShiftDocument>;
  let employeeModel: Model<EmployeeDocument>;
  let attendanceModel: Model<AttendanceDocument>;
  let workModeRequestModel: Model<WorkModeRequestDocument>;
  let auditLogModel: Model<AuditLogDocument>;

  const runTag = `QAIP${Date.now().toString(36).toUpperCase()}`;
  let currentRequestUserId = new Types.ObjectId();

  const createdBranchIds: Types.ObjectId[] = [];
  const createdShiftIds: Types.ObjectId[] = [];
  const createdEmployeeIds: Types.ObjectId[] = [];
  const createdAttendanceIds: Types.ObjectId[] = [];
  const createdWorkModeRequestIds: Types.ObjectId[] = [];
  const actorIdsForAuditCleanup = new Set<string>();

  let ipBranchId: Types.ObjectId;
  let otherIpBranchId: Types.ObjectId;
  let gpsBranchId: Types.ObjectId;
  let shiftId: Types.ObjectId;

  const cleanupTestData = async () => {
    if (!connection) return;
    const empIds = [...createdEmployeeIds];
    if (createdAttendanceIds.length || empIds.length) {
      await attendanceModel.deleteMany({
        $or: [
          { _id: { $in: createdAttendanceIds } },
          { employeeId: { $in: empIds } },
        ],
      });
      createdAttendanceIds.length = 0;
    }
    if (createdWorkModeRequestIds.length || empIds.length) {
      await workModeRequestModel.deleteMany({
        $or: [
          { _id: { $in: createdWorkModeRequestIds } },
          { employeeId: { $in: empIds } },
        ],
      });
      createdWorkModeRequestIds.length = 0;
    }
    if (actorIdsForAuditCleanup.size > 0) {
      await auditLogModel.deleteMany({
        actorId: {
          $in: Array.from(actorIdsForAuditCleanup).map(
            (id) => new Types.ObjectId(id),
          ),
        },
      });
    }
  };

  beforeAll(async () => {
    const uri = resolveVerifiedLoopbackQaUri();
    if (!uri) {
      throw new Error(
        `MONGODB_URI must point to local loopback '${EXPECTED_QA_DB}' to run attendance-ip.real-db.spec.ts`,
      );
    }

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              app: {
                nodeEnv: 'test',
                port: 3000,
                corsOrigin: 'http://localhost:3001',
                corsAllowedOrigins: ['http://localhost:3001'],
                trustProxy: parseTrustedProxyConfig('loopback'),
                swaggerEnabled: false,
              },
              attendance: {
                ipSimulationEnabled: false,
                simulatedIp: null,
              },
              database: { mongodbUri: uri },
              jwt: {
                secret: 'qa-local-attendance-ip-secret-only',
                accessTokenExpiresIn: '15m',
                refreshTokenExpiresIn: '7d',
                algorithm: 'HS256',
              },
              cookie: { secure: false },
            }),
          ],
        }),
        MongooseModule.forRoot(uri, {
          serverSelectionTimeoutMS: 5000,
          connectTimeoutMS: 5000,
        }),
        RedisModule,
        StorageModule,
        AttendanceModule,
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
      .useValue({})
      .compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    const connectedDb = connection.name || connection.db?.databaseName;
    if (connectedDb !== EXPECTED_QA_DB) {
      throw new Error(`Unsafe DB '${String(connectedDb)}' connected`);
    }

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
    workModeRequestModel = moduleRef.get<Model<WorkModeRequestDocument>>(
      getModelToken(WorkModeRequest.name),
    );
    auditLogModel = moduleRef.get<Model<AuditLogDocument>>(
      getModelToken(AuditLog.name),
    );

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        exceptionFactory: (errors) =>
          new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Request validation failed',
            HttpStatus.BAD_REQUEST,
            mapValidationErrors(errors),
          ),
      }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    app.use(
      (
        req: { user?: { userId: Types.ObjectId; sessionId: Types.ObjectId } },
        _res: unknown,
        next: () => void,
      ) => {
        req.user = {
          userId: currentRequestUserId,
          sessionId: new Types.ObjectId(),
        };
        next();
      },
    );
    (
      app.getHttpAdapter().getInstance() as {
        set: (setting: string, val: unknown) => void;
      }
    ).set('trust proxy', parseTrustedProxyConfig('loopback'));
    await app.init();

    const [ipBranch, otherBranch, gpsBranch, shift] = await Promise.all([
      branchModel.create({
        name: `${runTag}_HQ_IP`,
        verificationMode: OfficeVerificationMode.IP_ONLY,
        enforceIpCheck: true,
        allowedIps: ['198.51.100.25', '192.168.50.0/24'],
        timezone: 'Asia/Kolkata',
        isActive: true,
        deletedAt: null,
      }),
      branchModel.create({
        name: `${runTag}_OTHER_IP`,
        verificationMode: OfficeVerificationMode.IP_ONLY,
        enforceIpCheck: true,
        allowedIps: ['203.0.113.10'],
        timezone: 'Asia/Kolkata',
        isActive: true,
        deletedAt: null,
      }),
      branchModel.create({
        name: `${runTag}_GPS`,
        verificationMode: OfficeVerificationMode.GPS_ONLY,
        enforceIpCheck: false,
        latitude: 28.6139,
        longitude: 77.209,
        radiusMeters: 150,
        timezone: 'Asia/Kolkata',
        isActive: true,
        deletedAt: null,
      }),
      shiftModel.create({
        name: `${runTag}_General`,
        code: `${runTag}_GEN`,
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
      }),
    ]);

    ipBranchId = ipBranch._id;
    otherIpBranchId = otherBranch._id;
    gpsBranchId = gpsBranch._id;
    shiftId = shift._id;
    createdBranchIds.push(ipBranchId, otherIpBranchId, gpsBranchId);
    createdShiftIds.push(shiftId);
  });

  afterEach(async () => {
    jest.useRealTimers();
    await cleanupTestData();
  });

  afterAll(async () => {
    try {
      if (connection) {
        await cleanupTestData();
        if (createdEmployeeIds.length) {
          await employeeModel.deleteMany({ _id: { $in: createdEmployeeIds } });
        }
        if (createdShiftIds.length) {
          await shiftModel.deleteMany({ _id: { $in: createdShiftIds } });
        }
        if (createdBranchIds.length) {
          await branchModel.deleteMany({ _id: { $in: createdBranchIds } });
        }
      }
    } finally {
      if (app) {
        await app.close();
      } else if (moduleRef) {
        await moduleRef.close();
      }
    }
  });

  const createQaEmployee = async (
    suffix: string,
    branchId: Types.ObjectId,
    isRemoteAllowed = false,
  ) => {
    const userId = new Types.ObjectId();
    actorIdsForAuditCleanup.add(userId.toString());
    const emp = await employeeModel.create({
      userId,
      employeeCode: `${runTag}-${suffix}`,
      firstName: 'QA',
      lastName: suffix,
      workEmail: `${runTag.toLowerCase()}.${suffix.toLowerCase()}@qa.local`,
      dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      departmentId: new Types.ObjectId(),
      designationId: new Types.ObjectId(),
      branchId,
      shiftId,
      employmentType: EmploymentType.FULL_TIME,
      employmentStatus: EmploymentStatus.ACTIVE,
      onboardingStatus: OnboardingStatus.COMPLETED,
      isRemoteAllowed,
      deletedAt: null,
    });
    createdEmployeeIds.push(emp._id);
    return { emp, userId };
  };

  it('enforces office IP on check-in, break/start, break/end, and check-out via HTTP + real MongoDB without mutating failed attempts', async () => {
    if (!app) return;

    const { emp, userId } = await createQaEmployee('OFFICE01', ipBranchId);
    currentRequestUserId = userId;

    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    jest.setSystemTime(new Date('2026-12-21T03:35:00.000Z')); // 09:05 IST

    // 1. Unauthorized mobile IP check-in -> 403 Forbidden, 0 docs in DB
    const unauthIn = await request(app.getHttpServer())
      .post('/api/v1/attendance/check-in')
      .set('X-Forwarded-For', '203.0.113.55')
      .send({ workMode: WorkMode.OFFICE, source: AttendanceSource.WEB })
      .expect(HttpStatus.FORBIDDEN);
    expect(unauthIn.body.error.message).toBe(
      ATTENDANCE_IP_POLICY_MESSAGES.UNAUTHORIZED_NETWORK,
    );
    expect(unauthIn.body.error.message).not.toContain('203.0.113.55');
    expect(
      await attendanceModel.countDocuments({
        employeeId: emp._id,
        deletedAt: null,
      }),
    ).toBe(0);

    // 2. Authorized IPv4-mapped IPv6 office IP check-in -> 201 CHECKED_IN
    const authIn = await request(app.getHttpServer())
      .post('/api/v1/attendance/check-in')
      .set('X-Forwarded-For', '::ffff:198.51.100.25')
      .send({ workMode: WorkMode.OFFICE, source: AttendanceSource.WEB })
      .expect(HttpStatus.CREATED);
    expect(authIn.body.data.status).toBe(AttendanceStatus.CHECKED_IN);

    let doc = await attendanceModel
      .findOne({ employeeId: emp._id, attendanceDate: '2026-12-21' })
      .lean();
    expect(doc).toBeTruthy();
    expect(doc?.checkInIp).toBe('198.51.100.25');
    expect(doc?.checkInLocation?.isIpVerified).toBe(true);

    // 3. Unauthorized IP startBreak -> 403, DB stays CHECKED_IN with 0 breaks
    await request(app.getHttpServer())
      .post('/api/v1/attendance/break/start')
      .set('X-Forwarded-For', '203.0.113.55')
      .send({ type: BreakType.LUNCH })
      .expect(HttpStatus.FORBIDDEN);

    doc = await attendanceModel.findById(doc!._id).lean();
    expect(doc?.status).toBe(AttendanceStatus.CHECKED_IN);
    expect(doc?.breaks).toHaveLength(0);

    // 4. Authorized CIDR IP startBreak -> 201 ON_BREAK
    jest.setSystemTime(new Date('2026-12-21T07:30:00.000Z')); // 13:00 IST
    const authBreakStart = await request(app.getHttpServer())
      .post('/api/v1/attendance/break/start')
      .set('X-Forwarded-For', '192.168.50.15')
      .send({ type: BreakType.LUNCH })
      .expect(HttpStatus.CREATED);
    expect(authBreakStart.body.data.status).toBe(AttendanceStatus.ON_BREAK);

    // 5. Unauthorized IP endBreak -> 403, break remains open in DB
    jest.setSystemTime(new Date('2026-12-21T08:00:00.000Z')); // 13:30 IST
    await request(app.getHttpServer())
      .post('/api/v1/attendance/break/end')
      .set('X-Forwarded-For', '203.0.113.55')
      .send({ note: 'Back' })
      .expect(HttpStatus.FORBIDDEN);

    doc = await attendanceModel.findById(doc!._id).lean();
    expect(doc?.status).toBe(AttendanceStatus.ON_BREAK);
    expect(doc?.breaks[0]?.endTime).toBeNull();

    // 6. Authorized IP endBreak -> 200 CHECKED_IN
    await request(app.getHttpServer())
      .post('/api/v1/attendance/break/end')
      .set('X-Forwarded-For', '198.51.100.25')
      .send({ note: 'Resumed' })
      .expect(HttpStatus.OK);

    doc = await attendanceModel.findById(doc!._id).lean();
    expect(doc?.status).toBe(AttendanceStatus.CHECKED_IN);
    expect(doc?.breaks[0]?.endTime).not.toBeNull();
    expect(doc?.totalBreakMinutes).toBe(30);

    // 7. Unauthorized IP checkOut AND spoofed multi-hop X-Forwarded-For AND injected workMode -> REJECTED
    jest.setSystemTime(new Date('2026-12-21T12:35:00.000Z')); // 18:05 IST
    await request(app.getHttpServer())
      .post('/api/v1/attendance/check-out')
      .set('X-Forwarded-For', '203.0.113.55')
      .send({})
      .expect(HttpStatus.FORBIDDEN);

    await request(app.getHttpServer())
      .post('/api/v1/attendance/check-out')
      .set('X-Forwarded-For', '198.51.100.25, 203.0.113.55')
      .send({})
      .expect(HttpStatus.FORBIDDEN);

    await request(app.getHttpServer())
      .post('/api/v1/attendance/check-out')
      .set('X-Forwarded-For', '203.0.113.55')
      .send({ workMode: WorkMode.WORK_FROM_HOME })
      .expect(HttpStatus.BAD_REQUEST);

    doc = await attendanceModel.findById(doc!._id).lean();
    expect(doc?.status).toBe(AttendanceStatus.CHECKED_IN);
    expect(doc?.checkOutTime).toBeNull();

    // 8. Authorized office IP checkOut -> 200 PRESENT, checkoutNeedsReview=false
    const authOut = await request(app.getHttpServer())
      .post('/api/v1/attendance/check-out')
      .set('X-Forwarded-For', '198.51.100.25')
      .send({})
      .expect(HttpStatus.OK);

    expect(authOut.body.data.status).toBe(AttendanceStatus.PRESENT);
    expect(authOut.body.data.checkoutNeedsReview).toBe(false);
    expect(authOut.body.data.checkOutLocation?.isIpVerified).toBe(true);

    doc = await attendanceModel.findById(doc!._id).lean();
    expect(doc?.checkOutTime).not.toBeNull();
    expect(doc?.checkOutIp).toBe('198.51.100.25');
    expect(doc?.checkoutNeedsReview).toBe(false);
    expect(doc?.totalWorkMinutes).toBe(480);
  });

  it('rejects unapproved WFH bypass attempts, allows server-approved WFH lifecycle from non-office IP, and enforces branch isolation', async () => {
    if (!app) return;

    const { emp: wfhEmp, userId: wfhUserId } = await createQaEmployee(
      'WFH01',
      ipBranchId,
      true,
    );
    const { emp: otherBranchEmp, userId: otherBranchUserId } =
      await createQaEmployee('OTHER01', otherIpBranchId, false);
    const { emp: gpsEmp, userId: gpsUserId } = await createQaEmployee(
      'GPS01',
      gpsBranchId,
      false,
    );

    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    jest.setSystemTime(new Date('2026-12-21T03:35:00.000Z'));

    // 1. Unapproved WFH check-in rejected
    currentRequestUserId = wfhUserId;
    await request(app.getHttpServer())
      .post('/api/v1/attendance/check-in')
      .set('X-Forwarded-For', '203.0.113.99')
      .send({ workMode: WorkMode.WORK_FROM_HOME })
      .expect(HttpStatus.FORBIDDEN);

    // 2. Approved WFH request enables full remote lifecycle from unauthorized mobile IP
    const wmr = await workModeRequestModel.create({
      employeeId: wfhEmp._id,
      requestType: WorkModeRequestType.WFH,
      startDate: '2026-12-21',
      endDate: '2026-12-21',
      totalDays: 1,
      reason: 'Remote sprint work',
      status: WorkModeRequestStatus.APPROVED,
      appliedAt: new Date(),
      deletedAt: null,
    });
    createdWorkModeRequestIds.push(wmr._id);

    await request(app.getHttpServer())
      .post('/api/v1/attendance/check-in')
      .set('X-Forwarded-For', '203.0.113.99')
      .send({ workMode: WorkMode.WORK_FROM_HOME })
      .expect(HttpStatus.CREATED);

    await request(app.getHttpServer())
      .post('/api/v1/attendance/break/start')
      .set('X-Forwarded-For', '203.0.113.99')
      .send({ type: BreakType.TEA })
      .expect(HttpStatus.CREATED);

    jest.setSystemTime(new Date('2026-12-21T04:00:00.000Z'));
    await request(app.getHttpServer())
      .post('/api/v1/attendance/break/end')
      .set('X-Forwarded-For', '203.0.113.99')
      .send({})
      .expect(HttpStatus.OK);

    jest.setSystemTime(new Date('2026-12-21T12:35:00.000Z'));
    const wfhOut = await request(app.getHttpServer())
      .post('/api/v1/attendance/check-out')
      .set('X-Forwarded-For', '203.0.113.99')
      .send({})
      .expect(HttpStatus.OK);
    expect(wfhOut.body.data.workMode).toBe(WorkMode.WORK_FROM_HOME);

    // 3. Employee assigned to OTHER branch cannot check in using HQ IP
    currentRequestUserId = otherBranchUserId;
    await request(app.getHttpServer())
      .post('/api/v1/attendance/check-in')
      .set('X-Forwarded-For', '198.51.100.25')
      .send({ workMode: WorkMode.OFFICE })
      .expect(HttpStatus.FORBIDDEN);
    expect(
      await attendanceModel.countDocuments({
        employeeId: otherBranchEmp._id,
        deletedAt: null,
      }),
    ).toBe(0);

    // 4. Branch with enforceIpCheck=false (GPS_ONLY) allows non-office IP when valid GPS coordinates are provided
    currentRequestUserId = gpsUserId;
    jest.setSystemTime(new Date('2026-12-21T03:35:00.000Z'));
    await request(app.getHttpServer())
      .post('/api/v1/attendance/check-in')
      .set('X-Forwarded-For', '203.0.113.99')
      .send({
        workMode: WorkMode.OFFICE,
        source: AttendanceSource.MOBILE,
        location: { latitude: 28.6139, longitude: 77.209, accuracyMeters: 15 },
      })
      .expect(HttpStatus.CREATED);

    jest.setSystemTime(new Date('2026-12-21T12:35:00.000Z'));
    const gpsOut = await request(app.getHttpServer())
      .post('/api/v1/attendance/check-out')
      .set('X-Forwarded-For', '203.0.113.99')
      .send({
        source: AttendanceSource.MOBILE,
        location: { latitude: 28.6139, longitude: 77.209, accuracyMeters: 15 },
      })
      .expect(HttpStatus.OK);
    expect(gpsOut.body.data.employeeId).toBe(gpsEmp._id.toString());
    expect(gpsOut.body.data.checkOutLocation?.isGeofenceVerified).toBe(true);
  });
});
