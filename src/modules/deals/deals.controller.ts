import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  Req,
  Res,
  Query,
  UseInterceptors,
  UploadedFile,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiParam,
  ApiBearerAuth,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Types } from 'mongoose';
import { ParseObjectIdPipe } from '@nestjs/mongoose';
import { DealsService } from './deals.service';
import { CreateDealDto } from './dto/create-deal.dto';
import { UpdateDealDto } from './dto/update-deal.dto';
import { ListDealsQueryDto } from './dto/list-deals-query.dto';
import { ExportDealsQueryDto } from './dto/export-deals-query.dto';
import { AssignDealDto } from './dto/assign-deal.dto';
import { ChangeDealStageDto } from './dto/change-deal-stage.dto';
import { CloseDealDto } from './dto/close-deal.dto';
import { ReopenDealDto } from './dto/reopen-deal.dto';
import { BulkAssignDealsDto } from './dto/bulk-assign-deals.dto';
import { AddDealNoteDto } from './dto/add-deal-note.dto';
import { LogDealActivityDto } from './dto/log-deal-activity.dto';
import { UpdateDealActivityDto } from './dto/update-deal-activity.dto';
import { ForecastQueryDto } from './dto/forecast-query.dto';
import { ApproveDealDto } from './dto/approve-deal.dto';
import { UploadDealDocumentDto } from './dto/upload-deal-document.dto';
import { PaginationQueryDto } from '../../common/pagination/dto/pagination-query.dto';
import {
  RequirePermissions,
  RequireAnyPermission,
} from '../../common/decorators/require-permissions.decorator';
import {
  PermissionModule,
  PermissionAction,
  PermissionKey,
  PermissionKeys,
} from '../permissions/constants/permission.constant';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import { CRM_DOCUMENT_MULTER_OPTIONS } from '../../common/utils/crm-document-upload.util';

@ApiTags('CRM - Deals')
@ApiBearerAuth('access-token')
@Controller({ path: 'deals', version: [VERSION_NEUTRAL, '1'] })
export class DealsController {
  constructor(private readonly dealsService: DealsService) {}

  // ──────────────────────────────────────────────────────────────────────────
  // 1. Static Routes (MUST BE DECLARED BEFORE /:id TO PREVENT ROUTE AMBIGUITY)
  // ──────────────────────────────────────────────────────────────────────────

  @Post()
  @ApiOperation({ summary: 'Create a new deal opportunity' })
  @ApiCreatedResponse({ description: 'Deal created successfully' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.CREATE),
  )
  async create(
    @Body() dto: CreateDealDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const deal = await this.dealsService.create(dto, request.user.userId, {
      ipAddress,
      userAgent,
    });
    return { success: true, data: deal };
  }

  @Get()
  @ApiOperation({
    summary: 'List and search deals with filters and pagination',
  })
  @ApiOkResponse({ description: 'Paginated list of deals' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.VIEW),
  )
  async list(
    @Query() queryDto: ListDealsQueryDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.dealsService.findAll(
      queryDto,
      request.user.userId,
    );
    return { success: true, data: result.data, meta: result.meta };
  }

  @Get('assignable-owners')
  @ApiOperation({
    summary: 'List active users within caller data scope for deal assignment',
  })
  @ApiOkResponse({ description: 'Assignable users returned successfully' })
  @RequireAnyPermission(
    PermissionKeys.DEALS_VIEW,
    PermissionKeys.DEALS_CREATE,
    PermissionKeys.DEALS_ASSIGN,
  )
  async getAssignableOwners(@Req() request: AuthenticatedRequest) {
    const data = await this.dealsService.getAssignableOwners(request.user);
    return { success: true, data };
  }

  @Get('pipeline')
  @ApiOperation({ summary: 'Get Kanban pipeline view grouped by stages' })
  @ApiOkResponse({
    description: 'Pipeline stage columns with aggregate metrics and deals',
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.VIEW),
  )
  async getPipeline(
    @Query('pipeline') pipeline: string,
    @Req() request: AuthenticatedRequest,
  ) {
    const columns = await this.dealsService.getPipeline(
      pipeline,
      request.user.userId,
    );
    return { success: true, data: columns };
  }

  @Get('forecast')
  @ApiOperation({
    summary: 'Get weighted revenue forecast by currency and stage',
  })
  @ApiOkResponse({ description: 'Forecast metrics and stage breakdown' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.VIEW),
  )
  async getForecast(
    @Query() queryDto: ForecastQueryDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const forecast = await this.dealsService.getForecast(
      queryDto,
      request.user.userId,
    );
    return { success: true, data: forecast };
  }

  @Get('export/csv')
  @ApiOperation({
    summary:
      'Stream scoped deals export as formula-safe CSV (max 1000 records)',
  })
  @ApiOkResponse({ description: 'CSV stream downloaded' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.EXPORT),
  )
  async exportDealsCsv(
    @Query() queryDto: ExportDealsQueryDto,
    @Req() request: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    await this.dealsService.exportDealsCsv(
      queryDto,
      request.user,
      { ipAddress, userAgent },
      res,
    );
  }

