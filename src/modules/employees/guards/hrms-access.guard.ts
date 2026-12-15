import {
  Injectable,
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { EmployeeRepository } from '../repositories/employee.repository';
import {
  REQUIRE_ANY_PERMISSION_KEY,
  REQUIRE_HRMS_SELF_SERVICE_KEY,
  REQUIRE_PERMISSIONS_KEY,
} from '../../../common/decorators/require-permissions.decorator';
import { AuthenticatedRequest } from '../../auth/types/auth-request.type';
import {
  ActiveEmploymentStatuses,
  EmploymentStatus,
  EssSelfServiceAllowedStatuses,
} from '../constants/employee.constant';
import {
  HRMS_MODULES,
  PermissionKeys,
} from '../../permissions/constants/permission.constant';
import { AuthorizationService } from '../../authorization/authorization.service';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';

@Injectable()
export class HrmsAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly employeeRepository: EmployeeRepository,
    @Optional() private readonly authorizationService?: AuthorizationService,
  ) {}

  private extractValidatedPermissions(rawMetadata: unknown): string[] {
    if (rawMetadata === undefined || rawMetadata === null) {
      return [];
    }

    if (
      !Array.isArray(rawMetadata) ||
      rawMetadata.length === 0 ||
      rawMetadata.some(
        (entry) => typeof entry !== 'string' || entry.trim().length === 0,
      )
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Malformed or empty authorization metadata on route',
        HttpStatus.FORBIDDEN,
      );
    }

    return rawMetadata.map((entry: string) => entry.trim());
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rawRequired = this.reflector.getAllAndOverride<unknown>(
      REQUIRE_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    const rawAny = this.reflector.getAllAndOverride<unknown>(
      REQUIRE_ANY_PERMISSION_KEY,
      [context.getHandler(), context.getClass()],
    );

    const requiredPermissions = this.extractValidatedPermissions(rawRequired);
    const anyPermissions = this.extractValidatedPermissions(rawAny);
    const isSelfServiceHrms =
      this.reflector.getAllAndOverride<boolean>(REQUIRE_HRMS_SELF_SERVICE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) === true;

    const effectivePermissions = Array.from(
      new Set([...requiredPermissions, ...anyPermissions]),
    );

    if (isSelfServiceHrms && !effectivePermissions.length) {
      return this.validateSelfServiceHrmsAccess(context);
    }

    // If route requires no permissions and is not marked for self-service HRMS checks, allow immediately
    if (!effectivePermissions.length) {
      return true;
    }

    // Check if any of the required permissions target operational HRMS modules
    // Supports both standard single/snake_case modules (attendance, leave_types) and registered compound modules (employee.salaries)
    const isHrmsRequest = effectivePermissions.some((permKey) => {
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

    // Check if the authenticated user has an active (non-deleted) linked Employee record
    const employee = await this.employeeRepository.findByUserId(user.userId);
    if (!employee) {
      // Distinguish genuinely unlinked Admin/HR users from users whose employee record was soft-deleted
      const deletedEmployee =
        typeof this.employeeRepository.findSoftDeletedByUserId === 'function'
          ? await this.employeeRepository.findSoftDeletedByUserId(user.userId)
          : null;

      if (deletedEmployee) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Operational HRMS access is not permitted because your linked employee record has been deleted.',
          HttpStatus.FORBIDDEN,
        );
      }

      // Do not block Admin/HR/Super Admin users who genuinely do not have an employee record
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
      effectivePermissions.every(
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

  private async validateSelfServiceHrmsAccess(
    context: ExecutionContext,
  ): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;
    if (!user?.userId) {
      return true;
    }

    if (!this.authorizationService) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'HRMS authorization service unavailable.',
        HttpStatus.FORBIDDEN,
      );
    }

    const access = await this.authorizationService.resolveUserModuleAccess(
      user.roleIds ?? [],
    );
    if (!access?.hasHrmsAccess) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'HRMS module access is required for employee self-service.',
        HttpStatus.FORBIDDEN,
      );
    }

    const employee = await this.employeeRepository.findByUserId(user.userId);
    if (!employee) {
      const deletedEmployee =
        typeof this.employeeRepository.findSoftDeletedByUserId === 'function'
          ? await this.employeeRepository.findSoftDeletedByUserId(user.userId)
          : null;

      if (deletedEmployee) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Employee self-service access is not permitted because your linked employee record has been deleted.',
          HttpStatus.FORBIDDEN,
        );
      }

      // Allow service handler to throw 404 RESOURCE_NOT_FOUND for genuinely unlinked HRMS users
      return true;
    }

    if (!EssSelfServiceAllowedStatuses.includes(employee.employmentStatus)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Employee self-service access is not permitted for employees with employment status '${String(employee.employmentStatus)}'.`,
        HttpStatus.FORBIDDEN,
      );
    }

    return true;
  }
}
