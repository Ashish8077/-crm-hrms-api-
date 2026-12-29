import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  RequireAnyPermission,
  RequirePermissions,
} from '../../common/decorators/require-permissions.decorator';
import { PaginationQueryDto } from '../../common/pagination/dto/pagination-query.dto';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import { AssignTaskDto } from './dto/assign-task.dto';
import { BulkAssignTasksDto } from './dto/bulk-assign-tasks.dto';
import { CancelTaskDto } from './dto/cancel-task.dto';
import { ChangeTaskStatusDto } from './dto/change-task-status.dto';
import { CreateTaskDto } from './dto/create-task.dto';
import { ListTasksQueryDto } from './dto/list-tasks-query.dto';
import { SnoozeTaskDto } from './dto/snooze-task.dto';
import { TaskCalendarQueryDto } from './dto/task-calendar-query.dto';
import { UpdateTaskDto } from './dto/update-task.dto';
import {
  AddTaskAttachmentDto,
  AddTaskCommentDto,
  ChecklistItemInputDto,
  CompleteTaskDto,
  CreateTaskTemplateDto,
  CreateWorkflowRuleDto,
  ToggleChecklistItemDto,
  UpdateNotificationPreferenceDto,
  UpdateTaskDependenciesDto,
  UpdateTaskFollowersDto,
  UpdateTaskTemplateDto,
  UpdateWorkflowRuleDto,
} from './dto/task-enterprise.dto';
import { TasksService } from './tasks.service';
import { TaskCollaborationService } from './services/task-collaboration.service';
import { TaskAutomationService } from './services/task-automation.service';

const NOTIFICATION_ACCESS_PERMISSIONS = [
  PermissionKeys.TASKS_VIEW,
  PermissionKeys.LEADS_VIEW,
  PermissionKeys.DEALS_VIEW,
  PermissionKeys.QUOTES_VIEW,
  PermissionKeys.PRODUCTS_VIEW,
  PermissionKeys.SALES_ORDERS_VIEW,
  PermissionKeys.RECRUITMENT_CLIENTS_VIEW,
  PermissionKeys.RECRUITMENT_JOBS_VIEW,
  PermissionKeys.RECRUITMENT_TASKS_VIEW,
  PermissionKeys.RECRUITMENT_CANDIDATES_VIEW,
  PermissionKeys.RECRUITMENT_ASSIGNMENTS_VIEW,
  PermissionKeys.RECRUITMENT_CALLING_VIEW,
  PermissionKeys.RECRUITMENT_SCREENING_VIEW,
  PermissionKeys.RECRUITMENT_INTERVIEWS_VIEW,
  PermissionKeys.RECRUITMENT_FOLLOWUPS_VIEW,
  PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_VIEW,
  PermissionKeys.RECRUITMENT_REPORTS_VIEW,
  PermissionKeys.USERS_VIEW,
  PermissionKeys.EMPLOYEES_VIEW,
  PermissionKeys.AUDIT_LOGS_VIEW,
  PermissionKeys.ATTENDANCE_VIEW,
  PermissionKeys.ATTENDANCE_APPROVE,
  PermissionKeys.ATTENDANCE_CREATE,
  PermissionKeys.LEAVE_REQUESTS_APPLY,
  PermissionKeys.LEAVE_REQUESTS_APPROVE,
  PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
  PermissionKeys.LEAVE_REQUESTS_VIEW_TEAM,
  PermissionKeys.LEAVE_REQUESTS_VIEW,
  PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
  PermissionKeys.LEAVE_BALANCES_ALLOCATE,
  PermissionKeys.LEAVE_BALANCES_ADJUST,
  PermissionKeys.COMP_OFF_VIEW,
  PermissionKeys.COMP_OFF_VIEW_OWN,
  PermissionKeys.COMP_OFF_CLAIM,
  PermissionKeys.COMP_OFF_REVIEW,
  PermissionKeys.EXPENSES_VIEW,
  PermissionKeys.EXPENSES_CREATE,
  PermissionKeys.EXPENSES_MANAGER_APPROVE,
  PermissionKeys.EXPENSES_HR_APPROVE,
  PermissionKeys.EXPENSES_REIMBURSE,
  PermissionKeys.EXPENSES_VIEW_OWN,
  PermissionKeys.PAYROLL_PERIODS_VIEW,
  PermissionKeys.PAYROLL_PERIODS_APPROVE,
  PermissionKeys.PAYROLL_CALCULATIONS_VIEW,
  PermissionKeys.PAYSLIPS_VIEW,
  PermissionKeys.PAYSLIPS_VIEW_OWN,
] as const;

