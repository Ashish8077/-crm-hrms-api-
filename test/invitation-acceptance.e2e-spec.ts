import {
  HttpStatus,
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { getStorageToken, ThrottlerGuard } from '@nestjs/throttler';
import { ValidationError } from 'class-validator';
import cookieParser from 'cookie-parser';
import { Connection, Model, Types } from 'mongoose';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { AppError } from '../src/common/errors/app-error';
import { ErrorCode } from '../src/common/errors/error-codes';
import { GlobalExceptionFilter } from '../src/common/filters/global-exception.filter';
import { TokenUtil } from '../src/common/utils/crypto/token.util';
import { PasswordUtil } from '../src/common/utils/password.util';
import { mapValidationErrors } from '../src/common/validation/validation-error.mapper';
import {
  Branch,
  BranchDocument,
} from '../src/modules/branches/schemas/branch.schema';
import {
  Department,
  DepartmentDocument,
} from '../src/modules/departments/schemas/department.schema';
import {
  Designation,
  DesignationDocument,
} from '../src/modules/designations/schemas/designation.schema';
import {
  EmploymentStatus,
  EmploymentType,
} from '../src/modules/employees/constants/employee.constant';
import {
  InvitationTokenStatus,
  OnboardingStatus,
} from '../src/modules/employees/constants/onboarding.constant';
import {
  Employee,
  EmployeeDocument,
} from '../src/modules/employees/schemas/employee.schema';
import {
  InvitationToken,
  InvitationTokenDocument,
} from '../src/modules/employees/schemas/invitation-token.schema';
import {
  InvitationEmailService,
  type SendInvitationEmailOptions,
} from '../src/modules/employees/services/invitation-email.service';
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

function assertIsolatedLocalMongoUri(): void {
  const uri = process.env.MONGODB_URI || '';
  const isLocal =
    uri.startsWith('mongodb://127.0.0.1:') ||
    uri.startsWith('mongodb://localhost:');
  if (!isLocal || process.env.E2E_ISOLATED_DB !== 'true') {
    throw new Error(
      'Refusing to run live E2E test without E2E_ISOLATED_DB=true and an explicit local mongodb://127.0.0.1 or mongodb://localhost MONGODB_URI.',
    );
  }
}

describe('Invitation Acceptance Flow (E2E - Isolated Local DB)', () => {
  let app: INestApplication<App>;
  let origin = 'http://localhost:3001';
  let employeeModel: Model<EmployeeDocument>;
  let invitationTokenModel: Model<InvitationTokenDocument>;
  let userModel: Model<UserDocument>;
  let roleModel: Model<RoleDocument>;
  let permissionModel: Model<PermissionDocument>;
  let departmentModel: Model<DepartmentDocument>;
  let designationModel: Model<DesignationDocument>;
  let branchModel: Model<BranchDocument>;

  const sentEmails: SendInvitationEmailOptions[] = [];
  let hrCookies: string[] = [];
  let departmentId: Types.ObjectId;
  let designationId: Types.ObjectId;
  let branchId: Types.ObjectId;
  let defaultEmployeeRoleId: Types.ObjectId;

  const extractCookies = (
    setCookieHeader: string[] | string | undefined,
  ): string[] => {
    if (!setCookieHeader) return [];
    const list = Array.isArray(setCookieHeader)
      ? setCookieHeader
      : [setCookieHeader];
    return list.map((raw) => raw.split(';')[0]);
  };

  const createEmployeeViaApi = async (
    workEmail: string,
    firstName = 'Alice',
    lastName = 'Hire',
  ) => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/employees')
      .set('Origin', origin)
      .set('Cookie', hrCookies)
      .send({
        firstName,
        lastName,
        workEmail,
        dateOfJoining: '2026-12-01T00:00:00.000Z',
        departmentId: departmentId.toString(),
        designationId: designationId.toString(),
        branchId: branchId.toString(),
        employmentType: EmploymentType.FULL_TIME,
      })
      .expect(HttpStatus.CREATED);
    return (
      res.body as {
        success: boolean;
        data: { id: string; employeeCode: string };
      }
    ).data;
  };

  const sendInviteViaApi = async (employeeId: string) => {
    const beforeCount = sentEmails.length;
    await request(app.getHttpServer())
      .post(`/api/v1/employees/${employeeId}/invite`)
      .set('Origin', origin)
      .set('Cookie', hrCookies)
      .expect(HttpStatus.CREATED);
    const payload = sentEmails[beforeCount];
    if (!payload) {
      throw new Error(
        'Expected InvitationEmailService.sendInvitationEmail to be called',
      );
    }
    return payload;
  };

  beforeAll(async () => {
    assertIsolatedLocalMongoUri();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(getStorageToken())
      .useValue({
        increment: () =>
          Promise.resolve({
            totalHits: 0,
            timeToExpire: 0,
            isBlocked: false,
            timeToBlockExpire: 0,
          }),
      })
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .overrideProvider(InvitationEmailService)
      .useValue({
        sendInvitationEmail: jest.fn((payload: SendInvitationEmailOptions) => {
          sentEmails.push(payload);
          return Promise.resolve(true);
        }),
      })
      .compile();

    app = moduleFixture.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI });
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
        exceptionFactory: (errors: ValidationError[]) => {
          const details = mapValidationErrors(errors);
          return new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Request validation failed',
            HttpStatus.BAD_REQUEST,
            details,
          );
        },
      }),
    );
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();

    const configService = app.get(ConfigService);
    const allowedOrigins =
      configService.get<string[]>('app.corsAllowedOrigins') ?? [];
    if (allowedOrigins.length > 0) {
      origin = allowedOrigins[0];
    }

    const dbConnection = app.get<Connection>(getConnectionToken());
    await dbConnection.dropDatabase();

    employeeModel = app.get<Model<EmployeeDocument>>(
      getModelToken(Employee.name),
    );
    invitationTokenModel = app.get<Model<InvitationTokenDocument>>(
      getModelToken(InvitationToken.name),
    );
    userModel = app.get<Model<UserDocument>>(getModelToken(User.name));
    roleModel = app.get<Model<RoleDocument>>(getModelToken(Role.name));
    permissionModel = app.get<Model<PermissionDocument>>(
      getModelToken(Permission.name),
    );
    departmentModel = app.get<Model<DepartmentDocument>>(
      getModelToken(Department.name),
    );
    designationModel = app.get<Model<DesignationDocument>>(
      getModelToken(Designation.name),
    );
    branchModel = app.get<Model<BranchDocument>>(getModelToken(Branch.name));

    await employeeModel.ensureIndexes();
    await invitationTokenModel.ensureIndexes();
    await userModel.ensureIndexes();
    await roleModel.ensureIndexes();

    const perms = await permissionModel.insertMany([
      {
        module: PermissionModule.EMPLOYEES,
        action: PermissionAction.VIEW,
        key: 'employees.view',
        isActive: true,
      },
      {
        module: PermissionModule.EMPLOYEES,
        action: PermissionAction.CREATE,
        key: 'employees.create',
        isActive: true,
      },
      {
        module: PermissionModule.EMPLOYEES,
        action: PermissionAction.ASSIGN,
        key: 'employees.assign',
        isActive: true,
      },
      {
        module: PermissionModule.EMPLOYEES,
        action: PermissionAction.DELETE,
        key: 'employees.delete',
        isActive: true,
      },
      {
        module: PermissionModule.ATTENDANCE,
        action: PermissionAction.CREATE,
        key: 'attendance.create',
        isActive: true,
      },
    ]);

    const hrRole = await roleModel.create({
      name: 'HR Admin Test',
      key: 'hr-admin-test',
      permissionIds: perms
        .filter((p) => p.key.startsWith('employees.'))
        .map((p) => p._id),
      isSystemRole: false,
      isDefault: false,
      isActive: true,
    });

    const empRole = await roleModel.create({
      name: 'Employee',
      key: SystemRole.EMPLOYEE,
      permissionIds: perms
        .filter((p) => p.key === 'attendance.create')
        .map((p) => p._id),
      isSystemRole: false,
      isDefault: true,
      isActive: true,
    });
    defaultEmployeeRoleId = empRole._id;

    const hrPasswordHash = await PasswordUtil.hash('HrAdmin@1234!');
    await userModel.create({
      email: 'hr.admin@company.test',
      passwordHash: hrPasswordHash,
      roleIds: [hrRole._id],
      status: UserStatus.ACTIVE,
      deletedAt: null,
    });

    const dept = await departmentModel.create({
      name: 'Engineering',
      isActive: true,
      deletedAt: null,
    });
    const desig = await designationModel.create({
      name: 'Engineer',
      isActive: true,
      deletedAt: null,
    });
    const branch = await branchModel.create({
      name: 'HQ',
      isActive: true,
      deletedAt: null,
    });
    departmentId = dept._id;
    designationId = desig._id;
    branchId = branch._id;

    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .send({ email: 'hr.admin@company.test', password: 'HrAdmin@1234!' })
      .expect(HttpStatus.OK);
    hrCookies = extractCookies(loginRes.headers['set-cookie']);
  }, 60000);

  afterAll(async () => {
    if (app) {
      const dbConnection = app.get<Connection>(getConnectionToken());
      await dbConnection.dropDatabase();
      await app.close();
    }
  });

  beforeEach(() => {
    sentEmails.length = 0;
  });

  it('Scenario 1: Valid employee create -> invite -> accept-invite -> login -> /auth/me & /employees/me', async () => {
    const emp = await createEmployeeViaApi('valid.hire@company.test');
    const dirRes = await request(app.getHttpServer())
      .get('/api/v1/employees')
      .set('Cookie', hrCookies)
      .expect(HttpStatus.OK);
    const listed = (dirRes.body as { data: Array<{ id: string }> }).data.find(
      (item) => item.id === emp.id,
    );
    expect(listed).toBeDefined();

    const invitePayload = await sendInviteViaApi(emp.id);
    const tokenHash = TokenUtil.hashToken(invitePayload.rawToken);
    const storedToken = await invitationTokenModel
      .findOne({ tokenHash })
      .select('+tokenHash')
      .lean()
      .exec();
    expect(storedToken).toBeDefined();
    expect(storedToken?.employeeId.toString()).toBe(emp.id);

    const empDocBefore = await employeeModel.findById(emp.id).lean().exec();
    expect(empDocBefore).toBeDefined();
    expect(empDocBefore?.deletedAt).toBeNull();

    const acceptRes = await request(app.getHttpServer())
      .post('/api/v1/auth/accept-invite')
      .set('Origin', origin)
      .send({
        token: invitePayload.rawToken,
        password: 'NewHirePassword123!',
      })
      .expect(HttpStatus.OK);

    const employeeCookies = extractCookies(acceptRes.headers['set-cookie']);
    expect(employeeCookies.length).toBeGreaterThan(0);

    const meRes = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Cookie', employeeCookies)
      .expect(HttpStatus.OK);
    expect((meRes.body as { email: string }).email).toBe(
      'valid.hire@company.test',
    );

    const empMeRes = await request(app.getHttpServer())
      .get('/api/v1/employees/me')
      .set('Cookie', employeeCookies)
      .expect(HttpStatus.OK);
    expect((empMeRes.body as { data: { id: string } }).data.id).toBe(emp.id);

    const reloginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Origin', origin)
      .send({
        email: 'valid.hire@company.test',
        password: 'NewHirePassword123!',
      })
      .expect(HttpStatus.OK);
    expect((reloginRes.body as { success: boolean }).success).toBe(true);
  });

  it('Scenario 1b: Employee document with omitted deletedAt field still activates cleanly', async () => {
    const emp = await createEmployeeViaApi('legacy.hire@company.test');
    const invite = await sendInviteViaApi(emp.id);
    await employeeModel.updateOne(
      { _id: new Types.ObjectId(emp.id) },
      { $unset: { deletedAt: '' } },
    );

    const acceptRes = await request(app.getHttpServer())
      .post('/api/v1/auth/accept-invite')
      .set('Origin', origin)
      .send({
        token: invite.rawToken,
        password: 'NewHirePassword123!',
      })
      .expect(HttpStatus.OK);
    expect((acceptRes.body as { success: boolean }).success).toBe(true);

    const empAfter = await employeeModel.findById(emp.id).lean().exec();
    expect(empAfter?.userId).toBeTruthy();
    expect(empAfter?.onboardingStatus).toBe(OnboardingStatus.IN_PROGRESS);
  });

  it('Scenario 2: Missing employee record returns 404', async () => {
    const rawToken = TokenUtil.generateInvitationToken();
    await invitationTokenModel.create({
      employeeId: new Types.ObjectId(),
      email: 'ghost@company.test',
      tokenHash: TokenUtil.hashToken(rawToken),
      status: InvitationTokenStatus.PENDING,
      expiresAt: new Date(Date.now() + 86400000),
      acceptedAt: null,
    });

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/accept-invite')
      .set('Origin', origin)
      .send({ token: rawToken, password: 'NewHirePassword123!' })
      .expect(HttpStatus.NOT_FOUND);
    expect((res.body as { error: { message: string } }).error.message).toBe(
      'Employee record not found or has been deleted',
    );
  });

  it('Scenario 3: Soft-deleted employee rejects acceptance (both direct soft-delete and DELETE endpoint)', async () => {
    const empA = await createEmployeeViaApi('softdel.a@company.test');
    const inviteA = await sendInviteViaApi(empA.id);
    await employeeModel.updateOne(
      { _id: new Types.ObjectId(empA.id) },
      { $set: { deletedAt: new Date() } },
    );

    const resA = await request(app.getHttpServer())
      .post('/api/v1/auth/accept-invite')
      .set('Origin', origin)
      .send({ token: inviteA.rawToken, password: 'NewHirePassword123!' })
      .expect(HttpStatus.NOT_FOUND);
    expect((resA.body as { error: { message: string } }).error.message).toBe(
      'Employee record not found or has been deleted',
    );

    const empB = await createEmployeeViaApi('softdel.b@company.test');
    const inviteB = await sendInviteViaApi(empB.id);
    await request(app.getHttpServer())
      .delete(`/api/v1/employees/${empB.id}`)
      .set('Origin', origin)
      .set('Cookie', hrCookies)
      .expect(HttpStatus.OK);

    const resB = await request(app.getHttpServer())
      .post('/api/v1/auth/accept-invite')
      .set('Origin', origin)
      .send({ token: inviteB.rawToken, password: 'NewHirePassword123!' })
      .expect(HttpStatus.BAD_REQUEST);
    expect((resB.body as { error: { message: string } }).error.message).toBe(
      'Invitation token has been revoked',
    );
  });

  it('Scenario 4-7: Invalid, expired, revoked, and already-accepted tokens return 400 with distinct messages', async () => {
    // 4. Invalid token
    const invalidRes = await request(app.getHttpServer())
      .post('/api/v1/auth/accept-invite')
      .set('Origin', origin)
      .send({
        token: 'nonexistent-token-123456',
        password: 'NewHirePassword123!',
      })
      .expect(HttpStatus.BAD_REQUEST);
    expect(
      (invalidRes.body as { error: { message: string } }).error.message,
    ).toBe('Invalid or expired invitation token');

    // 5. Expired token
    const empExp = await createEmployeeViaApi('expired.hire@company.test');
    const inviteExp = await sendInviteViaApi(empExp.id);
    await invitationTokenModel.updateOne(
      { tokenHash: TokenUtil.hashToken(inviteExp.rawToken) },
      { $set: { expiresAt: new Date(Date.now() - 60000) } },
    );
    const expRes = await request(app.getHttpServer())
      .post('/api/v1/auth/accept-invite')
      .set('Origin', origin)
      .send({ token: inviteExp.rawToken, password: 'NewHirePassword123!' })
      .expect(HttpStatus.BAD_REQUEST);
    expect((expRes.body as { error: { message: string } }).error.message).toBe(
      'Invitation token has expired',
    );

    // 6. Revoked token (via resend)
    const inviteResent = await sendInviteViaApi(empExp.id);
    await request(app.getHttpServer())
      .post(`/api/v1/employees/${empExp.id}/invite/resend`)
      .set('Origin', origin)
      .set('Cookie', hrCookies)
      .expect(HttpStatus.CREATED);
    const revokedRes = await request(app.getHttpServer())
      .post('/api/v1/auth/accept-invite')
      .set('Origin', origin)
      .send({ token: inviteResent.rawToken, password: 'NewHirePassword123!' })
      .expect(HttpStatus.BAD_REQUEST);
    expect(
      (revokedRes.body as { error: { message: string } }).error.message,
    ).toBe('Invitation token has been revoked');

    // 7. Already accepted
    const latestInvite = sentEmails[sentEmails.length - 1];
    if (!latestInvite) {
      throw new Error('Expected resent invitation email to be captured');
    }
    await request(app.getHttpServer())
      .post('/api/v1/auth/accept-invite')
      .set('Origin', origin)
      .send({ token: latestInvite.rawToken, password: 'NewHirePassword123!' })
      .expect(HttpStatus.OK);
    const acceptedAgainRes = await request(app.getHttpServer())
      .post('/api/v1/auth/accept-invite')
      .set('Origin', origin)
      .send({ token: latestInvite.rawToken, password: 'NewHirePassword123!' })
      .expect(HttpStatus.BAD_REQUEST);
    expect(
      (acceptedAgainRes.body as { error: { message: string } }).error.message,
    ).toBe('Invitation token has already been accepted');
  });

  it('Scenario 8: Already-linked employee rejects with 409', async () => {
    const emp = await createEmployeeViaApi('linked.hire@company.test');
    const invite = await sendInviteViaApi(emp.id);
    await employeeModel.updateOne(
      { _id: new Types.ObjectId(emp.id) },
      {
        $set: {
          userId: new Types.ObjectId(),
          onboardingStatus: OnboardingStatus.IN_PROGRESS,
        },
      },
    );

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/accept-invite')
      .set('Origin', origin)
      .send({ token: invite.rawToken, password: 'NewHirePassword123!' })
      .expect(HttpStatus.CONFLICT);
    expect((res.body as { error: { message: string } }).error.message).toBe(
      'Employee is already linked to a user account',
    );
  });

  it('Scenario 9: Missing or inactive default Employee role rejects cleanly with 500', async () => {
    const emp = await createEmployeeViaApi('norole.hire@company.test');
    const invite = await sendInviteViaApi(emp.id);
    await roleModel.updateOne(
      { _id: defaultEmployeeRoleId },
      { $set: { isActive: false } },
    );

    try {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/accept-invite')
        .set('Origin', origin)
        .send({ token: invite.rawToken, password: 'NewHirePassword123!' })
        .expect(HttpStatus.INTERNAL_SERVER_ERROR);
      expect(
        (res.body as { error: { message: string } }).error.message,
      ).toContain('Default Employee role is not configured');
    } finally {
      await roleModel.updateOne(
        { _id: defaultEmployeeRoleId },
        { $set: { isActive: true } },
      );
    }
  });

  it('Scenario 10: Concurrent acceptance attempts allow only one success and reject duplicates without corrupting data', async () => {
    const emp = await createEmployeeViaApi('race.hire@company.test');
    const invite = await sendInviteViaApi(emp.id);

    const [res1, res2] = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/auth/accept-invite')
        .set('Origin', origin)
        .send({ token: invite.rawToken, password: 'NewHirePassword123!' }),
      request(app.getHttpServer())
        .post('/api/v1/auth/accept-invite')
        .set('Origin', origin)
        .send({ token: invite.rawToken, password: 'NewHirePassword123!' }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses[0]).toBe(HttpStatus.OK);
    expect([HttpStatus.BAD_REQUEST, HttpStatus.CONFLICT]).toContain(
      statuses[1],
    );

    const usersCount = await userModel.countDocuments({
      email: 'race.hire@company.test',
    });
    expect(usersCount).toBe(1);
    const empDoc = await employeeModel.findById(emp.id).lean().exec();
    expect(empDoc?.userId).toBeTruthy();
    expect(empDoc?.onboardingStatus).toBe(OnboardingStatus.IN_PROGRESS);
    expect(empDoc?.employmentStatus).toBe(EmploymentStatus.PENDING_APPROVAL);
  });
});
