import { HttpStatus } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Connection, Model, Types } from 'mongoose';
import configuration from '../../config/configuration';
import { RedisModule } from '../../common/redis/redis.module';
import { RedisService } from '../../common/redis/redis.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { PermissionAction } from '../permissions/constants/permission.constant';
import {
  Permission,
  PermissionDocument,
} from '../permissions/schemas/permission.schema';
import { Role, RoleDocument } from '../roles/schemas/role.schema';
import { UserStatus } from '../users/constants/user-status.constant';
import { User, UserDocument } from '../users/schemas/user.schema';
import { Branch, BranchDocument } from '../branches/schemas/branch.schema';
import {
  Employee,
  EmployeeDocument,
} from '../employees/schemas/employee.schema';
import { HolidayType } from '../leaves/constants/leaves.constant';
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
import { CompOffService } from '../leaves/services/comp-off.service';
import { PayrollFrequency } from '../payroll-configuration/constants/payroll-configuration.constant';
import { PayrollPeriodStatus } from '../payroll-periods/constants/payroll-period.constant';
import { PayrollPeriodsModule } from '../payroll-periods/payroll-periods.module';
import {
  PayrollPeriod,
  PayrollPeriodDocument,
  PayrollPeriodSchema,
} from '../payroll-periods/schemas/payroll-period.schema';
import { PayrollLeaveAttendanceResolverService } from '../payroll-periods/services/payroll-leave-attendance-resolver.service';
import { PayrollPeriodsService } from '../payroll-periods/services/payroll-periods.service';
import {
  assertMongoSrvReachable,
  assertTestDatabaseConnection,
  PayrollAttendanceRealDbFactory,
  RealDbModels,
  resolveTestMongoUri,
  TestCleanupTracker,
} from '../payroll-periods/testing/payroll-attendance-real-db.factory';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  WeeklyOffConfig,
  WeeklyOffConfigDocument,
} from '../work-schedules/schemas/weekly-off-config.schema';
import { AttendanceModule } from './attendance.module';
import {
  AttendanceSource,
  AttendanceStatus,
  RegularizationType,
  WorkMode,
  WorkModeRequestStatus,
  WorkModeRequestType,
} from './constants/attendance.constant';
import { Attendance, AttendanceDocument } from './schemas/attendance.schema';
import {
  AttendanceRegularization,
  AttendanceRegularizationDocument,
} from './schemas/attendance-regularization.schema';
import { Shift, ShiftDocument } from './schemas/shift.schema';
import {
  WorkModeRequest,
  WorkModeRequestDocument,
} from './schemas/work-mode-request.schema';
import { AttendanceFinalizationService } from './services/attendance-finalization.service';
import { AttendanceService } from './services/attendance.service';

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

function resolveIsolatedRealDbUri(): string | null {
  const override = process.env.ATTENDANCE_OFFDAY_REAL_DB_URI?.trim();
  if (override) {
    const parsed = new URL(override);
    const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
    const isLocalHost =
      parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
    const isSafeDb =
      dbName === 'crm_hrms_test' ||
      dbName.endsWith('_qa') ||
      dbName.endsWith('_test');
    if (!isLocalHost || !isSafeDb) {
      throw new Error(
        `Refusing unsafe real-DB test URI host="${parsed.hostname}" db="${dbName}"`,
      );
    }
    return override;
  }
  return resolveTestMongoUri();
}