@ApiTags('CRM - Tasks')
@ApiBearerAuth('access-token')
@Controller({ path: 'tasks', version: [VERSION_NEUTRAL, '1'] })
export class TasksController {
  constructor(
    private readonly tasksService: TasksService,
    @Optional()
    private readonly taskCollaborationService?: TaskCollaborationService,
    @Optional()
    private readonly taskAutomationService?: TaskAutomationService,
  ) {}

  // =========================================================================
  // 1. Core Creation & Collection Queries
  // =========================================================================

  @Post()
  @RequirePermissions(PermissionKeys.TASKS_CREATE)
  @ApiOperation({ summary: 'Create a new CRM task' })
  @ApiCreatedResponse({ description: 'Task created successfully' })
  async create(@Body() dto: CreateTaskDto, @Req() req: AuthenticatedRequest) {
    return this.tasksService.create(dto, req.user);
  }

  @Get()
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({ summary: 'List and filter tasks with pagination' })
  @ApiOkResponse({ description: 'Paginated list of tasks' })
  async findAll(
    @Query() queryDto: ListTasksQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.findAll(queryDto, req.user);
  }

  // =========================================================================
  // 2. Static GET & Bulk Routes (MUST BE DECLARED ABOVE @Get(':id'))
  // =========================================================================

  @Get('my')
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({ summary: "Get current user's assigned tasks" })
  @ApiOkResponse({ description: 'Current user tasks' })
  async findMy(
    @Query() queryDto: ListTasksQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.findMy(queryDto, req.user);
  }

  @Get('team')
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({ summary: "Get current user's team tasks" })
  @ApiOkResponse({ description: 'Team tasks' })
  async findTeam(
    @Query() queryDto: ListTasksQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.findTeam(queryDto, req.user);
  }

  @Get('overdue')
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({ summary: 'Get open overdue tasks' })
  @ApiOkResponse({ description: 'Overdue tasks' })
  async findOverdue(
    @Query() queryDto: PaginationQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.findOverdue(req.user, queryDto);
  }

  @Get('upcoming')
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({ summary: 'Get tasks due in the next 7 days' })
  @ApiOkResponse({ description: 'Upcoming tasks' })
  async findUpcoming(
    @Query() queryDto: PaginationQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.findUpcoming(req.user, queryDto);
  }

  @Get('calendar')
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({
    summary: 'Get calendar tasks within a date range (max 90 days)',
  })
  @ApiOkResponse({ description: 'Calendar tasks list' })
  async findCalendar(
    @Query() queryDto: TaskCalendarQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.findCalendar(queryDto, req.user);
  }

  @Get('summary')
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({ summary: 'Get aggregate task metrics and completion rate' })
  @ApiOkResponse({ description: 'Task metrics summary' })
  async getSummary(@Req() req: AuthenticatedRequest) {
    return this.tasksService.getSummary(req.user);
  }

  @Get('reminders/due')
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({ summary: 'Poll due in-app reminders for current user' })
  @ApiOkResponse({ description: 'Due reminders' })
  async findDueReminders(@Req() req: AuthenticatedRequest) {
    return this.tasksService.findDueReminders(req.user);
  }

