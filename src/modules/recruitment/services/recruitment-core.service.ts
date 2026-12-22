import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Model, Types } from 'mongoose';
import 'multer';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { ClientMetadata } from '../../../common/types/client-metadata.type';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import {
  getTrustedExtension,
  validateFileContent,
} from '../../../common/utils/file-signature.util';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import {
  Company,
  CompanyDocumentType,
} from '../../companies/schemas/company.schema';
import { CrmNotificationsService } from '../../dashboard/services/crm-notifications.service';
import { StorageService } from '../../storage/storage.service';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';
import {
  ACTIVE_TASK_SUBMISSION_STATUSES,
  ALLOWED_JD_MIME_TYPES,
  ALLOWED_TASK_ATTACHMENT_MIME_TYPES,
  ApplicationStage,
  ELIGIBLE_APPLICATION_JOB_STATUSES,
  MAX_RESUME_FILE_SIZE_BYTES,
  RECRUITMENT_TASK_TRANSITIONS,
  RecruitmentClientStatus,
  RecruitmentJobStatus,
  RecruitmentPriority,
  RecruitmentTaskStatus,
} from '../constants/recruitment.constant';
import {
  AssignRecruitmentTaskDto,
  CreateRecruitmentClientDto,
  CreateRecruitmentJobDto,
  CreateRecruitmentTaskDto,
  RecruitmentListQueryDto,
  UpdateRecruitmentClientDto,
  UpdateRecruitmentJobDto,
  UpdateRecruitmentSettingsDto,
  UpdateRecruitmentTaskDto,
  UpdateRecruitmentTaskStatusDto,
  UploadTaskAttachmentDto,
} from '../dto/recruitment-core.dto';
import {
  CandidateApplication,
  CandidateApplicationDocument,
} from '../schemas/candidate-application.schema';
import {
  CandidateMaster,
  CandidateMasterDocument,
} from '../schemas/candidate-master.schema';
import {
  RecruitmentClient,
  RecruitmentClientDocument,
  RecruitmentClientLean,
} from '../schemas/recruitment-client.schema';
import {
  RecruitmentJob,
  RecruitmentJobDocument,
  RecruitmentJobLean,
} from '../schemas/recruitment-job.schema';
import {
  RecruitmentSettings,
  RecruitmentSettingsDocument,
} from '../schemas/recruitment-settings.schema';
import {
  RecruitmentTask,
  RecruitmentTaskDocument,
  RecruitmentTaskLean,
} from '../schemas/recruitment-task.schema';
import {
  RecruitmentAccessScope,
  RecruitmentScopeService,
  RecruitmentUserSummary,
} from './recruitment-scope.service';

@Injectable()
export class RecruitmentCoreService {
  constructor(
    private readonly scopeService: RecruitmentScopeService,
    private readonly auditLogsService: AuditLogsService,
    @InjectModel(RecruitmentSettings.name)
    private readonly settingsModel: Model<RecruitmentSettingsDocument>,
    @InjectModel(RecruitmentClient.name)
    private readonly clientModel: Model<RecruitmentClientDocument>,
    @InjectModel(RecruitmentJob.name)
    private readonly jobModel: Model<RecruitmentJobDocument>,
    @InjectModel(RecruitmentTask.name)
    private readonly taskModel: Model<RecruitmentTaskDocument>,
    @InjectModel(CandidateApplication.name)
    private readonly applicationModel: Model<CandidateApplicationDocument>,
    @Optional()
    @InjectModel(Company.name)
    private readonly companyModel?: Model<CompanyDocumentType>,
    @Optional()
    private readonly notificationsService?: CrmNotificationsService,
    @Optional()
    private readonly storageService?: StorageService,
    @Optional()
    @InjectModel(CandidateMaster.name)
    private readonly candidateModel?: Model<CandidateMasterDocument>,
  ) {}

  async getSettings(caller: AuthenticatedUser) {
    await this.scopeService.resolveScope(caller);
    const existing = await this.settingsModel
      .findOne({ singletonKey: 'default' })
      .lean()
      .exec();
    if (existing) {
      return existing;
    }
    return this.settingsModel.create({ singletonKey: 'default' });
  }

