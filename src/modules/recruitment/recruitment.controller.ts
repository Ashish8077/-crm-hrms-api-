import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ParseObjectIdPipe } from '@nestjs/mongoose';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import 'multer';
import { Types } from 'mongoose';
import {
  RequireAnyPermission,
  RequirePermissions,
} from '../../common/decorators/require-permissions.decorator';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import {
  AssignRecruitmentTaskDto,
  CreateRecruitmentClientDto,
  CreateRecruitmentJobDto,
  CreateRecruitmentTaskDto,
  RecruitmentListQueryDto,
  UpdateRecruitmentClientDto,
  UpdateRecruitmentJobDto,
  UpdateRecruitmentSettingsDto,
  UpdateRecruitmentTaskDto,
  UpdateRecruitmentTaskStatusDto,
  UploadTaskAttachmentDto,
} from './dto/recruitment-core.dto';
import {
  AcknowledgeInternalFollowupDto,
  AddInternalFollowupMessageDto,
  CloseInternalFollowupDto,
  CompleteManagerFollowupDto,
  CreateInternalFollowupRequestDto,
  CreateManagerFollowupAssignmentDto,
  ReassignInternalFollowupDto,
  ReassignManagerFollowupDto,
  ReopenInternalFollowupDto,
  ReopenManagerFollowupDto,
  RequestMoreInfoInternalFollowupDto,
  RespondInternalFollowupDto,
  UpdateManagerFollowupStatusDto,
} from './dto/recruitment-followups.dto';
import {
  AssignApplicationDto,
  BulkAssignApplicationsDto,
  CreateCandidateApplicationDto,
  CreateCandidateFollowupDto,
  CreateCandidateNoteDto,
  CreateInterviewDto,
  ExecuteImportDto,
  RecommendShortlistDto,
  ReviewScreeningDto,
  SubmitCallAttemptDto,
  SubmitScreeningDto,
  TransitionApplicationStageDto,
  UpdateApplicationDetailsDto,
  UpdateCandidateFollowupDto,
  UpdateCandidateMasterDto,
  UpdateCandidateNoteDto,
  UpdateInterviewDto,
} from './dto/recruitment-pipeline.dto';
import { RecruitmentCoreService } from './services/recruitment-core.service';
import { RecruitmentFollowupsService } from './services/recruitment-followups.service';
import { RecruitmentImportService } from './services/recruitment-import.service';
import { RecruitmentPipelineService } from './services/recruitment-pipeline.service';
import { RecruitmentReportsService } from './services/recruitment-reports.service';
import { RecruitmentSlaCronService } from './services/recruitment-sla-cron.service';

@ApiTags('HR - Recruitment')
@ApiBearerAuth('access-token')
@Controller({
  path: 'recruitment',
  version: '1',
})
export class RecruitmentController {
  constructor(
    private readonly coreService: RecruitmentCoreService,
    private readonly importService: RecruitmentImportService,
    private readonly pipelineService: RecruitmentPipelineService,
    private readonly followupsService: RecruitmentFollowupsService,
    private readonly reportsService: RecruitmentReportsService,
    private readonly slaCronService: RecruitmentSlaCronService,
  ) {}

  private meta(req: AuthenticatedRequest) {
    return {
      ipAddress: req.ip ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    };
  }

  // ── Settings & Lookups ─────────────────────────────────────────────────

