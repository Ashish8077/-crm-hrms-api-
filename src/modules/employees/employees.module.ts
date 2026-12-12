import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { EmployeesService } from './employees.service';
import { EmployeeDocumentsService } from './employee-documents.service';
import { EmployeesController } from './employees.controller';
import { EmployeeRepository } from './repositories/employee.repository';
import { EmployeeStatusHistoryRepository } from './repositories/employee-status-history.repository';
import { EmployeeDocumentRepository } from './repositories/employee-document.repository';
import { InvitationTokenRepository } from './repositories/invitation-token.repository';
import { InvitationEmailService } from './services/invitation-email.service';
import { EmployeeOnboardingService } from './services/employee-onboarding.service';
import { HrmsAccessGuard } from './guards/hrms-access.guard';
import { Employee, EmployeeSchema } from './schemas/employee.schema';
import {
  EmployeeStatusHistory,
  EmployeeStatusHistorySchema,
} from './schemas/employee-status-history.schema';
import {
  EmployeeDocument,
  EmployeeDocumentSchema,
} from './schemas/employee-document.schema';
import {
  InvitationToken,
  InvitationTokenSchema,
} from './schemas/invitation-token.schema';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { DepartmentsModule } from '../departments/departments.module';
import { DesignationsModule } from '../designations/designations.module';
import { BranchesModule } from '../branches/branches.module';
import { TeamsModule } from '../teams/teams.module';
import { UsersModule } from '../users/users.module';
import { RolesModule } from '../roles/roles.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { StorageModule } from '../storage/storage.module';
import { PayrollPeriodsModule } from '../payroll-periods/payroll-periods.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Employee.name, schema: EmployeeSchema },
      { name: EmployeeStatusHistory.name, schema: EmployeeStatusHistorySchema },
      { name: EmployeeDocument.name, schema: EmployeeDocumentSchema },
      { name: InvitationToken.name, schema: InvitationTokenSchema },
    ]),
    AuditLogsModule,
    forwardRef(() => DepartmentsModule),
    forwardRef(() => DesignationsModule),
    forwardRef(() => BranchesModule),
    forwardRef(() => TeamsModule),
    forwardRef(() => UsersModule),
    RolesModule,
    PermissionsModule,
    forwardRef(() => AuthorizationModule),
    StorageModule,
    forwardRef(() => PayrollPeriodsModule),
  ],
  controllers: [EmployeesController],
  providers: [
    EmployeesService,
    EmployeeDocumentsService,
    EmployeeOnboardingService,
    EmployeeRepository,
    EmployeeStatusHistoryRepository,
    EmployeeDocumentRepository,
    InvitationTokenRepository,
    InvitationEmailService,
    HrmsAccessGuard,
  ],
  exports: [
    EmployeesService,
    EmployeeDocumentsService,
    EmployeeOnboardingService,
    EmployeeRepository,
    EmployeeStatusHistoryRepository,
    EmployeeDocumentRepository,
    InvitationTokenRepository,
    InvitationEmailService,
    HrmsAccessGuard,
  ],
})
export class EmployeesModule {}
