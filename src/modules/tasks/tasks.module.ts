import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Task, TaskSchema } from './schemas/task.schema';
import {
  TaskTemplate,
  TaskTemplateSchema,
} from './schemas/task-template.schema';
import {
  ActivityWorkflowRule,
  ActivityWorkflowRuleSchema,
} from './schemas/activity-workflow-rule.schema';
import {
  ActivityNotification,
  ActivityNotificationSchema,
} from './schemas/activity-notification.schema';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from './schemas/notification-preference.schema';
import { Deal, DealSchema } from '../deals/schemas/deal.schema';
import {
  CrmActivity,
  CrmActivitySchema,
} from '../../common/schemas/crm-activity.schema';
import { RedisModule } from '../../common/redis/redis.module';
import { TasksController } from './tasks.controller';
import { TasksService } from './tasks.service';
import { TaskRepository } from './repositories/task.repository';
import { TaskCollaborationService } from './services/task-collaboration.service';
import { TaskAutomationService } from './services/task-automation.service';
import { CrmActivityRepository } from '../../common/repositories/crm-activity.repository';
import { UsersModule } from '../users/users.module';
import { RolesModule } from '../roles/roles.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { EmployeesModule } from '../employees/employees.module';
import { LeadsModule } from '../leads/leads.module';
import { ContactsModule } from '../contacts/contacts.module';
import { CompaniesModule } from '../companies/companies.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { DealsModule } from '../deals/deals.module';
import { AuthorizationModule } from '../authorization/authorization.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Task.name, schema: TaskSchema },
      { name: TaskTemplate.name, schema: TaskTemplateSchema },
      { name: ActivityWorkflowRule.name, schema: ActivityWorkflowRuleSchema },
      { name: ActivityNotification.name, schema: ActivityNotificationSchema },
      {
        name: NotificationPreference.name,
        schema: NotificationPreferenceSchema,
      },
      { name: CrmActivity.name, schema: CrmActivitySchema },
      { name: Deal.name, schema: DealSchema },
    ]),
    RedisModule,
    UsersModule,
    RolesModule,
    AuditLogsModule,
    EmployeesModule,
    LeadsModule,
    ContactsModule,
    CompaniesModule,
    forwardRef(() => DealsModule),
    forwardRef(() => AuthorizationModule),
    DashboardModule,
  ],
  controllers: [TasksController],
  providers: [
    TasksService,
    TaskRepository,
    CrmActivityRepository,
    TaskCollaborationService,
    TaskAutomationService,
  ],
  exports: [
    TasksService,
    TaskRepository,
    TaskCollaborationService,
    TaskAutomationService,
  ],
})
export class TasksModule {}
