import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import {
  EmployeeTransferHistory,
  EmployeeTransferHistoryDocument,
} from '../schemas/employee-transfer-history.schema';

export interface EmployeeTransferHistoryLean extends EmployeeTransferHistory {
  _id: Types.ObjectId;
}

@Injectable()
export class EmployeeTransferHistoryRepository {
  constructor(
    @InjectModel(EmployeeTransferHistory.name)
    private readonly transferHistoryModel: Model<EmployeeTransferHistoryDocument>,
  ) {}

  async create(
    data: Omit<EmployeeTransferHistory, 'createdAt' | 'updatedAt'>,
    session?: ClientSession,
  ): Promise<EmployeeTransferHistoryLean> {
    const [created] = await this.transferHistoryModel.create(
      [data],
      session ? { session } : undefined,
    );
    return created.toObject();
  }

  async findByEmployeeId(
    employeeId: Types.ObjectId,
    limit = 50,
  ): Promise<EmployeeTransferHistoryLean[]> {
    return this.transferHistoryModel
      .find({ employeeId })
      .sort({ createdAt: -1 })
      .limit(Math.min(Math.max(limit, 1), 200))
      .lean<EmployeeTransferHistoryLean[]>()
      .exec();
  }
}
