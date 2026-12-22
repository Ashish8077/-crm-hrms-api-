import { HttpStatus } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';
import { EmployeesService } from '../employees.service';
import { EmployeeRepository } from '../repositories/employee.repository';
import { EmployeeStatusHistoryRepository } from '../repositories/employee-status-history.repository';
import { InvitationTokenRepository } from '../repositories/invitation-token.repository';
import {
  Employee,
  EmployeeDocument,
  EmployeeSchema,
} from '../schemas/employee.schema';
import {
  EmployeeStatusHistory,
  EmployeeStatusHistoryDocument,
  EmployeeStatusHistorySchema,
} from '../schemas/employee-status-history.schema';
import {
  InvitationToken,
  InvitationTokenDocument,
  InvitationTokenSchema,
} from '../schemas/invitation-token.schema';
import {
  Department,
  DepartmentDocument,
  DepartmentSchema,
} from '../../departments/schemas/department.schema';
import { DepartmentRepository } from '../../departments/repositories/department.repository';
import {
  Designation,
  DesignationDocument,
  DesignationSchema,
} from '../../designations/schemas/designation.schema';
import { DesignationRepository } from '../../designations/repositories/designation.repository';
import {
  Branch,
  BranchDocument,
  BranchSchema,
} from '../../branches/schemas/branch.schema';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import {
  Team,
  TeamDocument,
  TeamSchema,
} from '../../teams/schemas/team.schema';
import { TeamRepository } from '../../teams/repositories/team.repository';
import {
  AuditLog,
  AuditLogDocument,
  AuditLogSchema,
} from '../../audit-logs/schemas/audit-log.schema';
import { AuditLogRepository } from '../../audit-logs/repositories/audit-log.repository';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { UserRepository } from '../../users/repositories/user.repository';
import { RoleRepository } from '../../roles/repositories/role.repository';
import { PermissionRepository } from '../../permissions/repositories/permission.repository';
import { InvitationEmailService } from '../services/invitation-email.service';
import {
  EmploymentStatus,
  EmploymentType,
} from '../constants/employee.constant';
import { OnboardingStatus } from '../constants/onboarding.constant';
import { ErrorCode } from '../../../common/errors/error-codes';
import { CreateEmployeeDto } from '../dto/create-employee.dto';

const EXPECTED_QA_DB = 'crm_hrms_emp_code_qa';

function resolveVerifiedLoopbackQaUri(): string | null {
  const rawUri = process.env.MONGODB_URI?.trim();
  if (!rawUri) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUri);
  } catch {
    throw new Error('Invalid MONGODB_URI for real-DB QA suite');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname !== '127.0.0.1' && hostname !== 'localhost') {
    throw new Error(
      `Refusing non-loopback MongoDB host '${hostname}' in QA integration suite`,
    );
  }

  const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
  if (dbName !== EXPECTED_QA_DB) {
    throw new Error(
      `Refusing database '${dbName}'. Expected isolated QA database '${EXPECTED_QA_DB}'`,
    );
  }

  return rawUri;
}

