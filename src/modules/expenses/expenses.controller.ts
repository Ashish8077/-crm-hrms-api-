import {
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ParseObjectIdPipe } from '@nestjs/mongoose';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiConsumes,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Types } from 'mongoose';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { PaginationMeta } from '../../common/pagination/types/pagination.types';
import { ClientMetadata } from '../../common/types/client-metadata.type';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import { EXPENSE_CONSTANTS } from './constants/expense.constant';
import {
  CreateExpenseDto,
  ExpenseApprovalDecisionDto,
  ExpenseResponseDto,
  ListExpensesQueryDto,
  ListHrPendingExpensesQueryDto,
  ListManagerPendingExpensesQueryDto,
  ListMyExpensesQueryDto,
  ReimburseExpenseDto,
  UpdateExpenseDto,
} from './dto/expense.dto';
import { ExpensesService } from './services/expenses.service';

const receiptFileInterceptor = FileInterceptor('receipt', {
  limits: {
    fileSize: EXPENSE_CONSTANTS.MAX_RECEIPT_SIZE_BYTES,
  },
  fileFilter: (_req, file, callback) => {
    const normalized =
      file.mimetype === 'image/jpg' ? 'image/jpeg' : file.mimetype;
    if (
      !EXPENSE_CONSTANTS.ALLOWED_RECEIPT_MIME_TYPES.includes(
        normalized as (typeof EXPENSE_CONSTANTS.ALLOWED_RECEIPT_MIME_TYPES)[number],
      )
    ) {
      return callback(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Invalid receipt file type. Allowed: ${EXPENSE_CONSTANTS.ALLOWED_RECEIPT_MIME_TYPES.join(', ')}`,
          HttpStatus.BAD_REQUEST,
        ),
        false,
      );
    }
    callback(null, true);
  },
});

function extractClientMetadata(request: AuthenticatedRequest): ClientMetadata {
  return {
    ipAddress: request.ip ?? null,
    userAgent: request.headers['user-agent'] ?? null,
    requestId:
      typeof request.headers['x-request-id'] === 'string'
        ? request.headers['x-request-id']
        : null,
  };
}

@ApiTags('HR - Expenses')
@ApiBearerAuth('access-token')
@Controller({
  path: 'expenses',
  version: '1',
})
export class ExpensesController {
  constructor(private readonly expensesService: ExpensesService) {}

  // ===========================================================================
  // EMPLOYEE ENDPOINTS
  // ===========================================================================

  @Post()
  @UseInterceptors(receiptFileInterceptor)
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({ summary: 'Submit a new expense claim' })
  @ApiCreatedResponse({
    description: 'Expense claim submitted into PENDING_MANAGER_APPROVAL.',
    type: ExpenseResponseDto,
  })
  @RequirePermissions(PermissionKeys.EXPENSES_CREATE)
  async submitExpense(
    @Body() dto: CreateExpenseDto,
    @UploadedFile() receiptFile: Express.Multer.File | undefined,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ success: true; data: ExpenseResponseDto }> {
    const data = await this.expensesService.submitExpense(
      request.user.userId,
      dto,
      receiptFile,
      extractClientMetadata(request),
    );
    return { success: true, data };
  }

  @Get('my')
  @ApiOperation({ summary: 'List authenticated employee own expense claims' })
  @ApiOkResponse({
    description: 'Paginated own expense claims.',
    type: [ExpenseResponseDto],
  })
  @RequirePermissions(PermissionKeys.EXPENSES_VIEW_OWN)
  async listMyExpenses(
    @Query() query: ListMyExpensesQueryDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<{
    success: true;
    data: ExpenseResponseDto[];
    meta: PaginationMeta;
  }> {
    const result = await this.expensesService.listMyExpenses(
      request.user.userId,
      query,
    );
    return { success: true, data: result.data, meta: result.meta };
  }

  @Get('my/:id')
  @ApiOperation({
    summary: 'Get authenticated employee own expense claim details',
  })
  @ApiParam({ name: 'id', type: String, description: 'Expense Claim ID' })
  @ApiOkResponse({ type: ExpenseResponseDto })
  @RequirePermissions(PermissionKeys.EXPENSES_VIEW_OWN)
  async getMyExpenseById(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ success: true; data: ExpenseResponseDto }> {
    const data = await this.expensesService.getMyExpenseById(
      request.user.userId,
      id,
    );
    return { success: true, data };
  }

  @Patch('my/:id')
  @UseInterceptors(receiptFileInterceptor)
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({
    summary: 'Edit own expense claim while in PENDING_MANAGER_APPROVAL',
  })
  @ApiParam({ name: 'id', type: String, description: 'Expense Claim ID' })
  @ApiOkResponse({ type: ExpenseResponseDto })
  @ApiConflictResponse({
    description: 'Claim is no longer in PENDING_MANAGER_APPROVAL status.',
  })
  @RequirePermissions(PermissionKeys.EXPENSES_EDIT)
  async updateMyExpense(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateExpenseDto,
    @UploadedFile() receiptFile: Express.Multer.File | undefined,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ success: true; data: ExpenseResponseDto }> {
    const data = await this.expensesService.updateMyExpense(
      request.user.userId,
      id,
      dto,
      receiptFile,
      extractClientMetadata(request),
    );
    return { success: true, data };
  }

  @Delete('my/:id')
  @ApiOperation({
    summary: 'Soft-delete/cancel own claim while in PENDING_MANAGER_APPROVAL',
  })
  @ApiParam({ name: 'id', type: String, description: 'Expense Claim ID' })
  @ApiOkResponse({ description: 'Expense claim cancelled successfully.' })
  @ApiConflictResponse({
    description: 'Claim is no longer in PENDING_MANAGER_APPROVAL status.',
  })
  @RequirePermissions(PermissionKeys.EXPENSES_DELETE)
  async cancelMyExpense(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ success: true; message: string }> {
    await this.expensesService.cancelMyExpense(
      request.user.userId,
      id,
      extractClientMetadata(request),
    );
    return { success: true, message: 'Expense claim cancelled successfully.' };
  }

  // ===========================================================================
  // MANAGER ENDPOINTS
  // ===========================================================================

  @Get('manager/pending')
  @ApiOperation({
    summary: 'List direct reports’ claims pending manager approval',
  })
  @ApiOkResponse({ type: [ExpenseResponseDto] })
  @RequirePermissions(PermissionKeys.EXPENSES_MANAGER_APPROVE)
  async listManagerPendingExpenses(
    @Query() query: ListManagerPendingExpensesQueryDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<{
    success: true;
    data: ExpenseResponseDto[];
    meta: PaginationMeta;
  }> {
    const result = await this.expensesService.listManagerPendingExpenses(
      request.user.userId,
      query,
    );
    return { success: true, data: result.data, meta: result.meta };
  }

  // ===========================================================================
  // HR QUEUE ENDPOINTS
  // ===========================================================================

  @Get('hr/pending')
  @ApiOperation({
    summary: 'List claims pending HR approval (PENDING_HR_APPROVAL)',
  })
  @ApiOkResponse({ type: [ExpenseResponseDto] })
  @RequirePermissions(PermissionKeys.EXPENSES_HR_APPROVE)
  async listHrPendingExpenses(
    @Query() query: ListHrPendingExpensesQueryDto,
  ): Promise<{
    success: true;
    data: ExpenseResponseDto[];
    meta: PaginationMeta;
  }> {
    const result = await this.expensesService.listHrPendingExpenses(query);
    return { success: true, data: result.data, meta: result.meta };
  }

  // ===========================================================================
  // GENERAL HR / AUTHORIZED VIEWING & WORKFLOW TRANSITIONS
  // ===========================================================================

  @Get()
  @ApiOperation({ summary: 'List all expense claims with filters (HR)' })
  @ApiOkResponse({ type: [ExpenseResponseDto] })
  @RequirePermissions(PermissionKeys.EXPENSES_VIEW)
  async listExpenses(@Query() query: ListExpensesQueryDto): Promise<{
    success: true;
    data: ExpenseResponseDto[];
    meta: PaginationMeta;
  }> {
    const result = await this.expensesService.listExpenses(query);
    return { success: true, data: result.data, meta: result.meta };
  }

  @Get(':id/receipt')
  @ApiOperation({
    summary:
      'Get short-lived signed download URL for an expense receipt attachment',
  })
  @ApiParam({ name: 'id', type: String, description: 'Expense Claim ID' })
  @ApiOkResponse({ description: 'Signed receipt URL returned.' })
  @ApiForbiddenResponse({
    description: 'Not authorized to view this expense attachment.',
  })
  @ApiNotFoundResponse({
    description: 'Expense claim or receipt attachment not found.',
  })
  async getExpenseReceipt(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ): Promise<{
    success: true;
    data: {
      url: string;
      fileName: string;
      mimeType: string;
      fileSize: number;
    };
  }> {
    const data = await this.expensesService.getExpenseReceiptDownloadUrl(
      request.user.userId,
      request.user.roleIds,
      id,
      extractClientMetadata(request),
    );
    return { success: true, data };
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'Get expense claim details (authorized HR, direct manager, or owning employee)',
  })
  @ApiParam({ name: 'id', type: String, description: 'Expense Claim ID' })
  @ApiOkResponse({ type: ExpenseResponseDto })
  @ApiForbiddenResponse({
    description: 'Not authorized to view this expense claim.',
  })
  @ApiNotFoundResponse({ description: 'Expense claim not found.' })
  async getExpenseById(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ success: true; data: ExpenseResponseDto }> {
    const data = await this.expensesService.getExpenseById(
      request.user.userId,
      request.user.roleIds,
      id,
    );
    return { success: true, data };
  }

  @Patch(':id/manager-approval')
  @ApiOperation({
    summary: 'Manager approve or reject an expense claim (Stage 1)',
  })
  @ApiParam({ name: 'id', type: String, description: 'Expense Claim ID' })
  @ApiOkResponse({ type: ExpenseResponseDto })
  @RequirePermissions(PermissionKeys.EXPENSES_MANAGER_APPROVE)
  async processManagerApproval(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ExpenseApprovalDecisionDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ success: true; data: ExpenseResponseDto }> {
    const data = await this.expensesService.processManagerApproval(
      request.user.userId,
      id,
      dto,
      extractClientMetadata(request),
    );
    return { success: true, data };
  }

  @Patch(':id/hr-approval')
  @ApiOperation({
    summary: 'HR approve or reject an expense claim (Stage 2)',
  })
  @ApiParam({ name: 'id', type: String, description: 'Expense Claim ID' })
  @ApiOkResponse({ type: ExpenseResponseDto })
  @RequirePermissions(PermissionKeys.EXPENSES_HR_APPROVE)
  async processHrApproval(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ExpenseApprovalDecisionDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ success: true; data: ExpenseResponseDto }> {
    const data = await this.expensesService.processHrApproval(
      request.user.userId,
      id,
      dto,
      extractClientMetadata(request),
    );
    return { success: true, data };
  }

  @Patch(':id/reimbursement')
  @ApiOperation({
    summary: 'Mark an HR-approved expense claim as PAID (Stage 3)',
  })
  @ApiParam({ name: 'id', type: String, description: 'Expense Claim ID' })
  @ApiOkResponse({ type: ExpenseResponseDto })
  @RequirePermissions(PermissionKeys.EXPENSES_REIMBURSE)
  async markReimbursed(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ReimburseExpenseDto,
    @Req() request: AuthenticatedRequest,
  ): Promise<{ success: true; data: ExpenseResponseDto }> {
    const data = await this.expensesService.markReimbursed(
      request.user.userId,
      id,
      dto,
      extractClientMetadata(request),
    );
    return { success: true, data };
  }
}