  @Get('export')
  @ApiOperation({ summary: 'Export deals matching filters (max 1000 records)' })
  @ApiOkResponse({ description: 'Array of deals for export' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.EXPORT),
  )
  async exportDeals(
    @Query() queryDto: ListDealsQueryDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const deals = await this.dealsService.exportDeals(
      queryDto,
      request.user.userId,
      { ipAddress, userAgent },
    );
    return { success: true, data: deals };
  }

  @Post('bulk-assign')
  @ApiOperation({ summary: 'Bulk assign multiple deals to a sales rep' })
  @ApiOkResponse({ description: 'Count of deals reassigned' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.ASSIGN),
  )
  async bulkAssign(
    @Body() dto: BulkAssignDealsDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const result = await this.dealsService.bulkAssign(
      dto,
      request.user.userId,
      { ipAddress, userAgent },
    );
    return { success: true, data: result };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // 2. Parametric Routes (/:id)
  // ──────────────────────────────────────────────────────────────────────────

  @Get(':id')
  @ApiOperation({ summary: 'Get deal by ID' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiOkResponse({ description: 'Deal details with notes and closure history' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.VIEW),
  )
  async findById(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const deal = await this.dealsService.findById(id, request.user.userId);
    return { success: true, data: deal };
  }

  @Get(':id/related')
  @ApiOperation({
    summary:
      'Get related CRM entities for Deal 360 (Company, Contact, Lead, Quotations, Tasks) scoped by RBAC & DataScope',
  })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiOkResponse({ description: 'Related entities summary' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.VIEW),
  )
  async getRelated(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const data = await this.dealsService.getRelatedSummary(id, request.user);
    return { success: true, data };
  }

  @Get(':id/audit-history')
  @ApiOperation({
    summary:
      'Get audit trail entries for a deal (requires deals.view & audit_logs.view)',
  })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiOkResponse({ description: 'Deal audit history retrieved' })
  @RequirePermissions(PermissionKeys.DEALS_VIEW, PermissionKeys.AUDIT_LOGS_VIEW)
  async getAuditHistory(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const data = await this.dealsService.getAuditHistory(id, request.user);
    return { success: true, data };
  }

  @Patch(':id/approve')
  @ApiOperation({
    summary:
      'Approve or reject high-value/strategic deal forecast commitment (requires deals.approve)',
  })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiOkResponse({ description: 'Deal approval decision recorded' })
  @RequirePermissions(PermissionKeys.DEALS_APPROVE)
  async approveDeal(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ApproveDealDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const deal = await this.dealsService.approveDeal(id, dto, request.user, {
      ipAddress,
      userAgent,
    });
    return { success: true, data: deal };
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update deal fields (rejects if deal is closed)' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiOkResponse({ description: 'Updated deal details' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.EDIT),
  )
  async update(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateDealDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const deal = await this.dealsService.update(id, dto, request.user.userId, {
      ipAddress,
      userAgent,
    });
    return { success: true, data: deal };
  }

  @Patch(':id/stage')
  @ApiOperation({ summary: 'Transition deal to another open pipeline stage' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiOkResponse({ description: 'Deal updated with new stage and probability' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.EDIT),
  )
  async changeStage(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ChangeDealStageDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const deal = await this.dealsService.changeStage(
      id,
      dto,
      request.user.userId,
      { ipAddress, userAgent },
    );
    return { success: true, data: deal };
  }

  @Patch(':id/owner')
  @ApiOperation({ summary: 'Assign or reassign deal to another user' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiOkResponse({ description: 'Deal owner updated successfully' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.ASSIGN),
  )
  async assignOwner(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: AssignDealDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const deal = await this.dealsService.assignOwner(
      id,
      dto,
      request.user.userId,
      { ipAddress, userAgent },
    );
    return { success: true, data: deal };
  }

  @Patch(':id/close')
  @ApiOperation({ summary: 'Close a deal as CLOSED_WON or CLOSED_LOST' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiOkResponse({ description: 'Deal closed and closure history recorded' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.EDIT),
  )
  async closeDeal(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: CloseDealDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const deal = await this.dealsService.closeDeal(
      id,
      dto,
      request.user.userId,
      { ipAddress, userAgent },
    );
    return { success: true, data: deal };
  }

  @Patch(':id/reopen')
  @ApiOperation({ summary: 'Reopen a previously closed deal' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiOkResponse({
    description: 'Deal restored to open status with reason recorded',
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.EDIT),
  )
  async reopenDeal(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ReopenDealDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const deal = await this.dealsService.reopenDeal(
      id,
      dto,
      request.user.userId,
      { ipAddress, userAgent },
    );
    return { success: true, data: deal };
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Soft delete a deal' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiOkResponse({ description: 'Deal soft-deleted successfully' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.DELETE),
  )
  async softDelete(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    await this.dealsService.softDelete(id, request.user.userId, {
      ipAddress,
      userAgent,
    });
    return { success: true, message: 'Deal successfully deleted' };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // 3. Sub-resource Routes (Notes & Activities)
  // ──────────────────────────────────────────────────────────────────────────

  @Post(':id/notes')
  @ApiOperation({ summary: 'Add an internal note to a deal' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiCreatedResponse({ description: 'Note added successfully' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.EDIT),
  )
  async addNote(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: AddDealNoteDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const deal = await this.dealsService.addNote(id, dto, request.user.userId, {
      ipAddress,
      userAgent,
    });
    return { success: true, data: deal };
  }

  @Delete(':id/notes/:noteId')
  @ApiOperation({ summary: 'Soft delete a note from a deal' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiParam({ name: 'noteId', description: 'Note ID', type: String })
  @ApiOkResponse({ description: 'Note deleted successfully' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.EDIT),
  )
  async deleteNote(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('noteId', ParseObjectIdPipe) noteId: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const deal = await this.dealsService.deleteNote(
      id,
      noteId,
      request.user.userId,
      { ipAddress, userAgent },
    );
    return { success: true, data: deal };
  }

  @Post(':id/documents')
  @UseInterceptors(FileInterceptor('file', CRM_DOCUMENT_MULTER_OPTIONS))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload an attachment document to a deal' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
        fileName: { type: 'string' },
      },
    },
  })
  @ApiCreatedResponse({ description: 'Document uploaded successfully' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.EDIT),
  )
  async uploadDocument(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadDealDocumentDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const deal = await this.dealsService.uploadDocument(
      id,
      file,
      dto,
      request.user,
      { ipAddress, userAgent },
    );
    return { success: true, data: deal };
  }

  @Get(':id/documents/:docId/download')
  @ApiOperation({
    summary: 'Generate pre-signed S3 download URL for a deal document',
  })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiParam({ name: 'docId', description: 'Document ID', type: String })
  @ApiOkResponse({ description: 'Pre-signed download URL' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.VIEW),
  )
  async downloadDocument(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('docId', ParseObjectIdPipe) docId: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const data = await this.dealsService.getDocumentDownloadUrl(
      id,
      docId,
      request.user,
    );
    return { success: true, data };
  }

  @Delete(':id/documents/:docId')
  @ApiOperation({ summary: 'Soft delete a document from a deal' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiParam({ name: 'docId', description: 'Document ID', type: String })
  @ApiOkResponse({ description: 'Document deleted successfully' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.DELETE),
  )
  async deleteDocument(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('docId', ParseObjectIdPipe) docId: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    await this.dealsService.deleteDocument(id, docId, request.user, {
      ipAddress,
      userAgent,
    });
    return { success: true, message: 'Document deleted successfully' };
  }

  @Post(':id/activities')
  @ApiOperation({
    summary: 'Log an activity (call, meeting, email) for a deal',
  })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiCreatedResponse({ description: 'Activity logged successfully' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.EDIT),
  )
  async logActivity(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: LogDealActivityDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const activity = await this.dealsService.logActivity(
      id,
      dto,
      request.user.userId,
      { ipAddress, userAgent },
    );
    return { success: true, data: activity };
  }

  @Get(':id/activities')
  @ApiOperation({ summary: 'Get paginated activity timeline for a deal' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiOkResponse({ description: 'Paginated activity records' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.VIEW),
  )
  async listActivities(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Query() queryDto: PaginationQueryDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.dealsService.listActivities(
      id,
      queryDto,
      request.user.userId,
    );
    return { success: true, data: result.data, meta: result.meta };
  }

  @Patch(':id/activities/:activityId')
  @ApiOperation({ summary: 'Update an existing activity on a deal' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiParam({ name: 'activityId', description: 'Activity ID', type: String })
  @ApiOkResponse({ description: 'Activity updated successfully' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.EDIT),
  )
  async updateActivity(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('activityId', ParseObjectIdPipe) activityId: Types.ObjectId,
    @Body() dto: UpdateDealActivityDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const activity = await this.dealsService.updateActivity(
      id,
      activityId,
      dto,
      request.user.userId,
    );
    return { success: true, data: activity };
  }

  @Delete(':id/activities/:activityId')
  @ApiOperation({ summary: 'Delete an activity from a deal' })
  @ApiParam({ name: 'id', description: 'Deal ID', type: String })
  @ApiParam({ name: 'activityId', description: 'Activity ID', type: String })
  @ApiOkResponse({ description: 'Activity deleted successfully' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.DEALS, PermissionAction.EDIT),
  )
  async deleteActivity(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('activityId', ParseObjectIdPipe) activityId: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    await this.dealsService.deleteActivity(id, activityId, request.user.userId);
    return { success: true, message: 'Activity deleted successfully' };
  }
}
