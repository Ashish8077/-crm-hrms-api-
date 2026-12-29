import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { RedisModule } from '../../common/redis/redis.module';
import { SalesQuota, SalesQuotaSchema } from './schemas/sales-quota.schema';
import { SalesQuotaRepository } from './repositories/sales-quota.repository';
import { Lead, LeadSchema } from '../leads/schemas/lead.schema';
import { Deal, DealSchema } from '../deals/schemas/deal.schema';
import {
  CrmActivity,
  CrmActivitySchema,
} from '../../common/schemas/crm-activity.schema';
import { Task, TaskSchema } from '../tasks/schemas/task.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Employee, EmployeeSchema } from '../employees/schemas/employee.schema';
import { Role, RoleSchema } from '../roles/schemas/role.schema';
import {
  Quotation,
  QuotationSchema,
} from '../quotations/schemas/quotation.schema';
import { Company, CompanySchema } from '../companies/schemas/company.schema';
import { Contact, ContactSchema } from '../contacts/schemas/contact.schema';
import { Product, ProductSchema } from '../products/schemas/product.schema';
import {
  ProductCategory,
  ProductCategorySchema,
} from '../products/schemas/product-category.schema';
import {
  DiscountApproval,
  DiscountApprovalSchema,
} from '../products/schemas/discount-approval.schema';
import {
  Permission,
  PermissionSchema,
} from '../permissions/schemas/permission.schema';
import { DashboardCoreModule } from './dashboard-core.module';
import { LeadAnalyticsService } from './services/lead-analytics.service';
import { DealAnalyticsService } from './services/deal-analytics.service';
import { ActivityAnalyticsService } from './services/activity-analytics.service';
import { ContactCompanyAnalyticsService } from './services/contact-company-analytics.service';
import { SalesDashboardAnalyticsService } from './services/sales-dashboard-analytics.service';
import { ProductAnalyticsService } from './services/product-analytics.service';
import { QuotaService } from './services/quota.service';
import { ExportService } from './services/export.service';
import { DashboardService } from './dashboard.service';
import { DashboardController } from './dashboard.controller';
import { EmployeeDashboardController } from './controllers/employee-dashboard.controller';
import { EmployeeDashboardService } from './services/employee-dashboard.service';
import { HrDashboardController } from './controllers/hr-dashboard.controller';
import { ManagerDashboardController } from './controllers/manager-dashboard.controller';
import { HrDashboardService } from './services/hr-dashboard.service';
import { ManagerDashboardService } from './services/manager-dashboard.service';
import { EmployeesModule } from '../employees/employees.module';
import { EmployeeSalariesModule } from '../employee-salaries/employee-salaries.module';
import { AttendanceModule } from '../attendance/attendance.module';
import { LeavesModule } from '../leaves/leaves.module';
import { ExpensesModule } from '../expenses/expenses.module';
import { PayslipsModule } from '../payslips/payslips.module';
import { PayrollPeriodsModule } from '../payroll-periods/payroll-periods.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { DepartmentsModule } from '../departments/departments.module';
import { DesignationsModule } from '../designations/designations.module';
import { BranchesModule } from '../branches/branches.module';
import { TeamsModule } from '../teams/teams.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SalesQuota.name, schema: SalesQuotaSchema },
      { name: Lead.name, schema: LeadSchema },
      { name: Deal.name, schema: DealSchema },
      { name: CrmActivity.name, schema: CrmActivitySchema },
      { name: Task.name, schema: TaskSchema },
      { name: User.name, schema: UserSchema },
      { name: Employee.name, schema: EmployeeSchema },
      { name: Role.name, schema: RoleSchema },
      { name: Quotation.name, schema: QuotationSchema },
      { name: Company.name, schema: CompanySchema },
      { name: Contact.name, schema: ContactSchema },
      { name: Product.name, schema: ProductSchema },
      { name: ProductCategory.name, schema: ProductCategorySchema },
      { name: DiscountApproval.name, schema: DiscountApprovalSchema },
      { name: Permission.name, schema: PermissionSchema },
    ]),
    RedisModule,
    DashboardCoreModule,
    forwardRef(() => EmployeesModule),
    EmployeeSalariesModule,
    AttendanceModule,
    LeavesModule,
    ExpensesModule,
    PayslipsModule,
    PayrollPeriodsModule,
    AuthorizationModule,
    AuditLogsModule,
    DepartmentsModule,
    DesignationsModule,
    forwardRef(() => BranchesModule),
    forwardRef(() => TeamsModule),
  ],
  controllers: [
    DashboardController,
    EmployeeDashboardController,
    HrDashboardController,
    ManagerDashboardController,
  ],
  providers: [
    SalesQuotaRepository,
    LeadAnalyticsService,
    DealAnalyticsService,
    ActivityAnalyticsService,
    ContactCompanyAnalyticsService,
    SalesDashboardAnalyticsService,
    ProductAnalyticsService,
    QuotaService,
    ExportService,
    DashboardService,
    EmployeeDashboardService,
    HrDashboardService,
    ManagerDashboardService,
  ],
  exports: [
    DashboardService,
    DashboardCoreModule,
    ProductAnalyticsService,
    EmployeeDashboardService,
    HrDashboardService,
    ManagerDashboardService,
  ],
})
export class DashboardModule {}
