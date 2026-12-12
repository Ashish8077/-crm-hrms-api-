import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { PayrollPeriodRepository } from '../../payroll-periods/repositories/payroll-period.repository';
import { PayrollPeriodLean } from '../../payroll-periods/schemas/payroll-period.schema';
import { PayrollPeriodStatus } from '../../payroll-periods/constants/payroll-period.constant';
import {
  PayrollLeaveAttendanceResolution,
  PayrollLeaveAttendanceResolverService,
  PreloadedPeriodCalendarContext,
} from '../../payroll-periods/services/payroll-leave-attendance-resolver.service';
import { roundPayrollDays } from '../../payroll-periods/utils/payroll-calendar.util';
import {
  Employee,
  EmployeeDocument,
} from '../../employees/schemas/employee.schema';
import { EmployeeLean } from '../../employees/repositories/employee.repository';
import {
  PayrollPeriodEligibilityResult,
  evaluateEmployeePayrollPeriodEligibility,
} from '../../employees/utils/payroll-eligibility.util';
import { EmployeeSalaryRepository } from '../../employee-salaries/repositories/employee-salary.repository';
import { EmployeeSalaryLean } from '../../employee-salaries/schemas/employee-salary.schema';
import { normalizeEffectiveDate } from '../../employee-salaries/constants/employee-salary.constant';
import { StructureComponentPercentageBasis } from '../../salary-structures/constants/salary-structure.constant';
import { SalaryStructureRepository } from '../../salary-structures/repositories/salary-structure.repository';
import {
  SalaryStructureComponentItem,
  SalaryStructureLean,
} from '../../salary-structures/schemas/salary-structure.schema';
import { PayrollSettingsRepository } from '../../payroll-configuration/repositories/payroll-settings.repository';
import { PayrollCalculationRuleRepository } from '../../payroll-configuration/repositories/payroll-calculation-rule.repository';
import {
  NegativeNetPayPolicy,
  PAYROLL_CONFIGURATION_DEFAULTS,
  PayrollProrationPolicy,
  PayrollRoundingMode,
} from '../../payroll-configuration/constants/payroll-configuration.constant';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { ATTENDANCE_CONSTANTS } from '../../attendance/constants/attendance.constant';
import {
  ALLOWED_CALCULATION_PERIOD_STATUSES,
  calculateCalendarDaysInclusive,
} from '../constants/payroll-calculation.constant';

export interface ResolvedPayrollConfiguration {
  payrollSettingsId: string | null;
  payrollSettingsVersion: number | null;
  payrollCalculationRuleId: string | null;
  payrollCalculationRuleVersion: number | null;
  currency: string;
  roundingMode: PayrollRoundingMode;
  roundingPrecision: number;
  prorationPolicy: PayrollProrationPolicy;
  prorateFixedComponents: boolean;
  prorateDeductions: boolean;
  prorateEmployerContributions: boolean;
  negativeNetPayPolicy: NegativeNetPayPolicy;
  fixedWorkingDaysPerMonth: number | null;
  componentExecutionOrder: string[];
}

export type SalaryInputSource =
  'ASSIGNMENT_SNAPSHOT' | 'LEGACY_MASTER_FALLBACK';

export interface ResolvedPayrollInputs {
  period: PayrollPeriodLean;
  employee: EmployeeLean;
  salaryAssignment: EmployeeSalaryLean;
  salaryStructure: SalaryStructureLean;
  salaryInputSource?: SalaryInputSource;
  configuration: ResolvedPayrollConfiguration;
  leaveAndAttendance: PayrollLeaveAttendanceResolution;
  calendarDays: number;
  payableDays: number;
}

export interface BatchPayrollInputFailure {
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  errorCode: string;
  message: string;
}

export interface EligiblePeriodTarget {
  employee: EmployeeLean;
  tenure: Extract<PayrollPeriodEligibilityResult, { eligible: true }>;
}

export interface PeriodBatchProcessingContext {
  period: PayrollPeriodLean;
  periodStartStr: string;
  periodEndStr: string;
  calendarDays: number;
  configuration: ResolvedPayrollConfiguration;
  isPayrollProcessingEnabled: boolean;
  eligibleTargets: EligiblePeriodTarget[];
  ineligibleEmployees: Array<{
    employeeId: string;
    employeeCode: string;
    reason: string;
  }>;
  calendarContext: PreloadedPeriodCalendarContext;
}

