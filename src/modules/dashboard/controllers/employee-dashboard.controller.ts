import { Controller, Get, Req } from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
  ApiBearerAuth,
  ApiNotFoundResponse,
} from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../../auth/types/auth-request.type';
import { EmployeeDashboardService } from '../services/employee-dashboard.service';
import { EmployeeDashboardResponseDto } from '../dto/employee-dashboard-response.dto';
import { RequireHrmsSelfServiceAccess } from '../../../common/decorators/require-permissions.decorator';

@ApiTags('Employee Self-Service - Dashboard')
@ApiBearerAuth('access-token')
@Controller({ path: 'dashboard', version: '1' })
export class EmployeeDashboardController {
  constructor(
    private readonly employeeDashboardService: EmployeeDashboardService,
  ) {}

  @Get('employee')
  @RequireHrmsSelfServiceAccess()
  @ApiOperation({
    summary: 'Get aggregated dashboard summary for authenticated employee',
    description:
      'Aggregates profile, attendance, leave balance, salary, expenses, payroll, and onboarding summaries strictly scoped to the authenticated employee.',
  })
  @ApiOkResponse({
    description: 'Aggregated employee self-service dashboard data.',
    type: EmployeeDashboardResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'No linked employee profile found for user.',
  })
  async getEmployeeDashboard(@Req() request: AuthenticatedRequest) {
    const data = await this.employeeDashboardService.getEmployeeDashboard(
      request.user.userId,
      request.user.roleIds,
    );
    return { success: true, data };
  }
}
