import { Controller, Get, Query, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { RequireAnyPermission } from '../../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import type { AuthenticatedRequest } from '../../auth/types/auth-request.type';
import { ManagerDashboardService } from '../services/manager-dashboard.service';
import {
  ManagerDashboardResponseDto,
  ManagerTeamAttendanceListResponseDto,
  ManagerTodayAttendanceDto,
} from '../dto/manager-dashboard-response.dto';
import { ManagerTeamAttendanceQueryDto } from '../dto/manager-team-attendance-query.dto';

@ApiTags('HRMS - Manager Dashboard')
@ApiBearerAuth('access-token')
@Controller({
  path: 'dashboard/manager',
  version: '1',
})
export class ManagerDashboardController {
  constructor(
    private readonly managerDashboardService: ManagerDashboardService,
  ) {}

  @Get()
  @RequireAnyPermission(
    PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
    PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
    PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
    PermissionKeys.LEAVE_REQUESTS_APPROVE,
    PermissionKeys.LEAVE_REQUESTS_REJECT,
    PermissionKeys.COMP_OFF_VIEW_TEAM,
    PermissionKeys.COMP_OFF_REVIEW,
    PermissionKeys.ATTENDANCE_APPROVE,
    PermissionKeys.ATTENDANCE_VIEW,
    PermissionKeys.EXPENSES_MANAGER_APPROVE,
  )
  @ApiOperation({
    summary:
      'Get Manager Dashboard overview (direct-report counts, today team attendance summary, and permission-scoped pending approval counts)',
  })
  @ApiOkResponse({
    description: 'Manager Dashboard overview fetched successfully',
    type: ManagerDashboardResponseDto,
  })
  @ApiForbiddenResponse({
    description:
      'Insufficient permissions, inactive employee profile, or no active direct reports assigned',
  })
  async getOverview(@Req() req: AuthenticatedRequest) {
    const data = await this.managerDashboardService.getOverview(
      req.user.userId,
      req.user.roleIds ?? [],
    );
    return { success: true, data };
  }

  @Get('attendance/today')
  @RequireAnyPermission(
    PermissionKeys.ATTENDANCE_APPROVE,
    PermissionKeys.ATTENDANCE_VIEW,
    PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
    PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
  )
  @ApiOperation({
    summary:
      'Get today attendance summary strictly scoped to the authenticated manager active direct reports',
  })
  @ApiOkResponse({
    description: 'Team today attendance summary fetched successfully',
    type: ManagerTodayAttendanceDto,
  })
  @ApiForbiddenResponse({
    description:
      'Insufficient permissions, inactive employee profile, or no active direct reports assigned',
  })
  async getTodayAttendance(@Req() req: AuthenticatedRequest) {
    const data = await this.managerDashboardService.getTodayAttendance(
      req.user.userId,
    );
    return { success: true, data };
  }

  @Get('attendance/today/employees')
  @RequireAnyPermission(
    PermissionKeys.ATTENDANCE_APPROVE,
    PermissionKeys.ATTENDANCE_VIEW,
    PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
    PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
  )
  @ApiOperation({
    summary:
      'Get paginated employee-wise today attendance strictly scoped to the authenticated manager active direct reports',
  })
  @ApiOkResponse({
    description: 'Team today employee-wise attendance fetched successfully',
    type: ManagerTeamAttendanceListResponseDto,
  })
  @ApiForbiddenResponse({
    description:
      'Insufficient permissions, inactive employee profile, or no active direct reports assigned',
  })
  async getTodayTeamAttendanceEmployees(
    @Query() query: ManagerTeamAttendanceQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data =
      await this.managerDashboardService.getTodayTeamAttendanceEmployees(
        req.user.userId,
        query,
      );
    return { success: true, data };
  }
}