export interface BatchPayrollInputResolutionResult {
  period: PayrollPeriodLean;
  calendarDays: number;
  configuration: ResolvedPayrollConfiguration;
  resolved: ResolvedPayrollInputs[];
  failures: BatchPayrollInputFailure[];
}

@Injectable()
export class PayrollInputResolver {
  constructor(
    private readonly payrollPeriodRepository: PayrollPeriodRepository,
    @InjectModel(Employee.name)
    private readonly employeeModel: Model<EmployeeDocument>,
    private readonly employeeSalaryRepository: EmployeeSalaryRepository,
    private readonly salaryStructureRepository: SalaryStructureRepository,
    private readonly payrollSettingsRepository: PayrollSettingsRepository,
    private readonly payrollCalculationRuleRepository: PayrollCalculationRuleRepository,
    private readonly payrollLeaveAttendanceResolver: PayrollLeaveAttendanceResolverService,
  ) {}

  async resolve(
    payrollPeriodId: Types.ObjectId,
    employeeId: Types.ObjectId,
  ): Promise<ResolvedPayrollInputs> {
    const [period, employeeRaw, allAssignments, settingsDoc, ruleDoc] =
      await Promise.all([
        this.payrollPeriodRepository.findById(payrollPeriodId),
        this.employeeModel
          .findById(employeeId)
          .lean<EmployeeLean | null>()
          .exec(),
        this.employeeSalaryRepository.findAllByEmployeeId(employeeId),
        this.payrollSettingsRepository.findActive(),
        this.payrollCalculationRuleRepository.findActive(),
      ]);

    const {
      period: validPeriod,
      calendarDays,
      periodStartStr,
      periodEndStr,
    } = this.validatePeriod(payrollPeriodId, period);

    if (!employeeRaw) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        `Employee '${employeeId.toString()}' not found.`,
        HttpStatus.NOT_FOUND,
      );
    }

    let branchTimezone: string = ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;
    if (
      typeof this.payrollLeaveAttendanceResolver.resolveBranchTimezoneMap ===
        'function' &&
      employeeRaw.branchId
    ) {
      const tzMap =
        await this.payrollLeaveAttendanceResolver.resolveBranchTimezoneMap([
          employeeRaw.branchId,
        ]);
      branchTimezone =
        tzMap.get(employeeRaw.branchId.toHexString()) ??
        ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;
    }

    const decision = this.resolveEligibleTenureDecision(
      employeeRaw,
      validPeriod,
      periodStartStr,
      periodEndStr,
      branchTimezone,
    );

    const salaryAssignment = this.resolveEligibleSalaryAssignment(
      employeeRaw.employeeCode,
      validPeriod,
      decision.effectiveTenureStart,
      decision.effectiveTenureEnd,
      allAssignments,
    );

    const usesSnapshot = this.hasCompleteSalarySnapshot(salaryAssignment);
    const needsStructureMetaLookup =
      !usesSnapshot ||
      !salaryAssignment.salarySnapshot?.salaryStructureCode ||
      !salaryAssignment.salarySnapshot?.salaryStructureName;

    const [fetchedStructure, leaveAndAttendance] = await Promise.all([
      needsStructureMetaLookup
        ? this.salaryStructureRepository.findById(
            salaryAssignment.salaryStructureId,
          )
        : Promise.resolve(null),
      this.payrollLeaveAttendanceResolver.resolveForEmployee({
        periodStartStr,
        periodEndStr,
        target: {
          employee: employeeRaw,
          tenure: decision,
        },
      }),
    ]);

    const salaryStructure = usesSnapshot
      ? this.buildStructureFromSnapshot(salaryAssignment, fetchedStructure)
      : fetchedStructure;
    const salaryInputSource: SalaryInputSource = usesSnapshot
      ? 'ASSIGNMENT_SNAPSHOT'
      : 'LEGACY_MASTER_FALLBACK';

    this.validateSalaryStructure(salaryStructure, salaryAssignment);

    const configuration = this.buildConfigurationSnapshot(settingsDoc, ruleDoc);
    const payableDays = this.computeAuthoritativePayableDays({
      calendarDays,
      tenureCalendarDays: decision.eligibleDays,
      leaveAndAttendance,
      configuration,
    });

    return {
      period: validPeriod,
      employee: employeeRaw,
      salaryAssignment,
      salaryStructure: salaryStructure!,
      salaryInputSource,
      configuration,
      leaveAndAttendance,
      calendarDays,
      payableDays,
    };
  }

  /**
   * Prepares period validation, configuration, eligible employee targets, and preloaded branch/holiday/weekly-off
   * calendar context ONCE per batch run or completion check so subsequent chunks avoid duplicate global queries.
   */
  async preparePeriodBatchContext(
    payrollPeriodId: Types.ObjectId,
    options?: {
      employeeIds?: Types.ObjectId[];
      allowCompletedStatus?: boolean;
      allowApprovedStatus?: boolean;
      allowFinalizedStatus?: boolean;
    },
  ): Promise<PeriodBatchProcessingContext> {
    const employeeFilter: Record<string, unknown> = { deletedAt: null };
    if (options?.employeeIds && options.employeeIds.length > 0) {
      employeeFilter._id = { $in: options.employeeIds };
    }

    const [period, employees, settingsDoc, ruleDoc] = await Promise.all([
      this.payrollPeriodRepository.findById(payrollPeriodId),
      this.employeeModel
        .find(employeeFilter)
        .select(
          '_id employeeCode firstName lastName employmentStatus dateOfJoining lastWorkingDate terminationDate branchId',
        )
        .sort({ employeeCode: 1, _id: 1 })
        .lean<EmployeeLean[]>()
        .exec(),
      this.payrollSettingsRepository.findActive(),
      this.payrollCalculationRuleRepository.findActive(),
    ]);

    const {
      period: validPeriod,
      calendarDays,
      periodStartStr,
      periodEndStr,
    } = this.validatePeriod(payrollPeriodId, period, {
      allowCompletedStatus: options?.allowCompletedStatus,
      allowApprovedStatus: options?.allowApprovedStatus,
      allowFinalizedStatus: options?.allowFinalizedStatus,
    });
    const configuration = this.buildConfigurationSnapshot(settingsDoc, ruleDoc);
    const isPayrollProcessingEnabled =
      settingsDoc?.isPayrollProcessingEnabled !== false;

    const branchIdMap = new Map<string, Types.ObjectId>();
    for (const emp of employees) {
      if (emp.branchId) {
        branchIdMap.set(emp.branchId.toHexString(), emp.branchId);
      }
    }

    const calendarContext =
      typeof this.payrollLeaveAttendanceResolver.preloadCalendarContext ===
      'function'
        ? await this.payrollLeaveAttendanceResolver.preloadCalendarContext({
            periodStartStr,
            periodEndStr,
            branchIds: Array.from(branchIdMap.values()),
          })
        : {
            periodDates: [],
            branchTimezoneMap: new Map<string, string>(),
            calendarLookup: {
              weeklyOffConfigsByBranch: new Map(),
              companyWeeklyOffConfigs: [],
              holidaysByBranch: new Map(),
              globalHolidays: new Set<string>(),
            },
            branchDayCache: new Map(),
          };

    const eligibleTargets: EligiblePeriodTarget[] = [];
    const ineligibleEmployees: Array<{
      employeeId: string;
      employeeCode: string;
      reason: string;
    }> = [];

    for (const emp of employees) {
      const empBranchTimezone =
        (emp.branchId
          ? calendarContext.branchTimezoneMap.get(emp.branchId.toHexString())
          : undefined) ?? ATTENDANCE_CONSTANTS.DEFAULT_TIMEZONE;
      const decision = evaluateEmployeePayrollPeriodEligibility(
        emp,
        periodStartStr,
        periodEndStr,
        empBranchTimezone,
      );
      if (decision.eligible) {
        eligibleTargets.push({ employee: emp, tenure: decision });
      } else {
        ineligibleEmployees.push({
          employeeId: emp._id.toHexString(),
          employeeCode: emp.employeeCode,
          reason: decision.reason,
        });
      }
    }

    return {
      period: validPeriod,
      periodStartStr,
      periodEndStr,
      calendarDays,
      configuration,
      isPayrollProcessingEnabled,
      eligibleTargets,
      ineligibleEmployees,
      calendarContext,
    };
  }

  /**
   * Resolves inputs for a bounded chunk of pre-validated eligible targets using preloaded calendar/config context
   * and an optional shared salary structure cache across chunks.
   */
  async resolveChunkWithContext(
    chunkTargets: EligiblePeriodTarget[],
    context: PeriodBatchProcessingContext,
    structureCache: Map<string, SalaryStructureLean> = new Map(),
  ): Promise<{
    resolved: ResolvedPayrollInputs[];
    failures: BatchPayrollInputFailure[];
  }> {
    if (chunkTargets.length === 0) {
      return { resolved: [], failures: [] };
    }

    const chunkIds = chunkTargets.map((t) => t.employee._id);
    const [allAssignments, leaveAttendanceByEmp] = await Promise.all([
      this.employeeSalaryRepository.findAllByEmployeeIds(chunkIds),
      this.payrollLeaveAttendanceResolver.resolveBatch({
        periodStartStr: context.periodStartStr,
        periodEndStr: context.periodEndStr,
        targets: chunkTargets,
        preloadedCalendar: context.calendarContext,
      }),
    ]);

    const assignmentsByEmp = new Map<string, EmployeeSalaryLean[]>();
    for (const assignment of allAssignments) {
      const empKey = assignment.employeeId.toHexString();
      const list = assignmentsByEmp.get(empKey);
      if (list) {
        list.push(assignment);
      } else {
        assignmentsByEmp.set(empKey, [assignment]);
      }
    }

    const failures: BatchPayrollInputFailure[] = [];
    const matchedAssignments: Array<{
      employee: EmployeeLean;
      tenure: Extract<PayrollPeriodEligibilityResult, { eligible: true }>;
      assignment: EmployeeSalaryLean;
      leaveAndAttendance: PayrollLeaveAttendanceResolution;
    }> = [];
    const uncachedStructureIds = new Map<string, Types.ObjectId>();

    for (const target of chunkTargets) {
      const empKey = target.employee._id.toHexString();
      const empName =
        `${target.employee.firstName ?? ''} ${target.employee.lastName ?? ''}`.trim() ||
        target.employee.employeeCode;
      try {
        const assignment = this.resolveEligibleSalaryAssignment(
          target.employee.employeeCode,
          context.period,
          target.tenure.effectiveTenureStart,
          target.tenure.effectiveTenureEnd,
          assignmentsByEmp.get(empKey) ?? [],
        );
        const leaveAndAttendance = leaveAttendanceByEmp.get(empKey);
        if (!leaveAndAttendance) {
          throw new AppError(
            ErrorCode.INTERNAL_SERVER_ERROR,
            `Missing leave & attendance reconciliation for employee '${target.employee.employeeCode}'.`,
            HttpStatus.INTERNAL_SERVER_ERROR,
          );
        }
        const usesSnapshot = this.hasCompleteSalarySnapshot(assignment);
        const needsMetaLookup =
          !usesSnapshot ||
          !assignment.salarySnapshot?.salaryStructureCode ||
          !assignment.salarySnapshot?.salaryStructureName;
        const structKey = assignment.salaryStructureId.toHexString();
        if (needsMetaLookup && !structureCache.has(structKey)) {
          uncachedStructureIds.set(structKey, assignment.salaryStructureId);
        }
        matchedAssignments.push({
          employee: target.employee,
          tenure: target.tenure,
          assignment,
          leaveAndAttendance,
        });
      } catch (error) {
        failures.push({
          employeeId: empKey,
          employeeCode: target.employee.employeeCode,
          employeeName: empName,
          errorCode:
            error instanceof AppError ? error.code : ErrorCode.VALIDATION_ERROR,
          message:
            error instanceof Error
              ? error.message
              : 'Failed to resolve salary assignment',
        });
      }
    }

    if (uncachedStructureIds.size > 0) {
      const fetchedStructures = await this.salaryStructureRepository.findByIds(
        Array.from(uncachedStructureIds.values()),
      );
      for (const s of fetchedStructures) {
        structureCache.set(s._id.toHexString(), s);
      }
    }

    const resolved: ResolvedPayrollInputs[] = [];
    for (const item of matchedAssignments) {
      const cachedMetaStructure =
        structureCache.get(item.assignment.salaryStructureId.toHexString()) ??
        null;
      const usesSnapshot = this.hasCompleteSalarySnapshot(item.assignment);
      const structure = usesSnapshot
        ? this.buildStructureFromSnapshot(item.assignment, cachedMetaStructure)
        : cachedMetaStructure;
      const salaryInputSource: SalaryInputSource = usesSnapshot
        ? 'ASSIGNMENT_SNAPSHOT'
        : 'LEGACY_MASTER_FALLBACK';
      const empName =
        `${item.employee.firstName ?? ''} ${item.employee.lastName ?? ''}`.trim() ||
        item.employee.employeeCode;
      try {
        this.validateSalaryStructure(structure, item.assignment);
        const payableDays = this.computeAuthoritativePayableDays({
          calendarDays: context.calendarDays,
          tenureCalendarDays: item.tenure.eligibleDays,
          leaveAndAttendance: item.leaveAndAttendance,
          configuration: context.configuration,
        });
        resolved.push({
          period: context.period,
          employee: item.employee,
          salaryAssignment: item.assignment,
          salaryStructure: structure!,
          salaryInputSource,
          configuration: context.configuration,
          leaveAndAttendance: item.leaveAndAttendance,
          calendarDays: context.calendarDays,
          payableDays,
        });
      } catch (error) {
        failures.push({
          employeeId: item.employee._id.toHexString(),
          employeeCode: item.employee.employeeCode,
          employeeName: empName,
          errorCode:
            error instanceof AppError ? error.code : ErrorCode.VALIDATION_ERROR,
          message:
            error instanceof Error
              ? error.message
              : 'Failed to validate salary structure',
        });
      }
    }

    return { resolved, failures };
  }

  /**
   * Batch-resolves authoritative payroll calculation inputs (including leave & attendance LOP)
   * for up to 1,000+ employees in a constant number of bulk database queries (zero N+1).
   */
  async resolveBatchForPeriod(
    payrollPeriodId: Types.ObjectId,
    employeeIds?: Types.ObjectId[],
  ): Promise<BatchPayrollInputResolutionResult> {
    const context = await this.preparePeriodBatchContext(payrollPeriodId, {
      employeeIds,
    });

    const failures: BatchPayrollInputFailure[] =
      context.ineligibleEmployees.map((e) => ({
        employeeId: e.employeeId,
        employeeCode: e.employeeCode,
        employeeName: e.employeeCode,
        errorCode:
          e.reason === 'SOFT_DELETED'
            ? ErrorCode.RESOURCE_NOT_FOUND
            : ErrorCode.VALIDATION_ERROR,
        message: `Employee '${e.employeeCode}' is ineligible (${e.reason}).`,
      }));

    if (context.eligibleTargets.length === 0) {
      return {
        period: context.period,
        calendarDays: context.calendarDays,
        configuration: context.configuration,
        resolved: [],
        failures,
      };
    }

    const chunkResult = await this.resolveChunkWithContext(
      context.eligibleTargets,
      context,
    );

    return {
      period: context.period,
      calendarDays: context.calendarDays,
      configuration: context.configuration,
      resolved: chunkResult.resolved,
      failures: [...failures, ...chunkResult.failures],
    };
  }

  private validatePeriod(
    payrollPeriodId: Types.ObjectId,
    period: PayrollPeriodLean | null,
    options?: {
      allowCompletedStatus?: boolean;
      allowApprovedStatus?: boolean;
      allowFinalizedStatus?: boolean;
    },
  ): {
    period: PayrollPeriodLean;
    calendarDays: number;
    periodStartStr: string;
    periodEndStr: string;
  } {
    if (!period || period.deletedAt !== null) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        `Payroll period '${payrollPeriodId.toString()}' not found.`,
        HttpStatus.NOT_FOUND,
      );
    }

    if (
      period.status === PayrollPeriodStatus.FINALIZED &&
      !options?.allowFinalizedStatus
    ) {
      throw new AppError(
        ErrorCode.CONCURRENT_MODIFICATION,
        `Payroll period '${period.periodCode}' is FINALIZED and locked. Calculations are not permitted.`,
        HttpStatus.CONFLICT,
      );
    }

    const allowedStatuses: PayrollPeriodStatus[] = [
      ...ALLOWED_CALCULATION_PERIOD_STATUSES,
    ];
    if (options?.allowCompletedStatus) {
      allowedStatuses.push(PayrollPeriodStatus.COMPLETED);
    }
    if (options?.allowApprovedStatus) {
      allowedStatuses.push(PayrollPeriodStatus.APPROVED);
    }
    if (options?.allowFinalizedStatus) {
      allowedStatuses.push(PayrollPeriodStatus.FINALIZED);
    }

    if (!allowedStatuses.includes(period.status)) {
      throw new AppError(
        ErrorCode.CONCURRENT_MODIFICATION,
        `Payroll period '${period.periodCode}' is in '${period.status}' status. Allowed statuses for calculation: ${ALLOWED_CALCULATION_PERIOD_STATUSES.join(', ')}.`,
        HttpStatus.CONFLICT,
      );
    }

    const calendarDays = calculateCalendarDaysInclusive(
      period.startDate,
      period.endDate,
    );
    if (calendarDays <= 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Payroll period '${period.periodCode}' has invalid calendar days (${calendarDays}).`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const periodStartStr = normalizeEffectiveDate(period.startDate)
      .toISOString()
      .slice(0, 10);
    const periodEndStr = normalizeEffectiveDate(period.endDate)
      .toISOString()
      .slice(0, 10);

    return { period, calendarDays, periodStartStr, periodEndStr };
  }

  private hasCompleteSalarySnapshot(assignment: EmployeeSalaryLean): boolean {
    const snap = assignment.salarySnapshot;
    if (!snap || !snap.salaryBasis || !snap.salaryFrequency) {
      return false;
    }
    const totalComponents =
      (snap.earnings?.length ?? 0) +
      (snap.employeeDeductions?.length ?? 0) +
      (snap.employerContributions?.length ?? 0);
    return totalComponents > 0;
  }

  private buildStructureFromSnapshot(
    assignment: EmployeeSalaryLean,
    fallbackMeta?: Pick<SalaryStructureLean, 'code' | 'name'> | null,
  ): SalaryStructureLean {
    const snap = assignment.salarySnapshot;
    const combined = [
      ...(snap.earnings ?? []).map((item, idx) => ({
        item,
        fallbackOrder: idx,
      })),
      ...(snap.employeeDeductions ?? []).map((item, idx) => ({
        item,
        fallbackOrder: 10_000 + idx,
      })),
      ...(snap.employerContributions ?? []).map((item, idx) => ({
        item,
        fallbackOrder: 20_000 + idx,
      })),
    ];

    combined.sort((a, b) => {
      const orderA =
        typeof a.item.displayOrder === 'number'
          ? a.item.displayOrder
          : a.fallbackOrder;
      const orderB =
        typeof b.item.displayOrder === 'number'
          ? b.item.displayOrder
          : b.fallbackOrder;
      return orderA - orderB;
    });

    const components: SalaryStructureComponentItem[] = combined.map(
      ({ item }) => ({
        componentId: new Types.ObjectId(String(item.componentId)),
        calculationType: item.calculationType,
        amount: item.amount ?? null,
        percentage: item.percentage ?? null,
        percentageOf:
          (item.percentageOf as StructureComponentPercentageBasis | null) ??
          null,
      }),
    );

    return {
      _id: assignment.salaryStructureId,
      name:
        snap.salaryStructureName ??
        fallbackMeta?.name ??
        'Assigned Salary Structure',
      code:
        snap.salaryStructureCode ??
        fallbackMeta?.code ??
        assignment.salaryStructureId.toString(),
      description: null,
      salaryBasis: snap.salaryBasis ?? assignment.salaryBasis,
      salaryFrequency: snap.salaryFrequency ?? assignment.salaryFrequency,
      salaryAmount:
        typeof snap.inputSalaryAmount === 'number'
          ? snap.inputSalaryAmount
          : assignment.salaryAmount,
      components,
      isActive: true,
      createdBy: assignment.createdBy ?? null,
      updatedBy: assignment.updatedBy ?? null,
      createdAt: assignment.createdAt,
      updatedAt: assignment.updatedAt,
      __v:
        snap.salaryStructureVersion ?? assignment.salaryStructureVersion ?? 0,
    };
  }

  private validateSalaryStructure(
    salaryStructure: SalaryStructureLean | null,
    salaryAssignment: EmployeeSalaryLean,
  ): void {
    if (!salaryStructure) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        `Salary structure '${salaryAssignment.salaryStructureId.toString()}' referenced by assignment '${salaryAssignment._id.toString()}' not found.`,
        HttpStatus.NOT_FOUND,
      );
    }

    if (
      !salaryStructure.components ||
      salaryStructure.components.length === 0
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Salary structure '${salaryStructure.code}' contains no salary components.`,
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  private buildConfigurationSnapshot(
    settingsDoc: {
      _id?: Types.ObjectId;
      __v?: number;
      currency?: string;
      fixedWorkingDaysPerMonth?: number | null;
    } | null,
    ruleDoc: {
      _id?: Types.ObjectId;
      __v?: number;
      roundingMode?: PayrollRoundingMode;
      roundingPrecision?: number;
      prorationPolicy?: PayrollProrationPolicy;
      prorateFixedComponents?: boolean;
      prorateDeductions?: boolean;
      prorateEmployerContributions?: boolean;
      negativeNetPayPolicy?: NegativeNetPayPolicy;
      componentExecutionOrder?: string[];
    } | null,
  ): ResolvedPayrollConfiguration {
    return {
      payrollSettingsId: settingsDoc?._id?.toString() ?? null,
      payrollSettingsVersion: settingsDoc?.__v ?? null,
      payrollCalculationRuleId: ruleDoc?._id?.toString() ?? null,
      payrollCalculationRuleVersion: ruleDoc?.__v ?? null,
      currency:
        settingsDoc?.currency ?? PAYROLL_CONFIGURATION_DEFAULTS.CURRENCY,
      roundingMode:
        ruleDoc?.roundingMode ?? PAYROLL_CONFIGURATION_DEFAULTS.ROUNDING_MODE,
      roundingPrecision:
        ruleDoc?.roundingPrecision ??
        PAYROLL_CONFIGURATION_DEFAULTS.ROUNDING_PRECISION,
      prorationPolicy:
        ruleDoc?.prorationPolicy ??
        PAYROLL_CONFIGURATION_DEFAULTS.PRORATION_POLICY,
      prorateFixedComponents:
        ruleDoc?.prorateFixedComponents ??
        PAYROLL_CONFIGURATION_DEFAULTS.PRORATE_FIXED_COMPONENTS,
      prorateDeductions:
        ruleDoc?.prorateDeductions ??
        PAYROLL_CONFIGURATION_DEFAULTS.PRORATE_DEDUCTIONS,
      prorateEmployerContributions:
        ruleDoc?.prorateEmployerContributions ??
        PAYROLL_CONFIGURATION_DEFAULTS.PRORATE_EMPLOYER_CONTRIBUTIONS,
      negativeNetPayPolicy:
        ruleDoc?.negativeNetPayPolicy ??
        PAYROLL_CONFIGURATION_DEFAULTS.NEGATIVE_NET_PAY_POLICY,
      fixedWorkingDaysPerMonth: settingsDoc?.fixedWorkingDaysPerMonth ?? null,
      componentExecutionOrder: ruleDoc?.componentExecutionOrder ?? [],
    };
  }

  private computeAuthoritativePayableDays(params: {
    calendarDays: number;
    tenureCalendarDays: number;
    leaveAndAttendance: PayrollLeaveAttendanceResolution;
    configuration: ResolvedPayrollConfiguration;
  }): number {
    const {
      calendarDays,
      tenureCalendarDays,
      leaveAndAttendance,
      configuration,
    } = params;
    const {
      eligibleWorkingDays,
      presentDays,
      halfDays,
      paidLeaveDays,
      totalLopDays,
    } = leaveAndAttendance;

    // Full-month LOP: zero worked days, zero paid leave, and every scheduled working day is LOP
    const isFullPeriodLop =
      eligibleWorkingDays > 0 &&
      presentDays === 0 &&
      halfDays === 0 &&
      paidLeaveDays === 0 &&
      totalLopDays >= eligibleWorkingDays;

    if (configuration.prorationPolicy === PayrollProrationPolicy.WORKING_DAYS) {
      const fixedMonthlyWorkingDays = configuration.fixedWorkingDaysPerMonth;
      if (
        typeof fixedMonthlyWorkingDays !== 'number' ||
        !Number.isInteger(fixedMonthlyWorkingDays) ||
        fixedMonthlyWorkingDays < 1 ||
        fixedMonthlyWorkingDays > 31
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Payroll prorationPolicy WORKING_DAYS requires a valid integer fixedWorkingDaysPerMonth (1-31) in payroll settings.',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (isFullPeriodLop) {
        return 0;
      }
      const workingBase =
        tenureCalendarDays === calendarDays
          ? fixedMonthlyWorkingDays
          : Math.min(eligibleWorkingDays, fixedMonthlyWorkingDays);
      return roundPayrollDays(Math.max(0, workingBase - totalLopDays));
    }

    if (isFullPeriodLop) {
      return 0;
    }

    if (
      configuration.prorationPolicy === PayrollProrationPolicy.FIXED_30_DAYS
    ) {
      if (tenureCalendarDays === calendarDays) {
        return roundPayrollDays(Math.max(0, 30 - totalLopDays));
      }
      const fixedBase = Math.min(30, tenureCalendarDays);
      return roundPayrollDays(Math.max(0, fixedBase - totalLopDays));
    }

    return roundPayrollDays(Math.max(0, tenureCalendarDays - totalLopDays));
  }

  private resolveEligibleTenureDecision(
    employee: EmployeeLean,
    period: PayrollPeriodLean,
    periodStartStr: string,
    periodEndStr: string,
    branchTimezone?: string,
  ): Extract<PayrollPeriodEligibilityResult, { eligible: true }> {
    const decision = evaluateEmployeePayrollPeriodEligibility(
      employee,
      periodStartStr,
      periodEndStr,
      branchTimezone,
    );

    if (!decision.eligible) {
      switch (decision.reason) {
        case 'SOFT_DELETED':
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            `Employee '${employee.employeeCode}' is soft-deleted and ineligible for payroll calculation.`,
            HttpStatus.NOT_FOUND,
          );
        case 'MISSING_RELIABLE_EXIT_DATE':
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Employee '${employee.employeeCode}' has status '${employee.employmentStatus}' without a reliable effective exit date (lastWorkingDate or terminationDate) and is ineligible for payroll.`,
            HttpStatus.BAD_REQUEST,
          );
        case 'UNSUPPORTED_EMPLOYMENT_STATUS':
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Employee '${employee.employeeCode}' has unsupported employment status '${employee.employmentStatus}' for payroll.`,
            HttpStatus.BAD_REQUEST,
          );
        case 'JOINED_AFTER_PERIOD':
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Employee '${employee.employeeCode}' joined on ${decision.dateOfJoiningStr ?? 'unknown'}, after payroll period '${period.periodCode}' ended (${periodEndStr}). Ineligible for this payroll period.`,
            HttpStatus.BAD_REQUEST,
          );
        case 'EXITED_BEFORE_PERIOD':
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Employee '${employee.employeeCode}' left on ${decision.effectiveExitDateStr ?? 'unknown'}, before payroll period '${period.periodCode}' started (${periodStartStr}). Ineligible for this payroll period.`,
            HttpStatus.BAD_REQUEST,
          );
        default:
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Employee '${employee.employeeCode}' has invalid employment tenure window in period '${period.periodCode}'.`,
            HttpStatus.BAD_REQUEST,
          );
      }
    }

    return decision;
  }

  private resolveEligibleSalaryAssignment(
    employeeCode: string,
    period: PayrollPeriodLean,
    effectiveTenureStart: Date,
    effectiveTenureEnd: Date,
    assignments: EmployeeSalaryLean[],
  ): EmployeeSalaryLean {
    if (!assignments || assignments.length === 0) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        `No salary assignment found for employee '${employeeCode}'.`,
        HttpStatus.NOT_FOUND,
      );
    }

    const tenureStartMs = effectiveTenureStart.getTime();
    const tenureEndMs = effectiveTenureEnd.getTime();

    const coveringFullTenure: EmployeeSalaryLean[] = [];
    const overlappingPartial: EmployeeSalaryLean[] = [];

    for (const assignment of assignments) {
      const assignStartMs = normalizeEffectiveDate(
        assignment.effectiveFrom,
      ).getTime();
      const assignEndMs = assignment.effectiveTo
        ? normalizeEffectiveDate(assignment.effectiveTo).getTime()
        : Infinity;

      const coversStart = assignStartMs <= tenureStartMs;
      const coversEnd = assignEndMs > tenureEndMs;

      if (coversStart && coversEnd) {
        coveringFullTenure.push(assignment);
      } else if (assignStartMs <= tenureEndMs && assignEndMs > tenureStartMs) {
        overlappingPartial.push(assignment);
      }
    }

    if (coveringFullTenure.length > 1) {
      throw new AppError(
        ErrorCode.CONCURRENT_MODIFICATION,
        `Multiple ambiguous salary assignments (${coveringFullTenure.length}) cover tenure for employee '${employeeCode}' in payroll period '${period.periodCode}'.`,
        HttpStatus.CONFLICT,
      );
    }

    if (coveringFullTenure.length === 0) {
      if (overlappingPartial.length > 0) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Salary assignment does not cover the employee's active tenure (${effectiveTenureStart.toISOString().slice(0, 10)} to ${effectiveTenureEnd.toISOString().slice(0, 10)}) in payroll period '${period.periodCode}'. Salary revisions must align with the payroll cycle boundary and initial assignments must cover from joining date; mid-period salary revisions or partial coverage are not supported.`,
          HttpStatus.BAD_REQUEST,
        );
      }

      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        `No active salary assignment covers payroll period '${period.periodCode}' (${effectiveTenureStart.toISOString().slice(0, 10)} to ${effectiveTenureEnd.toISOString().slice(0, 10)}) for employee '${employeeCode}'.`,
        HttpStatus.NOT_FOUND,
      );
    }

    return coveringFullTenure[0];
  }
}
