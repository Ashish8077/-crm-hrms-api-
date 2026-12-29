import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types, ClientSession } from 'mongoose';
import { LeadRepository, LeadLean } from './repositories/lead.repository';
import {
  Company,
  CompanyDocumentType,
} from '../companies/schemas/company.schema';
import {
  Contact,
  ContactDocumentType,
} from '../contacts/schemas/contact.schema';
import { Deal, DealDocumentType } from '../deals/schemas/deal.schema';
import {
  DEFAULT_STAGE_PROBABILITIES,
  DealStage,
} from '../deals/constants/deal-stage.constant';
import { DealStatus } from '../deals/constants/deal-status.constant';
import {
  DEAL_HIGH_VALUE_APPROVAL_THRESHOLD,
  DEFAULT_CURRENCY,
  DEFAULT_PIPELINE,
  DEFAULT_STAGE_FORECAST_MAP,
  DealApprovalStatus,
  DealPriority,
  DealSource,
  ForecastCategory,
} from '../deals/constants/deal.constant';
import { DashboardCacheService } from '../dashboard/services/dashboard-cache.service';
import { DASHBOARD_DEALS_EPOCH_KEY } from '../dashboard/constants/dashboard-cache.constant';
import { CrmNotificationsService } from '../dashboard/services/crm-notifications.service';
import { NotificationCategory } from '../tasks/schemas/activity-notification.schema';
import { RedisService } from '../../common/redis/redis.service';
import { COMPANY_CACHE_KEYS } from '../companies/constants/company.constant';
import { CONTACT_CACHE_KEYS } from '../contacts/constants/contact.constant';
import { UserRepository } from '../users/repositories/user.repository';
import { UserStatus } from '../users/constants/user-status.constant';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant';
import { DataScopeService } from '../dashboard/services/data-scope.service';
import {
  DataScope,
  isCrmRecordInScope,
  isOwnerIdAllowedInScope,
  isUnrestrictedOrgScope,
} from '../dashboard/types/data-scope.types';
import { AuthorizationService } from '../authorization/authorization.service';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import type { AuthenticatedUser } from '../auth/types/auth-request.type';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { ClientMetadata } from '../../common/types/client-metadata.type';
import { PaginatedResult } from '../../common/pagination/types/pagination.types';
import { CreateLeadDto } from './dto/create-lead.dto';
import { UpdateLeadDto } from './dto/update-lead.dto';
import { ListLeadsQueryDto } from './dto/list-leads-query.dto';
import { BulkAssignLeadsDto } from './dto/bulk-assign-leads.dto';
import { CheckDuplicateDto } from './dto/check-duplicate.dto';
import { AddLeadNoteDto } from './dto/add-lead-note.dto';
import { CreateFollowUpDto } from './dto/create-follow-up.dto';
import { UpdateFollowUpDto } from './dto/update-follow-up.dto';
import { AddLeadDocumentDto } from './dto/add-lead-document.dto';
import { ImportLeadsDto } from './dto/import-leads.dto';
import { ConvertLeadDto } from './dto/convert-lead.dto';
import { LeadStatus } from './constants/lead-status.constant';
import { FollowUpStatus } from './constants/lead.constant';
import { LeadMapper, LeadResponse } from './mappers/lead.mapper';

export interface ConvertLeadResult {
  lead: LeadResponse;
  company: { id: string; name: string; created: boolean } | null;
  contact: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    created: boolean;
  } | null;
  deal: {
    id: string;
    title: string;
    stage: string;
    amount: number;
    currency: string;
    created: boolean;
  } | null;
}

export interface ImportLeadsResult {
  total: number;
  successful: number;
  failed: number;
  errors: Array<{ row: number; reason: string }>;
  created: LeadResponse[];
}

@Injectable()
export class LeadsService {
  constructor(
    private readonly leadRepository: LeadRepository,
    private readonly userRepository: UserRepository,
    private readonly auditLogsService: AuditLogsService,
    private readonly dataScopeService: DataScopeService,
    private readonly authorizationService: AuthorizationService,
    @InjectConnection() private readonly connection: Connection,
    @Optional()
    @InjectModel(Company.name)
    private readonly companyModel?: Model<CompanyDocumentType>,
    @Optional()
    @InjectModel(Contact.name)
    private readonly contactModel?: Model<ContactDocumentType>,
    @Optional()
    @InjectModel(Deal.name)
    private readonly dealModel?: Model<DealDocumentType>,
    @Optional()
    private readonly dashboardCacheService?: DashboardCacheService,
    @Optional()
    private readonly redisService?: RedisService,
    @Optional()
    private readonly crmNotificationsService?: CrmNotificationsService,
  ) {}

  private async bumpAnalyticsEpoch(): Promise<void> {
    try {
      if (this.dashboardCacheService) {
        await this.dashboardCacheService.bumpDealsEpoch();
        return;
      }
      if (typeof this.redisService?.incr === 'function') {
        await this.redisService.incr(DASHBOARD_DEALS_EPOCH_KEY);
      }
    } catch {
      // Fail-open cache epoch bump
    }
  }

