import { ApiProperty } from '@nestjs/swagger';
import {
  EmploymentStatus,
  EmploymentType,
} from '../../employees/constants/employee.constant';
import {
  AttendanceStatus,
  BreakType,
  WorkMode,
} from '../../attendance/constants/attendance.constant';
import type { PaginationMeta } from '../../../common/pagination/types/pagination.types';

export class ManagerTeamOverviewDto {
  @ApiProperty({ example: 12 })
  totalDirectReports!: number;

  @ApiProperty({ example: 10 })
  activeTeamMembers!: number;

  @ApiProperty({ example: 1 })
  pendingApprovalEmployees!: number;

  @ApiProperty({ example: 1 })
  separatedEmployees!: number;
}

export class ManagerAttendanceSemanticsDto {
  @ApiProperty({ example: true })
  presentIncludesLate!: boolean;

  @ApiProperty({ example: true })
  lateIsOverlapCount!: boolean;

  @ApiProperty({ example: ['late', 'currentlyCheckedIn', 'onBreak'] })
  overlappingMetrics!: string[];

  @ApiProperty({
    example: [
      'present',
      'incomplete',
      'absent',
      'onLeave',
      'weeklyOffOrHoliday',
      'notCheckedIn',
    ],
  })
  mutuallyExclusiveStates!: string[];
}

export class ManagerTodayAttendanceDto {
  @ApiProperty({ example: '2026-12-22' })
  attendanceDate!: string;

  @ApiProperty({ example: 10 })
  activeTeamMembers!: number;

  @ApiProperty({ example: 10 })
  eligibleTeamMembers!: number;

  @ApiProperty({ example: 6 })
  present!: number;

  @ApiProperty({ example: 5 })
  currentlyCheckedIn!: number;

  @ApiProperty({ example: 1 })
  onBreak!: number;

  @ApiProperty({ example: 2 })
  late!: number;

  @ApiProperty({ example: 1 })
  onLeave!: number;

  @ApiProperty({ example: 0 })
  absent!: number;

  @ApiProperty({ example: 1 })
  incomplete!: number;

  @ApiProperty({ example: 2 })
  notCheckedIn!: number;

  @ApiProperty({ example: 0 })
  weeklyOffOrHoliday!: number;

  @ApiProperty({ example: '2026-12-22T06:30:00.000Z' })
  evaluatedAt!: string;

  @ApiProperty({ type: ManagerAttendanceSemanticsDto })
  semantics!: ManagerAttendanceSemanticsDto;
}

export class ManagerPendingApprovalsDto {
  @ApiProperty({ type: Number, nullable: true, example: 2 })
  leaveRequests!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1 })
  workModeRequests!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1 })
  regularizations!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 0 })
  compOffRequests!: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1 })
  expenseApprovals!: number | null;
}

export class ManagerDashboardMetadataDto {
  @ApiProperty({ example: '2026-12-22T06:30:00.000Z' })
  generatedAt!: string;

  @ApiProperty({ example: 'Asia/Kolkata' })
  defaultTimezone!: string;
}

export class ManagerDashboardResponseDto {
  @ApiProperty({ type: ManagerTeamOverviewDto })
  teamOverview!: ManagerTeamOverviewDto;

  @ApiProperty({ type: ManagerTodayAttendanceDto, nullable: true })
  todayAttendance!: ManagerTodayAttendanceDto | null;

  @ApiProperty({ type: ManagerPendingApprovalsDto })
  pendingApprovals!: ManagerPendingApprovalsDto;

  @ApiProperty({ type: ManagerDashboardMetadataDto })
  metadata!: ManagerDashboardMetadataDto;
}

export type ManagerTeamAttendanceRowCategory =
  | 'PRESENT'
  | 'ARRIVED_LATE'
  | 'CHECKED_IN_NOW'
  | 'ON_BREAK'
  | 'ON_LEAVE'
  | 'NOT_CHECKED_IN'
  | 'ABSENT'
  | 'INCOMPLETE'
  | 'OFF_HOLIDAY'
  | 'BEFORE_SHIFT';

