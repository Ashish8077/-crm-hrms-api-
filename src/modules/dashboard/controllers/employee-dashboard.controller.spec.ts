import { Test, TestingModule } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { EmployeeDashboardController } from './employee-dashboard.controller';
import { EmployeeDashboardService } from '../services/employee-dashboard.service';
import { REQUIRE_PERMISSIONS_KEY } from '../../../common/decorators/require-permissions.decorator';
import type { AuthenticatedRequest } from '../../auth/types/auth-request.type';

describe('EmployeeDashboardController', () => {
  let controller: EmployeeDashboardController;
  let reflector: Reflector;

  const mockEmployeeDashboardService = {
    getEmployeeDashboard: jest.fn(),
  };

  const actorUserId = new Types.ObjectId();
  const roleIds = [new Types.ObjectId()];

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [EmployeeDashboardController],
      providers: [
        Reflector,
        {
          provide: EmployeeDashboardService,
          useValue: mockEmployeeDashboardService,
        },
      ],
    }).compile();

    controller = module.get<EmployeeDashboardController>(
      EmployeeDashboardController,
    );
    reflector = module.get<Reflector>(Reflector);
  });

  describe('GET /dashboard/employee', () => {
    it('delegates to employeeDashboardService.getEmployeeDashboard with caller userId and roleIds', async () => {
      const mockResult = {
        employee: {
          profile: { id: 'emp-123', employeeCode: 'EMP-001' },
          employmentStatus: 'ACTIVE',
          onboardingStatus: 'COMPLETED',
        },
        attendance: null,
        leave: null,
        salary: null,
        expenses: null,
        payroll: null,
        onboarding: null,
      };
      mockEmployeeDashboardService.getEmployeeDashboard.mockResolvedValue(
        mockResult,
      );

      const req = {
        user: { userId: actorUserId, roleIds },
      } as unknown as AuthenticatedRequest;

      const result = await controller.getEmployeeDashboard(req);

      expect(
        mockEmployeeDashboardService.getEmployeeDashboard,
      ).toHaveBeenCalledWith(actorUserId, roleIds);
      expect(result).toEqual({ success: true, data: mockResult });
    });

    it('does not require administrative permissions (accessible to all authenticated employees)', () => {
      const handler = Object.getOwnPropertyDescriptor(
        EmployeeDashboardController.prototype,
        'getEmployeeDashboard',
      )?.value as (...args: unknown[]) => unknown;

      const permissions = reflector.get<string[]>(
        REQUIRE_PERMISSIONS_KEY,
        handler,
      );
      expect(permissions).toBeUndefined();
    });
  });
});
