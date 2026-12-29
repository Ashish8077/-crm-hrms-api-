import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import type { Response } from 'express';
import { DealRepository, DealLean } from './repositories/deal.repository';
import { DealMapper, DealResponse } from './mappers/deal.mapper';
import { CompanyRepository } from '../companies/repositories/company.repository';
import { ContactRepository } from '../contacts/repositories/contact.repository';
import { UserRepository } from '../users/repositories/user.repository';
import { RoleRepository } from '../roles/repositories/role.repository';
import { SystemRole } from '../roles/constants/role.constant';
import { UserStatus } from '../users/constants/user-status.constant';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant';
import { RedisService } from '../../common/redis/redis.service';
import {
  CrmActivityRepository,
  CrmActivityLean,
} from '../../common/repositories/crm-activity.repository';
import {
  ActivityEntityType,
  CrmActivity,
} from '../../common/schemas/crm-activity.schema';
import { StorageService } from '../storage/storage.service';
import {
  FailedStorageOperation,
  FailedStorageOperationDocument,
  FailedStorageStatus,
  StorageOperationType,
} from '../storage/schemas/failed-storage-operation.schema';
import { DataScopeService } from '../dashboard/services/data-scope.service';
import {
  DataScope,
  buildCrmRecordScopeCondition,
  isCrmRecordInScope,
  isOwnerIdAllowedInScope,
  isUnrestrictedOrgScope,
} from '../dashboard/types/data-scope.types';
import { isEntityWithinDataScope } from '../dashboard/services/hierarchy-scope.helper';
import { DashboardCacheService } from '../dashboard/services/dashboard-cache.service';
import { CrmNotificationsService } from '../dashboard/services/crm-notifications.service';
import { NotificationCategory } from '../tasks/schemas/activity-notification.schema';
import { TaskAutomationService } from '../tasks/services/task-automation.service';
import { AuthorizationService } from '../authorization/authorization.service';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import type { AuthenticatedUser } from '../auth/types/auth-request.type';
import {
  Quotation,
  QuotationDocument,
} from '../quotations/schemas/quotation.schema';
import {
  Task,
  TaskDocument,
  TaskRelatedEntityType,
} from '../tasks/schemas/task.schema';
import { Lead, LeadDocumentType } from '../leads/schemas/lead.schema';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { ClientMetadata } from '../../common/types/client-metadata.type';
import { PaginatedResult } from '../../common/pagination/types/pagination.types';
import { PaginationQueryDto } from '../../common/pagination/dto/pagination-query.dto';
import { getChangedFields } from '../../common/utils/change-detection.util';
import { buildCsvDocument } from '../../common/utils/csv-export.util';
import {
  DEFAULT_CURRENCY,
  DEFAULT_PIPELINE,
  DEFAULT_STAGE_FORECAST_MAP,
  DEAL_APPROVAL_LIMITS,
  DEAL_CACHE_KEYS,
  DEAL_HIGH_VALUE_APPROVAL_THRESHOLD,
  DEAL_MAX_DOCUMENTS,
  DEAL_MAX_NOTES,
  DealApprovalStatus,
  DealSource,
  ForecastCategory,
  fromMinorUnits,
  toMinorUnits,
} from './constants/deal.constant';
import {
  DEFAULT_STAGE_PROBABILITIES,
  DealStage,
  OPEN_STAGES,
  STAGE_STATUS_MAP,
} from './constants/deal-stage.constant';
import { DealStatus } from './constants/deal-status.constant';
import { CreateDealDto } from './dto/create-deal.dto';
import { UpdateDealDto } from './dto/update-deal.dto';
import { ListDealsQueryDto } from './dto/list-deals-query.dto';
import { AssignDealDto } from './dto/assign-deal.dto';
import { ChangeDealStageDto } from './dto/change-deal-stage.dto';
import { CloseDealDto } from './dto/close-deal.dto';
import { ReopenDealDto } from './dto/reopen-deal.dto';
import { BulkAssignDealsDto } from './dto/bulk-assign-deals.dto';
import { AddDealNoteDto } from './dto/add-deal-note.dto';
import { LogDealActivityDto } from './dto/log-deal-activity.dto';
import { UpdateDealActivityDto } from './dto/update-deal-activity.dto';
import { ForecastQueryDto } from './dto/forecast-query.dto';
import { ApproveDealDto, DealApprovalDecision } from './dto/approve-deal.dto';
import { UploadDealDocumentDto } from './dto/upload-deal-document.dto';
import {
  assertValidCrmUploadFile,
  CRM_DOCUMENT_MAX_BYTES,
  CRM_DOCUMENT_MIME_TYPES,
} from '../../common/utils/crm-document-upload.util';

export interface DealRelatedSummary {
  company: {
    id: string;
    name: string;
    domain?: string | null;
    industry?: string | null;
    phone?: string | null;
    email?: string | null;
  } | null;
  contact: {
    id: string;
    firstName: string;
    lastName: string;
    email?: string;
    phone?: string;
    jobTitle?: string | null;
  } | null;
  lead: {
    id: string;
    firstName?: string | null;
    lastName?: string | null;
    email?: string | null;
    phone?: string | null;
    status: string;
    source: string;
  } | null;
  quotations: Array<{
    id: string;
    quoteNumber: string;
    revisionNumber: number;
    title?: string | null;
    status: string;
    approvalStatus: string;
    grandTotal: number | null;
    currency: string;
    expiryDate: Date;
    createdAt?: Date;
  }>;
  tasks: Array<{
    id: string;
    title: string;
    status: string;
    priority: string;
    dueDate: Date;
    assignedTo: string;
    createdAt?: Date;
  }>;
  financialDataHidden: boolean;
}

@Injectable()
export class DealsService {
  private readonly logger = new Logger(DealsService.name);

  constructor(
    private readonly dealRepository: DealRepository,
    private readonly companyRepository: CompanyRepository,
    private readonly contactRepository: ContactRepository,
    private readonly userRepository: UserRepository,
    private readonly roleRepository: RoleRepository,
    private readonly auditLogsService: AuditLogsService,
    private readonly redisService: RedisService,
    private readonly crmActivityRepository: CrmActivityRepository,
    @InjectConnection() private readonly connection: Connection,
    @Optional() private readonly dataScopeService?: DataScopeService,
    @Optional() private readonly authorizationService?: AuthorizationService,
    @Optional() private readonly dashboardCacheService?: DashboardCacheService,
    @Optional() private readonly storageService?: StorageService,
    @Optional()
    @InjectModel(Quotation.name)
    private readonly quotationModel?: Model<QuotationDocument>,
    @Optional()
    @InjectModel(Task.name)
    private readonly taskModel?: Model<TaskDocument>,
    @Optional()
    @InjectModel(Lead.name)
    private readonly leadModel?: Model<LeadDocumentType>,
    @Optional()
    @InjectModel(FailedStorageOperation.name)
    private readonly failedStorageModel?: Model<FailedStorageOperationDocument>,
    @Optional()
    @Inject(forwardRef(() => TaskAutomationService))
    private readonly taskAutomationService?: TaskAutomationService,
    @Optional()
    private readonly crmNotificationsService?: CrmNotificationsService,
  ) {}

  private async normalizeCaller(
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
  ): Promise<{ actorId: Types.ObjectId; caller: AuthenticatedUser }> {
    if (
      actorOrCaller instanceof Types.ObjectId ||
      typeof actorOrCaller === 'string'
    ) {
      const actorId = new Types.ObjectId(actorOrCaller);
      const user = await this.userRepository.findById(actorId);
      return {
        actorId,
        caller: {
          userId: actorId,
          roleIds: user?.roleIds ?? [],
          sessionId: new Types.ObjectId(),
        },
      };
    }

    const actorId = new Types.ObjectId(actorOrCaller.userId);
    if (!actorOrCaller.roleIds || actorOrCaller.roleIds.length === 0) {
      const user = await this.userRepository.findById(actorId);
      return {
        actorId,
        caller: {
          ...actorOrCaller,
          userId: actorId,
          roleIds: user?.roleIds ?? [],
        },
      };
    }

    return {
      actorId,
      caller: {
        ...actorOrCaller,
        userId: actorId,
      },
    };
  }

