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
import { FileInterceptor } from '@nestjs/platform-express';
import { EmployeeDocumentsService } from './employee-documents.service';
import { UploadEmployeeDocumentDto } from './dto/upload-employee-document.dto';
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
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  ALLOWED_EMPLOYEE_DOCUMENT_MIME_TYPES,
  EmployeeDocumentCategory,
  MAX_DOCUMENT_FILE_SIZE,
} from './constants/employee-document.constant';
import { Types } from 'mongoose';
import { EmployeesService } from './employees.service';
import { EmployeeOnboardingService } from './services/employee-onboarding.service';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { UpdateEmploymentStatusDto } from './dto/update-employment-status.dto';
import { TransferEmployeeDto } from './dto/transfer-employee.dto';
import { ReassignDirectReportsDto } from './dto/reassign-direct-reports.dto';
import { ListEmployeesQueryDto } from './dto/list-employees-query.dto';
import { LookupEmployeesQueryDto } from './dto/lookup-employees-query.dto';
import { EmployeeLookupItemDto } from './dto/employee-lookup-response.dto';
import {
  InviteEmployeeResponseDto,
  RevokeInviteResponseDto,
} from './dto/invite-employee-response.dto';
import { GetEmployeeStatusHistoryQueryDto } from './dto/get-employee-status-history-query.dto';
import { CompleteEmployeeProfileDto } from './dto/complete-employee-profile.dto';
import { SubmitBankDetailsDto } from './dto/submit-bank-details.dto';
import { UploadOnboardingDocumentDto } from './dto/upload-onboarding-document.dto';
import { OnboardingDetailsResponseDto } from './dto/onboarding-details-response.dto';
import { ApproveOnboardingDto } from './dto/approve-onboarding.dto';
import { RejectOnboardingDto } from './dto/reject-onboarding.dto';
import { OwnEmployeeProfileResponseDto } from './dto/own-employee-profile-response.dto';
import { ListEmployeeDocumentsQueryDto } from './dto/list-employee-documents-query.dto';
import { EmployeeDocumentResponseDto } from './dto/employee-document-response.dto';
import {
  RequireAnyPermission,
  RequireHrmsSelfServiceAccess,
  RequirePermissions,
} from '../../common/decorators/require-permissions.decorator';
import {
  PermissionModule,
  PermissionAction,
  PermissionKey,
  PermissionKeys,
} from '../permissions/constants/permission.constant';
import { ParseObjectIdPipe } from '@nestjs/mongoose';
import type {
  AuthenticatedRequest,
  AuthenticatedUser,
} from '../auth/types/auth-request.type';

@ApiTags('Employees')
@ApiBearerAuth('access-token')
@Controller({
  path: 'employees',
  version: '1',
})
export class EmployeesController {
  constructor(
    private readonly employeesService: EmployeesService,
    private readonly employeeDocumentsService: EmployeeDocumentsService,
    private readonly employeeOnboardingService: EmployeeOnboardingService,
  ) {}

