import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Attendance, AttendanceSchema } from './schemas/attendance.schema';
import { Shift, ShiftSchema } from './schemas/shift.schema';
import {
  AttendanceRegularization,
  AttendanceRegularizationSchema,
} from './schemas/attendance-regularization.schema';
import { AttendanceController } from './attendance.controller';
import { ShiftController } from './shift.controller';
import { WorkModeRequestsController } from './work-mode-requests.controller';
import { AttendanceService } from './services/attendance.service';
import { ShiftService } from './services/shift.service';
import { WorkModeRequestService } from './services/work-mode-request.service';
import { AttendanceFinalizationService } from './services/attendance-finalization.service';
import { AttendanceFinalizationScheduler } from './schedulers/attendance-finalization.scheduler';
import { AttendanceRepository } from './repositories/attendance.repository';
import { ShiftRepository } from './repositories/shift.repository';
import { AttendanceRegularizationRepository } from './repositories/attendance-regularization.repository';
import { WorkModeRequestRepository } from './repositories/work-mode-request.repository';
import {
  WorkModeRequest,
  WorkModeRequestSchema,
} from './schemas/work-mode-request.schema';
import { EmployeesModule } from '../employees/employees.module';
import { BranchesModule } from '../branches/branches.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { WorkSchedulesModule } from '../work-schedules/work-schedules.module';
import { LeavesModule } from '../leaves/leaves.module';
import { PayrollPeriodsModule } from '../payroll-periods/payroll-periods.module';
import { DashboardCoreModule } from '../dashboard/dashboard-core.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Attendance.name, schema: AttendanceSchema },
      { name: Shift.name, schema: ShiftSchema },
      {
        name: AttendanceRegularization.name,
        schema: AttendanceRegularizationSchema,
      },
      {
        name: WorkModeRequest.name,
        schema: WorkModeRequestSchema,
      },
    ]),
    forwardRef(() => EmployeesModule),
    forwardRef(() => BranchesModule),
    AuditLogsModule,
    forwardRef(() => AuthorizationModule),
    forwardRef(() => WorkSchedulesModule),
    forwardRef(() => LeavesModule),
    forwardRef(() => PayrollPeriodsModule),
    DashboardCoreModule,
  ],
  controllers: [
    AttendanceController,
    ShiftController,
    WorkModeRequestsController,
  ],
  providers: [
    AttendanceService,
    ShiftService,
    WorkModeRequestService,
    AttendanceFinalizationService,
    AttendanceFinalizationScheduler,
    AttendanceRepository,
    ShiftRepository,
    AttendanceRegularizationRepository,
    WorkModeRequestRepository,
  ],
  exports: [
    AttendanceService,
    ShiftService,
    WorkModeRequestService,
    AttendanceFinalizationService,
    AttendanceFinalizationScheduler,
    AttendanceRepository,
    ShiftRepository,
    AttendanceRegularizationRepository,
    WorkModeRequestRepository,
    WorkSchedulesModule,
  ],
})
export class AttendanceModule {}