describe('EmployeeCode (Mandatory Manual) - Real MongoDB Replica Set Integration', () => {
  jest.setTimeout(60000);

  let connection: Connection | null = null;
  let employeeModel: Model<EmployeeDocument>;
  let statusHistoryModel: Model<EmployeeStatusHistoryDocument>;
  let invitationTokenModel: Model<InvitationTokenDocument>;
  let departmentModel: Model<DepartmentDocument>;
  let designationModel: Model<DesignationDocument>;
  let branchModel: Model<BranchDocument>;
  let teamModel: Model<TeamDocument>;
  let auditLogModel: Model<AuditLogDocument>;

  let employeeRepository: EmployeeRepository;
  let service: EmployeesService;

  const actorId = new Types.ObjectId();
  const metadata = { ipAddress: '127.0.0.1', userAgent: 'jest-real-db' };

  const createdEmployeeIds: Types.ObjectId[] = [];
  const createdDepartmentIds: Types.ObjectId[] = [];
  const createdDesignationIds: Types.ObjectId[] = [];
  const createdBranchIds: Types.ObjectId[] = [];
  const createdTeamIds: Types.ObjectId[] = [];
  let deptAId!: Types.ObjectId;
  let deptBId!: Types.ObjectId;
  let desigId!: Types.ObjectId;
  let branchAId!: Types.ObjectId;
  let branchBId!: Types.ObjectId;

  const runPrefix = `ECQA_${Date.now()}`;

  const cleanupCreatedEmployees = async () => {
    if (!connection) return;
    if (createdEmployeeIds.length > 0) {
      await employeeModel.deleteMany({ _id: { $in: createdEmployeeIds } });
      createdEmployeeIds.length = 0;
    }
  };

  beforeAll(async () => {
    const uri = resolveVerifiedLoopbackQaUri();
    if (!uri) {
      return;
    }

    connection = await mongoose
      .createConnection(uri, {
        serverSelectionTimeoutMS: 8000,
        connectTimeoutMS: 10000,
      })
      .asPromise();

    const hello = await connection.db!.admin().command({ hello: 1 });
    if (!hello?.setName) {
      throw new Error(
        'Local MongoDB must be running as a replica set for transactions',
      );
    }

    employeeModel = connection.model<EmployeeDocument>(
      Employee.name,
      EmployeeSchema,
    );
    statusHistoryModel = connection.model<EmployeeStatusHistoryDocument>(
      EmployeeStatusHistory.name,
      EmployeeStatusHistorySchema,
    );
    invitationTokenModel = connection.model<InvitationTokenDocument>(
      InvitationToken.name,
      InvitationTokenSchema,
    );
    departmentModel = connection.model<DepartmentDocument>(
      Department.name,
      DepartmentSchema,
    );
    designationModel = connection.model<DesignationDocument>(
      Designation.name,
      DesignationSchema,
    );
    branchModel = connection.model<BranchDocument>(Branch.name, BranchSchema);
    teamModel = connection.model<TeamDocument>(Team.name, TeamSchema);
    auditLogModel = connection.model<AuditLogDocument>(
      AuditLog.name,
      AuditLogSchema,
    );

    await Promise.all([
      employeeModel.createIndexes(),
      invitationTokenModel.createIndexes(),
      departmentModel.createIndexes(),
      designationModel.createIndexes(),
      branchModel.createIndexes(),
      teamModel.createIndexes(),
    ]);

    employeeRepository = new EmployeeRepository(employeeModel);
    const statusHistoryRepo = new EmployeeStatusHistoryRepository(
      statusHistoryModel,
    );
    const departmentRepo = new DepartmentRepository(departmentModel);
    const designationRepo = new DesignationRepository(designationModel);
    const branchRepo = new BranchRepository(branchModel);
    const teamRepo = new TeamRepository(teamModel);
    const auditLogsService = new AuditLogsService(
      new AuditLogRepository(auditLogModel),
    );
    const invitationTokenRepo = new InvitationTokenRepository(
      invitationTokenModel,
    );

    const stubUserRepo = {
      findById: jest.fn().mockResolvedValue(null),
    } as unknown as UserRepository;
    const stubRoleRepo = {
      findByIds: jest.fn().mockResolvedValue([]),
    } as unknown as RoleRepository;
    const stubPermissionRepo = {
      findByIds: jest.fn().mockResolvedValue([]),
    } as unknown as PermissionRepository;
    const stubEmailService = {
      sendInvitationEmail: jest.fn().mockResolvedValue(true),
    } as unknown as InvitationEmailService;

    service = new EmployeesService(
      employeeRepository,
      statusHistoryRepo,
      departmentRepo,
      designationRepo,
      branchRepo,
      teamRepo,
      stubUserRepo,
      stubRoleRepo,
      stubPermissionRepo,
      auditLogsService,
      invitationTokenRepo,
      stubEmailService,
      connection,
    );

    const [deptA, deptB, desig, branchA, branchB] = await Promise.all([
      departmentRepo.create({
        name: `${runPrefix}_DeptA`,
        isActive: true,
        deletedAt: null,
      }),
      departmentRepo.create({
        name: `${runPrefix}_DeptB`,
        isActive: true,
        deletedAt: null,
      }),
      designationRepo.create({
        name: `${runPrefix}_Engineer`,
        isActive: true,
        deletedAt: null,
      }),
      branchRepo.create({
        name: `${runPrefix}_BranchA`,
        isActive: true,
        deletedAt: null,
      }),
      branchRepo.create({
        name: `${runPrefix}_BranchB`,
        isActive: true,
        deletedAt: null,
      }),
    ]);

    deptAId = deptA._id;
    deptBId = deptB._id;
    desigId = desig._id;
    branchAId = branchA._id;
    branchBId = branchB._id;

    createdDepartmentIds.push(deptAId, deptBId);
    createdDesignationIds.push(desigId);
    createdBranchIds.push(branchAId, branchBId);
  });

  afterEach(async () => {
    await cleanupCreatedEmployees();
    if (connection) {
      await invitationTokenModel.deleteMany({
        email: new RegExp(`^${runPrefix.toLowerCase()}`),
      });
      await auditLogModel.deleteMany({ actorId });
    }
  });

  afterAll(async () => {
    if (!connection) return;
    await cleanupCreatedEmployees();
    await teamModel.deleteMany({ _id: { $in: createdTeamIds } });
    await departmentModel.deleteMany({ _id: { $in: createdDepartmentIds } });
    await designationModel.deleteMany({ _id: { $in: createdDesignationIds } });
    await branchModel.deleteMany({ _id: { $in: createdBranchIds } });
    await auditLogModel.deleteMany({ actorId });
    await connection.close();
  });

  it('requires manual employeeCode, accepts flexible company-approved formats, and enforces org-wide uniqueness & soft-delete reservation', async () => {
    if (!connection) return;

    // Missing/empty/whitespace rejected cleanly
    for (const badRaw of [undefined, null, '', '   ']) {
      await expect(
        service.create(
          {
            ...(badRaw !== undefined ? { employeeCode: badRaw } : {}),
            firstName: 'Missing',
            lastName: 'Code',
            workEmail: `${runPrefix.toLowerCase()}.missing@qa.local`,
            dateOfJoining: new Date('2026-04-01'),
            departmentId: deptAId.toString(),
            designationId: desigId.toString(),
            branchId: branchAId.toString(),
            employmentType: EmploymentType.FULL_TIME,
          } as CreateEmployeeDto,
          actorId,
          metadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: HttpStatus.BAD_REQUEST,
      });
    }

    const [webTeam, smsTeam] = await Promise.all([
      teamModel.create({
        name: `${runPrefix}_WEB`,
        departmentId: deptAId,
        isActive: true,
        deletedAt: null,
      }),
      teamModel.create({
        name: `${runPrefix}_SMS`,
        departmentId: deptBId,
        isActive: true,
        deletedAt: null,
      }),
    ]);
    createdTeamIds.push(webTeam._id, smsTeam._id);

    const formats: Array<[string, string, string]> = [
      ['  web/2026/06  ', 'WEB/2026/06', webTeam._id.toString()],
      ['WEB/2026/056', 'WEB/2026/056', webTeam._id.toString()],
      ['sms-001', 'SMS-001', smsTeam._id.toString()],
      ['emp001', 'EMP001', smsTeam._id.toString()],
      ['noida_hr_001', 'NOIDA_HR_001', webTeam._id.toString()],
      ['staff.001', 'STAFF.001', webTeam._id.toString()],
    ];

    for (let i = 0; i < formats.length; i++) {
      const [inputCode, expectedCode, teamId] = formats[i];
      const created = await service.create(
        {
          employeeCode: inputCode,
          firstName: `Emp${i}`,
          lastName: 'Manual',
          workEmail: `${runPrefix.toLowerCase()}.fmt.${i}@qa.local`,
          dateOfJoining: new Date('2026-04-01'),
          departmentId:
            teamId === smsTeam._id.toString()
              ? deptBId.toString()
              : deptAId.toString(),
          designationId: desigId.toString(),
          branchId: branchAId.toString(),
          teamId,
          employmentType: EmploymentType.FULL_TIME,
        },
        actorId,
        metadata,
      );
      createdEmployeeIds.push(new Types.ObjectId(created.id));
      expect(created.employeeCode).toBe(expectedCode);
    }

    // Duplicate across different team and different case rejected with 409 CONFLICT
    await expect(
      service.create(
        {
          employeeCode: 'web/2026/056',
          firstName: 'CrossTeam',
          lastName: 'Dup',
          workEmail: `${runPrefix.toLowerCase()}.crossteamdup@qa.local`,
          dateOfJoining: new Date('2026-04-01'),
          departmentId: deptBId.toString(),
          designationId: desigId.toString(),
          branchId: branchBId.toString(),
          teamId: smsTeam._id.toString(),
          employmentType: EmploymentType.FULL_TIME,
        },
        actorId,
        metadata,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      statusCode: HttpStatus.CONFLICT,
      message: 'Employee code already exists',
    });

    // Immutability across update / transfer / invitation / onboarding / soft delete
    const targetId = createdEmployeeIds[0];
    const updated = await service.update(
      targetId,
      {
        departmentId: deptBId.toString(),
        branchId: branchBId.toString(),
        teamId: smsTeam._id.toString(),
        firstName: 'UpdatedName',
      },
      actorId,
      metadata,
    );
    expect(updated.employeeCode).toBe('WEB/2026/06');

    const inviteRes = await service.inviteEmployee(targetId, actorId, metadata);
    expect(inviteRes.onboardingStatus).toBe(OnboardingStatus.INVITED);

    const linked = await employeeRepository.linkUserAndActivateAccount(
      targetId,
      new Types.ObjectId(),
    );
    expect(linked?.employeeCode).toBe('WEB/2026/06');
    expect(linked?.onboardingStatus).toBe(OnboardingStatus.IN_PROGRESS);

    // Soft-deleted code cannot be reused
    const smsEmpId = createdEmployeeIds[2];
    await service.delete(smsEmpId, actorId, metadata);
    const deletedDoc = await employeeModel.findById(smsEmpId).lean();
    expect(deletedDoc?.deletedAt).toBeTruthy();
    expect(deletedDoc?.employeeCode).toBe('SMS-001');

    await expect(
      service.create(
        {
          employeeCode: 'sms-001',
          firstName: 'Reuse',
          lastName: 'Attempt',
          workEmail: `${runPrefix.toLowerCase()}.reuse@qa.local`,
          dateOfJoining: new Date('2026-04-01'),
          departmentId: deptAId.toString(),
          designationId: desigId.toString(),
          branchId: branchAId.toString(),
          employmentType: EmploymentType.FULL_TIME,
        },
        actorId,
        metadata,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      statusCode: HttpStatus.CONFLICT,
    });
  });

  it('allows only one winner when concurrent requests submit the same manual employeeCode', async () => {
    if (!connection) return;

    const raceCode = `RACE/${Date.now()}`;
    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, (_, i) =>
        service.create(
          {
            employeeCode: i % 2 === 0 ? raceCode : raceCode.toLowerCase(),
            firstName: `Race${i}`,
            lastName: 'User',
            workEmail: `${runPrefix.toLowerCase()}.race.${i}@qa.local`,
            dateOfJoining: new Date('2026-04-01'),
            departmentId: deptAId.toString(),
            designationId: desigId.toString(),
            branchId: branchAId.toString(),
            employmentType: EmploymentType.FULL_TIME,
          },
          actorId,
          metadata,
        ),
      ),
    );

    const fulfilled = outcomes.filter(
      (
        res,
      ): res is PromiseFulfilledResult<
        Awaited<ReturnType<EmployeesService['create']>>
      > => res.status === 'fulfilled',
    );
    const rejected = outcomes.filter((res) => res.status === 'rejected');

    for (const item of fulfilled) {
      createdEmployeeIds.push(new Types.ObjectId(item.value.id));
    }

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(4);
    expect(fulfilled[0].value.employeeCode).toBe(raceCode);
    for (const rej of rejected) {
      expect(rej.reason).toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });
    }
  });

  it('persists full Edit Employee update payload, preserves immutable employeeCode, enforces workEmail uniqueness, and keeps directory/detail consistent', async () => {
    if (!connection) return;

    const teamDoc = await teamModel.create({
      name: `${runPrefix}_EditTeam`,
      departmentId: deptBId,
      isActive: true,
      deletedAt: null,
    });
    createdTeamIds.push(teamDoc._id);

    const manager = await service.create(
      {
        employeeCode: `${runPrefix}/MGR/01`,
        firstName: 'Ashish',
        lastName: 'Manager',
        workEmail: `${runPrefix.toLowerCase()}.manager@qa.local`,
        dateOfJoining: new Date('2026-01-10'),
        departmentId: deptAId.toString(),
        designationId: desigId.toString(),
        branchId: branchAId.toString(),
        employmentType: EmploymentType.FULL_TIME,
      },
      actorId,
      metadata,
    );
    createdEmployeeIds.push(new Types.ObjectId(manager.id));
    await employeeModel.updateOne(
      { _id: new Types.ObjectId(manager.id) },
      { $set: { employmentStatus: EmploymentStatus.ACTIVE } },
    );

    const target = await service.create(
      {
        employeeCode: `${runPrefix}/2026/08`,
        firstName: 'Disha',
        lastName: 'Tiwari',
        workEmail: `${runPrefix.toLowerCase()}.disha@qa.local`,
        dateOfJoining: new Date('2026-02-01'),
        departmentId: deptAId.toString(),
        designationId: desigId.toString(),
        branchId: branchAId.toString(),
        employmentType: EmploymentType.FULL_TIME,
        isRemoteAllowed: false,
      },
      actorId,
      metadata,
    );
    createdEmployeeIds.push(new Types.ObjectId(target.id));

    const invite = await service.inviteEmployee(
      new Types.ObjectId(target.id),
      actorId,
      metadata,
    );
    expect(invite.email).toBe(target.workEmail);

    // Update using exact frontend Edit Employee payload (no employeeCode)
    const updatedEmail = `${runPrefix.toLowerCase()}.disha.updated@qa.local`;
    const updated = await service.update(
      new Types.ObjectId(target.id),
      {
        firstName: 'Disha',
        lastName: 'Sharma',
        workEmail: updatedEmail,
        dateOfJoining: new Date('2026-02-15'),
        departmentId: deptBId.toString(),
        designationId: desigId.toString(),
        branchId: branchBId.toString(),
        teamId: teamDoc._id.toString(),
        reportingManagerId: manager.id,
        employmentType: EmploymentType.CONTRACT,
        isRemoteAllowed: true,
      },
      actorId,
      metadata,
    );

    expect(updated.employeeCode).toBe(`${runPrefix}/2026/08`);
    expect(updated.lastName).toBe('Sharma');
    expect(updated.workEmail).toBe(updatedEmail);
    expect(updated.departmentId).toBe(deptBId.toString());
    expect(updated.branchId).toBe(branchBId.toString());
    expect(updated.teamId).toBe(teamDoc._id.toString());
    expect(updated.reportingManagerId).toBe(manager.id);
    expect(updated.employmentType).toBe(EmploymentType.CONTRACT);
    expect(updated.isRemoteAllowed).toBe(true);

    // Verify fresh MongoDB persistence and directory/detail consistency
    const persistedDoc = await employeeModel.findById(target.id).lean();
    expect(persistedDoc?.employeeCode).toBe(`${runPrefix}/2026/08`);
    expect(persistedDoc?.lastName).toBe('Sharma');
    expect(persistedDoc?.workEmail).toBe(updatedEmail);
    expect(persistedDoc?.isRemoteAllowed).toBe(true);

    const detail = await service.getById(new Types.ObjectId(target.id));
    expect(detail.lastName).toBe('Sharma');
    expect(detail.employeeCode).toBe(`${runPrefix}/2026/08`);

    const directory = await service.list({
      search: `${runPrefix}/2026/08`,
      page: 1,
      limit: 10,
    });
    expect(directory.data).toHaveLength(1);
    expect(directory.data[0].lastName).toBe('Sharma');
    expect(directory.data[0].workEmail).toBe(updatedEmail);

    // Duplicate workEmail conflict rejected with 409 and preserves existing record
    await expect(
      service.update(
        new Types.ObjectId(target.id),
        { workEmail: manager.workEmail },
        actorId,
        metadata,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      statusCode: HttpStatus.CONFLICT,
    });

    // Clearing optional teamId and reportingManagerId with null persists cleanly
    const cleared = await service.update(
      new Types.ObjectId(target.id),
      { teamId: null, reportingManagerId: null },
      actorId,
      metadata,
    );
    expect(cleared.teamId).toBeNull();
    expect(cleared.reportingManagerId).toBeNull();
  });
});
