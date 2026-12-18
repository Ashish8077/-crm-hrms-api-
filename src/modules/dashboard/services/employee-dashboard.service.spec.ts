/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-argument */
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { HttpStatus } from '@nestjs/common';
import { EmployeeDashboardService } from './employee-dashboard.service';
import { EmployeeRepository } from '../../employees/repositories/employee.repository';
import { EmployeesService } from '../../employees/employees.service';
import { EmployeeSalariesService } from '../../employee-salaries/services/employee-salaries.service';
import { AttendanceService } from '../../attendance/services/attendance.service';
import { LeavesService } from '../../leaves/services/leaves.service';
import { ExpensesService } from '../../expenses/services/expenses.service';
import { PayslipsService } from '../../payslips/services/payslips.service';
import { AuthorizationService } from '../../authorization/authorization.service';
import {
  EmploymentStatus,
  EmploymentType,
} from '../../employees/constants/employee.constant';
import { OnboardingStatus } from '../../employees/constants/onboarding.constant';
import { AttendanceStatus } from '../../attendance/constants/attendance.constant';
import {
  SalaryStructureBasis,
  SalaryStructureFrequency,
} from '../../salary-structures/constants/salary-structure.constant';
import { EmployeeSalaryStatus } from '../../employee-salaries/constants/employee-salary.constant';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import type { OwnEmployeeProfileResponseDto } from '../../employees/dto/own-employee-profile-response.dto';
import type { EmployeeSalaryLean } from '../../employee-salaries/schemas/employee-salary.schema';

