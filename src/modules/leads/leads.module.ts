import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Lead, LeadSchema } from './schemas/lead.schema';
import { Company, CompanySchema } from '../companies/schemas/company.schema';
import { Contact, ContactSchema } from '../contacts/schemas/contact.schema';
import { Deal, DealSchema } from '../deals/schemas/deal.schema';
import { LeadRepository } from './repositories/lead.repository';
import { LeadsService } from './leads.service';
import { LeadsController } from './leads.controller';
import { UsersModule } from '../users/users.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { AuthorizationModule } from '../authorization/authorization.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Lead.name, schema: LeadSchema },
      { name: Company.name, schema: CompanySchema },
      { name: Contact.name, schema: ContactSchema },
      { name: Deal.name, schema: DealSchema },
    ]),
    UsersModule,
    AuditLogsModule,
    DashboardModule,
    forwardRef(() => AuthorizationModule),
  ],
  controllers: [LeadsController],
  providers: [LeadsService, LeadRepository],
  exports: [LeadsService, LeadRepository],
})
export class LeadsModule {}
