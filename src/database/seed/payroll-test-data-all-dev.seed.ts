import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import * as path from 'path';
import { AppModule } from '../../app.module';
import {
  AttendanceSource,
  AttendanceStatus,
  WorkMode,
} from '../../modules/attendance/constants/attendance.constant';
import { AttendanceRepository } from '../../modules/attendance/repositories/attendance.repository';
import { Attendance } from '../../modules/attendance/schemas/attendance.schema';
import { AttendanceService } from '../../modules/attendance/services/attendance.service';
import { ShiftService } from '../../modules/attendance/services/shift.service';
import { AttendanceCalculationUtil } from '../../modules/attendance/utils/attendance-calculation.util';
import { AuthorizationService } from '../../modules/authorization/authorization.service';
import { Branch } from '../../modules/branches/schemas/branch.schema';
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
import { PermissionKeys } from '../../modules/permissions/constants/permission.constant';
import { Role } from '../../modules/roles/schemas/role.schema';
import { UserStatus } from '../../modules/users/constants/user-status.constant';
import { User } from '../../modules/users/schemas/user.schema';
import { WeeklyOffService } from '../../modules/work-schedules/services/weekly-off.service';
import {
  ALL_DEV_SEED_MARKER,
  AllDevPayrollSeedManifest,
  appendUniqueId,
  assertStrictDevSeedEnvironment,
  computeHalfDayEndTime,
  createEmptyAllDevManifest,
  deleteAllDevManifest,
  EmployeeScenarioPlan,
  enumerateCalendarDates,
  getAllDevManifestPath,
  loadAllDevManifest,
  parseAllDevSeedArgs,
  planEmployeeDecember1To7Scenario,
  saveAllDevManifest,
  TARGET_SEED_END,
  TARGET_SEED_START,
  TARGET_YEAR,
} from './payroll-test-data-all-dev.helpers';
import { assertPreBootstrapDevSeedSafety } from './payroll-dev-seed-guard';

function getRepoRootDir(): string {
  return path.resolve(__dirname, '..', '..', '..');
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
  excludedUserIdSet: Set<string>;
  actorEmail?: string;
}): Promise<{ userId: Types.ObjectId; email: string }> {
  const {
    userModel,
    roleModel,
    authorizationService,
    excludedUserIdSet,
    actorEmail,
  } = params;

  const requiredPermissions = [
    PermissionKeys.ATTENDANCE_EDIT,
    PermissionKeys.LEAVE_BALANCES_ALLOCATE,
    PermissionKeys.LEAVES_APPROVE,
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
      throw new Error(`Actor email '${actorEmail}' not found or inactive.`);
    }
    if (excludedUserIdSet.has(user._id.toHexString())) {
      throw new Error(
        `Actor '${actorEmail}' belongs to a target employee and cannot self-approve leaves.`,
      );
    }
    const allowed = await authorizationService.hasPermissions(
      user.roleIds,
      requiredPermissions,
    );
    if (!allowed) {
      throw new Error(
        `Actor '${actorEmail}' lacks required permissions (${requiredPermissions.join(', ')}).`,
      );
    }
    return { userId: user._id, email: user.email };
  }

  const roles = await roleModel
    .find({
      deletedAt: null,
      isActive: true,
      key: { $in: ['super-admin', 'hr-manager', 'admin'] },
    })
    .lean()
    .exec();

  const roleIds = roles.map((r) => r._id);
  const users = await userModel
    .find({
      deletedAt: null,
      status: UserStatus.ACTIVE,
      ...(roleIds.length > 0 ? { roleIds: { $in: roleIds } } : {}),
    })
    .lean()
    .exec();

  for (const user of users) {
    if (excludedUserIdSet.has(user._id.toHexString())) continue;
    const allowed = await authorizationService.hasPermissions(
      user.roleIds,
      requiredPermissions,
    );
    if (allowed) {
      return { userId: user._id, email: user.email };
    }
  }

  throw new Error(
    `Could not find an active non-target HR/SuperAdmin actor with ${requiredPermissions.join(', ')}.`,
  );
}

