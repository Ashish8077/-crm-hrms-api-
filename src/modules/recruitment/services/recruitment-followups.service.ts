import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomUUID } from 'crypto';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { ClientMetadata } from '../../../common/types/client-metadata.type';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { CrmNotificationsService } from '../../dashboard/services/crm-notifications.service';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';
import {
  ApplicationStage,
  InternalFollowupStatus,
  MANAGER_FOLLOWUP_TRANSITIONS,
  ManagerFollowupStatus,
  ManagerResponseStatus,
  RecruitmentPriority,
  TERMINAL_OR_VERIFIED_DECISION_RESPONSES,
} from '../constants/recruitment.constant';
import { RecruitmentListQueryDto } from '../dto/recruitment-core.dto';
import {
  AcknowledgeInternalFollowupDto,
  AddInternalFollowupMessageDto,
  CloseInternalFollowupDto,
  CompleteManagerFollowupDto,
  CreateInternalFollowupRequestDto,
  CreateManagerFollowupAssignmentDto,
  ReassignInternalFollowupDto,
  ReassignManagerFollowupDto,
  ReopenInternalFollowupDto,
  ReopenManagerFollowupDto,
  RequestMoreInfoInternalFollowupDto,
  RespondInternalFollowupDto,
  UpdateManagerFollowupStatusDto,
} from '../dto/recruitment-followups.dto';
import {
  CandidateApplication,
  CandidateApplicationDocument,
} from '../schemas/candidate-application.schema';
import {
  CandidateMaster,
  CandidateMasterDocument,
} from '../schemas/candidate-master.schema';
import {
  InternalFollowupRequest,
  InternalFollowupRequestDocument,
} from '../schemas/internal-followup-request.schema';
import {
  ManagerFollowupAssignment,
  ManagerFollowupAssignmentDocument,
} from '../schemas/manager-followup-assignment.schema';
import {
  RecruitmentClient,
  RecruitmentClientDocument,
} from '../schemas/recruitment-client.schema';
import {
  RecruitmentJob,
  RecruitmentJobDocument,
} from '../schemas/recruitment-job.schema';
import {
  RecruitmentSettings,
  RecruitmentSettingsDocument,
} from '../schemas/recruitment-settings.schema';
import {
  RecruitmentTask,
  RecruitmentTaskDocument,
} from '../schemas/recruitment-task.schema';
import { RecruitmentScopeService } from './recruitment-scope.service';

@Injectable()
export class RecruitmentFollowupsService {
  constructor(
    private readonly scopeService: RecruitmentScopeService,
    private readonly auditLogsService: AuditLogsService,
    @InjectModel(CandidateApplication.name)
    private readonly applicationModel: Model<CandidateApplicationDocument>,
    @InjectModel(RecruitmentTask.name)
    private readonly taskModel: Model<RecruitmentTaskDocument>,
    @InjectModel(InternalFollowupRequest.name)
    private readonly internalFollowupModel: Model<InternalFollowupRequestDocument>,
    @InjectModel(ManagerFollowupAssignment.name)
    private readonly managerFollowupModel: Model<ManagerFollowupAssignmentDocument>,
    @InjectModel(RecruitmentSettings.name)
    private readonly settingsModel: Model<RecruitmentSettingsDocument>,
    @Optional()
    private readonly notificationsService?: CrmNotificationsService,
    @Optional()
    @InjectModel(CandidateMaster.name)
    private readonly candidateModel?: Model<CandidateMasterDocument>,
    @Optional()
    @InjectModel(RecruitmentClient.name)
    private readonly clientModel?: Model<RecruitmentClientDocument>,
    @Optional()
    @InjectModel(RecruitmentJob.name)
    private readonly jobModel?: Model<RecruitmentJobDocument>,
  ) {}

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

  private toObjectIdArray(
    values: Array<Types.ObjectId | string | null | undefined>,
  ): Types.ObjectId[] {
    const unique = new Set<string>();
    const out: Types.ObjectId[] = [];
    for (const v of values) {
      if (!v) continue;
      const str = v.toString();
      if (!Types.ObjectId.isValid(str) || unique.has(str)) continue;
      unique.add(str);
      out.push(new Types.ObjectId(str));
    }
    return out;
  }

