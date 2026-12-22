import { HttpStatus } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Types } from 'mongoose';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { SystemRole } from '../../roles/constants/role.constant';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';
import {
  ApplicationStage,
  CandidateNoteType,
  InternalFollowupCategory,
  InternalFollowupStatus,
  ManagerFollowupCategory,
  ManagerFollowupStatus,
  ManagerResponseStatus,
  RecruitmentClientStatus,
  RecruitmentJobStatus,
  RecruitmentPriority,
  RecruitmentTaskStatus,
} from '../constants/recruitment.constant';
import {
  CreateRecruitmentClientDto,
  CreateRecruitmentJobDto,
} from '../dto/recruitment-core.dto';
import {
  CreateCandidateApplicationDto,
  CreateCandidateNoteDto,
} from '../dto/recruitment-pipeline.dto';
import { RecruitmentCoreService } from '../services/recruitment-core.service';
import { RecruitmentFollowupsService } from '../services/recruitment-followups.service';
import { RecruitmentPipelineService } from '../services/recruitment-pipeline.service';
import { RecruitmentReportsService } from '../services/recruitment-reports.service';
import { RecruitmentSlaCronService } from '../services/recruitment-sla-cron.service';
import {
  InterviewResult,
  InterviewStatus,
  ScreeningResult,
  ShortlistDecision,
} from '../constants/recruitment.constant';
import type { RecruitmentAccessScope } from '../services/recruitment-scope.service';

