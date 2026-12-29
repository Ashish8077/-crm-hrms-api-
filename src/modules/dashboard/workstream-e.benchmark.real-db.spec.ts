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
import { AttendanceModule } from '../attendance/attendance.module';
import {
  AttendanceStatus,
  WorkMode,
} from '../attendance/constants/attendance.constant';
import {
  Attendance,
  AttendanceDocument,
} from '../attendance/schemas/attendance.schema';
import { Shift, ShiftDocument } from '../attendance/schemas/shift.schema';
import { AttendanceService } from '../attendance/services/attendance.service';
import { AuthModule } from '../auth/auth.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { BranchesModule } from '../branches/branches.module';
import { Branch, BranchDocument } from '../branches/schemas/branch.schema';
import { DepartmentsModule } from '../departments/departments.module';
import {
  Department,
  DepartmentDocument,
} from '../departments/schemas/department.schema';
import { DesignationsModule } from '../designations/designations.module';
import {
  Designation,
  DesignationDocument,
} from '../designations/schemas/designation.schema';
import {
  EmploymentStatus,
  EmploymentType,
} from '../employees/constants/employee.constant';
import {
  InvitationTokenStatus,
  OnboardingStatus,
} from '../employees/constants/onboarding.constant';
import { EmployeeRepository } from '../employees/repositories/employee.repository';
import {
  Employee,
  EmployeeDocument,
} from '../employees/schemas/employee.schema';
import {
  InvitationToken,
  InvitationTokenDocument,
} from '../employees/schemas/invitation-token.schema';
import { LeaveRequestStatus } from '../leaves/constants/leaves.constant';
import { LeavesModule } from '../leaves/leaves.module';
import {
  LeaveRequest,
  LeaveRequestDocument,
} from '../leaves/schemas/leave-request.schema';
import {
  LeaveType,
  LeaveTypeDocument,
} from '../leaves/schemas/leave-type.schema';
import { LeavesService } from '../leaves/services/leaves.service';
import { PayrollRecordStatus } from '../payroll-calculations/constants/payroll-calculation.constant';
import { PayrollCalculationsModule } from '../payroll-calculations/payroll-calculations.module';
import {
  PayrollRecord,
  PayrollRecordDocument,
} from '../payroll-calculations/schemas/payroll-record.schema';
import {
  NegativeNetPayPolicy,
  PayrollFrequency,
  PayrollProrationPolicy,
  PayrollRoundingMode,
} from '../payroll-configuration/constants/payroll-configuration.constant';
import {
  PayrollPeriodStatus,
  PayrollProcessingStatus,
} from '../payroll-periods/constants/payroll-period.constant';
import { PayrollPeriodsModule } from '../payroll-periods/payroll-periods.module';
import {
  PayrollPeriod,
  PayrollPeriodDocument,
} from '../payroll-periods/schemas/payroll-period.schema';
import {
  assertMongoSrvReachable,
  assertTestDatabaseConnection,
  resolveTestMongoUri,
} from '../payroll-periods/testing/payroll-attendance-real-db.factory';
import { PayrollReportingModule } from '../payroll-reporting/payroll-reporting.module';
import { PayrollReportingRepository } from '../payroll-reporting/repositories/payroll-reporting.repository';
import { PayrollReportsService } from '../payroll-reporting/services/payroll-reports.service';
import { SalaryComponentsModule } from '../salary-components/salary-components.module';
import { StorageModule } from '../storage/storage.module';
import { WorkSchedulesModule } from '../work-schedules/work-schedules.module';

async function measureMedianMs<T>(
  iterations: number,
  fn: () => Promise<T>,
): Promise<{ medianMs: number; minMs: number; maxMs: number; result: T }> {
  const warmup = await fn();
  const times: number[] = [];
  let lastResult = warmup;
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    lastResult = await fn();
    times.push(Number((performance.now() - start).toFixed(2)));
  }
  const sorted = [...times].sort((a, b) => a - b);
  return {
    medianMs: sorted[Math.floor(sorted.length / 2)] ?? 0,
    minMs: sorted[0] ?? 0,
    maxMs: sorted[sorted.length - 1] ?? 0,
    result: lastResult,
  };
}