  private async isUserAdmin(userId: Types.ObjectId): Promise<boolean> {
    const user = await this.userRepository.findById(userId);
    if (!user || !user.roleIds?.length) return false;
    const activeRoles = await this.roleRepository.findActiveByIds(user.roleIds);
    return activeRoles.some(
      (r) =>
        r.key === (SystemRole.SUPER_ADMIN as string) ||
        r.key === (SystemRole.ADMIN as string),
    );
  }

  private async resolveScope(
    caller: AuthenticatedUser,
    actorId: Types.ObjectId,
  ): Promise<{ scope: DataScope; usesRealScope: boolean }> {
    if (this.dataScopeService) {
      const scope = await this.dataScopeService.resolveCallerDataScope(caller);
      return { scope, usesRealScope: true };
    }

    // Only possible in isolated unit tests that do not mount DataScopeService
    const isAdmin = await this.isUserAdmin(actorId);
    return {
      scope: {
        scopeLevel: isAdmin ? 'ORGANIZATION' : 'SELF',
        ownerIds: [actorId],
        callerUserId: actorId,
        canViewFinancial: true,
        canAccessHRData: isAdmin,
      },
      usesRealScope: false,
    };
  }

  private isDealWithinScope(
    deal: {
      ownerId?: Types.ObjectId | string | null;
      createdBy?: Types.ObjectId | string | null;
    },
    scope: DataScope,
    usesRealScope = true,
  ): boolean {
    if (!usesRealScope && scope.scopeLevel === 'ORGANIZATION') {
      return true;
    }

    return isCrmRecordInScope(deal, scope);
  }

  private async verifyDealAccess(
    dealId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    session?: ClientSession,
  ): Promise<{
    deal: DealLean;
    actorId: Types.ObjectId;
    caller: AuthenticatedUser;
    scope: DataScope;
    usesRealScope: boolean;
  }> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const { scope, usesRealScope } = await this.resolveScope(caller, actorId);