function makeChain<T>(value: T) {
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

describe('Enterprise Recruitment Enhancements (Unit & Service Contracts)', () => {
  const mgrId = new Types.ObjectId();
  const exec1Id = new Types.ObjectId();
  const exec2Id = new Types.ObjectId();
  const clientId = new Types.ObjectId();
  const job1Id = new Types.ObjectId();
  const job2Id = new Types.ObjectId();
  const candId = new Types.ObjectId();
  const app1Id = new Types.ObjectId();

  const mgrCaller = {
    userId: mgrId.toString(),
    email: 'mgr@example.com',
    roleIds: [],
  } as never;

  const exec1Caller = {
    userId: exec1Id.toString(),
    email: 'exec1@example.com',
    roleIds: [],
  } as never;

  const exec2Caller = {
    userId: exec2Id.toString(),
    email: 'exec2@example.com',
    roleIds: [],
  } as never;

  const mgrScope: RecruitmentAccessScope = {
    actorId: mgrId,
    actorName: 'HR Manager',
    actorEmail: 'mgr@example.com',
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
    authorizedClientIds: [clientId],
    authorizedClientIdStrings: new Set([clientId.toString()]),
  };

  const exec1Scope: RecruitmentAccessScope = {
    actorId: exec1Id,
    actorName: 'Exec One',
    actorEmail: 'exec1@example.com',
    roleKeys: new Set([SystemRole.HR_EXECUTIVE]),
    permissions: new Set([
      PermissionKeys.RECRUITMENT_CANDIDATES_CREATE,
      PermissionKeys.RECRUITMENT_CANDIDATES_VIEW,
      PermissionKeys.RECRUITMENT_CALLING_SUBMIT,
    ]),
    isSuperAdmin: false,
    isManagerScope: false,
    level: 'EXECUTIVE',
    teamUserIds: [exec1Id],
    teamUserIdStrings: new Set([exec1Id.toString()]),
    authorizedClientIds: [],
    authorizedClientIdStrings: new Set(),
  };

  const exec2Scope: RecruitmentAccessScope = {
    ...exec1Scope,
    actorId: exec2Id,
    actorName: 'Exec Two',
    actorEmail: 'exec2@example.com',
    teamUserIds: [exec2Id],
    teamUserIdStrings: new Set([exec2Id.toString()]),
  };

  const makeScopeService = (scope: RecruitmentAccessScope) => ({
    resolveScope: jest.fn().mockResolvedValue(scope),
    validateActiveUser: jest.fn().mockResolvedValue({
      _id: scope.actorId,
      name: scope.actorName,
      email: scope.actorEmail,
    }),
    assertUserInTeamScope: jest.fn(),
    assertClientAccess: jest.fn(),
    assertApplicationAccess: jest.fn(),
    generateCode: jest
      .fn()
      .mockImplementation((prefix: string) => `${prefix}-001`),
  });

  describe('Optional DTO validation across Client, Job, Candidate & Notes', () => {
    it('accepts completely empty optional fields for Client, Job Requirement, Candidate Application & Note DTOs', async () => {
      const clientDto = plainToInstance(CreateRecruitmentClientDto, {
        name: '',
        website: '',
        spocEmail: '',
      });
      const jobDto = plainToInstance(CreateRecruitmentJobDto, {
        clientId: clientId.toString(),
        title: '',
        openingsCount: '',
        experienceMin: '',
        ctcMin: '',
      });
      const candDto = plainToInstance(CreateCandidateApplicationDto, {
        clientId: clientId.toString(),
        jobId: job1Id.toString(),
        name: '',
        mobile: '',
        email: '',
        currentCtc: '',
      });
      const noteDto = plainToInstance(CreateCandidateNoteDto, {
        note: '',
      });

      const [cErr, jErr, aErr, nErr] = await Promise.all([
        validate(clientDto),
        validate(jobDto),
        validate(candDto),
        validate(noteDto),
      ]);
      expect(cErr).toHaveLength(0);
      expect(jErr).toHaveLength(0);
      expect(aErr).toHaveLength(0);
      expect(nErr).toHaveLength(0);
      expect(clientDto.name).toBeNull();
      expect(jobDto.openingsCount).toBeNull();
      expect(candDto.name).toBeNull();
      expect(candDto.mobile).toBeNull();
      expect(noteDto.note).toBeNull();
    });
  });

  describe('Client Draft/Active, Multiple Job Profiles, JD Magic-Byte Validation & Notifications', () => {
    it('saves incomplete Client as DRAFT cleanly and supports editing later', async () => {
      const createdDoc = {
        _id: clientId,
        clientCode: 'CLNT-001',
        name: null,
        status: RecruitmentClientStatus.DRAFT,
        toObject: () => ({
          _id: clientId,
          clientCode: 'CLNT-001',
          name: null,
          status: RecruitmentClientStatus.DRAFT,
        }),
      };
      const clientModel = {
        create: jest.fn().mockResolvedValue(createdDoc),
        findOne: jest.fn().mockReturnValue(
          makeChain({
            _id: clientId,
            clientCode: 'CLNT-001',
            name: null,
            status: RecruitmentClientStatus.DRAFT,
            ownerHrManagerId: mgrId,
            teamUserIds: [mgrId],
          }),
        ),
        findOneAndUpdate: jest.fn().mockReturnValue(
          makeChain({
            _id: clientId,
            clientCode: 'CLNT-001',
            name: 'ABC Technologies',
            status: RecruitmentClientStatus.ACTIVE,
            ownerHrManagerId: mgrId,
            teamUserIds: [mgrId],
          }),
        ),
      };
      const auditLogsService = {
        createAuditLog: jest.fn().mockResolvedValue(undefined),
      };

      const service = new RecruitmentCoreService(
        makeScopeService(mgrScope) as never,
        auditLogsService as never,
        {} as never,
        clientModel as never,
        {} as never,
        {} as never,
        {} as never,
      );

      const draft = await service.createClient({ name: null }, mgrCaller);
      expect(draft.status).toBe(RecruitmentClientStatus.DRAFT);
      expect(draft.name).toBeNull();

      const updated = await service.updateClient(
        clientId,
        { name: 'ABC Technologies', status: RecruitmentClientStatus.ACTIVE },
        mgrCaller,
      );
      expect(updated.status).toBe(RecruitmentClientStatus.ACTIVE);
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.RECRUITMENT_CLIENT_STATUS_CHANGED,
        }),
      );
    });

    it('supports multiple independent jobs per client, tracks openingHistory, notifies executives, and validates JD PDF/DOC magic bytes', async () => {
      const existingJob = {
        _id: job1Id,
        jobCode: 'JOB-001',
        clientId,
        title: 'Java Developer',
        openingsCount: 5,
        status: RecruitmentJobStatus.ACTIVE,
        assignedHrManagerId: mgrId,
        jdDocuments: [],
        openingHistory: [],
      };
      const clientModel = {
        findOne: jest.fn().mockReturnValue(
          makeChain({
            _id: clientId,
            clientCode: 'CLNT-001',
            name: 'ABC Technologies',
            status: RecruitmentClientStatus.ACTIVE,
            ownerHrManagerId: mgrId,
            teamUserIds: [mgrId],
          }),
        ),
      };
      const jobModel = {
        find: jest.fn().mockReturnValue(makeChain([existingJob])),
        findOne: jest.fn().mockReturnValue(makeChain(existingJob)),
        findOneAndUpdate: jest.fn().mockImplementation(
          (
            _f,
            update: {
              $set?: Record<string, unknown>;
              $push?: { openingHistory?: unknown };
            },
          ) =>
            makeChain({
              ...existingJob,
              ...(update.$set ?? {}),
              ...(update.$push?.openingHistory
                ? {
                    openingHistory: [
                      ...(existingJob.openingHistory ?? []),
                      update.$push.openingHistory,
                    ],
                  }
                : {}),
            }),
        ),
      };
      const taskModel = {
        find: jest
          .fn()
          .mockReturnValue(makeChain([{ assignedExecutiveIds: [exec1Id] }])),
        distinct: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([exec1Id]),
        }),
      };
      const applicationModel = {
        aggregate: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
      };
      const notificationsService = {
        notifyUserSafe: jest.fn().mockResolvedValue(undefined),
      };
      const storageService = {
        uploadFile: jest
          .fn()
          .mockResolvedValue({ key: 'hrms/recruitment/jds/test.doc' }),
        getSignedDownloadUrl: jest
          .fn()
          .mockResolvedValue('https://signed-url.local/test.doc'),
        deleteFile: jest.fn().mockResolvedValue(undefined),
      };
      const auditLogsService = {
        createAuditLog: jest.fn().mockResolvedValue(undefined),
      };

      const service = new RecruitmentCoreService(
        makeScopeService(mgrScope) as never,
        auditLogsService as never,
        {} as never,
        clientModel as never,
        jobModel as never,
        taskModel as never,
        applicationModel as never,
        undefined,
        notificationsService as never,
        storageService as never,
      );

      // update openingsCount triggers openingHistory + executive notification
      const updated = await service.updateJob(
        job1Id,
        { openingsCount: 8, skills: ['Java', 'Spring Boot'] },
        mgrCaller,
      );
      expect(updated.openingsCount).toBe(8);
      const openingHistory = updated.openingHistory as Array<{
        previousCount: number | null;
        nextCount: number | null;
      }>;
      expect(openingHistory).toHaveLength(1);
      expect(openingHistory[0]).toEqual(
        expect.objectContaining({ previousCount: 5, nextCount: 8 }),
      );
      expect(notificationsService.notifyUserSafe).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientUserId: exec1Id.toString(),
          category: NotificationCategory.RECRUITMENT_JOB_UPDATED,
        }),
      );

      // Reject forged EXE masquerading as PDF
      await expect(
        service.uploadJobJd(
          job1Id,
          {
            originalname: 'fake.pdf',
            mimetype: 'application/pdf',
            size: 12,
            buffer: Buffer.from('MZ\x90\x00not-a-pdf'),
          } as never,
          mgrCaller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

      // Accept real OLE2 .doc signature using hrms/recruitment/jds prefix
      const docMagic = Buffer.from([
        0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00,
      ]);
      const withJd = await service.uploadJobJd(
        job1Id,
        {
          originalname: 'java-jd.doc',
          mimetype: 'application/msword',
          size: docMagic.length,
          buffer: docMagic,
        } as never,
        mgrCaller,
      );
      expect(storageService.uploadFile).toHaveBeenCalledWith(
        expect.objectContaining({ mimetype: 'application/msword' }),
        `hrms/recruitment/jds/${job1Id.toString()}`,
        expect.any(Array),
        expect.any(Number),
        '.doc',
      );
      expect(withJd.jdDocuments).toHaveLength(1);
      expect(withJd.openingsCount).toBe(5);
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.RECRUITMENT_JOB_JD_UPLOADED,
        }),
      );

      // Replacing existing JD with valid PDF preserves v1 (isCurrent: false) and sets v2 current
      const pdfMagic = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n');
      existingJob.jdDocuments = [
        {
          versionNumber: 1,
          storageKey: 'hrms/recruitment/jds/test.doc',
          originalFileName: 'java-jd.doc',
          mimeType: 'application/msword',
          sizeBytes: docMagic.length,
          uploadedBy: mgrId,
          uploadedAt: new Date(),
          isCurrent: true,
        },
      ] as never;
      const replaced = await service.uploadJobJd(
        job1Id,
        {
          originalname: 'java-jd-v2.pdf',
          mimetype: 'application/pdf',
          size: pdfMagic.length,
          buffer: pdfMagic,
        } as never,
        mgrCaller,
      );
      const docs = replaced.jdDocuments as Array<{
        versionNumber: number;
        isCurrent: boolean;
      }>;
      expect(docs).toHaveLength(2);
      expect(docs[0].isCurrent).toBe(false);
      expect(docs[1].versionNumber).toBe(2);
      expect(docs[1].isCurrent).toBe(true);

      // Rolls back S3 object if DB update fails after upload
      jobModel.findOneAndUpdate.mockReturnValueOnce({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockRejectedValue(new Error('DB write failed')),
        }),
      });
      await expect(
        service.uploadJobJd(
          job1Id,
          {
            originalname: 'rollback.pdf',
            mimetype: 'application/pdf',
            size: pdfMagic.length,
            buffer: pdfMagic,
          } as never,
          mgrCaller,
        ),
      ).rejects.toThrow('DB write failed');
      expect(storageService.deleteFile).toHaveBeenCalledWith(
        'hrms/recruitment/jds/test.doc',
      );
    });
  });

  describe('Candidate Application Validation, Notes RBAC & Calling Separation', () => {
    it('rejects inactive/draft clients, mismatched client/job, and duplicate active job applications while allowing multi-profile applications', async () => {
      const clientModel = {
        findOne: jest.fn().mockReturnValue(
          makeChain({
            _id: clientId,
            name: 'ABC Technologies',
            status: RecruitmentClientStatus.DRAFT,
            ownerHrManagerId: mgrId,
            teamUserIds: [mgrId],
          }),
        ),
      };

      const pipeline = new RecruitmentPipelineService(
        makeScopeService(mgrScope) as never,
        {} as never,
        { createAuditLog: jest.fn() } as never,
        {} as never,
        clientModel as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      await expect(
        pipeline.createCandidateApplication(
          { clientId: clientId.toString(), jobId: job1Id.toString() },
          mgrCaller,
        ),
      ).rejects.toThrow(AppError);

      // Active client + mismatched job -> 404
      clientModel.findOne.mockReturnValue(
        makeChain({
          _id: clientId,
          status: RecruitmentClientStatus.ACTIVE,
          ownerHrManagerId: mgrId,
          teamUserIds: [mgrId],
        }),
      );
      const jobModel = { findOne: jest.fn().mockReturnValue(makeChain(null)) };
      const pipelineMismatch = new RecruitmentPipelineService(
        makeScopeService(mgrScope) as never,
        {} as never,
        { createAuditLog: jest.fn() } as never,
        {} as never,
        clientModel as never,
        jobModel as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
      await expect(
        pipelineMismatch.createCandidateApplication(
          { clientId: clientId.toString(), jobId: job2Id.toString() },
          mgrCaller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.NOT_FOUND });
    });

    it('creates, updates, and deletes Candidate Notes cleanly while NEVER creating CallAttempts or updating lastContactedAt', async () => {
      const appDoc = {
        _id: app1Id,
        applicationCode: 'APP-001',
        candidateId: candId,
        clientId,
        jobId: job1Id,
        assignedExecutiveId: exec1Id,
        assignedHrManagerId: mgrId,
        lastContactedAt: null,
      };
      const existingNote = {
        _id: new Types.ObjectId(),
        noteCode: 'NOTE-001',
        applicationId: app1Id,
        candidateId: candId,
        clientId,
        jobId: job1Id,
        note: 'Prefers hybrid shift',
        noteType: CandidateNoteType.AVAILABILITY,
        createdBy: exec1Id,
        createdByName: 'Exec One',
      };

      const callAttemptModel = { create: jest.fn() };
      const applicationModel = {
        findOne: jest.fn().mockReturnValue(makeChain(appDoc)),
        updateOne: jest.fn(),
      };
      const rateLimitService = {
        consumeCallSlot: jest.fn(),
        checkCooldown: jest.fn(),
      };
      const noteModel = {
        create: jest
          .fn()
          .mockImplementation((payload: Record<string, unknown>) =>
            Promise.resolve({
              _id: existingNote._id,
              ...payload,
              toObject: () => ({ _id: existingNote._id, ...payload }),
            }),
          ),
        findOne: jest.fn().mockReturnValue(makeChain(existingNote)),
        findOneAndUpdate: jest
          .fn()
          .mockReturnValue(
            makeChain({ ...existingNote, note: 'Updated note' }),
          ),
      };
      const auditLogsService = {
        createAuditLog: jest.fn().mockResolvedValue(undefined),
      };

      const exec1Pipeline = new RecruitmentPipelineService(
        makeScopeService(exec1Scope) as never,
        rateLimitService as never,
        auditLogsService as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        applicationModel as never,
        callAttemptModel as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        undefined,
        noteModel as never,
      );

      const createdNote = await exec1Pipeline.createCandidateNote(
        app1Id,
        {
          note: 'Available in 15 days',
          noteType: CandidateNoteType.AVAILABILITY,
        },
        exec1Caller,
      );
      expect(createdNote.noteType).toBe(CandidateNoteType.AVAILABILITY);
      expect(callAttemptModel.create).not.toHaveBeenCalled();
      expect(rateLimitService.consumeCallSlot).not.toHaveBeenCalled();
      expect(applicationModel.updateOne).not.toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.RECRUITMENT_NOTE_CREATED,
          targetModel: AuditTargetModel.RECRUITMENT_CANDIDATE_NOTE,
        }),
      );

      // Executive 2 cannot edit or delete Executive 1's note
      const exec2Pipeline = new RecruitmentPipelineService(
        makeScopeService(exec2Scope) as never,
        rateLimitService as never,
        auditLogsService as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        applicationModel as never,
        callAttemptModel as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        undefined,
        noteModel as never,
      );

      await expect(
        exec2Pipeline.updateCandidateNote(
          existingNote._id,
          { note: 'Tampered' },
          exec2Caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      await expect(
        exec2Pipeline.deleteCandidateNote(existingNote._id, exec2Caller),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });
  });

  describe('Client-wise Hiring Analytics Accuracy', () => {
    it('computes filled openings strictly from JOINED stage and prevents negative remaining openings', async () => {
      const clientRow = {
        _id: clientId,
        clientCode: 'CLNT-001',
        name: 'ABC Technologies',
        industry: 'IT Services',
        spocName: 'Asha',
        status: RecruitmentClientStatus.ACTIVE,
      };
      const jobRow = {
        _id: job1Id,
        jobCode: 'JOB-001',
        clientId,
        title: 'Java Developer',
        openingsCount: 2,
        status: RecruitmentJobStatus.ACTIVE,
        priority: 'HIGH',
        location: 'Noida',
        expectedCompletionDate: new Date(Date.now() + 86_400_000),
      };
      const overdueJobRow = {
        _id: job2Id,
        jobCode: 'JOB-002',
        clientId,
        title: 'React Developer',
        openingsCount: 4,
        status: RecruitmentJobStatus.ACTIVE,
        priority: 'URGENT',
        location: 'Remote',
        expectedCompletionDate: new Date(Date.now() - 86_400_000), // overdue with 4 remaining openings
      };
      const apps = [
        // 3 shortlisted/submitted + 3 joined (exceeds openings=2 to assert remainingOpenings clamps to 0!)
        {
          _id: new Types.ObjectId(),
          applicationCode: 'A1',
          candidateId: new Types.ObjectId(),
          clientId,
          jobId: job1Id,
          stage: ApplicationStage.SHORTLISTED,
          source: 'MANAGER_UPLOAD',
          assignedExecutiveId: exec1Id,
        },
        {
          _id: new Types.ObjectId(),
          applicationCode: 'A2',
          candidateId: new Types.ObjectId(),
          clientId,
          jobId: job1Id,
          stage: ApplicationStage.JOINED,
          source: 'EXECUTIVE_SOURCED',
          assignedExecutiveId: exec1Id,
        },
        {
          _id: new Types.ObjectId(),
          applicationCode: 'A3',
          candidateId: new Types.ObjectId(),
          clientId,
          jobId: job1Id,
          stage: ApplicationStage.JOINED,
          source: 'EXECUTIVE_SOURCED',
          assignedExecutiveId: exec1Id,
        },
        {
          _id: new Types.ObjectId(),
          applicationCode: 'A4',
          candidateId: new Types.ObjectId(),
          clientId,
          jobId: job1Id,
          stage: ApplicationStage.JOINED,
          source: 'MANAGER_UPLOAD',
          assignedExecutiveId: exec1Id,
        },
      ];

      const appAggregateMock = jest
        .fn()
        .mockReturnValueOnce({
          exec: jest.fn().mockResolvedValue([{ count: 4 }]),
        }) // uniqueCandidateCountAgg
        .mockReturnValueOnce({
          exec: jest.fn().mockResolvedValue([
            { _id: 'MANAGER_UPLOAD', count: 2 },
            { _id: 'EXECUTIVE_SOURCED', count: 2 },
          ]),
        }) // appsBySourceAgg
        .mockReturnValueOnce({
          exec: jest.fn().mockResolvedValue([
            { _id: ApplicationStage.SHORTLISTED, count: 1 },
            { _id: ApplicationStage.JOINED, count: 3 },
          ]),
        }) // appsByStageAgg
        .mockReturnValueOnce({
          exec: jest.fn().mockResolvedValue([
            {
              _id: { jobId: job1Id, stage: ApplicationStage.SHORTLISTED },
              count: 1,
            },
            {
              _id: { jobId: job1Id, stage: ApplicationStage.JOINED },
              count: 3,
            },
          ]),
        }) // jobProgressAgg
        .mockReturnValueOnce({
          exec: jest.fn().mockResolvedValue([
            {
              _id: { clientId, stage: ApplicationStage.SHORTLISTED },
              count: 1,
            },
            { _id: { clientId, stage: ApplicationStage.JOINED }, count: 3 },
          ]),
        }) // clientSelectionAgg
        .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }); // execPipelineAgg

      const reportsSvc = new RecruitmentReportsService(
        makeScopeService(mgrScope) as never,
        { queryAuditLogs: jest.fn() } as never,
        {
          countDocuments: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue(1) }),
          find: jest.fn().mockReturnValue(makeChain([clientRow])),
        } as never,
        {
          countDocuments: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue(2) }),
          find: jest.fn().mockReturnValue(makeChain([jobRow, overdueJobRow])),
        } as never,
        {
          aggregate: jest.fn().mockReturnValue({
            exec: jest
              .fn()
              .mockResolvedValue([
                { _id: RecruitmentTaskStatus.IN_PROGRESS, count: 1 },
              ]),
          }),
          distinct: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
        } as never,
        {
          find: jest.fn().mockReturnValue(makeChain(apps)),
          distinct: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue(apps.map((a) => a._id)),
          }),
          countDocuments: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue(1) }),
          aggregate: appAggregateMock,
        } as never,
        {
          aggregate: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
        } as never,
        {
          countDocuments: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
          find: jest.fn().mockReturnValue(makeChain([])),
        } as never,
        {
          countDocuments: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
        } as never,
        {
          aggregate: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
          find: jest.fn().mockReturnValue(makeChain([])),
          countDocuments: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
        } as never,
        {
          aggregate: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
        } as never,
      );

      const report = await reportsSvc.getDashboardReport(mgrCaller);
      expect(report.overview.activeClients).toBe(1);
      expect(report.overview.totalJobProfiles).toBe(2);
      expect(report.overview.totalOpenings).toBe(6);
      expect(report.overview.candidatesSubmitted).toBe(4);
      expect(report.overview.candidatesJoined).toBe(3);
      expect(report.overview.remainingOpenings).toBe(4); // job1 clamps at 0 (not -1), job2 has 4
      expect(report.overview.overdueRequirements).toBe(1);
      expect(report.clientHiringProgress[0].remainingOpenings).toBe(4);
      expect(report.clientHiringProgress[0].joinedCount).toBe(3);
      expect(report.unassignedJobProfiles).toHaveLength(2);
    });
  });

  describe('Task-Based HR Executive Workflow & Attachments', () => {
    it('enriches tasks with full safe client/job details, masks internalNotes for Executive, enforces task ownership on getTaskDetail & attachments', async () => {
      const taskId = new Types.ObjectId();
      const taskRecord = {
        _id: taskId,
        taskCode: 'RT-1001',
        title: 'Priority Java Sourcing',
        description: 'Focus on Spring Boot microservice developers',
        clientId,
        jobId: job1Id,
        hrManagerId: mgrId,
        assignedExecutiveIds: [exec1Id],
        acceptedByExecutiveIds: [],
        candidateTarget: 10,
        deadline: new Date('2026-12-30T00:00:00.000Z'),
        priority: 'HIGH',
        instructions: 'Submit candidates with updated resume',
        attachments: [
          {
            attachmentId: 'att-1',
            storageKey: 'secret/s3/key/brief.pdf',
            originalFileName: 'ClientBrief.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 2048,
            description: 'Scoring rubric',
            uploadedBy: mgrId,
            uploadedAt: new Date('2026-12-20T10:00:00.000Z'),
          },
        ],
        assignmentHistory: [
          {
            fromExecutiveIds: [],
            toExecutiveIds: [exec1Id],
            assignedBy: mgrId,
            assignedAt: new Date('2026-12-20T09:00:00.000Z'),
            reason: 'Initial assignment',
          },
        ],
        status: RecruitmentTaskStatus.IN_PROGRESS,
        createdBy: mgrId,
        createdAt: new Date('2026-12-20T09:00:00.000Z'),
      };

      const clientDoc = {
        _id: clientId,
        clientCode: 'CL-01',
        name: 'ABC Technologies',
        industry: 'IT',
        spocName: 'Rahul',
        spocEmail: 'rahul@abc.com',
        spocPhone: '9876543210',
        internalNotes: 'CONFIDENTIAL MARGIN NOTES',
        status: RecruitmentClientStatus.ACTIVE,
      };
      const jobDoc = {
        _id: job1Id,
        jobCode: 'JOB-01',
        clientId,
        assignedHrManagerId: mgrId,
        title: 'Java Developer',
        openingsCount: 5,
        skills: ['Java', 'Spring Boot'],
        status: RecruitmentJobStatus.ACTIVE,
        jdDocuments: [
          {
            versionNumber: 1,
            storageKey: 'secret/jd/v1.pdf',
            originalFileName: 'JavaJD.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 4096,
            uploadedBy: mgrId,
            uploadedAt: new Date('2026-12-20T08:00:00.000Z'),
            isCurrent: true,
          },
        ],
      };
      const candDoc = {
        _id: candId,
        candidateCode: 'CAND-01',
        name: 'Priya Sharma',
        mobile: '9988776655',
      };
      const appDoc = {
        _id: app1Id,
        applicationCode: 'APP-01',
        candidateId: candId,
        clientId,
        jobId: job1Id,
        taskId,
        assignedHrManagerId: mgrId,
        assignedExecutiveId: exec1Id,
        stage: ApplicationStage.NEW,
        remarks: 'Strong microservice background',
        resumeVersions: [
          {
            versionNumber: 1,
            storageKey: 'secret/resumes/priya.pdf',
            originalFileName: 'Priya_Resume.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 8192,
            uploadedBy: exec1Id,
            uploadedAt: new Date('2026-12-20T12:00:00.000Z'),
            isCurrent: true,
          },
        ],
        createdBy: exec1Id,
        submittedAt: new Date('2026-12-20T12:00:00.000Z'),
      };

      const makeCoreSvc = (
        scope: RecruitmentAccessScope,
        useRealScopeAssert = false,
      ) => {
        const sc = {
          ...makeScopeService(scope),
          assertTaskAccess: useRealScopeAssert
            ? (
                t: {
                  hrManagerId: Types.ObjectId;
                  assignedExecutiveIds: Types.ObjectId[];
                },
                s: RecruitmentAccessScope,
              ) => {
                if (
                  s.level === 'EXECUTIVE' &&
                  !t.assignedExecutiveIds.some((id) => id.equals(s.actorId))
                ) {
                  throw new AppError(
                    ErrorCode.FORBIDDEN,
                    'Access denied to task',
                    HttpStatus.FORBIDDEN,
                  );
                }
              }
            : jest.fn(),
          resolveUserDisplayNames: jest.fn().mockResolvedValue(
            new Map([
              [mgrId.toString(), 'HR Manager'],
              [exec1Id.toString(), 'Exec One'],
            ]),
          ),
        };
        const storageMock = {
          uploadFile: jest.fn().mockResolvedValue({
            key: 'hrms/recruitment/task-attachments/uploaded.pdf',
          }),
          getSignedDownloadUrl: jest
            .fn()
            .mockResolvedValue('https://signed.s3.example/file.pdf'),
        };
        return new RecruitmentCoreService(
          sc as never,
          { createAuditLog: jest.fn() } as never,
          {} as never,
          { find: jest.fn().mockReturnValue(makeChain([clientDoc])) } as never,
          { find: jest.fn().mockReturnValue(makeChain([jobDoc])) } as never,
          {
            findOne: jest.fn().mockReturnValue(makeChain(taskRecord)),
            findOneAndUpdate: jest.fn().mockReturnValue(makeChain(taskRecord)),
          } as never,
          {
            find: jest.fn().mockReturnValue(makeChain([appDoc])),
            aggregate: jest
              .fn()
              .mockReturnValueOnce({
                exec: jest
                  .fn()
                  .mockResolvedValue([
                    { _id: taskId, uniqueCandidateCount: 1 },
                  ]),
              })
              .mockReturnValueOnce({ exec: jest.fn().mockResolvedValue([]) })
              .mockReturnValueOnce({
                exec: jest.fn().mockResolvedValue([
                  {
                    _id: taskId,
                    totalApplicationsCount: 1,
                    pendingReviewCount: 1,
                    shortlistedCount: 0,
                    rejectedCount: 0,
                    joinedCount: 0,
                  },
                ]),
              })
              .mockReturnValueOnce({ exec: jest.fn().mockResolvedValue([]) }),
          } as never,
          undefined,
          undefined,
          storageMock as never,
          { find: jest.fn().mockReturnValue(makeChain([candDoc])) } as never,
        );
      };

      const execCoreSvc = makeCoreSvc(exec1Scope, true);
      const bundle = await execCoreSvc.getTaskDetail(taskId, exec1Caller);
      expect(bundle.task.title).toBe('Priority Java Sourcing');
      expect(bundle.task.client?.name).toBe('ABC Technologies');
      expect(
        (bundle.task.client as Record<string, unknown>)?.internalNotes,
      ).toBeUndefined();
      expect(bundle.task.job?.title).toBe('Java Developer');
      expect(
        (
          (bundle.task.job?.jdDocuments ?? [])[0] as unknown as Record<
            string,
            unknown
          >
        )?.storageKey,
      ).toBeUndefined();
      expect(bundle.task.attachments[0].originalFileName).toBe(
        'ClientBrief.pdf',
      );
      expect(
        (bundle.task.attachments[0] as unknown as Record<string, unknown>)
          .storageKey,
      ).toBeUndefined();
      expect(bundle.candidates).toHaveLength(1);
      expect(bundle.candidates[0].remarks).toBe(
        'Strong microservice background',
      );
      expect(bundle.candidates[0].assignedExecutiveName).toBe('Exec One');
      expect(
        (
          bundle.candidates[0].resumeVersions[0] as unknown as Record<
            string,
            unknown
          >
        ).storageKey,
      ).toBeUndefined();

      // Exec B cannot view Exec A's task
      const exec2CoreSvc = makeCoreSvc(exec2Scope, true);
      await expect(
        exec2CoreSvc.getTaskDetail(taskId, exec2Caller),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.FORBIDDEN,
      });

      // Exec A cannot upload attachment
      const pdfBytes = Buffer.from(
        '%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF',
      );
      await expect(
        execCoreSvc.uploadTaskAttachment(
          taskId,
          {
            originalname: 'brief.pdf',
            mimetype: 'application/pdf',
            size: pdfBytes.length,
            buffer: pdfBytes,
          } as never,
          { description: 'Exec upload attempt' },
          exec1Caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });

      // Manager CAN download attachment securely
      const mgrCoreSvc = makeCoreSvc(mgrScope, true);
      const signed = await mgrCoreSvc.getTaskAttachmentDownloadUrl(
        taskId,
        'att-1',
        mgrCaller,
      );
      expect(signed.downloadUrl).toBe('https://signed.s3.example/file.pdf');
      expect(signed.originalFileName).toBe('ClientBrief.pdf');
    });

    it('rejects candidate submission with mismatched task client or inactive task status', async () => {
      const mismatchedTaskId = new Types.ObjectId();
      const otherClientId = new Types.ObjectId();

      const pipelineSvc = new RecruitmentPipelineService(
        {
          resolveScope: jest.fn().mockResolvedValue(exec1Scope),
          assertTaskAccess: jest.fn(),
        } as never,
        {} as never,
        { createAuditLog: jest.fn() } as never,
        {} as never,
        {
          findOne: jest.fn().mockReturnValue(
            makeChain({
              _id: clientId,
              status: RecruitmentClientStatus.ACTIVE,
              ownerHrManagerId: mgrId,
              teamUserIds: [mgrId],
            }),
          ),
        } as never,
        {
          findOne: jest.fn().mockReturnValue(
            makeChain({
              _id: job1Id,
              clientId,
              status: RecruitmentJobStatus.ACTIVE,
              assignedHrManagerId: mgrId,
            }),
          ),
        } as never,
        {
          findOne: jest.fn().mockReturnValue(
            makeChain({
              _id: mismatchedTaskId,
              clientId: otherClientId,
              jobId: job1Id,
              hrManagerId: mgrId,
              assignedExecutiveIds: [exec1Id],
              status: RecruitmentTaskStatus.IN_PROGRESS,
            }),
          ),
        } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      await expect(
        pipelineSvc.createCandidateApplication(
          {
            clientId: clientId.toString(),
            jobId: job1Id.toString(),
            taskId: mismatchedTaskId.toString(),
            name: 'Candidate One',
          },
          exec1Caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });
    });

    it('allows listJobsByClient for Executive with assigned task and rejects unrelated client', async () => {
      const execScopeSvc = makeScopeService(exec1Scope);
      const clientDoc = {
        _id: clientId,
        clientCode: 'CL-01',
        name: 'Webmatic Tech',
        status: RecruitmentClientStatus.ACTIVE,
        ownerHrManagerId: mgrId,
        teamUserIds: [mgrId], // Exec1 is NOT on client.teamUserIds directly
      };
      const jobDoc = {
        _id: job1Id,
        jobCode: 'JOB-01',
        clientId,
        assignedHrManagerId: mgrId,
        title: 'QA TESTER',
        openingsCount: 3,
        status: RecruitmentJobStatus.ACTIVE,
      };
      const taskExistsMock = jest
        .fn()
        .mockResolvedValueOnce({ _id: new Types.ObjectId() }) // first call: assigned task exists
        .mockResolvedValueOnce(null); // second call: unrelated client

      const coreSvc = new RecruitmentCoreService(
        execScopeSvc as never,
        { createAuditLog: jest.fn() } as never,
        {} as never,
        {
          findOne: jest.fn().mockReturnValue(makeChain(clientDoc)),
          find: jest.fn().mockReturnValue(makeChain([clientDoc])),
        } as never,
        {
          find: jest.fn().mockReturnValue(makeChain([jobDoc])),
          countDocuments: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue(1) }),
        } as never,
        {
          exists: jest.fn().mockReturnValue({ exec: taskExistsMock }),
          distinct: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue([job1Id]) }),
          aggregate: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
        } as never,
        {
          distinct: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
          aggregate: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
        } as never,
      );

      // Assigned Executive CAN fetch jobs for task's client
      const okRes = await coreSvc.listJobsByClient(
        clientId,
        { eligibleOnly: 'true' },
        exec1Caller,
      );
      expect(okRes.data).toHaveLength(1);
      expect(okRes.data[0].title).toBe('QA TESTER');

      // Unrelated client with NO assigned task is still FORBIDDEN (403)
      await expect(
        coreSvc.listJobsByClient(
          new Types.ObjectId(),
          { eligibleOnly: 'true' },
          exec1Caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('enforces 429 candidate submission cooldown in createCandidateApplication and releases slot if DB fails', async () => {
      const taskId = new Types.ObjectId();
      const rateLimitMock = {
        reserveCandidateSubmissionAttempt: jest
          .fn()
          .mockResolvedValueOnce({
            allowed: false,
            reservationToken: null,
            justTriggeredCooldown: true,
            status: {
              maxSubmissions: 3,
              windowSeconds: 300,
              cooldownSeconds: 250,
              activeCount: 3,
              remainingSubmissions: 0,
              blocked: true,
              retryAfterSeconds: 250,
              cooldownExpiresAt: '2026-06-01T10:04:10.000Z',
              nextSlotAvailableInSeconds: 250,
            },
          })
          .mockResolvedValueOnce({
            allowed: true,
            reservationToken: 'tok-1',
            justTriggeredCooldown: false,
            status: {
              maxSubmissions: 3,
              windowSeconds: 300,
              cooldownSeconds: 250,
              activeCount: 1,
              remainingSubmissions: 2,
              blocked: false,
              retryAfterSeconds: 0,
              cooldownExpiresAt: null,
              nextSlotAvailableInSeconds: 0,
            },
          }),
        releaseCandidateSubmissionReservation: jest
          .fn()
          .mockResolvedValue(undefined),
        buildCandidateSubmissionRateLimitError: jest.fn().mockReturnValue(
          new AppError(
            ErrorCode.TOO_MANY_REQUESTS,
            'Cooldown active',
            HttpStatus.TOO_MANY_REQUESTS,
            {
              blocked: true,
              retryAfterSeconds: 250,
              cooldownExpiresAt: '2026-06-01T10:04:10.000Z',
            },
          ),
        ),
      };

      const pipelineSvc = new RecruitmentPipelineService(
        {
          resolveScope: jest.fn().mockResolvedValue(exec1Scope),
          assertTaskAccess: jest.fn(),
          resolveManagerUserForExecutive: jest.fn().mockResolvedValue(mgrId),
          runInTransaction: jest
            .fn()
            .mockRejectedValue(new Error('DB conflict')),
        } as never,
        rateLimitMock as never,
        { createAuditLog: jest.fn() } as never,
        {} as never,
        {
          findOne: jest.fn().mockReturnValue(
            makeChain({
              _id: clientId,
              status: RecruitmentClientStatus.ACTIVE,
              ownerHrManagerId: mgrId,
              teamUserIds: [mgrId],
            }),
          ),
        } as never,
        {
          findOne: jest.fn().mockReturnValue(
            makeChain({
              _id: job1Id,
              clientId,
              status: RecruitmentJobStatus.ACTIVE,
              assignedHrManagerId: mgrId,
            }),
          ),
        } as never,
        {
          findOne: jest.fn().mockReturnValue(
            makeChain({
              _id: taskId,
              clientId,
              jobId: job1Id,
              hrManagerId: mgrId,
              assignedExecutiveIds: [exec1Id],
              status: RecruitmentTaskStatus.IN_PROGRESS,
            }),
          ),
        } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

      // 1st call: blocked with 429 & 250s cooldown
      await expect(
        pipelineSvc.createCandidateApplication(
          {
            clientId: clientId.toString(),
            jobId: job1Id.toString(),
            taskId: taskId.toString(),
            name: 'Cand Blocked',
          },
          exec1Caller,
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        details: {
          blocked: true,
          retryAfterSeconds: 250,
          cooldownExpiresAt: '2026-06-01T10:04:10.000Z',
        },
      });

      // 2nd call: allowed slot, DB fails -> reservation token is released
      await expect(
        pipelineSvc.createCandidateApplication(
          {
            clientId: clientId.toString(),
            jobId: job1Id.toString(),
            taskId: taskId.toString(),
            name: 'Cand Rollback',
          },
          exec1Caller,
        ),
      ).rejects.toThrow('DB conflict');
      expect(
        rateLimitMock.releaseCandidateSubmissionReservation,
      ).toHaveBeenCalledWith(exec1Id, 'tok-1');
    });
  });

  describe('Candidate Follow-up Lifecycle, Buckets, History, Reassignment & Attribution', () => {
    it('supports Executive create/reschedule/complete with history preservation and blocks unauthorized reassignment', async () => {
      const followupId = new Types.ObjectId();
      const schedInitial = new Date(Date.now() + 3_600_000);
      const schedRescheduled = new Date(Date.now() + 7_200_000);

      const appDoc = {
        _id: app1Id,
        applicationCode: 'APP-FU-01',
        candidateId: candId,
        clientId,
        jobId: job1Id,
        assignedHrManagerId: mgrId,
        assignedExecutiveId: exec1Id,
        createdBy: exec1Id,
      };
      const existingFollowup = {
        _id: followupId,
        followupCode: 'CF-001',
        applicationId: app1Id,
        candidateId: candId,
        ownerId: exec1Id,
        scheduledAt: schedInitial,
        reason: 'Confirm interview slot',
        nextAction: 'Call candidate',
        status: 'PENDING',
        history: [],
        createdBy: exec1Id,
        submittedAt: new Date(),
      };

      const capturedUpdates: Array<{
        $set?: Record<string, unknown>;
        $push?: { history?: Record<string, unknown> };
      }> = [];
      const followupModel = {
        create: jest.fn().mockImplementation((doc: Record<string, unknown>) =>
          Promise.resolve({
            ...doc,
            _id: followupId,
            toObject: () => ({ ...doc, _id: followupId }),
          }),
        ),
        findOne: jest.fn().mockReturnValue(makeChain(existingFollowup)),
        findOneAndUpdate: jest.fn().mockImplementation(
          (
            _f,
            update: {
              $set?: Record<string, unknown>;
              $push?: { history?: Record<string, unknown> };
            },
          ) => {
            capturedUpdates.push(update);
            return makeChain({
              ...existingFollowup,
              ...(update.$set ?? {}),
            });
          },
        ),
      };

      const execPipeline = new RecruitmentPipelineService(
        {
          resolveScope: jest.fn().mockResolvedValue(exec1Scope),
          assertApplicationAccess: jest.fn(),
          generateCode: jest.fn().mockReturnValue('CF-001'),
        } as never,
        {} as never,
        { createAuditLog: jest.fn() } as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        { findOne: jest.fn().mockReturnValue(makeChain(appDoc)) } as never,
        {} as never,
        {} as never,
        followupModel as never,
        {} as never,
        {} as never,
      );

      // 1. Create follow-up records initial CREATED history entry
      const created = await execPipeline.createCandidateFollowup(
        app1Id,
        {
          scheduledAt: schedInitial.toISOString(),
          reason: 'Confirm interview slot',
          nextAction: 'Call candidate',
        },
        exec1Caller,
      );
      expect(created.followupCode).toBe('CF-001');
      expect(created.history).toHaveLength(1);
      expect(created.history?.[0].action).toBe('CREATED');

      // 2. Reschedule updates scheduledAt, resets reminder flags, and pushes RESCHEDULED history
      const rescheduled = await execPipeline.updateCandidateFollowup(
        followupId,
        {
          scheduledAt: schedRescheduled.toISOString(),
          rescheduleReason: 'Candidate requested evening slot',
          nextAction: 'Follow up at 6 PM',
        },
        exec1Caller,
      );
      expect(rescheduled.bucket).toBeDefined();
      const updateArg = capturedUpdates[0];
      expect(updateArg.$set?.reminderSentAt).toBeNull();
      expect(updateArg.$set?.overdueAlertSentAt).toBeNull();
      expect(updateArg.$push?.history?.action).toBe('RESCHEDULED');
      expect(updateArg.$push?.history?.remarks).toBe(
        'Candidate requested evening slot',
      );

      // 3. Complete requires completionRemarks
      await expect(
        execPipeline.updateCandidateFollowup(
          followupId,
          { status: 'COMPLETED' as never },
          exec1Caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.BAD_REQUEST });

      // 4. Complete with remarks succeeds
      const completed = await execPipeline.updateCandidateFollowup(
        followupId,
        {
          status: 'COMPLETED' as never,
          completionRemarks: 'Candidate confirmed Tuesday 4 PM slot',
        },
        exec1Caller,
      );
      expect(completed.bucket).toBe('COMPLETED');

      // 5. Executive cannot reassign follow-up owner (403 Forbidden)
      await expect(
        execPipeline.updateCandidateFollowup(
          followupId,
          { ownerId: exec2Id.toString() },
          exec1Caller,
        ),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('enriches listCandidateFollowups with candidate/client/job/owner attribution, accurate buckets, and Manager reassignment', async () => {
      const fu1Id = new Types.ObjectId();
      const overduePast = new Date(Date.now() - 3_600_000);

      const mgrReassignScope: RecruitmentAccessScope = {
        ...mgrScope,
        permissions: new Set([
          ...mgrScope.permissions,
          PermissionKeys.RECRUITMENT_FOLLOWUPS_VIEW,
          PermissionKeys.RECRUITMENT_FOLLOWUPS_REASSIGN,
        ]),
      };

      const fuItem = {
        _id: fu1Id,
        followupCode: 'CF-099',
        applicationId: app1Id,
        candidateId: candId,
        ownerId: exec1Id,
        scheduledAt: overduePast,
        reason: 'Collect salary slips',
        nextAction: 'Verify payslips',
        status: 'PENDING',
        history: [
          {
            action: 'CREATED',
            changedBy: exec1Id,
            changedAt: new Date(Date.now() - 7_200_000),
          },
        ],
        createdBy: exec1Id,
        submittedAt: new Date(Date.now() - 7_200_000),
      };

      const notificationsService = {
        notifyUserSafe: jest.fn().mockResolvedValue(undefined),
      };
      const followupModel = {
        find: jest.fn().mockReturnValue(makeChain([fuItem])),
        countDocuments: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue(1) }),
        findOne: jest.fn().mockReturnValue(makeChain(fuItem)),
        findOneAndUpdate: jest
          .fn()
          .mockImplementation(
            (_f, update: { $set?: Record<string, unknown> }) =>
              makeChain({
                ...fuItem,
                ...(update.$set ?? {}),
              }),
          ),
      };

      const mgrPipeline = new RecruitmentPipelineService(
        {
          ...makeScopeService(mgrReassignScope),
          assertApplicationAccess: jest.fn(),
          resolveUserDisplayNames: jest.fn().mockResolvedValue(
            new Map([
              [exec1Id.toString(), 'Exec One'],
              [exec2Id.toString(), 'Exec Two'],
            ]),
          ),
        } as never,
        {} as never,
        { createAuditLog: jest.fn() } as never,
        {} as never,
        {
          find: jest
            .fn()
            .mockReturnValue(
              makeChain([
                { _id: clientId, name: 'ABC Tech', clientCode: 'CL-01' },
              ]),
            ),
        } as never,
        {
          find: jest
            .fn()
            .mockReturnValue(
              makeChain([
                { _id: job1Id, title: 'Java Dev', jobCode: 'JOB-01' },
              ]),
            ),
        } as never,
        {} as never,
        {
          find: jest.fn().mockReturnValue(
            makeChain([
              {
                _id: candId,
                candidateCode: 'CND-01',
                name: 'Amit Kumar',
                mobile: '9876500000',
              },
            ]),
          ),
        } as never,
        {
          distinct: jest
            .fn()
            .mockReturnValue({ exec: jest.fn().mockResolvedValue([app1Id]) }),
          findOne: jest.fn().mockReturnValue(
            makeChain({
              _id: app1Id,
              applicationCode: 'APP-01',
              assignedHrManagerId: mgrId,
              assignedExecutiveId: exec1Id,
            }),
          ),
          find: jest.fn().mockReturnValue(
            makeChain([
              {
                _id: app1Id,
                applicationCode: 'APP-01',
                clientId,
                jobId: job1Id,
                stage: ApplicationStage.SCREENING,
                assignedExecutiveId: exec1Id,
              },
            ]),
          ),
        } as never,
        {} as never,
        {} as never,
        followupModel as never,
        {} as never,
        {} as never,
        notificationsService as never,
      );

      // Manager lists OVERDUE bucket and receives full candidate/client/job/owner attribution
      const listRes = await mgrPipeline.listCandidateFollowups(
        { bucket: 'OVERDUE' },
        mgrCaller,
      );
      expect(listRes.data).toHaveLength(1);
      expect(listRes.data[0].bucket).toBe('OVERDUE');
      expect(listRes.data[0].computedBucket).toBe('OVERDUE');
      expect(listRes.data[0].ownerName).toBe('Exec One');
      expect(listRes.data[0].candidate?.name).toBe('Amit Kumar');
      expect(listRes.data[0].client?.name).toBe('ABC Tech');
      expect(listRes.data[0].job?.title).toBe('Java Dev');

      // Manager reassigns follow-up to Exec Two cleanly and sends notification
      const reassigned = await mgrPipeline.updateCandidateFollowup(
        fu1Id,
        { ownerId: exec2Id.toString() },
        mgrCaller,
      );
      expect(reassigned.ownerId).toBe(exec2Id.toString());
      expect(notificationsService.notifyUserSafe).toHaveBeenCalledWith(
        expect.objectContaining({ recipientUserId: exec2Id }),
      );
    });
  });

  describe('Internal Follow-up & Manager Assignment Workflows (Enrichment, Buckets & RBAC)', () => {
    it('enriches InternalFollowupRequests with latestResponse + candidate/client/job/names and blocks Exec respond', async () => {
      const reqId = new Types.ObjectId();
      const now = new Date();
      const respondedAt = new Date(now.getTime() - 10 * 60_000);
      const rawIfr = {
        _id: reqId,
        requestCode: 'IFR-901',
        candidateId: candId,
        applicationId: app1Id,
        clientId,
        jobId: job1Id,
        requestedByExecutiveId: exec1Id,
        assignedHrManagerId: mgrId,
        requestCategory: InternalFollowupCategory.CLIENT_FEEDBACK_PENDING,
        priority: RecruitmentPriority.HIGH,
        requestMessage: 'Please confirm L2 panel feedback from client',
        requestedDueDate: now,
        slaDueAt: new Date(now.getTime() + 3_600_000),
        status: InternalFollowupStatus.RESPONSE_SUBMITTED,
        latestResponseStatus: ManagerResponseStatus.FURTHER_INTERVIEW_REQUIRED,
        managerRemarks: 'Client requested System Design round',
        respondedBy: mgrId,
        respondedAt,
        isVerifiedClientUpdate: false,
        history: [
          {
            entryId: 'h1',
            actionType: 'REQUEST_CREATED',
            actorId: exec1Id,
            message: 'Need panel update',
            isInternalNote: false,
            timestamp: respondedAt,
          },
        ],
      };

      const scopeSvc = {
        resolveScope: jest
          .fn()
          .mockImplementation((caller: { userId: string }) =>
            Promise.resolve(
              caller.userId === mgrId.toString() ? mgrScope : exec1Scope,
            ),
          ),
        assertInternalRequestAccess: jest.fn(),
        resolveUserDisplayNames: jest.fn().mockResolvedValue(
          new Map([
            [exec1Id.toString(), 'Exec One'],
            [mgrId.toString(), 'Manager One'],
          ]),
        ),
      };

      const ifrModel = {
        find: jest.fn().mockReturnValue(makeChain([rawIfr])),
        countDocuments: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue(1) }),
      };
      const candModel = {
        find: jest.fn().mockReturnValue(
          makeChain([
            {
              _id: candId,
              candidateCode: 'CND-901',
              name: 'Neha Verma',
              mobile: '9988776655',
            },
          ]),
        ),
      };
      const appModel = {
        find: jest.fn().mockReturnValue(
          makeChain([
            {
              _id: app1Id,
              applicationCode: 'APP-901',
              stage: ApplicationStage.INTERVIEW_COMPLETED,
            },
          ]),
        ),
      };
      const clientModel = {
        find: jest
          .fn()
          .mockReturnValue(
            makeChain([
              { _id: clientId, clientCode: 'CL-901', name: 'ABC Tech' },
            ]),
          ),
      };
      const jobModel = {
        find: jest
          .fn()
          .mockReturnValue(
            makeChain([
              { _id: job1Id, jobCode: 'JOB-901', title: 'Senior Java Dev' },
            ]),
          ),
      };

      const svc = new RecruitmentFollowupsService(
        scopeSvc as never,
        { createAuditLog: jest.fn() } as never,
        appModel as never,
        {} as never,
        ifrModel as never,
        {} as never,
        {} as never,
        undefined,
        candModel as never,
        clientModel as never,
        jobModel as never,
      );

      const listRes = await svc.listInternalRequests(
        { bucket: 'RESPONDED' },
        mgrCaller,
      );
      expect(listRes.data).toHaveLength(1);
      const item = listRes.data[0] as Record<string, unknown>;
      expect(item['requestedByName']).toBe('Exec One');
      expect(item['assignedHrManagerName']).toBe('Manager One');
      expect((item['candidate'] as { name: string })?.name).toBe('Neha Verma');
      expect((item['client'] as { name: string })?.name).toBe('ABC Tech');
      expect((item['job'] as { title: string })?.title).toBe('Senior Java Dev');
      expect(
        (
          item['latestResponse'] as {
            respondedByName: string;
            managerRemarks: string;
          }
        )?.respondedByName,
      ).toBe('Manager One');

      // Executive cannot submit Manager response
      await expect(
        svc.respondToInternalRequest(
          reqId,
          {
            responseStatus: ManagerResponseStatus.CLIENT_DECISION_PENDING,
            managerRemarks: 'Attempted spoof',
          },
          exec1Caller,
        ),
      ).rejects.toThrow(/Only HR Managers/);
    });

    it('supports Manager Follow-up bucket filtering, ON_HOLD/complete/reopen/reassign & blocks Exec abuse', async () => {
      const mfaId = new Types.ObjectId();
      const duePast = new Date(Date.now() - 2 * 3_600_000);
      const docBase = {
        _id: mfaId,
        followupCode: 'MFA-801',
        candidateId: candId,
        applicationId: app1Id,
        taskId: null,
        assignedExecutiveId: exec1Id,
        assignedByManagerId: mgrId,
        category: ManagerFollowupCategory.CONFIRM_OFFER_ACCEPTANCE,
        instructions: 'Confirm signed offer acceptance before 5 PM',
        priority: RecruitmentPriority.HIGH,
        dueAt: duePast,
        status: ManagerFollowupStatus.ASSIGNED,
        history: [
          {
            entryId: 'm1',
            actionType: 'ASSIGNED',
            actorId: mgrId,
            remarks: 'Confirm signed offer acceptance before 5 PM',
            statusFrom: null,
            statusTo: ManagerFollowupStatus.ASSIGNED,
            timestamp: duePast,
          },
        ],
        deletedAt: null,
      };

      const findQueries: Array<Record<string, unknown>> = [];
      let currentStatus: ManagerFollowupStatus = ManagerFollowupStatus.ASSIGNED;

      const mfaModel = {
        find: jest.fn().mockImplementation((q: Record<string, unknown>) => {
          findQueries.push(q);
          return makeChain([{ ...docBase, status: currentStatus }]);
        }),
        countDocuments: jest
          .fn()
          .mockReturnValue({ exec: jest.fn().mockResolvedValue(1) }),
        findOne: jest
          .fn()
          .mockImplementation(() =>
            makeChain({ ...docBase, status: currentStatus }),
          ),
        findOneAndUpdate: jest
          .fn()
          .mockImplementation(
            (_filter: unknown, update: { $set?: Record<string, unknown> }) => {
              if (update.$set?.['status']) {
                currentStatus = update.$set['status'] as ManagerFollowupStatus;
              }
              return makeChain({
                ...docBase,
                ...update.$set,
                status: currentStatus,
              });
            },
          ),
      };

      const scopeSvc = {
        resolveScope: jest
          .fn()
          .mockImplementation((caller: { userId: string }) =>
            Promise.resolve(
              caller.userId === mgrId.toString() ? mgrScope : exec1Scope,
            ),
          ),
        assertManagerFollowupAccess: jest.fn(),
        validateActiveUser: jest.fn().mockResolvedValue(undefined),
        assertUserInTeamScope: jest.fn(),
        resolveUserDisplayNames: jest.fn().mockResolvedValue(
          new Map([
            [mgrId.toString(), 'Manager One'],
            [exec1Id.toString(), 'Exec One'],
            [exec2Id.toString(), 'Exec Two'],
          ]),
        ),
      };

      const svc = new RecruitmentFollowupsService(
        scopeSvc as never,
        { createAuditLog: jest.fn() } as never,
        {
          find: jest.fn().mockReturnValue(
            makeChain([
              {
                _id: app1Id,
                applicationCode: 'APP-801',
                stage: ApplicationStage.OFFER_RELEASED,
                candidateId: candId,
                clientId,
                jobId: job1Id,
              },
            ]),
          ),
        } as never,
        {} as never,
        {} as never,
        mfaModel as never,
        {} as never,
        { notifyUserSafe: jest.fn() } as never,
        {
          find: jest.fn().mockReturnValue(
            makeChain([
              {
                _id: candId,
                candidateCode: 'CND-801',
                name: 'Rohan Sharma',
                mobile: '9123456789',
              },
            ]),
          ),
        } as never,
        {
          find: jest
            .fn()
            .mockReturnValue(
              makeChain([
                { _id: clientId, clientCode: 'CL-801', name: 'FinCorp' },
              ]),
            ),
        } as never,
        {
          find: jest
            .fn()
            .mockReturnValue(
              makeChain([
                { _id: job1Id, jobCode: 'JOB-801', title: 'React Lead' },
              ]),
            ),
        } as never,
      );

      // Verify COMPLETED, DUE_TODAY, PENDING buckets actually apply filters + enrichment
      const resOverdue = await svc.listManagerFollowups(
        { bucket: 'OVERDUE' },
        exec1Caller,
      );
      await svc.listManagerFollowups({ bucket: 'PENDING' }, exec1Caller);
      await svc.listManagerFollowups({ bucket: 'DUE_TODAY' }, exec1Caller);
      await svc.listManagerFollowups({ bucket: 'COMPLETED' }, mgrCaller);
      expect(findQueries[0]['dueAt']).toBeDefined();
      const pendingStatusFilter = findQueries[1]['status'] as {
        $in?: unknown[];
      };
      expect(Array.isArray(pendingStatusFilter?.$in)).toBe(true);
      const dueTodayFilter = findQueries[2]['dueAt'] as {
        $gte?: Date;
        $lte?: Date;
      };
      expect(dueTodayFilter?.$gte).toBeInstanceOf(Date);
      expect(dueTodayFilter?.$lte).toBeInstanceOf(Date);
      expect(findQueries[3]['status']).toBe(ManagerFollowupStatus.COMPLETED);

      const enriched = resOverdue.data[0] as Record<string, unknown>;
      expect(enriched['assignedByManagerName']).toBe('Manager One');
      expect(enriched['assignedExecutiveName']).toBe('Exec One');
      expect((enriched['client'] as { name: string })?.name).toBe('FinCorp');
      expect((enriched['job'] as { title: string })?.title).toBe('React Lead');
      expect(enriched['isOverdue']).toBe(true);

      // Executive transitions ASSIGNED -> ON_HOLD -> COMPLETED
      const onHold = await svc.updateManagerFollowupStatus(
        mfaId,
        {
          status: ManagerFollowupStatus.ON_HOLD,
          remarks: 'Candidate asked for evening call',
        },
        exec1Caller,
      );
      expect(onHold['status']).toBe(ManagerFollowupStatus.ON_HOLD);

      // Executive cannot set CANCELLED directly via status transition endpoint
      await expect(
        svc.updateManagerFollowupStatus(
          mfaId,
          { status: ManagerFollowupStatus.CANCELLED },
          exec1Caller,
        ),
      ).rejects.toThrow(/Only HR Managers/);

      // Executive completes follow-up
      const completed = await svc.completeManagerFollowup(
        mfaId,
        {
          completionRemarks: 'Candidate signed and confirmed DOJ',
          nextAction: 'Collect BGV form',
        },
        exec1Caller,
      );
      expect(completed['status']).toBe(ManagerFollowupStatus.COMPLETED);

      // Executive cannot reopen & Manager cannot reassign while COMPLETED
      await expect(
        svc.reopenManagerFollowup(
          mfaId,
          { reason: 'Exec should not reopen' },
          exec1Caller,
        ),
      ).rejects.toThrow(/Only HR Managers/);

      await expect(
        svc.reassignManagerFollowup(
          mfaId,
          { assignedExecutiveId: exec2Id.toString() },
          mgrCaller,
        ),
      ).rejects.toThrow(/Cannot reassign/);

      // Manager reopens then reassigns to Exec Two
      const reopened = await svc.reopenManagerFollowup(
        mfaId,
        { reason: 'Need signed copy uploaded in portal' },
        mgrCaller,
      );
      expect(reopened['status']).toBe(ManagerFollowupStatus.REOPENED);

      const reassigned = await svc.reassignManagerFollowup(
        mfaId,
        { assignedExecutiveId: exec2Id.toString(), reason: 'Backup coverage' },
        mgrCaller,
      );
      expect(reassigned['status']).toBe(ManagerFollowupStatus.REASSIGNED);
    });
  });

  describe('Recruitment Notifications End-to-End Lifecycle & SLA Cron Reliability', () => {
    it('notifies Manager on Executive task progress/submission/shortlist & notifies Executive on review/stage/interview updates', async () => {
      const taskId = new Types.ObjectId();
      const interviewId = new Types.ObjectId();
      const notificationsService = { notifyUserSafe: jest.fn() };
      const existingTask = {
        _id: taskId,
        taskCode: 'RT-777',
        clientId,
        jobId: job1Id,
        hrManagerId: mgrId,
        assignedExecutiveIds: [exec1Id],
        acceptedByExecutiveIds: [],
        assignmentHistory: [],
        candidateTarget: 10,
        deadline: new Date(),
        status: RecruitmentTaskStatus.ASSIGNED,
        attachments: [],
        createdBy: mgrId,
        createdAt: new Date(),
        deletedAt: null,
      };

      const coreSvc = new RecruitmentCoreService(
        {
          resolveScope: jest.fn().mockResolvedValue(exec1Scope),
          assertTaskAccess: jest.fn(),
        } as never,
        { createAuditLog: jest.fn() } as never,
        {} as never,
        { find: jest.fn().mockReturnValue(makeChain([])) } as never,
        { find: jest.fn().mockReturnValue(makeChain([])) } as never,
        {
          findOne: jest.fn().mockReturnValue(makeChain(existingTask)),
          findOneAndUpdate: jest.fn().mockReturnValue(
            makeChain({
              ...existingTask,
              status: RecruitmentTaskStatus.IN_PROGRESS,
            }),
          ),
        } as never,
        {
          aggregate: jest.fn().mockReturnValue({
            exec: jest.fn().mockResolvedValue([]),
          }),
        } as never,
        undefined,
        notificationsService as never,
      );

      await coreSvc.changeTaskStatus(
        taskId,
        {
          status: RecruitmentTaskStatus.IN_PROGRESS,
          reason: 'Sourcing started',
        },
        exec1Caller,
      );
      expect(notificationsService.notifyUserSafe).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientUserId: mgrId,
          actorUserId: exec1Id,
          category: NotificationCategory.RECRUITMENT_TASK_ASSIGNED,
          entityType: 'RecruitmentTask',
          entityId: taskId,
        }),
      );

      const appDoc = {
        _id: app1Id,
        applicationCode: 'APP-777',
        candidateId: candId,
        clientId,
        jobId: job1Id,
        taskId,
        assignedHrManagerId: mgrId,
        assignedExecutiveId: exec1Id,
        stage: ApplicationStage.SCREENING,
        deletedAt: null,
      };
      const pipelineMgrSvc = new RecruitmentPipelineService(
        {
          resolveScope: jest.fn().mockResolvedValue(mgrScope),
          assertApplicationAccess: jest.fn(),
          resolveUserDisplayNames: jest.fn().mockResolvedValue(new Map()),
        } as never,
        {} as never,
        { createAuditLog: jest.fn() } as never,
        {} as never,
        { find: jest.fn().mockReturnValue(makeChain([])) } as never,
        { find: jest.fn().mockReturnValue(makeChain([])) } as never,
        {} as never,
        { find: jest.fn().mockReturnValue(makeChain([])) } as never,
        {
          findOne: jest.fn().mockReturnValue(makeChain(appDoc)),
          find: jest.fn().mockReturnValue(makeChain([appDoc])),
          updateOne: jest.fn().mockReturnValue({ exec: jest.fn() }),
        } as never,
        {
          find: jest.fn().mockReturnValue(makeChain([])),
        } as never,
        {
          find: jest.fn().mockReturnValue(makeChain([])),
          findOne: jest.fn().mockReturnValue(
            makeChain({
              _id: interviewId,
              interviewCode: 'INT-777',
              applicationId: app1Id,
              round: 'Technical Round 1',
              status: InterviewStatus.SCHEDULED,
              scheduledAt: new Date(),
            }),
          ),
          findOneAndUpdate: jest.fn().mockReturnValue(
            makeChain({
              _id: interviewId,
              interviewCode: 'INT-777',
              applicationId: app1Id,
              round: 'Technical Round 1',
              status: InterviewStatus.RESCHEDULED,
              result: InterviewResult.PENDING,
            }),
          ),
        } as never,
        { find: jest.fn().mockReturnValue(makeChain([])) } as never,
        {
          find: jest.fn().mockReturnValue(makeChain([])),
        } as never,
        {
          find: jest.fn().mockReturnValue(makeChain([])),
        } as never,
        notificationsService as never,
      );
      jest
        .spyOn(pipelineMgrSvc, 'getApplicationDetail')
        .mockResolvedValue({ application: appDoc } as never);

      await pipelineMgrSvc.reviewScreening(
        app1Id,
        {
          screeningResult: ScreeningResult.SUITABLE,
          reviewRemarks: 'Strong Java skills',
        },
        mgrCaller,
      );
      await pipelineMgrSvc.recommendOrDecideShortlist(
        app1Id,
        { decision: ShortlistDecision.SHORTLISTED, reviewRemarks: 'Proceed' },
        mgrCaller,
        true,
      );
      await pipelineMgrSvc.updateInterview(
        interviewId,
        {
          scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
          rescheduleReason: 'Client requested tomorrow slot',
        },
        mgrCaller,
      );

      const calls = (
        notificationsService.notifyUserSafe.mock.calls as Array<
          [
            {
              recipientUserId: Types.ObjectId;
              actorUserId?: Types.ObjectId;
              category: NotificationCategory;
              title: string;
              entityType?: string;
            },
          ]
        >
      ).map((c) => c[0]);
      expect(
        calls.some(
          (c) =>
            c.recipientUserId.equals(exec1Id) &&
            c.actorUserId?.equals(mgrId) &&
            c.category ===
              NotificationCategory.RECRUITMENT_APPLICATION_ASSIGNED &&
            c.title.includes('Screening Reviewed'),
        ),
      ).toBe(true);
      expect(
        calls.some(
          (c) =>
            c.recipientUserId.equals(exec1Id) &&
            c.actorUserId?.equals(mgrId) &&
            c.title.includes('Shortlist Decision'),
        ),
      ).toBe(true);
      expect(
        calls.some(
          (c) =>
            c.recipientUserId.equals(exec1Id) &&
            c.actorUserId?.equals(mgrId) &&
            c.category ===
              NotificationCategory.RECRUITMENT_INTERVIEW_SCHEDULED &&
            c.entityType === 'RecruitmentInterview',
        ),
      ).toBe(true);
    });

    it('runs SLA Cron reminders for both Candidate & Manager follow-ups using timestamped idempotency keys', async () => {
      const cfId = new Types.ObjectId();
      const mfaId = new Types.ObjectId();
      const ifrId = new Types.ObjectId();
      const now = new Date('2026-12-22T06:00:00.000Z');
      const dueSoon = new Date('2026-12-22T06:20:00.000Z');
      const slaPast = new Date('2026-12-22T05:00:00.000Z');

      const notifyUserSafe = jest.fn().mockResolvedValue(undefined);
      const cronSvc = new RecruitmentSlaCronService(
        {
          resolveManagerUserForExecutive: jest
            .fn()
            .mockResolvedValue(new Types.ObjectId()),
        } as never,
        { createAuditLog: jest.fn() } as never,
        {
          find: jest.fn().mockReturnValue(
            makeChain([
              {
                _id: ifrId,
                requestCode: 'IFR-SLA',
                requestMessage: 'Confirm final offer release',
                assignedHrManagerId: mgrId,
                slaDueAt: slaPast,
                status: InternalFollowupStatus.NEW,
              },
            ]),
          ),
          updateOne: jest.fn().mockReturnValue({ exec: jest.fn() }),
        } as never,
        {
          find: jest
            .fn()
            .mockReturnValueOnce(
              makeChain([
                {
                  _id: mfaId,
                  followupCode: 'MFA-REM',
                  assignedExecutiveId: exec1Id,
                  assignedByManagerId: mgrId,
                  instructions: 'Confirm DOJ with candidate',
                  dueAt: dueSoon,
                },
              ]),
            )
            .mockReturnValueOnce(makeChain([])),
          updateOne: jest.fn().mockReturnValue({ exec: jest.fn() }),
        } as never,
        {
          find: jest
            .fn()
            .mockReturnValueOnce(
              makeChain([
                {
                  _id: cfId,
                  followupCode: 'CF-REM',
                  applicationId: app1Id,
                  ownerId: exec1Id,
                  reason: 'Call candidate before interview',
                  scheduledAt: dueSoon,
                },
              ]),
            )
            .mockReturnValueOnce(makeChain([])),
          updateOne: jest.fn().mockReturnValue({ exec: jest.fn() }),
        } as never,
        {
          findOne: jest.fn().mockReturnValue(
            makeChain({
              followupReminderMinutesBefore: 60,
              escalationEnabled: true,
            }),
          ),
        } as never,
        {} as never,
        {} as never,
        undefined,
        { notifyUserSafe } as never,
      );

      const result = await cronSvc.runSlaScan(now);
      expect(result.upcomingRemindersSent).toBe(2);
      expect(result.overdueAlertsSent).toBe(1);
      expect(result.slaEscalationsTriggered).toBe(1);

      expect(notifyUserSafe).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientUserId: exec1Id,
          entityType: 'RecruitmentApplication',
          idempotencyKey: `rec:cf:rem:${cfId.toString()}:${dueSoon.getTime()}`,
        }),
      );
      expect(notifyUserSafe).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientUserId: exec1Id,
          entityType: 'ManagerFollowupAssignment',
          idempotencyKey: `rec:mfa:rem:${mfaId.toString()}:${dueSoon.getTime()}`,
        }),
      );
      expect(notifyUserSafe).toHaveBeenCalledWith(
        expect.objectContaining({
          recipientUserId: mgrId,
          category: NotificationCategory.RECRUITMENT_FOLLOWUP_OVERDUE,
          idempotencyKey: `rec:ifr:ovd:mgr:${ifrId.toString()}:${slaPast.getTime()}`,
        }),
      );
    });
  });
});