  @Get('settings')
  @ApiOperation({ summary: 'Get Recruitment SLA and call rate-limit settings' })
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_SETTINGS_MANAGE,
    PermissionKeys.RECRUITMENT_CALLING_VIEW,
    PermissionKeys.RECRUITMENT_TASKS_VIEW,
  )
  async getSettings(@Req() req: AuthenticatedRequest) {
    const data = await this.coreService.getSettings(req.user);
    return { success: true, data };
  }

  @Patch('settings')
  @ApiOperation({
    summary: 'Update Recruitment SLA & rate-limit settings (Super Admin)',
  })
  @RequirePermissions(PermissionKeys.RECRUITMENT_SETTINGS_MANAGE)
  async updateSettings(
    @Body() dto: UpdateRecruitmentSettingsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.updateSettings(
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('recruiters')
  @ApiOperation({ summary: 'List authorized HR Managers and HR Executives' })
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_TASKS_VIEW,
    PermissionKeys.RECRUITMENT_ASSIGNMENTS_VIEW,
    PermissionKeys.RECRUITMENT_FOLLOWUPS_VIEW,
    PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_VIEW,
    PermissionKeys.RECRUITMENT_CLIENTS_VIEW,
  )
  async getRecruiters(@Req() req: AuthenticatedRequest) {
    const data = await this.coreService.getRecruiters(req.user);
    return { success: true, data };
  }

  @Get('crm-companies')
  @ApiOperation({ summary: 'Lookup CRM Companies to link Recruitment Clients' })
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_CLIENTS_CREATE,
    PermissionKeys.RECRUITMENT_CLIENTS_MANAGE,
  )
  async listCrmCompanies(
    @Query('search') search: string | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.listCrmCompaniesForClientLink(
      search,
      req.user,
    );
    return { success: true, data };
  }

  // ── Clients ─────────────────────────────────────────────────────────────

  @Post('clients')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CLIENTS_CREATE)
  async createClient(
    @Body() dto: CreateRecruitmentClientDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.createClient(
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('clients')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CLIENTS_VIEW)
  async listClients(
    @Query() query: RecruitmentListQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const res = await this.coreService.listClients(query, req.user);
    return { success: true, ...res };
  }

  @Get('clients/:id')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CLIENTS_VIEW)
  async getClientDetail(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.getClientDetail(id, req.user);
    return { success: true, data };
  }

  @Get('clients/:id/jobs')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_JOBS_VIEW,
    PermissionKeys.RECRUITMENT_CLIENTS_VIEW,
    PermissionKeys.RECRUITMENT_CANDIDATES_CREATE,
  )
  async listClientJobs(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Query() query: RecruitmentListQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const res = await this.coreService.listJobsByClient(id, query, req.user);
    return { success: true, ...res };
  }

  @Patch('clients/:id')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CLIENTS_UPDATE)
  async updateClient(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateRecruitmentClientDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.updateClient(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Delete('clients/:id')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_CLIENTS_MANAGE,
    PermissionKeys.RECRUITMENT_CLIENTS_UPDATE,
  )
  async deleteClient(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.deleteClient(
      id,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  // ── Job Requirements ───────────────────────────────────────────────────

  @Post('jobs')
  @RequirePermissions(PermissionKeys.RECRUITMENT_JOBS_CREATE)
  async createJob(
    @Body() dto: CreateRecruitmentJobDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.createJob(
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('jobs')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_JOBS_VIEW,
    PermissionKeys.RECRUITMENT_CANDIDATES_CREATE,
  )
  async listJobs(
    @Query() query: RecruitmentListQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const res = await this.coreService.listJobs(query, req.user);
    return { success: true, ...res };
  }

  @Get('jobs/:id')
  @RequirePermissions(PermissionKeys.RECRUITMENT_JOBS_VIEW)
  async getJobDetail(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.getJobDetail(id, req.user);
    return { success: true, data };
  }

  @Patch('jobs/:id')
  @RequirePermissions(PermissionKeys.RECRUITMENT_JOBS_UPDATE)
  async updateJob(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateRecruitmentJobDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.updateJob(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Delete('jobs/:id')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_JOBS_CLOSE,
    PermissionKeys.RECRUITMENT_JOBS_UPDATE,
  )
  async deleteJob(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.deleteJob(id, req.user, this.meta(req));
    return { success: true, data };
  }

  @Post('jobs/:id/jd')
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_JOBS_UPDATE,
    PermissionKeys.RECRUITMENT_JOBS_CREATE,
  )
  async uploadJobJd(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @UploadedFile() file: Express.Multer.File,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.uploadJobJd(
      id,
      file,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('jobs/:id/jd/download')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_JOBS_VIEW,
    PermissionKeys.RECRUITMENT_TASKS_VIEW,
    PermissionKeys.RECRUITMENT_CANDIDATES_VIEW,
  )
  async getJobJdDownloadUrl(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Query('version') version: string | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    const parsedVersion = version ? Number(version) : undefined;
    const data = await this.coreService.getJobJdDownloadUrl(
      id,
      parsedVersion,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  // ── Recruitment Tasks ──────────────────────────────────────────────────

  @Post('tasks')
  @RequirePermissions(PermissionKeys.RECRUITMENT_TASKS_CREATE)
  async createTask(
    @Body() dto: CreateRecruitmentTaskDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.createTask(
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('tasks')
  @RequirePermissions(PermissionKeys.RECRUITMENT_TASKS_VIEW)
  async listTasks(
    @Query() query: RecruitmentListQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const res = await this.coreService.listTasks(query, req.user);
    return { success: true, ...res };
  }

  @Patch('tasks/:id')
  @RequirePermissions(PermissionKeys.RECRUITMENT_TASKS_UPDATE)
  async updateTask(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateRecruitmentTaskDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.updateTask(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('tasks/:id/assign')
  @RequirePermissions(PermissionKeys.RECRUITMENT_TASKS_ASSIGN)
  async assignTask(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: AssignRecruitmentTaskDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.assignTaskExecutives(
      id,
      dto,
      req.user,
      false,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('tasks/:id/reassign')
  @RequirePermissions(PermissionKeys.RECRUITMENT_TASKS_REASSIGN)
  async reassignTask(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: AssignRecruitmentTaskDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.assignTaskExecutives(
      id,
      dto,
      req.user,
      true,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Patch('tasks/:id/status')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_TASKS_UPDATE,
    PermissionKeys.RECRUITMENT_TASKS_CANCEL,
    PermissionKeys.RECRUITMENT_TASKS_MONITOR,
  )
  async changeTaskStatus(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateRecruitmentTaskStatusDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.changeTaskStatus(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('tasks/:id')
  @RequirePermissions(PermissionKeys.RECRUITMENT_TASKS_VIEW)
  async getTaskDetail(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.getTaskDetail(id, req.user);
    return { success: true, data };
  }

  @Post('tasks/:id/attachments')
  @RequirePermissions(PermissionKeys.RECRUITMENT_TASKS_UPDATE)
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  async uploadTaskAttachment(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadTaskAttachmentDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.uploadTaskAttachment(
      id,
      file,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('tasks/:id/attachments/:attachmentId/download')
  @RequirePermissions(PermissionKeys.RECRUITMENT_TASKS_VIEW)
  async getTaskAttachmentDownloadUrl(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('attachmentId') attachmentId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.getTaskAttachmentDownloadUrl(
      id,
      attachmentId,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Delete('tasks/:id/attachments/:attachmentId')
  @RequirePermissions(PermissionKeys.RECRUITMENT_TASKS_UPDATE)
  async deleteTaskAttachment(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Param('attachmentId') attachmentId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.coreService.deleteTaskAttachment(
      id,
      attachmentId,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  // ── Excel / CSV Import ─────────────────────────────────────────────────

  @Get('imports/template')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CANDIDATES_IMPORT)
  async downloadImportTemplate(
    @Query('format') format: string | undefined,
    @Res() res: Response,
  ) {
    if (format === 'csv') {
      const csv = this.importService.buildTemplateCsv();
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="recruitment-candidates-template.csv"',
      );
      res.send(csv);
      return;
    }

    const buf = await this.importService.buildTemplateWorkbook();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="recruitment-candidates-template.xlsx"',
    );
    res.send(buf);
  }

  @Post('imports/preview')
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @RequirePermissions(PermissionKeys.RECRUITMENT_CANDIDATES_IMPORT)
  async previewImportFile(
    @UploadedFile() file: Express.Multer.File,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.importService.parseUploadedFile(file, req.user);
    return { success: true, data };
  }

  @Post('imports/execute')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CANDIDATES_IMPORT)
  async executeImport(
    @Body() dto: ExecuteImportDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.importService.executeImport(
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('imports/history')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CANDIDATES_IMPORT)
  async listImportHistory(@Req() req: AuthenticatedRequest) {
    const data = await this.importService.listImportBatches(req.user);
    return { success: true, data };
  }

  // ── Candidate Master & Applications ───────────────────────────────────

  @Get('candidates')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CANDIDATES_VIEW)
  async listCandidates(
    @Query() query: RecruitmentListQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const res = await this.pipelineService.listCandidates(query, req.user);
    return { success: true, ...res };
  }

  @Patch('candidates/:id')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CANDIDATES_UPDATE)
  async updateCandidateMaster(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateCandidateMasterDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.updateCandidateMaster(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('candidates/submission-rate-limit')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_CANDIDATES_CREATE,
    PermissionKeys.RECRUITMENT_CANDIDATES_VIEW,
  )
  async getCandidateSubmissionRateLimitStatus(
    @Req() req: AuthenticatedRequest,
  ) {
    const data =
      await this.pipelineService.getCandidateSubmissionRateLimitStatus(
        req.user,
      );
    return { success: true, data };
  }

  @Post('applications')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CANDIDATES_CREATE)
  async createApplication(
    @Body() dto: CreateCandidateApplicationDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.createCandidateApplication(
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('applications')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CANDIDATES_VIEW)
  async listApplications(
    @Query() query: RecruitmentListQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const res = await this.pipelineService.listApplications(query, req.user);
    return { success: true, ...res };
  }

  @Get('applications/export/csv')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CANDIDATES_EXPORT)
  async exportApplicationsCsv(
    @Query() query: RecruitmentListQueryDto,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    const csv = await this.pipelineService.exportApplicationsCsv(
      query,
      req.user,
      this.meta(req),
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="recruitment-applications-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    res.send(csv);
  }

  @Post('applications/bulk-assign')
  @RequirePermissions(PermissionKeys.RECRUITMENT_ASSIGNMENTS_BULK)
  async bulkAssignApplications(
    @Body() dto: BulkAssignApplicationsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.bulkAssignApplications(
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('applications/:id')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CANDIDATES_VIEW)
  async getApplicationDetail(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.getApplicationDetail(id, req.user);
    return { success: true, data };
  }

  @Patch('applications/:id')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CANDIDATES_UPDATE)
  async updateApplicationDetails(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateApplicationDetailsDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.updateApplicationDetails(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('applications/:id/assign')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_ASSIGNMENTS_CREATE,
    PermissionKeys.RECRUITMENT_ASSIGNMENTS_REASSIGN,
  )
  async assignApplication(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: AssignApplicationDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.assignApplication(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Patch('applications/:id/stage')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CANDIDATES_UPDATE)
  async transitionStage(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: TransitionApplicationStageDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.transitionStage(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  // ── Calling & Rate-Limit Status (NO Start Call endpoints) ──────────────

  @Get('calling/rate-limit-status')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CALLING_VIEW)
  async getCallRateLimitStatus(@Req() req: AuthenticatedRequest) {
    const data = await this.pipelineService.getCallRateLimitStatus(req.user);
    return { success: true, data };
  }

  @Post('applications/:id/calls')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CALLING_SUBMIT)
  async submitCallAttempt(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: SubmitCallAttemptDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.submitCallAttempt(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  // ── Candidate Notes / Comments (Strictly Separate from Calling) ────────

  @Get('applications/:id/notes')
  @RequirePermissions(PermissionKeys.RECRUITMENT_CANDIDATES_VIEW)
  async listCandidateNotes(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.listCandidateNotes(id, req.user);
    return { success: true, data };
  }

  @Post('applications/:id/notes')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_CANDIDATES_CREATE,
    PermissionKeys.RECRUITMENT_CANDIDATES_UPDATE,
    PermissionKeys.RECRUITMENT_CALLING_SUBMIT,
    PermissionKeys.RECRUITMENT_SCREENING_CREATE,
    PermissionKeys.RECRUITMENT_SCREENING_UPDATE,
  )
  async createCandidateNote(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: CreateCandidateNoteDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.createCandidateNote(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Patch('notes/:noteId')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_CANDIDATES_UPDATE,
    PermissionKeys.RECRUITMENT_CALLING_SUBMIT,
    PermissionKeys.RECRUITMENT_SCREENING_UPDATE,
  )
  async updateCandidateNote(
    @Param('noteId', ParseObjectIdPipe) noteId: Types.ObjectId,
    @Body() dto: UpdateCandidateNoteDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.updateCandidateNote(
      noteId,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Delete('notes/:noteId')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_CANDIDATES_UPDATE,
    PermissionKeys.RECRUITMENT_CALLING_SUBMIT,
  )
  async deleteCandidateNote(
    @Param('noteId', ParseObjectIdPipe) noteId: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.deleteCandidateNote(
      noteId,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  // ── Screening & Shortlisting ───────────────────────────────────────────

  @Post('applications/:id/screening')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_SCREENING_CREATE,
    PermissionKeys.RECRUITMENT_SCREENING_UPDATE,
  )
  async submitScreening(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: SubmitScreeningDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.submitScreening(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('applications/:id/screening/review')
  @RequirePermissions(PermissionKeys.RECRUITMENT_SCREENING_REVIEW)
  async reviewScreening(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ReviewScreeningDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.reviewScreening(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('applications/:id/shortlist/recommend')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_SCREENING_CREATE,
    PermissionKeys.RECRUITMENT_SCREENING_UPDATE,
  )
  async recommendShortlist(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: RecommendShortlistDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.recommendOrDecideShortlist(
      id,
      dto,
      req.user,
      false,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('applications/:id/shortlist/decide')
  @RequirePermissions(PermissionKeys.RECRUITMENT_SCREENING_REVIEW)
  async decideShortlist(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: RecommendShortlistDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.recommendOrDecideShortlist(
      id,
      dto,
      req.user,
      true,
      this.meta(req),
    );
    return { success: true, data };
  }

  // ── Private S3 Resume Management ───────────────────────────────────────

  @Post('applications/:id/resumes')
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @RequirePermissions(PermissionKeys.RECRUITMENT_RESUME_UPLOAD)
  async uploadResume(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @UploadedFile() file: Express.Multer.File,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.uploadResume(
      id,
      file,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('applications/:id/resumes/download')
  @RequirePermissions(PermissionKeys.RECRUITMENT_RESUME_DOWNLOAD)
  async getResumeDownloadUrl(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Query('version') version: string | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    const parsedVersion = version ? Number(version) : undefined;
    const data = await this.pipelineService.getResumeDownloadUrl(
      id,
      parsedVersion,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  // ── Interviews ─────────────────────────────────────────────────────────

  @Get('interviews')
  @RequirePermissions(PermissionKeys.RECRUITMENT_INTERVIEWS_VIEW)
  async listInterviews(
    @Query() query: RecruitmentListQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const res = await this.pipelineService.listInterviews(query, req.user);
    return { success: true, ...res };
  }

  @Post('applications/:id/interviews')
  @RequirePermissions(PermissionKeys.RECRUITMENT_INTERVIEWS_CREATE)
  async scheduleInterview(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: CreateInterviewDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.scheduleInterview(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Patch('interviews/:id')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_INTERVIEWS_UPDATE,
    PermissionKeys.RECRUITMENT_INTERVIEWS_FEEDBACK,
  )
  async updateInterview(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateInterviewDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.updateInterview(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  // ── Candidate Follow-ups ───────────────────────────────────────────────

  @Get('candidate-followups')
  @RequirePermissions(PermissionKeys.RECRUITMENT_FOLLOWUPS_VIEW)
  async listCandidateFollowups(
    @Query() query: RecruitmentListQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const res = await this.pipelineService.listCandidateFollowups(
      query,
      req.user,
    );
    return { success: true, ...res };
  }

  @Post('applications/:id/followups')
  @RequirePermissions(PermissionKeys.RECRUITMENT_FOLLOWUPS_CREATE)
  async createCandidateFollowup(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: CreateCandidateFollowupDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.createCandidateFollowup(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Patch('candidate-followups/:id')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_FOLLOWUPS_UPDATE,
    PermissionKeys.RECRUITMENT_FOLLOWUPS_COMPLETE,
  )
  async updateCandidateFollowup(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateCandidateFollowupDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.pipelineService.updateCandidateFollowup(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  // ── Executive-to-Manager Internal Follow-up Workflow ───────────────────

  @Post('internal-followups')
  @RequirePermissions(PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_CREATE)
  async createInternalFollowup(
    @Body() dto: CreateInternalFollowupRequestDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.followupsService.createInternalRequest(
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('internal-followups')
  @RequirePermissions(PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_VIEW)
  async listInternalFollowups(
    @Query() query: RecruitmentListQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const res = await this.followupsService.listInternalRequests(
      query,
      req.user,
    );
    return { success: true, ...res };
  }

  @Patch('internal-followups/:id/acknowledge')
  @RequirePermissions(PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_RESPOND)
  async acknowledgeInternalFollowup(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: AcknowledgeInternalFollowupDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.followupsService.acknowledgeInternalRequest(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('internal-followups/:id/more-info')
  @RequirePermissions(PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_RESPOND)
  async requestMoreInfo(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: RequestMoreInfoInternalFollowupDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.followupsService.requestMoreInfo(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('internal-followups/:id/messages')
  @RequirePermissions(PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_VIEW)
  async addInternalFollowupMessage(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: AddInternalFollowupMessageDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.followupsService.addInternalMessage(
      id,
      dto,
      req.user,
    );
    return { success: true, data };
  }

  @Post('internal-followups/:id/respond')
  @RequirePermissions(PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_RESPOND)
  async respondToInternalFollowup(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: RespondInternalFollowupDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.followupsService.respondToInternalRequest(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('internal-followups/:id/reassign')
  @RequirePermissions(PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_REASSIGN)
  async reassignInternalFollowup(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ReassignInternalFollowupDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.followupsService.reassignInternalRequest(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('internal-followups/:id/reopen')
  @RequirePermissions(PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_REOPEN)
  async reopenInternalFollowup(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ReopenInternalFollowupDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.followupsService.reopenInternalRequest(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('internal-followups/:id/close')
  @RequirePermissions(PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_CLOSE)
  async closeInternalFollowup(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: CloseInternalFollowupDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.followupsService.closeInternalRequest(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  // ── Manager-to-Executive Follow-up Assignments ─────────────────────────

  @Post('manager-followups')
  @RequirePermissions(PermissionKeys.RECRUITMENT_FOLLOWUPS_ASSIGN)
  async createManagerFollowup(
    @Body() dto: CreateManagerFollowupAssignmentDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.followupsService.createManagerFollowup(
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Get('manager-followups')
  @RequirePermissions(PermissionKeys.RECRUITMENT_FOLLOWUPS_VIEW)
  async listManagerFollowups(
    @Query() query: RecruitmentListQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const res = await this.followupsService.listManagerFollowups(
      query,
      req.user,
    );
    return { success: true, ...res };
  }

  @Patch('manager-followups/:id/status')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_FOLLOWUPS_UPDATE,
    PermissionKeys.RECRUITMENT_FOLLOWUPS_COMPLETE,
  )
  async updateManagerFollowupStatus(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateManagerFollowupStatusDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.followupsService.updateManagerFollowupStatus(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('manager-followups/:id/complete')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_FOLLOWUPS_COMPLETE,
    PermissionKeys.RECRUITMENT_FOLLOWUPS_UPDATE,
  )
  async completeManagerFollowup(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: CompleteManagerFollowupDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.followupsService.completeManagerFollowup(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('manager-followups/:id/reopen')
  @RequirePermissions(PermissionKeys.RECRUITMENT_FOLLOWUPS_ASSIGN)
  async reopenManagerFollowup(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ReopenManagerFollowupDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.followupsService.reopenManagerFollowup(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  @Post('manager-followups/:id/reassign')
  @RequirePermissions(PermissionKeys.RECRUITMENT_FOLLOWUPS_REASSIGN)
  async reassignManagerFollowup(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: ReassignManagerFollowupDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.followupsService.reassignManagerFollowup(
      id,
      dto,
      req.user,
      this.meta(req),
    );
    return { success: true, data };
  }

  // ── Reporting, SLA Scan & Audit Timeline ───────────────────────────────

  @Get('reports/dashboard')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_REPORTS_VIEW,
    PermissionKeys.RECRUITMENT_TASKS_VIEW,
    PermissionKeys.RECRUITMENT_CANDIDATES_VIEW,
  )
  async getDashboardReport(@Req() req: AuthenticatedRequest) {
    const data = await this.reportsService.getDashboardReport(req.user);
    return { success: true, data };
  }

  @Get('reports/client-progress')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_REPORTS_VIEW,
    PermissionKeys.RECRUITMENT_CLIENTS_VIEW,
  )
  async getClientHiringProgress(
    @Query() query: RecruitmentListQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    const res = await this.reportsService.listClientHiringProgress(
      query,
      req.user,
    );
    return { success: true, ...res };
  }

  @Get('audit-timeline')
  @RequirePermissions(PermissionKeys.RECRUITMENT_AUDIT_VIEW)
  async getAuditTimeline(
    @Query('limit') limit: string | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    const data = await this.reportsService.getActivityTimeline(
      req.user,
      limit ? Number(limit) : 50,
    );
    return { success: true, data };
  }

  @Post('sla/scan')
  @RequireAnyPermission(
    PermissionKeys.RECRUITMENT_SETTINGS_MANAGE,
    PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_RESPOND,
  )
  async runSlaScan() {
    const data = await this.slaCronService.runSlaScan();
    return { success: true, data };
  }
}
