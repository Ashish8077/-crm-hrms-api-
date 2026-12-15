/* eslint-disable @typescript-eslint/unbound-method */
import { HttpStatus } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { WorkModeRequestService } from './work-mode-request.service';
import {
  WorkModeRequestLean,
  WorkModeRequestRepository,
} from '../repositories/work-mode-request.repository';
import {
  EmployeeLean,
  EmployeeRepository,
} from '../../employees/repositories/employee.repository';
import { BranchRepository } from '../../branches/repositories/branch.repository';
import { AuthorizationService } from '../../authorization/authorization.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import {
  WorkModeRequestStatus,
  WorkModeRequestType,
} from '../constants/attendance.constant';
import {
  EmploymentStatus,
  EmploymentType,
} from '../../employees/constants/employee.constant';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { ErrorCode } from '../../../common/errors/error-codes';

describe('WorkModeRequestService', () => {
  let service: WorkModeRequestService;
  let repo: jest.Mocked<WorkModeRequestRepository>;
  let employeeRepo: jest.Mocked<EmployeeRepository>;
  let branchRepo: jest.Mocked<BranchRepository>;
  let authorizationService: jest.Mocked<AuthorizationService>;
  let auditLogsService: jest.Mocked<AuditLogsService>;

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

  const employeeUserId = new Types.ObjectId();
  const employeeId = new Types.ObjectId();
  const managerUserId = new Types.ObjectId();
  const managerEmployeeId = new Types.ObjectId();
  const otherManagerUserId = new Types.ObjectId();
  const otherManagerEmployeeId = new Types.ObjectId();
  const hrUserId = new Types.ObjectId();
  const branchId = new Types.ObjectId();
  const requestId = new Types.ObjectId();

  const clientMeta = { ipAddress: '127.0.0.1', userAgent: 'Jest/1.0' };

  const mockEmployee = {
    _id: employeeId,
    userId: employeeUserId,
    employeeCode: 'EMP-101',
    firstName: 'Asha',
    lastName: 'Rao',
    workEmail: 'asha@company.com',
    reportingManagerId: managerEmployeeId,
    branchId,
    employmentStatus: EmploymentStatus.ACTIVE,
    employmentType: EmploymentType.FULL_TIME,
    dateOfJoining: new Date('2024-01-01T00:00:00.000Z'),
    deletedAt: null,
  } as unknown as EmployeeLean;

  const mockManager = {
    _id: managerEmployeeId,
    userId: managerUserId,
    employeeCode: 'EMP-MGR',
    firstName: 'Ravi',
    lastName: 'Verma',
    workEmail: 'ravi@company.com',
    reportingManagerId: null,
    branchId,
    employmentStatus: EmploymentStatus.ACTIVE,
    employmentType: EmploymentType.FULL_TIME,
    dateOfJoining: new Date('2022-01-01T00:00:00.000Z'),
    deletedAt: null,
  } as unknown as EmployeeLean;

  const mockOtherEmployee = {
    ...mockManager,
    _id: otherManagerEmployeeId,
    userId: otherManagerUserId,
    employeeCode: 'EMP-OTHER',
  } as unknown as EmployeeLean;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WorkModeRequestService,
        {
          provide: WorkModeRequestRepository,
          useValue: {
            create: jest.fn(),
            findById: jest.fn(),
            findOverlappingRequest: jest.fn().mockResolvedValue(null),
            findApprovedForEmployeeAndDate: jest.fn().mockResolvedValue(null),
            findList: jest.fn(),
            updateStatusAtomic: jest.fn(),
          },
        },
        {
          provide: EmployeeRepository,
          useValue: {
            findById: jest.fn(),
            findByUserId: jest.fn(),
            findSoftDeletedByUserId: jest.fn().mockResolvedValue(null),
            findSummariesByIds: jest.fn().mockResolvedValue(new Map()),
            findByReportingManager: jest.fn().mockResolvedValue([]),
            findActiveByReportingManager: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: BranchRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue({
              _id: branchId,
              timezone: 'Asia/Kolkata',
            }),
          },
        },
        {
          provide: AuthorizationService,
          useValue: {
            hasPermission: jest.fn().mockResolvedValue(false),
          },
        },
        {
          provide: AuditLogsService,
          useValue: {
            createAuditLog: jest.fn(),
          },
        },
        {
          provide: getConnectionToken(),
          useValue: mockConnection,
        },
      ],
    }).compile();

    service = module.get(WorkModeRequestService);
    repo = module.get(WorkModeRequestRepository);
    employeeRepo = module.get(EmployeeRepository);
    branchRepo = module.get(BranchRepository);
    authorizationService = module.get(AuthorizationService);
    auditLogsService = module.get(AuditLogsService);
    void branchRepo;
  });

  it('creates a single-day or range WFH request cleanly with PENDING status and initial history', async () => {
    employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
    repo.create.mockImplementation((data) =>
      Promise.resolve({
        _id: requestId,
        ...data,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as unknown as WorkModeRequestLean),
    );

    const created = await service.createRequest(
      employeeUserId,
      {
        requestType: WorkModeRequestType.WFH,
        startDate: '2026-12-10',
        endDate: '2026-12-12',
        reason: 'Deep focus quarterly planning from home',
        attachmentUrl: 'https://docs.company.com/wfh-plan.pdf',
      },
      clientMeta,
    );

    expect(created.requestType).toBe(WorkModeRequestType.WFH);
    expect(created.totalDays).toBe(3);
    expect(created.status).toBe(WorkModeRequestStatus.PENDING);
    expect(created.approvalHistory).toHaveLength(1);
    expect(created.attachmentUrl).toBe('https://docs.company.com/wfh-plan.pdf');
    expect(auditLogsService.createAuditLog).toHaveBeenCalledTimes(1);
  });

  it('creates an ON_DUTY request with required purpose and destination', async () => {
    employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
    repo.create.mockImplementation((data) =>
      Promise.resolve({
        _id: requestId,
        ...data,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as unknown as WorkModeRequestLean),
    );

    const created = await service.createRequest(
      employeeUserId,
      {
        requestType: WorkModeRequestType.ON_DUTY,
        startDate: '2026-12-15',
        reason: 'Onsite deployment support at client data center',
        purpose: 'Client server migration',
        destination: 'Acme Corp HQ, Pune',
      },
      clientMeta,
    );

    expect(created.requestType).toBe(WorkModeRequestType.ON_DUTY);
    expect(created.totalDays).toBe(1);
    expect(created.purpose).toBe('Client server migration');
    expect(created.destination).toBe('Acme Corp HQ, Pune');
  });

  it('rejects duplicate WFH or conflicting ON_DUTY requests on overlapping dates with 409 CONFLICT', async () => {
    employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
    repo.findOverlappingRequest.mockResolvedValueOnce({
      _id: new Types.ObjectId(),
      employeeId,
      requestType: WorkModeRequestType.WFH,
      startDate: '2026-12-10',
      endDate: '2026-12-12',
      status: WorkModeRequestStatus.APPROVED,
    } as unknown as WorkModeRequestLean);

    await expect(
      service.createRequest(
        employeeUserId,
        {
          requestType: WorkModeRequestType.ON_DUTY,
          startDate: '2026-12-11',
          endDate: '2026-12-13',
          reason: 'Overlapping client visit should conflict cleanly',
          purpose: 'Client meeting',
          destination: 'Client site',
        },
        clientMeta,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_ALREADY_EXISTS,
      statusCode: HttpStatus.CONFLICT,
    });
  });

  it('allows direct reporting manager to approve and records approvalHistory without HR override', async () => {
    const pendingDoc = {
      _id: requestId,
      employeeId,
      reportingManagerId: managerEmployeeId,
      requestType: WorkModeRequestType.WFH,
      startDate: '2026-12-10',
      endDate: '2026-12-10',
      totalDays: 1,
      reason: 'WFH request',
      status: WorkModeRequestStatus.PENDING,
      appliedAt: new Date(),
      approvalHistory: [],
      deletedAt: null,
      deletedBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as unknown as WorkModeRequestLean;

    repo.findById.mockResolvedValue(pendingDoc);
    employeeRepo.findByUserId.mockResolvedValue(mockManager);
    employeeRepo.findById.mockResolvedValue(mockEmployee);
    authorizationService.hasPermission.mockResolvedValue(false);
    repo.updateStatusAtomic.mockResolvedValue({
      ...pendingDoc,
      status: WorkModeRequestStatus.APPROVED,
      reviewedBy: managerUserId,
      reviewedAt: new Date(),
      reviewRemarks: 'Approved by manager',
      approvalHistory: [
        {
          actorId: managerUserId,
          fromStatus: WorkModeRequestStatus.PENDING,
          toStatus: WorkModeRequestStatus.APPROVED,
          remarks: 'Approved by manager',
          timestamp: new Date(),
          isOverride: false,
        },
      ],
    });

    const res = await service.approveRequest(
      requestId,
      managerUserId,
      { reviewRemarks: 'Approved by manager' },
      clientMeta,
    );

    expect(res.status).toBe(WorkModeRequestStatus.APPROVED);
    expect(res.approvalHistory[0].isOverride).toBe(false);
  });

  it('prevents self-approval and unauthorized approver from approving or rejecting', async () => {
    const pendingDoc = {
      _id: requestId,
      employeeId,
      reportingManagerId: managerEmployeeId,
      requestType: WorkModeRequestType.WFH,
      startDate: '2026-12-10',
      endDate: '2026-12-10',
      totalDays: 1,
      reason: 'WFH request',
      status: WorkModeRequestStatus.PENDING,
      appliedAt: new Date(),
      approvalHistory: [],
      deletedAt: null,
      deletedBy: null,
    } as unknown as WorkModeRequestLean;

    repo.findById.mockResolvedValue(pendingDoc);

    // 1. Self-approval blocked
    employeeRepo.findByUserId.mockResolvedValue(mockEmployee);
    await expect(
      service.approveRequest(requestId, employeeUserId, {}, clientMeta),
    ).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
      statusCode: HttpStatus.FORBIDDEN,
    });

    // 2. Unrelated employee without ATTENDANCE_APPROVE blocked
    employeeRepo.findByUserId.mockResolvedValue(mockOtherEmployee);
    employeeRepo.findById.mockResolvedValue(mockEmployee);
    authorizationService.hasPermission.mockResolvedValue(false);
    await expect(
      service.approveRequest(requestId, otherManagerUserId, {}, clientMeta),
    ).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
      statusCode: HttpStatus.FORBIDDEN,
    });

    // 3. Unlinked HR Admin with ATTENDANCE_APPROVE allowed as override
    employeeRepo.findByUserId.mockResolvedValue(null);
    authorizationService.hasPermission.mockImplementation((_id, key) =>
      Promise.resolve(key === PermissionKeys.ATTENDANCE_APPROVE),
    );
    repo.updateStatusAtomic.mockResolvedValue({
      ...pendingDoc,
      status: WorkModeRequestStatus.REJECTED,
      reviewedBy: hrUserId,
      reviewedAt: new Date(),
      rejectionReason: 'Team coverage needed at office',
      approvalHistory: [
        {
          actorId: hrUserId,
          fromStatus: WorkModeRequestStatus.PENDING,
          toStatus: WorkModeRequestStatus.REJECTED,
          remarks: 'Team coverage needed at office',
          timestamp: new Date(),
          isOverride: true,
        },
      ],
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const rejected = await service.rejectRequest(
      requestId,
      hrUserId,
      { reason: 'Team coverage needed at office' },
      clientMeta,
    );
    expect(rejected.status).toBe(WorkModeRequestStatus.REJECTED);
    expect(rejected.approvalHistory[0].isOverride).toBe(true);
  });

  describe('Manager Workspace live direct-report scoping (Phase D)', () => {
    it('shows historical pending request submitted before manager reassignment when using live active direct reports', async () => {
      const staleHistoricalPending = {
        _id: requestId,
        employeeId,
        reportingManagerId: null, // Created before Disha was assigned to Ashish
        requestType: WorkModeRequestType.WFH,
        startDate: '2026-12-18',
        endDate: '2026-12-18',
        totalDays: 1,
        reason: 'Historical WFH request before manager update',
        status: WorkModeRequestStatus.PENDING,
        appliedAt: new Date(),
        approvalHistory: [],
        deletedAt: null,
        deletedBy: null,
      } as unknown as WorkModeRequestLean;

      employeeRepo.findByUserId.mockResolvedValue(mockManager);
      employeeRepo.findActiveByReportingManager.mockResolvedValue([
        mockEmployee,
      ]);
      employeeRepo.findSummariesByIds.mockResolvedValue(
        new Map([
          [
            employeeId.toString(),
            {
              id: employeeId.toString(),
              employeeId: employeeId.toString(),
              employeeCode: 'EMP-101',
              firstName: 'Asha',
              lastName: 'Rao',
              workEmail: 'asha@company.com',
            },
          ],
        ]),
      );
      repo.findList.mockResolvedValue({
        data: [staleHistoricalPending],
        meta: {
          total: 1,
          page: 1,
          limit: 10,
          totalPages: 1,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      const res = await service.getPendingApprovals(managerUserId, {
        scope: 'team',
        page: 1,
        limit: 10,
      });

      expect(employeeRepo.findActiveByReportingManager).toHaveBeenCalledWith(
        managerEmployeeId,
      );
      expect(repo.findList).toHaveBeenCalledWith(
        expect.objectContaining({
          status: WorkModeRequestStatus.PENDING,
          employeeId: { $in: [employeeId] },
        }),
        1,
        10,
      );
      expect(res.data).toHaveLength(1);
      expect(res.data[0].id).toBe(requestId.toString());
    });

    it('removes pending request visibility from former manager after employee reassignment', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockOtherEmployee);
      employeeRepo.findActiveByReportingManager.mockResolvedValue([]);

      const res = await service.getPendingApprovals(otherManagerUserId, {
        scope: 'team',
        page: 1,
        limit: 10,
      });

      expect(res.data).toEqual([]);
      expect(res.meta.total).toBe(0);
      expect(repo.findList).not.toHaveBeenCalled();
    });

    it('restricts dual HR + Manager user to active direct reports under scope=team while preserving org scope', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockManager);
      employeeRepo.findActiveByReportingManager.mockResolvedValue([
        mockEmployee,
      ]);
      authorizationService.hasPermission.mockImplementation((_id, key) =>
        Promise.resolve(
          key === PermissionKeys.ATTENDANCE_APPROVE ||
            key === PermissionKeys.ATTENDANCE_VIEW,
        ),
      );
      repo.findList.mockResolvedValue({
        data: [],
        meta: {
          total: 0,
          page: 1,
          limit: 10,
          totalPages: 0,
          hasNextPage: false,
          hasPreviousPage: false,
        },
      });

      await service.getPendingApprovals(managerUserId, {
        scope: 'team',
        page: 1,
        limit: 10,
      });

      expect(repo.findList).toHaveBeenLastCalledWith(
        expect.objectContaining({
          status: WorkModeRequestStatus.PENDING,
          employeeId: { $in: [employeeId] },
        }),
        1,
        10,
      );

      await service.getPendingApprovals(managerUserId, {
        scope: 'org',
        page: 1,
        limit: 20,
      });

      expect(repo.findList).toHaveBeenLastCalledWith(
        expect.objectContaining({
          status: WorkModeRequestStatus.PENDING,
          employeeId: { $ne: managerEmployeeId },
        }),
        1,
        20,
      );
    });

    it('blocks unauthorized manager from calling scope=org in getPendingApprovals and listRequests', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockManager);
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.getPendingApprovals(managerUserId, { scope: 'org' }),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      await expect(
        service.listRequests(managerUserId, { scope: 'org' }),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('blocks non-direct-report employeeId filter under listRequests?scope=team and returns empty under pending', async () => {
      employeeRepo.findByUserId.mockResolvedValue(mockManager);
      employeeRepo.findActiveByReportingManager.mockResolvedValue([
        mockEmployee,
      ]);

      const pendingRes = await service.getPendingApprovals(managerUserId, {
        scope: 'team',
        employeeId: otherManagerEmployeeId.toString(),
      });
      expect(pendingRes.data).toEqual([]);
      expect(repo.findList).not.toHaveBeenCalled();

      await expect(
        service.listRequests(managerUserId, {
          scope: 'team',
          employeeId: otherManagerEmployeeId.toString(),
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('allows current live reporting manager to approve and reject even when WorkModeRequest.reportingManagerId snapshot is stale', async () => {
      const staleSnapshotDoc = {
        _id: requestId,
        employeeId,
        reportingManagerId: otherManagerEmployeeId, // Stale old manager snapshot
        requestType: WorkModeRequestType.ON_DUTY,
        startDate: '2026-12-20',
        endDate: '2026-12-20',
        totalDays: 1,
        reason: 'Client deployment visit',
        purpose: 'Production rollout support',
        destination: 'Mumbai Client Office',
        status: WorkModeRequestStatus.PENDING,
        appliedAt: new Date(),
        approvalHistory: [],
        deletedAt: null,
        deletedBy: null,
      } as unknown as WorkModeRequestLean;

      repo.findById.mockResolvedValue(staleSnapshotDoc);
      employeeRepo.findByUserId.mockResolvedValue(mockManager);
      employeeRepo.findById.mockResolvedValue(mockEmployee);
      authorizationService.hasPermission.mockResolvedValue(false);
      repo.updateStatusAtomic.mockResolvedValue({
        ...staleSnapshotDoc,
        status: WorkModeRequestStatus.APPROVED,
        reviewedBy: managerUserId,
        reviewedAt: new Date(),
        approvalHistory: [
          {
            actorId: managerUserId,
            fromStatus: WorkModeRequestStatus.PENDING,
            toStatus: WorkModeRequestStatus.APPROVED,
            remarks: 'Approved by live manager',
            timestamp: new Date(),
            isOverride: false,
          },
        ],
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const approved = await service.approveRequest(
        requestId,
        managerUserId,
        { reviewRemarks: 'Approved by live manager' },
        clientMeta,
      );
      expect(approved.status).toBe(WorkModeRequestStatus.APPROVED);
      expect(approved.approvalHistory[0].isOverride).toBe(false);

      // Former manager in stale snapshot is still blocked from approving or viewing
      employeeRepo.findByUserId.mockResolvedValue(mockOtherEmployee);
      await expect(
        service.approveRequest(requestId, otherManagerUserId, {}, clientMeta),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
      await expect(
        service.getRequestById(otherManagerUserId, requestId),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('blocks manager decision and view when applicant is non-active (resigned/terminated)', async () => {
      const inactiveEmp = {
        ...mockEmployee,
        employmentStatus: EmploymentStatus.RESIGNED,
      } as unknown as EmployeeLean;

      const doc = {
        _id: requestId,
        employeeId,
        reportingManagerId: managerEmployeeId,
        requestType: WorkModeRequestType.WFH,
        startDate: '2026-12-22',
        endDate: '2026-12-22',
        totalDays: 1,
        reason: 'Remote handover',
        status: WorkModeRequestStatus.PENDING,
        appliedAt: new Date(),
        approvalHistory: [],
        deletedAt: null,
        deletedBy: null,
      } as unknown as WorkModeRequestLean;

      repo.findById.mockResolvedValue(doc);
      employeeRepo.findByUserId.mockResolvedValue(mockManager);
      employeeRepo.findById.mockResolvedValue(inactiveEmp);
      authorizationService.hasPermission.mockResolvedValue(false);

      await expect(
        service.approveRequest(requestId, managerUserId, {}, clientMeta),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });

      await expect(
        service.getRequestById(managerUserId, requestId),
      ).rejects.toMatchObject({
        code: ErrorCode.FORBIDDEN,
        statusCode: HttpStatus.FORBIDDEN,
      });
    });

    it('rejects non-pending work mode request decision with 409 CONFLICT', async () => {
      const alreadyApprovedDoc = {
        _id: requestId,
        employeeId,
        reportingManagerId: managerEmployeeId,
        requestType: WorkModeRequestType.WFH,
        startDate: '2026-12-24',
        endDate: '2026-12-24',
        totalDays: 1,
        reason: 'Work from home',
        status: WorkModeRequestStatus.APPROVED,
        appliedAt: new Date(),
        approvalHistory: [],
        deletedAt: null,
        deletedBy: null,
      } as unknown as WorkModeRequestLean;

      repo.findById.mockResolvedValue(alreadyApprovedDoc);
      await expect(
        service.rejectRequest(
          requestId,
          managerUserId,
          { reason: 'Duplicate rejection' },
          clientMeta,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });
    });
  });
});
