import { HttpStatus } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import { AttendanceRegularizationRepository } from '../attendance/repositories/attendance-regularization.repository';
import { AttendanceRepository } from '../attendance/repositories/attendance.repository';
import { BranchRepository } from '../branches/repositories/branch.repository';
import { EmployeeSalaryRepository } from '../employee-salaries/repositories/employee-salary.repository';
import { EmployeeSalaryStatus } from '../employee-salaries/constants/employee-salary.constant';
import { EmployeeSalaryLean } from '../employee-salaries/schemas/employee-salary.schema';
import {
  EmploymentStatus,
  EmploymentType,
} from '../employees/constants/employee.constant';
import {
  EmployeeLean,
  EmployeeRepository,
  PayrollAttendanceEmployeeProjection,
} from '../employees/repositories/employee.repository';
import { EmployeeDocument } from '../employees/schemas/employee.schema';
import { HolidayRepository } from '../leaves/repositories/holiday.repository';
import { LeaveRequestRepository } from '../leaves/repositories/leave-request.repository';
import {
  NegativeNetPayPolicy,
  PayrollFrequency,
  PayrollProrationPolicy,
  PayrollRoundingMode,
} from '../payroll-configuration/constants/payroll-configuration.constant';
import { PayrollCalculationRuleRepository } from '../payroll-configuration/repositories/payroll-calculation-rule.repository';
import { PayrollSettingsRepository } from '../payroll-configuration/repositories/payroll-settings.repository';
import { PayrollPeriodStatus } from '../payroll-periods/constants/payroll-period.constant';
import { PayrollPeriodRepository } from '../payroll-periods/repositories/payroll-period.repository';
import { PayrollPeriodLean } from '../payroll-periods/schemas/payroll-period.schema';
import { PayrollAttendanceSummaryService } from '../payroll-periods/services/payroll-attendance-summary.service';
import { PayrollPeriodsService } from '../payroll-periods/services/payroll-periods.service';
import { PayrollLeaveAttendanceResolverService } from '../payroll-periods/services/payroll-leave-attendance-resolver.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { PayrollProcessingService } from './services/payroll-processing.service';
import { AttendanceStatus } from '../attendance/constants/attendance.constant';
import { LeaveRequestStatus } from '../leaves/constants/leaves.constant';
import { SalaryComponentType } from '../salary-components/constants/salary-component.constant';
import {
  SalaryStructureBasis,
  SalaryStructureFrequency,
} from '../salary-structures/constants/salary-structure.constant';
import { SalaryStructureRepository } from '../salary-structures/repositories/salary-structure.repository';
import { WeeklyOffConfigRepository } from '../work-schedules/repositories/weekly-off-config.repository';
import { PayrollInputResolver } from './services/payroll-input.resolver';

