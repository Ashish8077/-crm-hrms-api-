import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  PayrollPeriodStatus,
  PayrollProcessingStatus,
} from '../../payroll-periods/constants/payroll-period.constant';

export class HrEmployeeOverviewDto {
  @ApiProperty({ example: 1050 })
  totalEmployees!: number;

  @ApiProperty({ example: 980 })
  active!: number;

  @ApiProperty({ example: 35 })
  probation!: number;

  @ApiProperty({ example: 15 })
  noticePeriod!: number;

  @ApiProperty({ example: 20 })
  pendingApproval!: number;

  @ApiProperty({ example: 12 })
  resigned!: number;

  @ApiProperty({ example: 8 })
  terminated!: number;
}

export class HrTodayAttendanceDto {
  @ApiProperty({ example: '2026-11-30' })
  attendanceDate!: string;

  @ApiProperty({ example: 890 })
  present!: number;

  @ApiProperty({ example: 750 })
  currentlyCheckedIn!: number;

  @ApiProperty({ example: 45 })
  onBreak!: number;

  @ApiProperty({ example: 25 })
  late!: number;

  @ApiProperty({ example: 35 })
  onLeave!: number;

  @ApiProperty({ example: 10 })
  absentFinalized!: number;

  @ApiProperty({ example: 80 })
  notCheckedIn!: number;
}

export class HrLeaveOverviewDto {
  @ApiProperty({ example: 14 })
  pendingApprovals!: number;

  @ApiPropertyOptional({ example: 68 })
  approvedThisMonth?: number;

  @ApiPropertyOptional({ example: 5 })
  rejectedThisMonth?: number;
}

export class HrOnboardingOverviewDto {
  @ApiProperty({ example: 6 })
  awaitingHrApproval!: number;

  @ApiProperty({ example: 12 })
  inProgress!: number;

  @ApiProperty({ example: 45 })
  completed!: number;

  @ApiPropertyOptional({ example: 2 })
  pendingInvite?: number;
}

export class HrPayrollOverviewDto {
  @ApiProperty({ example: '655b1f92a101234567890123' })
  periodId!: string;

  @ApiProperty({ example: 'PAY-2026-11' })
  periodCode!: string;

  @ApiProperty({ example: 'November 2026 Payroll' })
  periodName!: string;

  @ApiProperty({ example: 2026 })
  year!: number;

  @ApiProperty({ example: 11 })
  month!: number;

  @ApiProperty({
    enum: PayrollPeriodStatus,
    example: PayrollPeriodStatus.PROCESSING,
  })
  status!: PayrollPeriodStatus;

  @ApiProperty({
    enum: PayrollProcessingStatus,
    example: PayrollProcessingStatus.PROCESSING,
  })
  processingStatus!: PayrollProcessingStatus;

  @ApiProperty({ example: 1015 })
  totalEligibleEmployees!: number;
}

export class HrPendingReimbursementByCurrencyDto {
  @ApiProperty({ example: 'INR' })
  currency!: string;

  @ApiProperty({ example: '145250.00' })
  amount!: string;
}

export class HrExpenseOverviewDto {
  @ApiProperty({ example: 8 })
  pendingManagerApprovals!: number;

  @ApiProperty({ example: 12 })
  pendingHrApprovals!: number;

  @ApiProperty({ example: 25 })
  approved!: number;

  @ApiProperty({ example: 110 })
  paid!: number;

  @ApiProperty({
    example: '145250.00',
    description:
      'Legacy pending reimbursement total for the default currency (INR) only. For multi-currency totals, use pendingReimbursementsByCurrency.',
  })
  totalPendingReimbursementAmount!: string;

  @ApiProperty({
    example: 'INR',
    description:
      'Default currency code associated with the legacy totalPendingReimbursementAmount field.',
  })
  currency!: string;

  @ApiProperty({
    type: [HrPendingReimbursementByCurrencyDto],
    example: [
      { currency: 'INR', amount: '145250.00' },
      { currency: 'USD', amount: '500.00' },
    ],
    description:
      'Total pending reimbursement amounts (manager + HR approval pending) broken down accurately by currency without cross-currency summing.',
  })
  pendingReimbursementsByCurrency!: HrPendingReimbursementByCurrencyDto[];
}

export class HrDashboardResponseDto {
  @ApiProperty({ type: HrEmployeeOverviewDto })
  employeeOverview!: HrEmployeeOverviewDto;

  @ApiProperty({ type: HrTodayAttendanceDto })
  todayAttendance!: HrTodayAttendanceDto;

  @ApiProperty({ type: HrLeaveOverviewDto })
  leaveOverview!: HrLeaveOverviewDto;

  @ApiProperty({ type: HrOnboardingOverviewDto })
  onboardingOverview!: HrOnboardingOverviewDto;

  @ApiPropertyOptional({ type: HrPayrollOverviewDto, nullable: true })
  payrollOverview!: HrPayrollOverviewDto | null;

  @ApiProperty({ type: HrExpenseOverviewDto })
  expenseOverview!: HrExpenseOverviewDto;

  @ApiProperty({ example: 6 })
  pendingRegularizations!: number;
}
