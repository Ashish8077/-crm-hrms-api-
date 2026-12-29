import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { UserStatus } from '../../users/constants/user-status.constant';
import { Role, RoleDocument } from '../../roles/schemas/role.schema';
import {
  Permission,
  PermissionDocument,
} from '../../permissions/schemas/permission.schema';
import {
  Employee,
  EmployeeDocument,
} from '../../employees/schemas/employee.schema';
import { ActiveEmploymentStatuses } from '../../employees/constants/employee.constant';
import {
  ActivityNotification,
  ActivityNotificationDocument,
  NotificationCategory,
  NotificationChannel,
  NotificationDeliveryStatus,
} from '../../tasks/schemas/activity-notification.schema';
import {
  NotificationPreference,
  NotificationPreferenceDocument,
} from '../../tasks/schemas/notification-preference.schema';

export interface CrmNotifyParams {
  recipientUserId: Types.ObjectId | string | null | undefined;
  actorUserId?: Types.ObjectId | string | null;
  category: NotificationCategory;
  title: string;
  message: string;
  entityType?: string | null;
  entityId?: Types.ObjectId | string | null;
  idempotencyKey?: string;
}

const ASSIGNMENT_CATEGORIES: ReadonlySet<NotificationCategory> = new Set([
  NotificationCategory.TASK_ASSIGNED,
  NotificationCategory.LEAD_ASSIGNED,
  NotificationCategory.LEAD_TRANSFERRED,
  NotificationCategory.RECRUITMENT_TASK_ASSIGNED,
  NotificationCategory.RECRUITMENT_APPLICATION_ASSIGNED,
  NotificationCategory.RECRUITMENT_FOLLOWUP_ASSIGNED,
]);

@Injectable()
export class CrmNotificationsService {
  private readonly logger = new Logger(CrmNotificationsService.name);

  constructor(
    @InjectModel(ActivityNotification.name)
    private readonly notificationModel: Model<ActivityNotificationDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @Optional()
    @InjectModel(NotificationPreference.name)
    private readonly prefModel?: Model<NotificationPreferenceDocument>,
    @Optional()
    @InjectModel(Role.name)
    private readonly roleModel?: Model<RoleDocument>,
    @Optional()
    @InjectModel(Permission.name)
    private readonly permissionModel?: Model<PermissionDocument>,
    @Optional()
    @InjectModel(Employee.name)
    private readonly employeeModel?: Model<EmployeeDocument>,
  ) {}

