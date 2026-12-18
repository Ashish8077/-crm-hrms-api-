import {
  HttpStatus,
  INestApplication,
  ValidationError,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  MongooseModule,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { Connection, Model, Types } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { GlobalExceptionFilter } from '../../common/filters/global-exception.filter';
import { RedisModule } from '../../common/redis/redis.module';
import { RedisService } from '../../common/redis/redis.service';
import { mapValidationErrors } from '../../common/validation/validation-error.mapper';
import configuration from '../../config/configuration';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuditAction } from '../audit-logs/constants/audit-log.constant';
import {
  AuditLog,
  AuditLogDocument,
} from '../audit-logs/schemas/audit-log.schema';
import { AuthModule } from '../auth/auth.module';
import { ACCESS_TOKEN_COOKIE } from '../auth/constants/auth.constants';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Session, SessionDocument } from '../auth/schemas/session.schema';
import { AuthorizationModule } from '../authorization/authorization.module';
import { PermissionsGuard } from '../authorization/guards/permissions.guard';
import {
  assertMongoSrvReachable,
  assertTestDatabaseConnection,
  resolveTestMongoUri,
} from '../payroll-periods/testing/payroll-attendance-real-db.factory';
import {
  PermissionAction,
  PermissionKeys,
  PermissionModule,
} from '../permissions/constants/permission.constant';
import { PermissionsModule } from '../permissions/permissions.module';
import {
  Permission,
  PermissionDocument,
} from '../permissions/schemas/permission.schema';
import { UserStatus } from '../users/constants/user-status.constant';
import { User, UserDocument } from '../users/schemas/user.schema';
import { UsersModule } from '../users/users.module';
import { RoleResponse } from './mappers/role.mapper';
import { RolesModule } from './roles.module';
import { Role, RoleDocument } from './schemas/role.schema';

