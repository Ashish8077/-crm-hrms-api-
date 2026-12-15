import { Module, forwardRef } from '@nestjs/common';
import { AuthorizationService } from './authorization.service';
import { PermissionsGuard } from './guards/permissions.guard';
import { RequestAuthContextMiddleware } from './authorization-request-context';
import { UsersModule } from '../users/users.module';
import { RolesModule } from '../roles/roles.module';
import { PermissionsModule } from '../permissions/permissions.module';

@Module({
  imports: [
    forwardRef(() => UsersModule),
    forwardRef(() => RolesModule),
    PermissionsModule,
  ],
  providers: [
    AuthorizationService,
    PermissionsGuard,
    RequestAuthContextMiddleware,
  ],
  exports: [
    AuthorizationService,
    PermissionsGuard,
    RequestAuthContextMiddleware,
  ],
})
export class AuthorizationModule {}
