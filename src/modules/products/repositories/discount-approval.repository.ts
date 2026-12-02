import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  DiscountApproval,
  DiscountApprovalDocument,
  DiscountApprovalLean,
  DiscountApprovalRequestStatus,
} from '../schemas/discount-approval.schema';

@Injectable()
export class DiscountApprovalRepository {
  constructor(
    @InjectModel(DiscountApproval.name)
    private readonly approvalModel: Model<DiscountApprovalDocument>,
  ) {}

  async create(data: Partial<DiscountApproval>): Promise<DiscountApprovalLean> {
    const docs = await this.approvalModel.create([data]);
    return docs[0].toObject();
  }

  async findById(id: Types.ObjectId): Promise<DiscountApprovalLean | null> {
    return this.approvalModel.findById(id).lean<DiscountApprovalLean>().exec();
  }

  async findDuplicatePending(
    productId: Types.ObjectId,
    requestedBy: Types.ObjectId,
    dealId?: Types.ObjectId | null,
    quotationId?: Types.ObjectId | null,
  ): Promise<DiscountApprovalLean | null> {
    const filter: Record<string, unknown> = {
      productId,
      requestedBy,
      status: {
        $in: [
          DiscountApprovalRequestStatus.PENDING,
          DiscountApprovalRequestStatus.ESCALATED,
        ],
      },
      expiresAt: { $gt: new Date() },
    };
    if (dealId) filter.dealId = dealId;
    if (quotationId) filter.quotationId = quotationId;
    return this.approvalModel
      .findOne(filter)
      .lean<DiscountApprovalLean>()
      .exec();
  }

  async markExpiredPending(): Promise<void> {
    await this.approvalModel
      .updateMany(
        {
          status: {
            $in: [
              DiscountApprovalRequestStatus.PENDING,
              DiscountApprovalRequestStatus.ESCALATED,
            ],
          },
          expiresAt: { $lte: new Date() },
        },
        {
          $set: { status: DiscountApprovalRequestStatus.EXPIRED },
        },
      )
      .exec();
  }

  async findAll(
    filter: Record<string, unknown>,
    skip: number,
    limit: number,
  ): Promise<DiscountApprovalLean[]> {
    return this.approvalModel
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean<DiscountApprovalLean[]>()
      .exec();
  }

  async count(filter: Record<string, unknown>): Promise<number> {
    return this.approvalModel.countDocuments(filter).exec();
  }

  async updateById(
    id: Types.ObjectId,
    update: Record<string, unknown>,
  ): Promise<DiscountApprovalLean | null> {
    return this.approvalModel
      .findByIdAndUpdate(id, update, { new: true })
      .lean<DiscountApprovalLean>()
      .exec();
  }
}
