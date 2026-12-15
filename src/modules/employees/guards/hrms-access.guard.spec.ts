/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-argument */
import { ExecutionContext, HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { HrmsAccessGuard } from './hrms-access.guard';
import { EmployeeRepository } from '../repositories/employee.repository';
import {
  EmploymentStatus,
  Gender,
  EmploymentType,
} from '../constants/employee.constant';
import { ErrorCode } from '../../../common/errors/error-codes';
import { AppError } from '../../../common/errors/app-error';
import {
  REQUIRE_ANY_PERMISSION_KEY,
  REQUIRE_PERMISSIONS_KEY,
  RequireAnyPermission,
  RequireHrmsSelfServiceAccess,
  RequirePermissions,
} from '../../../common/decorators/require-permissions.decorator';
import { AuthorizationService } from '../../authorization/authorization.service';

describe('HrmsAccessGuard', () => {
  let guard: HrmsAccessGuard;
  let reflector: jest.Mocked<Reflector>;
  let employeeRepo: jest.Mocked<EmployeeRepository>;
  let context: jest.Mocked<ExecutionContext>;

  const mockUserId = new Types.ObjectId();
  const mockEmployeeId = new Types.ObjectId();

  const baseEmployee = {
    _id: mockEmployeeId,
    userId: mockUserId,
    employeeCode: 'EMP-0001',
    firstName: 'Jane',
    lastName: 'Doe',
    workEmail: 'jane.doe@company.com',
    employmentType: EmploymentType.FULL_TIME,
    employmentStatus: EmploymentStatus.ACTIVE,
    dateOfJoining: new Date(),
    departmentId: new Types.ObjectId(),
    designationId: new Types.ObjectId(),
    branchId: new Types.ObjectId(),
    gender: Gender.FEMALE,
    skills: [],
    certifications: [],
    deletedAt: null,
  };

  beforeEach(() => {
    reflector = {
      getAllAndOverride: jest.fn(),
    } as unknown as jest.Mocked<Reflector>;

    employeeRepo = {
      findByUserId: jest.fn(),
      findSoftDeletedByUserId: jest.fn().mockResolvedValue(null),
    } as unknown as jest.Mocked<EmployeeRepository>;

    guard = new HrmsAccessGuard(reflector, employeeRepo);

    context = {
      getHandler: jest.fn(),
      getClass: jest.fn(),
      switchToHttp: jest.fn().mockReturnValue({
        getRequest: jest.fn().mockReturnValue({
          user: { userId: mockUserId, roleIds: [] },
        }),
      }),
    } as unknown as jest.Mocked<ExecutionContext>;
  });

  describe('Preserving Unrestricted / Self-Service Access', () => {
    it('allows access immediately without DB lookup if route requires no permissions (e.g. onboarding self-service)', async () => {
      reflector.getAllAndOverride.mockReturnValue(undefined);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(employeeRepo.findByUserId).not.toHaveBeenCalled();
    });

    it('allows access immediately if route permissions belong strictly to CRM modules', async () => {
      reflector.getAllAndOverride.mockReturnValue([
        'leads.view',
        'contacts.create',
      ]);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(employeeRepo.findByUserId).not.toHaveBeenCalled();
    });

    it('allows access immediately if route permissions belong to core admin modules (e.g. users, roles)', async () => {
      reflector.getAllAndOverride.mockReturnValue(['users.view', 'roles.edit']);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(employeeRepo.findByUserId).not.toHaveBeenCalled();
    });
  });

  describe('Admin / HR Users Without Employee Record', () => {
    it('does not block Admin/HR users who genuinely do not have an employee record', async () => {
      reflector.getAllAndOverride.mockReturnValue(['attendance.view']);
      employeeRepo.findByUserId.mockResolvedValueOnce(null);
      employeeRepo.findSoftDeletedByUserId.mockResolvedValueOnce(null);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(employeeRepo.findByUserId).toHaveBeenCalledWith(mockUserId);
      expect(employeeRepo.findSoftDeletedByUserId).toHaveBeenCalledWith(
        mockUserId,
      );
    });

    it('blocks operational HRMS access when user only has a soft-deleted linked employee record', async () => {
      reflector.getAllAndOverride.mockReturnValue(['attendance.create']);
      employeeRepo.findByUserId.mockResolvedValueOnce(null);
      employeeRepo.findSoftDeletedByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: new Date(),
      } as any);

      await expect(guard.canActivate(context)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          'Operational HRMS access is not permitted because your linked employee record has been deleted.',
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('blocks expenses.view_own when linked employee record is soft-deleted', async () => {
      reflector.getAllAndOverride.mockReturnValue(['expenses.view_own']);
      employeeRepo.findByUserId.mockResolvedValueOnce(null);
      employeeRepo.findSoftDeletedByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
        deletedAt: new Date(),
      } as any);

      await expect(guard.canActivate(context)).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('preserves CRM route access even if user had a soft-deleted linked employee record', async () => {
      reflector.getAllAndOverride.mockReturnValue(['leads.view', 'deals.edit']);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(employeeRepo.findByUserId).not.toHaveBeenCalled();
      expect(employeeRepo.findSoftDeletedByUserId).not.toHaveBeenCalled();
    });

    it('uses active linked employee if user has both a prior soft-deleted employee and a newly linked active employee', async () => {
      reflector.getAllAndOverride.mockReturnValue(['attendance.create']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      } as any);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
      expect(employeeRepo.findSoftDeletedByUserId).not.toHaveBeenCalled();
    });
  });

  describe('Enforcing Operational HRMS Access Restrictions on Employees', () => {
    it('blocks pending-approval employee from attendance module', async () => {
      reflector.getAllAndOverride.mockReturnValue(['attendance.create']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      } as any);

      await expect(guard.canActivate(context)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          "Operational HRMS access is not permitted for employees with employment status 'pending_approval'. Only active employees can access HRMS operations.",
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('blocks pending-approval employee from expenses module', async () => {
      reflector.getAllAndOverride.mockReturnValue(['expenses.create']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      } as any);

      await expect(guard.canActivate(context)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          "Operational HRMS access is not permitted for employees with employment status 'pending_approval'. Only active employees can access HRMS operations.",
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('blocks pending-approval employee from payroll and payslips', async () => {
      reflector.getAllAndOverride.mockReturnValue(['payslips.view_own']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      } as any);

      await expect(guard.canActivate(context)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          "Operational HRMS access is not permitted for employees with employment status 'pending_approval'. Only active employees can access HRMS operations.",
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('blocks resigned employee from operational HRMS modules', async () => {
      reflector.getAllAndOverride.mockReturnValue(['leaves.apply']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
      } as any);

      await expect(guard.canActivate(context)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          "Operational HRMS access is not permitted for employees with employment status 'resigned'. Only active employees can access HRMS operations.",
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('blocks terminated employee from operational HRMS modules', async () => {
      reflector.getAllAndOverride.mockReturnValue(['attendance.create']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
      } as any);

      await expect(guard.canActivate(context)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          "Operational HRMS access is not permitted for employees with employment status 'terminated'. Only active employees can access HRMS operations.",
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('allows active employee operational access', async () => {
      reflector.getAllAndOverride.mockReturnValue(['attendance.create']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      } as any);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
    });

    it('allows probation employee operational access', async () => {
      reflector.getAllAndOverride.mockReturnValue(['expenses.create']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PROBATION,
      } as any);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
    });

    it('allows notice_period employee operational access', async () => {
      reflector.getAllAndOverride.mockReturnValue(['leaves.apply']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.NOTICE_PERIOD,
      } as any);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
    });

    it('blocks pending-approval employee from compound module employee.salaries.assign', async () => {
      reflector.getAllAndOverride.mockReturnValue(['employee.salaries.assign']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      } as any);

      await expect(guard.canActivate(context)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          "Operational HRMS access is not permitted for employees with employment status 'pending_approval'. Only active employees can access HRMS operations.",
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('blocks pending-approval employee from compound module employee.salaries.view', async () => {
      reflector.getAllAndOverride.mockReturnValue(['employee.salaries.view']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      } as any);

      await expect(guard.canActivate(context)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          "Operational HRMS access is not permitted for employees with employment status 'pending_approval'. Only active employees can access HRMS operations.",
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('allows active employee access to compound module employee.salaries.view', async () => {
      reflector.getAllAndOverride.mockReturnValue(['employee.salaries.view']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      } as any);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
    });

    it('allows separated (resigned) employee read-only access to own expenses (expenses.view_own)', async () => {
      reflector.getAllAndOverride.mockReturnValue(['expenses.view_own']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
      } as any);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
    });

    it('allows separated (terminated) employee read-only access to own expenses (expenses.view_own)', async () => {
      reflector.getAllAndOverride.mockReturnValue(['expenses.view_own']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
      } as any);

      const result = await guard.canActivate(context);

      expect(result).toBe(true);
    });

    it('blocks separated (resigned) employee from operational expenses access (expenses.create)', async () => {
      reflector.getAllAndOverride.mockReturnValue(['expenses.create']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
      } as any);

      await expect(guard.canActivate(context)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          "Operational HRMS access is not permitted for employees with employment status 'resigned'. Only active employees can access HRMS operations.",
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('blocks separated (terminated) employee from operational expenses access (expenses.create)', async () => {
      reflector.getAllAndOverride.mockReturnValue(['expenses.create']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
      } as any);

      await expect(guard.canActivate(context)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          "Operational HRMS access is not permitted for employees with employment status 'terminated'. Only active employees can access HRMS operations.",
          HttpStatus.FORBIDDEN,
        ),
      );
    });

    it('blocks pending-approval employee from expenses.view_own', async () => {
      reflector.getAllAndOverride.mockReturnValue(['expenses.view_own']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
      } as any);

      await expect(guard.canActivate(context)).rejects.toThrow(
        new AppError(
          ErrorCode.FORBIDDEN,
          "Operational HRMS access is not permitted for employees with employment status 'pending_approval'. Only active employees can access HRMS operations.",
          HttpStatus.FORBIDDEN,
        ),
      );
    });
  });

  describe('Enforcing @RequireAnyPermission Metadata Inspection', () => {
    it('blocks pending-approval, resigned, and terminated employees on routes decorated only with @RequireAnyPermission', async () => {
      reflector.getAllAndOverride.mockImplementation((key: string) =>
        key === REQUIRE_ANY_PERMISSION_KEY
          ? ['attendance.view', 'attendance.create']
          : key === REQUIRE_PERMISSIONS_KEY
            ? undefined
            : undefined,
      );

      for (const status of [
        EmploymentStatus.PENDING_APPROVAL,
        EmploymentStatus.RESIGNED,
        EmploymentStatus.TERMINATED,
      ]) {
        employeeRepo.findByUserId.mockResolvedValueOnce({
          ...baseEmployee,
          employmentStatus: status,
        } as any);

        await expect(guard.canActivate(context)).rejects.toThrow(
          new AppError(
            ErrorCode.FORBIDDEN,
            `Operational HRMS access is not permitted for employees with employment status '${status}'. Only active employees can access HRMS operations.`,
            HttpStatus.FORBIDDEN,
          ),
        );
      }
    });

    it('allows active employee and pure CRM @RequireAnyPermission routes appropriately', async () => {
      reflector.getAllAndOverride.mockImplementation((key: string) =>
        key === REQUIRE_ANY_PERMISSION_KEY
          ? ['comp_off.view_own', 'comp_off.view']
          : undefined,
      );
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      } as any);

      await expect(guard.canActivate(context)).resolves.toBe(true);

      reflector.getAllAndOverride.mockImplementation((key: string) =>
        key === REQUIRE_ANY_PERMISSION_KEY
          ? ['leads.view', 'sales.reports.view']
          : undefined,
      );
      await expect(guard.canActivate(context)).resolves.toBe(true);
    });
  });

  describe('Real Reflector & Lifecycle Integration Matrix', () => {
    class TestSecuredController {
      @RequirePermissions('attendance.view')
      strictAttendance() {
        return true;
      }

      @RequireAnyPermission('attendance.view', 'attendance.create')
      anyAttendance() {
        return true;
      }

      @RequireAnyPermission('leads.view', 'deals.view')
      crmRoute() {
        return true;
      }

      @RequirePermissions()
      emptyPermissions() {
        return true;
      }

      publicUnannotated() {
        return true;
      }
    }

    const createRealGuardContext = (
      handler: (...args: unknown[]) => unknown,
    ): ExecutionContext =>
      ({
        getHandler: () => handler,
        getClass: () => TestSecuredController,
        switchToHttp: () => ({
          getRequest: () => ({
            user: { userId: mockUserId, roleIds: [new Types.ObjectId()] },
          }),
        }),
      }) as unknown as ExecutionContext;

    it('rejects malformed or explicitly empty authorization metadata while preserving unannotated routes', async () => {
      const realReflector = new Reflector();
      const realGuard = new HrmsAccessGuard(realReflector, employeeRepo);

      await expect(
        realGuard.canActivate(
          createRealGuardContext(
            TestSecuredController.prototype.emptyPermissions,
          ),
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      const malformedHandler = () => undefined;
      Reflect.defineMetadata(
        REQUIRE_PERMISSIONS_KEY,
        'attendance.view',
        malformedHandler,
      );
      await expect(
        realGuard.canActivate(createRealGuardContext(malformedHandler)),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      await expect(
        realGuard.canActivate(
          createRealGuardContext(
            TestSecuredController.prototype.publicUnannotated,
          ),
        ),
      ).resolves.toBe(true);
    });

    it('enforces @RequirePermissions and @RequireAnyPermission across active, blocked lifecycle states, CRM-only, and Super Admin (no employee record)', async () => {
      const realReflector = new Reflector();
      const realGuard = new HrmsAccessGuard(realReflector, employeeRepo);

      for (const handler of [
        TestSecuredController.prototype.strictAttendance,
        TestSecuredController.prototype.anyAttendance,
      ]) {
        employeeRepo.findByUserId.mockResolvedValueOnce({
          ...baseEmployee,
          employmentStatus: EmploymentStatus.ACTIVE,
        } as any);
        await expect(
          realGuard.canActivate(createRealGuardContext(handler)),
        ).resolves.toBe(true);

        for (const blockedStatus of [
          EmploymentStatus.PENDING_APPROVAL,
          EmploymentStatus.RESIGNED,
          EmploymentStatus.TERMINATED,
        ]) {
          employeeRepo.findByUserId.mockResolvedValueOnce({
            ...baseEmployee,
            employmentStatus: blockedStatus,
          } as any);
          await expect(
            realGuard.canActivate(createRealGuardContext(handler)),
          ).rejects.toMatchObject({
            code: ErrorCode.FORBIDDEN,
            statusCode: HttpStatus.FORBIDDEN,
          });
        }

        // Super Admin / non-employee HR account
        employeeRepo.findByUserId.mockResolvedValueOnce(null);
        await expect(
          realGuard.canActivate(createRealGuardContext(handler)),
        ).resolves.toBe(true);
      }

      // CRM-only route bypasses employee lifecycle check without querying DB
      employeeRepo.findByUserId.mockClear();
      await expect(
        realGuard.canActivate(
          createRealGuardContext(TestSecuredController.prototype.crmRoute),
        ),
      ).resolves.toBe(true);
      expect(employeeRepo.findByUserId).not.toHaveBeenCalled();
    });
  });

  describe('ESS Self-Service (@RequireHrmsSelfServiceAccess) Enforcement (M2)', () => {
    class EssController {
      @RequireHrmsSelfServiceAccess()
      selfServiceEndpoint() {
        return true;
      }
    }

    const createEssContext = (): ExecutionContext =>
      ({
        getHandler: () => EssController.prototype.selfServiceEndpoint,
        getClass: () => EssController,
        switchToHttp: () => ({
          getRequest: () => ({
            user: { userId: mockUserId, roleIds: [new Types.ObjectId()] },
          }),
        }),
      }) as unknown as ExecutionContext;

    it('rejects CRM-only users (!hasHrmsAccess) on ESS self-service routes even without @RequirePermissions', async () => {
      const realReflector = new Reflector();
      const mockAuthService = {
        resolveUserModuleAccess: jest.fn().mockResolvedValue({
          hasCrmAccess: true,
          hasHrmsAccess: false,
          defaultRoute: '/crm',
        }),
      } as unknown as AuthorizationService;
      const essGuard = new HrmsAccessGuard(
        realReflector,
        employeeRepo,
        mockAuthService,
      );

      await expect(
        essGuard.canActivate(createEssContext()),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      expect(employeeRepo.findByUserId).not.toHaveBeenCalled();
    });

    it('rejects soft-deleted and INACTIVE/unsupported status employees while allowing active, separated, and pending-approval ESS employees', async () => {
      const realReflector = new Reflector();
      const mockAuthService = {
        resolveUserModuleAccess: jest.fn().mockResolvedValue({
          hasCrmAccess: false,
          hasHrmsAccess: true,
          defaultRoute: '/hrms',
        }),
      } as unknown as AuthorizationService;
      const essGuard = new HrmsAccessGuard(
        realReflector,
        employeeRepo,
        mockAuthService,
      );

      // Soft-deleted -> 403
      employeeRepo.findByUserId.mockResolvedValueOnce(null);
      employeeRepo.findSoftDeletedByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        deletedAt: new Date(),
      } as any);
      await expect(
        essGuard.canActivate(createEssContext()),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      // Unsupported / INACTIVE status -> 403
      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseEmployee,
        employmentStatus: 'inactive' as EmploymentStatus,
      } as any);
      await expect(
        essGuard.canActivate(createEssContext()),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      // Allowed ESS statuses -> true
      for (const status of [
        EmploymentStatus.ACTIVE,
        EmploymentStatus.PROBATION,
        EmploymentStatus.NOTICE_PERIOD,
        EmploymentStatus.RESIGNED,
        EmploymentStatus.TERMINATED,
        EmploymentStatus.PENDING_APPROVAL,
      ]) {
        employeeRepo.findByUserId.mockResolvedValueOnce({
          ...baseEmployee,
          employmentStatus: status,
        } as any);
        await expect(essGuard.canActivate(createEssContext())).resolves.toBe(
          true,
        );
      }
    });
  });
});