async function runCleanup(params: {
  logger: Logger;
  connection: Connection;
  manifestPath: string;
  manifest: AllDevPayrollSeedManifest | null;
  attendanceModel: Model<Attendance>;
  leaveRequestModel: Model<LeaveRequest>;
  leaveTransactionModel: Model<LeaveTransaction>;
  leaveBalanceModel: Model<LeaveBalance>;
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
  } = params;

  if (!manifest) {
    logger.log(`No manifest at ${manifestPath}. Nothing to clean up.`);
    return;
  }

  const session = await connection.startSession();
  try {
    await session.withTransaction(async (s: ClientSession) => {
      if (manifest.createdAttendanceIds.length > 0) {
        await attendanceModel.deleteMany(
          {
            _id: {
              $in: manifest.createdAttendanceIds.map(
                (id) => new Types.ObjectId(id),
              ),
            },
          },
          { session: s },
        );
      }
      if (manifest.createdLeaveTransactionIds.length > 0) {
        await leaveTransactionModel.deleteMany(
          {
            _id: {
              $in: manifest.createdLeaveTransactionIds.map(
                (id) => new Types.ObjectId(id),
              ),
            },
          },
          { session: s },
        );
      }
      if (manifest.createdLeaveRequestIds.length > 0) {
        await leaveRequestModel.deleteMany(
          {
            _id: {
              $in: manifest.createdLeaveRequestIds.map(
                (id) => new Types.ObjectId(id),
              ),
            },
          },
          { session: s },
        );
      }
      for (let i = manifest.balanceMutations.length - 1; i >= 0; i--) {
        const mut = manifest.balanceMutations[i];
        if (mut.reverted) continue;
        const balId = new Types.ObjectId(mut.balanceId);
        if (mut.createdNewDocument) {
          await leaveBalanceModel.deleteOne({ _id: balId }, { session: s });
        } else {
          await leaveBalanceModel.updateOne(
            { _id: balId, deletedAt: null },
            {
              $inc: {
                allocatedDays: -mut.deltaAllocatedDays,
                usedDays: -mut.deltaUsedDays,
                pendingDays: -mut.deltaPendingDays,
                availableBalance: -mut.deltaAvailableBalance,
              },
            },
            { session: s },
          );
        }
        mut.reverted = true;
      }
    });
    deleteAllDevManifest(manifestPath);
    logger.log('Cleanup complete.');
  } finally {
    await session.endSession();
  }
}