  async notifyUserSafe(params: CrmNotifyParams): Promise<void> {
    try {
      if (!params.recipientUserId) return;
      const recipientStr = params.recipientUserId.toString();
      if (!Types.ObjectId.isValid(recipientStr)) return;

      const actorStr = params.actorUserId
        ? params.actorUserId.toString()
        : null;
      if (actorStr && actorStr === recipientStr) {
        return;
      }

      const recipientObjectId = new Types.ObjectId(recipientStr);
      const activeUser = await this.userModel
        .findOne({
          _id: recipientObjectId,
          status: UserStatus.ACTIVE,
          deletedAt: null,
        })
        .select('_id')
        .lean()
        .exec();
      if (!activeUser) return;

      if (this.prefModel) {
        const pref = await this.prefModel
          .findOne({ userId: recipientObjectId })
          .lean()
          .exec();
        if (pref) {
          if (pref.inAppEnabled === false) return;
          if (
            ASSIGNMENT_CATEGORIES.has(params.category) &&
            pref.assignmentAlertsEnabled === false
          ) {
            return;
          }
        }
      }

      const entityObjectId =
        params.entityId && Types.ObjectId.isValid(params.entityId.toString())
          ? new Types.ObjectId(params.entityId.toString())
          : null;

      await this.notificationModel.create({
        userId: recipientObjectId,
        category: params.category,
        channel: NotificationChannel.IN_APP,
        status: NotificationDeliveryStatus.DELIVERED,
        title: params.title,
        message: params.message,
        entityType: params.entityType ?? null,
        entityId: entityObjectId,
        scheduledFor: new Date(),
        deliveredAt: new Date(),
        ...(params.idempotencyKey
          ? { idempotencyKey: params.idempotencyKey }
          : {}),
      });
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? (err as { code?: number }).code
          : undefined;
      if (code === 11000) return;
      this.logger.warn(
        `CRM notification dispatch skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async notifyManyUsersSafe(
    recipientUserIds: readonly (Types.ObjectId | string | null | undefined)[],
    params: Omit<CrmNotifyParams, 'recipientUserId'>,
  ): Promise<void> {
    const seen = new Set<string>();
    for (const rawId of recipientUserIds) {
      if (!rawId) continue;
      const uid = rawId.toString();
      if (!Types.ObjectId.isValid(uid) || seen.has(uid)) continue;
      seen.add(uid);
      await this.notifyUserSafe({
        ...params,
        recipientUserId: new Types.ObjectId(uid),
        idempotencyKey: params.idempotencyKey
          ? `${params.idempotencyKey}:${uid}`
          : undefined,
      });
    }
  }

  async resolveEmployeeUserIds(
    employeeIds: readonly (Types.ObjectId | string | null | undefined)[],
  ): Promise<Map<string, Types.ObjectId>> {
    const result = new Map<string, Types.ObjectId>();
    if (!this.employeeModel) return result;
    const validIds = Array.from(
      new Set(
        employeeIds
          .filter((id): id is Types.ObjectId | string => Boolean(id))
          .map((id) => id.toString())
          .filter((id) => Types.ObjectId.isValid(id)),
      ),
    ).map((id) => new Types.ObjectId(id));
    if (validIds.length === 0) return result;

    try {
      const emps = await this.employeeModel
        .find({
          _id: { $in: validIds },
          employmentStatus: { $in: ActiveEmploymentStatuses },
          deletedAt: null,
        })
        .select('_id userId')
        .lean()
        .exec();

      for (const emp of emps) {
        if (emp.userId && Types.ObjectId.isValid(emp.userId.toString())) {
          result.set(emp._id.toString(), new Types.ObjectId(emp.userId));
        }
      }
    } catch (err) {
      this.logger.warn(
        `Employee user resolution failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return result;
  }

  async resolveActiveUserIdsByPermissions(
    permissionKeys: readonly string[],
  ): Promise<Types.ObjectId[]> {
    if (
      !this.roleModel ||
      !this.permissionModel ||
      permissionKeys.length === 0
    ) {
      return [];
    }
    try {
      const normalizedKeys = permissionKeys.map((k) => k.trim().toLowerCase());
      const perms = await this.permissionModel
        .find({ key: { $in: normalizedKeys } })
        .select('_id')
        .lean()
        .exec();
      const permIds = perms.map((p) => p._id);
      if (permIds.length === 0) return [];

      const roles = await this.roleModel
        .find({
          isActive: true,
          permissionIds: { $in: permIds },
        })
        .select('_id')
        .lean()
        .exec();
      const roleIds = roles.map((r) => r._id);
      if (roleIds.length === 0) return [];

      const users = await this.userModel
        .find({
          roleIds: { $in: roleIds },
          status: UserStatus.ACTIVE,
          deletedAt: null,
        })
        .select('_id')
        .limit(50)
        .lean()
        .exec();
      return users.map((u) => new Types.ObjectId(u._id));
    } catch (err) {
      this.logger.warn(
        `Permission recipient resolution failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  async resolveManagerAndApproverUserIds(params: {
    reportingManagerEmployeeId?: Types.ObjectId | string | null;
    fallbackPermissionKeys?: readonly string[];
    alwaysIncludePermissionKeys?: readonly string[];
  }): Promise<Types.ObjectId[]> {
    const recipients: Types.ObjectId[] = [];
    if (params.reportingManagerEmployeeId) {
      const mgrMap = await this.resolveEmployeeUserIds([
        params.reportingManagerEmployeeId,
      ]);
      const mgrUserId = mgrMap.get(
        params.reportingManagerEmployeeId.toString(),
      );
      if (mgrUserId) recipients.push(mgrUserId);
    }

    if (
      params.alwaysIncludePermissionKeys &&
      params.alwaysIncludePermissionKeys.length > 0
    ) {
      const permUsers = await this.resolveActiveUserIdsByPermissions(
        params.alwaysIncludePermissionKeys,
      );
      recipients.push(...permUsers);
    } else if (
      recipients.length === 0 &&
      params.fallbackPermissionKeys &&
      params.fallbackPermissionKeys.length > 0
    ) {
      const fallbackUsers = await this.resolveActiveUserIdsByPermissions(
        params.fallbackPermissionKeys,
      );
      recipients.push(...fallbackUsers);
    }

    return recipients;
  }
}
