import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Types } from 'mongoose';
import { AuditLogsService } from './audit-logs.service';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../permissions/constants/permission.constant';

@ApiTags('Audit Logs')
@ApiBearerAuth('access-token')
@Controller({
  path: 'audit-logs',
  version: '1',
})
export class AuditLogsController {
  constructor(private readonly auditLogsService: AuditLogsService) {}

  @Get()
  @ApiOperation({
    summary:
      'List audit log entries (RBAC role/permission & CRM governance history)',
  })
  @ApiOkResponse({ description: 'Audit logs retrieved successfully' })
  @ApiQuery({ name: 'targetModel', required: false, type: String })
  @ApiQuery({ name: 'targetId', required: false, type: String })
  @ApiQuery({ name: 'actorId', required: false, type: String })
  @ApiQuery({ name: 'action', required: false, type: String })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @RequirePermissions(PermissionKeys.AUDIT_LOGS_VIEW)
  async list(
    @Query('targetModel') targetModel?: string,
    @Query('targetId') targetId?: string,
    @Query('actorId') actorId?: string,
    @Query('action') action?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const targetModels = targetModel
      ? targetModel
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;

    const validTargetId =
      targetId && Types.ObjectId.isValid(targetId)
        ? new Types.ObjectId(targetId)
        : undefined;
    const validActorId =
      actorId && Types.ObjectId.isValid(actorId)
        ? new Types.ObjectId(actorId)
        : undefined;

    const result = await this.auditLogsService.listLogs({
      targetModels,
      targetId: validTargetId,
      actorId: validActorId,
      action: action?.trim() || undefined,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    });

    return {
      success: true,
      data: result.data,
      meta: result.meta,
    };
  }
}
