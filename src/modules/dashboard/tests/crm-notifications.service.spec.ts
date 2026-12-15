import { Types } from 'mongoose';
import { CrmNotificationsService } from '../services/crm-notifications.service';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';
import { UserStatus } from '../../users/constants/user-status.constant';
import { REQUIRE_ANY_PERMISSION_KEY } from '../../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { TasksController } from '../../tasks/tasks.controller';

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

  it('TasksController allows CRM non-task viewers to list and mark notifications', () => {
    const desc = Object.getOwnPropertyDescriptor(
      TasksController.prototype,
      'listNotifications',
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
      ]),
    );
  });
});
