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
  Headers,
  HttpStatus,
  HttpCode,
  Ip,
  VERSION_NEUTRAL,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiCreatedResponse,
  ApiParam,
  ApiBearerAuth,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Types } from 'mongoose';
import { ParseObjectIdPipe } from '@nestjs/mongoose';
import {
  Public,
  SkipCsrfForVerifiedWebhook,
} from '../../common/decorators/public.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import type { ClientMetadata } from '../../common/types/client-metadata.type';
import { QuotationsService } from './services/quotations.service';
import {
  QuotationWebhookGuard,
  VERIFIED_WEBHOOK_REQUESTS,
} from './guards/quotation-webhook.guard';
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
@Controller({ path: 'quotes', version: [VERSION_NEUTRAL, '1'] })
export class QuotationsController {
  constructor(private readonly quotationsService: QuotationsService) {}

  private getClientMetadata(req: AuthenticatedRequest): ClientMetadata {
    return {
      ipAddress: req.ip ?? null,
      userAgent: req.headers?.['user-agent'] ?? null,
    };
  }

  // =========================================================================
  // PUBLIC PORTAL ROUTES (Token Verified)
  // =========================================================================

  @Public()
  @Get('portal/:token')
  @ApiOperation({
    summary: 'Public customer portal view for quotation proposal',
  })
  @ApiParam({
    name: 'token',
    description: 'Cryptographic quotation portal access token',
  })
  async getPortalView(@Param('token') token: string) {
    return this.quotationsService.getPortalView(token);
  }

