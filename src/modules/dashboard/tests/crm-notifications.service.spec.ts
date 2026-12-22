import { Types } from 'mongoose';
import { CrmNotificationsService } from '../services/crm-notifications.service';
import {
  NotificationCategory,
  NotificationDeliveryStatus,
} from '../../tasks/schemas/activity-notification.schema';
import { TaskAutomationService } from '../../tasks/services/task-automation.service';
import { UserStatus } from '../../users/constants/user-status.constant';
import { REQUIRE_ANY_PERMISSION_KEY } from '../../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { TasksController } from '../../tasks/tasks.controller';
import { AppError } from '../../../common/errors/app-error';

describe('CrmNotificationsService & TasksController Notification Access', () => {
  const actorId = new Types.ObjectId();
  const recipientId = new Types.ObjectId();
  const entityId = new Types.ObjectId();

  it('skips self-notifications cleanly', async () => {
    const create = jest.fn();
    const userFindOne = jest.fn();
    const service = new CrmNotificationsService(
      { create } as never,
      { findOne: userFindOne } as never,
    );

    await service.notifyUserSafe({
      recipientUserId: actorId,
      actorUserId: actorId,
      category: NotificationCategory.LEAD_ASSIGNED,
      title: 'Lead Assigned',
      message: 'Self assignment',
      entityType: 'Lead',
      entityId,
    });

    expect(userFindOne).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('skips notifications for inactive or deleted recipients', async () => {
    const create = jest.fn();
    const exec = jest.fn().mockResolvedValue(null);
    const lean = jest.fn().mockReturnValue({ exec });
    const select = jest.fn().mockReturnValue({ lean });
    const findOne = jest.fn().mockReturnValue({ select });
    const service = new CrmNotificationsService(
      { create } as never,
      { findOne } as never,
    );

    await service.notifyUserSafe({
      recipientUserId: recipientId,
      actorUserId: actorId,
      category: NotificationCategory.QUOTATION_APPROVAL,
      title: 'Quote Approved',
      message: 'Approved',
      entityType: 'Quotation',
      entityId,
    });

    expect(findOne).toHaveBeenCalledWith({
      _id: recipientId,
      status: UserStatus.ACTIVE,
      deletedAt: null,
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('respects assignmentAlertsEnabled=false preference for assignment alerts and dispatches otherwise', async () => {
    const create = jest.fn().mockResolvedValue({});
    const userFindOne = jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({ _id: recipientId }),
        }),
      }),
    });
    const prefFindOne = jest
      .fn()
      .mockReturnValueOnce({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            inAppEnabled: true,
            assignmentAlertsEnabled: false,
          }),
        }),
      })
      .mockReturnValueOnce({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue({
            inAppEnabled: true,
            assignmentAlertsEnabled: true,
          }),
        }),
      });

    const service = new CrmNotificationsService(
      { create } as never,
      { findOne: userFindOne } as never,
      { findOne: prefFindOne } as never,
    );

    await service.notifyUserSafe({
      recipientUserId: recipientId,
      actorUserId: actorId,
      category: NotificationCategory.LEAD_ASSIGNED,
      title: 'Lead Assigned',
      message: 'Assigned to you',
      entityType: 'Lead',
      entityId,
    });
    expect(create).not.toHaveBeenCalled();

    await service.notifyUserSafe({
      recipientUserId: recipientId,
      actorUserId: actorId,
      category: NotificationCategory.DISCOUNT_APPROVAL,
      title: 'Discount Approved',
      message: 'Approved',
      entityType: 'DiscountApproval',
      entityId,
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: recipientId,
        category: NotificationCategory.DISCOUNT_APPROVAL,
        entityType: 'DiscountApproval',
        entityId,
      }),
    );
  });

  it('TasksController allows CRM and Recruitment viewers to list, mark read/read-all, dismiss notifications & manage preferences', () => {
    for (const methodName of [
      'listNotifications',
      'markAllNotificationsRead',
      'markNotificationRead',
      'dismissNotification',
      'getNotificationPreferences',
      'updateNotificationPreferences',
    ] as const) {
      const desc = Object.getOwnPropertyDescriptor(
        TasksController.prototype,
        methodName,
      )?.value as object;
      const anyPerms = Reflect.getMetadata(
        REQUIRE_ANY_PERMISSION_KEY,
        desc,
      ) as string[];
      expect(anyPerms).toEqual(
        expect.arrayContaining([
          PermissionKeys.TASKS_VIEW,
          PermissionKeys.LEADS_VIEW,
          PermissionKeys.DEALS_VIEW,
          PermissionKeys.QUOTES_VIEW,
          PermissionKeys.PRODUCTS_VIEW,
          PermissionKeys.SALES_ORDERS_VIEW,
          PermissionKeys.RECRUITMENT_TASKS_VIEW,
          PermissionKeys.RECRUITMENT_CANDIDATES_VIEW,
          PermissionKeys.RECRUITMENT_FOLLOWUPS_VIEW,
          PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_VIEW,
          PermissionKeys.RECRUITMENT_INTERVIEWS_VIEW,
          PermissionKeys.RECRUITMENT_REPORTS_VIEW,
          PermissionKeys.USERS_VIEW,
          PermissionKeys.EMPLOYEES_VIEW,
          PermissionKeys.ATTENDANCE_APPROVE,
          PermissionKeys.ATTENDANCE_CREATE,
          PermissionKeys.LEAVE_REQUESTS_VIEW_PENDING_APPROVALS,
          PermissionKeys.LEAVE_REQUESTS_VIEW_OWN,
          PermissionKeys.EXPENSES_VIEW_OWN,
          PermissionKeys.PAYSLIPS_VIEW_OWN,
        ]),
      );
    }
  });

  it('TaskAutomationService isolates notifications per user, excludes PROVIDER_NOT_CONFIGURED, and blocks cross-user mark-read', async () => {
    const execList = jest.fn().mockResolvedValue([]);
    const leanList = jest.fn().mockReturnValue({ exec: execList });
    const limitList = jest.fn().mockReturnValue({ lean: leanList });
    const sortList = jest.fn().mockReturnValue({ limit: limitList });
    const find = jest.fn().mockReturnValue({ sort: sortList });
    const countExec = jest.fn().mockResolvedValue(2);
    const countDocuments = jest.fn().mockReturnValue({ exec: countExec });
    const findOneAndUpdateExec = jest.fn().mockResolvedValue(null);
    const findOneAndUpdateLean = jest
      .fn()
      .mockReturnValue({ exec: findOneAndUpdateExec });
    const findOneAndUpdate = jest
      .fn()
      .mockReturnValue({ lean: findOneAndUpdateLean });

    const service = new TaskAutomationService(
      {} as never,
      { find, countDocuments, findOneAndUpdate } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const caller = {
      userId: recipientId,
      email: 'ess@example.com',
      roleIds: [],
      sessionId: new Types.ObjectId(),
    };
    const res = await service.listMyNotifications(caller, 20);
    expect(res).toEqual({ items: [], unreadCount: 2 });
    expect(find).toHaveBeenCalledWith({
      userId: recipientId,
      deletedAt: null,
      status: {
        $nin: [
          NotificationDeliveryStatus.DISMISSED,
          NotificationDeliveryStatus.PROVIDER_NOT_CONFIGURED,
        ],
      },
    });
    expect(countDocuments).toHaveBeenCalledWith({
      userId: recipientId,
      deletedAt: null,
      readAt: null,
      status: {
        $in: [
          NotificationDeliveryStatus.DELIVERED,
          NotificationDeliveryStatus.PENDING,
        ],
      },
    });

    await expect(
      service.markNotificationRead(entityId.toString(), caller),
    ).rejects.toThrow(AppError);
    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filterArg, updateArg] = findOneAndUpdate.mock.calls[0] as [
      Record<string, unknown>,
      { $set: { status: NotificationDeliveryStatus; readAt: Date } },
    ];
    expect(filterArg).toEqual({
      _id: entityId,
      userId: recipientId,
      deletedAt: null,
    });
    expect(updateArg.$set.status).toBe(NotificationDeliveryStatus.READ);
  });
});
