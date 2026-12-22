import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { LeaveType, LeaveTypeSchema } from './schemas/leave-type.schema';
import { Holiday, HolidaySchema } from './schemas/holiday.schema';
import {
  LeaveBalance,
  LeaveBalanceSchema,
} from './schemas/leave-balance.schema';
import {
  LeaveRequest,
  LeaveRequestSchema,
} from './schemas/leave-request.schema';
import {
  LeaveTransaction,
  LeaveTransactionSchema,
} from './schemas/leave-transaction.schema';
import {
  CompOffRecord,
  CompOffRecordSchema,
} from './schemas/comp-off-record.schema';
import {
  CompOffConfiguration,
  CompOffConfigurationSchema,
} from './schemas/comp-off-configuration.schema';

import { LeaveTypeRepository } from './repositories/leave-type.repository';
import { HolidayRepository } from './repositories/holiday.repository';
import { LeaveBalanceRepository } from './repositories/leave-balance.repository';
import { LeaveRequestRepository } from './repositories/leave-request.repository';
import { LeaveTransactionRepository } from './repositories/leave-transaction.repository';
import { CompOffRepository } from './repositories/comp-off-record.repository';
import { CompOffConfigurationRepository } from './repositories/comp-off-configuration.repository';

import { LeavesService } from './services/leaves.service';
import { CompOffService } from './services/comp-off.service';
import { CompOffExpiryScheduler } from './schedulers/comp-off-expiry.scheduler';

import { LeavesController } from './leaves.controller';
import { CompOffController } from './comp-off.controller';

import { EmployeesModule } from '../employees/employees.module';
import { BranchesModule } from '../branches/branches.module';
import { AttendanceModule } from '../attendance/attendance.module';
import { WorkSchedulesModule } from '../work-schedules/work-schedules.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { PayrollPeriodsModule } from '../payroll-periods/payroll-periods.module';
import { DashboardCoreModule } from '../dashboard/dashboard-core.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: LeaveType.name, schema: LeaveTypeSchema },
      { name: Holiday.name, schema: HolidaySchema },
      { name: LeaveBalance.name, schema: LeaveBalanceSchema },
      { name: LeaveRequest.name, schema: LeaveRequestSchema },
      { name: LeaveTransaction.name, schema: LeaveTransactionSchema },
      { name: CompOffRecord.name, schema: CompOffRecordSchema },
      { name: CompOffConfiguration.name, schema: CompOffConfigurationSchema },
    ]),
    forwardRef(() => EmployeesModule),
    forwardRef(() => BranchesModule),
    forwardRef(() => AttendanceModule),
    forwardRef(() => WorkSchedulesModule),
    AuditLogsModule,
    forwardRef(() => AuthorizationModule),
    forwardRef(() => PayrollPeriodsModule),
    DashboardCoreModule,
  ],
  controllers: [LeavesController, CompOffController],
  providers: [
    LeaveTypeRepository,
    HolidayRepository,
    LeaveBalanceRepository,
    LeaveRequestRepository,
    LeaveTransactionRepository,
    CompOffRepository,
    CompOffConfigurationRepository,
    LeavesService,
    CompOffService,
    CompOffExpiryScheduler,
  ],
  exports: [
    LeavesService,
    CompOffService,
    CompOffConfigurationRepository,
    CompOffExpiryScheduler,
    LeaveTypeRepository,
    HolidayRepository,
    LeaveBalanceRepository,
    LeaveRequestRepository,
    LeaveTransactionRepository,
    CompOffRepository,
  ],
})
export class LeavesModule {}
