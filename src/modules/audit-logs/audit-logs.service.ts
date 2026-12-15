import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Response } from 'express';
import { Types, ClientSession, Connection } from 'mongoose';
import { AuditLogRepository } from './repositories/audit-log.repository';
import type { AuditLogDocument } from './schemas/audit-log.schema';
import { buildCsvDocument } from '../../common/utils/csv-export.util';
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

  constructor(
    private readonly auditLogRepository: AuditLogRepository,
    @Optional() @InjectConnection() private readonly connection?: Connection,
  ) {}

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

  private async resolveActorDirectory(
    logs: AuditLogDocument[],
  ): Promise<Map<string, { name: string | null; email: string | null }>> {
    const directory = new Map<
      string,
      { name: string | null; email: string | null }
    >();
    if (!this.connection || logs.length === 0) return directory;

    const actorIds: Types.ObjectId[] = [];
    const seen = new Set<string>();
    for (const log of logs) {
      if (log.actorId) {
        const idStr = log.actorId.toString();
        if (!seen.has(idStr) && Types.ObjectId.isValid(idStr)) {
          seen.add(idStr);
          actorIds.push(new Types.ObjectId(idStr));
        }
      }
    }
    if (actorIds.length === 0) return directory;

    try {
      const users = (await this.connection
        .collection('users')
        .find({ _id: { $in: actorIds } })
        .project({ firstName: 1, lastName: 1, email: 1 })
        .toArray()) as Array<{
        _id: Types.ObjectId;
        firstName?: string;
        lastName?: string;
        email?: string;
      }>;
      for (const u of users) {
        const fullName = `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim();
        directory.set(u._id.toString(), {
          name: fullName || null,
          email: u.email ?? null,
        });
      }
    } catch {
      // Fail-open actor enrichment
    }
    return directory;
  }

  private mapLogEntry(
    log: AuditLogDocument,
    actorDirectory?: Map<string, { name: string | null; email: string | null }>,
  ): {
    id: string;
    actorId: string | null;
    actorName: string | null;
    actorEmail: string | null;
    action: AuditAction;
    targetId: string | null;
    targetModel: AuditTargetModel | null;
    details: Record<string, unknown>;
    ipAddress: string | null;
    userAgent: string | null;
    email: string | null;
    reason: AuditLogFailureReason | null;
    createdAt: Date | null;
  } {
    const actorKey = log.actorId ? log.actorId.toString() : null;
    const actor = actorKey ? actorDirectory?.get(actorKey) : undefined;
    return {
      id: log._id.toString(),
      actorId: actorKey,
      actorName: actor?.name ?? null,
      actorEmail: actor?.email ?? null,
      action: log.action,
      targetId: log.targetId ? log.targetId.toString() : null,
      targetModel: log.targetModel ?? null,
      details: log.details ?? {},
      ipAddress: log.ipAddress ?? null,
      userAgent: log.userAgent ?? null,
      email: log.email ?? null,
      reason: log.reason ?? null,
      createdAt: (log as unknown as { createdAt?: Date }).createdAt ?? null,
    };
  }

  async listLogs(params: {
    targetModels?: string[];
    targetId?: Types.ObjectId;
    actorId?: Types.ObjectId;
    action?: string;
    page?: number;
    limit?: number;
  }) {
    const rawPage =
      typeof params.page === 'number' && Number.isFinite(params.page)
        ? Math.trunc(params.page)
        : 1;
    const rawLimit =
      typeof params.limit === 'number' && Number.isFinite(params.limit)
        ? Math.trunc(params.limit)
        : 30;
    const page = Math.max(1, rawPage);
    const limit = Math.min(100, Math.max(1, rawLimit));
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
    const actorDirectory = await this.resolveActorDirectory(logs);

    const totalPages = Math.ceil(total / limit) || 1;
    return {
      data: logs.map((log) => this.mapLogEntry(log, actorDirectory)),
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

  async exportLogsCsv(
    params: {
      targetModels?: string[];
      targetId?: Types.ObjectId;
      actorId?: Types.ObjectId;
      action?: string;
    },
    res: Response,
  ): Promise<void> {
    const logs = await this.auditLogRepository.findForExport(
      {
        targetModels: params.targetModels,
        targetId: params.targetId,
        actorId: params.actorId,
        action: params.action,
      },
      5000,
    );
    const actorDirectory = await this.resolveActorDirectory(logs);

    const headers = [
      { key: 'id', label: 'Log ID' },
      { key: 'createdAt', label: 'Timestamp' },
      { key: 'action', label: 'Action' },
      { key: 'targetModel', label: 'Target Model' },
      { key: 'targetId', label: 'Target ID' },
      { key: 'actorId', label: 'Actor ID' },
      { key: 'actorName', label: 'Actor Name' },
      { key: 'actorEmail', label: 'Actor Email' },
      { key: 'email', label: 'Event Email' },
      { key: 'reason', label: 'Reason' },
      { key: 'ipAddress', label: 'IP Address' },
      { key: 'userAgent', label: 'User Agent' },
      { key: 'details', label: 'Details (JSON)' },
    ];

    const rows = logs.map((log) => {
      const mapped = this.mapLogEntry(log, actorDirectory);
      return {
        id: mapped.id,
        createdAt: mapped.createdAt,
        action: mapped.action,
        targetModel: mapped.targetModel ?? '',
        targetId: mapped.targetId ?? '',
        actorId: mapped.actorId ?? '',
        actorName: mapped.actorName ?? '',
        actorEmail: mapped.actorEmail ?? '',
        email: mapped.email ?? '',
        reason: mapped.reason ?? '',
        ipAddress: mapped.ipAddress ?? '',
        userAgent: mapped.userAgent ?? '',
        details: JSON.stringify(mapped.details ?? {}),
      };
    });

    const csv = buildCsvDocument(headers, rows);
    const filename = `audit-logs-export-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Row-Count', rows.length.toString());
    res.send(csv);
  }
}
