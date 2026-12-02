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
  HttpStatus,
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
import { CompaniesService } from './companies.service';
import { CreateCompanyDto } from './dto/create-company.dto';
import { UpdateCompanyDto } from './dto/update-company.dto';
import { ListCompaniesQueryDto } from './dto/list-companies-query.dto';
import { ExportCompaniesQueryDto } from './dto/export-companies-query.dto';
import { AssignCompanyDto } from './dto/assign-company.dto';
import { AddCompanyNoteDto } from './dto/add-company-note.dto';
import { LogCompanyActivityDto } from './dto/log-company-activity.dto';
import { UpdateCompanyActivityDto } from './dto/update-company-activity.dto';
import { UploadCompanyDocumentDto } from './dto/upload-company-document.dto';
import { CheckDuplicateCompanyDto } from './dto/check-duplicate-company.dto';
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
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';

const ALLOWED_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
];
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB

@ApiTags('CRM - Companies')
@ApiBearerAuth('access-token')
@Controller({
  path: 'companies',
  version: '1',
})
export class CompaniesController {
  constructor(private readonly companiesService: CompaniesService) { }

  // 1. Create Company
  @Post()
  @ApiOperation({ summary: 'Create a new company' })
  @ApiCreatedResponse({ description: 'Company successfully created.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.CREATE),
  )
  async create(
    @Body() dto: CreateCompanyDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const company = await this.companiesService.create(dto, request.user, {
      ipAddress,
      userAgent,
    });
    return { success: true, data: company };
  }

  // 2. List Companies (DataScope Enforced)
  @Get()
  @ApiOperation({
    summary: 'List companies with filters, search, and pagination',
  })
  @ApiOkResponse({ description: 'List of companies.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.VIEW),
  )
  async list(
    @Query() query: ListCompaniesQueryDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.companiesService.list(query, request.user);
    return { success: true, data: result.data, meta: result.meta };
  }

  // Static Route: Assignable Owners within caller's scope
  @Get('assignable-owners')
  @ApiOperation({
    summary:
      'List active users within caller data scope for company assignment',
  })
  @ApiOkResponse({ description: 'Assignable users returned successfully.' })
  @RequireAnyPermission(
    PermissionKeys.COMPANIES_VIEW,
    PermissionKeys.COMPANIES_CREATE,
    PermissionKeys.COMPANIES_ASSIGN,
  )
  async getAssignableOwners(@Req() request: AuthenticatedRequest) {
    const data = await this.companiesService.getAssignableOwners(request.user);
    return { success: true, data };
  }

  // Static Route: Export Companies (CSV / JSON with DataScope & Formula Injection Guard)
  @Get('export')
  @ApiOperation({
    summary: 'Export scoped companies dataset as CSV or JSON',
  })
  @ApiOkResponse({ description: 'Companies exported successfully.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.EXPORT),
  )
  async export(
    @Query() query: ExportCompaniesQueryDto,
    @Req() request: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;

    if (query.format === 'json') {
      const data = await this.companiesService.exportCompanies(
        query,
        request.user,
        { ipAddress, userAgent },
      );
      res.json({ success: true, data });
      return;
    }

    await this.companiesService.exportCompanies(
      query,
      request.user,
      { ipAddress, userAgent },
      res,
    );
  }

  // 17. Check Duplicate (DataScope Safe)
  @Post('check-duplicate')
  @ApiOperation({
    summary: 'Check if registration number, domain, or email already exists',
  })
  @ApiOkResponse({ description: 'Duplicate check result.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.VIEW),
  )
  async checkDuplicate(
    @Body() dto: CheckDuplicateCompanyDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.companiesService.checkDuplicate(
      dto,
      request.user,
    );
    return { success: true, data: result };
  }

  // 3. Get Company by ID (DataScope Enforced)
  @Get(':id')
  @ApiOperation({ summary: 'Get company details by ID' })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiOkResponse({ description: 'Company details.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.VIEW),
  )
  async getById(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const company = await this.companiesService.getById(id, request.user);
    return { success: true, data: company };
  }

  // 3b. Get Related 360 Entities for Company (Contacts, Leads, Deals, Quotations)
  @Get(':id/related')
  @ApiOperation({
    summary:
      'Get related CRM entities for Company 360 view filtered by RBAC and DataScope',
  })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiOkResponse({ description: 'Scoped related entities summary.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.VIEW),
  )
  async getRelated(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const data = await this.companiesService.getRelatedSummary(
      id,
      request.user,
    );
    return { success: true, data };
  }

  // 3c. Get Audit History for Company (Authorized users only)
  @Get(':id/audit-history')
  @ApiOperation({
    summary: 'Get audit trail entries for a company (requires audit_logs.view)',
  })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiOkResponse({ description: 'Company audit history retrieved.' })
  @RequirePermissions(
    PermissionKeys.COMPANIES_VIEW,
    PermissionKeys.AUDIT_LOGS_VIEW,
  )
  async getAuditHistory(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const data = await this.companiesService.getAuditHistory(id, request.user);
    return { success: true, data };
  }

  // 4. Update Company
  @Patch(':id')
  @ApiOperation({ summary: 'Update company details' })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiOkResponse({ description: 'Company updated successfully.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.EDIT),
  )
  async update(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateCompanyDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const company = await this.companiesService.update(id, dto, request.user, {
      ipAddress,
      userAgent,
    });
    return { success: true, data: company };
  }

  // 5. Soft Delete Company
  @Delete(':id')
  @ApiOperation({ summary: 'Soft delete a company' })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiOkResponse({ description: 'Company successfully deleted.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.DELETE),
  )
  async delete(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    await this.companiesService.softDelete(id, request.user, {
      ipAddress,
      userAgent,
    });
    return { success: true, message: 'Company successfully deleted' };
  }

  // 6. List Contacts for Company (DataScope Enforced)
  @Get(':id/contacts')
  @ApiOperation({
    summary: 'Get all contacts linked to a company within scope',
  })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiOkResponse({ description: 'List of contacts linked to this company.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.VIEW),
  )
  async getContacts(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const contacts = await this.companiesService.getCompanyContacts(
      id,
      request.user,
    );
    return {
      success: true,
      data: contacts,
    };
  }

  // 7. Assign Company Owner (Bug 4 fix: uses companies.assign permission + DataScope validation)
  @Patch(':id/owner')
  @ApiOperation({ summary: 'Reassign company account manager' })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiOkResponse({ description: 'Owner reassigned successfully.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.ASSIGN),
  )
  async assignOwner(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: AssignCompanyDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const company = await this.companiesService.assignOwner(
      id,
      dto,
      request.user,
      { ipAddress, userAgent },
    );
    return { success: true, data: company };
  }

  // 8. Add Note
  @Post(':id/notes')
  @ApiOperation({ summary: 'Add a note to the company' })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiCreatedResponse({ description: 'Note added successfully.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.EDIT),
  )
  async addNote(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: AddCompanyNoteDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const company = await this.companiesService.addNote(id, dto, request.user, {
      ipAddress,
      userAgent,
    });
    return { success: true, data: company };
  }

  // 9. Delete Note
  @Delete(':id/notes/:noteId')
  @ApiOperation({ summary: 'Delete a note from the company' })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiParam({ name: 'noteId', description: 'Note ID', type: String })
  @ApiOkResponse({ description: 'Note successfully deleted.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.DELETE),
  )
  async deleteNote(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('noteId', ParseObjectIdPipe) noteId: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    await this.companiesService.deleteNote(id, noteId, request.user, {
      ipAddress,
      userAgent,
    });
    return { success: true, message: 'Note successfully deleted' };
  }

  // 10. Upload Document
  @Post(':id/documents')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_FILE_SIZE },
      fileFilter: (_req, file, callback) => {
        if (!ALLOWED_MIME_TYPES.includes(file.mimetype)) {
          return callback(
            new AppError(
              ErrorCode.VALIDATION_ERROR,
              `Invalid file type. Allowed: ${ALLOWED_MIME_TYPES.join(', ')}`,
              HttpStatus.BAD_REQUEST,
            ),
            false,
          );
        }
        callback(null, true);
      },
    }),
  )
  @ApiOperation({ summary: 'Upload a document for the company' })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'Document (PDF, JPEG, PNG, DOCX max 10MB)',
        },
        fileName: { type: 'string', description: 'Custom document name' },
      },
    },
  })
  @ApiCreatedResponse({ description: 'Document uploaded successfully.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.EDIT),
  )
  async uploadDocument(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadCompanyDocumentDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const company = await this.companiesService.uploadDocument(
      id,
      file,
      dto,
      request.user,
      { ipAddress, userAgent },
    );
    return { success: true, data: company };
  }

  // 11. Download Document (DataScope Enforced)
  @Get(':id/documents/:docId/download')
  @ApiOperation({
    summary: 'Generate pre-signed S3 download URL for company document',
  })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiParam({ name: 'docId', description: 'Document ID', type: String })
  @ApiOkResponse({ description: 'Pre-signed download URL.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.VIEW),
  )
  async downloadDocument(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('docId', ParseObjectIdPipe) docId: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.companiesService.getDocumentDownloadUrl(
      id,
      docId,
      request.user,
    );
    return { success: true, data: result };
  }

  // 12. Delete Document
  @Delete(':id/documents/:docId')
  @ApiOperation({ summary: 'Delete a document from the company' })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiParam({ name: 'docId', description: 'Document ID', type: String })
  @ApiOkResponse({ description: 'Document successfully deleted.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.DELETE),
  )
  async deleteDocument(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('docId', ParseObjectIdPipe) docId: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    await this.companiesService.deleteDocument(id, docId, request.user, {
      ipAddress,
      userAgent,
    });
    return { success: true, message: 'Document successfully deleted' };
  }

  // 13. Log Activity
  @Post(':id/activities')
  @ApiOperation({ summary: 'Log a communication / activity for the company' })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiCreatedResponse({ description: 'Activity logged successfully.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.EDIT),
  )
  async logActivity(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: LogCompanyActivityDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const ipAddress = request.ip ?? null;
    const userAgent = request.headers['user-agent'] ?? null;
    const activity = await this.companiesService.logActivity(
      id,
      dto,
      request.user,
      { ipAddress, userAgent },
    );
    return { success: true, data: activity };
  }

  // 14. Get Activities Timeline (DataScope Enforced)
  @Get(':id/activities')
  @ApiOperation({
    summary: 'Get paginated communication timeline for the company',
  })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiOkResponse({ description: 'Paginated timeline activities.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.VIEW),
  )
  async getActivities(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Query() query: PaginationQueryDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.companiesService.getActivities(
      id,
      query,
      request.user,
    );
    return { success: true, data: result.data, meta: result.meta };
  }

  // 15. Update Activity
  @Patch(':id/activities/:activityId')
  @ApiOperation({
    summary: 'Update an activity for the company (Author or Admin only)',
  })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiParam({ name: 'activityId', description: 'Activity ID', type: String })
  @ApiOkResponse({ description: 'Activity updated successfully.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.EDIT),
  )
  async updateActivity(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('activityId', ParseObjectIdPipe) activityId: Types.ObjectId,
    @Body() dto: UpdateCompanyActivityDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const activity = await this.companiesService.updateActivity(
      id,
      activityId,
      dto,
      request.user,
    );
    return { success: true, data: activity };
  }

  // 16. Delete Activity
  @Delete(':id/activities/:activityId')
  @ApiOperation({
    summary: 'Delete an activity for the company (Author or Admin only)',
  })
  @ApiParam({ name: 'id', description: 'Company ID', type: String })
  @ApiParam({ name: 'activityId', description: 'Activity ID', type: String })
  @ApiOkResponse({ description: 'Activity successfully deleted.' })
  @RequirePermissions(
    PermissionKey.of(PermissionModule.COMPANIES, PermissionAction.DELETE),
  )
  async deleteActivity(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('activityId', ParseObjectIdPipe) activityId: Types.ObjectId,
    @Req() request: AuthenticatedRequest,
  ) {
    await this.companiesService.deleteActivity(id, activityId, request.user);
    return { success: true, message: 'Activity successfully deleted' };
  }
}
