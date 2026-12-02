import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Deal, DealSchema } from './schemas/deal.schema';
import {
  CrmActivity,
  CrmActivitySchema,
} from '../../common/schemas/crm-activity.schema';
import {
  Quotation,
  QuotationSchema,
} from '../quotations/schemas/quotation.schema';
import { Task, TaskSchema } from '../tasks/schemas/task.schema';
import { Lead, LeadSchema } from '../leads/schemas/lead.schema';
import { DealsController } from './deals.controller';
import { DealsService } from './deals.service';
import { DealRepository } from './repositories/deal.repository';
import { CrmActivityRepository } from '../../common/repositories/crm-activity.repository';
import { UsersModule } from '../users/users.module';
import { RolesModule } from '../roles/roles.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { CompaniesModule } from '../companies/companies.module';
import { ContactsModule } from '../contacts/contacts.module';
import { RedisModule } from '../../common/redis/redis.module';
import { StorageModule } from '../storage/storage.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { TasksModule } from '../tasks/tasks.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Deal.name, schema: DealSchema },
      { name: CrmActivity.name, schema: CrmActivitySchema },
      { name: Quotation.name, schema: QuotationSchema },
      { name: Task.name, schema: TaskSchema },
      { name: Lead.name, schema: LeadSchema },
    ]),
    UsersModule,
    RolesModule,
    AuditLogsModule,
    CompaniesModule,
    ContactsModule,
    RedisModule,
    StorageModule,
    DashboardModule,
    forwardRef(() => AuthorizationModule),
    forwardRef(() => TasksModule),
  ],
  controllers: [DealsController],
  providers: [DealsService, DealRepository, CrmActivityRepository],
  exports: [DealsService, DealRepository],
})
export class DealsModule {}