describe('RolesModule — Real MongoDB Safe Add/Remove Permissions & Concurrency', () => {
  jest.setTimeout(120000);

  let moduleRef: TestingModule | null = null;
  let app: INestApplication<App> | null = null;
  let connection: Connection | null = null;
  let isConnected = false;

  let roleModel!: Model<RoleDocument>;
  let permissionModel!: Model<PermissionDocument>;
  let userModel!: Model<UserDocument>;
  let sessionModel!: Model<SessionDocument>;
  let auditLogModel!: Model<AuditLogDocument>;

  const runTag = `ROLE_${Date.now().toString(36).toUpperCase()}`;
  const createdRoleIds: Types.ObjectId[] = [];
  const createdPermIds: Types.ObjectId[] = [];
  const createdUserIds: Types.ObjectId[] = [];
  const createdSessionIds: Types.ObjectId[] = [];

  let adminCookie!: string;
  let restrictedAdminCookie!: string;
  let viewerOnlyCookie!: string;
  let systemRoleId!: Types.ObjectId;

  let attPerm1!: PermissionDocument;
  let attPerm2!: PermissionDocument;
  let leavePerm!: PermissionDocument;
  let empPerm!: PermissionDocument;
  let salaryPerm!: PermissionDocument;
  let expPerm1!: PermissionDocument;
  let expPerm2!: PermissionDocument;
  let inactivePerm!: PermissionDocument;
  let unassignedValidPerm!: PermissionDocument;

  beforeAll(async () => {
    const uri = resolveTestMongoUri();
    if (!uri) {
      throw new Error('Test MongoDB URI not configured in .env.test');
    }
    await assertMongoSrvReachable(uri);

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [configuration],
          envFilePath: '.env.test',
        }),
        MongooseModule.forRoot(uri, {
          serverSelectionTimeoutMS: 5000,
          connectTimeoutMS: 5000,
        }),
        RedisModule,
        PermissionsModule,
        AuditLogsModule,
        UsersModule,
        RolesModule,
        AuthModule,
        AuthorizationModule,
      ],
      providers: [
        Reflector,
        { provide: APP_GUARD, useExisting: JwtAuthGuard },
        { provide: APP_GUARD, useExisting: PermissionsGuard },
      ],
    })
      .overrideProvider(RedisService)
      .useValue({
        exists: jest.fn().mockResolvedValue(false),
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn().mockResolvedValue('OK'),
        del: jest.fn().mockResolvedValue(0),
      })
      .compile();

    app = moduleRef.createNestApplication<INestApplication<App>>();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        exceptionFactory: (errors: ValidationError[]) =>
          new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Validation failed',
            HttpStatus.BAD_REQUEST,
            mapValidationErrors(errors),
          ),
      }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();

    connection = moduleRef.get<Connection>(getConnectionToken());
    assertTestDatabaseConnection(connection);

    roleModel = moduleRef.get<Model<RoleDocument>>(getModelToken(Role.name));
    permissionModel = moduleRef.get<Model<PermissionDocument>>(
      getModelToken(Permission.name),
    );
    userModel = moduleRef.get<Model<UserDocument>>(getModelToken(User.name));
    sessionModel = moduleRef.get<Model<SessionDocument>>(
      getModelToken(Session.name),
    );
    auditLogModel = moduleRef.get<Model<AuditLogDocument>>(
      getModelToken(AuditLog.name),
    );
    isConnected = true;

    const ensurePerm = async (
      key: string,
      mod: PermissionModule,
      action: PermissionAction,
      isActive = true,
    ): Promise<PermissionDocument> => {
      const doc = await permissionModel
        .findOneAndUpdate(
          { key },
          {
            $setOnInsert: {
              module: mod,
              action,
              key,
              isActive,
            },
          },
          { upsert: true, new: true },
        )
        .exec();
      if (!doc) {
        throw new Error(`Failed to ensure permission ${key}`);
      }
      if (key.includes(runTag.toLowerCase())) {
        createdPermIds.push(doc._id);
      }
      return doc;
    };

    const rolesEditPerm = await ensurePerm(
      PermissionKeys.ROLES_EDIT,
      PermissionModule.ROLES,
      PermissionAction.EDIT,
    );
    const rolesViewPerm = await ensurePerm(
      PermissionKeys.ROLES_VIEW,
      PermissionModule.ROLES,
      PermissionAction.VIEW,
    );

    const tag = runTag.toLowerCase();
    attPerm1 = await ensurePerm(
      `attendance.${tag}_view`,
      PermissionModule.ATTENDANCE,
      PermissionAction.VIEW,
    );
    attPerm2 = await ensurePerm(
      `attendance.${tag}_export`,
      PermissionModule.ATTENDANCE,
      PermissionAction.EXPORT,
    );
    leavePerm = await ensurePerm(
      `leave_requests.${tag}_apply`,
      PermissionModule.LEAVE_REQUESTS,
      PermissionAction.APPLY,
    );
    empPerm = await ensurePerm(
      `employees.${tag}_view`,
      PermissionModule.EMPLOYEES,
      PermissionAction.VIEW,
    );
    salaryPerm = await ensurePerm(
      `salary.${tag}_view`,
      PermissionModule.SALARY,
      PermissionAction.VIEW,
    );
    expPerm1 = await ensurePerm(
      `expenses.${tag}_view_own`,
      PermissionModule.EXPENSES,
      PermissionAction.VIEW_OWN,
    );
    expPerm2 = await ensurePerm(
      `expenses.${tag}_create`,
      PermissionModule.EXPENSES,
      PermissionAction.CREATE,
    );
    inactivePerm = await permissionModel.create({
      module: PermissionModule.EXPENSES,
      action: PermissionAction.DELETE,
      key: `expenses.${tag}_inactive`,
      isActive: false,
    });
    createdPermIds.push(inactivePerm._id);

    unassignedValidPerm = await ensurePerm(
      `tasks.${tag}_view`,
      PermissionModule.TASKS,
      PermissionAction.VIEW,
    );

    const jwtService = new JwtService({
      secret: moduleRef.get(ConfigService).getOrThrow<string>('jwt.secret'),
      signOptions: { algorithm: 'HS256' },
    });

    const createActor = async (
      suffix: string,
      permIds: Types.ObjectId[],
      isSystemRole = false,
    ): Promise<{ cookie: string; roleId: Types.ObjectId }> => {
      const role = await roleModel.create({
        name: `${runTag} ${suffix}`,
        key: `${tag}_${suffix.toLowerCase()}`,
        isSystemRole,
        isActive: true,
        permissionIds: permIds,
      });
      createdRoleIds.push(role._id);

      const user = await userModel.create({
        email: `${tag}_${suffix.toLowerCase()}@example.test`,
        passwordHash: 'not-used-in-jwt-tests',
        status: UserStatus.ACTIVE,
        roleIds: [role._id],
      });
      createdUserIds.push(user._id);

      const session = await sessionModel.create({
        userId: user._id,
        refreshTokenHash: `hash_${tag}_${suffix}`,
        revokedAt: null,
        expiresAt: new Date(Date.now() + 3_600_000),
      });
      createdSessionIds.push(session._id);

      const token = await jwtService.signAsync({
        sub: user._id.toHexString(),
        sid: session._id.toHexString(),
        type: 'access',
      });
      return {
        cookie: `${ACCESS_TOKEN_COOKIE}=${token}`,
        roleId: role._id,
      };
    };

    const admin = await createActor('ADMIN', [
      rolesEditPerm._id,
      rolesViewPerm._id,
      attPerm1._id,
      attPerm2._id,
      leavePerm._id,
      empPerm._id,
      salaryPerm._id,
      expPerm1._id,
      expPerm2._id,
      inactivePerm._id,
    ]);
    adminCookie = admin.cookie;

    const restrictedAdmin = await createActor('RESTRICTED_ADMIN', [
      rolesEditPerm._id,
      rolesViewPerm._id,
      leavePerm._id,
    ]);
    restrictedAdminCookie = restrictedAdmin.cookie;

    const viewer = await createActor('VIEWER', [rolesViewPerm._id]);
    viewerOnlyCookie = viewer.cookie;

    const sysRole = await roleModel.create({
      name: `${runTag} System Role`,
      key: `${tag}_system_protected`,
      isSystemRole: true,
      isActive: true,
      permissionIds: [rolesViewPerm._id],
    });
    createdRoleIds.push(sysRole._id);
    systemRoleId = sysRole._id;
  });

  afterAll(async () => {
    try {
      if (isConnected) {
        await Promise.all([
          createdRoleIds.length > 0
            ? roleModel.deleteMany({ _id: { $in: createdRoleIds } }).exec()
            : Promise.resolve(),
          createdRoleIds.length > 0
            ? auditLogModel
                .deleteMany({ targetId: { $in: createdRoleIds } })
                .exec()
            : Promise.resolve(),
          createdUserIds.length > 0
            ? auditLogModel
                .deleteMany({ actorId: { $in: createdUserIds } })
                .exec()
            : Promise.resolve(),
          createdUserIds.length > 0
            ? userModel.deleteMany({ _id: { $in: createdUserIds } }).exec()
            : Promise.resolve(),
          createdSessionIds.length > 0
            ? sessionModel
                .deleteMany({ _id: { $in: createdSessionIds } })
                .exec()
            : Promise.resolve(),
          createdPermIds.length > 0
            ? permissionModel
                .deleteMany({ _id: { $in: createdPermIds } })
                .exec()
            : Promise.resolve(),
        ]);
      }
    } finally {
      if (app) {
        await app.close();
      } else if (moduleRef) {
        await moduleRef.close();
      }
    }
  });

  const createTargetRole = async (
    suffix: string,
    permissionIds: Types.ObjectId[],
  ): Promise<RoleDocument> => {
    const role = await roleModel.create({
      name: `${runTag} ${suffix}`,
      key: `${runTag.toLowerCase()}_${suffix.toLowerCase()}`,
      isSystemRole: false,
      isActive: true,
      permissionIds,
    });
    createdRoleIds.push(role._id);
    return role;
  };

  it('safely adds/removes permissions over HTTP, rejects obsolete/invalid payloads, preserves SUPER_ADMIN/RBAC, and blocks permissionIds on PATCH /roles/:id', async () => {
    const server = app!.getHttpServer();
    const role = await createTargetRole('EMPLOYEE_SAFE', [
      leavePerm._id,
      empPerm._id,
      salaryPerm._id,
      inactivePerm._id,
    ]);
    const roleId = role._id.toHexString();

    // 1. Unauthorized without roles.edit -> 403
    await request(server)
      .patch(`/api/v1/roles/${roleId}/permissions`)
      .set('Cookie', viewerOnlyCookie)
      .send({ addPermissionIds: [expPerm1._id.toHexString()] })
      .expect(HttpStatus.FORBIDDEN);

    // 2. Removed obsolete endpoint -> 404
    await request(server)
      .patch(`/api/v1/roles/${roleId}/permissions/replace`)
      .set('Cookie', adminCookie)
      .send({ permissionIds: [expPerm1._id.toHexString()] })
      .expect(HttpStatus.NOT_FOUND);

    // 3. PATCH /roles/:id rejects permissionIds & addPermissionIds (forbidNonWhitelisted) -> 400
    await request(server)
      .patch(`/api/v1/roles/${roleId}`)
      .set('Cookie', adminCookie)
      .send({ permissionIds: [expPerm1._id.toHexString()] })
      .expect(HttpStatus.BAD_REQUEST);

    await request(server)
      .patch(`/api/v1/roles/${roleId}`)
      .set('Cookie', adminCookie)
      .send({ addPermissionIds: [expPerm1._id.toHexString()] })
      .expect(HttpStatus.BAD_REQUEST);

    // 4. PATCH /roles/:id cleanly updates name/description while keeping permissions unchanged
    const renameRes = await request(server)
      .patch(`/api/v1/roles/${roleId}`)
      .set('Cookie', adminCookie)
      .send({ name: `${runTag} Renamed`, description: 'Updated desc' })
      .expect(HttpStatus.OK);
    expect((renameRes.body as RoleResponse).name).toBe(`${runTag} Renamed`);
    expect((renameRes.body as RoleResponse).permissionIds).toHaveLength(4);

    // 5. Validation rejections on PATCH /roles/:id/permissions -> 400
    await request(server)
      .patch(`/api/v1/roles/${roleId}/permissions`)
      .set('Cookie', adminCookie)
      .send({})
      .expect(HttpStatus.BAD_REQUEST);

    await request(server)
      .patch(`/api/v1/roles/${roleId}/permissions`)
      .set('Cookie', adminCookie)
      .send({
        addPermissionIds: [expPerm1._id.toHexString()],
        removePermissionIds: [inactivePerm._id.toHexString()],
      })
      .expect(HttpStatus.BAD_REQUEST);

    await request(server)
      .patch(`/api/v1/roles/${roleId}/permissions`)
      .set('Cookie', adminCookie)
      .send({ addPermissionIds: [] })
      .expect(HttpStatus.BAD_REQUEST);

    await request(server)
      .patch(`/api/v1/roles/${roleId}/permissions`)
      .set('Cookie', adminCookie)
      .send({ addPermissionIds: ['not-a-valid-object-id'] })
      .expect(HttpStatus.BAD_REQUEST);

    await request(server)
      .patch(`/api/v1/roles/${roleId}/permissions`)
      .set('Cookie', adminCookie)
      .send({ addPermissionIds: [inactivePerm._id.toHexString()] })
      .expect(HttpStatus.BAD_REQUEST);

    // 6. Add multiple Expense permissions -> all existing preserved, duplicates prevented
    const addRes = await request(server)
      .patch(`/api/v1/roles/${roleId}/permissions`)
      .set('Cookie', adminCookie)
      .send({
        addPermissionIds: [
          expPerm1._id.toHexString(),
          expPerm2._id.toHexString(),
          expPerm1._id.toHexString(),
          leavePerm._id.toHexString(),
        ],
      })
      .expect(HttpStatus.OK);
    const addedBody = addRes.body as RoleResponse;
    expect(addedBody.permissionIds).toEqual(
      expect.arrayContaining([
        leavePerm._id.toHexString(),
        empPerm._id.toHexString(),
        salaryPerm._id.toHexString(),
        inactivePerm._id.toHexString(),
        expPerm1._id.toHexString(),
        expPerm2._id.toHexString(),
      ]),
    );
    expect(addedBody.permissionIds).toHaveLength(6);

    // 7. Remove inactive permission cleanly -> remaining 5 preserved
    const removeInactiveRes = await request(server)
      .patch(`/api/v1/roles/${roleId}/permissions`)
      .set('Cookie', adminCookie)
      .send({ removePermissionIds: [inactivePerm._id.toHexString()] })
      .expect(HttpStatus.OK);
    expect((removeInactiveRes.body as RoleResponse).permissionIds).toHaveLength(
      5,
    );
    expect(
      (removeInactiveRes.body as RoleResponse).permissionIds,
    ).not.toContain(inactivePerm._id.toHexString());

    // 8. Removing unassigned existing permission is idempotent no-op (no audit entry added)
    const auditCountBeforeNoOp = await auditLogModel
      .countDocuments({
        targetId: role._id,
        action: AuditAction.ROLE_UPDATED,
      })
      .exec();
    await request(server)
      .patch(`/api/v1/roles/${roleId}/permissions`)
      .set('Cookie', adminCookie)
      .send({ removePermissionIds: [unassignedValidPerm._id.toHexString()] })
      .expect(HttpStatus.OK);
    const auditCountAfterNoOp = await auditLogModel
      .countDocuments({
        targetId: role._id,
        action: AuditAction.ROLE_UPDATED,
      })
      .exec();
    expect(auditCountAfterNoOp).toBe(auditCountBeforeNoOp);

    // 9. System / SUPER_ADMIN protection -> 403
    await request(server)
      .patch(`/api/v1/roles/${systemRoleId.toHexString()}/permissions`)
      .set('Cookie', adminCookie)
      .send({ addPermissionIds: [expPerm1._id.toHexString()] })
      .expect(HttpStatus.FORBIDDEN);

    // 10. Regression: actor missing target role's existing permissions -> 403 before 400 validation
    await request(server)
      .patch(`/api/v1/roles/${roleId}/permissions`)
      .set('Cookie', restrictedAdminCookie)
      .send({ addPermissionIds: [inactivePerm._id.toHexString()] })
      .expect(HttpStatus.FORBIDDEN);

    await request(server)
      .patch(`/api/v1/roles/${roleId}/permissions`)
      .set('Cookie', restrictedAdminCookie)
      .send({ removePermissionIds: [leavePerm._id.toHexString()] })
      .expect(HttpStatus.FORBIDDEN);

    await request(server)
      .patch(`/api/v1/roles/${roleId}/permissions`)
      .set('Cookie', adminCookie)
      .send({ addPermissionIds: [unassignedValidPerm._id.toHexString()] })
      .expect(HttpStatus.FORBIDDEN);
  });

  it('prevents lost updates in real MongoDB under concurrent additions (Expense + Attendance) and concurrent removals', async () => {
    const server = app!.getHttpServer();
    const role = await createTargetRole('CONCURRENT_RACE', [
      leavePerm._id,
      empPerm._id,
      salaryPerm._id,
    ]);
    const roleId = role._id.toHexString();

    // Concurrent additions: one request adds Expense permissions, another adds Attendance permissions
    const [addExpRes, addAttRes] = await Promise.all([
      request(server)
        .patch(`/api/v1/roles/${roleId}/permissions`)
        .set('Cookie', adminCookie)
        .send({
          addPermissionIds: [
            expPerm1._id.toHexString(),
            expPerm2._id.toHexString(),
          ],
        }),
      request(server)
        .patch(`/api/v1/roles/${roleId}/permissions`)
        .set('Cookie', adminCookie)
        .send({
          addPermissionIds: [
            attPerm1._id.toHexString(),
            attPerm2._id.toHexString(),
          ],
        }),
    ]);

    expect(addExpRes.status).toBe(HttpStatus.OK);
    expect(addAttRes.status).toBe(HttpStatus.OK);

    const afterAdds = await roleModel.findById(role._id).lean().exec();
    const afterAddIds = new Set(
      (afterAdds?.permissionIds ?? []).map((id) => id.toString()),
    );
    expect(afterAddIds.size).toBe(7);
    expect(Array.from(afterAddIds)).toEqual(
      expect.arrayContaining([
        leavePerm._id.toHexString(),
        empPerm._id.toHexString(),
        salaryPerm._id.toHexString(),
        expPerm1._id.toHexString(),
        expPerm2._id.toHexString(),
        attPerm1._id.toHexString(),
        attPerm2._id.toHexString(),
      ]),
    );

    // Concurrent removals: one removes expPerm2, another removes attPerm2
    const [remExpRes, remAttRes] = await Promise.all([
      request(server)
        .patch(`/api/v1/roles/${roleId}/permissions`)
        .set('Cookie', adminCookie)
        .send({ removePermissionIds: [expPerm2._id.toHexString()] }),
      request(server)
        .patch(`/api/v1/roles/${roleId}/permissions`)
        .set('Cookie', adminCookie)
        .send({ removePermissionIds: [attPerm2._id.toHexString()] }),
    ]);

    expect(remExpRes.status).toBe(HttpStatus.OK);
    expect(remAttRes.status).toBe(HttpStatus.OK);

    const afterRemoves = await roleModel.findById(role._id).lean().exec();
    const afterRemoveIds = new Set(
      (afterRemoves?.permissionIds ?? []).map((id) => id.toString()),
    );
    expect(afterRemoveIds.size).toBe(5);
    expect(afterRemoveIds.has(expPerm2._id.toHexString())).toBe(false);
    expect(afterRemoveIds.has(attPerm2._id.toHexString())).toBe(false);
    expect(Array.from(afterRemoveIds)).toEqual(
      expect.arrayContaining([
        leavePerm._id.toHexString(),
        empPerm._id.toHexString(),
        salaryPerm._id.toHexString(),
        expPerm1._id.toHexString(),
        attPerm1._id.toHexString(),
      ]),
    );

    const audits = await auditLogModel
      .countDocuments({
        targetId: role._id,
        action: AuditAction.ROLE_UPDATED,
      })
      .exec();
    expect(audits).toBe(4);
  });
});
