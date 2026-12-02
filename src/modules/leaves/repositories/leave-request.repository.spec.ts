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
});
