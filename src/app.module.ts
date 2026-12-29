import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { envValidationSchema } from './config/env.validation';
import { HealthModule } from './health/health.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { RolesModule } from './modules/roles/roles.module';
import { PermissionsModule } from './modules/permissions/permissions.module';
import { AuditLogsModule } from './modules/audit-logs/audit-logs.module';
import { AuthorizationModule } from './modules/authorization/authorization.module';
import { DepartmentsModule } from './modules/departments/departments.module';
import { TeamsModule } from './modules/teams/teams.module';
import { DesignationsModule } from './modules/designations/designations.module';
import { BranchesModule } from './modules/branches/branches.module';
import { EmployeesModule } from './modules/employees/employees.module';
import { StorageModule } from './modules/storage/storage.module';
import { AttendanceModule } from './modules/attendance/attendance.module';
import { LeavesModule } from './modules/leaves/leaves.module';
import { WorkSchedulesModule } from './modules/work-schedules/work-schedules.module';
import { SalaryComponentsModule } from './modules/salary-components/salary-components.module';
import { SalaryStructuresModule } from './modules/salary-structures/salary-structures.module';
import { EmployeeSalariesModule } from './modules/employee-salaries/employee-salaries.module';
import { PayrollConfigurationModule } from './modules/payroll-configuration/payroll-configuration.module';
import { PayrollPeriodsModule } from './modules/payroll-periods/payroll-periods.module';
import { PayrollCalculationsModule } from './modules/payroll-calculations/payroll-calculations.module';
import { PayslipsModule } from './modules/payslips/payslips.module';
import { PayrollReportingModule } from './modules/payroll-reporting/payroll-reporting.module';
import { ExpensesModule } from './modules/expenses/expenses.module';
import { RecruitmentModule } from './modules/recruitment/recruitment.module';
import { LeadsModule } from './modules/leads/leads.module';
import { CompaniesModule } from './modules/companies/companies.module';
import { ContactsModule } from './modules/contacts/contacts.module';
import { DealsModule } from './modules/deals/deals.module';
import { TasksModule } from './modules/tasks/tasks.module';
import { ActivitiesModule } from './modules/activities/activities.module';
import { ProductsModule } from './modules/products/products.module';
import { QuotationsModule } from './modules/quotations/quotations.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import configuration from './config/configuration';
import { RedisModule } from './common/redis/redis.module';
import { CsrfGuard } from './common/guards/csrf.guard';
import { JwtAuthGuard } from './modules/auth/guards/jwt-auth.guard';
import { PermissionsGuard } from './modules/authorization/guards/permissions.guard';
import { HrmsAccessGuard } from './modules/employees/guards/hrms-access.guard';
import { RequestAuthContextMiddleware } from './modules/authorization/authorization-request-context';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validationSchema: envValidationSchema,
      cache: true,
      envFilePath: [`.env.${process.env.NODE_ENV || 'production'}`, '.env'],
    }),
    ThrottlerModule.forRoot([
      {
        ttl: 60000,
        limit: 300,
      },
    ]),
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        uri: configService.getOrThrow<string>('database.mongodbUri'),
      }),
    }),
    RedisModule,
    HealthModule,
    AuditLogsModule,
    PermissionsModule,
    RolesModule,
    UsersModule,
    AuthModule,
    AuthorizationModule,
    DepartmentsModule,
    TeamsModule,
    DesignationsModule,
    BranchesModule,
    EmployeesModule,
    LeadsModule,
    CompaniesModule,
    ContactsModule,
    DealsModule,
    TasksModule,
    ActivitiesModule,
    ProductsModule,
    QuotationsModule,
    DashboardModule,
    StorageModule,
    AttendanceModule,
    LeavesModule,
    WorkSchedulesModule,
    SalaryComponentsModule,
    SalaryStructuresModule,
    EmployeeSalariesModule,
    PayrollConfigurationModule,
    PayrollPeriodsModule,
    PayrollCalculationsModule,
    PayslipsModule,
    PayrollReportingModule,
    ExpensesModule,
    RecruitmentModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useExisting: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useExisting: PermissionsGuard,
    },
    {
      provide: APP_GUARD,
      useExisting: HrmsAccessGuard,
    },
    {
      provide: APP_GUARD,
      useClass: CsrfGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestAuthContextMiddleware).forRoutes('*');
  }
}