  @Public()
  @Post('portal/:token/respond')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Customer digital signature acceptance or rejection via secure portal',
  })
  @ApiParam({
    name: 'token',
    description: 'Cryptographic quotation portal access token',
  })
  async respondPortal(
    @Param('token') token: string,
    @Body() dto: CustomerResponseDto,
    @Ip() clientIp: string,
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
  async handleEmailWebhook(
    @Body() payload: EmailWebhookDto,
    @Headers('x-webhook-signature') signature?: string,
    @Headers('x-webhook-timestamp') timestamp?: string,
    @Req() req?: Request,
  ) {
    if (req && VERIFIED_WEBHOOK_REQUESTS.has(req)) {
      return this.quotationsService.handleEmailWebhook(payload);
    }
    return this.quotationsService.handleEmailWebhook(
      payload,
      signature,
      timestamp,
    );
  }

  // =========================================================================
  // ANALYTICS & UTILITY ROUTES (Must declare before ':id')
  // =========================================================================

  @Get('expired')
  @RequirePermissions(PermissionKeys.QUOTES_VIEW)
  @ApiOperation({ summary: 'List expired quotations in caller DataScope' })
  async findExpired(
    @Query() query: ListQuotationsQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.findExpired(query, req.user);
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
  @ApiCreatedResponse({ description: 'Quotation draft created successfully' })
  @ApiOperation({ summary: 'Create a new quotation (Draft v1)' })
  async create(
    @Body() dto: CreateQuotationDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.create(
      dto,
      req.user,
      this.getClientMetadata(req),
    );
  }

  @Get()
  @RequirePermissions(PermissionKeys.QUOTES_VIEW)
  @ApiOperation({
    summary: 'List quotations with pagination and filtering within DataScope',
  })
  async findAll(
    @Query() query: ListQuotationsQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.findAll(query, req.user);
  }

  @Get(':id')
  @RequirePermissions(PermissionKeys.QUOTES_VIEW)
  @ApiOperation({ summary: 'Get quotation details by ID' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async findById(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.findById(id, req.user);
  }

  @Patch(':id')
  @RequirePermissions(PermissionKeys.QUOTES_EDIT)
  @ApiOperation({
    summary: 'Update quotation line items, terms, or validity (Draft only)',
  })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async update(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateQuotationDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.update(
      id,
      dto,
      req.user,
      this.getClientMetadata(req),
    );
  }

  // =========================================================================
  // STATUS & LIFECYCLE ROUTES
  // =========================================================================

  @Patch(':id/status')
  @RequirePermissions(PermissionKeys.QUOTES_EDIT)
  @ApiOperation({ summary: 'Transition quotation status (FSM validated)' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async updateStatus(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateQuotationStatusDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.updateStatus(
      id,
      dto,
      req.user,
      this.getClientMetadata(req),
    );
  }

  // =========================================================================
  // PDF GENERATION & DOWNLOAD
  // =========================================================================

  @Post(':id/pdf')
  @RequirePermissions(PermissionKeys.QUOTES_EXPORT)
  @ApiOperation({
    summary: 'Generate PDF invoice/proposal and store in cloud storage',
  })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async generatePdf(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    await this.quotationsService.generatePdf(id, req.user);
    return { success: true, message: 'PDF generated successfully' };
  }

  @Get(':id/pdf')
  @RequirePermissions(PermissionKeys.QUOTES_EXPORT)
  @ApiOperation({ summary: 'Download rendered PDF document stream' })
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
    res.send(buffer);
  }

  // =========================================================================
  // EMAIL DISPATCH (TRANSACTIONAL OUTBOX)
  // =========================================================================

  @Post(':id/send')
  @RequirePermissions(PermissionKeys.QUOTES_EDIT)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Send quotation to customer via async Outbox' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async sendEmail(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: SendQuotationEmailDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.sendEmail(
      id,
      dto,
      req.user,
      this.getClientMetadata(req),
    );
  }

  @Post(':id/resend')
  @RequirePermissions(PermissionKeys.QUOTES_EDIT)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Resend quotation email to contact using fresh portal token',
  })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async resendEmail(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.resendEmail(
      id,
      req.user,
      this.getClientMetadata(req),
    );
  }

  // =========================================================================
  // REVISIONS & DUPLICATION
  // =========================================================================

  @Post(':id/duplicate')
  @RequirePermissions(PermissionKeys.QUOTES_CREATE)
  @ApiOperation({
    summary: 'Clone an existing quotation into a fresh Draft v1',
  })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async duplicate(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.duplicate(id, req.user);
  }

  @Get(':id/revisions')
  @RequirePermissions(PermissionKeys.QUOTES_VIEW)
  @ApiOperation({ summary: 'Get full revision history chain (v1, v2, ...)' })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async findRevisions(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.findRevisions(id, req.user);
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
    return this.quotationsService.spawnRevision(
      id,
      dto,
      req.user,
      this.getClientMetadata(req),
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
    return this.quotationsService.extendValidity(id, dto, req.user);
  }

  // =========================================================================
  // MULTI-TIER APPROVAL WORKFLOW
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
    return this.quotationsService.submitApproval(id, dto, req.user);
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
    return this.quotationsService.reviewApproval(
      id,
      dto,
      req.user,
      this.getClientMetadata(req),
    );
  }

  // =========================================================================
  // ORDER-TO-CASH CONVERSION (O2C)
  // =========================================================================

  @Post(':id/convert-to-order')
  @RequirePermissions(PermissionKeys.QUOTES_EDIT)
  @ApiOperation({
    summary: 'Atomically convert ACCEPTED quotation to Sales Order',
  })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async convertToOrder(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ConvertToOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.convertToOrder(
      id,
      dto,
      req.user,
      this.getClientMetadata(req),
    );
  }

  // =========================================================================
  // EMAIL OUTBOX & ACTIVITY LOG HISTORY
  // =========================================================================

  @Get(':id/emails')
  @RequirePermissions(PermissionKeys.QUOTES_VIEW)
  @ApiOperation({
    summary: 'Get delivery audit history of emails sent for this quotation',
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
    summary: 'Get full CRM commercial activity timeline for quotation',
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
    summary: 'Soft delete a quotation (Blocked if ACCEPTED or Converted)',
  })
  @ApiParam({ name: 'id', description: 'Quotation ObjectId', type: String })
  async softDelete(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.softDelete(
      id,
      req.user,
      this.getClientMetadata(req),
    );
  }
}
