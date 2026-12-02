import {
  Injectable,
  CanActivate,
  ExecutionContext,
  HttpStatus,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { EmployeeRepository } from '../repositories/employee.repository';
import { REQUIRE_PERMISSIONS_KEY } from '../../../common/decorators/require-permissions.decorator';
import { AuthenticatedRequest } from '../../auth/types/auth-request.type';
import {
  ActiveEmploymentStatuses,
  EmploymentStatus,
} from '../constants/employee.constant';
import {
  HRMS_MODULES,
  PermissionKeys,
} from '../../permissions/constants/permission.constant';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';

@Injectable()
export class HrmsAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly employeeRepository: EmployeeRepository,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      REQUIRE_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    // If route requires no permissions (e.g. public routes, onboarding self-service), allow immediately without DB lookup
    if (!requiredPermissions?.length) {
      return true;
    }

    // Check if any of the required permissions target operational HRMS modules
    // Supports both standard single/snake_case modules (attendance, leave_types) and registered compound modules (employee.salaries)
    const isHrmsRequest = requiredPermissions.some((permKey) => {
      const lastDotIndex = permKey.lastIndexOf('.');
      const fullModule =
        lastDotIndex !== -1 ? permKey.substring(0, lastDotIndex) : permKey;
      const rootModule = permKey.split('.')[0];
      return HRMS_MODULES.has(fullModule) || HRMS_MODULES.has(rootModule);
    });

    // If not an HRMS route (e.g. pure CRM, core users/roles/permissions), allow without querying employee
    if (!isHrmsRequest) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;
    if (!user?.userId) {
      return true;
    }

    // Check if the authenticated user has a linked Employee record
    const employee = await this.employeeRepository.findByUserId(user.userId);
    if (!employee) {
      // Do not block Admin/HR users who do not have an employee record
      return true;
    }

    // Narrowly scoped read-only historical exception:
    // Allow separated employees (RESIGNED, TERMINATED) read-only access to their own historical expenses.
    // PENDING_APPROVAL remains blocked.
    const isSeparatedEmployee =
      employee.employmentStatus === EmploymentStatus.RESIGNED ||
      employee.employmentStatus === EmploymentStatus.TERMINATED;

    const isSeparatedHistoricalExpenseRead =
      isSeparatedEmployee &&
      requiredPermissions.every(
        (permKey) => permKey === PermissionKeys.EXPENSES_VIEW_OWN,
      );

    if (isSeparatedHistoricalExpenseRead) {
      return true;
    }

    // Normal employee operational access requires ACTIVE, PROBATION, or NOTICE_PERIOD
    // Blocks PENDING_APPROVAL, INACTIVE, RESIGNED, and TERMINATED
    if (!ActiveEmploymentStatuses.includes(employee.employmentStatus)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Operational HRMS access is not permitted for employees with employment status '${employee.employmentStatus}'. Only active employees can access HRMS operations.`,
        HttpStatus.FORBIDDEN,
      );
    }

    return true;
  }
}
