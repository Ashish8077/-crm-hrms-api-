/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-member-access */
import { Model, Types, ClientSession } from 'mongoose';
import { EmployeeRepository, EmployeeLean } from './employee.repository';
import { Employee } from '../schemas/employee.schema';
import {
  ActiveEmploymentStatuses,
  EmploymentStatus,
  EmploymentType,
} from '../constants/employee.constant';
import {
  InvitationTokenStatus,
  OnboardingStatus,
} from '../constants/onboarding.constant';

describe('EmployeeRepository - updateOnboardingStatusIfEligible', () => {
  let repository: EmployeeRepository;
  let mockEmployeeModel: jest.Mocked<Model<Employee>>;

  beforeEach(() => {
    mockEmployeeModel = {
      findOneAndUpdate: jest.fn(),
      find: jest.fn(),
    } as unknown as jest.Mocked<Model<Employee>>;

    repository = new EmployeeRepository(mockEmployeeModel);
  });

  it('builds conditional query filtering out offboarded employees and users with linked accounts', async () => {
    const employeeId = new Types.ObjectId();
    const updatedBy = new Types.ObjectId();
    const mockSession = {} as ClientSession;

    const mockUpdatedDoc: Partial<EmployeeLean> = {
      _id: employeeId,
      onboardingStatus: OnboardingStatus.INVITED,
    };

    const mockQuery = {
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(mockUpdatedDoc),
    };

    (mockEmployeeModel.findOneAndUpdate as jest.Mock).mockReturnValue(
      mockQuery,
    );

    const result = await repository.updateOnboardingStatusIfEligible(
      employeeId,
      OnboardingStatus.INVITED,
      updatedBy,
      mockSession,
    );

    expect(result).toEqual(mockUpdatedDoc);

    expect(mockEmployeeModel.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: employeeId,
        deletedAt: null,
        $or: [{ userId: null }, { userId: { $exists: false } }],
        employmentStatus: {
          $nin: [EmploymentStatus.RESIGNED, EmploymentStatus.TERMINATED],
        },
        onboardingStatus: {
          $in: [OnboardingStatus.PENDING_INVITE, OnboardingStatus.INVITED],
        },
      },
      {
        $set: {
          onboardingStatus: OnboardingStatus.INVITED,
          updatedBy,
        },
      },
      { new: true },
    );

    expect(mockQuery.session).toHaveBeenCalledWith(mockSession);
    expect(mockQuery.lean).toHaveBeenCalled();
    expect(mockQuery.exec).toHaveBeenCalled();
  });

  it('returns null when the conditional filter fails to match (e.g. concurrent modification)', async () => {
    const employeeId = new Types.ObjectId();
    const updatedBy = new Types.ObjectId();

    const mockQuery = {
      session: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(null),
    };

    (mockEmployeeModel.findOneAndUpdate as jest.Mock).mockReturnValue(
      mockQuery,
    );

    const result = await repository.updateOnboardingStatusIfEligible(
      employeeId,
      OnboardingStatus.INVITED,
      updatedBy,
    );

    expect(result).toBeNull();
    expect(mockQuery.lean).toHaveBeenCalled();
    expect(mockQuery.exec).toHaveBeenCalled();
  });

  describe('linkUserAndActivateAccount', () => {
    it('atomically sets userId, onboardingStatus to IN_PROGRESS, and accountActivated to true', async () => {
      const employeeId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      const mockSession = {} as ClientSession;

      const mockUpdatedDoc: Partial<EmployeeLean> = {
        _id: employeeId,
        userId,
        onboardingStatus: OnboardingStatus.IN_PROGRESS,
      };

      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockUpdatedDoc),
      };

      (mockEmployeeModel.findOneAndUpdate as jest.Mock).mockReturnValue(
        mockQuery,
      );

      const result = await repository.linkUserAndActivateAccount(
        employeeId,
        userId,
        mockSession,
      );

      expect(result).toEqual(mockUpdatedDoc);
      expect(mockEmployeeModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: employeeId,
          deletedAt: null,
          $or: [{ userId: null }, { userId: { $exists: false } }],
          employmentStatus: {
            $nin: [EmploymentStatus.RESIGNED, EmploymentStatus.TERMINATED],
          },
        },
        {
          $set: {
            userId,
            onboardingStatus: OnboardingStatus.IN_PROGRESS,
            'onboardingChecklist.accountActivated': true,
            updatedBy: userId,
          },
        },
        { new: true, runValidators: true },
      );
      expect(mockQuery.session).toHaveBeenCalledWith(mockSession);
      expect(mockQuery.lean).toHaveBeenCalled();
    });

    it('returns null if preconditions fail (e.g. employee already linked or offboarded)', async () => {
      const employeeId = new Types.ObjectId();
      const userId = new Types.ObjectId();

      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(null),
      };

      (mockEmployeeModel.findOneAndUpdate as jest.Mock).mockReturnValue(
        mockQuery,
      );

      const result = await repository.linkUserAndActivateAccount(
        employeeId,
        userId,
      );

      expect(result).toBeNull();
    });
  });

  describe('findEligibleForFinalization', () => {
    it('restricts query to ActiveEmploymentStatuses when minDate is omitted (daily scheduler run)', async () => {
      const mockEmployees: Partial<EmployeeLean>[] = [
        {
          _id: new Types.ObjectId(),
          employmentStatus: EmploymentStatus.ACTIVE,
        },
      ];
      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockEmployees),
      };
      (mockEmployeeModel.find as jest.Mock).mockReturnValue(mockQuery);

      const branchId = new Types.ObjectId();
      const result = await repository.findEligibleForFinalization(branchId);

      expect(result).toEqual(mockEmployees);
      expect(mockEmployeeModel.find).toHaveBeenCalledWith({
        deletedAt: null,
        branchId,
        employmentStatus: {
          $in: ActiveEmploymentStatuses,
        },
      });
      expect(mockQuery.lean).toHaveBeenCalled();
      expect(mockQuery.exec).toHaveBeenCalled();
    });

    it('preserves historical query with $or conditions when minDate is provided', async () => {
      const minDate = new Date('2026-10-01T00:00:00.000Z');
      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      (mockEmployeeModel.find as jest.Mock).mockReturnValue(mockQuery);

      await repository.findEligibleForFinalization(undefined, minDate);

      expect(mockEmployeeModel.find).toHaveBeenCalledWith({
        deletedAt: null,
        $or: [
          {
            employmentStatus: {
              $in: ActiveEmploymentStatuses,
            },
          },
          { lastWorkingDate: { $gte: minDate } },
          { terminationDate: { $gte: minDate } },
          { resignationDate: { $gte: minDate } },
        ],
      });
    });

    it('passes session to mongoose query when session is provided', async () => {
      const mockSession = {} as ClientSession;
      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      (mockEmployeeModel.find as jest.Mock).mockReturnValue(mockQuery);

      await repository.findEligibleForFinalization(
        undefined,
        undefined,
        mockSession,
      );

      expect(mockQuery.session).toHaveBeenCalledWith(mockSession);
    });
  });

  describe('getEmploymentStatusSummary', () => {
    it('aggregates employee counts grouped by employmentStatus and returns 0 for missing statuses', async () => {
      const mockAggRows = [
        { _id: EmploymentStatus.ACTIVE, count: 12 },
        { _id: EmploymentStatus.PROBATION, count: 3 },
        { _id: EmploymentStatus.NOTICE_PERIOD, count: 1 },
      ];
      (mockEmployeeModel as any).aggregate = jest
        .fn()
        .mockResolvedValue(mockAggRows);

      const result = await repository.getEmploymentStatusSummary();

      expect(mockEmployeeModel.aggregate).toHaveBeenCalledWith([
        { $match: { deletedAt: null } },
        { $group: { _id: '$employmentStatus', count: { $sum: 1 } } },
      ]);

      expect(result).toEqual({
        totalEmployees: 16,
        active: 12,
        probation: 3,
        noticePeriod: 1,
        pendingApproval: 0,
        resigned: 0,
        terminated: 0,
      });
    });

    it('returns all zeros when aggregate returns empty array', async () => {
      (mockEmployeeModel as any).aggregate = jest.fn().mockResolvedValue([]);

      const result = await repository.getEmploymentStatusSummary();

      expect(result).toEqual({
        totalEmployees: 0,
        active: 0,
        probation: 0,
        noticePeriod: 0,
        pendingApproval: 0,
        resigned: 0,
        terminated: 0,
      });
    });
  });

  describe('getOnboardingOverviewSummary', () => {
    it('returns grouped onboarding metrics using $lookup on active unexpired pending invitation tokens', async () => {
      const now = new Date('2026-12-01T12:00:00.000Z');
      const mockAggRows = [
        {
          awaitingHrApproval: 4,
          inProgress: 6,
          completed: 15,
          pendingInvite: 2,
        },
      ];
      (mockEmployeeModel as any).aggregate = jest
        .fn()
        .mockResolvedValue(mockAggRows);

      const result = await repository.getOnboardingOverviewSummary(now);

      expect(mockEmployeeModel.aggregate).toHaveBeenCalledTimes(1);
      const pipeline = (mockEmployeeModel.aggregate as jest.Mock).mock
        .calls[0][0] as Array<Record<string, any>>;

      // Stage 1: Exclude soft-deleted employees
      expect(pipeline[0]).toEqual({ $match: { deletedAt: null } });

      // Stage 2: Lookup active unexpired PENDING tokens from invitation_tokens with $limit: 1
      expect(pipeline[1].$lookup).toBeDefined();
      expect(pipeline[1].$lookup.from).toBe('invitation_tokens');
      expect(pipeline[1].$lookup.as).toBe('activePendingTokens');
      expect(pipeline[1].$lookup.pipeline).toEqual([
        {
          $match: {
            status: InvitationTokenStatus.PENDING,
            expiresAt: { $gt: now },
            $expr: {
              $and: [
                {
                  $in: [
                    '$$empStatus',
                    [OnboardingStatus.PENDING_INVITE, OnboardingStatus.INVITED],
                  ],
                },
                { $eq: ['$employeeId', '$$empId'] },
              ],
            },
          },
        },
        { $limit: 1 },
        { $project: { _id: 1 } },
      ]);

      // Stage 3: Group metrics preserving awaitingHrApproval/inProgress/completed and requiring token match for pendingInvite
      expect(pipeline[2].$group.pendingInvite).toEqual({
        $sum: {
          $cond: [
            {
              $and: [
                {
                  $in: [
                    '$onboardingStatus',
                    [OnboardingStatus.PENDING_INVITE, OnboardingStatus.INVITED],
                  ],
                },
                { $gt: [{ $size: '$activePendingTokens' }, 0] },
              ],
            },
            1,
            0,
          ],
        },
      });
      expect(pipeline[2].$group.awaitingHrApproval).toBeDefined();
      expect(pipeline[2].$group.inProgress).toBeDefined();
      expect(pipeline[2].$group.completed).toBeDefined();

      expect(result).toEqual({
        awaitingHrApproval: 4,
        inProgress: 6,
        completed: 15,
        pendingInvite: 2,
      });
    });

    it('verifies pipeline semantics across valid, expired, accepted, missing, duplicate-token, and soft-deleted employees', async () => {
      const now = new Date('2026-12-01T12:00:00.000Z');
      (mockEmployeeModel as any).aggregate = jest
        .fn()
        .mockImplementation(async (pipeline: Array<Record<string, any>>) => {
          const validEmpId = new Types.ObjectId();
          const expiredDateEmpId = new Types.ObjectId();
          const expiredStatusEmpId = new Types.ObjectId();
          const acceptedEmpId = new Types.ObjectId();
          const noTokenEmpId = new Types.ObjectId();
          const dupTokensEmpId = new Types.ObjectId();
          const deletedEmpId = new Types.ObjectId();
          const awaitingApprovalEmpId = new Types.ObjectId();

          const employees = [
            {
              _id: validEmpId,
              onboardingStatus: OnboardingStatus.INVITED,
              employmentStatus: EmploymentStatus.PENDING_APPROVAL,
              deletedAt: null,
            },
            {
              _id: expiredDateEmpId,
              onboardingStatus: OnboardingStatus.INVITED,
              employmentStatus: EmploymentStatus.PENDING_APPROVAL,
              deletedAt: null,
            },
            {
              _id: expiredStatusEmpId,
              onboardingStatus: OnboardingStatus.INVITED,
              employmentStatus: EmploymentStatus.PENDING_APPROVAL,
              deletedAt: null,
            },
            {
              _id: acceptedEmpId,
              onboardingStatus: OnboardingStatus.IN_PROGRESS,
              employmentStatus: EmploymentStatus.PENDING_APPROVAL,
              deletedAt: null,
            },
            {
              _id: noTokenEmpId,
              onboardingStatus: OnboardingStatus.INVITED,
              employmentStatus: EmploymentStatus.PENDING_APPROVAL,
              deletedAt: null,
            },
            {
              _id: dupTokensEmpId,
              onboardingStatus: OnboardingStatus.INVITED,
              employmentStatus: EmploymentStatus.PENDING_APPROVAL,
              deletedAt: null,
            },
            {
              _id: deletedEmpId,
              onboardingStatus: OnboardingStatus.INVITED,
              employmentStatus: EmploymentStatus.PENDING_APPROVAL,
              deletedAt: new Date('2026-11-20T00:00:00.000Z'),
            },
            {
              _id: awaitingApprovalEmpId,
              onboardingStatus: OnboardingStatus.COMPLETED,
              employmentStatus: EmploymentStatus.PENDING_APPROVAL,
              onboardingChecklist: { verifiedAt: null },
              deletedAt: null,
            },
          ];

          const tokens = [
            // Valid unexpired PENDING token
            {
              employeeId: validEmpId,
              status: InvitationTokenStatus.PENDING,
              expiresAt: new Date('2026-12-08T12:00:00.000Z'),
            },
            // Expired by expiresAt <= now while still marked PENDING
            {
              employeeId: expiredDateEmpId,
              status: InvitationTokenStatus.PENDING,
              expiresAt: new Date('2026-11-30T12:00:00.000Z'),
            },
            // Explicitly marked EXPIRED
            {
              employeeId: expiredStatusEmpId,
              status: InvitationTokenStatus.EXPIRED,
              expiresAt: new Date('2026-12-08T12:00:00.000Z'),
            },
            // Accepted invitation
            {
              employeeId: acceptedEmpId,
              status: InvitationTokenStatus.ACCEPTED,
              expiresAt: new Date('2026-12-08T12:00:00.000Z'),
            },
            // Multiple valid pending tokens for same employee (must count once)
            {
              employeeId: dupTokensEmpId,
              status: InvitationTokenStatus.PENDING,
              expiresAt: new Date('2026-12-08T12:00:00.000Z'),
            },
            {
              employeeId: dupTokensEmpId,
              status: InvitationTokenStatus.PENDING,
              expiresAt: new Date('2026-12-09T12:00:00.000Z'),
            },
            // Soft-deleted employee's valid token (must still be excluded)
            {
              employeeId: deletedEmpId,
              status: InvitationTokenStatus.PENDING,
              expiresAt: new Date('2026-12-08T12:00:00.000Z'),
            },
          ];

          const lookupStage = pipeline[1] as {
            $lookup: {
              pipeline: Array<{
                $match: {
                  status: InvitationTokenStatus;
                  expiresAt: { $gt: Date };
                  $expr: {
                    $and: [{ $in: [string, OnboardingStatus[]] }, unknown];
                  };
                };
              }>;
            };
          };
          const lookupMatch = lookupStage.$lookup.pipeline[0].$match;
          const allowedStatuses = lookupMatch.$expr.$and[0].$in[1];
          const requiredTokenStatus = lookupMatch.status;
          const gtNow = lookupMatch.expiresAt.$gt;

          const activeEmployees = employees.filter((e) => e.deletedAt === null);

          let awaitingHrApproval = 0;
          let inProgress = 0;
          let completed = 0;
          let pendingInvite = 0;

          for (const emp of activeEmployees) {
            if (
              emp.onboardingStatus === OnboardingStatus.COMPLETED &&
              emp.employmentStatus === EmploymentStatus.PENDING_APPROVAL &&
              !emp.onboardingChecklist?.verifiedAt
            ) {
              awaitingHrApproval++;
            }
            if (emp.onboardingStatus === OnboardingStatus.IN_PROGRESS) {
              inProgress++;
            }
            if (emp.onboardingStatus === OnboardingStatus.COMPLETED) {
              completed++;
            }
            const matchingTokens = allowedStatuses.includes(
              emp.onboardingStatus,
            )
              ? tokens
                  .filter(
                    (t) =>
                      t.employeeId.equals(emp._id) &&
                      t.status === requiredTokenStatus &&
                      t.expiresAt.getTime() > gtNow.getTime(),
                  )
                  .slice(0, 1)
              : [];
            if (
              allowedStatuses.includes(emp.onboardingStatus) &&
              matchingTokens.length > 0
            ) {
              pendingInvite++;
            }
          }

          return Promise.resolve([
            { awaitingHrApproval, inProgress, completed, pendingInvite },
          ]);
        });

      const result = await repository.getOnboardingOverviewSummary(now);

      expect(result).toEqual({
        awaitingHrApproval: 1,
        inProgress: 1,
        completed: 1,
        pendingInvite: 2, // Only validEmpId + dupTokensEmpId (counted once)
      });
    });

    it('returns all zeros when aggregate returns empty array', async () => {
      (mockEmployeeModel as any).aggregate = jest.fn().mockResolvedValue([]);

      const result = await repository.getOnboardingOverviewSummary();

      expect(result).toEqual({
        awaitingHrApproval: 0,
        inProgress: 0,
        completed: 0,
        pendingInvite: 0,
      });
    });
  });

  describe('findList (search, filters, sorting & bank projection)', () => {
    it('excludes bankDetails, builds multi-token name search, combined filters, date range, and deterministic _id sort tiebreaker', async () => {
      const deptId = new Types.ObjectId();
      const teamId = new Types.ObjectId();
      const branchId = new Types.ObjectId();
      const desigId = new Types.ObjectId();
      const managerId = new Types.ObjectId();

      const mockQuery = {
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      (mockEmployeeModel.find as jest.Mock).mockReturnValue(mockQuery);
      (mockEmployeeModel as any).countDocuments = jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(0),
      });

      await repository.findList({
        page: 2,
        limit: 50,
        search: 'Aarav Sharma',
        departmentId: deptId.toString(),
        teamId: teamId.toString(),
        branchId: branchId.toString(),
        designationId: desigId.toString(),
        reportingManagerId: managerId.toString(),
        employmentType: EmploymentType.FULL_TIME,
        employmentStatus: EmploymentStatus.ACTIVE,
        onboardingStatus: OnboardingStatus.COMPLETED,
        joiningDateFrom: '2025-01-01',
        joiningDateTo: '2025-12-31',
        sortBy: 'dateOfJoining',
        sortOrder: 'desc',
      });

      const findCalls = (mockEmployeeModel.find as jest.Mock).mock
        .calls as Array<[Record<string, unknown>]>;
      const findFilter = findCalls[0][0];
      expect(findFilter.deletedAt).toBeNull();
      expect(findFilter.departmentId).toEqual(deptId);
      expect(findFilter.teamId).toEqual(teamId);
      expect(findFilter.branchId).toEqual(branchId);
      expect(findFilter.designationId).toEqual(desigId);
      expect(findFilter.reportingManagerId).toEqual(managerId);
      expect(findFilter.employmentType).toBe(EmploymentType.FULL_TIME);
      expect(findFilter.employmentStatus).toBe(EmploymentStatus.ACTIVE);
      expect(findFilter.onboardingStatus).toBe(OnboardingStatus.COMPLETED);
      const dateFilter = findFilter.dateOfJoining as {
        $gte: Date;
        $lte: Date;
      };
      expect(dateFilter.$gte).toEqual(new Date('2025-01-01'));
      expect(dateFilter.$lte.toISOString()).toBe('2025-12-31T23:59:59.999Z');
      const orClauses = findFilter.$or as Array<Record<string, unknown>>;
      expect(Array.isArray(orClauses)).toBe(true);
      expect(orClauses.some((clause) => Boolean(clause.$and))).toBe(true);

      expect(mockQuery.select).toHaveBeenCalledWith('-bankDetails');
      expect(mockQuery.sort).toHaveBeenCalledWith({
        dateOfJoining: -1,
        _id: -1,
      });
      expect(mockQuery.skip).toHaveBeenCalledWith(50);
      expect(mockQuery.limit).toHaveBeenCalledWith(50);
    });
  });

  describe('findLookup', () => {
    it('excludes deleted employees and excludeEmployeeId, filters multi-status, projects only lookup fields, and sorts deterministically', async () => {
      const excludeId = new Types.ObjectId();
      const deptId = new Types.ObjectId();
      const rowId = new Types.ObjectId();

      const mockQuery = {
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([
          {
            _id: rowId,
            employeeCode: 'EMP-101',
            firstName: 'Aarav',
            lastName: 'Sharma',
            workEmail: 'aarav@company.com',
            employmentStatus: EmploymentStatus.ACTIVE,
          },
        ]),
      };
      (mockEmployeeModel.find as jest.Mock).mockReturnValue(mockQuery);
      (mockEmployeeModel as any).countDocuments = jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(125),
      });

      const result = await repository.findLookup({
        page: 2,
        limit: 25,
        search: 'aarav',
        employmentStatuses: [
          EmploymentStatus.ACTIVE,
          EmploymentStatus.PROBATION,
          EmploymentStatus.NOTICE_PERIOD,
        ],
        excludeEmployeeId: excludeId.toString(),
        departmentId: deptId.toString(),
        unlinkedOnly: true,
      });

      const findCalls = (mockEmployeeModel.find as jest.Mock).mock
        .calls as Array<[Record<string, unknown>]>;
      const filter = findCalls[0][0];
      expect(filter.deletedAt).toBeNull();
      expect(filter._id).toEqual({ $ne: excludeId });
      expect(filter.departmentId).toEqual(deptId);
      expect(filter.employmentStatus).toEqual({
        $in: [
          EmploymentStatus.ACTIVE,
          EmploymentStatus.PROBATION,
          EmploymentStatus.NOTICE_PERIOD,
        ],
      });
      // Search + unlinkedOnly both use $or, so they combine cleanly via $and
      expect(Array.isArray(filter.$and)).toBe(true);
      expect((filter.$and as unknown[]).length).toBe(2);

      expect(mockQuery.select).toHaveBeenCalledWith(
        '_id employeeCode firstName lastName workEmail employmentStatus',
      );
      expect(mockQuery.sort).toHaveBeenCalledWith({
        firstName: 1,
        lastName: 1,
        _id: 1,
      });
      expect(mockQuery.skip).toHaveBeenCalledWith(25);
      expect(mockQuery.limit).toHaveBeenCalledWith(25);
      expect(result.meta).toEqual({
        page: 2,
        limit: 25,
        total: 125,
        totalPages: 5,
        hasNextPage: true,
        hasPreviousPage: true,
      });
    });

    it('omits workEmail from projection and search and enforces reportingManagerId scope when restricted', async () => {
      const managerId = new Types.ObjectId();
      const mockQuery = {
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      (mockEmployeeModel.find as jest.Mock).mockReturnValue(mockQuery);
      (mockEmployeeModel as any).countDocuments = jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(0),
      });

      await repository.findLookup(
        { page: 1, limit: 25, search: 'neha' },
        { includeWorkEmail: false, reportingManagerId: managerId },
      );

      const findCalls = (mockEmployeeModel.find as jest.Mock).mock
        .calls as Array<[{ $and?: unknown[] }]>;
      const filter = findCalls[0][0];
      expect(Array.isArray(filter.$and)).toBe(true);
      const serialized = JSON.stringify(filter.$and);
      expect(serialized).not.toContain('workEmail');
      expect(serialized).toContain('reportingManagerId');
      expect(mockQuery.select).toHaveBeenCalledWith(
        '_id employeeCode firstName lastName employmentStatus',
      );
    });

    it('includes shiftId in lookup projection when includeShiftId policy option is enabled', async () => {
      const mockQuery = {
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      (mockEmployeeModel.find as jest.Mock).mockReturnValue(mockQuery);
      (mockEmployeeModel as any).countDocuments = jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(0),
      });

      await repository.findLookup(
        { page: 1, limit: 25 },
        { includeWorkEmail: true, includeShiftId: true },
      );

      expect(mockQuery.select).toHaveBeenCalledWith(
        '_id employeeCode firstName lastName workEmail employmentStatus shiftId',
      );
    });
  });

  describe('findSummariesByIds & findSummariesByUserIds', () => {
    it('deduplicates employee IDs, excludes deletedAt!=null, and skips empty input', async () => {
      const emptyMap = await repository.findSummariesByIds([]);
      expect(emptyMap.size).toBe(0);
      expect(mockEmployeeModel.find).not.toHaveBeenCalled();

      const empId1 = new Types.ObjectId();
      const empId2 = new Types.ObjectId();
      const mockQuery = {
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([
          {
            _id: empId1,
            employeeCode: 'EMP-001',
            firstName: 'Aarav',
            lastName: 'Sharma',
          },
        ]),
      };
      (mockEmployeeModel.find as jest.Mock).mockReturnValue(mockQuery);

      const map = await repository.findSummariesByIds([
        empId1,
        empId1.toString(),
        empId2,
      ]);

      expect(mockEmployeeModel.find).toHaveBeenCalledTimes(1);
      const findCalls = (mockEmployeeModel.find as jest.Mock).mock
        .calls as Array<[{ deletedAt?: unknown; _id?: { $in: unknown[] } }]>;
      const filter = findCalls[0][0];
      expect(filter.deletedAt).toBeNull();
      expect(filter._id?.$in).toHaveLength(2);
      expect(mockQuery.select).toHaveBeenCalledWith(
        '_id employeeCode firstName lastName',
      );
      expect(map.get(empId1.toString())).toEqual({
        id: empId1.toString(),
        employeeId: empId1.toString(),
        employeeCode: 'EMP-001',
        firstName: 'Aarav',
        lastName: 'Sharma',
      });
      expect(map.get(empId2.toString())).toBeUndefined();
    });

    it('batch resolves user-linked employee summaries excluding soft-deleted records', async () => {
      const userId1 = new Types.ObjectId();
      const empId1 = new Types.ObjectId();
      const deptId = new Types.ObjectId();
      const desigId = new Types.ObjectId();

      const mockQuery = {
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([
          {
            _id: empId1,
            userId: userId1,
            employeeCode: 'EMP-150',
            firstName: 'Zoya',
            lastName: 'Khan',
            departmentId: deptId,
            designationId: desigId,
            employmentStatus: EmploymentStatus.ACTIVE,
          },
        ]),
      };
      (mockEmployeeModel.find as jest.Mock).mockReturnValue(mockQuery);

      const map = await repository.findSummariesByUserIds([
        userId1,
        userId1.toString(),
      ]);

      expect(mockEmployeeModel.find).toHaveBeenCalledWith({
        userId: { $in: [userId1] },
        deletedAt: null,
      });
      expect(mockQuery.select).toHaveBeenCalledWith(
        '_id userId employeeCode firstName lastName departmentId designationId employmentStatus',
      );
      expect(map.get(userId1.toString())).toEqual({
        id: empId1.toString(),
        employeeId: empId1.toString(),
        userId: userId1.toString(),
        employeeCode: 'EMP-150',
        firstName: 'Zoya',
        lastName: 'Khan',
        departmentId: deptId.toString(),
        designationId: desigId.toString(),
        employmentStatus: EmploymentStatus.ACTIVE,
      });
    });
  });

  describe('hasActiveDirectReports', () => {
    it('returns true when an active non-deleted direct report exists using index-aligned filter', async () => {
      const managerId = new Types.ObjectId();
      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
      };
      (mockEmployeeModel as unknown as { exists: jest.Mock }).exists = jest
        .fn()
        .mockReturnValue(mockQuery);

      const hasReports = await repository.hasActiveDirectReports(managerId);

      expect(hasReports).toBe(true);
      expect(
        (mockEmployeeModel as unknown as { exists: jest.Mock }).exists,
      ).toHaveBeenCalledWith({
        reportingManagerId: managerId,
        _id: { $ne: managerId },
        employmentStatus: { $in: ActiveEmploymentStatuses },
        deletedAt: null,
      });
    });

    it('returns false when no active direct report exists', async () => {
      const managerId = new Types.ObjectId();
      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(null),
      };
      (mockEmployeeModel as unknown as { exists: jest.Mock }).exists = jest
        .fn()
        .mockReturnValue(mockQuery);

      const hasReports = await repository.hasActiveDirectReports(
        managerId.toString(),
      );

      expect(hasReports).toBe(false);
    });
  });

  describe('findActiveByReportingManager', () => {
    it('queries active non-deleted direct reports excluding self using index-aligned filter', async () => {
      const managerId = new Types.ObjectId();
      const mockRows = [
        {
          _id: new Types.ObjectId(),
          reportingManagerId: managerId,
          employmentStatus: EmploymentStatus.ACTIVE,
        },
      ];
      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(mockRows),
      };
      (mockEmployeeModel as unknown as { find: jest.Mock }).find = jest
        .fn()
        .mockReturnValue(mockQuery);

      const reports = await repository.findActiveByReportingManager(
        managerId.toString(),
      );

      expect(reports).toEqual(mockRows);
      expect(
        (mockEmployeeModel as unknown as { find: jest.Mock }).find,
      ).toHaveBeenCalledWith({
        reportingManagerId: managerId,
        _id: { $ne: managerId },
        employmentStatus: { $in: ActiveEmploymentStatuses },
        deletedAt: null,
      });
    });
  });

  describe('countByShiftId', () => {
    it('excludes RESIGNED and TERMINATED employees while counting active and pending-approval staff', async () => {
      const shiftId = new Types.ObjectId();
      const mockQuery = {
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(4),
      };
      (
        mockEmployeeModel as unknown as { countDocuments: jest.Mock }
      ).countDocuments = jest.fn().mockReturnValue(mockQuery);

      const mockSession = {} as ClientSession;
      const count = await repository.countByShiftId(shiftId, mockSession);

      expect(count).toBe(4);
      expect(
        (mockEmployeeModel as unknown as { countDocuments: jest.Mock })
          .countDocuments,
      ).toHaveBeenCalledWith({
        shiftId,
        deletedAt: null,
        employmentStatus: {
          $in: [...ActiveEmploymentStatuses, EmploymentStatus.PENDING_APPROVAL],
        },
      });
      expect(mockQuery.session).toHaveBeenCalledWith(mockSession);
    });
  });

  describe('findByCode', () => {
    it('findByCode normalizes code, includes soft-deleted records, and uses case-insensitive collation', async () => {
      const mockQuery = {
        collation: jest.fn().mockReturnThis(),
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue({
          _id: new Types.ObjectId(),
          employeeCode: 'ENG-001',
        }),
      };
      (mockEmployeeModel as unknown as { findOne: jest.Mock }).findOne = jest
        .fn()
        .mockReturnValue(mockQuery);

      const mockSession = {} as ClientSession;
      const result = await repository.findByCode(
        '  eng-001  ',
        undefined,
        mockSession,
      );

      expect(result?.employeeCode).toBe('ENG-001');
      expect(
        (mockEmployeeModel as unknown as { findOne: jest.Mock }).findOne,
      ).toHaveBeenCalledWith({
        employeeCode: 'ENG-001',
      });
      expect(mockQuery.collation).toHaveBeenCalledWith({
        locale: 'en',
        strength: 2,
      });
      expect(mockQuery.session).toHaveBeenCalledWith(mockSession);
    });
  });

  describe('getDirectReportOverview', () => {
    it('separates totalDirectReports across all non-deleted statuses from activeTeamMembers (ACTIVE/PROBATION/NOTICE_PERIOD)', async () => {
      const managerId = new Types.ObjectId();
      const mockAggregate = {
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([
          { _id: EmploymentStatus.ACTIVE, count: 4 },
          { _id: EmploymentStatus.PROBATION, count: 2 },
          { _id: EmploymentStatus.NOTICE_PERIOD, count: 1 },
          { _id: EmploymentStatus.PENDING_APPROVAL, count: 3 },
          { _id: EmploymentStatus.RESIGNED, count: 2 },
          { _id: EmploymentStatus.TERMINATED, count: 1 },
        ]),
      };
      (mockEmployeeModel as unknown as { aggregate: jest.Mock }).aggregate =
        jest.fn().mockReturnValue(mockAggregate);

      const summary = await repository.getDirectReportOverview(managerId);

      expect(summary).toEqual({
        totalDirectReports: 13,
        activeTeamMembers: 7,
        pendingApprovalEmployees: 3,
        separatedEmployees: 3,
      });
      expect(
        (mockEmployeeModel as unknown as { aggregate: jest.Mock }).aggregate,
      ).toHaveBeenCalledWith([
        {
          $match: {
            reportingManagerId: managerId,
            _id: { $ne: managerId },
            deletedAt: null,
          },
        },
        {
          $group: {
            _id: '$employmentStatus',
            count: { $sum: 1 },
          },
        },
      ]);
    });
  });

  describe('Manager My Team repository queries', () => {
    it('hasDirectReports checks non-deleted direct reports excluding self', async () => {
      const managerId = new Types.ObjectId();
      const mockExistsQuery = {
        session: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
      };
      (mockEmployeeModel as unknown as { exists: jest.Mock }).exists = jest
        .fn()
        .mockReturnValue(mockExistsQuery);

      const result = await repository.hasDirectReports(managerId);
      expect(result).toBe(true);
      expect(
        (mockEmployeeModel as unknown as { exists: jest.Mock }).exists,
      ).toHaveBeenCalledWith({
        reportingManagerId: managerId,
        _id: { $ne: managerId },
        deletedAt: null,
      });
    });

    it('findDirectReportsPaginated applies manager scope, search regex escaping, filters, allowlist projection, and max limit 100', async () => {
      const managerId = new Types.ObjectId();
      const deptId = new Types.ObjectId();
      const mockFindChain = {
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue([]),
      };
      const mockCountChain = {
        exec: jest.fn().mockResolvedValue(0),
      };
      let capturedQuery: Record<string, unknown> = {};
      (mockEmployeeModel.find as jest.Mock).mockImplementation(
        (q: Record<string, unknown>) => {
          capturedQuery = q;
          return mockFindChain;
        },
      );
      (
        mockEmployeeModel as unknown as { countDocuments: jest.Mock }
      ).countDocuments = jest.fn().mockReturnValue(mockCountChain);

      const res = await repository.findDirectReportsPaginated(managerId, {
        page: 2,
        limit: 250,
        search: '  a.b+c  ',
        employmentStatus: EmploymentStatus.RESIGNED,
        departmentId: deptId.toString(),
      });

      expect(capturedQuery).toMatchObject({
        reportingManagerId: managerId,
        _id: { $ne: managerId },
        deletedAt: null,
        employmentStatus: EmploymentStatus.RESIGNED,
        departmentId: deptId,
      });
      expect(capturedQuery.$or).toEqual(
        expect.arrayContaining([
          {
            employeeCode: {
              $regex: 'a\\.b\\+c',
              $options: 'i',
            },
          },
        ]),
      );
      expect(mockFindChain.select).toHaveBeenCalledWith(
        '_id employeeCode firstName lastName workEmail departmentId designationId branchId teamId employmentStatus employmentType dateOfJoining',
      );
      expect(mockFindChain.sort).toHaveBeenCalledWith({
        firstName: 1,
        lastName: 1,
        _id: 1,
      });
      expect(mockFindChain.skip).toHaveBeenCalledWith(100);
      expect(mockFindChain.limit).toHaveBeenCalledWith(100);
      expect(res.meta).toMatchObject({ page: 2, limit: 100, total: 0 });
    });

    it('findDirectReportProfileById rejects self without querying and projects only safe fields', async () => {
      const managerId = new Types.ObjectId();
      const targetId = new Types.ObjectId();
      const findOneMock = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnThis(),
        exec: jest.fn().mockResolvedValue(null),
      });
      (mockEmployeeModel as unknown as { findOne: jest.Mock }).findOne =
        findOneMock;

      expect(
        await repository.findDirectReportProfileById(managerId, managerId),
      ).toBeNull();
      expect(findOneMock).not.toHaveBeenCalled();

      await repository.findDirectReportProfileById(managerId, targetId);
      expect(findOneMock).toHaveBeenCalledWith({
        _id: targetId,
        reportingManagerId: managerId,
        deletedAt: null,
      });
    });
  });
});