    const deal = await this.dealRepository.findById(dealId, session);
    if (!deal) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Deal not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!this.isDealWithinScope(deal, scope, usesRealScope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You do not have access to this deal',
        HttpStatus.FORBIDDEN,
      );
    }

    return { deal, actorId, caller, scope, usesRealScope };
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

  private async assertTargetOwnerAuthorized(
    targetOwnerId: Types.ObjectId,
    scope: DataScope,
    usesRealScope: boolean,
  ): Promise<void> {
    await this.validateOwnerUser(targetOwnerId);

    if (
      isUnrestrictedOrgScope(scope) ||
      (!usesRealScope && scope.scopeLevel === 'ORGANIZATION')
    ) {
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

  private async resolveOwnerForCreate(
    requestedOwnerId: string | undefined,
    actorId: Types.ObjectId,
    caller: AuthenticatedUser,
    scope: DataScope,
    usesRealScope: boolean,
  ): Promise<Types.ObjectId> {
    if (!requestedOwnerId) {
      return actorId;
    }

    const targetOwnerId = new Types.ObjectId(requestedOwnerId);
    if (!targetOwnerId.equals(actorId)) {
      if (this.authorizationService) {
        const canAssign = await this.authorizationService.hasPermission(
          caller.roleIds,
          PermissionKeys.DEALS_ASSIGN,
        );
        if (!canAssign) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permission. Assigning deals to another user requires deals.assign',
            HttpStatus.FORBIDDEN,
          );
        }
      } else {
        const isAdmin = await this.isUserAdmin(actorId);
        if (!isAdmin) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Insufficient permission to assign deals to another user',
            HttpStatus.FORBIDDEN,
          );
        }
      }
      await this.assertTargetOwnerAuthorized(
        targetOwnerId,
        scope,
        usesRealScope,
      );
    } else {
      await this.validateOwnerUser(targetOwnerId);
    }

    return targetOwnerId;
  }

  private async validateCompany(
    companyId: Types.ObjectId,
    scope: DataScope,
    session?: ClientSession,
  ): Promise<void> {
    const company = await this.companyRepository.findById(companyId, session);
    if (!company) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Associated company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    if (!isEntityWithinDataScope(company, scope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Associated company is outside your authorized scope',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private async validateContact(
    contactId: Types.ObjectId,
    expectedCompanyId: Types.ObjectId | null | undefined,
    scope: DataScope,
    session?: ClientSession,
  ): Promise<void> {
    const contact = await this.contactRepository.findById(contactId, session);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Associated contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    if (!isEntityWithinDataScope(contact, scope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Associated contact is outside your authorized scope',
        HttpStatus.FORBIDDEN,
      );
    }
    if (
      expectedCompanyId &&
      contact.companyId &&
      !contact.companyId.equals(expectedCompanyId)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Selected contact does not belong to the specified company',
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  private async validateLead(
    leadId: Types.ObjectId,
    scope: DataScope,
  ): Promise<void> {
    if (!this.leadModel) return;
    const lead = await this.leadModel
      .findOne({ _id: leadId, deletedAt: null })
      .select('_id ownerId createdBy')
      .lean()
      .exec();
    if (!lead) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Associated lead not found',
        HttpStatus.NOT_FOUND,
      );
    }
    if (!isEntityWithinDataScope(lead, scope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Associated lead is outside your authorized scope',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private async invalidateDealAndAnalyticsCaches(
    dealId?: string,
  ): Promise<void> {
    if (dealId) {
      try {
        await this.redisService.del(DEAL_CACHE_KEYS.DETAIL(dealId));
      } catch {
        // Ignore Redis deletion failure
      }
    }
    if (this.dashboardCacheService) {
      await this.dashboardCacheService.bumpDealsEpoch();
    }
  }

  async getAssignableOwners(
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
  ) {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    if (!this.dataScopeService) {
      return [];
    }
    return this.dataScopeService.resolveScopedAssigneeSummaries(caller);
  }

  async create(
    dto: CreateDealDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<DealResponse> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const { scope, usesRealScope } = await this.resolveScope(caller, actorId);

    const ownerId = await this.resolveOwnerForCreate(
      dto.ownerId,
      actorId,
      caller,
      scope,
      usesRealScope,
    );
    const companyId = dto.companyId ? new Types.ObjectId(dto.companyId) : null;
    const contactId = dto.contactId ? new Types.ObjectId(dto.contactId) : null;
    const leadId = dto.leadId ? new Types.ObjectId(dto.leadId) : null;

    if (companyId) await this.validateCompany(companyId, scope);
    if (contactId) await this.validateContact(contactId, companyId, scope);
    if (leadId) await this.validateLead(leadId, scope);

    const currency = (dto.currency || DEFAULT_CURRENCY).toUpperCase();
    const stage = dto.stage || DealStage.NEW;
    if (stage === DealStage.CLOSED_WON || stage === DealStage.CLOSED_LOST) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Deals cannot be created directly in a closed stage. Create an open deal and close it via the deal closure workflow.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const status = STAGE_STATUS_MAP[stage] || DealStatus.OPEN;
    const probability =
      dto.probability !== undefined
        ? dto.probability
        : (DEFAULT_STAGE_PROBABILITIES[stage] ?? 10);
    const forecastCategory =
      dto.forecastCategory ||
      DEFAULT_STAGE_FORECAST_MAP[stage] ||
      ForecastCategory.PIPELINE;

    const products = dto.products
      ? DealMapper.calculateProductTotals(dto.products, currency)
      : [];

    const amount = dto.amount;
    if (products.length > 0) {
      const productsTotalMinor = products.reduce(
        (sum, p) => sum + toMinorUnits(p.total, currency),
        0,
      );
      const expectedAmount = fromMinorUnits(productsTotalMinor, currency);
      if (toMinorUnits(amount, currency) !== productsTotalMinor) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Deal amount (${amount}) does not match the sum of line items (${expectedAmount})`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    const now = new Date();
    const requiresApproval =
      amount >= DEAL_HIGH_VALUE_APPROVAL_THRESHOLD ||
      Boolean(dto.strategicAccount);

    const session = await this.connection.startSession();
    let createdDeal: DealLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        createdDeal = await this.dealRepository.create(
          {
            title: dto.title.trim(),
            description: dto.description ? dto.description.trim() : null,
            pipeline: dto.pipeline || DEFAULT_PIPELINE,
            stage,
            status,
            amount,
            currency,
            probability,
            expectedCloseDate: dto.expectedCloseDate
              ? new Date(dto.expectedCloseDate)
              : null,
            companyId,
            contactId,
            ownerId,
            leadId,
            products,
            notes: [],
            closureHistory: [],
            stageHistory: [
              {
                _id: new Types.ObjectId(),
                previousStage: null,
                newStage: stage,
                previousProbability: null,
                newProbability: probability,
                changedBy: actorId,
                changedAt: now,
                reason: 'Deal created',
              },
            ],
            documents: [],
            tags: dto.tags ? dto.tags.map((t) => t.trim().toLowerCase()) : [],
            priority: dto.priority,
            nextStep: dto.nextStep ? dto.nextStep.trim() : null,
            forecastCategory,
            lastActivityAt: now,
            lastStageChangedAt: now,
            source: dto.source ? dto.source.trim() : DealSource.OTHER,
            competitor: dto.competitor ? dto.competitor.trim() : null,
            strategicAccount: Boolean(dto.strategicAccount),
            approvalStatus: requiresApproval
              ? DealApprovalStatus.PENDING_APPROVAL
              : DealApprovalStatus.NOT_REQUIRED,
            deletedAt: null,
            createdBy: actorId,
            updatedBy: actorId,
          },
          s,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.DEAL_CREATED,
            targetId: createdDeal._id,
            targetModel: AuditTargetModel.DEAL,
            details: {
              title: createdDeal.title,
              amount: createdDeal.amount,
              currency: createdDeal.currency,
              stage: createdDeal.stage,
              forecastCategory: createdDeal.forecastCategory,
              ownerId: createdDeal.ownerId?.toString() ?? null,
              companyId: createdDeal.companyId?.toString() ?? null,
              contactId: createdDeal.contactId?.toString() ?? null,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.invalidateDealAndAnalyticsCaches(createdDeal!._id.toString());

    if (createdDeal!.ownerId && !createdDeal!.ownerId.equals(actorId)) {
      await this.crmNotificationsService?.notifyUserSafe({
        recipientUserId: createdDeal!.ownerId,
        actorUserId: actorId,
        category: NotificationCategory.WORKFLOW_AUTOMATION,
        title: `Deal Assigned: ${createdDeal!.title}`,
        message: 'A new deal has been assigned to you.',
        entityType: 'Deal',
        entityId: createdDeal!._id,
      });
    }

    const populated = await this.dealRepository.findByIdPopulated(
      createdDeal!._id,
    );
    return DealMapper.toResponse(populated || createdDeal!, {
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async findAll(
    queryDto: ListDealsQueryDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
  ): Promise<PaginatedResult<DealResponse>> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const { scope, usesRealScope } = await this.resolveScope(caller, actorId);

    const scopeArg = usesRealScope
      ? scope
      : scope.scopeLevel === 'ORGANIZATION'
        ? undefined
        : actorId;

    const result = await this.dealRepository.findList(queryDto, scopeArg);
    return {
      data: DealMapper.toResponseList(result.data, {
        canViewFinancial: scope.canViewFinancial,
      }),
      meta: result.meta,
    };
  }

  async findById(
    id: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
  ): Promise<DealResponse> {
    const { scope } = await this.verifyDealAccess(id, actorOrCaller);
    const deal = await this.dealRepository.findByIdPopulated(id);
    if (!deal) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Deal not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return DealMapper.toResponse(deal, {
      includeNotes: true,
      includeDocuments: true,
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async getRelatedSummary(
    id: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
  ): Promise<DealRelatedSummary> {
    const {
      deal: existing,
      caller,
      scope,
    } = await this.verifyDealAccess(id, actorOrCaller);

    const [canCompanies, canContacts, canLeads, canQuotations, canTasks] =
      await Promise.all([
        this.authorizationService
          ? this.authorizationService.hasPermission(
              caller.roleIds,
              PermissionKeys.COMPANIES_VIEW,
            )
          : Promise.resolve(true),
        this.authorizationService
          ? this.authorizationService.hasPermission(
              caller.roleIds,
              PermissionKeys.CONTACTS_VIEW,
            )
          : Promise.resolve(true),
        this.authorizationService
          ? this.authorizationService.hasPermission(
              caller.roleIds,
              PermissionKeys.LEADS_VIEW,
            )
          : Promise.resolve(true),
        this.authorizationService
          ? this.authorizationService.hasPermission(
              caller.roleIds,
              PermissionKeys.QUOTES_VIEW,
            )
          : Promise.resolve(true),
        this.authorizationService
          ? this.authorizationService.hasPermission(
              caller.roleIds,
              PermissionKeys.TASKS_VIEW,
            )
          : Promise.resolve(true),
      ]);

    const ownerScopeMatch = buildCrmRecordScopeCondition(scope);

    const [rawCompany, rawContact, rawLead, quotations, tasks] =
      await Promise.all([
        canCompanies && existing.companyId
          ? this.companyRepository.findById(existing.companyId)
          : Promise.resolve(null),
        canContacts && existing.contactId
          ? this.contactRepository.findById(existing.contactId)
          : Promise.resolve(null),
        canLeads && existing.leadId && this.leadModel
          ? this.leadModel
              .findOne({ _id: existing.leadId, deletedAt: null })
              .select(
                '_id firstName lastName email phone status source ownerId createdBy',
              )
              .lean()
              .exec()
          : Promise.resolve(null),
        canQuotations && this.quotationModel
          ? this.quotationModel
              .find({
                $and: [{ dealId: id, deletedAt: null }, ownerScopeMatch],
              })
              .select(
                '_id quoteNumber revisionNumber title status approvalStatus grandTotalMinor currency expiryDate createdAt',
              )
              .sort({ createdAt: -1 })
              .limit(50)
              .lean()
              .exec()
          : Promise.resolve([]),
        canTasks && this.taskModel
          ? this.taskModel
              .find({
                deletedAt: null,
                relatedToType: TaskRelatedEntityType.DEAL,
                relatedToId: id,
                ...(scope.scopeLevel === 'ORGANIZATION'
                  ? {}
                  : {
                      $or: [
                        { assignedTo: { $in: scope.ownerIds } },
                        { createdBy: { $in: scope.ownerIds } },
                      ],
                    }),
              })
              .select('_id title status priority dueDate assignedTo createdAt')
              .sort({ dueDate: 1 })
              .limit(50)
              .lean()
              .exec()
          : Promise.resolve([]),
      ]);

    const company =
      rawCompany && isEntityWithinDataScope(rawCompany, scope)
        ? rawCompany
        : null;
    const contact =
      rawContact && isEntityWithinDataScope(rawContact, scope)
        ? rawContact
        : null;
    const lead =
      rawLead && isEntityWithinDataScope(rawLead, scope) ? rawLead : null;

    return {
      company: company
        ? {
            id: company._id.toString(),
            name: company.name,
            domain: company.domain ?? null,
            industry: company.industry ?? null,
            phone: company.phone ?? null,
            email: company.email ?? null,
          }
        : null,
      contact: contact
        ? {
            id: contact._id.toString(),
            firstName: contact.firstName,
            lastName: contact.lastName,
            email: contact.email,
            phone: contact.phone,
            jobTitle: contact.jobTitle ?? null,
          }
        : null,
      lead: lead
        ? {
            id: lead._id.toString(),
            firstName: lead.firstName ?? null,
            lastName: lead.lastName ?? null,
            email: lead.email ?? null,
            phone: lead.phone ?? null,
            status: lead.status,
            source: lead.source,
          }
        : null,
      quotations: quotations.map((q) => {
        const record = q as unknown as {
          _id: Types.ObjectId;
          quoteNumber: string;
          revisionNumber: number;
          title?: string | null;
          status: string;
          approvalStatus: string;
          grandTotalMinor?: number;
          currency: string;
          expiryDate: Date;
          createdAt?: Date;
        };
        const currency = record.currency || 'USD';
        return {
          id: record._id.toString(),
          quoteNumber: record.quoteNumber,
          revisionNumber: record.revisionNumber,
          title: record.title ?? null,
          status: record.status,
          approvalStatus: record.approvalStatus,
          grandTotal: scope.canViewFinancial
            ? fromMinorUnits(record.grandTotalMinor ?? 0, currency)
            : null,
          currency,
          expiryDate: record.expiryDate,
          createdAt: record.createdAt,
        };
      }),
      tasks: tasks.map((t) => {
        const record = t as unknown as {
          _id: Types.ObjectId;
          title: string;
          status: string;
          priority: string;
          dueDate: Date;
          assignedTo: Types.ObjectId;
          createdAt?: Date;
        };
        return {
          id: record._id.toString(),
          title: record.title,
          status: record.status,
          priority: record.priority,
          dueDate: record.dueDate,
          assignedTo: record.assignedTo.toString(),
          createdAt: record.createdAt,
        };
      }),
      financialDataHidden: !scope.canViewFinancial,
    };
  }

  async getAuditHistory(
    id: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
  ): Promise<Array<Record<string, unknown>>> {
    await this.verifyDealAccess(id, actorOrCaller);
    const logs = await this.auditLogsService.findByTarget(
      AuditTargetModel.DEAL,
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
        targetModel: record.targetModel ?? null,
        actorId: record.actorId ? record.actorId.toString() : null,
        details: record.details || {},
        createdAt: record.createdAt,
      };
    });
  }

  async update(
    id: Types.ObjectId,
    dto: UpdateDealDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<DealResponse> {
    const {
      deal: existing,
      actorId,
      scope,
    } = await this.verifyDealAccess(id, actorOrCaller);

    if (
      existing.status === DealStatus.WON ||
      existing.status === DealStatus.LOST
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot update a closed deal. Reopen the deal first.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const currency = (
      dto.currency ||
      existing.currency ||
      DEFAULT_CURRENCY
    ).toUpperCase();

    const effectiveCompanyId =
      dto.companyId !== undefined
        ? dto.companyId
          ? new Types.ObjectId(dto.companyId)
          : null
        : (existing.companyId ?? null);

    if (dto.companyId !== undefined && dto.companyId) {
      await this.validateCompany(new Types.ObjectId(dto.companyId), scope);
    }

    if (dto.contactId !== undefined && dto.contactId) {
      await this.validateContact(
        new Types.ObjectId(dto.contactId),
        effectiveCompanyId,
        scope,
      );
    }

    if (dto.leadId !== undefined && dto.leadId) {
      await this.validateLead(new Types.ObjectId(dto.leadId), scope);
    }

    const updateData: Record<string, unknown> = { updatedBy: actorId };

    if (dto.title !== undefined) updateData.title = dto.title.trim();
    if (dto.description !== undefined) {
      updateData.description = dto.description ? dto.description.trim() : null;
    }
    if (dto.pipeline !== undefined) updateData.pipeline = dto.pipeline;
    if (dto.priority !== undefined) updateData.priority = dto.priority;
    if (dto.currency !== undefined) updateData.currency = currency;
    if (dto.nextStep !== undefined) {
      updateData.nextStep = dto.nextStep ? dto.nextStep.trim() : null;
    }
    if (dto.forecastCategory !== undefined) {
      updateData.forecastCategory = dto.forecastCategory;
    }
    if (dto.source !== undefined) {
      updateData.source = dto.source ? dto.source.trim() : null;
    }
    if (dto.competitor !== undefined) {
      updateData.competitor = dto.competitor ? dto.competitor.trim() : null;
    }
    if (dto.strategicAccount !== undefined) {
      updateData.strategicAccount = dto.strategicAccount;
    }

    if (dto.probability !== undefined) {
      if (dto.probability < 0 || dto.probability > 99) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Open deal probability must be between 0 and 99',
          HttpStatus.BAD_REQUEST,
        );
      }
      updateData.probability = dto.probability;
    }

    if (dto.expectedCloseDate !== undefined) {
      updateData.expectedCloseDate = dto.expectedCloseDate
        ? new Date(dto.expectedCloseDate)
        : null;
    }

    if (dto.companyId !== undefined) {
      updateData.companyId = dto.companyId
        ? new Types.ObjectId(dto.companyId)
        : null;
    }
    if (dto.contactId !== undefined) {
      updateData.contactId = dto.contactId
        ? new Types.ObjectId(dto.contactId)
        : null;
    }
    if (dto.leadId !== undefined) {
      updateData.leadId = dto.leadId ? new Types.ObjectId(dto.leadId) : null;
    }

    if (dto.tags !== undefined) {
      updateData.tags = dto.tags.map((t) => t.trim().toLowerCase());
    }

    if (dto.products !== undefined) {
      const products = DealMapper.calculateProductTotals(
        dto.products,
        currency,
      );
      updateData.products = products;
      const productsTotalMinor = products.reduce(
        (sum, p) => sum + toMinorUnits(p.total, currency),
        0,
      );
      const expectedAmount = fromMinorUnits(productsTotalMinor, currency);

      if (dto.amount !== undefined) {
        if (toMinorUnits(dto.amount, currency) !== productsTotalMinor) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Deal amount (${dto.amount}) does not match the sum of line items (${expectedAmount})`,
            HttpStatus.BAD_REQUEST,
          );
        }
        updateData.amount = dto.amount;
      } else {
        updateData.amount = expectedAmount;
      }
    } else if (dto.amount !== undefined) {
      if (existing.products && existing.products.length > 0) {
        const productsTotalMinor = existing.products.reduce(
          (sum, p) => sum + toMinorUnits(p.total, currency),
          0,
        );
        if (toMinorUnits(dto.amount, currency) !== productsTotalMinor) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Deal amount (${dto.amount}) does not match existing line items total (${fromMinorUnits(productsTotalMinor, currency)})`,
            HttpStatus.BAD_REQUEST,
          );
        }
      }
      updateData.amount = dto.amount;
    }

    const effectiveAmount =
      (updateData.amount as number | undefined) ?? existing.amount;
    const effectiveStrategic =
      (updateData.strategicAccount as boolean | undefined) ??
      Boolean(existing.strategicAccount);
    const amountIncreasedAboveApproved =
      updateData.amount !== undefined &&
      (updateData.amount as number) > existing.amount;
    const becameStrategic =
      updateData.strategicAccount === true && !existing.strategicAccount;
    const requiresDealApproval =
      effectiveAmount >= DEAL_HIGH_VALUE_APPROVAL_THRESHOLD ||
      effectiveStrategic;
    if (
      requiresDealApproval &&
      (!existing.approvalStatus ||
        existing.approvalStatus === DealApprovalStatus.NOT_REQUIRED ||
        amountIncreasedAboveApproved ||
        becameStrategic)
    ) {
      updateData.approvalStatus = DealApprovalStatus.PENDING_APPROVAL;
      updateData.approvedBy = null;
      updateData.approvedAt = null;
      updateData.approvalRemarks = null;
    }

    const changedFields = getChangedFields(
      updateData,
      existing as unknown as Record<string, unknown>,
    );

    const session = await this.connection.startSession();
    let updatedDeal: DealLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const res = await this.dealRepository.updateById(id, updateData, s);
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Deal not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updatedDeal = res;

        if (Object.keys(changedFields).length > 0) {
          await this.auditLogsService.createAuditLog(
            {
              actorId,
              action: AuditAction.DEAL_UPDATED,
              targetId: id,
              targetModel: AuditTargetModel.DEAL,
              details: {
                changes: changedFields,
                scopeLevel: scope.scopeLevel,
              },
              ipAddress: metadata.ipAddress,
              userAgent: metadata.userAgent,
            },
            s,
          );
        }
      });
    } finally {
      await session.endSession();
    }

    await this.invalidateDealAndAnalyticsCaches(id.toString());

    const populated = await this.dealRepository.findByIdPopulated(id);
    return DealMapper.toResponse(populated || updatedDeal!, {
      includeNotes: true,
      includeDocuments: true,
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async changeStage(
    id: Types.ObjectId,
    dto: ChangeDealStageDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<DealResponse> {
    const {
      deal: existing,
      actorId,
      scope,
    } = await this.verifyDealAccess(id, actorOrCaller);

    if (
      existing.status === DealStatus.WON ||
      existing.status === DealStatus.LOST
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot change stage of a closed deal. Reopen the deal first.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      dto.stage === DealStage.CLOSED_WON ||
      dto.stage === DealStage.CLOSED_LOST
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `To close a deal as ${dto.stage}, use the dedicated PATCH /deals/:id/close endpoint.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const targetProbability =
      dto.probability !== undefined
        ? dto.probability
        : (DEFAULT_STAGE_PROBABILITIES[dto.stage] ?? 10);

    const session = await this.connection.startSession();
    let updatedDeal: DealLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const res = await this.dealRepository.updateStage(
          id,
          dto.stage,
          targetProbability,
          actorId,
          s,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Deal not found or already closed',
            HttpStatus.NOT_FOUND,
          );
        }
        updatedDeal = res;

        if (typeof this.dealRepository.appendStageHistory === 'function') {
          await this.dealRepository.appendStageHistory(
            id,
            {
              previousStage: existing.stage,
              newStage: dto.stage,
              previousProbability: existing.probability,
              newProbability: targetProbability,
              changedBy: actorId,
              changedAt: new Date(),
              reason: dto.reason ?? null,
            },
            dto.nextStep,
            s,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.DEAL_STAGE_CHANGED,
            targetId: id,
            targetModel: AuditTargetModel.DEAL,
            details: {
              previousStage: existing.stage,
              newStage: dto.stage,
              previousProbability: existing.probability,
              newProbability: targetProbability,
              reason: dto.reason ?? null,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.invalidateDealAndAnalyticsCaches(id.toString());

    if (this.taskAutomationService) {
      await this.taskAutomationService
        .handleDealStageTransition({
          dealId: id,
          dealTitle: existing.title,
          ownerId: updatedDeal!.ownerId ?? existing.ownerId ?? actorId,
          newStage: dto.stage,
          actorId,
        })
        .catch(() => undefined);
    }

    const populated = await this.dealRepository.findByIdPopulated(id);
    return DealMapper.toResponse(populated || updatedDeal!, {
      includeNotes: true,
      includeDocuments: true,
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async closeDeal(
    id: Types.ObjectId,
    dto: CloseDealDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<DealResponse> {
    const {
      deal: existing,
      actorId,
      scope,
    } = await this.verifyDealAccess(id, actorOrCaller);

    if (
      dto.stage === DealStage.CLOSED_WON &&
      (existing.approvalStatus === DealApprovalStatus.PENDING_APPROVAL ||
        existing.approvalStatus === DealApprovalStatus.REJECTED)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot close deal as WON while approvalStatus is ${existing.approvalStatus}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      dto.stage === DealStage.CLOSED_LOST &&
      (!dto.lostReason || dto.lostReason.trim().length < 3)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'A valid lostReason (minimum 3 characters) is required when closing a deal as LOST',
        HttpStatus.BAD_REQUEST,
      );
    }

    const status =
      dto.stage === DealStage.CLOSED_WON ? DealStatus.WON : DealStatus.LOST;
    const session = await this.connection.startSession();
    let closedDeal: DealLean;

    const salesCycleDays = existing.createdAt
      ? Math.max(
          0,
          Math.round(
            (Date.now() - new Date(existing.createdAt).getTime()) / 86400000,
          ),
        )
      : null;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const res = await this.dealRepository.closeDeal(
          id,
          dto.stage,
          status,
          dto.lostReason ? dto.lostReason.trim() : null,
          dto.lostCompetitor ? dto.lostCompetitor.trim() : null,
          actorId,
          s,
        );

        if (!res) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Deal closure failed: deal does not exist, is deleted, or is already closed.',
            HttpStatus.BAD_REQUEST,
          );
        }
        closedDeal = res;

        const extraSet: Record<string, unknown> = {};
        if (salesCycleDays !== null) {
          extraSet.salesCycleDays = salesCycleDays;
        }
        if (dto.lossReasonCategory) {
          extraSet.lossReasonCategory = dto.lossReasonCategory.trim();
        }
        if (
          Object.keys(extraSet).length > 0 &&
          typeof this.dealRepository.updateById === 'function'
        ) {
          await this.dealRepository.updateById(id, extraSet, s);
        }

        const auditAction =
          status === DealStatus.WON
            ? AuditAction.DEAL_CLOSED_WON
            : AuditAction.DEAL_CLOSED_LOST;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: auditAction,
            targetId: id,
            targetModel: AuditTargetModel.DEAL,
            details: {
              stage: dto.stage,
              status,
              amount: closedDeal.amount,
              currency: closedDeal.currency,
              lostReason: dto.lostReason ?? null,
              lostCompetitor: dto.lostCompetitor ?? null,
              lossReasonCategory: dto.lossReasonCategory ?? null,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.invalidateDealAndAnalyticsCaches(id.toString());

    const populated = await this.dealRepository.findByIdPopulated(id);
    return DealMapper.toResponse(populated || closedDeal!, {
      includeNotes: true,
      includeDocuments: true,
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async reopenDeal(
    id: Types.ObjectId,
    dto: ReopenDealDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<DealResponse> {
    const {
      deal: existing,
      actorId,
      scope,
    } = await this.verifyDealAccess(id, actorOrCaller);

    if (existing.status === DealStatus.OPEN) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Only closed deals (WON or LOST) can be reopened',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!dto.reopenReason || dto.reopenReason.trim().length < 5) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'A valid reopenReason (minimum 5 characters) is required to reopen a closed deal',
        HttpStatus.BAD_REQUEST,
      );
    }

    const targetStage = dto.targetStage || DealStage.NEGOTIATION;
    if (!OPEN_STAGES.includes(targetStage)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Target stage upon reopen must be an active open pipeline stage',
        HttpStatus.BAD_REQUEST,
      );
    }

    const targetProbability =
      dto.probability !== undefined
        ? dto.probability
        : (DEFAULT_STAGE_PROBABILITIES[targetStage] ?? 80);

    const session = await this.connection.startSession();
    let reopenedDeal: DealLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const res = await this.dealRepository.reopenDeal(
          id,
          targetStage,
          targetProbability,
          dto.reopenReason.trim(),
          actorId,
          s,
        );

        if (!res) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Deal reopening failed: deal must currently be closed (WON or LOST).',
            HttpStatus.BAD_REQUEST,
          );
        }
        reopenedDeal = res;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.DEAL_REOPENED,
            targetId: id,
            targetModel: AuditTargetModel.DEAL,
            details: {
              targetStage,
              probability: targetProbability,
              reopenReason: dto.reopenReason.trim(),
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.invalidateDealAndAnalyticsCaches(id.toString());

    const populated = await this.dealRepository.findByIdPopulated(id);
    return DealMapper.toResponse(populated || reopenedDeal!, {
      includeNotes: true,
      includeDocuments: true,
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async assignOwner(
    id: Types.ObjectId,
    dto: AssignDealDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<DealResponse> {
    const {
      deal: existing,
      actorId,
      scope,
      usesRealScope,
    } = await this.verifyDealAccess(id, actorOrCaller);
    const newOwnerId = new Types.ObjectId(dto.ownerId);
    await this.assertTargetOwnerAuthorized(newOwnerId, scope, usesRealScope);

    const session = await this.connection.startSession();
    let updatedDeal: DealLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const res = await this.dealRepository.updateOwner(
          id,
          newOwnerId,
          actorId,
          s,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Deal not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updatedDeal = res;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.DEAL_ASSIGNED,
            targetId: id,
            targetModel: AuditTargetModel.DEAL,
            details: {
              previousOwnerId: existing.ownerId?.toString() ?? null,
              newOwnerId: newOwnerId.toString(),
              reason: dto.reason?.trim() || null,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.invalidateDealAndAnalyticsCaches(id.toString());
    await this.crmNotificationsService?.notifyUserSafe({
      recipientUserId: newOwnerId,
      actorUserId: actorId,
      category: NotificationCategory.WORKFLOW_AUTOMATION,
      title: `Deal Assigned: ${existing.title}`,
      message: dto.reason?.trim()
        ? `Assigned to you (${dto.reason.trim()}).`
        : 'This deal has been assigned to you.',
      entityType: 'Deal',
      entityId: id,
    });

    const populated = await this.dealRepository.findByIdPopulated(id);
    return DealMapper.toResponse(populated || updatedDeal!, {
      includeNotes: true,
      includeDocuments: true,
      canViewFinancial: scope.canViewFinancial,
    });
  }
  async bulkAssign(
    dto: BulkAssignDealsDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<{ assignedCount: number }> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const { scope, usesRealScope } = await this.resolveScope(caller, actorId);

    const newOwnerId = new Types.ObjectId(dto.ownerId);
    await this.assertTargetOwnerAuthorized(newOwnerId, scope, usesRealScope);

    const dealObjectIds = dto.dealIds.map((idStr) => new Types.ObjectId(idStr));

    for (const dId of dealObjectIds) {
      await this.verifyDealAccess(dId, actorOrCaller);
    }

    const session = await this.connection.startSession();
    let assignedCount = 0;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        assignedCount = await this.dealRepository.bulkUpdateOwner(
          dealObjectIds,
          newOwnerId,
          actorId,
          s,
        );

        for (const dId of dealObjectIds) {
          await this.auditLogsService.createAuditLog(
            {
              actorId,
              action: AuditAction.DEAL_ASSIGNED,
              targetId: dId,
              targetModel: AuditTargetModel.DEAL,
              details: {
                bulkOperation: true,
                newOwnerId: newOwnerId.toString(),
                scopeLevel: scope.scopeLevel,
              },
              ipAddress: metadata.ipAddress,
              userAgent: metadata.userAgent,
            },
            s,
          );
        }
      });
    } finally {
      await session.endSession();
    }

    for (const dId of dealObjectIds) {
      try {
        await this.redisService.del(DEAL_CACHE_KEYS.DETAIL(dId.toString()));
      } catch {
        // Ignore Redis deletion failure
      }
    }
    await this.invalidateDealAndAnalyticsCaches();
    if (assignedCount > 0) {
      await this.crmNotificationsService?.notifyUserSafe({
        recipientUserId: newOwnerId,
        actorUserId: actorId,
        category: NotificationCategory.WORKFLOW_AUTOMATION,
        title: `${assignedCount} Deal(s) Assigned`,
        message: `${assignedCount} deal(s) have been assigned to you.`,
        entityType: 'Deal',
        entityId: dealObjectIds[0],
      });
    }

    return { assignedCount };
  }

  async approveDeal(
    id: Types.ObjectId,
    dto: ApproveDealDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<DealResponse> {
    const {
      deal: existing,
      actorId,
      caller,
      scope,
    } = await this.verifyDealAccess(id, actorOrCaller);

    if (existing.approvalStatus !== DealApprovalStatus.PENDING_APPROVAL) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Deal is not pending approval (current approval status: ${existing.approvalStatus || DealApprovalStatus.NOT_REQUIRED})`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const roles = caller.roleIds?.length
      ? await this.roleRepository.findActiveByIds(caller.roleIds)
      : [];
    const roleKeys = new Set(roles.map((r) => r.key.toLowerCase()));

    if (existing.ownerId && existing.ownerId.equals(actorId)) {
      const isSuperAdmin = roleKeys.has(SystemRole.SUPER_ADMIN);
      if (!isSuperAdmin) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'You cannot approve or reject your own deal',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    const resolveApprovalLimit = (): number => {
      if (
        roleKeys.has(SystemRole.SUPER_ADMIN) ||
        roleKeys.has(SystemRole.ADMIN) ||
        roleKeys.has(SystemRole.BUSINESS_HEAD)
      ) {
        return Number.POSITIVE_INFINITY;
      }
      if (
        roleKeys.has(SystemRole.SALES_HEAD) ||
        roleKeys.has(SystemRole.FINANCE)
      ) {
        return DEAL_APPROVAL_LIMITS.TIER_2_HEAD_FINANCE_MAX;
      }
      if (roleKeys.has(SystemRole.SALES_MANAGER)) {
        return DEAL_APPROVAL_LIMITS.TIER_1_MANAGER_MAX;
      }
      return 0;
    };

    const approvalAmountLimit = resolveApprovalLimit();
    const dealAmount = Number(existing.amount || 0);
    if (
      dto.decision === DealApprovalDecision.APPROVE &&
      dealAmount > approvalAmountLimit
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Your role approval authority limit (${approvalAmountLimit.toLocaleString()}) is insufficient for this deal amount (${dealAmount.toLocaleString()}). Escalate to a higher sales authority.`,
        HttpStatus.FORBIDDEN,
      );
    }

    const approvalStatus =
      dto.decision === DealApprovalDecision.APPROVE
        ? DealApprovalStatus.APPROVED
        : DealApprovalStatus.REJECTED;

    const session = await this.connection.startSession();
    let updatedDeal: DealLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const res = await this.dealRepository.updateApproval(
          id,
          {
            approvalStatus,
            approvedBy: actorId,
            approvedAt: new Date(),
            approvalNote: dto.note ? dto.note.trim() : null,
            forecastCategory: dto.forecastCategoryOverride,
          },
          s,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Deal not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updatedDeal = res;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action:
              dto.decision === DealApprovalDecision.APPROVE
                ? AuditAction.DEAL_APPROVED
                : AuditAction.DEAL_APPROVAL_REJECTED,
            targetId: id,
            targetModel: AuditTargetModel.DEAL,
            details: {
              decision: dto.decision,
              approvalStatus,
              note: dto.note ?? null,
              forecastCategoryOverride: dto.forecastCategoryOverride ?? null,
              scopeLevel: scope.scopeLevel,
              dealAmount,
              actorApprovalLimit: Number.isFinite(approvalAmountLimit)
                ? approvalAmountLimit
                : 'UNLIMITED',
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.invalidateDealAndAnalyticsCaches(id.toString());
    await this.crmNotificationsService?.notifyUserSafe({
      recipientUserId: existing.ownerId,
      actorUserId: actorId,
      category: NotificationCategory.DEAL_APPROVAL,
      title:
        dto.decision === DealApprovalDecision.APPROVE
          ? `Deal Approved: ${existing.title}`
          : `Deal Rejected: ${existing.title}`,
      message: dto.note?.trim()
        ? `${dto.decision}: ${dto.note.trim()}`
        : `Deal approval status updated to ${approvalStatus}.`,
      entityType: 'Deal',
      entityId: id,
    });

    const populated = await this.dealRepository.findByIdPopulated(id);
    return DealMapper.toResponse(populated || updatedDeal!, {
      includeNotes: true,
      includeDocuments: true,
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async getPipeline(
    pipeline = DEFAULT_PIPELINE,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
  ): Promise<
    Array<{
      stage: DealStage;
      count: number;
      totalAmount: number | null;
      deals: DealResponse[];
      financialDataHidden?: boolean;
    }>
  > {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const { scope, usesRealScope } = await this.resolveScope(caller, actorId);

    const scopeArg = usesRealScope
      ? scope
      : scope.scopeLevel === 'ORGANIZATION'
        ? undefined
        : actorId;

    const kanban = await this.dealRepository.getPipelineKanban(
      pipeline,
      scopeArg,
    );
    return kanban.map((column) => ({
      stage: column.stage,
      count: column.count,
      totalAmount: scope.canViewFinancial ? column.totalAmount : null,
      deals: DealMapper.toResponseList(column.deals, {
        canViewFinancial: scope.canViewFinancial,
      }),
      ...(scope.canViewFinancial ? {} : { financialDataHidden: true }),
    }));
  }

  async getForecast(
    queryDto: ForecastQueryDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
  ): Promise<{
    currency: string;
    totalPipeline: number | null;
    weightedPipeline: number | null;
    count: number;
    financialDataHidden?: boolean;
    byStage: Array<{
      stage: DealStage;
      count: number;
      totalAmount: number | null;
      weightedAmount: number | null;
    }>;
    byForecastCategory?: Array<{
      forecastCategory: ForecastCategory;
      count: number;
      totalAmount: number | null;
      weightedAmount: number | null;
    }>;
  }> {
    if (queryDto.startDate && queryDto.endDate) {
      const start = new Date(queryDto.startDate);
      const end = new Date(queryDto.endDate);
      const diffDays = (end.getTime() - start.getTime()) / (1000 * 3600 * 24);
      if (diffDays > 365) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Forecast date range cannot exceed 365 days',
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const { scope, usesRealScope } = await this.resolveScope(caller, actorId);

    const scopeArg = usesRealScope
      ? scope
      : scope.scopeLevel === 'ORGANIZATION'
        ? undefined
        : actorId;

    const rawForecast = await this.dealRepository.getForecast(
      queryDto,
      scopeArg,
    );
    if (scope.canViewFinancial) {
      return rawForecast;
    }

    return {
      currency: rawForecast.currency,
      count: rawForecast.count,
      totalPipeline: null,
      weightedPipeline: null,
      financialDataHidden: true,
      byStage: rawForecast.byStage.map((s) => ({
        stage: s.stage,
        count: s.count,
        totalAmount: null,
        weightedAmount: null,
      })),
      byForecastCategory: rawForecast.byForecastCategory?.map((c) => ({
        forecastCategory: c.forecastCategory,
        count: c.count,
        totalAmount: null,
        weightedAmount: null,
      })),
    };
  }

  async exportDeals(
    queryDto: ListDealsQueryDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<DealResponse[]> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const { scope, usesRealScope } = await this.resolveScope(caller, actorId);

    const scopeArg = usesRealScope
      ? scope
      : scope.scopeLevel === 'ORGANIZATION'
        ? undefined
        : actorId;

    const deals = await this.dealRepository.findForExport(
      queryDto,
      scopeArg,
      1000,
    );

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.DOCUMENT_DOWNLOADED,
      targetId: actorId,
      targetModel: AuditTargetModel.USER,
      details: {
        exportModule: 'DEALS',
        count: deals.length,
        scopeLevel: scope.scopeLevel,
      },
      ipAddress: metadata.ipAddress,
      userAgent: metadata.userAgent,
    });

    return DealMapper.toResponseList(deals, {
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async exportDealsCsv(
    queryDto: ListDealsQueryDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
    res: Response,
  ): Promise<void> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const { scope, usesRealScope } = await this.resolveScope(caller, actorId);

    const scopeArg = usesRealScope
      ? scope
      : scope.scopeLevel === 'ORGANIZATION'
        ? undefined
        : actorId;

    const deals = await this.dealRepository.findForExport(
      queryDto,
      scopeArg,
      1000,
    );
    const mapped = DealMapper.toResponseList(deals, {
      canViewFinancial: scope.canViewFinancial,
    });

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.DEAL_EXPORTED,
      targetId: null,
      targetModel: AuditTargetModel.DEAL,
      details: {
        exportModule: 'DEALS',
        format: 'csv',
        count: mapped.length,
        scopeLevel: scope.scopeLevel,
      },
      ipAddress: metadata.ipAddress,
      userAgent: metadata.userAgent,
    });

    const headers: Array<{ key: string; label: string }> = [
      { key: 'id', label: 'ID' },
      { key: 'title', label: 'Deal Title' },
      { key: 'pipeline', label: 'Pipeline' },
      { key: 'stage', label: 'Stage' },
      { key: 'status', label: 'Status' },
      { key: 'forecastCategory', label: 'Forecast Category' },
      { key: 'amount', label: 'Amount' },
      { key: 'currency', label: 'Currency' },
      { key: 'probability', label: 'Probability (%)' },
      { key: 'weightedAmount', label: 'Weighted Value' },
      { key: 'companyName', label: 'Company' },
      { key: 'contactName', label: 'Contact' },
      { key: 'ownerEmail', label: 'Owner' },
      { key: 'priority', label: 'Priority' },
      { key: 'approvalStatus', label: 'Approval Status' },
      { key: 'expectedCloseDate', label: 'Expected Close Date' },
      { key: 'actualCloseDate', label: 'Actual Close Date' },
      { key: 'nextStep', label: 'Next Step' },
      { key: 'riskLevel', label: 'Risk Level' },
      { key: 'createdAt', label: 'Created At' },
    ];

    const rows: Array<Record<string, unknown>> = mapped.map((d) => ({
      id: d.id,
      title: d.title,
      pipeline: d.pipeline,
      stage: d.stage,
      status: d.status,
      forecastCategory: d.forecastCategory,
      amount: scope.canViewFinancial ? d.amount : 'Restricted',
      currency: d.currency,
      probability: d.probability,
      weightedAmount: scope.canViewFinancial ? d.weightedAmount : 'Restricted',
      companyName: d.company?.name ?? '',
      contactName: d.contact
        ? `${d.contact.firstName} ${d.contact.lastName}`.trim()
        : '',
      ownerEmail: d.owner?.email ?? d.ownerId ?? '',
      priority: d.priority,
      approvalStatus: d.approvalStatus,
      expectedCloseDate: d.expectedCloseDate ?? '',
      actualCloseDate: d.actualCloseDate ?? '',
      nextStep: d.nextStep ?? '',
      riskLevel: d.riskLevel,
      createdAt: d.createdAt ?? '',
    }));

    const csv = buildCsvDocument(headers, rows);
    const filename = `deals-export-${new Date().toISOString().slice(0, 10)}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Row-Count', rows.length.toString());
    res.send(csv);
  }

  async softDelete(
    id: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<void> {
    const { deal: existing, actorId } = await this.verifyDealAccess(
      id,
      actorOrCaller,
    );

    const session = await this.connection.startSession();

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const deleted = await this.dealRepository.softDelete(id, actorId, s);
        if (!deleted) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Deal not found',
            HttpStatus.NOT_FOUND,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.DEAL_DELETED,
            targetId: id,
            targetModel: AuditTargetModel.DEAL,
            details: {
              title: existing.title,
              amount: existing.amount,
              stage: existing.stage,
              status: existing.status,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.invalidateDealAndAnalyticsCaches(id.toString());
  }

  async addNote(
    dealId: Types.ObjectId,
    dto: AddDealNoteDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<DealResponse> {
    const {
      deal: existing,
      actorId,
      scope,
    } = await this.verifyDealAccess(dealId, actorOrCaller);

    const activeNotesCount = (existing.notes || []).filter(
      (n) => !n.deletedAt,
    ).length;
    if (activeNotesCount >= DEAL_MAX_NOTES) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Maximum limit of ${DEAL_MAX_NOTES} notes reached for this deal.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const note = {
      _id: new Types.ObjectId(),
      content: dto.content.trim(),
      createdBy: actorId,
      deletedAt: null,
      deletedBy: null,
    };

    const session = await this.connection.startSession();
    let updatedDeal: DealLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const res = await this.dealRepository.addNote(dealId, note, s);
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Deal not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updatedDeal = res;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.DEAL_NOTE_ADDED,
            targetId: dealId,
            targetModel: AuditTargetModel.DEAL,
            details: { noteId: note._id.toString() },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    try {
      await this.redisService.del(DEAL_CACHE_KEYS.DETAIL(dealId.toString()));
    } catch {
      // Ignore Redis deletion failure
    }

    const populated = await this.dealRepository.findByIdPopulated(dealId);
    return DealMapper.toResponse(populated || updatedDeal!, {
      includeNotes: true,
      includeDocuments: true,
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async deleteNote(
    dealId: Types.ObjectId,
    noteId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<DealResponse> {
    const { deal, actorId, scope } = await this.verifyDealAccess(
      dealId,
      actorOrCaller,
    );

    const note = deal.notes?.find((n) => n._id.equals(noteId) && !n.deletedAt);
    if (!note) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Note not found on this deal',
        HttpStatus.NOT_FOUND,
      );
    }

    const isAdmin =
      scope.scopeLevel === 'ORGANIZATION' || (await this.isUserAdmin(actorId));
    if (!isAdmin && !note.createdBy.equals(actorId)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only the author or an admin can delete this note',
        HttpStatus.FORBIDDEN,
      );
    }

    const session = await this.connection.startSession();
    let updatedDeal: DealLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const res = await this.dealRepository.deleteNote(
          dealId,
          noteId,
          actorId,
          s,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Deal or note not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updatedDeal = res;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.DEAL_NOTE_DELETED,
            targetId: dealId,
            targetModel: AuditTargetModel.DEAL,
            details: { noteId: noteId.toString() },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    try {
      await this.redisService.del(DEAL_CACHE_KEYS.DETAIL(dealId.toString()));
    } catch {
      // Ignore Redis deletion failure
    }

    const populated = await this.dealRepository.findByIdPopulated(dealId);
    return DealMapper.toResponse(populated || updatedDeal!, {
      includeNotes: true,
      includeDocuments: true,
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async uploadDocument(
    dealId: Types.ObjectId,
    file: Express.Multer.File,
    dto: UploadDealDocumentDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<DealResponse> {
    if (!this.storageService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Document storage service is not configured',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    if (!file) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Uploaded file is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    const { deal, actorId, scope } = await this.verifyDealAccess(
      dealId,
      actorOrCaller,
    );

    const activeDocumentsCount = (deal.documents || []).filter(
      (d) => !d.deletedAt,
    ).length;
    if (activeDocumentsCount >= DEAL_MAX_DOCUMENTS) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Maximum limit of ${DEAL_MAX_DOCUMENTS} documents reached for this deal.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const trustedExtension = assertValidCrmUploadFile(file);

    const { key: fileKey } = await this.storageService.uploadFile(
      file,
      `crm/deals/${dealId.toString()}`,
      [...CRM_DOCUMENT_MIME_TYPES],
      CRM_DOCUMENT_MAX_BYTES,
      trustedExtension,
    );

    const session = await this.connection.startSession();
    let updatedDeal: DealLean;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const res = await this.dealRepository.addDocument(
          dealId,
          {
            fileName: dto.fileName?.trim() || file.originalname,
            fileKey,
            fileType: file.mimetype,
            fileSize: file.size,
            uploadedBy: actorId,
          },
          s,
        );
        if (!res) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Deal not found',
            HttpStatus.NOT_FOUND,
          );
        }
        updatedDeal = res;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.DEAL_DOCUMENT_UPLOADED,
            targetId: dealId,
            targetModel: AuditTargetModel.DEAL,
            details: {
              fileName: dto.fileName?.trim() || file.originalname,
              fileKey,
              fileSize: file.size,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );
      });
    } catch (error) {
      try {
        await this.storageService.deleteFile(fileKey);
      } catch (cleanupErr) {
        if (this.failedStorageModel) {
          await this.failedStorageModel
            .create({
              operation: StorageOperationType.DELETE,
              fileKey,
              status: FailedStorageStatus.PENDING,
              lastError:
                cleanupErr instanceof Error
                  ? cleanupErr.message
                  : 'Rollback S3 deletion failed',
              nextRetryAt: new Date(Date.now() + 60000),
            })
            .catch(() => {});
        }
      }
      throw error;
    } finally {
      await session.endSession();
    }

    try {
      await this.redisService.del(DEAL_CACHE_KEYS.DETAIL(dealId.toString()));
    } catch {
      // Ignore Redis deletion failure
    }

    const populated = await this.dealRepository.findByIdPopulated(dealId);
    return DealMapper.toResponse(populated || updatedDeal!, {
      includeNotes: true,
      includeDocuments: true,
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async getDocumentDownloadUrl(
    dealId: Types.ObjectId,
    documentId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
  ): Promise<{ url: string; fileName: string }> {
    if (!this.storageService) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Document storage service is not configured',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    await this.verifyDealAccess(dealId, actorOrCaller);
    const doc = await this.dealRepository.findDocumentById(dealId, documentId);
    if (!doc) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Document not found on this deal',
        HttpStatus.NOT_FOUND,
      );
    }

    const url = await this.storageService.getSignedDownloadUrl(
      doc.fileKey,
      3600,
      undefined,
      { originalFileName: doc.fileName, disposition: 'attachment' },
    );
    return { url, fileName: doc.fileName };
  }

  async deleteDocument(
    dealId: Types.ObjectId,
    documentId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<void> {
    const { actorId, scope } = await this.verifyDealAccess(
      dealId,
      actorOrCaller,
    );

    const doc = await this.dealRepository.findDocumentById(dealId, documentId);
    if (!doc) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Document not found on this deal',
        HttpStatus.NOT_FOUND,
      );
    }

    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async (s: ClientSession) => {
        await this.dealRepository.softDeleteDocument(
          dealId,
          documentId,
          actorId,
          s,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.DEAL_DOCUMENT_DELETED,
            targetId: dealId,
            targetModel: AuditTargetModel.DEAL,
            details: {
              documentId: documentId.toString(),
              fileKey: doc.fileKey,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    if (this.storageService) {
      try {
        await this.storageService.deleteFile(doc.fileKey);
      } catch (err) {
        this.logger.warn(
          `Could not delete deal S3 object ${doc.fileKey}: ${(err as Error).message}`,
        );
      }
    }

    try {
      await this.redisService.del(DEAL_CACHE_KEYS.DETAIL(dealId.toString()));
    } catch {
      // Ignore Redis deletion failure
    }
  }

  async logActivity(
    dealId: Types.ObjectId,
    dto: LogDealActivityDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
    metadata: ClientMetadata,
  ): Promise<CrmActivityLean> {
    const { actorId } = await this.verifyDealAccess(dealId, actorOrCaller);

    const activityDate = dto.activityDate
      ? new Date(dto.activityDate)
      : dto.performedAt
        ? new Date(dto.performedAt)
        : new Date();

    const activity = await this.crmActivityRepository.create({
      entityType: ActivityEntityType.DEAL,
      entityId: dealId,
      type: dto.type,
      subject: dto.subject.trim(),
      description: dto.description ? dto.description.trim() : null,
      activityDate,
      durationMinutes: dto.durationMinutes,
      outcome: dto.outcome,
      performedBy: actorId,
    });

    if (typeof this.dealRepository.touchLastActivity === 'function') {
      await this.dealRepository.touchLastActivity(dealId, activityDate);
    }

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.DEAL_ACTIVITY_LOGGED,
      targetId: dealId,
      targetModel: AuditTargetModel.DEAL,
      details: {
        activityId: activity._id.toString(),
        type: activity.type,
        subject: activity.subject,
      },
      ipAddress: metadata.ipAddress,
      userAgent: metadata.userAgent,
    });

    await this.invalidateDealAndAnalyticsCaches(dealId.toString());
    return activity;
  }

  async listActivities(
    dealId: Types.ObjectId,
    queryDto: PaginationQueryDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
  ): Promise<PaginatedResult<CrmActivityLean>> {
    await this.verifyDealAccess(dealId, actorOrCaller);
    return this.crmActivityRepository.findTimeline(
      ActivityEntityType.DEAL,
      dealId,
      queryDto,
    );
  }

  async updateActivity(
    dealId: Types.ObjectId,
    activityId: Types.ObjectId,
    dto: UpdateDealActivityDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
  ): Promise<CrmActivityLean> {
    const { actorId, scope } = await this.verifyDealAccess(
      dealId,
      actorOrCaller,
    );

    const activity = await this.crmActivityRepository.findById(activityId);
    if (!activity) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Activity not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (
      activity.entityType !== ActivityEntityType.DEAL ||
      !activity.entityId.equals(dealId)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Activity does not belong to the specified deal',
        HttpStatus.FORBIDDEN,
      );
    }

    const isAdmin =
      scope.scopeLevel === 'ORGANIZATION' || (await this.isUserAdmin(actorId));
    if (!isAdmin && !activity.performedBy.equals(actorId)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only the author or an admin can update this activity',
        HttpStatus.FORBIDDEN,
      );
    }

    const updateData: Partial<CrmActivity> = {};
    if (dto.subject !== undefined) updateData.subject = dto.subject.trim();
    if (dto.description !== undefined) {
      updateData.description = dto.description ? dto.description.trim() : null;
    }
    const dateToUpdate = dto.activityDate || dto.performedAt;
    if (dateToUpdate !== undefined) {
      updateData.activityDate = new Date(dateToUpdate);
    }
    if (dto.durationMinutes !== undefined) {
      updateData.durationMinutes = dto.durationMinutes;
    }
    if (dto.outcome !== undefined) updateData.outcome = dto.outcome;

    const updated = await this.crmActivityRepository.updateById(
      activityId,
      updateData,
    );
    if (!updated) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Activity not found',
        HttpStatus.NOT_FOUND,
      );
    }

    return updated;
  }

  async deleteActivity(
    dealId: Types.ObjectId,
    activityId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId | string,
  ): Promise<void> {
    const { actorId, scope } = await this.verifyDealAccess(
      dealId,
      actorOrCaller,
    );

    const activity = await this.crmActivityRepository.findById(activityId);
    if (!activity) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Activity not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (
      activity.entityType !== ActivityEntityType.DEAL ||
      !activity.entityId.equals(dealId)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Activity does not belong to the specified deal',
        HttpStatus.FORBIDDEN,
      );
    }

    const isAdmin =
      scope.scopeLevel === 'ORGANIZATION' || (await this.isUserAdmin(actorId));
    if (!isAdmin && !activity.performedBy.equals(actorId)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only the author or an admin can delete this activity',
        HttpStatus.FORBIDDEN,
      );
    }

    await this.crmActivityRepository.softDelete(activityId, actorId);
  }
}
