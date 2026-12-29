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
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { Branch, BranchDocument } from '../branches/schemas/branch.schema';
import {
  Employee,
  EmployeeDocument,
} from '../employees/schemas/employee.schema';
import { EmploymentStatus } from '../employees/constants/employee.constant';
import { PayrollPeriodStatus } from '../payroll-periods/constants/payroll-period.constant';
import {
  PayrollPeriod,
  PayrollPeriodDocument,
  PayrollPeriodSchema,
} from '../payroll-periods/schemas/payroll-period.schema';
import { AttendanceModule } from './attendance.module';
import { AttendanceService } from './services/attendance.service';
import { AttendanceFinalizationService } from './services/attendance-finalization.service';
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
  RegularizationType,
  WorkMode,
} from './constants/attendance.constant';
import { AuthorizationService } from '../authorization/authorization.service';
import { Holiday, HolidayDocument } from '../leaves/schemas/holiday.schema';
import {
  LeaveRequest,
  LeaveRequestDocument,
} from '../leaves/schemas/leave-request.schema';
import {
  LeaveType,
  LeaveTypeDocument,
} from '../leaves/schemas/leave-type.schema';
import {
  WeeklyOffConfig,
  WeeklyOffConfigDocument,
} from '../work-schedules/schemas/weekly-off-config.schema';
import {
  assertMongoSrvReachable,
  assertTestDatabaseConnection,
  PayrollAttendanceRealDbFactory,
  RealDbModels,
  resolveTestMongoUri,
  TestCleanupTracker,
} from '../payroll-periods/testing/payroll-attendance-real-db.factory';
import { ErrorCode } from '../../common/errors/error-codes';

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

