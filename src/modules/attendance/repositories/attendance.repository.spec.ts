/* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-unsafe-argument */
import { HttpStatus } from '@nestjs/common';
import { Model, Types } from 'mongoose';
import { AttendanceRepository } from './attendance.repository';
import { Attendance } from '../schemas/attendance.schema';
import {
  AttendanceStatus,
  RegularizationStatus,
} from '../constants/attendance.constant';
import { AttendanceRegularizationRepository } from './attendance-regularization.repository';
import { ActiveEmploymentStatuses } from '../../employees/constants/employee.constant';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';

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
          isLate: true,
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
      expect(select).toHaveBeenCalledWith(
        'employeeId attendanceDate status isLate',
      );
      expect(result).toEqual(expectedRows);
    });
  });

  describe('Phase 4 P1 — syncLeaveAttendance & removeFutureLeaveAttendance protection', () => {
    const employeeId = new Types.ObjectId();
    const shiftId = new Types.ObjectId();
    const leaveRequestId = new Types.ObjectId();
    const shiftSnapshot = {
      name: 'General',
      code: 'GS',
      startTime: '09:00',
      endTime: '18:00',
      isOvernight: false,
      gracePeriodMinutes: 15,
      breakDurationMinutes: 60,
      minWorkMinutesForFullDay: 480,
      minWorkMinutesForHalfDay: 240,
      overtimeThresholdMinutes: 480,
    };

    it('rejects leave sync with 409 CONFLICT and never overwrites when existing attendance has checkInTime', async () => {
      const existingPunched = {
        _id: new Types.ObjectId(),
        employeeId,
        attendanceDate: '2027-02-22',
        status: AttendanceStatus.PRESENT,
        checkInTime: new Date('2027-02-22T03:30:00.000Z'),
        checkOutTime: new Date('2027-02-22T12:30:00.000Z'),
        leaveRequestId: null,
      };
      mockAttendanceModel.findOne = jest.fn().mockReturnValue({
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(existingPunched),
        }),
      });
      mockAttendanceModel.findOneAndUpdate = jest.fn();

      await expect(
        repository.syncLeaveAttendance(
          employeeId,
          '2027-02-22',
          AttendanceStatus.ON_LEAVE,
          shiftId,
          shiftSnapshot,
          leaveRequestId,
        ),
      ).rejects.toThrow(
        new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Cannot approve leave request: employee already has punched attendance recorded on 2027-02-22.',
          HttpStatus.CONFLICT,
        ),
      );
      expect(mockAttendanceModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('rejects leave sync with 409 CONFLICT when existing attendance has checkOutTime even if checkInTime is null', async () => {
      const existingCheckOutOnly = {
        _id: new Types.ObjectId(),
        employeeId,
        attendanceDate: '2027-02-23',
        status: AttendanceStatus.INCOMPLETE,
        checkInTime: null,
        checkOutTime: new Date('2027-02-23T12:30:00.000Z'),
        leaveRequestId: null,
      };
      mockAttendanceModel.findOne = jest.fn().mockReturnValue({
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(existingCheckOutOnly),
        }),
      });
      mockAttendanceModel.findOneAndUpdate = jest.fn();

      await expect(
        repository.syncLeaveAttendance(
          employeeId,
          '2027-02-23',
          AttendanceStatus.ON_LEAVE,
          shiftId,
          shiftSnapshot,
          leaveRequestId,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });
      expect(mockAttendanceModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('allows syncing non-punched ABSENT placeholder using atomic null-punch predicate and throws 409 if concurrently punched', async () => {
      const existingAbsent = {
        _id: new Types.ObjectId(),
        employeeId,
        attendanceDate: '2027-02-24',
        status: AttendanceStatus.ABSENT,
        checkInTime: null,
        checkOutTime: null,
        leaveRequestId: null,
      };
      mockAttendanceModel.findOne = jest.fn().mockReturnValue({
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(existingAbsent),
        }),
      });

      const updatedDoc = {
        ...existingAbsent,
        status: AttendanceStatus.ON_LEAVE,
        leaveRequestId,
      };
      const execMock = jest.fn().mockResolvedValue(updatedDoc);
      mockAttendanceModel.findOneAndUpdate = jest.fn().mockReturnValue({
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnValue({ exec: execMock }),
      });

      const synced = await repository.syncLeaveAttendance(
        employeeId,
        '2027-02-24',
        AttendanceStatus.ON_LEAVE,
        shiftId,
        shiftSnapshot,
        leaveRequestId,
      );
      expect(synced.status).toBe(AttendanceStatus.ON_LEAVE);
      expect(mockAttendanceModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: existingAbsent._id,
          checkInTime: null,
          checkOutTime: null,
          deletedAt: null,
        },
        {
          $set: {
            status: AttendanceStatus.ON_LEAVE,
            leaveRequestId,
          },
        },
        { new: true },
      );

      execMock.mockResolvedValueOnce(null);
      await expect(
        repository.syncLeaveAttendance(
          employeeId,
          '2027-02-24',
          AttendanceStatus.ON_LEAVE,
          shiftId,
          shiftSnapshot,
          leaveRequestId,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.RESOURCE_ALREADY_EXISTS,
        statusCode: HttpStatus.CONFLICT,
      });
    });

    it('removeFutureLeaveAttendance soft-deletes ONLY non-punched ON_LEAVE rows matching leaveRequestId and future date', async () => {
      const updateManyMock = jest.fn().mockResolvedValue({ modifiedCount: 1 });
      mockAttendanceModel.updateMany = updateManyMock;

      await repository.removeFutureLeaveAttendance(
        leaveRequestId,
        '2026-12-17',
      );

      expect(updateManyMock).toHaveBeenCalledTimes(1);
      const [filterArg, updateArg, optionsArg] = updateManyMock.mock
        .calls[0] as [
        Record<string, unknown>,
        { $set: { deletedAt: unknown } },
        Record<string, unknown>,
      ];
      expect(filterArg).toEqual({
        leaveRequestId,
        attendanceDate: { $gt: '2026-12-17' },
        status: AttendanceStatus.ON_LEAVE,
        checkInTime: null,
        checkOutTime: null,
        deletedAt: null,
      });
      expect(updateArg.$set.deletedAt).toBeInstanceOf(Date);
      expect(optionsArg).toEqual({ session: undefined });
    });
  });

  describe('findTeamDailyStatusesByDates', () => {
    const empA = new Types.ObjectId();
    const empB = new Types.ObjectId();

    it('returns empty array without hitting MongoDB when employeeIds or dates are empty', async () => {
      mockAttendanceModel.find = jest.fn();

      expect(
        await repository.findTeamDailyStatusesByDates([], ['2026-12-22']),
      ).toEqual([]);
      expect(await repository.findTeamDailyStatusesByDates([empA], [])).toEqual(
        [],
      );
      expect(mockAttendanceModel.find).not.toHaveBeenCalled();
    });

    it('queries only specified team employeeIds and projects status and isLate', async () => {
      const selectMock = jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue([
            {
              employeeId: empA,
              attendanceDate: '2026-12-22',
              status: AttendanceStatus.CHECKED_IN,
              isLate: true,
            },
            {
              employeeId: empB,
              attendanceDate: '2026-12-22',
              status: AttendanceStatus.PRESENT,
              isLate: false,
            },
          ]),
        }),
      });
      mockAttendanceModel.find = jest.fn().mockReturnValue({
        select: selectMock,
      });

      const res = await repository.findTeamDailyStatusesByDates(
        [empA, empB],
        ['2026-12-22'],
      );

      expect(mockAttendanceModel.find).toHaveBeenCalledWith({
        employeeId: { $in: [empA, empB] },
        attendanceDate: { $in: ['2026-12-22'] },
        deletedAt: null,
      });
      expect(selectMock).toHaveBeenCalledWith(
        'employeeId attendanceDate status isLate checkInTime leaveRequestId',
      );
      expect(res).toHaveLength(2);
      expect(res[0].isLate).toBe(true);
    });
  });

  describe('getMonthlySummary — LATE status and payable-day parity', () => {
    it('includes PRESENT, LATE, and REGULARIZED in presentDays and counts lateDays without double-counting', async () => {
      const empId = new Types.ObjectId();
      (mockAttendanceModel.aggregate as jest.Mock).mockReturnValue({
        exec: jest.fn().mockResolvedValue([
          {
            totalRecords: 4,
            presentDays: 3,
            halfDays: 1,
            absentDays: 0,
            incompleteDays: 0,
            lateDays: 2,
            earlyDepartures: 0,
            totalWorkingMinutes: 1740,
            totalOvertimeMinutes: 0,
            totalBreakMinutes: 240,
          },
        ]),
      });

      const summary = await repository.getMonthlySummary(
        empId,
        '2026-12-01',
        '2026-12-31',
      );

      expect(mockAttendanceModel.aggregate).toHaveBeenCalledTimes(1);
      const mockAggregateCalls = (mockAttendanceModel.aggregate as jest.Mock)
        .mock.calls as Array<[Array<Record<string, unknown>>]>;
      const pipeline = mockAggregateCalls[0][0];
      const groupStage = (pipeline[1] as { $group: Record<string, unknown> })
        .$group;
      expect(JSON.stringify(groupStage.presentDays)).toContain(
        AttendanceStatus.LATE,
      );
      expect(JSON.stringify(groupStage.presentDays)).toContain(
        AttendanceStatus.PRESENT,
      );
      expect(JSON.stringify(groupStage.presentDays)).toContain(
        AttendanceStatus.REGULARIZED,
      );
      expect(JSON.stringify(groupStage.presentDays)).not.toContain(
        AttendanceStatus.HALF_DAY,
      );
      expect(JSON.stringify(groupStage.lateDays)).toContain(
        AttendanceStatus.LATE,
      );

      expect(summary.presentDays).toBe(3);
      expect(summary.halfDays).toBe(1);
      expect(summary.lateDays).toBe(2);
    });
  });

  describe('updateCheckInForExistingLeave (atomic check-in guard)', () => {
    it('excludes terminal/ABSENT/INCOMPLETE statuses in Mongo findOneAndUpdate predicate', async () => {
      const attId = new Types.ObjectId();
      const execMock = jest.fn().mockResolvedValue(null);
      mockAttendanceModel.findOneAndUpdate = jest.fn().mockReturnValue({
        session: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnValue({ exec: execMock }),
      });

      const res = await repository.updateCheckInForExistingLeave(attId, {
        status: AttendanceStatus.CHECKED_IN,
        checkInTime: new Date('2026-12-28T04:00:00.000Z'),
      });

      expect(res).toBeNull();
      expect(mockAttendanceModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: attId,
          checkInTime: null,
          status: {
            $nin: [
              AttendanceStatus.ABSENT,
              AttendanceStatus.INCOMPLETE,
              AttendanceStatus.PRESENT,
              AttendanceStatus.REGULARIZED,
            ],
          },
          deletedAt: null,
        },
        {
          $set: {
            status: AttendanceStatus.CHECKED_IN,
            checkInTime: new Date('2026-12-28T04:00:00.000Z'),
          },
        },
        { new: true, runValidators: true },
      );
    });
  });

  describe('resolveRecordAtomically', () => {
    it('atomically matches only allowedStatuses and deletedAt: null with session', async () => {
      const attId = new Types.ObjectId();
      const mockSession = {} as never;
      const sessionMock = jest.fn().mockReturnThis();
      const execMock = jest.fn().mockResolvedValue(null);
      mockAttendanceModel.findOneAndUpdate = jest.fn().mockReturnValue({
        session: sessionMock,
        lean: jest.fn().mockReturnValue({ exec: execMock }),
      });

      const updatePayload = { status: AttendanceStatus.PRESENT };
      const res = await repository.resolveRecordAtomically(
        attId,
        [AttendanceStatus.ABSENT, AttendanceStatus.INCOMPLETE],
        updatePayload,
        mockSession,
      );

      expect(res).toBeNull();
      expect(mockAttendanceModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: attId,
          status: {
            $in: [AttendanceStatus.ABSENT, AttendanceStatus.INCOMPLETE],
          },
          deletedAt: null,
        },
        { $set: updatePayload },
        { new: true, runValidators: true },
      );
      expect(sessionMock).toHaveBeenCalledWith(mockSession);
    });
  });

  describe('resolveRecordAtomically', () => {
    it('atomically matches only allowedStatuses and deletedAt: null with session', async () => {
      const attId = new Types.ObjectId();
      const mockSession = {} as never;
      const sessionMock = jest.fn().mockReturnThis();
      const execMock = jest.fn().mockResolvedValue(null);
      mockAttendanceModel.findOneAndUpdate = jest.fn().mockReturnValue({
        session: sessionMock,
        lean: jest.fn().mockReturnValue({ exec: execMock }),
      });

      const updatePayload = { status: AttendanceStatus.PRESENT };
      const res = await repository.resolveRecordAtomically(
        attId,
        [AttendanceStatus.ABSENT, AttendanceStatus.INCOMPLETE],
        updatePayload,
        mockSession,
      );

      expect(res).toBeNull();
      expect(mockAttendanceModel.findOneAndUpdate).toHaveBeenCalledWith(
        {
          _id: attId,
          status: {
            $in: [AttendanceStatus.ABSENT, AttendanceStatus.INCOMPLETE],
          },
          deletedAt: null,
        },
        { $set: updatePayload },
        { new: true, runValidators: true },
      );
      expect(sessionMock).toHaveBeenCalledWith(mockSession);
    });
  });
});

