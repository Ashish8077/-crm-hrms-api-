/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-argument */
import { Model, Types } from 'mongoose';
import { LeaveRequestRepository } from './leave-request.repository';
import { LeaveRequest } from '../schemas/leave-request.schema';
import { LeaveRequestStatus } from '../constants/leaves.constant';

describe('LeaveRequestRepository (HR Dashboard metrics)', () => {
  let repository: LeaveRequestRepository;
  let mockLeaveRequestModel: jest.Mocked<Model<LeaveRequest>>;

  beforeEach(() => {
    mockLeaveRequestModel = {
      distinct: jest.fn(),
      countDocuments: jest.fn(),
    } as unknown as jest.Mocked<Model<LeaveRequest>>;

    repository = new LeaveRequestRepository(mockLeaveRequestModel as any);
  });

  describe('findApprovedLeaveEmployeeIds', () => {
    it('queries distinct employeeId for approved leaves covering the given date', async () => {
      const empId1 = new Types.ObjectId();
      const empId2 = new Types.ObjectId();
      (mockLeaveRequestModel.distinct as jest.Mock).mockResolvedValue([
        empId1,
        empId2,
      ]);

      const result =
        await repository.findApprovedLeaveEmployeeIds('2026-11-30');

      expect(mockLeaveRequestModel.distinct).toHaveBeenCalledWith(
        'employeeId',
        {
          status: LeaveRequestStatus.APPROVED,
          startDate: { $lte: '2026-11-30' },
          endDate: { $gte: '2026-11-30' },
          deletedAt: null,
        },
      );

      expect(result).toBeInstanceOf(Set);
      expect(result.size).toBe(2);
      expect(result.has(empId1.toString())).toBe(true);
      expect(result.has(empId2.toString())).toBe(true);
    });
  });

  describe('getLeaveOverviewSummary', () => {
    it('counts pending approvals, approved this month, and rejected this month', async () => {
      const mockNow = new Date('2026-11-15T12:00:00.000Z');
      (mockLeaveRequestModel.countDocuments as jest.Mock)
        .mockResolvedValueOnce(5) // pendingApprovals
        .mockResolvedValueOnce(20) // approvedThisMonth
        .mockResolvedValueOnce(3); // rejectedThisMonth

      const result = await repository.getLeaveOverviewSummary(mockNow);

      expect(result).toEqual({
        pendingApprovals: 5,
        approvedThisMonth: 20,
        rejectedThisMonth: 3,
      });
      expect(mockLeaveRequestModel.countDocuments).toHaveBeenCalledTimes(3);
    });
  });

  describe('findApprovedLeaveEmployeeIdsForEmployees', () => {
    it('returns empty set without querying when employeeIds is empty', async () => {
      const findMock = jest.fn();
      (mockLeaveRequestModel as unknown as { find: jest.Mock }).find = findMock;

      const res = await repository.findApprovedLeaveEmployeeIdsForEmployees(
        '2026-12-22',
        [],
      );

      expect(res.size).toBe(0);
      expect(findMock).not.toHaveBeenCalled();
    });

    it('filters by team employeeIds, excludes snapshot excludedDates, and preserves legacy records without excludedDates', async () => {
      const empOnLeave = new Types.ObjectId();
      const empExcludedDate = new Types.ObjectId();
      const empLegacy = new Types.ObjectId();
      const selectMock = jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest
            .fn()
            .mockResolvedValue([
              { employeeId: empOnLeave, excludedDates: [] },
              { employeeId: empExcludedDate, excludedDates: ['2026-12-22'] },
              { employeeId: empLegacy },
            ]),
        }),
      });
      const findMock = jest.fn().mockReturnValue({
        select: selectMock,
      });
      (mockLeaveRequestModel as unknown as { find: jest.Mock }).find = findMock;

      const res = await repository.findApprovedLeaveEmployeeIdsForEmployees(
        '2026-12-22',
        [empOnLeave, empExcludedDate, empLegacy],
      );

      expect(findMock).toHaveBeenCalledWith({
        employeeId: { $in: [empOnLeave, empExcludedDate, empLegacy] },
        status: LeaveRequestStatus.APPROVED,
        startDate: { $lte: '2026-12-22' },
        endDate: { $gte: '2026-12-22' },
        excludedDates: { $ne: '2026-12-22' },
        deletedAt: null,
      });
      expect(res.has(empOnLeave.toString())).toBe(true);
      expect(res.has(empLegacy.toString())).toBe(true);
      expect(res.has(empExcludedDate.toString())).toBe(false);
    });
  });

  describe('countPendingByEmployees', () => {
    it('returns 0 without querying when employeeIds is empty', async () => {
      const res = await repository.countPendingByEmployees([]);
      expect(res).toBe(0);
      expect(mockLeaveRequestModel.countDocuments).not.toHaveBeenCalled();
    });

    it('counts PENDING non-deleted requests scoped to employeeIds', async () => {
      const emp1 = new Types.ObjectId();
      (mockLeaveRequestModel.countDocuments as jest.Mock).mockReturnValue({
        exec: jest.fn().mockResolvedValue(4),
      });

      const res = await repository.countPendingByEmployees([emp1]);

      expect(mockLeaveRequestModel.countDocuments).toHaveBeenCalledWith({
        employeeId: { $in: [emp1] },
        status: LeaveRequestStatus.PENDING,
        deletedAt: null,
      });
      expect(res).toBe(4);
    });
  });
});