export class ManagerTeamAttendanceNamedRefDto {
  @ApiProperty({ example: '66f1a2b3c4d5e6f7a8b9c0d1' })
  id!: string;

  @ApiProperty({ example: 'Engineering' })
  name!: string;
}

export class ManagerTeamAttendanceEmployeeDto {
  @ApiProperty({ example: '66f1a2b3c4d5e6f7a8b9c0d2' })
  id!: string;

  @ApiProperty({ example: 'EMP001' })
  employeeCode!: string;

  @ApiProperty({ example: 'Aarav' })
  firstName!: string;

  @ApiProperty({ example: 'Verma' })
  lastName!: string;

  @ApiProperty({ example: 'Aarav Verma' })
  fullName!: string;

  @ApiProperty({
    type: ManagerTeamAttendanceNamedRefDto,
    nullable: true,
  })
  department!: ManagerTeamAttendanceNamedRefDto | null;

  @ApiProperty({
    type: ManagerTeamAttendanceNamedRefDto,
    nullable: true,
  })
  designation!: ManagerTeamAttendanceNamedRefDto | null;
}

export class ManagerTeamAttendanceStatesDto {
  @ApiProperty({ example: true })
  isPresent!: boolean;

  @ApiProperty({ example: false })
  isLate!: boolean;

  @ApiProperty({ example: true })
  isCheckedInNow!: boolean;

  @ApiProperty({ example: false })
  isOnBreak!: boolean;

  @ApiProperty({ example: false })
  isOnLeave!: boolean;

  @ApiProperty({ example: false })
  isNotCheckedIn!: boolean;

  @ApiProperty({ example: false })
  isAbsent!: boolean;

  @ApiProperty({ example: false })
  isIncomplete!: boolean;

  @ApiProperty({ example: false })
  isWeeklyOffOrHoliday!: boolean;

  @ApiProperty({ example: false })
  isBeforeShift!: boolean;
}

export class ManagerTeamAttendanceShiftDto {
  @ApiProperty({ example: 'General Shift' })
  name!: string;

  @ApiProperty({ example: 'GEN' })
  code!: string;

  @ApiProperty({ example: '09:00' })
  startTime!: string;

  @ApiProperty({ example: '18:00' })
  endTime!: string;

  @ApiProperty({ example: false })
  isOvernight!: boolean;
}

export class ManagerTeamAttendanceActiveBreakDto {
  @ApiProperty({ example: '2026-12-22T07:30:00.000Z' })
  startTime!: string;

  @ApiProperty({ enum: BreakType, example: BreakType.LUNCH })
  type!: BreakType;

  @ApiProperty({ example: 20 })
  elapsedMinutes!: number;
}

export class ManagerTeamAttendanceItemDto {
  @ApiProperty({ type: ManagerTeamAttendanceEmployeeDto })
  employee!: ManagerTeamAttendanceEmployeeDto;

  @ApiProperty({ example: '2026-12-22' })
  attendanceDate!: string;

  @ApiProperty({
    enum: AttendanceStatus,
    nullable: true,
    example: AttendanceStatus.CHECKED_IN,
  })
  attendanceStatus!: AttendanceStatus | null;

  @ApiProperty({ example: 'PRESENT' })
  category!: ManagerTeamAttendanceRowCategory;

  @ApiProperty({ type: ManagerTeamAttendanceStatesDto })
  states!: ManagerTeamAttendanceStatesDto;

  @ApiProperty({
    type: ManagerTeamAttendanceShiftDto,
    nullable: true,
  })
  shift!: ManagerTeamAttendanceShiftDto | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '2026-12-22T03:30:00.000Z',
  })
  checkInTime!: string | null;

  @ApiProperty({ type: String, nullable: true, example: null })
  checkOutTime!: string | null;

  @ApiProperty({ example: 0 })
  lateMinutes!: number;

  @ApiProperty({ enum: WorkMode, nullable: true, example: WorkMode.OFFICE })
  workMode!: WorkMode | null;

  @ApiProperty({ example: 30 })
  totalBreakMinutes!: number;

  @ApiProperty({
    type: ManagerTeamAttendanceActiveBreakDto,
    nullable: true,
  })
  activeBreak!: ManagerTeamAttendanceActiveBreakDto | null;
}

