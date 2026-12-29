import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { BranchesModule } from '../branches/branches.module';
import { DashboardCoreModule } from '../dashboard/dashboard-core.module';
import { EmployeesModule } from '../employees/employees.module';
import { Employee, EmployeeSchema } from '../employees/schemas/employee.schema';
import { PayrollConfigurationModule } from '../payroll-configuration/payroll-configuration.module';
import { ExpensesController } from './expenses.controller';
import { ExpenseRepository } from './repositories/expense.repository';
import { Expense, ExpenseSchema } from './schemas/expense.schema';
import { ExpensesService } from './services/expenses.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Expense.name, schema: ExpenseSchema },
      { name: Employee.name, schema: EmployeeSchema },
    ]),
    BranchesModule,
    EmployeesModule,
    PayrollConfigurationModule,
    AuthorizationModule,
    AuditLogsModule,
    DashboardCoreModule,
  ],
  controllers: [ExpensesController],
  providers: [ExpenseRepository, ExpensesService],
  exports: [ExpenseRepository, ExpensesService],
})
export class ExpensesModule {}