describe('EmployeeDashboardService', () => {
  let service: EmployeeDashboardService;
  let employeeRepo: jest.Mocked<EmployeeRepository>;
  let employeesService: jest.Mocked<EmployeesService>;
  let employeeSalariesService: jest.Mocked<EmployeeSalariesService>;
  let attendanceService: jest.Mocked<AttendanceService>;
  let leavesService: jest.Mocked<LeavesService>;
  let expensesService: jest.Mocked<ExpensesService>;
  let payslipsService: jest.Mocked<PayslipsService>;
  let authorizationService: jest.Mocked<AuthorizationService>;

  const actorUserId = new Types.ObjectId();
  const employeeId = new Types.ObjectId();
  const roleIds = [new Types.ObjectId()];

  const mockProfile: OwnEmployeeProfileResponseDto = {
    id: employeeId.toString(),
    employeeCode: 'EMP-001',
    firstName: 'John',
    lastName: 'Doe',
    workEmail: 'john.doe@company.com',
    phoneNumber: '+91 9876543210',
    dateOfBirth: new Date('1990-01-01'),
    gender: null,
    address: '123 Main St',
    dateOfJoining: new Date('2024-01-15'),
    department: { id: new Types.ObjectId().toString(), name: 'Engineering' },
    departmentName: 'Engineering',
    designation: {
      id: new Types.ObjectId().toString(),
      name: 'Software Engineer',
    },
    designationName: 'Software Engineer',
    branch: { id: new Types.ObjectId().toString(), name: 'HQ' },
    branchName: 'HQ',
    reportingManager: null,
    reportingManagerName: null,
    employmentType: EmploymentType.FULL_TIME,
    employmentStatus: EmploymentStatus.ACTIVE,
    hasDirectReports: false,
    onboardingStatus: OnboardingStatus.COMPLETED,
  };

  const mockEmployeeLean = {
    _id: employeeId,
    userId: actorUserId,
    employeeCode: 'EMP-001',
    firstName: 'John',
    lastName: 'Doe',
    workEmail: 'john.doe@company.com',
    employmentStatus: EmploymentStatus.ACTIVE,
    onboardingStatus: OnboardingStatus.COMPLETED,
    onboardingChecklist: {
      accountActivated: true,
      profileCompleted: true,
      bankDetailsSubmitted: true,
      documentsSubmitted: true,
      verifiedAt: new Date(),
      verifiedBy: new Types.ObjectId(),
    },
    deletedAt: null,
  };

  const mockSalaryAssignment: EmployeeSalaryLean = {
    _id: new Types.ObjectId(),
    employeeId,
    salaryStructureId: new Types.ObjectId(),
    effectiveFrom: new Date('2026-01-01'),
    effectiveTo: null,
    salaryBasis: SalaryStructureBasis.CTC,
    salaryFrequency: SalaryStructureFrequency.MONTHLY,
    salaryAmount: 75000,
    salaryStructureVersion: 1,
    status: EmployeeSalaryStatus.ACTIVE,
    salarySnapshot: {
      salaryBasis: SalaryStructureBasis.CTC,
      salaryFrequency: SalaryStructureFrequency.MONTHLY,
      inputSalaryAmount: 75000,
      grossSalaryMonthly: 69000,
      grossSalaryAnnual: 828000,
      totalEmployerContributionsMonthly: 6000,
      totalEmployerContributionsAnnual: 72000,
      totalCtcMonthly: 75000,
      totalCtcAnnual: 900000,
      totalEmployeeDeductionsMonthly: 4500,
      totalEmployeeDeductionsAnnual: 54000,
      estimatedNetSalaryMonthly: 64500,
      estimatedNetSalaryAnnual: 774000,
      summary: {
        monthly: {
          grossSalary: 69000,
          employerContributions: 6000,
          totalCtc: 75000,
          employeeDeductions: 4500,
          estimatedNetSalary: 64500,
        },
        annual: {
          grossSalary: 828000,
          employerContributions: 72000,
          totalCtc: 900000,
          employeeDeductions: 54000,
          estimatedNetSalary: 774000,
        },
      },
      earnings: [],
      employeeDeductions: [],
      employerContributions: [],
    },
    createdBy: actorUserId,
    updatedBy: actorUserId,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockTodayAttendance = {
    isCheckedIn: true,
    isOnBreak: false,
    attendance: {
      id: new Types.ObjectId().toString(),
      employeeId: employeeId.toString(),
      attendanceDate: '2026-11-30',
      status: AttendanceStatus.CHECKED_IN,
      checkInTime: new Date('2026-11-30T09:00:00.000Z'),
      checkOutTime: null,
      totalDurationMinutes: 120,
      effectiveDurationMinutes: 120,
    },
  };

  const mockLeaveSummary = {
    totalAvailableDays: 14,
    totalPendingDays: 1,
    pendingRequestsCount: 1,
    balances: [
      {
        leaveTypeId: new Types.ObjectId().toString(),
        leaveTypeName: 'Casual Leave',
        allocated: 12,
        carriedForward: 4,
        used: 2,
        pending: 1,
        available: 9,
      },
      {
        leaveTypeId: new Types.ObjectId().toString(),
        leaveTypeName: 'Sick Leave',
        allocated: 6,
        carriedForward: 0,
        used: 1,
        pending: 0,
        available: 5,
      },
    ],
  };

  const mockExpenseSummary = {
    pendingCount: 1,
    approvedCount: 2,
    reimbursedCount: 3,
    totalCount: 6,
    totalPendingAmount: 2500,
  };

  const mockLatestPayslip = {
    payslipId: new Types.ObjectId().toString(),
    payrollPeriodId: new Types.ObjectId().toString(),
    periodName: 'November 2026 Payroll',
    month: 11,
    year: 2026,
    netSalary: 64500,
    currency: 'INR',
    generatedAt: new Date('2026-11-30T10:00:00.000Z'),
  };

  beforeEach(async () => {
    employeeRepo = {
      findByUserId: jest.fn(),
      findById: jest.fn(),
    } as unknown as jest.Mocked<EmployeeRepository>;

    employeesService = {
      getOwnProfile: jest.fn(),
    } as unknown as jest.Mocked<EmployeesService>;

    employeeSalariesService = {
      getCurrentSalary: jest.fn(),
    } as unknown as jest.Mocked<EmployeeSalariesService>;

    attendanceService = {
      getTodayStatus: jest.fn(),
    } as unknown as jest.Mocked<AttendanceService>;

    leavesService = {
      getLeaveDashboardSummary: jest.fn(),
    } as unknown as jest.Mocked<LeavesService>;

    expensesService = {
      getEmployeeExpenseSummary: jest.fn(),
    } as unknown as jest.Mocked<ExpensesService>;

    payslipsService = {
      getLatestPayslipSummary: jest.fn(),
    } as unknown as jest.Mocked<PayslipsService>;

    authorizationService = {
      resolveUserModuleAccess: jest.fn(),
    } as unknown as jest.Mocked<AuthorizationService>;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmployeeDashboardService,
        { provide: EmployeeRepository, useValue: employeeRepo },
        { provide: EmployeesService, useValue: employeesService },
        { provide: EmployeeSalariesService, useValue: employeeSalariesService },
        { provide: AttendanceService, useValue: attendanceService },
        { provide: LeavesService, useValue: leavesService },
        { provide: ExpensesService, useValue: expensesService },
        { provide: PayslipsService, useValue: payslipsService },
        { provide: AuthorizationService, useValue: authorizationService },
      ],
    }).compile();

    service = module.get<EmployeeDashboardService>(EmployeeDashboardService);
  });

  describe('1. Authentication and Ownership', () => {
    it('throws 404 RESOURCE_NOT_FOUND if user has no linked employee profile', async () => {
      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      });
      employeeRepo.findByUserId.mockResolvedValue(null);

      await expect(
        service.getEmployeeDashboard(actorUserId, roleIds),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: HttpStatus.NOT_FOUND,
        message: 'No linked employee profile found for user',
      });
    });

    it('throws 403 FORBIDDEN if linked employee profile is soft-deleted', async () => {
      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      });
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockEmployeeLean,
        deletedAt: new Date(),
      } as any);

      await expect(
        service.getEmployeeDashboard(actorUserId, roleIds),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('strictly resolves employee via caller userId and does not allow ID override', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployeeLean as any);
      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: true,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      });
      employeesService.getOwnProfile.mockResolvedValue(mockProfile);
      employeeSalariesService.getCurrentSalary.mockResolvedValue(
        mockSalaryAssignment,
      );
      attendanceService.getTodayStatus.mockResolvedValue(
        mockTodayAttendance as any,
      );
      leavesService.getLeaveDashboardSummary.mockResolvedValue(
        mockLeaveSummary,
      );
      expensesService.getEmployeeExpenseSummary.mockResolvedValue(
        mockExpenseSummary,
      );
      payslipsService.getLatestPayslipSummary.mockResolvedValue(
        mockLatestPayslip,
      );

      const result = await service.getEmployeeDashboard(actorUserId, roleIds);

      expect(employeeRepo.findByUserId).toHaveBeenCalledWith(actorUserId);
      expect(result.employee.profile.id).toBe(employeeId.toString());
      expect(result.employee.employmentStatus).toBe(EmploymentStatus.ACTIVE);
      expect(result.leave?.balances[0].carriedForward).toBe(4);
      expect(result.leave?.balances[1].carriedForward).toBe(0);
    });

    it('denies CRM-only user (!hasHrmsAccess) from employee dashboard with 403 FORBIDDEN (M2)', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployeeLean as any);
      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: true,
        hasHrmsAccess: false, // CRM only
        defaultRoute: '/crm',
      });

      await expect(
        service.getEmployeeDashboard(actorUserId, roleIds),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      expect(employeesService.getOwnProfile).not.toHaveBeenCalled();
      expect(employeeSalariesService.getCurrentSalary).not.toHaveBeenCalled();
      expect(attendanceService.getTodayStatus).not.toHaveBeenCalled();
      expect(leavesService.getLeaveDashboardSummary).not.toHaveBeenCalled();
      expect(expensesService.getEmployeeExpenseSummary).not.toHaveBeenCalled();
      expect(payslipsService.getLatestPayslipSummary).not.toHaveBeenCalled();
    });

    it('denies INACTIVE / unsupported employmentStatus from employee dashboard with 403 FORBIDDEN (M2)', async () => {
      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      });
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockEmployeeLean,
        employmentStatus: 'inactive' as EmploymentStatus,
      } as any);

      await expect(
        service.getEmployeeDashboard(actorUserId, roleIds),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      expect(employeesService.getOwnProfile).not.toHaveBeenCalled();
      expect(employeeSalariesService.getCurrentSalary).not.toHaveBeenCalled();
    });
  });

  describe('2. Employment Lifecycle Matrix', () => {
    it('PENDING_APPROVAL: returns safe profile, salary, and onboarding, but operational sections are null', async () => {
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockEmployeeLean,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
        onboardingChecklist: {
          accountActivated: true,
          profileCompleted: true,
          bankDetailsSubmitted: false,
          documentsSubmitted: false,
        },
      } as any);
      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      });
      employeesService.getOwnProfile.mockResolvedValue({
        ...mockProfile,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      });
      employeeSalariesService.getCurrentSalary.mockResolvedValue(null);

      const result = await service.getEmployeeDashboard(actorUserId, roleIds);

      expect(result.employee.employmentStatus).toBe(
        EmploymentStatus.PENDING_APPROVAL,
      );
      expect(result.onboarding).toBeDefined();
      expect(result.onboarding?.profileCompleted).toBe(true);
      expect(result.onboarding?.bankDetailsSubmitted).toBe(false);
      expect(result.onboarding?.incompleteSections).toEqual(['documents']);
      expect(result.attendance).toBeNull();
      expect(result.leave).toBeNull();
      expect(result.expenses).toBeNull();
      expect(result.payroll).toBeNull();

      // Crucial: operational services must not be called
      expect(attendanceService.getTodayStatus).not.toHaveBeenCalled();
      expect(leavesService.getLeaveDashboardSummary).not.toHaveBeenCalled();
      expect(expensesService.getEmployeeExpenseSummary).not.toHaveBeenCalled();
      expect(payslipsService.getLatestPayslipSummary).not.toHaveBeenCalled();
    });

    it('PROBATION: receives full operational dashboard summaries', async () => {
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockEmployeeLean,
        employmentStatus: EmploymentStatus.PROBATION,
      } as any);
      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      });
      employeesService.getOwnProfile.mockResolvedValue({
        ...mockProfile,
        employmentStatus: EmploymentStatus.PROBATION,
      });
      employeeSalariesService.getCurrentSalary.mockResolvedValue(
        mockSalaryAssignment,
      );
      attendanceService.getTodayStatus.mockResolvedValue(
        mockTodayAttendance as any,
      );
      leavesService.getLeaveDashboardSummary.mockResolvedValue(
        mockLeaveSummary,
      );
      expensesService.getEmployeeExpenseSummary.mockResolvedValue(
        mockExpenseSummary,
      );
      payslipsService.getLatestPayslipSummary.mockResolvedValue(
        mockLatestPayslip,
      );

      const result = await service.getEmployeeDashboard(actorUserId, roleIds);

      expect(result.employee.employmentStatus).toBe(EmploymentStatus.PROBATION);
      expect(result.attendance?.isCheckedIn).toBe(true);
      expect(result.leave?.totalAvailableDays).toBe(14);
      expect(result.salary?.salaryAmount).toBe(75000);
      expect(result.expenses?.totalCount).toBe(6);
      expect(result.payroll?.netSalary).toBe(64500);
    });

    it('NOTICE_PERIOD: receives operational dashboard summaries', async () => {
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockEmployeeLean,
        employmentStatus: EmploymentStatus.NOTICE_PERIOD,
      } as any);
      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      });
      employeesService.getOwnProfile.mockResolvedValue({
        ...mockProfile,
        employmentStatus: EmploymentStatus.NOTICE_PERIOD,
      });
      employeeSalariesService.getCurrentSalary.mockResolvedValue(
        mockSalaryAssignment,
      );
      attendanceService.getTodayStatus.mockResolvedValue(
        mockTodayAttendance as any,
      );
      leavesService.getLeaveDashboardSummary.mockResolvedValue(
        mockLeaveSummary,
      );
      expensesService.getEmployeeExpenseSummary.mockResolvedValue(
        mockExpenseSummary,
      );
      payslipsService.getLatestPayslipSummary.mockResolvedValue(
        mockLatestPayslip,
      );

      const result = await service.getEmployeeDashboard(actorUserId, roleIds);

      expect(result.employee.employmentStatus).toBe(
        EmploymentStatus.NOTICE_PERIOD,
      );
      expect(result.attendance).toBeDefined();
      expect(result.leave).toBeDefined();
      expect(result.salary).toBeDefined();
      expect(result.expenses).toBeDefined();
      expect(result.payroll).toBeDefined();
    });

    it('RESIGNED: receives historical salary, expenses, and payroll, but operational attendance, leave, onboarding are null', async () => {
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockEmployeeLean,
        employmentStatus: EmploymentStatus.RESIGNED,
      } as any);
      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      });
      employeesService.getOwnProfile.mockResolvedValue({
        ...mockProfile,
        employmentStatus: EmploymentStatus.RESIGNED,
      });
      employeeSalariesService.getCurrentSalary.mockResolvedValue(
        mockSalaryAssignment,
      );
      expensesService.getEmployeeExpenseSummary.mockResolvedValue(
        mockExpenseSummary,
      );
      payslipsService.getLatestPayslipSummary.mockResolvedValue(
        mockLatestPayslip,
      );

      const result = await service.getEmployeeDashboard(actorUserId, roleIds);

      expect(result.employee.employmentStatus).toBe(EmploymentStatus.RESIGNED);
      expect(result.attendance).toBeNull();
      expect(result.leave).toBeNull();
      expect(result.onboarding).toBeNull();
      expect(result.salary).toBeDefined();
      expect(result.expenses?.totalCount).toBe(6);
      expect(result.payroll?.payslipId).toBe(mockLatestPayslip.payslipId);

      expect(attendanceService.getTodayStatus).not.toHaveBeenCalled();
      expect(leavesService.getLeaveDashboardSummary).not.toHaveBeenCalled();
    });

    it('TERMINATED: receives historical salary, expenses, and payroll, but operational attendance, leave, onboarding are null', async () => {
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockEmployeeLean,
        employmentStatus: EmploymentStatus.TERMINATED,
      } as any);
      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      });
      employeesService.getOwnProfile.mockResolvedValue({
        ...mockProfile,
        employmentStatus: EmploymentStatus.TERMINATED,
      });
      employeeSalariesService.getCurrentSalary.mockResolvedValue(
        mockSalaryAssignment,
      );
      expensesService.getEmployeeExpenseSummary.mockResolvedValue(
        mockExpenseSummary,
      );
      payslipsService.getLatestPayslipSummary.mockResolvedValue(
        mockLatestPayslip,
      );

      const result = await service.getEmployeeDashboard(actorUserId, roleIds);

      expect(result.employee.employmentStatus).toBe(
        EmploymentStatus.TERMINATED,
      );
      expect(result.attendance).toBeNull();
      expect(result.leave).toBeNull();
      expect(result.onboarding).toBeNull();
      expect(result.salary).toBeDefined();
      expect(result.expenses?.totalCount).toBe(6);
      expect(result.payroll?.payslipId).toBe(mockLatestPayslip.payslipId);

      expect(attendanceService.getTodayStatus).not.toHaveBeenCalled();
      expect(leavesService.getLeaveDashboardSummary).not.toHaveBeenCalled();
    });

    it('completed onboarding does NOT make pending employee operationally active', async () => {
      employeeRepo.findByUserId.mockResolvedValue({
        ...mockEmployeeLean,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingStatus: OnboardingStatus.COMPLETED,
      } as any);
      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      });
      employeesService.getOwnProfile.mockResolvedValue({
        ...mockProfile,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingStatus: OnboardingStatus.COMPLETED,
      });
      employeeSalariesService.getCurrentSalary.mockResolvedValue(null);

      const result = await service.getEmployeeDashboard(actorUserId, roleIds);

      expect(result.employee.employmentStatus).toBe(
        EmploymentStatus.PENDING_APPROVAL,
      );
      expect(result.employee.onboardingStatus).toBe(OnboardingStatus.COMPLETED);
      // Operational sections must remain null!
      expect(result.attendance).toBeNull();
      expect(result.leave).toBeNull();
      expect(result.expenses).toBeNull();
      expect(result.payroll).toBeNull();
    });
  });

  describe('3. Empty and Optional Data Scenarios', () => {
    it('handles employee with no attendance record today', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployeeLean as any);
      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      });
      employeesService.getOwnProfile.mockResolvedValue(mockProfile);
      employeeSalariesService.getCurrentSalary.mockResolvedValue(null);
      attendanceService.getTodayStatus.mockResolvedValue({
        isCheckedIn: false,
        isOnBreak: false,
        attendance: null,
      });
      leavesService.getLeaveDashboardSummary.mockResolvedValue({
        totalAvailableDays: 0,
        totalPendingDays: 0,
        pendingRequestsCount: 0,
        balances: [],
      });
      expensesService.getEmployeeExpenseSummary.mockResolvedValue({
        pendingCount: 0,
        approvedCount: 0,
        reimbursedCount: 0,
        totalCount: 0,
        totalPendingAmount: 0,
      });
      payslipsService.getLatestPayslipSummary.mockResolvedValue(null);

      const result = await service.getEmployeeDashboard(actorUserId, roleIds);

      expect(result.attendance?.isCheckedIn).toBe(false);
      expect(result.attendance?.isOnBreak).toBe(false);
      expect(result.attendance?.attendanceDate).toBeNull();
      expect(result.attendance?.checkInTime).toBeNull();
      expect(result.attendance?.status).toBeNull();

      expect(result.leave?.totalAvailableDays).toBe(0);
      expect(result.leave?.balances).toHaveLength(0);

      expect(result.salary).toBeNull();
      expect(result.payroll).toBeNull();
      expect(result.expenses?.totalCount).toBe(0);
    });
  });

  describe('4. Error Handling and Concurrency', () => {
    it('unexpected service failure during read bubbles up and is not silently converted to zeros', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockEmployeeLean as any);
      authorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: false,
        hasHrmsAccess: true,
        defaultRoute: '/hrms',
      });
      employeesService.getOwnProfile.mockResolvedValue(mockProfile);
      employeeSalariesService.getCurrentSalary.mockRejectedValue(
        new AppError(
          ErrorCode.INTERNAL_SERVER_ERROR,
          'Database replica dropped',
          HttpStatus.INTERNAL_SERVER_ERROR,
        ),
      );

      await expect(
        service.getEmployeeDashboard(actorUserId, roleIds),
      ).rejects.toThrow('Database replica dropped');
    });
  });
});
