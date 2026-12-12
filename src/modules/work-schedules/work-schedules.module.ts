import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  WeeklyOffConfig,
  WeeklyOffConfigSchema,
} from './schemas/weekly-off-config.schema';
import { WeeklyOffController } from './weekly-off.controller';
import { WeeklyOffService } from './services/weekly-off.service';
import { WeeklyOffConfigRepository } from './repositories/weekly-off-config.repository';
import { BranchesModule } from '../branches/branches.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { EmployeesModule } from '../employees/employees.module';
import { AttendanceModule } from '../attendance/attendance.module';
import { PayrollPeriodsModule } from '../payroll-periods/payroll-periods.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      {
        name: WeeklyOffConfig.name,
        schema: WeeklyOffConfigSchema,
      },
    ]),
    forwardRef(() => BranchesModule),
    AuditLogsModule,
    forwardRef(() => AuthorizationModule),
    forwardRef(() => EmployeesModule),
    forwardRef(() => AttendanceModule),
    forwardRef(() => PayrollPeriodsModule),
  ],
  controllers: [WeeklyOffController],
  providers: [WeeklyOffService, WeeklyOffConfigRepository],
  exports: [WeeklyOffService, WeeklyOffConfigRepository, MongooseModule],
})
export class WorkSchedulesModule {}