describe('Attendance Off-Day, Overnight Anchor, HR Resolution & Payroll Blocker (Real MongoDB)', () => {
  jest.setTimeout(90000);

  let moduleRef: TestingModule | null = null;
  let connection: Connection | null = null;
  let attendanceService: AttendanceService;
  let finalizationService: AttendanceFinalizationService;
  let compOffService: CompOffService;
  let payrollPeriodsService: PayrollPeriodsService;
  let payrollResolver: PayrollLeaveAttendanceResolverService;
  let models: RealDbModels;
  let userModel: Model<UserDocument>;
  let roleModel: Model<RoleDocument>;
  let permissionModel: Model<PermissionDocument>;
  let workModeRequestModel: Model<WorkModeRequestDocument>;
  const createdUserIds: Types.ObjectId[] = [];
  const createdRoleIds: Types.ObjectId[] = [];
  const createdPermissionIds: Types.ObjectId[] = [];
  let tracker: TestCleanupTracker;
  let factory: PayrollAttendanceRealDbFactory;
  let isConnected = false;

  const runTag = `ODR${Date.now().toString(36).toUpperCase()}`;

  beforeAll(async () => {
    const uri = resolveIsolatedRealDbUri();
    if (!uri) {
      throw new Error('No isolated test MongoDB URI configured.');
    }
    await assertMongoSrvReachable(uri);

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          envFilePath: '.env.test',
          load: [configuration],
        }),
        MongooseModule.forRoot(uri, {
          serverSelectionTimeoutMS: 5000,
          connectTimeoutMS: 5000,
        }),
        MongooseModule.forFeature([
          { name: PayrollPeriod.name, schema: PayrollPeriodSchema },
        ]),
        RedisModule,
        StorageModule,
        AttendanceModule,
        LeavesModule,
        PayrollPeriodsModule,
      ],
    })
      .overrideProvider(RedisService)
      .useValue({
        getClient: () => null,
        isReady: () => false,
        exists: jest.fn().mockResolvedValue(false),
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn().mockResolvedValue('OK'),
        del: jest.fn().mockResolvedValue(0),
      })
      .overrideProvider(StorageService)
      .useValue({
        uploadFile: jest.fn(),
        deleteFile: jest.fn(),
        getSignedUrl: jest.fn(),
      })
      .compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    assertTestDatabaseConnection(connection);

    attendanceService = moduleRef.get(AttendanceService);
    finalizationService = moduleRef.get(AttendanceFinalizationService);
    compOffService = moduleRef.get(CompOffService);
    payrollPeriodsService = moduleRef.get(PayrollPeriodsService);
    payrollResolver = moduleRef.get(PayrollLeaveAttendanceResolverService);

    workModeRequestModel = moduleRef.get<Model<WorkModeRequestDocument>>(
      getModelToken(WorkModeRequest.name),
    );
    userModel = moduleRef.get<Model<UserDocument>>(getModelToken(User.name));
    roleModel = moduleRef.get<Model<RoleDocument>>(getModelToken(Role.name));
    permissionModel = moduleRef.get<Model<PermissionDocument>>(
      getModelToken(Permission.name),
    );

    models = {
      attendanceModel: moduleRef.get<Model<AttendanceDocument>>(
        getModelToken(Attendance.name),
      ),
      regularizationModel: moduleRef.get<
        Model<AttendanceRegularizationDocument>
      >(getModelToken(AttendanceRegularization.name)),
      branchModel: moduleRef.get<Model<BranchDocument>>(
        getModelToken(Branch.name),
      ),
      employeeModel: moduleRef.get<Model<EmployeeDocument>>(
        getModelToken(Employee.name),
      ),
      shiftModel: moduleRef.get<Model<ShiftDocument>>(
        getModelToken(Shift.name),
      ),
      holidayModel: moduleRef.get<Model<HolidayDocument>>(
        getModelToken(Holiday.name),
      ),
      leaveRequestModel: moduleRef.get<Model<LeaveRequestDocument>>(
        getModelToken(LeaveRequest.name),
      ),
      leaveTypeModel: moduleRef.get<Model<LeaveTypeDocument>>(
        getModelToken(LeaveType.name),
      ),
      payrollPeriodModel: moduleRef.get<Model<PayrollPeriodDocument>>(
        getModelToken(PayrollPeriod.name),
      ),
      weeklyOffModel: moduleRef.get<Model<WeeklyOffConfigDocument>>(
        getModelToken(WeeklyOffConfig.name),
      ),
    };

    await models.attendanceModel.syncIndexes();
    tracker = new TestCleanupTracker();
    factory = new PayrollAttendanceRealDbFactory(runTag, models, tracker);
    isConnected = true;
  });

  afterAll(async () => {
    jest.useRealTimers();
    if (isConnected && connection && tracker) {
      await workModeRequestModel.deleteMany({ reason: new RegExp(runTag) });
      await connection
        ?.collection('comp_off_records')
        .deleteMany({ reason: new RegExp(runTag) });
      await connection
        ?.collection('audit_logs')
        .deleteMany({ 'details.reason': new RegExp(runTag) });
      if (createdUserIds.length > 0) {
        await userModel.deleteMany({ _id: { $in: createdUserIds } });
      }
      if (createdRoleIds.length > 0) {
        await roleModel.deleteMany({ _id: { $in: createdRoleIds } });
      }
      if (createdPermissionIds.length > 0) {
        await permissionModel.deleteMany({
          _id: { $in: createdPermissionIds },
        });
      }
      await tracker.cleanupAll(connection, models);
    }
    if (moduleRef) {
      await moduleRef.close();
    }
  });

  it('1, 9, 10, 11: Sunday work avoids late penalties, preserves overtime & Comp-Off, while weekday + OPTIONAL holiday keep standard grace', async () => {
    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    try {
      const branch = await factory.createBranch({
        timezone: 'Asia/Kolkata',
        allowedIps: ['192.168.50.10'],
      });
      const shift = await factory.createShift({
        startTime: '09:30',
        endTime: '18:30',
        gracePeriodMinutes: 30,
        breakDurationMinutes: 60,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 480,
      });

      const empUserId = new Types.ObjectId();
      await factory.createEmployee({
        branchId: branch._id,
        shiftId: shift._id,
        userId: empUserId,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      });

      // Mandatory holiday 2026-12-25 + OPTIONAL holiday 2026-12-22
      await factory.createHoliday({
        name: `${runTag} Christmas`,
        date: '2026-12-25',
        year: 2026,
        type: HolidayType.PUBLIC,
      });
      await factory.createHoliday({
        name: `${runTag} Optional`,
        date: '2026-12-22',
        year: 2026,
        type: HolidayType.OPTIONAL,
      });

      // Sunday 2026-12-20 check-in 11:00 IST, checkout 20:30 IST (9h30m gross - 60m policy break = 510m -> 30m OT)
      jest.setSystemTime(new Date('2026-12-20T05:30:00.000Z'));
      const sunIn = await attendanceService.checkIn(
        empUserId,
        { workMode: WorkMode.OFFICE, source: AttendanceSource.WEB },
        { ipAddress: '192.168.50.10', userAgent: 'JestRealDb/1.0' },
      );
      expect(sunIn.isLate).toBe(false);
      expect(sunIn.lateMinutes).toBe(0);

      jest.setSystemTime(new Date('2026-12-20T15:00:00.000Z'));
      const sunOut = await attendanceService.checkOut(
        empUserId,
        { source: AttendanceSource.WEB },
        { ipAddress: '192.168.50.10', userAgent: 'JestRealDb/1.0' },
      );
      expect(sunOut.status).toBe(AttendanceStatus.PRESENT);
      expect(sunOut.isLate).toBe(false);
      expect(sunOut.lateMinutes).toBe(0);
      expect(sunOut.totalWorkMinutes).toBe(510);
      expect(sunOut.overtimeMinutes).toBe(30);

      // Comp-Off claim on Sunday succeeds
      const compOff = await compOffService.claimCompOff(
        empUserId,
        {
          attendanceDate: '2026-12-20',
          reason: `${runTag} Sunday support Comp-Off`,
        },
        { ipAddress: '192.168.50.10', userAgent: 'JestRealDb/1.0' },
      );
      expect(compOff.attendanceDate).toBe('2026-12-20');
      expect(compOff.earnedDays).toBe(1);

      // Normal weekday 2026-12-21 10:14 IST -> lateMinutes = 14
      jest.setSystemTime(new Date('2026-12-21T04:44:00.000Z'));
      const monIn = await attendanceService.checkIn(
        empUserId,
        { workMode: WorkMode.OFFICE },
        { ipAddress: '192.168.50.10', userAgent: 'JestRealDb/1.0' },
      );
      expect(monIn.isLate).toBe(true);
      expect(monIn.lateMinutes).toBe(14);
      jest.setSystemTime(new Date('2026-12-21T13:14:00.000Z'));
      await attendanceService.checkOut(
        empUserId,
        {},
        { ipAddress: '192.168.50.10', userAgent: 'JestRealDb/1.0' },
      );

      // OPTIONAL holiday 2026-12-22 10:05 IST -> lateMinutes = 5
      jest.setSystemTime(new Date('2026-12-22T04:35:00.000Z'));
      const optIn = await attendanceService.checkIn(
        empUserId,
        { workMode: WorkMode.OFFICE },
        { ipAddress: '192.168.50.10', userAgent: 'JestRealDb/1.0' },
      );
      expect(optIn.isLate).toBe(true);
      expect(optIn.lateMinutes).toBe(5);
      jest.setSystemTime(new Date('2026-12-22T13:35:00.000Z'));
      await attendanceService.checkOut(
        empUserId,
        {},
        { ipAddress: '192.168.50.10', userAgent: 'JestRealDb/1.0' },
      );

      // Finalization on Sunday 2026-12-20 & Holiday 2026-12-25 does not mark unpunched employees ABSENT
      const otherEmp = await factory.createEmployee({
        branchId: branch._id,
        shiftId: shift._id,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      });
      jest.setSystemTime(new Date('2026-12-26T04:00:00.000Z'));
      await finalizationService.finalizeAbsences({
        targetDate: '2026-12-25',
        branchId: branch._id,
        employeeId: otherEmp._id,
      });
      const holidayAbsent = await models.attendanceModel
        .findOne({ employeeId: otherEmp._id, attendanceDate: '2026-12-25' })
        .lean()
        .exec();
      expect(holidayAbsent).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('2, 3, 4, 5, 6, 12, 13: Sunday & Mandatory Holiday INCOMPLETE block payroll unbypassably until HR resolution; concurrent & payroll-locked resolutions fail 409', async () => {
    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    const authService = moduleRef!.get(AuthorizationService);
    const permSpy = jest
      .spyOn(authService, 'hasPermission')
      .mockResolvedValue(true);
    const authCtxSpy = jest
      .spyOn(authService, 'resolveUserAuthContextByUserId')
      .mockResolvedValue({
        roles: [
          {
            id: new Types.ObjectId().toString(),
            key: 'hr-manager',
            name: 'HR Manager',
          },
        ],
        permissions: ['attendance.edit'],
        access: {
          hasCrmAccess: false,
          hasHrmsAccess: true,
          defaultRoute: '/hrms',
        },
      });

    try {
      const hrUserId = new Types.ObjectId();
      const branch = await factory.createBranch({
        timezone: 'Asia/Kolkata',
        allowedIps: ['192.168.60.10'],
      });
      const shift = await factory.createShift({
        startTime: '09:30',
        endTime: '18:30',
        gracePeriodMinutes: 30,
        breakDurationMinutes: 60,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 480,
      });

      const empAUserId = new Types.ObjectId();
      const empA = await factory.createEmployee({
        branchId: branch._id,
        shiftId: shift._id,
        userId: empAUserId,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      });
      const empBUserId = new Types.ObjectId();
      const empB = await factory.createEmployee({
        branchId: branch._id,
        shiftId: shift._id,
        userId: empBUserId,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      });

      await factory.createHoliday({
        name: `${runTag} Dec 25 Holiday`,
        date: '2026-12-25',
        year: 2026,
        type: HolidayType.PUBLIC,
        branchId: branch._id,
      });

      // Emp A forgets checkout on Sunday 2026-12-27; Emp B forgets checkout on Holiday 2026-12-25
      jest.setSystemTime(new Date('2026-12-27T05:30:00.000Z')); // 11:00 IST Sun
      await attendanceService.checkIn(
        empAUserId,
        { workMode: WorkMode.OFFICE },
        { ipAddress: '192.168.60.10', userAgent: 'JestRealDb/1.0' },
      );

      jest.setSystemTime(new Date('2026-12-25T05:30:00.000Z')); // 11:00 IST Fri holiday
      await attendanceService.checkIn(
        empBUserId,
        { workMode: WorkMode.OFFICE },
        { ipAddress: '192.168.60.10', userAgent: 'JestRealDb/1.0' },
      );

      // Finalize/expire open sessions after checkout windows expire -> both become INCOMPLETE
      jest.setSystemTime(new Date('2026-12-28T03:00:00.000Z')); // Mon 08:30 IST
      await finalizationService.finalizeAbsences({
        startDate: '2026-12-25',
        endDate: '2026-12-27',
        employeeIds: [empA._id, empB._id],
      });

      const sunIncomplete = await models.attendanceModel
        .findOne({ employeeId: empA._id, attendanceDate: '2026-12-27' })
        .lean()
        .exec();
      const holIncomplete = await models.attendanceModel
        .findOne({ employeeId: empB._id, attendanceDate: '2026-12-25' })
        .lean()
        .exec();
      expect(sunIncomplete?.status).toBe(AttendanceStatus.INCOMPLETE);
      expect(sunIncomplete?.checkOutTime).toBeNull();
      expect(holIncomplete?.status).toBe(AttendanceStatus.INCOMPLETE);
      expect(holIncomplete?.checkOutTime).toBeNull();

      // Employee self-regularization on Sunday / Holiday remains blocked
      await expect(
        attendanceService.createRegularization(
          empAUserId,
          {
            attendanceDate: '2026-12-27',
            type: RegularizationType.FORGOT_PUNCH,
            requestedCheckInTime: '11:00',
            requestedCheckOutTime: '20:00',
            reason: `${runTag} try self-reg on Sunday`,
          },
          { ipAddress: '192.168.60.10', userAgent: 'JestRealDb/1.0' },
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

      // Ensure Saturday 2026-12-26 is PRESENT for empA & empB so only Sunday/Holiday INCOMPLETE are under test,
      // and scope evaluatePeriodAnomalies candidate lookup strictly to [empA, empB] so pre-existing test DB fixtures don't interfere.
      await models.attendanceModel.updateMany(
        {
          employeeId: { $in: [empA._id, empB._id] },
          attendanceDate: '2026-12-26',
        },
        {
          $set: {
            status: AttendanceStatus.PRESENT,
            checkInTime: new Date('2026-12-26T04:00:00.000Z'),
            checkOutTime: new Date('2026-12-26T13:00:00.000Z'),
            totalWorkMinutes: 480,
          },
        },
      );

      const empFinder = (
        payrollPeriodsService as unknown as {
          employeeRepository: {
            findForPayrollAttendanceSummary: (
              ...args: unknown[]
            ) => Promise<unknown[]>;
          };
        }
      ).employeeRepository;
      const origFindPayrollEmps =
        empFinder.findForPayrollAttendanceSummary.bind(empFinder);
      const findEmpSpy = jest
        .spyOn(empFinder, 'findForPayrollAttendanceSummary')
        .mockImplementation(async (opts: unknown) => {
          const all = (await origFindPayrollEmps(opts)) as Array<{
            _id: Types.ObjectId;
          }>;
          const allowed = new Set([empA._id.toString(), empB._id.toString()]);
          return all.filter((e) => allowed.has(e._id.toString()));
        });

      const period = await factory.createPayrollPeriod({
        startDate: new Date('2026-12-25T00:00:00.000Z'),
        endDate: new Date('2026-12-27T00:00:00.000Z'),
        paymentDate: new Date('2026-12-31T00:00:00.000Z'),
        month: 12,
        year: 2026,
        status: PayrollPeriodStatus.COMPLETED,
        payrollFrequency: PayrollFrequency.MONTHLY,
      });

      try {
        // Payroll gate blocks even with acknowledgeAnomalies: true
        await expect(
          payrollPeriodsService.evaluatePeriodAnomalies(period as never, {
            enforceGate: true,
            acknowledgeAnomalies: true,
            reason: `${runTag} attempt acknowledge bypass`,
            gateLabel: 'approve',
          }),
        ).rejects.toMatchObject({
          statusCode: HttpStatus.CONFLICT,
        });

        // Concurrent HR resolution on Sunday record: one succeeds, one throws 409 CONFLICT
        const [firstAttempt, secondAttempt] = await Promise.allSettled([
          attendanceService.resolveAttendanceRecord(
            sunIncomplete!._id,
            hrUserId,
            {
              checkInTime: '2026-12-27T11:00:00+05:30',
              checkOutTime: '2026-12-27T20:00:00+05:30',
              branchId: branch._id.toString(),
              reason: `${runTag} Verified Sunday actual checkout`,
            },
            { ipAddress: '10.0.0.5', userAgent: 'JestRealDb/1.0' },
          ),
          attendanceService.resolveAttendanceRecord(
            sunIncomplete!._id,
            hrUserId,
            {
              checkInTime: '2026-12-27T11:00:00+05:30',
              checkOutTime: '2026-12-27T19:30:00+05:30',
              branchId: branch._id.toString(),
              reason: `${runTag} Concurrent duplicate HR resolve`,
            },
            { ipAddress: '10.0.0.5', userAgent: 'JestRealDb/1.0' },
          ),
        ]);
        const fulfilled = [firstAttempt, secondAttempt].filter(
          (r) => r.status === 'fulfilled',
        );
        const rejected = [firstAttempt, secondAttempt].filter(
          (r) => r.status === 'rejected',
        );
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0].reason).toMatchObject({
          statusCode: HttpStatus.CONFLICT,
        });

        // Emp A's blocker is gone, but Emp B's holiday INCOMPLETE still blocks payroll!
        const partialEval = await payrollPeriodsService.evaluatePeriodAnomalies(
          period,
          { enforceGate: false },
        );
        expect(
          partialEval.blockingFindings.some(
            (f) => f.employeeId === empA._id.toString(),
          ),
        ).toBe(false);
        expect(
          partialEval.blockingFindings.some(
            (f) => f.employeeId === empB._id.toString(),
          ),
        ).toBe(true);

        // Resolve Emp B's Mandatory Holiday INCOMPLETE -> PRESENT, 0 late, no payroll blocker
        const resolvedHol = await attendanceService.resolveAttendanceRecord(
          holIncomplete!._id,
          hrUserId,
          {
            checkInTime: '2026-12-25T11:00:00+05:30',
            checkOutTime: '2026-12-25T20:00:00+05:30',
            branchId: branch._id.toString(),
            reason: `${runTag} Verified Christmas release hours`,
          },
          { ipAddress: '10.0.0.5', userAgent: 'JestRealDb/1.0' },
        );
        expect(resolvedHol.status).toBe(AttendanceStatus.PRESENT);
        expect(resolvedHol.isLate).toBe(false);
        expect(resolvedHol.lateMinutes).toBe(0);
        expect(resolvedHol.offDayContext?.offDayType).toBe('HOLIDAY');

        const cleanEval = await payrollPeriodsService.evaluatePeriodAnomalies(
          period,
          { enforceGate: true, gateLabel: 'approve' },
        );
        expect(cleanEval.blockingFindings).toHaveLength(0);

        // Verify payroll reconciliation has 0 LOP & 0 lateInstanceCount
        const payrollBatch = await payrollResolver.resolveBatch({
          periodStartStr: '2026-12-25',
          periodEndStr: '2026-12-27',
          targets: [
            {
              employee: empA,
              tenure: {
                eligible: true,
                dateOfJoiningStr: '2026-01-01',
                effectiveExitDateStr: null,
                effectiveTenureStart: new Date('2026-12-25T00:00:00.000Z'),
                effectiveTenureEnd: new Date('2026-12-27T00:00:00.000Z'),
                effectiveStartStr: '2026-12-25',
                effectiveEndStr: '2026-12-27',
                eligibleDays: 3,
              },
            },
            {
              employee: empB,
              tenure: {
                eligible: true,
                dateOfJoiningStr: '2026-01-01',
                effectiveExitDateStr: null,
                effectiveTenureStart: new Date('2026-12-25T00:00:00.000Z'),
                effectiveTenureEnd: new Date('2026-12-27T00:00:00.000Z'),
                effectiveStartStr: '2026-12-25',
                effectiveEndStr: '2026-12-27',
                eligibleDays: 3,
              },
            },
          ],
          now: new Date('2026-12-28T03:00:00.000Z'),
        });
        expect(payrollBatch.get(empA._id.toString())?.totalLopDays).toBe(0);
        expect(payrollBatch.get(empA._id.toString())?.lateInstanceCount).toBe(
          0,
        );
        expect(payrollBatch.get(empB._id.toString())?.totalLopDays).toBe(0);
        expect(payrollBatch.get(empB._id.toString())?.lateInstanceCount).toBe(
          0,
        );
      } finally {
        findEmpSpy.mockRestore();
      }

      // Payroll-locked (FINALIZED) period rejects subsequent HR resolution on Dec 24 ABSENT
      const absentEmpC = await factory.createAttendance({
        employeeId: empA._id,
        attendanceDate: '2026-12-24',
        shift,
        status: AttendanceStatus.ABSENT,
      });
      await models.payrollPeriodModel.updateOne(
        { _id: period._id },
        {
          $set: {
            startDate: new Date('2026-12-24T00:00:00.000Z'),
            status: PayrollPeriodStatus.FINALIZED,
          },
        },
      );
      await expect(
        attendanceService.resolveAttendanceRecord(
          absentEmpC._id,
          hrUserId,
          {
            checkInTime: '2026-12-24T09:30:00+05:30',
            checkOutTime: '2026-12-24T18:30:00+05:30',
            reason: `${runTag} Should fail due to FINALIZED payroll`,
          },
          { ipAddress: '10.0.0.5', userAgent: 'JestRealDb/1.0' },
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.CONFLICT });

      // Remove Test 2's temporary finalized payroll period so Test 3 can run on 2026-12-27
      await models.payrollPeriodModel.deleteOne({ _id: period._id });
    } finally {
      permSpy.mockRestore();
      authCtxSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('7, 8, 14: Monday early overnight punch does NOT anchor onto Sunday off-day; authorized Sunday overnight & branch timezones (IST vs NY) resolve accurately', async () => {
    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    try {
      const branchIst = await factory.createBranch({
        timezone: 'Asia/Kolkata',
        allowedIps: ['192.168.70.10'],
      });
      const branchNy = await factory.createBranch({
        timezone: 'America/New_York',
        allowedIps: ['192.168.70.20'],
      });
      const nightShift = await factory.createShift({
        startTime: '22:00',
        endTime: '07:00',
        isOvernight: true,
        gracePeriodMinutes: 30,
        breakDurationMinutes: 60,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 480,
      });

      const empIstUserId = new Types.ObjectId();
      const empIst = await factory.createEmployee({
        branchId: branchIst._id,
        shiftId: nightShift._id,
        userId: empIstUserId,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      });

      const empAuthUserId = new Types.ObjectId();
      const empAuth = await factory.createEmployee({
        branchId: branchIst._id,
        shiftId: nightShift._id,
        userId: empAuthUserId,
        isRemoteAllowed: true,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      });

      const empNyUserId = new Types.ObjectId();
      await factory.createEmployee({
        branchId: branchNy._id,
        shiftId: nightShift._id,
        userId: empNyUserId,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      });

      // (7) Monday 2026-12-28 00:30 IST (= 2026-12-27T19:00:00.000Z):
      // IST employee is on Monday -> must NOT anchor to Sunday 2026-12-27 off-day!
      jest.setSystemTime(new Date('2026-12-27T19:00:00.000Z'));
      const monEarlyIst = await attendanceService.checkIn(
        empIstUserId,
        { workMode: WorkMode.OFFICE },
        { ipAddress: '192.168.70.10', userAgent: 'JestRealDb/1.0' },
      );
      expect(monEarlyIst.attendanceDate).toBe('2026-12-28');

      // (14) Same instant 2026-12-27T19:00:00.000Z for America/New_York is Sun 2026-12-27 14:00 EST -> stays Sunday 2026-12-27
      const nySundayPunch = await attendanceService.checkIn(
        empNyUserId,
        { workMode: WorkMode.OFFICE },
        { ipAddress: '192.168.70.20', userAgent: 'JestRealDb/1.0' },
      );
      expect(nySundayPunch.attendanceDate).toBe('2026-12-27');
      expect(nySundayPunch.isLate).toBe(false);
      expect(nySundayPunch.lateMinutes).toBe(0);

      // (8) Authorized Sunday overnight WFH for empAuth -> starts Sun 2026-12-27 22:15 IST and checks out Mon 07:15 IST
      await workModeRequestModel.create({
        employeeId: empAuth._id,
        requestType: WorkModeRequestType.WFH,
        startDate: '2026-12-27',
        endDate: '2026-12-27',
        totalDays: 1,
        reason: `${runTag} Authorized Sunday night deploy`,
        status: WorkModeRequestStatus.APPROVED,
        appliedAt: new Date('2026-12-26T10:00:00.000Z'),
      });
      jest.setSystemTime(new Date('2026-12-27T16:45:00.000Z')); // Sun 22:15 IST
      const sunNightIn = await attendanceService.checkIn(
        empAuthUserId,
        { workMode: WorkMode.WORK_FROM_HOME },
        { ipAddress: '203.0.113.9', userAgent: 'JestRealDb/1.0' },
      );
      expect(sunNightIn.attendanceDate).toBe('2026-12-27');
      expect(sunNightIn.isLate).toBe(false);

      jest.setSystemTime(new Date('2026-12-28T01:45:00.000Z')); // Mon 07:15 IST
      const sunNightOut = await attendanceService.checkOut(
        empAuthUserId,
        {},
        { ipAddress: '203.0.113.9', userAgent: 'JestRealDb/1.0' },
      );
      expect(sunNightOut.attendanceDate).toBe('2026-12-27');
      expect(sunNightOut.status).toBe(AttendanceStatus.PRESENT);
      expect(sunNightOut.totalWorkMinutes).toBe(480);

      // Ensure empIst's Sunday 2026-12-27 remains untouched
      const istSundayDoc = await models.attendanceModel
        .findOne({ employeeId: empIst._id, attendanceDate: '2026-12-27' })
        .lean()
        .exec();
      expect(istSundayDoc).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('enforces real-DB RBAC branch scope (including omitted/spoofed branchId), preserves global HR cross-branch access, and blocks self-resolution with 403', async () => {
    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    try {
      jest.setSystemTime(new Date('2026-12-28T06:00:00.000Z'));

      // Ensure active attendance.edit permission exists in test DB
      let editPerm = await permissionModel
        .findOne({ key: 'attendance.edit' })
        .lean()
        .exec();
      if (!editPerm) {
        const createdPerm = await permissionModel.create({
          module: 'attendance',
          action: PermissionAction.EDIT,
          key: 'attendance.edit',
          description: `${runTag} Edit attendance`,
          isActive: true,
        });
        createdPermissionIds.push(createdPerm._id);
        editPerm = createdPerm.toObject();
      }

      // 1. Custom branch-scoped role with attendance.edit vs global hr-manager role
      const branchHrRoleKey = `branch-hr-${runTag.toLowerCase()}`;
      const branchHrRole = await roleModel.create({
        name: `${runTag} Branch HR`,
        key: branchHrRoleKey,
        permissionIds: [editPerm._id],
        isSystemRole: false,
        isActive: true,
      });
      createdRoleIds.push(branchHrRole._id);

      let globalHrRole = await roleModel
        .findOne({ key: 'hr-manager', isActive: true })
        .lean()
        .exec();
      if (!globalHrRole) {
        const createdGlobalRole = await roleModel.create({
          name: 'HR Manager',
          key: 'hr-manager',
          permissionIds: [editPerm._id],
          isSystemRole: true,
          isActive: true,
        });
        createdRoleIds.push(createdGlobalRole._id);
        globalHrRole = createdGlobalRole.toObject();
      } else if (
        !globalHrRole.permissionIds?.some(
          (pid) => pid.toString() === editPerm._id.toString(),
        )
      ) {
        await roleModel.updateOne(
          { _id: globalHrRole._id },
          { $addToSet: { permissionIds: editPerm._id } },
        );
      }

      const branchA = await factory.createBranch({ timezone: 'Asia/Kolkata' });
      const branchB = await factory.createBranch({ timezone: 'Asia/Kolkata' });
      const shift = await factory.createShift({
        startTime: '09:30',
        endTime: '18:30',
        gracePeriodMinutes: 30,
        breakDurationMinutes: 60,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 480,
      });

      const branchHrUser = await userModel.create({
        email: `branch.hr.${runTag.toLowerCase()}@test.local`,
        passwordHash: 'hashed-test-password',
        roleIds: [branchHrRole._id],
        status: UserStatus.ACTIVE,
        deletedAt: null,
      });
      createdUserIds.push(branchHrUser._id);

      const globalHrUser = await userModel.create({
        email: `global.hr.${runTag.toLowerCase()}@test.local`,
        passwordHash: 'hashed-test-password',
        roleIds: [globalHrRole._id],
        status: UserStatus.ACTIVE,
        deletedAt: null,
      });
      createdUserIds.push(globalHrUser._id);

      const branchHrEmp = await factory.createEmployee({
        branchId: branchA._id,
        shiftId: shift._id,
        userId: branchHrUser._id,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      });
      const globalHrEmp = await factory.createEmployee({
        branchId: branchA._id,
        shiftId: shift._id,
        userId: globalHrUser._id,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      });
      const targetEmpA = await factory.createEmployee({
        branchId: branchA._id,
        shiftId: shift._id,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      });
      const targetEmpB = await factory.createEmployee({
        branchId: branchB._id,
        shiftId: shift._id,
        dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      });

      const attEmpA = await factory.createAttendance({
        employeeId: targetEmpA._id,
        attendanceDate: '2026-12-10',
        shift,
        status: AttendanceStatus.ABSENT,
      });
      const attEmpB = await factory.createAttendance({
        employeeId: targetEmpB._id,
        attendanceDate: '2026-12-10',
        shift,
        status: AttendanceStatus.ABSENT,
      });
      const attGlobalHrSelf = await factory.createAttendance({
        employeeId: globalHrEmp._id,
        attendanceDate: '2026-12-10',
        shift,
        status: AttendanceStatus.ABSENT,
      });
      const attBranchHrSelf = await factory.createAttendance({
        employeeId: branchHrEmp._id,
        attendanceDate: '2026-12-10',
        shift,
        status: AttendanceStatus.ABSENT,
      });

      // A. Branch-scoped HR resolves Branch A employee with omitted branchId -> succeeds
      const resolvedA = await attendanceService.resolveAttendanceRecord(
        attEmpA._id,
        branchHrUser._id,
        {
          checkInTime: '2026-12-10T09:30:00+05:30',
          checkOutTime: '2026-12-10T18:30:00+05:30',
          reason: `${runTag} Branch HR resolves own branch employee`,
        },
        { ipAddress: '10.0.0.10', userAgent: 'JestRealDb/1.0' },
      );
      expect(resolvedA.status).toBe(AttendanceStatus.PRESENT);

      // B. Branch-scoped HR CANNOT resolve Branch B employee when branchId is omitted -> 403
      await expect(
        attendanceService.resolveAttendanceRecord(
          attEmpB._id,
          branchHrUser._id,
          {
            checkInTime: '2026-12-10T09:30:00+05:30',
            checkOutTime: '2026-12-10T18:30:00+05:30',
            reason: `${runTag} Cross-branch without branchId`,
          },
          { ipAddress: '10.0.0.10', userAgent: 'JestRealDb/1.0' },
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      // C. Branch-scoped HR CANNOT spoof dto.branchId = branchB -> 403
      await expect(
        attendanceService.resolveAttendanceRecord(
          attEmpB._id,
          branchHrUser._id,
          {
            checkInTime: '2026-12-10T09:30:00+05:30',
            checkOutTime: '2026-12-10T18:30:00+05:30',
            branchId: branchB._id.toString(),
            reason: `${runTag} Cross-branch spoofed branchId`,
          },
          { ipAddress: '10.0.0.10', userAgent: 'JestRealDb/1.0' },
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      // D. Branch-scoped HR CANNOT resolve own attendance -> 403
      await expect(
        attendanceService.resolveAttendanceRecord(
          attBranchHrSelf._id,
          branchHrUser._id,
          {
            checkInTime: '2026-12-10T09:30:00+05:30',
            checkOutTime: '2026-12-10T18:30:00+05:30',
            reason: `${runTag} Branch HR self resolve attempt`,
          },
          { ipAddress: '10.0.0.10', userAgent: 'JestRealDb/1.0' },
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      // E. Global HR Manager CAN resolve Branch B employee with branchId omitted -> succeeds
      const resolvedBByGlobalHr =
        await attendanceService.resolveAttendanceRecord(
          attEmpB._id,
          globalHrUser._id,
          {
            checkInTime: '2026-12-10T09:30:00+05:30',
            checkOutTime: '2026-12-10T18:30:00+05:30',
            reason: `${runTag} Global HR cross-branch resolution`,
          },
          { ipAddress: '10.0.0.11', userAgent: 'JestRealDb/1.0' },
        );
      expect(resolvedBByGlobalHr.status).toBe(AttendanceStatus.PRESENT);

      // F. Global HR Manager CANNOT resolve their own attendance record -> 403 & DB untouched
      await expect(
        attendanceService.resolveAttendanceRecord(
          attGlobalHrSelf._id,
          globalHrUser._id,
          {
            checkInTime: '2026-12-10T09:30:00+05:30',
            checkOutTime: '2026-12-10T18:30:00+05:30',
            reason: `${runTag} Global HR self resolve attempt`,
          },
          { ipAddress: '10.0.0.11', userAgent: 'JestRealDb/1.0' },
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      const selfDocAfter = await models.attendanceModel
        .findById(attGlobalHrSelf._id)
        .lean()
        .exec();
      expect(selfDocAfter?.status).toBe(AttendanceStatus.ABSENT);
    } finally {
      jest.useRealTimers();
    }
  });
});