  @Post('bulk-assign')
  @RequirePermissions(PermissionKeys.TASKS_ASSIGN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Bulk reassign tasks (max 50) in O(1) queries' })
  @ApiOkResponse({ description: 'Tasks reassigned successfully' })
  async bulkAssign(
    @Body() dto: BulkAssignTasksDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.bulkAssign(dto, req.user);
  }

  @Get('department')
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({ summary: 'Get sales department tasks within caller scope' })
  @ApiOkResponse({ description: 'Department tasks' })
  async findDepartment(
    @Query() queryDto: ListTasksQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.findDepartment(queryDto, req.user);
  }

  @Get('assignable-users')
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({
    summary: 'Get scoped active users eligible for task assignment',
  })
  async getAssignableUsers(@Req() req: AuthenticatedRequest) {
    return this.tasksService.getAssignableUsers(req.user);
  }

  @Get('analytics/productivity')
  @RequirePermissions(
    PermissionKeys.TASKS_VIEW,
    PermissionKeys.DEALS_VIEW,
    PermissionKeys.ACTIVITIES_VIEW,
  )
  @ApiOperation({
    summary:
      'Get role-scoped team & department task/activity productivity metrics',
  })
  async getProductivityDashboard(@Req() req: AuthenticatedRequest) {
    return this.tasksService.getProductivityDashboard(req.user);
  }

  @Get('export/csv')
  @RequirePermissions(PermissionKeys.TASKS_EXPORT)
  @ApiOperation({ summary: 'Export scoped tasks as formula-safe CSV' })
  async exportTasksCsv(
    @Query() queryDto: ListTasksQueryDto,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ) {
    await this.tasksService.exportTasksCsv(queryDto, req.user, res);
  }

  // ── Templates ─────────────────────────────────────────────────────────────

  @Get('templates')
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({ summary: 'List available CRM task templates' })
  async listTemplates(
    @Query('includeInactive') includeInactive: string | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    if (!this.taskCollaborationService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Task template service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.taskCollaborationService.listTemplates(
      req.user,
      includeInactive === 'true',
    );
  }

  @Post('templates')
  @RequirePermissions(PermissionKeys.TASKS_CREATE)
  @ApiOperation({ summary: 'Create reusable CRM task template' })
  async createTemplate(
    @Body() dto: CreateTaskTemplateDto,
    @Req() req: AuthenticatedRequest,
  ) {
    if (!this.taskCollaborationService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Task template service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.taskCollaborationService.createTemplate(dto, req.user);
  }

  @Patch('templates/:id')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Update task template' })
  async updateTemplate(
    @Param('id') id: string,
    @Body() dto: UpdateTaskTemplateDto,
    @Req() req: AuthenticatedRequest,
  ) {
    if (!this.taskCollaborationService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Task template service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.taskCollaborationService.updateTemplate(id, dto, req.user);
  }

  @Delete('templates/:id')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Delete task template' })
  async deleteTemplate(
    @Param('id') id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    if (!this.taskCollaborationService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Task template service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.taskCollaborationService.deleteTemplate(id, req.user);
  }

  // ── Notifications & Preferences ───────────────────────────────────────────

  @Get('notifications')
  @RequireAnyPermission(...NOTIFICATION_ACCESS_PERMISSIONS)
  @ApiOperation({
    summary: 'Get current user activity & reminder notifications',
  })
  async listNotifications(
    @Query('limit') limit: string | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    if (!this.taskAutomationService) {
      return { unreadCount: 0, items: [] };
    }
    const parsedLimit = limit ? Number(limit) : 30;
    return this.taskAutomationService.listMyNotifications(
      req.user,
      Number.isFinite(parsedLimit) ? parsedLimit : 30,
    );
  }

  @Patch('notifications/read-all')
  @RequireAnyPermission(...NOTIFICATION_ACCESS_PERMISSIONS)
  @ApiOperation({ summary: 'Mark all notifications as read' })
  async markAllNotificationsRead(@Req() req: AuthenticatedRequest) {
    if (!this.taskAutomationService) return { updatedCount: 0 };
    return this.taskAutomationService.markAllNotificationsRead(req.user);
  }

  @Patch('notifications/:id/read')
  @RequireAnyPermission(...NOTIFICATION_ACCESS_PERMISSIONS)
  @ApiOperation({ summary: 'Mark single notification read' })
  async markNotificationRead(
    @Param('id') id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    if (!this.taskAutomationService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Notification service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.taskAutomationService.markNotificationRead(id, req.user);
  }

  @Patch('notifications/:id/dismiss')
  @RequireAnyPermission(...NOTIFICATION_ACCESS_PERMISSIONS)
  @ApiOperation({ summary: 'Dismiss notification' })
  async dismissNotification(
    @Param('id') id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    if (!this.taskAutomationService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Notification service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.taskAutomationService.dismissNotification(id, req.user);
  }

  @Get('notification-preferences')
  @RequireAnyPermission(...NOTIFICATION_ACCESS_PERMISSIONS)
  @ApiOperation({ summary: 'Get caller reminder notification preferences' })
  async getNotificationPreferences(@Req() req: AuthenticatedRequest) {
    if (!this.taskAutomationService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Notification preference service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.taskAutomationService.getNotificationPreferences(req.user);
  }

  @Patch('notification-preferences')
  @RequireAnyPermission(...NOTIFICATION_ACCESS_PERMISSIONS)
  @ApiOperation({ summary: 'Update caller reminder notification preferences' })
  async updateNotificationPreferences(
    @Body() dto: UpdateNotificationPreferenceDto,
    @Req() req: AuthenticatedRequest,
  ) {
    if (!this.taskAutomationService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Notification preference service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.taskAutomationService.updateNotificationPreferences(
      dto,
      req.user,
    );
  }

  // ── Workflow Automation Rules ─────────────────────────────────────────────

  @Get('workflow-rules')
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({
    summary: 'List CRM task & activity workflow automation rules',
  })
  async listWorkflowRules(@Req() req: AuthenticatedRequest) {
    if (!this.taskAutomationService) return [];
    return this.taskAutomationService.listWorkflowRules(req.user);
  }

  @Post('workflow-rules')
  @RequirePermissions(PermissionKeys.TASKS_MANAGE)
  @ApiOperation({
    summary: 'Create CRM workflow automation rule (Super Admin / Sales Head)',
  })
  async createWorkflowRule(
    @Body() dto: CreateWorkflowRuleDto,
    @Req() req: AuthenticatedRequest,
  ) {
    if (!this.taskAutomationService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Workflow automation service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.taskAutomationService.createWorkflowRule(dto, req.user);
  }

  @Post('workflow-rules/run-cron')
  @RequirePermissions(PermissionKeys.TASKS_MANAGE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Manually trigger durable reminder & escalation scheduler pass',
  })
  async runReminderAndEscalationNow() {
    if (!this.taskAutomationService) {
      return { remindersProcessed: 0, escalationsTriggered: 0 };
    }
    return this.taskAutomationService.handleDurableReminderAndEscalationRun();
  }

  @Patch('workflow-rules/:id')
  @RequirePermissions(PermissionKeys.TASKS_MANAGE)
  @ApiOperation({ summary: 'Update CRM workflow automation rule' })
  async updateWorkflowRule(
    @Param('id') id: string,
    @Body() dto: UpdateWorkflowRuleDto,
    @Req() req: AuthenticatedRequest,
  ) {
    if (!this.taskAutomationService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Workflow automation service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return this.taskAutomationService.updateWorkflowRule(id, dto, req.user);
  }

  // =========================================================================
  // 3. Dynamic Routes (@Get(':id'), @Patch(':id'), @Delete(':id'))
  // =========================================================================

  @Get(':id')
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({ summary: 'Get task by ID' })
  @ApiParam({ name: 'id', description: 'Task ID' })
  @ApiOkResponse({ description: 'Task details' })
  async findById(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.tasksService.findById(id, req.user);
  }

  @Patch(':id')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Update task details (omits assignedTo & status)' })
  @ApiParam({ name: 'id', description: 'Task ID' })
  @ApiOkResponse({ description: 'Updated task' })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateTaskDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.update(id, dto, req.user);
  }

  @Patch(':id/status')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'State machine status transition' })
  @ApiParam({ name: 'id', description: 'Task ID' })
  @ApiOkResponse({ description: 'Task status updated' })
  async changeStatus(
    @Param('id') id: string,
    @Body() dto: ChangeTaskStatusDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.changeStatus(id, dto, req.user);
  }

  @Patch(':id/assign')
  @RequirePermissions(PermissionKeys.TASKS_ASSIGN)
  @ApiOperation({ summary: 'Reassign task and sync teamId' })
  @ApiParam({ name: 'id', description: 'Task ID' })
  @ApiOkResponse({ description: 'Task reassigned' })
  async assign(
    @Param('id') id: string,
    @Body() dto: AssignTaskDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.assign(id, dto, req.user);
  }

  @Patch(':id/complete')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Mark task as completed' })
  @ApiParam({ name: 'id', description: 'Task ID' })
  @ApiOkResponse({ description: 'Task completed' })
  async complete(
    @Param('id') id: string,
    @Req() req: AuthenticatedRequest,
    @Body() dto?: CompleteTaskDto,
  ) {
    return dto && Object.keys(dto).length > 0
      ? this.tasksService.complete(id, req.user, dto)
      : this.tasksService.complete(id, req.user);
  }

  @Post(':id/checklist')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Add checklist item to task' })
  async addChecklistItem(
    @Param('id') id: string,
    @Body() dto: ChecklistItemInputDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.addChecklistItem(id, dto, req.user);
  }

  @Patch(':id/checklist/:itemId')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Toggle checklist item completion' })
  async toggleChecklistItem(
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Body() dto: ToggleChecklistItemDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.toggleChecklistItem(id, itemId, dto, req.user);
  }

  @Delete(':id/checklist/:itemId')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Remove checklist item from task' })
  async removeChecklistItem(
    @Param('id') id: string,
    @Param('itemId') itemId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.removeChecklistItem(id, itemId, req.user);
  }

  @Post(':id/comments')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Add comment / note on task' })
  async addComment(
    @Param('id') id: string,
    @Body() dto: AddTaskCommentDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.addComment(id, dto, req.user);
  }

  @Delete(':id/comments/:commentId')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Delete task comment' })
  async removeComment(
    @Param('id') id: string,
    @Param('commentId') commentId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.removeComment(id, commentId, req.user);
  }

  @Post(':id/attachments')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Attach file reference to task' })
  async addAttachment(
    @Param('id') id: string,
    @Body() dto: AddTaskAttachmentDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.addAttachment(id, dto, req.user);
  }

  @Delete(':id/attachments/:attachmentId')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Remove file reference from task' })
  async removeAttachment(
    @Param('id') id: string,
    @Param('attachmentId') attachmentId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.removeAttachment(id, attachmentId, req.user);
  }

  @Patch(':id/followers')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Update task followers / watchers' })
  async updateFollowers(
    @Param('id') id: string,
    @Body() dto: UpdateTaskFollowersDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.updateFollowers(id, dto, req.user);
  }

  @Patch(':id/dependencies')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Update cycle-safe task dependencies' })
  async updateDependencies(
    @Param('id') id: string,
    @Body() dto: UpdateTaskDependenciesDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.updateDependencies(id, dto, req.user);
  }

  @Get(':id/subtasks')
  @RequirePermissions(PermissionKeys.TASKS_VIEW)
  @ApiOperation({ summary: 'List subtasks for a parent task' })
  async listSubtasks(
    @Param('id') id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.listSubtasks(id, req.user);
  }

  @Patch(':id/cancel')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({ summary: 'Cancel task with mandatory reason' })
  @ApiParam({ name: 'id', description: 'Task ID' })
  @ApiOkResponse({ description: 'Task cancelled' })
  async cancel(
    @Param('id') id: string,
    @Body() dto: CancelTaskDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.cancel(id, dto, req.user);
  }

  @Patch(':id/snooze')
  @RequirePermissions(PermissionKeys.TASKS_EDIT)
  @ApiOperation({
    summary: 'Snooze task reminder timing without changing status',
  })
  @ApiParam({ name: 'id', description: 'Task ID' })
  @ApiOkResponse({ description: 'Task reminder snoozed' })
  async snooze(
    @Param('id') id: string,
    @Body() dto: SnoozeTaskDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.tasksService.snooze(id, dto, req.user);
  }

  @Delete(':id')
  @RequirePermissions(PermissionKeys.TASKS_DELETE)
  @ApiOperation({ summary: 'Soft delete task' })
  @ApiParam({ name: 'id', description: 'Task ID' })
  @ApiOkResponse({ description: 'Task soft deleted' })
  async delete(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.tasksService.delete(id, req.user);
  }
}
