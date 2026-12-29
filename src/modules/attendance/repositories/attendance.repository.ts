import { HttpStatus, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import {
  Attendance,
  AttendanceDocument,
  BreakSession,
  ShiftSnapshot,
} from '../schemas/attendance.schema';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { AttendanceStatus } from '../constants/attendance.constant';

export type AttendanceLean = Attendance & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export interface CreateAbsentRecordResult {
  created: boolean;
  attendance?: AttendanceLean;
}

export interface MonthlyAttendanceSummary {
  totalRecords: number;
  presentDays: number;
  halfDays: number;
  absentDays: number;
  incompleteDays: number;
  lateDays: number;
  earlyDepartures: number;
  totalWorkingMinutes: number;
  totalOvertimeMinutes: number;
  totalBreakMinutes: number;
}

export interface PayrollAttendanceBucket {
  employeeId: Types.ObjectId;
  attendanceDate: string;
  recordCount: number;
  status: AttendanceStatus;
  statuses: AttendanceStatus[];
  isLate: boolean;
  lateMinutes: number;
  isEarlyDeparture: boolean;
  earlyDepartureMinutes: number;
  totalWorkMinutes: number;
  totalBreakMinutes: number;
  overtimeMinutes: number;
  regularizationId: Types.ObjectId | null;
  leaveRequestId: Types.ObjectId | null;
  checkInTime?: Date | null;
}

@Injectable()
export class AttendanceRepository implements OnModuleInit {
  private readonly logger = new Logger(AttendanceRepository.name);

  constructor(
    @InjectModel(Attendance.name)
    private readonly attendanceModel: Model<AttendanceDocument>,
  ) {}

  /**
   * Layer 1: Synchronize compound unique index { employeeId: 1, attendanceDate: 1 }
   * into MongoDB WiredTiger storage engine on startup.
   */
  async onModuleInit(): Promise<void> {
    try {
      await this.attendanceModel.syncIndexes();
      this.logger.log(
        'Attendance compound unique indexes synchronized with MongoDB WiredTiger',
      );
    } catch (error) {
      this.logger.warn(
        `Failed to synchronize Attendance indexes: ${(error as Error).message}`,
      );
    }
  }

  async create(
    data: Partial<Attendance>,
    session?: ClientSession,
  ): Promise<AttendanceLean> {
    const attendance = new this.attendanceModel(data);
    const saved = await attendance.save({ session });
    return saved.toObject() as AttendanceLean;
  }

  async findById(
    id: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<AttendanceLean | null> {
    const query = this.attendanceModel.findOne({
      _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
      deletedAt: null,
    });
    if (session) {
      query.session(session);
    }
    return query.lean<AttendanceLean>().exec();
  }

  async findByEmployeeAndDate(
    employeeId: Types.ObjectId | string,
    attendanceDate: string,
    session?: ClientSession,
  ): Promise<AttendanceLean | null> {
    const query = this.attendanceModel.findOne({
      employeeId:
        typeof employeeId === 'string'
          ? new Types.ObjectId(employeeId)
          : employeeId,
      attendanceDate,
      deletedAt: null,
    });
    if (session) {
      query.session(session);
    }
    return query.lean<AttendanceLean>().exec();
  }

  async findActiveSessionByEmployee(
    employeeId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<AttendanceLean | null> {
    const query = this.attendanceModel
      .findOne({
        employeeId:
          typeof employeeId === 'string'
            ? new Types.ObjectId(employeeId)
            : employeeId,
        status: {
          $in: [AttendanceStatus.CHECKED_IN, AttendanceStatus.ON_BREAK],
        },
        deletedAt: null,
      })
      .sort({ attendanceDate: -1 });
    if (session) {
      query.session(session);
    }
    return query.lean<AttendanceLean>().exec();
  }

  async findCalendar(
    employeeId: Types.ObjectId | string,
    startDate: string,
    endDate: string,
  ): Promise<AttendanceLean[]> {
    return this.attendanceModel
      .find({
        employeeId:
          typeof employeeId === 'string'
            ? new Types.ObjectId(employeeId)
            : employeeId,
        attendanceDate: { $gte: startDate, $lte: endDate },
        deletedAt: null,
      })
      .sort({ attendanceDate: 1 })
      .lean<AttendanceLean[]>()
      .exec();
  }

  async findList(
    filter: Record<string, unknown>,
    page: number = 1,
    limit: number = 20,
    sort: Record<string, 1 | -1> = { attendanceDate: -1, createdAt: -1 },
  ): Promise<PaginatedResult<AttendanceLean>> {
    const cleanFilter = { ...filter, deletedAt: null };
    const skip = (page - 1) * limit;

    const [data, total] = await Promise.all([
      this.attendanceModel
        .find(cleanFilter)
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean<AttendanceLean[]>()
        .exec(),
      this.attendanceModel.countDocuments(cleanFilter).exec(),
    ]);

    return {
      data,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async updateById(
    id: Types.ObjectId | string,
    data: Record<string, unknown>,
    session?: ClientSession,
  ): Promise<AttendanceLean | null> {
    const query = this.attendanceModel.findOneAndUpdate(
      {
        _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
        deletedAt: null,
      },
      { $set: data },
      { new: true, runValidators: true },
    );
    if (session) {
      query.session(session);
    }
    return query.lean<AttendanceLean>().exec();
  }

  /**
   * Layer 3: Atomic check-in transition for pre-created records (e.g. approved half-day leave).
   * Atomically transitions status to CHECKED_IN ONLY if checkInTime is currently null.
   * Prevents race conditions from double check-ins without distributed locks.
   */
  async updateCheckInForExistingLeave(
    id: Types.ObjectId | string,
    data: Record<string, unknown>,
    session?: ClientSession,
  ): Promise<AttendanceLean | null> {
    const query = this.attendanceModel.findOneAndUpdate(
      {
        _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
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
      { $set: data },
      { new: true, runValidators: true },
    );
    if (session) {
      query.session(session);
    }
    return query.lean<AttendanceLean>().exec();
  }

  /**
   * Layer 3: Atomic check-out transition.
   * Atomically transitions status only if currently CHECKED_IN or ON_BREAK.
   * Prevents double-tap race conditions from overwriting checkout time without distributed locks.
   */
  async checkOutSession(
    id: Types.ObjectId | string,
    data: Record<string, unknown>,
    session?: ClientSession,
  ): Promise<AttendanceLean | null> {
    const query = this.attendanceModel.findOneAndUpdate(
      {
        _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
        status: {
          $in: [AttendanceStatus.CHECKED_IN, AttendanceStatus.ON_BREAK],
        },
        deletedAt: null,
      },
      { $set: data },
      { new: true, runValidators: true },
    );
    if (session) {
      query.session(session);
    }
    return query.lean<AttendanceLean>().exec();
  }

  /**
   * Atomically transitions an expired open session (CHECKED_IN / ON_BREAK with null checkOutTime)
   * to INCOMPLETE for HR review without fabricating a checkout timestamp.
   */
  async expireStaleSession(
    id: Types.ObjectId | string,
    reviewReason: string = 'Shift checkout window expired without checkout punch',
    session?: ClientSession,
  ): Promise<AttendanceLean | null> {
    const query = this.attendanceModel.findOneAndUpdate(
      {
        _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
        status: {
          $in: [AttendanceStatus.CHECKED_IN, AttendanceStatus.ON_BREAK],
        },
        checkOutTime: null,
        deletedAt: null,
      },
      {
        $set: {
          status: AttendanceStatus.INCOMPLETE,
          checkoutNeedsReview: true,
          checkoutReviewReason: reviewReason,
          overtimeMinutes: 0,
        },
      },
      { new: true, runValidators: true },
    );
    if (session) {
      query.session(session);
    }
    return query.lean<AttendanceLean>().exec();
  }

  /**
   * Atomically transitions an eligible ABSENT / INCOMPLETE attendance record during
   * single-record HR resolution. Returns null if concurrently modified or deleted.
   */
  async resolveRecordAtomically(
    id: Types.ObjectId | string,
    allowedStatuses: AttendanceStatus[],
    data: Record<string, unknown>,
    session?: ClientSession,
  ): Promise<AttendanceLean | null> {
    const query = this.attendanceModel.findOneAndUpdate(
      {
        _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
        status: { $in: allowedStatuses },
        deletedAt: null,
      },
      { $set: data },
      { new: true, runValidators: true },
    );
    if (session) {
      query.session(session);
    }
    return query.lean<AttendanceLean>().exec();
  }

  async startBreak(
    id: Types.ObjectId | string,
    breakSession: BreakSession,
    session?: ClientSession,
  ): Promise<AttendanceLean | null> {
    const query = this.attendanceModel.findOneAndUpdate(
      {
        _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
        status: AttendanceStatus.CHECKED_IN,
        deletedAt: null,
      },
      {
        $push: { breaks: breakSession },
        $set: { status: AttendanceStatus.ON_BREAK },
      },
      { new: true },
    );
    if (session) {
      query.session(session);
    }
    return query.lean<AttendanceLean>().exec();
  }

  async endActiveBreak(
    id: Types.ObjectId | string,
    endTime: Date,
    durationMinutes: number,
    totalBreakMinutes: number,
    session?: ClientSession,
    note?: string,
  ): Promise<AttendanceLean | null> {
    const updateSet: Record<string, unknown> = {
      'breaks.$[elem].endTime': endTime,
      'breaks.$[elem].durationMinutes': durationMinutes,
      totalBreakMinutes,
      status: AttendanceStatus.CHECKED_IN,
    };
    if (note) {
      updateSet['breaks.$[elem].note'] = note;
    }

    const query = this.attendanceModel.findOneAndUpdate(
      {
        _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
        status: AttendanceStatus.ON_BREAK,
        deletedAt: null,
      },
      {
        $set: updateSet,
      },
      {
        arrayFilters: [{ 'elem.endTime': null }],
        new: true,
      },
    );
    if (session) {
      query.session(session);
    }
    return query.lean<AttendanceLean>().exec();
  }

  async getMonthlySummary(
    employeeId: Types.ObjectId | string,
    startDate: string,
    endDate: string,
  ): Promise<MonthlyAttendanceSummary> {
    const empId =
      typeof employeeId === 'string'
        ? new Types.ObjectId(employeeId)
        : employeeId;

    const pipeline = [
      {
        $match: {
          employeeId: empId,
          attendanceDate: { $gte: startDate, $lte: endDate },
          deletedAt: null,
        },
      },
      {
        $group: {
          _id: null,
          totalRecords: { $sum: 1 },
          presentDays: {
            $sum: {
              $cond: [
                {
                  $in: [
                    '$status',
                    [
                      AttendanceStatus.PRESENT,
                      AttendanceStatus.LATE,
                      AttendanceStatus.REGULARIZED,
                    ],
                  ],
                },
                1,
                0,
              ],
            },
          },
          halfDays: {
            $sum: {
              $cond: [{ $eq: ['$status', AttendanceStatus.HALF_DAY] }, 1, 0],
            },
          },
          absentDays: {
            $sum: {
              $cond: [{ $eq: ['$status', AttendanceStatus.ABSENT] }, 1, 0],
            },
          },
          incompleteDays: {
            $sum: {
              $cond: [{ $eq: ['$status', AttendanceStatus.INCOMPLETE] }, 1, 0],
            },
          },
          lateDays: {
            $sum: {
              $cond: [
                {
                  $or: [
                    { $eq: ['$isLate', true] },
                    { $eq: ['$status', AttendanceStatus.LATE] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          earlyDepartures: {
            $sum: {
              $cond: [{ $eq: ['$isEarlyDeparture', true] }, 1, 0],
            },
          },
          totalWorkingMinutes: { $sum: '$totalWorkMinutes' },
          totalOvertimeMinutes: { $sum: '$overtimeMinutes' },
          totalBreakMinutes: { $sum: '$totalBreakMinutes' },
        },
      },
    ];

    const results = await this.attendanceModel
      .aggregate<MonthlyAttendanceSummary>(pipeline)
      .exec();

    if (!results || results.length === 0) {
      return {
        totalRecords: 0,
        presentDays: 0,
        halfDays: 0,
        absentDays: 0,
        incompleteDays: 0,
        lateDays: 0,
        earlyDepartures: 0,
        totalWorkingMinutes: 0,
        totalOvertimeMinutes: 0,
        totalBreakMinutes: 0,
      };
    }

    const item = results[0];
    return {
      totalRecords: item.totalRecords ?? 0,
      presentDays: item.presentDays ?? 0,
      halfDays: item.halfDays ?? 0,
      absentDays: item.absentDays ?? 0,
      incompleteDays: item.incompleteDays ?? 0,
      lateDays: item.lateDays ?? 0,
      earlyDepartures: item.earlyDepartures ?? 0,
      totalWorkingMinutes: item.totalWorkingMinutes ?? 0,
      totalOvertimeMinutes: item.totalOvertimeMinutes ?? 0,
      totalBreakMinutes: item.totalBreakMinutes ?? 0,
    };
  }

  /**
   * Synchronizes an approved leave day with attendance records.
   */
  async syncLeaveAttendance(
    employeeId: Types.ObjectId,
    attendanceDate: string,
    status: AttendanceStatus,
    shiftId: Types.ObjectId,
    shiftSnapshot: ShiftSnapshot | Record<string, unknown>,
    leaveRequestId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<AttendanceLean> {
    const existing = await this.findByEmployeeAndDate(
      employeeId,
      attendanceDate,
      session,
    );
    if (existing) {
      if (existing.checkInTime != null || existing.checkOutTime != null) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Cannot approve leave request: employee already has punched attendance recorded on ${attendanceDate}.`,
          HttpStatus.CONFLICT,
        );
      }

      const query = this.attendanceModel.findOneAndUpdate(
        {
          _id: existing._id,
          checkInTime: null,
          checkOutTime: null,
          deletedAt: null,
        },
        {
          $set: {
            status,
            leaveRequestId,
          },
        },
        { new: true },
      );
      if (session) {
        query.session(session);
      }
      const updated = await query.lean<AttendanceLean>().exec();
      if (!updated) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          `Cannot approve leave request: employee already has punched attendance recorded on ${attendanceDate}.`,
          HttpStatus.CONFLICT,
        );
      }
      return updated;
    }

    const doc = new this.attendanceModel({
      employeeId,
      attendanceDate,
      date: new Date(`${attendanceDate}T00:00:00.000Z`),
      shiftId,
      shiftSnapshot,
      status,
      leaveRequestId,
      checkInTime: null,
      checkOutTime: null,
      breaks: [],
    });
    const saved = await doc.save({ session });
    return saved.toObject() as AttendanceLean;
  }

  /**
   * Clears future attendance records linked to a cancelled leave request.
   */
  async removeFutureLeaveAttendance(
    leaveRequestId: Types.ObjectId,
    currentDate: string,
    session?: ClientSession,
  ): Promise<void> {
    await this.attendanceModel.updateMany(
      {
        leaveRequestId,
        attendanceDate: { $gt: currentDate },
        status: AttendanceStatus.ON_LEAVE,
        checkInTime: null,
        checkOutTime: null,
        deletedAt: null,
      },
      {
        $set: {
          deletedAt: new Date(),
        },
      },
      { session },
    );
  }

  /**
   * Detects MongoDB unique compound index duplicate key error (code 11000).
   */
  isDuplicateKeyError(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) return false;
    const err = error as Record<string, unknown>;
    if (err.code === 11000) return true;
    if (typeof err.message === 'string' && err.message.includes('E11000'))
      return true;
    if (err.name === 'MongoServerError' && err.code === 11000) return true;
    if (err.name === 'MongoBulkWriteError' && err.code === 11000) return true;
    if (err.cause && typeof err.cause === 'object') {
      const cause = err.cause as Record<string, unknown>;
      if (
        cause.code === 11000 ||
        (typeof cause.message === 'string' && cause.message.includes('E11000'))
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Layer 3: Atomically creates an ABSENT attendance record.
   * Catches duplicate key races (E11000) from concurrent workers safely without failing.
   */
  async createAbsentRecord(
    data: Partial<Attendance>,
    session?: ClientSession,
  ): Promise<CreateAbsentRecordResult> {
    try {
      const doc = new this.attendanceModel(data);
      const saved = await doc.save({ session });
      return { created: true, attendance: saved.toObject() as AttendanceLean };
    } catch (error: unknown) {
      if (this.isDuplicateKeyError(error)) {
        return { created: false };
      }
      throw error;
    }
  }

  /**
   * Batch payroll-period attendance aggregation grouped by (employeeId, attendanceDate).
   * Preserves per-day recordCount to detect duplicate daily records while returning
   * compact employee-day buckets for server-side payroll summary normalization.
   */
  async aggregateForPayrollPeriod(
    employeeIds: Types.ObjectId[],
    startDate: string,
    endDate: string,
  ): Promise<
    Array<{
      employeeId: Types.ObjectId;
      attendanceDate: string;
      recordCount: number;
      status: AttendanceStatus;
      statuses: AttendanceStatus[];
      isLate: boolean;
      lateMinutes: number;
      isEarlyDeparture: boolean;
      earlyDepartureMinutes: number;
      totalWorkMinutes: number;
      totalBreakMinutes: number;
      overtimeMinutes: number;
      regularizationId: Types.ObjectId | null;
      leaveRequestId: Types.ObjectId | null;
      checkInTime?: Date | null;
    }>
  > {
    if (employeeIds.length === 0) return [];

    return this.attendanceModel
      .aggregate<{
        employeeId: Types.ObjectId;
        attendanceDate: string;
        recordCount: number;
        status: AttendanceStatus;
        statuses: AttendanceStatus[];
        isLate: boolean;
        lateMinutes: number;
        isEarlyDeparture: boolean;
        earlyDepartureMinutes: number;
        totalWorkMinutes: number;
        totalBreakMinutes: number;
        overtimeMinutes: number;
        regularizationId: Types.ObjectId | null;
        leaveRequestId: Types.ObjectId | null;
        checkInTime: Date | null;
      }>([
        {
          $match: {
            employeeId: { $in: employeeIds },
            attendanceDate: { $gte: startDate, $lte: endDate },
            deletedAt: null,
          },
        },
        {
          $sort: {
            employeeId: 1,
            attendanceDate: 1,
            createdAt: -1,
            _id: -1,
          },
        },
        {
          $group: {
            _id: {
              employeeId: '$employeeId',
              attendanceDate: '$attendanceDate',
            },
            recordCount: { $sum: 1 },
            status: { $first: '$status' },
            statuses: { $push: '$status' },
            isLate: { $first: { $ifNull: ['$isLate', false] } },
            lateMinutes: { $first: { $ifNull: ['$lateMinutes', 0] } },
            isEarlyDeparture: {
              $first: { $ifNull: ['$isEarlyDeparture', false] },
            },
            earlyDepartureMinutes: {
              $first: { $ifNull: ['$earlyDepartureMinutes', 0] },
            },
            totalWorkMinutes: { $first: { $ifNull: ['$totalWorkMinutes', 0] } },
            totalBreakMinutes: {
              $first: { $ifNull: ['$totalBreakMinutes', 0] },
            },
            overtimeMinutes: { $first: { $ifNull: ['$overtimeMinutes', 0] } },
            regularizationId: {
              $first: { $ifNull: ['$regularizationId', null] },
            },
            leaveRequestId: { $first: { $ifNull: ['$leaveRequestId', null] } },
            checkInTime: { $first: { $ifNull: ['$checkInTime', null] } },
          },
        },
        {
          $project: {
            _id: 0,
            employeeId: '$_id.employeeId',
            attendanceDate: '$_id.attendanceDate',
            recordCount: 1,
            status: 1,
            statuses: 1,
            isLate: 1,
            lateMinutes: 1,
            isEarlyDeparture: 1,
            earlyDepartureMinutes: 1,
            totalWorkMinutes: 1,
            totalBreakMinutes: 1,
            overtimeMinutes: 1,
            regularizationId: 1,
            leaveRequestId: 1,
            checkInTime: 1,
          },
        },
      ])
      .exec();
  }

  /**
   * Retrieves aggregated attendance record counts grouped by status for a given calendar date.
   * Hits the `ix_attendance_date_status` index (`attendanceDate`, `status`, `deletedAt`).
   */
  async getDailyStatusCounts(
    attendanceDate: string,
  ): Promise<Map<AttendanceStatus, number>> {
    const rows = await this.attendanceModel.aggregate<{
      _id: AttendanceStatus;
      count: number;
    }>([
      { $match: { attendanceDate, deletedAt: null } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]);

    const statusMap = new Map<AttendanceStatus, number>();
    for (const row of rows) {
      statusMap.set(row._id, row.count);
    }
    return statusMap;
  }

  /**
   * Returns a set of string employee IDs who have at least one attendance record on the specified date.
   */
  async findPunchedEmployeeIds(attendanceDate: string): Promise<Set<string>> {
    const ids = await this.attendanceModel.distinct('employeeId', {
      attendanceDate,
      deletedAt: null,
    });
    return new Set(ids.map((id: Types.ObjectId) => id.toString()));
  }

  /**
   * Returns lightweight attendance status entries across one or more calendar dates.
   * Enables per-employee date matching when branches span multiple timezones or active overnight shifts cross midnight.
   */
  async findDailyStatusesByDates(attendanceDates: string[]): Promise<
    Array<{
      employeeId: Types.ObjectId;
      attendanceDate: string;
      status: AttendanceStatus;
      isLate?: boolean;
    }>
  > {
    if (attendanceDates.length === 0) return [];
    return this.attendanceModel
      .find({
        attendanceDate: { $in: attendanceDates },
        deletedAt: null,
      })
      .select('employeeId attendanceDate status isLate')
      .lean<
        Array<{
          employeeId: Types.ObjectId;
          attendanceDate: string;
          status: AttendanceStatus;
          isLate?: boolean;
        }>
      >()
      .exec();
  }

  /**
   * Queries daily attendance status and late flag scoped strictly to specific employees
   * (e.g. a manager's active direct reports), leveraging uq_attendance_emp_date.
   */
  async findTeamDailyStatusesByDates(
    employeeIds: Types.ObjectId[],
    attendanceDates: string[],
  ): Promise<
    Array<{
      employeeId: Types.ObjectId;
      attendanceDate: string;
      status: AttendanceStatus;
      isLate?: boolean;
      checkInTime?: Date | null;
      leaveRequestId?: Types.ObjectId | null;
    }>
  > {
    if (employeeIds.length === 0 || attendanceDates.length === 0) {
      return [];
    }
    return this.attendanceModel
      .find({
        employeeId: { $in: employeeIds },
        attendanceDate: { $in: attendanceDates },
        deletedAt: null,
      })
      .select(
        'employeeId attendanceDate status isLate checkInTime leaveRequestId',
      )
      .lean<
        Array<{
          employeeId: Types.ObjectId;
          attendanceDate: string;
          status: AttendanceStatus;
          isLate?: boolean;
          checkInTime?: Date | null;
          leaveRequestId?: Types.ObjectId | null;
        }>
      >()
      .exec();
  }

  /**
   * Queries projected attendance operational details strictly for a manager's
   * active direct reports without exposing geolocation, IP, device metadata, or notes.
   */
  async findTeamDailyDetailsByDates(
    employeeIds: Types.ObjectId[],
    attendanceDates: string[],
  ): Promise<AttendanceLean[]> {
    if (employeeIds.length === 0 || attendanceDates.length === 0) {
      return [];
    }
    return this.attendanceModel
      .find({
        employeeId: { $in: employeeIds },
        attendanceDate: { $in: attendanceDates },
        deletedAt: null,
      })
      .select(
        'employeeId attendanceDate status workMode shiftSnapshot checkInTime checkOutTime isLate lateMinutes breaks totalBreakMinutes leaveRequestId',
      )
      .lean<AttendanceLean[]>()
      .exec();
  }

  /**
   * Returns sorted distinct calendar dates within [startDate, endDate] that already
   * have finalized/recorded historical attendance (excluding open CHECKED_IN/ON_BREAK sessions).
   */
  async findFinalizedDatesInRange(
    startDate: string,
    endDate: string,
    employeeIds?: Types.ObjectId[],
    session?: ClientSession,
  ): Promise<string[]> {
    if (employeeIds && employeeIds.length === 0) {
      return [];
    }

    const filter: Record<string, unknown> = {
      attendanceDate: { $gte: startDate, $lte: endDate },
      status: {
        $in: [
          AttendanceStatus.PRESENT,
          AttendanceStatus.LATE,
          AttendanceStatus.HALF_DAY,
          AttendanceStatus.ABSENT,
          AttendanceStatus.ON_LEAVE,
          AttendanceStatus.REGULARIZED,
          AttendanceStatus.INCOMPLETE,
          AttendanceStatus.WEEK_OFF,
          AttendanceStatus.HOLIDAY,
        ],
      },
      deletedAt: null,
    };

    if (employeeIds) {
      filter.employeeId = { $in: employeeIds };
    }

    const query = this.attendanceModel.distinct('attendanceDate', filter);
    if (session) {
      query.session(session);
    }
    const dates = await query.exec();
    return dates.sort();
  }
}