describe('AttendanceRegularizationRepository - countPendingOrgEligible', () => {
  it('aggregates distinct pending regularizations filtered to eligible non-deleted employees', async () => {
    const execAgg = jest.fn().mockResolvedValue([{ total: 4 }]);
    const mockRegModel = {
      aggregate: jest.fn().mockReturnValue({ exec: execAgg }),
    };

    const regRepo = new AttendanceRegularizationRepository(mockRegModel as any);
    const total = await regRepo.countPendingOrgEligible();

    expect(total).toBe(4);
    expect(mockRegModel.aggregate).toHaveBeenCalledWith([
      {
        $match: {
          status: RegularizationStatus.PENDING,
          deletedAt: null,
        },
      },
      {
        $lookup: {
          from: 'employees',
          let: { empId: '$employeeId' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$_id', '$$empId'] },
                deletedAt: null,
                employmentStatus: { $in: [...ActiveEmploymentStatuses] },
              },
            },
            { $project: { _id: 1 } },
          ],
          as: 'eligibleEmployee',
        },
      },
      {
        $match: {
          'eligibleEmployee.0': { $exists: true },
        },
      },
      {
        $group: {
          _id: {
            employeeId: '$employeeId',
            attendanceDate: '$attendanceDate',
          },
        },
      },
      {
        $count: 'total',
      },
    ]);
  });
});
