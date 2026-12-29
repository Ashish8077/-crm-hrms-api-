import { Controller, Get, HttpStatus, Req } from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import type { AuthenticatedRequest } from '../../auth/types/auth-request.type';
import { EmployeesService } from '../../employees/employees.service';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { HrDashboardService } from '../services/hr-dashboard.service';
import { HrDashboardResponseDto } from '../dto/hr-dashboard-response.dto';

@ApiTags('HR - Dashboard')
@ApiBearerAuth('access-token')
@Controller({ path: 'dashboard', version: '1' })
export class HrDashboardController {
  constructor(
    private readonly hrDashboardService: HrDashboardService,
    private readonly employeesService: EmployeesService,
  ) {}

  @Get('hr')
  @ApiOperation({
    summary:
      'Get aggregated organization-wide dashboard summary for HR and Admin',
    description:
      'Aggregates employee headcount by employment status, today attendance breakdown, leave approvals, onboarding progress, current payroll period, and expense reimbursement metrics.',
  })
  @ApiOkResponse({
    description: 'Aggregated HR/Admin organization dashboard data.',
    type: HrDashboardResponseDto,
  })
  @ApiUnauthorizedResponse({
    description: 'Authentication required.',
  })
  @ApiForbiddenResponse({
    description:
      'User lacks required HR/Admin permissions or operational HRMS access.',
  })
  @RequirePermissions(PermissionKeys.EMPLOYEES_VIEW)
  async getHrDashboard(@Req() request?: AuthenticatedRequest) {
    if (!request?.user?.userId) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Authentication required',
        HttpStatus.UNAUTHORIZED,
      );
    }
    await this.employeesService.assertHrDirectoryAccessForActor(request.user);
    const data = await this.hrDashboardService.getHrDashboard();
    return { success: true, data };
  }
}
