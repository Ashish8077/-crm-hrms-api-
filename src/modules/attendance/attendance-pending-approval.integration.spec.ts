/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import {
  HttpStatus,
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { Connection, Model, Types } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types';

import configuration from '../../config/configuration';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { RedisModule } from '../../common/redis/redis.module';
import { RedisService } from '../../common/redis/redis.service';
import { CsrfGuard } from '../../common/guards/csrf.guard';

import { AuthModule } from '../auth/auth.module';
import { ACCESS_TOKEN_COOKIE } from '../auth/constants/auth.constants';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Session, SessionDocument } from '../auth/schemas/session.schema';
import { UsersModule } from '../users/users.module';
import { User, UserDocument } from '../users/schemas/user.schema';
import { UserStatus } from '../users/constants/user-status.constant';
import { RolesModule } from '../roles/roles.module';
import { Role, RoleDocument } from '../roles/schemas/role.schema';
import { PermissionsModule } from '../permissions/permissions.module';
import {
  Permission,
  PermissionDocument,
} from '../permissions/schemas/permission.schema';
import {
  PermissionAction,
  PermissionKeys,
  PermissionModule,
} from '../permissions/constants/permission.constant';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { PermissionsGuard } from '../authorization/guards/permissions.guard';
import { BranchesModule } from '../branches/branches.module';
import { OfficeVerificationMode } from '../branches/constants/branch.constant';
import { Branch, BranchDocument } from '../branches/schemas/branch.schema';
import { EmployeesModule } from '../employees/employees.module';
import {
  Employee,
  EmployeeDocument,
} from '../employees/schemas/employee.schema';
import {
  EmploymentStatus,
  EmploymentType,
} from '../employees/constants/employee.constant';
import { HrmsAccessGuard } from '../employees/guards/hrms-access.guard';
import { StorageModule } from '../storage/storage.module';
import { WorkSchedulesModule } from '../work-schedules/work-schedules.module';
import { LeavesModule } from '../leaves/leaves.module';
import { AttendanceModule } from './attendance.module';
import { Attendance, AttendanceDocument } from './schemas/attendance.schema';
import { Shift, ShiftDocument } from './schemas/shift.schema';
import {
  AttendanceRegularization,
  AttendanceRegularizationDocument,
} from './schemas/attendance-regularization.schema';
import {
  AttendanceSource,
  AttendanceStatus,
  BreakType,
  RegularizationStatus,
  RegularizationType,
  WorkMode,
} from './constants/attendance.constant';
import { AttendanceCalculationUtil } from './utils/attendance-calculation.util';
import {
  assertMongoSrvReachable,
  assertTestDatabaseConnection,
  resolveTestMongoUri,
} from '../payroll-periods/testing/payroll-attendance-real-db.factory';