  private async enrichInternalRequests<T extends Record<string, unknown>>(
    items: T[],
    now = new Date(),
  ) {
    if (items.length === 0) return [];
    const { startOfToday, endOfToday } = this.resolveLocalDayBounds(now);
    const openStatuses = new Set<InternalFollowupStatus>([
      InternalFollowupStatus.NEW,
      InternalFollowupStatus.ACKNOWLEDGED,
      InternalFollowupStatus.IN_PROGRESS,
      InternalFollowupStatus.WAITING_FOR_CLIENT,
      InternalFollowupStatus.MORE_INFORMATION_REQUIRED,
      InternalFollowupStatus.REASSIGNED,
      InternalFollowupStatus.REOPENED,
    ]);

    const candIds = this.toObjectIdArray(
      items.map((i) => i['candidateId'] as Types.ObjectId | undefined),
    );
    const appIds = this.toObjectIdArray(
      items.map((i) => i['applicationId'] as Types.ObjectId | undefined),
    );
    const clientIds = this.toObjectIdArray(
      items.map((i) => i['clientId'] as Types.ObjectId | undefined),
    );
    const jobIds = this.toObjectIdArray(
      items.map((i) => i['jobId'] as Types.ObjectId | undefined),
    );

    const userIds: Array<Types.ObjectId | string | null | undefined> = [];
    for (const r of items) {
      userIds.push(
        r['requestedByExecutiveId'] as Types.ObjectId | undefined,
        r['assignedHrManagerId'] as Types.ObjectId | undefined,
        r['respondedBy'] as Types.ObjectId | undefined,
        r['closedBy'] as Types.ObjectId | undefined,
      );
      const hist = Array.isArray(r['history'])
        ? (r['history'] as Array<Record<string, unknown>>)
        : [];
      for (const h of hist) {
        userIds.push(h['actorId'] as Types.ObjectId | undefined);
      }
    }

    const [candidates, apps, clients, jobs, nameMap] = await Promise.all([
      candIds.length > 0 && typeof this.candidateModel?.find === 'function'
        ? this.candidateModel
            .find({ _id: { $in: candIds } })
            .select('_id candidateCode name mobile')
            .lean()
            .exec()
        : Promise.resolve([]),
      appIds.length > 0 && typeof this.applicationModel?.find === 'function'
        ? this.applicationModel
            .find({ _id: { $in: appIds } })
            .select('_id applicationCode stage')
            .lean()
            .exec()
        : Promise.resolve([]),
      clientIds.length > 0 && typeof this.clientModel?.find === 'function'
        ? this.clientModel
            .find({ _id: { $in: clientIds } })
            .select('_id clientCode name')
            .lean()
            .exec()
        : Promise.resolve([]),
      jobIds.length > 0 && typeof this.jobModel?.find === 'function'
        ? this.jobModel
            .find({ _id: { $in: jobIds } })
            .select('_id jobCode title')
            .lean()
            .exec()
        : Promise.resolve([]),
      typeof this.scopeService.resolveUserDisplayNames === 'function'
        ? this.scopeService.resolveUserDisplayNames(
            this.toObjectIdArray(userIds),
          )
        : Promise.resolve(new Map<string, string>()),
    ]);

    const candMap = new Map(candidates.map((c) => [c._id.toString(), c]));
    const appMap = new Map(apps.map((a) => [a._id.toString(), a]));
    const clientMap = new Map(clients.map((c) => [c._id.toString(), c]));
    const jobMap = new Map(jobs.map((j) => [j._id.toString(), j]));

    return items.map((r) => {
      const id = (r['_id'] as Types.ObjectId).toString();
      const status = r['status'] as InternalFollowupStatus;
      const isOpen = openStatuses.has(status);
      const slaDueAt = r['slaDueAt']
        ? new Date(r['slaDueAt'] as Date | string)
        : null;
      const requestedDueDate = r['requestedDueDate']
        ? new Date(r['requestedDueDate'] as Date | string)
        : null;
      const isOverdue = Boolean(isOpen && slaDueAt && slaDueAt < now);
      const dueRef = requestedDueDate ?? slaDueAt;
      const isDueToday = Boolean(
        isOpen && dueRef && dueRef >= startOfToday && dueRef <= endOfToday,
      );

      const cand = r['candidateId']
        ? candMap.get((r['candidateId'] as Types.ObjectId).toString())
        : undefined;
      const app = r['applicationId']
        ? appMap.get((r['applicationId'] as Types.ObjectId).toString())
        : undefined;
      const client = r['clientId']
        ? clientMap.get((r['clientId'] as Types.ObjectId).toString())
        : undefined;
      const job = r['jobId']
        ? jobMap.get((r['jobId'] as Types.ObjectId).toString())
        : undefined;

      const requestedByStr = r['requestedByExecutiveId']
        ? (r['requestedByExecutiveId'] as Types.ObjectId).toString()
        : '';
      const assignedMgrStr = r['assignedHrManagerId']
        ? (r['assignedHrManagerId'] as Types.ObjectId).toString()
        : '';
      const respondedByStr = r['respondedBy']
        ? (r['respondedBy'] as Types.ObjectId).toString()
        : '';

      const latestResponseStatus = r['latestResponseStatus'] as
        ManagerResponseStatus | null | undefined;
      const latestResponse =
        latestResponseStatus && r['respondedAt']
          ? {
              responseStatus: latestResponseStatus,
              clientFeedback: (r['clientFeedback'] as string | null) ?? null,
              rejectionReason: (r['rejectionReason'] as string | null) ?? null,
              interviewFeedback:
                (r['interviewFeedback'] as string | null) ?? null,
              offerDetails: (r['offerDetails'] as string | null) ?? null,
              expectedNextUpdateDate: r['expectedNextUpdateDate']
                ? new Date(
                    r['expectedNextUpdateDate'] as Date | string,
                  ).toISOString()
                : null,
              managerRemarks: (r['managerRemarks'] as string | null) ?? null,
              isVerifiedClientUpdate: Boolean(r['isVerifiedClientUpdate']),
              respondedBy: respondedByStr,
              respondedByName: nameMap.get(respondedByStr) ?? 'HR Manager',
              submittedAt: new Date(
                r['respondedAt'] as Date | string,
              ).toISOString(),
            }
          : null;

      const rawHistory = Array.isArray(r['history'])
        ? (r['history'] as Array<Record<string, unknown>>)
        : [];
      const history = rawHistory.map((h) => {
        const actorStr = h['actorId']
          ? (h['actorId'] as Types.ObjectId).toString()
          : '';
        return {
          ...h,
          action:
            (h['action'] as string | undefined) ??
            (h['actionType'] as string | undefined) ??
            'COMMENT',
          actorId: actorStr,
          actorName:
            (h['actorName'] as string | null | undefined) ||
            nameMap.get(actorStr) ||
            'User',
        };
      });

      return {
        ...r,
        id,
        candidateId: (
          r['candidateId'] as Types.ObjectId | undefined
        )?.toString(),
        applicationId: (
          r['applicationId'] as Types.ObjectId | undefined
        )?.toString(),
        clientId: (r['clientId'] as Types.ObjectId | undefined)?.toString(),
        jobId: (r['jobId'] as Types.ObjectId | undefined)?.toString(),
        interviewId: r['interviewId']
          ? (r['interviewId'] as Types.ObjectId).toString()
          : null,
        requestedByExecutiveId: requestedByStr,
        assignedHrManagerId: assignedMgrStr,
        requestedByName: nameMap.get(requestedByStr) ?? null,
        assignedHrManagerName: nameMap.get(assignedMgrStr) ?? null,
        candidate: cand
          ? {
              id: cand._id.toString(),
              candidateCode: cand.candidateCode,
              name: cand.name ?? 'Candidate',
              mobile: cand.mobile ?? '',
            }
          : null,
        application: app
          ? {
              id: app._id.toString(),
              applicationCode: app.applicationCode,
              stage: app.stage,
            }
          : null,
        client: client
          ? {
              id: client._id.toString(),
              clientCode: client.clientCode,
              name: client.name ?? 'Client',
            }
          : null,
        job: job
          ? {
              id: job._id.toString(),
              jobCode: job.jobCode,
              title: job.title ?? 'Job Requirement',
            }
          : null,
        latestResponse,
        history,
        isOverdue,
        isDueToday,
      };
    });
  }

