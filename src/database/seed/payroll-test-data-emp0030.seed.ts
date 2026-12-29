import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import * as path from 'path';
import { AppModule } from '../../app.module';
import { AttendanceService } from '../../modules/attendance/services/attendance.service';
import { ShiftService } from '../../modules/attendance/services/shift.service';
import { WorkMode } from '../../modules/attendance/constants/attendance.constant';
import { Attendance } from '../../modules/attendance/schemas/attendance.schema';
import { AttendanceCalculationUtil } from '../../modules/attendance/utils/attendance-calculation.util';
import { AuthorizationService } from '../../modules/authorization/authorization.service';
import { Branch } from '../../modules/branches/schemas/branch.schema';
import { Department } from '../../modules/departments/schemas/department.schema';
import { EmployeeSalaryRepository } from '../../modules/employee-salaries/repositories/employee-salary.repository';
import { Employee } from '../../modules/employees/schemas/employee.schema';
import { evaluateEmployeePayrollPeriodEligibility } from '../../modules/employees/utils/payroll-eligibility.util';
import { LeaveRequestStatus } from '../../modules/leaves/constants/leaves.constant';
import { HolidayRepository } from '../../modules/leaves/repositories/holiday.repository';
import { LeaveBalanceRepository } from '../../modules/leaves/repositories/leave-balance.repository';
import { LeaveRequestRepository } from '../../modules/leaves/repositories/leave-request.repository';
import {
  LeaveTypeLean,
  LeaveTypeRepository,
} from '../../modules/leaves/repositories/leave-type.repository';
import { LeaveBalance } from '../../modules/leaves/schemas/leave-balance.schema';
import { LeaveRequest } from '../../modules/leaves/schemas/leave-request.schema';
import { LeaveTransaction } from '../../modules/leaves/schemas/leave-transaction.schema';
import { LeavesService } from '../../modules/leaves/services/leaves.service';
import { PayrollRecord } from '../../modules/payroll-calculations/schemas/payroll-record.schema';
import { PayrollRecordRepository } from '../../modules/payroll-calculations/repositories/payroll-record.repository';
import { PayrollCalculationService } from '../../modules/payroll-calculations/services/payroll-calculation.service';
import { PayrollProcessingService } from '../../modules/payroll-calculations/services/payroll-processing.service';
import { PayrollReviewService } from '../../modules/payroll-calculations/services/payroll-review.service';
import { PayrollPeriodStatus } from '../../modules/payroll-periods/constants/payroll-period.constant';
import { PayrollPeriodRepository } from '../../modules/payroll-periods/repositories/payroll-period.repository';
import { PayrollAttendanceSummaryService } from '../../modules/payroll-periods/services/payroll-attendance-summary.service';
import { PayrollLeaveAttendanceResolverService } from '../../modules/payroll-periods/services/payroll-leave-attendance-resolver.service';
import { PayrollPeriodsService } from '../../modules/payroll-periods/services/payroll-periods.service';
import { Payslip } from '../../modules/payslips/schemas/payslip.schema';
import { PayslipRepository } from '../../modules/payslips/repositories/payslip.repository';
import { PayslipsService } from '../../modules/payslips/services/payslips.service';
import { PermissionKeys } from '../../modules/permissions/constants/permission.constant';
import { Role } from '../../modules/roles/schemas/role.schema';
import { UserStatus } from '../../modules/users/constants/user-status.constant';
import { User } from '../../modules/users/schemas/user.schema';
import { WeeklyOffService } from '../../modules/work-schedules/services/weekly-off.service';
import {
  appendUniqueId,
  applyAndApproveChunkWithManifest,
  assertSafeSeedEnvironment,
  createEmptyManifest,
  DateChunk,
  deleteManifestFile,
  EMP0030_TEST_MARKER,
  enumerateCalendarDates,
  executeManifestCleanup,
  getManifestFilePath,
  loadManifest,
  parseSeedCliArgs,
  PayrollSeedManifest,
  planScenarioDates,
  saveManifest,
  TARGET_EMPLOYEE_CODE,
  TARGET_PERIOD_CODE,
  TARGET_PERIOD_END,
  TARGET_PERIOD_START,
  TARGET_YEAR,
} from './payroll-test-data-emp0030.helpers';
import { assertPreBootstrapDevSeedSafety } from './payroll-dev-seed-guard';

interface RunCounters {
  createdAttendance: number;
  skippedAttendance: number;
  failedAttendance: number;
  createdLeaveRequests: number;
  skippedLeaveRequests: number;
  failedLeaveRequests: number;
  allocatedBalances: number;
  skippedBalances: number;
  payrollCalculationsAttempted: number;
  payrollCalculationsSucceeded: number;
  payrollCalculationsBlocked: number;
}