async function bootstrap(): Promise<void> {
  const logger = new Logger('AllDevPayrollSeed');
  const options = parseAllDevSeedArgs(process.argv.slice(2));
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
    assertStrictDevSeedEnvironment({
      nodeEnv: process.env.NODE_ENV,
      databaseName,
      mongodbUri: process.env.MONGODB_URI,
      options,
    });

    const manifestPath = getAllDevManifestPath(getRepoRootDir(), databaseName);

    const employeeModel = app.get<Model<Employee>>(
      getModelToken(Employee.name),
    );
    const branchModel = app.get<Model<Branch>>(getModelToken(Branch.name));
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

    const authorizationService = app.get(AuthorizationService);
    const attendanceService = app.get(AttendanceService);
    const attendanceRepository = app.get(AttendanceRepository);
    const shiftService = app.get(ShiftService);
    const leavesService = app.get(LeavesService);
    const weeklyOffService = app.get(WeeklyOffService);
    const leaveTypeRepository = app.get(LeaveTypeRepository);
    const leaveBalanceRepository = app.get(LeaveBalanceRepository);
    const leaveRequestRepository = app.get(LeaveRequestRepository);
    const holidayRepository = app.get(HolidayRepository);
    const employeeSalaryRepository = app.get(EmployeeSalaryRepository);

    if (options.mode === 'cleanup') {
      const existingManifest = loadAllDevManifest(manifestPath);
      await runCleanup({
        logger,
        connection,
        manifestPath,
        manifest: existingManifest,
        attendanceModel,
        leaveRequestModel,
        leaveTransactionModel,
        leaveBalanceModel,
      });
      await app.close();
      process.exit(0);
    }

    const employees = await employeeModel
      .find({ deletedAt: null })
      .sort({ employeeCode: 1 })
      .lean()
      .exec();

    const excludedUserIdSet = new Set<string>(
      employees
        .map((e) => e.userId?.toHexString())
        .filter((id): id is string => Boolean(id)),
    );

    const actor = await resolveAuthorizedActor({
      userModel,
      roleModel,
      authorizationService,
      excludedUserIdSet,
      actorEmail: options.actorEmail,
    });

    const activeLeaveTypes = await leaveTypeRepository.findAllActive();
    const now = new Date();

    const plansSummary: Array<{
      employeeCode: string;
      name: string;
      employmentStatus: string;
      salaryCoversDec2026: boolean;
      salaryNote: string;
      shiftCode: string;
      halfDayWindow: string;
      plan: EmployeeScenarioPlan;
    }> = [];

    const employeeExecutionList: Array<{
      employee: (typeof employees)[number];
      plan: EmployeeScenarioPlan;
      shift: Awaited<ReturnType<ShiftService['resolveShift']>>;
      branchTimezone: string;
    }> = [];

    for (const emp of employees) {
      const branch = emp.branchId
        ? await branchModel.findById(emp.branchId).lean().exec()
        : null;
      const branchTimezone = branch?.timezone?.trim() || 'Asia/Kolkata';
      const branchTodayStr = AttendanceCalculationUtil.getAttendanceDateString(
        now,
        branchTimezone,
      );
      const maxAllowedDateStr =
        branchTodayStr < TARGET_SEED_END ? branchTodayStr : TARGET_SEED_END;

      const joiningDateStr = AttendanceCalculationUtil.getAttendanceDateString(
        emp.dateOfJoining,
        branchTimezone,
      );

      const eligibility = evaluateEmployeePayrollPeriodEligibility(
        emp,
        '2026-12-01',
        '2026-12-31',
        branchTimezone,
      );
      if (!eligibility.eligible) {
        throw new Error(
          `Employee '${emp.employeeCode}' is not eligible for Dec 2026: ${eligibility.reason}`,
        );
      }

      const [
        shift,
        weeklyOffDates,
        holidays,
        existingAttendances,
        existingLeaves,
        salaries,
      ] = await Promise.all([
        shiftService.resolveShift(emp.shiftId, null, {
          employeeId: emp._id,
          attendanceDate: TARGET_SEED_START,
          isAdminOverride: true,
        }),
        weeklyOffService.getWeeklyOffDatesForRange(
          '2026-12-01',
          '2026-12-31',
          emp.branchId,
        ),
        holidayRepository.findApplicableHolidays(
          '2026-12-01',
          '2026-12-31',
          emp.branchId,
        ),
        attendanceModel
          .find({
            employeeId: emp._id,
            attendanceDate: { $gte: '2026-12-01', $lte: '2026-12-31' },
            deletedAt: null,
          })
          .lean()
          .exec(),
        leaveRequestRepository.findOverlappingForEmployees(
          [emp._id],
          '2026-12-01',
          '2026-12-31',
          [
            LeaveRequestStatus.PENDING,
            LeaveRequestStatus.APPROVED,
            LeaveRequestStatus.CANCELLATION_REQUESTED,
          ],
        ),
        employeeSalaryRepository.findAllByEmployeeId(emp._id),
      ]);

      const decStartMs = Date.parse('2026-12-01T00:00:00.000Z');
      const decEndMs = Date.parse('2026-12-31T00:00:00.000Z');
      const coveringSalary = salaries.find((s) => {
        const fromMs = s.effectiveFrom.getTime();
        const toMs = s.effectiveTo ? s.effectiveTo.getTime() : Infinity;
        return fromMs <= decStartMs && toMs > decEndMs;
      });
      const salaryNote = coveringSalary
        ? `OK (effectiveFrom=${coveringSalary.effectiveFrom.toISOString().slice(0, 10)}, amount=${coveringSalary.salaryAmount})`
        : salaries.length > 0
          ? `BLOCKER: effectiveFrom=${salaries[0].effectiveFrom.toISOString().slice(0, 10)} does not cover Dec 2026`
          : 'BLOCKER: No salary assignment';

      const holidayDates = new Set(holidays.map((h) => h.date));
      const existingAttendanceDates = new Set(
        existingAttendances.map((a) => a.attendanceDate),
      );
      const existingLeaveDates = new Set<string>();
      for (const lv of existingLeaves) {
        const excluded = new Set(lv.excludedDates ?? []);
        for (const dStr of enumerateCalendarDates(lv.startDate, lv.endDate)) {
          if (
            dStr >= '2026-12-01' &&
            dStr <= '2026-12-31' &&
            !excluded.has(dStr) &&
            !weeklyOffDates.has(dStr) &&
            !holidayDates.has(dStr)
          ) {
            existingLeaveDates.add(dStr);
          }
        }
      }

      const plan = planEmployeeDecember1To7Scenario({
        employeeCode: emp.employeeCode,
        joiningDateStr,
        exitDateStr: eligibility.effectiveExitDateStr,
        maxAllowedDateStr,
        weeklyOffDates,
        holidayDates,
        existingAttendanceDates,
        existingLeaveDates,
        hasLinkedUser: Boolean(emp.userId),
      });

      const halfInfo = computeHalfDayEndTime(shift);
      plansSummary.push({
        employeeCode: emp.employeeCode,
        name: `${emp.firstName ?? ''} ${emp.lastName ?? ''}`.trim(),
        employmentStatus: emp.employmentStatus,
        salaryCoversDec2026: Boolean(coveringSalary),
        salaryNote,
        shiftCode: shift.code,
        halfDayWindow: `${shift.startTime}-${halfInfo.checkOutTime} (${halfInfo.plannedMinutes}m)`,
        plan,
      });

      employeeExecutionList.push({
        employee: emp,
        plan,
        shift,
        branchTimezone,
      });
    }

    logger.log(
      JSON.stringify(
        {
          databaseName,
          mode: options.mode,
          actorEmail: actor.email,
          totalEmployees: employees.length,
          employeesPlan: plansSummary,
        },
        null,
        2,
      ),
    );

    if (options.mode === 'dry-run') {
      logger.log('Dry-run complete. Zero database modifications made.');
      await app.close();
      process.exit(0);
    }

    const manifest =
      loadAllDevManifest(manifestPath) ??
      createEmptyAllDevManifest(databaseName);

    const clientMeta = {
      ipAddress: '127.0.0.1',
      userAgent: 'AllDevPayrollSeedScript/1.0',
    };

    const executionResults: Array<{
      employeeCode: string;
      presentCreated: number;
      absentCreated: number;
      halfDayCreated: number;
      leavesCreated: number;
      errors: string[];
    }> = [];

    for (const item of employeeExecutionList) {
      const { employee: emp, plan, shift } = item;
      const result = {
        employeeCode: emp.employeeCode,
        presentCreated: 0,
        absentCreated: 0,
        halfDayCreated: 0,
        leavesCreated: 0,
        errors: [] as string[],
      };

      for (const dateStr of plan.presentToCreate) {
        try {
          const res = await attendanceService.recordManualAttendance(
            actor.userId,
            {
              employeeId: emp._id.toHexString(),
              attendanceDate: dateStr,
              checkInTime: shift.startTime,
              checkOutTime: shift.endTime,
              workMode: WorkMode.OFFICE,
              notes: ALL_DEV_SEED_MARKER,
            },
            clientMeta,
          );
          appendUniqueId(manifest.createdAttendanceIds, res.id);
          result.presentCreated++;
          saveAllDevManifest(manifestPath, manifest);
        } catch (err: unknown) {
          result.errors.push(
            `PRESENT ${dateStr}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      const halfInfo = computeHalfDayEndTime(shift);
      for (const dateStr of plan.halfDayToCreate) {
        try {
          const res = await attendanceService.recordManualAttendance(
            actor.userId,
            {
              employeeId: emp._id.toHexString(),
              attendanceDate: dateStr,
              checkInTime: shift.startTime,
              checkOutTime: halfInfo.checkOutTime,
              workMode: WorkMode.OFFICE,
              notes: ALL_DEV_SEED_MARKER,
            },
            clientMeta,
          );
          appendUniqueId(manifest.createdAttendanceIds, res.id);
          result.halfDayCreated++;
          saveAllDevManifest(manifestPath, manifest);
        } catch (err: unknown) {
          result.errors.push(
            `HALF_DAY ${dateStr}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      for (const dateStr of plan.absentToCreate) {
        try {
          const exists = await attendanceModel
            .findOne({
              employeeId: emp._id,
              attendanceDate: dateStr,
              deletedAt: null,
            })
            .lean()
            .exec();
          if (exists) continue;

          const absentRes = await attendanceRepository.createAbsentRecord({
            employeeId: emp._id,
            attendanceDate: dateStr,
            date: new Date(`${dateStr}T00:00:00.000Z`),
            shiftId: shift._id,
            shiftSnapshot: {
              name: shift.name,
              code: shift.code,
              startTime: shift.startTime,
              endTime: shift.endTime,
              isOvernight: shift.isOvernight,
              gracePeriodMinutes: shift.gracePeriodMinutes,
              breakDurationMinutes: shift.breakDurationMinutes,
              minWorkMinutesForFullDay: shift.minWorkMinutesForFullDay,
              minWorkMinutesForHalfDay: shift.minWorkMinutesForHalfDay,
              overtimeThresholdMinutes: shift.overtimeThresholdMinutes,
            },
            checkInTime: null,
            checkOutTime: null,
            status: AttendanceStatus.ABSENT,
            workMode: WorkMode.OFFICE,
            breaks: [],
            totalBreakMinutes: 0,
            totalWorkMinutes: 0,
            isLate: false,
            lateMinutes: 0,
            isEarlyDeparture: false,
            earlyDepartureMinutes: 0,
            overtimeMinutes: 0,
            checkInSource: AttendanceSource.SYSTEM,
            checkInNotes: ALL_DEV_SEED_MARKER,
            regularizationId: null,
            leaveRequestId: null,
          });
          if (absentRes.created && absentRes.attendance) {
            appendUniqueId(
              manifest.createdAttendanceIds,
              absentRes.attendance._id.toHexString(),
            );
            result.absentCreated++;
            saveAllDevManifest(manifestPath, manifest);
          }
        } catch (err: unknown) {
          result.errors.push(
            `ABSENT ${dateStr}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      for (const chunk of plan.leaveChunksToCreate) {
        if (!emp.userId) {
          result.errors.push(
            `Leave ${chunk.startDate}..${chunk.endDate}: missing userId`,
          );
          continue;
        }
        const leaveType = selectLeaveType({
          leaveTypes: activeLeaveTypes,
          isPaid: chunk.isPaid,
          employmentStatus: emp.employmentStatus,
          preferredCodes: chunk.preferredCodes,
        });
        if (!leaveType) {
          result.errors.push(
            `No active ${chunk.isPaid ? 'paid' : 'unpaid'} leave type for status '${emp.employmentStatus}'`,
          );
          continue;
        }

        try {
          let balance = await leaveBalanceRepository.findByEmployeeTypeYear(
            emp._id,
            leaveType._id,
            TARGET_YEAR,
          );
          if (!balance) {
            const txBefore = await leaveTransactionModel
              .find({
                employeeId: emp._id,
                leaveTypeId: leaveType._id,
                year: TARGET_YEAR,
              })
              .select('_id')
              .lean()
              .exec();
            const beforeSet = new Set(txBefore.map((t) => t._id.toHexString()));

            const [createdBal] = await leavesService.allocateLeave(
              actor.userId,
              {
                employeeId: emp._id.toHexString(),
                leaveTypeId: leaveType._id.toHexString(),
                year: TARGET_YEAR,
                days: leaveType.annualAllocation,
              },
              clientMeta,
            );
            balance = createdBal;

            const txAfter = await leaveTransactionModel
              .find({
                employeeId: emp._id,
                leaveTypeId: leaveType._id,
                year: TARGET_YEAR,
              })
              .select('_id')
              .lean()
              .exec();
            for (const t of txAfter) {
              if (!beforeSet.has(t._id.toHexString())) {
                appendUniqueId(
                  manifest.createdLeaveTransactionIds,
                  t._id.toHexString(),
                );
              }
            }
            manifest.balanceMutations.push({
              balanceId: createdBal._id.toHexString(),
              employeeId: emp._id.toHexString(),
              leaveTypeId: leaveType._id.toHexString(),
              leaveTypeCode: leaveType.code,
              year: TARGET_YEAR,
              createdNewDocument: true,
              deltaAllocatedDays: createdBal.allocatedDays,
              deltaUsedDays: createdBal.usedDays,
              deltaPendingDays: createdBal.pendingDays,
              deltaAvailableBalance: createdBal.availableBalance,
            });
            saveAllDevManifest(manifestPath, manifest);
          }

          const beforeBal = await leaveBalanceRepository.findByEmployeeTypeYear(
            emp._id,
            leaveType._id,
            TARGET_YEAR,
          );
          const applied = await leavesService.applyLeave(
            emp.userId,
            {
              leaveTypeId: leaveType._id.toHexString(),
              startDate: chunk.startDate,
              endDate: chunk.endDate,
              isHalfDay: false,
              reason: `${ALL_DEV_SEED_MARKER} ${chunk.label}`,
            },
            clientMeta,
          );
          appendUniqueId(
            manifest.createdLeaveRequestIds,
            applied._id.toHexString(),
          );
          const afterApplyBal =
            await leaveBalanceRepository.findByEmployeeTypeYear(
              emp._id,
              leaveType._id,
              TARGET_YEAR,
            );
          const applyTxs = await leaveTransactionModel
            .find({ referenceId: applied._id })
            .select('_id')
            .lean()
            .exec();
          for (const t of applyTxs) {
            appendUniqueId(
              manifest.createdLeaveTransactionIds,
              t._id.toHexString(),
            );
          }
          if (beforeBal && afterApplyBal) {
            manifest.balanceMutations.push({
              balanceId: afterApplyBal._id.toHexString(),
              employeeId: emp._id.toHexString(),
              leaveTypeId: leaveType._id.toHexString(),
              leaveTypeCode: leaveType.code,
              year: TARGET_YEAR,
              createdNewDocument: false,
              deltaAllocatedDays:
                afterApplyBal.allocatedDays - beforeBal.allocatedDays,
              deltaUsedDays: afterApplyBal.usedDays - beforeBal.usedDays,
              deltaPendingDays:
                afterApplyBal.pendingDays - beforeBal.pendingDays,
              deltaAvailableBalance:
                afterApplyBal.availableBalance - beforeBal.availableBalance,
            });
          }
          saveAllDevManifest(manifestPath, manifest);

          await leavesService.approveLeave(
            actor.userId,
            applied._id,
            { remarks: `${ALL_DEV_SEED_MARKER} Approved ${chunk.label}` },
            clientMeta,
          );
          const afterApproveBal =
            await leaveBalanceRepository.findByEmployeeTypeYear(
              emp._id,
              leaveType._id,
              TARGET_YEAR,
            );
          const postApproveTxs = await leaveTransactionModel
            .find({ referenceId: applied._id })
            .select('_id')
            .lean()
            .exec();
          for (const t of postApproveTxs) {
            appendUniqueId(
              manifest.createdLeaveTransactionIds,
              t._id.toHexString(),
            );
          }
          const syncedAtts = await attendanceModel
            .find({ leaveRequestId: applied._id, deletedAt: null })
            .select('_id')
            .lean()
            .exec();
          for (const a of syncedAtts) {
            appendUniqueId(manifest.createdAttendanceIds, a._id.toHexString());
          }
          if (afterApplyBal && afterApproveBal) {
            manifest.balanceMutations.push({
              balanceId: afterApproveBal._id.toHexString(),
              employeeId: emp._id.toHexString(),
              leaveTypeId: leaveType._id.toHexString(),
              leaveTypeCode: leaveType.code,
              year: TARGET_YEAR,
              createdNewDocument: false,
              deltaAllocatedDays:
                afterApproveBal.allocatedDays - afterApplyBal.allocatedDays,
              deltaUsedDays: afterApproveBal.usedDays - afterApplyBal.usedDays,
              deltaPendingDays:
                afterApproveBal.pendingDays - afterApplyBal.pendingDays,
              deltaAvailableBalance:
                afterApproveBal.availableBalance -
                afterApplyBal.availableBalance,
            });
          }
          saveAllDevManifest(manifestPath, manifest);
          result.leavesCreated++;
        } catch (err: unknown) {
          result.errors.push(
            `LEAVE ${chunk.label} (${chunk.startDate}..${chunk.endDate}): ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      executionResults.push(result);
    }

    logger.log('=== EXECUTION SUMMARY ===');
    logger.log(JSON.stringify(executionResults, null, 2));
    await app.close();
    process.exit(0);
  } catch (err) {
    logger.error('Seed script failed', err);
    await app.close();
    process.exit(1);
  }
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
