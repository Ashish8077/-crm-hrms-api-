import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EmploymentStatus } from '../../employees/constants/employee.constant';
import { OnboardingStatus } from '../../employees/constants/onboarding.constant';
import {
  AttendanceStatus,
  WorkMode,
} from '../../attendance/constants/attendance.constant';
import { OfficeVerificationMode } from '../../branches/constants/branch.constant';
import {
  SalaryStructureBasis,
  SalaryStructureFrequency,
} from '../../salary-structures/constants/salary-structure.constant';
import { EmployeeSalaryStatus } from '../../employee-salaries/constants/employee-salary.constant';
import { OwnEmployeeProfileResponseDto } from '../../employees/dto/own-employee-profile-response.dto';

export class DashboardEmployeeSummaryDto {
  @ApiProperty({ type: OwnEmployeeProfileResponseDto })
  profile!: OwnEmployeeProfileResponseDto;

  @ApiProperty({ enum: EmploymentStatus, example: EmploymentStatus.ACTIVE })
  employmentStatus!: EmploymentStatus;

  @ApiPropertyOptional({
    enum: OnboardingStatus,
    example: OnboardingStatus.COMPLETED,
    nullable: true,
  })
  onboardingStatus?: OnboardingStatus | null;
}

export class DashboardAttendanceSummaryDto {
  @ApiProperty({ example: true })
  isCheckedIn!: boolean;

  @ApiProperty({ example: false })
  isOnBreak!: boolean;

  @ApiPropertyOptional({ example: '2026-11-30T09:00:00.000Z', nullable: true })
  checkInTime!: Date | null;

  @ApiPropertyOptional({ example: null, nullable: true })
  checkOutTime!: Date | null;

  @ApiPropertyOptional({
    enum: AttendanceStatus,
    example: AttendanceStatus.CHECKED_IN,
    nullable: true,
  })
  status!: AttendanceStatus | null;

  @ApiPropertyOptional({ example: '2026-11-30', nullable: true })
  attendanceDate!: string | null;

  @ApiPropertyOptional({
    enum: OfficeVerificationMode,
    example: OfficeVerificationMode.IP_ONLY,
    nullable: true,
  })
  officeVerificationMode?: OfficeVerificationMode | null;

  @ApiPropertyOptional({
    enum: WorkMode,
    example: WorkMode.OFFICE,
    nullable: true,
  })
  workMode?: WorkMode | null;

  @ApiPropertyOptional({
    enum: WorkMode,
    example: WorkMode.WORK_FROM_HOME,
    nullable: true,
  })
  approvedWorkMode?: WorkMode | null;

  @ApiPropertyOptional({ example: false, default: false })
  isRemoteAllowed?: boolean;
}

export class DashboardLeaveBalanceItemDto {
  @ApiProperty({ example: '60d5ec49f1b2c82d8c8e4111' })
  leaveTypeId!: string;

  @ApiProperty({ example: 'Casual Leave' })
  leaveTypeName!: string;

  @ApiProperty({ example: 12 })
  allocated!: number;

  @ApiProperty({ example: 2 })
  carriedForward!: number;

  @ApiProperty({ example: 3 })
  used!: number;

  @ApiProperty({ example: 1 })
  pending!: number;

  @ApiProperty({ example: 8 })
  available!: number;
}

export class DashboardLeaveSummaryDto {
  @ApiProperty({ example: 18 })
  totalAvailableDays!: number;

  @ApiProperty({ example: 1 })
  totalPendingDays!: number;

  @ApiProperty({ example: 1 })
  pendingRequestsCount!: number;

  @ApiProperty({ type: [DashboardLeaveBalanceItemDto] })
  balances!: DashboardLeaveBalanceItemDto[];
}

export class DashboardSalarySummaryDto {
  @ApiProperty({
    enum: SalaryStructureBasis,
    example: SalaryStructureBasis.CTC,
  })
  salaryBasis!: SalaryStructureBasis;