  private async validateOwnerUser(
    ownerId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
    const user = await this.userRepository.findById(ownerId, session);
    if (!user) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Assigned owner user not found',
        HttpStatus.NOT_FOUND,
      );
    }
    if (user.status !== UserStatus.ACTIVE) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Assigned owner user is not active',
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  private isLeadWithinScope(lead: LeadLean, scope: DataScope): boolean {
    return isCrmRecordInScope(lead, scope);
  }

  private assertLeadAccess(lead: LeadLean, scope: DataScope): void {
    if (!this.isLeadWithinScope(lead, scope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You do not have access to this lead within your data scope',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private formatLeadLabel(lead: {
    firstName?: string | null;
    lastName?: string | null;
    companyName?: string | null;
    email?: string | null;
    phone?: string | null;
  }): string {
    const fullName = [lead.firstName, lead.lastName]
      .filter((part): part is string => Boolean(part && part.trim()))
      .map((part) => part.trim())
      .join(' ');
    if (fullName) return fullName;
    if (lead.companyName?.trim()) return lead.companyName.trim();
    if (lead.email?.trim()) return lead.email.trim();
    if (lead.phone?.trim()) return lead.phone.trim();
    return 'Untitled Lead';
  }

  private async assertTargetOwnerAuthorized(
    targetOwnerId: Types.ObjectId,
    scope: DataScope,
  ): Promise<void> {
    await this.validateOwnerUser(targetOwnerId);

    if (isUnrestrictedOrgScope(scope)) {
      return;
    }

    if (scope.ownerIds.length === 0) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'No active users available in your authorized scope',
        HttpStatus.FORBIDDEN,
      );
    }

    const isAllowed = isOwnerIdAllowedInScope(targetOwnerId, scope);

    if (!isAllowed) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Target user is outside of your authorized team or department scope',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private async resolveOwnerForCreateOrUpdate(
    requestedOwnerId: string | undefined,
    caller: AuthenticatedUser,
    scope: DataScope,
    isCreate: boolean,
  ): Promise<Types.ObjectId | null | undefined> {
    const callerIdStr = caller.userId.toString();

    if (requestedOwnerId === undefined) {
      if (isCreate && scope.scopeLevel === 'SELF') {
        return new Types.ObjectId(caller.userId);
      }
      return undefined;
    }

    const targetOwnerId = new Types.ObjectId(requestedOwnerId);
    const isAssigningToOther = targetOwnerId.toString() !== callerIdStr;

    if (isAssigningToOther) {
      const canAssign = await this.authorizationService.hasPermission(
        caller.roleIds,
        PermissionKeys.LEADS_ASSIGN,
      );
      if (!canAssign) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permission. Assigning leads to another user requires leads.assign',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    await this.assertTargetOwnerAuthorized(targetOwnerId, scope);
    return targetOwnerId;
  }

  async create(
    dto: CreateLeadDto,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<LeadResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const hasDuplicateLookupKey = Boolean(
      dto.email?.trim() || dto.phone?.trim(),
    );
    const duplicate = hasDuplicateLookupKey
      ? await this.leadRepository.checkDuplicate(
          dto.email ?? undefined,
          dto.phone ?? undefined,
        )
      : null;
    if (duplicate) {
      const canSeeDuplicate = this.isRecordAccessibleInScope(
        duplicate.ownerId,
        scope,
      );
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        'Lead with this email or phone number already exists',
        HttpStatus.CONFLICT,
        canSeeDuplicate
          ? {
              duplicateId: duplicate._id.toString(),
              email: duplicate.email,
              phone: duplicate.phone,
            }
          : undefined,
      );
    }

    const resolvedOwnerId = await this.resolveOwnerForCreateOrUpdate(
      dto.ownerId,
      caller,
      scope,
      true,
    );
    const normalizedDto: CreateLeadDto =
      resolvedOwnerId !== undefined
        ? {
            ...dto,
            ownerId: resolvedOwnerId ? resolvedOwnerId.toString() : undefined,
          }
        : dto;

    const session = await this.connection.startSession();
    let result: LeadLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const createData = LeadMapper.toCreateData(normalizedDto, actorId);
        if (dto.nextFollowUpDate) {
          createData.followUps = [
            {
              _id: new Types.ObjectId(),
              scheduledAt: dto.nextFollowUpDate,
              assignedTo: createData.ownerId ?? actorId,
              status: FollowUpStatus.PENDING,
              notes:
                dto.description?.trim() || 'Initial scheduled lead follow-up',
              createdBy: actorId,
            },
          ];
        }
        result = await this.leadRepository.create(createData, txSession);

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_CREATED,
            targetModel: AuditTargetModel.LEAD,
            targetId: result._id,
            actorId,
            details: {
              email: result.email,
              phone: result.phone,
              status: result.status,
              source: result.source,
              ownerId: result.ownerId?.toString() ?? null,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.bumpAnalyticsEpoch();
    if (result!.ownerId && !result!.ownerId.equals(actorId)) {
      const leadLabel = this.formatLeadLabel(result!);
      const contactDetail = result!.email || result!.phone;
      await this.crmNotificationsService?.notifyUserSafe({
        recipientUserId: result!.ownerId,
        actorUserId: actorId,
        category: NotificationCategory.LEAD_ASSIGNED,
        title: `Lead Assigned: ${leadLabel}`,
        message: contactDetail
          ? `A lead (${contactDetail}) has been assigned to you.`
          : 'A lead has been assigned to you.',
        entityType: 'Lead',
        entityId: result!._id,
      });
    }
    return LeadMapper.toResponse(result!);
  }

  async findById(
    id: Types.ObjectId,
    caller: AuthenticatedUser,
  ): Promise<LeadResponse> {
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);
    const lead = await this.leadRepository.findById(id);
    if (!lead) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(lead, scope);
    return LeadMapper.toResponse(lead, {
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async getAssignableOwners(caller: AuthenticatedUser) {
    return this.dataScopeService.resolveScopedAssigneeSummaries(caller);
  }

  async list(
    query: ListLeadsQueryDto,
    caller: AuthenticatedUser,
  ): Promise<PaginatedResult<LeadResponse>> {
    if (query.deletedOnly) {
      const canRestore = await this.authorizationService.hasPermission(
        caller.roleIds,
        PermissionKeys.LEADS_RESTORE,
      );
      if (!canRestore) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Viewing archived or deleted leads requires leads.restore permission.',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    const scope = await this.dataScopeService.resolveCallerDataScope(caller);
    const paginated = await this.leadRepository.findList(query, scope);
    return {
      data: paginated.data.map((lead) =>
        LeadMapper.toResponse(lead, {
          canViewFinancial: scope.canViewFinancial,
        }),
      ),
      meta: paginated.meta,
    };
  }

  async update(
    id: Types.ObjectId,
    dto: UpdateLeadDto,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<LeadResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.leadRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(existing, scope);

    const nextEmail =
      dto.email !== undefined
        ? dto.email?.trim().toLowerCase() || null
        : existing.email;
    const nextPhone =
      dto.phone !== undefined ? dto.phone?.trim() || null : existing.phone;
    const emailChanged =
      dto.email !== undefined && nextEmail !== (existing.email ?? null);
    const phoneChanged =
      dto.phone !== undefined && nextPhone !== (existing.phone ?? null);

    if ((emailChanged && nextEmail) || (phoneChanged && nextPhone)) {
      const duplicate = await this.leadRepository.checkDuplicate(
        nextEmail ?? undefined,
        nextPhone ?? undefined,
        id,
      );
      if (duplicate) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Lead with this email or phone number already exists',
          HttpStatus.CONFLICT,
        );
      }
    }

    if (
      dto.ownerId !== undefined &&
      dto.ownerId !== (existing.ownerId?.toString() ?? undefined)
    ) {
      await this.resolveOwnerForCreateOrUpdate(
        dto.ownerId,
        caller,
        scope,
        false,
      );
    }

    const session = await this.connection.startSession();
    let updated: LeadLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const updateData = LeadMapper.toUpdateData(dto, actorId);
        const res = await this.leadRepository.updateById(
          id,
          updateData,
          txSession,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Lead not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updated = res;

        const auditDetails = LeadMapper.toUpdateAuditDetails(existing, updated);

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_UPDATED,
            targetModel: AuditTargetModel.LEAD,
            targetId: id,
            actorId,
            details: { ...auditDetails, scopeLevel: scope.scopeLevel },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );

        if (dto.status && dto.status !== existing.status) {
          await this.auditLogsService.createAuditLog(
            {
              action: AuditAction.LEAD_STATUS_CHANGED,
              targetModel: AuditTargetModel.LEAD,
              targetId: id,
              actorId,
              details: {
                from: existing.status,
                to: dto.status,
                scopeLevel: scope.scopeLevel,
              },
              ipAddress: metadata.ipAddress,
              userAgent: metadata.userAgent,
            },
            txSession,
          );
        }

        if (dto.score !== undefined && dto.score !== existing.score) {
          await this.auditLogsService.createAuditLog(
            {
              action: AuditAction.LEAD_SCORE_CHANGED,
              targetModel: AuditTargetModel.LEAD,
              targetId: id,
              actorId,
              details: {
                from: existing.score,
                to: dto.score,
                scopeLevel: scope.scopeLevel,
              },
              ipAddress: metadata.ipAddress,
              userAgent: metadata.userAgent,
            },
            txSession,
          );
        }
      });
    } finally {
      await session.endSession();
    }

    await this.bumpAnalyticsEpoch();
    return LeadMapper.toResponse(updated!);
  }

  async updateStatus(
    id: Types.ObjectId,
    status: LeadStatus,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<LeadResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.leadRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(existing, scope);

    if (existing.status === status) {
      return LeadMapper.toResponse(existing);
    }

    const session = await this.connection.startSession();
    let updated: LeadLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const res = await this.leadRepository.updateById(
          id,
          { status, updatedBy: actorId },
          txSession,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Lead not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updated = res;

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_STATUS_CHANGED,
            targetModel: AuditTargetModel.LEAD,
            targetId: id,
            actorId,
            details: {
              from: existing.status,
              to: status,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.bumpAnalyticsEpoch();
    return LeadMapper.toResponse(updated!);
  }

  async updateScore(
    id: Types.ObjectId,
    score: number,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<LeadResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.leadRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(existing, scope);

    if (existing.score === score) {
      return LeadMapper.toResponse(existing);
    }

    const session = await this.connection.startSession();
    let updated: LeadLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const res = await this.leadRepository.updateById(
          id,
          { score, updatedBy: actorId },
          txSession,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Lead not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updated = res;

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_SCORE_CHANGED,
            targetModel: AuditTargetModel.LEAD,
            targetId: id,
            actorId,
            details: {
              from: existing.score,
              to: score,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.bumpAnalyticsEpoch();
    return LeadMapper.toResponse(updated!);
  }

  async assignOwner(
    id: Types.ObjectId,
    ownerId: Types.ObjectId,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<LeadResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.leadRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(existing, scope);
    await this.assertTargetOwnerAuthorized(ownerId, scope);

    const session = await this.connection.startSession();
    let updated: LeadLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const res = await this.leadRepository.updateById(
          id,
          { ownerId, updatedBy: actorId },
          txSession,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Lead not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updated = res;

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_ASSIGNED,
            targetModel: AuditTargetModel.LEAD,
            targetId: id,
            actorId,
            details: {
              previousOwnerId: existing.ownerId?.toString() ?? null,
              newOwnerId: ownerId.toString(),
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.bumpAnalyticsEpoch();
    const assignedLeadLabel = this.formatLeadLabel(existing);
    const assignedContactDetail = existing.email || existing.phone;
    await this.crmNotificationsService?.notifyUserSafe({
      recipientUserId: ownerId,
      actorUserId: actorId,
      category: NotificationCategory.LEAD_ASSIGNED,
      title: `Lead Assigned: ${assignedLeadLabel}`,
      message: assignedContactDetail
        ? `A lead (${assignedContactDetail}) has been assigned to you.`
        : `Lead (${assignedLeadLabel}) has been assigned to you.`,
      entityType: 'Lead',
      entityId: id,
    });
    return LeadMapper.toResponse(updated!);
  }

  async transferOwner(
    id: Types.ObjectId,
    newOwnerId: Types.ObjectId,
    reason: string | undefined,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<LeadResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.leadRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(existing, scope);
    await this.assertTargetOwnerAuthorized(newOwnerId, scope);

    const session = await this.connection.startSession();
    let updated: LeadLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const res = await this.leadRepository.updateById(
          id,
          { ownerId: newOwnerId, updatedBy: actorId },
          txSession,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Lead not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updated = res;

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_TRANSFERRED,
            targetModel: AuditTargetModel.LEAD,
            targetId: id,
            actorId,
            details: {
              previousOwnerId: existing.ownerId?.toString() ?? null,
              newOwnerId: newOwnerId.toString(),
              reason: reason ?? null,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.bumpAnalyticsEpoch();
    const transferredLeadLabel = this.formatLeadLabel(existing);
    const transferredContactDetail = existing.email || existing.phone;
    await this.crmNotificationsService?.notifyUserSafe({
      recipientUserId: newOwnerId,
      actorUserId: actorId,
      category: NotificationCategory.LEAD_TRANSFERRED,
      title: `Lead Transferred: ${transferredLeadLabel}`,
      message: reason
        ? `Transferred to you (${reason}).`
        : transferredContactDetail
          ? `Lead (${transferredContactDetail}) was transferred to you.`
          : `Lead (${transferredLeadLabel}) was transferred to you.`,
      entityType: 'Lead',
      entityId: id,
    });
    return LeadMapper.toResponse(updated!);
  }

  async bulkAssign(
    dto: BulkAssignLeadsDto,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<{ assignedCount: number; leadIds: string[] }> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const targetOwnerId = new Types.ObjectId(dto.ownerId);
    await this.assertTargetOwnerAuthorized(targetOwnerId, scope);

    const uniqueLeadIdStrs = Array.from(new Set(dto.leadIds));
    const leadObjectIds = uniqueLeadIdStrs.map((id) => new Types.ObjectId(id));

    const targetLeads = await this.leadRepository.findByIds(leadObjectIds);
    if (targetLeads.length !== leadObjectIds.length) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'One or more leads not found',
        HttpStatus.NOT_FOUND,
      );
    }

    for (const lead of targetLeads) {
      this.assertLeadAccess(lead, scope);
    }

    const session = await this.connection.startSession();
    let count = 0;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        count = await this.leadRepository.bulkAssign(
          leadObjectIds,
          targetOwnerId,
          actorId,
          txSession,
        );

        for (const lead of targetLeads) {
          await this.auditLogsService.createAuditLog(
            {
              action: AuditAction.LEAD_BULK_ASSIGNED,
              targetModel: AuditTargetModel.LEAD,
              targetId: lead._id,
              actorId,
              details: {
                previousOwnerId: lead.ownerId?.toString() ?? null,
                newOwnerId: targetOwnerId.toString(),
                totalInBatch: leadObjectIds.length,
                scopeLevel: scope.scopeLevel,
              },
              ipAddress: metadata.ipAddress,
              userAgent: metadata.userAgent,
            },
            txSession,
          );
        }
      });
    } finally {
      await session.endSession();
    }

    await this.bumpAnalyticsEpoch();
    if (count > 0) {
      await this.crmNotificationsService?.notifyUserSafe({
        recipientUserId: targetOwnerId,
        actorUserId: actorId,
        category: NotificationCategory.LEAD_ASSIGNED,
        title: `${count} Lead(s) Bulk Assigned`,
        message: `${count} lead(s) were assigned to you.`,
        entityType: 'Lead',
        entityId: leadObjectIds[0],
      });
    }
    return {
      assignedCount: count,
      leadIds: uniqueLeadIdStrs,
    };
  }

  async softDelete(
    id: Types.ObjectId,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<void> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.leadRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(existing, scope);

    const session = await this.connection.startSession();

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const deleted = await this.leadRepository.softDelete(
          id,
          actorId,
          txSession,
        );
        if (!deleted) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Lead not found',
            HttpStatus.NOT_FOUND,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_DELETED,
            targetModel: AuditTargetModel.LEAD,
            targetId: id,
            actorId,
            details: {
              email: existing.email,
              phone: existing.phone,
              ownerId: existing.ownerId?.toString() ?? null,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }
    await this.bumpAnalyticsEpoch();
  }

  async restore(
    id: Types.ObjectId,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<LeadResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const deletedLead = await this.leadRepository.findDeletedById(id);
    if (!deletedLead) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Deleted lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(deletedLead, scope);

    const existingDuplicate =
      deletedLead.email || deletedLead.phone
        ? await this.leadRepository.checkDuplicate(
            deletedLead.email ?? undefined,
            deletedLead.phone ?? undefined,
            id,
          )
        : null;
    if (existingDuplicate) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        'Cannot restore lead: an active lead already exists with the same email or phone',
        HttpStatus.CONFLICT,
      );
    }

    const session = await this.connection.startSession();
    let restored: LeadLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const res = await this.leadRepository.restore(id, actorId, txSession);
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Deleted lead not found',
            HttpStatus.NOT_FOUND,
          );
        }
        restored = res;

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_RESTORED,
            targetModel: AuditTargetModel.LEAD,
            targetId: id,
            actorId,
            details: {
              email: deletedLead.email,
              ownerId: deletedLead.ownerId?.toString() ?? null,
              restoredFromDeletedAt: deletedLead.deletedAt,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.bumpAnalyticsEpoch();
    return LeadMapper.toResponse(restored!);
  }

  async checkDuplicate(
    dto: CheckDuplicateDto,
    caller: AuthenticatedUser,
  ): Promise<{
    isDuplicate: boolean;
    duplicate?: LeadResponse | null;
    outsideScope?: boolean;
  }> {
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);
    const hasDuplicateLookupKey = Boolean(
      dto.email?.trim() || dto.phone?.trim(),
    );
    const duplicate = hasDuplicateLookupKey
      ? await this.leadRepository.checkDuplicate(
          dto.email ?? undefined,
          dto.phone ?? undefined,
        )
      : null;
    if (!duplicate) {
      return {
        isDuplicate: false,
        duplicate: null,
      };
    }

    // Never leak lead payload details belonging to another executive/team outside caller scope
    if (!this.isLeadWithinScope(duplicate, scope)) {
      return {
        isDuplicate: true,
        duplicate: null,
        outsideScope: true,
      };
    }

    return {
      isDuplicate: true,
      duplicate: LeadMapper.toResponse(duplicate),
    };
  }

  async addNote(
    id: Types.ObjectId,
    dto: AddLeadNoteDto,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<LeadResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.leadRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(existing, scope);

    const session = await this.connection.startSession();
    let updated: LeadLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const res = await this.leadRepository.addNote(
          id,
          {
            content: dto.content,
            createdBy: actorId,
          },
          txSession,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Lead not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updated = res;

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_NOTE_ADDED,
            targetModel: AuditTargetModel.LEAD,
            targetId: id,
            actorId,
            details: {
              contentSnippet: dto.content.slice(0, 100),
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    return LeadMapper.toResponse(updated!);
  }

  async deleteNote(
    leadId: Types.ObjectId,
    noteId: Types.ObjectId,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<LeadResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.leadRepository.findById(leadId);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(existing, scope);

    const targetNote = (existing.notes || []).find(
      (n) => n._id.toString() === noteId.toString() && !n.deletedAt,
    );
    if (!targetNote) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Note not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const session = await this.connection.startSession();
    let updated: LeadLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const res = await this.leadRepository.deleteNote(
          leadId,
          noteId,
          actorId,
          txSession,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Note not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updated = res;

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_NOTE_DELETED,
            targetModel: AuditTargetModel.LEAD,
            targetId: leadId,
            actorId,
            details: {
              noteId: noteId.toString(),
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    return LeadMapper.toResponse(updated!);
  }

  async addFollowUp(
    id: Types.ObjectId,
    dto: CreateFollowUpDto,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<LeadResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.leadRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(existing, scope);

    const assignedToUser = new Types.ObjectId(dto.assignedTo);
    await this.assertTargetOwnerAuthorized(assignedToUser, scope);

    const session = await this.connection.startSession();
    let updated: LeadLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const res = await this.leadRepository.addFollowUp(
          id,
          {
            scheduledAt: dto.scheduledAt,
            assignedTo: assignedToUser,
            status: dto.status,
            notes: dto.notes,
            createdBy: actorId,
          },
          txSession,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Lead not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updated = res;

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_FOLLOW_UP_ADDED,
            targetModel: AuditTargetModel.LEAD,
            targetId: id,
            actorId,
            details: {
              scheduledAt: dto.scheduledAt,
              assignedTo: dto.assignedTo,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    return LeadMapper.toResponse(updated!);
  }

  async updateFollowUp(
    leadId: Types.ObjectId,
    followUpId: Types.ObjectId,
    dto: UpdateFollowUpDto,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<LeadResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.leadRepository.findById(leadId);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(existing, scope);

    const targetFollowUp = (existing.followUps || []).find(
      (fu) => fu._id.toString() === followUpId.toString(),
    );
    if (!targetFollowUp) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Follow-up not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (dto.assignedTo) {
      await this.assertTargetOwnerAuthorized(
        new Types.ObjectId(dto.assignedTo),
        scope,
      );
    }

    const session = await this.connection.startSession();
    let updated: LeadLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const res = await this.leadRepository.updateFollowUp(
          leadId,
          followUpId,
          {
            ...(dto.scheduledAt && { scheduledAt: dto.scheduledAt }),
            ...(dto.assignedTo && {
              assignedTo: new Types.ObjectId(dto.assignedTo),
            }),
            ...(dto.status && { status: dto.status }),
            ...(dto.notes !== undefined && { notes: dto.notes }),
          },
          txSession,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Follow-up not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updated = res;

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_FOLLOW_UP_UPDATED,
            targetModel: AuditTargetModel.LEAD,
            targetId: leadId,
            actorId,
            details: {
              followUpId: followUpId.toString(),
              status: dto.status,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    return LeadMapper.toResponse(updated!);
  }

  async addDocument(
    id: Types.ObjectId,
    dto: AddLeadDocumentDto,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<LeadResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.leadRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(existing, scope);

    const session = await this.connection.startSession();
    let updated: LeadLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const res = await this.leadRepository.addDocument(
          id,
          {
            fileName: dto.fileName,
            fileUrl: dto.fileUrl,
            fileType: dto.fileType,
            fileSize: dto.fileSize,
            uploadedBy: actorId,
          },
          txSession,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Lead not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updated = res;

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_DOCUMENT_ADDED,
            targetModel: AuditTargetModel.LEAD,
            targetId: id,
            actorId,
            details: {
              fileName: dto.fileName,
              fileUrl: dto.fileUrl,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    return LeadMapper.toResponse(updated!);
  }

  async deleteDocument(
    leadId: Types.ObjectId,
    documentId: Types.ObjectId,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<LeadResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.leadRepository.findById(leadId);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(existing, scope);

    const targetDoc = (existing.documents || []).find(
      (d) => d._id.toString() === documentId.toString() && !d.deletedAt,
    );
    if (!targetDoc) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Document not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const session = await this.connection.startSession();
    let updated: LeadLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const res = await this.leadRepository.deleteDocument(
          leadId,
          documentId,
          actorId,
          txSession,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Document not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updated = res;

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.LEAD_DOCUMENT_DELETED,
            targetModel: AuditTargetModel.LEAD,
            targetId: leadId,
            actorId,
            details: {
              documentId: documentId.toString(),
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    return LeadMapper.toResponse(updated!);
  }

  async importLeads(
    dto: ImportLeadsDto,
    caller: AuthenticatedUser,
    metadata: ClientMetadata,
  ): Promise<ImportLeadsResult> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const canAssign = await this.authorizationService.hasPermission(
      caller.roleIds,
      PermissionKeys.LEADS_ASSIGN,
    );

    const result: ImportLeadsResult = {
      total: dto.leads.length,
      successful: 0,
      failed: 0,
      errors: [],
      created: [],
    };

    const seenEmails = new Set<string>();
    const seenPhones = new Set<string>();

    for (let i = 0; i < dto.leads.length; i++) {
      const rowNum = i + 1;
      const leadDto = dto.leads[i];

      try {
        const normEmail = leadDto.email?.trim().toLowerCase() || undefined;
        const normPhone = leadDto.phone?.trim() || undefined;

        if (normEmail && seenEmails.has(normEmail)) {
          throw new Error(`Duplicate email in import batch: ${normEmail}`);
        }
        if (normPhone && seenPhones.has(normPhone)) {
          throw new Error(`Duplicate phone in import batch: ${normPhone}`);
        }

        const existingDup =
          normEmail || normPhone
            ? await this.leadRepository.checkDuplicate(normEmail, normPhone)
            : null;
        if (existingDup) {
          throw new Error(`Lead already exists in database with email/phone`);
        }

        let effectiveLeadDto = leadDto;
        if (leadDto.ownerId) {
          const targetOwnerId = new Types.ObjectId(leadDto.ownerId);
          if (targetOwnerId.toString() !== actorId.toString() && !canAssign) {
            throw new Error(
              'Insufficient permission: assigning imported leads to other users requires leads.assign',
            );
          }
          await this.assertTargetOwnerAuthorized(targetOwnerId, scope);
        } else if (scope.scopeLevel === 'SELF') {
          effectiveLeadDto = {
            ...leadDto,
            ownerId: actorId.toString(),
          };
        }

        const createData = LeadMapper.toCreateData(effectiveLeadDto, actorId);
        const created = await this.leadRepository.create(createData);

        if (normEmail) seenEmails.add(normEmail);
        if (normPhone) seenPhones.add(normPhone);

        await this.auditLogsService.createAuditLog({
          action: AuditAction.LEAD_IMPORTED,
          targetModel: AuditTargetModel.LEAD,
          targetId: created._id,
          actorId,
          details: {
            batchRow: rowNum,
            email: created.email,
            ownerId: created.ownerId?.toString() ?? null,
            scopeLevel: scope.scopeLevel,
          },
          ipAddress: metadata.ipAddress,
          userAgent: metadata.userAgent,
        });

        result.successful++;
        result.created.push(LeadMapper.toResponse(created));
      } catch (err: unknown) {
        result.failed++;
        const errorMessage =
          err instanceof Error ? err.message : 'Validation or duplicate error';
        result.errors.push({
          row: rowNum,
          reason: errorMessage,
        });
      }
    }

    if (result.successful > 0) {
      await this.bumpAnalyticsEpoch();
    }
    return result;
  }

  async exportLeads(
    query: ListLeadsQueryDto,
    caller: AuthenticatedUser,
    metadata?: ClientMetadata,
  ): Promise<LeadResponse[]> {
    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const leads = await this.leadRepository.findForExport(query, scope);

    await this.auditLogsService.createAuditLog({
      action: AuditAction.LEAD_EXPORTED,
      targetModel: AuditTargetModel.LEAD,
      targetId: null,
      actorId,
      details: {
        exportedCount: leads.length,
        scopeLevel: scope.scopeLevel,
        statusFilter: query.status ?? null,
        sourceFilter: query.source ?? null,
      },
      ipAddress: metadata?.ipAddress ?? null,
      userAgent: metadata?.userAgent ?? null,
    });

    return leads.map((lead) =>
      LeadMapper.toResponse(lead, {
        canViewFinancial: scope.canViewFinancial,
      }),
    );
  }

  async getTimeline(
    id: Types.ObjectId,
    caller: AuthenticatedUser,
  ): Promise<Array<Record<string, unknown>>> {
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);
    const lead = await this.leadRepository.findById(id);
    if (!lead) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(lead, scope);

    const logs = await this.auditLogsService.findByTarget(
      AuditTargetModel.LEAD,
      id,
    );

    return logs.map((log) => {
      const record = log as unknown as {
        _id: Types.ObjectId;
        action: string;
        targetId?: Types.ObjectId | null;
        targetModel?: string | null;
        actorId?: Types.ObjectId | null;
        details?: Record<string, unknown>;
        createdAt?: Date;
      };
      return {
        id: record._id.toString(),
        action: record.action,
        targetId: record.targetId ? record.targetId.toString() : null,
        targetModel: record.targetModel,
        actorId: record.actorId ? record.actorId.toString() : null,
        details: record.details || {},
        createdAt: record.createdAt,
      };
    });
  }

  private isRecordAccessibleInScope(
    ownerId: Types.ObjectId | null | undefined,
    scope: DataScope,
  ): boolean {
    if (isUnrestrictedOrgScope(scope)) return true;
    if (scope.ownerIds.length === 0) return false;
    if (scope.scopeLevel === 'ORGANIZATION') {
      return true;
    }
    if (!ownerId) return false;
    return scope.ownerIds.some((id) => id.toString() === ownerId.toString());
  }

  private async ensureConversionPermission(
    caller: AuthenticatedUser,
    permissionKey: string,
    reason: string,
  ): Promise<void> {
    const allowed = await this.authorizationService.hasPermission(
      caller.roleIds,
      permissionKey,
    );
    if (!allowed) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Insufficient permission (${permissionKey}): ${reason}`,
        HttpStatus.FORBIDDEN,
      );
    }
  }

  async convertLead(
    id: Types.ObjectId,
    dto: ConvertLeadDto,
    caller: AuthenticatedUser,
    metadata?: ClientMetadata,
  ): Promise<ConvertLeadResult> {
    if (!this.companyModel || !this.contactModel || !this.dealModel) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Lead conversion dependencies are not configured',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    await this.ensureConversionPermission(
      caller,
      PermissionKeys.LEADS_EDIT,
      'Converting a lead requires leads.edit',
    );

    if (dto.createDeal === true) {
      await this.ensureConversionPermission(
        caller,
        PermissionKeys.DEALS_CREATE,
        'Creating a deal during conversion requires deals.create',
      );
    }

    const actorId = new Types.ObjectId(caller.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const lead = await this.leadRepository.findById(id);
    if (!lead) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertLeadAccess(lead, scope);

    if (lead.status === LeadStatus.WON) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        'Lead has already been converted',
        HttpStatus.CONFLICT,
      );
    }

    const companyMode = dto.companyMode ?? 'CREATE';
    const shouldCreateOrLinkContact =
      Boolean(dto.existingContactId) || dto.createContact !== false;
    const shouldCreateDeal = dto.createDeal === true;
    const resolvedOwnerId = lead.ownerId
      ? new Types.ObjectId(lead.ownerId.toString())
      : actorId;
    const now = new Date();

    const runConversionTx = async (
      session?: ClientSession,
    ): Promise<{
      updatedLead: LeadLean | null;
      companySummary: { id: string; name: string; created: boolean } | null;
      contactSummary: {
        id: string;
        firstName: string;
        lastName: string;
        email: string;
        created: boolean;
      } | null;
      dealSummary: {
        id: string;
        title: string;
        stage: string;
        amount: number;
        currency: string;
        created: boolean;
      } | null;
    }> => {
      const txOpts = session ? { session } : {};
      let resolvedCompanyId: Types.ObjectId | null = null;
      let companySummary: {
        id: string;
        name: string;
        created: boolean;
      } | null = null;

      if (companyMode === 'LINK') {
        if (!dto.existingCompanyId) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'existingCompanyId is required when companyMode is LINK',
            HttpStatus.BAD_REQUEST,
          );
        }
        const existingCompany = await this.companyModel!.findOne({
          _id: new Types.ObjectId(dto.existingCompanyId),
          deletedAt: null,
        })
          .session(session ?? null)
          .lean()
          .exec();
        if (!existingCompany) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Target company not found',
            HttpStatus.NOT_FOUND,
          );
        }
        if (!this.isRecordAccessibleInScope(existingCompany.ownerId, scope)) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Target company is outside your authorized data scope',
            HttpStatus.FORBIDDEN,
          );
        }
        resolvedCompanyId = existingCompany._id;
        companySummary = {
          id: existingCompany._id.toString(),
          name: existingCompany.name,
          created: false,
        };
      } else if (companyMode === 'CREATE') {
        const companyName =
          dto.companyName?.trim() ||
          lead.companyName?.trim() ||
          `${this.formatLeadLabel(lead)} Company`;
        const escapedName = companyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const normalizedDomain =
          dto.companyDomain?.trim().toLowerCase() || null;

        const duplicateCompany = await this.companyModel!.findOne({
          deletedAt: null,
          $or: [
            { name: new RegExp(`^${escapedName}$`, 'i') },
            ...(normalizedDomain ? [{ domain: normalizedDomain }] : []),
          ],
        })
          .session(session ?? null)
          .lean()
          .exec();

        if (duplicateCompany) {
          if (
            !this.isRecordAccessibleInScope(duplicateCompany.ownerId, scope)
          ) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              'A company with this name or domain already exists outside your authorized scope',
              HttpStatus.CONFLICT,
            );
          }
          resolvedCompanyId = duplicateCompany._id;
          companySummary = {
            id: duplicateCompany._id.toString(),
            name: duplicateCompany.name,
            created: false,
          };
        } else {
          await this.ensureConversionPermission(
            caller,
            PermissionKeys.COMPANIES_CREATE,
            'Creating a company during conversion requires companies.create',
          );
          const createdCompanies = await this.companyModel!.create(
            [
              {
                name: companyName,
                domain: normalizedDomain,
                ...(lead.industry ? { industry: lead.industry } : {}),
                email: lead.email ? lead.email.toLowerCase() : null,
                phone: lead.phone || null,
                ...(lead.address ? { address: lead.address } : {}),
                ownerId: resolvedOwnerId,
                createdBy: actorId,
                updatedBy: actorId,
              },
            ],
            txOpts,
          );
          const createdCompany = createdCompanies[0];
          resolvedCompanyId = createdCompany._id;
          companySummary = {
            id: createdCompany._id.toString(),
            name: createdCompany.name,
            created: true,
          };
        }
      }

      let resolvedContactId: Types.ObjectId | null = null;
      let contactSummary: {
        id: string;
        firstName: string;
        lastName: string;
        email: string;
        created: boolean;
      } | null = null;

      if (dto.existingContactId) {
        const existingContact = await this.contactModel!.findOne({
          _id: new Types.ObjectId(dto.existingContactId),
          deletedAt: null,
        })
          .session(session ?? null)
          .lean()
          .exec();
        if (!existingContact) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Target contact not found',
            HttpStatus.NOT_FOUND,
          );
        }
        if (!this.isRecordAccessibleInScope(existingContact.ownerId, scope)) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Target contact is outside your authorized data scope',
            HttpStatus.FORBIDDEN,
          );
        }
        await this.ensureConversionPermission(
          caller,
          PermissionKeys.CONTACTS_EDIT,
          'Updating an existing contact during conversion requires contacts.edit',
        );
        const contactPatch: Record<string, unknown> = { updatedBy: actorId };
        if (resolvedCompanyId && !existingContact.companyId) {
          contactPatch.companyId = resolvedCompanyId;
        }
        if (!existingContact.leadId) {
          contactPatch.leadId = lead._id;
        }
        await this.contactModel!.updateOne(
          { _id: existingContact._id },
          { $set: contactPatch },
          txOpts,
        ).exec();
        resolvedContactId = existingContact._id;
        contactSummary = {
          id: existingContact._id.toString(),
          firstName: existingContact.firstName,
          lastName: existingContact.lastName,
          email: existingContact.email,
          created: false,
        };
      } else if (shouldCreateOrLinkContact) {
        const contactFirstName = lead.firstName?.trim();
        const contactLastName = lead.lastName?.trim();
        const contactEmail = lead.email?.trim().toLowerCase();
        const contactPhone = lead.phone?.trim();
        if (
          !contactFirstName ||
          !contactLastName ||
          !contactEmail ||
          !contactPhone
        ) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'First name, last name, email, and phone are required on the lead to create a contact on conversion, or select an existing contact.',
            HttpStatus.BAD_REQUEST,
          );
        }
        const normalizedEmail = contactEmail;
        const duplicateContact = await this.contactModel!.findOne({
          deletedAt: null,
          $or: [{ email: normalizedEmail }, { phone: contactPhone }],
        })
          .session(session ?? null)
          .lean()
          .exec();

        if (duplicateContact) {
          if (
            !this.isRecordAccessibleInScope(duplicateContact.ownerId, scope)
          ) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              'A contact with this email or phone already exists outside your authorized scope',
              HttpStatus.CONFLICT,
            );
          }
          await this.ensureConversionPermission(
            caller,
            PermissionKeys.CONTACTS_EDIT,
            'Updating a matched contact during conversion requires contacts.edit',
          );
          const contactPatch: Record<string, unknown> = { updatedBy: actorId };
          if (resolvedCompanyId && !duplicateContact.companyId) {
            contactPatch.companyId = resolvedCompanyId;
          }
          if (!duplicateContact.leadId) {
            contactPatch.leadId = lead._id;
          }
          await this.contactModel!.updateOne(
            { _id: duplicateContact._id },
            { $set: contactPatch },
            txOpts,
          ).exec();
          resolvedContactId = duplicateContact._id;
          contactSummary = {
            id: duplicateContact._id.toString(),
            firstName: duplicateContact.firstName,
            lastName: duplicateContact.lastName,
            email: duplicateContact.email,
            created: false,
          };
        } else {
          await this.ensureConversionPermission(
            caller,
            PermissionKeys.CONTACTS_CREATE,
            'Creating a contact during conversion requires contacts.create',
          );
          let hasExistingPrimaryContact = false;
          if (
            resolvedCompanyId &&
            typeof this.contactModel?.findOne === 'function'
          ) {
            const existingPrimaryQuery = this.contactModel.findOne(
              {
                companyId: resolvedCompanyId,
                isPrimaryContact: true,
                deletedAt: null,
              },
              null,
              txOpts,
            );
            const queryObj = existingPrimaryQuery as unknown as {
              select?: (fields: string) => {
                lean: () => { exec: () => Promise<unknown> };
              };
            } | null;
            const existingPrimary =
              queryObj && typeof queryObj.select === 'function'
                ? await queryObj.select('_id').lean().exec()
                : await (existingPrimaryQuery as unknown as Promise<unknown>);
            hasExistingPrimaryContact = Boolean(existingPrimary);
          }

          const createdContacts = await this.contactModel!.create(
            [
              {
                firstName: contactFirstName,
                lastName: contactLastName,
                email: normalizedEmail,
                phone: contactPhone,
                jobTitle: lead.jobTitle ?? null,
                companyId: resolvedCompanyId,
                isPrimaryContact:
                  Boolean(resolvedCompanyId) && !hasExistingPrimaryContact,
                ...(lead.address ? { address: lead.address } : {}),
                ownerId: resolvedOwnerId,
                leadId: lead._id,
                tags: Array.isArray(lead.tags) ? lead.tags : [],
                createdBy: actorId,
                updatedBy: actorId,
              },
            ],
            txOpts,
          );
          const createdContact = createdContacts[0];
          resolvedContactId = createdContact._id;
          contactSummary = {
            id: createdContact._id.toString(),
            firstName: createdContact.firstName,
            lastName: createdContact.lastName,
            email: createdContact.email,
            created: true,
          };
        }
      }

      let resolvedDealId: Types.ObjectId | null = null;
      let dealSummary: {
        id: string;
        title: string;
        stage: string;
        amount: number;
        currency: string;
        created: boolean;
      } | null = null;

      if (shouldCreateDeal) {
        const dealTitle =
          dto.dealTitle?.trim() ||
          `${companySummary ? `${companySummary.name} - ` : ''}${this.formatLeadLabel(lead)} Opportunity`;
        const amount =
          dto.dealAmount !== undefined
            ? dto.dealAmount
            : (lead.estimatedValue ?? 0);
        const currency = (dto.currency || DEFAULT_CURRENCY).toUpperCase();
        const stage = dto.stage ?? DealStage.QUALIFIED;
        const probability = DEFAULT_STAGE_PROBABILITIES[stage] ?? 25;
        const forecastCategory =
          DEFAULT_STAGE_FORECAST_MAP[stage] ?? ForecastCategory.PIPELINE;
        const approvalStatus =
          amount >= DEAL_HIGH_VALUE_APPROVAL_THRESHOLD
            ? DealApprovalStatus.PENDING_APPROVAL
            : DealApprovalStatus.NOT_REQUIRED;

        const createdDeals = await this.dealModel!.create(
          [
            {
              title: dealTitle,
              description: lead.description ?? null,
              pipeline: DEFAULT_PIPELINE,
              stage,
              status: DealStatus.OPEN,
              amount,
              currency,
              probability,
              forecastCategory,
              expectedCloseDate: dto.expectedCloseDate
                ? new Date(dto.expectedCloseDate)
                : null,
              companyId: resolvedCompanyId,
              contactId: resolvedContactId,
              ownerId: resolvedOwnerId,
              leadId: lead._id,
              priority: dto.priority ?? DealPriority.MEDIUM,
              source: DealSource.LEAD_CONVERSION,
              nextStep: dto.nextStep?.trim() || null,
              lastStageChangedAt: now,
              approvalStatus,
              stageHistory: [
                {
                  previousStage: null,
                  newStage: stage,
                  previousProbability: null,
                  newProbability: probability,
                  changedBy: actorId,
                  changedAt: now,
                  reason: 'Created via lead conversion',
                },
              ],
              createdBy: actorId,
              updatedBy: actorId,
            },
          ],
          txOpts,
        );
        const createdDeal = createdDeals[0];
        resolvedDealId = createdDeal._id;
        dealSummary = {
          id: createdDeal._id.toString(),
          title: createdDeal.title,
          stage: createdDeal.stage,
          amount: createdDeal.amount,
          currency: createdDeal.currency,
          created: true,
        };
      }

      const updatedLead = await this.leadRepository.updateById(
        id,
        {
          status: LeadStatus.WON,
          convertedAt: now,
          convertedBy: actorId,
          convertedCompanyId: resolvedCompanyId,
          convertedContactId: resolvedContactId,
          convertedDealId: resolvedDealId,
          updatedBy: actorId,
        },
        session,
      );

      return {
        updatedLead,
        companySummary,
        contactSummary,
        dealSummary,
      };
    };

    let txResult: Awaited<ReturnType<typeof runConversionTx>>;
    if (typeof this.connection?.startSession === 'function') {
      const session = await this.connection.startSession();
      try {
        txResult = await session.withTransaction(async (txSession) =>
          runConversionTx(txSession),
        );
      } finally {
        await session.endSession();
      }
    } else {
      txResult = await runConversionTx();
    }

    if (!txResult.updatedLead) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Lead not found during conversion finalization',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      action: AuditAction.LEAD_CONVERTED,
      targetModel: AuditTargetModel.LEAD,
      targetId: id,
      actorId,
      details: {
        companyId: txResult.companySummary?.id ?? null,
        companyCreated: txResult.companySummary?.created ?? false,
        contactId: txResult.contactSummary?.id ?? null,
        contactCreated: txResult.contactSummary?.created ?? false,
        dealId: txResult.dealSummary?.id ?? null,
        dealCreated: txResult.dealSummary?.created ?? false,
      },
      ipAddress: metadata?.ipAddress ?? null,
      userAgent: metadata?.userAgent ?? null,
    });

    if (txResult.dealSummary) {
      await this.auditLogsService.createAuditLog({
        action: AuditAction.DEAL_CREATED,
        targetModel: AuditTargetModel.DEAL,
        targetId: new Types.ObjectId(txResult.dealSummary.id),
        actorId,
        details: {
          title: txResult.dealSummary.title,
          amount: txResult.dealSummary.amount,
          currency: txResult.dealSummary.currency,
          leadId: id.toString(),
          source: DealSource.LEAD_CONVERSION,
        },
        ipAddress: metadata?.ipAddress ?? null,
        userAgent: metadata?.userAgent ?? null,
      });
    }
    await this.bumpAnalyticsEpoch();

    if (typeof this.redisService?.del === 'function') {
      const cacheKeysToInvalidate: string[] = [];
      if (txResult.companySummary?.id) {
        cacheKeysToInvalidate.push(
          COMPANY_CACHE_KEYS.DETAIL(txResult.companySummary.id),
          COMPANY_CACHE_KEYS.CONTACTS(txResult.companySummary.id),
        );
      }
      if (txResult.contactSummary?.id) {
        cacheKeysToInvalidate.push(
          CONTACT_CACHE_KEYS.DETAIL(txResult.contactSummary.id),
        );
      }
      if (cacheKeysToInvalidate.length > 0) {
        await Promise.all(
          cacheKeysToInvalidate.map((key) => this.redisService!.del(key)),
        );
      }
    }

    return {
      lead: LeadMapper.toResponse(txResult.updatedLead, {
        canViewFinancial: scope.canViewFinancial,
      }),
      company: txResult.companySummary,
      contact: txResult.contactSummary,
      deal: txResult.dealSummary
        ? {
            ...txResult.dealSummary,
            amount: scope.canViewFinancial ? txResult.dealSummary.amount : 0,
          }
        : null,
    };
  }
}