  private async enrichManagerFollowups<T extends Record<string, unknown>>(
    items: T[],
    now = new Date(),
  ) {
    if (items.length === 0) return [];
    const { startOfToday, endOfToday } = this.resolveLocalDayBounds(now);
    const openStatuses = new Set<ManagerFollowupStatus>([
      ManagerFollowupStatus.ASSIGNED,
      ManagerFollowupStatus.ACCEPTED,
      ManagerFollowupStatus.IN_PROGRESS,
      ManagerFollowupStatus.ON_HOLD,
      ManagerFollowupStatus.REASSIGNED,
      ManagerFollowupStatus.REOPENED,
    ]);

    const appIds = this.toObjectIdArray(
      items.map((m) => m['applicationId'] as Types.ObjectId | undefined),
    );
    const apps =
      appIds.length > 0 && typeof this.applicationModel?.find === 'function'
        ? await this.applicationModel
            .find({ _id: { $in: appIds } })
            .select(
              '_id applicationCode stage candidateId clientId jobId taskId',
            )
            .lean()
            .exec()
        : [];
    const appMap = new Map(apps.map((a) => [a._id.toString(), a]));

    const candIds = this.toObjectIdArray([
      ...items.map((m) => m['candidateId'] as Types.ObjectId | undefined),
      ...apps.map((a) => a.candidateId),
    ]);
    const clientIds = this.toObjectIdArray(apps.map((a) => a.clientId));
    const jobIds = this.toObjectIdArray(apps.map((a) => a.jobId));

    const userIds: Array<Types.ObjectId | string | null | undefined> = [];
    for (const m of items) {
      userIds.push(
        m['assignedExecutiveId'] as Types.ObjectId | undefined,
        m['assignedByManagerId'] as Types.ObjectId | undefined,
        m['createdBy'] as Types.ObjectId | undefined,
      );
      const hist = Array.isArray(m['history'])
        ? (m['history'] as Array<Record<string, unknown>>)
        : [];
      for (const h of hist) {
        userIds.push(
          h['actorId'] as Types.ObjectId | undefined,
          h['fromExecutiveId'] as Types.ObjectId | undefined,
          h['toExecutiveId'] as Types.ObjectId | undefined,
        );
      }
    }

    const [candidates, clients, jobs, nameMap] = await Promise.all([
      candIds.length > 0 && typeof this.candidateModel?.find === 'function'
        ? this.candidateModel
            .find({ _id: { $in: candIds } })
            .select('_id candidateCode name mobile')
            .lean()
            .exec()
        : Promise.resolve([]),
      clientIds.length > 0 && typeof this.clientModel?.find === 'function'
        ? this.clientModel
            .find({ _id: { $in: clientIds } })
            .select('_id clientCode name')
            .lean()
            .exec()
        : Promise.resolve([]),
      jobIds.length > 0 && typeof this.jobModel?.find === 'function'
        ? this.jobModel
            .find({ _id: { $in: jobIds } })
            .select('_id jobCode title')
            .lean()
            .exec()
        : Promise.resolve([]),
      typeof this.scopeService.resolveUserDisplayNames === 'function'
        ? this.scopeService.resolveUserDisplayNames(
            this.toObjectIdArray(userIds),
          )
        : Promise.resolve(new Map<string, string>()),
    ]);

    const candMap = new Map(candidates.map((c) => [c._id.toString(), c]));
    const clientMap = new Map(clients.map((c) => [c._id.toString(), c]));
    const jobMap = new Map(jobs.map((j) => [j._id.toString(), j]));

    return items.map((m) => {
      const id = (m['_id'] as Types.ObjectId).toString();
      const status = m['status'] as ManagerFollowupStatus;
      const isOpen = openStatuses.has(status);
      const dueAt = new Date(m['dueAt'] as Date | string);
      const isOverdue = Boolean(isOpen && dueAt < now);
      const isDueToday = Boolean(
        isOpen && dueAt >= startOfToday && dueAt <= endOfToday,
      );
      const bucket =
        status === ManagerFollowupStatus.COMPLETED ||
        status === ManagerFollowupStatus.CANCELLED
          ? status
          : isOverdue
            ? 'OVERDUE'
            : isDueToday
              ? 'DUE_TODAY'
              : 'PENDING';

      const appIdStr = m['applicationId']
        ? (m['applicationId'] as Types.ObjectId).toString()
        : '';
      const app = appMap.get(appIdStr);
      const candIdStr = m['candidateId']
        ? (m['candidateId'] as Types.ObjectId).toString()
        : (app?.candidateId?.toString() ?? '');
      const cand = candIdStr ? candMap.get(candIdStr) : undefined;
      const client = app?.clientId
        ? clientMap.get(app.clientId.toString())
        : undefined;
      const job = app?.jobId ? jobMap.get(app.jobId.toString()) : undefined;

      const execStr = m['assignedExecutiveId']
        ? (m['assignedExecutiveId'] as Types.ObjectId).toString()
        : '';
      const mgrStr = m['assignedByManagerId']
        ? (m['assignedByManagerId'] as Types.ObjectId).toString()
        : '';

      const rawHistory = Array.isArray(m['history'])
        ? (m['history'] as Array<Record<string, unknown>>)
        : [];
      const history = rawHistory.map((h) => {
        const actorStr = h['actorId']
          ? (h['actorId'] as Types.ObjectId).toString()
          : '';
        const fromExecStr = h['fromExecutiveId']
          ? (h['fromExecutiveId'] as Types.ObjectId).toString()
          : null;
        const toExecStr = h['toExecutiveId']
          ? (h['toExecutiveId'] as Types.ObjectId).toString()
          : null;
        return {
          ...h,
          actorId: actorStr,
          actorName:
            (h['actorName'] as string | null | undefined) ||
            nameMap.get(actorStr) ||
            'User',
          fromExecutiveId: fromExecStr,
          toExecutiveId: toExecStr,
          fromExecutiveName: fromExecStr
            ? (nameMap.get(fromExecStr) ?? null)
            : null,
          toExecutiveName: toExecStr ? (nameMap.get(toExecStr) ?? null) : null,
        };
      });

      return {
        ...m,
        id,
        candidateId: candIdStr,
        applicationId: appIdStr,
        taskId: m['taskId'] ? (m['taskId'] as Types.ObjectId).toString() : null,
        assignedExecutiveId: execStr,
        assignedByManagerId: mgrStr,
        assignedByHrManagerId: mgrStr,
        assignedExecutiveName: nameMap.get(execStr) ?? null,
        assignedByManagerName: nameMap.get(mgrStr) ?? null,
        candidate: cand
          ? {
              id: cand._id.toString(),
              candidateCode: cand.candidateCode,
              name: cand.name ?? 'Candidate',
              mobile: cand.mobile ?? '',
            }
          : null,
        application: app
          ? {
              id: app._id.toString(),
              applicationCode: app.applicationCode,
              stage: app.stage,
            }
          : null,
        client: client
          ? {
              id: client._id.toString(),
              clientCode: client.clientCode,
              name: client.name ?? 'Client',
            }
          : null,
        job: job
          ? {
              id: job._id.toString(),
              jobCode: job.jobCode,
              title: job.title ?? 'Job Requirement',
            }
          : null,
        history,
        bucket,
        computedBucket: bucket,
        isOverdue,
        isDueToday,
      };
    });
  }

  private async getSlaHours(): Promise<number> {
    const settings = await this.settingsModel
      .findOne({ singletonKey: 'default' })
      .lean()
      .exec();
    return settings?.internalFollowupSlaHours ?? 24;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. EXECUTIVE-TO-MANAGER INTERNAL FOLLOW-UP WORKFLOW (Section 11)
  // Never creates a CallAttempt and NEVER mutates Last Contacted.
  // ═══════════════════════════════════════════════════════════════════════════

  async createInternalRequest(
    dto: CreateInternalFollowupRequestDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const app = await this.applicationModel
      .findOne({ _id: new Types.ObjectId(dto.applicationId), deletedAt: null })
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

    const assignedHrManagerId = dto.assignedHrManagerId
      ? new Types.ObjectId(dto.assignedHrManagerId)
      : (app.assignedHrManagerId ??
        (await this.scopeService.resolveManagerUserForExecutive(
          scope.actorId,
        )));

    if (!assignedHrManagerId) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Could not resolve an authorized HR Manager for this internal follow-up request',
        HttpStatus.BAD_REQUEST,
      );
    }
    await this.scopeService.validateActiveUser(assignedHrManagerId);

