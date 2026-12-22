import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Connection, Model, Types } from 'mongoose';
import {
  assertMongoSrvReachable,
  assertTestDatabaseConnection,
  resolveTestMongoUri,
} from '../../payroll-periods/testing/payroll-attendance-real-db.factory';
import { AppError } from '../../../common/errors/app-error';
import {
  PermissionAction,
  PermissionKeys,
} from '../../permissions/constants/permission.constant';
import {
  Permission,
  PermissionDocument,
  PermissionSchema,
} from '../../permissions/schemas/permission.schema';
import {
  Role,
  RoleDocument,
  RoleSchema,
} from '../../roles/schemas/role.schema';
import {
  User,
  UserDocument,
  UserSchema,
} from '../../users/schemas/user.schema';
import { UserStatus } from '../../users/constants/user-status.constant';
import {
  Employee,
  EmployeeDocument,
  EmployeeSchema,
} from '../../employees/schemas/employee.schema';
import {
  EmploymentStatus,
  EmploymentType,
} from '../../employees/constants/employee.constant';
import {
  ActivityNotification,
  ActivityNotificationDocument,
  ActivityNotificationSchema,
  NotificationCategory,
  NotificationDeliveryStatus,
} from '../../tasks/schemas/activity-notification.schema';
import {
  NotificationPreference,
  NotificationPreferenceDocument,
  NotificationPreferenceSchema,
} from '../../tasks/schemas/notification-preference.schema';
import { TaskAutomationService } from '../../tasks/services/task-automation.service';
import { CrmNotificationsService } from '../services/crm-notifications.service';