  @ApiProperty({ example: 75000 })
  salaryAmount!: number;

  @ApiProperty({
    enum: SalaryStructureFrequency,
    example: SalaryStructureFrequency.MONTHLY,
  })
  salaryFrequency!: SalaryStructureFrequency;

  @ApiProperty({ example: '2026-01-01T00:00:00.000Z' })
  effectiveFrom!: Date;

  @ApiPropertyOptional({ example: null, nullable: true })
  effectiveTo!: Date | null;

  @ApiProperty({
    enum: EmployeeSalaryStatus,
    example: EmployeeSalaryStatus.ACTIVE,
  })
  status!: EmployeeSalaryStatus;

  @ApiPropertyOptional({ example: 69000, nullable: true })
  monthlyGrossSalary!: number | null;

  @ApiPropertyOptional({ example: 64500, nullable: true })
  monthlyNetSalary!: number | null;

  @ApiPropertyOptional({ example: 75000, nullable: true })
  monthlyTotalCtc!: number | null;
}

export class DashboardExpenseSummaryDto {
  @ApiProperty({ example: 1 })
  pendingCount!: number;

  @ApiProperty({ example: 3 })
  approvedCount!: number;

  @ApiProperty({ example: 2 })
  reimbursedCount!: number;

  @ApiProperty({ example: 6 })
  totalCount!: number;

  @ApiProperty({ example: 4500 })
  totalPendingAmount!: number;
}

export class DashboardPayrollSummaryDto {
  @ApiProperty({ example: '60d5ec49f1b2c82d8c8e4333' })
  payslipId!: string;

  @ApiProperty({ example: '60d5ec49f1b2c82d8c8e4222' })
  payrollPeriodId!: string;

  @ApiProperty({ example: 'November 2026 Payroll' })
  periodName!: string;

  @ApiProperty({ example: 11 })
  month!: number;

  @ApiProperty({ example: 2026 })
  year!: number;

  @ApiProperty({ example: 64500 })
  netSalary!: number;

  @ApiProperty({ example: 'INR' })
  currency!: string;

  @ApiProperty({ example: '2026-11-30T10:00:00.000Z' })
  generatedAt!: Date;
}

export class DashboardOnboardingSummaryDto {
  @ApiProperty({
    enum: OnboardingStatus,
    example: OnboardingStatus.IN_PROGRESS,
  })
  onboardingStatus!: OnboardingStatus;

  @ApiProperty({ example: true })
  accountActivated!: boolean;

  @ApiProperty({ example: true })
  profileCompleted!: boolean;

  @ApiProperty({ example: true })
  bankDetailsSubmitted!: boolean;

  @ApiProperty({ example: false })
  documentsSubmitted!: boolean;

  @ApiProperty({
    type: [String],
    example: ['documents'],
  })
  incompleteSections!: string[];
}

export class EmployeeDashboardResponseDto {
  @ApiProperty({ type: DashboardEmployeeSummaryDto })
  employee!: DashboardEmployeeSummaryDto;

  @ApiPropertyOptional({ type: DashboardAttendanceSummaryDto, nullable: true })
  attendance!: DashboardAttendanceSummaryDto | null;

  @ApiPropertyOptional({ type: DashboardLeaveSummaryDto, nullable: true })
  leave!: DashboardLeaveSummaryDto | null;

  @ApiPropertyOptional({ type: DashboardSalarySummaryDto, nullable: true })
  salary!: DashboardSalarySummaryDto | null;

  @ApiPropertyOptional({ type: DashboardExpenseSummaryDto, nullable: true })
  expenses!: DashboardExpenseSummaryDto | null;

  @ApiPropertyOptional({ type: DashboardPayrollSummaryDto, nullable: true })
  payroll!: DashboardPayrollSummaryDto | null;

  @ApiPropertyOptional({ type: DashboardOnboardingSummaryDto, nullable: true })
  onboarding!: DashboardOnboardingSummaryDto | null;
}