  private async assertHrDirectoryActor(
    request?: AuthenticatedRequest,
  ): Promise<AuthenticatedUser> {
    if (!request?.user?.userId) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Authentication required',
        HttpStatus.UNAUTHORIZED,
      );
    }
    await this.employeesService.assertHrDirectoryAccessForActor(request.user);
    return request.user;
  }

  @Post()
  @ApiOperation({ summary: 'Create a new employee' })
  @ApiCreatedResponse({
    description: 'The employee has been successfully created.',
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.CREATE),
  )
  async create(
    @Body() dto: CreateEmployeeDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const employee = await this.employeesService.create(dto, actor.userId, {
      ipAddress,
      userAgent,
    });
    return { success: true, data: employee };
  }

  @Get()
  @ApiOperation({ summary: 'List all employees' })
  @ApiOkResponse({ description: 'List of employees with pagination.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.VIEW),
  )
  async list(
    @Query() query: ListEmployeesQueryDto,
    @Req() request?: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const result = await this.employeesService.list(query, actor);
    return { success: true, data: result.data, meta: result.meta };
  }

  @Get('lookup')
  @ApiOperation({
    summary: 'Lightweight paginated employee lookup for dropdowns and pickers',
  })
  @ApiOkResponse({
    description: 'Paginated lightweight list of employees.',
    type: [EmployeeLookupItemDto],
  })
  @RequireAnyPermission(
    PermissionKeys.EMPLOYEES_VIEW,
    PermissionKeys.EMPLOYEES_ASSIGN,
    PermissionKeys.EMPLOYEES_TRANSFER,
    PermissionKeys.ATTENDANCE_VIEW,
    PermissionKeys.ATTENDANCE_EDIT,
    PermissionKeys.ATTENDANCE_APPROVE,
    PermissionKeys.LEAVE_BALANCES_VIEW_TEAM,
    PermissionKeys.LEAVE_BALANCES_ALLOCATE,
    PermissionKeys.LEAVE_BALANCES_ADJUST,
    PermissionKeys.LEAVE_REQUESTS_VIEW,
    PermissionKeys.LEAVES_VIEW,
    PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
    PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
    PermissionKeys.LEAVE_CALENDAR_VIEW_TEAM,
    PermissionKeys.LEAVE_CALENDAR_VIEW_ORGANIZATION,
    PermissionKeys.COMP_OFF_VIEW,
    PermissionKeys.COMP_OFF_VIEW_TEAM,
    PermissionKeys.EMPLOYEE_SALARIES_VIEW,
    PermissionKeys.EMPLOYEE_SALARIES_ASSIGN,
  )
  async lookup(
    @Query() query: LookupEmployeesQueryDto,
    @Req() request?: AuthenticatedRequest,
  ) {
    if (!request?.user?.userId) {
      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Authentication required',
        HttpStatus.UNAUTHORIZED,
      );
    }
    const result = await this.employeesService.lookupForActor(
      request.user.userId,
      request.user.roleIds,
      query,
    );
    return { success: true, data: result.data, meta: result.meta };
  }

  @Get('me')
  @RequireHrmsSelfServiceAccess()
  @ApiOperation({
    summary: 'Get own employee profile for the authenticated employee',
  })
  @ApiOkResponse({
    description: 'Safe profile details for the authenticated employee.',
    type: OwnEmployeeProfileResponseDto,
  })
  async getMyProfile(@Req() request: AuthenticatedRequest) {
    const employee = await this.employeesService.getOwnProfile(
      request.user.userId,
    );
    return { success: true, data: employee };
  }

  @Get('me/documents')
  @RequireHrmsSelfServiceAccess()
  @ApiOperation({
    summary: 'List own employee documents for the authenticated employee',
  })
  @ApiOkResponse({
    description: 'Paginated list of own employee documents.',
    type: EmployeeDocumentResponseDto,
  })
  async listMyDocuments(
    @Req() request: AuthenticatedRequest,
    @Query() query: ListEmployeeDocumentsQueryDto,
  ) {
    const result = await this.employeeDocumentsService.listOwnDocuments(
      request.user.userId,
      query,
    );
    return { success: true, data: result.data, meta: result.meta };
  }

  @Get('me/documents/:documentId/download')
  @RequireHrmsSelfServiceAccess()
  @ApiOperation({
    summary:
      'Get pre-signed download URL for an employee document belonging to the authenticated employee',
  })
  @ApiParam({
    name: 'documentId',
    description: 'Document ID',
    type: String,
  })
  @ApiOkResponse({
    description: 'Pre-signed download URL for the document.',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean', example: true },
        data: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              example: 'https://s3.amazonaws.com/...',
            },
          },
        },
      },
    },
  })
  async downloadMyDocument(
    @Param('documentId', ParseObjectIdPipe) documentId: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const result =
      await this.employeeDocumentsService.getOwnDocumentDownloadUrl(
        request.user.userId,
        documentId,
        { ipAddress, userAgent },
      );
    return { success: true, data: result };
  }

  @Get('me/onboarding')
  @ApiOperation({
    summary:
      'Get onboarding status and checklist for the authenticated employee',
  })
  @ApiOkResponse({
    description: 'Onboarding details for the authenticated employee.',
    type: OnboardingDetailsResponseDto,
  })
  async getMyOnboarding(@Req() request: AuthenticatedRequest) {
    const result = await this.employeeOnboardingService.getMyOnboardingDetails(
      request.user.userId,
      request.user.roleIds,
    );
    return { success: true, data: result };
  }

  @Patch('me/onboarding/profile')
  @ApiOperation({
    summary: 'Complete employee profile details during onboarding',
  })
  @ApiOkResponse({
    description: 'Profile details saved and onboarding checklist updated.',
    type: OnboardingDetailsResponseDto,
  })
  async completeMyProfile(
    @Body() dto: CompleteEmployeeProfileDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const result = await this.employeeOnboardingService.completeProfile(
      request.user.userId,
      request.user.roleIds,
      dto,
      { ipAddress, userAgent },
    );
    return { success: true, data: result };
  }

  @Patch('me/onboarding/bank-details')
  @ApiOperation({ summary: 'Submit bank details during onboarding' })
  @ApiOkResponse({
    description: 'Bank details saved and onboarding checklist updated.',
    type: OnboardingDetailsResponseDto,
  })
  async submitMyBankDetails(
    @Body() dto: SubmitBankDetailsDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const result = await this.employeeOnboardingService.submitBankDetails(
      request.user.userId,
      request.user.roleIds,
      dto,
      { ipAddress, userAgent },
    );
    return { success: true, data: result };
  }

  @Post('me/onboarding/documents')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: MAX_DOCUMENT_FILE_SIZE,
      },
      fileFilter: (_req, file, callback) => {
        if (
          !ALLOWED_EMPLOYEE_DOCUMENT_MIME_TYPES.includes(
            file.mimetype as (typeof ALLOWED_EMPLOYEE_DOCUMENT_MIME_TYPES)[number],
          )
        ) {
          return callback(
            new AppError(
              ErrorCode.VALIDATION_ERROR,
              `Invalid file type. Allowed: ${ALLOWED_EMPLOYEE_DOCUMENT_MIME_TYPES.join(', ')}`,
              HttpStatus.BAD_REQUEST,
            ),
            false,
          );
        }
        callback(null, true);
      },
    }),
  )
  @ApiOperation({
    summary: 'Upload a mandatory onboarding document (ID_PROOF or RESUME)',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'category'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'Document file (PDF, JPEG, PNG, max 10MB)',
        },
        category: {
          type: 'string',
          enum: [
            EmployeeDocumentCategory.ID_PROOF,
            EmployeeDocumentCategory.RESUME,
          ],
          description: 'Mandatory document category: ID_PROOF or RESUME',
          example: EmployeeDocumentCategory.ID_PROOF,
        },
      },
    },
  })
  @ApiCreatedResponse({
    description: 'Onboarding document uploaded successfully.',
    type: OnboardingDetailsResponseDto,
  })
  async uploadMyOnboardingDocument(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadOnboardingDocumentDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const result =
      await this.employeeOnboardingService.uploadOnboardingDocument(
        request.user.userId,
        request.user.roleIds,
        file,
        dto,
        { ipAddress, userAgent },
      );
    return { success: true, data: result };
  }

  @Get('me/onboarding/documents/:documentId/download')
  @ApiOperation({
    summary:
      'Get pre-signed download URL for an onboarding document uploaded by the authenticated employee',
  })
  @ApiParam({
    name: 'documentId',
    description: 'Document ID',
    type: String,
  })
  @ApiOkResponse({
    description: 'Pre-signed download URL for the document.',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean', example: true },
        data: {
          type: 'object',
          properties: {
            url: {
              type: 'string',
              example: 'https://s3.amazonaws.com/...',
            },
          },
        },
      },
    },
  })
  async downloadMyOnboardingDocument(
    @Param('documentId', ParseObjectIdPipe) documentId: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const result =
      await this.employeeOnboardingService.getOnboardingDocumentDownloadUrl(
        request.user.userId,
        request.user.roleIds,
        documentId,
        { ipAddress, userAgent },
      );
    return { success: true, data: result };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get employee by ID' })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({ description: 'The employee details.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.VIEW),
  )
  async getById(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request?: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const employee = await this.employeesService.getById(id, actor);
    return { success: true, data: employee };
  }

  @Get(':id/onboarding')
  @ApiOperation({
    summary:
      'Get onboarding status and details for a specified employee (Admin/HR)',
  })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({
    description: 'The employee onboarding details.',
    type: OnboardingDetailsResponseDto,
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.VIEW),
  )
  async getEmployeeOnboarding(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request?: AuthenticatedRequest,
  ) {
    await this.assertHrDirectoryActor(request);
    const result =
      await this.employeeOnboardingService.getAdminEmployeeOnboarding(id);
    return { success: true, data: result };
  }

  @Patch(':id/onboarding/approve')
  @ApiOperation({
    summary: 'Approve employee onboarding (HR)',
    description:
      'Approves submitted onboarding details, advancing employmentStatus to ACTIVE or PROBATION, setting verifiedAt/verifiedBy, and activating user account if inactive.',
  })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({
    description: 'Onboarding approved successfully.',
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.ONBOARDING, PermissionAction.APPROVE),
  )
  async approveOnboarding(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ApproveOnboardingDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const result = await this.employeeOnboardingService.approveOnboarding(
      id,
      dto,
      actor.userId,
      { ipAddress, userAgent },
    );
    return { success: true, data: result };
  }

  @Patch(':id/onboarding/reject')
  @ApiOperation({
    summary: 'Reject employee onboarding with feedback (HR)',
    description:
      'Rejects submitted onboarding details with mandatory feedback reason, retaining PENDING_APPROVAL status for employee correction.',
  })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({
    description: 'Onboarding rejected and returned for employee correction.',
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.ONBOARDING, PermissionAction.APPROVE),
  )
  async rejectOnboarding(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: RejectOnboardingDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const result = await this.employeeOnboardingService.rejectOnboarding(
      id,
      dto,
      actor.userId,
      { ipAddress, userAgent },
    );
    return { success: true, data: result };
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update employee details' })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({
    description: 'The employee has been successfully updated.',
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.EDIT),
  )
  async update(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateEmployeeDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const employee = await this.employeesService.update(id, dto, actor.userId, {
      ipAddress,
      userAgent,
    });
    return { success: true, data: employee };
  }

  @Get(':id/bank-details')
  @ApiOperation({
    summary: 'Get employee bank details (masked account number)',
  })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({
    description: 'The employee bank details (account number masked).',
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.VIEW), // Could be a more restricted permission in the future
  )
  async getBankDetails(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request?: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const bankDetails = await this.employeesService.getBankDetails(id, actor);
    return { success: true, data: bankDetails };
  }

  @Patch(':id/bank-details')
  @ApiOperation({ summary: 'Update employee bank details' })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({
    description: 'Employee bank details updated (account number masked).',
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.EDIT),
  )
  async updateBankDetails(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: SubmitBankDetailsDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const bankDetails = await this.employeesService.updateBankDetails(
      id,
      dto,
      actor.userId,
      { ipAddress, userAgent },
    );
    return { success: true, data: bankDetails };
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'Update employee employment status' })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({
    description: 'The employee status has been successfully updated.',
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.EDIT),
  )
  async updateStatus(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateEmploymentStatusDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const employee = await this.employeesService.updateStatus(
      id,
      dto,
      actor.userId,
      { ipAddress, userAgent },
    );
    return { success: true, data: employee };
  }

  @Get(':id/status-history')
  @ApiOperation({ summary: 'Get employee status history' })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({ description: 'The employee status history.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.VIEW),
  )
  async getStatusHistory(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Query() query: GetEmployeeStatusHistoryQueryDto,
    @Req() request?: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const result = await this.employeesService.getStatusHistory(
      id,
      query,
      actor,
    );
    return { success: true, data: result.data, meta: result.meta };
  }

  @Post(':id/transfer')
  @ApiOperation({
    summary:
      'Transfer employee across department, team, branch, reporting manager, or role with audit history',
  })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({
    description: 'The employee has been successfully transferred.',
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.TRANSFER),
  )
  async transferEmployee(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: TransferEmployeeDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const employee = await this.employeesService.transferEmployee(
      id,
      dto,
      request.user.userId,
      { ipAddress, userAgent, actorRoleIds: request.user.roleIds },
    );
    return { success: true, data: employee };
  }

  @Post(':id/reassign-reports')
  @ApiOperation({
    summary:
      'Reassign active direct reports from one reporting manager to another',
  })
  @ApiParam({
    name: 'id',
    description: 'Source Manager Employee ID',
    type: String,
  })
  @ApiOkResponse({
    description: 'Active direct reports have been reassigned.',
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.TRANSFER),
  )
  async reassignDirectReports(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ReassignDirectReportsDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const result = await this.employeesService.reassignDirectReports(
      id,
      dto,
      request.user.userId,
      { ipAddress, userAgent, actorRoleIds: request.user.roleIds },
    );
    return { success: true, data: result };
  }

  @Get(':id/transfer-history')
  @ApiOperation({ summary: 'Get employee transfer and handover history' })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({ description: 'The employee transfer history.' })
  @RequireAnyPermission(
    PermissionKeys.EMPLOYEES_VIEW,
    PermissionKeys.EMPLOYEES_TRANSFER,
  )
  async getTransferHistory(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request?: AuthenticatedRequest,
  ) {
    const history = await this.employeesService.getTransferHistory(
      id,
      request?.user,
    );
    return { success: true, data: history };
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Soft delete an employee' })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({
    description: 'The employee has been successfully deleted.',
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.DELETE),
  )
  async delete(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    await this.employeesService.delete(id, actor.userId, {
      ipAddress,
      userAgent,
    });
    return { success: true, message: 'Employee successfully deleted' };
  }

  @Post(':id/documents')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: MAX_DOCUMENT_FILE_SIZE,
      },
      fileFilter: (_req, file, callback) => {
        if (
          !ALLOWED_EMPLOYEE_DOCUMENT_MIME_TYPES.includes(
            file.mimetype as (typeof ALLOWED_EMPLOYEE_DOCUMENT_MIME_TYPES)[number],
          )
        ) {
          return callback(
            new AppError(
              ErrorCode.VALIDATION_ERROR,
              `Invalid file type. Allowed: ${ALLOWED_EMPLOYEE_DOCUMENT_MIME_TYPES.join(', ')}`,
              HttpStatus.BAD_REQUEST,
            ),
            false,
          );
        }
        callback(null, true);
      },
    }),
  )
  @ApiOperation({ summary: 'Upload an employee document' })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'category'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'Document file (PDF, JPEG, PNG, max 10MB)',
        },
        category: {
          type: 'string',
          enum: Object.values(EmployeeDocumentCategory),
          description:
            'Category of the document (e.g. ID_PROOF, RESUME, OFFER_LETTER, CERTIFICATE)',
          example: EmployeeDocumentCategory.ID_PROOF,
        },
      },
    },
  })
  @ApiCreatedResponse({ description: 'Document uploaded successfully.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.EDIT),
  )
  async uploadDocument(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadEmployeeDocumentDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const document = await this.employeeDocumentsService.uploadDocument(
      id,
      actor.userId,
      file,
      dto,
      { ipAddress, userAgent },
    );
    return { success: true, data: document };
  }

  @Get(':id/documents')
  @ApiOperation({ summary: 'List employee documents' })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({ description: 'List of documents.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.VIEW),
  )
  async listDocuments(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Query() query: ListEmployeeDocumentsQueryDto,
    @Req() request?: AuthenticatedRequest,
  ) {
    await this.assertHrDirectoryActor(request);
    const result = await this.employeeDocumentsService.listDocuments(id, query);
    return { success: true, data: result.data, meta: result.meta };
  }

  @Get(':id/documents/:documentId/download')
  @ApiOperation({ summary: 'Get document download URL' })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiParam({ name: 'documentId', description: 'Document ID', type: String })
  @ApiOkResponse({ description: 'Pre-signed download URL.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.VIEW),
  )
  async downloadDocument(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('documentId', ParseObjectIdPipe) documentId: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const result = await this.employeeDocumentsService.getDocumentDownloadUrl(
      id,
      documentId,
      actor.userId,
      { ipAddress, userAgent },
    );
    return { success: true, data: result };
  }

  @Delete(':id/documents/:documentId')
  @ApiOperation({ summary: 'Delete an employee document' })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiParam({ name: 'documentId', description: 'Document ID', type: String })
  @ApiOkResponse({ description: 'Document deleted successfully.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.EDIT),
  )
  async deleteDocument(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('documentId', ParseObjectIdPipe) documentId: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    await this.employeeDocumentsService.deleteDocument(
      id,
      documentId,
      actor.userId,
      { ipAddress, userAgent },
    );
    return { success: true, message: 'Document successfully deleted' };
  }

  @Post(':id/invite')
  @ApiOperation({ summary: 'Send an onboarding invitation to an employee' })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiCreatedResponse({
    description: 'Invitation generated and dispatched successfully.',
    type: InviteEmployeeResponseDto,
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.ASSIGN),
  )
  async invite(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const result = await this.employeesService.inviteEmployee(
      id,
      actor.userId,
      { ipAddress, userAgent },
    );
    return {
      success: true,
      data: result,
      message: result.message,
    };
  }

  @Post(':id/invite/resend')
  @ApiOperation({
    summary:
      'Revoke any existing pending invitation and dispatch a fresh onboarding invitation',
  })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiCreatedResponse({
    description: 'Invitation resent and dispatched successfully.',
    type: InviteEmployeeResponseDto,
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.ASSIGN),
  )
  async resendInvite(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const result = await this.employeesService.resendInvite(id, actor.userId, {
      ipAddress,
      userAgent,
    });
    return {
      success: true,
      data: result,
      message: result.message,
    };
  }

  @Delete(':id/invite')
  @ApiOperation({
    summary:
      'Revoke pending onboarding invitation and reset onboarding status to pending_invite',
  })
  @ApiParam({ name: 'id', description: 'Employee ID', type: String })
  @ApiOkResponse({
    description: 'Invitation revoked successfully.',
    type: RevokeInviteResponseDto,
  })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.EMPLOYEES, PermissionAction.ASSIGN),
  )
  async revokeInvite(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const actor = await this.assertHrDirectoryActor(request);
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const result = await this.employeesService.revokeInvite(id, actor.userId, {
      ipAddress,
      userAgent,
    });
    return {
      success: true,
      data: result,
      message: result.message,
    };
  }
}
