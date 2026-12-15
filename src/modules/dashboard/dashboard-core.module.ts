import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { RedisModule } from '../../common/redis/redis.module';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Employee, EmployeeSchema } from '../employees/schemas/employee.schema';
import { Role, RoleSchema } from '../roles/schemas/role.schema';
import {
  Permission,
  PermissionSchema,
} from '../permissions/schemas/permission.schema';
import {
  ActivityNotification,
  ActivityNotificationSchema,
} from '../tasks/schemas/activity-notification.schema';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from '../tasks/schemas/notification-preference.schema';
import { DataScopeService } from './services/data-scope.service';
import { DashboardCacheService } from './services/dashboard-cache.service';
import { CrmNotificationsService } from './services/crm-notifications.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Employee.name, schema: EmployeeSchema },
      { name: Role.name, schema: RoleSchema },
      { name: Permission.name, schema: PermissionSchema },
      { name: ActivityNotification.name, schema: ActivityNotificationSchema },
      {
        name: NotificationPreference.name,
        schema: NotificationPreferenceSchema,
      },
    ]),
    RedisModule,
  ],
  providers: [DataScopeService, DashboardCacheService, CrmNotificationsService],
  exports: [DataScopeService, DashboardCacheService, CrmNotificationsService],
})
export class DashboardCoreModule {}
