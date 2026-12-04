import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, ClientSession } from 'mongoose';
import {
  InvitationToken,
  InvitationTokenDocument,
} from '../schemas/invitation-token.schema';
import { InvitationTokenStatus } from '../constants/onboarding.constant';

@Injectable()
export class InvitationTokenRepository implements OnModuleInit {
  private readonly logger = new Logger(InvitationTokenRepository.name);

  constructor(
    @InjectModel(InvitationToken.name)
    private readonly invitationTokenModel: Model<InvitationTokenDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.ensureIndexes();
  }

  /**
   * Explicitly ensures required schema indexes (including uq_invitation_tokens_pending_employee)
   * are created in MongoDB on application startup without modifying existing records or dropping unrelated indexes.
   */
  async ensureIndexes(): Promise<void> {
    try {
      if (typeof this.invitationTokenModel?.createIndexes === 'function') {
        await this.invitationTokenModel.createIndexes();
        this.logger.log(
          'InvitationToken indexes verified/created successfully.',
        );
      }
    } catch (error) {
      this.logger.error(
        `Failed to ensure InvitationToken indexes: ${(error as Error).message}`,
      );
      throw error;
    }
  }

  async create(
    data: Partial<InvitationToken>,
    session?: ClientSession,
  ): Promise<InvitationTokenDocument> {
    const doc = new this.invitationTokenModel(data);
    return doc.save({ session });
  }

  /**
   * Finds an active pending token for an employee where status is PENDING and expiresAt > now.
   */
  async findActivePendingByEmployeeId(
    employeeId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<InvitationTokenDocument | null> {
    const query = this.invitationTokenModel.findOne({
      employeeId,
      status: InvitationTokenStatus.PENDING,
      expiresAt: { $gt: new Date() },
    });
    if (session) {
      query.session(session);
    }
    return query.exec();
  }

  /**
   * Revokes any pending invitation tokens for an employee.
   */
  async revokePendingTokens(
    employeeId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<number> {
    const query = this.invitationTokenModel.updateMany(
      {
        employeeId,
        status: InvitationTokenStatus.PENDING,
      },
      {
        $set: { status: InvitationTokenStatus.REVOKED },
      },
    );
    if (session) {
      query.session(session);
    }
    const result = await query.exec();
    return result.modifiedCount;
  }

  /**
   * Updates any expired pending tokens for the employee to EXPIRED status.
   */
  async expireOldPendingTokens(
    employeeId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<number> {
    const query = this.invitationTokenModel.updateMany(
      {
        employeeId,
        status: InvitationTokenStatus.PENDING,
        expiresAt: { $lte: new Date() },
      },
      {
        $set: { status: InvitationTokenStatus.EXPIRED },
      },
    );
    if (session) {
      query.session(session);
    }
    const result = await query.exec();
    return result.modifiedCount;
  }

  /**
   * Finds an invitation token by its SHA-256 hash.
   * Explicitly selects tokenHash if needed.
   */
  async findByTokenHash(
    tokenHash: string,
    session?: ClientSession,
  ): Promise<InvitationTokenDocument | null> {
    const query = this.invitationTokenModel
      .findOne({ tokenHash })
      .select('+tokenHash');
    if (session) {
      query.session(session);
    }
    return query.exec();
  }

  /**
   * Atomically marks an invitation token as ACCEPTED only if it is currently PENDING.
   * Returns null if token was already accepted, revoked, expired, or concurrently modified.
   */
  async markAccepted(
    tokenId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<InvitationTokenDocument | null> {
    const query = this.invitationTokenModel.findOneAndUpdate(
      {
        _id: tokenId,
        status: InvitationTokenStatus.PENDING,
      },
      {
        $set: {
          status: InvitationTokenStatus.ACCEPTED,
          acceptedAt: new Date(),
        },
      },
      { new: true },
    );
    if (session) {
      query.session(session);
    }
    return query.exec();
  }

  /**
   * Finds the most recent invitation token for an employee.
   */
  async findLatestByEmployeeId(
    employeeId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<InvitationTokenDocument | null> {
    const query = this.invitationTokenModel
      .findOne({ employeeId })
      .sort({ createdAt: -1 });
    if (session) {
      query.session(session);
    }
    return query.exec();
  }
}