describe('Attendance Module Integration — PENDING_APPROVAL Lifecycle Enforcement', () => {
  jest.setTimeout(120000);

  let app: INestApplication<App>;
  let moduleRef: TestingModule;
  let connection: Connection;

  let userModel: Model<UserDocument>;
  let sessionModel: Model<SessionDocument>;
  let roleModel: Model<RoleDocument>;
  let permissionModel: Model<PermissionDocument>;
  let employeeModel: Model<EmployeeDocument>;
  let branchModel: Model<BranchDocument>;
  let shiftModel: Model<ShiftDocument>;
  let attendanceModel: Model<AttendanceDocument>;
  let regularizationModel: Model<AttendanceRegularizationDocument>;

  const runTag = `PA_${Date.now().toString(36).toUpperCase()}`;

  // ID Trackers for absolute test cleanup
  const createdRoleIds: Types.ObjectId[] = [];
  const createdUserIds: Types.ObjectId[] = [];
  const createdSessionIds: Types.ObjectId[] = [];
  const createdEmployeeIds: Types.ObjectId[] = [];
  const createdBranchIds: Types.ObjectId[] = [];
  const createdShiftIds: Types.ObjectId[] = [];
  const createdAttendanceIds: Types.ObjectId[] = [];
  const createdRegularizationIds: Types.ObjectId[] = [];

  // Seeded Common Infrastructure
  let defaultBranch: BranchDocument;
  let defaultShift: ShiftDocument;

  // Test Actors & Tokens
  let pendingEmployee: EmployeeDocument;
  let pendingToken: string;

  let probationEmployee: EmployeeDocument;
  let probationToken: string;

  let activeEmployee: EmployeeDocument;
  let activeToken: string;

  let pendingManagerEmployee: EmployeeDocument;
  let pendingManagerToken: string;

  let probationManagerEmployee: EmployeeDocument;
  let probationManagerToken: string;

  let activeManagerEmployee: EmployeeDocument;
  let activeManagerToken: string;

  let subordinateEmployee: EmployeeDocument;

  beforeAll(async () => {
    const uri = resolveTestMongoUri();
    if (!uri) {
      throw new Error(
        'Test MongoDB URI not configured in .env.test (expected crm_hrms_test).',
      );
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
        UsersModule,
        RolesModule,
        PermissionsModule,
        AuditLogsModule,
        AuthorizationModule,
        EmployeesModule,
        BranchesModule,
        LeavesModule,
        WorkSchedulesModule,
        AttendanceModule,
      ],
      providers: [
        Reflector,
        { provide: APP_GUARD, useExisting: JwtAuthGuard },
        { provide: APP_GUARD, useExisting: PermissionsGuard },
        { provide: APP_GUARD, useExisting: HrmsAccessGuard },
        { provide: APP_GUARD, useClass: CsrfGuard },
      ],
    })
      .overrideProvider(RedisService)
      .useValue({
        exists: jest.fn().mockResolvedValue(false),
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn().mockResolvedValue('OK'),
        del: jest.fn().mockResolvedValue(0),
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
      }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();

    connection = moduleRef.get<Connection>(getConnectionToken());
    assertTestDatabaseConnection(connection);

    userModel = moduleRef.get<Model<UserDocument>>(getModelToken(User.name));
    sessionModel = moduleRef.get<Model<SessionDocument>>(
      getModelToken(Session.name),
    );
    roleModel = moduleRef.get<Model<RoleDocument>>(getModelToken(Role.name));
    permissionModel = moduleRef.get<Model<PermissionDocument>>(
      getModelToken(Permission.name),
    );
    employeeModel = moduleRef.get<Model<EmployeeDocument>>(
      getModelToken(Employee.name),
    );
    branchModel = moduleRef.get<Model<BranchDocument>>(
      getModelToken(Branch.name),
    );
    shiftModel = moduleRef.get<Model<ShiftDocument>>(getModelToken(Shift.name));
    attendanceModel = moduleRef.get<Model<AttendanceDocument>>(
      getModelToken(Attendance.name),
    );
    regularizationModel = moduleRef.get<
      Model<AttendanceRegularizationDocument>
    >(getModelToken(AttendanceRegularization.name));

    // 1. Ensure required attendance permissions exist
    const ensurePerm = async (
      key: string,
      mod: PermissionModule,
      action: PermissionAction,
    ): Promise<PermissionDocument> => {
      const existing = await permissionModel.findOne({ key }).exec();
      if (existing) return existing;
      return permissionModel.create({
        key,
        module: mod,
        action,
        isActive: true,
      });
    };

    const attCreatePerm = await ensurePerm(
      PermissionKeys.ATTENDANCE_CREATE,
      PermissionModule.ATTENDANCE,
      PermissionAction.CREATE,
    );
    const attViewPerm = await ensurePerm(
      PermissionKeys.ATTENDANCE_VIEW,
      PermissionModule.ATTENDANCE,
      PermissionAction.VIEW,
    );
    const attApprovePerm = await ensurePerm(
      PermissionKeys.ATTENDANCE_APPROVE,
      PermissionModule.ATTENDANCE,
      PermissionAction.APPROVE,
    );

    // 2. Roles: Employee & Manager
    const employeeRole = await roleModel.create({
      name: `${runTag} Employee Role`,
      key: `${runTag.toLowerCase()}_emp`,
      isActive: true,
      permissionIds: [attCreatePerm._id, attViewPerm._id],
    });
    createdRoleIds.push(employeeRole._id);

    const managerRole = await roleModel.create({
      name: `${runTag} Manager Role`,
      key: `${runTag.toLowerCase()}_mgr`,
      isActive: true,
      permissionIds: [attCreatePerm._id, attViewPerm._id, attApprovePerm._id],
    });
    createdRoleIds.push(managerRole._id);

    // 3. Shared Branch & Shift
    defaultBranch = await branchModel.create({
      name: `${runTag} HQ Branch`,
      timezone: 'Asia/Kolkata',
      latitude: 12.9716,
      longitude: 77.5946,
      radiusMeters: 500,
      verificationMode: OfficeVerificationMode.GPS_ONLY,
      enforceIpCheck: false,
      isActive: true,
    });
    createdBranchIds.push(defaultBranch._id);

    defaultShift = await shiftModel.create({
      name: `${runTag} Day Shift`,
      code: `${runTag}_SH1`,
      startTime: '09:00',
      endTime: '18:00',
      isOvernight: false,
      gracePeriodMinutes: 15,
      breakDurationMinutes: 60,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
      isDefault: true,
      isActive: true,
    });
    createdShiftIds.push(defaultShift._id);

    const jwtService = new JwtService({
      secret: moduleRef.get(ConfigService).getOrThrow<string>('jwt.secret'),
      signOptions: { algorithm: 'HS256' },
    });

    // Helper: Seed complete user + session + token + employee
    const createActor = async (
      label: string,
      roleId: Types.ObjectId,
      status: EmploymentStatus,
      reportingManagerId: Types.ObjectId | null = null,
    ): Promise<{ employee: EmployeeDocument; token: string }> => {
      const email = `${runTag.toLowerCase()}_${label.toLowerCase()}@test.corp`;
      const user = await userModel.create({
        email,
        passwordHash: 'integration-test-hash',
        status: UserStatus.ACTIVE,
        roleIds: [roleId],
      });
      createdUserIds.push(user._id);

      const session = await sessionModel.create({
        userId: user._id,
        refreshTokenHash: `hash_${runTag}_${label}`,
        revokedAt: null,
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      createdSessionIds.push(session._id);

      const token = await jwtService.signAsync({
        sub: user._id.toHexString(),
        sid: session._id.toHexString(),
        type: 'access',
      });

      const emp = await employeeModel.create({
        userId: user._id,
        employeeCode: `EMP_${runTag}_${label.toUpperCase()}`,
        firstName: label,
        lastName: 'TestUser',
        workEmail: email,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
        departmentId: new Types.ObjectId(),
        designationId: new Types.ObjectId(),
        branchId: defaultBranch._id,
        shiftId: defaultShift._id,
        reportingManagerId,
        employmentType: EmploymentType.FULL_TIME,
        employmentStatus: status,
        isRemoteAllowed: true,
      });
      createdEmployeeIds.push(emp._id);

      return { employee: emp, token };
    };

    // Actors
    const pEmp = await createActor(
      'PENDING_EMP',
      employeeRole._id,
      EmploymentStatus.PENDING_APPROVAL,
    );
    pendingEmployee = pEmp.employee;
    pendingToken = pEmp.token;

    const prEmp = await createActor(
      'PROB_EMP',
      employeeRole._id,
      EmploymentStatus.PROBATION,
    );
    probationEmployee = prEmp.employee;
    probationToken = prEmp.token;

    const aEmp = await createActor(
      'ACTIVE_EMP',
      employeeRole._id,
      EmploymentStatus.ACTIVE,
    );
    activeEmployee = aEmp.employee;
    activeToken = aEmp.token;

    const pMgr = await createActor(
      'PENDING_MGR',
      managerRole._id,
      EmploymentStatus.PENDING_APPROVAL,
    );
    pendingManagerEmployee = pMgr.employee;
    pendingManagerToken = pMgr.token;

    const prMgr = await createActor(
      'PROB_MGR',
      managerRole._id,
      EmploymentStatus.PROBATION,
    );
    probationManagerEmployee = prMgr.employee;
    probationManagerToken = prMgr.token;

    const aMgr = await createActor(
      'ACTIVE_MGR',
      managerRole._id,
      EmploymentStatus.ACTIVE,
    );
    activeManagerEmployee = aMgr.employee;
    activeManagerToken = aMgr.token;

    const subEmp = await createActor(
      'SUBORDINATE',
      employeeRole._id,
      EmploymentStatus.ACTIVE,
      pendingManagerEmployee._id,
    );
    subordinateEmployee = subEmp.employee;
  });

  afterEach(async () => {
    // Delete test attendance and regularizations generated in each individual test
    if (createdAttendanceIds.length > 0) {
      await attendanceModel.deleteMany({ _id: { $in: createdAttendanceIds } });
      createdAttendanceIds.length = 0;
    }
    if (createdRegularizationIds.length > 0) {
      await regularizationModel.deleteMany({
        _id: { $in: createdRegularizationIds },
      });
      createdRegularizationIds.length = 0;
    }
  });

  afterAll(async () => {
    assertTestDatabaseConnection(connection);

    if (createdEmployeeIds.length > 0) {
      await attendanceModel.deleteMany({
        employeeId: { $in: createdEmployeeIds },
      });
      await regularizationModel.deleteMany({
        employeeId: { $in: createdEmployeeIds },
      });
      await employeeModel.deleteMany({ _id: { $in: createdEmployeeIds } });
    }
    if (createdSessionIds.length > 0) {
      await sessionModel.deleteMany({ _id: { $in: createdSessionIds } });
    }
    if (createdUserIds.length > 0) {
      await userModel.deleteMany({ _id: { $in: createdUserIds } });
    }
    if (createdRoleIds.length > 0) {
      await roleModel.deleteMany({ _id: { $in: createdRoleIds } });
    }
    if (createdShiftIds.length > 0) {
      await shiftModel.deleteMany({ _id: { $in: createdShiftIds } });
    }
    if (createdBranchIds.length > 0) {
      await branchModel.deleteMany({ _id: { $in: createdBranchIds } });
    }

    if (app) {
      await app.close();
    }
  });

  // =========================================================================
  // Section A: Break APIs Integration
  // =========================================================================

  describe('A. Break APIs', () => {
    it('1. PENDING_APPROVAL employee cannot start a break (403 Forbidden)', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/attendance/break/start')
        .set('Cookie', `${ACCESS_TOKEN_COOKIE}=${pendingToken}`)
        .set('Origin', 'http://localhost:3000')
        .send({ type: BreakType.LUNCH, note: 'Trying to start break' });

      expect(res.status).toBe(HttpStatus.FORBIDDEN);
      expect(res.body.success).toBe(false);
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect(res.body.error.message).toMatch(
        /Operational HRMS access is not permitted for employees with employment status 'pending_approval'|Employee is not eligible to record attendance/,
      );

      // Verify no attendance or break records created
      const count = await attendanceModel.countDocuments({
        employeeId: pendingEmployee._id,
      });
      expect(count).toBe(0);
    });

    it('2. PENDING_APPROVAL employee cannot end an existing break (403 Forbidden)', async () => {
      const todayStr = AttendanceCalculationUtil.getAttendanceDateString(
        new Date(),
        'Asia/Kolkata',
      );

      // Injected prior break session in DB
      const seededAtt = await attendanceModel.create({
        employeeId: pendingEmployee._id,
        attendanceDate: todayStr,
        date: new Date(`${todayStr}T00:00:00.000Z`),
        shiftId: defaultShift._id,
        shiftSnapshot: {
          name: defaultShift.name,
          code: defaultShift.code,
          startTime: defaultShift.startTime,
          endTime: defaultShift.endTime,
          isOvernight: false,
          gracePeriodMinutes: defaultShift.gracePeriodMinutes,
          minWorkMinutesForFullDay: defaultShift.minWorkMinutesForFullDay,
          minWorkMinutesForHalfDay: defaultShift.minWorkMinutesForHalfDay,
          overtimeThresholdMinutes: defaultShift.overtimeThresholdMinutes,
        },
        checkInTime: new Date(Date.now() - 3600000),
        checkOutTime: null,
        status: AttendanceStatus.ON_BREAK,
        workMode: WorkMode.OFFICE,
        checkInSource: AttendanceSource.WEB,
        breaks: [
          {
            startTime: new Date(Date.now() - 1800000),
            endTime: null,
            durationMinutes: null,
            type: BreakType.LUNCH,
            note: 'Pre-existing break',
          },
        ],
        totalBreakMinutes: 0,
        totalWorkMinutes: 0,
      });
      createdAttendanceIds.push(seededAtt._id);

      const res = await request(app.getHttpServer())
        .post('/api/v1/attendance/break/end')
        .set('Cookie', `${ACCESS_TOKEN_COOKIE}=${pendingToken}`)
        .set('Origin', 'http://localhost:3000')
        .send({ note: 'Attempting to end break' });

      expect(res.status).toBe(HttpStatus.FORBIDDEN);
      expect(res.body.success).toBe(false);

      // Verify break state was NOT modified
      const reloaded = await attendanceModel.findById(seededAtt._id);
      expect(reloaded).not.toBeNull();
      expect(reloaded!.status).toBe(AttendanceStatus.ON_BREAK);
      expect(reloaded!.breaks[0].endTime).toBeNull();
    });

    it('3. PROBATION and ACTIVE employees retain existing break functionality (201 Created & 200 OK)', async () => {
      const todayStr = AttendanceCalculationUtil.getAttendanceDateString(
        new Date(),
        'Asia/Kolkata',
      );

      // ─── 3a. PROBATION Employee ───
      const probationAtt = await attendanceModel.create({
        employeeId: probationEmployee._id,
        attendanceDate: todayStr,
        date: new Date(`${todayStr}T00:00:00.000Z`),
        shiftId: defaultShift._id,
        shiftSnapshot: {
          name: defaultShift.name,
          code: defaultShift.code,
          startTime: defaultShift.startTime,
          endTime: defaultShift.endTime,
          isOvernight: false,
          gracePeriodMinutes: defaultShift.gracePeriodMinutes,
          minWorkMinutesForFullDay: defaultShift.minWorkMinutesForFullDay,
          minWorkMinutesForHalfDay: defaultShift.minWorkMinutesForHalfDay,
          overtimeThresholdMinutes: defaultShift.overtimeThresholdMinutes,
        },
        checkInTime: new Date(Date.now() - 3600000),
        checkOutTime: null,
        status: AttendanceStatus.CHECKED_IN,
        workMode: WorkMode.OFFICE,
        checkInSource: AttendanceSource.WEB,
        breaks: [],
        totalBreakMinutes: 0,
        totalWorkMinutes: 0,
      });
      createdAttendanceIds.push(probationAtt._id);

      // Start Break
      const probStartRes = await request(app.getHttpServer())
        .post('/api/v1/attendance/break/start')
        .set('Cookie', `${ACCESS_TOKEN_COOKIE}=${probationToken}`)
        .set('Origin', 'http://localhost:3000')
        .send({ type: BreakType.LUNCH, note: 'Probation lunch break' });

      expect(probStartRes.status).toBe(HttpStatus.CREATED);
      expect(probStartRes.body.success).toBe(true);
      expect(probStartRes.body.data.status).toBe(AttendanceStatus.ON_BREAK);
      expect(probStartRes.body.data.breaks).toHaveLength(1);
      expect(probStartRes.body.data.breaks[0].endTime).toBeNull();

      // End Break
      const probEndRes = await request(app.getHttpServer())
        .post('/api/v1/attendance/break/end')
        .set('Cookie', `${ACCESS_TOKEN_COOKIE}=${probationToken}`)
        .set('Origin', 'http://localhost:3000')
        .send({ note: 'Back from lunch' });

      expect(probEndRes.status).toBe(HttpStatus.OK);
      expect(probEndRes.body.success).toBe(true);
      expect(probEndRes.body.data.status).toBe(AttendanceStatus.CHECKED_IN);
      expect(probEndRes.body.data.breaks[0].endTime).not.toBeNull();
      expect(probEndRes.body.data.totalBreakMinutes).toBeGreaterThanOrEqual(0);

      // ─── 3b. ACTIVE Employee ───
      const activeAtt = await attendanceModel.create({
        employeeId: activeEmployee._id,
        attendanceDate: todayStr,
        date: new Date(`${todayStr}T00:00:00.000Z`),
        shiftId: defaultShift._id,
        shiftSnapshot: {
          name: defaultShift.name,
          code: defaultShift.code,
          startTime: defaultShift.startTime,
          endTime: defaultShift.endTime,
          isOvernight: false,
          gracePeriodMinutes: defaultShift.gracePeriodMinutes,
          minWorkMinutesForFullDay: defaultShift.minWorkMinutesForFullDay,
          minWorkMinutesForHalfDay: defaultShift.minWorkMinutesForHalfDay,
          overtimeThresholdMinutes: defaultShift.overtimeThresholdMinutes,
        },
        checkInTime: new Date(Date.now() - 3600000),
        checkOutTime: null,
        status: AttendanceStatus.CHECKED_IN,
        workMode: WorkMode.OFFICE,
        checkInSource: AttendanceSource.WEB,
        breaks: [],
        totalBreakMinutes: 0,
        totalWorkMinutes: 0,
      });
      createdAttendanceIds.push(activeAtt._id);

      // Start Break
      const actStartRes = await request(app.getHttpServer())
        .post('/api/v1/attendance/break/start')
        .set('Cookie', `${ACCESS_TOKEN_COOKIE}=${activeToken}`)
        .set('Origin', 'http://localhost:3000')
        .send({ type: BreakType.TEA, note: 'Active tea break' });

      expect(actStartRes.status).toBe(HttpStatus.CREATED);
      expect(actStartRes.body.success).toBe(true);
      expect(actStartRes.body.data.status).toBe(AttendanceStatus.ON_BREAK);

      // End Break
      const actEndRes = await request(app.getHttpServer())
        .post('/api/v1/attendance/break/end')
        .set('Cookie', `${ACCESS_TOKEN_COOKIE}=${activeToken}`)
        .set('Origin', 'http://localhost:3000')
        .send({ note: 'Tea break complete' });

      expect(actEndRes.status).toBe(HttpStatus.OK);
      expect(actEndRes.body.success).toBe(true);
      expect(actEndRes.body.data.status).toBe(AttendanceStatus.CHECKED_IN);
    });
  });

  // =========================================================================
  // Section B: Regularization APIs Integration
  // =========================================================================

  describe('B. Regularization APIs', () => {
    it('4. PENDING_APPROVAL employee cannot create attendance regularization (403 Forbidden)', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/attendance/regularizations')
        .set('Cookie', `${ACCESS_TOKEN_COOKIE}=${pendingToken}`)
        .set('Origin', 'http://localhost:3000')
        .send({
          attendanceDate: '2026-11-20',
          type: RegularizationType.FORGOT_PUNCH,
          requestedCheckInTime: '09:00',
          reason: 'Biometric fingerprint reader was offline',
        });

      expect(res.status).toBe(HttpStatus.FORBIDDEN);
      expect(res.body.success).toBe(false);

      // Verify no regularization was created in DB
      const regCount = await regularizationModel.countDocuments({
        employeeId: pendingEmployee._id,
      });
      expect(regCount).toBe(0);
    });

    it('5. PENDING_APPROVAL manager cannot approve regularization (403 Forbidden)', async () => {
      // Setup subordinate with pending manager
      await employeeModel.updateOne(
        { _id: subordinateEmployee._id },
        { reportingManagerId: pendingManagerEmployee._id },
      );

      const pendingReg = await regularizationModel.create({
        employeeId: subordinateEmployee._id,
        attendanceDate: '2026-11-20',
        type: RegularizationType.FORGOT_PUNCH,
        requestedCheckInTime: new Date('2026-11-20T03:30:00.000Z'),
        reason: 'Scanner malfunction',
        status: RegularizationStatus.PENDING,
        appliedAt: new Date(),
      });
      createdRegularizationIds.push(pendingReg._id);

      const res = await request(app.getHttpServer())
        .patch(
          `/api/v1/attendance/regularizations/${pendingReg._id.toString()}/approve`,
        )
        .set('Cookie', `${ACCESS_TOKEN_COOKIE}=${pendingManagerToken}`)
        .set('Origin', 'http://localhost:3000')
        .send({ reviewRemarks: 'Attempted approval by unapproved manager' });

      expect(res.status).toBe(HttpStatus.FORBIDDEN);
      expect(res.body.success).toBe(false);

      // Verify regularization record remains strictly PENDING and unreviewed
      const reloadedReg = await regularizationModel.findById(pendingReg._id);
      expect(reloadedReg).not.toBeNull();
      expect(reloadedReg!.status).toBe(RegularizationStatus.PENDING);
      expect(reloadedReg!.reviewedBy).toBeNull();
    });

    it('6. PENDING_APPROVAL manager cannot reject regularization (403 Forbidden)', async () => {
      await employeeModel.updateOne(
        { _id: subordinateEmployee._id },
        { reportingManagerId: pendingManagerEmployee._id },
      );

      const pendingReg = await regularizationModel.create({
        employeeId: subordinateEmployee._id,
        attendanceDate: '2026-11-20',
        type: RegularizationType.FORGOT_PUNCH,
        requestedCheckInTime: new Date('2026-11-20T03:30:00.000Z'),
        reason: 'Forgot badge',
        status: RegularizationStatus.PENDING,
        appliedAt: new Date(),
      });
      createdRegularizationIds.push(pendingReg._id);

      const res = await request(app.getHttpServer())
        .patch(
          `/api/v1/attendance/regularizations/${pendingReg._id.toString()}/reject`,
        )
        .set('Cookie', `${ACCESS_TOKEN_COOKIE}=${pendingManagerToken}`)
        .set('Origin', 'http://localhost:3000')
        .send({ reason: 'Attempted rejection by unapproved manager' });

      expect(res.status).toBe(HttpStatus.FORBIDDEN);
      expect(res.body.success).toBe(false);

      // Verify regularization record remains strictly PENDING and unreviewed
      const reloadedReg = await regularizationModel.findById(pendingReg._id);
      expect(reloadedReg).not.toBeNull();
      expect(reloadedReg!.status).toBe(RegularizationStatus.PENDING);
    });

    it('7. ACTIVE/PROBATION authorized managers retain existing regularization functionality (200 OK)', async () => {
      // ─── 7a. PROBATION Manager Rejection ───
      await employeeModel.updateOne(
        { _id: subordinateEmployee._id },
        { reportingManagerId: probationManagerEmployee._id },
      );

      const regToReject = await regularizationModel.create({
        employeeId: subordinateEmployee._id,
        attendanceDate: '2026-11-20',
        type: RegularizationType.FORGOT_PUNCH,
        requestedCheckInTime: new Date('2026-11-20T03:30:00.000Z'),
        reason: 'No swipe record found',
        status: RegularizationStatus.PENDING,
        appliedAt: new Date(),
      });
      createdRegularizationIds.push(regToReject._id);

      const rejectRes = await request(app.getHttpServer())
        .patch(
          `/api/v1/attendance/regularizations/${regToReject._id.toString()}/reject`,
        )
        .set('Cookie', `${ACCESS_TOKEN_COOKIE}=${probationManagerToken}`)
        .set('Origin', 'http://localhost:3000')
        .send({
          reason: 'Insufficient justification provided for missed punch',
        });

      expect(rejectRes.status).toBe(HttpStatus.OK);
      expect(rejectRes.body.success).toBe(true);
      expect(rejectRes.body.data.status).toBe(RegularizationStatus.REJECTED);

      const rejectedDoc = await regularizationModel.findById(regToReject._id);
      expect(rejectedDoc!.status).toBe(RegularizationStatus.REJECTED);
      expect(rejectedDoc!.reviewRemarks).toBe(
        'Insufficient justification provided for missed punch',
      );

      // ─── 7b. ACTIVE Manager Approval ───
      await employeeModel.updateOne(
        { _id: subordinateEmployee._id },
        { reportingManagerId: activeManagerEmployee._id },
      );

      // Seed an incomplete attendance record for the subordinate on 2026-11-20
      const subAtt = await attendanceModel.create({
        employeeId: subordinateEmployee._id,
        attendanceDate: '2026-11-20',
        date: new Date('2026-11-20T00:00:00.000Z'),
        shiftId: defaultShift._id,
        shiftSnapshot: {
          name: defaultShift.name,
          code: defaultShift.code,
          startTime: defaultShift.startTime,
          endTime: defaultShift.endTime,
          isOvernight: false,
          gracePeriodMinutes: defaultShift.gracePeriodMinutes,
          minWorkMinutesForFullDay: defaultShift.minWorkMinutesForFullDay,
          minWorkMinutesForHalfDay: defaultShift.minWorkMinutesForHalfDay,
          overtimeThresholdMinutes: defaultShift.overtimeThresholdMinutes,
        },
        checkInTime: new Date('2026-11-20T03:30:00.000Z'), // 09:00 IST
        checkOutTime: null,
        status: AttendanceStatus.INCOMPLETE,
        workMode: WorkMode.OFFICE,
        checkInSource: AttendanceSource.WEB,
        breaks: [],
        totalBreakMinutes: 0,
        totalWorkMinutes: 0,
      });
      createdAttendanceIds.push(subAtt._id);

      const regToApprove = await regularizationModel.create({
        employeeId: subordinateEmployee._id,
        attendanceId: subAtt._id,
        attendanceDate: '2026-11-20',
        type: RegularizationType.TIME_CORRECTION,
        requestedCheckInTime: new Date('2026-11-20T03:30:00.000Z'), // 09:00 IST
        requestedCheckOutTime: new Date('2026-11-20T12:30:00.000Z'), // 18:00 IST
        reason: 'Forgot to swipe out when leaving office',
        status: RegularizationStatus.PENDING,
        appliedAt: new Date(),
      });
      createdRegularizationIds.push(regToApprove._id);

      const approveRes = await request(app.getHttpServer())
        .patch(
          `/api/v1/attendance/regularizations/${regToApprove._id.toString()}/approve`,
        )
        .set('Cookie', `${ACCESS_TOKEN_COOKIE}=${activeManagerToken}`)
        .set('Origin', 'http://localhost:3000')
        .send({ reviewRemarks: 'Verified against building exit log book' });

      expect(approveRes.status).toBe(HttpStatus.OK);
      expect(approveRes.body.success).toBe(true);
      expect(approveRes.body.data.status).toBe(RegularizationStatus.APPROVED);

      // Verify in DB that regularization was marked APPROVED and attendance was regularized to PRESENT
      const approvedDoc = await regularizationModel.findById(regToApprove._id);
      expect(approvedDoc!.status).toBe(RegularizationStatus.APPROVED);
      expect(approvedDoc!.reviewRemarks).toBe(
        'Verified against building exit log book',
      );

      const updatedSubAtt = await attendanceModel.findById(subAtt._id);
      expect(updatedSubAtt!.status).toBe(AttendanceStatus.PRESENT);
      expect(updatedSubAtt!.regularizationId?.toString()).toBe(
        regToApprove._id.toString(),
      );
      expect(updatedSubAtt!.totalWorkMinutes).toBe(480); // 540 gross minutes - 60 min shift break deduction
    });
  });
});
