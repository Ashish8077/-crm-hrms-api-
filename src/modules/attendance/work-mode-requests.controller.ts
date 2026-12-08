import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { ParseObjectIdPipe } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import {
  RequireAnyPermission,
  RequirePermissions,
} from '../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import { extractClientIp } from '../../common/utils/ip-validation.util';
import { WorkModeRequestService } from './services/work-mode-request.service';
import {
  CancelWorkModeRequestDto,
  CreateWorkModeRequestDto,
  ListWorkModeRequestQueryDto,
  RejectWorkModeRequestDto,
  ReviewWorkModeRequestDto,
} from './dto/work-mode-request.dto';

@ApiTags('Attendance Work Mode Requests')
@ApiBearerAuth('access-token')
@Controller({
  path: 'attendance/work-mode-requests',
  version: '1',
})
export class WorkModeRequestsController {
  constructor(
    private readonly workModeRequestService: WorkModeRequestService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Submit a WFH or On Duty request' })
  @ApiCreatedResponse({
    description: 'WFH / On Duty request submitted successfully.',
  })
  @RequirePermissions(PermissionKeys.ATTENDANCE_CREATE)
  async createRequest(
    @Body() dto: CreateWorkModeRequestDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.workModeRequestService.createRequest(
      request.user.userId,
      dto,
      {
        ipAddress: extractClientIp(request),
        userAgent: request.headers['user-agent'] ?? null,
      },
    );
    return { success: true, data: result };
  }

  @Get('me')
  @ApiOperation({
    summary: 'List WFH and On Duty requests for the authenticated employee',
  })
  @ApiOkResponse({ description: 'Paginated own work mode requests.' })
  @RequirePermissions(PermissionKeys.ATTENDANCE_CREATE)
  async listMyRequests(
    @Query() query: ListWorkModeRequestQueryDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.workModeRequestService.listMyRequests(
      request.user.userId,
      query,
    );
    return { success: true, data: result.data, meta: result.meta };
  }

  @Get('approvals/pending')
  @ApiOperation({
    summary:
      'List pending WFH and On Duty requests for reporting manager or HR approval',
  })
  @ApiOkResponse({ description: 'Paginated pending work mode requests.' })
  @RequireAnyPermission(
    PermissionKeys.ATTENDANCE_APPROVE,
    PermissionKeys.ATTENDANCE_VIEW,
    PermissionKeys.ATTENDANCE_CREATE,
  )
  async getPendingApprovals(
    @Query() query: ListWorkModeRequestQueryDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.workModeRequestService.getPendingApprovals(
      request.user.userId,
      query,
    );
    return { success: true, data: result.data, meta: result.meta };
  }

  @Get()
  @ApiOperation({
    summary: 'List WFH and On Duty requests scoped by HR, Manager, or Self',
  })
  @ApiOkResponse({ description: 'Paginated work mode requests.' })
  @RequireAnyPermission(
    PermissionKeys.ATTENDANCE_VIEW,
    PermissionKeys.ATTENDANCE_APPROVE,
    PermissionKeys.ATTENDANCE_CREATE,
  )
  async listRequests(
    @Query() query: ListWorkModeRequestQueryDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.workModeRequestService.listRequests(
      request.user.userId,
      query,
    );
    return { success: true, data: result.data, meta: result.meta };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get WFH or On Duty request details by ID' })
  @ApiParam({ name: 'id', description: 'Work mode request ID', type: String })
  @ApiOkResponse({ description: 'Work mode request details.' })
  @RequireAnyPermission(
    PermissionKeys.ATTENDANCE_VIEW,
    PermissionKeys.ATTENDANCE_APPROVE,
    PermissionKeys.ATTENDANCE_CREATE,
  )
  async getRequestById(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.workModeRequestService.getRequestById(
      request.user.userId,
      id,
    );
    return { success: true, data: result };
  }

  @Patch(':id/approve')
  @ApiOperation({ summary: 'Approve a pending WFH or On Duty request' })
  @ApiParam({ name: 'id', description: 'Work mode request ID', type: String })
  @ApiOkResponse({ description: 'Work mode request approved.' })
  @RequireAnyPermission(
    PermissionKeys.ATTENDANCE_APPROVE,
    PermissionKeys.ATTENDANCE_CREATE,
  )
  async approveRequest(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ReviewWorkModeRequestDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.workModeRequestService.approveRequest(
      id,
      request.user.userId,
      dto,
      {
        ipAddress: extractClientIp(request),
        userAgent: request.headers['user-agent'] ?? null,
      },
    );
    return { success: true, data: result };
  }

  @Patch(':id/reject')
  @ApiOperation({ summary: 'Reject a pending WFH or On Duty request' })
  @ApiParam({ name: 'id', description: 'Work mode request ID', type: String })
  @ApiOkResponse({ description: 'Work mode request rejected.' })
  @RequireAnyPermission(
    PermissionKeys.ATTENDANCE_APPROVE,
    PermissionKeys.ATTENDANCE_CREATE,
  )
  async rejectRequest(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: RejectWorkModeRequestDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.workModeRequestService.rejectRequest(
      id,
      request.user.userId,
      dto,
      {
        ipAddress: extractClientIp(request),
        userAgent: request.headers['user-agent'] ?? null,
      },
    );
    return { success: true, data: result };
  }

  @Patch(':id/cancel')
  @ApiOperation({ summary: 'Cancel own pending WFH or On Duty request' })
  @ApiParam({ name: 'id', description: 'Work mode request ID', type: String })
  @ApiOkResponse({ description: 'Work mode request cancelled.' })
  @RequirePermissions(PermissionKeys.ATTENDANCE_CREATE)
  async cancelRequest(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: CancelWorkModeRequestDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.workModeRequestService.cancelRequest(
      id,
      request.user.userId,
      dto,
      {
        ipAddress: extractClientIp(request),
        userAgent: request.headers['user-agent'] ?? null,
      },
    );
    return { success: true, data: result };
  }
}
