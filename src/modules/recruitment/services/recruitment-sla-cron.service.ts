import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { randomUUID } from 'crypto';
import { RedisService } from '../../../common/redis/redis.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { CrmNotificationsService } from '../../dashboard/services/crm-notifications.service';
import { Role, RoleDocument } from '../../roles/schemas/role.schema';
import { SystemRole } from '../../roles/constants/role.constant';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { UserStatus } from '../../users/constants/user-status.constant';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';
import {
  CandidateFollowupStatus,
  InternalFollowupStatus,
  ManagerFollowupStatus,
} from '../constants/recruitment.constant';
import {
  InternalFollowupRequest,
  InternalFollowupRequestDocument,
} from '../schemas/internal-followup-request.schema';
import {
  ManagerFollowupAssignment,
  ManagerFollowupAssignmentDocument,
} from '../schemas/manager-followup-assignment.schema';
import {
  RecruitmentCandidateFollowup,
  RecruitmentCandidateFollowupDocument,
} from '../schemas/recruitment-candidate-followup.schema';
import {
  RecruitmentSettings,
  RecruitmentSettingsDocument,
} from '../schemas/recruitment-settings.schema';
import { RecruitmentScopeService } from './recruitment-scope.service';

export interface RecruitmentSlaScanResult {
  upcomingRemindersSent: number;
  overdueAlertsSent: number;
  slaEscalationsTriggered: number;
}

@Injectable()
export class RecruitmentSlaCronService {
  private readonly logger = new Logger(RecruitmentSlaCronService.name);
  private readonly lockKey = 'recruitment:sla-escalation-cron:lock';

  constructor(
    private readonly scopeService: RecruitmentScopeService,
    private readonly auditLogsService: AuditLogsService,
    @InjectModel(InternalFollowupRequest.name)
    private readonly internalFollowupModel: Model<InternalFollowupRequestDocument>,
    @InjectModel(ManagerFollowupAssignment.name)
    private readonly managerFollowupModel: Model<ManagerFollowupAssignmentDocument>,
    @InjectModel(RecruitmentCandidateFollowup.name)
    private readonly candidateFollowupModel: Model<RecruitmentCandidateFollowupDocument>,
    @InjectModel(RecruitmentSettings.name)
    private readonly settingsModel: Model<RecruitmentSettingsDocument>,
    @InjectModel(Role.name) private readonly roleModel: Model<RoleDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @Optional() private readonly redisService?: RedisService,
    @Optional()
    private readonly notificationsService?: CrmNotificationsService,
  ) {}

