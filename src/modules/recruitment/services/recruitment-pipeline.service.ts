import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import 'multer';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { ClientMetadata } from '../../../common/types/client-metadata.type';
import { buildCsvDocument } from '../../../common/utils/csv-export.util';
import { validateFileContent } from '../../../common/utils/file-signature.util';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { CrmNotificationsService } from '../../dashboard/services/crm-notifications.service';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { StorageService } from '../../storage/storage.service';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';
import {
  ACTIVE_TASK_SUBMISSION_STATUSES,
  ALLOWED_RESUME_MIME_TYPES,
  APPLICATION_STAGE_TRANSITIONS,
  ApplicationStage,
  CallOutcomeStatus,
  CandidateFollowupStatus,
  CandidateInterest,
  CandidateNoteType,
  CandidateSource,
  ELIGIBLE_APPLICATION_JOB_STATUSES,
  InternalFollowupStatus,
  InterviewResult,
  InterviewStatus,
  MANAGER_ONLY_APPLICATION_STAGES,
  ManagerFollowupStatus,
  MAX_RESUME_FILE_SIZE_BYTES,
  RecruitmentClientStatus,
  ScreeningResult,
  ShortlistDecision,
} from '../constants/recruitment.constant';
import { RecruitmentListQueryDto } from '../dto/recruitment-core.dto';
import {
  AssignApplicationDto,
  BulkAssignApplicationsDto,
  CreateCandidateApplicationDto,
  CreateCandidateFollowupDto,
  CreateCandidateNoteDto,
  CreateInterviewDto,
  RecommendShortlistDto,
  ReviewScreeningDto,
  SubmitCallAttemptDto,
  SubmitScreeningDto,
  TransitionApplicationStageDto,
  UpdateApplicationDetailsDto,
  UpdateCandidateFollowupDto,
  UpdateCandidateMasterDto,
  UpdateCandidateNoteDto,
  UpdateInterviewDto,
} from '../dto/recruitment-pipeline.dto';
import {
  CandidateApplication,
  CandidateApplicationDocument,
  CandidateApplicationLean,
} from '../schemas/candidate-application.schema';
import {
  CandidateMaster,
  CandidateMasterDocument,
  CandidateMasterLean,
} from '../schemas/candidate-master.schema';
import {
  CandidateNote,
  CandidateNoteDocument,
} from '../schemas/recruitment-candidate-note.schema';
import {
  InternalFollowupRequest,
  InternalFollowupRequestDocument,
} from '../schemas/internal-followup-request.schema';
import {
  ManagerFollowupAssignment,
  ManagerFollowupAssignmentDocument,
} from '../schemas/manager-followup-assignment.schema';
import {
  RecruitmentCallAttempt,
  RecruitmentCallAttemptDocument,
} from '../schemas/recruitment-call-attempt.schema';
import {
  RecruitmentCandidateFollowup,
  RecruitmentCandidateFollowupDocument,
  RecruitmentCandidateFollowupLean,
} from '../schemas/recruitment-candidate-followup.schema';
import {
  RecruitmentClient,
  RecruitmentClientDocument,
} from '../schemas/recruitment-client.schema';
import {
  RecruitmentInterview,
  RecruitmentInterviewDocument,
  RecruitmentInterviewLean,
} from '../schemas/recruitment-interview.schema';
import {
  RecruitmentJob,
  RecruitmentJobDocument,
} from '../schemas/recruitment-job.schema';
import {
  RecruitmentTask,
  RecruitmentTaskDocument,
  RecruitmentTaskLean,
} from '../schemas/recruitment-task.schema';
import { RecruitmentRateLimitService } from './recruitment-rate-limit.service';
import {
  RecruitmentAccessScope,
  RecruitmentScopeService,
} from './recruitment-scope.service';

@Injectable()
export class RecruitmentPipelineService {
  private readonly logger = new Logger(RecruitmentPipelineService.name);

  constructor(
    private readonly scopeService: RecruitmentScopeService,
    private readonly rateLimitService: RecruitmentRateLimitService,
    private readonly auditLogsService: AuditLogsService,
    private readonly storageService: StorageService,
    @InjectModel(RecruitmentClient.name)
    private readonly clientModel: Model<RecruitmentClientDocument>,
    @InjectModel(RecruitmentJob.name)
    private readonly jobModel: Model<RecruitmentJobDocument>,
    @InjectModel(RecruitmentTask.name)
    private readonly taskModel: Model<RecruitmentTaskDocument>,
    @InjectModel(CandidateMaster.name)
    private readonly candidateModel: Model<CandidateMasterDocument>,
    @InjectModel(CandidateApplication.name)
    private readonly applicationModel: Model<CandidateApplicationDocument>,
    @InjectModel(RecruitmentCallAttempt.name)
    private readonly callAttemptModel: Model<RecruitmentCallAttemptDocument>,
    @InjectModel(RecruitmentInterview.name)
    private readonly interviewModel: Model<RecruitmentInterviewDocument>,
    @InjectModel(RecruitmentCandidateFollowup.name)
    private readonly followupModel: Model<RecruitmentCandidateFollowupDocument>,
    @InjectModel(InternalFollowupRequest.name)
    private readonly internalFollowupModel: Model<InternalFollowupRequestDocument>,
    @InjectModel(ManagerFollowupAssignment.name)
    private readonly managerFollowupModel: Model<ManagerFollowupAssignmentDocument>,
    @Optional()
    private readonly notificationsService?: CrmNotificationsService,
    @Optional()
    @InjectModel(CandidateNote.name)
    private readonly noteModel?: Model<CandidateNoteDocument>,
  ) {}

  private buildApplicationScopeFilter(
    scope: RecruitmentAccessScope,
  ): Record<string, unknown> {
    if (scope.isSuperAdmin) {
      return { deletedAt: null };
    }
    if (scope.level === 'MANAGER_TEAM') {
      return {
        deletedAt: null,
        $or: [
          { assignedHrManagerId: { $in: scope.teamUserIds } },
          { assignedExecutiveId: { $in: scope.teamUserIds } },
          { createdBy: { $in: scope.teamUserIds } },
          { clientId: { $in: scope.authorizedClientIds } },
        ],
      };
    }
    return {
      deletedAt: null,
      $or: [
        { assignedExecutiveId: scope.actorId },
        { createdBy: scope.actorId },
      ],
    };
  }

  async createCandidateApplication(
    dto: CreateCandidateApplicationDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);