  async updateSettings(
    dto: UpdateRecruitmentSettingsDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const updated = await this.settingsModel
      .findOneAndUpdate(
        { singletonKey: 'default' },
        {
          $set: {
            ...(dto.callRateLimitMaxCalls !== undefined
              ? { callRateLimitMaxCalls: dto.callRateLimitMaxCalls }
              : {}),
            ...(dto.callRateLimitWindowSeconds !== undefined
              ? { callRateLimitWindowSeconds: dto.callRateLimitWindowSeconds }
              : {}),
            ...(dto.callRateLimitCooldownSeconds !== undefined
              ? {
                  callRateLimitCooldownSeconds:
                    dto.callRateLimitCooldownSeconds,
                }
              : {}),
            ...(dto.internalFollowupSlaHours !== undefined
              ? { internalFollowupSlaHours: dto.internalFollowupSlaHours }
              : {}),
            ...(dto.followupReminderMinutesBefore !== undefined
              ? {
                  followupReminderMinutesBefore:
                    dto.followupReminderMinutesBefore,
                }
              : {}),
            ...(dto.escalationEnabled !== undefined
              ? { escalationEnabled: dto.escalationEnabled }
              : {}),
            ...(dto.displayTimezone !== undefined
              ? { displayTimezone: dto.displayTimezone.trim() }
              : {}),
            updatedBy: scope.actorId,
          },
          $setOnInsert: { singletonKey: 'default' },
        },
        { upsert: true, returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_SETTINGS_UPDATED,
      targetModel: AuditTargetModel.RECRUITMENT_SETTINGS,
      targetId: updated?._id ?? null,
      actorId: scope.actorId,
      details: { ...dto },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return updated;
  }

  async getRecruiters(
    caller: AuthenticatedUser,
  ): Promise<RecruitmentUserSummary[]> {
    const scope = await this.scopeService.resolveScope(caller);
    return this.scopeService.listAuthorizedRecruiters(scope);
  }

  async listCrmCompaniesForClientLink(
    search: string | undefined,
    caller: AuthenticatedUser,
  ) {
    await this.scopeService.resolveScope(caller);
    if (!this.companyModel) return [];
    const filter: Record<string, unknown> = { deletedAt: null };
    if (search?.trim()) {
      const rx = new RegExp(
        search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        'i',
      );
      filter.name = rx;
    }
    const items = await this.companyModel
      .find(filter)
      .select('_id name industry website')
      .sort({ name: 1 })
      .limit(25)
      .lean()
      .exec();
    return items.map((c) => ({
      id: c._id.toString(),
      name: c.name,
      industry: c.industry ?? null,
      website: c.website ?? null,
    }));
  }

  async createClient(
    dto: CreateRecruitmentClientDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ): Promise<RecruitmentClientLean> {
    const scope = await this.scopeService.resolveScope(caller);
    const ownerHrManagerId = dto.ownerHrManagerId
      ? new Types.ObjectId(dto.ownerHrManagerId)
      : scope.actorId;
    await this.scopeService.validateActiveUser(ownerHrManagerId);
    if (!scope.isSuperAdmin) {
      this.scopeService.assertUserInTeamScope(ownerHrManagerId, scope);
    }

    const teamUserIds = Array.from(
      new Set([
        ownerHrManagerId.toString(),
        scope.actorId.toString(),
        ...(dto.teamUserIds ?? []),
      ]),
    ).map((id) => new Types.ObjectId(id));

    for (const uid of teamUserIds) {
      await this.scopeService.validateActiveUser(uid);
    }

    let linkedCompanyId: Types.ObjectId | null = null;
    if (dto.companyId && this.companyModel) {
      const company = await this.companyModel
        .findOne({ _id: new Types.ObjectId(dto.companyId), deletedAt: null })
        .select('_id')
        .lean()
        .exec();
      if (!company) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Linked CRM company not found',
          HttpStatus.NOT_FOUND,
        );
      }
      linkedCompanyId = company._id;
    }

    const now = new Date();
    const cleanedName = dto.name?.trim() || null;
    const status =
      dto.status ??
      (cleanedName
        ? RecruitmentClientStatus.ACTIVE
        : RecruitmentClientStatus.DRAFT);

    const created = await this.clientModel.create({
      clientCode: this.scopeService.generateCode('CL'),
      name: cleanedName,
      industry: dto.industry ?? null,
      website: dto.website ?? null,
      companyId: linkedCompanyId,
      spocName: dto.spocName ?? null,
      spocEmail: dto.spocEmail ?? null,
      spocPhone: dto.spocPhone ?? null,
      alternatePhone: dto.alternatePhone ?? null,
      location: dto.location ?? null,
      address: dto.address ?? null,
      city: dto.city ?? null,
      state: dto.state ?? null,
      country: dto.country ?? null,
      description: dto.description ?? null,
      status,
      notes: dto.notes ?? null,
      internalNotes: dto.internalNotes ?? null,
      ownerHrManagerId,
      teamUserIds,
      submittedAt: now,
      timestamp: now,
      createdBy: scope.actorId,
      updatedBy: scope.actorId,
    });

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_CLIENT_CREATED,
      targetModel: AuditTargetModel.RECRUITMENT_CLIENT,
      targetId: created._id,
      actorId: scope.actorId,
      details: {
        clientCode: created.clientCode,
        name: created.name,
        status: created.status,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return created.toObject();
  }

  async listClients(
    query: RecruitmentListQueryDto,
    caller: AuthenticatedUser,
  ): Promise<PaginatedResult<Record<string, unknown>>> {
    const scope = await this.scopeService.resolveScope(caller);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const filter: Record<string, unknown> = { deletedAt: null };

    if (!scope.isSuperAdmin) {
      if (scope.level === 'MANAGER_TEAM') {
        filter.$or = [
          { ownerHrManagerId: { $in: scope.teamUserIds } },
          { teamUserIds: { $in: scope.teamUserIds } },
          { createdBy: { $in: scope.teamUserIds } },
        ];
      } else {
        const execTaskClientIds = await this.taskModel
          .distinct('clientId', {
            deletedAt: null,
            assignedExecutiveIds: scope.actorId,
          })
          .exec();
        filter.$or = [
          { _id: { $in: execTaskClientIds } },
          { teamUserIds: scope.actorId },
        ];
      }
    }

    if (query.status) filter.status = query.status;
    if (query.industry?.trim()) {
      filter.industry = new RegExp(
        query.industry.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        'i',
      );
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
            { clientCode: rx },
            { spocName: rx },
            { industry: rx },
            { city: rx },
          ],
        },
      ];
    }

    const allowedSortFields: Record<string, string> = {
      name: 'name',
      industry: 'industry',
      status: 'status',
      createdAt: 'createdAt',
      updatedAt: 'updatedAt',
    };
    const sortField =
      (query.sortBy && allowedSortFields[query.sortBy]) || 'createdAt';
    const sortDir: 1 | -1 = query.sortOrder === 'asc' ? 1 : -1;

    const [clients, total] = await Promise.all([
      this.clientModel
        .find(filter)
        .sort({ [sortField]: sortDir, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.clientModel.countDocuments(filter).exec(),
    ]);

    if (clients.length === 0) {
      return { data: [], meta: buildPaginationMeta(total, page, limit) };
    }

    const clientIds = clients.map((c) => c._id);
    const [jobAgg, appAgg] = await Promise.all([
      this.jobModel
        .aggregate<{
          _id: Types.ObjectId;
          totalProfiles: number;
          activeProfiles: number;
          totalOpenings: number;
        }>([
          { $match: { clientId: { $in: clientIds }, deletedAt: null } },
          {
            $group: {
              _id: '$clientId',
              totalProfiles: { $sum: 1 },
              activeProfiles: {
                $sum: {
                  $cond: [
                    {
                      $in: [
                        '$status',
                        [
                          RecruitmentJobStatus.OPEN,
                          RecruitmentJobStatus.ACTIVE,
                        ],
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              totalOpenings: { $sum: { $ifNull: ['$openingsCount', 0] } },
            },
          },
        ])
        .exec(),
      this.applicationModel
        .aggregate<{
          _id: Types.ObjectId;
          candidatesSubmitted: number;
          interviewedCount: number;
          selectedCount: number;
          positionsFilled: number;
        }>([
          { $match: { clientId: { $in: clientIds }, deletedAt: null } },
          {
            $group: {
              _id: '$clientId',
              candidatesSubmitted: { $sum: 1 },
              interviewedCount: {
                $sum: {
                  $cond: [
                    {
                      $in: [
                        '$stage',
                        [
                          ApplicationStage.INTERVIEW_SCHEDULED,
                          ApplicationStage.INTERVIEW_COMPLETED,
                          ApplicationStage.SELECTED,
                          ApplicationStage.OFFER_RELEASED,
                          ApplicationStage.OFFER_ACCEPTED,
                          ApplicationStage.JOINED,
                        ],
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              selectedCount: {
                $sum: {
                  $cond: [
                    {
                      $in: [
                        '$stage',
                        [
                          ApplicationStage.SELECTED,
                          ApplicationStage.OFFER_RELEASED,
                          ApplicationStage.OFFER_ACCEPTED,
                          ApplicationStage.JOINED,
                        ],
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              positionsFilled: {
                $sum: {
                  $cond: [{ $eq: ['$stage', ApplicationStage.JOINED] }, 1, 0],
                },
              },
            },
          },
        ])
        .exec(),
    ]);

    const jobMap = new Map(jobAgg.map((j) => [j._id.toString(), j]));
    const appMap = new Map(appAgg.map((a) => [a._id.toString(), a]));

    const enriched = clients.map((c) => {
      const jm = jobMap.get(c._id.toString());
      const am = appMap.get(c._id.toString());
      const totalOpenings = jm?.totalOpenings ?? 0;
      const positionsFilled = am?.positionsFilled ?? 0;
      return {
        ...c,
        id: c._id.toString(),
        totalProfiles: jm?.totalProfiles ?? 0,
        activeProfiles: jm?.activeProfiles ?? 0,
        totalOpenings,
        candidatesSubmitted: am?.candidatesSubmitted ?? 0,
        interviewedCount: am?.interviewedCount ?? 0,
        selectedCount: am?.selectedCount ?? 0,
        positionsFilled,
        remainingOpenings: Math.max(0, totalOpenings - positionsFilled),
      };
    });

    return {
      data: enriched,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async getClientDetail(clientId: Types.ObjectId, caller: AuthenticatedUser) {
    const scope = await this.scopeService.resolveScope(caller);
    const client = await this.clientModel
      .findOne({ _id: clientId, deletedAt: null })
      .lean()
      .exec();
    if (!client) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment client not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertClientAccess(client, scope);

    const [jobsRes, stageAgg, recentApps] = await Promise.all([
      this.listJobs(
        { clientId: clientId.toString(), page: 1, limit: 100 },
        caller,
      ),
      this.applicationModel
        .aggregate<{ _id: string; count: number }>([
          { $match: { clientId, deletedAt: null } },
          { $group: { _id: '$stage', count: { $sum: 1 } } },
        ])
        .exec(),
      this.applicationModel
        .find({ clientId, deletedAt: null })
        .sort({ createdAt: -1 })
        .limit(25)
        .select(
          '_id applicationCode candidateId jobId stage source assignedExecutiveId lastContactedAt createdAt submittedAt',
        )
        .lean()
        .exec(),
    ]);

    const totalOpenings = jobsRes.data.reduce(
      (sum, j) => sum + (Number(j.openingsCount) || 0),
      0,
    );
    const stageMap = new Map(stageAgg.map((s) => [s._id, s.count]));
    const candidatesSubmitted = Array.from(stageMap.values()).reduce(
      (a, b) => a + b,
      0,
    );
    const positionsFilled = stageMap.get(ApplicationStage.JOINED) ?? 0;

    return {
      client: { ...client, id: client._id.toString() },
      metrics: {
        totalProfiles: jobsRes.data.length,
        totalOpenings,
        candidatesSubmitted,
        inScreening: stageMap.get(ApplicationStage.SCREENING) ?? 0,
        shortlisted: stageMap.get(ApplicationStage.SHORTLISTED) ?? 0,
        interviewed:
          (stageMap.get(ApplicationStage.INTERVIEW_SCHEDULED) ?? 0) +
          (stageMap.get(ApplicationStage.INTERVIEW_COMPLETED) ?? 0),
        selected: stageMap.get(ApplicationStage.SELECTED) ?? 0,
        offersReleased:
          (stageMap.get(ApplicationStage.OFFER_RELEASED) ?? 0) +
          (stageMap.get(ApplicationStage.OFFER_ACCEPTED) ?? 0),
        positionsFilled,
        remainingOpenings: Math.max(0, totalOpenings - positionsFilled),
      },
      jobs: jobsRes.data,
      recentApplications: recentApps.map((a) => ({
        ...a,
        id: a._id.toString(),
        candidateId: a.candidateId.toString(),
        jobId: a.jobId.toString(),
        assignedExecutiveId: a.assignedExecutiveId?.toString() ?? null,
      })),
    };
  }

  async updateClient(
    clientId: Types.ObjectId,
    dto: UpdateRecruitmentClientDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ): Promise<RecruitmentClientLean> {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.clientModel
      .findOne({ _id: clientId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment client not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertClientAccess(existing, scope);

    const updateSet: Record<string, unknown> = {
      updatedBy: scope.actorId,
      timestamp: new Date(),
    };
    if (dto.name !== undefined)
      updateSet.name = dto.name ? dto.name.trim() : null;
    if (dto.industry !== undefined) updateSet.industry = dto.industry;
    if (dto.website !== undefined) updateSet.website = dto.website;
    if (dto.companyId !== undefined) {
      if (dto.companyId && this.companyModel) {
        const company = await this.companyModel
          .findOne({ _id: new Types.ObjectId(dto.companyId), deletedAt: null })
          .select('_id')
          .lean()
          .exec();
        if (!company) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Linked CRM company not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updateSet.companyId = company._id;
      } else {
        updateSet.companyId = null;
      }
    }
    if (dto.spocName !== undefined) updateSet.spocName = dto.spocName;
    if (dto.spocEmail !== undefined) updateSet.spocEmail = dto.spocEmail;
    if (dto.spocPhone !== undefined) updateSet.spocPhone = dto.spocPhone;
    if (dto.alternatePhone !== undefined)
      updateSet.alternatePhone = dto.alternatePhone;
    if (dto.location !== undefined) updateSet.location = dto.location;
    if (dto.address !== undefined) updateSet.address = dto.address;
    if (dto.city !== undefined) updateSet.city = dto.city;
    if (dto.state !== undefined) updateSet.state = dto.state;
    if (dto.country !== undefined) updateSet.country = dto.country;
    if (dto.description !== undefined) updateSet.description = dto.description;
    if (dto.status !== undefined) updateSet.status = dto.status;
    if (dto.notes !== undefined) updateSet.notes = dto.notes;
    if (dto.internalNotes !== undefined)
      updateSet.internalNotes = dto.internalNotes;
    if (dto.ownerHrManagerId !== undefined) {
      if (dto.ownerHrManagerId) {
        const nextMgr = new Types.ObjectId(dto.ownerHrManagerId);
        await this.scopeService.validateActiveUser(nextMgr);
        this.scopeService.assertUserInTeamScope(nextMgr, scope);
        updateSet.ownerHrManagerId = nextMgr;
      }
    }
    if (dto.teamUserIds !== undefined) {
      const ids = dto.teamUserIds.map((id) => new Types.ObjectId(id));
      for (const uid of ids) {
        await this.scopeService.validateActiveUser(uid);
      }
      updateSet.teamUserIds = ids;
    }

    const updated = await this.clientModel
      .findOneAndUpdate(
        { _id: clientId, deletedAt: null },
        { $set: updateSet },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    const statusChanged =
      dto.status !== undefined && dto.status !== existing.status;
    await this.auditLogsService.createAuditLog({
      action: statusChanged
        ? AuditAction.RECRUITMENT_CLIENT_STATUS_CHANGED
        : AuditAction.RECRUITMENT_CLIENT_UPDATED,
      targetModel: AuditTargetModel.RECRUITMENT_CLIENT,
      targetId: clientId,
      actorId: scope.actorId,
      details: {
        updatedFields: Object.keys(dto),
        fromStatus: existing.status,
        toStatus: dto.status ?? existing.status,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return updated as RecruitmentClientLean;
  }

  async deleteClient(
    clientId: Types.ObjectId,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ): Promise<{ deleted: true; clientId: string; archivedJobsCount: number }> {
    const scope = await this.scopeService.resolveScope(caller);
    if (!scope.isSuperAdmin && scope.level !== 'MANAGER_TEAM') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only HR Managers or Super Admin may delete recruitment clients',
        HttpStatus.FORBIDDEN,
      );
    }

    const existing = await this.clientModel
      .findOne({ _id: clientId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment client not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertClientAccess(existing, scope);

    const [linkedApps, linkedTasks] = await Promise.all([
      this.applicationModel
        .countDocuments({ clientId, deletedAt: null })
        .exec(),
      this.taskModel.countDocuments({ clientId, deletedAt: null }).exec(),
    ]);
    if (linkedApps > 0 || linkedTasks > 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot delete client with ${linkedApps} candidate application(s) and ${linkedTasks} recruitment task(s). Deactivate the client instead to preserve history.`,
        HttpStatus.CONFLICT,
      );
    }

    const now = new Date();
    const [, jobsDeleteRes] = await Promise.all([
      this.clientModel
        .updateOne(
          { _id: clientId, deletedAt: null },
          {
            $set: {
              deletedAt: now,
              updatedBy: scope.actorId,
              timestamp: now,
            },
          },
        )
        .exec(),
      this.jobModel
        .updateMany(
          { clientId, deletedAt: null },
          {
            $set: {
              deletedAt: now,
              updatedBy: scope.actorId,
              timestamp: now,
            },
          },
        )
        .exec(),
    ]);

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_CLIENT_DELETED,
      targetModel: AuditTargetModel.RECRUITMENT_CLIENT,
      targetId: clientId,
      actorId: scope.actorId,
      details: {
        clientCode: existing.clientCode,
        name: existing.name ?? null,
        archivedJobsCount: jobsDeleteRes.modifiedCount ?? 0,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return {
      deleted: true,
      clientId: clientId.toString(),
      archivedJobsCount: jobsDeleteRes.modifiedCount ?? 0,
    };
  }

  private serializeJob(
    job: RecruitmentJobLean,
    clientMap?: Map<string, { name?: string | null; clientCode?: string }>,
    appAggMap?: Map<
      string,
      { submitted: number; joined: number; interviewed: number }
    >,
    taskCountMap?: Map<string, number>,
  ): Record<string, unknown> {
    const clientInfo = clientMap?.get(job.clientId.toString());
    const appStats = appAggMap?.get(job._id.toString());
    const openings = job.openingsCount ?? 0;
    const joined = appStats?.joined ?? 0;
    return {
      ...job,
      id: job._id.toString(),
      clientId: job.clientId.toString(),
      assignedHrManagerId: job.assignedHrManagerId.toString(),
      clientName: clientInfo?.name ?? null,
      clientCode: clientInfo?.clientCode ?? null,
      candidatesSubmitted: appStats?.submitted ?? 0,
      candidatesJoined: joined,
      candidatesInterviewed: appStats?.interviewed ?? 0,
      remainingOpenings: Math.max(0, openings - joined),
      assignedTasksCount: taskCountMap?.get(job._id.toString()) ?? 0,
      isEligibleForApplication: ELIGIBLE_APPLICATION_JOB_STATUSES.has(
        job.status,
      ),
      jdDocuments: (job.jdDocuments ?? []).map((doc) => ({
        versionNumber: doc.versionNumber,
        originalFileName: doc.originalFileName,
        mimeType: doc.mimeType,
        sizeBytes: doc.sizeBytes,
        uploadedBy: doc.uploadedBy.toString(),
        uploadedAt: doc.uploadedAt,
        isCurrent: doc.isCurrent,
      })),
    };
  }

  async createJob(
    dto: CreateRecruitmentJobDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ): Promise<Record<string, unknown>> {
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
    this.scopeService.assertClientAccess(client, scope);

    if (
      dto.experienceMin !== undefined &&
      dto.experienceMin !== null &&
      dto.experienceMax !== undefined &&
      dto.experienceMax !== null &&
      dto.experienceMax < dto.experienceMin
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'experienceMax must be greater than or equal to experienceMin',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      dto.ctcMin !== undefined &&
      dto.ctcMin !== null &&
      dto.ctcMax !== undefined &&
      dto.ctcMax !== null &&
      dto.ctcMax < dto.ctcMin
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'ctcMax must be greater than or equal to ctcMin',
        HttpStatus.BAD_REQUEST,
      );
    }

    const assignedHrManagerId = dto.assignedHrManagerId
      ? new Types.ObjectId(dto.assignedHrManagerId)
      : client.ownerHrManagerId;
    await this.scopeService.validateActiveUser(assignedHrManagerId);
    if (!scope.isSuperAdmin) {
      this.scopeService.assertUserInTeamScope(assignedHrManagerId, scope);
    }

    const now = new Date();
    const cleanedTitle = dto.title?.trim() || null;
    const status =
      dto.status ??
      (cleanedTitle ? RecruitmentJobStatus.ACTIVE : RecruitmentJobStatus.DRAFT);

    const created = await this.jobModel.create({
      jobCode: this.scopeService.generateCode('JOB'),
      clientId: client._id,
      title: cleanedTitle,
      department: dto.department ?? null,
      jobType: dto.jobType ?? null,
      employmentType: dto.employmentType ?? null,
      location: dto.location ?? null,
      summary: dto.summary ?? null,
      description: dto.description ?? null,
      experienceMin: dto.experienceMin ?? null,
      experienceMax: dto.experienceMax ?? null,
      skills: (dto.skills ?? []).map((s) => s.trim()).filter(Boolean),
      preferredSkills: (dto.preferredSkills ?? [])
        .map((s) => s.trim())
        .filter(Boolean),
      requiredQualification: dto.requiredQualification ?? null,
      ctcMin: dto.ctcMin ?? null,
      ctcMax: dto.ctcMax ?? null,
      currency: dto.currency ?? 'INR',
      salaryPeriod: dto.salaryPeriod ?? null,
      openingsCount: dto.openingsCount ?? null,
      noticePeriodPreference: dto.noticePeriodPreference ?? null,
      preferredCandidateLocation: dto.preferredCandidateLocation ?? null,
      otherRequirements: dto.otherRequirements ?? null,
      keyResponsibilities: dto.keyResponsibilities ?? null,
      technicalSkillsDetails: dto.technicalSkillsDetails ?? null,
      requiredExperienceDetails: dto.requiredExperienceDetails ?? null,
      interviewProcess: dto.interviewProcess ?? null,
      interviewRounds: (dto.interviewRounds ?? [])
        .map((r) => r.trim())
        .filter(Boolean),
      workSchedule: dto.workSchedule ?? null,
      benefits: dto.benefits ?? null,
      hiringStartDate: dto.hiringStartDate
        ? new Date(dto.hiringStartDate)
        : null,
      expectedCompletionDate: dto.expectedCompletionDate
        ? new Date(dto.expectedCompletionDate)
        : null,
      priority: dto.priority ?? RecruitmentPriority.MEDIUM,
      workMode: dto.workMode ?? null,
      status,
      instructions: dto.instructions ?? null,
      screeningQuestions: dto.screeningQuestions ?? [],
      openingHistory:
        dto.openingsCount !== undefined && dto.openingsCount !== null
          ? [
              {
                previousCount: null,
                nextCount: dto.openingsCount,
                changedBy: scope.actorId,
                changedAt: now,
                reason: 'Initial requirement openings',
              },
            ]
          : [],
      assignedHrManagerId,
      submittedAt: now,
      timestamp: now,
      createdBy: scope.actorId,
      updatedBy: scope.actorId,
    });

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_JOB_CREATED,
      targetModel: AuditTargetModel.RECRUITMENT_JOB,
      targetId: created._id,
      actorId: scope.actorId,
      details: {
        jobCode: created.jobCode,
        title: created.title,
        status: created.status,
        clientId: client._id.toString(),
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return this.serializeJob(created.toObject());
  }

  async listJobs(
    query: RecruitmentListQueryDto,
    caller: AuthenticatedUser,
  ): Promise<PaginatedResult<Record<string, unknown>>> {
    const scope = await this.scopeService.resolveScope(caller);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const filter: Record<string, unknown> = { deletedAt: null };

    if (!scope.isSuperAdmin) {
      if (scope.level === 'MANAGER_TEAM') {
        filter.$or = [
          { assignedHrManagerId: { $in: scope.teamUserIds } },
          { clientId: { $in: scope.authorizedClientIds } },
          { createdBy: { $in: scope.teamUserIds } },
        ];
      } else if (query.eligibleOnly === 'true') {
        const activeExecJobIds = await this.taskModel
          .distinct('jobId', {
            deletedAt: null,
            assignedExecutiveIds: scope.actorId,
            status: { $in: Array.from(ACTIVE_TASK_SUBMISSION_STATUSES) },
          })
          .exec();
        filter._id = { $in: activeExecJobIds };
      } else {
        const execJobIds = await this.taskModel
          .distinct('jobId', {
            deletedAt: null,
            assignedExecutiveIds: scope.actorId,
          })
          .exec();
        const execAppJobIds = await this.applicationModel
          .distinct('jobId', {
            deletedAt: null,
            $or: [
              { assignedExecutiveId: scope.actorId },
              { createdBy: scope.actorId },
            ],
          })
          .exec();
        filter._id = { $in: [...execJobIds, ...execAppJobIds] };
      }
    }

    if (query.clientId) filter.clientId = new Types.ObjectId(query.clientId);
    if (query.eligibleOnly === 'true') {
      filter.status = {
        $in: [RecruitmentJobStatus.OPEN, RecruitmentJobStatus.ACTIVE],
      };
      if (query.clientId) {
        const targetClient = await this.clientModel
          .findOne({ _id: new Types.ObjectId(query.clientId), deletedAt: null })
          .select('status')
          .lean()
          .exec();
        if (
          targetClient &&
          (targetClient.status === RecruitmentClientStatus.INACTIVE ||
            targetClient.status === RecruitmentClientStatus.DRAFT)
        ) {
          return { data: [], meta: buildPaginationMeta(0, page, limit) };
        }
      }
    } else if (query.status) {
      filter.status = query.status;
    }
    if (query.priority) filter.priority = query.priority;
    if (query.search?.trim()) {
      const rx = new RegExp(
        query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        'i',
      );
      filter.$and = [
        ...(Array.isArray(filter.$and) ? (filter.$and as unknown[]) : []),
        {
          $or: [
            { title: rx },
            { jobCode: rx },
            { location: rx },
            { department: rx },
          ],
        },
      ];
    }

    const [jobs, total] = await Promise.all([
      this.jobModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.jobModel.countDocuments(filter).exec(),
    ]);

    if (jobs.length === 0) {
      return { data: [], meta: buildPaginationMeta(total, page, limit) };
    }

    const jobIds = jobs.map((j) => j._id);
    const clientIds = Array.from(
      new Set(jobs.map((j) => j.clientId.toString())),
    ).map((id) => new Types.ObjectId(id));

    const [clients, appAgg, taskAgg] = await Promise.all([
      this.clientModel
        .find({ _id: { $in: clientIds } })
        .select('_id name clientCode')
        .lean()
        .exec(),
      this.applicationModel
        .aggregate<{
          _id: Types.ObjectId;
          submitted: number;
          joined: number;
          interviewed: number;
        }>([
          { $match: { jobId: { $in: jobIds }, deletedAt: null } },
          {
            $group: {
              _id: '$jobId',
              submitted: { $sum: 1 },
              joined: {
                $sum: {
                  $cond: [{ $eq: ['$stage', ApplicationStage.JOINED] }, 1, 0],
                },
              },
              interviewed: {
                $sum: {
                  $cond: [
                    {
                      $in: [
                        '$stage',
                        [
                          ApplicationStage.INTERVIEW_SCHEDULED,
                          ApplicationStage.INTERVIEW_COMPLETED,
                          ApplicationStage.SELECTED,
                          ApplicationStage.OFFER_RELEASED,
                          ApplicationStage.OFFER_ACCEPTED,
                          ApplicationStage.JOINED,
                        ],
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
            },
          },
        ])
        .exec(),
      this.taskModel
        .aggregate<{ _id: Types.ObjectId; count: number }>([
          { $match: { jobId: { $in: jobIds }, deletedAt: null } },
          { $group: { _id: '$jobId', count: { $sum: 1 } } },
        ])
        .exec(),
    ]);

    const clientMap = new Map(clients.map((c) => [c._id.toString(), c]));
    const appAggMap = new Map(appAgg.map((a) => [a._id.toString(), a]));
    const taskCountMap = new Map(
      taskAgg.map((t) => [t._id.toString(), t.count]),
    );

    return {
      data: jobs.map((j) =>
        this.serializeJob(j, clientMap, appAggMap, taskCountMap),
      ),
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async listJobsByClient(
    clientId: Types.ObjectId,
    query: RecruitmentListQueryDto,
    caller: AuthenticatedUser,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const client = await this.clientModel
      .findOne({ _id: clientId, deletedAt: null })
      .lean()
      .exec();
    if (!client) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment client not found',
        HttpStatus.NOT_FOUND,
      );
    }
    if (!scope.isSuperAdmin) {
      if (scope.level === 'MANAGER_TEAM') {
        this.scopeService.assertClientAccess(client, scope);
      } else {
        const isTeamMember = client.teamUserIds.some((u) =>
          u.equals(scope.actorId),
        );
        const hasAssignedTask = isTeamMember
          ? true
          : Boolean(
              await this.taskModel
                .exists({
                  clientId,
                  assignedExecutiveIds: scope.actorId,
                  deletedAt: null,
                })
                .exec(),
            );
        if (!hasAssignedTask) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Client is outside your assigned recruitment scope',
            HttpStatus.FORBIDDEN,
          );
        }
      }
    }
    return this.listJobs({ ...query, clientId: clientId.toString() }, caller);
  }

  async getJobDetail(jobId: Types.ObjectId, caller: AuthenticatedUser) {
    const scope = await this.scopeService.resolveScope(caller);
    const job = await this.jobModel
      .findOne({ _id: jobId, deletedAt: null })
      .lean()
      .exec();
    if (!job) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment job not found',
        HttpStatus.NOT_FOUND,
      );
    }
    const client = await this.clientModel
      .findOne({ _id: job.clientId, deletedAt: null })
      .lean()
      .exec();
    if (client && scope.level === 'MANAGER_TEAM') {
      this.scopeService.assertClientAccess(client, scope);
    }
    const listRes = await this.listJobs(
      { clientId: job.clientId.toString(), limit: 100 },
      caller,
    );
    const matched = listRes.data.find((j) => j.id === jobId.toString());
    if (!matched && !scope.isSuperAdmin && scope.level === 'EXECUTIVE') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You are not authorized to view this job requirement',
        HttpStatus.FORBIDDEN,
      );
    }
    return matched ?? this.serializeJob(job);
  }

  private async notifyAssignedExecutivesOfJobChange(
    job: RecruitmentJobLean,
    actorId: Types.ObjectId,
    summaryText: string,
  ): Promise<void> {
    if (!this.notificationsService) return;
    const tasks = await this.taskModel
      .find({
        jobId: job._id,
        deletedAt: null,
        status: {
          $nin: [
            RecruitmentTaskStatus.CANCELLED,
            RecruitmentTaskStatus.COMPLETED,
          ],
        },
      })
      .select('assignedExecutiveIds')
      .lean()
      .exec();

    const recipients = Array.from(
      new Set(
        tasks.flatMap((t) =>
          (t.assignedExecutiveIds ?? []).map((id) => id.toString()),
        ),
      ),
    ).filter((id) => id !== actorId.toString());

    for (const recipientId of recipients) {
      await this.notificationsService.notifyUserSafe({
        recipientUserId: recipientId,
        actorUserId: actorId,
        category: NotificationCategory.RECRUITMENT_JOB_UPDATED,
        title: `Job Requirement Updated: ${job.title || job.jobCode}`,
        message: summaryText,
        entityType: 'RecruitmentJob',
        entityId: job._id,
      });
    }
  }

  async updateJob(
    jobId: Types.ObjectId,
    dto: UpdateRecruitmentJobDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ): Promise<Record<string, unknown>> {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.jobModel
      .findOne({ _id: jobId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment job not found',
        HttpStatus.NOT_FOUND,
      );
    }
    const client = await this.clientModel
      .findOne({ _id: existing.clientId, deletedAt: null })
      .lean()
      .exec();
    if (client) {
      this.scopeService.assertClientAccess(client, scope);
    }

    const nextExpMin =
      dto.experienceMin !== undefined
        ? dto.experienceMin
        : existing.experienceMin;
    const nextExpMax =
      dto.experienceMax !== undefined
        ? dto.experienceMax
        : existing.experienceMax;
    if (
      nextExpMin !== undefined &&
      nextExpMin !== null &&
      nextExpMax !== undefined &&
      nextExpMax !== null &&
      nextExpMax < nextExpMin
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'experienceMax must be greater than or equal to experienceMin',
        HttpStatus.BAD_REQUEST,
      );
    }

    const nextCtcMin = dto.ctcMin !== undefined ? dto.ctcMin : existing.ctcMin;
    const nextCtcMax = dto.ctcMax !== undefined ? dto.ctcMax : existing.ctcMax;
    if (
      nextCtcMin !== undefined &&
      nextCtcMin !== null &&
      nextCtcMax !== undefined &&
      nextCtcMax !== null &&
      nextCtcMax < nextCtcMin
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'ctcMax must be greater than or equal to ctcMin',
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    const updateSet: Record<string, unknown> = {
      updatedBy: scope.actorId,
      timestamp: now,
    };
    if (dto.title !== undefined)
      updateSet.title = dto.title ? dto.title.trim() : null;
    if (dto.department !== undefined) updateSet.department = dto.department;
    if (dto.jobType !== undefined) updateSet.jobType = dto.jobType;
    if (dto.employmentType !== undefined)
      updateSet.employmentType = dto.employmentType;
    if (dto.location !== undefined) updateSet.location = dto.location;
    if (dto.summary !== undefined) updateSet.summary = dto.summary;
    if (dto.description !== undefined) updateSet.description = dto.description;
    if (dto.experienceMin !== undefined)
      updateSet.experienceMin = dto.experienceMin;
    if (dto.experienceMax !== undefined)
      updateSet.experienceMax = dto.experienceMax;
    if (dto.skills !== undefined)
      updateSet.skills = dto.skills.map((s) => s.trim()).filter(Boolean);
    if (dto.preferredSkills !== undefined)
      updateSet.preferredSkills = dto.preferredSkills
        .map((s) => s.trim())
        .filter(Boolean);
    if (dto.requiredQualification !== undefined)
      updateSet.requiredQualification = dto.requiredQualification;
    if (dto.ctcMin !== undefined) updateSet.ctcMin = dto.ctcMin;
    if (dto.ctcMax !== undefined) updateSet.ctcMax = dto.ctcMax;
    if (dto.currency !== undefined) updateSet.currency = dto.currency ?? 'INR';
    if (dto.salaryPeriod !== undefined)
      updateSet.salaryPeriod = dto.salaryPeriod;
    if (dto.openingsCount !== undefined)
      updateSet.openingsCount = dto.openingsCount;
    if (dto.noticePeriodPreference !== undefined)
      updateSet.noticePeriodPreference = dto.noticePeriodPreference;
    if (dto.preferredCandidateLocation !== undefined)
      updateSet.preferredCandidateLocation = dto.preferredCandidateLocation;
    if (dto.otherRequirements !== undefined)
      updateSet.otherRequirements = dto.otherRequirements;
    if (dto.keyResponsibilities !== undefined)
      updateSet.keyResponsibilities = dto.keyResponsibilities;
    if (dto.technicalSkillsDetails !== undefined)
      updateSet.technicalSkillsDetails = dto.technicalSkillsDetails;
    if (dto.requiredExperienceDetails !== undefined)
      updateSet.requiredExperienceDetails = dto.requiredExperienceDetails;
    if (dto.interviewProcess !== undefined)
      updateSet.interviewProcess = dto.interviewProcess;
    if (dto.interviewRounds !== undefined)
      updateSet.interviewRounds = dto.interviewRounds
        .map((r) => r.trim())
        .filter(Boolean);
    if (dto.workSchedule !== undefined)
      updateSet.workSchedule = dto.workSchedule;
    if (dto.benefits !== undefined) updateSet.benefits = dto.benefits;
    if (dto.hiringStartDate !== undefined) {
      updateSet.hiringStartDate = dto.hiringStartDate
        ? new Date(dto.hiringStartDate)
        : null;
    }
    if (dto.expectedCompletionDate !== undefined) {
      updateSet.expectedCompletionDate = dto.expectedCompletionDate
        ? new Date(dto.expectedCompletionDate)
        : null;
    }
    if (dto.priority !== undefined) updateSet.priority = dto.priority;
    if (dto.workMode !== undefined) updateSet.workMode = dto.workMode;
    if (dto.status !== undefined) updateSet.status = dto.status;
    if (dto.instructions !== undefined)
      updateSet.instructions = dto.instructions;
    if (dto.screeningQuestions !== undefined)
      updateSet.screeningQuestions = dto.screeningQuestions;
    if (dto.assignedHrManagerId !== undefined && dto.assignedHrManagerId) {
      const nextMgr = new Types.ObjectId(dto.assignedHrManagerId);
      await this.scopeService.validateActiveUser(nextMgr);
      this.scopeService.assertUserInTeamScope(nextMgr, scope);
      updateSet.assignedHrManagerId = nextMgr;
    }

    const openingsChanged =
      dto.openingsCount !== undefined &&
      dto.openingsCount !== (existing.openingsCount ?? null);

    const updated = await this.jobModel
      .findOneAndUpdate(
        { _id: jobId, deletedAt: null },
        {
          $set: updateSet,
          ...(openingsChanged
            ? {
                $push: {
                  openingHistory: {
                    previousCount: existing.openingsCount ?? null,
                    nextCount: dto.openingsCount ?? null,
                    changedBy: scope.actorId,
                    changedAt: now,
                    reason:
                      dto.openingsChangeReason ??
                      'Requirement openings updated',
                  },
                },
              }
            : {}),
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    const action =
      dto.status === RecruitmentJobStatus.CLOSED
        ? AuditAction.RECRUITMENT_JOB_CLOSED
        : AuditAction.RECRUITMENT_JOB_UPDATED;
    await this.auditLogsService.createAuditLog({
      action,
      targetModel: AuditTargetModel.RECRUITMENT_JOB,
      targetId: jobId,
      actorId: scope.actorId,
      details: {
        updatedFields: Object.keys(dto),
        status: dto.status ?? existing.status,
        openingsChanged,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    const materialKeys = [
      'title',
      'location',
      'openingsCount',
      'experienceMin',
      'experienceMax',
      'ctcMin',
      'ctcMax',
      'skills',
      'status',
      'expectedCompletionDate',
      'instructions',
    ];
    const touchedMaterial = Object.keys(dto).filter((k) =>
      materialKeys.includes(k),
    );
    if (touchedMaterial.length > 0 && updated) {
      await this.notifyAssignedExecutivesOfJobChange(
        updated,
        scope.actorId,
        `Updated requirement fields: ${touchedMaterial.join(', ')}`,
      );
    }

    return this.serializeJob(updated as RecruitmentJobLean);
  }

  async deleteJob(
    jobId: Types.ObjectId,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ): Promise<{ deleted: true; jobId: string }> {
    const scope = await this.scopeService.resolveScope(caller);
    if (!scope.isSuperAdmin && scope.level !== 'MANAGER_TEAM') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only HR Managers or Super Admin may delete job profiles',
        HttpStatus.FORBIDDEN,
      );
    }

    const existing = await this.jobModel
      .findOne({ _id: jobId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment job not found',
        HttpStatus.NOT_FOUND,
      );
    }
    const client = await this.clientModel
      .findOne({ _id: existing.clientId, deletedAt: null })
      .lean()
      .exec();
    if (client) {
      this.scopeService.assertClientAccess(client, scope);
    }

    const [linkedApps, linkedTasks] = await Promise.all([
      this.applicationModel.countDocuments({ jobId, deletedAt: null }).exec(),
      this.taskModel.countDocuments({ jobId, deletedAt: null }).exec(),
    ]);
    if (linkedApps > 0 || linkedTasks > 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot delete job profile with ${linkedApps} candidate application(s) and ${linkedTasks} recruitment task(s). Close or cancel the job profile instead.`,
        HttpStatus.CONFLICT,
      );
    }

    const now = new Date();
    await this.jobModel
      .updateOne(
        { _id: jobId, deletedAt: null },
        {
          $set: {
            deletedAt: now,
            updatedBy: scope.actorId,
            timestamp: now,
          },
        },
      )
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_JOB_DELETED,
      targetModel: AuditTargetModel.RECRUITMENT_JOB,
      targetId: jobId,
      actorId: scope.actorId,
      details: {
        jobCode: existing.jobCode,
        title: existing.title ?? null,
        clientId: existing.clientId.toString(),
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return { deleted: true, jobId: jobId.toString() };
  }

  async uploadJobJd(
    jobId: Types.ObjectId,
    file: Express.Multer.File,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ): Promise<Record<string, unknown>> {
    const scope = await this.scopeService.resolveScope(caller);
    const job = await this.jobModel
      .findOne({ _id: jobId, deletedAt: null })
      .lean()
      .exec();
    if (!job) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment job not found',
        HttpStatus.NOT_FOUND,
      );
    }
    const client = await this.clientModel
      .findOne({ _id: job.clientId, deletedAt: null })
      .lean()
      .exec();
    if (client) {
      this.scopeService.assertClientAccess(client, scope);
    }

    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'JD document file is required',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (file.size > MAX_RESUME_FILE_SIZE_BYTES) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'JD document exceeds 10 MB size limit',
        HttpStatus.BAD_REQUEST,
      );
    }
    const sigCheck = validateFileContent(
      file.buffer,
      file.mimetype,
      ALLOWED_JD_MIME_TYPES,
      file.originalname,
    );
    if (!sigCheck.isValid) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        sigCheck.error || 'Only verified PDF, DOC, and DOCX files are allowed',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!this.storageService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Private S3 storage service is not configured',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    const nextVersion = (job.jdDocuments?.length ?? 0) + 1;
    const verifiedMime = sigCheck.detectedMime || file.mimetype;
    const uploadRes = await this.storageService.uploadFile(
      { ...file, mimetype: verifiedMime },
      `hrms/recruitment/jds/${jobId.toString()}`,
      [...ALLOWED_JD_MIME_TYPES],
      MAX_RESUME_FILE_SIZE_BYTES,
      getTrustedExtension(verifiedMime),
    );

    const now = new Date();
    const updatedVersions = (job.jdDocuments ?? []).map((v) => ({
      ...v,
      isCurrent: false,
    }));
    updatedVersions.push({
      versionNumber: nextVersion,
      storageKey: uploadRes.key,
      originalFileName: file.originalname,
      mimeType: verifiedMime,
      sizeBytes: file.buffer.length,
      uploadedBy: scope.actorId,
      uploadedAt: now,
      isCurrent: true,
    });

    let updated: RecruitmentJobDocument | RecruitmentJobLean | null = null;
    try {
      updated = await this.jobModel
        .findOneAndUpdate(
          { _id: jobId, deletedAt: null },
          {
            $set: {
              jdDocuments: updatedVersions,
              updatedBy: scope.actorId,
              timestamp: now,
            },
          },
          { returnDocument: 'after' },
        )
        .lean()
        .exec();
    } catch (dbErr) {
      await this.storageService
        .deleteFile?.(uploadRes.key)
        .catch(() => undefined);
      throw dbErr;
    }

    if (!updated) {
      await this.storageService
        .deleteFile?.(uploadRes.key)
        .catch(() => undefined);
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment job not found while saving JD metadata',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_JOB_JD_UPLOADED,
      targetModel: AuditTargetModel.RECRUITMENT_JOB,
      targetId: jobId,
      actorId: scope.actorId,
      details: {
        versionNumber: nextVersion,
        fileName: file.originalname,
        sizeBytes: file.size,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    if (updated) {
      await this.notifyAssignedExecutivesOfJobChange(
        updated,
        scope.actorId,
        `New JD document uploaded (v${nextVersion}: ${file.originalname})`,
      );
    }

    return this.serializeJob(updated);
  }

  async getJobJdDownloadUrl(
    jobId: Types.ObjectId,
    versionNumber: number | undefined,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const job = await this.jobModel
      .findOne({ _id: jobId, deletedAt: null })
      .lean()
      .exec();
    if (!job) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment job not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!scope.isSuperAdmin) {
      if (scope.level === 'MANAGER_TEAM') {
        const client = await this.clientModel
          .findOne({ _id: job.clientId, deletedAt: null })
          .lean()
          .exec();
        if (client) this.scopeService.assertClientAccess(client, scope);
      } else {
        const assignedTask = await this.taskModel
          .exists({
            jobId,
            assignedExecutiveIds: scope.actorId,
            deletedAt: null,
          })
          .exec();
        const assignedApp = await this.applicationModel
          .exists({
            jobId,
            $or: [
              { assignedExecutiveId: scope.actorId },
              { createdBy: scope.actorId },
            ],
            deletedAt: null,
          })
          .exec();
        if (!assignedTask && !assignedApp) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'You are not authorized to download this JD document',
            HttpStatus.FORBIDDEN,
          );
        }
      }
    }

    const versions = job.jdDocuments ?? [];
    const target = versionNumber
      ? versions.find((v) => v.versionNumber === versionNumber)
      : (versions.find((v) => v.isCurrent) ?? versions[versions.length - 1]);

    if (!target) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'No JD document uploaded for this job requirement',
        HttpStatus.NOT_FOUND,
      );
    }
    if (!this.storageService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Private S3 storage service is not configured',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    const downloadUrl = await this.storageService.getSignedDownloadUrl(
      target.storageKey,
      300,
      null,
      {
        originalFileName: target.originalFileName,
        disposition: 'attachment',
      },
    );

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_JOB_JD_DOWNLOADED,
      targetModel: AuditTargetModel.RECRUITMENT_JOB,
      targetId: jobId,
      actorId: scope.actorId,
      details: { versionNumber: target.versionNumber },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return {
      downloadUrl,
      expiresInSeconds: 300,
      versionNumber: target.versionNumber,
      originalFileName: target.originalFileName,
    };
  }

  async createTask(
    dto: CreateRecruitmentTaskDto,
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
    this.scopeService.assertClientAccess(client, scope);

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
    if (
      job.status === RecruitmentJobStatus.CLOSED ||
      job.status === RecruitmentJobStatus.CANCELLED ||
      job.status === RecruitmentJobStatus.DRAFT
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot create a recruitment task for a ${job.status.toLowerCase()} job requirement`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const hrManagerId = dto.hrManagerId
      ? new Types.ObjectId(dto.hrManagerId)
      : scope.actorId;
    await this.scopeService.validateActiveUser(hrManagerId);
    if (!scope.isSuperAdmin) {
      this.scopeService.assertUserInTeamScope(hrManagerId, scope);
    }

    const execIds = Array.from(new Set(dto.assignedExecutiveIds ?? [])).map(
      (id) => new Types.ObjectId(id),
    );
    for (const eid of execIds) {
      await this.scopeService.validateActiveUser(eid);
      if (!scope.isSuperAdmin) {
        this.scopeService.assertUserInTeamScope(eid, scope);
      }
    }

    const now = new Date();
    const initialStatus =
      dto.status ??
      (execIds.length > 0
        ? RecruitmentTaskStatus.ASSIGNED
        : RecruitmentTaskStatus.DRAFT);

    const created = await this.taskModel.create({
      taskCode: this.scopeService.generateCode('RT'),
      clientId: client._id,
      jobId: job._id,
      hrManagerId,
      assignedExecutiveIds: execIds,
      acceptedByExecutiveIds: [],
      title: dto.title ?? null,
      description: dto.description ?? null,
      candidateTarget: dto.candidateTarget,
      deadline: new Date(dto.deadline),
      priority: dto.priority ?? RecruitmentPriority.MEDIUM,
      instructions: dto.instructions ?? null,
      attachments: [],
      status: initialStatus,
      assignmentHistory:
        execIds.length > 0
          ? [
              {
                fromExecutiveIds: [],
                toExecutiveIds: execIds,
                assignedBy: scope.actorId,
                assignedAt: now,
                reason: 'Initial task assignment',
              },
            ]
          : [],
      statusHistory: [
        {
          fromStatus: null,
          toStatus: initialStatus,
          changedBy: scope.actorId,
          changedAt: now,
          reason: 'Task created',
        },
      ],
      submittedAt: now,
      createdBy: scope.actorId,
      updatedBy: scope.actorId,
    });

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_TASK_CREATED,
      targetModel: AuditTargetModel.RECRUITMENT_TASK,
      targetId: created._id,
      actorId: scope.actorId,
      details: {
        taskCode: created.taskCode,
        candidateTarget: created.candidateTarget,
        assignedExecutiveIds: execIds.map((id) => id.toString()),
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    for (const execId of execIds) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: execId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_TASK_ASSIGNED,
        title: `Recruitment Task Assigned: ${job.title}`,
        message: `${client.name} • Target: ${dto.candidateTarget} candidates (${created.taskCode})`,
        entityType: 'RecruitmentTask',
        entityId: created._id,
      });
    }

    return this.enrichTasks(
      [created.toObject() as RecruitmentTaskLean],
      scope,
    ).then((rows) => rows[0]);
  }

  async listTasks(query: RecruitmentListQueryDto, caller: AuthenticatedUser) {
    const scope = await this.scopeService.resolveScope(caller);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const filter: Record<string, unknown> = { deletedAt: null };

    if (!scope.isSuperAdmin) {
      if (scope.level === 'MANAGER_TEAM') {
        filter.$or = [
          { hrManagerId: { $in: scope.teamUserIds } },
          { assignedExecutiveIds: { $in: scope.teamUserIds } },
          { clientId: { $in: scope.authorizedClientIds } },
          { createdBy: { $in: scope.teamUserIds } },
        ];
      } else {
        filter.assignedExecutiveIds = scope.actorId;
      }
    }

    if (query.status) filter.status = query.status;
    if (query.priority) filter.priority = query.priority;
    if (query.clientId) filter.clientId = new Types.ObjectId(query.clientId);
    if (query.jobId) filter.jobId = new Types.ObjectId(query.jobId);
    if (query.search?.trim()) {
      const rx = new RegExp(
        query.search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        'i',
      );
      filter.$and = [
        ...(Array.isArray(filter.$and) ? (filter.$and as unknown[]) : []),
        { $or: [{ taskCode: rx }, { instructions: rx }] },
      ];
    }

    const [tasks, total] = await Promise.all([
      this.taskModel
        .find(filter)
        .sort({ deadline: 1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.taskModel.countDocuments(filter).exec(),
    ]);

    const enriched = await this.enrichTasks(tasks, scope);
    return {
      data: enriched,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  /**
   * Computes unique candidate submission progress per task using distinct `candidateId`
   * on active `CandidateApplication` records linked to that `taskId` — strictly preventing
   * double-counting across multiple executives working on the same shared task.
   */
  private async enrichTasks(
    tasks: RecruitmentTaskLean[],
    scope: RecruitmentAccessScope,
  ) {
    if (tasks.length === 0) return [];
    const taskIds = tasks.map((t) => t._id);
    const clientIds = Array.from(
      new Set(tasks.map((t) => t.clientId.toString())),
    ).map((id) => new Types.ObjectId(id));
    const jobIds = Array.from(
      new Set(tasks.map((t) => t.jobId.toString())),
    ).map((id) => new Types.ObjectId(id));

    const [
      clients,
      jobs,
      progressAgg,
      execBreakdowns,
      taskStageAgg,
      jobJoinedAgg,
    ] = await Promise.all([
      this.clientModel
        .find({ _id: { $in: clientIds } })
        .select(
          '_id name clientCode industry website spocName spocEmail spocPhone alternatePhone location address city state country description notes internalNotes status',
        )
        .lean()
        .exec(),
      this.jobModel
        .find({ _id: { $in: jobIds } })
        .lean()
        .exec(),
      this.applicationModel
        .aggregate<{ _id: Types.ObjectId; uniqueCandidateCount: number }>([
          { $match: { taskId: { $in: taskIds }, deletedAt: null } },
          {
            $group: {
              _id: { taskId: '$taskId', candidateId: '$candidateId' },
            },
          },
          {
            $group: {
              _id: '$_id.taskId',
              uniqueCandidateCount: { $sum: 1 },
            },
          },
        ])
        .exec(),
      this.applicationModel
        .aggregate<{
          _id: { taskId: Types.ObjectId; execId: Types.ObjectId | null };
          uniqueCandidateCount: number;
        }>([
          { $match: { taskId: { $in: taskIds }, deletedAt: null } },
          {
            $group: {
              _id: {
                taskId: '$taskId',
                execId: '$createdBy',
                candidateId: '$candidateId',
              },
            },
          },
          {
            $group: {
              _id: { taskId: '$_id.taskId', execId: '$_id.execId' },
              uniqueCandidateCount: { $sum: 1 },
            },
          },
        ])
        .exec(),
      this.applicationModel
        .aggregate<{
          _id: Types.ObjectId;
          totalApplicationsCount: number;
          pendingReviewCount: number;
          shortlistedCount: number;
          rejectedCount: number;
          joinedCount: number;
        }>([
          { $match: { taskId: { $in: taskIds }, deletedAt: null } },
          {
            $group: {
              _id: '$taskId',
              totalApplicationsCount: { $sum: 1 },
              pendingReviewCount: {
                $sum: {
                  $cond: [
                    {
                      $in: [
                        '$stage',
                        [
                          ApplicationStage.NEW,
                          ApplicationStage.ASSIGNED,
                          ApplicationStage.NOT_CONTACTED,
                          ApplicationStage.CONTACTED,
                          ApplicationStage.INTERESTED,
                          ApplicationStage.SCREENING,
                          ApplicationStage.SHORTLIST_RECOMMENDED,
                        ],
                      ],
                    },
                    1,
                    0,
                  ],
                },
              },
              shortlistedCount: {
                $sum: {
                  $cond: [
                    { $eq: ['$stage', ApplicationStage.SHORTLISTED] },
                    1,
                    0,
                  ],
                },
              },
              rejectedCount: {
                $sum: {
                  $cond: [{ $eq: ['$stage', ApplicationStage.REJECTED] }, 1, 0],
                },
              },
              joinedCount: {
                $sum: {
                  $cond: [{ $eq: ['$stage', ApplicationStage.JOINED] }, 1, 0],
                },
              },
            },
          },
        ])
        .exec(),
      this.applicationModel
        .aggregate<{ _id: Types.ObjectId; count: number }>([
          {
            $match: {
              jobId: { $in: jobIds },
              stage: ApplicationStage.JOINED,
              deletedAt: null,
            },
          },
          { $group: { _id: '$jobId', count: { $sum: 1 } } },
        ])
        .exec(),
    ]);

    const clientMap = new Map(clients.map((c) => [c._id.toString(), c]));
    const jobMap = new Map(jobs.map((j) => [j._id.toString(), j]));
    const progressMap = new Map(
      progressAgg.map((p) => [p._id.toString(), p.uniqueCandidateCount]),
    );
    const stageStatsMap = new Map(
      taskStageAgg.map((s) => [s._id.toString(), s]),
    );
    const jobJoinedMap = new Map(
      jobJoinedAgg.map((j) => [j._id.toString(), j.count]),
    );

    const userIdsToResolve: Types.ObjectId[] = [];
    for (const t of tasks) {
      if (t.createdBy) userIdsToResolve.push(t.createdBy);
      if (t.hrManagerId) userIdsToResolve.push(t.hrManagerId);
      for (const eid of t.assignedExecutiveIds ?? []) {
        userIdsToResolve.push(eid);
      }
      for (const att of t.attachments ?? []) {
        if (att.uploadedBy) userIdsToResolve.push(att.uploadedBy);
      }
      for (const ah of t.assignmentHistory ?? []) {
        if (ah.assignedBy) userIdsToResolve.push(ah.assignedBy);
      }
    }
    const userNamesMap =
      typeof this.scopeService.resolveUserDisplayNames === 'function'
        ? await this.scopeService.resolveUserDisplayNames(userIdsToResolve)
        : new Map<string, string>();

    const execProgressByTask = new Map<
      string,
      Array<{ executiveId: string; uniqueSubmissions: number }>
    >();
    for (const row of execBreakdowns) {
      const tid = row._id.taskId.toString();
      const eid = row._id.execId?.toString();
      if (!eid) continue;
      if (
        !scope.isSuperAdmin &&
        scope.level === 'EXECUTIVE' &&
        eid !== scope.actorId.toString()
      ) {
        continue;
      }
      const list = execProgressByTask.get(tid) ?? [];
      list.push({
        executiveId: eid,
        uniqueSubmissions: row.uniqueCandidateCount,
      });
      execProgressByTask.set(tid, list);
    }

    const canSeeInternalClientNotes =
      scope.isSuperAdmin || scope.level === 'MANAGER_TEAM';

    return tasks.map((t) => {
      const achievedCount = progressMap.get(t._id.toString()) ?? 0;
      const stageStats = stageStatsMap.get(t._id.toString());
      const client = clientMap.get(t.clientId.toString());
      const job = jobMap.get(t.jobId.toString());
      const jobJoinedCount = jobJoinedMap.get(t.jobId.toString()) ?? 0;

      const safeClient = client
        ? {
            id: client._id.toString(),
            _id: client._id.toString(),
            name: client.name ?? null,
            clientCode: client.clientCode,
            industry: client.industry ?? null,
            website: client.website ?? null,
            spocName: client.spocName ?? null,
            spocEmail: client.spocEmail ?? null,
            spocPhone: client.spocPhone ?? null,
            alternatePhone: client.alternatePhone ?? null,
            location: client.location ?? null,
            address: client.address ?? null,
            city: client.city ?? null,
            state: client.state ?? null,
            country: client.country ?? null,
            description: client.description ?? null,
            notes: client.notes ?? null,
            status: client.status,
            ...(canSeeInternalClientNotes
              ? { internalNotes: client.internalNotes ?? null }
              : {}),
          }
        : null;

      const safeJob = job
        ? {
            ...job,
            id: job._id.toString(),
            clientId: job.clientId.toString(),
            assignedHrManagerId: job.assignedHrManagerId.toString(),
            remainingOpenings: Math.max(
              0,
              (job.openingsCount ?? 0) - jobJoinedCount,
            ),
            candidatesJoined: jobJoinedCount,
            jdDocuments: (job.jdDocuments ?? []).map((doc) => ({
              versionNumber: doc.versionNumber,
              originalFileName: doc.originalFileName,
              mimeType: doc.mimeType,
              sizeBytes: doc.sizeBytes,
              uploadedBy: doc.uploadedBy.toString(),
              uploadedAt: doc.uploadedAt,
              isCurrent: doc.isCurrent,
            })),
          }
        : null;

      const latestAssignment =
        (t.assignmentHistory?.length ?? 0) > 0
          ? t.assignmentHistory[t.assignmentHistory.length - 1]
          : null;

      const sanitizedAttachments = (t.attachments ?? []).map((att) => ({
        attachmentId: att.attachmentId,
        originalFileName: att.originalFileName,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        description: att.description ?? null,
        uploadedBy: att.uploadedBy.toString(),
        uploadedByName: userNamesMap.get(att.uploadedBy.toString()) ?? null,
        uploadedAt: att.uploadedAt,
      }));

      return {
        ...t,
        id: t._id.toString(),
        clientId: t.clientId.toString(),
        jobId: t.jobId.toString(),
        hrManagerId: t.hrManagerId.toString(),
        hrManagerName: userNamesMap.get(t.hrManagerId.toString()) ?? null,
        createdByName: t.createdBy
          ? (userNamesMap.get(t.createdBy.toString()) ?? null)
          : null,
        assignedExecutiveIds: t.assignedExecutiveIds.map((id) => id.toString()),
        assignedExecutives: t.assignedExecutiveIds.map((id) => ({
          id: id.toString(),
          name: userNamesMap.get(id.toString()) ?? null,
        })),
        acceptedByExecutiveIds: t.acceptedByExecutiveIds.map((id) =>
          id.toString(),
        ),
        assignedAt:
          latestAssignment?.assignedAt ??
          (t as { createdAt?: Date }).createdAt ??
          null,
        clientName: client?.name ?? null,
        clientCode: client?.clientCode ?? null,
        client: safeClient,
        jobTitle: job?.title ?? null,
        jobCode: job?.jobCode ?? null,
        jobDetails: safeJob,
        job: safeJob,
        attachments: sanitizedAttachments,
        achievedCount,
        achievedUniqueCandidates: achievedCount,
        totalApplicationsCount: stageStats?.totalApplicationsCount ?? 0,
        progressBreakdown: {
          totalSubmitted: stageStats?.totalApplicationsCount ?? 0,
          uniqueCandidates: achievedCount,
          pendingReview: stageStats?.pendingReviewCount ?? 0,
          shortlisted: stageStats?.shortlistedCount ?? 0,
          rejected: stageStats?.rejectedCount ?? 0,
          joined: stageStats?.joinedCount ?? 0,
          jobOpenings: job?.openingsCount ?? 0,
          remainingOpenings: safeJob?.remainingOpenings ?? 0,
        },
        remainingCount: Math.max(0, t.candidateTarget - achievedCount),
        progressPercent: Math.min(
          100,
          Math.round((achievedCount / Math.max(1, t.candidateTarget)) * 100),
        ),
        executiveContributions: execProgressByTask.get(t._id.toString()) ?? [],
      };
    });
  }

  async getTaskDetail(taskId: Types.ObjectId, caller: AuthenticatedUser) {
    const scope = await this.scopeService.resolveScope(caller);
    const task = await this.taskModel
      .findOne({ _id: taskId, deletedAt: null })
      .lean()
      .exec();
    if (!task) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment task not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertTaskAccess(task, scope);

    const [enrichedTask] = await this.enrichTasks([task], scope);

    const appFilter: Record<string, unknown> = { taskId, deletedAt: null };
    if (!scope.isSuperAdmin && scope.level === 'EXECUTIVE') {
      appFilter.$or = [
        { assignedExecutiveId: scope.actorId },
        { createdBy: scope.actorId },
      ];
    }

    const apps = await this.applicationModel
      .find(appFilter)
      .sort({ submittedAt: -1, createdAt: -1 })
      .limit(200)
      .lean()
      .exec();

    const candidateIds = Array.from(
      new Set(apps.map((a) => a.candidateId.toString())),
    ).map((id) => new Types.ObjectId(id));

    const candidates =
      this.candidateModel && candidateIds.length > 0
        ? await this.candidateModel
            .find({ _id: { $in: candidateIds } })
            .lean()
            .exec()
        : [];
    const candMap = new Map(candidates.map((c) => [c._id.toString(), c]));

    const userIdsToResolve: Types.ObjectId[] = [];
    for (const a of apps) {
      if (a.createdBy) userIdsToResolve.push(a.createdBy);
      if (a.assignedExecutiveId) userIdsToResolve.push(a.assignedExecutiveId);
    }
    const userNamesMap =
      typeof this.scopeService.resolveUserDisplayNames === 'function'
        ? await this.scopeService.resolveUserDisplayNames(userIdsToResolve)
        : new Map<string, string>();

    const serializedApps = apps.map((app) => {
      const cand = candMap.get(app.candidateId.toString());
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

    return {
      task: enrichedTask,
      candidates: serializedApps,
    };
  }

  async uploadTaskAttachment(
    taskId: Types.ObjectId,
    file: Express.Multer.File,
    dto: UploadTaskAttachmentDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    if (!scope.isSuperAdmin && scope.level !== 'MANAGER_TEAM') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only HR Managers or Super Admin may upload task attachments',
        HttpStatus.FORBIDDEN,
      );
    }

    const existing = await this.taskModel
      .findOne({ _id: taskId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment task not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertTaskAccess(existing, scope);

    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Attachment file is required',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (file.size > MAX_RESUME_FILE_SIZE_BYTES) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Attachment file exceeds 10 MB size limit',
        HttpStatus.BAD_REQUEST,
      );
    }
    const sigCheck = validateFileContent(
      file.buffer,
      file.mimetype,
      ALLOWED_TASK_ATTACHMENT_MIME_TYPES,
      file.originalname,
    );
    if (!sigCheck.isValid) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        sigCheck.error ||
          'Only verified PDF, DOC, DOCX, PNG, or JPEG files are allowed',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (!this.storageService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Private S3 storage service is not configured',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    const verifiedMime = sigCheck.detectedMime || file.mimetype;
    const uploadRes = await this.storageService.uploadFile(
      { ...file, mimetype: verifiedMime },
      `hrms/recruitment/task-attachments/${taskId.toString()}`,
      [...ALLOWED_TASK_ATTACHMENT_MIME_TYPES],
      MAX_RESUME_FILE_SIZE_BYTES,
      getTrustedExtension(verifiedMime),
    );

    const attachmentId = randomUUID();
    const now = new Date();
    const nextAttachment = {
      attachmentId,
      storageKey: uploadRes.key,
      originalFileName: file.originalname,
      mimeType: verifiedMime,
      sizeBytes: file.buffer.length,
      description: dto?.description?.trim() || null,
      uploadedBy: scope.actorId,
      uploadedAt: now,
    };

    let updated: RecruitmentTaskDocument | RecruitmentTaskLean | null = null;
    try {
      updated = await this.taskModel
        .findOneAndUpdate(
          { _id: taskId, deletedAt: null },
          {
            $push: { attachments: nextAttachment },
            $set: { updatedBy: scope.actorId },
          },
          { returnDocument: 'after' },
        )
        .lean()
        .exec();
    } catch (dbErr) {
      await this.storageService
        .deleteFile?.(uploadRes.key)
        .catch(() => undefined);
      throw dbErr;
    }

    if (!updated) {
      await this.storageService
        .deleteFile?.(uploadRes.key)
        .catch(() => undefined);
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment task not found while saving attachment metadata',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_TASK_UPDATED,
      targetModel: AuditTargetModel.RECRUITMENT_TASK,
      targetId: taskId,
      actorId: scope.actorId,
      details: {
        subAction: 'ATTACHMENT_UPLOADED',
        attachmentId,
        fileName: file.originalname,
        sizeBytes: file.size,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    const enriched = await this.enrichTasks([updated], scope);
    return enriched[0];
  }

  async getTaskAttachmentDownloadUrl(
    taskId: Types.ObjectId,
    attachmentId: string,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const task = await this.taskModel
      .findOne({ _id: taskId, deletedAt: null })
      .lean()
      .exec();
    if (!task) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment task not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertTaskAccess(task, scope);

    const attachment = (task.attachments ?? []).find(
      (a) => a.attachmentId === attachmentId,
    );
    if (!attachment) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Task attachment not found',
        HttpStatus.NOT_FOUND,
      );
    }
    if (!this.storageService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Private S3 storage service is not configured',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    const downloadUrl = await this.storageService.getSignedDownloadUrl(
      attachment.storageKey,
      300,
      null,
      {
        originalFileName: attachment.originalFileName,
        disposition: 'attachment',
      },
    );

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_TASK_UPDATED,
      targetModel: AuditTargetModel.RECRUITMENT_TASK,
      targetId: taskId,
      actorId: scope.actorId,
      details: {
        subAction: 'ATTACHMENT_DOWNLOADED',
        attachmentId,
        fileName: attachment.originalFileName,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return {
      downloadUrl,
      expiresInSeconds: 300,
      attachmentId,
      originalFileName: attachment.originalFileName,
    };
  }

  async deleteTaskAttachment(
    taskId: Types.ObjectId,
    attachmentId: string,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    if (!scope.isSuperAdmin && scope.level !== 'MANAGER_TEAM') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only HR Managers or Super Admin may delete task attachments',
        HttpStatus.FORBIDDEN,
      );
    }

    const existing = await this.taskModel
      .findOne({ _id: taskId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment task not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertTaskAccess(existing, scope);

    const attachment = (existing.attachments ?? []).find(
      (a) => a.attachmentId === attachmentId,
    );
    if (!attachment) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Task attachment not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const updated = await this.taskModel
      .findOneAndUpdate(
        { _id: taskId, deletedAt: null },
        {
          $pull: { attachments: { attachmentId } },
          $set: { updatedBy: scope.actorId },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_TASK_UPDATED,
      targetModel: AuditTargetModel.RECRUITMENT_TASK,
      targetId: taskId,
      actorId: scope.actorId,
      details: {
        subAction: 'ATTACHMENT_DELETED',
        attachmentId,
        fileName: attachment.originalFileName,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    const enriched = await this.enrichTasks(
      [updated as RecruitmentTaskLean],
      scope,
    );
    return enriched[0];
  }

  async updateTask(
    taskId: Types.ObjectId,
    dto: UpdateRecruitmentTaskDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.taskModel
      .findOne({ _id: taskId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment task not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertTaskAccess(existing, scope);

    const updateSet: Record<string, unknown> = { updatedBy: scope.actorId };
    if (dto.title !== undefined) updateSet.title = dto.title;
    if (dto.description !== undefined) updateSet.description = dto.description;
    if (dto.candidateTarget !== undefined)
      updateSet.candidateTarget = dto.candidateTarget;
    if (dto.deadline !== undefined) updateSet.deadline = new Date(dto.deadline);
    if (dto.priority !== undefined) updateSet.priority = dto.priority;
    if (dto.instructions !== undefined)
      updateSet.instructions = dto.instructions;

    const updated = await this.taskModel
      .findOneAndUpdate(
        { _id: taskId, deletedAt: null },
        { $set: updateSet },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_TASK_UPDATED,
      targetModel: AuditTargetModel.RECRUITMENT_TASK,
      targetId: taskId,
      actorId: scope.actorId,
      details: { ...dto },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    for (const execId of existing.assignedExecutiveIds ?? []) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: execId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_TASK_ASSIGNED,
        title: `Recruitment Task Updated: ${existing.taskCode}`,
        message:
          dto.instructions?.trim() ||
          `${scope.actorName} updated task details (Target: ${dto.candidateTarget ?? existing.candidateTarget}).`,
        entityType: 'RecruitmentTask',
        entityId: taskId,
      });
    }

    const enriched = await this.enrichTasks(
      [updated as RecruitmentTaskLean],
      scope,
    );
    return enriched[0];
  }

  async assignTaskExecutives(
    taskId: Types.ObjectId,
    dto: AssignRecruitmentTaskDto,
    caller: AuthenticatedUser,
    isReassign: boolean,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.taskModel
      .findOne({ _id: taskId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment task not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertTaskAccess(existing, scope);

    const execIds = Array.from(new Set(dto.assignedExecutiveIds)).map(
      (id) => new Types.ObjectId(id),
    );
    for (const eid of execIds) {
      await this.scopeService.validateActiveUser(eid);
      if (!scope.isSuperAdmin) {
        this.scopeService.assertUserInTeamScope(eid, scope);
      }
    }

    const now = new Date();
    const nextStatus = isReassign
      ? RecruitmentTaskStatus.REASSIGNED
      : existing.status === RecruitmentTaskStatus.DRAFT && execIds.length > 0
        ? RecruitmentTaskStatus.ASSIGNED
        : existing.status;

    const updated = await this.taskModel
      .findOneAndUpdate(
        { _id: taskId, deletedAt: null },
        {
          $set: {
            assignedExecutiveIds: execIds,
            status: nextStatus,
            updatedBy: scope.actorId,
          },
          $push: {
            assignmentHistory: {
              fromExecutiveIds: existing.assignedExecutiveIds,
              toExecutiveIds: execIds,
              assignedBy: scope.actorId,
              assignedAt: now,
              reason:
                dto.reason ??
                (isReassign ? 'Task reassigned' : 'Task assigned'),
            },
            ...(nextStatus !== existing.status
              ? {
                  statusHistory: {
                    fromStatus: existing.status,
                    toStatus: nextStatus,
                    changedBy: scope.actorId,
                    changedAt: now,
                    reason: dto.reason ?? null,
                  },
                }
              : {}),
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_TASK_ASSIGNED,
      targetModel: AuditTargetModel.RECRUITMENT_TASK,
      targetId: taskId,
      actorId: scope.actorId,
      details: {
        isReassign,
        assignedExecutiveIds: execIds.map((id) => id.toString()),
        reason: dto.reason ?? null,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    for (const execId of execIds) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: execId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_TASK_ASSIGNED,
        title: `Recruitment Task ${isReassign ? 'Reassigned' : 'Assigned'}: ${existing.taskCode}`,
        message:
          `Target: ${existing.candidateTarget} candidates. ${dto.reason ?? ''}`.trim(),
        entityType: 'RecruitmentTask',
        entityId: taskId,
      });
    }

    const enriched = await this.enrichTasks(
      [updated as RecruitmentTaskLean],
      scope,
    );
    return enriched[0];
  }

  async changeTaskStatus(
    taskId: Types.ObjectId,
    dto: UpdateRecruitmentTaskStatusDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);
    const existing = await this.taskModel
      .findOne({ _id: taskId, deletedAt: null })
      .lean()
      .exec();
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment task not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertTaskAccess(existing, scope);

    if (
      scope.level === 'EXECUTIVE' &&
      (dto.status === RecruitmentTaskStatus.CANCELLED ||
        dto.status === RecruitmentTaskStatus.REASSIGNED)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Executives cannot cancel or reassign recruitment tasks',
        HttpStatus.FORBIDDEN,
      );
    }

    const allowedNext = RECRUITMENT_TASK_TRANSITIONS[existing.status] ?? [];
    if (dto.status !== existing.status && !allowedNext.includes(dto.status)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Invalid recruitment task status transition from ${existing.status} to ${dto.status}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    const updateOps: Record<string, unknown> = {
      $set: {
        status: dto.status,
        updatedBy: scope.actorId,
      },
      $push: {
        statusHistory: {
          fromStatus: existing.status,
          toStatus: dto.status,
          changedBy: scope.actorId,
          changedAt: now,
          reason: dto.reason ?? null,
        },
      },
    };

    if (dto.status === RecruitmentTaskStatus.ACCEPTED) {
      updateOps.$addToSet = { acceptedByExecutiveIds: scope.actorId };
    }

    const updated = await this.taskModel
      .findOneAndUpdate({ _id: taskId, deletedAt: null }, updateOps, {
        returnDocument: 'after',
      })
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_TASK_STATUS_CHANGED,
      targetModel: AuditTargetModel.RECRUITMENT_TASK,
      targetId: taskId,
      actorId: scope.actorId,
      details: {
        fromStatus: existing.status,
        toStatus: dto.status,
        reason: dto.reason ?? null,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    const statusLabel = dto.status.replace(/_/g, ' ');
    if (existing.hrManagerId && !existing.hrManagerId.equals(scope.actorId)) {
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: existing.hrManagerId,
        actorUserId: scope.actorId,
        category: NotificationCategory.RECRUITMENT_TASK_ASSIGNED,
        title: `Recruitment Task ${statusLabel}: ${existing.taskCode}`,
        message:
          dto.reason?.trim() ||
          `${scope.actorName} updated task status from ${existing.status.replace(/_/g, ' ')} to ${statusLabel}.`,
        entityType: 'RecruitmentTask',
        entityId: taskId,
      });
    }
    if (scope.level !== 'EXECUTIVE') {
      for (const execId of existing.assignedExecutiveIds ?? []) {
        await this.notificationsService?.notifyUserSafe({
          recipientUserId: execId,
          actorUserId: scope.actorId,
          category: NotificationCategory.RECRUITMENT_TASK_ASSIGNED,
          title: `Recruitment Task ${statusLabel}: ${existing.taskCode}`,
          message:
            dto.reason?.trim() ||
            `${scope.actorName} changed task status to ${statusLabel}.`,
          entityType: 'RecruitmentTask',
          entityId: taskId,
        });
      }
    }

    const enriched = await this.enrichTasks(
      [updated as RecruitmentTaskLean],
      scope,
    );
    return enriched[0];
  }
}
