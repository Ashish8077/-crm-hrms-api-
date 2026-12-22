import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuditTargetModel } from '../../audit-logs/constants/audit-log.constant';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import {
  ApplicationStage,
  CallOutcomeStatus,
  CandidateFollowupStatus,
  CandidateInterest,
  CandidateSource,
  InternalFollowupStatus,
  InterviewStatus,
  ManagerFollowupStatus,
  RecruitmentClientStatus,
  RecruitmentJobStatus,
  RecruitmentTaskStatus,
  ScreeningResult,
} from '../constants/recruitment.constant';
import { RecruitmentListQueryDto } from '../dto/recruitment-core.dto';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';
import {
  CandidateApplication,
  CandidateApplicationDocument,
} from '../schemas/candidate-application.schema';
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
} from '../schemas/recruitment-candidate-followup.schema';
import {
  RecruitmentClient,
  RecruitmentClientDocument,
} from '../schemas/recruitment-client.schema';
import {
  RecruitmentInterview,
  RecruitmentInterviewDocument,
} from '../schemas/recruitment-interview.schema';
import {
  RecruitmentJob,
  RecruitmentJobDocument,
} from '../schemas/recruitment-job.schema';
import {
  RecruitmentTask,
  RecruitmentTaskDocument,
} from '../schemas/recruitment-task.schema';
import { RecruitmentScopeService } from './recruitment-scope.service';

@Injectable()
export class RecruitmentReportsService {
  constructor(
    private readonly scopeService: RecruitmentScopeService,
    private readonly auditLogsService: AuditLogsService,
    @InjectModel(RecruitmentClient.name)
    private readonly clientModel: Model<RecruitmentClientDocument>,
    @InjectModel(RecruitmentJob.name)
    private readonly jobModel: Model<RecruitmentJobDocument>,
    @InjectModel(RecruitmentTask.name)
    private readonly taskModel: Model<RecruitmentTaskDocument>,
    @InjectModel(CandidateApplication.name)
    private readonly applicationModel: Model<CandidateApplicationDocument>,
    @InjectModel(RecruitmentCallAttempt.name)
    private readonly callAttemptModel: Model<RecruitmentCallAttemptDocument>,
    @InjectModel(RecruitmentInterview.name)
    private readonly interviewModel: Model<RecruitmentInterviewDocument>,
    @InjectModel(RecruitmentCandidateFollowup.name)
    private readonly candidateFollowupModel: Model<RecruitmentCandidateFollowupDocument>,
    @InjectModel(InternalFollowupRequest.name)
    private readonly internalFollowupModel: Model<InternalFollowupRequestDocument>,
    @InjectModel(ManagerFollowupAssignment.name)
    private readonly managerFollowupModel: Model<ManagerFollowupAssignmentDocument>,
  ) {}