    const client = await this.clientModel
      .findOne({ _id: new Types.ObjectId(dto.clientId), deletedAt: null })
      .lean()
      .exec();
    if (!client) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment client not found',
        HttpStatus.NOT_FOUND,
      );
    }
    if (
      client.status === RecruitmentClientStatus.INACTIVE ||
      client.status === RecruitmentClientStatus.DRAFT
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot add candidate applications to an ${client.status.toLowerCase()} client`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const job = await this.jobModel
      .findOne({
        _id: new Types.ObjectId(dto.jobId),
        clientId: client._id,
        deletedAt: null,
      })
      .lean()
      .exec();
    if (!job) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment job not found for the selected client',
        HttpStatus.NOT_FOUND,
      );
    }
    if (!ELIGIBLE_APPLICATION_JOB_STATUSES.has(job.status)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot add candidate applications to a ${job.status.toLowerCase().replace(/_/g, ' ')} job requirement`,
        HttpStatus.BAD_REQUEST,
      );
    }

    let task: RecruitmentTaskLean | null = null;
    if (dto.taskId) {
      const foundTask = await this.taskModel
        .findOne({
          _id: new Types.ObjectId(dto.taskId),
          jobId: job._id,
          deletedAt: null,
        })
        .lean()
        .exec();
      if (!foundTask) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Linked recruitment task not found for job',
          HttpStatus.NOT_FOUND,
        );
      }
      if (!foundTask.clientId.equals(client._id)) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Linked recruitment task does not belong to the selected client',
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!ACTIVE_TASK_SUBMISSION_STATUSES.has(foundTask.status)) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Cannot submit candidate applications to a ${foundTask.status.toLowerCase().replace(/_/g, ' ')} recruitment task`,
          HttpStatus.BAD_REQUEST,
        );
      }
      this.scopeService.assertTaskAccess(foundTask, scope);
      task = foundTask;
    } else if (scope.level === 'MANAGER_TEAM' || scope.isSuperAdmin) {
      if (!scope.isSuperAdmin) {
        this.scopeService.assertClientAccess(client, scope);
      }
    } else {
      const autoTask = await this.taskModel
        .findOne({
          clientId: client._id,
          jobId: job._id,
          assignedExecutiveIds: scope.actorId,
          deletedAt: null,
          status: { $in: Array.from(ACTIVE_TASK_SUBMISSION_STATUSES) },
        })
        .sort({ createdAt: -1 })
        .lean()
        .exec();
      if (!autoTask) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Executives may only submit candidates for job requirements assigned to them via a recruitment task',
          HttpStatus.FORBIDDEN,
        );
      }
      task = autoTask;
    }

    const normalizedName = dto.name?.trim() || null;
    const normalizedMobile = dto.mobile
      ? dto.mobile.replace(/\s+/g, '').trim() || null
      : null;
    const normalizedEmail = dto.email ? dto.email.trim().toLowerCase() : null;

    let assignedExecutiveId: Types.ObjectId | null = null;
    if (scope.level === 'EXECUTIVE') {
      assignedExecutiveId = scope.actorId;
    } else if (dto.assignedExecutiveId) {
      assignedExecutiveId = new Types.ObjectId(dto.assignedExecutiveId);
      await this.scopeService.validateActiveUser(assignedExecutiveId);
      if (!scope.isSuperAdmin) {
        this.scopeService.assertUserInTeamScope(assignedExecutiveId, scope);
      }
    }

    const source =
      scope.level === 'EXECUTIVE'
        ? CandidateSource.EXECUTIVE_SOURCED
        : CandidateSource.MANAGER_UPLOAD;

    const assignedHrManagerId =
      task?.hrManagerId ??
      job.assignedHrManagerId ??
      (await this.scopeService.resolveManagerUserForExecutive(scope.actorId)) ??
      client.ownerHrManagerId;

    const shouldRateLimitSubmission =
      scope.level === 'EXECUTIVE' &&
      typeof this.rateLimitService?.reserveCandidateSubmissionAttempt ===
        'function';
    let submissionReservationToken: string | null = null;
    if (shouldRateLimitSubmission) {
      const reservation =
        await this.rateLimitService.reserveCandidateSubmissionAttempt(
          scope.actorId,
        );
      if (!reservation.allowed) {
        if (reservation.justTriggeredCooldown) {
          await this.auditLogsService.createAuditLog({
            action: AuditAction.RECRUITMENT_CALL_RATE_LIMITED,
            targetModel: AuditTargetModel.RECRUITMENT_APPLICATION,
            targetId: scope.actorId,
            actorId: scope.actorId,
            details: {
              limitType: 'CANDIDATE_SUBMISSION',
              maxSubmissions: reservation.status.maxSubmissions,
              windowSeconds: reservation.status.windowSeconds,
              retryAfterSeconds: reservation.status.retryAfterSeconds,
              cooldownExpiresAt: reservation.status.cooldownExpiresAt,
            },
            ipAddress: meta?.ipAddress ?? null,
            userAgent: meta?.userAgent ?? null,
          });
        }
        throw this.rateLimitService.buildCandidateSubmissionRateLimitError(
          reservation.status,
        );
      }
      submissionReservationToken = reservation.reservationToken;
    }

    let created: {
      candidate: CandidateMasterLean;
      application: CandidateApplicationLean;
    };
    try {
      created = await this.scopeService.runInTransaction(async (session) => {
        let candidate: CandidateMasterLean | null = null;
        if (dto.existingCandidateId) {
          candidate = await this.candidateModel
            .findOne({
              _id: new Types.ObjectId(dto.existingCandidateId),
              deletedAt: null,
            })
            .session(session ?? null)
            .lean()
            .exec();
          if (!candidate) {
            throw new AppError(
              ErrorCode.RESOURCE_NOT_FOUND,
              'Referenced candidate master record not found',
              HttpStatus.NOT_FOUND,
            );
          }
        } else if (normalizedMobile || normalizedEmail) {
          const identityOr: Array<Record<string, unknown>> = [];
          if (normalizedMobile) identityOr.push({ mobile: normalizedMobile });
          if (normalizedEmail) identityOr.push({ email: normalizedEmail });
          candidate = await this.candidateModel
            .findOne({
              deletedAt: null,
              $or: identityOr,
            })
            .session(session ?? null)
            .lean()
            .exec();
        }

        if (!candidate) {
          const [newCand] = await this.candidateModel.create(
            [
              {
                candidateCode: this.scopeService.generateCode('CND'),
                name: normalizedName,
                mobile: normalizedMobile,
                alternateMobile: dto.alternateMobile ?? null,
                email: normalizedEmail,
                location: dto.location ?? null,
                preferredLocation: dto.preferredLocation ?? null,
                qualification: dto.qualification ?? null,
                totalExperience: dto.totalExperience ?? null,
                relevantExperience: dto.relevantExperience ?? null,
                currentCompany: dto.currentCompany ?? null,
                currentDesignation: dto.currentDesignation ?? null,
                skills: (dto.skills ?? []).map((s) => s.trim()).filter(Boolean),
                sourceFirstAcquired: source,
                latestContactedAt: null,
                createdBy: scope.actorId,
                updatedBy: scope.actorId,
              },
            ],
            { session },
          );
          candidate = newCand.toObject();
        }

        const existingApp = await this.applicationModel
          .findOne({
            candidateId: candidate._id,
            jobId: job._id,
            deletedAt: null,
          })
          .session(session ?? null)
          .lean()
          .exec();
        if (existingApp) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            `Candidate already has an active application (${existingApp.applicationCode}) for this job requirement`,
            HttpStatus.CONFLICT,
          );
        }

        const now = new Date();
        const initialStage = assignedExecutiveId
          ? ApplicationStage.ASSIGNED
          : ApplicationStage.NEW;
        const [newApp] = await this.applicationModel.create(
          [
            {
              applicationCode: this.scopeService.generateCode('APP'),
              candidateId: candidate._id,
              clientId: client._id,
              jobId: job._id,
              taskId: task?._id ?? null,
              assignedHrManagerId,
              assignedExecutiveId,
              source,
              stage: initialStage,
              currentCtc: dto.currentCtc ?? null,
              expectedCtc: dto.expectedCtc ?? null,
              negotiable: dto.negotiable ?? true,
              noticePeriodDays: dto.noticePeriodDays ?? null,
              noticePeriodType: dto.noticePeriodType ?? null,
              lastWorkingDate: dto.lastWorkingDate
                ? new Date(dto.lastWorkingDate)
                : null,
              relocation: dto.relocation ?? false,
              preferredWorkMode: dto.preferredWorkMode ?? null,
              reasonForJobChange: dto.reasonForJobChange ?? null,
              remarks: dto.remarks ?? null,
              lastContactedAt: null,
              callAttemptsCount: 0,
              assignmentHistory: assignedExecutiveId
                ? [
                    {
                      fromExecutiveId: null,
                      toExecutiveId: assignedExecutiveId,
                      assignedBy: scope.actorId,
                      assignedAt: now,
                      reason:
                        scope.level === 'EXECUTIVE'
                          ? 'Executive self-sourced submission'
                          : 'Initial assignment on creation',
                    },
                  ]
                : [],
              stageHistory: [
                {
                  fromStage: null,
                  toStage: initialStage,
                  changedBy: scope.actorId,
                  changedAt: now,
                  remarks: `Submitted via ${source}`,
                },
              ],
              submittedAt: now,
              timestamp: now,
              createdBy: scope.actorId,
              updatedBy: scope.actorId,
            },
          ],
          { session },
        );

        return {
          candidate,
          application: newApp.toObject(),
        };
      });
    } catch (err) {
      if (submissionReservationToken) {
        await this.rateLimitService.releaseCandidateSubmissionReservation(
          scope.actorId,
          submissionReservationToken,
        );
      }
      throw err;
    }

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_APPLICATION_CREATED,
      targetModel: AuditTargetModel.RECRUITMENT_APPLICATION,
      targetId: created.application._id,
      actorId: scope.actorId,
      details: {
        applicationCode: created.application.applicationCode,
        candidateCode: created.candidate.candidateCode,
        source,
        jobId: job._id.toString(),
        taskId: task?._id.toString() ?? null,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    if (assignedExecutiveId && !assignedExecutiveId.equals(scope.actorId)) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: assignedExecutiveId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_APPLICATION_ASSIGNED,
        title: `Application Assigned: ${created.application.applicationCode}`,
        message: `${client.name || client.clientCode} • ${
          job.title || job.jobCode
        } (${created.application.applicationCode})`,
        entityType: 'RecruitmentApplication',
        entityId: created.application._id,
      });
    }

    if (
      assignedHrManagerId &&
      !assignedHrManagerId.equals(scope.actorId) &&
      scope.level === 'EXECUTIVE'
    ) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: assignedHrManagerId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_APPLICATION_ASSIGNED,
        title: `New Candidate Submitted: ${created.application.applicationCode}`,
        message: `${scope.actorName} submitted a candidate for ${
          client.name || client.clientCode
        } • ${job.title || job.jobCode}`,
        entityType: 'RecruitmentApplication',
        entityId: created.application._id,
      });
    }

    const detail = await this.getApplicationDetail(
      created.application._id,
      caller,
    );
    if (
      typeof this.rateLimitService?.getCandidateSubmissionStatus === 'function'
    ) {
      const submissionRateLimitStatus =
        await this.rateLimitService.getCandidateSubmissionStatus(scope.actorId);
      return { ...detail, submissionRateLimitStatus };
    }
    return detail;
  }

  async getCandidateSubmissionRateLimitStatus(caller: AuthenticatedUser) {
    const scope = await this.scopeService.resolveScope(caller);
    return this.rateLimitService.getCandidateSubmissionStatus(scope.actorId);
  }

  async listCandidates(
    query: RecruitmentListQueryDto,
    caller: AuthenticatedUser,
  ): Promise<PaginatedResult<Record<string, unknown>>> {
    const scope = await this.scopeService.resolveScope(caller);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const filter: Record<string, unknown> = { deletedAt: null };

    if (!scope.isSuperAdmin) {
      const appScopeFilter = this.buildApplicationScopeFilter(scope);
      const accessibleCandidateIds = await this.applicationModel
        .distinct('candidateId', appScopeFilter)
        .exec();
      filter.$or = [
        { _id: { $in: accessibleCandidateIds } },
        { createdBy: { $in: scope.teamUserIds } },
      ];
    }

    if (query.search?.trim()) {
      const rx = new RegExp(
        query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        'i',
      );
      filter.$and = [
        ...(Array.isArray(filter.$and) ? (filter.$and as unknown[]) : []),
        {
          $or: [
            { name: rx },
            { mobile: rx },
            { email: rx },
            { candidateCode: rx },
            { currentCompany: rx },
          ],
        },
      ];
    }

    const [candidates, total] = await Promise.all([
      this.candidateModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.candidateModel.countDocuments(filter).exec(),
    ]);

    const candidateIds = candidates.map((c) => c._id);
    const appCounts =
      candidateIds.length > 0
        ? await this.applicationModel
            .aggregate<{ _id: Types.ObjectId; count: number }>([
              {
                $match: {
                  ...this.buildApplicationScopeFilter(scope),
                  candidateId: { $in: candidateIds },
                },
              },
              { $group: { _id: '$candidateId', count: { $sum: 1 } } },
            ])
            .exec()
        : [];
    const countMap = new Map(appCounts.map((r) => [r._id.toString(), r.count]));

    return {
      data: candidates.map((c) => ({
        ...c,
        id: c._id.toString(),
        applicationsCount: countMap.get(c._id.toString()) ?? 0,
      })),
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async listApplications(
    query: RecruitmentListQueryDto,
    caller: AuthenticatedUser,
  ): Promise<PaginatedResult<Record<string, unknown>>> {
    const scope = await this.scopeService.resolveScope(caller);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const filter: Record<string, unknown> =
      this.buildApplicationScopeFilter(scope);

    if (query.stage) filter.stage = query.stage;
    if (query.source) filter.source = query.source;
    if (query.clientId) filter.clientId = new Types.ObjectId(query.clientId);
    if (query.jobId) filter.jobId = new Types.ObjectId(query.jobId);
    if (query.taskId) filter.taskId = new Types.ObjectId(query.taskId);
    if (query.assignedExecutiveId) {
      filter.assignedExecutiveId = new Types.ObjectId(
        query.assignedExecutiveId,
      );
    }

    if (query.search?.trim()) {
      const rx = new RegExp(
        query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        'i',
      );
      const matchingCandIds = await this.candidateModel
        .distinct('_id', {
          deletedAt: null,
          $or: [
            { name: rx },
            { mobile: rx },
            { email: rx },
            { candidateCode: rx },
          ],
        })
        .exec();
      filter.$and = [
        ...(Array.isArray(filter.$and) ? (filter.$and as unknown[]) : []),
        {
          $or: [
            { applicationCode: rx },
            { candidateId: { $in: matchingCandIds } },
          ],
        },
      ];
    }

    const [apps, total] = await Promise.all([
      this.applicationModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.applicationModel.countDocuments(filter).exec(),
    ]);

    const enriched = await this.enrichApplications(apps);
    return {
      data: enriched,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  private async enrichApplications(apps: CandidateApplicationLean[]) {
    if (apps.length === 0) return [];
    const candIds = Array.from(
      new Set(apps.map((a) => a.candidateId.toString())),
    ).map((id) => new Types.ObjectId(id));
    const clientIds = Array.from(
      new Set(apps.map((a) => a.clientId.toString())),
    ).map((id) => new Types.ObjectId(id));
    const jobIds = Array.from(new Set(apps.map((a) => a.jobId.toString()))).map(
      (id) => new Types.ObjectId(id),
    );
    const taskIds = Array.from(
      new Set(
        apps
          .map((a) => a.taskId?.toString())
          .filter((id): id is string => Boolean(id)),
      ),
    ).map((id) => new Types.ObjectId(id));

    const [candidates, clients, jobs, tasks] = await Promise.all([
      this.candidateModel
        .find({ _id: { $in: candIds } })
        .lean()
        .exec(),
      this.clientModel
        .find({ _id: { $in: clientIds } })
        .select('_id name clientCode')
        .lean()
        .exec(),
      this.jobModel
        .find({ _id: { $in: jobIds } })
        .select('_id title jobCode screeningQuestions location')
        .lean()
        .exec(),
      taskIds.length > 0
        ? this.taskModel
            .find({ _id: { $in: taskIds } })
            .select('_id taskCode title candidateTarget status')
            .lean()
            .exec()
        : Promise.resolve([]),
    ]);

    const candMap = new Map(candidates.map((c) => [c._id.toString(), c]));
    const clientMap = new Map(clients.map((c) => [c._id.toString(), c]));
    const jobMap = new Map(jobs.map((j) => [j._id.toString(), j]));
    const taskMap = new Map(tasks.map((t) => [t._id.toString(), t]));

    const userIdsToResolve: Types.ObjectId[] = [];
    for (const app of apps) {
      if (app.createdBy) userIdsToResolve.push(app.createdBy);
      if (app.assignedExecutiveId)
        userIdsToResolve.push(app.assignedExecutiveId);
    }
    const userNamesMap =
      typeof this.scopeService.resolveUserDisplayNames === 'function'
        ? await this.scopeService.resolveUserDisplayNames(userIdsToResolve)
        : new Map<string, string>();

    return apps.map((app) => {
      const cand = candMap.get(app.candidateId.toString());
      const client = clientMap.get(app.clientId.toString());
      const job = jobMap.get(app.jobId.toString());
      const task = app.taskId ? taskMap.get(app.taskId.toString()) : null;
      return {
        ...app,
        id: app._id.toString(),
        candidateId: app.candidateId.toString(),
        clientId: app.clientId.toString(),
        jobId: app.jobId.toString(),
        taskId: app.taskId ? app.taskId.toString() : null,
        assignedHrManagerId: app.assignedHrManagerId.toString(),
        assignedExecutiveId: app.assignedExecutiveId
          ? app.assignedExecutiveId.toString()
          : null,
        createdByName: app.createdBy
          ? (userNamesMap.get(app.createdBy.toString()) ?? null)
          : null,
        assignedExecutiveName: app.assignedExecutiveId
          ? (userNamesMap.get(app.assignedExecutiveId.toString()) ?? null)
          : null,
        candidate: cand ? { ...cand, id: cand._id.toString() } : null,
        client: client ? { ...client, id: client._id.toString() } : null,
        job: job ? { ...job, id: job._id.toString() } : null,
        task: task ? { ...task, id: task._id.toString() } : null,
        // Never return raw S3 keys if not needed; expose safe metadata only
        resumeVersions: (app.resumeVersions ?? []).map((rv) => ({
          versionNumber: rv.versionNumber,
          originalFileName: rv.originalFileName,
          mimeType: rv.mimeType,
          sizeBytes: rv.sizeBytes,
          uploadedBy: rv.uploadedBy.toString(),
          uploadedAt: rv.uploadedAt,
          isCurrent: rv.isCurrent,
        })),
      };
    });
  }

  async getApplicationDetail(
    applicationId: Types.ObjectId,
    caller: AuthenticatedUser,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const app = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);

    const [
      enrichedList,
      siblingApps,
      calls,
      interviews,
      candidateFollowups,
      internalRequests,
      managerFollowups,
      rateLimitStatus,
      candidateNotes,
    ] = await Promise.all([
      this.enrichApplications([app as CandidateApplicationLean]),
      this.applicationModel
        .find({
          candidateId: app.candidateId,
          _id: { $ne: app._id },
          ...this.buildApplicationScopeFilter(scope),
        })
        .select(
          '_id applicationCode clientId jobId stage lastContactedAt createdAt',
        )
        .lean()
        .exec(),
      this.callAttemptModel
        .find({ applicationId: app._id })
        .sort({ submittedAt: -1 })
        .limit(50)
        .lean()
        .exec(),
      this.interviewModel
        .find({ applicationId: app._id, deletedAt: null })
        .sort({ scheduledAt: -1 })
        .lean()
        .exec(),
      this.followupModel
        .find({ applicationId: app._id, deletedAt: null })
        .sort({ scheduledAt: 1 })
        .lean()
        .exec(),
      this.internalFollowupModel
        .find({
          applicationId: app._id,
          deletedAt: null,
          ...(scope.level === 'EXECUTIVE' && !scope.isSuperAdmin
            ? { requestedByExecutiveId: scope.actorId }
            : {}),
        })
        .sort({ createdAt: -1 })
        .lean()
        .exec(),
      this.managerFollowupModel
        .find({
          applicationId: app._id,
          deletedAt: null,
          ...(scope.level === 'EXECUTIVE' && !scope.isSuperAdmin
            ? { assignedExecutiveId: scope.actorId }
            : {}),
        })
        .sort({ dueAt: 1 })
        .lean()
        .exec(),
      this.rateLimitService.getStatus(scope.actorId),
      this.noteModel
        ? this.noteModel
            .find({ applicationId: app._id, deletedAt: null })
            .sort({ createdAt: -1 })
            .limit(100)
            .lean()
            .exec()
        : Promise.resolve([]),
    ]);

    const siblingJobIds = Array.from(
      new Set(siblingApps.map((s) => s.jobId.toString())),
    ).map((id) => new Types.ObjectId(id));
    const siblingClientIds = Array.from(
      new Set(siblingApps.map((s) => s.clientId.toString())),
    ).map((id) => new Types.ObjectId(id));
    const [siblingJobs, siblingClients] =
      siblingApps.length > 0
        ? await Promise.all([
            this.jobModel
              .find({ _id: { $in: siblingJobIds } })
              .select('_id title jobCode')
              .lean()
              .exec(),
            this.clientModel
              .find({ _id: { $in: siblingClientIds } })
              .select('_id name clientCode')
              .lean()
              .exec(),
          ])
        : [[], []];
    const siblingJobMap = new Map(
      siblingJobs.map((j) => [j._id.toString(), j]),
    );
    const siblingClientMap = new Map(
      siblingClients.map((c) => [c._id.toString(), c]),
    );

    const fuUserIds: Types.ObjectId[] = [];
    for (const f of candidateFollowups) {
      if (f.ownerId) fuUserIds.push(f.ownerId);
      if (f.createdBy) fuUserIds.push(f.createdBy);
      for (const h of f.history ?? []) {
        if (h.changedBy) fuUserIds.push(h.changedBy);
        if (h.fromOwnerId) fuUserIds.push(h.fromOwnerId);
        if (h.toOwnerId) fuUserIds.push(h.toOwnerId);
      }
    }
    for (const r of internalRequests) {
      if (r.requestedByExecutiveId) fuUserIds.push(r.requestedByExecutiveId);
      if (r.assignedHrManagerId) fuUserIds.push(r.assignedHrManagerId);
      if (r.respondedBy) fuUserIds.push(r.respondedBy);
      for (const h of r.history ?? []) {
        if (h.actorId) fuUserIds.push(h.actorId);
      }
    }
    for (const m of managerFollowups) {
      if (m.assignedExecutiveId) fuUserIds.push(m.assignedExecutiveId);
      if (m.assignedByManagerId) fuUserIds.push(m.assignedByManagerId);
      for (const h of m.history ?? []) {
        if (h.actorId) fuUserIds.push(h.actorId);
        if (h.fromExecutiveId) fuUserIds.push(h.fromExecutiveId);
        if (h.toExecutiveId) fuUserIds.push(h.toExecutiveId);
      }
    }
    const fuNamesMap =
      typeof this.scopeService.resolveUserDisplayNames === 'function'
        ? await this.scopeService.resolveUserDisplayNames(fuUserIds)
        : new Map<string, string>();
    const fuNow = new Date();
    const { startOfToday: fuStartOfToday, endOfToday: fuEndOfToday } =
      this.resolveLocalDayBounds(fuNow);
    const enrichedAppRecord = enrichedList[0] as unknown as Record<
      string,
      unknown
    >;
    const appSummary = {
      id: app._id.toString(),
      applicationCode: app.applicationCode,
      stage: app.stage,
    };
    const candSummary =
      (enrichedAppRecord['candidate'] as Record<string, unknown> | null) ??
      null;
    const clientSummary =
      (enrichedAppRecord['client'] as Record<string, unknown> | null) ?? null;
    const jobSummary =
      (enrichedAppRecord['job'] as Record<string, unknown> | null) ?? null;
    const openInternalStatuses = new Set<InternalFollowupStatus>([
      InternalFollowupStatus.NEW,
      InternalFollowupStatus.ACKNOWLEDGED,
      InternalFollowupStatus.IN_PROGRESS,
      InternalFollowupStatus.WAITING_FOR_CLIENT,
      InternalFollowupStatus.MORE_INFORMATION_REQUIRED,
      InternalFollowupStatus.REASSIGNED,
      InternalFollowupStatus.REOPENED,
    ]);
    const openMfaStatuses = new Set<ManagerFollowupStatus>([
      ManagerFollowupStatus.ASSIGNED,
      ManagerFollowupStatus.ACCEPTED,
      ManagerFollowupStatus.IN_PROGRESS,
      ManagerFollowupStatus.ON_HOLD,
      ManagerFollowupStatus.REASSIGNED,
      ManagerFollowupStatus.REOPENED,
    ]);

    return {
      application: enrichedList[0],
      otherApplicationsForCandidate: siblingApps.map((s) => ({
        id: s._id.toString(),
        applicationCode: s.applicationCode,
        jobId: s.jobId.toString(),
        jobTitle: siblingJobMap.get(s.jobId.toString())?.title ?? null,
        clientId: s.clientId.toString(),
        clientName: siblingClientMap.get(s.clientId.toString())?.name ?? null,
        stage: s.stage,
        lastContactedAt: s.lastContactedAt ?? null,
        createdAt: s.createdAt,
      })),
      callAttempts: calls.map((c) => ({ ...c, id: c._id.toString() })),
      notes: candidateNotes.map((n) => ({
        ...n,
        id: n._id.toString(),
        applicationId: n.applicationId.toString(),
        candidateId: n.candidateId.toString(),
        createdBy: n.createdBy.toString(),
      })),
      interviews: interviews.map((i) => ({ ...i, id: i._id.toString() })),
      candidateFollowups: candidateFollowups.map((f) => {
        const bucket = this.computeCandidateFollowupBucket(
          f.status,
          f.scheduledAt,
          fuNow,
          fuEndOfToday,
        );
        return {
          ...f,
          id: f._id.toString(),
          applicationId: f.applicationId.toString(),
          candidateId: f.candidateId.toString(),
          ownerId: f.ownerId.toString(),
          ownerUserId: f.ownerId.toString(),
          ownerName: fuNamesMap.get(f.ownerId.toString()) ?? null,
          createdBy: f.createdBy.toString(),
          createdByName: fuNamesMap.get(f.createdBy.toString()) ?? null,
          bucket,
          computedBucket: bucket,
          history: (f.history ?? []).map((h) => ({
            ...h,
            changedBy: h.changedBy.toString(),
            changedByName: fuNamesMap.get(h.changedBy.toString()) ?? null,
            fromOwnerId: h.fromOwnerId ? h.fromOwnerId.toString() : null,
            toOwnerId: h.toOwnerId ? h.toOwnerId.toString() : null,
            fromOwnerName: h.fromOwnerId
              ? (fuNamesMap.get(h.fromOwnerId.toString()) ?? null)
              : null,
            toOwnerName: h.toOwnerId
              ? (fuNamesMap.get(h.toOwnerId.toString()) ?? null)
              : null,
          })),
        };
      }),
      internalFollowupRequests: internalRequests.map((r) => {
        const isOpen = openInternalStatuses.has(r.status);
        const slaDue = r.slaDueAt ? new Date(r.slaDueAt) : null;
        const reqDue = r.requestedDueDate ? new Date(r.requestedDueDate) : null;
        const dueRef = reqDue ?? slaDue;
        const respondedByStr = r.respondedBy ? r.respondedBy.toString() : '';
        return {
          ...r,
          id: r._id.toString(),
          candidateId: r.candidateId.toString(),
          applicationId: r.applicationId.toString(),
          clientId: r.clientId.toString(),
          jobId: r.jobId.toString(),
          requestedByExecutiveId: r.requestedByExecutiveId.toString(),
          assignedHrManagerId: r.assignedHrManagerId.toString(),
          requestedByName:
            fuNamesMap.get(r.requestedByExecutiveId.toString()) ?? null,
          assignedHrManagerName:
            fuNamesMap.get(r.assignedHrManagerId.toString()) ?? null,
          candidate: candSummary,
          application: appSummary,
          client: clientSummary,
          job: jobSummary,
          latestResponse:
            r.latestResponseStatus && r.respondedAt
              ? {
                  responseStatus: r.latestResponseStatus,
                  clientFeedback: r.clientFeedback ?? null,
                  rejectionReason: r.rejectionReason ?? null,
                  interviewFeedback: r.interviewFeedback ?? null,
                  offerDetails: r.offerDetails ?? null,
                  expectedNextUpdateDate: r.expectedNextUpdateDate
                    ? new Date(r.expectedNextUpdateDate).toISOString()
                    : null,
                  managerRemarks: r.managerRemarks ?? null,
                  isVerifiedClientUpdate: Boolean(r.isVerifiedClientUpdate),
                  respondedBy: respondedByStr,
                  respondedByName:
                    fuNamesMap.get(respondedByStr) ?? 'HR Manager',
                  submittedAt: new Date(r.respondedAt).toISOString(),
                }
              : null,
          history: (r.history ?? []).map((h) => ({
            ...h,
            action: h.actionType,
            actorId: h.actorId.toString(),
            actorName:
              h.actorName || fuNamesMap.get(h.actorId.toString()) || 'User',
          })),
          isOverdue: Boolean(isOpen && slaDue && slaDue < fuNow),
          isDueToday: Boolean(
            isOpen &&
            dueRef &&
            dueRef >= fuStartOfToday &&
            dueRef <= fuEndOfToday,
          ),
        };
      }),
      managerFollowupAssignments: managerFollowups.map((m) => {
        const isOpen = openMfaStatuses.has(m.status);
        const dueAt = new Date(m.dueAt);
        const isOverdue = Boolean(isOpen && dueAt < fuNow);
        const isDueToday = Boolean(
          isOpen && dueAt >= fuStartOfToday && dueAt <= fuEndOfToday,
        );
        const bucket =
          m.status === ManagerFollowupStatus.COMPLETED ||
          m.status === ManagerFollowupStatus.CANCELLED
            ? m.status
            : isOverdue
              ? 'OVERDUE'
              : isDueToday
                ? 'DUE_TODAY'
                : 'PENDING';
        return {
          ...m,
          id: m._id.toString(),
          candidateId: m.candidateId.toString(),
          applicationId: m.applicationId.toString(),
          taskId: m.taskId ? m.taskId.toString() : null,
          assignedExecutiveId: m.assignedExecutiveId.toString(),
          assignedByManagerId: m.assignedByManagerId.toString(),
          assignedByHrManagerId: m.assignedByManagerId.toString(),
          assignedExecutiveName:
            fuNamesMap.get(m.assignedExecutiveId.toString()) ?? null,
          assignedByManagerName:
            fuNamesMap.get(m.assignedByManagerId.toString()) ?? null,
          candidate: candSummary,
          application: appSummary,
          client: clientSummary,
          job: jobSummary,
          history: (m.history ?? []).map((h) => ({
            ...h,
            actorId: h.actorId.toString(),
            actorName:
              h.actorName || fuNamesMap.get(h.actorId.toString()) || 'User',
            fromExecutiveId: h.fromExecutiveId
              ? h.fromExecutiveId.toString()
              : null,
            toExecutiveId: h.toExecutiveId ? h.toExecutiveId.toString() : null,
            fromExecutiveName: h.fromExecutiveId
              ? (fuNamesMap.get(h.fromExecutiveId.toString()) ?? null)
              : null,
            toExecutiveName: h.toExecutiveId
              ? (fuNamesMap.get(h.toExecutiveId.toString()) ?? null)
              : null,
          })),
          bucket,
          computedBucket: bucket,
          isOverdue,
          isDueToday,
        };
      }),
      callRateLimitStatus: rateLimitStatus,
    };
  }

  async updateCandidateMaster(
    candidateId: Types.ObjectId,
    dto: UpdateCandidateMasterDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.candidateModel
      .findOne({ _id: candidateId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate master record not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!scope.isSuperAdmin) {
      const hasAccess = await this.applicationModel
        .exists({
          candidateId,
          ...this.buildApplicationScopeFilter(scope),
        })
        .exec();
      if (!hasAccess && !existing.createdBy.equals(scope.actorId)) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'You do not have permission to update this candidate record',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    const updateSet: Record<string, unknown> = { updatedBy: scope.actorId };
    if (dto.name !== undefined) {
      updateSet.name = dto.name ? dto.name.trim() || null : null;
    }
    if (dto.mobile !== undefined) {
      updateSet.mobile = dto.mobile
        ? dto.mobile.replace(/\s+/g, '').trim() || null
        : null;
    }
    if (dto.alternateMobile !== undefined)
      updateSet.alternateMobile = dto.alternateMobile;
    if (dto.email !== undefined)
      updateSet.email = dto.email ? dto.email.trim().toLowerCase() : null;
    if (dto.location !== undefined) updateSet.location = dto.location;
    if (dto.preferredLocation !== undefined)
      updateSet.preferredLocation = dto.preferredLocation;
    if (dto.qualification !== undefined)
      updateSet.qualification = dto.qualification;
    if (dto.totalExperience !== undefined)
      updateSet.totalExperience = dto.totalExperience;
    if (dto.relevantExperience !== undefined)
      updateSet.relevantExperience = dto.relevantExperience;
    if (dto.currentCompany !== undefined)
      updateSet.currentCompany = dto.currentCompany;
    if (dto.currentDesignation !== undefined)
      updateSet.currentDesignation = dto.currentDesignation;
    if (dto.skills !== undefined)
      updateSet.skills = dto.skills.map((s) => s.trim()).filter(Boolean);

    const updated = await this.candidateModel
      .findOneAndUpdate(
        { _id: candidateId, deletedAt: null },
        { $set: updateSet },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_CANDIDATE_UPDATED,
      targetModel: AuditTargetModel.RECRUITMENT_CANDIDATE,
      targetId: candidateId,
      actorId: scope.actorId,
      details: { updatedFields: Object.keys(dto) },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return { ...updated, id: updated!._id.toString() };
  }

  async updateApplicationDetails(
    applicationId: Types.ObjectId,
    dto: UpdateApplicationDetailsDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(existing, scope);

    const updateSet: Record<string, unknown> = { updatedBy: scope.actorId };
    if (dto.currentCtc !== undefined) updateSet.currentCtc = dto.currentCtc;
    if (dto.expectedCtc !== undefined) updateSet.expectedCtc = dto.expectedCtc;
    if (dto.negotiable !== undefined) updateSet.negotiable = dto.negotiable;
    if (dto.noticePeriodDays !== undefined)
      updateSet.noticePeriodDays = dto.noticePeriodDays;
    if (dto.noticePeriodType !== undefined)
      updateSet.noticePeriodType = dto.noticePeriodType;
    if (dto.lastWorkingDate !== undefined)
      updateSet.lastWorkingDate = dto.lastWorkingDate
        ? new Date(dto.lastWorkingDate)
        : null;
    if (dto.relocation !== undefined) updateSet.relocation = dto.relocation;
    if (dto.preferredWorkMode !== undefined)
      updateSet.preferredWorkMode = dto.preferredWorkMode;
    if (dto.reasonForJobChange !== undefined)
      updateSet.reasonForJobChange = dto.reasonForJobChange;
    if (dto.remarks !== undefined) updateSet.remarks = dto.remarks;

    await this.applicationModel
      .updateOne({ _id: applicationId, deletedAt: null }, { $set: updateSet })
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_CANDIDATE_UPDATED,
      targetModel: AuditTargetModel.RECRUITMENT_APPLICATION,
      targetId: applicationId,
      actorId: scope.actorId,
      details: { updatedFields: Object.keys(dto) },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return this.getApplicationDetail(applicationId, caller);
  }

  async assignApplication(
    applicationId: Types.ObjectId,
    dto: AssignApplicationDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(existing, scope);

    const execId = new Types.ObjectId(dto.assignedExecutiveId);
    await this.scopeService.validateActiveUser(execId);
    if (!scope.isSuperAdmin) {
      this.scopeService.assertUserInTeamScope(execId, scope);
    }

    const now = new Date();
    const nextStage =
      existing.stage === ApplicationStage.NEW
        ? ApplicationStage.ASSIGNED
        : existing.stage;

    await this.applicationModel
      .updateOne(
        { _id: applicationId, deletedAt: null },
        {
          $set: {
            assignedExecutiveId: execId,
            stage: nextStage,
            updatedBy: scope.actorId,
          },
          $push: {
            assignmentHistory: {
              fromExecutiveId: existing.assignedExecutiveId ?? null,
              toExecutiveId: execId,
              assignedBy: scope.actorId,
              assignedAt: now,
              reason: dto.reason ?? 'Manager application assignment',
            },
            ...(nextStage !== existing.stage
              ? {
                  stageHistory: {
                    fromStage: existing.stage,
                    toStage: nextStage,
                    changedBy: scope.actorId,
                    changedAt: now,
                    remarks: dto.reason ?? 'Assigned to executive',
                  },
                }
              : {}),
          },
        },
      )
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_APPLICATION_ASSIGNED,
      targetModel: AuditTargetModel.RECRUITMENT_APPLICATION,
      targetId: applicationId,
      actorId: scope.actorId,
      details: {
        fromExecutiveId: existing.assignedExecutiveId?.toString() ?? null,
        toExecutiveId: execId.toString(),
        reason: dto.reason ?? null,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    await this.notificationsService?.notifyUserSafe({
      recipientUserId: execId,
      actorUserId: scope.actorId,
      category: NotificationCategory.RECRUITMENT_APPLICATION_ASSIGNED,
      title: `Application Assigned: ${existing.applicationCode}`,
      message: dto.reason ?? 'A candidate application was assigned to you.',
      entityType: 'RecruitmentApplication',
      entityId: applicationId,
    });

    return this.getApplicationDetail(applicationId, caller);
  }

  async bulkAssignApplications(
    dto: BulkAssignApplicationsDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const results = [];
    for (const appId of dto.applicationIds) {
      const updated = await this.assignApplication(
        new Types.ObjectId(appId),
        {
          assignedExecutiveId: dto.assignedExecutiveId,
          reason: dto.reason ?? 'Bulk application assignment',
        },
        caller,
        meta,
      );
      results.push(updated.application);
    }
    return { assignedCount: results.length, applications: results };
  }

  async transitionStage(
    applicationId: Types.ObjectId,
    dto: TransitionApplicationStageDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(existing, scope);

    if (
      !scope.isSuperAdmin &&
      scope.level === 'EXECUTIVE' &&
      MANAGER_ONLY_APPLICATION_STAGES.has(dto.stage)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Executives cannot set stage directly to ${dto.stage}; request an HR Manager update`,
        HttpStatus.FORBIDDEN,
      );
    }

    const allowed = APPLICATION_STAGE_TRANSITIONS[existing.stage] ?? [];
    if (dto.stage !== existing.stage && !allowed.includes(dto.stage)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Invalid stage transition from ${existing.stage} to ${dto.stage}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      (dto.stage === ApplicationStage.REJECTED ||
        dto.stage === ApplicationStage.NOT_SELECTED) &&
      !dto.rejectionReason?.trim()
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'rejectionReason is required when rejecting or marking not selected',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      (dto.stage === ApplicationStage.SELECTED ||
        dto.stage === ApplicationStage.REJECTED ||
        dto.stage === ApplicationStage.NOT_SELECTED) &&
      !dto.isVerifiedClientUpdate &&
      !scope.isSuperAdmin
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Marking Selected or Rejected requires a verified client update (isVerifiedClientUpdate=true)',
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    const updateSet: Record<string, unknown> = {
      stage: dto.stage,
      updatedBy: scope.actorId,
    };
    if (dto.rejectionReason !== undefined)
      updateSet.rejectionReason = dto.rejectionReason;
    if (dto.clientFeedback !== undefined)
      updateSet.clientFeedback = dto.clientFeedback;
    if (dto.offerDetails !== undefined)
      updateSet.offerDetails = dto.offerDetails;
    if (dto.isVerifiedClientUpdate) {
      updateSet.isVerifiedClientUpdate = true;
      updateSet.managerVerifiedDecisionBy = scope.actorId;
      updateSet.managerVerifiedDecisionAt = now;
    }

    await this.applicationModel
      .updateOne(
        { _id: applicationId, deletedAt: null },
        {
          $set: updateSet,
          $push: {
            stageHistory: {
              fromStage: existing.stage,
              toStage: dto.stage,
              changedBy: scope.actorId,
              changedAt: now,
              remarks: dto.remarks ?? dto.rejectionReason ?? null,
            },
          },
        },
      )
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_APPLICATION_STAGE_CHANGED,
      targetModel: AuditTargetModel.RECRUITMENT_APPLICATION,
      targetId: applicationId,
      actorId: scope.actorId,
      details: {
        fromStage: existing.stage,
        toStage: dto.stage,
        isVerifiedClientUpdate: Boolean(dto.isVerifiedClientUpdate),
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    const stageLabel = dto.stage.replace(/_/g, ' ');
    if (
      existing.assignedExecutiveId &&
      !existing.assignedExecutiveId.equals(scope.actorId)
    ) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: existing.assignedExecutiveId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_APPLICATION_ASSIGNED,
        title: `Application Stage Updated (${stageLabel}): ${existing.applicationCode}`,
        message:
          dto.remarks?.trim() ||
          dto.rejectionReason?.trim() ||
          `Stage changed from ${existing.stage.replace(/_/g, ' ')} to ${stageLabel}.`,
        entityType: 'RecruitmentApplication',
        entityId: applicationId,
      });
    }
    if (
      existing.assignedHrManagerId &&
      !existing.assignedHrManagerId.equals(scope.actorId)
    ) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: existing.assignedHrManagerId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_APPLICATION_ASSIGNED,
        title: `Application Stage Updated (${stageLabel}): ${existing.applicationCode}`,
        message:
          dto.remarks?.trim() ||
          `${scope.actorName} moved application to ${stageLabel}.`,
        entityType: 'RecruitmentApplication',
        entityId: applicationId,
      });
    }

    return this.getApplicationDetail(applicationId, caller);
  }

  async getCallRateLimitStatus(caller: AuthenticatedUser) {
    const scope = await this.scopeService.resolveScope(caller);
    return this.rateLimitService.getStatus(scope.actorId);
  }

  /**
   * Records a manual external phone call outcome submitted by an Executive.
   * NO Start Call button/timer/call-start timestamp exists anywhere.
   * Enforces conditional rules BEFORE consuming a rolling 3/5min Redis rate-limit slot.
   * Updates `lastContactedAt` STRICTLY ONLY upon valid persisted call submission.
   */
  async submitCallAttempt(
    applicationId: Types.ObjectId,
    dto: SubmitCallAttemptDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const app = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);

    // 1. Idempotency check BEFORE rate-limit reservation so retries do not consume slots
    if (dto.idempotencyKey) {
      const existingAttempt = await this.callAttemptModel
        .findOne({
          executiveId: scope.actorId,
          idempotencyKey: dto.idempotencyKey,
        })
        .lean()
        .exec();
      if (existingAttempt) {
        const rateLimitStatus = await this.rateLimitService.getStatus(
          scope.actorId,
        );
        return {
          callAttempt: {
            ...existingAttempt,
            id: existingAttempt._id.toString(),
          },
          deduplicated: true,
          rateLimitStatus,
        };
      }
    }

    // 2. Conditional Validation (Section 14) BEFORE touching Redis rate limit!
    const remarks = dto.remarks?.trim() || '';
    const rejectionReason = dto.rejectionReason?.trim() || '';

    if (dto.callStatus === CallOutcomeStatus.NO_ANSWER && remarks.length < 3) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Call remarks (>= 3 characters) are required for No Answer outcomes',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (
      dto.callStatus === CallOutcomeStatus.CALL_BACK_REQUESTED &&
      !dto.followUpDateTime
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'followUpDateTime is required for Call Back Requested outcomes',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (
      dto.callStatus === CallOutcomeStatus.NOT_INTERESTED &&
      rejectionReason.length < 3
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'rejectionReason (>= 3 characters) is required for Not Interested outcomes',
        HttpStatus.BAD_REQUEST,
      );
    }

    const followUpDt = dto.followUpDateTime
      ? new Date(dto.followUpDateTime)
      : null;
    if (followUpDt && Number.isNaN(followUpDt.getTime())) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid followUpDateTime',
        HttpStatus.BAD_REQUEST,
      );
    }

    // 3. Atomic Redis Lua rate limit & cooldown enforcement (keyed strictly by Executive userId)
    const reservation = await this.rateLimitService.reserveAttempt(
      scope.actorId,
    );
    if (!reservation.allowed) {
      await this.auditLogsService.createAuditLog({
        action: AuditAction.RECRUITMENT_CALL_RATE_LIMITED,
        targetModel: AuditTargetModel.RECRUITMENT_APPLICATION,
        targetId: applicationId,
        actorId: scope.actorId,
        details: {
          note: 'Informational throttle event (not classified as misconduct)',
          justTriggeredCooldown: reservation.justTriggeredCooldown,
          remainingCooldownSeconds: reservation.status.remainingCooldownSeconds,
          maxCalls: reservation.status.maxCalls,
          windowSeconds: reservation.status.windowSeconds,
        },
        ipAddress: meta?.ipAddress ?? null,
        userAgent: meta?.userAgent ?? null,
      });
      throw this.rateLimitService.buildRateLimitError(reservation.status);
    }

    try {
      const now = new Date();
      const persisted = await this.scopeService.runInTransaction(
        async (session) => {
          let followUpId: Types.ObjectId | null = null;
          if (followUpDt) {
            const ownerId = app.assignedExecutiveId ?? scope.actorId;
            const followUpReason = remarks || `Call outcome: ${dto.callStatus}`;
            const followUpNext = dto.nextAction ?? 'Call candidate back';
            const [createdFollowup] = await this.followupModel.create(
              [
                {
                  followupCode: this.scopeService.generateCode('CF'),
                  applicationId: app._id,
                  candidateId: app.candidateId,
                  ownerId,
                  scheduledAt: followUpDt,
                  reason: followUpReason,
                  nextAction: followUpNext,
                  status: CandidateFollowupStatus.PENDING,
                  history: [
                    {
                      action: 'CREATED',
                      fromStatus: null,
                      toStatus: CandidateFollowupStatus.PENDING,
                      previousScheduledAt: null,
                      newScheduledAt: followUpDt,
                      fromOwnerId: null,
                      toOwnerId: ownerId,
                      remarks: followUpReason,
                      nextAction: followUpNext,
                      changedBy: scope.actorId,
                      changedAt: now,
                    },
                  ],
                  createdBy: scope.actorId,
                  timestamp: now,
                  submittedAt: now,
                },
              ],
              { session },
            );
            followUpId = createdFollowup._id;
          }

          const interest =
            dto.callStatus === CallOutcomeStatus.NOT_INTERESTED
              ? CandidateInterest.NOT_INTERESTED
              : (dto.candidateInterest ?? CandidateInterest.NOT_APPLICABLE);

          const [createdAttempt] = await this.callAttemptModel.create(
            [
              {
                callAttemptCode: this.scopeService.generateCode('CALL'),
                candidateId: app.candidateId,
                applicationId: app._id,
                executiveId: scope.actorId,
                callStatus: dto.callStatus,
                candidateInterest: interest,
                remarks: remarks || null,
                rejectionReason: rejectionReason || null,
                nextAction: dto.nextAction ?? null,
                followUpDateTime: followUpDt,
                followUpId,
                ...(dto.idempotencyKey
                  ? { idempotencyKey: dto.idempotencyKey }
                  : {}),
                createdBy: scope.actorId,
                timestamp: now,
                submittedAt: now,
              },
            ],
            { session },
          );

          if (followUpId) {
            await this.followupModel
              .updateOne(
                { _id: followUpId },
                { $set: { callAttemptId: createdAttempt._id } },
                { session },
              )
              .exec();
          }

          let nextStage = app.stage;
          if (dto.callStatus === CallOutcomeStatus.NOT_INTERESTED) {
            nextStage = ApplicationStage.NOT_INTERESTED;
          } else if (
            dto.callStatus === CallOutcomeStatus.CONNECTED &&
            interest === CandidateInterest.INTERESTED &&
            (app.stage === ApplicationStage.NEW ||
              app.stage === ApplicationStage.ASSIGNED ||
              app.stage === ApplicationStage.NOT_CONTACTED ||
              app.stage === ApplicationStage.CONTACTED)
          ) {
            nextStage = ApplicationStage.INTERESTED;
          } else if (
            app.stage === ApplicationStage.NEW ||
            app.stage === ApplicationStage.ASSIGNED ||
            app.stage === ApplicationStage.NOT_CONTACTED
          ) {
            nextStage = ApplicationStage.CONTACTED;
          }

          const appUpdateOps: Record<string, unknown> = {
            $set: {
              latestCallStatus: dto.callStatus,
              candidateInterest: interest,
              latestCallRemarks: remarks || null,
              lastContactedAt: now,
              submittedAt: now,
              timestamp: now,
              updatedBy: scope.actorId,
              stage: nextStage,
              ...(rejectionReason ? { rejectionReason } : {}),
            },
            $inc: { callAttemptsCount: 1 },
          };

          if (nextStage !== app.stage) {
            appUpdateOps.$push = {
              stageHistory: {
                fromStage: app.stage,
                toStage: nextStage,
                changedBy: scope.actorId,
                changedAt: now,
                remarks: `Call outcome: ${dto.callStatus}`,
              },
            };
          }

          await this.applicationModel
            .updateOne({ _id: app._id }, appUpdateOps, { session })
            .exec();

          await this.candidateModel
            .updateOne(
              { _id: app.candidateId },
              { $set: { latestContactedAt: now } },
              { session },
            )
            .exec();

          return createdAttempt;
        },
      );

      await this.auditLogsService.createAuditLog({
        action: AuditAction.RECRUITMENT_CALL_SUBMITTED,
        targetModel: AuditTargetModel.RECRUITMENT_CALL_ATTEMPT,
        targetId: persisted._id,
        actorId: scope.actorId,
        details: {
          callAttemptCode: persisted.callAttemptCode,
          applicationId: applicationId.toString(),
          callStatus: dto.callStatus,
          submittedAt: now.toISOString(),
        },
        ipAddress: meta?.ipAddress ?? null,
        userAgent: meta?.userAgent ?? null,
      });

      const rateLimitStatus = await this.rateLimitService.getStatus(
        scope.actorId,
      );

      return {
        callAttempt: {
          ...persisted.toObject(),
          id: persisted._id.toString(),
        },
        deduplicated: false,
        rateLimitStatus,
      };
    } catch (err) {
      await this.rateLimitService.releaseReservation(
        scope.actorId,
        reservation.reservationToken,
      );
      throw err;
    }
  }

  async submitScreening(
    applicationId: Types.ObjectId,
    dto: SubmitScreeningDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const app = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);

    if (
      dto.screeningResult === ScreeningResult.NOT_SUITABLE &&
      (!dto.notSuitableReason || dto.notSuitableReason.trim().length < 3)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'notSuitableReason (>= 3 chars) is required when screeningResult is NOT_SUITABLE',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Connected + Interested conditional validation
    const effectiveInterest = dto.candidateInterest ?? app.candidateInterest;
    if (
      app.latestCallStatus === CallOutcomeStatus.CONNECTED &&
      effectiveInterest === CandidateInterest.INTERESTED &&
      dto.screeningResult !== ScreeningResult.PENDING &&
      (!dto.technicalSkills?.trim() || !dto.screeningNotes?.trim())
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'technicalSkills and screeningNotes are required before completing screening for Connected + Interested candidates',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Validate required job-specific screening questions
    const job = await this.jobModel
      .findOne({ _id: app.jobId, deletedAt: null })
      .lean()
      .exec();
    const answers = dto.questionAnswers ?? [];
    if (job?.screeningQuestions?.length) {
      const answerMap = new Map(
        answers.map((a) => [a.questionId, a.answer?.trim() ?? '']),
      );
      for (const q of job.screeningQuestions) {
        if (q.required && !answerMap.get(q.questionId)) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Required screening question "${q.prompt}" must be answered`,
            HttpStatus.BAD_REQUEST,
          );
        }
      }
    }

    const now = new Date();
    const nextStage =
      dto.screeningResult === ScreeningResult.NOT_SUITABLE
        ? ApplicationStage.REJECTED
        : app.stage === ApplicationStage.NEW ||
            app.stage === ApplicationStage.ASSIGNED ||
            app.stage === ApplicationStage.CONTACTED ||
            app.stage === ApplicationStage.INTERESTED
          ? ApplicationStage.SCREENING
          : app.stage;

    await this.applicationModel
      .updateOne(
        { _id: applicationId, deletedAt: null },
        {
          $set: {
            stage: nextStage,
            screening: {
              technicalSkills: dto.technicalSkills ?? null,
              relevantExperience: dto.relevantExperience ?? null,
              projectExperience: dto.projectExperience ?? null,
              communicationAssessment: dto.communicationAssessment ?? null,
              jobMatch: dto.jobMatch ?? null,
              candidateInterest: effectiveInterest ?? null,
              screeningNotes: dto.screeningNotes ?? null,
              screeningResult: dto.screeningResult,
              notSuitableReason: dto.notSuitableReason ?? null,
              questionAnswers: answers,
              completedAt:
                dto.screeningResult !== ScreeningResult.PENDING ? now : null,
              completedBy: scope.actorId,
              submittedAt: now,
              reviewedBy: app.screening?.reviewedBy ?? null,
              reviewedAt: app.screening?.reviewedAt ?? null,
              reviewRemarks: app.screening?.reviewRemarks ?? null,
            },
            updatedBy: scope.actorId,
            ...(dto.screeningResult === ScreeningResult.NOT_SUITABLE
              ? { rejectionReason: dto.notSuitableReason ?? null }
              : {}),
          },
          ...(nextStage !== app.stage
            ? {
                $push: {
                  stageHistory: {
                    fromStage: app.stage,
                    toStage: nextStage,
                    changedBy: scope.actorId,
                    changedAt: now,
                    remarks: `Screening result: ${dto.screeningResult}`,
                  },
                },
              }
            : {}),
        },
      )
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_SCREENING_SUBMITTED,
      targetModel: AuditTargetModel.RECRUITMENT_APPLICATION,
      targetId: applicationId,
      actorId: scope.actorId,
      details: { screeningResult: dto.screeningResult },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return this.getApplicationDetail(applicationId, caller);
  }

  async reviewScreening(
    applicationId: Types.ObjectId,
    dto: ReviewScreeningDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const app = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);

    if (
      dto.screeningResult === ScreeningResult.NOT_SUITABLE &&
      !dto.notSuitableReason?.trim()
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'notSuitableReason is required when rejecting screening',
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    const nextStage =
      dto.screeningResult === ScreeningResult.NOT_SUITABLE
        ? ApplicationStage.REJECTED
        : app.stage;

    await this.applicationModel
      .updateOne(
        { _id: applicationId, deletedAt: null },
        {
          $set: {
            stage: nextStage,
            'screening.screeningResult': dto.screeningResult,
            'screening.notSuitableReason': dto.notSuitableReason ?? null,
            'screening.reviewedBy': scope.actorId,
            'screening.reviewedAt': now,
            'screening.reviewRemarks': dto.reviewRemarks ?? null,
            updatedBy: scope.actorId,
          },
          ...(nextStage !== app.stage
            ? {
                $push: {
                  stageHistory: {
                    fromStage: app.stage,
                    toStage: nextStage,
                    changedBy: scope.actorId,
                    changedAt: now,
                    remarks: dto.notSuitableReason ?? dto.reviewRemarks ?? null,
                  },
                },
              }
            : {}),
        },
      )
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_SCREENING_REVIEWED,
      targetModel: AuditTargetModel.RECRUITMENT_APPLICATION,
      targetId: applicationId,
      actorId: scope.actorId,
      details: { screeningResult: dto.screeningResult },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    if (
      app.assignedExecutiveId &&
      !app.assignedExecutiveId.equals(scope.actorId)
    ) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: app.assignedExecutiveId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_APPLICATION_ASSIGNED,
        title: `Screening Reviewed (${dto.screeningResult.replace(/_/g, ' ')}): ${app.applicationCode}`,
        message:
          dto.reviewRemarks?.trim() ||
          dto.notSuitableReason?.trim() ||
          `${scope.actorName} reviewed screening for ${app.applicationCode}.`,
        entityType: 'RecruitmentApplication',
        entityId: applicationId,
      });
    }

    return this.getApplicationDetail(applicationId, caller);
  }

  async recommendOrDecideShortlist(
    applicationId: Types.ObjectId,
    dto: RecommendShortlistDto,
    caller: AuthenticatedUser,
    isManagerDecision: boolean,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const app = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);

    if (
      dto.decision === ShortlistDecision.RECOMMENDED &&
      (!dto.notes || dto.notes.trim().length < 5)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Recommendation notes (>= 5 characters) are required when recommending for shortlist',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      !isManagerDecision &&
      (dto.decision === ShortlistDecision.SHORTLISTED ||
        dto.decision === ShortlistDecision.REJECTED)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only HR Managers can finalize Shortlisted or Rejected shortlist decisions',
        HttpStatus.FORBIDDEN,
      );
    }

    const now = new Date();
    let nextStage = app.stage;
    if (dto.decision === ShortlistDecision.RECOMMENDED) {
      nextStage = ApplicationStage.SHORTLIST_RECOMMENDED;
    } else if (dto.decision === ShortlistDecision.SHORTLISTED) {
      nextStage = ApplicationStage.SHORTLISTED;
    } else if (dto.decision === ShortlistDecision.REJECTED) {
      nextStage = ApplicationStage.REJECTED;
    }

    const updateSet: Record<string, unknown> = {
      stage: nextStage,
      updatedBy: scope.actorId,
      'shortlistRecommendation.decision': dto.decision,
      'shortlistRecommendation.submittedAt': now,
    };

    if (!isManagerDecision) {
      updateSet['shortlistRecommendation.notes'] = dto.notes ?? null;
      updateSet['shortlistRecommendation.matchingSkills'] =
        dto.matchingSkills ?? [];
      updateSet['shortlistRecommendation.relevantExperience'] =
        dto.relevantExperience ?? null;
      updateSet['shortlistRecommendation.expectedInterviewRound'] =
        dto.expectedInterviewRound ?? null;
      updateSet['shortlistRecommendation.recommendedBy'] = scope.actorId;
      updateSet['shortlistRecommendation.recommendedAt'] = now;
    } else {
      updateSet['shortlistRecommendation.reviewedBy'] = scope.actorId;
      updateSet['shortlistRecommendation.reviewedAt'] = now;
      updateSet['shortlistRecommendation.reviewRemarks'] =
        dto.reviewRemarks ?? dto.notes ?? null;
    }

    await this.applicationModel
      .updateOne(
        { _id: applicationId, deletedAt: null },
        {
          $set: updateSet,
          ...(nextStage !== app.stage
            ? {
                $push: {
                  stageHistory: {
                    fromStage: app.stage,
                    toStage: nextStage,
                    changedBy: scope.actorId,
                    changedAt: now,
                    remarks: dto.reviewRemarks ?? dto.notes ?? null,
                  },
                },
              }
            : {}),
        },
      )
      .exec();

    await this.auditLogsService.createAuditLog({
      action: isManagerDecision
        ? AuditAction.RECRUITMENT_SHORTLIST_DECIDED
        : AuditAction.RECRUITMENT_SHORTLIST_RECOMMENDED,
      targetModel: AuditTargetModel.RECRUITMENT_APPLICATION,
      targetId: applicationId,
      actorId: scope.actorId,
      details: { decision: dto.decision },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    if (!isManagerDecision && app.assignedHrManagerId) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: app.assignedHrManagerId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_APPLICATION_ASSIGNED,
        title: `Shortlist Recommended: ${app.applicationCode}`,
        message:
          dto.notes?.trim() ||
          `${scope.actorName} recommended ${app.applicationCode} for shortlisting.`,
        entityType: 'RecruitmentApplication',
        entityId: applicationId,
      });
    } else if (isManagerDecision && app.assignedExecutiveId) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: app.assignedExecutiveId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_APPLICATION_ASSIGNED,
        title: `Shortlist Decision (${dto.decision.replace(/_/g, ' ')}): ${app.applicationCode}`,
        message:
          dto.reviewRemarks?.trim() ||
          dto.notes?.trim() ||
          `${scope.actorName} finalized shortlist decision for ${app.applicationCode}.`,
        entityType: 'RecruitmentApplication',
        entityId: applicationId,
      });
    }

    return this.getApplicationDetail(applicationId, caller);
  }

  async uploadResume(
    applicationId: Types.ObjectId,
    file: Express.Multer.File,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const app = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);

    if (!file || !file.buffer) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Resume file is required',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (file.buffer.length > MAX_RESUME_FILE_SIZE_BYTES) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Resume file exceeds maximum size of ${MAX_RESUME_FILE_SIZE_BYTES / (1024 * 1024)}MB`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const validation = validateFileContent(
      file.buffer,
      file.mimetype,
      ALLOWED_RESUME_MIME_TYPES,
      file.originalname,
    );
    if (!validation.isValid) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        validation.error ?? 'Invalid resume file signature (PDF or DOCX only)',
        HttpStatus.BAD_REQUEST,
      );
    }

    const verifiedMime = validation.detectedMime ?? file.mimetype;
    const uploadRes = await this.storageService.uploadFile(
      { ...file, mimetype: verifiedMime },
      `hrms/recruitment/resumes/${applicationId.toString()}`,
      [...ALLOWED_RESUME_MIME_TYPES],
      MAX_RESUME_FILE_SIZE_BYTES,
    );

    const existingVersions = app.resumeVersions ?? [];
    const nextVersionNumber = existingVersions.length + 1;
    const now = new Date();
    const updatedVersions = [
      ...existingVersions.map((v) => ({ ...v, isCurrent: false })),
      {
        versionNumber: nextVersionNumber,
        storageKey: uploadRes.key,
        originalFileName: file.originalname,
        mimeType: verifiedMime,
        sizeBytes: file.buffer.length,
        uploadedBy: scope.actorId,
        uploadedAt: now,
        isCurrent: true,
      },
    ];

    try {
      await this.applicationModel
        .updateOne(
          { _id: applicationId, deletedAt: null },
          {
            $set: {
              resumeVersions: updatedVersions,
              updatedBy: scope.actorId,
            },
          },
        )
        .exec();
    } catch (dbErr) {
      await this.storageService
        .deleteFile?.(uploadRes.key)
        .catch(() => undefined);
      throw dbErr;
    }

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_RESUME_UPLOADED,
      targetModel: AuditTargetModel.RECRUITMENT_APPLICATION,
      targetId: applicationId,
      actorId: scope.actorId,
      details: {
        versionNumber: nextVersionNumber,
        mimeType: validation.detectedMime ?? file.mimetype,
        sizeBytes: file.buffer.length,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return this.getApplicationDetail(applicationId, caller);
  }

  async getResumeDownloadUrl(
    applicationId: Types.ObjectId,
    versionNumber: number | undefined,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const app = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);

    const versions = app.resumeVersions ?? [];
    const target = versionNumber
      ? versions.find((v) => v.versionNumber === versionNumber)
      : (versions.find((v) => v.isCurrent) ?? versions[versions.length - 1]);

    if (!target) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'No resume uploaded for this application',
        HttpStatus.NOT_FOUND,
      );
    }

    const signedUrl = await this.storageService.getSignedDownloadUrl(
      target.storageKey,
      300,
      null,
      {
        originalFileName: target.originalFileName,
        disposition: 'attachment',
      },
    );

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_RESUME_DOWNLOADED,
      targetModel: AuditTargetModel.RECRUITMENT_APPLICATION,
      targetId: applicationId,
      actorId: scope.actorId,
      details: { versionNumber: target.versionNumber },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return {
      downloadUrl: signedUrl,
      expiresInSeconds: 300,
      versionNumber: target.versionNumber,
      originalFileName: target.originalFileName,
    };
  }

  async scheduleInterview(
    applicationId: Types.ObjectId,
    dto: CreateInterviewDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ): Promise<RecruitmentInterviewLean> {
    const scope = await this.scopeService.resolveScope(caller);
    const app = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);

    const now = new Date();
    const created = await this.interviewModel.create({
      interviewCode: this.scopeService.generateCode('INT'),
      applicationId: app._id,
      candidateId: app.candidateId,
      clientId: app.clientId,
      jobId: app.jobId,
      round: dto.round,
      scheduledAt: new Date(dto.scheduledAt),
      mode: dto.mode,
      interviewerName: dto.interviewerName ?? null,
      interviewerEmail: dto.interviewerEmail ?? null,
      status: InterviewStatus.SCHEDULED,
      result: InterviewResult.PENDING,
      createdBy: scope.actorId,
      updatedBy: scope.actorId,
      timestamp: now,
      submittedAt: now,
    });

    if (app.stage !== ApplicationStage.INTERVIEW_SCHEDULED) {
      await this.applicationModel
        .updateOne(
          { _id: app._id },
          {
            $set: {
              stage: ApplicationStage.INTERVIEW_SCHEDULED,
              updatedBy: scope.actorId,
            },
            $push: {
              stageHistory: {
                fromStage: app.stage,
                toStage: ApplicationStage.INTERVIEW_SCHEDULED,
                changedBy: scope.actorId,
                changedAt: now,
                remarks: `Interview scheduled (${dto.round})`,
              },
            },
          },
        )
        .exec();
    }

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_INTERVIEW_SCHEDULED,
      targetModel: AuditTargetModel.RECRUITMENT_INTERVIEW,
      targetId: created._id,
      actorId: scope.actorId,
      details: {
        interviewCode: created.interviewCode,
        applicationId: applicationId.toString(),
        round: dto.round,
        mode: dto.mode,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    if (
      app.assignedExecutiveId &&
      !app.assignedExecutiveId.equals(scope.actorId)
    ) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: app.assignedExecutiveId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_INTERVIEW_SCHEDULED,
        title: `Interview Scheduled (${dto.round})`,
        message: `${app.applicationCode} scheduled for ${new Date(dto.scheduledAt).toLocaleString()}`,
        entityType: 'RecruitmentInterview',
        entityId: created._id,
      });
    }

    if (
      app.assignedHrManagerId &&
      !app.assignedHrManagerId.equals(scope.actorId) &&
      scope.level === 'EXECUTIVE'
    ) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: app.assignedHrManagerId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_INTERVIEW_SCHEDULED,
        title: `Interview Scheduled (${dto.round})`,
        message: `${scope.actorName} scheduled ${app.applicationCode} for ${new Date(dto.scheduledAt).toLocaleString()}`,
        entityType: 'RecruitmentInterview',
        entityId: created._id,
      });
    }

    return created.toObject();
  }

  async updateInterview(
    interviewId: Types.ObjectId,
    dto: UpdateInterviewDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ): Promise<RecruitmentInterviewLean> {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.interviewModel
      .findOne({ _id: interviewId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Interview record not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const app = await this.applicationModel
      .findOne({ _id: existing.applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Related application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);

    const now = new Date();
    const updateSet: Record<string, unknown> = {
      updatedBy: scope.actorId,
      timestamp: now,
    };
    const pushOps: Record<string, unknown> = {};

    if (dto.round !== undefined) updateSet.round = dto.round;
    if (dto.mode !== undefined) updateSet.mode = dto.mode;
    if (dto.interviewerName !== undefined)
      updateSet.interviewerName = dto.interviewerName;
    if (dto.feedback !== undefined) updateSet.feedback = dto.feedback;
    if (dto.nextRoundSuggested !== undefined)
      updateSet.nextRoundSuggested = dto.nextRoundSuggested;
    if (dto.result !== undefined) updateSet.result = dto.result;

    if (dto.scheduledAt !== undefined) {
      const nextDt = new Date(dto.scheduledAt);
      updateSet.scheduledAt = nextDt;
      updateSet.status = dto.status ?? InterviewStatus.RESCHEDULED;
      pushOps.rescheduleHistory = {
        previousScheduledAt: existing.scheduledAt,
        newScheduledAt: nextDt,
        reason: dto.rescheduleReason ?? 'Interview rescheduled',
        rescheduledBy: scope.actorId,
        rescheduledAt: now,
      };
    } else if (dto.status !== undefined) {
      updateSet.status = dto.status;
    }

    const updated = await this.interviewModel
      .findOneAndUpdate(
        { _id: interviewId, deletedAt: null },
        {
          $set: updateSet,
          ...(Object.keys(pushOps).length > 0 ? { $push: pushOps } : {}),
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    if (dto.status === InterviewStatus.COMPLETED) {
      await this.applicationModel
        .updateOne(
          { _id: app._id, stage: ApplicationStage.INTERVIEW_SCHEDULED },
          {
            $set: {
              stage: ApplicationStage.INTERVIEW_COMPLETED,
              updatedBy: scope.actorId,
            },
            $push: {
              stageHistory: {
                fromStage: ApplicationStage.INTERVIEW_SCHEDULED,
                toStage: ApplicationStage.INTERVIEW_COMPLETED,
                changedBy: scope.actorId,
                changedAt: now,
                remarks: `Interview ${existing.interviewCode} completed (Selection still tracked separately)`,
              },
            },
          },
        )
        .exec();
    }

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_INTERVIEW_UPDATED,
      targetModel: AuditTargetModel.RECRUITMENT_INTERVIEW,
      targetId: interviewId,
      actorId: scope.actorId,
      details: { updatedFields: Object.keys(dto) },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    const interviewRecipients = [
      app.assignedExecutiveId,
      app.assignedHrManagerId,
    ].filter(
      (uid, idx, arr): uid is Types.ObjectId =>
        Boolean(uid) &&
        !uid!.equals(scope.actorId) &&
        arr.findIndex((other) => other?.equals(uid)) === idx,
    );
    const interviewSummary = dto.scheduledAt
      ? `Rescheduled to ${new Date(dto.scheduledAt).toLocaleString()}`
      : dto.result
        ? `Result updated to ${dto.result.replace(/_/g, ' ')}`
        : `Status updated to ${(dto.status ?? existing.status).replace(/_/g, ' ')}`;
    for (const recipientId of interviewRecipients) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: recipientId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_INTERVIEW_SCHEDULED,
        title: `Interview Updated (${updated?.round ?? existing.round}): ${app.applicationCode}`,
        message:
          dto.feedback?.trim() ||
          dto.rescheduleReason?.trim() ||
          interviewSummary,
        entityType: 'RecruitmentInterview',
        entityId: interviewId,
      });
    }

    return updated as RecruitmentInterviewLean;
  }

  async listInterviews(
    query: RecruitmentListQueryDto,
    caller: AuthenticatedUser,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const allowedAppIds = await this.applicationModel
      .distinct('_id', this.buildApplicationScopeFilter(scope))
      .exec();

    const filter: Record<string, unknown> = { deletedAt: null };
    if (!scope.isSuperAdmin) {
      filter.applicationId = { $in: allowedAppIds };
    }
    if (query.applicationId) {
      filter.applicationId = new Types.ObjectId(query.applicationId);
    }
    if (query.status) filter.status = query.status;

    const [data, total] = await Promise.all([
      this.interviewModel
        .find(filter)
        .sort({ scheduledAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.interviewModel.countDocuments(filter).exec(),
    ]);

    return {
      data: data.map((i) => ({ ...i, id: i._id.toString() })),
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  private resolveLocalDayBounds(
    now: Date,
    timeZone = 'Asia/Kolkata',
  ): { startOfToday: Date; endOfToday: Date } {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(now);
      const pick = (type: string) =>
        Number(parts.find((p) => p.type === type)?.value ?? 0);
      const tzAsUtc = Date.UTC(
        pick('year'),
        pick('month') - 1,
        pick('day'),
        pick('hour'),
        pick('minute'),
        pick('second'),
      );
      const offsetMs = tzAsUtc - now.getTime();
      const localMidnightUtc = Date.UTC(
        pick('year'),
        pick('month') - 1,
        pick('day'),
      );
      const startOfToday = new Date(localMidnightUtc - offsetMs);
      const endOfToday = new Date(startOfToday.getTime() + 86_400_000 - 1);
      return { startOfToday, endOfToday };
    } catch {
      const startOfToday = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      );
      const endOfToday = new Date(startOfToday.getTime() + 86_400_000 - 1);
      return { startOfToday, endOfToday };
    }
  }

  private computeCandidateFollowupBucket(
    status: CandidateFollowupStatus,
    scheduledAt: Date,
    now: Date,
    endOfToday: Date,
  ): string {
    if (status !== CandidateFollowupStatus.PENDING) {
      return status;
    }
    if (scheduledAt < now) {
      return 'OVERDUE';
    }
    if (scheduledAt <= endOfToday) {
      return 'DUE_TODAY';
    }
    return 'UPCOMING';
  }

  async createCandidateFollowup(
    applicationId: Types.ObjectId,
    dto: CreateCandidateFollowupDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ): Promise<RecruitmentCandidateFollowupLean> {
    const scope = await this.scopeService.resolveScope(caller);
    const app = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);

    const now = new Date();
    const scheduledAt = new Date(dto.scheduledAt);
    const ownerId = app.assignedExecutiveId ?? scope.actorId;
    const created = await this.followupModel.create({
      followupCode: this.scopeService.generateCode('CF'),
      applicationId: app._id,
      candidateId: app.candidateId,
      ownerId,
      scheduledAt,
      reason: dto.reason.trim(),
      nextAction: dto.nextAction?.trim() || null,
      status: CandidateFollowupStatus.PENDING,
      history: [
        {
          action: 'CREATED',
          fromStatus: null,
          toStatus: CandidateFollowupStatus.PENDING,
          previousScheduledAt: null,
          newScheduledAt: scheduledAt,
          fromOwnerId: null,
          toOwnerId: ownerId,
          remarks: dto.reason.trim(),
          nextAction: dto.nextAction?.trim() || null,
          changedBy: scope.actorId,
          changedAt: now,
        },
      ],
      createdBy: scope.actorId,
      timestamp: now,
      submittedAt: now,
    });

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_CANDIDATE_FOLLOWUP_CREATED,
      targetModel: AuditTargetModel.RECRUITMENT_CANDIDATE_FOLLOWUP,
      targetId: created._id,
      actorId: scope.actorId,
      details: {
        followupCode: created.followupCode,
        applicationId: applicationId.toString(),
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return created.toObject();
  }

  async updateCandidateFollowup(
    followupId: Types.ObjectId,
    dto: UpdateCandidateFollowupDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.followupModel
      .findOne({ _id: followupId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate follow-up not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const app = await this.applicationModel
      .findOne({ _id: existing.applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Related application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);

    if (
      existing.status === CandidateFollowupStatus.CANCELLED &&
      dto.status !== CandidateFollowupStatus.PENDING
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cancelled follow-ups must be reopened to PENDING before editing',
        HttpStatus.BAD_REQUEST,
      );
    }

    const nextStatus = dto.status ?? existing.status;
    if (
      nextStatus === CandidateFollowupStatus.COMPLETED &&
      !dto.completionRemarks?.trim() &&
      !existing.completionRemarks?.trim()
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'completionRemarks are required when completing a candidate follow-up',
        HttpStatus.BAD_REQUEST,
      );
    }

    let nextOwnerId: Types.ObjectId | undefined;
    const isReassignment =
      Boolean(dto.ownerId) && dto.ownerId !== existing.ownerId.toString();
    if (isReassignment && dto.ownerId) {
      const canReassign =
        scope.isSuperAdmin ||
        (scope.level === 'MANAGER_TEAM' &&
          (scope.permissions.has(
            PermissionKeys.RECRUITMENT_FOLLOWUPS_REASSIGN,
          ) ||
            scope.permissions.has(
              PermissionKeys.RECRUITMENT_FOLLOWUPS_ASSIGN,
            )));
      if (!canReassign) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Only authorized HR Managers or Super Admin may reassign candidate follow-ups',
          HttpStatus.FORBIDDEN,
        );
      }
      nextOwnerId = new Types.ObjectId(dto.ownerId);
      await this.scopeService.validateActiveUser(nextOwnerId);
      if (!scope.isSuperAdmin) {
        this.scopeService.assertUserInTeamScope(nextOwnerId, scope);
      }
    }

    const now = new Date();
    const nextScheduledAt = dto.scheduledAt
      ? new Date(dto.scheduledAt)
      : undefined;
    const isRescheduled = Boolean(
      nextScheduledAt &&
      nextScheduledAt.getTime() !== existing.scheduledAt.getTime(),
    );
    const resolvedStatus =
      isRescheduled &&
      dto.status === undefined &&
      existing.status === CandidateFollowupStatus.PENDING
        ? CandidateFollowupStatus.PENDING
        : nextStatus;

    const historyAction =
      resolvedStatus === CandidateFollowupStatus.COMPLETED &&
      existing.status !== CandidateFollowupStatus.COMPLETED
        ? 'COMPLETED'
        : resolvedStatus === CandidateFollowupStatus.CANCELLED &&
            existing.status !== CandidateFollowupStatus.CANCELLED
          ? 'CANCELLED'
          : isReassignment
            ? 'REASSIGNED'
            : isRescheduled
              ? 'RESCHEDULED'
              : 'UPDATED';

    const historyEntry = {
      action: historyAction,
      fromStatus: existing.status,
      toStatus: resolvedStatus,
      previousScheduledAt: isRescheduled ? existing.scheduledAt : null,
      newScheduledAt: isRescheduled ? nextScheduledAt! : null,
      fromOwnerId: isReassignment ? existing.ownerId : null,
      toOwnerId: isReassignment ? nextOwnerId! : null,
      remarks:
        dto.completionRemarks?.trim() ??
        dto.rescheduleReason?.trim() ??
        dto.reason?.trim() ??
        null,
      nextAction:
        dto.nextAction !== undefined
          ? dto.nextAction?.trim() || null
          : (existing.nextAction ?? null),
      changedBy: scope.actorId,
      changedAt: now,
    };

    const updated = await this.followupModel
      .findOneAndUpdate(
        { _id: followupId, deletedAt: null },
        {
          $set: {
            ...(resolvedStatus !== existing.status || dto.status !== undefined
              ? { status: resolvedStatus }
              : {}),
            ...(dto.completionRemarks !== undefined
              ? { completionRemarks: dto.completionRemarks.trim() || null }
              : {}),
            ...(dto.reason !== undefined ? { reason: dto.reason.trim() } : {}),
            ...(dto.rescheduleReason !== undefined
              ? { rescheduleReason: dto.rescheduleReason.trim() || null }
              : {}),
            ...(nextScheduledAt
              ? {
                  scheduledAt: nextScheduledAt,
                  reminderSentAt: null,
                  overdueAlertSentAt: null,
                }
              : {}),
            ...(dto.nextAction !== undefined
              ? { nextAction: dto.nextAction.trim() || null }
              : {}),
            ...(nextOwnerId ? { ownerId: nextOwnerId } : {}),
            ...(resolvedStatus === CandidateFollowupStatus.COMPLETED
              ? { completedAt: now }
              : resolvedStatus === CandidateFollowupStatus.PENDING
                ? { completedAt: null }
                : {}),
            timestamp: now,
          },
          $push: { history: historyEntry },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    if (isReassignment && nextOwnerId) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: nextOwnerId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_FOLLOWUP_ASSIGNED,
        title: `Candidate Follow-up Reassigned (${existing.followupCode})`,
        message: `${existing.reason} • Due ${(
          nextScheduledAt ?? existing.scheduledAt
        ).toLocaleString()}`,
        entityType: 'RecruitmentApplication',
        entityId: existing.applicationId,
      });
    }

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_CANDIDATE_FOLLOWUP_UPDATED,
      targetModel: AuditTargetModel.RECRUITMENT_CANDIDATE_FOLLOWUP,
      targetId: followupId,
      actorId: scope.actorId,
      details: {
        action: historyAction,
        fromStatus: existing.status,
        status: resolvedStatus,
        rescheduled: isRescheduled,
        reassignedTo: nextOwnerId?.toString() ?? null,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    const { endOfToday } = this.resolveLocalDayBounds(now);
    const bucket = this.computeCandidateFollowupBucket(
      updated!.status,
      updated!.scheduledAt,
      now,
      endOfToday,
    );
    return {
      ...updated,
      id: updated!._id.toString(),
      ownerId: updated!.ownerId.toString(),
      ownerUserId: updated!.ownerId.toString(),
      bucket,
      computedBucket: bucket,
    };
  }

  async listCandidateFollowups(
    query: RecruitmentListQueryDto,
    caller: AuthenticatedUser,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 50));
    const filter: Record<string, unknown> = { deletedAt: null };

    if (!scope.isSuperAdmin) {
      const allowedAppIds = await this.applicationModel
        .distinct('_id', this.buildApplicationScopeFilter(scope))
        .exec();
      filter.applicationId = { $in: allowedAppIds };
    }
    if (query.status) filter.status = query.status;

    const now = new Date();
    const { endOfToday } = this.resolveLocalDayBounds(now);

    if (query.bucket === 'DUE_TODAY') {
      filter.status = CandidateFollowupStatus.PENDING;
      filter.scheduledAt = { $gte: now, $lte: endOfToday };
    } else if (query.bucket === 'OVERDUE') {
      filter.status = CandidateFollowupStatus.PENDING;
      filter.scheduledAt = { $lt: now };
    } else if (query.bucket === 'UPCOMING') {
      filter.status = CandidateFollowupStatus.PENDING;
      filter.scheduledAt = { $gt: endOfToday };
    } else if (query.bucket === 'PENDING') {
      filter.status = CandidateFollowupStatus.PENDING;
    } else if (query.bucket === 'COMPLETED') {
      filter.status = CandidateFollowupStatus.COMPLETED;
    } else if (query.bucket === 'CANCELLED') {
      filter.status = CandidateFollowupStatus.CANCELLED;
    }

    const [items, total] = await Promise.all([
      this.followupModel
        .find(filter)
        .sort({ scheduledAt: 1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.followupModel.countDocuments(filter).exec(),
    ]);

    if (items.length === 0) {
      return {
        data: [],
        meta: buildPaginationMeta(total, page, limit),
      };
    }

    const appIds = Array.from(
      new Set(items.map((f) => f.applicationId.toString())),
    ).map((id) => new Types.ObjectId(id));
    const candIds = Array.from(
      new Set(items.map((f) => f.candidateId.toString())),
    ).map((id) => new Types.ObjectId(id));

    const [apps, candidates] = await Promise.all([
      this.applicationModel
        .find({ _id: { $in: appIds } })
        .select(
          '_id applicationCode clientId jobId taskId stage assignedExecutiveId',
        )
        .lean()
        .exec(),
      this.candidateModel
        .find({ _id: { $in: candIds } })
        .select('_id candidateCode name mobile email')
        .lean()
        .exec(),
    ]);

    const clientIds = Array.from(
      new Set(apps.map((a) => a.clientId.toString())),
    ).map((id) => new Types.ObjectId(id));
    const jobIds = Array.from(new Set(apps.map((a) => a.jobId.toString()))).map(
      (id) => new Types.ObjectId(id),
    );

    const [clients, jobs] = await Promise.all([
      clientIds.length > 0
        ? this.clientModel
            .find({ _id: { $in: clientIds } })
            .select('_id name clientCode')
            .lean()
            .exec()
        : Promise.resolve([]),
      jobIds.length > 0
        ? this.jobModel
            .find({ _id: { $in: jobIds } })
            .select('_id title jobCode')
            .lean()
            .exec()
        : Promise.resolve([]),
    ]);

    const appMap = new Map(apps.map((a) => [a._id.toString(), a]));
    const candMap = new Map(candidates.map((c) => [c._id.toString(), c]));
    const clientMap = new Map(clients.map((c) => [c._id.toString(), c]));
    const jobMap = new Map(jobs.map((j) => [j._id.toString(), j]));

    const userIdsToResolve: Types.ObjectId[] = [];
    for (const f of items) {
      if (f.ownerId) userIdsToResolve.push(f.ownerId);
      if (f.createdBy) userIdsToResolve.push(f.createdBy);
      for (const h of f.history ?? []) {
        if (h.changedBy) userIdsToResolve.push(h.changedBy);
        if (h.fromOwnerId) userIdsToResolve.push(h.fromOwnerId);
        if (h.toOwnerId) userIdsToResolve.push(h.toOwnerId);
      }
    }
    const userNamesMap =
      typeof this.scopeService.resolveUserDisplayNames === 'function'
        ? await this.scopeService.resolveUserDisplayNames(userIdsToResolve)
        : new Map<string, string>();

    return {
      data: items.map((f) => {
        const app = appMap.get(f.applicationId.toString());
        const cand = candMap.get(f.candidateId.toString());
        const client = app ? clientMap.get(app.clientId.toString()) : undefined;
        const job = app ? jobMap.get(app.jobId.toString()) : undefined;
        const bucket = this.computeCandidateFollowupBucket(
          f.status,
          f.scheduledAt,
          now,
          endOfToday,
        );
        return {
          ...f,
          id: f._id.toString(),
          applicationId: f.applicationId.toString(),
          candidateId: f.candidateId.toString(),
          ownerId: f.ownerId.toString(),
          ownerUserId: f.ownerId.toString(),
          ownerName: userNamesMap.get(f.ownerId.toString()) ?? null,
          createdBy: f.createdBy.toString(),
          createdByName: userNamesMap.get(f.createdBy.toString()) ?? null,
          bucket,
          computedBucket: bucket,
          application: app
            ? {
                id: app._id.toString(),
                applicationCode: app.applicationCode,
                stage: app.stage,
                taskId: app.taskId ? app.taskId.toString() : null,
              }
            : null,
          candidate: cand ? { ...cand, id: cand._id.toString() } : null,
          client: client ? { ...client, id: client._id.toString() } : null,
          job: job ? { ...job, id: job._id.toString() } : null,
          history: (f.history ?? []).map((h) => ({
            ...h,
            changedBy: h.changedBy.toString(),
            changedByName: userNamesMap.get(h.changedBy.toString()) ?? null,
            fromOwnerId: h.fromOwnerId ? h.fromOwnerId.toString() : null,
            toOwnerId: h.toOwnerId ? h.toOwnerId.toString() : null,
            fromOwnerName: h.fromOwnerId
              ? (userNamesMap.get(h.fromOwnerId.toString()) ?? null)
              : null,
            toOwnerName: h.toOwnerId
              ? (userNamesMap.get(h.toOwnerId.toString()) ?? null)
              : null,
          })),
        };
      }),
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async exportApplicationsCsv(
    query: RecruitmentListQueryDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ): Promise<string> {
    const scope = await this.scopeService.resolveScope(caller);
    const filter: Record<string, unknown> =
      this.buildApplicationScopeFilter(scope);
    if (query.stage) filter.stage = query.stage;
    if (query.clientId) filter.clientId = new Types.ObjectId(query.clientId);
    if (query.jobId) filter.jobId = new Types.ObjectId(query.jobId);

    const apps = await this.applicationModel
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(2000)
      .lean()
      .exec();

    const enriched = await this.enrichApplications(apps);

    const headers: Array<{ key: string; label: string }> = [
      { key: 'applicationCode', label: 'Application ID' },
      { key: 'candidateCode', label: 'Candidate ID' },
      { key: 'candidateName', label: 'Candidate Name' },
      { key: 'mobile', label: 'Mobile' },
      { key: 'email', label: 'Email' },
      { key: 'clientName', label: 'Client' },
      { key: 'jobTitle', label: 'Job Requirement' },
      { key: 'source', label: 'Source' },
      { key: 'stage', label: 'Stage' },
      { key: 'latestCallStatus', label: 'Latest Call Status' },
      { key: 'callAttemptsCount', label: 'Call Attempts' },
      { key: 'lastContactedAt', label: 'Last Contacted (UTC)' },
      { key: 'createdAt', label: 'Created Date (UTC)' },
      { key: 'submittedAt', label: 'Submitted At (UTC)' },
    ];

    const rows: Array<Record<string, unknown>> = enriched.map((a) => ({
      applicationCode: a.applicationCode,
      candidateCode: a.candidate?.candidateCode ?? '',
      candidateName: a.candidate?.name ?? '',
      mobile: a.candidate?.mobile ?? '',
      email: a.candidate?.email ?? '',
      clientName: a.client?.name ?? '',
      jobTitle: a.job?.title ?? '',
      source: a.source,
      stage: a.stage,
      latestCallStatus: a.latestCallStatus ?? '',
      callAttemptsCount: String(a.callAttemptsCount ?? 0),
      lastContactedAt: a.lastContactedAt
        ? new Date(a.lastContactedAt).toISOString()
        : '',
      createdAt: a.createdAt ? new Date(a.createdAt).toISOString() : '',
      submittedAt: a.submittedAt ? new Date(a.submittedAt).toISOString() : '',
    }));

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_CANDIDATES_EXPORTED,
      targetModel: AuditTargetModel.RECRUITMENT_APPLICATION,
      targetId: null,
      actorId: scope.actorId,
      details: { exportedCount: rows.length },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return buildCsvDocument(headers, rows);
  }

  // ── Candidate Notes / Comments (Strictly Separate from Calling & Quota) ──

  async listCandidateNotes(
    applicationId: Types.ObjectId,
    caller: AuthenticatedUser,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const app = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);
    if (!this.noteModel) return [];

    const notes = await this.noteModel
      .find({ applicationId, deletedAt: null })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean()
      .exec();

    return notes.map((n) => ({
      ...n,
      id: n._id.toString(),
      applicationId: n.applicationId.toString(),
      candidateId: n.candidateId.toString(),
      createdBy: n.createdBy.toString(),
    }));
  }

  /**
   * Records a candidate remark / comment separately from phone call attempts.
   * NEVER creates a CallAttempt, consumes rate-limit quota, updates lastContactedAt,
   * or modifies application stage.
   */
  async createCandidateNote(
    applicationId: Types.ObjectId,
    dto: CreateCandidateNoteDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const app = await this.applicationModel
      .findOne({ _id: applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);
    if (!this.noteModel) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'CandidateNote repository is unavailable',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    const now = new Date();
    const created = await this.noteModel.create({
      noteCode: this.scopeService.generateCode('NOTE'),
      candidateId: app.candidateId,
      applicationId: app._id,
      clientId: app.clientId,
      jobId: app.jobId,
      note: dto.note?.trim() || null,
      noteType: dto.noteType ?? CandidateNoteType.GENERAL,
      createdBy: scope.actorId,
      createdByName: scope.actorName,
      updatedBy: scope.actorId,
      updatedByName: scope.actorName,
      submittedAt: now,
      timestamp: now,
    });

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_NOTE_CREATED,
      targetModel: AuditTargetModel.RECRUITMENT_CANDIDATE_NOTE,
      targetId: created._id,
      actorId: scope.actorId,
      details: {
        noteCode: created.noteCode,
        noteType: created.noteType,
        applicationId: app._id.toString(),
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    const plain = created.toObject();
    return {
      ...plain,
      id: plain._id.toString(),
      applicationId: plain.applicationId.toString(),
      candidateId: plain.candidateId.toString(),
      createdBy: plain.createdBy.toString(),
    };
  }

  async updateCandidateNote(
    noteId: Types.ObjectId,
    dto: UpdateCandidateNoteDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    if (!this.noteModel) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'CandidateNote repository is unavailable',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    const existing = await this.noteModel
      .findOne({ _id: noteId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate note not found',
        HttpStatus.NOT_FOUND,
      );
    }
    const app = await this.applicationModel
      .findOne({ _id: existing.applicationId, deletedAt: null })
      .lean()
      .exec();
    if (!app) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Linked application not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertApplicationAccess(app, scope);

    if (
      !scope.isSuperAdmin &&
      scope.level === 'EXECUTIVE' &&
      !existing.createdBy.equals(scope.actorId)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Executives can only edit their own candidate notes',
        HttpStatus.FORBIDDEN,
      );
    }

    const now = new Date();
    const updateSet: Record<string, unknown> = {
      updatedBy: scope.actorId,
      updatedByName: scope.actorName,
      timestamp: now,
    };
    if (dto.note !== undefined) updateSet.note = dto.note?.trim() || null;
    if (dto.noteType !== undefined && dto.noteType !== null) {
      updateSet.noteType = dto.noteType;
    }

    const updated = await this.noteModel
      .findOneAndUpdate(
        { _id: noteId, deletedAt: null },
        { $set: updateSet },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_NOTE_UPDATED,
      targetModel: AuditTargetModel.RECRUITMENT_CANDIDATE_NOTE,
      targetId: noteId,
      actorId: scope.actorId,
      details: { updatedFields: Object.keys(dto) },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return {
      ...updated,
      id: updated!._id.toString(),
      applicationId: updated!.applicationId.toString(),
      candidateId: updated!.candidateId.toString(),
      createdBy: updated!.createdBy.toString(),
    };
  }

  async deleteCandidateNote(
    noteId: Types.ObjectId,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    if (!this.noteModel) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'CandidateNote repository is unavailable',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    const existing = await this.noteModel
      .findOne({ _id: noteId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Candidate note not found',
        HttpStatus.NOT_FOUND,
      );
    }
    const app = await this.applicationModel
      .findOne({ _id: existing.applicationId, deletedAt: null })
      .lean()
      .exec();
    if (app) {
      this.scopeService.assertApplicationAccess(app, scope);
    }

    if (
      !scope.isSuperAdmin &&
      scope.level === 'EXECUTIVE' &&
      !existing.createdBy.equals(scope.actorId)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Executives can only delete their own candidate notes',
        HttpStatus.FORBIDDEN,
      );
    }

    const now = new Date();
    await this.noteModel
      .updateOne(
        { _id: noteId, deletedAt: null },
        { $set: { deletedAt: now, deletedBy: scope.actorId, timestamp: now } },
      )
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_NOTE_DELETED,
      targetModel: AuditTargetModel.RECRUITMENT_CANDIDATE_NOTE,
      targetId: noteId,
      actorId: scope.actorId,
      details: { noteCode: existing.noteCode },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return { deleted: true, id: noteId.toString() };
  }
}
