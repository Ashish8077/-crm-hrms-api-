import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { EmployeeSalariesMeController } from './employee-salaries-me.controller';
import { EmployeeSalariesService } from './services/employee-salaries.service';
import { REQUIRE_PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import {
  SalaryStructureBasis,
  SalaryStructureFrequency,
} from '../salary-structures/constants/salary-structure.constant';
import { EmployeeSalaryStatus } from './constants/employee-salary.constant';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import type { EmployeeSalaryLean } from './schemas/employee-salary.schema';

describe('EmployeeSalariesMeController', () => {
  let controller: EmployeeSalariesMeController;
  let reflector: Reflector;

  const mockEmployeeSalariesService = {
    getMyCurrentSalary: jest.fn(),
  };

  const actorUserId = new Types.ObjectId();
  const mockSalaryAssignment: EmployeeSalaryLean = {
    _id: new Types.ObjectId(),
    employeeId: new Types.ObjectId(),
    salaryStructureId: new Types.ObjectId(),
    effectiveFrom: new Date('2026-01-01'),
    effectiveTo: null,
    salaryBasis: SalaryStructureBasis.CTC,
    salaryFrequency: SalaryStructureFrequency.MONTHLY,
    salaryAmount: 50000,
    salaryStructureVersion: 1,
    status: EmployeeSalaryStatus.ACTIVE,
    salarySnapshot: {
      salaryBasis: SalaryStructureBasis.CTC,
      salaryFrequency: SalaryStructureFrequency.MONTHLY,
      inputSalaryAmount: 50000,
      grossSalaryMonthly: 46000,
      grossSalaryAnnual: 552000,
      totalEmployerContributionsMonthly: 4000,
      totalEmployerContributionsAnnual: 48000,
      totalCtcMonthly: 50000,
      totalCtcAnnual: 600000,
      totalEmployeeDeductionsMonthly: 3000,
      totalEmployeeDeductionsAnnual: 36000,
      estimatedNetSalaryMonthly: 43000,
      estimatedNetSalaryAnnual: 516000,
      summary: {
        monthly: {
          grossSalary: 46000,
          employerContributions: 4000,
          totalCtc: 50000,
          employeeDeductions: 3000,
          estimatedNetSalary: 43000,
        },
        annual: {
          grossSalary: 552000,
          employerContributions: 48000,
          totalCtc: 600000,
          employeeDeductions: 36000,
          estimatedNetSalary: 516000,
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

  beforeEach(() => {
    jest.clearAllMocks();
    reflector = new Reflector();
    controller = new EmployeeSalariesMeController(
      mockEmployeeSalariesService as unknown as EmployeeSalariesService,
    );
  });

  describe('GET /employees/me/salary-assignment', () => {
    it('delegates to service.getMyCurrentSalary and returns mapped response', async () => {
      mockEmployeeSalariesService.getMyCurrentSalary.mockResolvedValue(
        mockSalaryAssignment,
      );

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      const result = await controller.getMySalaryAssignment(req, '2026-07-01');

      expect(
        mockEmployeeSalariesService.getMyCurrentSalary,
      ).toHaveBeenCalledWith(actorUserId, '2026-07-01');
      expect(result.success).toBe(true);
      expect(result.data).toBeDefined();
      expect(result.data?.id).toBe(mockSalaryAssignment._id.toString());
      expect(result.data?.employeeId).toBe(
        mockSalaryAssignment.employeeId.toString(),
      );
      expect(result.data?.salaryAmount).toBe(50000);
      expect(result.data?.salarySnapshot.totalCtcMonthly).toBe(50000);
      expect(
        'createdBy' in (result.data as unknown as Record<string, unknown>),
      ).toBe(false);
      expect(
        'updatedBy' in (result.data as unknown as Record<string, unknown>),
      ).toBe(false);
    });

    it('returns data: null with success: true when employee has no active salary assignment', async () => {
      mockEmployeeSalariesService.getMyCurrentSalary.mockResolvedValue(null);

      const req = {
        user: { userId: actorUserId, roleIds: [] },
      } as unknown as AuthenticatedRequest;

      const result = await controller.getMySalaryAssignment(req);

      expect(
        mockEmployeeSalariesService.getMyCurrentSalary,
      ).toHaveBeenCalledWith(actorUserId, undefined);
      expect(result).toEqual({ success: true, data: null });
    });

    it('does not require administrative permissions (accessible to all authenticated employees)', () => {
      const handler = Object.getOwnPropertyDescriptor(
        EmployeeSalariesMeController.prototype,
        'getMySalaryAssignment',
      )?.value as (...args: unknown[]) => unknown;
      const permissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        handler,
      );
      expect(permissions).toBeUndefined();
    });
  });
});