function getRepoRootDir(): string {
  // Works from both src/database/seed and dist/database/seed
  return path.resolve(__dirname, '..', '..', '..');
}

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return JSON.stringify(err);
}

function selectLeaveType(params: {
  leaveTypes: LeaveTypeLean[];
  isPaid: boolean;
  employmentStatus: string;
  preferredCodes: string[];
}): LeaveTypeLean | null {
  const { leaveTypes, isPaid, employmentStatus, preferredCodes } = params;
  const eligible = leaveTypes.filter(
    (lt) =>
      lt.isActive &&
      lt.isPaid === isPaid &&
      (!lt.applicableEmploymentStatuses?.length ||
        lt.applicableEmploymentStatuses.includes(employmentStatus as never)),
  );
  if (eligible.length === 0) return null;

  for (const code of preferredCodes) {
    const match = eligible.find(
      (lt) => lt.code.trim().toUpperCase() === code.toUpperCase(),
    );
    if (match) return match;
  }
  return eligible[0];
}

async function resolveAuthorizedActor(params: {
  userModel: Model<User>;
  roleModel: Model<Role>;
  authorizationService: AuthorizationService;
  excludedUserId: Types.ObjectId | null;
  actorEmail?: string;
}): Promise<{
  userId: Types.ObjectId;
  roleIds: Types.ObjectId[];
  email: string;
}> {
  const {
    userModel,
    roleModel,
    authorizationService,
    excludedUserId,
    actorEmail,
  } = params;

  const requiredPermissions = [
    PermissionKeys.ATTENDANCE_EDIT,
    PermissionKeys.LEAVE_BALANCES_ALLOCATE,
    PermissionKeys.LEAVES_APPROVE,
    PermissionKeys.PAYROLL_PERIODS_VIEW,
    PermissionKeys.PAYROLL_PERIODS_EDIT,
    PermissionKeys.PAYROLL_PERIODS_APPROVE,
    PermissionKeys.PAYSLIPS_CREATE,
  ];

  if (actorEmail) {
    const user = await userModel
      .findOne({
        email: actorEmail.toLowerCase(),
        deletedAt: null,
        status: UserStatus.ACTIVE,
      })
      .lean()
      .exec();
    if (!user) {
      throw new Error(
        `Specified actor email '${actorEmail}' was not found or inactive.`,
      );
    }
    if (excludedUserId && user._id.equals(excludedUserId)) {
      throw new Error(
        `Actor '${actorEmail}' cannot be the target employee's own user (self-approval is blocked).`,
      );
    }
    const allowed = await authorizationService.hasPermissions(
      user.roleIds,
      requiredPermissions,
    );
    if (!allowed) {
      throw new Error(
        `Actor '${actorEmail}' lacks one or more required HR/Admin permissions (${requiredPermissions.join(', ')}).`,
      );
    }
    return { userId: user._id, roleIds: user.roleIds, email: user.email };
  }

  const candidateRoles = await roleModel
    .find({
      deletedAt: null,
      isActive: true,
      key: { $in: ['super-admin', 'hr-manager', 'admin'] },
    })
    .lean()
    .exec();

  const candidateRoleIds = candidateRoles.map((r) => r._id);
  const candidateUsers = await userModel
    .find({
      deletedAt: null,
      status: UserStatus.ACTIVE,
      ...(candidateRoleIds.length > 0
        ? { roleIds: { $in: candidateRoleIds } }
        : {}),
    })
    .lean()
    .exec();

  for (const user of candidateUsers) {
    if (excludedUserId && user._id.equals(excludedUserId)) {
      continue;
    }
    const allowed = await authorizationService.hasPermissions(
      user.roleIds,
      requiredPermissions,
    );
    if (allowed) {
      return { userId: user._id, roleIds: user.roleIds, email: user.email };
    }
  }

  throw new Error(
    `Could not locate an active non-target HR/SuperAdmin user with required permissions (${requiredPermissions.join(', ')}). Pass --actor-email=<email> to specify one explicitly.`,
  );
}

