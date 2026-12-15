/* eslint-disable @typescript-eslint/unbound-method */
import { Test, TestingModule } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Response } from 'express';
import { TasksService } from '../tasks.service';
import { TaskRepository } from '../repositories/task.repository';
import { TaskCollaborationService } from '../services/task-collaboration.service';
import { TaskAutomationService } from '../services/task-automation.service';
import { ActivitiesService } from '../../activities/activities.service';
import { CrmActivityRepository } from '../../../common/repositories/crm-activity.repository';
import {
  ActivityEntityType,
  ActivityType,
} from '../../../common/schemas/crm-activity.schema';
import { DataScopeService } from '../../dashboard/services/data-scope.service';
import { DataScope } from '../../dashboard/types/data-scope.types';
import { EmployeeRepository } from '../../employees/repositories/employee.repository';
import { UserRepository } from '../../users/repositories/user.repository';
import { UserStatus } from '../../users/constants/user-status.constant';
import { RoleRepository } from '../../roles/repositories/role.repository';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { LeadRepository } from '../../leads/repositories/lead.repository';
import { ContactRepository } from '../../contacts/repositories/contact.repository';
import { CompanyRepository } from '../../companies/repositories/company.repository';
import { DealRepository } from '../../deals/repositories/deal.repository';
import { AppError } from '../../../common/errors/app-error';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { AuthorizationService } from '../../authorization/authorization.service';
import { TaskStatus } from '../constants/task-status.constant';
import { TaskPriority } from '../constants/task-priority.constant';
import {
  RecurrenceEndType,
  RecurrenceFrequency,
  TaskType,
} from '../constants/task.constant';
import { TaskLean, TaskRelatedEntityType } from '../schemas/task.schema';
import { TaskTemplate } from '../schemas/task-template.schema';
import {
  ActivityWorkflowRule,
  EscalationTargetRole,
  WorkflowTriggerEvent,
} from '../schemas/activity-workflow-rule.schema';
import { ActivityNotification } from '../schemas/activity-notification.schema';
import { NotificationPreference } from '../schemas/notification-preference.schema';

