import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { UserStatus } from '../../users/constants/user-status.constant';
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
}