async function runCleanup(params: {
  logger: Logger;
  connection: Connection;
  manifestPath: string;
  manifest: PayrollSeedManifest | null;
  attendanceModel: Model<Attendance>;
  leaveRequestModel: Model<LeaveRequest>;
  leaveTransactionModel: Model<LeaveTransaction>;
  leaveBalanceModel: Model<LeaveBalance>;
  payrollRecordModel: Model<PayrollRecord>;
  payslipModel: Model<Payslip>;
  payrollPeriodRepository: PayrollPeriodRepository;
}): Promise<void> {
  const {
    logger,
    connection,
    manifestPath,
    manifest,
    attendanceModel,
    leaveRequestModel,
    leaveTransactionModel,
    leaveBalanceModel,
    payrollRecordModel,
    payslipModel,
    payrollPeriodRepository,
  } = params;

  if (!manifest) {
    logger.log(`No manifest found at ${manifestPath}. Nothing to clean up.`);
    return;
  }

  if (
    manifest.createdPayslipIds.length > 0 ||
    manifest.createdPayrollRecordIds.length > 0
  ) {
    const period = await payrollPeriodRepository.findById(
      new Types.ObjectId(manifest.periodId),
    );
    if (period?.status === PayrollPeriodStatus.FINALIZED) {
      throw new Error(
        `Refusing cleanup of finalized payroll period '${period.periodCode}'. Finalized payroll records/payslips are immutable.`,
      );
    }
  }

  const session = await connection.startSession();
  try {
    const counts = await executeManifestCleanup<ClientSession, Types.ObjectId>({
      manifest,
      toObjectId: (id) => new Types.ObjectId(id),
      runInTransaction: async (fn) => {
        await session.withTransaction(fn);
      },
      deletePayslipsByIds: (ids, s) =>
        payslipModel.deleteMany({ _id: { $in: ids } }, { session: s }),
      deletePayrollRecordsByIds: (ids, s) =>
        payrollRecordModel.deleteMany({ _id: { $in: ids } }, { session: s }),
      deleteAttendanceByIds: (ids, s) =>
        attendanceModel.deleteMany({ _id: { $in: ids } }, { session: s }),
      deleteLeaveTransactionsByIds: (ids, s) =>
        leaveTransactionModel.deleteMany({ _id: { $in: ids } }, { session: s }),
      deleteLeaveRequestsByIds: (ids, s) =>
        leaveRequestModel.deleteMany({ _id: { $in: ids } }, { session: s }),
      deleteLeaveBalanceById: (id, s) =>
        leaveBalanceModel.deleteOne({ _id: id }, { session: s }),
      restoreLeaveBalanceById: (id, inc, s) =>
        leaveBalanceModel.updateOne(
          { _id: id, deletedAt: null },
          { $inc: inc },
          { session: s },
        ),
      removeManifestFile: () => deleteManifestFile(manifestPath),
    });
    logger.log('=== SAFE CLEANUP COMPLETE ===');
    logger.log(JSON.stringify(counts, null, 2));
  } finally {
    await session.endSession();
  }
}

