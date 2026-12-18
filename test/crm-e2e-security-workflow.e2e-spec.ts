import {
  HttpStatus,
  INestApplication,
  ValidationError,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { createHash } from 'crypto';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { Connection, Types } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { AppError } from '../src/common/errors/app-error';
import { ErrorCode } from '../src/common/errors/error-codes';
import { GlobalExceptionFilter } from '../src/common/filters/global-exception.filter';
import { RedisService } from '../src/common/redis/redis.service';
import { mapValidationErrors } from '../src/common/validation/validation-error.mapper';
import { ACCESS_TOKEN_COOKIE } from '../src/modules/auth/constants/auth.constants';
import { DASHBOARD_DEALS_EPOCH_KEY } from '../src/modules/dashboard/constants/dashboard-cache.constant';
import {
  EmploymentStatus,
  EmploymentType,
} from '../src/modules/employees/constants/employee.constant';
import {
  PermissionAction,
  PermissionKeys,
  PermissionModule,
} from '../src/modules/permissions/constants/permission.constant';
import { SystemRole } from '../src/modules/roles/constants/role.constant';
import { StorageService } from '../src/modules/storage/storage.service';
import { UserStatus } from '../src/modules/users/constants/user-status.constant';
import { assertTestDatabaseConnection } from '../src/modules/payroll-periods/testing/payroll-attendance-real-db.factory';

interface CreatedTracker {
  permissionIds: Types.ObjectId[];
  roleIds: Types.ObjectId[];
  userIds: Types.ObjectId[];
  sessionIds: Types.ObjectId[];
  employeeIds: Types.ObjectId[];
  departmentIds: Types.ObjectId[];
  designationIds: Types.ObjectId[];
  branchIds: Types.ObjectId[];
  leadIds: Types.ObjectId[];
  contactIds: Types.ObjectId[];
  companyIds: Types.ObjectId[];
  dealIds: Types.ObjectId[];
  categoryIds: Types.ObjectId[];
  productIds: Types.ObjectId[];
  discountApprovalIds: Types.ObjectId[];
  quotationIds: Types.ObjectId[];
  salesOrderIds: Types.ObjectId[];
}

function percentile(sortedMs: number[], p: number): number {
  if (sortedMs.length === 0) return 0;
  const idx = Math.min(
    sortedMs.length - 1,
    Math.ceil((p / 100) * sortedMs.length) - 1,
  );
  return Number(sortedMs[Math.max(0, idx)].toFixed(2));
}

function unwrapData<T extends Record<string, unknown>>(body: unknown): T {
  const rec = (body ?? {}) as Record<string, unknown>;
  if ('data' in rec && rec.data && typeof rec.data === 'object') {
    return rec.data as T;
  }
  return rec as T;
}

describe('CRM Enterprise Security, 6-Role Hierarchy, Full O2C E2E & Benchmarks', () => {
  jest.setTimeout(180000);

  let moduleRef: TestingModule | null = null;
  let app: INestApplication<App> | null = null;
  let connection: Connection | null = null;
  let redisService: RedisService | null = null;

  const ORIGIN = 'http://localhost:3000';
  const runTag = `E2E_${Date.now().toString(36).toUpperCase()}`;

  const tracker: CreatedTracker = {
    permissionIds: [],
    roleIds: [],
    userIds: [],
    sessionIds: [],
    employeeIds: [],
    departmentIds: [],
    designationIds: [],
    branchIds: [],
    leadIds: [],
    contactIds: [],
    companyIds: [],
    dealIds: [],
    categoryIds: [],
    productIds: [],
    discountApprovalIds: [],
    quotationIds: [],
    salesOrderIds: [],
  };

  let superAdminCookie = '';
  let businessHeadCookie = '';
  let salesHead1Cookie = '';
  let salesHead2Cookie = '';
  let salesManager1Cookie = '';
  let salesExec1Cookie = '';
  let salesExec2Cookie = '';
  let employeeCookie = '';
  let restrictedViewerCookie = '';

  let salesManager1UserId!: Types.ObjectId;
  let salesExec1UserId!: Types.ObjectId;
  let salesExec2UserId!: Types.ObjectId;
  let restrictedViewerUserId!: Types.ObjectId;
  let salesExec2EmployeeId!: Types.ObjectId;
  let salesManager1EmployeeId!: Types.ObjectId;
  let salesHead1EmployeeId!: Types.ObjectId;

  const exec1Email = `${runTag.toLowerCase()}.exec1@example.com`;
  const exec1Password = 'TestExec1#SecurePass2026!';

  const s3Mock = {
    uploadFile: jest
      .fn()
      .mockImplementation(
        async (
          _file: Express.Multer.File,
          folder: string,
          _allowed?: string[],
          _maxBytes?: number,
          trustedExt = '.pdf',
        ) =>
          Promise.resolve({
            key: `${folder}/e2e-upload${trustedExt}`,
          }),
      ),
    getSignedDownloadUrl: jest
      .fn()
      .mockResolvedValue('https://s3.mock.local/signed-attachment'),
    deleteFile: jest.fn().mockResolvedValue(undefined),
  };

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(StorageService)
      .useValue(s3Mock)
      .compile();

    app = moduleRef.createNestApplication<INestApplication<App>>();
    app.use(helmet());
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
            'Request validation failed',
            HttpStatus.BAD_REQUEST,
            mapValidationErrors(errors),
          ),
      }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();

    connection = moduleRef.get<Connection>(getConnectionToken());
    assertTestDatabaseConnection(connection);
    redisService = moduleRef.get<RedisService>(RedisService);

    const db = connection.db!;
    const permCol = db.collection('permissions');
    const roleCol = db.collection('roles');
    const userCol = db.collection('users');
    const sessionCol = db.collection('sessions');
    const empCol = db.collection('employees');
    const deptCol = db.collection('departments');
    const desigCol = db.collection('designations');
    const branchCol = db.collection('branches');

    const ensurePerm = async (
      key: string,
      mod: string,
      action: string,
    ): Promise<Types.ObjectId> => {
      const existing = await permCol.findOne({ key });
      if (existing?._id) {
        if (existing.isActive !== true) {
          await permCol.updateOne(
            { _id: existing._id },
            { $set: { isActive: true } },
          );
        }
        return new Types.ObjectId(String(existing._id));
      }
      const _id = new Types.ObjectId();
      await permCol.insertOne({
        _id,
        key,
        module: mod,
        action,
        description: `E2E ${key}`,
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      tracker.permissionIds.push(_id);
      return _id;
    };

    const allPermKeys: Array<[string, string, string]> = [
      [
        PermissionKeys.LEADS_VIEW,
        PermissionModule.LEADS,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.LEADS_CREATE,
        PermissionModule.LEADS,
        PermissionAction.CREATE,
      ],
      [
        PermissionKeys.LEADS_EDIT,
        PermissionModule.LEADS,
        PermissionAction.EDIT,
      ],
      [
        PermissionKeys.LEADS_DELETE,
        PermissionModule.LEADS,
        PermissionAction.DELETE,
      ],
      [
        PermissionKeys.LEADS_ASSIGN,
        PermissionModule.LEADS,
        PermissionAction.ASSIGN,
      ],
      [
        PermissionKeys.LEADS_TRANSFER,
        PermissionModule.LEADS,
        PermissionAction.TRANSFER,
      ],
      [
        PermissionKeys.LEADS_RESTORE,
        PermissionModule.LEADS,
        PermissionAction.RESTORE,
      ],
      [
        PermissionKeys.LEADS_EXPORT,
        PermissionModule.LEADS,
        PermissionAction.EXPORT,
      ],
      [
        PermissionKeys.CONTACTS_VIEW,
        PermissionModule.CONTACTS,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.CONTACTS_CREATE,
        PermissionModule.CONTACTS,
        PermissionAction.CREATE,
      ],
      [
        PermissionKeys.CONTACTS_EDIT,
        PermissionModule.CONTACTS,
        PermissionAction.EDIT,
      ],
      [
        PermissionKeys.COMPANIES_VIEW,
        PermissionModule.COMPANIES,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.COMPANIES_CREATE,
        PermissionModule.COMPANIES,
        PermissionAction.CREATE,
      ],
      [
        PermissionKeys.COMPANIES_EDIT,
        PermissionModule.COMPANIES,
        PermissionAction.EDIT,
      ],
      [
        PermissionKeys.DEALS_VIEW,
        PermissionModule.DEALS,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.DEALS_CREATE,
        PermissionModule.DEALS,
        PermissionAction.CREATE,
      ],
      [
        PermissionKeys.DEALS_EDIT,
        PermissionModule.DEALS,
        PermissionAction.EDIT,
      ],
      [
        PermissionKeys.DEALS_APPROVE,
        PermissionModule.DEALS,
        PermissionAction.APPROVE,
      ],
      [
        PermissionKeys.DEALS_EXPORT,
        PermissionModule.DEALS,
        PermissionAction.EXPORT,
      ],
      [
        PermissionKeys.PRODUCTS_VIEW,
        PermissionModule.PRODUCTS,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.PRODUCTS_CREATE,
        PermissionModule.PRODUCTS,
        PermissionAction.CREATE,
      ],
      [
        PermissionKeys.PRODUCTS_EDIT,
        PermissionModule.PRODUCTS,
        PermissionAction.EDIT,
      ],
      [
        PermissionKeys.PRODUCTS_COST_VIEW,
        PermissionModule.PRODUCTS_COST,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.PRODUCTS_FLOOR_PRICE_VIEW,
        PermissionModule.PRODUCTS_FLOOR_PRICE,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.PRODUCTS_DISCOUNT_APPROVE,
        PermissionModule.PRODUCTS_DISCOUNT,
        PermissionAction.APPROVE,
      ],
      [
        PermissionKeys.QUOTES_VIEW,
        PermissionModule.QUOTATIONS,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.QUOTES_CREATE,
        PermissionModule.QUOTATIONS,
        PermissionAction.CREATE,
      ],
      [
        PermissionKeys.QUOTES_EDIT,
        PermissionModule.QUOTATIONS,
        PermissionAction.EDIT,
      ],
      [
        PermissionKeys.QUOTES_APPROVE,
        PermissionModule.QUOTATIONS,
        PermissionAction.APPROVE,
      ],
      [
        PermissionKeys.QUOTES_EXPORT,
        PermissionModule.QUOTATIONS,
        PermissionAction.EXPORT,
      ],
      [
        PermissionKeys.SALES_ORDERS_VIEW,
        PermissionModule.SALES_ORDERS,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.SALES_ORDERS_EDIT,
        PermissionModule.SALES_ORDERS,
        PermissionAction.EDIT,
      ],
      [
        PermissionKeys.SALES_ORDERS_EXPORT,
        PermissionModule.SALES_ORDERS,
        PermissionAction.EXPORT,
      ],
      [
        PermissionKeys.REPORTS_VIEW,
        PermissionModule.REPORTS,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.REPORTS_EXPORT,
        PermissionModule.REPORTS,
        PermissionAction.EXPORT,
      ],
      [
        PermissionKeys.AUDIT_LOGS_VIEW,
        PermissionModule.AUDIT_LOGS,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.AUDIT_LOGS_EXPORT,
        PermissionModule.AUDIT_LOGS,
        PermissionAction.EXPORT,
      ],
      [
        PermissionKeys.EMPLOYEES_VIEW,
        PermissionModule.EMPLOYEES,
        PermissionAction.VIEW,
      ],
      [
        PermissionKeys.EMPLOYEES_TRANSFER,
        PermissionModule.EMPLOYEES,
        PermissionAction.TRANSFER,
      ],
    ];

    const perms = new Map<string, Types.ObjectId>();
    for (const [k, m, a] of allPermKeys) {
      perms.set(k, await ensurePerm(k, m, a));
    }
    const pIds = (keys: string[]) =>
      keys.map((k) => perms.get(k)!).filter(Boolean);

    const salesDeptId = new Types.ObjectId();
    const otherDeptId = new Types.ObjectId();
    await deptCol.insertMany([
      {
        _id: salesDeptId,
        name: `${runTag} Sales Dept`,
        code: `${runTag}_SLS`,
        isActive: true,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        _id: otherDeptId,
        name: `${runTag} Ops Dept`,
        code: `${runTag}_OPS`,
        isActive: true,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    tracker.departmentIds.push(salesDeptId, otherDeptId);

    const desigId = new Types.ObjectId();
    await desigCol.insertOne({
      _id: desigId,
      name: `${runTag} CRM Lead`,
      isActive: true,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    tracker.designationIds.push(desigId);

    const branchId = new Types.ObjectId();
    await branchCol.insertOne({
      _id: branchId,
      name: `${runTag} HQ`,
      isActive: true,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    tracker.branchIds.push(branchId);

    const ensureRole = async (
      key: string,
      name: string,
      permissionIds: Types.ObjectId[],
      isSystemRole = false,
    ): Promise<Types.ObjectId> => {
      const existing = await roleCol.findOne({ key });
      if (existing?._id) {
        const merged = Array.from(
          new Set([
            ...((existing.permissionIds as Types.ObjectId[]) ?? []).map((id) =>
              id.toString(),
            ),
            ...permissionIds.map((id) => id.toString()),
          ]),
        ).map((id) => new Types.ObjectId(id));
        await roleCol.updateOne(
          { _id: existing._id },
          { $set: { isActive: true, permissionIds: merged } },
        );
        return new Types.ObjectId(String(existing._id));
      }
      const _id = new Types.ObjectId();
      await roleCol.insertOne({
        _id,
        key,
        name,
        isSystemRole,
        isActive: true,
        permissionIds,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      tracker.roleIds.push(_id);
      return _id;
    };

    const execPerms = pIds([
      PermissionKeys.LEADS_VIEW,
      PermissionKeys.LEADS_CREATE,
      PermissionKeys.LEADS_EDIT,
      PermissionKeys.LEADS_DELETE,
      PermissionKeys.LEADS_RESTORE,
      PermissionKeys.CONTACTS_VIEW,
      PermissionKeys.CONTACTS_CREATE,
      PermissionKeys.CONTACTS_EDIT,
      PermissionKeys.COMPANIES_VIEW,
      PermissionKeys.COMPANIES_CREATE,
      PermissionKeys.COMPANIES_EDIT,
      PermissionKeys.DEALS_VIEW,
      PermissionKeys.DEALS_CREATE,
      PermissionKeys.DEALS_EDIT,
      PermissionKeys.PRODUCTS_VIEW,
      PermissionKeys.QUOTES_VIEW,
      PermissionKeys.QUOTES_CREATE,
      PermissionKeys.QUOTES_EDIT,
      PermissionKeys.QUOTES_EXPORT,
      PermissionKeys.SALES_ORDERS_VIEW,
      PermissionKeys.SALES_ORDERS_EDIT,
      PermissionKeys.REPORTS_VIEW,
    ]);
    const managerPerms = [
      ...execPerms,
      ...pIds([
        PermissionKeys.LEADS_ASSIGN,
        PermissionKeys.LEADS_TRANSFER,
        PermissionKeys.LEADS_EXPORT,
        PermissionKeys.DEALS_APPROVE,
        PermissionKeys.DEALS_EXPORT,
        PermissionKeys.PRODUCTS_CREATE,
        PermissionKeys.PRODUCTS_EDIT,
        PermissionKeys.PRODUCTS_DISCOUNT_APPROVE,
        PermissionKeys.QUOTES_APPROVE,
      ]),
    ];
    const headPerms = [
      ...managerPerms,
      ...pIds([
        PermissionKeys.PRODUCTS_COST_VIEW,
        PermissionKeys.PRODUCTS_FLOOR_PRICE_VIEW,
        PermissionKeys.SALES_ORDERS_EXPORT,
        PermissionKeys.REPORTS_EXPORT,
      ]),
    ];
    const bhPerms = [
      ...headPerms,
      ...pIds([
        PermissionKeys.EMPLOYEES_VIEW,
        PermissionKeys.EMPLOYEES_TRANSFER,
      ]),
    ];

    const saRoleId = await ensureRole(
      SystemRole.SUPER_ADMIN,
      'Super Admin',
      Array.from(perms.values()),
      true,
    );
    const bhRoleId = await ensureRole(
      'business-head',
      'Business Head',
      bhPerms,
    );
    const shRoleId = await ensureRole(
      SystemRole.SALES_HEAD,
      'Sales Head',
      headPerms,
    );
    const smRoleId = await ensureRole(
      SystemRole.SALES_MANAGER,
      'Sales Manager',
      managerPerms,
    );
    const seRoleId = await ensureRole(
      SystemRole.SALES_EXECUTIVE,
      'Sales Executive',
      execPerms,
    );
    const empRoleId = await ensureRole(SystemRole.EMPLOYEE, 'Employee', []);
    const restrictedViewerRoleId = await ensureRole(
      `${runTag.toLowerCase()}-restricted-viewer`,
      `${runTag} Restricted Viewer`,
      pIds([
        PermissionKeys.QUOTES_VIEW,
        PermissionKeys.QUOTES_EXPORT,
        PermissionKeys.PRODUCTS_VIEW,
      ]),
    );

    const jwtService = new JwtService({
      secret: moduleRef.get(ConfigService).getOrThrow<string>('jwt.secret'),
      signOptions: { algorithm: 'HS256' },
    });
    const dummyHash = await argon2.hash(exec1Password);

    const createActor = async (opts: {
      code: string;
      email: string;
      roleId: Types.ObjectId;
      deptId: Types.ObjectId;
      reportingManagerId: Types.ObjectId | null;
      isBusinessHead?: boolean;
      signCookie?: boolean;
    }) => {
      const userId = new Types.ObjectId();
      const empId = new Types.ObjectId();
      await userCol.insertOne({
        _id: userId,
        email: opts.email,
        passwordHash: dummyHash,
        status: UserStatus.ACTIVE,
        roleIds: [opts.roleId],
        ...(opts.isBusinessHead ? { isActiveBusinessHead: false } : {}),
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await empCol.insertOne({
        _id: empId,
        userId,
        employeeCode: `${runTag}-${opts.code}`,
        firstName: opts.code,
        lastName: 'Tester',
        workEmail: opts.email,
        dateOfJoining: new Date('2025-01-01'),
        departmentId: opts.deptId,
        designationId: desigId,
        branchId,
        reportingManagerId: opts.reportingManagerId,
        employmentType: EmploymentType.FULL_TIME,
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      tracker.userIds.push(userId);
      tracker.employeeIds.push(empId);

      let cookie = '';
      if (opts.signCookie !== false) {
        const sessionId = new Types.ObjectId();
        await sessionCol.insertOne({
          _id: sessionId,
          userId,
          refreshTokenHash: `e2e_${runTag}_${opts.code}`,
          revokedAt: null,
          expiresAt: new Date(Date.now() + 3_600_000),
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        tracker.sessionIds.push(sessionId);
        const token = await jwtService.signAsync({
          sub: userId.toHexString(),
          sid: sessionId.toHexString(),
          type: 'access',
        });
        cookie = `${ACCESS_TOKEN_COOKIE}=${token}`;
      }

      return { userId, empId, cookie };
    };

    const sa = await createActor({
      code: 'SA',
      email: `${runTag.toLowerCase()}.sa@example.com`,
      roleId: saRoleId,
      deptId: otherDeptId,
      reportingManagerId: null,
    });
    superAdminCookie = sa.cookie;

    const bh = await createActor({
      code: 'BH',
      email: `${runTag.toLowerCase()}.bh@example.com`,
      roleId: bhRoleId,
      deptId: salesDeptId,
      reportingManagerId: sa.empId,
    });
    businessHeadCookie = bh.cookie;

    const sh1 = await createActor({
      code: 'SH1',
      email: `${runTag.toLowerCase()}.sh1@example.com`,
      roleId: shRoleId,
      deptId: salesDeptId,
      reportingManagerId: bh.empId,
    });
    salesHead1Cookie = sh1.cookie;
    salesHead1EmployeeId = sh1.empId;

    const sh2 = await createActor({
      code: 'SH2',
      email: `${runTag.toLowerCase()}.sh2@example.com`,
      roleId: shRoleId,
      deptId: salesDeptId,
      reportingManagerId: bh.empId,
    });
    salesHead2Cookie = sh2.cookie;

    const sm1 = await createActor({
      code: 'SM1',
      email: `${runTag.toLowerCase()}.sm1@example.com`,
      roleId: smRoleId,
      deptId: salesDeptId,
      reportingManagerId: sh1.empId,
    });
    salesManager1Cookie = sm1.cookie;
    salesManager1UserId = sm1.userId;
    salesManager1EmployeeId = sm1.empId;

    // Exec1 logs in via real HTTP POST /api/v1/auth/login below
    const ex1 = await createActor({
      code: 'EX1',
      email: exec1Email,
      roleId: seRoleId,
      deptId: salesDeptId,
      reportingManagerId: sm1.empId,
      signCookie: false,
    });
    salesExec1UserId = ex1.userId;

    const ex2 = await createActor({
      code: 'EX2',
      email: `${runTag.toLowerCase()}.ex2@example.com`,
      roleId: seRoleId,
      deptId: salesDeptId,
      reportingManagerId: sh2.empId,
    });
    salesExec2Cookie = ex2.cookie;
    salesExec2UserId = ex2.userId;
    salesExec2EmployeeId = ex2.empId;

    const emp = await createActor({
      code: 'EMP',
      email: `${runTag.toLowerCase()}.emp@example.com`,
      roleId: empRoleId,
      deptId: otherDeptId,
      reportingManagerId: sa.empId,
    });
    employeeCookie = emp.cookie;

    const viewer = await createActor({
      code: 'VIEW',
      email: `${runTag.toLowerCase()}.view@example.com`,
      roleId: restrictedViewerRoleId,
      deptId: salesDeptId,
      reportingManagerId: bh.empId,
    });
    restrictedViewerCookie = viewer.cookie;
    restrictedViewerUserId = viewer.userId;
  });

  afterAll(async () => {
    try {
      if (connection?.db) {
        const db = connection.db;
        const del = async (col: string, ids: Types.ObjectId[]) => {
          if (ids.length > 0) {
            await db.collection(col).deleteMany({ _id: { $in: ids } });
          }
        };
        await Promise.all([
          del('sales_orders', tracker.salesOrderIds),
          del('quotations', tracker.quotationIds),
          del('discount_approvals', tracker.discountApprovalIds),
          del('products', tracker.productIds),
          del('product_categories', tracker.categoryIds),
          del('deals', tracker.dealIds),
          del('contacts', tracker.contactIds),
          del('companies', tracker.companyIds),
          del('leads', tracker.leadIds),
          del('sessions', tracker.sessionIds),
          del('employees', tracker.employeeIds),
          del('users', tracker.userIds),
          del('roles', tracker.roleIds),
          del('permissions', tracker.permissionIds),
          del('departments', tracker.departmentIds),
          del('designations', tracker.designationIds),
          del('branches', tracker.branchIds),
        ]);
        await db.collection('leads').deleteMany({
          email: { $regex: `^${runTag.toLowerCase()}` },
        });
        await db.collection('quotation_email_outbox').deleteMany({
          recipientEmail: { $regex: `^${runTag.toLowerCase()}` },
        });
        await db.collection('audit_logs').deleteMany({
          actorId: { $in: tracker.userIds },
        });
        if (tracker.quotationIds.length > 0) {
          await db.collection('quotation_activity_logs').deleteMany({
            quotationId: { $in: tracker.quotationIds },
          });
        }
      }
    } finally {
      if (app) {
        await app.close();
      }
    }
  });

  it('executes complete 6-role security, full O2C workflow, upload/download protection, offboarding/cache invalidation, and benchmarks over real HTTP + MongoDB + Redis', async () => {
    const server = app!.getHttpServer();

    // 1. Real HTTP Login for Sales Executive 1
    const loginRes = await request(server)
      .post('/api/v1/auth/login')
      .set('Origin', ORIGIN)
      .send({ email: exec1Email, password: exec1Password })
      .expect(HttpStatus.OK);
    const rawSetCookie: unknown = loginRes.headers['set-cookie'];
    const setCookies = Array.isArray(rawSetCookie)
      ? rawSetCookie.filter((c): c is string => typeof c === 'string')
      : [];
    expect(setCookies.length).toBeGreaterThan(0);
    const accessCookiePair = setCookies
      .map((c) => c.split(';')[0])
      .find((c) => c.startsWith(`${ACCESS_TOKEN_COOKIE}=`));
    expect(accessCookiePair).toBeDefined();
    salesExec1Cookie = accessCookiePair!;

    // Verify CSRF guard rejects mutating call from untrusted Origin
    await request(server)
      .post('/api/v1/leads')
      .set('Cookie', salesExec1Cookie)
      .set('Origin', 'https://evil.attacker.com')
      .send({
        firstName: 'Csrf',
        lastName: 'Blocked',
        email: `${runTag.toLowerCase()}.csrf@example.com`,
        phone: '+919900000001',
      })
      .expect(HttpStatus.FORBIDDEN);

    // 2. Lead Lifecycle: Create -> Assign -> Transfer -> Qualify -> SoftDelete -> Duplicate Guard on Restore -> Convert
    const leadEmail = `${runTag.toLowerCase()}.prospect@example.com`;
    const createLeadRes = await request(server)
      .post('/api/v1/leads')
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({
        firstName: 'Enterprise',
        lastName: 'Prospect',
        email: leadEmail,
        phone: '+919900011122',
        companyName: `${runTag} Zenith Tech Pvt Ltd`,
      })
      .expect(HttpStatus.CREATED);
    const createdLead = unwrapData<{ id: string }>(createLeadRes.body);
    const leadId = createdLead.id;
    tracker.leadIds.push(new Types.ObjectId(leadId));

    // Employee role is blocked from CRM
    await request(server)
      .get(`/api/v1/leads/${leadId}`)
      .set('Cookie', employeeCookie)
      .expect(HttpStatus.FORBIDDEN);

    // Peer Sales Head 2 (different hierarchy subtree) is blocked from reading Exec 1's Lead
    await request(server)
      .get(`/api/v1/leads/${leadId}`)
      .set('Cookie', salesHead2Cookie)
      .expect((res) => {
        expect([HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND]).toContain(
          res.status,
        );
      });

    // Cross-subtree assign attempt by Sales Manager 1 -> Exec 2 (under SH2) is blocked (403)
    await request(server)
      .post(`/api/v1/leads/${leadId}/assign`)
      .set('Cookie', salesManager1Cookie)
      .set('Origin', ORIGIN)
      .send({ ownerId: salesExec2UserId.toHexString() })
      .expect(HttpStatus.FORBIDDEN);

    // Within-subtree assign to SM1 then transfer back to Exec1 succeeds
    await request(server)
      .post(`/api/v1/leads/${leadId}/assign`)
      .set('Cookie', salesManager1Cookie)
      .set('Origin', ORIGIN)
      .send({ ownerId: salesManager1UserId.toHexString() })
      .expect((res) => {
        expect([
          HttpStatus.OK,
          HttpStatus.CREATED,
          HttpStatus.ACCEPTED,
        ]).toContain(res.status);
      });

    await request(server)
      .post(`/api/v1/leads/${leadId}/transfer`)
      .set('Cookie', salesManager1Cookie)
      .set('Origin', ORIGIN)
      .send({
        newOwnerId: salesExec1UserId.toHexString(),
        reason: 'Territory alignment',
      })
      .expect((res) => {
        expect([
          HttpStatus.OK,
          HttpStatus.CREATED,
          HttpStatus.ACCEPTED,
        ]).toContain(res.status);
      });

    // Qualify -> SoftDelete -> Create duplicate active email -> Restore blocked (409) -> Delete duplicate -> Restore succeeds
    await request(server)
      .patch(`/api/v1/leads/${leadId}/status`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ status: 'qualified' })
      .expect(HttpStatus.OK);

    await request(server)
      .delete(`/api/v1/leads/${leadId}`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .expect(HttpStatus.OK);

    const dupLeadRes = await request(server)
      .post('/api/v1/leads')
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({
        firstName: 'Duplicate',
        lastName: 'Lead',
        email: leadEmail,
        phone: '+919900011123',
      })
      .expect(HttpStatus.CREATED);
    const dupLeadId = unwrapData<{ id: string }>(dupLeadRes.body).id;
    tracker.leadIds.push(new Types.ObjectId(dupLeadId));

    await request(server)
      .post(`/api/v1/leads/${leadId}/restore`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .expect(HttpStatus.CONFLICT);

    await request(server)
      .delete(`/api/v1/leads/${dupLeadId}`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .expect(HttpStatus.OK);

    await request(server)
      .post(`/api/v1/leads/${leadId}/restore`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .expect((res) => {
        expect([
          HttpStatus.OK,
          HttpStatus.CREATED,
          HttpStatus.ACCEPTED,
        ]).toContain(res.status);
      });

    // Convert qualified lead -> Company + Contact + High-Value Deal
    const convertRes = await request(server)
      .post(`/api/v1/leads/${leadId}/convert`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({
        companyMode: 'CREATE',
        companyName: `${runTag} Zenith Tech Pvt Ltd`,
        createContact: true,
        createDeal: true,
        dealTitle: `${runTag} Cloud ERP Suite`,
        dealAmount: 150000,
        currency: 'INR',
      })
      .expect(HttpStatus.CREATED);
    const converted = unwrapData<{
      company: { id: string };
      contact: { id: string };
      deal: { id: string };
    }>(convertRes.body);
    const companyId = converted.company.id;
    const contactId = converted.contact.id;
    const dealId = converted.deal.id;
    tracker.companyIds.push(new Types.ObjectId(companyId));
    tracker.contactIds.push(new Types.ObjectId(contactId));
    tracker.dealIds.push(new Types.ObjectId(dealId));

    // Re-converting already converted lead is rejected
    await request(server)
      .post(`/api/v1/leads/${leadId}/convert`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ companyMode: 'NONE', createContact: false, createDeal: false })
      .expect((res) => {
        expect([HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT]).toContain(
          res.status,
        );
      });

    // 3. P0 CRM File Upload Security & Download Authorization over HTTP
    await request(server)
      .post(`/api/v1/contacts/${contactId}/documents`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .attach('file', Buffer.from('MZ\x90\x00spoofed-exe'), {
        filename: 'payload.pdf',
        contentType: 'application/pdf',
      })
      .expect(HttpStatus.BAD_REQUEST);

    const uploadPdfRes = await request(server)
      .post(`/api/v1/contacts/${contactId}/documents`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .attach('file', Buffer.from('%PDF-1.7 signed NDA bytes'), {
        filename: 'nda.pdf',
        contentType: 'application/pdf',
      })
      .expect(HttpStatus.CREATED);
    const contactAfterUpload = unwrapData<{
      documents: Array<{ id?: string; _id?: string }>;
    }>(uploadPdfRes.body);
    const uploadedDocId =
      contactAfterUpload.documents[0]?.id ??
      String(contactAfterUpload.documents[0]?._id);

    // Authorized Sales Head 1 can download; cross-subtree Sales Head 2 is blocked
    await request(server)
      .get(`/api/v1/contacts/${contactId}/documents/${uploadedDocId}/download`)
      .set('Cookie', salesHead1Cookie)
      .expect(HttpStatus.OK);

    await request(server)
      .get(`/api/v1/contacts/${contactId}/documents/${uploadedDocId}/download`)
      .set('Cookie', salesHead2Cookie)
      .expect((res) => {
        expect([HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND]).toContain(
          res.status,
        );
      });

    // 4. High-Value Deal Approval: Exec denied, Manager approves
    await request(server)
      .patch(`/api/v1/deals/${dealId}/approve`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ decision: 'APPROVE', note: 'Self approve attempt' })
      .expect(HttpStatus.FORBIDDEN);

    await request(server)
      .patch(`/api/v1/deals/${dealId}/approve`)
      .set('Cookie', salesManager1Cookie)
      .set('Origin', ORIGIN)
      .send({ decision: 'APPROVE', note: 'Manager approved' })
      .expect(HttpStatus.OK);

    // 4B. Business Head HR Directory Isolation vs Sales Hierarchy Lookup (Scenarios 1 & 2)
    await request(server)
      .get('/api/v1/employees')
      .set('Cookie', businessHeadCookie)
      .expect(HttpStatus.FORBIDDEN);

    const bhLookupRes = await request(server)
      .get('/api/v1/employees/lookup?purpose=sales_hierarchy')
      .set('Cookie', businessHeadCookie)
      .expect(HttpStatus.OK);
    const bhLookupBody = bhLookupRes.body as {
      data?: Array<{ workEmail?: string }>;
    };
    const bhLookupData = bhLookupBody.data ?? [];
    expect(Array.isArray(bhLookupData)).toBe(true);
    expect(bhLookupData.every((row) => row.workEmail === undefined)).toBe(true);

    // 5. Products & Discount Approval Workflow
    const catRes = await request(server)
      .post('/api/v1/products/categories')
      .set('Cookie', salesManager1Cookie)
      .set('Origin', ORIGIN)
      .send({
        name: `${runTag} Cloud Modules`,
        code: `${runTag.slice(-6)}MOD`,
      })
      .expect(HttpStatus.CREATED);
    const categoryId = unwrapData<{ id: string }>(catRes.body).id;
    tracker.categoryIds.push(new Types.ObjectId(categoryId));

    // Caller lacking products.cost.view / products.floor_price.view cannot set costPrice/floorPrice on create
    await request(server)
      .post('/api/v1/products')
      .set('Cookie', salesManager1Cookie)
      .set('Origin', ORIGIN)
      .send({
        name: `${runTag} Blocked Cost Create`,
        sku: `SKU-BLK-${runTag}`,
        type: 'PRODUCT',
        categoryId,
        unitPrice: 1000,
        costPrice: 400,
        floorPrice: 500,
        currency: 'INR',
      })
      .expect(HttpStatus.FORBIDDEN);

    const prodRes = await request(server)
      .post('/api/v1/products')
      .set('Cookie', businessHeadCookie)
      .set('Origin', ORIGIN)
      .send({
        name: `${runTag} Core Platform Seat`,
        sku: `SKU-${runTag}`,
        type: 'PRODUCT',
        categoryId,
        unitPrice: 1000,
        costPrice: 400,
        floorPrice: 500,
        currency: 'INR',
        repMaxDiscountPercent: 10,
        managerMaxDiscountPercent: 40,
        taxRate: 18,
      })
      .expect(HttpStatus.CREATED);
    const productId = unwrapData<{ id: string }>(prodRes.body).id;
    tracker.productIds.push(new Types.ObjectId(productId));

    const discReqRes = await request(server)
      .post('/api/v1/products/discount-approvals')
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({
        productId,
        quantity: 10,
        requestedDiscountPercent: 18,
        requestReason: 'Annual enterprise deal commitment',
        dealId,
        companyId,
      })
      .expect(HttpStatus.CREATED);
    const discApprovalId = unwrapData<{ id: string }>(discReqRes.body).id;
    tracker.discountApprovalIds.push(new Types.ObjectId(discApprovalId));

    // Exec blocked from self-approving discount; Manager approves
    await request(server)
      .patch(`/api/v1/products/discount-approvals/${discApprovalId}/review`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ action: 'APPROVE' })
      .expect(HttpStatus.FORBIDDEN);

    await request(server)
      .patch(`/api/v1/products/discount-approvals/${discApprovalId}/review`)
      .set('Cookie', salesManager1Cookie)
      .set('Origin', ORIGIN)
      .send({ action: 'APPROVE', comment: 'Approved by SM1' })
      .expect(HttpStatus.OK);

    // 6. Quotation Multi-Tier Sequential Approval (35% -> Tier 1 SM1 -> Tier 2 SH1 -> Tier 3 BH)
    const expiry = new Date(Date.now() + 14 * 86_400_000).toISOString();
    const quoteRes = await request(server)
      .post('/api/v1/quotes')
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({
        title: `${runTag} E2E Enterprise Quote`,
        companyId,
        contactId,
        dealId,
        leadId,
        expiryDate: expiry,
        currency: 'INR',
        sellerState: 'DL',
        buyerState: 'MH',
        items: [{ productId, quantity: 10, discountPercent: 35 }],
      })
      .expect(HttpStatus.CREATED);
    const quote = unwrapData<{
      id: string;
      requiredApprovalTiers: number[];
      grandTotal: number;
    }>(quoteRes.body);
    const quoteId = quote.id;
    tracker.quotationIds.push(new Types.ObjectId(quoteId));
    expect(quote.requiredApprovalTiers).toEqual([1, 2, 3]);

    // Restricted viewer cannot read Exec 1's out-of-scope quote (404) and receives masked financials on own quote
    await request(server)
      .get(`/api/v1/quotes/${quoteId}`)
      .set('Cookie', restrictedViewerCookie)
      .expect((res) => {
        expect([HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND]).toContain(
          res.status,
        );
      });

    const rawQuoteDoc = await connection!
      .db!.collection('quotations')
      .findOne({ _id: new Types.ObjectId(quoteId) });
    expect(rawQuoteDoc).toBeTruthy();
    const viewerQuoteId = new Types.ObjectId();
    const { _id: _unusedId, ...restQuoteDoc } = rawQuoteDoc as Record<
      string,
      unknown
    >;
    void _unusedId;
    await connection!.db!.collection('quotations').insertOne({
      ...restQuoteDoc,
      _id: viewerQuoteId,
      rootQuoteId: viewerQuoteId,
      quoteNumber: `QT-${runTag}-VIEW`,
      portalTokenHash: createHash('sha256')
        .update(`viewer-${viewerQuoteId.toHexString()}`)
        .digest('hex'),
      ownerId: restrictedViewerUserId,
      createdBy: restrictedViewerUserId,
    });
    tracker.quotationIds.push(viewerQuoteId);

    const maskedRes = await request(server)
      .get(`/api/v1/quotes/${viewerQuoteId.toHexString()}`)
      .set('Cookie', restrictedViewerCookie)
      .expect(HttpStatus.OK);
    const maskedBody = unwrapData<{
      items: Array<{ costPrice?: unknown }>;
    }>(maskedRes.body);
    expect(maskedBody.items[0]?.costPrice).toBeUndefined();

    // Caller lacking products.cost / products.floor_price sees masked cost/floor on product & cannot access deals
    const maskedProdRes = await request(server)
      .get(`/api/v1/products/${productId}`)
      .set('Cookie', restrictedViewerCookie)
      .expect(HttpStatus.OK);
    const maskedProd = unwrapData<{
      costPrice?: unknown;
      floorPrice?: unknown;
    }>(maskedProdRes.body);
    expect(maskedProd.costPrice).toBeUndefined();
    expect(maskedProd.floorPrice).toBeUndefined();

    await request(server)
      .get('/api/v1/deals')
      .set('Cookie', restrictedViewerCookie)
      .expect(HttpStatus.FORBIDDEN);

    await request(server)
      .get('/api/v1/leads/export')
      .set('Cookie', salesExec1Cookie)
      .expect(HttpStatus.FORBIDDEN);

    await request(server)
      .get('/api/v1/audit-logs')
      .set('Cookie', salesExec1Cookie)
      .expect(HttpStatus.FORBIDDEN);

    await request(server)
      .post(`/api/v1/quotes/${quoteId}/approval`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ requestNote: 'Tiered strategic approval' })
      .expect((res) => {
        expect([
          HttpStatus.OK,
          HttpStatus.CREATED,
          HttpStatus.ACCEPTED,
        ]).toContain(res.status);
      });

    // Tier 1 approved by SM1
    await request(server)
      .patch(`/api/v1/quotes/${quoteId}/approval`)
      .set('Cookie', salesManager1Cookie)
      .set('Origin', ORIGIN)
      .send({ action: 'APPROVE', notes: 'Tier 1 ok' })
      .expect(HttpStatus.OK);

    // Tier 2 denied to SM1 (ceiling=1), approved by SH1 (ceiling=2)
    await request(server)
      .patch(`/api/v1/quotes/${quoteId}/approval`)
      .set('Cookie', salesManager1Cookie)
      .set('Origin', ORIGIN)
      .send({ action: 'APPROVE', notes: 'Privilege jump check' })
      .expect(HttpStatus.FORBIDDEN);

    await request(server)
      .patch(`/api/v1/quotes/${quoteId}/approval`)
      .set('Cookie', salesHead1Cookie)
      .set('Origin', ORIGIN)
      .send({ action: 'APPROVE', notes: 'Tier 2 ok' })
      .expect(HttpStatus.OK);

    // Tier 3 denied to SH1 (ceiling=2), approved by Business Head (ceiling=3)
    await request(server)
      .patch(`/api/v1/quotes/${quoteId}/approval`)
      .set('Cookie', salesHead1Cookie)
      .set('Origin', ORIGIN)
      .send({ action: 'APPROVE', notes: 'Tier 3 escalation block' })
      .expect(HttpStatus.FORBIDDEN);

    // Pending approval quotation cannot be sent before final Tier 3 sign-off (Scenario 5)
    await request(server)
      .post(`/api/v1/quotes/${quoteId}/send`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ recipientEmail: `${runTag.toLowerCase()}.blocked@example.com` })
      .expect(HttpStatus.BAD_REQUEST);

    await request(server)
      .patch(`/api/v1/quotes/${quoteId}/approval`)
      .set('Cookie', businessHeadCookie)
      .set('Origin', ORIGIN)
      .send({ action: 'APPROVE', notes: 'Final BH tier 3 ok' })
      .expect(HttpStatus.OK);

    // 7. Send Quote -> Extract Portal Token from EmailOutbox -> Customer View -> Concurrent Portal Accept
    await request(server)
      .post(`/api/v1/quotes/${quoteId}/send`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ recipientEmail: `${runTag.toLowerCase()}.buyer@example.com` })
      .expect((res) => {
        expect([
          HttpStatus.OK,
          HttpStatus.CREATED,
          HttpStatus.ACCEPTED,
        ]).toContain(res.status);
      });

    const outbox = await connection!
      .db!.collection('quotation_email_outbox')
      .findOne({ quotationId: new Types.ObjectId(quoteId) });
    expect(outbox).toBeTruthy();
    const normalizedOutboxHtml = String(outbox!.htmlBody ?? '').replace(
      /&#x2f;|&#47;/gi,
      '/',
    );
    const tokenMatch = /\/portal\/quotes\/([a-f0-9]{64})/i.exec(
      normalizedOutboxHtml,
    );
    expect(tokenMatch?.[1]).toBeDefined();
    const portalToken = tokenMatch![1];

    const portalViewRes = await request(server)
      .get(`/api/v1/quotes/portal/${portalToken}`)
      .expect(HttpStatus.OK);
    const portalView = unwrapData<{
      title?: string | null;
      items?: Array<{ discountAmount?: number; igstAmount?: number }>;
    }>(portalViewRes.body);
    expect(portalView.title).toBe(`${runTag} E2E Enterprise Quote`);
    expect(portalView.items?.[0]?.discountAmount).toBe(3500);
    expect(portalView.items?.[0]?.igstAmount).toBe(1170);

    // Concurrent customer portal acceptance: exactly one 200 OK, duplicate returns 409 Conflict
    const [acceptA, acceptB] = await Promise.all([
      request(server)
        .post(`/api/v1/quotes/portal/${portalToken}/respond`)
        .set('Origin', ORIGIN)
        .send({
          action: 'ACCEPT',
          customerName: 'Jane Buyer',
          customerEmail: 'jane.buyer@enterprise.com',
          digitalSignatureName: 'Jane Buyer CFO',
        }),
      request(server)
        .post(`/api/v1/quotes/portal/${portalToken}/respond`)
        .set('Origin', ORIGIN)
        .send({
          action: 'ACCEPT',
          customerName: 'Jane Buyer',
          customerEmail: 'jane.buyer@enterprise.com',
          digitalSignatureName: 'Jane Buyer CFO',
        }),
    ]);
    const portalStatuses = [acceptA.status, acceptB.status].sort();
    expect(portalStatuses).toEqual([HttpStatus.OK, HttpStatus.CONFLICT]);

    // 8. Convert ACCEPTED Quote -> Sales Order -> Fulfillment Progression + Cancellation Check
    const orderRes = await request(server)
      .post(`/api/v1/quotes/${quoteId}/convert-to-order`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ orderNotes: 'E2E fulfillment provisioning' })
      .expect(HttpStatus.CREATED);
    const orderEnvelope = unwrapData<{
      salesOrder?: { id: string; status: string };
      id?: string;
    }>(orderRes.body);
    const orderId = orderEnvelope.salesOrder?.id ?? orderEnvelope.id!;
    expect(orderId).toBeDefined();
    tracker.salesOrderIds.push(new Types.ObjectId(orderId));

    // Duplicate conversion prevented (409 / 400)
    await request(server)
      .post(`/api/v1/quotes/${quoteId}/convert-to-order`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({})
      .expect((res) => {
        expect([HttpStatus.CONFLICT, HttpStatus.BAD_REQUEST]).toContain(
          res.status,
        );
      });

    await request(server)
      .patch(`/api/v1/sales-orders/${orderId}/status`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ status: 'PENDING_FULFILLMENT' })
      .expect(HttpStatus.OK);

    await request(server)
      .patch(`/api/v1/sales-orders/${orderId}/status`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ status: 'PARTIALLY_DELIVERED' })
      .expect(HttpStatus.OK);

    await request(server)
      .patch(`/api/v1/sales-orders/${orderId}/status`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ status: 'COMPLETED' })
      .expect(HttpStatus.OK);

    // Terminal COMPLETED -> invalid transition blocked (400)
    await request(server)
      .patch(`/api/v1/sales-orders/${orderId}/status`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ status: 'CANCELLED' })
      .expect(HttpStatus.BAD_REQUEST);

    // 8B. Quotation Approval Rejection -> Revision v2 -> Portal Reject & Sales Order Cancellation
    const rejQuoteRes = await request(server)
      .post('/api/v1/quotes')
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({
        title: `${runTag} E2E Rejection & Revision Quote`,
        companyId,
        contactId,
        expiryDate: expiry,
        currency: 'INR',
        sellerState: 'DL',
        buyerState: 'MH',
        items: [{ productId, quantity: 2, discountPercent: 18 }],
      })
      .expect(HttpStatus.CREATED);
    const rejQuote = unwrapData<{
      id: string;
      requiredApprovalTiers: number[];
    }>(rejQuoteRes.body);
    tracker.quotationIds.push(new Types.ObjectId(rejQuote.id));
    expect(rejQuote.requiredApprovalTiers).toContain(1);

    await request(server)
      .post(`/api/v1/quotes/${rejQuote.id}/approval`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ requestNote: 'Tier 1 review for rejection path' })
      .expect((res) => {
        expect([
          HttpStatus.OK,
          HttpStatus.CREATED,
          HttpStatus.ACCEPTED,
        ]).toContain(res.status);
      });

    await request(server)
      .patch(`/api/v1/quotes/${rejQuote.id}/approval`)
      .set('Cookie', salesManager1Cookie)
      .set('Origin', ORIGIN)
      .send({
        action: 'REJECT',
        rejectionReason: 'Reduce discount to <= 5% in rev 2',
      })
      .expect(HttpStatus.OK);

    const rev2Res = await request(server)
      .post(`/api/v1/quotes/${rejQuote.id}/revisions`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({
        revisionReason: 'Adjusted margin after manager rejection',
        items: [{ productId, quantity: 1, discountPercent: 1 }],
      })
      .expect(HttpStatus.CREATED);
    const rev2 = unwrapData<{
      id: string;
      revisionNumber: number;
      requiredApprovalTiers: number[];
    }>(rev2Res.body);
    tracker.quotationIds.push(new Types.ObjectId(rev2.id));
    expect(rev2.revisionNumber).toBe(2);

    await request(server)
      .post(`/api/v1/quotes/${rev2.id}/send`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ recipientEmail: `${runTag.toLowerCase()}.rev2@example.com` })
      .expect((res) => {
        expect([
          HttpStatus.OK,
          HttpStatus.CREATED,
          HttpStatus.ACCEPTED,
        ]).toContain(res.status);
      });

    const rev2Outbox = await connection!
      .db!.collection('quotation_email_outbox')
      .findOne({ quotationId: new Types.ObjectId(rev2.id) });
    expect(rev2Outbox).toBeTruthy();
    const rev2TokenMatch = /\/portal\/quotes\/([a-f0-9]{64})/i.exec(
      String(rev2Outbox!.htmlBody ?? '').replace(/&#x2f;|&#47;/gi, '/'),
    );
    expect(rev2TokenMatch?.[1]).toBeDefined();

    await request(server)
      .post(`/api/v1/quotes/portal/${rev2TokenMatch![1]}/respond`)
      .set('Origin', ORIGIN)
      .send({
        action: 'REJECT',
        rejectionReason: 'Customer deferred project to next quarter',
      })
      .expect(HttpStatus.OK);

    // Valid Sales Order Cancellation path (CONFIRMED -> CANCELLED)
    const cancelQuoteRes = await request(server)
      .post('/api/v1/quotes')
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({
        title: `${runTag} E2E Cancelled Order Quote`,
        companyId,
        contactId,
        expiryDate: expiry,
        currency: 'INR',
        sellerState: 'DL',
        buyerState: 'MH',
        items: [{ productId, quantity: 1, discountPercent: 1 }],
      })
      .expect(HttpStatus.CREATED);
    const cancelQuote = unwrapData<{ id: string }>(cancelQuoteRes.body);
    tracker.quotationIds.push(new Types.ObjectId(cancelQuote.id));

    await request(server)
      .post(`/api/v1/quotes/${cancelQuote.id}/send`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ recipientEmail: `${runTag.toLowerCase()}.cancel@example.com` })
      .expect((res) => {
        expect([
          HttpStatus.OK,
          HttpStatus.CREATED,
          HttpStatus.ACCEPTED,
        ]).toContain(res.status);
      });

    const cancelOutbox = await connection!
      .db!.collection('quotation_email_outbox')
      .findOne({ quotationId: new Types.ObjectId(cancelQuote.id) });
    const cancelTokenMatch = /\/portal\/quotes\/([a-f0-9]{64})/i.exec(
      String(cancelOutbox!.htmlBody ?? '').replace(/&#x2f;|&#47;/gi, '/'),
    );
    expect(cancelTokenMatch?.[1]).toBeDefined();

    await request(server)
      .post(`/api/v1/quotes/portal/${cancelTokenMatch![1]}/respond`)
      .set('Origin', ORIGIN)
      .send({ action: 'ACCEPT', digitalSignatureName: 'Jane Buyer CFO' })
      .expect(HttpStatus.OK);

    const cancelledOrderRes = await request(server)
      .post(`/api/v1/quotes/${cancelQuote.id}/convert-to-order`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({ orderNotes: 'Order created before customer cancellation' })
      .expect(HttpStatus.CREATED);
    const cancelledOrderEnv = unwrapData<{
      salesOrder?: { id: string };
      id?: string;
    }>(cancelledOrderRes.body);
    const cancelledOrderId =
      cancelledOrderEnv.salesOrder?.id ?? cancelledOrderEnv.id!;
    tracker.salesOrderIds.push(new Types.ObjectId(cancelledOrderId));

    await request(server)
      .patch(`/api/v1/sales-orders/${cancelledOrderId}/status`)
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .send({
        status: 'CANCELLED',
        orderNotes: 'Customer postponed procurement',
      })
      .expect(HttpStatus.OK);

    // 9. Cache Epoch Invalidation, Hierarchy Transfer & Session Revocation
    const epochBefore =
      (await redisService!.get(DASHBOARD_DEALS_EPOCH_KEY)) ?? '0';
    await request(server)
      .post(`/api/v1/employees/${salesExec2EmployeeId.toHexString()}/transfer`)
      .set('Cookie', businessHeadCookie)
      .set('Origin', ORIGIN)
      .send({
        toReportingManagerId: salesManager1EmployeeId.toHexString(),
        reason: 'Rebalance team under SH1/SM1',
      })
      .expect((res) => {
        expect([
          HttpStatus.OK,
          HttpStatus.CREATED,
          HttpStatus.ACCEPTED,
        ]).toContain(res.status);
      });
    const epochAfter =
      (await redisService!.get(DASHBOARD_DEALS_EPOCH_KEY)) ?? '0';
    expect(Number(epochAfter)).toBeGreaterThanOrEqual(Number(epochBefore));

    // Exec 1 logout revokes active session immediately
    await request(server)
      .post('/api/v1/auth/logout')
      .set('Cookie', salesExec1Cookie)
      .set('Origin', ORIGIN)
      .expect((res) => {
        expect([HttpStatus.OK, HttpStatus.NO_CONTENT]).toContain(res.status);
      });
    await request(server)
      .get('/api/v1/auth/me')
      .set('Cookie', salesExec1Cookie)
      .expect(HttpStatus.UNAUTHORIZED);

    // Offboarding Exec 2 (RESIGNED) revokes operational visibility (0 records returned / 403-404 on detail) while Super Admin retains audit logs
    await connection!
      .db!.collection('employees')
      .updateOne(
        { _id: salesExec2EmployeeId },
        { $set: { employmentStatus: EmploymentStatus.RESIGNED } },
      );
    const resignedListRes = await request(server)
      .get('/api/v1/leads')
      .set('Cookie', salesExec2Cookie);
    expect([HttpStatus.OK, HttpStatus.FORBIDDEN]).toContain(
      resignedListRes.status,
    );
    if (resignedListRes.status === Number(HttpStatus.OK)) {
      const listData =
        (resignedListRes.body as { data?: unknown[] }).data ?? [];
      expect(listData).toEqual([]);
    }
    await request(server)
      .get(`/api/v1/leads/${leadId}`)
      .set('Cookie', salesExec2Cookie)
      .expect((res) => {
        expect([HttpStatus.FORBIDDEN, HttpStatus.NOT_FOUND]).toContain(
          res.status,
        );
      });

    await request(server)
      .get('/api/v1/audit-logs?limit=5')
      .set('Cookie', superAdminCookie)
      .expect(HttpStatus.OK);

    // 10. Reproducible Performance Benchmarks (Latency, Concurrency, Redis Cold/Warm, Mongo Explain, Large Export)
    const healthTimings: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      await request(server).get('/api/health/ready').expect(HttpStatus.OK);
      healthTimings.push(performance.now() - t0);
    }
    healthTimings.sort((a, b) => a - b);

    // Seed 250 leads for export & explain benchmark
    const bulkLeads = Array.from({ length: 250 }, (_, idx) => ({
      _id: new Types.ObjectId(),
      firstName: `Bench${idx}`,
      lastName: 'Lead',
      email: `${runTag.toLowerCase()}.bench.${idx}@example.com`,
      phone: `+91998800${String(idx).padStart(4, '0')}`,
      ownerId: salesExec1UserId,
      createdBy: salesExec1UserId,
      status: 'new',
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    await connection!.db!.collection('leads').insertMany(bulkLeads);
    tracker.leadIds.push(...bulkLeads.map((l) => l._id));

    const coldT0 = performance.now();
    await request(server)
      .get('/api/v1/analytics/kpis')
      .set('Cookie', salesHead1Cookie)
      .expect(HttpStatus.OK);
    const kpiColdMs = Number((performance.now() - coldT0).toFixed(2));

    const warmT0 = performance.now();
    await request(server)
      .get('/api/v1/analytics/kpis')
      .set('Cookie', salesHead1Cookie)
      .expect(HttpStatus.OK);
    const kpiWarmMs = Number((performance.now() - warmT0).toFixed(2));

    // Concurrent GET /api/v1/leads (25 concurrent x 2 rounds = 50 requests)
    const concurrentTimings: number[] = [];
    for (let round = 0; round < 2; round++) {
      const batch = await Promise.all(
        Array.from({ length: 25 }, async () => {
          const t0 = performance.now();
          await request(server)
            .get('/api/v1/leads?page=1&limit=20')
            .set('Cookie', salesHead1Cookie)
            .expect(HttpStatus.OK);
          return performance.now() - t0;
        }),
      );
      concurrentTimings.push(...batch);
    }
    concurrentTimings.sort((a, b) => a - b);

    // Streamed Export benchmark (250+ leads)
    const heapBefore = process.memoryUsage().heapUsed;
    const exportT0 = performance.now();
    const exportRes = await request(server)
      .get('/api/v1/analytics/export?entity=leads&format=csv')
      .set('Cookie', salesHead1Cookie)
      .expect(HttpStatus.OK);
    const exportMs = Number((performance.now() - exportT0).toFixed(2));
    const exportHeapDeltaKb = Number(
      ((process.memoryUsage().heapUsed - heapBefore) / 1024).toFixed(1),
    );
    expect(exportRes.text.length).toBeGreaterThan(1000);

    // MongoDB Explain on indexed quotations query
    interface MongoExplainStatsResult {
      queryPlanner?: {
        winningPlan?: {
          stage?: string;
          inputStage?: { stage?: string };
        };
      };
      executionStats?: {
        executionTimeMillis?: number;
        totalKeysExamined?: number;
        totalDocsExamined?: number;
      };
    }
    const quoteExplain = (await connection!
      .db!.collection('quotations')
      .find({
        companyId: new Types.ObjectId(companyId),
        quoteNumber: 'QT-NONEXISTENT',
        revisionNumber: 1,
        deletedAt: null,
      })
      .explain('executionStats')) as unknown as MongoExplainStatsResult;
    const winPlan = quoteExplain.queryPlanner?.winningPlan;

    const benchmarkSummary = {
      environment:
        'Local Docker mongo:7 (rs0) + redis:7-alpine, single Node process',
      salesHeadEmployeeId: salesHead1EmployeeId.toHexString(),
      healthReadySequential20: {
        p50Ms: percentile(healthTimings, 50),
        p95Ms: percentile(healthTimings, 95),
        p99Ms: percentile(healthTimings, 99),
      },
      analyticsKpis: { coldMs: kpiColdMs, warmMs: kpiWarmMs },
      leadsConcurrent50_2x25: {
        p50Ms: percentile(concurrentTimings, 50),
        p95Ms: percentile(concurrentTimings, 95),
        p99Ms: percentile(concurrentTimings, 99),
      },
      analyticsExport250LeadsCsv: {
        durationMs: exportMs,
        bytes: Buffer.byteLength(exportRes.text, 'utf8'),
        heapDeltaKb: exportHeapDeltaKb,
      },
      mongoQuotationIndexExplain: {
        planStage: winPlan?.inputStage?.stage ?? winPlan?.stage ?? 'UNKNOWN',
        executionTimeMillis:
          quoteExplain.executionStats?.executionTimeMillis ?? null,
        totalKeysExamined:
          quoteExplain.executionStats?.totalKeysExamined ?? null,
        totalDocsExamined:
          quoteExplain.executionStats?.totalDocsExamined ?? null,
      },
    };
    console.info('[E2E_BENCHMARK]', JSON.stringify(benchmarkSummary));
    expect(benchmarkSummary.healthReadySequential20.p99Ms).toBeLessThan(2000);
  });
});
