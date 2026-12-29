/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { Employee } from './schemas/employee.schema';
import { EmployeesService } from './employees.service';
import { EmployeeRepository } from './repositories/employee.repository';
import { EmployeeStatusHistoryRepository } from './repositories/employee-status-history.repository';
import { DepartmentRepository } from '../departments/repositories/department.repository';
import { DesignationRepository } from '../designations/repositories/designation.repository';
import { BranchRepository } from '../branches/repositories/branch.repository';
import { TeamRepository } from '../teams/repositories/team.repository';
import { UserRepository } from '../users/repositories/user.repository';
import { RoleRepository } from '../roles/repositories/role.repository';
import { PermissionRepository } from '../permissions/repositories/permission.repository';
import { PermissionModule } from '../permissions/constants/permission.constant';
import { SystemRole } from '../roles/constants/role.constant';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant';
import { getConnectionToken } from '@nestjs/mongoose';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  EmploymentStatus,
  EmploymentType,
} from './constants/employee.constant';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import {
  OnboardingStatus,
  InvitationTokenStatus,
  INVITATION_TOKEN_EXPIRY_DAYS,
} from './constants/onboarding.constant';
import { InvitationTokenRepository } from './repositories/invitation-token.repository';
import { InvitationEmailService } from './services/invitation-email.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { PayrollPeriodRepository } from '../payroll-periods/repositories/payroll-period.repository';
import { PayrollPeriodStatus } from '../payroll-periods/constants/payroll-period.constant';
import { PayrollPeriodLean } from '../payroll-periods/schemas/payroll-period.schema';

interface MockInvitationTokenRepository {
  create: jest.Mock;
  findActivePendingByEmployeeId: jest.Mock;
  revokePendingTokens: jest.Mock;
  expireOldPendingTokens: jest.Mock;
  findByTokenHash: jest.Mock;
  findLatestByEmployeeId: jest.Mock;
}

interface MockInvitationEmailService {
  sendInvitationEmail: jest.Mock;
}

interface MockRoleRepository {
  findByIds: jest.Mock;
}

interface MockPermissionRepository {
  findByIds: jest.Mock;
}

interface MockEmployeeRepository {
  create: jest.Mock;
  findById: jest.Mock;
  findByWorkEmail: jest.Mock;
  findByCode: jest.Mock;
  findList: jest.Mock;
  findLookup?: jest.Mock;
  updateById: jest.Mock;
  updateStatus: jest.Mock;
  softDelete: jest.Mock;
  findByUserId: jest.Mock;
  findSoftDeletedByUserId?: jest.Mock;
  hasActiveDirectReports: jest.Mock;
  findByReportingManager?: jest.Mock;
  getDirectReportOverview?: jest.Mock;
  clearReportingManagerForDirectReports: jest.Mock;
  updateOnboardingStatusIfEligible: jest.Mock;
}

interface MockEmployeeStatusHistoryRepository {
  create: jest.Mock;
  findByEmployeeId: jest.Mock;
}

interface MockDepartmentRepository {
  findById: jest.Mock;
  lockActiveById?: jest.Mock;
}

interface MockDesignationRepository {
  findById: jest.Mock;
  lockActiveById?: jest.Mock;
}

interface MockBranchRepository {
  findById: jest.Mock;
  lockActiveById?: jest.Mock;
}

interface MockTeamRepository {
  findById: jest.Mock;
  lockActiveById?: jest.Mock;
}

interface MockUserRepository {
  findById: jest.Mock;
  updateStatus: jest.Mock;
  updateRoles: jest.Mock;
}

interface MockAuditLogsService {
  createAuditLog: jest.Mock;
}