async function bootstrap(): Promise<void> {
  const logger = new Logger('Emp0030PayrollSeed');
  const options = parseSeedCliArgs(process.argv.slice(2));
  assertPreBootstrapDevSeedSafety({
    mode: options.mode,
    confirmed: options.confirmed,
    nodeEnv: process.env.NODE_ENV,
    cwd: getRepoRootDir(),
    processEnv: process.env,
  });
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['log', 'warn', 'error'],
  });

  try {
    const connection = app.get<Connection>(getConnectionToken());
    const databaseName = connection.db?.databaseName ?? '';
    assertSafeSeedEnvironment({
      nodeEnv: process.env.NODE_ENV,
      databaseName,
      mongodbUri: process.env.MONGODB_URI,
      options,
    });

    const manifestPath = getManifestFilePath(getRepoRootDir(), databaseName);

    const employeeModel = app.get<Model<Employee>>(
      getModelToken(Employee.name),
    );
    const branchModel = app.get<Model<Branch>>(getModelToken(Branch.name));
    const departmentModel = app.get<Model<Department>>(
      getModelToken(Department.name),
    );
    const userModel = app.get<Model<User>>(getModelToken(User.name));
    const roleModel = app.get<Model<Role>>(getModelToken(Role.name));
    const attendanceModel = app.get<Model<Attendance>>(
      getModelToken(Attendance.name),
    );
    const leaveRequestModel = app.get<Model<LeaveRequest>>(
      getModelToken(LeaveRequest.name),
    );
    const leaveTransactionModel = app.get<Model<LeaveTransaction>>(
      getModelToken(LeaveTransaction.name),
    );
    const leaveBalanceModel = app.get<Model<LeaveBalance>>(
      getModelToken(LeaveBalance.name),
    );
    const payrollRecordModel = app.get<Model<PayrollRecord>>(
      getModelToken(PayrollRecord.name),
    );
    const payslipModel = app.get<Model<Payslip>>(getModelToken(Payslip.name));

    const authorizationService = app.get(AuthorizationService);
    const attendanceService = app.get(AttendanceService);
    const shiftService = app.get(ShiftService);
    const leavesService = app.get(LeavesService);
    const weeklyOffService = app.get(WeeklyOffService);

    const leaveTypeRepository = app.get(LeaveTypeRepository);
    const leaveBalanceRepository = app.get(LeaveBalanceRepository);
    const leaveRequestRepository = app.get(LeaveRequestRepository);
    const holidayRepository = app.get(HolidayRepository);
    const employeeSalaryRepository = app.get(EmployeeSalaryRepository);
    const payrollPeriodRepository = app.get(PayrollPeriodRepository);
    const payrollRecordRepository = app.get(PayrollRecordRepository);
    const payslipRepository = app.get(PayslipRepository);

    const payrollPeriodsService = app.get(PayrollPeriodsService);
    const payrollAttendanceSummaryService = app.get(
      PayrollAttendanceSummaryService,
    );
    const payrollLeaveAttendanceResolver = app.get(
      PayrollLeaveAttendanceResolverService,
    );
    const payrollCalculationService = app.get(PayrollCalculationService);
    const payrollProcessingService = app.get(PayrollProcessingService);
    const payrollReviewService = app.get(PayrollReviewService);
    const payslipsService = app.get(PayslipsService);

    if (options.mode === 'cleanup') {
      const existingManifest = loadManifest(manifestPath);
      await runCleanup({
        logger,
        connection,
        manifestPath,
        manifest: existingManifest,
        attendanceModel,
        leaveRequestModel,
        leaveTransactionModel,
        leaveBalanceModel,
        payrollRecordModel,
        payslipModel,
        payrollPeriodRepository,
      });
      await app.close();
      process.exit(0);
    }

    // 1. Resolve Employee EMP-0030 uniquely
    const matchingEmployees = await employeeModel
      .find({ employeeCode: TARGET_EMPLOYEE_CODE, deletedAt: null })
      .lean()
      .exec();

    if (matchingEmployees.length === 0) {
      throw new Error(
        `Employee with employeeCode '${TARGET_EMPLOYEE_CODE}' not found in '${databaseName}'. Aborting.`,
      );
    }
    if (matchingEmployees.length > 1) {
      throw new Error(
        `Multiple employees found for employeeCode '${TARGET_EMPLOYEE_CODE}' (${matchingEmployees.length}). Aborting.`,
      );
    }

    const employee = matchingEmployees[0];
    if (!employee.userId) {
      throw new Error(
        `Employee '${TARGET_EMPLOYEE_CODE}' has no linked userId. LeavesService.applyLeave requires a linked user.`,
      );
    }

    const period = await payrollPeriodRepository.findByCode(TARGET_PERIOD_CODE);
    if (!period) {
      throw new Error(
        `Payroll period '${TARGET_PERIOD_CODE}' was not found in '${databaseName}'.`,
      );
    }

    const [
      branch,
      department,
      shift,
      salaryAssignments,
      balances2026,
      activeLeaveTypes,
      holidays,
    ] = await Promise.all([
      branchModel.findById(employee.branchId).lean().exec(),
      departmentModel.findById(employee.departmentId).lean().exec(),
      shiftService.resolveShift(employee.shiftId, null, {
        employeeId: employee._id,
        attendanceDate: TARGET_PERIOD_START,
      }),
      employeeSalaryRepository.findAllByEmployeeId(employee._id),
      leaveBalanceRepository.findAllByEmployeeAndYear(
        employee._id,
        TARGET_YEAR,
      ),
      leaveTypeRepository.findAllActive(),
      holidayRepository.findApplicableHolidays(
        TARGET_PERIOD_START,
        TARGET_PERIOD_END,
        employee.branchId,
      ),
    ]);

    const branchTimezone = branch?.timezone?.trim() || 'Asia/Kolkata';
    const joiningDateStr = AttendanceCalculationUtil.getAttendanceDateString(
      employee.dateOfJoining,
      branchTimezone,
    );

    const tenureEligibility = evaluateEmployeePayrollPeriodEligibility(
      employee,
      TARGET_PERIOD_START,
      TARGET_PERIOD_END,
      branchTimezone,
    );
    if (!tenureEligibility.eligible) {
      throw new Error(
        `Employee '${TARGET_EMPLOYEE_CODE}' is not eligible for '${TARGET_PERIOD_CODE}': ${tenureEligibility.reason}`,
      );
    }

    const actor = await resolveAuthorizedActor({
      userModel,
      roleModel,
      authorizationService,
      excludedUserId: employee.userId,
      actorEmail: options.actorEmail,
    });

    const paidLeaveType = selectLeaveType({
      leaveTypes: activeLeaveTypes,
      isPaid: true,
      employmentStatus: employee.employmentStatus,
      preferredCodes: ['CL', 'PL', 'SL', 'EL'],
    });
    const unpaidLeaveType = selectLeaveType({
      leaveTypes: activeLeaveTypes,
      isPaid: false,
      employmentStatus: employee.employmentStatus,
      preferredCodes: ['LWP', 'LOP', 'UL'],
    });

    if (!paidLeaveType) {
      throw new Error(
        `No active paid leave type is applicable for status '${employee.employmentStatus}'.`,
      );
    }
    if (!unpaidLeaveType) {
      throw new Error(
        `No active unpaid leave type is applicable for status '${employee.employmentStatus}'.`,
      );
    }

    // Resolve weekly offs across Dec 1..31 via WeeklyOffService (no hardcoded weekends)
    const weeklyOffDates = await weeklyOffService.getWeeklyOffDatesForRange(
      TARGET_PERIOD_START,
      TARGET_PERIOD_END,
      employee.branchId,
    );
    const weeklyOffSampleConfig = await weeklyOffService.getEffectiveConfig(
      joiningDateStr,
      employee.branchId,
    );
    const holidayDates = new Set(holidays.map((h) => h.date));

    const existingAttendances = await attendanceModel
      .find({
        employeeId: employee._id,
        attendanceDate: {
          $gte: TARGET_PERIOD_START,
          $lte: TARGET_PERIOD_END,
        },
        deletedAt: null,
      })
      .lean()
      .exec();

    const existingLeaves =
      await leaveRequestRepository.findOverlappingForEmployees(
        [employee._id],
        TARGET_PERIOD_START,
        TARGET_PERIOD_END,
        [
          LeaveRequestStatus.PENDING,
          LeaveRequestStatus.APPROVED,
          LeaveRequestStatus.CANCELLATION_REQUESTED,
        ],
      );

    const existingAttendanceDates = new Set(
      existingAttendances.map((a) => a.attendanceDate),
    );
    const existingLeaveDates = new Set<string>();
    for (const leave of existingLeaves) {
      const excluded = new Set(leave.excludedDates ?? []);
      for (const dStr of enumerateCalendarDates(
        leave.startDate,
        leave.endDate,
      )) {
        if (
          !excluded.has(dStr) &&
          !weeklyOffDates.has(dStr) &&
          !holidayDates.has(dStr)
        ) {
          existingLeaveDates.add(dStr);
        }
      }
    }

    const plan = planScenarioDates({
      joiningDateStr,
      exitDateStr: tenureEligibility.effectiveExitDateStr,
      weeklyOffDates,
      holidayDates,
      existingAttendanceDates,
      existingLeaveDates,
      paidMaxConsecutiveDays: paidLeaveType.maxConsecutiveDays,
      unpaidMaxConsecutiveDays: unpaidLeaveType.maxConsecutiveDays,
    });

    logger.log('=== VERIFIED TARGET CONTEXT ===');
    logger.log(
      JSON.stringify(
        {
          databaseName,
          mode: options.mode,
          actorEmail: actor.email,
          employee: {
            id: employee._id.toHexString(),
            employeeCode: employee.employeeCode,
            name: `${employee.firstName} ${employee.lastName}`,
            employmentStatus: employee.employmentStatus,
            dateOfJoining: joiningDateStr,
            branch: branch?.name ?? employee.branchId.toHexString(),
            branchTimezone,
            department: department?.name ?? employee.departmentId.toHexString(),
            shift: `${shift.name} (${shift.code}, ${shift.startTime}-${shift.endTime})`,
          },
          salaryAssignments: salaryAssignments.map((s) => ({
            id: s._id.toHexString(),
            status: s.status,
            effectiveFrom: s.effectiveFrom.toISOString().slice(0, 10),
            effectiveTo: s.effectiveTo
              ? s.effectiveTo.toISOString().slice(0, 10)
              : null,
            salaryAmount: s.salaryAmount,
          })),
          balances2026: balances2026.map((b) => ({
            leaveTypeId: b.leaveTypeId.toHexString(),
            allocatedDays: b.allocatedDays,
            usedDays: b.usedDays,
            pendingDays: b.pendingDays,
            availableBalance: b.availableBalance,
          })),
          weeklyOffPolicy: {
            source: weeklyOffSampleConfig.source,
            configName:
              weeklyOffSampleConfig.configuration?.name ??
              'System Default (Every Sunday)',
            decemberWeeklyOffDates: Array.from(weeklyOffDates).sort(),
          },
          holidaysDecember: holidays.map((h) => ({
            date: h.date,
            name: h.name,
          })),
          leaveTypesSelected: {
            paid: {
              id: paidLeaveType._id.toHexString(),
              code: paidLeaveType.code,
              name: paidLeaveType.name,
            },
            unpaid: {
              id: unpaidLeaveType._id.toHexString(),
              code: unpaidLeaveType.code,
              name: unpaidLeaveType.name,
            },
          },
          payrollPeriod: {
            id: period._id.toHexString(),
            periodCode: period.periodCode,
            status: period.status,
            startDate: period.startDate.toISOString().slice(0, 10),
            endDate: period.endDate.toISOString().slice(0, 10),
          },
          plan,
        },
        null,
        2,
      ),
    );

    if (options.mode === 'dry-run') {
      logger.log('Dry-run complete. No documents were modified.');
      await app.close();
      process.exit(0);
    }

    const manifest =
      loadManifest(manifestPath) ??
      createEmptyManifest({
        databaseName,
        employeeId: employee._id.toHexString(),
        periodId: period._id.toHexString(),
      });

    const counters: RunCounters = {
      createdAttendance: 0,
      skippedAttendance:
        plan.preJoiningSkipped.length +
        plan.weeklyOffOrHolidaySkipped.length +
        plan.existingAttendanceSkipped.length,
      failedAttendance: 0,
      createdLeaveRequests: 0,
      skippedLeaveRequests: plan.existingLeaveSkipped.length > 0 ? 1 : 0,
      failedLeaveRequests: 0,
      allocatedBalances: 0,
      skippedBalances: 0,
      payrollCalculationsAttempted: 0,
      payrollCalculationsSucceeded: 0,
      payrollCalculationsBlocked: 0,
    };

    const clientMeta = {
      ipAddress: '127.0.0.1',
      userAgent: 'Emp0030PayrollSeedScript/1.0',
    };

    // 2. Create missing PRESENT attendance records (Dec 1-12 and Dec 27-31)
    for (const dateStr of plan.presentAttendanceToCreate) {
      try {
        const res = await attendanceService.recordManualAttendance(
          actor.userId,
          {
            employeeId: employee._id.toHexString(),
            attendanceDate: dateStr,
            checkInTime: shift.startTime,
            checkOutTime: shift.endTime,
            workMode: WorkMode.OFFICE,
            notes: EMP0030_TEST_MARKER,
          },
          clientMeta,
        );
        appendUniqueId(manifest.createdAttendanceIds, res.id);
        counters.createdAttendance++;
      } catch (err: unknown) {
        counters.failedAttendance++;
        logger.error(
          `Failed creating PRESENT attendance for ${dateStr}: ${extractErrorMessage(err)}`,
        );
      }
      saveManifest(manifestPath, manifest);
    }

    // Helper to ensure leave balance and apply+approve leave chunks
    const applyAndApproveChunks = async (params: {
      leaveType: LeaveTypeLean;
      chunks: DateChunk[];
      label: string;
    }) => {
      const { leaveType, chunks, label } = params;
      if (chunks.length === 0) return;

      const totalDaysNeeded = chunks.reduce((s, c) => s + c.dates.length, 0);
      let balance = await leaveBalanceRepository.findByEmployeeTypeYear(
        employee._id,
        leaveType._id,
        TARGET_YEAR,
      );

      if (!balance) {
        const allocTxsBefore = await leaveTransactionModel
          .find({
            employeeId: employee._id,
            leaveTypeId: leaveType._id,
            year: TARGET_YEAR,
          })
          .select('_id')
          .lean()
          .exec();
        const beforeTxIds = new Set(
          allocTxsBefore.map((t) => t._id.toHexString()),
        );

        const [createdBal] = await leavesService.allocateLeave(
          actor.userId,
          {
            employeeId: employee._id.toHexString(),
            leaveTypeId: leaveType._id.toHexString(),
            year: TARGET_YEAR,
            days: leaveType.annualAllocation,
          },
          clientMeta,
        );
        balance = createdBal;
        counters.allocatedBalances++;

        const allocTxsAfter = await leaveTransactionModel
          .find({
            employeeId: employee._id,
            leaveTypeId: leaveType._id,
            year: TARGET_YEAR,
          })
          .select('_id')
          .lean()
          .exec();
        for (const tx of allocTxsAfter) {
          if (!beforeTxIds.has(tx._id.toHexString())) {
            appendUniqueId(
              manifest.createdLeaveTransactionIds,
              tx._id.toHexString(),
            );
          }
        }

        manifest.balanceMutations.push({
          balanceId: createdBal._id.toHexString(),
          leaveTypeId: leaveType._id.toHexString(),
          leaveTypeCode: leaveType.code,
          year: TARGET_YEAR,
          createdNewDocument: true,
          deltaAllocatedDays: createdBal.allocatedDays,
          deltaUsedDays: createdBal.usedDays,
          deltaPendingDays: createdBal.pendingDays,
          deltaAvailableBalance: createdBal.availableBalance,
        });
        saveManifest(manifestPath, manifest);
      } else {
        counters.skippedBalances++;
      }

      if (
        !leaveType.allowNegativeBalance &&
        balance.availableBalance < totalDaysNeeded
      ) {
        counters.failedLeaveRequests += chunks.length;
        logger.error(
          `Insufficient ${leaveType.code} balance for ${label}: available=${balance.availableBalance}, needed=${totalDaysNeeded}. Skipping leave creation.`,
        );
        return;
      }

      for (const chunk of chunks) {
        try {
          await applyAndApproveChunkWithManifest({
            employeeUserId: employee.userId!,
            actorUserId: actor.userId,
            leaveTypeId: leaveType._id,
            leaveTypeCode: leaveType.code,
            targetYear: TARGET_YEAR,
            label,
            chunk,
            marker: EMP0030_TEST_MARKER,
            clientMeta,
            manifest,
            persistManifest: () => saveManifest(manifestPath, manifest),
            findBalance: () =>
              leaveBalanceRepository.findByEmployeeTypeYear(
                employee._id,
                leaveType._id,
                TARGET_YEAR,
              ),
            applyLeave: (userId, dto, meta) =>
              leavesService.applyLeave(userId, dto, meta),
            approveLeave: (actorId, reqId, dto, meta) =>
              leavesService.approveLeave(actorId, reqId, dto, meta),
            findLinkedTransactions: (reqId) =>
              leaveTransactionModel
                .find({ referenceId: reqId })
                .select('_id')
                .lean()
                .exec(),
            findLinkedAttendances: (reqId) =>
              attendanceModel
                .find({ leaveRequestId: reqId, deletedAt: null })
                .select('_id')
                .lean()
                .exec(),
          });
          counters.createdLeaveRequests++;
        } catch (err: unknown) {
          counters.failedLeaveRequests++;
          logger.error(
            `Failed applying/approving ${label} (${chunk.startDate}..${chunk.endDate}): ${extractErrorMessage(err)}`,
          );
        }
      }
    };

    // 3. Apply & approve Paid Leave (Dec 13-19 uncovered working days)
    await applyAndApproveChunks({
      leaveType: paidLeaveType,
      chunks: plan.paidLeaveChunksToCreate,
      label: 'Paid Leave',
    });

    // 4. Apply & approve Unpaid Leave (Dec 20-26 uncovered working days)
    await applyAndApproveChunks({
      leaveType: unpaidLeaveType,
      chunks: plan.unpaidLeaveChunksToCreate,
      label: 'Unpaid Leave (LWP)',
    });

    // 5. Refresh Attendance & Leave Readiness for PR-2026-12
    const empSummary =
      await payrollAttendanceSummaryService.getPeriodAttendanceSummary(
        period._id,
        { employeeId: employee._id.toHexString() },
      );

    const empResolution =
      await payrollLeaveAttendanceResolver.resolveForEmployee({
        periodStartStr: TARGET_PERIOD_START,
        periodEndStr: TARGET_PERIOD_END,
        target: {
          employee,
          tenure: tenureEligibility,
        },
      });

    // 6. Attempt Payroll Preview & Calculation for EMP-0030 using existing services
    let previewResult: unknown = null;
    let previewError: string | null = null;
    let calculationSuccess = false;
    let calculationError: string | null = null;

    counters.payrollCalculationsAttempted++;
    try {
      previewResult = await payrollCalculationService.preview({
        payrollPeriodId: period._id.toHexString(),
        employeeId: employee._id.toHexString(),
      });

      const existingRec = await payrollRecordRepository.findByPeriodAndEmployee(
        period._id,
        employee._id,
      );
      const calcRec =
        await payrollCalculationService.calculateAndPersistEmployeePayroll(
          {
            payrollPeriodId: period._id.toHexString(),
            employeeId: employee._id.toHexString(),
            recalculate: Boolean(existingRec),
          },
          actor.userId,
          clientMeta,
        );
      if (!existingRec) {
        appendUniqueId(manifest.createdPayrollRecordIds, calcRec.id);
        saveManifest(manifestPath, manifest);
      }
      calculationSuccess = true;
      counters.payrollCalculationsSucceeded++;
    } catch (err: unknown) {
      counters.payrollCalculationsBlocked++;
      const msg = extractErrorMessage(err);
      if (!previewResult) {
        previewError = msg;
      } else {
        calculationError = msg;
      }
    }

    // 7. Inspect Organization Readiness, Workflow & Payslip eligibility
    const [orgReadiness, orgAnomalies] = await Promise.all([
      payrollProcessingService.getPeriodReadinessReport(period),
      payrollPeriodsService.evaluatePeriodAnomalies(period, {
        enforceGate: false,
      }),
    ]);

    let orgWorkflowStatus = 'NOT_ATTEMPTED';
    let payslipResult: unknown = null;
    let payslipBlocker: string | null = null;

    if (options.runOrgWorkflow && calculationSuccess) {
      try {
        await payrollProcessingService.processPeriod(
          period._id,
          { batchSize: 50 },
          actor.userId,
          clientMeta,
        );
        await payrollPeriodsService.updateStatus(
          period._id,
          { status: PayrollPeriodStatus.COMPLETED },
          actor.userId,
          actor.roleIds,
          clientMeta,
        );
        await payrollReviewService.approvePeriod(
          period._id,
          {
            acknowledgeAnomalies: orgAnomalies.reviewableFindings.length > 0,
            reason: `${EMP0030_TEST_MARKER} Approved for verification`,
          },
          actor.userId,
          clientMeta,
        );
        await payrollPeriodsService.updateStatus(
          period._id,
          {
            status: PayrollPeriodStatus.FINALIZED,
            acknowledgeAnomalies: orgAnomalies.reviewableFindings.length > 0,
            reason: `${EMP0030_TEST_MARKER} Finalized for verification`,
          },
          actor.userId,
          actor.roleIds,
          clientMeta,
        );
        const existingSlip = await payslipRepository.findByPeriodAndEmployee(
          period._id,
          employee._id,
        );
        const slip = await payslipsService.generatePayslip(
          period._id,
          employee._id,
          actor.userId,
          clientMeta,
        );
        if (!existingSlip) {
          appendUniqueId(manifest.createdPayslipIds, slip.id);
          saveManifest(manifestPath, manifest);
        }
        orgWorkflowStatus = 'FINALIZED_AND_PAYSLIP_GENERATED';
        payslipResult = slip;
      } catch (err: unknown) {
        orgWorkflowStatus = 'BLOCKED';
        payslipBlocker = extractErrorMessage(err);
      }
    } else {
      try {
        await payslipsService.generatePayslip(
          period._id,
          employee._id,
          actor.userId,
          clientMeta,
        );
      } catch (err: unknown) {
        payslipBlocker = extractErrorMessage(err);
      }
    }

    const updatedBalances2026 =
      await leaveBalanceRepository.findAllByEmployeeAndYear(
        employee._id,
        TARGET_YEAR,
      );

    logger.log('=== FINAL VERIFICATION REPORT ===');
    logger.log(
      JSON.stringify(
        {
          manifestPath,
          counters,
          employeeVerified: {
            employeeCode: employee.employeeCode,
            employmentStatus: employee.employmentStatus,
            dateOfJoining: joiningDateStr,
            periodCode: period.periodCode,
            periodStatus: period.status,
          },
          leaveBalancesAfter2026: updatedBalances2026.map((b) => ({
            leaveTypeId: b.leaveTypeId.toHexString(),
            allocatedDays: b.allocatedDays,
            usedDays: b.usedDays,
            pendingDays: b.pendingDays,
            availableBalance: b.availableBalance,
          })),
          attendanceAndLeaveReadiness: {
            finalization: empSummary.finalization,
            employeeSummary: empSummary.employees[0] ?? null,
            resolverResolution: {
              tenureCalendarDays: empResolution.tenureCalendarDays,
              eligibleWorkingDays: empResolution.eligibleWorkingDays,
              weeklyOffDays: empResolution.weeklyOffDays,
              holidayDays: empResolution.holidayDays,
              presentDays: empResolution.presentDays,
              paidLeaveDays: empResolution.paidLeaveDays,
              unpaidLeaveDays: empResolution.unpaidLeaveDays,
              totalLopDays: empResolution.totalLopDays,
              missingDates: empResolution.missingDates,
              warnings: empResolution.warnings,
            },
          },
          payrollCalculation: {
            previewSucceeded: Boolean(previewResult),
            previewError,
            previewResult,
            calculationSuccess,
            calculationError,
          },
          organizationReadinessForPeriodFinalization: {
            totalEligibleEmployees: orgReadiness.totalEligibleEmployees,
            unprocessedEmployeeCount:
              orgReadiness.unprocessedEmployeeCodes.length,
            unresolvedFailuresCount: orgReadiness.unresolvedFailuresCount,
            blockingAnomalyCount: orgAnomalies.blockingFindings.length,
            distinctBlockingCodes: orgAnomalies.distinctBlockingCodes,
          },
          payrollProcessingAndPayslip: {
            orgWorkflowStatus,
            payslipGenerated: Boolean(payslipResult),
            payslipBlocker,
          },
        },
        null,
        2,
      ),
    );

    await app.close();
    process.exit(0);
  } catch (error) {
    logger.error('Script failed', error);
    await app.close();
    process.exit(1);
  }
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
