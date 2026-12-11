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
  HttpStatus,
  HttpCode,
  Ip,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiCreatedResponse,
  ApiParam,
  ApiBearerAuth,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Types } from 'mongoose';
import { ParseObjectIdPipe } from '@nestjs/mongoose';
import {
  Public,
  SkipCsrfForVerifiedWebhook,
} from '../../common/decorators/public.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import { QuotationsService } from './services/quotations.service';
import { QuotationWebhookGuard } from './guards/quotation-webhook.guard';
import { CreateQuotationDto } from './dto/create-quotation.dto';
import { UpdateQuotationDto } from './dto/update-quotation.dto';
import { UpdateQuotationStatusDto } from './dto/update-quotation-status.dto';
import { ListQuotationsQueryDto } from './dto/list-quotations-query.dto';
import { SendQuotationEmailDto } from './dto/send-quotation-email.dto';
import { SpawnRevisionDto } from './dto/spawn-revision.dto';
import { ExtendValidityDto } from './dto/extend-validity.dto';
import { SubmitApprovalDto } from './dto/submit-approval.dto';
import { ReviewApprovalDto } from './dto/review-approval.dto';
import { CustomerResponseDto } from './dto/customer-response.dto';
import { ConvertToOrderDto } from './dto/convert-to-order.dto';
import { EmailWebhookDto } from './dto/email-webhook.dto';

@ApiTags('CRM - Quotations')
@ApiBearerAuth('access-token')
@Controller('quotes')
export class QuotationsController {
  constructor(private readonly quotationsService: QuotationsService) {}

  // =========================================================================
  // PUBLIC PORTAL & WEBHOOK ROUTES (Placed First Before Dynamic :id)
  // =========================================================================

  @Public()
  @Get('portal/:token')
  @ApiOperation({
    summary: 'Customer Portal: View proposal online by secure token',
  })
  @ApiParam({
    name: 'token',
    description: 'Hex-encoded random portal token',
    type: String,
  })
  async getPortalView(@Param('token') token: string) {
    return this.quotationsService.getPortalView(token);
  }

