import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import {
  CompOffRecord,
  CompOffRecordDocument,
} from '../schemas/comp-off-record.schema';
import { CompOffStatus } from '../constants/leaves.constant';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import { buildPaginationMeta } from '../../../common/pagination/pagination.util';

export type CompOffRecordLean = CompOffRecord & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export function toHalfDayUnits(days: number): number {
  return Math.round(days * 2);
}

export function fromHalfDayUnits(units: number): number {
  return units / 2;
}

/**
 * Resolves exact remaining redeemable comp-off days using half-day integer units,
 * including safe fallback derivation for legacy records lacking `remainingDays`.
 */
export function resolveCompOffRemainingDays(
  record: Pick<
    CompOffRecordLean,
    'earnedDays' | 'redeemedDays' | 'remainingDays' | 'expiredDays' | 'status'
  >,
): number {
  if (
    record.status === CompOffStatus.REDEEMED ||
    record.status === CompOffStatus.EXPIRED
  ) {
    return 0;
  }
  if (
    typeof record.remainingDays === 'number' &&
    Number.isFinite(record.remainingDays)
  ) {
    return fromHalfDayUnits(Math.max(0, toHalfDayUnits(record.remainingDays)));
  }
  const earnedUnits = toHalfDayUnits(record.earnedDays ?? 0);
  const redeemedUnits = toHalfDayUnits(record.redeemedDays ?? 0);
  const expiredUnits = toHalfDayUnits(record.expiredDays ?? 0);
  return fromHalfDayUnits(
    Math.max(0, earnedUnits - redeemedUnits - expiredUnits),
  );
}

@Injectable()
export class CompOffRepository implements OnModuleInit {
  private readonly logger = new Logger(CompOffRepository.name);