  async getDashboardReport(caller: AuthenticatedUser) {
    const scope = await this.scopeService.resolveScope(caller);
    const now = new Date();

    const appScopeFilter: Record<string, unknown> = scope.isSuperAdmin
      ? { deletedAt: null }
      : scope.level === 'MANAGER_TEAM'
        ? {
            deletedAt: null,
            $or: [
              { assignedHrManagerId: { $in: scope.teamUserIds } },
              { assignedExecutiveId: { $in: scope.teamUserIds } },
              { createdBy: { $in: scope.teamUserIds } },
              { clientId: { $in: scope.authorizedClientIds } },
            ],
          }
        : {
            deletedAt: null,
            $or: [
              { assignedExecutiveId: scope.actorId },
              { createdBy: scope.actorId },
            ],
          };

    const clientFilter: Record<string, unknown> = scope.isSuperAdmin
      ? { deletedAt: null }
      : scope.level === 'MANAGER_TEAM'
        ? {
            deletedAt: null,
            $or: [
              { ownerHrManagerId: { $in: scope.teamUserIds } },
              { teamUserIds: { $in: scope.teamUserIds } },
              { createdBy: { $in: scope.teamUserIds } },
            ],
          }
        : { deletedAt: null, _id: { $in: scope.authorizedClientIds } };

    const jobFilter: Record<string, unknown> = scope.isSuperAdmin
      ? { deletedAt: null }
      : scope.level === 'MANAGER_TEAM'
        ? {
            deletedAt: null,
            $or: [
              { assignedHrManagerId: { $in: scope.teamUserIds } },
              { clientId: { $in: scope.authorizedClientIds } },
              { createdBy: { $in: scope.teamUserIds } },
            ],
          }
        : { deletedAt: null, assignedHrManagerId: scope.actorId };

    const taskFilter: Record<string, unknown> = scope.isSuperAdmin
      ? { deletedAt: null }
      : scope.level === 'MANAGER_TEAM'
        ? {
            deletedAt: null,
            $or: [
              { hrManagerId: { $in: scope.teamUserIds } },
              { assignedExecutiveIds: { $in: scope.teamUserIds } },
              { clientId: { $in: scope.authorizedClientIds } },
            ],
          }
        : { deletedAt: null, assignedExecutiveIds: scope.actorId };

    const ifrFilter: Record<string, unknown> = scope.isSuperAdmin
      ? { deletedAt: null }
      : scope.level === 'MANAGER_TEAM'
        ? {
            deletedAt: null,
            $or: [
              { assignedHrManagerId: { $in: scope.teamUserIds } },
              { requestedByExecutiveId: { $in: scope.teamUserIds } },
            ],
          }
        : { deletedAt: null, requestedByExecutiveId: scope.actorId };

    const mfaFilter: Record<string, unknown> = scope.isSuperAdmin
      ? { deletedAt: null }
      : scope.level === 'MANAGER_TEAM'
        ? {
            deletedAt: null,
            $or: [
              { assignedByManagerId: { $in: scope.teamUserIds } },
              { assignedExecutiveId: { $in: scope.teamUserIds } },
            ],
          }
        : { deletedAt: null, assignedExecutiveId: scope.actorId };

    const [
      totalClients,
      activeClients,
      activeJobs,
      allScopedJobs,
      allScopedClients,
      tasksByStatusAgg,
      activeTaskJobIds,
      scopedAppIds,
      uniqueCandidateCountAgg,
      appsBySourceAgg,
      appsByStageAgg,
      screeningsCompleted,
      interviewsCount,
      pendingCandidateFollowups,
      overdueCandidateFollowups,
      internalReqStatsAgg,
      avgInternalResponseAgg,
      managerFollowupStatsAgg,
      execActivityAgg,
      jobProgressAgg,
      clientSelectionAgg,
      upcomingInterviewsList,
      offersPendingList,
      execPipelineAgg,
    ] = await Promise.all([
      this.clientModel.countDocuments(clientFilter).exec(),
      this.clientModel
        .countDocuments({
          ...clientFilter,
          status: RecruitmentClientStatus.ACTIVE,
        })
        .exec(),
      this.jobModel
        .countDocuments({
          ...jobFilter,
          status: {
            $in: [RecruitmentJobStatus.OPEN, RecruitmentJobStatus.ACTIVE],
          },
        })
        .exec(),
      this.jobModel
        .find(jobFilter)
        .select(
          '_id jobCode title clientId openingsCount status priority expectedCompletionDate hiringStartDate location',
        )
        .lean()
        .exec(),
      this.clientModel
        .find(clientFilter)
        .select('_id clientCode name industry spocName status')
        .lean()
        .exec(),
      this.taskModel
        .aggregate<{ _id: string; count: number }>([
          { $match: taskFilter },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ])
        .exec(),
      this.taskModel
        .distinct('jobId', {
          ...taskFilter,
          status: {
            $nin: [
              RecruitmentTaskStatus.CANCELLED,
              RecruitmentTaskStatus.COMPLETED,
            ],
          },
          assignedExecutiveIds: { $exists: true, $ne: [] },
        })
        .exec(),
      this.applicationModel.distinct('_id', appScopeFilter).exec(),
      this.applicationModel
        .aggregate<{ count: number }>([
          { $match: appScopeFilter },
          { $group: { _id: '$candidateId' } },
          { $count: 'count' },
        ])
        .exec(),
      this.applicationModel
        .aggregate<{ _id: string; count: number }>([
          { $match: appScopeFilter },
          { $group: { _id: '$source', count: { $sum: 1 } } },
        ])
        .exec(),
      this.applicationModel
        .aggregate<{ _id: string; count: number }>([
          { $match: appScopeFilter },
          { $group: { _id: '$stage', count: { $sum: 1 } } },
        ])
        .exec(),
      this.applicationModel
        .countDocuments({
          ...appScopeFilter,
          'screening.screeningResult': { $ne: ScreeningResult.PENDING },
        })
        .exec(),
      this.interviewModel
        .countDocuments({
          deletedAt: null,
          ...(scope.isSuperAdmin
            ? {}
            : {
                applicationId: {
                  $in: await this.applicationModel
                    .distinct('_id', appScopeFilter)
                    .exec(),
                },
              }),
        })
        .exec(),
      this.candidateFollowupModel
        .countDocuments({
          deletedAt: null,
          status: CandidateFollowupStatus.PENDING,
          ...(scope.isSuperAdmin
            ? {}
            : {
                ownerId:
                  scope.level === 'MANAGER_TEAM'
                    ? { $in: scope.teamUserIds }
                    : scope.actorId,
              }),
        })
        .exec(),
      this.candidateFollowupModel
        .countDocuments({
          deletedAt: null,
          status: CandidateFollowupStatus.PENDING,
          scheduledAt: { $lt: now },
          ...(scope.isSuperAdmin
            ? {}
            : {
                ownerId:
                  scope.level === 'MANAGER_TEAM'
                    ? { $in: scope.teamUserIds }
                    : scope.actorId,
              }),
        })
        .exec(),
      this.internalFollowupModel
        .aggregate<{
          _id: { status: string; breached: boolean };
          count: number;
        }>([
          { $match: ifrFilter },
          {
            $group: {
              _id: {
                status: '$status',
                breached: { $ne: ['$slaBreachedAt', null] },
              },
              count: { $sum: 1 },
            },
          },
        ])
        .exec(),
      this.internalFollowupModel
        .aggregate<{ avgMs: number }>([
          { $match: { ...ifrFilter, respondedAt: { $ne: null } } },
          {
            $project: {
              diffMs: { $subtract: ['$respondedAt', '$submittedAt'] },
            },
          },
          { $group: { _id: null, avgMs: { $avg: '$diffMs' } } },
        ])
        .exec(),
      this.managerFollowupModel
        .aggregate<{ _id: string; count: number }>([
          { $match: mfaFilter },
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ])
        .exec(),
      this.callAttemptModel
        .aggregate<{
          _id: { executiveId: Types.ObjectId; callStatus: string };
          count: number;
        }>([
          {
            $match: scope.isSuperAdmin
              ? {}
              : {
                  executiveId:
                    scope.level === 'MANAGER_TEAM'
                      ? { $in: scope.teamUserIds }
                      : scope.actorId,
                },
          },
          {
            $group: {
              _id: { executiveId: '$executiveId', callStatus: '$callStatus' },
              count: { $sum: 1 },
            },
          },
        ])
        .exec(),
      this.applicationModel
        .aggregate<{
          _id: { jobId: Types.ObjectId; stage: string };
          count: number;
        }>([
          { $match: appScopeFilter },
          {
            $group: {
              _id: { jobId: '$jobId', stage: '$stage' },
              count: { $sum: 1 },
            },
          },
        ])
        .exec(),
      this.applicationModel
        .aggregate<{
          _id: { clientId: Types.ObjectId; stage: string };
          count: number;
        }>([
          { $match: appScopeFilter },
          {
            $group: {
              _id: { clientId: '$clientId', stage: '$stage' },
              count: { $sum: 1 },
            },
          },
        ])
        .exec(),
      this.interviewModel
        .find({
          deletedAt: null,
          status: {
            $in: [InterviewStatus.SCHEDULED, InterviewStatus.RESCHEDULED],
          },
          scheduledAt: {
            $gte: now,
            $lte: new Date(now.getTime() + 14 * 86_400_000),
          },
        })
        .sort({ scheduledAt: 1 })
        .limit(20)
        .select(
          '_id interviewCode applicationId clientId jobId round mode scheduledAt interviewerName status',
        )
        .lean()
        .exec(),
      this.applicationModel
        .find({
          ...appScopeFilter,
          stage: {
            $in: [
              ApplicationStage.OFFER_RELEASED,
              ApplicationStage.OFFER_ACCEPTED,
            ],
          },
        })
        .sort({ updatedAt: -1 })
        .limit(20)
        .select(
          '_id applicationCode candidateId clientId jobId stage assignedExecutiveId offerDetails',
        )
        .lean()
        .exec(),
      this.applicationModel
        .aggregate<{
          _id: Types.ObjectId | null;
          totalApplications: number;
          uniqueCandidates: Types.ObjectId[];
          interviewed: number;
          selected: number;
          joined: number;
        }>([
          {
            $match: {
              ...appScopeFilter,
              assignedExecutiveId: { $ne: null },
            },
          },
          {
            $group: {
              _id: '$assignedExecutiveId',
              totalApplications: { $sum: 1 },
              uniqueCandidates: { $addToSet: '$candidateId' },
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
              selected: {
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
              joined: {
                $sum: {
                  $cond: [{ $eq: ['$stage', ApplicationStage.JOINED] }, 1, 0],
                },
              },
            },
          },
        ])
        .exec(),
    ]);

    const callFilter = scope.isSuperAdmin
      ? {}
      : {
          executiveId:
            scope.level === 'MANAGER_TEAM'
              ? { $in: scope.teamUserIds }
              : scope.actorId,
        };
    const [callsByOutcomeAgg, interestedApplications] = await Promise.all([
      this.callAttemptModel
        .aggregate<{ _id: string; count: number }>([
          { $match: callFilter },
          { $group: { _id: '$callStatus', count: { $sum: 1 } } },
        ])
        .exec(),
      this.applicationModel
        .countDocuments({
          ...appScopeFilter,
          candidateInterest: CandidateInterest.INTERESTED,
        })
        .exec(),
    ]);

    const stageMap = new Map(appsByStageAgg.map((s) => [s._id, s.count]));
    const sourceMap = new Map(appsBySourceAgg.map((s) => [s._id, s.count]));
    const callMap = new Map(callsByOutcomeAgg.map((c) => [c._id, c.count]));
    const mfaMap = new Map(
      managerFollowupStatsAgg.map((m) => [m._id, m.count]),
    );

    const openInternalStatuses: InternalFollowupStatus[] = [
      InternalFollowupStatus.NEW,
      InternalFollowupStatus.ACKNOWLEDGED,
      InternalFollowupStatus.IN_PROGRESS,
      InternalFollowupStatus.WAITING_FOR_CLIENT,
      InternalFollowupStatus.MORE_INFORMATION_REQUIRED,
      InternalFollowupStatus.REASSIGNED,
      InternalFollowupStatus.REOPENED,
    ];
    const openInternalSet = new Set<string>(openInternalStatuses);
    let pendingInternalRequests = 0;
    let totalInternalRequests = 0;
    let slaBreachedRequests = 0;
    for (const row of internalReqStatsAgg) {
      totalInternalRequests += row.count;
      if (openInternalSet.has(row._id.status)) {
        pendingInternalRequests += row.count;
      }
      if (row._id.breached) {
        slaBreachedRequests += row.count;
      }
    }

    const overdueManagerResponses = await this.internalFollowupModel
      .countDocuments({
        ...ifrFilter,
        status: { $in: openInternalStatuses },
        slaDueAt: { $lt: now },
      })
      .exec();

    const slaCompliancePercent =
      totalInternalRequests === 0
        ? 100
        : Math.round(
            ((totalInternalRequests - slaBreachedRequests) /
              totalInternalRequests) *
              100,
          );

    const avgMs = avgInternalResponseAgg[0]?.avgMs ?? 0;
    const avgInternalResponseHours =
      avgMs > 0 ? Math.round((avgMs / 3_600_000) * 10) / 10 : 0;

    // Build accurate Job Profile-wise & Client-wise hiring analytics
    const clientNameMap = new Map(
      allScopedClients.map((c) => [c._id.toString(), c]),
    );
    const activeTaskJobIdSet = new Set(
      activeTaskJobIds.map((id) => id.toString()),
    );
    const scopedAppIdSet = new Set(scopedAppIds.map((id) => id.toString()));

    const jobStageCounts = new Map<string, Map<string, number>>();
    for (const row of jobProgressAgg) {
      const jid = row._id.jobId.toString();
      const map = jobStageCounts.get(jid) ?? new Map<string, number>();
      map.set(row._id.stage, row.count);
      jobStageCounts.set(jid, map);
    }

    const activeJobStatusSet = new Set<RecruitmentJobStatus>([
      RecruitmentJobStatus.OPEN,
      RecruitmentJobStatus.ACTIVE,
    ]);
    const upcomingWindowEnd = new Date(now.getTime() + 14 * 86_400_000);

    let totalOpenings = 0;
    let totalRemainingOpenings = 0;
    let overdueRequirementsCount = 0;
    const jobHiringProgress = allScopedJobs.map((j) => {
      const jid = j._id.toString();
      const sMap = jobStageCounts.get(jid) ?? new Map<string, number>();
      const openings = j.openingsCount ?? 0;
      const submitted = Array.from(sMap.values()).reduce((a, b) => a + b, 0);
      const inScreening = sMap.get(ApplicationStage.SCREENING) ?? 0;
      const shortlisted = sMap.get(ApplicationStage.SHORTLISTED) ?? 0;
      const interviewed =
        (sMap.get(ApplicationStage.INTERVIEW_SCHEDULED) ?? 0) +
        (sMap.get(ApplicationStage.INTERVIEW_COMPLETED) ?? 0) +
        (sMap.get(ApplicationStage.SELECTED) ?? 0) +
        (sMap.get(ApplicationStage.OFFER_RELEASED) ?? 0) +
        (sMap.get(ApplicationStage.OFFER_ACCEPTED) ?? 0) +
        (sMap.get(ApplicationStage.JOINED) ?? 0);
      const selected =
        (sMap.get(ApplicationStage.SELECTED) ?? 0) +
        (sMap.get(ApplicationStage.OFFER_RELEASED) ?? 0) +
        (sMap.get(ApplicationStage.OFFER_ACCEPTED) ?? 0) +
        (sMap.get(ApplicationStage.JOINED) ?? 0);
      const offered =
        (sMap.get(ApplicationStage.OFFER_RELEASED) ?? 0) +
        (sMap.get(ApplicationStage.OFFER_ACCEPTED) ?? 0);
      const joined = sMap.get(ApplicationStage.JOINED) ?? 0;
      const remainingOpenings = Math.max(0, openings - joined);

      if (activeJobStatusSet.has(j.status)) {
        totalOpenings += openings;
        totalRemainingOpenings += remainingOpenings;
      }
      const isOverdue = Boolean(
        activeJobStatusSet.has(j.status) &&
        j.expectedCompletionDate &&
        new Date(j.expectedCompletionDate) < now &&
        remainingOpenings > 0,
      );
      if (isOverdue) overdueRequirementsCount += 1;

      const clientDoc = clientNameMap.get(j.clientId.toString());
      return {
        jobId: jid,
        jobCode: j.jobCode,
        title: j.title ?? null,
        clientId: j.clientId.toString(),
        clientName: clientDoc?.name ?? null,
        status: j.status,
        priority: j.priority,
        location: j.location ?? null,
        openingsCount: j.openingsCount ?? null,
        candidatesSubmitted: submitted,
        inScreening,
        shortlisted,
        interviewed,
        selected,
        offered,
        joined,
        remainingOpenings,
        expectedCompletionDate: j.expectedCompletionDate ?? null,
        isOverdue,
        hasAssignedTask: activeTaskJobIdSet.has(jid),
      };
    });

    const clientHiringMap = new Map<
      string,
      {
        clientId: string;
        clientCode: string;
        clientName: string | null;
        industry: string | null;
        contactPerson: string | null;
        status: string;
        profilesCount: number;
        totalOpenings: number;
        candidatesSubmitted: number;
        interviewedCount: number;
        selectedCount: number;
        joinedCount: number;
        remainingOpenings: number;
      }
    >();

    for (const c of allScopedClients) {
      clientHiringMap.set(c._id.toString(), {
        clientId: c._id.toString(),
        clientCode: c.clientCode,
        clientName: c.name ?? null,
        industry: c.industry ?? null,
        contactPerson: c.spocName ?? null,
        status: c.status,
        profilesCount: 0,
        totalOpenings: 0,
        candidatesSubmitted: 0,
        interviewedCount: 0,
        selectedCount: 0,
        joinedCount: 0,
        remainingOpenings: 0,
      });
    }

    for (const jp of jobHiringProgress) {
      const entry = clientHiringMap.get(jp.clientId);
      if (!entry) continue;
      entry.profilesCount += 1;
      entry.totalOpenings += jp.openingsCount ?? 0;
      entry.candidatesSubmitted += jp.candidatesSubmitted;
      entry.interviewedCount += jp.interviewed;
      entry.selectedCount += jp.selected;
      entry.joinedCount += jp.joined;
      if (activeJobStatusSet.has(jp.status)) {
        entry.remainingOpenings += jp.remainingOpenings;
      }
    }

    const clientHiringProgress = Array.from(clientHiringMap.values());

    const execCallCounts = new Map<string, number>();
    for (const e of execActivityAgg) {
      const eid = e._id.executiveId.toString();
      execCallCounts.set(eid, (execCallCounts.get(eid) ?? 0) + e.count);
    }
    const execPipeMap = new Map(
      execPipelineAgg.filter((r) => r._id).map((r) => [r._id!.toString(), r]),
    );
    const allExecIds = Array.from(
      new Set([...execCallCounts.keys(), ...execPipeMap.keys()]),
    );
    const executivePerformance = allExecIds.map((eid) => {
      const p = execPipeMap.get(eid);
      return {
        executiveId: eid,
        uniqueCandidates: p?.uniqueCandidates?.length ?? 0,
        totalApplications: p?.totalApplications ?? 0,
        callsSubmitted: execCallCounts.get(eid) ?? 0,
        interviewed: p?.interviewed ?? 0,
        selected: p?.selected ?? 0,
        joined: p?.joined ?? 0,
      };
    });

    const totalJoined = stageMap.get(ApplicationStage.JOINED) ?? 0;
    const candidatesSelectedTotal =
      (stageMap.get(ApplicationStage.SELECTED) ?? 0) +
      (stageMap.get(ApplicationStage.OFFER_RELEASED) ?? 0) +
      (stageMap.get(ApplicationStage.OFFER_ACCEPTED) ?? 0) +
      totalJoined;

    return {
      overview: {
        totalClients,
        activeClients,
        activeJobs,
        totalJobProfiles: allScopedJobs.length,
        totalOpenings,
        totalUniqueCandidates: uniqueCandidateCountAgg[0]?.count ?? 0,
        totalApplications: scopedAppIds.length,
        candidatesSubmitted: scopedAppIds.length,
        managerUploadCount: sourceMap.get(CandidateSource.MANAGER_UPLOAD) ?? 0,
        executiveSourcedCount:
          sourceMap.get(CandidateSource.EXECUTIVE_SOURCED) ?? 0,
        successfulCallSubmissions: Array.from(callMap.values()).reduce(
          (a, b) => a + b,
          0,
        ),
        callsConnected: callMap.get(CallOutcomeStatus.CONNECTED) ?? 0,
        callsNoAnswer: callMap.get(CallOutcomeStatus.NO_ANSWER) ?? 0,
        callsNotInterested: callMap.get(CallOutcomeStatus.NOT_INTERESTED) ?? 0,
        interestedCandidates: interestedApplications,
        candidatesInScreening: stageMap.get(ApplicationStage.SCREENING) ?? 0,
        screeningCompleted: screeningsCompleted,
        shortlisted: stageMap.get(ApplicationStage.SHORTLISTED) ?? 0,
        candidatesShortlisted: stageMap.get(ApplicationStage.SHORTLISTED) ?? 0,
        interviewsTotal: interviewsCount,
        interviewsScheduled:
          stageMap.get(ApplicationStage.INTERVIEW_SCHEDULED) ?? 0,
        selected: candidatesSelectedTotal,
        selectedCandidates: candidatesSelectedTotal,
        offersReleased:
          (stageMap.get(ApplicationStage.OFFER_RELEASED) ?? 0) +
          (stageMap.get(ApplicationStage.OFFER_ACCEPTED) ?? 0),
        joined: totalJoined,
        candidatesJoined: totalJoined,
        remainingOpenings: totalRemainingOpenings,
        overdueRequirements: overdueRequirementsCount,
        pendingCandidateFollowups,
        overdueCandidateFollowups,
        pendingInternalRequests,
        overdueManagerResponses,
        managerFollowupAssignmentsOpen:
          (mfaMap.get(ManagerFollowupStatus.ASSIGNED) ?? 0) +
          (mfaMap.get(ManagerFollowupStatus.ACCEPTED) ?? 0) +
          (mfaMap.get(ManagerFollowupStatus.IN_PROGRESS) ?? 0) +
          (mfaMap.get(ManagerFollowupStatus.REOPENED) ?? 0),
        managerFollowupAssignmentsCompleted:
          mfaMap.get(ManagerFollowupStatus.COMPLETED) ?? 0,
        avgInternalResponseHours,
        slaCompliancePercent,
      },
      clientHiringProgress,
      jobHiringProgress,
      upcomingDeadlines: jobHiringProgress.filter(
        (j) =>
          activeJobStatusSet.has(j.status) &&
          j.expectedCompletionDate &&
          new Date(j.expectedCompletionDate) >= now &&
          new Date(j.expectedCompletionDate) <= upcomingWindowEnd,
      ),
      overdueJobRequirements: jobHiringProgress.filter((j) => j.isOverdue),
      unassignedJobProfiles: jobHiringProgress.filter(
        (j) => activeJobStatusSet.has(j.status) && !j.hasAssignedTask,
      ),
      profilesWithoutSubmissions: jobHiringProgress.filter(
        (j) => activeJobStatusSet.has(j.status) && j.candidatesSubmitted === 0,
      ),
      upcomingInterviews: upcomingInterviewsList
        .filter(
          (iv) =>
            scope.isSuperAdmin ||
            scopedAppIdSet.has(iv.applicationId.toString()),
        )
        .map((iv) => ({
          id: iv._id.toString(),
          interviewCode: iv.interviewCode,
          applicationId: iv.applicationId.toString(),
          clientId: iv.clientId.toString(),
          jobId: iv.jobId.toString(),
          round: iv.round,
          mode: iv.mode,
          scheduledAt: iv.scheduledAt,
          interviewerName: iv.interviewerName ?? null,
          status: iv.status,
        })),
      offersPendingJoining: offersPendingList.map((a) => ({
        id: a._id.toString(),
        applicationCode: a.applicationCode,
        candidateId: a.candidateId.toString(),
        clientId: a.clientId.toString(),
        jobId: a.jobId.toString(),
        stage: a.stage,
        offerDetails: a.offerDetails ?? null,
      })),
      executivePerformance,
      tasksByStatus: tasksByStatusAgg.map((t) => ({
        status: t._id,
        count: t.count,
      })),
      executiveActivity: execActivityAgg.map((e) => ({
        executiveId: e._id.executiveId.toString(),
        callStatus: e._id.callStatus,
        count: e.count,
      })),
      jobWiseProgress: jobProgressAgg.map((j) => ({
        jobId: j._id.jobId.toString(),
        stage: j._id.stage,
        count: j.count,
      })),
      clientWiseSelection: clientSelectionAgg.map((c) => ({
        clientId: c._id.clientId.toString(),
        stage: c._id.stage,
        count: c.count,
      })),
    };
  }

  async listClientHiringProgress(
    query: RecruitmentListQueryDto,
    caller: AuthenticatedUser,
  ) {
    const report = await this.getDashboardReport(caller);
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    let rows = report.clientHiringProgress;

    if (query.status) {
      rows = rows.filter((r) => r.status === query.status);
    }
    if (query.search?.trim()) {
      const q = query.search.trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          (r.clientName ?? '').toLowerCase().includes(q) ||
          r.clientCode.toLowerCase().includes(q) ||
          (r.industry ?? '').toLowerCase().includes(q) ||
          (r.contactPerson ?? '').toLowerCase().includes(q),
      );
    }

    const total = rows.length;
    const paged = rows.slice((page - 1) * limit, page * limit);
    return {
      data: paged,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async getActivityTimeline(caller: AuthenticatedUser, limit = 50) {
    const scope = await this.scopeService.resolveScope(caller);
    const recruitmentModels = [
      AuditTargetModel.RECRUITMENT_CLIENT,
      AuditTargetModel.RECRUITMENT_JOB,
      AuditTargetModel.RECRUITMENT_TASK,
      AuditTargetModel.RECRUITMENT_CANDIDATE,
      AuditTargetModel.RECRUITMENT_APPLICATION,
      AuditTargetModel.RECRUITMENT_CANDIDATE_NOTE,
      AuditTargetModel.RECRUITMENT_CALL_ATTEMPT,
      AuditTargetModel.RECRUITMENT_INTERVIEW,
      AuditTargetModel.RECRUITMENT_CANDIDATE_FOLLOWUP,
      AuditTargetModel.RECRUITMENT_INTERNAL_FOLLOWUP,
      AuditTargetModel.RECRUITMENT_FOLLOWUP_ASSIGNMENT,
      AuditTargetModel.RECRUITMENT_IMPORT_BATCH,
      AuditTargetModel.RECRUITMENT_SETTINGS,
    ];

    const res = await this.auditLogsService.listLogs({
      page: 1,
      limit: Math.min(100, Math.max(1, limit)),
      targetModels: recruitmentModels,
      ...(scope.isSuperAdmin
        ? {}
        : scope.level === 'EXECUTIVE'
          ? { actorId: scope.actorId }
          : {}),
    });

    const filtered = res.data.filter((entry) => {
      const targetModel = entry.targetModel ?? '';
      if (!recruitmentModels.includes(targetModel as AuditTargetModel)) {
        return false;
      }
      if (scope.isSuperAdmin) return true;
      const actorStr = entry.actorId ? entry.actorId.toString() : '';
      return scope.teamUserIdStrings.has(actorStr);
    });

    return filtered;
  }
}
