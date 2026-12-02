/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-argument */
import { Model, Types } from 'mongoose';
import { AttendanceRepository } from './attendance.repository';
import { Attendance } from '../schemas/attendance.schema';
import { AttendanceStatus } from '../constants/attendance.constant';

describe('AttendanceRepository - Daily HR Dashboard methods', () => {
  let repository: AttendanceRepository;
  let mockAttendanceModel: jest.Mocked<Model<Attendance>>;

  beforeEach(() => {
    mockAttendanceModel = {
      aggregate: jest.fn(),
      distinct: jest.fn(),
    } as unknown as jest.Mocked<Model<Attendance>>;

    repository = new AttendanceRepository(mockAttendanceModel as any);
  });

  describe('getDailyStatusCounts', () => {
    it('aggregates counts by status for a given attendanceDate and returns map', async () => {
      const mockRows = [
        { _id: AttendanceStatus.CHECKED_IN, count: 5 },
        { _id: AttendanceStatus.PRESENT, count: 12 },
        { _id: AttendanceStatus.ON_BREAK, count: 2 },
      ];
      (mockAttendanceModel.aggregate as jest.Mock).mockResolvedValue(mockRows);

      const result = await repository.getDailyStatusCounts('2026-11-30');

      expect(mockAttendanceModel.aggregate).toHaveBeenCalledWith([
        { $match: { attendanceDate: '2026-11-30', deletedAt: null } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]);

      expect(result.get(AttendanceStatus.CHECKED_IN)).toBe(5);
      expect(result.get(AttendanceStatus.PRESENT)).toBe(12);
      expect(result.get(AttendanceStatus.ON_BREAK)).toBe(2);
      expect(result.get(AttendanceStatus.ABSENT)).toBeUndefined();
    });
  });

  describe('findPunchedEmployeeIds', () => {
    it('returns set of string employee IDs with punches on attendanceDate', async () => {
      const empId1 = new Types.ObjectId();
      const empId2 = new Types.ObjectId();
      (mockAttendanceModel.distinct as jest.Mock).mockResolvedValue([
        empId1,
        empId2,
      ]);

      const result = await repository.findPunchedEmployeeIds('2026-11-30');

      expect(mockAttendanceModel.distinct).toHaveBeenCalledWith('employeeId', {
        attendanceDate: '2026-11-30',
        deletedAt: null,
      });

      expect(result.size).toBe(2);
      expect(result.has(empId1.toString())).toBe(true);
      expect(result.has(empId2.toString())).toBe(true);
    });
  });

  describe('findDailyStatusesByDates', () => {
    it('returns empty array without querying when attendanceDates is empty', async () => {
      mockAttendanceModel.find = jest.fn();
      const result = await repository.findDailyStatusesByDates([]);
      expect(result).toEqual([]);
      expect(mockAttendanceModel.find).not.toHaveBeenCalled();
    });

    it('queries non-deleted attendance statuses across multiple dates', async () => {
      const empId = new Types.ObjectId();
      const expectedRows = [
        {
          employeeId: empId,
          attendanceDate: '2026-11-30',
          status: AttendanceStatus.CHECKED_IN,
        },
      ];
      const exec = jest.fn().mockResolvedValue(expectedRows);
      const lean = jest.fn().mockReturnValue({ exec });
      const select = jest.fn().mockReturnValue({ lean });
      mockAttendanceModel.find = jest.fn().mockReturnValue({ select });

      const result = await repository.findDailyStatusesByDates([
        '2026-11-30',
        '2026-12-01',
      ]);

      expect(mockAttendanceModel.find).toHaveBeenCalledWith({
        attendanceDate: { $in: ['2026-11-30', '2026-12-01'] },
        deletedAt: null,
      });
      expect(select).toHaveBeenCalledWith('employeeId attendanceDate status');
      expect(result).toEqual(expectedRows);
    });
  });
});
