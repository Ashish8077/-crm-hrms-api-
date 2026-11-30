/* eslint-disable @typescript-eslint/unbound-method */
import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { EmployeeDashboardController } from './controllers/employee-dashboard.controller';
import { EmployeeDashboardService } from './services/employee-dashboard.service';
import { EmployeeRepository } from '../employees/repositories/employee.repository';
import { EmployeesService } from '../employees/employees.service';
import { EmployeeSalariesService } from '../employee-salaries/services/employee-salaries.service';
import { AttendanceService } from '../attendance/services/attendance.service';
import { LeavesService } from '../leaves/services/leaves.service';
import { ExpensesService } from '../expenses/services/expenses.service';
import { PayslipsService } from '../payslips/services/payslips.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { REQUIRE_PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  EmploymentStatus,
  EmploymentType,
} from '../employees/constants/employee.constant';
import { OnboardingStatus } from '../employees/constants/onboarding.constant';
import { AttendanceStatus } from '../attendance/constants/attendance.constant';
import {
  SalaryStructureBasis,
  SalaryStructureFrequency,
} from '../salary-structures/constants/salary-structure.constant';
import { EmployeeSalaryStatus } from '../employee-salaries/constants/employee-salary.constant';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import type { OwnEmployeeProfileResponseDto } from '../employees/dto/own-employee-profile-response.dto';
import type { EmployeeSalaryLean } from '../employee-salaries/schemas/employee-salary.schema';