  @Cron('*/5 * * * *')
  async scheduledRun(): Promise<void> {
    if (this.redisService) {
      try {
        const acquired = await this.redisService
          .getClient()
          .set(this.lockKey, process.pid.toString(), 'EX', 240, 'NX');
        if (acquired !== 'OK') return;
      } catch {
        // Proceed safely with idempotency keys
      }
    }

    try {
      await this.runSlaScan();
    } catch (err) {
      this.logger.warn(
        `Recruitment SLA cron failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async resolveEscalationRecipient(
    currentManagerId: Types.ObjectId,
  ): Promise<Types.ObjectId | null> {
    const seniorManager =
      await this.scopeService.resolveManagerUserForExecutive(currentManagerId);
    if (seniorManager && !seniorManager.equals(currentManagerId)) {
      return seniorManager;
    }

    const adminRoles = await this.roleModel
      .find({
        key: { $in: [SystemRole.SUPER_ADMIN, SystemRole.ADMIN] },
        isActive: true,
      })
      .select('_id')
      .lean()
      .exec();
    if (adminRoles.length === 0) return null;

    const adminUser = await this.userModel
      .findOne({
        roleIds: { $in: adminRoles.map((r) => r._id) },
        status: UserStatus.ACTIVE,
        deletedAt: null,
        _id: { $ne: currentManagerId },
      })
      .select('_id')
      .lean()
      .exec();
    return adminUser?._id ?? null;
  }

  async runSlaScan(now = new Date()): Promise<RecruitmentSlaScanResult> {
    const settings = await this.settingsModel
      .findOne({ singletonKey: 'default' })
      .lean()
      .exec();
    const reminderMinutes = settings?.followupReminderMinutesBefore ?? 60;
    const escalationEnabled = settings?.escalationEnabled ?? true;
    const reminderCutoff = new Date(now.getTime() + reminderMinutes * 60_000);

    let upcomingRemindersSent = 0;
    let overdueAlertsSent = 0;
    let slaEscalationsTriggered = 0;

    const openInternalStatuses = [
      InternalFollowupStatus.NEW,
      InternalFollowupStatus.ACKNOWLEDGED,
      InternalFollowupStatus.IN_PROGRESS,
      InternalFollowupStatus.WAITING_FOR_CLIENT,
      InternalFollowupStatus.MORE_INFORMATION_REQUIRED,
      InternalFollowupStatus.REASSIGNED,
      InternalFollowupStatus.REOPENED,
    ];

    // 1. Upcoming reminders for Candidate Follow-ups
    const dueCandidateFollowups = await this.candidateFollowupModel
      .find({
        deletedAt: null,
        status: CandidateFollowupStatus.PENDING,
        reminderSentAt: null,
        scheduledAt: { $gte: now, $lte: reminderCutoff },
      })
      .limit(50)
      .lean()
      .exec();

    for (const cf of dueCandidateFollowups) {
      const dueStamp = new Date(cf.scheduledAt).getTime();
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: cf.ownerId,
        category: NotificationCategory.TASK_REMINDER,
        title: `Upcoming Candidate Follow-up (${cf.followupCode})`,
        message: cf.reason,
        entityType: 'RecruitmentApplication',
        entityId: cf.applicationId,
        idempotencyKey: `rec:cf:rem:${cf._id.toString()}:${dueStamp}`,
      });
      await this.candidateFollowupModel
        .updateOne({ _id: cf._id }, { $set: { reminderSentAt: now } })
        .exec();
      upcomingRemindersSent += 1;
    }

    // 2. Overdue Candidate Follow-ups
    const overdueCandidateFollowups = await this.candidateFollowupModel
      .find({
        deletedAt: null,
        status: CandidateFollowupStatus.PENDING,
        overdueAlertSentAt: null,
        scheduledAt: { $lt: now },
      })
      .limit(50)
      .lean()
      .exec();

    for (const cf of overdueCandidateFollowups) {
      const dueStamp = new Date(cf.scheduledAt).getTime();
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: cf.ownerId,
        category: NotificationCategory.RECRUITMENT_FOLLOWUP_OVERDUE,
        title: `Overdue Candidate Follow-up (${cf.followupCode})`,
        message: cf.reason,
        entityType: 'RecruitmentApplication',
        entityId: cf.applicationId,
        idempotencyKey: `rec:cf:ovd:${cf._id.toString()}:${dueStamp}`,
      });
      await this.candidateFollowupModel
        .updateOne({ _id: cf._id }, { $set: { overdueAlertSentAt: now } })
        .exec();
      overdueAlertsSent += 1;
    }

    // 3A. Upcoming Reminders for Manager-to-Executive Follow-up Assignments
    const openManagerStatuses = [
      ManagerFollowupStatus.ASSIGNED,
      ManagerFollowupStatus.ACCEPTED,
      ManagerFollowupStatus.IN_PROGRESS,
      ManagerFollowupStatus.ON_HOLD,
      ManagerFollowupStatus.REASSIGNED,
      ManagerFollowupStatus.REOPENED,
    ];
    const upcomingAssignments = await this.managerFollowupModel
      .find({
        deletedAt: null,
        status: { $in: openManagerStatuses },
        reminderSentAt: null,
        dueAt: { $gte: now, $lte: reminderCutoff },
      })
      .limit(50)
      .lean()
      .exec();

    for (const mfa of upcomingAssignments) {
      const dueStamp = new Date(mfa.dueAt).getTime();
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: mfa.assignedExecutiveId,
        category: NotificationCategory.RECRUITMENT_FOLLOWUP_ASSIGNED,
        title: `Upcoming Assigned Follow-up (${mfa.followupCode})`,
        message: mfa.instructions,
        entityType: 'ManagerFollowupAssignment',
        entityId: mfa._id,
        idempotencyKey: `rec:mfa:rem:${mfa._id.toString()}:${dueStamp}`,
      });
      await this.managerFollowupModel
        .updateOne({ _id: mfa._id }, { $set: { reminderSentAt: now } })
        .exec();
      upcomingRemindersSent += 1;
    }

    // 3B. Overdue & Escalated Manager-to-Executive Follow-up Assignments
    const overdueAssignments = await this.managerFollowupModel
      .find({
        deletedAt: null,
        status: { $in: openManagerStatuses },
        overdueAlertSentAt: null,
        dueAt: { $lt: now },
      })
      .limit(50)
      .lean()
      .exec();

    for (const mfa of overdueAssignments) {
      const dueStamp = new Date(mfa.dueAt).getTime();
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: mfa.assignedExecutiveId,
        category: NotificationCategory.RECRUITMENT_FOLLOWUP_OVERDUE,
        title: `Overdue Follow-up Task (${mfa.followupCode})`,
        message: mfa.instructions,
        entityType: 'ManagerFollowupAssignment',
        entityId: mfa._id,
        idempotencyKey: `rec:mfa:ovd:exec:${mfa._id.toString()}:${dueStamp}`,
      });
      await this.notificationsService?.notifyUserSafe({
        recipientUserId: mfa.assignedByManagerId,
        category: NotificationCategory.RECRUITMENT_FOLLOWUP_OVERDUE,
        title: `Assigned Follow-up Overdue (${mfa.followupCode})`,
        message: mfa.instructions,
        entityType: 'ManagerFollowupAssignment',
        entityId: mfa._id,
        idempotencyKey: `rec:mfa:ovd:mgr:${mfa._id.toString()}:${dueStamp}`,
      });
      await this.managerFollowupModel
        .updateOne(
          { _id: mfa._id },
          {
            $set: {
              overdueAlertSentAt: now,
              ...(escalationEnabled ? { escalatedAt: now } : {}),
            },
          },
        )
        .exec();
      overdueAlertsSent += 1;
    }

    // 4. Internal Executive-to-Manager SLA breach & Senior Escalation
    const overdueInternalRequests = await this.internalFollowupModel
      .find({
        deletedAt: null,
        status: { $in: openInternalStatuses },
        slaBreachedAt: null,
        slaDueAt: { $lt: now },
      })
      .limit(50)
      .lean()
      .exec();

    for (const ifr of overdueInternalRequests) {
      const slaStamp = new Date(ifr.slaDueAt).getTime();
      const escalationTarget = escalationEnabled
        ? await this.resolveEscalationRecipient(ifr.assignedHrManagerId)
        : null;

      await this.notificationsService?.notifyUserSafe({
        recipientUserId: ifr.assignedHrManagerId,
        category: NotificationCategory.RECRUITMENT_FOLLOWUP_OVERDUE,
        title: `Internal Request SLA Breach (${ifr.requestCode})`,
        message: ifr.requestMessage,
        entityType: 'InternalFollowupRequest',
        entityId: ifr._id,
        idempotencyKey: `rec:ifr:ovd:mgr:${ifr._id.toString()}:${slaStamp}`,
      });

      if (escalationTarget) {
        await this.notificationsService?.notifyUserSafe({
          recipientUserId: escalationTarget,
          category: NotificationCategory.RECRUITMENT_SLA_ESCALATION,
          title: `SLA Escalation: Internal Request ${ifr.requestCode}`,
          message: `Unanswered executive status request breached SLA: ${ifr.requestMessage}`,
          entityType: 'InternalFollowupRequest',
          entityId: ifr._id,
          idempotencyKey: `rec:ifr:esc:${ifr._id.toString()}:${slaStamp}`,
        });

        await this.auditLogsService.createAuditLog({
          action: AuditAction.RECRUITMENT_SLA_ESCALATED,
          targetModel: AuditTargetModel.RECRUITMENT_INTERNAL_FOLLOWUP,
          targetId: ifr._id,
          actorId: ifr.assignedHrManagerId,
          details: {
            requestCode: ifr.requestCode,
            escalatedToUserId: escalationTarget.toString(),
          },
          ipAddress: null,
          userAgent: null,
        });
        slaEscalationsTriggered += 1;
      }

      await this.internalFollowupModel
        .updateOne(
          { _id: ifr._id },
          {
            $set: {
              slaBreachedAt: now,
              ...(escalationTarget
                ? {
                    escalatedAt: now,
                    escalatedToUserId: escalationTarget,
                  }
                : {}),
            },
            ...(escalationTarget
              ? {
                  $push: {
                    history: {
                      entryId: randomUUID(),
                      actionType: 'ESCALATED',
                      actorId: escalationTarget,
                      actorName: 'SLA Escalation System',
                      actorRole: 'SYSTEM',
                      message: `Escalated due to SLA breach past ${ifr.slaDueAt.toISOString()}`,
                      isInternalNote: true,
                      statusFrom: ifr.status,
                      statusTo: ifr.status,
                      timestamp: now,
                    },
                  },
                }
              : {}),
          },
        )
        .exec();

      overdueAlertsSent += 1;
    }

    return {
      upcomingRemindersSent,
      overdueAlertsSent,
      slaEscalationsTriggered,
    };
  }
}