export class ManagerTeamAttendanceListResponseDto {
  @ApiProperty({ type: [ManagerTeamAttendanceItemDto] })
  items!: ManagerTeamAttendanceItemDto[];

  @ApiProperty({
    example: {
      page: 1,
      limit: 25,
      total: 50,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    },
  })
  meta!: PaginationMeta;
}

export class ManagerTeamNamedRefDto {
  @ApiProperty({ example: '6650b2f8a123456789abcdef' })
  id!: string;

  @ApiProperty({ example: 'Engineering' })
  name!: string;
}

export class ManagerTeamMemberItemDto {
  @ApiProperty({ example: '6650b2f8a123456789abcdef' })
  employeeId!: string;

  @ApiProperty({ example: 'EMP-0001' })
  employeeCode!: string;

  @ApiProperty({ example: 'Aarav' })
  firstName!: string;

  @ApiProperty({ example: 'Sharma' })
  lastName!: string;

  @ApiProperty({ example: 'Aarav Sharma' })
  fullName!: string;

  @ApiProperty({ example: 'aarav.sharma@company.com' })
  workEmail!: string;

  @ApiProperty({ type: ManagerTeamNamedRefDto, nullable: true })
  department!: ManagerTeamNamedRefDto | null;

  @ApiProperty({ type: ManagerTeamNamedRefDto, nullable: true })
  designation!: ManagerTeamNamedRefDto | null;

  @ApiProperty({ type: ManagerTeamNamedRefDto, nullable: true })
  branch!: ManagerTeamNamedRefDto | null;

  @ApiProperty({ type: ManagerTeamNamedRefDto, nullable: true })
  team!: ManagerTeamNamedRefDto | null;

  @ApiProperty({ enum: EmploymentStatus, example: EmploymentStatus.ACTIVE })
  employmentStatus!: EmploymentStatus;

  @ApiProperty({ enum: EmploymentType, example: EmploymentType.FULL_TIME })
  employmentType!: EmploymentType;

  @ApiProperty({ example: '2026-01-15T00:00:00.000Z' })
  dateOfJoining!: string;
}

export class ManagerTeamListResponseDto {
  @ApiProperty({ type: [ManagerTeamMemberItemDto] })
  items!: ManagerTeamMemberItemDto[];

  @ApiProperty({ type: [ManagerTeamNamedRefDto] })
  availableDepartments!: ManagerTeamNamedRefDto[];

  @ApiProperty({
    example: {
      page: 1,
      limit: 25,
      total: 50,
      totalPages: 2,
      hasNextPage: true,
      hasPreviousPage: false,
    },
  })
  meta!: PaginationMeta;
}

export class ManagerTeamMemberShiftDto {
  @ApiProperty({ example: '6650b2f8a123456789abcdef' })
  id!: string;

  @ApiProperty({ example: 'General Shift' })
  name!: string;

  @ApiProperty({ example: 'GEN' })
  code!: string;

  @ApiProperty({ example: '09:00' })
  startTime!: string;

  @ApiProperty({ example: '18:00' })
  endTime!: string;

  @ApiProperty({ example: false })
  isOvernight!: boolean;

  @ApiProperty({ example: false })
  isDefaultFallback!: boolean;
}

export class ManagerTeamMemberProfileDto extends ManagerTeamMemberItemDto {
  @ApiProperty({ type: ManagerTeamMemberShiftDto, nullable: true })
  shift!: ManagerTeamMemberShiftDto | null;

  @ApiProperty({ example: false })
  isRemoteAllowed!: boolean;
}