describe('Employee Dashboard Integration Tests (GET /api/v1/dashboard/employee)', () => {
  let controller: EmployeeDashboardController;
  let reflector: Reflector;

  const mockEmployeeRepo = {
    findByUserId: jest.fn(),
  };
  const mockEmployeesService = {
    getOwnProfile: jest.fn(),
  };
  const mockEmployeeSalariesService = {
    getCurrentSalary: jest.fn(),
  };
  const mockAttendanceService = {
    getTodayStatus: jest.fn(),
  };
  const mockLeavesService = {
    getLeaveDashboardSummary: jest.fn(),
  };
  const mockExpensesService = {
    getEmployeeExpenseSummary: jest.fn(),
  };
  const mockPayslipsService = {
    getLatestPayslipSummary: jest.fn(),
  };
  const mockAuthorizationService = {
    resolveUserModuleAccess: jest.fn(),
  };

  const actorUserId = new Types.ObjectId();
  const employeeId = new Types.ObjectId();
  const roleId = new Types.ObjectId();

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
    onboardingStatus: OnboardingStatus.COMPLETED,
  };

  const createMockEmployeeLean = (
    status: EmploymentStatus = EmploymentStatus.ACTIVE,
  ) => ({
    _id: employeeId,
    userId: actorUserId,
    employeeCode: 'EMP-001',
    firstName: 'John',
    lastName: 'Doe',
    workEmail: 'john.doe@company.com',
    employmentStatus: status,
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
  });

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
        used: 2,
        pending: 1,
        available: 9,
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

  const createMockRequest = (
    userId: Types.ObjectId = actorUserId,
  ): AuthenticatedRequest =>
    ({
      user: {
        userId,
        roleIds: [roleId],
        sessionId: new Types.ObjectId(),
      },
    }) as unknown as AuthenticatedRequest;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [EmployeeDashboardController],
      providers: [
        EmployeeDashboardService,
        Reflector,
        { provide: EmployeeRepository, useValue: mockEmployeeRepo },
        { provide: EmployeesService, useValue: mockEmployeesService },
        {
          provide: EmployeeSalariesService,
          useValue: mockEmployeeSalariesService,
        },
        { provide: AttendanceService, useValue: mockAttendanceService },
        { provide: LeavesService, useValue: mockLeavesService },
        { provide: ExpensesService, useValue: mockExpensesService },
        { provide: PayslipsService, useValue: mockPayslipsService },
        { provide: AuthorizationService, useValue: mockAuthorizationService },
      ],
    }).compile();

    controller = module.get<EmployeeDashboardController>(
      EmployeeDashboardController,
    );
    reflector = module.get<Reflector>(Reflector);
  });

  describe('Route Security & Permission Metadata', () => {
    it('has no administrative @RequirePermissions decorator, allowing all authenticated employees', () => {
      const handler = controller.getEmployeeDashboard;
      const permissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        handler,
      );
      expect(permissions).toBeUndefined();
    });
  });

  describe('Identity & Ownership Enforcement', () => {
    it('resolves employee strictly via request.user.userId', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue(createMockEmployeeLean());
      mockAuthorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: true,
        hasHrmsAccess: true,
      });
      mockEmployeesService.getOwnProfile.mockResolvedValue(mockProfile);
      mockEmployeeSalariesService.getCurrentSalary.mockResolvedValue(
        mockSalaryAssignment,
      );
      mockAttendanceService.getTodayStatus.mockResolvedValue(
        mockTodayAttendance,
      );
      mockLeavesService.getLeaveDashboardSummary.mockResolvedValue(
        mockLeaveSummary,
      );
      mockExpensesService.getEmployeeExpenseSummary.mockResolvedValue(
        mockExpenseSummary,
      );
      mockPayslipsService.getLatestPayslipSummary.mockResolvedValue(
        mockLatestPayslip,
      );

      const req = createMockRequest(actorUserId);
      const result = await controller.getEmployeeDashboard(req);

      expect(mockEmployeeRepo.findByUserId).toHaveBeenCalledWith(actorUserId);
      expect(mockEmployeesService.getOwnProfile).toHaveBeenCalledWith(
        actorUserId,
      );
      expect(result.data.employee.profile.id).toBe(employeeId.toString());
      expect(result.data.employee.profile.employeeCode).toBe('EMP-001');
    });

    it('throws 404 RESOURCE_NOT_FOUND when user has no linked employee profile', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue(null);
      const req = createMockRequest();

      await expect(controller.getEmployeeDashboard(req)).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: HttpStatus.NOT_FOUND,
      });
    });
  });

  describe('Universal Employee Identity & CRM-Only Users', () => {
    it('returns employee and salary, but sets all HRMS sections to null for CRM-only users (!hasHrmsAccess)', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue(createMockEmployeeLean());
      mockAuthorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: true,
        hasHrmsAccess: false,
      });
      mockEmployeesService.getOwnProfile.mockResolvedValue(mockProfile);
      mockEmployeeSalariesService.getCurrentSalary.mockResolvedValue(
        mockSalaryAssignment,
      );

      const req = createMockRequest();
      const result = await controller.getEmployeeDashboard(req);

      expect(result.data.employee).toBeDefined();
      expect(result.data.salary).toBeDefined();
      expect(result.data.salary?.monthlyGrossSalary).toBe(69000);

      // Operational HRMS sections must be null
      expect(result.data.attendance).toBeNull();
      expect(result.data.leave).toBeNull();
      expect(result.data.expenses).toBeNull();
      expect(result.data.payroll).toBeNull();
      expect(result.data.onboarding).toBeNull();

      // Operational domain services must not be queried
      expect(mockAttendanceService.getTodayStatus).not.toHaveBeenCalled();
      expect(mockLeavesService.getLeaveDashboardSummary).not.toHaveBeenCalled();
      expect(
        mockExpensesService.getEmployeeExpenseSummary,
      ).not.toHaveBeenCalled();
      expect(
        mockPayslipsService.getLatestPayslipSummary,
      ).not.toHaveBeenCalled();
    });
  });

  describe('Lifecycle Status Enforcement', () => {
    it('PENDING_APPROVAL: returns profile, onboarding checklist, and salary, but sets operational sections to null without calling services', async () => {
      const pendingEmployee = createMockEmployeeLean(
        EmploymentStatus.PENDING_APPROVAL,
      );
      pendingEmployee.onboardingStatus = OnboardingStatus.IN_PROGRESS;
      mockEmployeeRepo.findByUserId.mockResolvedValue(pendingEmployee);
      mockAuthorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: true,
        hasHrmsAccess: true,
      });
      mockEmployeesService.getOwnProfile.mockResolvedValue({
        ...mockProfile,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
      });
      mockEmployeeSalariesService.getCurrentSalary.mockResolvedValue(null);

      const req = createMockRequest();
      const result = await controller.getEmployeeDashboard(req);

      expect(result.data.employee.employmentStatus).toBe(
        EmploymentStatus.PENDING_APPROVAL,
      );
      expect(result.data.onboarding).toEqual({
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
        accountActivated: true,
        profileCompleted: true,
        bankDetailsSubmitted: true,
        documentsSubmitted: true,
        incompleteSections: [],
      });
      expect(result.data.attendance).toBeNull();
      expect(result.data.leave).toBeNull();
      expect(result.data.expenses).toBeNull();
      expect(result.data.payroll).toBeNull();

      expect(mockAttendanceService.getTodayStatus).not.toHaveBeenCalled();
      expect(mockLeavesService.getLeaveDashboardSummary).not.toHaveBeenCalled();
      expect(
        mockExpensesService.getEmployeeExpenseSummary,
      ).not.toHaveBeenCalled();
      expect(
        mockPayslipsService.getLatestPayslipSummary,
      ).not.toHaveBeenCalled();
    });

    it('ACTIVE / PROBATION / NOTICE_PERIOD: returns all eligible operational sections', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue(
        createMockEmployeeLean(EmploymentStatus.ACTIVE),
      );
      mockAuthorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: true,
        hasHrmsAccess: true,
      });
      mockEmployeesService.getOwnProfile.mockResolvedValue(mockProfile);
      mockEmployeeSalariesService.getCurrentSalary.mockResolvedValue(
        mockSalaryAssignment,
      );
      mockAttendanceService.getTodayStatus.mockResolvedValue(
        mockTodayAttendance,
      );
      mockLeavesService.getLeaveDashboardSummary.mockResolvedValue(
        mockLeaveSummary,
      );
      mockExpensesService.getEmployeeExpenseSummary.mockResolvedValue(
        mockExpenseSummary,
      );
      mockPayslipsService.getLatestPayslipSummary.mockResolvedValue(
        mockLatestPayslip,
      );

      const req = createMockRequest();
      const result = await controller.getEmployeeDashboard(req);

      expect(result.data.employee.employmentStatus).toBe(
        EmploymentStatus.ACTIVE,
      );
      expect(result.data.attendance?.status).toBe(AttendanceStatus.CHECKED_IN);
      expect(result.data.leave?.balances).toHaveLength(1);
      expect(result.data.expenses?.pendingCount).toBe(1);
      expect(result.data.payroll?.netSalary).toBe(64500);
      expect(result.data.salary?.monthlyGrossSalary).toBe(69000);
    });

    it('RESIGNED / TERMINATED: blocks operational attendance, leave, onboarding; returns historical salary, expenses, and payroll', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue(
        createMockEmployeeLean(EmploymentStatus.RESIGNED),
      );
      mockAuthorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: true,
        hasHrmsAccess: true,
      });
      mockEmployeesService.getOwnProfile.mockResolvedValue({
        ...mockProfile,
        employmentStatus: EmploymentStatus.RESIGNED,
      });
      mockEmployeeSalariesService.getCurrentSalary.mockResolvedValue(
        mockSalaryAssignment,
      );
      mockExpensesService.getEmployeeExpenseSummary.mockResolvedValue(
        mockExpenseSummary,
      );
      mockPayslipsService.getLatestPayslipSummary.mockResolvedValue(
        mockLatestPayslip,
      );

      const req = createMockRequest();
      const result = await controller.getEmployeeDashboard(req);

      expect(result.data.employee.employmentStatus).toBe(
        EmploymentStatus.RESIGNED,
      );
      // Blocked operational sections
      expect(result.data.attendance).toBeNull();
      expect(result.data.leave).toBeNull();
      expect(result.data.onboarding).toBeNull();

      // Permitted historical sections
      expect(result.data.salary?.monthlyGrossSalary).toBe(69000);
      expect(result.data.expenses?.pendingCount).toBe(1);
      expect(result.data.payroll?.payslipId).toBe(mockLatestPayslip.payslipId);

      expect(mockAttendanceService.getTodayStatus).not.toHaveBeenCalled();
      expect(mockLeavesService.getLeaveDashboardSummary).not.toHaveBeenCalled();
    });
  });

  describe('Null Safety & Empty Data Handling', () => {
    it('returns valid dashboard when salary and payslip records do not exist', async () => {
      mockEmployeeRepo.findByUserId.mockResolvedValue(
        createMockEmployeeLean(EmploymentStatus.PROBATION),
      );
      mockAuthorizationService.resolveUserModuleAccess.mockResolvedValue({
        hasCrmAccess: true,
        hasHrmsAccess: true,
      });
      mockEmployeesService.getOwnProfile.mockResolvedValue({
        ...mockProfile,
        employmentStatus: EmploymentStatus.PROBATION,
      });
      mockEmployeeSalariesService.getCurrentSalary.mockResolvedValue(null);
      mockAttendanceService.getTodayStatus.mockResolvedValue(null);
      mockLeavesService.getLeaveDashboardSummary.mockResolvedValue({
        totalAvailableDays: 0,
        totalPendingDays: 0,
        pendingRequestsCount: 0,
        balances: [],
      });
      mockExpensesService.getEmployeeExpenseSummary.mockResolvedValue(null);
      mockPayslipsService.getLatestPayslipSummary.mockResolvedValue(null);

      const req = createMockRequest();
      const result = await controller.getEmployeeDashboard(req);

      expect(result.data.employee.employmentStatus).toBe(
        EmploymentStatus.PROBATION,
      );
      expect(result.data.salary).toBeNull();
      expect(result.data.payroll).toBeNull();
      expect(result.data.attendance).toBeNull();
      expect(result.data.expenses).toBeNull();
      expect(result.data.leave?.balances).toEqual([]);
    });
  });
});
