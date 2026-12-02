import { Controller, Get } from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
} from '@nestjs/swagger';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { HrDashboardService } from '../services/hr-dashboard.service';
import { HrDashboardResponseDto } from '../dto/hr-dashboard-response.dto';

@ApiTags('HR - Dashboard')
@ApiBearerAuth('access-token')
@Controller({ path: 'dashboard', version: '1' })
export class HrDashboardController {
  constructor(private readonly hrDashboardService: HrDashboardService) {}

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
  @ApiForbiddenResponse({
    description:
      'User lacks required HR/Admin permissions or operational HRMS access.',
  })
  @RequirePermissions(PermissionKeys.EMPLOYEES_VIEW)
  async getHrDashboard() {
    const data = await this.hrDashboardService.getHrDashboard();
    return { success: true, data };
  }
}