    if (
      dto.assignedHrManagerId &&
      !scope.isSuperAdmin &&
      !app.assignedHrManagerId.equals(assignedHrManagerId)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Custom Manager assignment requires reassignment permissions',
        HttpStatus.FORBIDDEN,
      );
    }

    const now = new Date();
    const slaHours = await this.getSlaHours();
    const slaDueAt = new Date(now.getTime() + slaHours * 3_600_000);
    const requestedDueDate = dto.requestedDueDate
      ? new Date(dto.requestedDueDate)
      : slaDueAt;

    const created = await this.internalFollowupModel.create({
      requestCode: this.scopeService.generateCode('IFR'),
      candidateId: app.candidateId,
      applicationId: app._id,
      clientId: app.clientId,
      jobId: app.jobId,
      interviewId: dto.interviewId ? new Types.ObjectId(dto.interviewId) : null,
      requestCategory: dto.requestCategory,
      priority: dto.priority ?? RecruitmentPriority.MEDIUM,
      requestMessage: dto.requestMessage.trim(),
      requestedDueDate,
      slaDueAt,
      assignedHrManagerId,
      requestedByExecutiveId: scope.actorId,
      status: InternalFollowupStatus.NEW,
      history: [
        {
          entryId: randomUUID(),
          actionType: 'REQUEST_CREATED',
          actorId: scope.actorId,
          actorName: scope.actorName,
          actorRole: scope.level,
          message: dto.requestMessage.trim(),
          isInternalNote: false,
          statusFrom: null,
          statusTo: InternalFollowupStatus.NEW,
          timestamp: now,
        },
      ],
      createdBy: scope.actorId,
      timestamp: now,
      submittedAt: now,
    });

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_INTERNAL_FOLLOWUP_CREATED,
      targetModel: AuditTargetModel.RECRUITMENT_INTERNAL_FOLLOWUP,
      targetId: created._id,
      actorId: scope.actorId,
      details: {
        requestCode: created.requestCode,
        applicationId: app._id.toString(),
        requestCategory: dto.requestCategory,
        assignedHrManagerId: assignedHrManagerId.toString(),
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    await this.notificationsService?.notifyUserSafe({
      recipientUserId: assignedHrManagerId,
      actorUserId: scope.actorId,
      category: NotificationCategory.INTERNAL_FOLLOWUP_REQUESTED,
      title: `Internal Follow-up (${created.requestCode}): ${dto.requestCategory.replace(/_/g, ' ')}`,
      message: `${scope.actorName} requested status update for application ${app.applicationCode}`,
      entityType: 'InternalFollowupRequest',
      entityId: created._id,
    });

    const [enriched] = await this.enrichInternalRequests([
      created.toObject() as unknown as Record<string, unknown>,
    ]);
    return enriched;
  }

  async listInternalRequests(
    query: RecruitmentListQueryDto,
    caller: AuthenticatedUser,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const filter: Record<string, unknown> = { deletedAt: null };

    if (!scope.isSuperAdmin) {
      if (scope.level === 'MANAGER_TEAM') {
        filter.$or = [
          { assignedHrManagerId: { $in: scope.teamUserIds } },
          { requestedByExecutiveId: { $in: scope.teamUserIds } },
          { clientId: { $in: scope.authorizedClientIds } },
        ];
      } else {
        filter.requestedByExecutiveId = scope.actorId;
      }
    }

    if (query.status) filter.status = query.status;
    if (query.priority) filter.priority = query.priority;
    if (query.applicationId) {
      filter.applicationId = new Types.ObjectId(query.applicationId);
    }

    const now = new Date();
    const { startOfToday, endOfToday } = this.resolveLocalDayBounds(now);
    const openStatuses = [
      InternalFollowupStatus.NEW,
      InternalFollowupStatus.ACKNOWLEDGED,
      InternalFollowupStatus.IN_PROGRESS,
      InternalFollowupStatus.WAITING_FOR_CLIENT,
      InternalFollowupStatus.MORE_INFORMATION_REQUIRED,
      InternalFollowupStatus.REASSIGNED,
      InternalFollowupStatus.REOPENED,
    ];

    if (query.bucket === 'NEW') {
      filter.status = InternalFollowupStatus.NEW;
    } else if (query.bucket === 'PENDING') {
      filter.status = { $in: openStatuses };
    } else if (query.bucket === 'DUE_TODAY') {
      filter.status = { $in: openStatuses };
      filter.$and = [
        ...(Array.isArray(filter.$and) ? (filter.$and as unknown[]) : []),
        {
          $or: [
            { requestedDueDate: { $gte: startOfToday, $lte: endOfToday } },
            { slaDueAt: { $gte: startOfToday, $lte: endOfToday } },
          ],
        },
      ];
    } else if (query.bucket === 'UPCOMING') {
      filter.status = { $in: openStatuses };
      filter.slaDueAt = { $gt: endOfToday };
    } else if (query.bucket === 'OVERDUE') {
      filter.status = { $in: openStatuses };
      filter.slaDueAt = { $lt: now };
    } else if (query.bucket === 'RESPONDED') {
      filter.status = InternalFollowupStatus.RESPONSE_SUBMITTED;
    } else if (query.bucket === 'CLOSED') {
      filter.status = {
        $in: [
          InternalFollowupStatus.RESOLVED,
          InternalFollowupStatus.CLOSED,
          InternalFollowupStatus.CANCELLED,
        ],
      };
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
            { requestCode: rx },
            { requestMessage: rx },
            { managerRemarks: rx },
            { clientFeedback: rx },
          ],
        },
      ];
    }

    const [items, total] = await Promise.all([
      this.internalFollowupModel
        .find(filter)
        .sort({ slaDueAt: 1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.internalFollowupModel.countDocuments(filter).exec(),
    ]);

    const enriched = await this.enrichInternalRequests(
      items as unknown as Array<Record<string, unknown>>,
      now,
    );

    return {
      data: enriched,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async acknowledgeInternalRequest(
    requestId: Types.ObjectId,
    dto: AcknowledgeInternalFollowupDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.internalFollowupModel
      .findOne({ _id: requestId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Internal follow-up request not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertInternalRequestAccess(existing, scope);

    const nextStatus = dto.status ?? InternalFollowupStatus.ACKNOWLEDGED;
    if (
      nextStatus !== InternalFollowupStatus.ACKNOWLEDGED &&
      nextStatus !== InternalFollowupStatus.IN_PROGRESS &&
      nextStatus !== InternalFollowupStatus.WAITING_FOR_CLIENT
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Acknowledge endpoint accepts ACKNOWLEDGED, IN_PROGRESS, or WAITING_FOR_CLIENT',
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    const updated = await this.internalFollowupModel
      .findOneAndUpdate(
        { _id: requestId, deletedAt: null },
        {
          $set: {
            status: nextStatus,
            acknowledgedAt: existing.acknowledgedAt ?? now,
            ...(dto.revisedDueDate
              ? {
                  requestedDueDate: new Date(dto.revisedDueDate),
                  slaDueAt: new Date(dto.revisedDueDate),
                }
              : {}),
            timestamp: now,
          },
          $push: {
            history: {
              entryId: randomUUID(),
              actionType: 'ACKNOWLEDGED',
              actorId: scope.actorId,
              actorName: scope.actorName,
              actorRole: scope.level,
              message:
                dto.comment?.trim() ||
                `Status updated to ${nextStatus.replace(/_/g, ' ')}`,
              isInternalNote: false,
              statusFrom: existing.status,
              statusTo: nextStatus,
              timestamp: now,
            },
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_INTERNAL_FOLLOWUP_STATUS_CHANGED,
      targetModel: AuditTargetModel.RECRUITMENT_INTERNAL_FOLLOWUP,
      targetId: requestId,
      actorId: scope.actorId,
      details: { fromStatus: existing.status, toStatus: nextStatus },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    const [enriched] = await this.enrichInternalRequests([
      updated as unknown as Record<string, unknown>,
    ]);
    return enriched;
  }

  async requestMoreInfo(
    requestId: Types.ObjectId,
    dto: RequestMoreInfoInternalFollowupDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    if (!scope.isSuperAdmin && scope.level !== 'MANAGER_TEAM') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only HR Managers or Super Admins can request additional information',
        HttpStatus.FORBIDDEN,
      );
    }
    const existing = await this.internalFollowupModel
      .findOne({ _id: requestId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Internal follow-up request not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertInternalRequestAccess(existing, scope);

    const now = new Date();
    const updated = await this.internalFollowupModel
      .findOneAndUpdate(
        { _id: requestId, deletedAt: null },
        {
          $set: {
            status: InternalFollowupStatus.MORE_INFORMATION_REQUIRED,
            missingInfoNote: dto.missingInfoNote.trim(),
            timestamp: now,
          },
          $push: {
            history: {
              entryId: randomUUID(),
              actionType: 'MORE_INFO_REQUESTED',
              actorId: scope.actorId,
              actorName: scope.actorName,
              actorRole: scope.level,
              message: dto.missingInfoNote.trim(),
              isInternalNote: false,
              statusFrom: existing.status,
              statusTo: InternalFollowupStatus.MORE_INFORMATION_REQUIRED,
              timestamp: now,
            },
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.notificationsService?.notifyUserSafe({
      recipientUserId: existing.requestedByExecutiveId,
      actorUserId: scope.actorId,
      category: NotificationCategory.INTERNAL_FOLLOWUP_RESPONSE,
      title: `More Info Required: ${existing.requestCode}`,
      message: dto.missingInfoNote.trim(),
      entityType: 'InternalFollowupRequest',
      entityId: requestId,
    });

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_INTERNAL_FOLLOWUP_STATUS_CHANGED,
      targetModel: AuditTargetModel.RECRUITMENT_INTERNAL_FOLLOWUP,
      targetId: requestId,
      actorId: scope.actorId,
      details: {
        toStatus: InternalFollowupStatus.MORE_INFORMATION_REQUIRED,
        missingInfoNote: dto.missingInfoNote.trim(),
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    const [enriched] = await this.enrichInternalRequests([
      updated as unknown as Record<string, unknown>,
    ]);
    return enriched;
  }

  async addInternalMessage(
    requestId: Types.ObjectId,
    dto: AddInternalFollowupMessageDto,
    caller: AuthenticatedUser,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.internalFollowupModel
      .findOne({ _id: requestId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Internal follow-up request not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertInternalRequestAccess(existing, scope);

    const isExecReply = existing.requestedByExecutiveId.equals(scope.actorId);
    const now = new Date();
    const nextStatus =
      isExecReply &&
      existing.status === InternalFollowupStatus.MORE_INFORMATION_REQUIRED
        ? InternalFollowupStatus.IN_PROGRESS
        : existing.status;

    const updated = await this.internalFollowupModel
      .findOneAndUpdate(
        { _id: requestId, deletedAt: null },
        {
          $set: { status: nextStatus, timestamp: now },
          $push: {
            history: {
              entryId: randomUUID(),
              actionType: isExecReply ? 'EXECUTIVE_REPLY' : 'MANAGER_COMMENT',
              actorId: scope.actorId,
              actorName: scope.actorName,
              actorRole: scope.level,
              message: dto.message.trim(),
              isInternalNote: Boolean(dto.isInternalNote),
              statusFrom: existing.status,
              statusTo: nextStatus,
              timestamp: now,
            },
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    const recipient = isExecReply
      ? existing.assignedHrManagerId
      : existing.requestedByExecutiveId;
    await this.notificationsService?.notifyUserSafe({
      recipientUserId: recipient,
      actorUserId: scope.actorId,
      category: isExecReply
        ? NotificationCategory.INTERNAL_FOLLOWUP_REQUESTED
        : NotificationCategory.INTERNAL_FOLLOWUP_RESPONSE,
      title: `New message on ${existing.requestCode}`,
      message: dto.message.trim(),
      entityType: 'InternalFollowupRequest',
      entityId: requestId,
    });

    const [enriched] = await this.enrichInternalRequests([
      updated as unknown as Record<string, unknown>,
    ]);
    return enriched;
  }

  async respondToInternalRequest(
    requestId: Types.ObjectId,
    dto: RespondInternalFollowupDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    if (!scope.isSuperAdmin && scope.level !== 'MANAGER_TEAM') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only HR Managers or Super Admins can submit Manager responses',
        HttpStatus.FORBIDDEN,
      );
    }
    const existing = await this.internalFollowupModel
      .findOne({ _id: requestId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Internal follow-up request not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertInternalRequestAccess(existing, scope);

    if (
      dto.responseStatus === ManagerResponseStatus.REJECTED &&
      (!dto.rejectionReason || dto.rejectionReason.trim().length < 3)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'rejectionReason (>= 3 chars) is required when responseStatus is REJECTED',
        HttpStatus.BAD_REQUEST,
      );
    }

    const isTerminalDecision = TERMINAL_OR_VERIFIED_DECISION_RESPONSES.has(
      dto.responseStatus,
    );
    const isVerified = Boolean(dto.isVerifiedClientUpdate);
    if (isTerminalDecision && !isVerified) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot confirm Selected, Rejected, Offer, or Joined status based on an assumption; mark isVerifiedClientUpdate=true after client confirmation or choose a Pending status.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    const nextRequestStatus = dto.resolveImmediately
      ? InternalFollowupStatus.RESOLVED
      : InternalFollowupStatus.RESPONSE_SUBMITTED;

    const updated = await this.scopeService.runInTransaction(
      async (session) => {
        const updatedReq = await this.internalFollowupModel
          .findOneAndUpdate(
            { _id: requestId, deletedAt: null },
            {
              $set: {
                status: nextRequestStatus,
                latestResponseStatus: dto.responseStatus,
                clientFeedback: dto.clientFeedback ?? null,
                rejectionReason: dto.rejectionReason ?? null,
                interviewFeedback: dto.interviewFeedback ?? null,
                offerDetails: dto.offerDetails ?? null,
                expectedNextUpdateDate: dto.expectedNextUpdateDate
                  ? new Date(dto.expectedNextUpdateDate)
                  : null,
                managerRemarks: dto.managerRemarks ?? null,
                isVerifiedClientUpdate: isVerified,
                respondedBy: scope.actorId,
                respondedAt: now,
                submittedAt: now,
                timestamp: now,
                ...(dto.resolveImmediately
                  ? { closedAt: now, closedBy: scope.actorId }
                  : {}),
              },
              $push: {
                history: {
                  entryId: randomUUID(),
                  actionType: 'RESPONSE_SUBMITTED',
                  actorId: scope.actorId,
                  actorName: scope.actorName,
                  actorRole: scope.level,
                  message:
                    dto.managerRemarks?.trim() ||
                    dto.clientFeedback?.trim() ||
                    `Manager responded: ${dto.responseStatus}`,
                  isInternalNote: false,
                  statusFrom: existing.status,
                  statusTo: nextRequestStatus,
                  responseStatus: dto.responseStatus,
                  timestamp: now,
                },
              },
            },
            { returnDocument: 'after', session },
          )
          .lean()
          .exec();

        // Sync verified Manager selection decision back to CandidateApplication
        const app = await this.applicationModel
          .findOne({ _id: existing.applicationId })
          .session(session ?? null)
          .lean()
          .exec();
        if (app) {
          let syncedStage = app.stage;
          if (isVerified) {
            if (dto.responseStatus === ManagerResponseStatus.SELECTED) {
              syncedStage = ApplicationStage.SELECTED;
            } else if (dto.responseStatus === ManagerResponseStatus.REJECTED) {
              syncedStage = ApplicationStage.REJECTED;
            } else if (
              dto.responseStatus === ManagerResponseStatus.OFFER_RELEASED
            ) {
              syncedStage = ApplicationStage.OFFER_RELEASED;
            } else if (
              dto.responseStatus === ManagerResponseStatus.OFFER_ACCEPTED
            ) {
              syncedStage = ApplicationStage.OFFER_ACCEPTED;
            } else if (
              dto.responseStatus === ManagerResponseStatus.OFFER_DECLINED
            ) {
              syncedStage = ApplicationStage.OFFER_DECLINED;
            } else if (dto.responseStatus === ManagerResponseStatus.JOINED) {
              syncedStage = ApplicationStage.JOINED;
            } else if (
              dto.responseStatus === ManagerResponseStatus.NOT_JOINED
            ) {
              syncedStage = ApplicationStage.NOT_JOINED;
            }
          }

          await this.applicationModel
            .updateOne(
              { _id: app._id },
              {
                $set: {
                  selectionStatus: dto.responseStatus,
                  isVerifiedClientUpdate: isVerified,
                  ...(dto.clientFeedback
                    ? { clientFeedback: dto.clientFeedback }
                    : {}),
                  ...(dto.rejectionReason
                    ? { rejectionReason: dto.rejectionReason }
                    : {}),
                  ...(dto.offerDetails
                    ? { offerDetails: dto.offerDetails }
                    : {}),
                  ...(isVerified
                    ? {
                        managerVerifiedDecisionBy: scope.actorId,
                        managerVerifiedDecisionAt: now,
                      }
                    : {}),
                  stage: syncedStage,
                  updatedBy: scope.actorId,
                },
                ...(syncedStage !== app.stage
                  ? {
                      $push: {
                        stageHistory: {
                          fromStage: app.stage,
                          toStage: syncedStage,
                          changedBy: scope.actorId,
                          changedAt: now,
                          remarks: `Verified update from internal request ${existing.requestCode}`,
                        },
                      },
                    }
                  : {}),
              },
              { session },
            )
            .exec();
        }

        return updatedReq;
      },
    );

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_INTERNAL_FOLLOWUP_RESPONDED,
      targetModel: AuditTargetModel.RECRUITMENT_INTERNAL_FOLLOWUP,
      targetId: requestId,
      actorId: scope.actorId,
      details: {
        responseStatus: dto.responseStatus,
        isVerifiedClientUpdate: isVerified,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    await this.notificationsService?.notifyUserSafe({
      recipientUserId: existing.requestedByExecutiveId,
      actorUserId: scope.actorId,
      category: NotificationCategory.INTERNAL_FOLLOWUP_RESPONSE,
      title: `Manager Responded (${existing.requestCode}): ${dto.responseStatus.replace(/_/g, ' ')}`,
      message:
        dto.managerRemarks?.trim() ||
        dto.clientFeedback?.trim() ||
        `Response updated by ${scope.actorName}`,
      entityType: 'InternalFollowupRequest',
      entityId: requestId,
    });

    const [enriched] = await this.enrichInternalRequests([
      updated as unknown as Record<string, unknown>,
    ]);
    return enriched;
  }

  async reassignInternalRequest(
    requestId: Types.ObjectId,
    dto: ReassignInternalFollowupDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    if (!scope.isSuperAdmin && scope.level !== 'MANAGER_TEAM') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only HR Managers or Super Admins can reassign internal follow-up requests',
        HttpStatus.FORBIDDEN,
      );
    }
    const existing = await this.internalFollowupModel
      .findOne({ _id: requestId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Internal follow-up request not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertInternalRequestAccess(existing, scope);

    const nextMgr = new Types.ObjectId(dto.assignedHrManagerId);
    await this.scopeService.validateActiveUser(nextMgr);
    if (!scope.isSuperAdmin) {
      this.scopeService.assertUserInTeamScope(nextMgr, scope);
    }

    const now = new Date();
    const updated = await this.internalFollowupModel
      .findOneAndUpdate(
        { _id: requestId, deletedAt: null },
        {
          $set: {
            assignedHrManagerId: nextMgr,
            status: InternalFollowupStatus.REASSIGNED,
            timestamp: now,
          },
          $push: {
            history: {
              entryId: randomUUID(),
              actionType: 'REASSIGNED',
              actorId: scope.actorId,
              actorName: scope.actorName,
              actorRole: scope.level,
              message: dto.reason?.trim() || 'Reassigned to another HR Manager',
              isInternalNote: false,
              statusFrom: existing.status,
              statusTo: InternalFollowupStatus.REASSIGNED,
              timestamp: now,
            },
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_INTERNAL_FOLLOWUP_REASSIGNED,
      targetModel: AuditTargetModel.RECRUITMENT_INTERNAL_FOLLOWUP,
      targetId: requestId,
      actorId: scope.actorId,
      details: {
        fromManagerId: existing.assignedHrManagerId.toString(),
        toManagerId: nextMgr.toString(),
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    await this.notificationsService?.notifyUserSafe({
      recipientUserId: nextMgr,
      actorUserId: scope.actorId,
      category: NotificationCategory.INTERNAL_FOLLOWUP_REQUESTED,
      title: `Internal Request Reassigned: ${existing.requestCode}`,
      message:
        dto.reason?.trim() ||
        'An internal follow-up request was reassigned to you.',
      entityType: 'InternalFollowupRequest',
      entityId: requestId,
    });

    const [enriched] = await this.enrichInternalRequests([
      updated as unknown as Record<string, unknown>,
    ]);
    return enriched;
  }

  async reopenInternalRequest(
    requestId: Types.ObjectId,
    dto: ReopenInternalFollowupDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.internalFollowupModel
      .findOne({ _id: requestId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Internal follow-up request not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertInternalRequestAccess(existing, scope);

    const now = new Date();
    const slaHours = await this.getSlaHours();
    const nextDue = dto.requestedDueDate
      ? new Date(dto.requestedDueDate)
      : new Date(now.getTime() + slaHours * 3_600_000);

    const updated = await this.internalFollowupModel
      .findOneAndUpdate(
        { _id: requestId, deletedAt: null },
        {
          $set: {
            status: InternalFollowupStatus.REOPENED,
            reopenedReason: dto.reason.trim(),
            requestedDueDate: nextDue,
            slaDueAt: nextDue,
            slaBreachedAt: null,
            reminderSentAt: null,
            escalatedAt: null,
            closedAt: null,
            closedBy: null,
            timestamp: now,
          },
          $push: {
            history: {
              entryId: randomUUID(),
              actionType: 'REOPENED',
              actorId: scope.actorId,
              actorName: scope.actorName,
              actorRole: scope.level,
              message: dto.reason.trim(),
              isInternalNote: false,
              statusFrom: existing.status,
              statusTo: InternalFollowupStatus.REOPENED,
              timestamp: now,
            },
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_INTERNAL_FOLLOWUP_REOPENED,
      targetModel: AuditTargetModel.RECRUITMENT_INTERNAL_FOLLOWUP,
      targetId: requestId,
      actorId: scope.actorId,
      details: { reason: dto.reason.trim() },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    await this.notificationsService?.notifyUserSafe({
      recipientUserId: existing.assignedHrManagerId,
      actorUserId: scope.actorId,
      category: NotificationCategory.INTERNAL_FOLLOWUP_REQUESTED,
      title: `Internal Request Reopened: ${existing.requestCode}`,
      message: dto.reason.trim(),
      entityType: 'InternalFollowupRequest',
      entityId: requestId,
    });

    const [enriched] = await this.enrichInternalRequests([
      updated as unknown as Record<string, unknown>,
    ]);
    return enriched;
  }

  async closeInternalRequest(
    requestId: Types.ObjectId,
    dto: CloseInternalFollowupDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.internalFollowupModel
      .findOne({ _id: requestId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Internal follow-up request not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertInternalRequestAccess(existing, scope);

    const now = new Date();
    const updated = await this.internalFollowupModel
      .findOneAndUpdate(
        { _id: requestId, deletedAt: null },
        {
          $set: {
            status: InternalFollowupStatus.CLOSED,
            closedAt: now,
            closedBy: scope.actorId,
            timestamp: now,
          },
          $push: {
            history: {
              entryId: randomUUID(),
              actionType: 'RESOLVED_CLOSED',
              actorId: scope.actorId,
              actorName: scope.actorName,
              actorRole: scope.level,
              message: dto.resolutionNote?.trim() || 'Request closed/resolved',
              isInternalNote: false,
              statusFrom: existing.status,
              statusTo: InternalFollowupStatus.CLOSED,
              timestamp: now,
            },
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_INTERNAL_FOLLOWUP_CLOSED,
      targetModel: AuditTargetModel.RECRUITMENT_INTERNAL_FOLLOWUP,
      targetId: requestId,
      actorId: scope.actorId,
      details: { resolutionNote: dto.resolutionNote ?? null },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    const [enriched] = await this.enrichInternalRequests([
      updated as unknown as Record<string, unknown>,
    ]);
    return enriched;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. MANAGER-TO-EXECUTIVE FOLLOW-UP ASSIGNMENTS (Section 12)
  // Completion remarks do NOT create CallAttempts and NEVER touch Last Contacted.
  // ═══════════════════════════════════════════════════════════════════════════

  async createManagerFollowup(
    dto: CreateManagerFollowupAssignmentDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    if (!scope.isSuperAdmin && scope.level !== 'MANAGER_TEAM') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only HR Managers or Super Admins can assign Manager follow-ups',
        HttpStatus.FORBIDDEN,
      );
    }
    const app = await this.applicationModel
      .findOne({ _id: new Types.ObjectId(dto.applicationId), deletedAt: null })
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

    const execId = new Types.ObjectId(dto.assignedExecutiveId);
    await this.scopeService.validateActiveUser(execId);
    if (!scope.isSuperAdmin) {
      this.scopeService.assertUserInTeamScope(execId, scope);
    }

    const now = new Date();
    const created = await this.managerFollowupModel.create({
      followupCode: this.scopeService.generateCode('MFA'),
      candidateId: app.candidateId,
      applicationId: app._id,
      taskId: dto.taskId
        ? new Types.ObjectId(dto.taskId)
        : (app.taskId ?? null),
      assignedExecutiveId: execId,
      assignedByManagerId: scope.actorId,
      category: dto.category,
      instructions: dto.instructions.trim(),
      priority: dto.priority ?? RecruitmentPriority.MEDIUM,
      dueAt: new Date(dto.dueAt),
      status: ManagerFollowupStatus.ASSIGNED,
      history: [
        {
          entryId: randomUUID(),
          actionType: 'ASSIGNED',
          actorId: scope.actorId,
          actorName: scope.actorName,
          remarks: dto.instructions.trim(),
          fromExecutiveId: null,
          toExecutiveId: execId,
          statusFrom: null,
          statusTo: ManagerFollowupStatus.ASSIGNED,
          timestamp: now,
        },
      ],
      createdBy: scope.actorId,
      timestamp: now,
      submittedAt: now,
    });

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_MANAGER_FOLLOWUP_ASSIGNED,
      targetModel: AuditTargetModel.RECRUITMENT_FOLLOWUP_ASSIGNMENT,
      targetId: created._id,
      actorId: scope.actorId,
      details: {
        followupCode: created.followupCode,
        assignedExecutiveId: execId.toString(),
        category: dto.category,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    await this.notificationsService?.notifyUserSafe({
      recipientUserId: execId,
      actorUserId: scope.actorId,
      category: NotificationCategory.RECRUITMENT_FOLLOWUP_ASSIGNED,
      title: `Follow-up Assigned (${created.followupCode}): ${dto.category.replace(/_/g, ' ')}`,
      message: dto.instructions.trim(),
      entityType: 'ManagerFollowupAssignment',
      entityId: created._id,
    });

    const [enriched] = await this.enrichManagerFollowups([
      created.toObject() as unknown as Record<string, unknown>,
    ]);
    return enriched;
  }

  async listManagerFollowups(
    query: RecruitmentListQueryDto,
    caller: AuthenticatedUser,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const filter: Record<string, unknown> = { deletedAt: null };

    if (!scope.isSuperAdmin) {
      if (scope.level === 'MANAGER_TEAM') {
        filter.$or = [
          { assignedByManagerId: { $in: scope.teamUserIds } },
          { assignedExecutiveId: { $in: scope.teamUserIds } },
        ];
      } else {
        filter.assignedExecutiveId = scope.actorId;
      }
    }

    if (query.status) filter.status = query.status;
    if (query.priority) filter.priority = query.priority;
    if (query.applicationId) {
      filter.applicationId = new Types.ObjectId(query.applicationId);
    }

    const now = new Date();
    const { startOfToday, endOfToday } = this.resolveLocalDayBounds(now);
    const openStatuses = [
      ManagerFollowupStatus.ASSIGNED,
      ManagerFollowupStatus.ACCEPTED,
      ManagerFollowupStatus.IN_PROGRESS,
      ManagerFollowupStatus.ON_HOLD,
      ManagerFollowupStatus.REASSIGNED,
      ManagerFollowupStatus.REOPENED,
    ];
    if (query.bucket === 'PENDING') {
      filter.status = { $in: openStatuses };
    } else if (query.bucket === 'DUE_TODAY') {
      filter.status = { $in: openStatuses };
      filter.dueAt = { $gte: startOfToday, $lte: endOfToday };
    } else if (query.bucket === 'UPCOMING') {
      filter.status = { $in: openStatuses };
      filter.dueAt = { $gt: endOfToday };
    } else if (query.bucket === 'OVERDUE') {
      filter.status = { $in: openStatuses };
      filter.dueAt = { $lt: now };
    } else if (query.bucket === 'COMPLETED') {
      filter.status = ManagerFollowupStatus.COMPLETED;
    } else if (query.bucket === 'CANCELLED') {
      filter.status = ManagerFollowupStatus.CANCELLED;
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
            { followupCode: rx },
            { instructions: rx },
            { completionRemarks: rx },
            { nextAction: rx },
          ],
        },
      ];
    }

    const [items, total] = await Promise.all([
      this.managerFollowupModel
        .find(filter)
        .sort({ dueAt: 1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.managerFollowupModel.countDocuments(filter).exec(),
    ]);

    const enriched = await this.enrichManagerFollowups(
      items as unknown as Array<Record<string, unknown>>,
      now,
    );

    return {
      data: enriched,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async updateManagerFollowupStatus(
    followupId: Types.ObjectId,
    dto: UpdateManagerFollowupStatusDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.managerFollowupModel
      .findOne({ _id: followupId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Manager follow-up assignment not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertManagerFollowupAccess(existing, scope);

    if (dto.status === ManagerFollowupStatus.REASSIGNED) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Use the reassign endpoint to change executive ownership',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (
      dto.status === ManagerFollowupStatus.CANCELLED &&
      !scope.isSuperAdmin &&
      scope.level !== 'MANAGER_TEAM'
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only HR Managers or Super Admins can cancel a follow-up assignment',
        HttpStatus.FORBIDDEN,
      );
    }

    const allowed = MANAGER_FOLLOWUP_TRANSITIONS[existing.status] ?? [];
    if (dto.status !== existing.status && !allowed.includes(dto.status)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Invalid status transition from ${existing.status} to ${dto.status}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    const updated = await this.managerFollowupModel
      .findOneAndUpdate(
        { _id: followupId, deletedAt: null },
        {
          $set: { status: dto.status, timestamp: now },
          $push: {
            history: {
              entryId: randomUUID(),
              actionType: dto.status,
              actorId: scope.actorId,
              actorName: scope.actorName,
              remarks: dto.remarks?.trim() || null,
              statusFrom: existing.status,
              statusTo: dto.status,
              timestamp: now,
            },
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_MANAGER_FOLLOWUP_UPDATED,
      targetModel: AuditTargetModel.RECRUITMENT_FOLLOWUP_ASSIGNMENT,
      targetId: followupId,
      actorId: scope.actorId,
      details: { fromStatus: existing.status, toStatus: dto.status },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    if (
      (dto.status === ManagerFollowupStatus.IN_PROGRESS ||
        dto.status === ManagerFollowupStatus.ON_HOLD) &&
      existing.assignedByManagerId &&
      !existing.assignedByManagerId.equals(scope.actorId)
    ) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: existing.assignedByManagerId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_FOLLOWUP_ASSIGNED,
        title: `Follow-up ${dto.status.replace(/_/g, ' ')} (${existing.followupCode})`,
        message:
          dto.remarks?.trim() ||
          `${scope.actorName} updated status to ${dto.status.replace(/_/g, ' ')}`,
        entityType: 'ManagerFollowupAssignment',
        entityId: followupId,
      });
    }

    const [enriched] = await this.enrichManagerFollowups([
      updated as unknown as Record<string, unknown>,
    ]);
    return enriched;
  }

  async completeManagerFollowup(
    followupId: Types.ObjectId,
    dto: CompleteManagerFollowupDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.managerFollowupModel
      .findOne({ _id: followupId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Manager follow-up assignment not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertManagerFollowupAccess(existing, scope);

    if (
      existing.status === ManagerFollowupStatus.COMPLETED ||
      existing.status === ManagerFollowupStatus.CANCELLED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot complete a follow-up that is already ${existing.status}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    const updated = await this.managerFollowupModel
      .findOneAndUpdate(
        { _id: followupId, deletedAt: null },
        {
          $set: {
            status: ManagerFollowupStatus.COMPLETED,
            completionRemarks: dto.completionRemarks.trim(),
            nextAction: dto.nextAction ?? null,
            completedAt: now,
            submittedAt: now,
            timestamp: now,
          },
          $push: {
            history: {
              entryId: randomUUID(),
              actionType: 'COMPLETED',
              actorId: scope.actorId,
              actorName: scope.actorName,
              remarks: dto.completionRemarks.trim(),
              statusFrom: existing.status,
              statusTo: ManagerFollowupStatus.COMPLETED,
              timestamp: now,
            },
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_MANAGER_FOLLOWUP_COMPLETED,
      targetModel: AuditTargetModel.RECRUITMENT_FOLLOWUP_ASSIGNMENT,
      targetId: followupId,
      actorId: scope.actorId,
      details: {
        followupCode: existing.followupCode,
        completionRemarks: dto.completionRemarks.trim(),
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    await this.notificationsService?.notifyUserSafe({
      recipientUserId: existing.assignedByManagerId,
      actorUserId: scope.actorId,
      category: NotificationCategory.RECRUITMENT_FOLLOWUP_COMPLETED,
      title: `Follow-up Completed (${existing.followupCode})`,
      message: `${scope.actorName}: ${dto.completionRemarks.trim()}`,
      entityType: 'ManagerFollowupAssignment',
      entityId: followupId,
    });

    const [enriched] = await this.enrichManagerFollowups([
      updated as unknown as Record<string, unknown>,
    ]);
    return enriched;
  }

  async reopenManagerFollowup(
    followupId: Types.ObjectId,
    dto: ReopenManagerFollowupDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    if (!scope.isSuperAdmin && scope.level !== 'MANAGER_TEAM') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only HR Managers or Super Admins can reopen follow-up assignments',
        HttpStatus.FORBIDDEN,
      );
    }
    const existing = await this.managerFollowupModel
      .findOne({ _id: followupId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Manager follow-up assignment not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertManagerFollowupAccess(existing, scope);

    if (
      existing.status !== ManagerFollowupStatus.COMPLETED &&
      existing.status !== ManagerFollowupStatus.CANCELLED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Only COMPLETED or CANCELLED follow-ups can be reopened (current: ${existing.status})`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    const updated = await this.managerFollowupModel
      .findOneAndUpdate(
        { _id: followupId, deletedAt: null },
        {
          $set: {
            status: ManagerFollowupStatus.REOPENED,
            reopenedReason: dto.reason.trim(),
            completedAt: null,
            reminderSentAt: null,
            overdueAlertSentAt: null,
            ...(dto.dueAt ? { dueAt: new Date(dto.dueAt) } : {}),
            timestamp: now,
          },
          $push: {
            history: {
              entryId: randomUUID(),
              actionType: 'REOPENED',
              actorId: scope.actorId,
              actorName: scope.actorName,
              remarks: dto.reason.trim(),
              statusFrom: existing.status,
              statusTo: ManagerFollowupStatus.REOPENED,
              timestamp: now,
            },
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_MANAGER_FOLLOWUP_REOPENED,
      targetModel: AuditTargetModel.RECRUITMENT_FOLLOWUP_ASSIGNMENT,
      targetId: followupId,
      actorId: scope.actorId,
      details: { reason: dto.reason.trim() },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    await this.notificationsService?.notifyUserSafe({
      recipientUserId: existing.assignedExecutiveId,
      actorUserId: scope.actorId,
      category: NotificationCategory.RECRUITMENT_FOLLOWUP_ASSIGNED,
      title: `Follow-up Reopened (${existing.followupCode})`,
      message: dto.reason.trim(),
      entityType: 'ManagerFollowupAssignment',
      entityId: followupId,
    });

    const [enriched] = await this.enrichManagerFollowups([
      updated as unknown as Record<string, unknown>,
    ]);
    return enriched;
  }

  async reassignManagerFollowup(
    followupId: Types.ObjectId,
    dto: ReassignManagerFollowupDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    if (!scope.isSuperAdmin && scope.level !== 'MANAGER_TEAM') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only HR Managers or Super Admins can reassign follow-up assignments',
        HttpStatus.FORBIDDEN,
      );
    }
    const existing = await this.managerFollowupModel
      .findOne({ _id: followupId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Manager follow-up assignment not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertManagerFollowupAccess(existing, scope);

    if (
      existing.status === ManagerFollowupStatus.COMPLETED ||
      existing.status === ManagerFollowupStatus.CANCELLED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot reassign a follow-up that is already ${existing.status}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const nextExec = new Types.ObjectId(dto.assignedExecutiveId);
    await this.scopeService.validateActiveUser(nextExec);
    if (!scope.isSuperAdmin) {
      this.scopeService.assertUserInTeamScope(nextExec, scope);
    }

    const now = new Date();
    const updated = await this.managerFollowupModel
      .findOneAndUpdate(
        { _id: followupId, deletedAt: null },
        {
          $set: {
            assignedExecutiveId: nextExec,
            status: ManagerFollowupStatus.REASSIGNED,
            reminderSentAt: null,
            overdueAlertSentAt: null,
            timestamp: now,
          },
          $push: {
            history: {
              entryId: randomUUID(),
              actionType: 'REASSIGNED',
              actorId: scope.actorId,
              actorName: scope.actorName,
              remarks: dto.reason?.trim() || 'Follow-up reassigned',
              fromExecutiveId: existing.assignedExecutiveId,
              toExecutiveId: nextExec,
              statusFrom: existing.status,
              statusTo: ManagerFollowupStatus.REASSIGNED,
              timestamp: now,
            },
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_MANAGER_FOLLOWUP_UPDATED,
      targetModel: AuditTargetModel.RECRUITMENT_FOLLOWUP_ASSIGNMENT,
      targetId: followupId,
      actorId: scope.actorId,
      details: {
        fromExecutiveId: existing.assignedExecutiveId.toString(),
        toExecutiveId: nextExec.toString(),
        reason: dto.reason ?? null,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    await this.notificationsService?.notifyUserSafe({
      recipientUserId: nextExec,
      actorUserId: scope.actorId,
      category: NotificationCategory.RECRUITMENT_FOLLOWUP_ASSIGNED,
      title: `Follow-up Reassigned (${existing.followupCode})`,
      message: dto.reason?.trim() || existing.instructions,
      entityType: 'ManagerFollowupAssignment',
      entityId: followupId,
    });

    const [enriched] = await this.enrichManagerFollowups([
      updated as unknown as Record<string, unknown>,
    ]);
    return enriched;
  }
}
