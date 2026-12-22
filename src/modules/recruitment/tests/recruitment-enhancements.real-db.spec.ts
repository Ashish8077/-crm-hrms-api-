import { HttpStatus } from '@nestjs/common';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Connection, Model, Types } from 'mongoose';
import {
  assertMongoSrvReachable,
  assertTestDatabaseConnection,
  resolveTestMongoUri,
} from '../../payroll-periods/testing/payroll-attendance-real-db.factory';
import { SystemRole } from '../../roles/constants/role.constant';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import {
  ApplicationStage,
  CandidateNoteType,
  RecruitmentClientStatus,
  RecruitmentJobStatus,
  ScreeningResult,
} from '../constants/recruitment.constant';
import {
  CandidateApplication,
  CandidateApplicationDocument,
  CandidateApplicationSchema,
} from '../schemas/candidate-application.schema';
import {
  CandidateMaster,
  CandidateMasterDocument,
  CandidateMasterSchema,
} from '../schemas/candidate-master.schema';
import {
  InternalFollowupRequest,
  InternalFollowupRequestSchema,
} from '../schemas/internal-followup-request.schema';
import {
  ManagerFollowupAssignment,
  ManagerFollowupAssignmentSchema,
} from '../schemas/manager-followup-assignment.schema';
import {
  RecruitmentCallAttempt,
  RecruitmentCallAttemptDocument,
  RecruitmentCallAttemptSchema,
} from '../schemas/recruitment-call-attempt.schema';
import {
  RecruitmentCandidateFollowup,
  RecruitmentCandidateFollowupSchema,
} from '../schemas/recruitment-candidate-followup.schema';
import {
  CandidateNote,
  CandidateNoteDocument,
  CandidateNoteSchema,
} from '../schemas/recruitment-candidate-note.schema';
import {
  RecruitmentClient,
  RecruitmentClientDocument,
  RecruitmentClientSchema,
} from '../schemas/recruitment-client.schema';
import {
  RecruitmentInterview,
  RecruitmentInterviewSchema,
} from '../schemas/recruitment-interview.schema';
import {
  RecruitmentJob,
  RecruitmentJobDocument,
  RecruitmentJobSchema,
} from '../schemas/recruitment-job.schema';
import {
  RecruitmentSettings,
  RecruitmentSettingsSchema,
} from '../schemas/recruitment-settings.schema';
import {
  RecruitmentTask,
  RecruitmentTaskDocument,
  RecruitmentTaskSchema,
} from '../schemas/recruitment-task.schema';
import { RecruitmentCoreService } from '../services/recruitment-core.service';
import { RecruitmentPipelineService } from '../services/recruitment-pipeline.service';
import { RecruitmentReportsService } from '../services/recruitment-reports.service';
import type { RecruitmentAccessScope } from '../services/recruitment-scope.service';

