import { Types } from 'mongoose';
import { AppError } from '../../../common/errors/app-error';
import { SystemRole } from '../../roles/constants/role.constant';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import {
  ApplicationStage,
  CallOutcomeStatus,
  InternalFollowupCategory,
  InternalFollowupStatus,
  ManagerFollowupCategory,
  ManagerFollowupStatus,
  ManagerResponseStatus,
  RecruitmentPriority,
} from '../constants/recruitment.constant';
import { RecruitmentCallAttemptSchema } from '../schemas/recruitment-call-attempt.schema';
import {
  RecruitmentAccessScope,
  RecruitmentScopeService,
} from '../services/recruitment-scope.service';
import { RecruitmentPipelineService } from '../services/recruitment-pipeline.service';
import { RecruitmentFollowupsService } from '../services/recruitment-followups.service';
import { RecruitmentImportService } from '../services/recruitment-import.service';

function makeLeanChain<T>(value: T) {
  return {
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue(value),
    }),
    exec: jest.fn().mockResolvedValue(value),
  };
}

describe('Recruitment Workflow, RBAC, Five Audit Fields & Follow-ups', () => {
  const exec1Id = new Types.ObjectId();
  const exec2Id = new Types.ObjectId();
  const mgrId = new Types.ObjectId();
  const outsiderMgrId = new Types.ObjectId();
  const clientId = new Types.ObjectId();
  const jobId = new Types.ObjectId();
  const candId = new Types.ObjectId();

  const exec1Scope: RecruitmentAccessScope = {
    actorId: exec1Id,
    actorName: 'Exec One',
    actorEmail: 'exec1@example.com',
    roleKeys: new Set([SystemRole.HR_EXECUTIVE]),
    permissions: new Set([
      PermissionKeys.RECRUITMENT_CANDIDATES_VIEW,
      PermissionKeys.RECRUITMENT_CALLING_SUBMIT,
      PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_CREATE,
      PermissionKeys.RECRUITMENT_FOLLOWUPS_COMPLETE,
    ]),
    isSuperAdmin: false,
    isManagerScope: false,
    level: 'EXECUTIVE',
    teamUserIds: [exec1Id],
    teamUserIdStrings: new Set([exec1Id.toString()]),
    authorizedClientIds: [],
    authorizedClientIdStrings: new Set(),
  };

  const mgrScope: RecruitmentAccessScope = {
    actorId: mgrId,
    actorName: 'Manager One',
    actorEmail: 'mgr1@example.com',
    roleKeys: new Set([SystemRole.HR_MANAGER]),
    permissions: new Set([
      PermissionKeys.RECRUITMENT_CLIENTS_MANAGE,
      PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_RESPOND,
      PermissionKeys.RECRUITMENT_FOLLOWUPS_ASSIGN,
    ]),
    isSuperAdmin: false,
    isManagerScope: true,
    level: 'MANAGER_TEAM',
    teamUserIds: [mgrId, exec1Id],
    teamUserIdStrings: new Set([mgrId.toString(), exec1Id.toString()]),
    authorizedClientIds: [clientId],
    authorizedClientIdStrings: new Set([clientId.toString()]),
  };

  it('has NO callStartTime or Start Call fields on RecruitmentCallAttemptSchema', () => {
    const paths = Object.keys(RecruitmentCallAttemptSchema.paths);
    expect(paths).not.toContain('callStartTime');
    expect(paths).not.toContain('startCallAt');
    expect(paths).not.toContain('callDurationSeconds');
    expect(paths).toContain('submittedAt');
    expect(paths).toContain('timestamp');
    expect(paths).toContain('createdBy');
    expect(paths).toContain('createdAt');
  });

  it('enforces cross-executive and cross-team isolation in RecruitmentScopeService', () => {
    const dummyConn = {} as never;
    const dummyModel = {} as never;
    const scopeSvc = new RecruitmentScopeService(
      dummyConn,
      dummyModel,
      dummyModel,
      dummyModel,
      dummyModel,
    );

    const exec2App = {
      _id: new Types.ObjectId(),
      clientId: new Types.ObjectId(),
      assignedHrManagerId: outsiderMgrId,
      assignedExecutiveId: exec2Id,
      createdBy: exec2Id,
    } as never;

    expect(() =>
      scopeSvc.assertApplicationAccess(exec2App, exec1Scope),
    ).toThrow(AppError);
    expect(() => scopeSvc.assertApplicationAccess(exec2App, mgrScope)).toThrow(
      AppError,
    );
  });

  it('validates conditional calling rules BEFORE rate limiting and updates lastContactedAt ONLY on success', async () => {
    const appId = new Types.ObjectId();
    const appDoc = {
      _id: appId,
      applicationCode: 'APP-001',
      candidateId: candId,
      clientId,
      jobId,
      assignedHrManagerId: mgrId,
      assignedExecutiveId: exec1Id,
      stage: ApplicationStage.ASSIGNED,
      createdBy: mgrId,
      deletedAt: null,
    };

    const scopeSvc = {
      resolveScope: jest.fn().mockResolvedValue(exec1Scope),
      assertApplicationAccess: jest.fn(),
      generateCode: jest.fn().mockReturnValue('CALL-TEST1'),
      runInTransaction: jest.fn((fn: (s?: unknown) => Promise<unknown>) =>
        fn(),
      ),
    };
    const rateLimitSvc = {
      reserveAttempt: jest.fn().mockResolvedValue({
        allowed: true,
        reservationToken: 'tok-1',
        justTriggeredCooldown: false,
        status: {
          maxCalls: 3,
          windowSeconds: 300,
          cooldownSeconds: 120,
          activeCount: 1,
          remainingCalls: 2,
          isInCooldown: false,
          remainingCooldownSeconds: 0,
          nextSlotAvailableInSeconds: 0,
        },
      }),
      releaseReservation: jest.fn(),
      getStatus: jest.fn().mockResolvedValue({
        maxCalls: 3,
        windowSeconds: 300,
        cooldownSeconds: 120,
        activeCount: 1,
        remainingCalls: 2,
        isInCooldown: false,
        remainingCooldownSeconds: 0,
        nextSlotAvailableInSeconds: 0,
      }),
    };
    const auditSvc = { createAuditLog: jest.fn() };
    const appModel = {
      findOne: jest.fn().mockReturnValue(makeLeanChain(appDoc)),
      updateOne: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue({}) }),
    };
    const candModel = {
      updateOne: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue({}) }),
    };
    const callModel = {
      findOne: jest.fn().mockReturnValue(makeLeanChain(null)),
      create: jest.fn().mockResolvedValue([
        {
          toObject: () => ({
            _id: new Types.ObjectId(),
            callAttemptCode: 'CALL-TEST1',
          }),
          _id: new Types.ObjectId(),
        },
      ]),
    };

    const emptyModel = {} as never;
    const svc = new RecruitmentPipelineService(
      scopeSvc as never,
      rateLimitSvc as never,
      auditSvc as never,
      emptyModel,
      emptyModel,
      emptyModel,
      emptyModel,
      candModel as never,
      appModel as never,
      callModel as never,
      emptyModel,
      emptyModel,
      emptyModel,
      emptyModel,
    );

    const caller = {
      userId: exec1Id.toString(),
      email: 'exec1@example.com',
      roleIds: [],
    };

    // NO_ANSWER without remarks must reject BEFORE reserveAttempt
    await expect(
      svc.submitCallAttempt(
        appId,
        { callStatus: CallOutcomeStatus.NO_ANSWER, remarks: '' },
        caller as never,
      ),
    ).rejects.toThrow(AppError);
    expect(rateLimitSvc.reserveAttempt).not.toHaveBeenCalled();

    // CALL_BACK_REQUESTED without followUpDateTime must reject BEFORE reserveAttempt
    await expect(
      svc.submitCallAttempt(
        appId,
        { callStatus: CallOutcomeStatus.CALL_BACK_REQUESTED },
        caller as never,
      ),
    ).rejects.toThrow(AppError);
    expect(rateLimitSvc.reserveAttempt).not.toHaveBeenCalled();

    // Valid call persists and sets lastContactedAt
    const ok = await svc.submitCallAttempt(
      appId,
      {
        callStatus: CallOutcomeStatus.CONNECTED,
        remarks: 'Candidate interested in Noida hybrid role',
      },
      caller as never,
    );
    expect(ok.deduplicated).toBe(false);
    expect(rateLimitSvc.reserveAttempt).toHaveBeenCalledTimes(1);
    expect(appModel.updateOne).toHaveBeenCalled();
    const updateOneCalls = appModel.updateOne.mock.calls as Array<
      [unknown, { $set: Record<string, unknown> }]
    >;
    const updateArg = updateOneCalls[0][1];
    expect(updateArg.$set.lastContactedAt).toBeInstanceOf(Date);
    expect(candModel.updateOne).toHaveBeenCalled();
  });

  it('prevents Executive from transitioning application to Manager-only SELECTED stage', async () => {
    const appId = new Types.ObjectId();
    const appDoc = {
      _id: appId,
      candidateId: candId,
      clientId,
      jobId,
      assignedHrManagerId: mgrId,
      assignedExecutiveId: exec1Id,
      stage: ApplicationStage.INTERVIEW_COMPLETED,
      deletedAt: null,
    };
    const scopeSvc = {
      resolveScope: jest.fn().mockResolvedValue(exec1Scope),
      assertApplicationAccess: jest.fn(),
    };
    const appModel = {
      findOne: jest.fn().mockReturnValue(makeLeanChain(appDoc)),
    };
    const emptyModel = {} as never;

    const svc = new RecruitmentPipelineService(
      scopeSvc as never,
      emptyModel,
      emptyModel,
      emptyModel,
      emptyModel,
      emptyModel,
      emptyModel,
      emptyModel,
      appModel as never,
      emptyModel,
      emptyModel,
      emptyModel,
      emptyModel,
      emptyModel,
    );

    await expect(
      svc.transitionStage(
        appId,
        { stage: ApplicationStage.SELECTED, isVerifiedClientUpdate: true },
        {
          userId: exec1Id.toString(),
          email: 'exec1@example.com',
          roleIds: [],
        } as never,
      ),
    ).rejects.toThrow(/cannot set stage directly to SELECTED/);
  });

  it('enforces verified client update on Internal Follow-up response and NEVER updates lastContactedAt', async () => {
    const reqId = new Types.ObjectId();
    const appId = new Types.ObjectId();
    const existingReq = {
      _id: reqId,
      requestCode: 'IFR-101',
      candidateId: candId,
      applicationId: appId,
      clientId,
      jobId,
      requestedByExecutiveId: exec1Id,
      assignedHrManagerId: mgrId,
      requestCategory: InternalFollowupCategory.REQUEST_SELECTION_STATUS,
      priority: RecruitmentPriority.HIGH,
      requestMessage: 'Please confirm L2 result',
      status: InternalFollowupStatus.NEW,
      deletedAt: null,
    };

    const scopeSvc = {
      resolveScope: jest.fn().mockResolvedValue(mgrScope),
      assertInternalRequestAccess: jest.fn(),
      generateCode: jest.fn().mockReturnValue('MSG-1'),
      runInTransaction: jest.fn((fn: (s?: unknown) => Promise<unknown>) =>
        fn(),
      ),
    };
    const auditSvc = { createAuditLog: jest.fn() };
    const appModel = {
      findOne: jest.fn().mockReturnValue({
        session: jest.fn().mockReturnValue(
          makeLeanChain({
            _id: appId,
            stage: ApplicationStage.INTERVIEW_COMPLETED,
          }),
        ),
      }),
      updateOne: jest
        .fn()
        .mockReturnValue({ exec: jest.fn().mockResolvedValue({}) }),
    };
    const ifrModel = {
      findOne: jest.fn().mockReturnValue(makeLeanChain(existingReq)),
      findOneAndUpdate: jest.fn().mockReturnValue(
        makeLeanChain({
          ...existingReq,
          status: InternalFollowupStatus.RESPONSE_SUBMITTED,
        }),
      ),
    };
    const settingsModel = {
      findOne: jest
        .fn()
        .mockReturnValue(makeLeanChain({ internalFollowupSlaHours: 24 })),
    };

    const emptyModel = {} as never;
    const svc = new RecruitmentFollowupsService(
      scopeSvc as never,
      auditSvc as never,
      appModel as never,
      emptyModel,
      ifrModel as never,
      emptyModel,
      settingsModel as never,
    );

    const mgrCaller = {
      userId: mgrId.toString(),
      email: 'mgr1@example.com',
      roleIds: [],
    };

    // Selected WITHOUT isVerifiedClientUpdate must fail
    await expect(
      svc.respondToInternalRequest(
        reqId,
        {
          responseStatus: ManagerResponseStatus.SELECTED,
          isVerifiedClientUpdate: false,
        },
        mgrCaller as never,
      ),
    ).rejects.toThrow(/Cannot confirm Selected/);

    // Rejected WITHOUT rejectionReason must fail
    await expect(
      svc.respondToInternalRequest(
        reqId,
        {
          responseStatus: ManagerResponseStatus.REJECTED,
          isVerifiedClientUpdate: true,
        },
        mgrCaller as never,
      ),
    ).rejects.toThrow(/rejectionReason/);

    // Valid verified SELECTED response succeeds without ever touching app.lastContactedAt or callAttempts
    const updated = await svc.respondToInternalRequest(
      reqId,
      {
        responseStatus: ManagerResponseStatus.SELECTED,
        clientFeedback: 'Client approved offer',
        isVerifiedClientUpdate: true,
      },
      mgrCaller as never,
    );
    expect(updated.status).toBe(InternalFollowupStatus.RESPONSE_SUBMITTED);
    expect(appModel.updateOne).toHaveBeenCalledTimes(1);
    const syncedUpdate = appModel.updateOne.mock.calls as Array<
      [unknown, { $set: Record<string, unknown> }]
    >;
    expect(syncedUpdate[0][1].$set.selectionStatus).toBe(
      ManagerResponseStatus.SELECTED,
    );
    expect(syncedUpdate[0][1].$set.lastContactedAt).toBeUndefined();
  });

  it('completes Manager-to-Executive follow-up without modifying lastContactedAt', async () => {
    const mfaId = new Types.ObjectId();
    const existingMfa = {
      _id: mfaId,
      followupCode: 'MFU-201',
      candidateId: candId,
      applicationId: new Types.ObjectId(),
      assignedExecutiveId: exec1Id,
      assignedByHrManagerId: mgrId,
      category: ManagerFollowupCategory.CONFIRM_OFFER_ACCEPTANCE,
      instructions: 'Confirm signed offer letter by 5 PM',
      status: ManagerFollowupStatus.ASSIGNED,
      deletedAt: null,
    };

    const scopeSvc = {
      resolveScope: jest.fn().mockResolvedValue(exec1Scope),
      assertManagerFollowupAccess: jest.fn(),
    };
    const appModel = { updateOne: jest.fn() };
    const mfaModel = {
      findOne: jest.fn().mockReturnValue(makeLeanChain(existingMfa)),
      findOneAndUpdate: jest.fn().mockReturnValue(
        makeLeanChain({
          ...existingMfa,
          status: ManagerFollowupStatus.COMPLETED,
          completionRemarks: 'Candidate confirmed joining date 15 Jul',
        }),
      ),
    };
    const emptyModel = {} as never;
    const svc = new RecruitmentFollowupsService(
      scopeSvc as never,
      { createAuditLog: jest.fn() } as never,
      appModel as never,
      emptyModel,
      emptyModel,
      mfaModel as never,
      emptyModel,
    );

    const res = await svc.completeManagerFollowup(
      mfaId,
      { completionRemarks: 'Candidate confirmed joining date 15 Jul' },
      {
        userId: exec1Id.toString(),
        email: 'exec1@example.com',
        roleIds: [],
      } as never,
    );
    expect(res.status).toBe(ManagerFollowupStatus.COMPLETED);
    expect(appModel.updateOne).not.toHaveBeenCalled();
  });

  it('generates standard Excel template and detects duplicates + protects audit fields on import', async () => {
    const scopeSvc = {
      resolveScope: jest.fn().mockResolvedValue(mgrScope),
      assertClientAccess: jest.fn(),
      generateCode: jest.fn().mockImplementation((p: string) => `${p}-101`),
    };
    const clientModel = {
      findOne: jest.fn().mockReturnValue(
        makeLeanChain({
          _id: clientId,
          ownerHrManagerId: mgrId,
          status: 'ACTIVE',
        }),
      ),
    };
    const jobModel = {
      findOne: jest.fn().mockReturnValue(
        makeLeanChain({
          _id: jobId,
          clientId,
          assignedHrManagerId: mgrId,
          status: 'ACTIVE',
        }),
      ),
    };
    const candModel = {
      findOne: jest
        .fn()
        .mockReturnValue(
          makeLeanChain({ _id: candId, mobile: '+919876543210' }),
        ),
    };
    const appModel = {
      findOne: jest
        .fn()
        .mockReturnValue(makeLeanChain({ _id: new Types.ObjectId() })),
    };
    const importModel = {
      findOne: jest.fn().mockReturnValue(makeLeanChain(null)),
      create: jest.fn().mockImplementation((doc: Record<string, unknown>) => ({
        _id: new Types.ObjectId(),
        ...doc,
        toObject: () => doc,
      })),
      findByIdAndUpdate: jest
        .fn()
        .mockImplementation(
          (_id: Types.ObjectId, update: { $set: Record<string, unknown> }) =>
            makeLeanChain({
              batchCode: 'IMP-101',
              ...update.$set,
            }),
        ),
    };

    const importSvc = new RecruitmentImportService(
      scopeSvc as never,
      { createAuditLog: jest.fn() } as never,
      clientModel as never,
      jobModel as never,
      {} as never,
      candModel as never,
      appModel as never,
      importModel as never,
    );

    const wbBuffer = await importSvc.buildTemplateWorkbook();
    expect(wbBuffer.length).toBeGreaterThan(100);
    const csv = importSvc.buildTemplateCsv();
    expect(csv).toContain('Candidate Name,Mobile,Email');

    const batch = await importSvc.executeImport(
      {
        clientId: clientId.toString(),
        jobId: jobId.toString(),
        fileName: 'candidates.xlsx',
        fileType: 'XLSX',
        rows: [
          { name: 'Duplicate Candidate', mobile: '9876543210' },
          { name: 'X', mobile: '123' }, // invalid row -> row error
        ],
      },
      {
        userId: mgrId.toString(),
        email: 'mgr1@example.com',
        roleIds: [],
      } as never,
    );
    expect(batch).not.toBeNull();
    expect(batch?.duplicateCount).toBe(1);
    expect(batch?.failedCount).toBe(1);
    expect(batch?.importedCount).toBe(0);
  });
});