describe('EmployeesService', () => {
  let service: EmployeesService;
  let employeeRepo: MockEmployeeRepository;
  let employeeStatusHistoryRepo: MockEmployeeStatusHistoryRepository;
  let departmentRepo: MockDepartmentRepository;
  let designationRepo: MockDesignationRepository;
  let branchRepo: MockBranchRepository;
  let teamRepo: MockTeamRepository;
  let userRepo: MockUserRepository;
  let roleRepo: MockRoleRepository;
  let permissionRepo: MockPermissionRepository;
  let auditLogsService: MockAuditLogsService;
  let invitationTokenRepo: MockInvitationTokenRepository;
  let invitationEmailService: MockInvitationEmailService;
  let payrollPeriodRepo: {
    findLockedPeriodsForEmployeeMutation: jest.Mock;
    findCompletedPeriods: jest.Mock;
    lockCompletedPeriodById: jest.Mock;
    findLockedOverlappingPeriod: jest.Mock;
  };

  const mockSession = {
    withTransaction: jest
      .fn()
      .mockImplementation((cb: (session: unknown) => unknown) =>
        cb(mockSession),
      ),
    endSession: jest.fn(),
  };

  const mockConnection = {
    startSession: jest.fn().mockResolvedValue(mockSession),
  };

  const activeDepartment = {
    _id: new Types.ObjectId(),
    name: 'Engineering',
    isActive: true,
  };

  const inactiveDepartment = {
    _id: new Types.ObjectId(),
    name: 'Old Dept',
    isActive: false,
  };

  const activeDesignation = {
    _id: new Types.ObjectId(),
    name: 'Software Engineer',
    isActive: true,
  };

  const activeBranch = {
    _id: new Types.ObjectId(),
    name: 'HQ',
    isActive: true,
  };

  const activeTeam = {
    _id: new Types.ObjectId(),
    name: 'Backend',
    departmentId: activeDepartment._id,
    isActive: true,
  };

  const activeManager = {
    _id: new Types.ObjectId(),
    employeeCode: 'EMP-001',
    firstName: 'Manager',
    lastName: 'One',
    workEmail: 'manager@test.com',
    employmentStatus: EmploymentStatus.ACTIVE,
    reportingManagerId: null,
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    employeeRepo = {
      create: jest.fn(),
      findById: jest.fn(),
      findByWorkEmail: jest.fn(),
      findByCode: jest.fn(),
      findList: jest.fn(),
      findLookup: jest.fn().mockResolvedValue({
        data: [],
        meta: {
          page: 1,
          limit: 25,
          total: 0,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      }),
      updateById: jest.fn(),
      findByUserId: jest.fn(),
      findSoftDeletedByUserId: jest.fn().mockResolvedValue(null),
      hasActiveDirectReports: jest.fn().mockResolvedValue(false),
      updateStatus: jest.fn(),
      softDelete: jest.fn(),
      clearReportingManagerForDirectReports: jest.fn().mockResolvedValue(0),
      updateOnboardingStatusIfEligible: jest.fn(),
    };

    employeeStatusHistoryRepo = {
      create: jest.fn(),
      findByEmployeeId: jest.fn(),
    };

    departmentRepo = {
      findById: jest.fn(),
    };

    designationRepo = {
      findById: jest.fn(),
    };

    branchRepo = {
      findById: jest.fn(),
    };

    teamRepo = {
      findById: jest.fn(),
    };

    auditLogsService = {
      createAuditLog: jest.fn(),
    };

    userRepo = {
      findById: jest.fn().mockResolvedValue(null),
      updateStatus: jest.fn(),
      updateRoles: jest.fn().mockResolvedValue({}),
    };

    roleRepo = {
      findByIds: jest.fn().mockResolvedValue([]),
    };

    permissionRepo = {
      findByIds: jest.fn().mockResolvedValue([]),
    };

    invitationTokenRepo = {
      create: jest.fn(),
      findActivePendingByEmployeeId: jest.fn().mockResolvedValue(null),
      revokePendingTokens: jest.fn().mockResolvedValue(0),
      expireOldPendingTokens: jest.fn().mockResolvedValue(0),
      findByTokenHash: jest.fn().mockResolvedValue(null),
      findLatestByEmployeeId: jest.fn().mockResolvedValue(null),
    };

    invitationEmailService = {
      sendInvitationEmail: jest.fn().mockResolvedValue(true),
    };

    payrollPeriodRepo = {
      findLockedPeriodsForEmployeeMutation: jest.fn().mockResolvedValue([]),
      findCompletedPeriods: jest.fn().mockResolvedValue([]),
      lockCompletedPeriodById: jest.fn().mockResolvedValue({}),
      findLockedOverlappingPeriod: jest.fn().mockResolvedValue(null),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmployeesService,
        { provide: EmployeeRepository, useValue: employeeRepo },
        {
          provide: EmployeeStatusHistoryRepository,
          useValue: employeeStatusHistoryRepo,
        },
        { provide: DepartmentRepository, useValue: departmentRepo },
        { provide: DesignationRepository, useValue: designationRepo },
        { provide: BranchRepository, useValue: branchRepo },
        { provide: TeamRepository, useValue: teamRepo },
        { provide: UserRepository, useValue: userRepo },
        { provide: RoleRepository, useValue: roleRepo },
        { provide: PermissionRepository, useValue: permissionRepo },
        { provide: AuditLogsService, useValue: auditLogsService },
        { provide: InvitationTokenRepository, useValue: invitationTokenRepo },
        { provide: InvitationEmailService, useValue: invitationEmailService },
        { provide: PayrollPeriodRepository, useValue: payrollPeriodRepo },
        {
          provide: AuthorizationService,
          useValue: {
            resolveUserAuthContext: jest
              .fn()
              .mockImplementation(
                async (effectiveRoleIds: Types.ObjectId[]) => {
                  type MockRoleDoc = {
                    _id: Types.ObjectId;
                    key: string;
                    name?: string;
                    permissionIds?: Types.ObjectId[];
                  };
                  type MockPermDoc = { _id: Types.ObjectId; key: string };

                  if (!effectiveRoleIds || effectiveRoleIds.length === 0) {
                    return {
                      roles: [],
                      permissions: [],
                      access: {
                        hasCrmAccess: false,
                        hasHrmsAccess: false,
                        defaultRoute: null,
                      },
                    };
                  }
                  const typedRoleRepo = roleRepo as unknown as {
                    findActiveByIds?: (
                      ids: Types.ObjectId[],
                    ) => Promise<MockRoleDoc[]>;
                  };
                  const typedPermRepo = permissionRepo as unknown as {
                    findActiveByIds?: (
                      ids: Types.ObjectId[],
                    ) => Promise<MockPermDoc[]>;
                  };
                  const roles: MockRoleDoc[] =
                    (await typedRoleRepo.findActiveByIds?.(effectiveRoleIds)) ??
                    [];
                  const isSuperAdmin = roles.some(
                    (r) => r.key === (SystemRole.SUPER_ADMIN as string),
                  );
                  if (isSuperAdmin) {
                    return {
                      roles: roles.map((r) => ({
                        id: r._id.toString(),
                        key: r.key,
                        name: r.name ?? r.key,
                      })),
                      permissions: ['*'],
                      access: {
                        hasCrmAccess: true,
                        hasHrmsAccess: true,
                        defaultRoute: null,
                      },
                    };
                  }
                  const permIds = roles.flatMap((r) => r.permissionIds ?? []);
                  const perms: MockPermDoc[] = permIds.length
                    ? ((await typedPermRepo.findActiveByIds?.(permIds)) ?? [])
                    : [];
                  return {
                    roles: roles.map((r) => ({
                      id: r._id.toString(),
                      key: r.key,
                      name: r.name ?? r.key,
                    })),
                    permissions: perms.map((p) => p.key),
                    access: {
                      hasCrmAccess: false,
                      hasHrmsAccess: true,
                      defaultRoute: '/hrms',
                    },
                  };
                },
              ),
            resolveUserModuleAccess: jest.fn().mockResolvedValue({
              hasCrmAccess: false,
              hasHrmsAccess: true,
              defaultRoute: '/hrms',
            }),
            resolveUserModuleAccessByUserId: jest.fn().mockResolvedValue({
              hasCrmAccess: false,
              hasHrmsAccess: true,
              defaultRoute: '/hrms',
            }),
          },
        },
        { provide: getConnectionToken(), useValue: mockConnection },
      ],
    }).compile();

    service = module.get<EmployeesService>(EmployeesService);
  });

  describe('create', () => {
    const actorId = new Types.ObjectId();
    const metadata = { ipAddress: '127.0.0.1', userAgent: 'test-agent' };

    it('should create employee with PENDING_APPROVAL status, PENDING_INVITE onboarding status, and null userId', async () => {
      employeeRepo.findByWorkEmail.mockResolvedValue(null);
      employeeRepo.findByCode.mockResolvedValue(null);
      departmentRepo.findById.mockResolvedValue(activeDepartment);
      designationRepo.findById.mockResolvedValue(activeDesignation);
      branchRepo.findById.mockResolvedValue(activeBranch);

      const createdEmployeeDoc = {
        _id: new Types.ObjectId(),
        employeeCode: 'EMP-0010',
        firstName: 'Alice',
        lastName: 'Smith',
        workEmail: 'alice.smith@company.com',
        dateOfJoining: new Date('2026-03-01'),
        departmentId: activeDepartment._id,
        designationId: activeDesignation._id,
        branchId: activeBranch._id,
        teamId: null,
        reportingManagerId: null,
        employmentType: EmploymentType.FULL_TIME,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingStatus: OnboardingStatus.PENDING_INVITE,
        userId: null,
        skills: [],
        certifications: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      employeeRepo.create.mockResolvedValue(createdEmployeeDoc);

      const dto: CreateEmployeeDto = {
        employeeCode: 'EMP-0010',
        firstName: 'Alice',
        lastName: 'Smith',
        workEmail: 'alice.smith@company.com',
        dateOfJoining: new Date('2026-03-01'),
        departmentId: activeDepartment._id.toString(),
        designationId: activeDesignation._id.toString(),
        branchId: activeBranch._id.toString(),
        employmentType: EmploymentType.FULL_TIME,
      };

      const result = await service.create(dto, actorId, metadata);

      expect(employeeRepo.create).toHaveBeenCalled();
      const createCall = employeeRepo.create.mock.calls[0] as [
        Partial<Employee>,
        unknown,
      ];
      expect(createCall[0].employmentStatus).toBe(
        EmploymentStatus.PENDING_APPROVAL,
      );
      expect(createCall[0].onboardingStatus).toBe(
        OnboardingStatus.PENDING_INVITE,
      );
      expect(createCall[0].userId).toBeNull();
      expect(createCall[0].skills).toEqual([]);
      expect(createCall[0].certifications).toEqual([]);
      expect(createCall[0].employeeCode).toBe('EMP-0010');

      expect(result.employmentStatus).toBe(EmploymentStatus.PENDING_APPROVAL);
      expect(result.onboardingStatus).toBe(OnboardingStatus.PENDING_INVITE);
      expect(result.userId).toBeNull();

      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.EMPLOYEE_CREATED,
          targetModel: AuditTargetModel.EMPLOYEE,
          actorId,
        }),
        mockSession,
      );
    });

    it('should throw CONFLICT if workEmail already exists', async () => {
      employeeRepo.findByWorkEmail.mockResolvedValue({
        _id: new Types.ObjectId(),
      });

      const dto: CreateEmployeeDto = {
        employeeCode: 'EMP-0011',
        firstName: 'Alice',
        lastName: 'Smith',
        workEmail: 'alice.smith@company.com',
        dateOfJoining: new Date('2026-03-01'),
        departmentId: activeDepartment._id.toString(),
        designationId: activeDesignation._id.toString(),
        branchId: activeBranch._id.toString(),
        employmentType: EmploymentType.FULL_TIME,
      };

      await expect(service.create(dto, actorId, metadata)).rejects.toThrow(
        AppError,
      );
    });

    it('rejects missing, null, empty, or whitespace-only employeeCode at service boundary without starting transaction', async () => {
      for (const blankInput of [undefined, null, '', '   ']) {
        jest.clearAllMocks();
        const dto = {
          ...(blankInput !== undefined ? { employeeCode: blankInput } : {}),
          firstName: 'Missing',
          lastName: 'Code',
          workEmail: 'missing.code@company.com',
          dateOfJoining: new Date('2026-03-01'),
          departmentId: activeDepartment._id.toString(),
          designationId: activeDesignation._id.toString(),
          branchId: activeBranch._id.toString(),
          employmentType: EmploymentType.FULL_TIME,
        } as CreateEmployeeDto;

        await expect(
          service.create(dto, actorId, metadata),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
          message: 'Employee code is required',
        });
        expect(employeeRepo.create).not.toHaveBeenCalled();
      }
    });

    it('normalizes and saves valid manually entered employeeCode across company-approved formats', async () => {
      employeeRepo.findByWorkEmail.mockResolvedValueOnce(null);
      departmentRepo.findById.mockResolvedValueOnce(activeDepartment);
      designationRepo.findById.mockResolvedValueOnce(activeDesignation);
      branchRepo.findById.mockResolvedValueOnce(activeBranch);
      employeeRepo.findByCode.mockResolvedValueOnce(null);
      employeeRepo.create.mockImplementationOnce(
        (data: Record<string, unknown>) =>
          Promise.resolve({ _id: new Types.ObjectId(), ...data }),
      );

      const dto: CreateEmployeeDto = {
        employeeCode: '  web/2026/056  ',
        firstName: 'Custom',
        lastName: 'Code',
        workEmail: 'custom.code@company.com',
        dateOfJoining: new Date('2026-03-01'),
        departmentId: activeDepartment._id.toString(),
        designationId: activeDesignation._id.toString(),
        branchId: activeBranch._id.toString(),
        employmentType: EmploymentType.FULL_TIME,
      };

      const res = await service.create(dto, actorId, metadata);
      expect(employeeRepo.findByCode).toHaveBeenCalledWith(
        'WEB/2026/056',
        undefined,
        mockSession,
      );
      expect(res.employeeCode).toBe('WEB/2026/056');
    });

    it('rejects invalid custom employeeCode at service boundary without starting transaction', async () => {
      for (const badCode of ['EMP 001', '/WEB/01', '-EMP01', 'X'.repeat(31)]) {
        jest.clearAllMocks();
        const dto: CreateEmployeeDto = {
          employeeCode: badCode,
          firstName: 'Bad',
          lastName: 'Code',
          workEmail: 'bad.code@company.com',
          dateOfJoining: new Date('2026-03-01'),
          departmentId: activeDepartment._id.toString(),
          designationId: activeDesignation._id.toString(),
          branchId: activeBranch._id.toString(),
          employmentType: EmploymentType.FULL_TIME,
        };

        await expect(
          service.create(dto, actorId, metadata),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        });
        expect(employeeRepo.create).not.toHaveBeenCalled();
      }
    });

    it('rejects duplicate custom employeeCode (including soft-deleted match) with 409 CONFLICT', async () => {
      employeeRepo.findByWorkEmail.mockResolvedValueOnce(null);
      departmentRepo.findById.mockResolvedValueOnce(activeDepartment);
      designationRepo.findById.mockResolvedValueOnce(activeDesignation);
      branchRepo.findById.mockResolvedValueOnce(activeBranch);
      employeeRepo.findByCode.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        employeeCode: 'ENG-101',
        deletedAt: new Date(),
      });

      const dto: CreateEmployeeDto = {
        employeeCode: 'eng-101',
        firstName: 'Dup',
        lastName: 'Code',
        workEmail: 'dup.code@company.com',
        dateOfJoining: new Date('2026-03-01'),
        departmentId: activeDepartment._id.toString(),
        designationId: activeDesignation._id.toString(),
        branchId: activeBranch._id.toString(),
        employmentType: EmploymentType.FULL_TIME,
      };

      await expect(
        service.create(dto, actorId, metadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
        message: 'Employee code already exists',
      });
      expect(employeeRepo.create).not.toHaveBeenCalled();
    });

    it('maps E11000 duplicate employeeCode errors to 409 CONFLICT without retrying', async () => {
      employeeRepo.findByWorkEmail.mockResolvedValueOnce(null);
      departmentRepo.findById.mockResolvedValueOnce(activeDepartment);
      designationRepo.findById.mockResolvedValueOnce(activeDesignation);
      branchRepo.findById.mockResolvedValueOnce(activeBranch);
      employeeRepo.findByCode.mockResolvedValueOnce(null);
      employeeRepo.create.mockRejectedValueOnce({
        code: 11000,
        keyPattern: { employeeCode: 1 },
        keyValue: { employeeCode: 'CONC-01' },
      });

      await expect(
        service.create(
          {
            employeeCode: 'CONC-01',
            firstName: 'Race',
            lastName: 'Winner',
            workEmail: 'conc@company.com',
            dateOfJoining: new Date('2026-03-01'),
            departmentId: activeDepartment._id.toString(),
            designationId: activeDesignation._id.toString(),
            branchId: activeBranch._id.toString(),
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
      expect(employeeRepo.create).toHaveBeenCalledTimes(1);
    });

    it('preserves employeeCode during general update, department transfer, branch transfer, offboarding, and soft delete', async () => {
      const empId = new Types.ObjectId();
      const newDeptId = new Types.ObjectId();
      const newBranchId = new Types.ObjectId();
      const existingEmp = {
        _id: empId,
        userId: null,
        employeeCode: 'FIXED-007',
        firstName: 'Immut',
        lastName: 'Code',
        workEmail: 'immut@company.com',
        dateOfJoining: new Date('2026-01-01'),
        departmentId: activeDepartment._id,
        designationId: activeDesignation._id,
        branchId: activeBranch._id,
        teamId: null,
        reportingManagerId: null,
        employmentType: EmploymentType.FULL_TIME,
        employmentStatus: EmploymentStatus.ACTIVE,
        onboardingStatus: OnboardingStatus.COMPLETED,
        skills: [],
        certifications: [],
      };

      // Update including department & branch change + injected employeeCode on cast payload
      employeeRepo.findById.mockResolvedValueOnce(existingEmp);
      departmentRepo.findById.mockResolvedValueOnce({
        _id: newDeptId,
        name: 'Finance',
        isActive: true,
      });
      branchRepo.findById.mockResolvedValueOnce({
        _id: newBranchId,
        name: 'Mumbai',
        isActive: true,
      });
      employeeRepo.updateById.mockImplementationOnce(
        (_id: unknown, payload: Record<string, unknown>) =>
          Promise.resolve({ ...existingEmp, ...payload }),
      );

      const updated = await service.update(
        empId,
        {
          departmentId: newDeptId.toString(),
          branchId: newBranchId.toString(),
          employeeCode: 'HACKED-999',
        } as unknown as Record<string, unknown>,
        actorId,
        metadata,
      );

      expect(updated.employeeCode).toBe('FIXED-007');
      const updatePayload = employeeRepo.updateById.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(updatePayload.employeeCode).toBeUndefined();

      // Resignation keeps employeeCode unchanged
      employeeRepo.findById.mockResolvedValueOnce(existingEmp);
      employeeRepo.updateById.mockImplementationOnce(
        (_id: unknown, payload: Record<string, unknown>) =>
          Promise.resolve({ ...existingEmp, ...payload }),
      );
      const resigned = await service.updateStatus(
        empId,
        {
          employmentStatus: EmploymentStatus.RESIGNED,
          lastWorkingDate: new Date('2026-12-31'),
        },
        actorId,
        metadata,
      );
      expect(resigned.employeeCode).toBe('FIXED-007');

      // Soft delete logs preserved employeeCode and never clears it
      employeeRepo.findById.mockResolvedValueOnce(existingEmp);
      employeeRepo.softDelete.mockResolvedValueOnce({
        ...existingEmp,
        deletedAt: new Date(),
      });
      await service.delete(empId, actorId, metadata);
      expect(employeeRepo.softDelete).toHaveBeenCalledWith(
        empId,
        actorId,
        mockSession,
      );
    });
  });

  describe('validateRelationships', () => {
    it('should throw an error if department is inactive', async () => {
      departmentRepo.findById.mockResolvedValue(inactiveDepartment);
      designationRepo.findById.mockResolvedValue(activeDesignation);
      branchRepo.findById.mockResolvedValue(activeBranch);

      await expect(
        service['validateRelationships'](
          inactiveDepartment._id,
          activeDesignation._id,
          activeBranch._id,
        ),
      ).rejects.toThrow(AppError);

      try {
        await service['validateRelationships'](
          inactiveDepartment._id,
          activeDesignation._id,
          activeBranch._id,
        );
      } catch (e: unknown) {
        if (e instanceof AppError) {
          expect(e.code).toBe(ErrorCode.RESOURCE_NOT_FOUND);
        }
      }
    });

    it('should throw an error if team does not belong to the department', async () => {
      departmentRepo.findById.mockResolvedValue(activeDepartment);
      designationRepo.findById.mockResolvedValue(activeDesignation);
      branchRepo.findById.mockResolvedValue(activeBranch);

      const differentDeptId = new Types.ObjectId();
      teamRepo.findById.mockResolvedValue({
        ...activeTeam,
        departmentId: differentDeptId,
      });

      await expect(
        service['validateRelationships'](
          activeDepartment._id,
          activeDesignation._id,
          activeBranch._id,
          activeTeam._id,
        ),
      ).rejects.toThrow(/Team does not belong/);
    });

    it('should pass for valid relationships', async () => {
      departmentRepo.findById.mockResolvedValue(activeDepartment);
      designationRepo.findById.mockResolvedValue(activeDesignation);
      branchRepo.findById.mockResolvedValue(activeBranch);
      teamRepo.findById.mockResolvedValue(activeTeam);
      employeeRepo.findById.mockResolvedValue(activeManager);

      await expect(
        service['validateRelationships'](
          activeDepartment._id,
          activeDesignation._id,
          activeBranch._id,
          activeTeam._id,
          activeManager._id,
        ),
      ).resolves.not.toThrow();
    });
  });

  describe('validateReportingManager', () => {
    it('should prevent employee from reporting to themselves', async () => {
      const empId = new Types.ObjectId();
      await expect(
        service['validateReportingManager'](empId, empId),
      ).rejects.toThrow(/Employee cannot report to themselves/);
    });

    it('should detect circular hierarchy (A -> B -> A)', async () => {
      const empA_id = new Types.ObjectId();
      const empB_id = new Types.ObjectId();

      // manager is B, who reports to A
      employeeRepo.findById.mockImplementation(
        (id: Types.ObjectId | string) => {
          if (id.toString() === empB_id.toString()) {
            return Promise.resolve({
              _id: empB_id,
              employmentStatus: EmploymentStatus.ACTIVE,
              reportingManagerId: empA_id,
            });
          }
          if (id.toString() === empA_id.toString()) {
            return Promise.resolve({
              _id: empA_id,
              employmentStatus: EmploymentStatus.ACTIVE,
              reportingManagerId: null,
            });
          }
          return Promise.resolve(null);
        },
      );

      // Employee A is updating manager to B
      await expect(
        service['validateReportingManager'](empB_id, empA_id),
      ).rejects.toThrow(/Circular reporting hierarchy detected/);
    });

    it('should pass if hierarchy is valid', async () => {
      const empA_id = new Types.ObjectId();
      const empB_id = new Types.ObjectId();
      const empC_id = new Types.ObjectId();

      employeeRepo.findById.mockImplementation(
        (id: Types.ObjectId | string) => {
          if (id.toString() === empB_id.toString()) {
            return Promise.resolve({
              _id: empB_id,
              employmentStatus: EmploymentStatus.ACTIVE,
              reportingManagerId: empC_id,
            });
          }
          if (id.toString() === empC_id.toString()) {
            return Promise.resolve({
              _id: empC_id,
              employmentStatus: EmploymentStatus.ACTIVE,
              reportingManagerId: null,
            });
          }
          return Promise.resolve(null);
        },
      );

      // Employee A is updating manager to B
      await expect(
        service['validateReportingManager'](empB_id, empA_id),
      ).resolves.not.toThrow();
    });
  });

  describe('updateStatus', () => {
    const actorId = new Types.ObjectId();
    const metadata = { ipAddress: '127.0.0.1', userAgent: 'test-agent' };
    const empId = new Types.ObjectId();
    const linkedUserId = new Types.ObjectId();

    const baseEmployee = {
      _id: empId,
      userId: linkedUserId,
      employeeCode: 'EMP-0001',
      firstName: 'John',
      lastName: 'Doe',
      workEmail: 'john@example.com',
      dateOfJoining: new Date('2025-01-01'),
      departmentId: activeDepartment._id,
      designationId: activeDesignation._id,
      branchId: activeBranch._id,
      employmentType: 'full_time',
      employmentStatus: EmploymentStatus.ACTIVE,
      skills: [],
      certifications: [],
    };

    it('should reject transition from PENDING_APPROVAL to ACTIVE when onboardingStatus is not COMPLETED', async () => {
      const pendingEmp = {
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
        onboardingChecklist: {
          verifiedAt: new Date(),
        },
      };
      employeeRepo.findById.mockResolvedValue(pendingEmp);

      await expect(
        service.updateStatus(
          empId,
          { employmentStatus: EmploymentStatus.ACTIVE },
          actorId,
          metadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot activate employee. Onboarding status must be COMPLETED and HR verification must be completed (verifiedAt) before transitioning from pending_approval to active or probation.',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('should reject transition from PENDING_APPROVAL to ACTIVE when verifiedAt is missing even if onboarding is COMPLETED', async () => {
      const pendingEmp = {
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingStatus: OnboardingStatus.COMPLETED,
        onboardingChecklist: {
          verifiedAt: null,
        },
      };
      employeeRepo.findById.mockResolvedValue(pendingEmp);

      await expect(
        service.updateStatus(
          empId,
          { employmentStatus: EmploymentStatus.ACTIVE },
          actorId,
          metadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot activate employee. Onboarding status must be COMPLETED and HR verification must be completed (verifiedAt) before transitioning from pending_approval to active or probation.',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('should reject transition from PENDING_APPROVAL to PROBATION when onboarding is incomplete and unverified', async () => {
      const pendingEmp = {
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
        onboardingChecklist: {
          verifiedAt: null,
        },
      };
      employeeRepo.findById.mockResolvedValue(pendingEmp);

      await expect(
        service.updateStatus(
          empId,
          { employmentStatus: EmploymentStatus.PROBATION },
          actorId,
          metadata,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Cannot activate employee. Onboarding status must be COMPLETED and HR verification must be completed (verifiedAt) before transitioning from pending_approval to active or probation.',
          HttpStatus.BAD_REQUEST,
        ),
      );
    });

    it('should allow transition from PENDING_APPROVAL to ACTIVE when onboarding is COMPLETED and verifiedAt is present', async () => {
      const verifiedDate = new Date();
      const pendingEmp = {
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingStatus: OnboardingStatus.COMPLETED,
        onboardingChecklist: {
          verifiedAt: verifiedDate,
        },
      };
      employeeRepo.findById.mockResolvedValue(pendingEmp);

      const updatedEmp = {
        ...pendingEmp,
        employmentStatus: EmploymentStatus.ACTIVE,
      };
      employeeRepo.updateById.mockResolvedValue(updatedEmp);
      employeeStatusHistoryRepo.create.mockResolvedValue({});

      const result = await service.updateStatus(
        empId,
        { employmentStatus: EmploymentStatus.ACTIVE, reason: 'HR Verified' },
        actorId,
        metadata,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        empId,
        expect.objectContaining({
          employmentStatus: EmploymentStatus.ACTIVE,
        }),
        mockSession,
      );
      expect(result.employmentStatus).toBe(EmploymentStatus.ACTIVE);
    });

    it('should allow transition from PENDING_APPROVAL to PROBATION when onboarding is COMPLETED and verifiedAt is present', async () => {
      const verifiedDate = new Date();
      const pendingEmp = {
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingStatus: OnboardingStatus.COMPLETED,
        onboardingChecklist: {
          verifiedAt: verifiedDate,
        },
      };
      employeeRepo.findById.mockResolvedValue(pendingEmp);

      const updatedEmp = {
        ...pendingEmp,
        employmentStatus: EmploymentStatus.PROBATION,
      };
      employeeRepo.updateById.mockResolvedValue(updatedEmp);
      employeeStatusHistoryRepo.create.mockResolvedValue({});

      const result = await service.updateStatus(
        empId,
        {
          employmentStatus: EmploymentStatus.PROBATION,
          reason: 'HR Verified on probation',
        },
        actorId,
        metadata,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        empId,
        expect.objectContaining({
          employmentStatus: EmploymentStatus.PROBATION,
        }),
        mockSession,
      );
      expect(result.employmentStatus).toBe(EmploymentStatus.PROBATION);
    });

    it('TC-01: Successful termination updates employee status and exit dates without deactivating user or revoking sessions', async () => {
      employeeRepo.findById.mockResolvedValue(baseEmployee);
      const termDate = new Date('2026-12-31');
      const lwd = new Date('2026-12-20');

      const updatedEmployee = {
        ...baseEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
        terminationDate: termDate,
        lastWorkingDate: lwd,
      };
      employeeRepo.updateById.mockResolvedValue(updatedEmployee);
      employeeStatusHistoryRepo.create.mockResolvedValue({});

      const result = await service.updateStatus(
        empId,
        {
          employmentStatus: EmploymentStatus.TERMINATED,
          terminationDate: termDate,
          lastWorkingDate: lwd,
          reason: 'Company restructuring',
        },
        actorId,
        metadata,
      );

      expect(userRepo.updateStatus).not.toHaveBeenCalled();
      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        empId,
        expect.objectContaining({
          employmentStatus: EmploymentStatus.TERMINATED,
          terminationDate: termDate,
          lastWorkingDate: lwd,
          updatedBy: actorId,
        }),
        mockSession,
      );
      expect(employeeStatusHistoryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: empId,
          previousStatus: EmploymentStatus.ACTIVE,
          newStatus: EmploymentStatus.TERMINATED,
          reason: 'Company restructuring',
          changedBy: actorId,
        }),
        mockSession,
      );
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          targetId: empId,
          actorId,
        }),
        mockSession,
      );
      expect(result.employmentStatus).toBe(EmploymentStatus.TERMINATED);
    });

    it('TC-02: Successful resignation updates employee status and lastWorkingDate without deactivating user or revoking sessions', async () => {
      employeeRepo.findById.mockResolvedValue(baseEmployee);
      const lwd = new Date('2026-12-15');

      const updatedEmployee = {
        ...baseEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
        lastWorkingDate: lwd,
      };
      employeeRepo.updateById.mockResolvedValue(updatedEmployee);
      employeeStatusHistoryRepo.create.mockResolvedValue({});

      const result = await service.updateStatus(
        empId,
        {
          employmentStatus: EmploymentStatus.RESIGNED,
          lastWorkingDate: lwd,
          reason: 'Career transition',
        },
        actorId,
        metadata,
      );

      expect(userRepo.updateStatus).not.toHaveBeenCalled();
      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        empId,
        expect.objectContaining({
          employmentStatus: EmploymentStatus.RESIGNED,
          lastWorkingDate: lwd,
        }),
        mockSession,
      );
      expect(employeeStatusHistoryRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          employeeId: empId,
          previousStatus: EmploymentStatus.ACTIVE,
          newStatus: EmploymentStatus.RESIGNED,
          reason: 'Career transition',
          changedBy: actorId,
        }),
        mockSession,
      );
      expect(result.employmentStatus).toBe(EmploymentStatus.RESIGNED);
    });

    it('TC-03: Employee without linked User updates status successfully without user operations', async () => {
      const employeeWithoutUser = {
        ...baseEmployee,
        userId: null,
      };
      employeeRepo.findById.mockResolvedValue(employeeWithoutUser);
      const termDate = new Date('2026-12-31');
      const updatedEmployee = {
        ...employeeWithoutUser,
        employmentStatus: EmploymentStatus.TERMINATED,
        terminationDate: termDate,
      };
      employeeRepo.updateById.mockResolvedValue(updatedEmployee);
      employeeStatusHistoryRepo.create.mockResolvedValue({});

      const result = await service.updateStatus(
        empId,
        {
          employmentStatus: EmploymentStatus.TERMINATED,
          terminationDate: termDate,
        },
        actorId,
        metadata,
      );

      expect(userRepo.updateStatus).not.toHaveBeenCalled();
      expect(employeeRepo.updateById).toHaveBeenCalled();
      expect(employeeStatusHistoryRepo.create).toHaveBeenCalled();
      expect(result.employmentStatus).toBe(EmploymentStatus.TERMINATED);
    });

    it('TC-04: Same employment status returns existing employee without duplicate history or audit', async () => {
      employeeRepo.findById.mockResolvedValue(baseEmployee);

      const result = await service.updateStatus(
        empId,
        {
          employmentStatus: EmploymentStatus.ACTIVE,
        },
        actorId,
        metadata,
      );

      expect(mockConnection.startSession).not.toHaveBeenCalled();
      expect(employeeRepo.updateById).not.toHaveBeenCalled();
      expect(employeeStatusHistoryRepo.create).not.toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).not.toHaveBeenCalled();
      expect(userRepo.updateStatus).not.toHaveBeenCalled();
      expect(result.id).toBe(empId.toString());
    });

    it('TC-05: Invalid termination dates are rejected', async () => {
      employeeRepo.findById.mockResolvedValue(baseEmployee);

      // Missing terminationDate
      await expect(
        service.updateStatus(
          empId,
          {
            employmentStatus: EmploymentStatus.TERMINATED,
          },
          actorId,
          metadata,
        ),
      ).rejects.toThrow(
        'Termination date is required when status is TERMINATED',
      );

      // lastWorkingDate > terminationDate
      await expect(
        service.updateStatus(
          empId,
          {
            employmentStatus: EmploymentStatus.TERMINATED,
            terminationDate: new Date('2026-12-10'),
            lastWorkingDate: new Date('2026-12-20'),
          },
          actorId,
          metadata,
        ),
      ).rejects.toThrow('Last working date cannot be after termination date');
    });

    it('TC-06: Invalid resignation dates are rejected', async () => {
      employeeRepo.findById.mockResolvedValue(baseEmployee);

      // Missing lastWorkingDate
      await expect(
        service.updateStatus(
          empId,
          {
            employmentStatus: EmploymentStatus.RESIGNED,
          },
          actorId,
          metadata,
        ),
      ).rejects.toThrow(
        'Last working date is required when status is RESIGNED',
      );
    });

    it('TC-07: Non-offboarding status transition does not deactivate user', async () => {
      const probationEmployee = {
        ...baseEmployee,
        employmentStatus: EmploymentStatus.PROBATION,
      };
      employeeRepo.findById.mockResolvedValue(probationEmployee);
      const activeEmployee = {
        ...baseEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      };
      employeeRepo.updateById.mockResolvedValue(activeEmployee);
      employeeStatusHistoryRepo.create.mockResolvedValue({});

      const result = await service.updateStatus(
        empId,
        {
          employmentStatus: EmploymentStatus.ACTIVE,
        },
        actorId,
        metadata,
      );

      expect(userRepo.updateStatus).not.toHaveBeenCalled();
      expect(employeeRepo.updateById).toHaveBeenCalled();
      expect(employeeStatusHistoryRepo.create).toHaveBeenCalled();
      expect(result.employmentStatus).toBe(EmploymentStatus.ACTIVE);
    });

    it('TC-08: Transaction failure rolls back and propagates error', async () => {
      employeeRepo.findById.mockResolvedValue(baseEmployee);
      const dbError = new Error('Database write failure');
      employeeRepo.updateById.mockRejectedValue(dbError);

      await expect(
        service.updateStatus(
          empId,
          {
            employmentStatus: EmploymentStatus.TERMINATED,
            terminationDate: new Date('2026-12-31'),
          },
          actorId,
          metadata,
        ),
      ).rejects.toThrow(dbError);

      expect(mockSession.endSession).toHaveBeenCalled();
    });

    describe('Phase 2 Final Remediation: Role Cleanup on Offboarding (Scenarios 1-10)', () => {
      const hrmsRoleId = new Types.ObjectId();
      const crmRoleId = new Types.ObjectId();
      const mixedRoleId = new Types.ObjectId();
      const superAdminRoleId = new Types.ObjectId();

      const hrmsPermId = new Types.ObjectId();
      const crmPermId = new Types.ObjectId();

      beforeEach(() => {
        permissionRepo.findByIds.mockResolvedValue([
          { _id: hrmsPermId, module: PermissionModule.EMPLOYEES },
          { _id: crmPermId, module: PermissionModule.LEADS },
        ]);
      });

      it('Scenario 1: HRMS-only role removed on resignation', async () => {
        employeeRepo.findById.mockResolvedValue(baseEmployee);
        const lwd = new Date('2026-12-15');
        employeeRepo.updateById.mockResolvedValue({
          ...baseEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
          lastWorkingDate: lwd,
        });
        employeeStatusHistoryRepo.create.mockResolvedValue({});

        userRepo.findById.mockResolvedValue({
          _id: baseEmployee.userId,
          status: 'active',
          roleIds: [hrmsRoleId],
        });
        roleRepo.findByIds.mockResolvedValue([
          {
            _id: hrmsRoleId,
            key: 'hr-manager',
            permissionIds: [hrmsPermId],
          },
        ]);

        await service.updateStatus(
          empId,
          {
            employmentStatus: EmploymentStatus.RESIGNED,
            lastWorkingDate: lwd,
            reason: 'Resigned',
          },
          actorId,
          metadata,
        );

        expect(userRepo.updateRoles).toHaveBeenCalledWith(
          baseEmployee.userId,
          [],
          mockSession,
        );
        const auditLogCall = auditLogsService.createAuditLog.mock.calls[0] as [
          { details?: Record<string, unknown> },
        ];
        expect(auditLogCall[0]?.details?.removedHrmsRoleIds).toEqual([
          hrmsRoleId.toString(),
        ]);
      });

      it('Scenario 2: HRMS-only role removed on termination', async () => {
        employeeRepo.findById.mockResolvedValue(baseEmployee);
        const termDate = new Date('2026-12-31');
        employeeRepo.updateById.mockResolvedValue({
          ...baseEmployee,
          employmentStatus: EmploymentStatus.TERMINATED,
          terminationDate: termDate,
        });
        employeeStatusHistoryRepo.create.mockResolvedValue({});

        userRepo.findById.mockResolvedValue({
          _id: baseEmployee.userId,
          status: 'active',
          roleIds: [hrmsRoleId],
        });
        roleRepo.findByIds.mockResolvedValue([
          {
            _id: hrmsRoleId,
            key: 'hr-specialist',
            permissionIds: [hrmsPermId],
          },
        ]);

        await service.updateStatus(
          empId,
          {
            employmentStatus: EmploymentStatus.TERMINATED,
            terminationDate: termDate,
            reason: 'Terminated',
          },
          actorId,
          metadata,
        );

        expect(userRepo.updateRoles).toHaveBeenCalledWith(
          baseEmployee.userId,
          [],
          mockSession,
        );
        const auditLogCall2 = auditLogsService.createAuditLog.mock.calls[0] as [
          { details?: Record<string, unknown> },
        ];
        expect(auditLogCall2[0]?.details?.removedHrmsRoleIds).toEqual([
          hrmsRoleId.toString(),
        ]);
      });

      // SECURITY REMEDIATION (Phase 2 / Ambiguity A5): Replaced legacy Scenarios 3-6
      // that preserved CRM/mixed roles and ACTIVE User.status on RESIGNED/TERMINATED offboarding.
      // Offboarding MUST strip all non-Super-Admin roles (HRMS, CRM, and mixed) and
      // deactivate/lock the User account so departed employees lose CRM access immediately.
      it('Scenario 3: CRM-only and HRMS roles are BOTH stripped on resignation', async () => {
        employeeRepo.findById.mockResolvedValue(baseEmployee);
        const lwd = new Date('2026-12-15');
        employeeRepo.updateById.mockResolvedValue({
          ...baseEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
          lastWorkingDate: lwd,
        });
        employeeStatusHistoryRepo.create.mockResolvedValue({});

        userRepo.findById.mockResolvedValue({
          _id: baseEmployee.userId,
          status: 'active',
          roleIds: [hrmsRoleId, crmRoleId],
        });
        roleRepo.findByIds.mockResolvedValue([
          {
            _id: hrmsRoleId,
            key: 'hr-assistant',
            permissionIds: [hrmsPermId],
          },
          {
            _id: crmRoleId,
            key: 'sales-rep',
            permissionIds: [crmPermId],
          },
        ]);

        await service.updateStatus(
          empId,
          {
            employmentStatus: EmploymentStatus.RESIGNED,
            lastWorkingDate: lwd,
          },
          actorId,
          metadata,
        );

        expect(userRepo.updateRoles).toHaveBeenCalledWith(
          baseEmployee.userId,
          [],
          mockSession,
        );
        const auditLogCall3 = auditLogsService.createAuditLog.mock.calls[0] as [
          { details?: Record<string, unknown> },
        ];
        expect(auditLogCall3[0]?.details?.removedHrmsRoleIds).toEqual([
          hrmsRoleId.toString(),
        ]);
        expect(auditLogCall3[0]?.details?.removedCrmRoleIds).toEqual([
          crmRoleId.toString(),
        ]);
        expect(auditLogCall3[0]?.details?.preservedRoleIds).toEqual([]);
      });

      it('Scenario 4: User.status transitions to inactive on resignation and locked on termination', async () => {
        employeeRepo.findById.mockResolvedValue(baseEmployee);
        const lwd = new Date('2026-12-15');
        employeeRepo.updateById.mockResolvedValue({
          ...baseEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
          lastWorkingDate: lwd,
        });
        employeeStatusHistoryRepo.create.mockResolvedValue({});

        userRepo.findById.mockResolvedValue({
          _id: baseEmployee.userId,
          status: 'active',
          roleIds: [hrmsRoleId],
        });
        roleRepo.findByIds.mockResolvedValue([
          {
            _id: hrmsRoleId,
            key: 'hr-staff',
            permissionIds: [hrmsPermId],
          },
        ]);

        await service.updateStatus(
          empId,
          {
            employmentStatus: EmploymentStatus.RESIGNED,
            lastWorkingDate: lwd,
          },
          actorId,
          metadata,
        );

        expect(userRepo.updateStatus).toHaveBeenCalledWith(
          baseEmployee.userId,
          'inactive',
          mockSession,
        );
      });

      it('Scenario 5: Standalone CRM role is revoked on offboarding', async () => {
        employeeRepo.findById.mockResolvedValue(baseEmployee);
        const lwd = new Date('2026-12-15');
        employeeRepo.updateById.mockResolvedValue({
          ...baseEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
          lastWorkingDate: lwd,
        });
        employeeStatusHistoryRepo.create.mockResolvedValue({});

        userRepo.findById.mockResolvedValue({
          _id: baseEmployee.userId,
          status: 'active',
          roleIds: [crmRoleId],
        });
        roleRepo.findByIds.mockResolvedValue([
          {
            _id: crmRoleId,
            key: 'crm-agent',
            permissionIds: [crmPermId],
          },
        ]);

        await service.updateStatus(
          empId,
          {
            employmentStatus: EmploymentStatus.RESIGNED,
            lastWorkingDate: lwd,
          },
          actorId,
          metadata,
        );

        expect(userRepo.updateRoles).toHaveBeenCalledWith(
          baseEmployee.userId,
          [],
          mockSession,
        );
        const auditLogCall5 = auditLogsService.createAuditLog.mock.calls[0] as [
          { details?: Record<string, unknown> },
        ];
        expect(auditLogCall5[0]?.details?.removedCrmRoleIds).toEqual([
          crmRoleId.toString(),
        ]);
        expect(auditLogCall5[0]?.details?.preservedRoleIds).toEqual([]);
      });

      it('Scenario 6: Mixed CRM + HRMS role is revoked and logged on offboarding', async () => {
        employeeRepo.findById.mockResolvedValue(baseEmployee);
        const lwd = new Date('2026-12-15');
        employeeRepo.updateById.mockResolvedValue({
          ...baseEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
          lastWorkingDate: lwd,
        });
        employeeStatusHistoryRepo.create.mockResolvedValue({});

        userRepo.findById.mockResolvedValue({
          _id: baseEmployee.userId,
          status: 'active',
          roleIds: [mixedRoleId],
        });
        roleRepo.findByIds.mockResolvedValue([
          {
            _id: mixedRoleId,
            key: 'crm-hrms-operator',
            permissionIds: [crmPermId, hrmsPermId],
          },
        ]);

        await service.updateStatus(
          empId,
          {
            employmentStatus: EmploymentStatus.RESIGNED,
            lastWorkingDate: lwd,
          },
          actorId,
          metadata,
        );

        expect(userRepo.updateRoles).toHaveBeenCalledWith(
          baseEmployee.userId,
          [],
          mockSession,
        );
        const auditLogCall6 = auditLogsService.createAuditLog.mock.calls[0] as [
          { details?: Record<string, unknown> },
        ];
        expect(auditLogCall6[0]?.details?.removedMixedRoleIds).toEqual([
          mixedRoleId.toString(),
        ]);
        expect(auditLogCall6[0]?.details?.preservedRoleIds).toEqual([]);
        expect(auditLogCall6[0]?.details?.removedHrmsRoleIds).toEqual([]);
      });

      it('Scenario 7: SUPER_ADMIN role is never removed', async () => {
        employeeRepo.findById.mockResolvedValue(baseEmployee);
        const termDate = new Date('2026-12-31');
        employeeRepo.updateById.mockResolvedValue({
          ...baseEmployee,
          employmentStatus: EmploymentStatus.TERMINATED,
          terminationDate: termDate,
        });
        employeeStatusHistoryRepo.create.mockResolvedValue({});

        userRepo.findById.mockResolvedValue({
          _id: baseEmployee.userId,
          status: 'active',
          roleIds: [superAdminRoleId],
        });
        roleRepo.findByIds.mockResolvedValue([
          {
            _id: superAdminRoleId,
            key: SystemRole.SUPER_ADMIN,
            permissionIds: [hrmsPermId],
          },
        ]);

        await service.updateStatus(
          empId,
          {
            employmentStatus: EmploymentStatus.TERMINATED,
            terminationDate: termDate,
          },
          actorId,
          metadata,
        );

        // Super Admin role must NEVER be removed
        expect(userRepo.updateRoles).not.toHaveBeenCalled();
        const auditLogCall7 = auditLogsService.createAuditLog.mock.calls[0] as [
          { details?: Record<string, unknown> },
        ];
        expect(auditLogCall7[0]?.details?.preservedRoleIds).toEqual([
          superAdminRoleId.toString(),
        ]);
        expect(auditLogCall7[0]?.details?.removedHrmsRoleIds).toEqual([]);
      });

      it('Scenario 8: Offboarding and role cleanup roll back together on transaction failure', async () => {
        employeeRepo.findById.mockResolvedValue(baseEmployee);
        const lwd = new Date('2026-12-15');
        employeeRepo.updateById.mockResolvedValue({
          ...baseEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
          lastWorkingDate: lwd,
        });
        employeeStatusHistoryRepo.create.mockResolvedValue({});

        userRepo.findById.mockResolvedValue({
          _id: baseEmployee.userId,
          status: 'active',
          roleIds: [hrmsRoleId],
        });
        roleRepo.findByIds.mockResolvedValue([
          {
            _id: hrmsRoleId,
            key: 'hr-lead',
            permissionIds: [hrmsPermId],
          },
        ]);

        const updateRolesError = new Error(
          'Database write error during role update',
        );
        userRepo.updateRoles.mockRejectedValue(updateRolesError);

        await expect(
          service.updateStatus(
            empId,
            {
              employmentStatus: EmploymentStatus.RESIGNED,
              lastWorkingDate: lwd,
            },
            actorId,
            metadata,
          ),
        ).rejects.toThrow(updateRolesError);

        expect(mockSession.endSession).toHaveBeenCalled();
      });

      it('Scenario 9: Repeated same-status update does not perform duplicate role cleanup (idempotency)', async () => {
        const resignedEmployee = {
          ...baseEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
          lastWorkingDate: new Date('2026-12-15'),
        };
        employeeRepo.findById.mockResolvedValue(resignedEmployee);

        const result = await service.updateStatus(
          empId,
          {
            employmentStatus: EmploymentStatus.RESIGNED,
            lastWorkingDate: new Date('2026-12-15'),
          },
          actorId,
          metadata,
        );

        expect(mockConnection.startSession).not.toHaveBeenCalled();
        expect(userRepo.findById).not.toHaveBeenCalled();
        expect(userRepo.updateRoles).not.toHaveBeenCalled();
        expect(result.id).toBe(empId.toString());
      });

      it('Scenario 10: Reactivation does not restore removed roles', async () => {
        const resignedEmployee = {
          ...baseEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
          lastWorkingDate: new Date('2026-12-15'),
        };
        employeeRepo.findById.mockResolvedValue(resignedEmployee);
        employeeRepo.updateById.mockResolvedValue({
          ...resignedEmployee,
          employmentStatus: EmploymentStatus.ACTIVE,
        });
        employeeStatusHistoryRepo.create.mockResolvedValue({});

        const result = await service.updateStatus(
          empId,
          {
            employmentStatus: EmploymentStatus.ACTIVE,
          },
          actorId,
          metadata,
        );

        expect(userRepo.updateRoles).not.toHaveBeenCalled();
        expect(result.employmentStatus).toBe(EmploymentStatus.ACTIVE);
      });
    });
  });

  describe('inviteEmployee (Phase 3.1: Secure Invitation & Token Generation)', () => {
    const actorId = new Types.ObjectId();
    const empId = new Types.ObjectId();
    const clientMetadata = { ipAddress: '127.0.0.1', userAgent: 'Jest/Test' };

    const validEmployee = {
      _id: empId,
      employeeCode: 'EMP-007',
      firstName: 'James',
      lastName: 'Bond',
      workEmail: 'jbond@mi6.gov.uk',
      employmentStatus: EmploymentStatus.ACTIVE,
      onboardingStatus: OnboardingStatus.PENDING_INVITE,
      userId: null,
      deletedAt: null,
    };

    it('should reject if employee does not exist', async () => {
      employeeRepo.findById.mockResolvedValue(null);

      const error = await service
        .inviteEmployee(empId, actorId, clientMetadata)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(ErrorCode.RESOURCE_NOT_FOUND);
    });

    it('should reject if employee is soft-deleted', async () => {
      employeeRepo.findById.mockResolvedValue({
        ...validEmployee,
        deletedAt: new Date(),
      });

      const error = await service
        .inviteEmployee(empId, actorId, clientMetadata)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(ErrorCode.RESOURCE_NOT_FOUND);
    });

    it('should reject if employee has no valid workEmail', async () => {
      employeeRepo.findById.mockResolvedValue({
        ...validEmployee,
        workEmail: '',
      });

      const error = await service
        .inviteEmployee(empId, actorId, clientMetadata)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('should reject if employee is already linked to a user account', async () => {
      employeeRepo.findById.mockResolvedValue({
        ...validEmployee,
        userId: new Types.ObjectId(),
      });

      const error = await service
        .inviteEmployee(empId, actorId, clientMetadata)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(ErrorCode.RESOURCE_ALREADY_EXISTS);
    });

    it('should reject if employee employmentStatus is RESIGNED', async () => {
      employeeRepo.findById.mockResolvedValue({
        ...validEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
      });

      const error = await service
        .inviteEmployee(empId, actorId, clientMetadata)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(ErrorCode.FORBIDDEN);
    });

    it('should reject if employee employmentStatus is TERMINATED', async () => {
      employeeRepo.findById.mockResolvedValue({
        ...validEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
      });

      const error = await service
        .inviteEmployee(empId, actorId, clientMetadata)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(ErrorCode.FORBIDDEN);
    });

    it('should reject if employee onboardingStatus is COMPLETED', async () => {
      employeeRepo.findById.mockResolvedValue({
        ...validEmployee,
        onboardingStatus: OnboardingStatus.COMPLETED,
      });

      const error = await service
        .inviteEmployee(empId, actorId, clientMetadata)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('should reject if employee onboardingStatus is IN_PROGRESS', async () => {
      employeeRepo.findById.mockResolvedValue({
        ...validEmployee,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
      });

      const error = await service
        .inviteEmployee(empId, actorId, clientMetadata)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('should reject if employee already has an active pending invitation', async () => {
      employeeRepo.findById.mockResolvedValue(validEmployee);
      invitationTokenRepo.findActivePendingByEmployeeId.mockResolvedValue({
        _id: new Types.ObjectId(),
        status: InvitationTokenStatus.PENDING,
        expiresAt: new Date(Date.now() + 86400000),
      });

      const error = await service
        .inviteEmployee(empId, actorId, clientMetadata)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(ErrorCode.RESOURCE_ALREADY_EXISTS);
    });

    it('should successfully create token, conditionally update onboardingStatus, record audit log, and send email', async () => {
      employeeRepo.findById.mockResolvedValue(validEmployee);
      invitationTokenRepo.findActivePendingByEmployeeId.mockResolvedValue(null);

      const createdTokenDoc = {
        _id: new Types.ObjectId(),
        employeeId: empId,
        email: validEmployee.workEmail,
        status: InvitationTokenStatus.PENDING,
        expiresAt: new Date(
          Date.now() + INVITATION_TOKEN_EXPIRY_DAYS * 86400000,
        ),
      };
      invitationTokenRepo.create.mockResolvedValue(createdTokenDoc);
      employeeRepo.updateOnboardingStatusIfEligible.mockResolvedValue({
        ...validEmployee,
        onboardingStatus: OnboardingStatus.INVITED,
      });
      invitationEmailService.sendInvitationEmail.mockResolvedValue(true);

      const response = await service.inviteEmployee(
        empId,
        actorId,
        clientMetadata,
      );

      // Verify returned safe response
      expect(response).toMatchObject({
        employeeId: empId.toString(),
        email: validEmployee.workEmail,
        onboardingStatus: OnboardingStatus.INVITED,
        invitationStatus: InvitationTokenStatus.PENDING,
        emailSent: true,
      });
      expect(Reflect.get(response, 'token')).toBeUndefined();
      expect(Reflect.get(response, 'tokenHash')).toBeUndefined();

      // Verify token creation in repository
      expect(invitationTokenRepo.create).toHaveBeenCalled();
      const createCall = invitationTokenRepo.create.mock.calls[0] as [
        Record<string, unknown>,
        unknown,
      ];
      expect(createCall[0].employeeId).toEqual(empId);
      expect(createCall[0].email).toBe(validEmployee.workEmail);
      expect(createCall[0].status).toBe(InvitationTokenStatus.PENDING);
      expect(typeof createCall[0].tokenHash).toBe('string');
      expect((createCall[0].tokenHash as string).length).toBe(64);
      expect(createCall[0].acceptedAt).toBeNull();

      // Verify conditional employee update
      expect(
        employeeRepo.updateOnboardingStatusIfEligible,
      ).toHaveBeenCalledWith(
        empId,
        OnboardingStatus.INVITED,
        actorId,
        expect.anything(),
      );

      // Verify audit log
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.EMPLOYEE_INVITED,
          targetModel: AuditTargetModel.EMPLOYEE,
          targetId: empId,
          actorId,
        }),
        expect.anything(),
      );

      // Verify email dispatched with raw URL-safe token (64 hex chars)
      expect(invitationEmailService.sendInvitationEmail).toHaveBeenCalled();
      const emailCall = invitationEmailService.sendInvitationEmail.mock
        .calls[0] as [{ to: string; recipientName: string; rawToken: string }];
      expect(emailCall[0].to).toBe(validEmployee.workEmail);
      expect(emailCall[0].recipientName).toBe('James Bond');
      expect(typeof emailCall[0].rawToken).toBe('string');
      expect(emailCall[0].rawToken.length).toBe(64);
    });

    it('should never log raw invitation token to console', async () => {
      const consoleLogSpy = jest.spyOn(console, 'log').mockImplementation();
      try {
        employeeRepo.findById.mockResolvedValue(validEmployee);
        invitationTokenRepo.findActivePendingByEmployeeId.mockResolvedValue(
          null,
        );
        invitationTokenRepo.create.mockResolvedValue({
          _id: new Types.ObjectId(),
          employeeId: empId,
          email: validEmployee.workEmail,
          status: InvitationTokenStatus.PENDING,
        });
        employeeRepo.updateOnboardingStatusIfEligible.mockResolvedValue({
          ...validEmployee,
          onboardingStatus: OnboardingStatus.INVITED,
        });
        invitationEmailService.sendInvitationEmail.mockResolvedValue(true);

        await service.inviteEmployee(empId, actorId, clientMetadata);

        const emailCall = invitationEmailService.sendInvitationEmail.mock
          .calls[0] as [{ rawToken: string }];
        const generatedRawToken = emailCall[0].rawToken;

        for (const call of consoleLogSpy.mock.calls) {
          expect(call).not.toContain(generatedRawToken);
        }
      } finally {
        consoleLogSpy.mockRestore();
      }
    });

    it('should transition previous expired pending invitations to EXPIRED status before creating new one', async () => {
      employeeRepo.findById.mockResolvedValue({
        ...validEmployee,
        onboardingStatus: OnboardingStatus.INVITED, // Re-inviting an employee whose token expired
      });
      invitationTokenRepo.findActivePendingByEmployeeId.mockResolvedValue(null);

      const createdTokenDoc = {
        _id: new Types.ObjectId(),
        employeeId: empId,
        email: validEmployee.workEmail,
        status: InvitationTokenStatus.PENDING,
      };
      invitationTokenRepo.create.mockResolvedValue(createdTokenDoc);
      employeeRepo.updateOnboardingStatusIfEligible.mockResolvedValue({
        ...validEmployee,
        onboardingStatus: OnboardingStatus.INVITED,
      });

      await service.inviteEmployee(empId, actorId, clientMetadata);

      expect(invitationTokenRepo.expireOldPendingTokens).toHaveBeenCalledWith(
        empId,
        expect.anything(),
      );
      expect(invitationTokenRepo.create).toHaveBeenCalled();
    });

    it('should abort and NOT send email if transaction fails', async () => {
      employeeRepo.findById.mockResolvedValue(validEmployee);
      invitationTokenRepo.findActivePendingByEmployeeId.mockResolvedValue(null);
      invitationTokenRepo.create.mockRejectedValue(
        new Error('Database write failure'),
      );

      await expect(
        service.inviteEmployee(empId, actorId, clientMetadata),
      ).rejects.toThrow('Database write failure');

      expect(invitationEmailService.sendInvitationEmail).not.toHaveBeenCalled();
    });

    it('should handle email delivery failure after commit gracefully without rolling back token', async () => {
      employeeRepo.findById.mockResolvedValue(validEmployee);
      invitationTokenRepo.findActivePendingByEmployeeId.mockResolvedValue(null);

      const createdTokenDoc = {
        _id: new Types.ObjectId(),
        employeeId: empId,
        email: validEmployee.workEmail,
        status: InvitationTokenStatus.PENDING,
        expiresAt: new Date(Date.now() + 86400000),
      };
      invitationTokenRepo.create.mockResolvedValue(createdTokenDoc);
      employeeRepo.updateOnboardingStatusIfEligible.mockResolvedValue({
        ...validEmployee,
        onboardingStatus: OnboardingStatus.INVITED,
      });
      invitationEmailService.sendInvitationEmail.mockRejectedValue(
        new Error('SMTP connection timed out'),
      );

      const response = await service.inviteEmployee(
        empId,
        actorId,
        clientMetadata,
      );

      // Token and status remain created & invited
      expect(response.emailSent).toBe(false);
      expect(response.onboardingStatus).toBe(OnboardingStatus.INVITED);
      expect(response.invitationStatus).toBe(InvitationTokenStatus.PENDING);
      expect(response.message).toContain('could not be delivered');
    });

    it('preserves pending token and returns emailSent: false when sendInvitationEmail returns false (rejected/failed SMTP)', async () => {
      const warnSpy = jest
        .spyOn(
          (service as unknown as { logger: { warn: jest.Mock } }).logger,
          'warn',
        )
        .mockImplementation();

      employeeRepo.findById.mockResolvedValue(validEmployee);
      invitationTokenRepo.findActivePendingByEmployeeId.mockResolvedValue(null);
      invitationTokenRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        employeeId: empId,
        email: validEmployee.workEmail,
        status: InvitationTokenStatus.PENDING,
        expiresAt: new Date(Date.now() + 86400000),
      });
      employeeRepo.updateOnboardingStatusIfEligible.mockResolvedValue({
        ...validEmployee,
        onboardingStatus: OnboardingStatus.INVITED,
      });
      invitationEmailService.sendInvitationEmail.mockResolvedValueOnce(false);

      const response = await service.inviteEmployee(
        empId,
        actorId,
        clientMetadata,
      );

      expect(response.emailSent).toBe(false);
      expect(response.onboardingStatus).toBe(OnboardingStatus.INVITED);
      expect(response.invitationStatus).toBe(InvitationTokenStatus.PENDING);
      expect(response.message).toContain('could not be delivered');
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('SMTP email delivery was not accepted'),
      );
      warnSpy.mockRestore();
    });

    describe('Concurrency and Race Condition Hardening', () => {
      it('should reject inside transaction if employee becomes offboarded concurrently', async () => {
        // Pre-check passes
        employeeRepo.findById.mockResolvedValueOnce(validEmployee);
        invitationTokenRepo.findActivePendingByEmployeeId.mockResolvedValue(
          null,
        );
        // Inside transaction, re-fetch finds employee was concurrently terminated
        employeeRepo.findById.mockResolvedValueOnce({
          ...validEmployee,
          employmentStatus: EmploymentStatus.TERMINATED,
        });

        const error = await service
          .inviteEmployee(empId, actorId, clientMetadata)
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(AppError);
        expect((error as AppError).code).toBe(ErrorCode.FORBIDDEN);
        expect(invitationTokenRepo.create).not.toHaveBeenCalled();
        expect(
          invitationEmailService.sendInvitationEmail,
        ).not.toHaveBeenCalled();
      });

      it('should reject inside transaction if employee onboardingStatus concurrently changes to COMPLETED', async () => {
        // Pre-check passes
        employeeRepo.findById.mockResolvedValueOnce(validEmployee);
        invitationTokenRepo.findActivePendingByEmployeeId.mockResolvedValue(
          null,
        );
        // Inside transaction, re-fetch finds onboarding completed concurrently
        employeeRepo.findById.mockResolvedValueOnce({
          ...validEmployee,
          onboardingStatus: OnboardingStatus.COMPLETED,
        });

        const error = await service
          .inviteEmployee(empId, actorId, clientMetadata)
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(AppError);
        expect((error as AppError).code).toBe(ErrorCode.VALIDATION_ERROR);
        expect(invitationTokenRepo.create).not.toHaveBeenCalled();
        expect(
          invitationEmailService.sendInvitationEmail,
        ).not.toHaveBeenCalled();
      });

      it('should reject with 409 Conflict if conditional update fails due to concurrent modification', async () => {
        employeeRepo.findById.mockResolvedValue(validEmployee);
        invitationTokenRepo.findActivePendingByEmployeeId.mockResolvedValue(
          null,
        );

        const createdTokenDoc = {
          _id: new Types.ObjectId(),
          employeeId: empId,
          email: validEmployee.workEmail,
          status: InvitationTokenStatus.PENDING,
          expiresAt: new Date(Date.now() + 86400000),
        };
        invitationTokenRepo.create.mockResolvedValue(createdTokenDoc);

        // updateOnboardingStatusIfEligible returns null due to concurrent conflict
        employeeRepo.updateOnboardingStatusIfEligible.mockResolvedValue(null);

        const error = await service
          .inviteEmployee(empId, actorId, clientMetadata)
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(AppError);
        expect((error as AppError).code).toBe(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
        );
        expect((error as AppError).message).toContain('concurrently modified');
        expect(
          invitationEmailService.sendInvitationEmail,
        ).not.toHaveBeenCalled();
      });

      it('should catch MongoDB duplicate key error (code 11000) and map to 409 Conflict', async () => {
        employeeRepo.findById.mockResolvedValue(validEmployee);
        invitationTokenRepo.findActivePendingByEmployeeId.mockResolvedValue(
          null,
        );

        const mongoDupKeyError = new Error(
          'E11000 duplicate key error collection: crm_hrms.invitation_tokens index: uq_invitation_tokens_pending_employee dup key: { employeeId: ObjectId(...) }',
        );
        (mongoDupKeyError as unknown as { code: number }).code = 11000;

        invitationTokenRepo.create.mockRejectedValue(mongoDupKeyError);

        const error = await service
          .inviteEmployee(empId, actorId, clientMetadata)
          .catch((e: unknown) => e);

        expect(error).toBeInstanceOf(AppError);
        expect((error as AppError).code).toBe(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
        );
        expect((error as AppError).statusCode).toBe(HttpStatus.CONFLICT);
        expect((error as AppError).message).toBe(
          'An active invitation already exists for this employee',
        );
        expect(
          invitationEmailService.sendInvitationEmail,
        ).not.toHaveBeenCalled();
      });
    });

    describe('resendInvite', () => {
      it('atomically revokes prior pending tokens, creates a fresh invitation token, and sends email', async () => {
        const invitedEmployee = {
          ...validEmployee,
          onboardingStatus: OnboardingStatus.INVITED,
        };
        employeeRepo.findById.mockResolvedValue(invitedEmployee);
        invitationTokenRepo.revokePendingTokens.mockResolvedValueOnce(1);
        invitationTokenRepo.create.mockResolvedValue({
          _id: new Types.ObjectId(),
        });
        employeeRepo.updateOnboardingStatusIfEligible.mockResolvedValue({
          ...invitedEmployee,
          onboardingStatus: OnboardingStatus.INVITED,
        });
        invitationEmailService.sendInvitationEmail.mockResolvedValueOnce(true);

        const result = await service.resendInvite(
          empId,
          actorId,
          clientMetadata,
        );

        expect(invitationTokenRepo.revokePendingTokens).toHaveBeenCalledWith(
          empId,
          mockSession,
        );
        expect(invitationTokenRepo.create).toHaveBeenCalledWith(
          expect.objectContaining({
            employeeId: empId,
            email: validEmployee.workEmail,
            status: InvitationTokenStatus.PENDING,
          }),
          mockSession,
        );
        expect(
          invitationEmailService.sendInvitationEmail,
        ).toHaveBeenCalledTimes(1);
        const resendCallArg = (
          invitationEmailService.sendInvitationEmail as unknown as {
            mock: { calls: Array<[{ to?: string; rawToken?: string }]> };
          }
        ).mock.calls[0]?.[0];
        expect(resendCallArg?.to).toBe(validEmployee.workEmail);
        expect(typeof resendCallArg?.rawToken).toBe('string');
        expect((resendCallArg?.rawToken ?? '').length).toBeGreaterThanOrEqual(
          32,
        );
        expect(result.emailSent).toBe(true);
        expect(result.onboardingStatus).toBe(OnboardingStatus.INVITED);
      });

      it('rejects resending invitation for already linked user', async () => {
        employeeRepo.findById.mockResolvedValue({
          ...validEmployee,
          userId: new Types.ObjectId(),
        });

        await expect(
          service.resendInvite(empId, actorId, clientMetadata),
        ).rejects.toThrow('Employee is already linked to a user account');
        expect(invitationTokenRepo.revokePendingTokens).not.toHaveBeenCalled();
      });
    });

    describe('revokeInvite', () => {
      it('revokes pending invitation tokens, resets status to pending_invite, and records audit log', async () => {
        const invitedEmployee = {
          ...validEmployee,
          onboardingStatus: OnboardingStatus.INVITED,
        };
        employeeRepo.findById.mockResolvedValue(invitedEmployee);
        invitationTokenRepo.revokePendingTokens.mockResolvedValueOnce(1);
        employeeRepo.updateOnboardingStatusIfEligible.mockResolvedValue({
          ...invitedEmployee,
          onboardingStatus: OnboardingStatus.PENDING_INVITE,
        });

        const result = await service.revokeInvite(
          empId,
          actorId,
          clientMetadata,
        );

        expect(invitationTokenRepo.revokePendingTokens).toHaveBeenCalledWith(
          empId,
          mockSession,
        );
        expect(
          employeeRepo.updateOnboardingStatusIfEligible,
        ).toHaveBeenCalledWith(
          empId,
          OnboardingStatus.PENDING_INVITE,
          actorId,
          mockSession,
        );
        expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
          expect.objectContaining({
            action: AuditAction.EMPLOYEE_UPDATED,
            targetId: empId,
          }),
          mockSession,
        );
        expect(result).toEqual({
          employeeId: empId.toString(),
          onboardingStatus: OnboardingStatus.PENDING_INVITE,
          invitationStatus: InvitationTokenStatus.REVOKED,
          message: 'Invitation revoked successfully.',
        });
      });

      it('throws NOT_FOUND when employee has no pending token and is still pending_invite', async () => {
        employeeRepo.findById.mockResolvedValue(validEmployee);
        invitationTokenRepo.revokePendingTokens.mockResolvedValueOnce(0);

        await expect(
          service.revokeInvite(empId, actorId, clientMetadata),
        ).rejects.toThrow('No pending invitation found for this employee');
      });
    });

    describe('update workEmail invite recovery', () => {
      it('revokes pending invitation tokens and resets onboardingStatus to pending_invite when workEmail changes', async () => {
        const deptId = new Types.ObjectId();
        const desigId = new Types.ObjectId();
        const branchId = new Types.ObjectId();
        const invitedEmployee = {
          ...validEmployee,
          departmentId: deptId,
          designationId: desigId,
          branchId,
          teamId: null,
          reportingManagerId: null,
          employmentType: EmploymentType.FULL_TIME,
          dateOfJoining: new Date('2025-01-01'),
          onboardingStatus: OnboardingStatus.INVITED,
        };
        const updatedEmployee = {
          ...invitedEmployee,
          workEmail: 'new.email@mi6.gov.uk',
          onboardingStatus: OnboardingStatus.PENDING_INVITE,
        };
        employeeRepo.findById.mockResolvedValueOnce(invitedEmployee);
        employeeRepo.findByWorkEmail.mockResolvedValueOnce(null);
        invitationTokenRepo.revokePendingTokens.mockResolvedValueOnce(1);
        employeeRepo.updateById.mockResolvedValueOnce(updatedEmployee);

        const updated = await service.update(
          empId,
          { workEmail: 'new.email@mi6.gov.uk' },
          actorId,
          clientMetadata,
        );

        expect(invitationTokenRepo.revokePendingTokens).toHaveBeenCalledWith(
          empId,
          mockSession,
        );
        expect(employeeRepo.updateById).toHaveBeenCalledWith(
          empId,
          expect.objectContaining({
            workEmail: 'new.email@mi6.gov.uk',
            onboardingStatus: OnboardingStatus.PENDING_INVITE,
          }),
          mockSession,
        );
        expect(updated.workEmail).toBe('new.email@mi6.gov.uk');
      });
    });

    describe('getOwnProfile', () => {
      const actorUserId = new Types.ObjectId();
      const empId = new Types.ObjectId();
      const deptId = new Types.ObjectId();
      const desigId = new Types.ObjectId();
      const branchId = new Types.ObjectId();
      const managerId = new Types.ObjectId();

      const baseEmployee = {
        _id: empId,
        userId: actorUserId,
        employeeCode: 'EMP-001',
        firstName: 'John',
        lastName: 'Doe',
        workEmail: 'john.doe@company.com',
        phoneNumber: '+91 9876543210',
        dateOfBirth: new Date('1990-01-01'),
        gender: 'MALE',
        address: '123 Tech Park',
        dateOfJoining: new Date('2024-01-15'),
        departmentId: deptId,
        designationId: desigId,
        branchId: branchId,
        reportingManagerId: managerId,
        employmentType: EmploymentType.FULL_TIME,
        employmentStatus: EmploymentStatus.ACTIVE,
        onboardingStatus: OnboardingStatus.COMPLETED,
        emergencyContact: {
          name: 'Jane Doe',
          relationship: 'Spouse',
          phoneNumber: '+91 9876543211',
        },
        bankDetails: {
          accountNumber: '1234567890',
          ifscCode: 'HDFC0001234',
        },
        deletedAt: null,
      };

      it('returns safe employee profile with populated department, designation, branch, and manager names', async () => {
        employeeRepo.findByUserId.mockResolvedValue(baseEmployee);
        departmentRepo.findById.mockResolvedValue({
          _id: deptId,
          name: 'Engineering',
          deletedAt: null,
        });
        designationRepo.findById.mockResolvedValue({
          _id: desigId,
          name: 'Senior Engineer',
          deletedAt: null,
        });
        branchRepo.findById.mockResolvedValue({
          _id: branchId,
          name: 'HQ Campus',
          deletedAt: null,
        });
        employeeRepo.findById.mockResolvedValue({
          _id: managerId,
          firstName: 'Alice',
          lastName: 'Smith',
          deletedAt: null,
        });

        const profile = await service.getOwnProfile(actorUserId);

        expect(profile).toEqual({
          id: empId.toString(),
          employeeCode: 'EMP-001',
          firstName: 'John',
          lastName: 'Doe',
          workEmail: 'john.doe@company.com',
          phoneNumber: '+91 9876543210',
          dateOfBirth: baseEmployee.dateOfBirth,
          gender: 'MALE',
          address: '123 Tech Park',
          dateOfJoining: baseEmployee.dateOfJoining,
          department: { id: deptId.toString(), name: 'Engineering' },
          departmentName: 'Engineering',
          designation: { id: desigId.toString(), name: 'Senior Engineer' },
          designationName: 'Senior Engineer',
          branch: { id: branchId.toString(), name: 'HQ Campus' },
          branchName: 'HQ Campus',
          reportingManager: { id: managerId.toString(), name: 'Alice Smith' },
          reportingManagerName: 'Alice Smith',
          employmentType: EmploymentType.FULL_TIME,
          employmentStatus: EmploymentStatus.ACTIVE,
          isRemoteAllowed: false,
          hasDirectReports: false,
          onboardingStatus: OnboardingStatus.COMPLETED,
          emergencyContact: {
            name: 'Jane Doe',
            relationship: 'Spouse',
            phoneNumber: '+91 9876543211',
          },
        });

        // Whitelist assertion: Ensure sensitive fields are strictly excluded
        const record = profile as unknown as Record<string, unknown>;
        expect(record.bankDetails).toBeUndefined();
        expect(record.salary).toBeUndefined();
        expect(record.deletedAt).toBeUndefined();
      });

      it('returns hasDirectReports=true when active employee manages direct reports and false when offboarded', async () => {
        employeeRepo.findByUserId.mockResolvedValueOnce(baseEmployee);
        departmentRepo.findById.mockResolvedValueOnce(null);
        designationRepo.findById.mockResolvedValueOnce(null);
        branchRepo.findById.mockResolvedValueOnce(null);
        employeeRepo.findById.mockResolvedValueOnce(null);
        employeeRepo.hasActiveDirectReports.mockResolvedValueOnce(true);

        const activeProfile = await service.getOwnProfile(actorUserId);
        expect(activeProfile.hasDirectReports).toBe(true);
        expect(employeeRepo.hasActiveDirectReports).toHaveBeenCalledWith(empId);

        employeeRepo.hasActiveDirectReports.mockClear();
        employeeRepo.findByUserId.mockResolvedValueOnce({
          ...baseEmployee,
          employmentStatus: EmploymentStatus.RESIGNED,
        });
        departmentRepo.findById.mockResolvedValueOnce(null);
        designationRepo.findById.mockResolvedValueOnce(null);
        branchRepo.findById.mockResolvedValueOnce(null);
        employeeRepo.findById.mockResolvedValueOnce(null);

        const resignedProfile = await service.getOwnProfile(actorUserId);
        expect(resignedProfile.hasDirectReports).toBe(false);
        expect(employeeRepo.hasActiveDirectReports).not.toHaveBeenCalled();
      });

      it('computes getDirectReportOverview separating totalDirectReports from activeTeamMembers', async () => {
        const selfEmp = { ...baseEmployee, _id: empId };
        const subordinateActive = {
          ...baseEmployee,
          _id: new Types.ObjectId(),
          employmentStatus: EmploymentStatus.ACTIVE,
          deletedAt: null,
        };
        const subordinatePending = {
          ...baseEmployee,
          _id: new Types.ObjectId(),
          employmentStatus: EmploymentStatus.PENDING_APPROVAL,
          deletedAt: null,
        };
        const subordinateResigned = {
          ...baseEmployee,
          _id: new Types.ObjectId(),
          employmentStatus: EmploymentStatus.RESIGNED,
          deletedAt: null,
        };
        employeeRepo.findByReportingManager = jest
          .fn()
          .mockResolvedValueOnce([
            selfEmp,
            subordinateActive,
            subordinatePending,
            subordinateResigned,
          ]);

        const overview = await service.getDirectReportOverview(empId);
        expect(overview).toEqual({
          totalDirectReports: 3,
          activeTeamMembers: 1,
          pendingApprovalEmployees: 1,
          separatedEmployees: 1,
        });

        employeeRepo.getDirectReportOverview = jest.fn().mockResolvedValueOnce({
          totalDirectReports: 5,
          activeTeamMembers: 4,
          pendingApprovalEmployees: 1,
          separatedEmployees: 0,
        });
        const delegated = await service.getDirectReportOverview(empId);
        expect(delegated.activeTeamMembers).toBe(4);
      });

      it('throws 404 RESOURCE_NOT_FOUND when user has no linked employee profile', async () => {
        employeeRepo.findByUserId.mockResolvedValue(null);

        await expect(service.getOwnProfile(actorUserId)).rejects.toMatchObject({
          code: ErrorCode.RESOURCE_NOT_FOUND,
          statusCode: HttpStatus.NOT_FOUND,
          message: 'No linked employee profile found for user',
        });
      });

      it('gracefully handles deleted or unassigned department, designation, branch, and manager with null', async () => {
        const empWithUnassigned = {
          ...baseEmployee,
          departmentId: null,
          designationId: null,
          branchId: null,
          reportingManagerId: null,
          emergencyContact: null,
        };
        employeeRepo.findByUserId.mockResolvedValue(empWithUnassigned);

        const profile = await service.getOwnProfile(actorUserId);

        expect(profile.department).toBeNull();
        expect(profile.departmentName).toBeNull();
        expect(profile.designation).toBeNull();
        expect(profile.designationName).toBeNull();
        expect(profile.branch).toBeNull();
        expect(profile.branchName).toBeNull();
        expect(profile.reportingManager).toBeNull();
        expect(profile.reportingManagerName).toBeNull();
        expect(profile.emergencyContact).toBeNull();
      });

      it('gracefully handles soft-deleted relations without exposing their deleted IDs', async () => {
        employeeRepo.findByUserId.mockResolvedValue(baseEmployee);
        departmentRepo.findById.mockResolvedValue({
          _id: deptId,
          name: 'Deleted Dept',
          deletedAt: new Date(),
        });
        designationRepo.findById.mockResolvedValue({
          _id: desigId,
          name: 'Deleted Desig',
          deletedAt: new Date(),
        });
        branchRepo.findById.mockResolvedValue({
          _id: branchId,
          name: 'Deleted Branch',
          deletedAt: new Date(),
        });
        employeeRepo.findById.mockResolvedValue({
          _id: managerId,
          firstName: 'Deleted',
          lastName: 'Manager',
          deletedAt: new Date(),
        });

        const profile = await service.getOwnProfile(actorUserId);

        expect(profile.department).toBeNull();
        expect(profile.departmentName).toBeNull();
        expect(profile.designation).toBeNull();
        expect(profile.designationName).toBeNull();
        expect(profile.branch).toBeNull();
        expect(profile.branchName).toBeNull();
        expect(profile.reportingManager).toBeNull();
        expect(profile.reportingManagerName).toBeNull();
      });

      it.each([
        EmploymentStatus.PENDING_APPROVAL,
        EmploymentStatus.PROBATION,
        EmploymentStatus.ACTIVE,
        EmploymentStatus.NOTICE_PERIOD,
        EmploymentStatus.RESIGNED,
        EmploymentStatus.TERMINATED,
      ])(
        'allows employee in status %s to retrieve their own profile',
        async (status) => {
          employeeRepo.findByUserId.mockResolvedValue({
            ...baseEmployee,
            employmentStatus: status,
          });
          departmentRepo.findById.mockResolvedValue(null);
          designationRepo.findById.mockResolvedValue(null);
          branchRepo.findById.mockResolvedValue(null);
          employeeRepo.findById.mockResolvedValue(null);

          const profile = await service.getOwnProfile(actorUserId);

          expect(profile.employmentStatus).toBe(status);
          expect(profile.id).toBe(empId.toString());
        },
      );

      it('denies CRM-only user (!hasHrmsAccess) with 403 FORBIDDEN on getOwnProfile', async () => {
        const authSvc = service['authorizationService'] as unknown as {
          resolveUserModuleAccessByUserId: jest.Mock;
        };
        authSvc.resolveUserModuleAccessByUserId.mockResolvedValueOnce({
          hasCrmAccess: true,
          hasHrmsAccess: false,
          defaultRoute: '/crm',
        });
        employeeRepo.findByUserId.mockResolvedValue(baseEmployee);

        await expect(service.getOwnProfile(actorUserId)).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });
      });

      it('denies soft-deleted and INACTIVE/unsupported employment status on getOwnProfile with 403 FORBIDDEN', async () => {
        employeeRepo.findByUserId.mockResolvedValueOnce(null);
        employeeRepo.findSoftDeletedByUserId = jest
          .fn()
          .mockResolvedValueOnce({ ...baseEmployee, deletedAt: new Date() });

        await expect(service.getOwnProfile(actorUserId)).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });

        employeeRepo.findByUserId.mockResolvedValueOnce({
          ...baseEmployee,
          employmentStatus: 'inactive' as EmploymentStatus,
        });

        await expect(service.getOwnProfile(actorUserId)).rejects.toMatchObject({
          code: ErrorCode.FORBIDDEN,
          statusCode: HttpStatus.FORBIDDEN,
        });
      });
    });

    describe('getEmploymentStatusSummary (HR Dashboard)', () => {
      it('delegates to employeeRepository.getEmploymentStatusSummary', async () => {
        const mockSummary = {
          totalEmployees: 10,
          active: 8,
          probation: 1,
          noticePeriod: 1,
          pendingApproval: 0,
          resigned: 0,
          terminated: 0,
        };
        (employeeRepo as any).getEmploymentStatusSummary = jest
          .fn()
          .mockResolvedValue(mockSummary);

        const result = await service.getEmploymentStatusSummary();
        expect(result).toEqual(mockSummary);
        expect(
          (employeeRepo as any).getEmploymentStatusSummary,
        ).toHaveBeenCalledTimes(1);
      });
    });

    describe('getOnboardingOverviewSummary (HR Dashboard)', () => {
      it('delegates to employeeRepository.getOnboardingOverviewSummary', async () => {
        const mockSummary = {
          awaitingHrApproval: 2,
          inProgress: 3,
          completed: 5,
          pendingInvite: 1,
        };
        (employeeRepo as any).getOnboardingOverviewSummary = jest
          .fn()
          .mockResolvedValue(mockSummary);

        const result = await service.getOnboardingOverviewSummary();
        expect(result).toEqual(mockSummary);
        expect(
          (employeeRepo as any).getOnboardingOverviewSummary,
        ).toHaveBeenCalledTimes(1);
      });
    });

    describe('list date range validation', () => {
      it('throws VALIDATION_ERROR when joiningDateFrom is later than joiningDateTo', async () => {
        await expect(
          service.list({
            joiningDateFrom: '2026-06-01',
            joiningDateTo: '2026-01-01',
          }),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_ERROR,
          statusCode: HttpStatus.BAD_REQUEST,
        });
      });
    });

    describe('bank details management', () => {
      it('getBankDetails returns masked accountNumber', async () => {
        const empId = new Types.ObjectId();
        employeeRepo.findById.mockResolvedValue({
          _id: empId,
          bankDetails: {
            accountHolderName: 'John Doe',
            bankName: 'HDFC Bank',
            accountNumber: '123456789012',
            ifscCode: 'HDFC0001234',
            branchName: 'MG Road',
          },
          deletedAt: null,
        } as any);

        const res = await service.getBankDetails(empId);
        expect(res).toEqual({
          accountHolderName: 'John Doe',
          bankName: 'HDFC Bank',
          accountNumber: '********9012',
          ifscCode: 'HDFC0001234',
          branchName: 'MG Road',
        });
      });

      it('updateBankDetails normalizes IFSC/strings, marks checklist, writes masked audit log, and returns masked accountNumber', async () => {
        const empId = new Types.ObjectId();
        const actorId = new Types.ObjectId();
        employeeRepo.findById.mockResolvedValue({
          _id: empId,
          bankDetails: {
            accountHolderName: 'Old Holder',
            bankName: 'Old Bank',
            accountNumber: '999988887777',
            ifscCode: 'ICIC0000001',
          },
          deletedAt: null,
        } as any);
        employeeRepo.updateById.mockResolvedValue({
          _id: empId,
          bankDetails: {
            accountHolderName: 'John Doe',
            bankName: 'HDFC Bank',
            accountNumber: '123456789012',
            ifscCode: 'HDFC0001234',
            branchName: 'Koramangala',
          },
          deletedAt: null,
        } as any);

        const res = await service.updateBankDetails(
          empId,
          {
            accountHolderName: ' John Doe ',
            accountNumber: ' 123456789012 ',
            ifscCode: ' hdfc0001234 ',
            bankName: ' HDFC Bank ',
            branchName: ' Koramangala ',
          },
          actorId,
          { ipAddress: '10.0.0.2', userAgent: 'Chrome' },
        );

        expect(employeeRepo.updateById).toHaveBeenCalledWith(
          empId,
          expect.objectContaining({
            bankDetails: {
              accountHolderName: 'John Doe',
              accountNumber: '123456789012',
              ifscCode: 'HDFC0001234',
              bankName: 'HDFC Bank',
              branchName: 'Koramangala',
            },
            'onboardingChecklist.bankDetailsSubmitted': true,
            updatedBy: actorId,
          }),
          expect.anything(),
        );
        expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
          expect.objectContaining({
            actorId,
            action: AuditAction.EMPLOYEE_UPDATED,
            targetModel: AuditTargetModel.EMPLOYEE,
            targetId: empId,
          }),
          expect.anything(),
        );
        const auditArg = auditLogsService.createAuditLog.mock.calls[0]?.[0] as {
          details: Record<string, unknown>;
        };
        expect(auditArg.details).toEqual(
          expect.objectContaining({
            reason: 'ADMIN_BANK_DETAILS_UPDATED',
            ifscCode: 'HDFC0001234',
            maskedAccountNumber: '********9012',
            previousMaskedAccountNumber: '********7777',
          }),
        );
        expect(auditArg.details.accountNumber).toBeUndefined();
        expect(res).toEqual({
          accountHolderName: 'John Doe',
          bankName: 'HDFC Bank',
          ifscCode: 'HDFC0001234',
          branchName: 'Koramangala',
          accountNumber: '********9012',
        });
      });

      it('updateBankDetails throws 404 when employee is not found', async () => {
        employeeRepo.findById.mockResolvedValue(null);
        await expect(
          service.updateBankDetails(
            new Types.ObjectId(),
            {
              accountHolderName: 'John Doe',
              accountNumber: '123456789012',
              ifscCode: 'HDFC0001234',
              bankName: 'HDFC Bank',
            },
            new Types.ObjectId(),
            { ipAddress: null, userAgent: null },
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.RESOURCE_NOT_FOUND,
          statusCode: HttpStatus.NOT_FOUND,
        });
      });
    });
  });

  describe('optional relationship updates and clearing (teamId, reportingManagerId)', () => {
    const empId = new Types.ObjectId();
    const actorId = new Types.ObjectId();
    const clientMetadata = { ipAddress: '127.0.0.1', userAgent: 'jest' };
    const initialTeamId = new Types.ObjectId();
    const secondTeamId = new Types.ObjectId();
    const initialManagerId = new Types.ObjectId();
    const secondManagerId = new Types.ObjectId();

    const buildPersistedEmp = (
      overrides: Partial<Record<string, unknown>> = {},
    ) => ({
      _id: empId,
      employeeCode: 'EMP-0050',
      firstName: 'Alex',
      lastName: 'Mercer',
      workEmail: 'alex@company.com',
      dateOfJoining: new Date('2025-01-10T00:00:00.000Z'),
      departmentId: activeDepartment._id,
      designationId: activeDesignation._id,
      branchId: activeBranch._id,
      teamId: initialTeamId,
      reportingManagerId: initialManagerId,
      employmentType: EmploymentType.FULL_TIME,
      employmentStatus: EmploymentStatus.ACTIVE,
      skills: [],
      certifications: [],
      deletedAt: null,
      ...overrides,
    });

    it('clears teamId and reportingManagerId to null when explicitly set to null', async () => {
      const before = buildPersistedEmp();
      const after = buildPersistedEmp({
        teamId: null,
        reportingManagerId: null,
      });

      employeeRepo.findById.mockResolvedValueOnce(before as any);
      departmentRepo.findById.mockResolvedValueOnce(activeDepartment as any);
      designationRepo.findById.mockResolvedValueOnce(activeDesignation as any);
      branchRepo.findById.mockResolvedValueOnce(activeBranch as any);
      employeeRepo.updateById.mockResolvedValueOnce(after as any);

      const res = await service.update(
        empId,
        { teamId: null, reportingManagerId: null },
        actorId,
        clientMetadata,
      );

      expect(teamRepo.findById).not.toHaveBeenCalled();
      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        empId,
        expect.objectContaining({
          teamId: null,
          reportingManagerId: null,
          updatedBy: actorId,
        }),
        mockSession,
      );
      expect(res.teamId).toBeNull();
      expect(res.reportingManagerId).toBeNull();
    });

    it('preserves omitted teamId and reportingManagerId as unchanged', async () => {
      const before = buildPersistedEmp();
      const after = buildPersistedEmp({ firstName: 'Alexander' });

      employeeRepo.findById.mockResolvedValueOnce(before as any);
      employeeRepo.updateById.mockResolvedValueOnce(after as any);

      const res = await service.update(
        empId,
        { firstName: 'Alexander' },
        actorId,
        clientMetadata,
      );

      const updatePayload = employeeRepo.updateById.mock.calls[0]?.[1] as
        Record<string, unknown> | undefined;
      expect(updatePayload?.firstName).toBe('Alexander');
      expect(updatePayload).not.toHaveProperty('teamId');
      expect(updatePayload).not.toHaveProperty('reportingManagerId');
      expect(res.teamId).toBe(initialTeamId.toString());
      expect(res.reportingManagerId).toBe(initialManagerId.toString());
    });

    it('sets and changes teamId and reportingManagerId with department compatibility and manager cycle checks', async () => {
      const before = buildPersistedEmp({
        teamId: null,
        reportingManagerId: null,
      });
      const after = buildPersistedEmp({
        teamId: secondTeamId,
        reportingManagerId: secondManagerId,
      });

      employeeRepo.findById
        .mockResolvedValueOnce(before as any)
        .mockResolvedValueOnce({
          ...activeManager,
          _id: secondManagerId,
        } as any);
      departmentRepo.findById.mockResolvedValueOnce(activeDepartment as any);
      designationRepo.findById.mockResolvedValueOnce(activeDesignation as any);
      branchRepo.findById.mockResolvedValueOnce(activeBranch as any);
      teamRepo.findById.mockResolvedValueOnce({
        _id: secondTeamId,
        name: 'Platform',
        departmentId: activeDepartment._id,
        isActive: true,
      } as any);
      employeeRepo.updateById.mockResolvedValueOnce(after as any);

      const res = await service.update(
        empId,
        {
          teamId: secondTeamId.toString(),
          reportingManagerId: secondManagerId.toString(),
        },
        actorId,
        clientMetadata,
      );

      expect(res.teamId).toBe(secondTeamId.toString());
      expect(res.reportingManagerId).toBe(secondManagerId.toString());
    });

    it('allows changing departmentId when teamId is cleared to null simultaneously', async () => {
      const newDeptId = new Types.ObjectId();
      const before = buildPersistedEmp({ teamId: initialTeamId });
      const after = buildPersistedEmp({
        departmentId: newDeptId,
        teamId: null,
      });

      employeeRepo.findById
        .mockResolvedValueOnce(before as any)
        .mockResolvedValueOnce({
          ...activeManager,
          _id: initialManagerId,
        } as any);
      departmentRepo.findById.mockResolvedValueOnce({
        _id: newDeptId,
        name: 'Finance',
        isActive: true,
      } as any);
      designationRepo.findById.mockResolvedValueOnce(activeDesignation as any);
      branchRepo.findById.mockResolvedValueOnce(activeBranch as any);
      employeeRepo.updateById.mockResolvedValueOnce(after as any);

      const res = await service.update(
        empId,
        { departmentId: newDeptId.toString(), teamId: null },
        actorId,
        clientMetadata,
      );

      expect(teamRepo.findById).not.toHaveBeenCalled();
      expect(res.departmentId).toBe(newDeptId.toString());
      expect(res.teamId).toBeNull();
    });
  });

  describe('delete (soft-delete side effects & transaction boundaries)', () => {
    // SECURITY REMEDIATION (Phase 2 / Ambiguity A5): Mandatory handover guard replaces
    // auto-clearing reportingManagerId on softDelete so active subordinates are never orphaned.
    it('revokes pending invitation tokens after verifying zero active direct reports, preserves linked user link, and audits cleanup', async () => {
      const empId = new Types.ObjectId();
      const linkedUserId = new Types.ObjectId();
      const actorId = new Types.ObjectId();
      const existingEmployee = {
        _id: empId,
        userId: linkedUserId,
        employeeCode: 'EMP-0099',
        workEmail: 'deleted.emp@company.com',
        employmentStatus: EmploymentStatus.ACTIVE,
        deletedAt: null,
      };

      employeeRepo.findById.mockResolvedValueOnce(existingEmployee as any);
      employeeRepo.softDelete.mockResolvedValueOnce({
        ...existingEmployee,
        deletedAt: new Date(),
        deletedBy: actorId,
      } as any);
      invitationTokenRepo.revokePendingTokens.mockResolvedValueOnce(1);
      invitationTokenRepo.expireOldPendingTokens.mockResolvedValueOnce(2);

      await service.delete(empId, actorId, {
        ipAddress: '10.0.0.1',
        userAgent: 'jest',
      });

      expect(employeeRepo.softDelete).toHaveBeenCalledWith(
        empId,
        actorId,
        mockSession,
      );
      expect(invitationTokenRepo.revokePendingTokens).toHaveBeenCalledWith(
        empId,
        mockSession,
      );
      expect(invitationTokenRepo.expireOldPendingTokens).toHaveBeenCalledWith(
        empId,
        mockSession,
      );
      expect(userRepo.updateRoles).not.toHaveBeenCalled();
      expect(userRepo.updateStatus).not.toHaveBeenCalled();
      expect(auditLogsService.createAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.EMPLOYEE_DELETED,
          targetModel: AuditTargetModel.EMPLOYEE,
          targetId: empId,
          actorId,
          details: {
            employeeCode: 'EMP-0099',
            workEmail: 'deleted.emp@company.com',
            linkedUserId: linkedUserId.toString(),
            revokedInvitationCount: 1,
            activeDirectReportsChecked: true,
          },
        }),
        mockSession,
      );
    });

    it('throws RESOURCE_NOT_FOUND without mutating tokens or direct reports when employee does not exist', async () => {
      employeeRepo.findById.mockResolvedValueOnce(null);

      await expect(
        service.delete(new Types.ObjectId(), new Types.ObjectId(), {
          ipAddress: null,
          userAgent: null,
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: HttpStatus.NOT_FOUND,
      });

      expect(employeeRepo.softDelete).not.toHaveBeenCalled();
      expect(invitationTokenRepo.revokePendingTokens).not.toHaveBeenCalled();
      expect(
        employeeRepo.clearReportingManagerForDirectReports,
      ).not.toHaveBeenCalled();
    });
  });

  describe('lookupForActor (Phase 2.1 least-privilege authorization)', () => {
    const actorId = new Types.ObjectId();
    const roleId = new Types.ObjectId();
    const sampleDoc = {
      _id: new Types.ObjectId(),
      employeeCode: 'EMP-205',
      firstName: 'Neha',
      lastName: 'Kapoor',
      workEmail: 'neha@company.com',
      employmentStatus: EmploymentStatus.ACTIVE,
    };

    const mockActorPerms = (keys: string[]) => {
      const permObjects = keys.map((key) => ({
        _id: new Types.ObjectId(),
        key,
      }));
      (roleRepo as any).findActiveByIds = jest.fn().mockResolvedValue([
        {
          _id: roleId,
          key: 'CUSTOM_ROLE',
          permissionIds: permObjects.map((p) => p._id),
        },
      ]);
      (permissionRepo as any).findActiveByIds = jest
        .fn()
        .mockResolvedValue(permObjects);
      userRepo.findById.mockResolvedValue({
        _id: actorId,
        roleIds: [roleId],
      });
    };

    it('allows employees.view on directory (with workEmail) but denies unlinkedOnly without employees.assign', async () => {
      mockActorPerms(['employees.view']);
      employeeRepo.findLookup!.mockResolvedValueOnce({
        data: [sampleDoc],
        meta: { page: 1, limit: 25, total: 1, totalPages: 1 },
      });

      const res = await service.lookupForActor(actorId, [roleId], {});
      expect(employeeRepo.findLookup).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ includeWorkEmail: true }),
      );
      expect(res.data[0].workEmail).toBe('neha@company.com');

      await expect(
        service.lookupForActor(actorId, [roleId], { unlinkedOnly: true }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('allows employees.assign on linking/unlinkedOnly without employees.view, while blocking directory/payroll/attendance', async () => {
      mockActorPerms(['employees.assign']);
      employeeRepo.findLookup!.mockResolvedValueOnce({
        data: [sampleDoc],
        meta: { page: 1, limit: 25, total: 1, totalPages: 1 },
      });

      const linkRes = await service.lookupForActor(actorId, [roleId], {
        purpose: 'linking' as never,
        unlinkedOnly: true,
      });
      expect(linkRes.data).toHaveLength(1);
      expect(linkRes.data[0].workEmail).toBe('neha@company.com');

      for (const forbiddenPurpose of [
        undefined,
        'directory',
        'attendance',
        'leaves',
        'payroll',
      ]) {
        await expect(
          service.lookupForActor(actorId, [roleId], {
            purpose: forbiddenPurpose as never,
          }),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      }
    });

    it('allows attendance.view on attendance lookup without workEmail and blocks unrelated purposes', async () => {
      mockActorPerms(['attendance.view']);
      employeeRepo.findLookup!.mockResolvedValueOnce({
        data: [{ ...sampleDoc, workEmail: undefined }],
        meta: { page: 1, limit: 25, total: 1, totalPages: 1 },
      });

      const res = await service.lookupForActor(actorId, [roleId], {
        purpose: 'attendance' as never,
      });
      expect(employeeRepo.findLookup).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ includeWorkEmail: false }),
      );
      expect(res.data[0].workEmail).toBeUndefined();

      await expect(
        service.lookupForActor(actorId, [roleId], {
          purpose: 'payroll' as never,
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      await expect(
        service.lookupForActor(actorId, [roleId], { unlinkedOnly: true }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('allows leave_balances.allocate org-wide for leaves without workEmail, and team-scopes leave_requests.view_team only', async () => {
      mockActorPerms(['leave_balances.allocate']);
      employeeRepo.findLookup!.mockResolvedValueOnce({
        data: [{ ...sampleDoc, workEmail: undefined }],
        meta: { page: 1, limit: 25, total: 1, totalPages: 1 },
      });

      const hrLeavesRes = await service.lookupForActor(actorId, [roleId], {
        purpose: 'leaves' as never,
      });
      expect(employeeRepo.findLookup).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({
          includeWorkEmail: false,
          reportingManagerId: undefined,
        }),
      );
      expect(hrLeavesRes.data[0].workEmail).toBeUndefined();

      const managerEmpId = new Types.ObjectId();
      mockActorPerms(['leave_requests.view_team']);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        _id: managerEmpId,
      });
      employeeRepo.findLookup!.mockResolvedValueOnce({
        data: [{ ...sampleDoc, workEmail: undefined }],
        meta: { page: 1, limit: 25, total: 1, totalPages: 1 },
      });

      await service.lookupForActor(actorId, [roleId], {
        purpose: 'leaves' as never,
      });
      expect(employeeRepo.findLookup).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({
          includeWorkEmail: false,
          reportingManagerId: managerEmpId,
        }),
      );

      // H2: leave_balances.view_team and view_team_transactions must also be strictly team-scoped
      mockActorPerms([
        'leave_balances.view_team',
        'leave_balances.view_team_transactions',
      ]);
      employeeRepo.findByUserId.mockResolvedValueOnce({
        _id: managerEmpId,
      });
      employeeRepo.findLookup!.mockResolvedValueOnce({
        data: [{ ...sampleDoc, workEmail: undefined }],
        meta: { page: 1, limit: 25, total: 1, totalPages: 1 },
      });

      await service.lookupForActor(actorId, [roleId], {
        purpose: 'leaves' as never,
      });
      expect(employeeRepo.findLookup).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({
          includeWorkEmail: false,
          reportingManagerId: managerEmpId,
        }),
      );
    });

    it('allows employee.salaries.assign for payroll lookup without workEmail', async () => {
      mockActorPerms(['employee.salaries.assign']);
      employeeRepo.findLookup!.mockResolvedValueOnce({
        data: [{ ...sampleDoc, workEmail: undefined }],
        meta: { page: 1, limit: 25, total: 1, totalPages: 1 },
      });

      const res = await service.lookupForActor(actorId, [roleId], {
        purpose: 'payroll' as never,
      });
      expect(res.data[0].workEmail).toBeUndefined();
      expect(res.data[0].employeeCode).toBe('EMP-205');

      await expect(
        service.lookupForActor(actorId, [roleId], {
          purpose: 'leaves' as never,
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });

    it('blocks ordinary ESS users and users with zero relevant permissions across all purposes', async () => {
      mockActorPerms([
        'attendance.create',
        'leave_requests.apply',
        'comp_off.claim',
        'payslips.view_own',
      ]);

      for (const purpose of [
        undefined,
        'directory',
        'linking',
        'attendance',
        'leaves',
        'payroll',
      ]) {
        await expect(
          service.lookupForActor(actorId, [roleId], {
            purpose: purpose as never,
          }),
        ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
      }

      mockActorPerms([]);
      await expect(
        service.lookupForActor(actorId, [roleId], {
          purpose: 'attendance' as never,
        }),
      ).rejects.toMatchObject({ statusCode: HttpStatus.FORBIDDEN });
    });
  });

  describe('P1-4 (Phase 2 Hardened): Mandatory Direct-Report Handover on RESIGNED / TERMINATED', () => {
    // SECURITY REMEDIATION (Phase 2 / Ambiguity A5): Replaced legacy silent clearing of
    // reportingManagerId on RESIGNED/TERMINATED with explicit 409 CONFLICT handover block
    // when active direct reports remain, while allowing offboarding once 0 active reports remain.
    it('blocks RESIGNED/TERMINATED with 409 CONFLICT when active direct reports exist, and allows offboarding when countActiveDirectReports is 0', async () => {
      const managerEmpId = new Types.ObjectId();
      const actorId = new Types.ObjectId();
      const metadata = { ipAddress: '10.0.0.1', userAgent: 'jest' };
      const managerEmployee = {
        _id: managerEmpId,
        employeeCode: 'EMP-MGR-1',
        firstName: 'Boss',
        lastName: 'User',
        workEmail: 'boss@company.com',
        dateOfBirth: new Date('1990-01-01'),
        dateOfJoining: new Date('2024-01-01'),
        departmentId: new Types.ObjectId(),
        designationId: new Types.ObjectId(),
        branchId: new Types.ObjectId(),
        employmentType: 'full_time',
        employmentStatus: EmploymentStatus.ACTIVE,
        userId: null,
        deletedAt: null,
      };

      const countMock = jest.fn().mockResolvedValueOnce(4);
      (
        employeeRepo as unknown as {
          countActiveDirectReports?: jest.Mock;
        }
      ).countActiveDirectReports = countMock;

      // 1. Manager resigns with 4 active direct reports -> blocked 409 CONFLICT
      employeeRepo.findById.mockResolvedValueOnce(managerEmployee as any);

      await expect(
        service.updateStatus(
          managerEmpId,
          {
            employmentStatus: EmploymentStatus.RESIGNED,
            lastWorkingDate: new Date('2026-12-31'),
            reason: 'Voluntary resignation',
          },
          actorId,
          metadata,
        ),
      ).rejects.toMatchObject({
        statusCode: HttpStatus.CONFLICT,
      });
      expect(employeeRepo.updateById).not.toHaveBeenCalled();

      // 2. After handover (0 active direct reports) -> TERMINATED succeeds cleanly
      jest.clearAllMocks();
      countMock.mockResolvedValueOnce(0);
      employeeRepo.findById.mockResolvedValueOnce(managerEmployee as any);
      employeeRepo.updateById.mockResolvedValueOnce({
        ...managerEmployee,
        employmentStatus: EmploymentStatus.TERMINATED,
        terminationDate: new Date('2026-12-15'),
      } as any);
      employeeStatusHistoryRepo.create.mockResolvedValueOnce({});

      await service.updateStatus(
        managerEmpId,
        {
          employmentStatus: EmploymentStatus.TERMINATED,
          terminationDate: new Date('2026-12-15'),
          reason: 'Policy termination',
        },
        actorId,
        metadata,
      );
      expect(employeeRepo.updateById).toHaveBeenCalled();

      // 3. Unrelated transition (PROBATION -> ACTIVE) must NOT check or block on direct reports
      jest.clearAllMocks();
      countMock.mockResolvedValueOnce(4);
      employeeRepo.findById.mockResolvedValueOnce({
        ...managerEmployee,
        employmentStatus: EmploymentStatus.PROBATION,
      } as any);
      employeeRepo.updateById.mockResolvedValueOnce({
        ...managerEmployee,
        employmentStatus: EmploymentStatus.ACTIVE,
      } as any);
      employeeStatusHistoryRepo.create.mockResolvedValueOnce({});

      await service.updateStatus(
        managerEmpId,
        { employmentStatus: EmploymentStatus.ACTIVE, reason: 'Confirmed' },
        actorId,
        metadata,
      );
      expect(countMock).not.toHaveBeenCalled();

      delete (
        employeeRepo as unknown as {
          countActiveDirectReports?: jest.Mock;
        }
      ).countActiveDirectReports;
    });
  });

  describe('isRemoteAllowed HR management & defaults', () => {
    const actorId = new Types.ObjectId();
    const metadata = { ipAddress: '127.0.0.1', userAgent: 'Jest' };

    it('defaults isRemoteAllowed to false on create when omitted and returns it in EmployeeResponse', async () => {
      employeeRepo.findByWorkEmail.mockResolvedValueOnce(null);
      employeeRepo.findByCode.mockResolvedValueOnce(null);
      departmentRepo.findById.mockResolvedValueOnce(activeDepartment);
      designationRepo.findById.mockResolvedValueOnce(activeDesignation);
      branchRepo.findById.mockResolvedValueOnce(activeBranch);
      employeeRepo.create.mockImplementationOnce(
        (data: Record<string, unknown>) =>
          Promise.resolve({
            _id: new Types.ObjectId(),
            ...data,
          }),
      );

      const res = await service.create(
        {
          employeeCode: 'EMP-901',
          firstName: 'Neha',
          lastName: 'Verma',
          workEmail: 'neha.verma@company.com',
          dateOfJoining: new Date('2026-06-01'),
          departmentId: activeDepartment._id.toString(),
          designationId: activeDesignation._id.toString(),
          branchId: activeBranch._id.toString(),
          employmentType: EmploymentType.FULL_TIME,
        },
        actorId,
        metadata,
      );

      expect(employeeRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ isRemoteAllowed: false }),
        mockSession,
      );
      expect(res.isRemoteAllowed).toBe(false);
    });

    it('allows HR to create and update isRemoteAllowed and exposes boolean on getOwnProfile', async () => {
      const empId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      const baseDoc = {
        _id: empId,
        userId,
        employeeCode: 'EMP-902',
        firstName: 'Rohan',
        lastName: 'Kapoor',
        workEmail: 'rohan.kapoor@company.com',
        dateOfJoining: new Date('2026-06-01'),
        departmentId: activeDepartment._id,
        designationId: activeDesignation._id,
        branchId: activeBranch._id,
        teamId: null,
        reportingManagerId: null,
        shiftId: null,
        employmentType: EmploymentType.FULL_TIME,
        employmentStatus: EmploymentStatus.ACTIVE,
        onboardingStatus: OnboardingStatus.COMPLETED,
        isRemoteAllowed: false,
        skills: [],
        certifications: [],
      };

      employeeRepo.findById.mockResolvedValueOnce(baseDoc);
      employeeRepo.updateById.mockResolvedValueOnce({
        ...baseDoc,
        isRemoteAllowed: true,
      });

      const updated = await service.update(
        empId,
        { isRemoteAllowed: true },
        actorId,
        metadata,
      );

      expect(employeeRepo.updateById).toHaveBeenCalledWith(
        empId,
        expect.objectContaining({ isRemoteAllowed: true }),
        mockSession,
      );
      expect(updated.isRemoteAllowed).toBe(true);

      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseDoc,
        isRemoteAllowed: undefined,
      });
      departmentRepo.findById.mockResolvedValueOnce(activeDepartment);
      designationRepo.findById.mockResolvedValueOnce(activeDesignation);
      branchRepo.findById.mockResolvedValueOnce(activeBranch);

      const ownLegacy = await service.getOwnProfile(userId);
      expect(ownLegacy.isRemoteAllowed).toBe(false);

      employeeRepo.findByUserId.mockResolvedValueOnce({
        ...baseDoc,
        isRemoteAllowed: true,
      });
      departmentRepo.findById.mockResolvedValueOnce(activeDepartment);
      designationRepo.findById.mockResolvedValueOnce(activeDesignation);
      branchRepo.findById.mockResolvedValueOnce(activeBranch);

      const ownAllowed = await service.getOwnProfile(userId);
      expect(ownAllowed.isRemoteAllowed).toBe(true);
    });

    it('update validates only changed relationships when unchanged department or designation is inactive', async () => {
      const empId = new Types.ObjectId();
      const inactiveDesigId = new Types.ObjectId();
      const newBranchId = new Types.ObjectId();
      const inactiveDeptTeam = {
        _id: new Types.ObjectId(),
        name: 'Legacy Subteam',
        departmentId: inactiveDepartment._id,
        isActive: true,
      };

      const existingEmployee = {
        _id: empId,
        userId: null,
        employeeCode: 'EMP-910',
        firstName: 'Anita',
        lastName: 'Rao',
        workEmail: 'anita.rao@company.com',
        dateOfJoining: new Date('2026-01-01'),
        departmentId: inactiveDepartment._id,
        designationId: inactiveDesigId,
        branchId: activeBranch._id,
        teamId: inactiveDeptTeam._id,
        reportingManagerId: activeManager._id,
        employmentType: EmploymentType.FULL_TIME,
        employmentStatus: EmploymentStatus.ACTIVE,
        onboardingStatus: OnboardingStatus.COMPLETED,
        skills: [],
        certifications: [],
      };

      // 1. Transfer branch while unchanged department, designation, and team belong to inactive units
      employeeRepo.findById.mockResolvedValueOnce(existingEmployee);
      branchRepo.findById.mockResolvedValueOnce({
        _id: newBranchId,
        name: 'Branch B',
        isActive: true,
      });
      employeeRepo.updateById.mockResolvedValueOnce({
        ...existingEmployee,
        branchId: newBranchId,
      });

      const branchUpdated = await service.update(
        empId,
        { branchId: newBranchId.toString() },
        actorId,
        metadata,
      );

      expect(branchUpdated.branchId).toBe(newBranchId.toString());
      expect(departmentRepo.findById).not.toHaveBeenCalled();
      expect(designationRepo.findById).not.toHaveBeenCalled();
      expect(teamRepo.findById).not.toHaveBeenCalled();
      expect(branchRepo.findById).toHaveBeenCalledWith(
        newBranchId,
        mockSession,
      );

      // 2. Assign a new active team in the employee's unchanged inactive department
      const newTeamId = new Types.ObjectId();
      employeeRepo.findById.mockResolvedValueOnce(existingEmployee);
      teamRepo.findById.mockResolvedValueOnce({
        _id: newTeamId,
        name: 'Team 2',
        departmentId: inactiveDepartment._id,
        isActive: true,
      });
      employeeRepo.updateById.mockResolvedValueOnce({
        ...existingEmployee,
        teamId: newTeamId,
      });

      const teamUpdated = await service.update(
        empId,
        { teamId: newTeamId.toString() },
        actorId,
        metadata,
      );

      expect(teamUpdated.teamId).toBe(newTeamId.toString());
      expect(departmentRepo.findById).not.toHaveBeenCalled();

      // 3. Changing departmentId without clearing/changing an incompatible teamId still rejects
      employeeRepo.findById.mockResolvedValueOnce(existingEmployee);
      departmentRepo.findById.mockResolvedValueOnce(activeDepartment);
      teamRepo.findById.mockResolvedValueOnce(inactiveDeptTeam);

      await expect(
        service.update(
          empId,
          { departmentId: activeDepartment._id.toString() },
          actorId,
          metadata,
        ),
      ).rejects.toThrow('Team does not belong to the selected department');
    });

    it('acquires transactional parent locks via lockActiveById when creating or updating relationships', async () => {
      departmentRepo.lockActiveById = jest
        .fn()
        .mockResolvedValue(activeDepartment);
      designationRepo.lockActiveById = jest
        .fn()
        .mockResolvedValue(activeDesignation);
      branchRepo.lockActiveById = jest.fn().mockResolvedValue(activeBranch);
      teamRepo.lockActiveById = jest.fn().mockResolvedValue(activeTeam);
      employeeRepo.findByWorkEmail.mockResolvedValue(null);
      employeeRepo.findByCode.mockResolvedValue(null);
      employeeRepo.create.mockResolvedValue({
        _id: new Types.ObjectId(),
        employeeCode: 'EMP-9991',
        firstName: 'Lock',
        lastName: 'Test',
        workEmail: 'lock@test.com',
        dateOfJoining: new Date('2026-01-01'),
        departmentId: activeDepartment._id,
        designationId: activeDesignation._id,
        branchId: activeBranch._id,
        teamId: activeTeam._id,
        reportingManagerId: null,
        employmentType: EmploymentType.FULL_TIME,
        employmentStatus: EmploymentStatus.PENDING_APPROVAL,
        onboardingStatus: OnboardingStatus.PENDING_INVITE,
        userId: null,
        skills: [],
        certifications: [],
      });

      await service.create(
        {
          employeeCode: 'EMP-9991',
          firstName: 'Lock',
          lastName: 'Test',
          workEmail: 'lock@test.com',
          dateOfJoining: new Date('2026-01-01'),
          departmentId: activeDepartment._id.toString(),
          designationId: activeDesignation._id.toString(),
          branchId: activeBranch._id.toString(),
          teamId: activeTeam._id.toString(),
          employmentType: EmploymentType.FULL_TIME,
        },
        actorId,
        metadata,
      );

      expect(departmentRepo.lockActiveById).toHaveBeenCalledWith(
        activeDepartment._id,
        mockSession,
      );
      expect(designationRepo.lockActiveById).toHaveBeenCalledWith(
        activeDesignation._id,
        mockSession,
      );
      expect(branchRepo.lockActiveById).toHaveBeenCalledWith(
        activeBranch._id,
        mockSession,
      );
      expect(teamRepo.lockActiveById).toHaveBeenCalledWith(
        activeTeam._id,
        mockSession,
      );
    });
  });

  describe('P1-02: branch transfer payroll-period integrity', () => {
    const empId = new Types.ObjectId();
    const actorId = new Types.ObjectId();
    const metadata = { ipAddress: '127.0.0.1', userAgent: 'test-agent' };
    const branchB1Id = new Types.ObjectId();
    const branchB2Id = new Types.ObjectId();
    const deptId = new Types.ObjectId();
    const desigId = new Types.ObjectId();

    const makeEmployee = (overrides: Record<string, unknown> = {}) => ({
      _id: empId,
      userId: null,
      employeeCode: 'EMP-TR-001',
      firstName: 'Ravi',
      lastName: 'Patel',
      workEmail: 'ravi@company.com',
      dateOfJoining: new Date('2026-01-01T00:00:00.000Z'),
      lastWorkingDate: null,
      terminationDate: null,
      departmentId: deptId,
      designationId: desigId,
      branchId: branchB1Id,
      teamId: null,
      reportingManagerId: null,
      employmentType: EmploymentType.FULL_TIME,
      employmentStatus: EmploymentStatus.ACTIVE,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    });

    const branchB1 = {
      _id: branchB1Id,
      name: 'Mumbai HQ',
      timezone: 'Asia/Kolkata',
      isActive: true,
    };
    const branchB2 = {
      _id: branchB2Id,
      name: 'London Office',
      timezone: 'Europe/London',
      isActive: true,
    };

    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-06-15T10:00:00.000Z'));
      branchRepo.findById.mockImplementation((id: Types.ObjectId) => {
        if (id.equals(branchB1Id)) return Promise.resolve(branchB1);
        if (id.equals(branchB2Id)) return Promise.resolve(branchB2);
        return Promise.resolve(null);
      });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    const makePeriodDoc = (
      status: PayrollPeriodStatus,
      startDateStr: string,
      endDateStr: string,
      id: Types.ObjectId = new Types.ObjectId(),
    ) =>
      ({
        _id: id,
        periodCode: `PR-${startDateStr.slice(0, 7)}`,
        status,
        startDate: new Date(`${startDateStr}T00:00:00.000Z`),
        endDate: new Date(`${endDateStr}T00:00:00.000Z`),
      }) as PayrollPeriodLean;

    it('allows branch transfer when no locked payroll period affects the employee', async () => {
      const emp = makeEmployee();
      employeeRepo.findById.mockResolvedValue(emp);
      payrollPeriodRepo.findLockedPeriodsForEmployeeMutation.mockResolvedValue(
        [],
      );
      employeeRepo.updateById.mockResolvedValue({
        ...emp,
        branchId: branchB2Id,
      });

      const updated = await service.update(
        empId,
        { branchId: branchB2Id.toString() },
        actorId,
        metadata,
      );

      expect(updated.branchId).toBe(branchB2Id.toString());
      expect(employeeRepo.updateById).toHaveBeenCalledTimes(1);
    });

    it('rejects branch transfer overlapping an APPROVED payroll period with 409 CONFLICT', async () => {
      const emp = makeEmployee();
      employeeRepo.findById.mockResolvedValue(emp);
      payrollPeriodRepo.findLockedPeriodsForEmployeeMutation.mockResolvedValue([
        makePeriodDoc(PayrollPeriodStatus.APPROVED, '2026-06-01', '2026-06-30'),
      ]);

      await expect(
        service.update(
          empId,
          { branchId: branchB2Id.toString() },
          actorId,
          metadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CONCURRENT_MODIFICATION,
        statusCode: HttpStatus.CONFLICT,
      });

      expect(employeeRepo.updateById).not.toHaveBeenCalled();
    });

    it('rejects branch transfer overlapping a FINALIZED payroll period with 409 CONFLICT', async () => {
      const emp = makeEmployee();
      employeeRepo.findById.mockResolvedValue(emp);
      payrollPeriodRepo.findLockedPeriodsForEmployeeMutation.mockResolvedValue([
        makePeriodDoc(
          PayrollPeriodStatus.FINALIZED,
          '2026-06-01',
          '2026-06-30',
        ),
      ]);

      await expect(
        service.update(
          empId,
          { branchId: branchB2Id.toString() },
          actorId,
          metadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CONCURRENT_MODIFICATION,
        statusCode: HttpStatus.CONFLICT,
      });

      expect(employeeRepo.updateById).not.toHaveBeenCalled();
    });

    it('allows branch transfer outside locked payroll period (both prior finalized month and post-period joiner)', async () => {
      const emp = makeEmployee();
      employeeRepo.findById.mockResolvedValue(emp);
      payrollPeriodRepo.findLockedPeriodsForEmployeeMutation.mockResolvedValue([
        makePeriodDoc(
          PayrollPeriodStatus.FINALIZED,
          '2026-05-01',
          '2026-05-31',
        ),
      ]);
      employeeRepo.updateById.mockResolvedValue({
        ...emp,
        branchId: branchB2Id,
      });

      const resPastFinalized = await service.update(
        empId,
        { branchId: branchB2Id.toString() },
        actorId,
        metadata,
      );
      expect(resPastFinalized.branchId).toBe(branchB2Id.toString());

      const futureEmp = makeEmployee({
        dateOfJoining: new Date('2026-07-01T00:00:00.000Z'),
      });
      employeeRepo.findById.mockResolvedValue(futureEmp);
      payrollPeriodRepo.findLockedPeriodsForEmployeeMutation.mockResolvedValue([
        makePeriodDoc(PayrollPeriodStatus.APPROVED, '2026-06-01', '2026-06-30'),
      ]);
      employeeRepo.updateById.mockResolvedValue({
        ...futureEmp,
        branchId: branchB2Id,
      });

      const updated = await service.update(
        empId,
        { branchId: branchB2Id.toString() },
        actorId,
        metadata,
      );

      expect(updated.branchId).toBe(branchB2Id.toString());
      expect(employeeRepo.updateById).toHaveBeenCalledTimes(2);
    });

    it('acquires transactional lock on affected COMPLETED period and aborts with 409 if payroll period status changed concurrently', async () => {
      const emp = makeEmployee();
      const completedPeriodId = new Types.ObjectId();
      employeeRepo.findById.mockResolvedValue(emp);
      payrollPeriodRepo.findLockedPeriodsForEmployeeMutation.mockResolvedValue(
        [],
      );
      payrollPeriodRepo.findCompletedPeriods.mockResolvedValue([
        makePeriodDoc(
          PayrollPeriodStatus.COMPLETED,
          '2026-06-01',
          '2026-06-30',
          completedPeriodId,
        ),
      ]);
      payrollPeriodRepo.lockCompletedPeriodById.mockResolvedValue(null);

      await expect(
        service.update(
          empId,
          { branchId: branchB2Id.toString() },
          actorId,
          metadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CONCURRENT_MODIFICATION,
        statusCode: HttpStatus.CONFLICT,
      });

      expect(payrollPeriodRepo.lockCompletedPeriodById).toHaveBeenCalledWith(
        completedPeriodId,
        mockSession,
      );
      expect(employeeRepo.updateById).not.toHaveBeenCalled();
    });

    it('allows non-branch employee updates even when an APPROVED payroll period overlaps', async () => {
      const emp = makeEmployee();
      employeeRepo.findById.mockResolvedValue(emp);
      employeeRepo.updateById.mockResolvedValue({
        ...emp,
        firstName: 'UpdatedName',
      });

      const updated = await service.update(
        empId,
        { firstName: 'UpdatedName' },
        actorId,
        metadata,
      );

      expect(updated.firstName).toBe('UpdatedName');
      expect(
        payrollPeriodRepo.findLockedPeriodsForEmployeeMutation,
      ).not.toHaveBeenCalled();
    });

    it('F-03 Test 1: blocks branch transfer for RESIGNED or TERMINATED employee overlapping an APPROVED payroll period', async () => {
      const resignedMidPeriodEmp = makeEmployee({
        employmentStatus: EmploymentStatus.RESIGNED,
        lastWorkingDate: new Date('2026-06-18T00:00:00.000Z'),
      });
      employeeRepo.findById.mockResolvedValue(resignedMidPeriodEmp);
      payrollPeriodRepo.findLockedPeriodsForEmployeeMutation.mockResolvedValue([
        makePeriodDoc(PayrollPeriodStatus.APPROVED, '2026-06-01', '2026-06-30'),
      ]);

      await expect(
        service.update(
          empId,
          { branchId: branchB2Id.toString() },
          actorId,
          metadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CONCURRENT_MODIFICATION,
        statusCode: HttpStatus.CONFLICT,
      });

      const terminatedMidPeriodEmp = makeEmployee({
        employmentStatus: EmploymentStatus.TERMINATED,
        terminationDate: new Date('2026-06-20T00:00:00.000Z'),
      });
      employeeRepo.findById.mockResolvedValue(terminatedMidPeriodEmp);

      await expect(
        service.update(
          empId,
          { branchId: branchB2Id.toString() },
          actorId,
          metadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CONCURRENT_MODIFICATION,
        statusCode: HttpStatus.CONFLICT,
      });
      expect(employeeRepo.updateById).not.toHaveBeenCalled();
    });

    it('F-03 Test 2: enforces FINALIZED period boundary in non-IST branch timezone (America/New_York) when UTC and branch dates differ', async () => {
      const nyBranchId = new Types.ObjectId();
      const nyBranch = {
        _id: nyBranchId,
        name: 'New York Office',
        timezone: 'America/New_York',
        isActive: true,
      };
      branchRepo.findById.mockImplementation((id: Types.ObjectId) => {
        if (id.equals(nyBranchId)) return Promise.resolve(nyBranch);
        if (id.equals(branchB2Id)) return Promise.resolve(branchB2);
        return Promise.resolve(null);
      });

      const nyEmp = makeEmployee({ branchId: nyBranchId });
      employeeRepo.findById.mockResolvedValue(nyEmp);
      payrollPeriodRepo.findLockedPeriodsForEmployeeMutation.mockResolvedValue([
        makePeriodDoc(
          PayrollPeriodStatus.FINALIZED,
          '2026-05-01',
          '2026-05-31',
        ),
      ]);

      // 2026-06-01T02:00:00.000Z is already 2026-06-01 in UTC, but still 2026-05-31 22:00 EDT in America/New_York -> BLOCKED
      jest.setSystemTime(new Date('2026-06-01T02:00:00.000Z'));
      await expect(
        service.update(
          empId,
          { branchId: branchB2Id.toString() },
          actorId,
          metadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CONCURRENT_MODIFICATION,
        statusCode: HttpStatus.CONFLICT,
      });
      expect(employeeRepo.updateById).not.toHaveBeenCalled();

      // 2026-06-01T04:05:00.000Z is 2026-06-01 00:05 EDT in America/New_York (> 2026-05-31 endDate) -> ALLOWED
      jest.setSystemTime(new Date('2026-06-01T04:05:00.000Z'));
      employeeRepo.updateById.mockResolvedValue({
        ...nyEmp,
        branchId: branchB2Id,
      });

      const transferred = await service.update(
        empId,
        { branchId: branchB2Id.toString() },
        actorId,
        metadata,
      );
      expect(transferred.branchId).toBe(branchB2Id.toString());
    });

    it('F-03 Test 3: allows post-exit branch transfer for RESIGNED employee who left before a locked APPROVED period', async () => {
      const exitedEmp = makeEmployee({
        employmentStatus: EmploymentStatus.RESIGNED,
        lastWorkingDate: new Date('2026-05-20T00:00:00.000Z'),
      });
      employeeRepo.findById.mockResolvedValue(exitedEmp);
      payrollPeriodRepo.findLockedPeriodsForEmployeeMutation.mockResolvedValue([
        makePeriodDoc(PayrollPeriodStatus.APPROVED, '2026-06-01', '2026-06-30'),
      ]);
      employeeRepo.updateById.mockResolvedValue({
        ...exitedEmp,
        branchId: branchB2Id,
      });

      const updated = await service.update(
        empId,
        { branchId: branchB2Id.toString() },
        actorId,
        metadata,
      );

      expect(updated.branchId).toBe(branchB2Id.toString());
      expect(employeeRepo.updateById).toHaveBeenCalledTimes(1);
    });

    it('F-03 Transfer Parity: blocks post transferEmployee branch change overlapping an APPROVED payroll period while allowing non-branch transfers', async () => {
      const emp = makeEmployee({
        userId: null,
        teamId: null,
      });
      employeeRepo.findById.mockResolvedValue(emp);
      departmentRepo.findById.mockResolvedValue({
        _id: deptId,
        name: 'Engineering',
        isActive: true,
      });
      designationRepo.findById.mockResolvedValue({
        _id: desigId,
        name: 'Engineer',
        isActive: true,
      });
      payrollPeriodRepo.findLockedPeriodsForEmployeeMutation.mockResolvedValue([
        makePeriodDoc(PayrollPeriodStatus.APPROVED, '2026-06-01', '2026-06-30'),
      ]);

      await expect(
        service.transferEmployee(
          empId,
          {
            toBranchId: branchB2Id.toString(),
            reason: 'Mid-cycle branch move',
          },
          actorId,
          metadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CONCURRENT_MODIFICATION,
        statusCode: HttpStatus.CONFLICT,
      });
      expect(employeeRepo.updateById).not.toHaveBeenCalled();

      employeeRepo.updateById.mockResolvedValue({
        ...emp,
        branchId: branchB1Id,
      });

      const unchangedBranchTransfer = await service.transferEmployee(
        empId,
        {
          toBranchId: branchB1Id.toString(),
          reason: 'Department-only confirmation',
        },
        actorId,
        metadata,
      );
      expect(unchangedBranchTransfer.branchId).toBe(branchB1Id.toString());
      expect(employeeRepo.updateById).toHaveBeenCalledTimes(1);
    });
  });

  describe('update hardening & Edit Employee edge cases', () => {
    const empId = new Types.ObjectId();
    const actorId = new Types.ObjectId();
    const metadata = { ipAddress: '127.0.0.1', userAgent: 'Jest' };

    const makeBaseEmployee = (overrides: Record<string, unknown> = {}) => ({
      _id: empId,
      userId: null,
      employeeCode: 'SMS/2026/08',
      firstName: 'Disha',
      lastName: 'Tiwari',
      workEmail: 'disha@company.com',
      dateOfJoining: new Date('2026-04-01T00:00:00.000Z'),
      lastWorkingDate: null,
      terminationDate: null,
      departmentId: activeDepartment._id,
      designationId: activeDesignation._id,
      branchId: activeBranch._id,
      teamId: null,
      reportingManagerId: null,
      employmentType: EmploymentType.FULL_TIME,
      employmentStatus: EmploymentStatus.ACTIVE,
      onboardingStatus: OnboardingStatus.PENDING_INVITE,
      isRemoteAllowed: false,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    });

    it('updates permitted fields cleanly without modifying immutable employeeCode', async () => {
      const existing = makeBaseEmployee();
      employeeRepo.findById.mockResolvedValue(existing);
      employeeRepo.updateById.mockImplementationOnce(
        (_id: unknown, payload: Record<string, unknown>) =>
          Promise.resolve({ ...existing, ...payload }),
      );

      const updated = await service.update(
        empId,
        {
          firstName: 'Disha',
          lastName: 'Verma',
          employmentType: EmploymentType.CONTRACT,
          isRemoteAllowed: true,
        },
        actorId,
        metadata,
      );

      expect(updated.lastName).toBe('Verma');
      expect(updated.employmentType).toBe(EmploymentType.CONTRACT);
      expect(updated.isRemoteAllowed).toBe(true);
      expect(updated.employeeCode).toBe('SMS/2026/08');
      expect(employeeRepo.findByWorkEmail).not.toHaveBeenCalled();
    });

    it('treats case-only workEmail differences as unchanged and avoids duplicate check or invite revocation', async () => {
      const existing = makeBaseEmployee({ workEmail: 'disha@company.com' });
      employeeRepo.findById.mockResolvedValue(existing);
      employeeRepo.updateById.mockImplementationOnce(
        (_id: unknown, payload: Record<string, unknown>) =>
          Promise.resolve({ ...existing, ...payload }),
      );

      const updated = await service.update(
        empId,
        {
          firstName: 'Disha Updated',
          workEmail: '  DISHA@Company.COM  ',
        },
        actorId,
        metadata,
      );

      expect(employeeRepo.findByWorkEmail).not.toHaveBeenCalled();
      expect(invitationTokenRepo.revokePendingTokens).not.toHaveBeenCalled();
      expect(updated.workEmail).toBe('disha@company.com');
      expect(updated.firstName).toBe('Disha Updated');
    });

    it('rejects duplicate workEmail with 409 Conflict from pre-check and concurrent E11000 race', async () => {
      const existing = makeBaseEmployee();
      employeeRepo.findById.mockResolvedValue(existing);
      employeeRepo.findByWorkEmail.mockResolvedValueOnce({
        _id: new Types.ObjectId(),
        workEmail: 'taken@company.com',
      });

      await expect(
        service.update(
          empId,
          { workEmail: 'TAKEN@Company.com' },
          actorId,
          metadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
        message: 'Work email already exists',
      });
      expect(employeeRepo.updateById).not.toHaveBeenCalled();

      employeeRepo.findByWorkEmail.mockResolvedValueOnce(null);
      employeeRepo.updateById.mockRejectedValueOnce({
        code: 11000,
        keyPattern: { workEmail: 1 },
      });

      await expect(
        service.update(
          empId,
          { workEmail: 'race@company.com' },
          actorId,
          metadata,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
        message: 'Work email already exists',
      });
    });

    it('throws 404 when updating non-existent employee ID', async () => {
      employeeRepo.findById.mockResolvedValue(null);

      await expect(
        service.update(empId, { firstName: 'Missing' }, actorId, metadata),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        statusCode: HttpStatus.NOT_FOUND,
      });
    });
  });
});
