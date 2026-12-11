import {
  HttpStatus,
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import { Connection, Model, Types } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { GlobalExceptionFilter } from '../src/common/filters/global-exception.filter';
import { ACCESS_TOKEN_COOKIE } from '../src/modules/auth/constants/auth.constants';
import {
  Session,
  SessionDocument,
} from '../src/modules/auth/schemas/session.schema';
import { DealStage } from '../src/modules/deals/constants/deal-stage.constant';
import { DealStatus } from '../src/modules/deals/constants/deal-status.constant';
import {
  Deal,
  DealDocumentType,
} from '../src/modules/deals/schemas/deal.schema';
import {
  PermissionAction,
  PermissionModule,
} from '../src/modules/permissions/constants/permission.constant';
import {
  Permission,
  PermissionDocument,
} from '../src/modules/permissions/schemas/permission.schema';
import { SystemRole } from '../src/modules/roles/constants/role.constant';
import { Role, RoleDocument } from '../src/modules/roles/schemas/role.schema';
import { UserStatus } from '../src/modules/users/constants/user-status.constant';
import { User, UserDocument } from '../src/modules/users/schemas/user.schema';

interface ApiDealListBody {
  success: boolean;
  data: Array<{ id: string; title: string }>;
}

interface ApiForecastBody {
  success: boolean;
  data: { count: number; totalPipeline: number };
}

function assertIsolatedLocalMongoUri(): void {
  const uri = process.env.MONGODB_URI || '';
  const isLocal =
    uri.startsWith('mongodb://127.0.0.1:') ||
    uri.startsWith('mongodb://localhost:');
  if (!isLocal || process.env.E2E_ISOLATED_DB !== 'true') {
    throw new Error(
      'Refusing to run live E2E smoke test without E2E_ISOLATED_DB=true and an explicit local mongodb://127.0.0.1 or mongodb://localhost MONGODB_URI.',
    );
  }
}

describe('CRM Deals DataScope Smoke (E2E - Isolated Local DB)', () => {
  let app: INestApplication<App>;
  let dealModel: Model<DealDocumentType>;
  let userModel: Model<UserDocument>;
  let roleModel: Model<RoleDocument>;
  let permissionModel: Model<PermissionDocument>;
  let sessionModel: Model<SessionDocument>;

  const createdIds = {
    deals: [] as Types.ObjectId[],
    users: [] as Types.ObjectId[],
    roles: [] as Types.ObjectId[],
    permissions: [] as Types.ObjectId[],
    sessions: [] as Types.ObjectId[],
  };

  let adminCookie = '';
  let repCookie = '';
  let noPermCookie = '';
  const repUserId = new Types.ObjectId();
  const otherRepUserId = new Types.ObjectId();

  beforeAll(async () => {
    assertIsolatedLocalMongoUri();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();

    const configService = app.get(ConfigService);
    const effectiveUri = configService.get<string>('database.mongodbUri') ?? '';
    const dbConnection = app.get<Connection>(getConnectionToken());
    if (
      (!effectiveUri.startsWith('mongodb://127.0.0.1:') &&
        !effectiveUri.startsWith('mongodb://localhost:')) ||
      dbConnection.name !== 'crm_hrms_e2e_smoke'
    ) {
      throw new Error(
        `Unexpected MongoDB isolation state (host check failed or db=${dbConnection.name})`,
      );
    }

    dealModel = app.get<Model<DealDocumentType>>(getModelToken(Deal.name));
    userModel = app.get<Model<UserDocument>>(getModelToken(User.name));
    roleModel = app.get<Model<RoleDocument>>(getModelToken(Role.name));
    permissionModel = app.get<Model<PermissionDocument>>(
      getModelToken(Permission.name),
    );
    sessionModel = app.get<Model<SessionDocument>>(getModelToken(Session.name));
    const jwtService = app.get(JwtService);

    const runSuffix = new Types.ObjectId().toString().slice(-6);
    let viewPerm = await permissionModel.findOne({ key: 'deals.view' }).exec();
    if (!viewPerm) {
      viewPerm = await permissionModel.create({
        module: PermissionModule.DEALS,
        action: PermissionAction.VIEW,
        key: 'deals.view',
        isActive: true,
      });
      createdIds.permissions.push(viewPerm._id);
    }

    let exportPerm = await permissionModel
      .findOne({ key: 'deals.export' })
      .exec();
    if (!exportPerm) {
      exportPerm = await permissionModel.create({
        module: PermissionModule.DEALS,
        action: PermissionAction.EXPORT,
        key: 'deals.export',
        isActive: true,
      });
      createdIds.permissions.push(exportPerm._id);
    }

    let adminRole = await roleModel.findOne({ key: SystemRole.ADMIN }).exec();
    if (!adminRole) {
      adminRole = await roleModel.create({
        name: `Smoke Admin ${runSuffix}`,
        key: SystemRole.ADMIN,
        permissionIds: [viewPerm._id, exportPerm._id],
        isSystemRole: true,
        isActive: true,
      });
      createdIds.roles.push(adminRole._id);
    }

    let execRole = await roleModel
      .findOne({ key: SystemRole.SALES_EXECUTIVE })
      .exec();
    if (!execRole) {
      execRole = await roleModel.create({
        name: `Smoke Exec ${runSuffix}`,
        key: SystemRole.SALES_EXECUTIVE,
        permissionIds: [viewPerm._id, exportPerm._id],
        isSystemRole: true,
        isActive: true,
      });
      createdIds.roles.push(execRole._id);
    }

    const noPermRole = await roleModel.create({
      name: `Smoke NoPerm ${runSuffix}`,
      key: `smoke_noperm_${runSuffix}`,
      permissionIds: [],
      isSystemRole: false,
      isActive: true,
    });
    createdIds.roles.push(noPermRole._id);

    const adminUserId = new Types.ObjectId();
    const noPermUserId = new Types.ObjectId();
    await userModel.create([
      {
        _id: adminUserId,
        email: `smoke-admin-${runSuffix}@example.com`,
        passwordHash: 'not-used-in-jwt-smoke',
        roleIds: [adminRole._id],
        status: UserStatus.ACTIVE,
        deletedAt: null,
      },
      {
        _id: repUserId,
        email: `smoke-rep1-${runSuffix}@example.com`,
        passwordHash: 'not-used-in-jwt-smoke',
        roleIds: [execRole._id],
        status: UserStatus.ACTIVE,
        deletedAt: null,
      },
      {
        _id: otherRepUserId,
        email: `smoke-rep2-${runSuffix}@example.com`,
        passwordHash: 'not-used-in-jwt-smoke',
        roleIds: [execRole._id],
        status: UserStatus.ACTIVE,
        deletedAt: null,
      },
      {
        _id: noPermUserId,
        email: `smoke-noperm-${runSuffix}@example.com`,
        passwordHash: 'not-used-in-jwt-smoke',
        roleIds: [noPermRole._id],
        status: UserStatus.ACTIVE,
        deletedAt: null,
      },
    ]);
    createdIds.users.push(adminUserId, repUserId, otherRepUserId, noPermUserId);

    const adminSessionId = new Types.ObjectId();
    const repSessionId = new Types.ObjectId();
    const noPermSessionId = new Types.ObjectId();
    const expiresAt = new Date(Date.now() + 3600000);
    await sessionModel.create([
      {
        _id: adminSessionId,
        userId: adminUserId,
        refreshTokenHash: `smoke-hash-admin-${runSuffix}`,
        expiresAt,
        revokedAt: null,
      },
      {
        _id: repSessionId,
        userId: repUserId,
        refreshTokenHash: `smoke-hash-rep-${runSuffix}`,
        expiresAt,
        revokedAt: null,
      },
      {
        _id: noPermSessionId,
        userId: noPermUserId,
        refreshTokenHash: `smoke-hash-noperm-${runSuffix}`,
        expiresAt,
        revokedAt: null,
      },
    ]);
    createdIds.sessions.push(adminSessionId, repSessionId, noPermSessionId);

    const deal1Id = new Types.ObjectId();
    const deal2Id = new Types.ObjectId();
    const softDeletedDealId = new Types.ObjectId();
    await dealModel.create([
      {
        _id: deal1Id,
        title: `Smoke Deal Rep 1 (${runSuffix})`,
        stage: DealStage.NEW,
        status: DealStatus.OPEN,
        amount: 25000,
        currency: 'USD',
        probability: 50,
        ownerId: repUserId,
        createdBy: repUserId,
        deletedAt: null,
      },
      {
        _id: softDeletedDealId,
        title: `Smoke Deal Soft Deleted (${runSuffix})`,
        stage: DealStage.NEW,
        status: DealStatus.OPEN,
        amount: 99000,
        currency: 'USD',
        probability: 50,
        ownerId: repUserId,
        createdBy: repUserId,
        deletedAt: new Date(),
      },
      {
        _id: deal2Id,
        title: `Smoke Deal Rep 2 (${runSuffix})`,
        stage: DealStage.NEW,
        status: DealStatus.OPEN,
        amount: 40000,
        currency: 'USD',
        probability: 50,
        ownerId: otherRepUserId,
        createdBy: otherRepUserId,
        deletedAt: null,
      },
    ]);
    createdIds.deals.push(deal1Id, softDeletedDealId, deal2Id);

    const adminToken = await jwtService.signAsync({
      sub: adminUserId.toString(),
      sid: adminSessionId.toString(),
      type: 'access',
    });
    const repToken = await jwtService.signAsync({
      sub: repUserId.toString(),
      sid: repSessionId.toString(),
      type: 'access',
    });
    const noPermToken = await jwtService.signAsync({
      sub: noPermUserId.toString(),
      sid: noPermSessionId.toString(),
      type: 'access',
    });

    adminCookie = `${ACCESS_TOKEN_COOKIE}=${adminToken}`;
    repCookie = `${ACCESS_TOKEN_COOKIE}=${repToken}`;
    noPermCookie = `${ACCESS_TOKEN_COOKIE}=${noPermToken}`;
  });

  afterAll(async () => {
    if (dealModel && createdIds.deals.length > 0) {
      await dealModel.deleteMany({ _id: { $in: createdIds.deals } }).exec();
    }
    if (sessionModel && createdIds.sessions.length > 0) {
      await sessionModel
        .deleteMany({ _id: { $in: createdIds.sessions } })
        .exec();
    }
    if (userModel && createdIds.users.length > 0) {
      await userModel.deleteMany({ _id: { $in: createdIds.users } }).exec();
    }
    if (roleModel && createdIds.roles.length > 0) {
      await roleModel.deleteMany({ _id: { $in: createdIds.roles } }).exec();
    }
    if (permissionModel && createdIds.permissions.length > 0) {
      await permissionModel
        .deleteMany({ _id: { $in: createdIds.permissions } })
        .exec();
    }
    if (app) {
      await app.close();
    }
  });

  it('rejects unauthenticated requests via JwtAuthGuard and unauthorized callers via PermissionsGuard', async () => {
    await request(app.getHttpServer())
      .get('/api/deals')
      .expect(HttpStatus.UNAUTHORIZED);

    await request(app.getHttpServer())
      .get('/api/deals')
      .set('Cookie', [noPermCookie])
      .expect(HttpStatus.FORBIDDEN);
  });

  it('1. Authenticated ORGANIZATION caller retrieves active deals filtered by ownerId (soft-deleted excluded)', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/deals?ownerId=${repUserId.toString()}`)
      .set('Cookie', [adminCookie])
      .expect(HttpStatus.OK);

    const body = res.body as ApiDealListBody;
    expect(body.success).toBe(true);
    expect(body.data.length).toBe(1);
    expect(body.data[0]?.title).toContain('Smoke Deal Rep 1');
  });

  it('2. Forecast endpoint returns owner-filtered result for ORGANIZATION caller', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/deals/forecast?ownerId=${repUserId.toString()}&currency=USD`)
      .set('Cookie', [adminCookie])
      .expect(HttpStatus.OK);

    const body = res.body as ApiForecastBody;
    expect(body.success).toBe(true);
    expect(body.data.count).toBe(1);
    expect(body.data.totalPipeline).toBe(25000);
  });

  it('3. Export JSON and CSV endpoints return owner-filtered results for ORGANIZATION caller', async () => {
    const jsonRes = await request(app.getHttpServer())
      .get(`/api/deals/export?ownerId=${repUserId.toString()}`)
      .set('Cookie', [adminCookie])
      .expect(HttpStatus.OK);

    const body = jsonRes.body as ApiDealListBody;
    expect(body.success).toBe(true);
    expect(body.data.length).toBe(1);
    expect(body.data[0]?.title).toContain('Smoke Deal Rep 1');

    const csvRes = await request(app.getHttpServer())
      .get(`/api/deals/export/csv?ownerId=${repUserId.toString()}`)
      .set('Cookie', [adminCookie])
      .expect(HttpStatus.OK);

    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain('Smoke Deal Rep 1');
    expect(csvRes.text).not.toContain('Smoke Deal Rep 2');
    expect(csvRes.text).not.toContain('Soft Deleted');
  });

  it('4. Restricted SELF caller cannot retrieve another owner deals via list, forecast, or export', async () => {
    const listRes = await request(app.getHttpServer())
      .get(`/api/deals?ownerId=${otherRepUserId.toString()}`)
      .set('Cookie', [repCookie])
      .expect(HttpStatus.OK);
    expect((listRes.body as ApiDealListBody).data).toEqual([]);

    const forecastRes = await request(app.getHttpServer())
      .get(
        `/api/deals/forecast?ownerId=${otherRepUserId.toString()}&currency=USD`,
      )
      .set('Cookie', [repCookie])
      .expect(HttpStatus.OK);
    expect((forecastRes.body as ApiForecastBody).data.count).toBe(0);

    const exportRes = await request(app.getHttpServer())
      .get(`/api/deals/export?ownerId=${otherRepUserId.toString()}`)
      .set('Cookie', [repCookie])
      .expect(HttpStatus.OK);
    expect((exportRes.body as ApiDealListBody).data).toEqual([]);
  });
});
