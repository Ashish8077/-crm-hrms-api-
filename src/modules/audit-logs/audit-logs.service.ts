import { Injectable, Logger } from '@nestjs/common';
import { Types, ClientSession } from 'mongoose';
import { AuditLogRepository } from './repositories/audit-log.repository';
import {
  AuditAction,
  AuditLogFailureReason,
  AuditTargetModel,
} from './constants/audit-log.constant';

export interface CreateAuditLogParams {
  actorId: Types.ObjectId | null;
  action: AuditAction;
  targetId: Types.ObjectId | null;
  targetModel: AuditTargetModel | null;
  details?: Record<string, unknown>;
  ipAddress: string | null;
  userAgent: string | null;
  email?: string | null;
  reason?: AuditLogFailureReason | null;
}

@Injectable()
export class AuditLogsService {
  private readonly logger = new Logger(AuditLogsService.name);

  constructor(private readonly auditLogRepository: AuditLogRepository) {}

  /**
   * Fire-and-forget logging. In a real system, you might offload this to a queue.
   * If a session is provided, it participates in the transaction and must be awaited.
   */
  async createAuditLog(
    data: CreateAuditLogParams,
    session?: ClientSession,
  ): Promise<void> {
    try {
      await this.auditLogRepository.create(data, session);
    } catch (error) {
      this.logger.error(
        `Failed to create audit log: ${(error as Error).message}`,
        (error as Error).stack,
      );
      if (session) {
        throw error;
      }
    }
  }

  async createAuditLogsBulk(
    items: CreateAuditLogParams[],
    session?: ClientSession,
  ): Promise<void> {
    if (items.length === 0) return;
    try {
      await this.auditLogRepository.createMany(items, session);
    } catch (error) {
      this.logger.error(
        `Failed to create audit logs batch: ${(error as Error).message}`,
        (error as Error).stack,
      );
      if (session) {
        throw error;
      }
    }
  }

  async recordLoginSuccess(
    userId: Types.ObjectId,
    email: string,
    ipAddress: string | null,
    userAgent: string | null,
  ): Promise<void> {
    await this.createAuditLog({
      actorId: userId,
      action: AuditAction.LOGIN_SUCCESS,
      targetId: userId,
      targetModel: AuditTargetModel.USER,
      email,
      ipAddress,
      userAgent,
    });
  }

  async recordLoginFailure(
    email: string,
    reason: AuditLogFailureReason,
    ipAddress: string | null,
    userAgent: string | null,
    userId?: Types.ObjectId | null,
  ): Promise<void> {
    await this.createAuditLog({
      actorId: userId ?? null,
      action: AuditAction.LOGIN_FAILURE,
      targetId: userId ?? null,
      targetModel: userId ? AuditTargetModel.USER : null,
      email,
      reason,
      ipAddress,
      userAgent,
    });
  }

  async recordRefreshSuccess(
    userId: Types.ObjectId,
    email: string,
    ipAddress: string | null,
    userAgent: string | null,
  ): Promise<void> {
    await this.createAuditLog({
      actorId: userId,
      action: AuditAction.REFRESH_SUCCESS,
      targetId: userId,
      targetModel: AuditTargetModel.USER,
      email,
      ipAddress,
      userAgent,
    });
  }

  async recordRefreshFailure(
    reason: AuditLogFailureReason,
    ipAddress: string | null,
    userAgent: string | null,
    userId?: Types.ObjectId | null,
  ): Promise<void> {
    await this.createAuditLog({
      actorId: userId ?? null,
      action: AuditAction.REFRESH_FAILURE,
      targetId: userId ?? null,
      targetModel: userId ? AuditTargetModel.USER : null,
      reason,
      ipAddress,
      userAgent,
    });
  }

  async recordLogoutSuccess(
    userId: Types.ObjectId,
    email: string,
    ipAddress: string | null,
    userAgent: string | null,
  ): Promise<void> {
    await this.createAuditLog({
      actorId: userId,
      action: AuditAction.LOGOUT_SUCCESS,
      targetId: userId,
      targetModel: AuditTargetModel.USER,
      email,
      ipAddress,
      userAgent,
    });
  }

  async findByTarget(
    targetModel: AuditTargetModel,
    targetId: Types.ObjectId,
    limit = 100,
  ) {
    return this.auditLogRepository.findByTarget(targetModel, targetId, limit);
  }

  async listLogs(params: {
    targetModels?: string[];
    targetId?: Types.ObjectId;
    actorId?: Types.ObjectId;
    action?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(100, Math.max(1, params.limit ?? 30));
    const skip = (page - 1) * limit;

    const { logs, total } = await this.auditLogRepository.findPaginated(
      {
        targetModels: params.targetModels,
        targetId: params.targetId,
        actorId: params.actorId,
        action: params.action,
      },
      skip,
      limit,
    );

    const totalPages = Math.ceil(total / limit) || 1;
    return {
      data: logs.map((log) => ({
        id: log._id.toString(),
        actorId: log.actorId ? log.actorId.toString() : null,
        action: log.action,
        targetId: log.targetId ? log.targetId.toString() : null,
        targetModel: log.targetModel ?? null,
        details: log.details ?? {},
        ipAddress: log.ipAddress ?? null,
        createdAt: (log as unknown as { createdAt?: Date }).createdAt ?? null,
      })),
      meta: {
        total,
        page,
        limit,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
    };
  }
}