  @Public()
  @Post('portal/:token/respond')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Customer Portal: Accept or reject quotation proposal',
  })
  @ApiParam({
    name: 'token',
    description: 'Hex-encoded random portal token',
    type: String,
  })
  async respondPortal(
    @Param('token') token: string,
    @Body() dto: CustomerResponseDto,
    @Ip() clientIp?: string,
  ) {
    return this.quotationsService.respondPortal(token, dto, clientIp);
  }

  @Public()
  @SkipCsrfForVerifiedWebhook()
  @UseGuards(QuotationWebhookGuard)
  @Post('webhooks/email-delivery')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Webhook: Email delivery, bounce and engagement events',
  })
  async handleEmailWebhook(@Body() payload: EmailWebhookDto) {
    return this.quotationsService.handleEmailWebhook(payload);
  }

  // =========================================================================
  // STATIC ANALYTICS & QUERY ROUTES (Placed Before Dynamic :id)
  // =========================================================================

  @Get('expired')
  @RequirePermissions(PermissionKeys.QUOTES_VIEW)
  @ApiOperation({ summary: 'List expired quotations in authorized scope' })
  async findExpired(
    @Query() query: ListQuotationsQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const isAdminOrManager = await this.quotationsService.isUserAdminOrManager(
      req.user.roleIds,
    );
    return this.quotationsService.findExpired(
      query,
      req.user,
      isAdminOrManager,
    );
  }

  @Get('summary')
  @RequirePermissions(PermissionKeys.QUOTES_VIEW)
  @ApiOperation({ summary: 'Quotation pipeline and summary metrics ($facet)' })
  async findSummary(@Req() req: AuthenticatedRequest) {
    return this.quotationsService.findSummary(req.user);
  }

  // =========================================================================
  // CORE CRUD ROUTES
  // =========================================================================

  @Post()
  @RequirePermissions(PermissionKeys.QUOTES_CREATE)
  @ApiOperation({ summary: 'Create a new quotation proposal (v1 Draft)' })
  @ApiCreatedResponse({ description: 'Quotation created successfully' })
  async create(
    @Body() dto: CreateQuotationDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const isAdminOrManager = await this.quotationsService.isUserAdminOrManager(
      req.user.roleIds,
    );
    return this.quotationsService.create(dto, req.user, isAdminOrManager);
  }

  @Get()
  @RequirePermissions(PermissionKeys.QUOTES_VIEW)
  @ApiOperation({
    summary: 'List quotations with filtering, pagination and sorting',
  })
  async findAll(
    @Query() query: ListQuotationsQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const isAdminOrManager = await this.quotationsService.isUserAdminOrManager(
      req.user.roleIds,
    );
    return this.quotationsService.findAll(query, req.user, isAdminOrManager);
  }

  @Get(':id')
  @RequirePermissions(PermissionKeys.QUOTES_VIEW)
  @ApiOperation({ summary: 'Get quotation details by ID' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async findById(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    const isAdminOrManager = await this.quotationsService.isUserAdminOrManager(
      req.user.roleIds,
    );
    return this.quotationsService.findById(id, req.user, isAdminOrManager);
  }

  @Patch(':id')
  @RequirePermissions(PermissionKeys.QUOTES_EDIT)
  @ApiOperation({
    summary: 'Update quotation draft (before approval/acceptance)',
  })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async update(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateQuotationDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const isAdminOrManager = await this.quotationsService.isUserAdminOrManager(
      req.user.roleIds,
    );
    return this.quotationsService.update(id, dto, req.user, isAdminOrManager);
  }

  @Patch(':id/status')
  @RequirePermissions(PermissionKeys.QUOTES_EDIT)
  @ApiOperation({ summary: 'Update quotation status via state machine' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async updateStatus(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateQuotationStatusDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const isAdminOrManager = await this.quotationsService.isUserAdminOrManager(
      req.user.roleIds,
    );
    return this.quotationsService.updateStatus(
      id,
      dto,
      req.user,
      isAdminOrManager,
    );
  }

  // =========================================================================
  // PDF GENERATION & DOWNLOAD
  // =========================================================================

  @Post(':id/pdf')
  @RequirePermissions(PermissionKeys.QUOTES_EXPORT)
  @ApiOperation({ summary: 'Generate quotation PDF and persist to storage' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async generatePdf(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    await this.quotationsService.generatePdf(id, req.user);
    return { success: true, message: 'PDF generated successfully' };
  }

  @Get(':id/pdf')
  @RequirePermissions(PermissionKeys.QUOTES_VIEW)
  @ApiOperation({ summary: 'Download generated quotation PDF document' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async downloadPdf(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const { buffer, filename } = await this.quotationsService.downloadPdf(
      id,
      req.user,
    );
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length,
    });
    res.end(buffer);
  }

  // =========================================================================
  // EMAIL DISPATCH
  // =========================================================================

  @Post(':id/send')
  @RequirePermissions(PermissionKeys.QUOTES_EDIT)
  @ApiOperation({
    summary: 'Send quotation email to client with portal link & PDF attachment',
  })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async sendEmail(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: SendQuotationEmailDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.sendEmail(id, dto, req.user);
  }

  @Post(':id/resend')
  @RequirePermissions(PermissionKeys.QUOTES_EDIT)
  @ApiOperation({ summary: 'Resend quotation email' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async resendEmail(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.resendEmail(id, req.user);
  }

  // =========================================================================
  // REVISIONS & CLONING
  // =========================================================================

  @Post(':id/duplicate')
  @RequirePermissions(PermissionKeys.QUOTES_CREATE)
  @ApiOperation({ summary: 'Duplicate quotation into a new draft' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async duplicate(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    const isAdminOrManager = await this.quotationsService.isUserAdminOrManager(
      req.user.roleIds,
    );
    return this.quotationsService.duplicate(id, req.user, isAdminOrManager);
  }

  @Get(':id/revisions')
  @RequirePermissions(PermissionKeys.QUOTES_VIEW)
  @ApiOperation({ summary: 'Get full revision history chain (v1, v2, ...)' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async findRevisions(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    const isAdminOrManager = await this.quotationsService.isUserAdminOrManager(
      req.user.roleIds,
    );
    return this.quotationsService.findRevisions(id, req.user, isAdminOrManager);
  }

  @Post(':id/revisions')
  @RequirePermissions(PermissionKeys.QUOTES_CREATE)
  @ApiOperation({ summary: 'Spawn a new revision v(n+1) from this quotation' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async spawnRevision(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: SpawnRevisionDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const isAdminOrManager = await this.quotationsService.isUserAdminOrManager(
      req.user.roleIds,
    );
    return this.quotationsService.spawnRevision(
      id,
      dto,
      req.user,
      isAdminOrManager,
    );
  }

  @Patch(':id/validity')
  @RequirePermissions(PermissionKeys.QUOTES_EDIT)
  @ApiOperation({ summary: 'Extend validity expiration date of quotation' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async extendValidity(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ExtendValidityDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const isAdminOrManager = await this.quotationsService.isUserAdminOrManager(
      req.user.roleIds,
    );
    return this.quotationsService.extendValidity(
      id,
      dto,
      req.user,
      isAdminOrManager,
    );
  }

  // =========================================================================
  // MULTI-TIER APPROVALS
  // =========================================================================

  @Post(':id/approval')
  @RequirePermissions(PermissionKeys.QUOTES_EDIT)
  @ApiOperation({ summary: 'Submit quotation for manager approval' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async submitApproval(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: SubmitApprovalDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const isAdminOrManager = await this.quotationsService.isUserAdminOrManager(
      req.user.roleIds,
    );
    return this.quotationsService.submitApproval(
      id,
      dto,
      req.user,
      isAdminOrManager,
    );
  }

  @Patch(':id/approval')
  @RequirePermissions(PermissionKeys.QUOTES_APPROVE)
  @ApiOperation({ summary: 'Review quotation approval (Approve or Reject)' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async reviewApproval(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ReviewApprovalDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const isAdminOrManager = await this.quotationsService.isUserAdminOrManager(
      req.user.roleIds,
    );
    return this.quotationsService.reviewApproval(
      id,
      dto,
      req.user,
      isAdminOrManager,
    );
  }

  // =========================================================================
  // ORDER CONVERSION (O2C)
  // =========================================================================

  @Post(':id/convert-to-order')
  @RequirePermissions(PermissionKeys.QUOTES_EDIT)
  @ApiOperation({
    summary: 'Convert accepted quotation into a confirmed Sales Order',
  })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async convertToOrder(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ConvertToOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const isAdminOrManager = await this.quotationsService.isUserAdminOrManager(
      req.user.roleIds,
    );
    return this.quotationsService.convertToOrder(
      id,
      dto,
      req.user,
      isAdminOrManager,
    );
  }

  // =========================================================================
  // AUDIT & COMMUNICATION HISTORY
  // =========================================================================

  @Get(':id/emails')
  @RequirePermissions(PermissionKeys.QUOTES_VIEW)
  @ApiOperation({
    summary: 'Get quotation email dispatch and delivery history',
  })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async getEmailHistory(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.getEmailHistory(id, req.user);
  }

  @Get(':id/activities')
  @RequirePermissions(PermissionKeys.QUOTES_VIEW)
  @ApiOperation({
    summary: 'Get quotation lifecycle activity and audit history',
  })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async getActivityHistory(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.getActivityHistory(id, req.user);
  }

  // =========================================================================
  // SOFT DELETE
  // =========================================================================

  @Delete(':id')
  @RequirePermissions(PermissionKeys.QUOTES_DELETE)
  @ApiOperation({
    summary: 'Soft-delete a quotation (if not accepted/converted)',
  })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async softDelete(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.softDelete(id, req.user);
  }
}