describe('Module 5.8 Enterprise RBAC, DataScope IDOR Prevention & Automation Suite', () => {
  const exec1Id = new Types.ObjectId();
  const exec2Id = new Types.ObjectId();
  const managerId = new Types.ObjectId();
  const team1Id = new Types.ObjectId();
  const leadId = new Types.ObjectId();
  const dealId = new Types.ObjectId();
  const taskId = new Types.ObjectId();
  const taskBId = new Types.ObjectId();
  const ruleId = new Types.ObjectId();

  const exec1User: AuthenticatedUser = {
    userId: exec1Id,
    sessionId: new Types.ObjectId(),
    roleIds: [new Types.ObjectId()],
  };
  const managerUser: AuthenticatedUser = {
    userId: managerId,
    sessionId: new Types.ObjectId(),
    roleIds: [new Types.ObjectId()],
  };

  const buildScope = (
    userId: Types.ObjectId,
    scopeLevel: DataScope['scopeLevel'],
    ownerIds: Types.ObjectId[],
  ): DataScope => ({
    scopeLevel,
    ownerIds,
    callerUserId: userId,
    canViewFinancial: true,
    canAccessHRData: false,
  });

  const mockSession = {
    startTransaction: jest.fn(),
    commitTransaction: jest.fn().mockResolvedValue(undefined),
    abortTransaction: jest.fn().mockResolvedValue(undefined),
    endSession: jest.fn().mockResolvedValue(undefined),
  };

  describe('Security & DataScope Isolation (TasksService + ActivitiesService)', () => {
    let tasksService: TasksService;
    let activitiesService: ActivitiesService;
    let taskRepository: jest.Mocked<TaskRepository>;
    let crmActivityRepository: jest.Mocked<CrmActivityRepository>;
    let dataScopeService: jest.Mocked<DataScopeService>;
    let userRepository: jest.Mocked<UserRepository>;
    let roleRepository: jest.Mocked<RoleRepository>;
    let dealRepository: jest.Mocked<DealRepository>;
    let leadRepository: jest.Mocked<LeadRepository>;

    let authorizationService: jest.Mocked<AuthorizationService>;

    beforeEach(async () => {
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          TasksService,
          ActivitiesService,
          {
            provide: getConnectionToken(),
            useValue: {
              startSession: jest.fn().mockResolvedValue(mockSession),
            },
          },
          {
            provide: TaskRepository,
            useValue: {
              create: jest.fn(),
              findById: jest.fn(),
              findAll: jest.fn().mockResolvedValue({
                data: [],
                meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
              }),
              findCalendar: jest.fn().mockResolvedValue([]),
              findAllForExport: jest.fn().mockResolvedValue([]),
              findAccessibleByIds: jest.fn().mockResolvedValue([]),
              bulkUpdateAssignee: jest.fn().mockResolvedValue(0),
              updateById: jest.fn(),
              atomicStatusTransition: jest.fn(),
              findDependencyGraphIds: jest.fn(),
              getSummary: jest.fn().mockResolvedValue({
                total: 0,
                byStatus: {},
                byPriority: {},
                completionRate: 0,
                overdueCount: 0,
              }),
            },
          },
          {
            provide: CrmActivityRepository,
            useValue: {
              create: jest.fn(),
              findById: jest.fn(),
              findAll: jest.fn().mockResolvedValue({
                data: [],
                meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
              }),
              findCalendar: jest.fn().mockResolvedValue([]),
              findAllForExport: jest.fn().mockResolvedValue([]),
              findMeetingConflicts: jest.fn().mockResolvedValue([]),
              findPendingFollowUps: jest.fn().mockResolvedValue([]),
              updateById: jest.fn(),
              softDelete: jest.fn(),
            },
          },
          {
            provide: DataScopeService,
            useValue: {
              resolveCallerDataScope: jest.fn(),
              resolveScopedAssigneeSummaries: jest.fn().mockResolvedValue([]),
            },
          },
          {
            provide: EmployeeRepository,
            useValue: {
              findByUserId: jest.fn().mockResolvedValue({ teamId: team1Id }),
              findAllByUserIds: jest.fn().mockResolvedValue([]),
            },
          },
          {
            provide: UserRepository,
            useValue: {
              findById: jest.fn().mockResolvedValue({
                _id: exec2Id,
                email: 'exec2@smpl.com',
                status: UserStatus.ACTIVE,
                roleIds: [],
              }),
            },
          },
          {
            provide: RoleRepository,
            useValue: {
              findActiveByIds: jest.fn().mockResolvedValue([]),
            },
          },
          {
            provide: AuditLogsService,
            useValue: {
              createAuditLog: jest.fn().mockResolvedValue(undefined),
            },
          },
          {
            provide: LeadRepository,
            useValue: { findById: jest.fn() },
          },
          {
            provide: ContactRepository,
            useValue: { findById: jest.fn() },
          },
          {
            provide: CompanyRepository,
            useValue: { findById: jest.fn() },
          },
          {
            provide: DealRepository,
            useValue: {
              findById: jest.fn(),
              touchLastActivity: jest.fn().mockResolvedValue(undefined),
            },
          },
          {
            provide: AuthorizationService,
            useValue: {
              hasPermissions: jest.fn().mockResolvedValue(true),
            },
          },
        ],
      }).compile();

      tasksService = module.get(TasksService);
      activitiesService = module.get(ActivitiesService);
      taskRepository = module.get(TaskRepository);
      crmActivityRepository = module.get(CrmActivityRepository);
      dataScopeService = module.get(DataScopeService);
      userRepository = module.get(UserRepository);
      roleRepository = module.get(RoleRepository);
      dealRepository = module.get(DealRepository);
      leadRepository = module.get(LeadRepository);
      authorizationService = module.get(AuthorizationService);
    });

    it('TasksService.findAll combines accessFilter and search via $and (prevents $or IDOR overwrite)', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue(
        buildScope(exec1Id, 'SELF', [exec1Id]),
      );

      await tasksService.findAll(
        { search: 'proposal', assignedTo: exec2Id.toString() },
        exec1User,
      );

      const passedFilter = taskRepository.findAll.mock.calls[0][0] as {
        $and?: Array<Record<string, unknown>>;
      };
      expect(Array.isArray(passedFilter.$and)).toBe(true);
      expect(passedFilter.$and!.length).toBeGreaterThanOrEqual(2);
      const accessClause = passedFilter.$and![0] as { $or?: unknown[] };
      expect(Array.isArray(accessClause.$or)).toBe(true);
    });

    it('TasksService.create rejects Sales Executive assigning task to another user (403)', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue(
        buildScope(exec1Id, 'SELF', [exec1Id]),
      );

      await expect(
        tasksService.create(
          {
            title: 'Out of scope assignment',
            assignedTo: exec2Id.toString(),
            dueDate: new Date().toISOString(),
          },
          exec1User,
        ),
      ).rejects.toThrow(AppError);
    });

    it('TasksService.create rejects linking a Deal outside caller DataScope (403)', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue(
        buildScope(exec1Id, 'SELF', [exec1Id]),
      );
      dealRepository.findById.mockResolvedValue({
        _id: dealId,
        ownerId: exec2Id,
      } as never);

      await expect(
        tasksService.create(
          {
            title: 'Access unauthorized deal',
            assignedTo: exec1Id.toString(),
            dueDate: new Date().toISOString(),
            relatedToType: TaskRelatedEntityType.DEAL,
            relatedToId: dealId.toString(),
          },
          exec1User,
        ),
      ).rejects.toThrow(AppError);
    });

    it('TasksService.assign rejects Sales Manager assigning outside team scope (403)', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue(
        buildScope(managerId, 'TEAM', [managerId, exec1Id]),
      );
      roleRepository.findActiveByIds.mockResolvedValue([
        { key: 'sales-manager' },
      ] as never);
      taskRepository.findById.mockResolvedValue({
        _id: taskId,
        title: 'Team Task',
        status: TaskStatus.PENDING,
        priority: TaskPriority.HIGH,
        assignedTo: exec1Id,
        createdBy: managerId,
        teamId: team1Id,
        dueDate: new Date(),
        isReminderSent: false,
        tags: [],
        deletedAt: null,
        deletedBy: null,
      });

      await expect(
        tasksService.assign(
          taskId.toString(),
          { assignedTo: exec2Id.toString() },
          managerUser,
        ),
      ).rejects.toThrow(AppError);
    });

    it('ActivitiesService.findAll & findCalendar compose performedBy with $and (prevents IDOR)', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue(
        buildScope(exec1Id, 'SELF', [exec1Id]),
      );

      await activitiesService.findAll(
        { performedBy: exec2Id.toString(), search: 'discovery' },
        exec1User,
      );

      const listFilter = crmActivityRepository.findAll.mock.calls[0][0] as {
        $and?: Array<Record<string, unknown>>;
      };
      expect(Array.isArray(listFilter.$and)).toBe(true);
      expect(listFilter.$and![0]).toEqual({ performedBy: { $in: [exec1Id] } });

      await activitiesService.findCalendar(
        {
          startDate: '2026-11-01T00:00:00.000Z',
          endDate: '2026-11-10T00:00:00.000Z',
          performedBy: exec2Id.toString(),
        },
        exec1User,
      );

      const calFilter = crmActivityRepository.findCalendar.mock.calls[0][0] as {
        $and?: Array<Record<string, unknown>>;
      };
      expect(Array.isArray(calFilter.$and)).toBe(true);
      expect(calFilter.$and![0]).toEqual({ performedBy: { $in: [exec1Id] } });
    });

    it('ActivitiesService.logActivity rejects logging on a Lead outside caller DataScope (403)', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue(
        buildScope(exec1Id, 'SELF', [exec1Id]),
      );
      userRepository.findById.mockResolvedValue({
        _id: exec1Id,
        roleIds: [new Types.ObjectId()],
      } as never);
      leadRepository.findById.mockResolvedValue({
        _id: leadId,
        ownerId: exec2Id,
      } as never);

      await expect(
        activitiesService.logActivity(
          {
            entityType: ActivityEntityType.LEAD,
            entityId: leadId.toString(),
            type: ActivityType.CALL,
            subject: 'Unauthorized call log',
          },
          exec1Id,
        ),
      ).rejects.toThrow(AppError);
    });

    it('TasksService.exportTasksCsv neutralizes spreadsheet formula injection', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue(
        buildScope(exec1Id, 'SELF', [exec1Id]),
      );
      taskRepository.findAllForExport.mockResolvedValue([
        {
          _id: taskId,
          title: '=CMD("calc")',
          description: '+SUM(A1:A2)',
          status: TaskStatus.PENDING,
          priority: TaskPriority.HIGH,
          createdBy: exec1Id,
          assignedTo: exec1Id,
          dueDate: new Date('2026-12-01T10:00:00.000Z'),
          isReminderSent: false,
          tags: ['urgent'],
          deletedAt: null,
          deletedBy: null,
        },
      ]);

      const headers: Record<string, string> = {};
      let sentBody = '';
      const mockRes = {
        setHeader: jest.fn((k: string, v: string) => {
          headers[k] = v;
        }),
        send: jest.fn((body: string) => {
          sentBody = body;
        }),
      } as unknown as Response;

      await tasksService.exportTasksCsv({}, exec1User, mockRes);

      expect(headers['Content-Type']).toContain('text/csv');
      expect(sentBody).toContain(`"'=CMD(""calc"")"`);
    });

    it('P0 Security: blocks qa-lead custom role from managing team tasks & blocks followerIds/dependsOnTaskIds out-of-scope', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue(
        buildScope(exec1Id, 'SELF', [exec1Id]),
      );
      roleRepository.findActiveByIds.mockResolvedValue([
        { key: 'qa-lead' },
      ] as never);

      taskRepository.findById.mockResolvedValue({
        _id: taskBId,
        title: 'Teammate task',
        assignedTo: exec2Id,
        createdBy: exec2Id,
        teamId: team1Id,
        status: TaskStatus.PENDING,
        priority: TaskPriority.HIGH,
        dueDate: new Date(),
        isReminderSent: false,
        tags: [],
        deletedAt: null,
        deletedBy: null,
      });

      await expect(
        tasksService.findById(taskBId.toString(), exec1User),
      ).rejects.toMatchObject({ statusCode: 403 });

      await expect(
        tasksService.create(
          {
            title: 'Sneak follower',
            assignedTo: exec1Id.toString(),
            dueDate: new Date().toISOString(),
            followerIds: [exec2Id.toString()],
          },
          exec1User,
        ),
      ).rejects.toMatchObject({ statusCode: 403 });

      await expect(
        tasksService.create(
          {
            title: 'Sneak dependency',
            assignedTo: exec1Id.toString(),
            dueDate: new Date().toISOString(),
            dependsOnTaskIds: [taskBId.toString()],
          },
          exec1User,
        ),
      ).rejects.toMatchObject({ statusCode: 403 });
    });

    it('P0 Security: fail-closes parent entity with null owner and blocks unauthorized TASKS_CREATE/TASKS_ASSIGN in recordOutcome', async () => {
      dataScopeService.resolveCallerDataScope.mockResolvedValue(
        buildScope(exec1Id, 'SELF', [exec1Id]),
      );
      leadRepository.findById.mockResolvedValue({
        _id: leadId,
        ownerId: null,
        createdBy: null,
      } as never);

      await expect(
        activitiesService.logActivity(
          {
            entityType: ActivityEntityType.LEAD,
            entityId: leadId.toString(),
            type: ActivityType.CALL,
            subject: 'Null owner lead',
          },
          exec1User,
        ),
      ).rejects.toMatchObject({ statusCode: 403 });

      crmActivityRepository.findById.mockResolvedValue({
        _id: new Types.ObjectId(),
        entityType: ActivityEntityType.LEAD,
        entityId: leadId,
        performedBy: exec1Id,
        subject: 'Followup',
        deletedAt: null,
      } as never);
      authorizationService.hasPermissions.mockResolvedValueOnce(false);

      await expect(
        activitiesService.recordOutcome(
          new Types.ObjectId().toString(),
          {
            outcome: 'COMPLETED' as never,
            spawnFollowUpTask: true,
            followUpDueDate: new Date().toISOString(),
          },
          exec1User,
        ),
      ).rejects.toMatchObject({ statusCode: 403 });
    });
  });

  describe('Collaboration & Cycle-Safe Dependencies + Bounded Recurrence', () => {
    let collabService: TaskCollaborationService;
    let taskRepository: jest.Mocked<TaskRepository>;

    beforeEach(async () => {
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          TaskCollaborationService,
          {
            provide: getModelToken(TaskTemplate.name),
            useValue: {
              find: jest.fn().mockReturnValue({
                sort: jest.fn().mockReturnValue({
                  lean: jest.fn().mockReturnValue({
                    exec: jest.fn().mockResolvedValue([]),
                  }),
                }),
              }),
            },
          },
          {
            provide: TaskRepository,
            useValue: {
              findDependencyGraphIds: jest.fn(),
            },
          },
          {
            provide: EmployeeRepository,
            useValue: { findByUserId: jest.fn() },
          },
          {
            provide: AuditLogsService,
            useValue: { createAuditLog: jest.fn() },
          },
          {
            provide: DataScopeService,
            useValue: { resolveCallerDataScope: jest.fn() },
          },
        ],
      }).compile();

      collabService = module.get(TaskCollaborationService);
      taskRepository = module.get(TaskRepository);
    });

    it('rejects self-dependency and transitive circular dependency graphs', async () => {
      await expect(
        collabService.assertNoDependencyCycle(taskId, [taskId]),
      ).rejects.toThrow(AppError);

      taskRepository.findDependencyGraphIds.mockResolvedValue({
        _id: taskBId,
        dependsOnTaskIds: [taskId],
      });

      await expect(
        collabService.assertNoDependencyCycle(taskId, [taskBId]),
      ).rejects.toThrow('Circular task dependency detected');
    });

    it('computes next recurrence date cleanly and stops at maxOccurrences', () => {
      const baseDate = new Date('2026-11-01T10:00:00.000Z');
      const next = collabService.computeNextRecurrenceDueDate(baseDate, {
        enabled: true,
        frequency: RecurrenceFrequency.WEEKLY,
        interval: 1,
        endType: RecurrenceEndType.AFTER_OCCURRENCES,
        maxOccurrences: 3,
        occurrenceNumber: 2,
      });
      expect(next).not.toBeNull();
      expect(next!.nextOccurrence).toBe(3);
      expect(next!.nextDueDate.toISOString()).toBe('2026-11-08T10:00:00.000Z');

      const finished = collabService.computeNextRecurrenceDueDate(baseDate, {
        enabled: true,
        frequency: RecurrenceFrequency.WEEKLY,
        interval: 1,
        endType: RecurrenceEndType.AFTER_OCCURRENCES,
        maxOccurrences: 3,
        occurrenceNumber: 3,
      });
      expect(finished).toBeNull();
    });
  });

  describe('Durable Reminder Scheduler & Idempotent Workflow Automation', () => {
    let automationService: TaskAutomationService;
    let taskRepository: jest.Mocked<TaskRepository>;
    let mockNotificationModel: {
      create: jest.Mock;
      countDocuments: jest.Mock;
      find: jest.Mock;
    };
    let mockWorkflowRuleModel: {
      find: jest.Mock;
      countDocuments: jest.Mock;
      updateOne: jest.Mock;
    };

    beforeEach(async () => {
      mockNotificationModel = {
        create: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
        countDocuments: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
        find: jest.fn(),
      };
      mockWorkflowRuleModel = {
        countDocuments: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue(1) }),
        find: jest.fn(),
        updateOne: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
        }),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          TaskAutomationService,
          {
            provide: getModelToken(ActivityWorkflowRule.name),
            useValue: mockWorkflowRuleModel,
          },
          {
            provide: getModelToken(ActivityNotification.name),
            useValue: mockNotificationModel,
          },
          {
            provide: getModelToken(NotificationPreference.name),
            useValue: {
              findOne: jest.fn().mockReturnValue({
                lean: jest.fn().mockReturnValue({
                  exec: jest.fn().mockResolvedValue({
                    inAppEnabled: true,
                    emailEnabled: true,
                  }),
                }),
              }),
            },
          },
          {
            provide: TaskRepository,
            useValue: {
              claimNextDueReminder: jest.fn(),
              updateById: jest.fn().mockResolvedValue({ _id: taskId }),
              findUnescalatedOverdueTasks: jest.fn().mockResolvedValue([]),
              findByWorkflowTriggerKey: jest.fn(),
              create: jest.fn(),
            },
          },
          {
            provide: EmployeeRepository,
            useValue: {
              findByUserId: jest.fn().mockResolvedValue({ teamId: team1Id }),
              findById: jest.fn(),
            },
          },
          {
            provide: UserRepository,
            useValue: { findByRoleIds: jest.fn().mockResolvedValue([]) },
          },
          {
            provide: RoleRepository,
            useValue: { findByKey: jest.fn().mockResolvedValue(null) },
          },
          {
            provide: AuditLogsService,
            useValue: {
              createAuditLog: jest.fn().mockResolvedValue(undefined),
            },
          },
          {
            provide: DataScopeService,
            useValue: { resolveCallerDataScope: jest.fn() },
          },
        ],
      }).compile();

      automationService = module.get(TaskAutomationService);
      taskRepository = module.get(TaskRepository);
    });

    it('processes due reminders atomically once with honest EMAIL provider status', async () => {
      taskRepository.claimNextDueReminder
        .mockResolvedValueOnce({
          _id: taskId,
          title: 'Call CFO',
          priority: TaskPriority.URGENT,
          assignedTo: exec1Id,
          dueDate: new Date('2026-12-01T10:00:00.000Z'),
          reminderAt: new Date('2026-12-01T09:45:00.000Z'),
          reminderChannels: ['IN_APP', 'EMAIL'],
          createdBy: exec1Id,
          status: TaskStatus.PENDING,
          isReminderSent: false,
          tags: [],
          deletedAt: null,
          deletedBy: null,
        })
        .mockResolvedValueOnce(null);

      const processed = await automationService.processDueTaskReminders();

      expect(processed).toBe(1);
      expect(mockNotificationModel.create).toHaveBeenCalledTimes(2);
      expect(mockNotificationModel.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          channel: 'IN_APP',
          status: 'DELIVERED',
        }),
      );
      expect(mockNotificationModel.create).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          channel: 'EMAIL',
          status: 'PROVIDER_NOT_CONFIGURED',
        }),
      );
      expect(taskRepository.updateById).toHaveBeenCalledWith(
        taskId,
        expect.objectContaining({ isReminderSent: true }),
      );
    });

    it('handleDealStageTransition executes idempotently for PROPOSAL_SENT without duplicates', async () => {
      mockWorkflowRuleModel.find.mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([
            {
              _id: ruleId,
              name: 'Proposal Follow-Up',
              triggerEvent: WorkflowTriggerEvent.DEAL_STAGE_PROPOSAL_SENT,
              isActive: true,
              conditions: { stageFilter: 'PROPOSAL_SENT', dueInDays: 2 },
              actionConfig: {
                taskTitleTemplate: 'Follow up on Proposal: {{dealTitle}}',
                taskType: TaskType.FOLLOW_UP,
                taskPriority: TaskPriority.HIGH,
                escalateToRole: EscalationTargetRole.MANAGER,
                notifyInApp: true,
              },
            },
          ]),
        }),
      });

      taskRepository.findByWorkflowTriggerKey
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ _id: taskId } as TaskLean);
      taskRepository.create.mockResolvedValue({
        _id: taskId,
        title: 'Follow up on Proposal: Acme SaaS Renewal',
      } as TaskLean);

      await automationService.handleDealStageTransition({
        dealId,
        dealTitle: 'Acme SaaS Renewal',
        ownerId: exec1Id,
        newStage: 'PROPOSAL_SENT',
        actorId: exec1Id,
      });

      // Second trigger on exact same deal + stage skips duplicate task creation
      await automationService.handleDealStageTransition({
        dealId,
        dealTitle: 'Acme SaaS Renewal',
        ownerId: exec1Id,
        newStage: 'PROPOSAL_SENT',
        actorId: exec1Id,
      });

      expect(taskRepository.create).toHaveBeenCalledTimes(1);
    });
  });
});