describe('Workstream E — Real MongoDB 5,000-Employee Performance Benchmark', () => {
  jest.setTimeout(240000);

  const runTag = `WE_${Date.now().toString(36).toUpperCase().slice(-6)}`;
  const actorUserId = new Types.ObjectId();

  let moduleRef: TestingModule | null = null;
  let connection: Connection | null = null;

  let branchModel!: Model<BranchDocument>;
  let deptModel!: Model<DepartmentDocument>;
  let desigModel!: Model<DesignationDocument>;
  let shiftModel!: Model<ShiftDocument>;
  let employeeModel!: Model<EmployeeDocument>;
  let invitationTokenModel!: Model<InvitationTokenDocument>;
  let payrollPeriodModel!: Model<PayrollPeriodDocument>;
  let recordModel!: Model<PayrollRecordDocument>;
  let leaveTypeModel!: Model<LeaveTypeDocument>;
  let leaveRequestModel!: Model<LeaveRequestDocument>;
  let attendanceModel!: Model<AttendanceDocument>;

  let employeeRepository!: EmployeeRepository;
  let reportingRepository!: PayrollReportingRepository;
  let reportsService!: PayrollReportsService;
  let attendanceService!: AttendanceService;
  let leavesService!: LeavesService;

  const branchIds: Types.ObjectId[] = [];
  const deptIds: Types.ObjectId[] = [];
  const employeeIds: Types.ObjectId[] = [];
  const periodIds: Types.ObjectId[] = [];
  let desigId!: Types.ObjectId;
  let shiftId!: Types.ObjectId;
  let leaveTypeId!: Types.ObjectId;

  const EMPLOYEE_COUNT = 5000;
  const PAYROLL_EMPLOYEES_PER_PERIOD = 2500;
  const TARGET_YEAR = 2034;
  const TARGET_DATE = '2034-12-15';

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
          serverSelectionTimeoutMS: 10000,
          connectTimeoutMS: 10000,
        }),
        RedisModule,
        StorageModule,
        AuthModule,
        AuthorizationModule,
        BranchesModule,
        DepartmentsModule,
        DesignationsModule,
        AttendanceModule,
        LeavesModule,
        WorkSchedulesModule,
        SalaryComponentsModule,
        PayrollPeriodsModule,
        PayrollCalculationsModule,
        PayrollReportingModule,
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

    await moduleRef.init();

    connection = moduleRef.get<Connection>(getConnectionToken());
    assertTestDatabaseConnection(connection);

    branchModel = moduleRef.get(getModelToken(Branch.name));
    deptModel = moduleRef.get(getModelToken(Department.name));
    desigModel = moduleRef.get(getModelToken(Designation.name));
    shiftModel = moduleRef.get(getModelToken(Shift.name));
    employeeModel = moduleRef.get(getModelToken(Employee.name));
    invitationTokenModel = moduleRef.get(getModelToken(InvitationToken.name));
    payrollPeriodModel = moduleRef.get(getModelToken(PayrollPeriod.name));
    recordModel = moduleRef.get(getModelToken(PayrollRecord.name));
    leaveTypeModel = moduleRef.get(getModelToken(LeaveType.name));
    leaveRequestModel = moduleRef.get(getModelToken(LeaveRequest.name));
    attendanceModel = moduleRef.get(getModelToken(Attendance.name));

    employeeRepository = moduleRef.get(EmployeeRepository);
    reportingRepository = moduleRef.get(PayrollReportingRepository);
    reportsService = moduleRef.get(PayrollReportsService);
    attendanceService = moduleRef.get(AttendanceService);
    leavesService = moduleRef.get(LeavesService);

    await Promise.all([
      employeeModel.createIndexes(),
      invitationTokenModel.createIndexes(),
      recordModel.createIndexes(),
      leaveRequestModel.createIndexes(),
      attendanceModel.createIndexes(),
    ]);

    const branches = await branchModel.insertMany(
      Array.from({ length: 5 }, (_, i) => ({
        _id: new Types.ObjectId(),
        name: `${runTag}_Branch_${i + 1}`,
        timezone: 'Asia/Kolkata',
        isActive: true,
        createdBy: actorUserId,
        updatedBy: actorUserId,
      })),
    );
    branches.forEach((b) => branchIds.push(b._id));

    const depts = await deptModel.insertMany(
      Array.from({ length: 5 }, (_, i) => ({
        _id: new Types.ObjectId(),
        name: `${runTag}_Dept_${i + 1}`,
        code: `${runTag}_D${i + 1}`,
        isActive: true,
        createdBy: actorUserId,
        updatedBy: actorUserId,
      })),
    );
    depts.forEach((d) => deptIds.push(d._id));

    const desig = await desigModel.create({
      _id: new Types.ObjectId(),
      name: `${runTag}_Engineer`,
      isActive: true,
      createdBy: actorUserId,
      updatedBy: actorUserId,
    });
    desigId = desig._id;

    const shift = await shiftModel.create({
      _id: new Types.ObjectId(),
      name: `${runTag} Day Shift`,
      code: `${runTag}_SHIFT`,
      startTime: '09:30',
      endTime: '18:30',
      gracePeriodMinutes: 30,
      breakDurationMinutes: 60,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
      isDefault: false,
      isActive: true,
      createdBy: actorUserId,
      updatedBy: actorUserId,
    });
    shiftId = shift._id;

    const leaveType = await leaveTypeModel.create({
      _id: new Types.ObjectId(),
      name: `${runTag} Casual Leave`,
      code: `${runTag}_CL`,
      isPaid: true,
      isActive: true,
      allowHalfDay: true,
      deductWeekends: false,
      deductHolidays: false,
      createdBy: actorUserId,
      updatedBy: actorUserId,
    });
    leaveTypeId = leaveType._id;

    // Seed 5,000 synthetic employees in batches of 1,000
    const now = new Date();
    const joinDate = new Date('2024-01-01T00:00:00.000Z');
    for (let start = 0; start < EMPLOYEE_COUNT; start += 1000) {
      const batch = Array.from({ length: 1000 }, (_, offset) => {
        const idx = start + offset;
        const empId = new Types.ObjectId();
        employeeIds.push(empId);
        let onboardingStatus = OnboardingStatus.COMPLETED;
        let employmentStatus = EmploymentStatus.ACTIVE;
        let verifiedAt: Date | null = now;
        if (idx < 40) {
          onboardingStatus = OnboardingStatus.PENDING_INVITE;
          employmentStatus = EmploymentStatus.PENDING_APPROVAL;
          verifiedAt = null;
        } else if (idx < 80) {
          onboardingStatus = OnboardingStatus.INVITED;
          employmentStatus = EmploymentStatus.PENDING_APPROVAL;
          verifiedAt = null;
        } else if (idx < 120) {
          onboardingStatus = OnboardingStatus.IN_PROGRESS;
          employmentStatus = EmploymentStatus.PENDING_APPROVAL;
          verifiedAt = null;
        } else if (idx < 150) {
          onboardingStatus = OnboardingStatus.COMPLETED;
          employmentStatus = EmploymentStatus.PENDING_APPROVAL;
          verifiedAt = null;
        }

        return {
          _id: empId,
          employeeCode: `${runTag}-${String(idx + 1).padStart(5, '0')}`,
          firstName: `BenchFirst${idx}`,
          lastName: `BenchLast${idx}`,
          workEmail: `${runTag.toLowerCase()}.${idx}@bench.local`,
          dateOfJoining: joinDate,
          employmentStatus,
          employmentType: EmploymentType.FULL_TIME,
          branchId: branchIds[idx % branchIds.length],
          departmentId: deptIds[idx % deptIds.length],
          designationId: desigId,
          shiftId,
          onboardingStatus,
          onboardingChecklist: {
            accountActivated: idx >= 80,
            profileCompleted: idx >= 120,
            verifiedAt,
          },
          createdBy: actorUserId,
          updatedBy: actorUserId,
        };
      });
      await employeeModel.collection.insertMany(batch, { ordered: false });
    }

    // Seed 200 InvitationTokens (mix of PENDING active, PENDING expired, ACCEPTED)
    const futureExpiry = new Date(now.getTime() + 86_400_000);
    const pastExpiry = new Date(now.getTime() - 86_400_000);
    const tokenDocs = Array.from({ length: 200 }, (_, idx) => {
      const status =
        idx < 60
          ? InvitationTokenStatus.PENDING
          : InvitationTokenStatus.ACCEPTED;
      const expiresAt = idx < 30 ? futureExpiry : pastExpiry;
      return {
        _id: new Types.ObjectId(),
        employeeId: employeeIds[idx],
        email: `${runTag.toLowerCase()}.${idx}@bench.local`,
        tokenHash: `${runTag}_HASH_${idx}`,
        status,
        expiresAt,
        createdBy: actorUserId,
        deletedAt: null,
      };
    });
    await invitationTokenModel.collection.insertMany(tokenDocs, {
      ordered: false,
    });

    // Seed 2 finalized payroll periods + 5,000 approved PayrollRecords (2,500 per period)
    const p1 = await payrollPeriodModel.create({
      _id: new Types.ObjectId(),
      periodName: `${runTag} Jan ${TARGET_YEAR}`,
      periodCode: `${runTag}-JAN-${TARGET_YEAR}`,
      payrollFrequency: PayrollFrequency.MONTHLY,
      startDate: new Date(`${TARGET_YEAR}-01-01T00:00:00.000Z`),
      endDate: new Date(`${TARGET_YEAR}-01-31T00:00:00.000Z`),
      paymentDate: new Date(`${TARGET_YEAR}-02-01T00:00:00.000Z`),
      month: 1,
      year: TARGET_YEAR,
      status: PayrollPeriodStatus.FINALIZED,
      processing: {
        processingStatus: PayrollProcessingStatus.COMPLETED,
        totalEligibleEmployees: PAYROLL_EMPLOYEES_PER_PERIOD,
        processedEmployees: PAYROLL_EMPLOYEES_PER_PERIOD,
        successfulEmployees: PAYROLL_EMPLOYEES_PER_PERIOD,
        failedEmployees: 0,
        skippedUpToDateEmployees: 0,
        recalculatedEmployees: 0,
        processingAttempts: 1,
      },
      createdBy: actorUserId,
      updatedBy: actorUserId,
    });
    const p2 = await payrollPeriodModel.create({
      _id: new Types.ObjectId(),
      periodName: `${runTag} Feb ${TARGET_YEAR}`,
      periodCode: `${runTag}-FEB-${TARGET_YEAR}`,
      payrollFrequency: PayrollFrequency.MONTHLY,
      startDate: new Date(`${TARGET_YEAR}-02-01T00:00:00.000Z`),
      endDate: new Date(`${TARGET_YEAR}-02-28T00:00:00.000Z`),
      paymentDate: new Date(`${TARGET_YEAR}-03-01T00:00:00.000Z`),
      month: 2,
      year: TARGET_YEAR,
      status: PayrollPeriodStatus.FINALIZED,
      processing: {
        processingStatus: PayrollProcessingStatus.COMPLETED,
        totalEligibleEmployees: PAYROLL_EMPLOYEES_PER_PERIOD,
        processedEmployees: PAYROLL_EMPLOYEES_PER_PERIOD,
        successfulEmployees: PAYROLL_EMPLOYEES_PER_PERIOD,
        failedEmployees: 0,
        skippedUpToDateEmployees: 0,
        recalculatedEmployees: 0,
        processingAttempts: 1,
      },
      createdBy: actorUserId,
      updatedBy: actorUserId,
    });
    periodIds.push(p1._id, p2._id);

    for (const period of [p1, p2]) {
      for (let start = 0; start < PAYROLL_EMPLOYEES_PER_PERIOD; start += 1000) {
        const size = Math.min(1000, PAYROLL_EMPLOYEES_PER_PERIOD - start);
        const docs = Array.from({ length: size }, (_, offset) => {
          const idx = start + offset;
          const empId = employeeIds[idx];
          const bId = branchIds[idx % branchIds.length];
          return {
            _id: new Types.ObjectId(),
            payrollPeriodId: period._id,
            employeeId: empId,
            branchId: bId,
            salaryAssignmentId: new Types.ObjectId(),
            salaryStructureId: new Types.ObjectId(),
            grossEarnings: Types.Decimal128.fromString('50000.00'),
            totalDeductions: Types.Decimal128.fromString('2000.00'),
            employerContributions: Types.Decimal128.fromString('1800.00'),
            netSalary: Types.Decimal128.fromString('48000.00'),
            status: PayrollRecordStatus.APPROVED,
            calculatedAt: now,
            calculationVersion: 1,
            approvedAt: now,
            approvedBy: actorUserId,
            deletedAt: null,
            createdBy: actorUserId,
            updatedBy: actorUserId,
            calculationSnapshot: {
              engineVersion: '1.0.0',
              calculatedAt: now,
              payrollPeriodId: period._id.toHexString(),
              periodCode: period.periodCode,
              periodName: period.periodName,
              payrollFrequency: PayrollFrequency.MONTHLY,
              startDate: period.startDate.toISOString().slice(0, 10),
              endDate: period.endDate.toISOString().slice(0, 10),
              month: period.month,
              year: period.year,
              employeeId: empId.toHexString(),
              employeeCode: `${runTag}-${String(idx + 1).padStart(5, '0')}`,
              employeeName: `BenchFirst${idx} BenchLast${idx}`,
              employmentStatus: EmploymentStatus.ACTIVE,
              salaryAssignmentId: new Types.ObjectId().toHexString(),
              salaryAssignmentVersion: 0,
              salaryAssignmentEffectiveFrom: '2024-01-01',
              salaryAssignmentEffectiveTo: null,
              salaryStructureId: new Types.ObjectId().toHexString(),
              salaryStructureCode: 'STD',
              salaryStructureName: 'Standard',
              salaryStructureVersion: 0,
              salaryBasis: 'GROSS',
              salaryFrequency: 'MONTHLY',
              currency: 'INR',
              roundingMode: PayrollRoundingMode.HALF_UP,
              roundingPrecision: 2,
              prorationPolicy: PayrollProrationPolicy.CALENDAR_DAYS,
              prorateFixedComponents: true,
              prorateDeductions: true,
              prorateEmployerContributions: true,
              negativeNetPayPolicy: NegativeNetPayPolicy.CLAMP_TO_ZERO,
              calendarDays: 30,
              tenureCalendarDays: 30,
              eligibleWorkingDays: 22,
              weeklyOffDays: 8,
              holidayDays: 0,
              presentDays: 22,
              halfDays: 0,
              paidLeaveDays: 0,
              unpaidLeaveDays: 0,
              unpaidLeaveLopDays: 0,
              attendanceAbsenceDays: 0,
              attendanceAbsenceLopDays: 0,
              halfDayDeductions: 0,
              totalLopDays: 0,
              pendingCancellationLeaveDays: 0,
              attendanceLeaveWarnings: [],
              leaveAttendanceMismatchDates: [],
              prorationDenominatorDays: 30,
              payableDays: 30,
              prorationApplied: false,
              prorationFactor: '1',
              executionOrder: [],
              earnings: [],
              deductions: [],
              employerContributions: [],
              grossEarnings: Types.Decimal128.fromString('50000.00'),
              totalDeductions: Types.Decimal128.fromString('2000.00'),
              employerContributionsTotal:
                Types.Decimal128.fromString('1800.00'),
              netSalary: Types.Decimal128.fromString('48000.00'),
              netPayClamped: false,
            },
          };
        });
        await recordModel.collection.insertMany(docs, { ordered: false });
      }
    }

    // Seed 400 LeaveRequests for December TARGET_YEAR
    const leaveDocs = Array.from({ length: 400 }, (_, idx) => ({
      _id: new Types.ObjectId(),
      employeeId: employeeIds[200 + idx],
      leaveTypeId,
      leaveTypeSnapshot: {
        name: `${runTag} Casual Leave`,
        code: `${runTag}_CL`,
        isPaid: true,
        allowHalfDay: true,
        deductWeekends: false,
        deductHolidays: false,
      },
      startDate: `${TARGET_YEAR}-12-10`,
      endDate: `${TARGET_YEAR}-12-12`,
      totalDays: 3,
      status: LeaveRequestStatus.APPROVED,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
    }));
    await leaveRequestModel.collection.insertMany(leaveDocs, {
      ordered: false,
    });

    // Seed 500 Attendance docs on TARGET_DATE
    const attDateUtc = new Date(`${TARGET_DATE}T00:00:00.000Z`);
    const attDocs = Array.from({ length: 500 }, (_, idx) => ({
      _id: new Types.ObjectId(),
      employeeId: employeeIds[200 + idx],
      attendanceDate: TARGET_DATE,
      date: attDateUtc,
      shiftId,
      shiftSnapshot: {
        name: shift.name,
        code: shift.code,
        startTime: '09:30',
        endTime: '18:30',
        gracePeriodMinutes: 30,
        minWorkMinutesForFullDay: 480,
        minWorkMinutesForHalfDay: 240,
        overtimeThresholdMinutes: 480,
      },
      status: AttendanceStatus.CHECKED_IN,
      workMode: WorkMode.OFFICE,
      deletedAt: null,
    }));
    await attendanceModel.collection.insertMany(attDocs, { ordered: false });
  });

  afterAll(async () => {
    try {
      if (connection) {
        assertTestDatabaseConnection(connection);
        await attendanceModel.deleteMany({
          attendanceDate: TARGET_DATE,
          employeeId: { $in: employeeIds },
        });
        await leaveRequestModel.deleteMany({
          employeeId: { $in: employeeIds },
        });
        await recordModel.deleteMany({ payrollPeriodId: { $in: periodIds } });
        await payrollPeriodModel.deleteMany({ _id: { $in: periodIds } });
        await invitationTokenModel.deleteMany({
          employeeId: { $in: employeeIds },
        });
        await employeeModel.deleteMany({ _id: { $in: employeeIds } });
        if (leaveTypeId) await leaveTypeModel.deleteMany({ _id: leaveTypeId });
        if (shiftId) await shiftModel.deleteMany({ _id: shiftId });
        if (desigId) await desigModel.deleteMany({ _id: desigId });
        if (deptIds.length > 0)
          await deptModel.deleteMany({ _id: { $in: deptIds } });
        if (branchIds.length > 0)
          await branchModel.deleteMany({ _id: { $in: branchIds } });
      }
    } finally {
      await moduleRef?.close();
    }
  });

  it('profiles 5,000-employee hotspots against crm_hrms_test', async () => {
    const empWiseUnfiltered = await measureMedianMs(3, () =>
      reportingRepository.aggregateEmployeeWise(periodIds, {
        page: 1,
        limit: 20,
      }),
    );
    expect(empWiseUnfiltered.result.total).toBeGreaterThanOrEqual(
      PAYROLL_EMPLOYEES_PER_PERIOD,
    );
    expect(empWiseUnfiltered.result.data).toHaveLength(20);

    const empWiseFiltered = await measureMedianMs(3, () =>
      reportingRepository.aggregateEmployeeWise(periodIds, {
        branchId: branchIds[0],
        page: 1,
        limit: 20,
      }),
    );
    expect(empWiseFiltered.result.data).toHaveLength(20);

    const deptWise = await measureMedianMs(3, () =>
      reportingRepository.aggregateDepartmentWise(periodIds),
    );
    expect(deptWise.result.length).toBeGreaterThanOrEqual(5);

    const branchWise = await measureMedianMs(3, () =>
      reportingRepository.aggregateBranchWise(periodIds),
    );
    expect(branchWise.result.length).toBeGreaterThanOrEqual(5);

    const onboardingSummary = await measureMedianMs(3, () =>
      employeeRepository.getOnboardingOverviewSummary(new Date()),
    );
    expect(onboardingSummary.result.completed).toBeGreaterThanOrEqual(4850);
    expect(onboardingSummary.result.awaitingHrApproval).toBeGreaterThanOrEqual(
      30,
    );
    expect(onboardingSummary.result.inProgress).toBeGreaterThanOrEqual(40);
    expect(onboardingSummary.result.pendingInvite).toBeGreaterThanOrEqual(30);

    const todayOrgSummary = await measureMedianMs(3, () =>
      attendanceService.getTodayOrgAttendanceSummary(
        TARGET_DATE,
        new Date(`${TARGET_DATE}T05:30:00.000Z`),
      ),
    );
    expect(todayOrgSummary.result.currentlyCheckedIn).toBeGreaterThanOrEqual(
      500,
    );

    // Sub-step breakdown for getTodayOrgAttendanceSummary
    const fullEligibleTimed = await measureMedianMs(3, () =>
      employeeRepository.findEligibleForFinalization(),
    );
    const projEligibleTimed = await measureMedianMs(3, () =>
      employeeRepository.findEligibleForTodaySummary(),
    );
    const dailyStatusesTimed = await measureMedianMs(3, async () =>
      attendanceModel
        .find({ attendanceDate: { $in: [TARGET_DATE] }, deletedAt: null })
        .select('employeeId attendanceDate status isLate')
        .lean()
        .exec(),
    );

    const orgCalendar = await measureMedianMs(3, () =>
      leavesService.getOrganizationCalendar({
        startDate: `${TARGET_YEAR}-12-01`,
        endDate: `${TARGET_YEAR}-12-31`,
      }),
    );
    expect(orgCalendar.result.leaves.length).toBeGreaterThanOrEqual(400);

    const calFindOnlyTimed = await measureMedianMs(3, async () =>
      leaveRequestModel
        .find({
          startDate: { $lte: `${TARGET_YEAR}-12-31` },
          endDate: { $gte: `${TARGET_YEAR}-12-01` },
          status: {
            $in: [
              LeaveRequestStatus.PENDING,
              LeaveRequestStatus.APPROVED,
              LeaveRequestStatus.CANCELLATION_REQUESTED,
            ],
          },
          deletedAt: null,
        })
        .sort({ startDate: 1 })
        .limit(5000)
        .lean()
        .exec(),
    );
    const calEmpIds = Array.from(
      new Set(calFindOnlyTimed.result.map((r) => r.employeeId)),
    );
    const calEmpSummariesTimed = await measureMedianMs(3, () =>
      employeeRepository.findSummariesByIds(calEmpIds),
    );

    // Payload byte check on eligible employees (full doc vs projected summary)
    const eligibleFull = fullEligibleTimed.result;
    const eligibleProjected = projEligibleTimed.result;
    const fullBytes = Buffer.byteLength(JSON.stringify(eligibleFull), 'utf8');
    const projectedBytes = Buffer.byteLength(
      JSON.stringify(eligibleProjected),
      'utf8',
    );
    expect(eligibleProjected.length).toBe(eligibleFull.length);
    expect(projectedBytes).toBeLessThan(fullBytes);

    const csvReportProbe = await measureMedianMs(1, () =>
      reportsService.getEmployeeWiseReport({
        year: TARGET_YEAR,
        page: 1,
        limit: 20,
      }),
    );
    expect(csvReportProbe.result.data).toHaveLength(20);

    // Read-only explain('executionStats') verification of Batch 4 hot-path indexes
    type ExplainStageNode = {
      stage?: string;
      indexName?: string;
      inputStage?: ExplainStageNode;
      inputStages?: ExplainStageNode[];
    };
    const extractExplainSummary = (rawExplain: unknown) => {
      const exp = rawExplain as {
        queryPlanner?: { winningPlan?: ExplainStageNode };
        executionStats?: {
          nReturned?: number;
          totalKeysExamined?: number;
          totalDocsExamined?: number;
          executionTimeMillis?: number;
        };
      };
      const stageNames: string[] = [];
      const indexNames = new Set<string>();
      const walk = (node?: ExplainStageNode) => {
        if (!node) return;
        if (node.stage) stageNames.push(node.stage);
        if (node.indexName) indexNames.add(node.indexName);
        if (node.inputStage) walk(node.inputStage);
        if (Array.isArray(node.inputStages)) {
          for (const child of node.inputStages) walk(child);
        }
      };
      walk(exp.queryPlanner?.winningPlan);
      return {
        stages: stageNames,
        indexes: Array.from(indexNames),
        usedIndexScan: stageNames.includes('IXSCAN'),
        usedCollectionScan: stageNames.includes('COLLSCAN'),
        nReturned: exp.executionStats?.nReturned ?? null,
        totalKeysExamined: exp.executionStats?.totalKeysExamined ?? null,
        totalDocsExamined: exp.executionStats?.totalDocsExamined ?? null,
        executionTimeMillis: exp.executionStats?.executionTimeMillis ?? null,
      };
    };

    const [
      eligibleSummaryExplainRaw,
      onboardingSummaryExplainRaw,
      invitePendingExplainRaw,
      attendanceTodayExplainRaw,
      payrollPeriodExplainRaw,
      leaveCalendarExplainRaw,
      empIndexes,
      tokenIndexes,
      attIndexes,
      payrollIndexes,
    ] = await Promise.all([
      employeeModel
        .find({
          deletedAt: null,
          employmentStatus: {
            $in: [
              EmploymentStatus.ACTIVE,
              EmploymentStatus.PROBATION,
              EmploymentStatus.NOTICE_PERIOD,
            ],
          },
        })
        .select(
          '_id branchId shiftId employmentStatus dateOfJoining lastWorkingDate terminationDate resignationDate',
        )
        .explain('executionStats'),
      employeeModel
        .find({
          deletedAt: null,
          onboardingStatus: {
            $in: [OnboardingStatus.PENDING_INVITE, OnboardingStatus.INVITED],
          },
        })
        .select('_id onboardingStatus')
        .explain('executionStats'),
      invitationTokenModel
        .find({
          employeeId: { $in: employeeIds.slice(0, 80) },
          status: InvitationTokenStatus.PENDING,
          expiresAt: { $gt: new Date() },
        })
        .explain('executionStats'),
      attendanceModel
        .find({ attendanceDate: { $in: [TARGET_DATE] }, deletedAt: null })
        .select('employeeId attendanceDate status isLate')
        .explain('executionStats'),
      recordModel
        .find({ payrollPeriodId: { $in: periodIds }, deletedAt: null })
        .select('employeeId branchId netSalary')
        .explain('executionStats'),
      leaveRequestModel
        .find({
          startDate: { $lte: `${TARGET_YEAR}-12-31` },
          endDate: { $gte: `${TARGET_YEAR}-12-01` },
          status: {
            $in: [
              LeaveRequestStatus.PENDING,
              LeaveRequestStatus.APPROVED,
              LeaveRequestStatus.CANCELLATION_REQUESTED,
            ],
          },
          deletedAt: null,
        })
        .sort({ startDate: 1 })
        .limit(5000)
        .explain('executionStats'),
      employeeModel.collection.listIndexes().toArray(),
      invitationTokenModel.collection.listIndexes().toArray(),
      attendanceModel.collection.listIndexes().toArray(),
      recordModel.collection.listIndexes().toArray(),
    ]);

    const explainPlans = {
      eligibleEmployeesForTodaySummary: extractExplainSummary(
        eligibleSummaryExplainRaw,
      ),
      onboardingPendingInviteFilter: extractExplainSummary(
        onboardingSummaryExplainRaw,
      ),
      invitationTokenPendingLookup: extractExplainSummary(
        invitePendingExplainRaw,
      ),
      attendanceDailyStatuses: extractExplainSummary(attendanceTodayExplainRaw),
      payrollRecordsByPeriod: extractExplainSummary(payrollPeriodExplainRaw),
      leaveCalendarRange: extractExplainSummary(leaveCalendarExplainRaw),
    };

    expect(explainPlans.eligibleEmployeesForTodaySummary.usedIndexScan).toBe(
      true,
    );
    expect(
      explainPlans.eligibleEmployeesForTodaySummary.usedCollectionScan,
    ).toBe(false);
    expect(explainPlans.onboardingPendingInviteFilter.usedIndexScan).toBe(true);
    expect(explainPlans.onboardingPendingInviteFilter.usedCollectionScan).toBe(
      false,
    );
    expect(explainPlans.invitationTokenPendingLookup.usedIndexScan).toBe(true);
    expect(explainPlans.attendanceDailyStatuses.usedIndexScan).toBe(true);
    expect(explainPlans.attendanceDailyStatuses.usedCollectionScan).toBe(false);
    expect(explainPlans.payrollRecordsByPeriod.usedIndexScan).toBe(true);
    expect(explainPlans.payrollRecordsByPeriod.usedCollectionScan).toBe(false);

    console.info(
      JSON.stringify({
        workstreamEBenchmark: runTag,
        dataset: {
          employees: EMPLOYEE_COUNT,
          invitationTokens: 200,
          payrollPeriods: periodIds.length,
          payrollRecords: PAYROLL_EMPLOYEES_PER_PERIOD * periodIds.length,
          leaveRequests: 400,
          attendanceRecordsToday: 500,
        },
        timingsMs: {
          aggregateEmployeeWiseUnfiltered: empWiseUnfiltered.medianMs,
          aggregateEmployeeWiseBranchFiltered: empWiseFiltered.medianMs,
          aggregateDepartmentWise: deptWise.medianMs,
          aggregateBranchWise: branchWise.medianMs,
          getOnboardingOverviewSummary: onboardingSummary.medianMs,
          getTodayOrgAttendanceSummary: todayOrgSummary.medianMs,
          findEligibleForFinalizationOnly: fullEligibleTimed.medianMs,
          findEligibleForTodaySummaryOnly: projEligibleTimed.medianMs,
          attendanceDailyStatusesOnly: dailyStatusesTimed.medianMs,
          getOrganizationCalendarUnfiltered: orgCalendar.medianMs,
          calendarFindOnly: calFindOnlyTimed.medianMs,
          calendarEmpSummariesOnly: calEmpSummariesTimed.medianMs,
        },
        explainPlans,
        collectionIndexNames: {
          employees: (empIndexes as Array<{ name?: string }>).map(
            (i) => i.name,
          ),
          invitation_tokens: (tokenIndexes as Array<{ name?: string }>).map(
            (i) => i.name,
          ),
          attendances: (attIndexes as Array<{ name?: string }>).map(
            (i) => i.name,
          ),
          payroll_records: (payrollIndexes as Array<{ name?: string }>).map(
            (i) => i.name,
          ),
        },
        eligibleEmployeesCount: eligibleFull.length,
        eligibleEmployeesFullJsonBytes: fullBytes,
        eligibleEmployeesProjectedJsonBytes: projectedBytes,
      }),
    );
  });
});