describe('AttendanceService Workflow (Real MongoDB + Controlled Clocks)', () => {
  jest.setTimeout(60000);

  let moduleRef: TestingModule | null = null;
  let connection: Connection | null = null;
  let attendanceService: AttendanceService;
  let finalizationService: AttendanceFinalizationService;
  let models: RealDbModels;
  let tracker: TestCleanupTracker;
  let factory: PayrollAttendanceRealDbFactory;
  let isConnected = false;

  const runTag = `AWF${Date.now().toString(36).toUpperCase()}`;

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
        MongooseModule.forFeature([
          { name: PayrollPeriod.name, schema: PayrollPeriodSchema },
        ]),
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
    assertTestDatabaseConnection(connection);

    attendanceService = moduleRef.get<AttendanceService>(AttendanceService);
    finalizationService = moduleRef.get<AttendanceFinalizationService>(
      AttendanceFinalizationService,
    );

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
    };

    await models.attendanceModel.syncIndexes();
    tracker = new TestCleanupTracker();
    factory = new PayrollAttendanceRealDbFactory(runTag, models, tracker);
    isConnected = true;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(async () => {
    try {
      if (isConnected && connection) {
        await tracker.cleanupAll(connection, models);
      }
    } finally {
      if (moduleRef) {
        await moduleRef.close();
      }
    }
  });

  it('normal day-shift check-in and check-out updates the single day record accurately', async () => {
    const branch = await factory.createBranch({ timezone: 'Asia/Kolkata' });
    const dayShift = await factory.createShift({
      startTime: '09:00',
      endTime: '18:00',
      isOvernight: false,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
    });
    const userId = new Types.ObjectId();
    const emp = await factory.createEmployee({
      branchId: branch._id,
      shiftId: dayShift._id,
      userId,
      dateOfJoining: new Date('2025-01-01T00:00:00.000Z'),
    });

    const metadata = { ipAddress: '192.168.10.10', userAgent: 'Mozilla/5.0' };

    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    // 2026-11-10 09:05 IST = 2026-11-10T03:35:00.000Z (within 15 min grace)
    jest.setSystemTime(new Date('2026-11-10T03:35:00.000Z'));

    const checkInRes = await attendanceService.checkIn(
      userId,
      { source: AttendanceSource.WEB, workMode: WorkMode.OFFICE },
      metadata,
    );
    expect(checkInRes.attendanceDate).toBe('2026-11-10');
    expect(checkInRes.status).toBe(AttendanceStatus.CHECKED_IN);
    expect(checkInRes.isLate).toBe(false);

    // 2026-11-10 18:10 IST = 2026-11-10T12:40:00.000Z (545 gross - 60 shift break baseline = 485 >= 480)
    jest.setSystemTime(new Date('2026-11-10T12:40:00.000Z'));

    const checkOutRes = await attendanceService.checkOut(userId, {}, metadata);
    expect(checkOutRes.attendanceDate).toBe('2026-11-10');
    expect(checkOutRes.status).toBe(AttendanceStatus.PRESENT);
    expect(checkOutRes.totalBreakMinutes).toBe(0);
    expect(checkOutRes.effectiveBreakMinutes).toBe(60);
    expect(checkOutRes.actualWorkMinutes).toBe(545);
    expect(checkOutRes.totalWorkMinutes).toBe(485);

    const docs = await models.attendanceModel
      .find({ employeeId: emp._id, deletedAt: null })
      .lean()
      .exec();
    expect(docs).toHaveLength(1);
    expect(docs[0].attendanceDate).toBe('2026-11-10');
  });

  it('overnight shift (22:00-07:00) attributes check-in to Nov 10 and next-morning check-out does not create a Nov 11 record', async () => {
    const branch = await factory.createBranch({ timezone: 'Asia/Kolkata' });
    const nightShift = await factory.createShift({
      startTime: '22:00',
      endTime: '07:00',
      isOvernight: true,
      gracePeriodMinutes: 15,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
    });
    const userId = new Types.ObjectId();
    const emp = await factory.createEmployee({
      branchId: branch._id,
      shiftId: nightShift._id,
      userId,
      dateOfJoining: new Date('2025-01-01T00:00:00.000Z'),
    });

    const metadata = { ipAddress: '192.168.10.10', userAgent: 'Mozilla/5.0' };

    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    // Check-in: Nov 10, 2026 22:00 IST = 2026-11-10T16:30:00.000Z
    jest.setSystemTime(new Date('2026-11-10T16:30:00.000Z'));
    const checkInRes = await attendanceService.checkIn(
      userId,
      { source: AttendanceSource.WEB, workMode: WorkMode.OFFICE },
      metadata,
    );
    expect(checkInRes.attendanceDate).toBe('2026-11-10');
    expect(checkInRes.status).toBe(AttendanceStatus.CHECKED_IN);

    // Check-out: Nov 11, 2026 07:00 IST = 2026-11-11T01:30:00.000Z (540 gross - 60 break = 480 net, 0m OT)
    jest.setSystemTime(new Date('2026-11-11T01:30:00.000Z'));
    const checkOutRes = await attendanceService.checkOut(userId, {}, metadata);
    expect(checkOutRes.attendanceDate).toBe('2026-11-10');
    expect(checkOutRes.status).toBe(AttendanceStatus.PRESENT);
    expect(checkOutRes.totalBreakMinutes).toBe(0);
    expect(checkOutRes.effectiveBreakMinutes).toBe(60);
    expect(checkOutRes.actualWorkMinutes).toBe(540);
    expect(checkOutRes.totalWorkMinutes).toBe(480);
    expect(checkOutRes.overtimeMinutes).toBe(0);

    const docs = await models.attendanceModel
      .find({ employeeId: emp._id, deletedAt: null })
      .lean()
      .exec();
    expect(docs).toHaveLength(1);
    expect(docs[0].attendanceDate).toBe('2026-11-10');
  });

  it('overnight shift crossing payroll month boundary attributes Nov 30 22:00 -> Dec 01 07:00 strictly to 2026-11-30', async () => {
    const branch = await factory.createBranch({ timezone: 'Asia/Kolkata' });
    const nightShift = await factory.createShift({
      startTime: '22:00',
      endTime: '07:00',
      isOvernight: true,
    });
    const userId = new Types.ObjectId();
    const emp = await factory.createEmployee({
      branchId: branch._id,
      shiftId: nightShift._id,
      userId,
    });
    const metadata = { ipAddress: '192.168.10.10', userAgent: 'Mozilla/5.0' };

    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    // Nov 30 22:00 IST = 2026-11-30T16:30:00.000Z
    jest.setSystemTime(new Date('2026-11-30T16:30:00.000Z'));
    await attendanceService.checkIn(
      userId,
      { source: AttendanceSource.WEB, workMode: WorkMode.OFFICE },
      metadata,
    );

    // Dec 01 07:00 IST = 2026-12-01T01:30:00.000Z
    jest.setSystemTime(new Date('2026-12-01T01:30:00.000Z'));
    const out = await attendanceService.checkOut(userId, {}, metadata);
    expect(out.attendanceDate).toBe('2026-11-30');
    expect(out.status).toBe(AttendanceStatus.PRESENT);

    const decRecord = await models.attendanceModel
      .findOne({ employeeId: emp._id, attendanceDate: '2026-12-01' })
      .lean()
      .exec();
    expect(decRecord).toBeNull();
  });

  it('overnight check-in after midnight (00:30 next day) resolves back to previous shift anchor date and checkout closes it cleanly', async () => {
    const branch = await factory.createBranch({ timezone: 'Asia/Kolkata' });
    const nightShift = await factory.createShift({
      startTime: '22:00',
      endTime: '07:00',
      isOvernight: true,
      gracePeriodMinutes: 15,
      breakDurationMinutes: 30,
      minWorkMinutesForFullDay: 360,
      minWorkMinutesForHalfDay: 180,
    });
    const userId = new Types.ObjectId();
    const emp = await factory.createEmployee({
      branchId: branch._id,
      shiftId: nightShift._id,
      userId,
    });
    const metadata = { ipAddress: '192.168.10.10', userAgent: 'Mozilla/5.0' };

    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    // Nov 11 00:30 IST = 2026-11-10T19:00:00.000Z -> still belongs to Nov 10 overnight shift!
    jest.setSystemTime(new Date('2026-11-10T19:00:00.000Z'));
    const lateIn = await attendanceService.checkIn(
      userId,
      { source: AttendanceSource.WEB, workMode: WorkMode.OFFICE },
      metadata,
    );
    expect(lateIn.attendanceDate).toBe('2026-11-10');
    expect(lateIn.isLate).toBe(true);
    expect(lateIn.lateMinutes).toBe(135);

    // Checkout at Nov 11 07:00 IST = 2026-11-11T01:30:00.000Z (390 mins >= 360)
    jest.setSystemTime(new Date('2026-11-11T01:30:00.000Z'));
    const out = await attendanceService.checkOut(userId, {}, metadata);
    expect(out.attendanceDate).toBe('2026-11-10');
    expect(out.status).toBe(AttendanceStatus.PRESENT);

    const count = await models.attendanceModel.countDocuments({
      employeeId: emp._id,
      deletedAt: null,
    });
    expect(count).toBe(1);
  });

  it('blocks duplicate check-in while overnight session is still active and expires stale session after cutoff so next-night check-in succeeds without 24h OT', async () => {
    const branch = await factory.createBranch({ timezone: 'Asia/Kolkata' });
    const nightShift = await factory.createShift({
      startTime: '22:00',
      endTime: '07:00',
      isOvernight: true,
    });
    const userId = new Types.ObjectId();
    const emp = await factory.createEmployee({
      branchId: branch._id,
      shiftId: nightShift._id,
      userId,
    });
    const metadata = { ipAddress: '192.168.10.10', userAgent: 'Mozilla/5.0' };

    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    jest.setSystemTime(new Date('2026-11-10T16:30:00.000Z')); // Nov 10 22:00 IST
    await attendanceService.checkIn(
      userId,
      { source: AttendanceSource.WEB, workMode: WorkMode.OFFICE },
      metadata,
    );

    // 1. Within active overnight/OT window (Nov 11 08:00 IST < 13:00 expiry): duplicate check-in is blocked
    jest.setSystemTime(new Date('2026-11-11T02:30:00.000Z'));
    await expect(
      attendanceService.checkIn(
        userId,
        { source: AttendanceSource.WEB, workMode: WorkMode.OFFICE },
        metadata,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      statusCode: HttpStatus.CONFLICT,
    });

    // 2. Past expiry at next shift (Nov 11 22:00 IST >= 13:00 expiry):
    // Nov 10 expires to INCOMPLETE (checkoutNeedsReview=true, checkOutTime=null, overtime=0) and Nov 11 check-in succeeds
    jest.setSystemTime(new Date('2026-11-11T16:30:00.000Z')); // Nov 11 22:00 IST
    const nextNightIn = await attendanceService.checkIn(
      userId,
      { source: AttendanceSource.WEB, workMode: WorkMode.OFFICE },
      metadata,
    );
    expect(nextNightIn.attendanceDate).toBe('2026-11-11');

    const expiredNov10 = await models.attendanceModel
      .findOne({ employeeId: emp._id, attendanceDate: '2026-11-10' })
      .lean()
      .exec();
    expect(expiredNov10?.status).toBe(AttendanceStatus.INCOMPLETE);
    expect(expiredNov10?.checkoutNeedsReview).toBe(true);
    expect(expiredNov10?.checkOutTime).toBeNull();
    expect(expiredNov10?.overtimeMinutes).toBe(0);
  });

  it('attributes attendanceDate according to each employee branch timezone at UTC midnight crossover', async () => {
    const branchKol = await factory.createBranch({ timezone: 'Asia/Kolkata' });
    const branchNy = await factory.createBranch({
      timezone: 'America/New_York',
    });
    const nightShift = await factory.createShift({
      startTime: '21:00',
      endTime: '06:00',
      isOvernight: true,
    });
    const dayShift = await factory.createShift({
      startTime: '07:00',
      endTime: '16:00',
      isOvernight: false,
    });

    const userKol = new Types.ObjectId();
    const userNy = new Types.ObjectId();

    await factory.createEmployee({
      branchId: branchKol._id,
      shiftId: dayShift._id,
      userId: userKol,
      employmentStatus: EmploymentStatus.ACTIVE,
    });
    await factory.createEmployee({
      branchId: branchNy._id,
      shiftId: nightShift._id,
      userId: userNy,
      employmentStatus: EmploymentStatus.ACTIVE,
    });

    const metadata = { ipAddress: '192.168.10.10', userAgent: 'Mozilla/5.0' };

    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    // 2026-06-02T02:00:00.000Z:
    // - In Asia/Kolkata (+05:30): 2026-06-02 07:30 -> attendanceDate = '2026-06-02'
    // - In America/New_York (-04:00 EDT): 2026-06-01 22:00 -> attendanceDate = '2026-06-01'
    jest.setSystemTime(new Date('2026-06-02T02:00:00.000Z'));

    const resKol = await attendanceService.checkIn(
      userKol,
      { source: AttendanceSource.WEB, workMode: WorkMode.OFFICE },
      metadata,
    );
    const resNy = await attendanceService.checkIn(
      userNy,
      { source: AttendanceSource.WEB, workMode: WorkMode.OFFICE },
      metadata,
    );

    expect(resKol.attendanceDate).toBe('2026-06-02');
    expect(resNy.attendanceDate).toBe('2026-06-01');
  });

  it('enforces ABSENT finalization, rejects checkIn on ABSENT (409), repairs ABSENT via transactional regularization, and handles concurrent/recovery runs with zero duplicates', async () => {
    const branch = await factory.createBranch({ timezone: 'Asia/Kolkata' });
    const dayShift = await factory.createShift({
      startTime: '09:30',
      endTime: '18:30',
      gracePeriodMinutes: 30,
      breakDurationMinutes: 60,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
    });
    const managerUserId = new Types.ObjectId();
    const managerEmp = await factory.createEmployee({
      branchId: branch._id,
      shiftId: dayShift._id,
      userId: managerUserId,
      dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
    });
    const empUserId = new Types.ObjectId();
    const emp = await factory.createEmployee({
      branchId: branch._id,
      shiftId: dayShift._id,
      userId: empUserId,
      reportingManagerId: managerEmp._id,
      dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
    });

    // Mandatory holiday on 2026-11-12; Sunday weekly off on 2026-11-15
    await factory.createHoliday({
      date: '2026-11-12',
      year: 2026,
      branchId: branch._id,
    });

    const metadata = { ipAddress: '192.168.10.10', userAgent: 'Mozilla/5.0' };
    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);

    // 1. Concurrent missed-cron recovery across Nov 12 (holiday), Nov 13 (missing), Nov 14 (missing), Nov 15 (Sunday off)
    // Run at Nov 16 08:00 IST = 2026-11-16T02:30:00.000Z
    jest.setSystemTime(new Date('2026-11-16T02:30:00.000Z'));

    const [recA, recB] = await Promise.all([
      finalizationService.finalizeAbsences({
        startDate: '2026-11-12',
        endDate: '2026-11-15',
        branchId: branch._id,
        employeeIds: [emp._id],
      }),
      finalizationService.finalizeAbsences({
        startDate: '2026-11-12',
        endDate: '2026-11-15',
        branchId: branch._id,
        employeeIds: [emp._id],
      }),
    ]);

    expect(recA.absentCreatedCount + recB.absentCreatedCount).toBe(2);
    const absentDocs = await models.attendanceModel
      .find({ employeeId: emp._id, deletedAt: null })
      .sort({ attendanceDate: 1 })
      .lean()
      .exec();
    expect(absentDocs.map((d) => d.attendanceDate)).toEqual([
      '2026-11-13',
      '2026-11-14',
    ]);
    expect(absentDocs.every((d) => d.status === AttendanceStatus.ABSENT)).toBe(
      true,
    );

    // 2. Finalize Nov 16 after 19:00 IST cutoff, then reject self check-in on ABSENT (409) without mutating ABSENT
    jest.setSystemTime(new Date('2026-11-16T14:00:00.000Z')); // 19:30 IST
    await finalizationService.finalizeAbsences({
      targetDate: '2026-11-16',
      branchId: branch._id,
      employeeIds: [emp._id],
    });

    await expect(
      attendanceService.checkIn(
        empUserId,
        { source: AttendanceSource.WEB, workMode: WorkMode.OFFICE },
        metadata,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      statusCode: HttpStatus.CONFLICT,
    });

    const unchangedNov16 = await models.attendanceModel
      .findOne({ employeeId: emp._id, attendanceDate: '2026-11-16' })
      .lean()
      .exec();
    expect(unchangedNov16?.status).toBe(AttendanceStatus.ABSENT);
    expect(unchangedNov16?.checkInTime).toBeNull();

    // 3. Regularize Nov 13 ABSENT via manager approval in real MongoDB transaction -> repairs to PRESENT
    const regCreated = await attendanceService.createRegularization(
      empUserId,
      {
        attendanceDate: '2026-11-13',
        type: RegularizationType.FORGOT_PUNCH,
        requestedCheckInTime: '09:30',
        requestedCheckOutTime: '18:30',
        reason: 'Worked full day at office, biometric badge malfunctioned',
      },
      metadata,
    );
    tracker.track('regularizationIds', new Types.ObjectId(regCreated.id));

    const regApproved = await attendanceService.approveRegularization(
      new Types.ObjectId(regCreated.id),
      managerUserId,
      { reviewRemarks: 'Confirmed presence on floor' },
      metadata,
    );
    expect(regApproved.status).toBe('APPROVED');

    const repairedNov13 = await models.attendanceModel
      .findOne({ employeeId: emp._id, attendanceDate: '2026-11-13' })
      .lean()
      .exec();
    expect(repairedNov13?.status).toBe(AttendanceStatus.PRESENT);
    expect(repairedNov13?.totalBreakMinutes).toBe(0);
    expect(repairedNov13?.effectiveBreakMinutes).toBe(60);
    expect(repairedNov13?.totalWorkMinutes).toBe(480);
  });

  it('finalizes terminated employee last working day via real DB minDate query and never finalizes post-separation dates', async () => {
    const branch = await factory.createBranch({ timezone: 'Asia/Kolkata' });
    const shift = await factory.createShift({
      startTime: '09:00',
      endTime: '18:00',
      gracePeriodMinutes: 15,
    });
    const terminatedEmp = await factory.createEmployee({
      branchId: branch._id,
      shiftId: shift._id,
      userId: new Types.ObjectId(),
      employmentStatus: EmploymentStatus.TERMINATED,
      dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      lastWorkingDate: new Date('2026-12-10T12:00:00.000Z'),
      terminationDate: new Date('2026-12-10T12:00:00.000Z'),
    });

    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    // Cron on 2026-12-12 08:00 IST evaluates Dec 10, Dec 11, Dec 12
    jest.setSystemTime(new Date('2026-12-12T02:30:00.000Z'));

    const metrics = await finalizationService.finalizeAbsences({
      branchId: branch._id,
      employeeIds: [terminatedEmp._id],
    });
    expect(metrics.absentCreatedCount).toBe(1);

    const docs = await models.attendanceModel
      .find({ employeeId: terminatedEmp._id, deletedAt: null })
      .sort({ attendanceDate: 1 })
      .lean()
      .exec();
    expect(docs.map((d) => d.attendanceDate)).toEqual(['2026-12-10']);
  });

  it('enforces payroll lock exclusion and cross-branch intersection during missed cron recovery on real MongoDB', async () => {
    const branchA = await factory.createBranch({ timezone: 'Asia/Kolkata' });
    const branchB = await factory.createBranch({ timezone: 'Asia/Kolkata' });
    const shift = await factory.createShift({
      startTime: '09:00',
      endTime: '18:00',
      gracePeriodMinutes: 15,
    });
    const empA = await factory.createEmployee({
      branchId: branchA._id,
      shiftId: shift._id,
      userId: new Types.ObjectId(),
      dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
    });
    const empB = await factory.createEmployee({
      branchId: branchB._id,
      shiftId: shift._id,
      userId: new Types.ObjectId(),
      dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
    });

    // Lock Nov 1-30 payroll period in APPROVED status
    await factory.createPayrollPeriod({
      year: 2026,
      month: 11,
      startDate: new Date('2026-11-01T00:00:00.000Z'),
      endDate: new Date('2026-11-30T00:00:00.000Z'),
      paymentDate: new Date('2026-12-01T00:00:00.000Z'),
      status: PayrollPeriodStatus.APPROVED,
    });

    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    jest.setSystemTime(new Date('2026-12-03T02:30:00.000Z')); // Dec 3 08:00 IST

    // Recovery across Nov 30 (LOCKED) .. Dec 2 (UNLOCKED) scoped strictly to branchA
    const recovery = await finalizationService.finalizeAbsences({
      startDate: '2026-11-30',
      endDate: '2026-12-02',
      branchId: branchA._id,
    });

    expect(recovery.excludedLockedPayrollCount).toBeGreaterThanOrEqual(1);
    const docsA = await models.attendanceModel
      .find({ employeeId: empA._id, deletedAt: null })
      .sort({ attendanceDate: 1 })
      .lean()
      .exec();
    expect(docsA.map((d) => d.attendanceDate)).toEqual([
      '2026-12-01',
      '2026-12-02',
    ]);

    // Branch B employee must remain untouched
    const docsBCount = await models.attendanceModel.countDocuments({
      employeeId: empB._id,
      deletedAt: null,
    });
    expect(docsBCount).toBe(0);
  });

  it('resolves >7-day ABSENT and INCOMPLETE records transactionally, enforces concurrency & payroll locks, and logs audit history on real MongoDB', async () => {
    const branch = await factory.createBranch({ timezone: 'Asia/Kolkata' });
    const otherBranch = await factory.createBranch({
      timezone: 'Asia/Kolkata',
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
    const empAbsent = await factory.createEmployee({
      branchId: branch._id,
      shiftId: shift._id,
      userId: new Types.ObjectId(),
      dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
    });
    const empIncomplete = await factory.createEmployee({
      branchId: branch._id,
      shiftId: shift._id,
      userId: new Types.ObjectId(),
      dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
    });
    const empUntouched = await factory.createEmployee({
      branchId: otherBranch._id,
      shiftId: shift._id,
      userId: new Types.ObjectId(),
      dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
    });

    const shiftSnapshot = {
      name: shift.name,
      code: shift.code,
      startTime: shift.startTime,
      endTime: shift.endTime,
      isOvernight: false,
      gracePeriodMinutes: shift.gracePeriodMinutes,
      breakDurationMinutes: shift.breakDurationMinutes,
      minWorkMinutesForFullDay: shift.minWorkMinutesForFullDay,
      minWorkMinutesForHalfDay: shift.minWorkMinutesForHalfDay,
      overtimeThresholdMinutes: shift.overtimeThresholdMinutes,
    };

    const oldAbsentDoc = await models.attendanceModel.create({
      employeeId: empAbsent._id,
      attendanceDate: '2026-10-12',
      date: new Date('2026-10-11T18:30:00.000Z'),
      shiftId: shift._id,
      shiftSnapshot,
      status: AttendanceStatus.ABSENT,
      workMode: WorkMode.OFFICE,
      checkInSource: AttendanceSource.SYSTEM,
      deletedAt: null,
    });
    tracker.track('attendanceIds', oldAbsentDoc._id);

    const oldIncompleteDoc = await models.attendanceModel.create({
      employeeId: empIncomplete._id,
      attendanceDate: '2026-10-14',
      date: new Date('2026-10-13T18:30:00.000Z'),
      shiftId: shift._id,
      shiftSnapshot,
      checkInTime: new Date('2026-10-14T04:00:00.000Z'),
      status: AttendanceStatus.INCOMPLETE,
      workMode: WorkMode.OFFICE,
      checkInSource: AttendanceSource.WEB,
      checkoutNeedsReview: true,
      checkoutReviewReason: 'Shift checkout window expired',
      deletedAt: null,
    });
    tracker.track('attendanceIds', oldIncompleteDoc._id);

    const lockedAbsentDoc = await models.attendanceModel.create({
      employeeId: empUntouched._id,
      attendanceDate: '2026-09-15',
      date: new Date('2026-09-14T18:30:00.000Z'),
      shiftId: shift._id,
      shiftSnapshot,
      status: AttendanceStatus.ABSENT,
      workMode: WorkMode.OFFICE,
      checkInSource: AttendanceSource.SYSTEM,
      deletedAt: null,
    });
    tracker.track('attendanceIds', lockedAbsentDoc._id);

    await factory.createPayrollPeriod({
      year: 2026,
      month: 9,
      startDate: new Date('2026-09-01T00:00:00.000Z'),
      endDate: new Date('2026-09-30T00:00:00.000Z'),
      paymentDate: new Date('2026-10-01T00:00:00.000Z'),
      status: PayrollPeriodStatus.FINALIZED,
    });

    const hrActorId = new Types.ObjectId();
    const authService =
      moduleRef!.get<AuthorizationService>(AuthorizationService);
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
        permissions: ['attendance.edit', 'attendance.resolve_all'],
        access: {
          hasCrmAccess: false,
          hasHrmsAccess: true,
          defaultRoute: '/hrms',
        },
      });

    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    jest.setSystemTime(new Date('2026-12-28T06:00:00.000Z'));

    try {
      // 1. Concurrent race on the same old ABSENT record: strictly 1 succeeds, 1 conflicts
      const racePayload = {
        checkInTime: '2026-10-12T09:30:00+05:30',
        checkOutTime: '2026-10-12T18:30:00+05:30',
        breaks: [
          {
            startTime: '2026-10-12T13:00:00+05:30',
            endTime: '2026-10-12T13:30:00+05:30',
            type: BreakType.LUNCH,
          },
        ],
        workMode: WorkMode.WORK_FROM_HOME,
        branchId: branch._id.toString(),
        reason: 'Biometric outage recovery for Oct 12 absence',
      };
      const [r1, r2] = await Promise.allSettled([
        attendanceService.resolveAttendanceRecord(
          oldAbsentDoc._id,
          hrActorId,
          racePayload,
          { ipAddress: '127.0.0.1', userAgent: 'RealDbTest/1.0' },
        ),
        attendanceService.resolveAttendanceRecord(
          oldAbsentDoc._id,
          hrActorId,
          racePayload,
          { ipAddress: '127.0.0.1', userAgent: 'RealDbTest/1.0' },
        ),
      ]);

      const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
      const rejected = [r1, r2].filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const persistedAbsentResolved = await models.attendanceModel
        .findById(oldAbsentDoc._id)
        .lean()
        .exec();
      expect(persistedAbsentResolved?.status).toBe(AttendanceStatus.PRESENT);
      expect(persistedAbsentResolved?.totalBreakMinutes).toBe(30);
      expect(persistedAbsentResolved?.effectiveBreakMinutes).toBe(60);
      expect(persistedAbsentResolved?.totalWorkMinutes).toBe(480);
      expect(persistedAbsentResolved?.resolutionSource).toBe(
        'HR_SINGLE_RECORD_RESOLUTION',
      );

      // 2. Resolve old INCOMPLETE record into HALF_DAY, clearing review flags
      const incResolved = await attendanceService.resolveAttendanceRecord(
        oldIncompleteDoc._id,
        hrActorId,
        {
          checkInTime: '2026-10-14T09:30:00+05:30',
          checkOutTime: '2026-10-14T13:45:00+05:30',
          reason: 'Confirmed half-day shift completion with HR',
        },
        { ipAddress: '127.0.0.1', userAgent: 'RealDbTest/1.0' },
      );
      expect(incResolved.status).toBe(AttendanceStatus.HALF_DAY);
      expect(incResolved.checkoutNeedsReview).toBe(false);
      expect(incResolved.checkoutReviewReason).toBeNull();
      expect(incResolved.checkInSource).toBe(AttendanceSource.WEB);
      expect(incResolved.checkOutSource).toBe(AttendanceSource.ADMIN_MANUAL);

      // 3. Locked FINALIZED payroll period rejects with 409 and leaves DB unchanged
      await expect(
        attendanceService.resolveAttendanceRecord(
          lockedAbsentDoc._id,
          hrActorId,
          {
            checkInTime: '2026-09-15T09:30:00+05:30',
            checkOutTime: '2026-09-15T18:30:00+05:30',
            reason: 'Locked payroll period rejection check',
          },
          { ipAddress: '127.0.0.1', userAgent: 'RealDbTest/1.0' },
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.CONFLICT });

      const stillLockedDoc = await models.attendanceModel
        .findById(lockedAbsentDoc._id)
        .lean()
        .exec();
      expect(stillLockedDoc?.status).toBe(AttendanceStatus.ABSENT);

      // Verify exactly 2 AuditLogs written for the 2 committed resolutions
      const auditCount = await connection!
        .collection('audit_logs')
        .countDocuments({
          targetId: { $in: [oldAbsentDoc._id, oldIncompleteDoc._id] },
        });
      expect(auditCount).toBe(2);
    } finally {
      permSpy.mockRestore();
      authCtxSpy.mockRestore();
      await connection!.collection('audit_logs').deleteMany({
        targetId: {
          $in: [oldAbsentDoc._id, oldIncompleteDoc._id, lockedAbsentDoc._id],
        },
      });
    }
  });

  it('produces identical grace-adjusted FLOOR lateMinutes across Check-In, MongoDB, HR listReports, Manager getTeamTodayAttendanceEmployees, and ESS getTodayStatus', async () => {
    const branch = await factory.createBranch({ timezone: 'Asia/Kolkata' });
    const managerEmp = await factory.createEmployee({
      branchId: branch._id,
      userId: new Types.ObjectId(),
      dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
    });
    const shift = await factory.createShift({
      startTime: '09:30',
      endTime: '18:30',
      gracePeriodMinutes: 30,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
    });

    const cases = [
      { hhmmss: '10:05:00', expectedLateMinutes: 5 },
      { hhmmss: '11:00:00', expectedLateMinutes: 60 },
      { hhmmss: '13:12:00', expectedLateMinutes: 192 },
    ];

    const hrActorId = new Types.ObjectId();
    const authService =
      moduleRef!.get<AuthorizationService>(AuthorizationService);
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
        permissions: ['attendance.edit', 'attendance.resolve_all'],
        access: {
          hasCrmAccess: false,
          hasHrmsAccess: true,
          defaultRoute: '/hrms',
        },
      });

    jest.useFakeTimers(FAKE_TIMERS_OPTIONS);
    try {
      for (const testCase of cases) {
        const empUserId = new Types.ObjectId();
        const emp = await factory.createEmployee({
          branchId: branch._id,
          shiftId: shift._id,
          reportingManagerId: managerEmp._id,
          userId: empUserId,
          dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
        });

        const checkInInstant = new Date(`2026-12-16T${testCase.hhmmss}+05:30`);
        jest.setSystemTime(checkInInstant);

        const checkedIn = await attendanceService.checkIn(
          empUserId,
          { source: AttendanceSource.WEB, workMode: WorkMode.OFFICE },
          { ipAddress: '192.168.10.10', userAgent: 'JestRealDb/1.0' },
        );
        expect(checkedIn.isLate).toBe(true);
        expect(checkedIn.lateMinutes).toBe(testCase.expectedLateMinutes);

        const storedDoc = await models.attendanceModel
          .findOne({ employeeId: emp._id, attendanceDate: '2026-12-16' })
          .lean()
          .exec();
        expect(storedDoc?.lateMinutes).toBe(testCase.expectedLateMinutes);

        const hrReports = await attendanceService.listReports(hrActorId, {
          employeeId: emp._id.toString(),
          startDate: '2026-12-16',
          endDate: '2026-12-16',
        });
        expect(hrReports.data).toHaveLength(1);
        expect(hrReports.data[0].lateMinutes).toBe(
          testCase.expectedLateMinutes,
        );

        const managerTeam =
          await attendanceService.getTeamTodayAttendanceEmployees(
            managerEmp._id,
            { search: emp.employeeCode },
            { targetDate: '2026-12-16', referenceNow: checkInInstant },
          );
        expect(managerTeam.items).toHaveLength(1);
        expect(managerTeam.items[0].item.lateMinutes).toBe(
          testCase.expectedLateMinutes,
        );

        const essToday = await attendanceService.getTodayStatus(empUserId);
        expect(essToday.attendance?.lateMinutes).toBe(
          testCase.expectedLateMinutes,
        );
      }
    } finally {
      permSpy.mockRestore();
      authCtxSpy.mockRestore();
      await connection!.collection('audit_logs').deleteMany({
        action: 'ATTENDANCE_CHECK_IN',
        'details.attendanceDate': '2026-12-16',
      });
    }
  });
});