describe('HRMS Real-Time Event Notifications (Real MongoDB Integration)', () => {
  let moduleRef: TestingModule | null = null;
  let connection: Connection | null = null;
  let dbReady = false;
  let skipReason = '';

  let crmNotificationsService: CrmNotificationsService;
  let taskAutomationService: TaskAutomationService;

  let userModel: Model<UserDocument>;
  let roleModel: Model<RoleDocument>;
  let permissionModel: Model<PermissionDocument>;
  let employeeModel: Model<EmployeeDocument>;
  let notifModel: Model<ActivityNotificationDocument>;
  let prefModel: Model<NotificationPreferenceDocument>;

  const tag = `HRMSNOTIF_${Date.now().toString(36).toUpperCase()}`;
  const createdUserIds: Types.ObjectId[] = [];
  const createdRoleIds: Types.ObjectId[] = [];
  const createdEmpIds: Types.ObjectId[] = [];
  const createdNotifKeys: string[] = [];

  beforeAll(async () => {
    const mongoUri = resolveTestMongoUri();
    if (!mongoUri) {
      skipReason = 'Skipped: .env.test MONGODB_URI not configured';
      return;
    }
    try {
      await assertMongoSrvReachable(mongoUri);
    } catch (err) {
      skipReason = `Skipped: MongoDB unreachable (${err instanceof Error ? err.message : String(err)})`;
      return;
    }

    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongoUri),
        MongooseModule.forFeature([
          { name: User.name, schema: UserSchema },
          { name: Role.name, schema: RoleSchema },
          { name: Permission.name, schema: PermissionSchema },
          { name: Employee.name, schema: EmployeeSchema },
          {
            name: ActivityNotification.name,
            schema: ActivityNotificationSchema,
          },
          {
            name: NotificationPreference.name,
            schema: NotificationPreferenceSchema,
          },
        ]),
      ],
      providers: [CrmNotificationsService],
    }).compile();

    connection = moduleRef.get<Connection>(getConnectionToken());
    assertTestDatabaseConnection(connection);

    userModel = moduleRef.get<Model<UserDocument>>(getModelToken(User.name));
    roleModel = moduleRef.get<Model<RoleDocument>>(getModelToken(Role.name));
    permissionModel = moduleRef.get<Model<PermissionDocument>>(
      getModelToken(Permission.name),
    );
    employeeModel = moduleRef.get<Model<EmployeeDocument>>(
      getModelToken(Employee.name),
    );
    notifModel = moduleRef.get<Model<ActivityNotificationDocument>>(
      getModelToken(ActivityNotification.name),
    );
    prefModel = moduleRef.get<Model<NotificationPreferenceDocument>>(
      getModelToken(NotificationPreference.name),
    );

    await notifModel.createCollection().catch(() => undefined);
    await notifModel.syncIndexes().catch(() => undefined);

    crmNotificationsService = moduleRef.get<CrmNotificationsService>(
      CrmNotificationsService,
    );
    taskAutomationService = new TaskAutomationService(
      {} as never,
      notifModel,
      prefModel,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    dbReady = true;
  }, 30000);

  afterAll(async () => {
    if (dbReady) {
      await Promise.all([
        notifModel
          .deleteMany({
            $or: [
              { userId: { $in: createdUserIds } },
              { idempotencyKey: { $in: createdNotifKeys } },
            ],
          })
          .exec(),
        prefModel.deleteMany({ userId: { $in: createdUserIds } }).exec(),
        employeeModel.deleteMany({ _id: { $in: createdEmpIds } }).exec(),
        roleModel.deleteMany({ _id: { $in: createdRoleIds } }).exec(),
        userModel.deleteMany({ _id: { $in: createdUserIds } }).exec(),
      ]);
    }
    if (moduleRef) {
      await moduleRef.close();
    }
  });

  it('resolves live manager & HR approvers, enforces index idempotency + preferences, and isolates per-user reads', async () => {
    if (!dbReady) {
      console.warn(skipReason);
      return;
    }

    let hrApprovePermId: Types.ObjectId;
    const existingPerm = await permissionModel
      .findOne({ key: PermissionKeys.EXPENSES_HR_APPROVE })
      .select('_id')
      .lean()
      .exec();
    if (existingPerm) {
      hrApprovePermId = new Types.ObjectId(String(existingPerm._id));
    } else {
      const createdPerm = await permissionModel.create({
        module: 'expenses',
        action: PermissionAction.HR_APPROVE,
        key: PermissionKeys.EXPENSES_HR_APPROVE,
        description: 'HR Expense Approval',
      });
      hrApprovePermId = new Types.ObjectId(createdPerm._id);
    }

    const hrRole = await roleModel.create({
      name: `${tag} HR Role`,
      key: `${tag.toLowerCase()}-hr-role`,
      permissionIds: [hrApprovePermId],
      isActive: true,
    });
    createdRoleIds.push(hrRole._id);

    const mgrUser = await userModel.create({
      email: `${tag.toLowerCase()}.mgr@example.com`,
      passwordHash: 'hash',
      roleIds: [],
      status: UserStatus.ACTIVE,
    });
    const hrUser = await userModel.create({
      email: `${tag.toLowerCase()}.hr@example.com`,
      passwordHash: 'hash',
      roleIds: [hrRole._id],
      status: UserStatus.ACTIVE,
    });
    const essUser = await userModel.create({
      email: `${tag.toLowerCase()}.ess@example.com`,
      passwordHash: 'hash',
      roleIds: [],
      status: UserStatus.ACTIVE,
    });
    const mutedUser = await userModel.create({
      email: `${tag.toLowerCase()}.muted@example.com`,
      passwordHash: 'hash',
      roleIds: [],
      status: UserStatus.ACTIVE,
    });
    createdUserIds.push(mgrUser._id, hrUser._id, essUser._id, mutedUser._id);

    await prefModel.create({
      userId: mutedUser._id,
      inAppEnabled: false,
    });

    const deptId = new Types.ObjectId();
    const desigId = new Types.ObjectId();
    const branchId = new Types.ObjectId();
    const mgrEmp = await employeeModel.create({
      userId: mgrUser._id,
      employeeCode: `${tag}_MGR`,
      firstName: 'Mgr',
      lastName: 'User',
      workEmail: `${tag.toLowerCase()}.mgr@example.com`,
      dateOfJoining: new Date('2025-01-01T00:00:00.000Z'),
      departmentId: deptId,
      designationId: desigId,
      branchId,
      employmentType: EmploymentType.FULL_TIME,
      employmentStatus: EmploymentStatus.ACTIVE,
    });
    const essEmp = await employeeModel.create({
      userId: essUser._id,
      employeeCode: `${tag}_ESS`,
      firstName: 'Ess',
      lastName: 'User',
      workEmail: `${tag.toLowerCase()}.ess@example.com`,
      dateOfJoining: new Date('2025-01-01T00:00:00.000Z'),
      departmentId: deptId,
      designationId: desigId,
      branchId,
      reportingManagerId: mgrEmp._id,
      employmentType: EmploymentType.FULL_TIME,
      employmentStatus: EmploymentStatus.ACTIVE,
    });
    createdEmpIds.push(mgrEmp._id, essEmp._id);

    const approvers =
      await crmNotificationsService.resolveManagerAndApproverUserIds({
        reportingManagerEmployeeId: essEmp.reportingManagerId,
        alwaysIncludePermissionKeys: [PermissionKeys.EXPENSES_HR_APPROVE],
      });
    const approverStrs = approvers.map((id) => id.toString());
    expect(approverStrs).toContain(mgrUser._id.toString());
    expect(approverStrs).toContain(hrUser._id.toString());

    const entityId = new Types.ObjectId();
    const baseKey = `${tag}:leave:req:${entityId.toString()}`;
    createdNotifKeys.push(
      `${baseKey}:${mgrUser._id.toString()}`,
      `${baseKey}:${hrUser._id.toString()}`,
      `${baseKey}:${mutedUser._id.toString()}`,
    );

    // Dispatch twice with same idempotencyKey -> creates exactly 1 doc per active unmuted recipient
    await crmNotificationsService.notifyManyUsersSafe(
      [mgrUser._id, hrUser._id, essUser._id, mutedUser._id],
      {
        actorUserId: essUser._id,
        category: NotificationCategory.LEAVE_REQUEST,
        title: `${tag} Leave Request`,
        message: 'New leave request awaiting review.',
        entityType: 'LeaveRequest',
        entityId,
        idempotencyKey: baseKey,
      },
    );
    await crmNotificationsService.notifyManyUsersSafe(
      [mgrUser._id, hrUser._id, essUser._id, mutedUser._id],
      {
        actorUserId: essUser._id,
        category: NotificationCategory.LEAVE_REQUEST,
        title: `${tag} Leave Request`,
        message: 'Duplicate retry',
        entityType: 'LeaveRequest',
        entityId,
        idempotencyKey: baseKey,
      },
    );

    const [mgrFeed, hrFeed, essFeed, mutedFeed] = await Promise.all([
      taskAutomationService.listMyNotifications({
        userId: mgrUser._id,
        roleIds: [],
        sessionId: new Types.ObjectId(),
      }),
      taskAutomationService.listMyNotifications({
        userId: hrUser._id,
        roleIds: [hrRole._id],
        sessionId: new Types.ObjectId(),
      }),
      taskAutomationService.listMyNotifications({
        userId: essUser._id,
        roleIds: [],
        sessionId: new Types.ObjectId(),
      }),
      taskAutomationService.listMyNotifications({
        userId: mutedUser._id,
        roleIds: [],
        sessionId: new Types.ObjectId(),
      }),
    ]);

    expect(mgrFeed.items).toHaveLength(1);
    expect(mgrFeed.unreadCount).toBe(1);
    expect(mgrFeed.items[0]?.status).toBe(NotificationDeliveryStatus.DELIVERED);
    expect(hrFeed.items).toHaveLength(1);
    expect(essFeed.items).toHaveLength(0); // Self-notification suppressed
    expect(mutedFeed.items).toHaveLength(0); // inAppEnabled: false respected

    // Cross-user isolation: ESS cannot mark Manager's notification read
    await expect(
      taskAutomationService.markNotificationRead(mgrFeed.items[0].id, {
        userId: essUser._id,
        roleIds: [],
        sessionId: new Types.ObjectId(),
      }),
    ).rejects.toThrow(AppError);

    // Owner marks read -> unreadCount becomes 0
    await taskAutomationService.markNotificationRead(mgrFeed.items[0].id, {
      userId: mgrUser._id,
      roleIds: [],
      sessionId: new Types.ObjectId(),
    });
    const mgrFeedAfter = await taskAutomationService.listMyNotifications({
      userId: mgrUser._id,
      roleIds: [],
      sessionId: new Types.ObjectId(),
    });
    expect(mgrFeedAfter.unreadCount).toBe(0);
  }, 30000);
});