describe('Recruitment Enhancements (Real MongoDB Integration)', () => {
  let moduleRef: TestingModule | null = null;
  let connection: Connection | null = null;
  let dbReady = false;
  let skipReason = '';

  let coreService: RecruitmentCoreService;
  let pipelineService: RecruitmentPipelineService;
  let reportsService: RecruitmentReportsService;

  let clientModel: Model<RecruitmentClientDocument>;
  let jobModel: Model<RecruitmentJobDocument>;
  let taskModel: Model<RecruitmentTaskDocument>;
  let candModel: Model<CandidateMasterDocument>;
  let appModel: Model<CandidateApplicationDocument>;
  let noteModel: Model<CandidateNoteDocument>;
  let callAttemptModel: Model<RecruitmentCallAttemptDocument>;

  const createdIds = {
    clients: [] as Types.ObjectId[],
    jobs: [] as Types.ObjectId[],
    tasks: [] as Types.ObjectId[],
    candidates: [] as Types.ObjectId[],
    applications: [] as Types.ObjectId[],
    notes: [] as Types.ObjectId[],
  };

  const mgrId = new Types.ObjectId();
  const exec1Id = new Types.ObjectId();
  const exec2Id = new Types.ObjectId();

  const mgrCaller = {
    userId: mgrId.toString(),
    email: 'realdb-mgr@example.com',
    roleIds: [],
  } as never;

  const mgrScope: RecruitmentAccessScope = {
    actorId: mgrId,
    actorName: 'RealDB HR Manager',
    actorEmail: 'realdb-mgr@example.com',
    roleKeys: new Set([SystemRole.HR_MANAGER]),
    permissions: new Set([
      PermissionKeys.RECRUITMENT_CLIENTS_CREATE,
      PermissionKeys.RECRUITMENT_CLIENTS_UPDATE,
      PermissionKeys.RECRUITMENT_CLIENTS_VIEW,
      PermissionKeys.RECRUITMENT_JOBS_CREATE,
      PermissionKeys.RECRUITMENT_JOBS_UPDATE,
      PermissionKeys.RECRUITMENT_JOBS_VIEW,
      PermissionKeys.RECRUITMENT_CANDIDATES_CREATE,
      PermissionKeys.RECRUITMENT_CANDIDATES_VIEW,
      PermissionKeys.RECRUITMENT_REPORTS_VIEW,
    ]),
    isSuperAdmin: false,
    isManagerScope: true,
    level: 'MANAGER_TEAM',
    teamUserIds: [mgrId, exec1Id, exec2Id],
    teamUserIdStrings: new Set([
      mgrId.toString(),
      exec1Id.toString(),
      exec2Id.toString(),
    ]),
    authorizedClientIds: [],
    authorizedClientIdStrings: new Set(),
  };

  let codeSeq = 1000;
  const runTag = Date.now().toString(36).slice(-5).toUpperCase();

  beforeAll(async () => {
    const mongoUri = resolveTestMongoUri();
    if (!mongoUri) {
      skipReason = 'Skipped: .env.test MONGODB_URI not configured';
      return;
    }
    try {
      await assertMongoSrvReachable(mongoUri);
    } catch (err) {
      skipReason = `Skipped: MongoDB unreachable (${err instanceof Error ? err.message : String(err)})`;
      return;
    }

    const scopeServiceMock = {
      resolveScope: jest
        .fn()
        .mockImplementation((caller: { userId: string }) => {
          if (caller.userId === exec2Id.toString()) {
            return Promise.resolve({
              ...mgrScope,
              actorId: exec2Id,
              actorName: 'RealDB Exec Two',
              roleKeys: new Set([SystemRole.HR_EXECUTIVE]),
              isManagerScope: false,
              level: 'EXECUTIVE',
              teamUserIds: [exec2Id],
              teamUserIdStrings: new Set([exec2Id.toString()]),
            });
          }
          return Promise.resolve(mgrScope);
        }),
      validateActiveUser: jest.fn().mockResolvedValue({
        _id: mgrId,
        name: 'RealDB HR Manager',
        email: 'realdb-mgr@example.com',
      }),
      assertUserInTeamScope: jest.fn(),
      assertClientAccess: jest.fn(),
      assertApplicationAccess: jest.fn(),
      assertTaskAccess: jest.fn(),
      runInTransaction: jest
        .fn()
        .mockImplementation(<T>(work: (session?: unknown) => Promise<T>) =>
          work(undefined),
        ),
      generateCode: jest
        .fn()
        .mockImplementation(
          (prefix: string) => `${prefix}-REAL-${runTag}-${++codeSeq}`,
        ),
    };

    const auditMock = {
      createAuditLog: jest.fn().mockResolvedValue(undefined),
      queryAuditLogs: jest.fn().mockResolvedValue({ data: [], total: 0 }),
    };

    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongoUri, {
          serverSelectionTimeoutMS: 5000,
        }),
        MongooseModule.forFeature([
          { name: RecruitmentSettings.name, schema: RecruitmentSettingsSchema },
          { name: RecruitmentClient.name, schema: RecruitmentClientSchema },
          { name: RecruitmentJob.name, schema: RecruitmentJobSchema },
          { name: RecruitmentTask.name, schema: RecruitmentTaskSchema },
          { name: CandidateMaster.name, schema: CandidateMasterSchema },
          {
            name: CandidateApplication.name,
            schema: CandidateApplicationSchema,
          },
          { name: CandidateNote.name, schema: CandidateNoteSchema },
          {
            name: RecruitmentCallAttempt.name,
            schema: RecruitmentCallAttemptSchema,
          },
          {
            name: RecruitmentInterview.name,
            schema: RecruitmentInterviewSchema,
          },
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
        ]),
      ],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    assertTestDatabaseConnection(connection);

    clientModel = moduleRef.get<Model<RecruitmentClientDocument>>(
      getModelToken(RecruitmentClient.name),
    );
    jobModel = moduleRef.get<Model<RecruitmentJobDocument>>(
      getModelToken(RecruitmentJob.name),
    );
    taskModel = moduleRef.get<Model<RecruitmentTaskDocument>>(
      getModelToken(RecruitmentTask.name),
    );
    candModel = moduleRef.get<Model<CandidateMasterDocument>>(
      getModelToken(CandidateMaster.name),
    );
    appModel = moduleRef.get<Model<CandidateApplicationDocument>>(
      getModelToken(CandidateApplication.name),
    );
    noteModel = moduleRef.get<Model<CandidateNoteDocument>>(
      getModelToken(CandidateNote.name),
    );
    callAttemptModel = moduleRef.get<Model<RecruitmentCallAttemptDocument>>(
      getModelToken(RecruitmentCallAttempt.name),
    );

    // Ensure uq_rec_candidates_mobile_active partial index reflects optional null mobiles in crm_hrms_test
    await candModel.createCollection().catch(() => undefined);
    const candIndexes = await candModel.collection.indexes();
    const oldMobileIdx = candIndexes.find(
      (idx) => idx.name === 'uq_rec_candidates_mobile_active',
    );
    if (
      oldMobileIdx &&
      !('mobile' in (oldMobileIdx.partialFilterExpression ?? {}))
    ) {
      await candModel.collection.dropIndex('uq_rec_candidates_mobile_active');
    }
    await candModel.syncIndexes();

    // Clean any leftover REAL test docs from interrupted prior runs in crm_hrms_test only
    await Promise.all([
      noteModel.deleteMany({ noteCode: /-REAL-/ }).exec(),
      appModel.deleteMany({ applicationCode: /-REAL-/ }).exec(),
      candModel.deleteMany({ candidateCode: /-REAL-/ }).exec(),
      taskModel.deleteMany({ taskCode: /-REAL-/ }).exec(),
      jobModel.deleteMany({ jobCode: /-REAL-/ }).exec(),
      clientModel.deleteMany({ clientCode: /-REAL-/ }).exec(),
    ]);

    const rateLimitStatus = {
      maxCalls: 3,
      windowSeconds: 300,
      cooldownSeconds: 120,
      activeCount: 0,
      remainingCalls: 3,
      isInCooldown: false,
      remainingCooldownSeconds: 0,
    };
    const rateLimitStub = {
      checkCooldown: jest.fn(),
      consumeCallSlot: jest.fn(),
      getStatus: jest.fn().mockResolvedValue(rateLimitStatus),
      getExecutiveCallStatus: jest.fn().mockResolvedValue(rateLimitStatus),
    };

    coreService = new RecruitmentCoreService(
      scopeServiceMock as never,
      auditMock as never,
      moduleRef.get(getModelToken(RecruitmentSettings.name)),
      clientModel,
      jobModel,
      taskModel,
      appModel,
    );

    pipelineService = new RecruitmentPipelineService(
      scopeServiceMock as never,
      rateLimitStub as never,
      auditMock as never,
      { uploadFile: jest.fn(), getSignedDownloadUrl: jest.fn() } as never,
      clientModel,
      jobModel,
      taskModel,
      candModel,
      appModel,
      callAttemptModel,
      moduleRef.get(getModelToken(RecruitmentInterview.name)),
      moduleRef.get(getModelToken(RecruitmentCandidateFollowup.name)),
      moduleRef.get(getModelToken(InternalFollowupRequest.name)),
      moduleRef.get(getModelToken(ManagerFollowupAssignment.name)),
      undefined,
      noteModel,
    );

    reportsService = new RecruitmentReportsService(
      scopeServiceMock as never,
      auditMock as never,
      clientModel,
      jobModel,
      taskModel,
      appModel,
      callAttemptModel,
      moduleRef.get(getModelToken(RecruitmentInterview.name)),
      moduleRef.get(getModelToken(RecruitmentCandidateFollowup.name)),
      moduleRef.get(getModelToken(InternalFollowupRequest.name)),
      moduleRef.get(getModelToken(ManagerFollowupAssignment.name)),
    );

    dbReady = true;
  }, 25000);

  afterAll(async () => {
    if (connection && dbReady) {
      assertTestDatabaseConnection(connection);
      if (createdIds.notes.length > 0) {
        await noteModel.deleteMany({ _id: { $in: createdIds.notes } }).exec();
      }
      if (createdIds.applications.length > 0) {
        await appModel
          .deleteMany({ _id: { $in: createdIds.applications } })
          .exec();
      }
      if (createdIds.candidates.length > 0) {
        await candModel
          .deleteMany({ _id: { $in: createdIds.candidates } })
          .exec();
      }
      if (createdIds.tasks.length > 0) {
        await taskModel.deleteMany({ _id: { $in: createdIds.tasks } }).exec();
      }
      if (createdIds.jobs.length > 0) {
        await jobModel.deleteMany({ _id: { $in: createdIds.jobs } }).exec();
      }
      if (createdIds.clients.length > 0) {
        await clientModel
          .deleteMany({ _id: { $in: createdIds.clients } })
          .exec();
      }
    }
    if (moduleRef) {
      await moduleRef.close();
    }
  });

  it('persists Draft/Active Client, multiple Job Profiles, multi-application Candidate with null fields, isolated Notes, and real Client Progress Analytics', async () => {
    if (!dbReady) {
      console.warn(skipReason);
      return;
    }

    // 1. Draft Client with null name, then activate it
    const draftClient = await coreService.createClient(
      { name: null },
      mgrCaller,
    );
    createdIds.clients.push(draftClient._id);
    expect(draftClient.status).toBe(RecruitmentClientStatus.DRAFT);
    mgrScope.authorizedClientIds.push(draftClient._id);
    mgrScope.authorizedClientIdStrings.add(draftClient._id.toString());

    const activeClient = await coreService.updateClient(
      draftClient._id,
      { name: 'RealDB Tech Corp', status: RecruitmentClientStatus.ACTIVE },
      mgrCaller,
    );
    expect(activeClient.status).toBe(RecruitmentClientStatus.ACTIVE);

    // 2. Multiple Job Profiles under same client (one DRAFT, two ACTIVE)
    const draftJob = await coreService.createJob(
      { clientId: activeClient._id.toString(), title: null },
      mgrCaller,
    );
    const activeJob1 = await coreService.createJob(
      {
        clientId: activeClient._id.toString(),
        title: 'Java Developer',
        openingsCount: 3,
        status: RecruitmentJobStatus.ACTIVE,
      },
      mgrCaller,
    );
    const activeJob2 = await coreService.createJob(
      {
        clientId: activeClient._id.toString(),
        title: 'React Developer',
        openingsCount: 2,
        status: RecruitmentJobStatus.ACTIVE,
      },
      mgrCaller,
    );
    const draftJobId = String(draftJob.id);
    const activeJob1Id = String(activeJob1.id);
    const activeJob2Id = String(activeJob2.id);
    createdIds.jobs.push(
      new Types.ObjectId(draftJobId),
      new Types.ObjectId(activeJob1Id),
      new Types.ObjectId(activeJob2Id),
    );

    const eligibleList = await coreService.listJobsByClient(
      activeClient._id,
      { eligibleOnly: 'true' },
      mgrCaller,
    );
    expect(eligibleList.data.map((j) => j.title)).toEqual(
      expect.arrayContaining(['Java Developer', 'React Developer']),
    );
    expect(eligibleList.data.map((j) => j.title)).not.toContain(null);

    // 3. Create TWO separate draft candidates with null name & null mobile (tests partial unique index fix!)
    const bundle1 = await pipelineService.createCandidateApplication(
      {
        clientId: activeClient._id.toString(),
        jobId: activeJob1Id,
      },
      mgrCaller,
    );
    const bundle2 = await pipelineService.createCandidateApplication(
      {
        clientId: activeClient._id.toString(),
        jobId: activeJob2Id,
      },
      mgrCaller,
    );
    const c1Id = new Types.ObjectId(bundle1.application.candidateId);
    const c2Id = new Types.ObjectId(bundle2.application.candidateId);
    const a1Id = new Types.ObjectId(bundle1.application.id);
    const a2Id = new Types.ObjectId(bundle2.application.id);
    createdIds.candidates.push(c1Id, c2Id);
    createdIds.applications.push(a1Id, a2Id);
    expect(c1Id.toString()).not.toBe(c2Id.toString());

    // 4. Same candidate applies to second job profile independently; duplicate same-job fails 409
    const multiBundle = await pipelineService.createCandidateApplication(
      {
        existingCandidateId: c1Id.toString(),
        clientId: activeClient._id.toString(),
        jobId: activeJob2Id,
      },
      mgrCaller,
    );
    const a3Id = new Types.ObjectId(multiBundle.application.id);
    createdIds.applications.push(a3Id);
    expect(multiBundle.otherApplicationsForCandidate).toHaveLength(1);

    await expect(
      pipelineService.createCandidateApplication(
        {
          existingCandidateId: c1Id.toString(),
          clientId: activeClient._id.toString(),
          jobId: activeJob1Id,
        },
        mgrCaller,
      ),
    ).rejects.toMatchObject({ statusCode: HttpStatus.CONFLICT });

    // 5. Add Candidate Note -> strictly NO CallAttempt & lastContactedAt stays null
    const createdNote = await pipelineService.createCandidateNote(
      a1Id,
      { note: 'Real DB Screening Note', noteType: CandidateNoteType.SCREENING },
      mgrCaller,
    );
    createdIds.notes.push(new Types.ObjectId(createdNote.id));

    const refreshedApp = await appModel.findById(a1Id).lean().exec();
    expect(refreshedApp?.lastContactedAt).toBeNull();
    const callCount = await callAttemptModel.countDocuments({
      applicationId: a1Id,
    });
    expect(callCount).toBe(0);

    // 6. Verify JOINED progress calculation in real MongoDB reports
    await appModel
      .updateOne({ _id: a1Id }, { $set: { stage: ApplicationStage.JOINED } })
      .exec();
    const progressRes = await reportsService.listClientHiringProgress(
      { search: 'RealDB Tech Corp' },
      mgrCaller,
    );
    expect(progressRes.data).toHaveLength(1);
    expect(progressRes.data[0].totalOpenings).toBe(5);
    expect(progressRes.data[0].joinedCount).toBe(1);
    expect(progressRes.data[0].remainingOpenings).toBe(4);
    expect(progressRes.data[0].candidatesSubmitted).toBe(3);

    // 7. Complete HR Manager Task -> Task-linked Candidate -> Screening Review -> Dashboard KPIs
    const createdTask = await coreService.createTask(
      {
        clientId: activeClient._id.toString(),
        jobId: activeJob1Id,
        candidateTarget: 10,
        deadline: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        assignedExecutiveIds: [exec1Id.toString()],
        instructions: 'Source senior Java engineers',
      },
      mgrCaller,
    );
    createdIds.tasks.push(new Types.ObjectId(String(createdTask.id)));
    expect(createdTask.achievedCount).toBe(0);

    const taskLinkedApp = await pipelineService.createCandidateApplication(
      {
        clientId: activeClient._id.toString(),
        jobId: activeJob1Id,
        taskId: String(createdTask.id),
        name: 'Task Linked Engineer',
      },
      mgrCaller,
    );
    createdIds.candidates.push(
      new Types.ObjectId(taskLinkedApp.application.candidateId),
    );
    createdIds.applications.push(
      new Types.ObjectId(taskLinkedApp.application.id),
    );

    const reviewedApp = await pipelineService.reviewScreening(
      new Types.ObjectId(taskLinkedApp.application.id),
      {
        screeningResult: ScreeningResult.SUITABLE,
        reviewRemarks: 'HR Manager approved screening',
      },
      mgrCaller,
    );
    expect(reviewedApp.application.screening?.screeningResult).toBe('SUITABLE');

    const dashboardReport = await reportsService.getDashboardReport(mgrCaller);
    expect(dashboardReport.overview.activeClients).toBeGreaterThanOrEqual(1);
    expect(dashboardReport.overview.totalJobProfiles).toBeGreaterThanOrEqual(3);
    expect(dashboardReport.overview.candidatesSubmitted).toBeGreaterThanOrEqual(
      4,
    );

    // 8. Delete guards: Executive blocked (403), linked job/client blocked (409), unused job/client soft-deleted
    await expect(
      coreService.deleteJob(new Types.ObjectId(draftJobId), {
        userId: exec2Id.toString(),
        email: 'exec2@example.com',
        roleIds: [],
      } as never),
    ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

    await expect(
      coreService.deleteJob(new Types.ObjectId(activeJob1Id), mgrCaller),
    ).rejects.toMatchObject({ statusCode: HttpStatus.CONFLICT });

    await expect(
      coreService.deleteClient(activeClient._id, mgrCaller),
    ).rejects.toMatchObject({ statusCode: HttpStatus.CONFLICT });

    const delJobRes = await coreService.deleteJob(
      new Types.ObjectId(draftJobId),
      mgrCaller,
    );
    expect(delJobRes.deleted).toBe(true);

    const unusedClient = await coreService.createClient(
      { name: 'Temp Disposable Client' },
      mgrCaller,
    );
    createdIds.clients.push(unusedClient._id);
    mgrScope.authorizedClientIds.push(unusedClient._id);
    mgrScope.authorizedClientIdStrings.add(unusedClient._id.toString());
    const unusedJob = await coreService.createJob(
      { clientId: unusedClient._id.toString(), title: 'Temp Role' },
      mgrCaller,
    );
    createdIds.jobs.push(new Types.ObjectId(String(unusedJob.id)));

    const delClientRes = await coreService.deleteClient(
      unusedClient._id,
      mgrCaller,
    );
    expect(delClientRes.deleted).toBe(true);
    expect(delClientRes.archivedJobsCount).toBe(1);
  });
});
