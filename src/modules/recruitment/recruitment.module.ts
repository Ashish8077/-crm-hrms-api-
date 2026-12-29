import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { RedisModule } from '../../common/redis/redis.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { Company, CompanySchema } from '../companies/schemas/company.schema';
import { DashboardCoreModule } from '../dashboard/dashboard-core.module';
import { Employee, EmployeeSchema } from '../employees/schemas/employee.schema';
import { Role, RoleSchema } from '../roles/schemas/role.schema';
import { StorageModule } from '../storage/storage.module';
import { User, UserSchema } from '../users/schemas/user.schema';
import { RecruitmentController } from './recruitment.controller';
import {
  CandidateApplication,
  CandidateApplicationSchema,
} from './schemas/candidate-application.schema';
import {
  CandidateMaster,
  CandidateMasterSchema,
} from './schemas/candidate-master.schema';
import {
  InternalFollowupRequest,
  InternalFollowupRequestSchema,
} from './schemas/internal-followup-request.schema';
import {
  ManagerFollowupAssignment,
  ManagerFollowupAssignmentSchema,
} from './schemas/manager-followup-assignment.schema';
import {
  RecruitmentCallAttempt,
  RecruitmentCallAttemptSchema,
} from './schemas/recruitment-call-attempt.schema';
import {
  RecruitmentCandidateFollowup,
  RecruitmentCandidateFollowupSchema,
} from './schemas/recruitment-candidate-followup.schema';
import {
  RecruitmentClient,
  RecruitmentClientSchema,
} from './schemas/recruitment-client.schema';
import {
  RecruitmentImportBatch,
  RecruitmentImportBatchSchema,
} from './schemas/recruitment-import-batch.schema';
import {
  RecruitmentInterview,
  RecruitmentInterviewSchema,
} from './schemas/recruitment-interview.schema';
import {
  RecruitmentJob,
  RecruitmentJobSchema,
} from './schemas/recruitment-job.schema';
import {
  CandidateNote,
  CandidateNoteSchema,
} from './schemas/recruitment-candidate-note.schema';
import {
  RecruitmentSettings,
  RecruitmentSettingsSchema,
} from './schemas/recruitment-settings.schema';
import {
  RecruitmentTask,
  RecruitmentTaskSchema,
} from './schemas/recruitment-task.schema';
import { RecruitmentCoreService } from './services/recruitment-core.service';
import { RecruitmentFollowupsService } from './services/recruitment-followups.service';
import { RecruitmentImportService } from './services/recruitment-import.service';
import { RecruitmentPipelineService } from './services/recruitment-pipeline.service';
import { RecruitmentRateLimitService } from './services/recruitment-rate-limit.service';
import { RecruitmentReportsService } from './services/recruitment-reports.service';
import { RecruitmentScopeService } from './services/recruitment-scope.service';
import { RecruitmentSlaCronService } from './services/recruitment-sla-cron.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: RecruitmentSettings.name, schema: RecruitmentSettingsSchema },
      { name: RecruitmentClient.name, schema: RecruitmentClientSchema },
      { name: RecruitmentJob.name, schema: RecruitmentJobSchema },
      { name: CandidateNote.name, schema: CandidateNoteSchema },
      { name: RecruitmentTask.name, schema: RecruitmentTaskSchema },
      { name: CandidateMaster.name, schema: CandidateMasterSchema },
      { name: CandidateApplication.name, schema: CandidateApplicationSchema },
      {
        name: RecruitmentCallAttempt.name,
        schema: RecruitmentCallAttemptSchema,
      },
      { name: RecruitmentInterview.name, schema: RecruitmentInterviewSchema },
      {
        name: RecruitmentCandidateFollowup.name,
        schema: RecruitmentCandidateFollowupSchema,
      },
      {
        name: InternalFollowupRequest.name,
        schema: InternalFollowupRequestSchema,
      },
      {
        name: ManagerFollowupAssignment.name,
        schema: ManagerFollowupAssignmentSchema,
      },
      {
        name: RecruitmentImportBatch.name,
        schema: RecruitmentImportBatchSchema,
      },
      { name: User.name, schema: UserSchema },
      { name: Employee.name, schema: EmployeeSchema },
      { name: Role.name, schema: RoleSchema },
      { name: Company.name, schema: CompanySchema },
    ]),
    RedisModule,
    AuditLogsModule,
    StorageModule,
    DashboardCoreModule,
    forwardRef(() => AuthorizationModule),
  ],
  controllers: [RecruitmentController],
  providers: [
    RecruitmentScopeService,
    RecruitmentRateLimitService,
    RecruitmentCoreService,
    RecruitmentImportService,
    RecruitmentPipelineService,
    RecruitmentFollowupsService,
    RecruitmentReportsService,
    RecruitmentSlaCronService,
  ],
  exports: [
    RecruitmentScopeService,
    RecruitmentRateLimitService,
    RecruitmentCoreService,
    RecruitmentPipelineService,
    RecruitmentFollowupsService,
    RecruitmentReportsService,
  ],
})
export class RecruitmentModule {}