  constructor(
    @InjectModel(CompOffRecord.name)
    private readonly compOffModel: Model<CompOffRecordDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.compOffModel.syncIndexes();
      this.logger.log(
        'CompOffRecord indexes synchronized with MongoDB WiredTiger',
      );
    } catch (error) {
      this.logger.warn(
        `Failed to synchronize CompOffRecord indexes: ${(error as Error).message}`,
      );
    }
  }

  async create(
    data: Partial<CompOffRecord>,
    session?: ClientSession,
  ): Promise<CompOffRecordLean> {
    const doc = new this.compOffModel(data);
    const saved = await doc.save({ session });
    return saved.toObject() as CompOffRecordLean;
  }

  async findById(
    id: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<CompOffRecordLean | null> {
    const query = this.compOffModel.findOne({
      _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
      deletedAt: null,
    });
    if (session) query.session(session);
    return query.lean<CompOffRecordLean>().exec();
  }

  async findByEmployeeAndAttendanceDate(
    employeeId: Types.ObjectId | string,
    attendanceDate: string,
    session?: ClientSession,
  ): Promise<CompOffRecordLean | null> {
    const query = this.compOffModel.findOne({
      employeeId:
        typeof employeeId === 'string'
          ? new Types.ObjectId(employeeId)
          : employeeId,
      attendanceDate,
      deletedAt: null,
    });
    if (session) query.session(session);
    return query.lean<CompOffRecordLean>().exec();
  }

  /**
   * Finds active, approved, unexpired comp-offs for an employee eligible for leave redemption.
   */
  async findAvailableCompOffs(
    employeeId: Types.ObjectId | string,
    currentDate: string,
    session?: ClientSession,
  ): Promise<CompOffRecordLean[]> {
    const query = this.compOffModel
      .find({
        employeeId:
          typeof employeeId === 'string'
            ? new Types.ObjectId(employeeId)
            : employeeId,
        status: CompOffStatus.APPROVED,
        expiryDate: { $gte: currentDate },
        deletedAt: null,
        $or: [
          { remainingDays: { $gt: 0 } },
          { remainingDays: { $exists: false } },
          { remainingDays: null },
        ],
      })
      .sort({ expiryDate: 1, attendanceDate: 1, _id: 1 }); // FIFO: oldest expiring comp-off first

    if (session) query.session(session);
    return query.lean<CompOffRecordLean[]>().exec();
  }

  /**
   * Finds approved comp-off records whose expiryDate is strictly before currentDate.
   */
  async findExpiredApprovedCompOffs(
    currentDate: string,
    limit: number = 500,
    excludeIdsOrSession?: Types.ObjectId[] | ClientSession,
    session?: ClientSession,
  ): Promise<CompOffRecordLean[]> {
    const excludeIds = Array.isArray(excludeIdsOrSession)
      ? excludeIdsOrSession
      : undefined;
    const activeSession = Array.isArray(excludeIdsOrSession)
      ? session
      : excludeIdsOrSession;

    const filter: Record<string, unknown> = {
      status: CompOffStatus.APPROVED,
      expiryDate: { $lt: currentDate },
      deletedAt: null,
    };
    if (excludeIds && excludeIds.length > 0) {
      filter._id = { $nin: excludeIds };
    }

    const query = this.compOffModel
      .find(filter)
      .sort({ expiryDate: 1, _id: 1 })
      .limit(limit);

    if (activeSession) query.session(activeSession);
    return query.lean<CompOffRecordLean[]>().exec();
  }

  async findList(
    filter: Record<string, unknown> = {},
    page: number = 1,
    limit: number = 20,
    sort: Record<string, 1 | -1> = { createdAt: -1 },
  ): Promise<PaginatedResult<CompOffRecordLean>> {
    const cleanFilter = { ...filter, deletedAt: null };
    const skip = (page - 1) * limit;

    const [data, total] = await Promise.all([
      this.compOffModel
        .find(cleanFilter)
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean<CompOffRecordLean[]>()
        .exec(),
      this.compOffModel.countDocuments(cleanFilter).exec(),
    ]);

    return {
      data,
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async updateStatus(
    id: Types.ObjectId | string,
    fromStatus: CompOffStatus,
    toStatus: CompOffStatus,
    extraFields: Record<string, unknown> = {},
    session?: ClientSession,
  ): Promise<CompOffRecordLean | null> {
    const query = this.compOffModel.findOneAndUpdate(
      {
        _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
        status: fromStatus,
        deletedAt: null,
      },
      {
        $set: {
          status: toStatus,
          ...extraFields,
        },
      },
      { new: true, session },
    );

    return query.lean<CompOffRecordLean>().exec();
  }

  async redeemCompOff(
    id: Types.ObjectId | string,
    leaveRequestId: Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<CompOffRecordLean | null> {
    const objectId = typeof id === 'string' ? new Types.ObjectId(id) : id;
    const lId =
      typeof leaveRequestId === 'string'
        ? new Types.ObjectId(leaveRequestId)
        : leaveRequestId;

    const existing = await this.findById(objectId, session);
    if (!existing || existing.status !== CompOffStatus.APPROVED) {
      return null;
    }
    const remainingUnits = toHalfDayUnits(
      resolveCompOffRemainingDays(existing),
    );
    if (remainingUnits <= 0) {
      return null;
    }

    return this.redeemCompOffDays(
      objectId,
      lId,
      fromHalfDayUnits(remainingUnits),
      session,
      existing,
    );
  }

  /**
   * Atomically redeems `daysToRedeem` (in 0.5 increments) from an approved comp-off lot,
   * supporting partial redemption when daysToRedeem < remainingDays and optimistic concurrency guards.
   */
  async redeemCompOffDays(
    id: Types.ObjectId | string,
    leaveRequestId: Types.ObjectId | string,
    daysToRedeem: number,
    session?: ClientSession,
    prefetched?: CompOffRecordLean,
  ): Promise<CompOffRecordLean | null> {
    const objectId = typeof id === 'string' ? new Types.ObjectId(id) : id;
    const lId =
      typeof leaveRequestId === 'string'
        ? new Types.ObjectId(leaveRequestId)
        : leaveRequestId;

    const current = prefetched ?? (await this.findById(objectId, session));
    if (!current || current.status !== CompOffStatus.APPROVED) {
      return null;
    }

    const consumeUnits = toHalfDayUnits(daysToRedeem);
    const currentRemainingUnits = toHalfDayUnits(
      resolveCompOffRemainingDays(current),
    );
    const currentRedeemedUnits = toHalfDayUnits(current.redeemedDays ?? 0);

    if (consumeUnits <= 0 || consumeUnits > currentRemainingUnits) {
      return null;
    }

    const nextRemainingUnits = currentRemainingUnits - consumeUnits;
    const nextRedeemedUnits = currentRedeemedUnits + consumeUnits;
    const nextStatus =
      nextRemainingUnits === 0
        ? CompOffStatus.REDEEMED
        : CompOffStatus.APPROVED;
    const now = new Date();

    const filter: Record<string, unknown> = {
      _id: objectId,
      status: CompOffStatus.APPROVED,
      deletedAt: null,
    };
    if (typeof current.remainingDays === 'number') {
      filter.remainingDays = current.remainingDays;
    } else {
      filter.$or = [
        { remainingDays: null },
        { remainingDays: { $exists: false } },
      ];
    }

    const setFields: Record<string, unknown> = {
      redeemedDays: fromHalfDayUnits(nextRedeemedUnits),
      remainingDays: fromHalfDayUnits(nextRemainingUnits),
      status: nextStatus,
    };
    if (nextRemainingUnits === 0) {
      setFields.redeemedAt = now;
      setFields.redeemedLeaveRequestId = lId;
    }

    const query = this.compOffModel.findOneAndUpdate(
      filter,
      {
        $set: setFields,
        $push: {
          redemptions: {
            leaveRequestId: lId,
            days: fromHalfDayUnits(consumeUnits),
            redeemedAt: now,
          },
        },
      },
      { new: true, session },
    );

    return query.lean<CompOffRecordLean>().exec();
  }

  async revertCompOffRedemption(
    leaveRequestId: Types.ObjectId | string,
    session?: ClientSession,
    options?: { businessDate?: string },
  ): Promise<number> {
    const summary = await this.revertCompOffRedemptionDetailed(
      leaveRequestId,
      null,
      session,
      options,
    );
    return summary.modifiedCount;
  }

  /**
   * Reverts up to `daysToRevert` comp-off units linked to `leaveRequestId`
   * (used during partial leave cancellation reconciliation so uncancelled days
   * retain their comp-off redemptions).
   */
  async revertPartialCompOffRedemption(
    leaveRequestId: Types.ObjectId | string,
    daysToRevert: number,
    session?: ClientSession,
    options?: { businessDate?: string },
  ): Promise<number> {
    const summary = await this.revertCompOffRedemptionDetailed(
      leaveRequestId,
      daysToRevert,
      session,
      options,
    );
    return summary.modifiedCount;
  }

  /**
   * Reverts full (`maxDaysToRevert = null`) or partial comp-off redemptions linked to `leaveRequestId`,
   * preserving original `expiryDate`, keeping already-expired or past-expiry lots in `EXPIRED` state,
   * and reporting restored vs expired units per credit attendance year.
   */
  async revertCompOffRedemptionDetailed(
    leaveRequestId: Types.ObjectId | string,
    maxDaysToRevert: number | null,
    session?: ClientSession,
    options?: { businessDate?: string },
  ): Promise<{
    modifiedCount: number;
    restoredUnits: number;
    expiredUnits: number;
    restoredByYear: Map<number, number>;
    expiredByYear: Map<number, number>;
  }> {
    const restoredByYear = new Map<number, number>();
    const expiredByYear = new Map<number, number>();
    const isPartial = maxDaysToRevert !== null;
    let remainingUnitsToRevert = isPartial
      ? toHalfDayUnits(maxDaysToRevert)
      : Number.POSITIVE_INFINITY;

    if (isPartial && remainingUnitsToRevert <= 0) {
      return {
        modifiedCount: 0,
        restoredUnits: 0,
        expiredUnits: 0,
        restoredByYear,
        expiredByYear,
      };
    }

    const lId =
      typeof leaveRequestId === 'string'
        ? new Types.ObjectId(leaveRequestId)
        : leaveRequestId;

    const docsQuery = this.compOffModel
      .find({
        deletedAt: null,
        $or: [
          { 'redemptions.leaveRequestId': lId },
          { redeemedLeaveRequestId: lId, status: CompOffStatus.REDEEMED },
        ],
      })
      .sort(
        isPartial
          ? { expiryDate: -1, attendanceDate: -1, createdAt: -1 }
          : { expiryDate: 1, attendanceDate: 1, _id: 1 },
      );
    if (session) {
      docsQuery.session(session);
    }
    const matchingDocs = await docsQuery.lean<CompOffRecordLean[]>().exec();

    let modifiedCount = 0;
    let restoredUnits = 0;
    let expiredUnitsTotal = 0;

    for (const doc of matchingDocs) {
      if (isPartial && remainingUnitsToRevert <= 0) break;

      const redemptions = doc.redemptions ?? [];
      const matchingEntries = redemptions.filter(
        (entry) => entry.leaveRequestId.toString() === lId.toString(),
      );

      let linkedUnits = 0;
      if (matchingEntries.length > 0) {
        linkedUnits = matchingEntries.reduce(
          (sum, entry) => sum + toHalfDayUnits(entry.days),
          0,
        );
      } else if (
        doc.status === CompOffStatus.REDEEMED &&
        doc.redeemedLeaveRequestId?.toString() === lId.toString()
      ) {
        linkedUnits = toHalfDayUnits(doc.redeemedDays ?? doc.earnedDays);
      }

      const takeUnits = isPartial
        ? Math.min(remainingUnitsToRevert, linkedUnits)
        : linkedUnits;
      if (takeUnits <= 0) {
        continue;
      }

      const updatedRedemptions: Array<{
        leaveRequestId: Types.ObjectId;
        days: number;
        redeemedAt: Date;
      }> = [];
      if (isPartial && takeUnits < linkedUnits) {
        let unitsLeftToDeductFromEntries = takeUnits;
        for (const entry of redemptions) {
          if (
            entry.leaveRequestId.toString() !== lId.toString() ||
            unitsLeftToDeductFromEntries <= 0
          ) {
            updatedRedemptions.push(entry);
            continue;
          }
          const entryUnits = toHalfDayUnits(entry.days);
          const deduct = Math.min(entryUnits, unitsLeftToDeductFromEntries);
          unitsLeftToDeductFromEntries -= deduct;
          const leftoverUnits = entryUnits - deduct;
          if (leftoverUnits > 0) {
            updatedRedemptions.push({
              ...entry,
              days: fromHalfDayUnits(leftoverUnits),
            });
          }
        }
      } else {
        for (const entry of redemptions) {
          if (entry.leaveRequestId.toString() !== lId.toString()) {
            updatedRedemptions.push(entry);
          }
        }
      }

      const currentRedeemedUnits = toHalfDayUnits(
        doc.redeemedDays ??
          (doc.status === CompOffStatus.REDEEMED ? doc.earnedDays : 0),
      );
      const earnedUnits = toHalfDayUnits(doc.earnedDays);
      const currentExpiredUnits = toHalfDayUnits(doc.expiredDays ?? 0);
      const nextRedeemedUnits = Math.max(0, currentRedeemedUnits - takeUnits);

      const isAlreadyExpired = doc.status === CompOffStatus.EXPIRED;
      const isPastExpiryWindow =
        Boolean(options?.businessDate) &&
        doc.expiryDate < options!.businessDate!;
      const lotIsExpired = isAlreadyExpired || isPastExpiryWindow;

      const addedExpiredUnits = lotIsExpired ? takeUnits : 0;
      const nextExpiredUnits = currentExpiredUnits + addedExpiredUnits;
      const nextRemainingUnits = lotIsExpired
        ? 0
        : Math.max(0, earnedUnits - nextRedeemedUnits - nextExpiredUnits);
      const nextStatus = lotIsExpired
        ? CompOffStatus.EXPIRED
        : nextRemainingUnits > 0
          ? CompOffStatus.APPROVED
          : CompOffStatus.REDEEMED;

      const updateFields: Record<string, unknown> = {
        redeemedDays: fromHalfDayUnits(nextRedeemedUnits),
        remainingDays: fromHalfDayUnits(nextRemainingUnits),
        expiredDays: fromHalfDayUnits(nextExpiredUnits),
        status: nextStatus,
        redemptions: updatedRedemptions,
      };
      if (lotIsExpired && !doc.expiredAt) {
        updateFields.expiredAt = new Date();
      }
      if (
        doc.redeemedLeaveRequestId?.toString() === lId.toString() &&
        takeUnits >= linkedUnits
      ) {
        updateFields.redeemedAt = null;
        updateFields.redeemedLeaveRequestId = null;
      }

      const updateQuery = this.compOffModel.updateOne(
        { _id: doc._id, deletedAt: null },
        { $set: updateFields },
        { session },
      );
      const updateResult = await updateQuery.exec();
      modifiedCount += updateResult.modifiedCount ?? 0;

      const creditYear = parseInt(doc.attendanceDate.slice(0, 4), 10);
      if (lotIsExpired) {
        expiredUnitsTotal += takeUnits;
        expiredByYear.set(
          creditYear,
          (expiredByYear.get(creditYear) ?? 0) + takeUnits,
        );
      } else {
        restoredUnits += takeUnits;
        restoredByYear.set(
          creditYear,
          (restoredByYear.get(creditYear) ?? 0) + takeUnits,
        );
      }

      if (isPartial) {
        remainingUnitsToRevert -= takeUnits;
      }
    }

    return {
      modifiedCount,
      restoredUnits,
      expiredUnits: expiredUnitsTotal,
      restoredByYear,
      expiredByYear,
    };
  }

  async softDelete(
    id: Types.ObjectId | string,
    deletedBy: Types.ObjectId | null,
    session?: ClientSession,
  ): Promise<CompOffRecordLean | null> {
    const query = this.compOffModel.findOneAndUpdate(
      {
        _id: typeof id === 'string' ? new Types.ObjectId(id) : id,
        deletedAt: null,
      },
      {
        $set: {
          deletedAt: new Date(),
          deletedBy,
        },
      },
      { new: true, session },
    );
    return query.lean<CompOffRecordLean>().exec();
  }

  async countPendingByEmployees(
    employeeIds: Types.ObjectId[],
  ): Promise<number> {
    if (employeeIds.length === 0) {
      return 0;
    }
    return this.compOffModel
      .countDocuments({
        employeeId: { $in: employeeIds },
        status: CompOffStatus.PENDING,
        deletedAt: null,
      })
      .exec();
  }
}