describe('Payroll Eligibility Consistency (PayrollAttendanceSummaryService vs PayrollInputResolver)', () => {
  const periodId = new Types.ObjectId();
  const branchId = new Types.ObjectId();
  const deptId = new Types.ObjectId();
  const desigId = new Types.ObjectId();
  const salaryStructureId = new Types.ObjectId();

  const period: PayrollPeriodLean = {
    _id: periodId,
    periodName: 'April 2026 Payroll',
    periodCode: 'PR-2026-04',
    payrollFrequency: PayrollFrequency.MONTHLY,
    startDate: new Date('2026-04-01T00:00:00.000Z'),
    endDate: new Date('2026-04-30T00:00:00.000Z'),
    paymentDate: new Date('2026-05-01T00:00:00.000Z'),
    month: 4,
    year: 2026,
    status: PayrollPeriodStatus.PROCESSING,
    notes: null,
    deletedAt: null,
    createdBy: new Types.ObjectId(),
    updatedBy: new Types.ObjectId(),
    createdAt: new Date('2026-04-01T00:00:00.000Z'),
    updatedAt: new Date('2026-04-01T00:00:00.000Z'),
    __v: 0,
  };

  const makeEmployee = (
    code: string,
    overrides: Partial<EmployeeLean> & { resignationDate?: Date | null } = {},
  ): EmployeeLean & { resignationDate?: Date | null } => ({
    _id: new Types.ObjectId(),
    userId: null,
    employeeCode: code,
    firstName: 'Test',
    lastName: code,
    workEmail: `${code.toLowerCase()}@example.com`,
    dateOfJoining: new Date('2025-01-01T00:00:00.000Z'),
    lastWorkingDate: null,
    terminationDate: null,
    departmentId: deptId,
    designationId: desigId,
    branchId,
    teamId: null,
    reportingManagerId: null,
    shiftId: null,
    employmentType: EmploymentType.FULL_TIME,
    employmentStatus: EmploymentStatus.ACTIVE,
    bankDetails: null,
    emergencyContact: null,
    skills: [],
    certifications: [],
    deletedAt: null,
    createdBy: null,
    updatedBy: null,
    deletedBy: null,
    ...overrides,
  });

  const makeAssignment = (employeeId: Types.ObjectId): EmployeeSalaryLean =>
    ({
      _id: new Types.ObjectId(),
      employeeId,
      salaryStructureId,
      effectiveFrom: new Date('2025-01-01T00:00:00.000Z'),
      effectiveTo: null,
      status: EmployeeSalaryStatus.ACTIVE,
      baseAmount: 30000,
    }) as unknown as EmployeeSalaryLean;

  function buildServices(
    employees: Array<EmployeeLean & { resignationDate?: Date | null }>,
  ) {
    const employeeById = new Map(
      employees.map((e) => [e._id.toHexString(), e]),
    );

    const periodRepo = {
      findById: jest.fn().mockResolvedValue(period),
    } as unknown as PayrollPeriodRepository;

    const employeeRepo = {
      findForPayrollAttendanceSummary: jest.fn().mockResolvedValue(
        employees
          .filter((e) => e.deletedAt === null)
          .map((e): PayrollAttendanceEmployeeProjection => ({
            _id: e._id,
            employeeCode: e.employeeCode,
            firstName: e.firstName,
            lastName: e.lastName,
            dateOfJoining: e.dateOfJoining,
            lastWorkingDate: e.lastWorkingDate ?? null,
            terminationDate: e.terminationDate ?? null,
            employmentStatus: e.employmentStatus,
            branchId: e.branchId,
            departmentId: e.departmentId,
            designationId: e.designationId,
          })),
      ),
    } as unknown as EmployeeRepository;

    const branchRepo = {
      findByIds: jest.fn().mockResolvedValue([
        {
          _id: branchId,
          name: 'Main Branch',
          timezone: 'Asia/Kolkata',
          isActive: true,
        },
      ]),
    } as unknown as BranchRepository;

    const attendanceRepo = {
      aggregateForPayrollPeriod: jest.fn().mockResolvedValue([]),
    } as unknown as AttendanceRepository;

    const regRepo = {
      findByIds: jest.fn().mockResolvedValue([]),
    } as unknown as AttendanceRegularizationRepository;

    const leaveRepo = {
      findOverlappingForEmployees: jest.fn().mockResolvedValue([]),
    } as unknown as LeaveRequestRepository;

    const holidayRepo = {
      findActiveInRange: jest.fn().mockResolvedValue([]),
    } as unknown as HolidayRepository;

    const weeklyOffRepo = {
      findActiveEffectiveInRange: jest.fn().mockResolvedValue([]),
    } as unknown as WeeklyOffConfigRepository;

    const summaryService = new PayrollAttendanceSummaryService(
      periodRepo,
      employeeRepo,
      branchRepo,
      attendanceRepo,
      regRepo,
      leaveRepo,
      holidayRepo,
      weeklyOffRepo,
    );

    const employeeModel = {
      findById: jest.fn((id: Types.ObjectId) => ({
        lean: () => ({
          exec: () =>
            Promise.resolve(employeeById.get(id.toHexString()) ?? null),
        }),
      })),
    } as unknown as Model<EmployeeDocument>;

    const salaryRepo = {
      findAllByEmployeeId: jest.fn((id: Types.ObjectId) =>
        Promise.resolve([makeAssignment(id)]),
      ),
    } as unknown as EmployeeSalaryRepository;

    const structureRepo = {
      findById: jest.fn().mockResolvedValue({
        _id: salaryStructureId,
        code: 'STD',
        basis: SalaryStructureBasis.GROSS,
        frequency: SalaryStructureFrequency.MONTHLY,
        components: [
          {
            componentId: new Types.ObjectId(),
            code: 'BASIC',
            name: 'Basic',
            type: SalaryComponentType.EARNING,
            fixedAmount: 30000,
          },
        ],
      }),
    } as unknown as SalaryStructureRepository;

    const settingsRepo = {
      findActive: jest.fn().mockResolvedValue({
        _id: new Types.ObjectId(),
        currency: 'INR',
        fixedWorkingDaysPerMonth: null,
        __v: 0,
      }),
    } as unknown as PayrollSettingsRepository;

    const ruleRepo = {
      findActive: jest.fn().mockResolvedValue({
        _id: new Types.ObjectId(),
        roundingMode: PayrollRoundingMode.HALF_UP,
        roundingPrecision: 2,
        prorationPolicy: PayrollProrationPolicy.CALENDAR_DAYS,
        prorateFixedComponents: true,
        prorateDeductions: true,
        prorateEmployerContributions: true,
        negativeNetPayPolicy: NegativeNetPayPolicy.REJECT,
        componentExecutionOrder: [],
        __v: 0,
      }),
    } as unknown as PayrollCalculationRuleRepository;

    const leaveAttendanceResolver = new PayrollLeaveAttendanceResolverService(
      branchRepo,
      attendanceRepo,
      regRepo,
      leaveRepo,
      holidayRepo,
      weeklyOffRepo,
    );

    const inputResolver = new PayrollInputResolver(
      periodRepo,
      employeeModel,
      salaryRepo,
      structureRepo,
      settingsRepo,
      ruleRepo,
      leaveAttendanceResolver,
    );

    const periodsService = new PayrollPeriodsService(
      periodRepo,
      settingsRepo,
      { createAuditLog: jest.fn() } as unknown as AuditLogsService,
      {
        hasPermissions: jest.fn().mockResolvedValue(true),
      } as unknown as AuthorizationService,
      employeeRepo,
      leaveAttendanceResolver,
      {
        verifyPeriodCompletionReadiness: jest.fn(),
      } as unknown as PayrollProcessingService,
    );

    return {
      summaryService,
      inputResolver,
      periodsService,
      branchRepo,
      attendanceRepo,
      leaveRepo,
      employeeModel,
    };
  }

  it('produces identical inclusion, exclusion, and tenure day counts across PayrollAttendanceSummaryService and PayrollInputResolver', async () => {
    const activeFull = makeEmployee('EMP-ACTIVE');
    const midJoiner = makeEmployee('EMP-MID-JOIN', {
      dateOfJoining: new Date('2026-04-10T00:00:00.000Z'),
    });
    const resignedOverlapping = makeEmployee('EMP-RESIGNED-OK', {
      employmentStatus: EmploymentStatus.RESIGNED,
      lastWorkingDate: new Date('2026-04-15T00:00:00.000Z'),
    });
    const terminatedOverlapping = makeEmployee('EMP-TERMINATED-OK', {
      employmentStatus: EmploymentStatus.TERMINATED,
      terminationDate: new Date('2026-04-12T00:00:00.000Z'),
      lastWorkingDate: new Date('2026-04-18T00:00:00.000Z'),
    });
    const noticeResignationOnly = makeEmployee('EMP-NOTICE-SUBMIT-ONLY', {
      employmentStatus: EmploymentStatus.NOTICE_PERIOD,
      resignationDate: new Date('2026-04-10T00:00:00.000Z'),
      lastWorkingDate: null,
    });
    const separatedNoExitDate = makeEmployee('EMP-RESIGNED-NO-EXIT', {
      employmentStatus: EmploymentStatus.RESIGNED,
      resignationDate: new Date('2026-04-18T00:00:00.000Z'),
      lastWorkingDate: null,
      terminationDate: null,
    });
    const terminatedBeforePeriod = makeEmployee('EMP-TERMINATED-OLD', {
      employmentStatus: EmploymentStatus.TERMINATED,
      terminationDate: new Date('2026-03-31T00:00:00.000Z'),
    });
    const postPeriodJoiner = makeEmployee('EMP-FUTURE-JOIN', {
      dateOfJoining: new Date('2026-05-01T00:00:00.000Z'),
    });
    const pendingApproval = makeEmployee('EMP-PENDING-APPROVAL', {
      employmentStatus: EmploymentStatus.PENDING_APPROVAL,
    });
    const probationMidJoiner = makeEmployee('EMP-PROBATION-MID-JOIN', {
      employmentStatus: EmploymentStatus.PROBATION,
      dateOfJoining: new Date('2026-04-10T00:00:00.000Z'),
    });
    const softDeleted = makeEmployee('EMP-DELETED', {
      deletedAt: new Date('2026-04-05T00:00:00.000Z'),
    });

    const allEmployees = [
      activeFull,
      midJoiner,
      probationMidJoiner,
      resignedOverlapping,
      terminatedOverlapping,
      noticeResignationOnly,
      separatedNoExitDate,
      terminatedBeforePeriod,
      postPeriodJoiner,
      pendingApproval,
      softDeleted,
    ];

    const { summaryService, inputResolver } = buildServices(allEmployees);
    const summaryRes =
      await summaryService.getPeriodAttendanceSummary(periodId);

    const summaryByCode = new Map(
      summaryRes.employees.map((e) => [e.employeeCode, e]),
    );

    const expectedEligibleDays = new Map<string, number>([
      ['EMP-ACTIVE', 30],
      ['EMP-MID-JOIN', 21],
      ['EMP-PROBATION-MID-JOIN', 21],
      ['EMP-RESIGNED-OK', 15],
      ['EMP-TERMINATED-OK', 12],
      ['EMP-NOTICE-SUBMIT-ONLY', 30],
    ]);

    for (const emp of allEmployees) {
      const expectedDays = expectedEligibleDays.get(emp.employeeCode);
      const summaryEntry = summaryByCode.get(emp.employeeCode);

      if (expectedDays !== undefined) {
        expect(summaryEntry).toBeDefined();
        expect(summaryEntry!.tenureCalendarDays).toBe(expectedDays);

        const resolved = await inputResolver.resolve(periodId, emp._id);
        expect(resolved.payableDays).toBe(expectedDays);
      } else {
        expect(summaryEntry).toBeUndefined();
        await expect(
          inputResolver.resolve(periodId, emp._id),
        ).rejects.toMatchObject({
          statusCode:
            emp.deletedAt !== null
              ? HttpStatus.NOT_FOUND
              : HttpStatus.BAD_REQUEST,
        });
      }
    }
  });

  it('applies branchTimezone consistently across summary, single resolution, batch preparation, and anomaly evaluation', async () => {
    const nyBranchId = new Types.ObjectId();
    // 2026-04-01T02:00:00.000Z is 2026-03-31 22:00 in America/New_York (before April)
    // and 2026-04-01 07:30 in Asia/Kolkata.
    // Using a mid-month non-midnight exit timestamp:
    // 2026-04-16T02:00:00.000Z is 2026-04-15 in America/New_York vs 2026-04-16 in UTC/Asia/Kolkata.
    const nyLeaver = makeEmployee('EMP-NY-TZ', {
      branchId: nyBranchId,
      employmentStatus: EmploymentStatus.RESIGNED,
      dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      lastWorkingDate: new Date('2026-04-16T02:00:00.000Z'),
    });

    const {
      summaryService,
      inputResolver,
      periodsService,
      branchRepo,
      attendanceRepo,
      employeeModel,
    } = buildServices([nyLeaver]);

    const aprWorkingDates = [
      '2026-04-01',
      '2026-04-02',
      '2026-04-03',
      '2026-04-04',
      '2026-04-06',
      '2026-04-07',
      '2026-04-08',
      '2026-04-09',
      '2026-04-10',
      '2026-04-11',
      '2026-04-13',
      '2026-04-14',
      '2026-04-15',
    ];
    (attendanceRepo.aggregateForPayrollPeriod as jest.Mock).mockResolvedValue(
      aprWorkingDates.map((d) => ({
        employeeId: nyLeaver._id,
        attendanceDate: d,
        recordCount: 1,
        status: AttendanceStatus.PRESENT,
        statuses: [AttendanceStatus.PRESENT],
        isLate: false,
        lateMinutes: 0,
        isEarlyDeparture: false,
        earlyDepartureMinutes: 0,
        totalWorkMinutes: 480,
        totalBreakMinutes: 60,
        overtimeMinutes: 0,
        regularizationId: null,
        leaveRequestId: null,
        checkInTime: null,
      })),
    );

    (branchRepo.findByIds as jest.Mock).mockResolvedValue([
      {
        _id: nyBranchId,
        name: 'NY Office',
        timezone: 'America/New_York',
        isActive: true,
      },
    ]);
    (employeeModel as unknown as { find?: jest.Mock }).find = jest.fn(() => ({
      select: () => ({
        sort: () => ({
          lean: () => ({
            exec: () => Promise.resolve([nyLeaver]),
          }),
        }),
      }),
    }));

    const summaryRes =
      await summaryService.getPeriodAttendanceSummary(periodId);
    expect(summaryRes.employees).toHaveLength(1);
    expect(summaryRes.employees[0].effectiveEndDate).toBe('2026-04-15');
    expect(summaryRes.employees[0].tenureCalendarDays).toBe(15);

    const singleResolved = await inputResolver.resolve(periodId, nyLeaver._id);
    expect(singleResolved.leaveAndAttendance.tenureCalendarDays).toBe(15);
    expect(singleResolved.payableDays).toBe(15);

    const batchContext =
      await inputResolver.preparePeriodBatchContext(periodId);
    expect(batchContext.eligibleTargets).toHaveLength(1);
    expect(batchContext.eligibleTargets[0].tenure.effectiveEndStr).toBe(
      '2026-04-15',
    );
    expect(batchContext.eligibleTargets[0].tenure.eligibleDays).toBe(15);

    // If 2026-04-16 were wrongly included in eligibility, evaluatePeriodAnomalies would flag UNFINALIZED_MISSING_DAYS
    const anomalies = await periodsService.evaluatePeriodAnomalies(period);
    expect(anomalies.blockingFindings).toHaveLength(0);
  });

  it('produces identical overlapping-leave, placeholder-half-day, and anomaly metrics between summary and authoritative resolver', async () => {
    const emp = makeEmployee('EMP-SYNC');
    const halfLeaveId = new Types.ObjectId();
    const { summaryService, inputResolver, attendanceRepo, leaveRepo } =
      buildServices([emp]);

    (attendanceRepo.aggregateForPayrollPeriod as jest.Mock).mockResolvedValue([
      {
        employeeId: emp._id,
        attendanceDate: '2026-04-01',
        recordCount: 1,
        status: AttendanceStatus.ON_LEAVE,
        statuses: [AttendanceStatus.ON_LEAVE],
        isLate: false,
        lateMinutes: 0,
        isEarlyDeparture: false,
        earlyDepartureMinutes: 0,
        totalWorkMinutes: 0,
        totalBreakMinutes: 0,
        overtimeMinutes: 0,
        regularizationId: null,
        leaveRequestId: null,
        checkInTime: null,
      },
      {
        employeeId: emp._id,
        attendanceDate: '2026-04-02',
        recordCount: 1,
        status: AttendanceStatus.HALF_DAY,
        statuses: [AttendanceStatus.HALF_DAY],
        isLate: false,
        lateMinutes: 0,
        isEarlyDeparture: false,
        earlyDepartureMinutes: 0,
        totalWorkMinutes: 0,
        totalBreakMinutes: 0,
        overtimeMinutes: 0,
        regularizationId: null,
        leaveRequestId: halfLeaveId,
        checkInTime: null,
      },
    ]);

    (leaveRepo.findOverlappingForEmployees as jest.Mock).mockResolvedValue([
      {
        _id: new Types.ObjectId(),
        employeeId: emp._id,
        leaveTypeId: new Types.ObjectId(),
        leaveTypeSnapshot: {
          name: 'Casual Leave',
          code: 'CL',
          isPaid: true,
          allowHalfDay: true,
          deductWeekends: false,
          deductHolidays: false,
        },
        startDate: '2026-04-01',
        endDate: '2026-04-01',
        totalDays: 1,
        isHalfDay: false,
        halfDaySession: null,
        excludedDates: [],
        status: LeaveRequestStatus.APPROVED,
      },
      {
        _id: new Types.ObjectId(),
        employeeId: emp._id,
        leaveTypeId: new Types.ObjectId(),
        leaveTypeSnapshot: {
          name: 'Loss Of Pay',
          code: 'LWP',
          isPaid: false,
          allowHalfDay: true,
          deductWeekends: false,
          deductHolidays: false,
        },
        startDate: '2026-04-01',
        endDate: '2026-04-01',
        totalDays: 1,
        isHalfDay: false,
        halfDaySession: null,
        excludedDates: [],
        status: LeaveRequestStatus.APPROVED,
      },
      {
        _id: halfLeaveId,
        employeeId: emp._id,
        leaveTypeId: new Types.ObjectId(),
        leaveTypeSnapshot: {
          name: 'Casual Leave',
          code: 'CL',
          isPaid: true,
          allowHalfDay: true,
          deductWeekends: false,
          deductHolidays: false,
        },
        startDate: '2026-04-02',
        endDate: '2026-04-02',
        totalDays: 0.5,
        isHalfDay: true,
        halfDaySession: 'FIRST_HALF',
        excludedDates: [],
        status: LeaveRequestStatus.APPROVED,
      },
    ]);

    const summaryRes =
      await summaryService.getPeriodAttendanceSummary(periodId);
    const resolved = await inputResolver.resolve(periodId, emp._id);
    const sEmp = summaryRes.employees[0];
    const r = resolved.leaveAndAttendance;

    expect(sEmp.halfDays).toBe(r.halfDays);
    expect(sEmp.halfDays).toBe(0);
    expect(sEmp.presentDays).toBe(r.presentDays);
    expect(sEmp.leaveSummary.paidLeaveDays).toBe(r.paidLeaveDays);
    expect(sEmp.leaveSummary.unpaidLeaveDays).toBe(r.unpaidLeaveDays);
    expect(sEmp.anomalies.warnings).toEqual(r.warnings);
    expect(sEmp.anomalies.warnings).toEqual(
      expect.arrayContaining([
        'OVERLAPPING_LEAVE_REQUESTS',
        'CONFLICTING_LEAVE_CLASSIFICATION',
        'LEAVE_ATTENDANCE_MISMATCH',
      ]),
    );
  });

  it('F-02: consistently falls back to DEFAULT_TIMEZONE (Asia/Kolkata) across summary, resolver, batch prep, and anomaly check when branch timezone is missing or branch is deleted, while preserving valid branch timezones', async () => {
    const deletedBranchId = new Types.ObjectId();
    const blankTzBranchId = new Types.ObjectId();
    const nyBranchId = new Types.ObjectId();
    const mayPeriod: PayrollPeriodLean = {
      ...period,
      _id: new Types.ObjectId(),
      periodName: 'May 2026 Payroll',
      periodCode: 'PR-2026-05',
      startDate: new Date('2026-05-01T00:00:00.000Z'),
      endDate: new Date('2026-05-31T00:00:00.000Z'),
      paymentDate: new Date('2026-06-01T00:00:00.000Z'),
      month: 5,
      year: 2026,
    };

    // 2026-04-30T20:00:00.000Z is:
    // - 2026-05-01 01:30 in Asia/Kolkata (DEFAULT_TIMEZONE) -> eligible on 2026-05-01 in May!
    // - 2026-04-30 in UTC or America/New_York -> EXITED_BEFORE_PERIOD in May!
    const boundaryExitTs = new Date('2026-04-30T20:00:00.000Z');
    const empDeletedBranch = makeEmployee('EMP-DEL-BR', {
      branchId: deletedBranchId,
      employmentStatus: EmploymentStatus.RESIGNED,
      lastWorkingDate: boundaryExitTs,
    });
    const empBlankTzBranch = makeEmployee('EMP-BLANK-TZ', {
      branchId: blankTzBranchId,
      employmentStatus: EmploymentStatus.RESIGNED,
      lastWorkingDate: boundaryExitTs,
    });
    const empNyBranch = makeEmployee('EMP-NY-VALID', {
      branchId: nyBranchId,
      employmentStatus: EmploymentStatus.RESIGNED,
      lastWorkingDate: boundaryExitTs,
    });

    const allEmps = [empDeletedBranch, empBlankTzBranch, empNyBranch];
    const {
      summaryService,
      inputResolver,
      periodsService,
      branchRepo,
      attendanceRepo,
      employeeModel,
    } = buildServices(allEmps);

    // Point periodRepo.findById at May period
    (
      summaryService as unknown as {
        payrollPeriodRepository: { findById: jest.Mock };
      }
    ).payrollPeriodRepository.findById.mockResolvedValue(mayPeriod);

    // Simulate deletedBranchId absent from findByIds, blankTzBranchId having empty timezone, nyBranchId having America/New_York
    (branchRepo.findByIds as jest.Mock).mockResolvedValue([
      {
        _id: blankTzBranchId,
        name: 'Blank TZ Branch',
        timezone: '   ',
        isActive: true,
      },
      {
        _id: nyBranchId,
        name: 'NY Branch',
        timezone: 'America/New_York',
        isActive: true,
      },
    ]);
    (employeeModel as unknown as { find?: jest.Mock }).find = jest.fn(() => ({
      select: () => ({
        sort: () => ({
          lean: () => ({
            exec: () => Promise.resolve(allEmps),
          }),
        }),
      }),
    }));
    (attendanceRepo.aggregateForPayrollPeriod as jest.Mock).mockResolvedValue([
      {
        employeeId: empDeletedBranch._id,
        attendanceDate: '2026-05-01',
        recordCount: 1,
        status: AttendanceStatus.PRESENT,
        statuses: [AttendanceStatus.PRESENT],
        isLate: false,
        lateMinutes: 0,
        isEarlyDeparture: false,
        earlyDepartureMinutes: 0,
        totalWorkMinutes: 480,
        totalBreakMinutes: 60,
        overtimeMinutes: 0,
        regularizationId: null,
        leaveRequestId: null,
        checkInTime: null,
      },
      {
        employeeId: empBlankTzBranch._id,
        attendanceDate: '2026-05-01',
        recordCount: 1,
        status: AttendanceStatus.PRESENT,
        statuses: [AttendanceStatus.PRESENT],
        isLate: false,
        lateMinutes: 0,
        isEarlyDeparture: false,
        earlyDepartureMinutes: 0,
        totalWorkMinutes: 480,
        totalBreakMinutes: 60,
        overtimeMinutes: 0,
        regularizationId: null,
        leaveRequestId: null,
        checkInTime: null,
      },
    ]);

    const summaryRes = await summaryService.getPeriodAttendanceSummary(
      mayPeriod._id,
    );
    expect(summaryRes.employees.map((e) => e.employeeCode)).toEqual([
      'EMP-DEL-BR',
      'EMP-BLANK-TZ',
    ]);
    expect(summaryRes.employees[0].effectiveEndDate).toBe('2026-05-01');
    expect(summaryRes.employees[1].effectiveEndDate).toBe('2026-05-01');

    const batchContext = await inputResolver.preparePeriodBatchContext(
      mayPeriod._id,
    );
    expect(
      batchContext.eligibleTargets.map((t) => t.employee.employeeCode),
    ).toEqual(['EMP-DEL-BR', 'EMP-BLANK-TZ']);
    expect(batchContext.eligibleTargets[0].tenure.effectiveEndStr).toBe(
      '2026-05-01',
    );
    expect(batchContext.eligibleTargets[1].tenure.effectiveEndStr).toBe(
      '2026-05-01',
    );
    expect(batchContext.ineligibleEmployees).toEqual([
      expect.objectContaining({
        employeeCode: 'EMP-NY-VALID',
        reason: 'EXITED_BEFORE_PERIOD',
      }),
    ]);

    const delSingle = await inputResolver.resolve(
      mayPeriod._id,
      empDeletedBranch._id,
    );
    expect(delSingle.leaveAndAttendance.tenureCalendarDays).toBe(1);
    const blankSingle = await inputResolver.resolve(
      mayPeriod._id,
      empBlankTzBranch._id,
    );
    expect(blankSingle.leaveAndAttendance.tenureCalendarDays).toBe(1);
    await expect(
      inputResolver.resolve(mayPeriod._id, empNyBranch._id),
    ).rejects.toThrow();

    // Anomaly evaluation also treats both default-timezone employees as eligible on 2026-05-01 (no missing-day blockers when PRESENT exists)
    const anomalies = await periodsService.evaluatePeriodAnomalies(mayPeriod);
    expect(anomalies.blockingFindings).toEqual([]);
  });
});
