import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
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

  private parseFilterParams(
    targetModel?: string,
    targetId?: string,
    actorId?: string,
    action?: string,
  ) {
    const targetModels = targetModel
      ? targetModel
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;

    const trimmedTargetId = targetId?.trim();
    if (trimmedTargetId && !Types.ObjectId.isValid(trimmedTargetId)) {
      throw new BadRequestException(
        'Invalid targetId filter (must be a 24-character ObjectId)',
      );
    }

    const trimmedActorId = actorId?.trim();
    if (trimmedActorId && !Types.ObjectId.isValid(trimmedActorId)) {
      throw new BadRequestException(
        'Invalid actorId filter (must be a 24-character ObjectId)',
      );
    }

    const validTargetId = trimmedTargetId
      ? new Types.ObjectId(trimmedTargetId)
      : undefined;
    const validActorId = trimmedActorId
      ? new Types.ObjectId(trimmedActorId)
      : undefined;

    return {
      targetModels,
      targetId: validTargetId,
      actorId: validActorId,
      action: action?.trim() || undefined,
    };
  }

  private parsePositiveIntParam(
    raw: string | undefined,
    fieldName: string,
  ): number | undefined {
    if (raw === undefined || raw.trim() === '') return undefined;
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      throw new BadRequestException(
        `Invalid ${fieldName} query parameter (must be a positive integer)`,
      );
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || parsed < 1) {
      throw new BadRequestException(
        `Invalid ${fieldName} query parameter (must be >= 1)`,
      );
    }
    return parsed;
  }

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
    const parsedFilter = this.parseFilterParams(
      targetModel,
      targetId,
      actorId,
      action,
    );

    const result = await this.auditLogsService.listLogs({
      ...parsedFilter,
      page: this.parsePositiveIntParam(page, 'page'),
      limit: this.parsePositiveIntParam(limit, 'limit'),
    });

    return {
      success: true,
      data: result.data,
      meta: result.meta,
    };
  }

  @Get('export')
  @ApiOperation({
    summary: 'Export filtered audit logs as formula-safe CSV',
  })
  @ApiOkResponse({ description: 'Audit logs CSV generated successfully' })
  @ApiQuery({ name: 'targetModel', required: false, type: String })
  @ApiQuery({ name: 'targetId', required: false, type: String })
  @ApiQuery({ name: 'actorId', required: false, type: String })
  @ApiQuery({ name: 'action', required: false, type: String })
  @RequirePermissions(PermissionKeys.AUDIT_LOGS_EXPORT)
  async exportCsv(
    @Res() res: Response,
    @Query('targetModel') targetModel?: string,
    @Query('targetId') targetId?: string,
    @Query('actorId') actorId?: string,
    @Query('action') action?: string,
  ): Promise<void> {
    const parsedFilter = this.parseFilterParams(
      targetModel,
      targetId,
      actorId,
      action,
    );
    await this.auditLogsService.exportLogsCsv(parsedFilter, res);
  }
}
