import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import Decimal from 'decimal.js';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import type { ClientMetadata } from '../../../common/types/client-metadata.type';
import {
  sanitizePlainTextToSafeHtml,
  escapeHtml,
} from '../../../common/utils/html-sanitize.util';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { RoleRepository } from '../../roles/repositories/role.repository';
import { SystemRole } from '../../roles/constants/role.constant';
import { ProductRepository } from '../../products/repositories/product.repository';
import { DiscountApprovalRepository } from '../../products/repositories/discount-approval.repository';
import {
  DiscountApprovalRequestStatus,
  DiscountApprovalTier,
} from '../../products/schemas/discount-approval.schema';
import { PriceCalculatorService } from '../../products/services/price-calculator.service';
import { DiscountApprovalStatus } from '../../products/constants/product.constant';
import { PricingType } from '../../products/constants/pricing-type.constant';
import { BillingCycle } from '../../products/constants/billing-cycle.constant';
import { DealsService } from '../../deals/deals.service';
import { DealRepository } from '../../deals/repositories/deal.repository';
import { DealStage } from '../../deals/constants/deal-stage.constant';
import { DealStatus } from '../../deals/constants/deal-status.constant';
import {
  DEAL_CACHE_KEYS,
  DealApprovalStatus,
} from '../../deals/constants/deal.constant';
import { ContactRepository } from '../../contacts/repositories/contact.repository';
import { CompanyRepository } from '../../companies/repositories/company.repository';
import { LeadRepository } from '../../leads/repositories/lead.repository';
import { UserRepository } from '../../users/repositories/user.repository';
import { UserStatus } from '../../users/constants/user-status.constant';
import { AuthorizationService } from '../../authorization/authorization.service';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { DataScopeService } from '../../dashboard/services/data-scope.service';
import {
  DataScope,
  isCrmRecordInScope,
  isOwnerIdAllowedInScope,
  isUnrestrictedOrgScope,
} from '../../dashboard/types/data-scope.types';
import { isEntityWithinDataScope } from '../../dashboard/services/hierarchy-scope.helper';
import { VERIFIED_WEBHOOK_PAYLOADS } from '../guards/quotation-webhook.guard';
import { DashboardCacheService } from '../../dashboard/services/dashboard-cache.service';
import { CrmNotificationsService } from '../../dashboard/services/crm-notifications.service';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';
import { StorageService } from '../../storage/storage.service';
import { RedisService } from '../../../common/redis/redis.service';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import {
  QuotationRepository,
  QuotationLean,
} from '../repositories/quotation.repository';
import { QuotationSequenceRepository } from '../repositories/quotation-sequence.repository';
import {
  SalesOrderRepository,
  SalesOrderLean,
} from '../repositories/sales-order.repository';
import { SalesOrderSequenceRepository } from '../repositories/sales-order-sequence.repository';
import { EmailOutboxRepository } from '../repositories/email-outbox.repository';
import { QuotationActivityLogRepository } from '../repositories/quotation-activity-log.repository';
import { PdfGeneratorService } from './pdf-generator.service';
import { EmailOutboxProcessorService } from './email-outbox-processor.service';
import {
  QuotationMapper,
  QuotationResponse,
  PublicPortalQuotationResponse,
  SalesOrderResponse,
} from '../mappers/quotation.mapper';
import {
  ApprovalTierLevel,
  CustomerResponseAction,
  DEFAULT_APPROVAL_THRESHOLDS,
  EmailDeliveryStatus,
  QuotationApprovalStatus,
  QuotationStatus,
  SalesOrderStatus,
} from '../constants/quotation-status.constant';
import {
  CURRENCY_PRECISION_MAP,
  QUANTITY_SCALE,
  fromMinorUnits,
  parseDecimalStringToMinor,
  scaleQuantity,
  validateCurrency,
} from '../constants/quotation-financial.constant';
import { CreateQuotationDto } from '../dto/create-quotation.dto';
import { UpdateQuotationDto } from '../dto/update-quotation.dto';
import { UpdateQuotationStatusDto } from '../dto/update-quotation-status.dto';
import { ListQuotationsQueryDto } from '../dto/list-quotations-query.dto';
import { SendQuotationEmailDto } from '../dto/send-quotation-email.dto';
import { SpawnRevisionDto } from '../dto/spawn-revision.dto';
import { ExtendValidityDto } from '../dto/extend-validity.dto';
import { SubmitApprovalDto } from '../dto/submit-approval.dto';
import { ReviewApprovalDto } from '../dto/review-approval.dto';
import { CustomerResponseDto } from '../dto/customer-response.dto';
import { ConvertToOrderDto } from '../dto/convert-to-order.dto';
import { EmailWebhookDto } from '../dto/email-webhook.dto';
import { ListSalesOrdersQueryDto } from '../dto/list-sales-orders-query.dto';
import { UpdateSalesOrderStatusDto } from '../dto/update-sales-order-status.dto';
import { QuotationItem } from '../schemas/quotation-item.schema';

interface CallerContext {
  actorId: Types.ObjectId;
  scope: DataScope;
  canViewCost: boolean;
  canViewFinancial: boolean;
  canApproveQuotes: boolean;
  canEditDeals: boolean;
  canOverridePrice: boolean;
  isSuperAdmin: boolean;
  approvalTierCeiling: number;
}

const BUSINESS_HEAD_ROLE_KEY = 'business-head';
const WEBHOOK_MAX_AGE_SECONDS = 300;

const SALES_ORDER_STATUS_TRANSITIONS: Readonly<
  Record<string, readonly SalesOrderStatus[]>
> = {
  [SalesOrderStatus.CONFIRMED]: [
    SalesOrderStatus.PENDING_FULFILLMENT,
    SalesOrderStatus.PARTIALLY_DELIVERED,
    SalesOrderStatus.COMPLETED,
    SalesOrderStatus.CANCELLED,
  ],
  [SalesOrderStatus.PENDING_FULFILLMENT]: [
    SalesOrderStatus.PARTIALLY_DELIVERED,
    SalesOrderStatus.COMPLETED,
    SalesOrderStatus.CANCELLED,
  ],
  [SalesOrderStatus.PARTIALLY_DELIVERED]: [
    SalesOrderStatus.COMPLETED,
    SalesOrderStatus.CANCELLED,
  ],
  [SalesOrderStatus.COMPLETED]: [],
  [SalesOrderStatus.CANCELLED]: [],
};

@Injectable()
export class QuotationsService {
  private readonly logger = new Logger(QuotationsService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly quotationRepository: QuotationRepository,
    private readonly quotationSequenceRepository: QuotationSequenceRepository,
    private readonly salesOrderRepository: SalesOrderRepository,
    private readonly salesOrderSequenceRepository: SalesOrderSequenceRepository,
    private readonly emailOutboxRepository: EmailOutboxRepository,
    private readonly activityLogRepository: QuotationActivityLogRepository,
    private readonly productRepository: ProductRepository,
    private readonly priceCalculatorService: PriceCalculatorService,
    private readonly dealsService: DealsService,
    private readonly dealRepository: DealRepository,
    private readonly roleRepository: RoleRepository,
    private readonly auditLogsService: AuditLogsService,
    private readonly redisService: RedisService,
    private readonly storageService: StorageService,
    private readonly pdfGeneratorService: PdfGeneratorService,
    private readonly emailOutboxProcessorService: EmailOutboxProcessorService,
    private readonly dataScopeService: DataScopeService,
    private readonly authorizationService: AuthorizationService,
    private readonly contactRepository: ContactRepository,
    private readonly companyRepository: CompanyRepository,
    private readonly leadRepository: LeadRepository,
    private readonly userRepository: UserRepository,
    @Optional() private readonly dashboardCacheService?: DashboardCacheService,
    @Optional()
    private readonly crmNotificationsService?: CrmNotificationsService,
    @Optional()
    private readonly discountApprovalRepository?: DiscountApprovalRepository,
  ) {}

  // ─────────────────────────────────────────────────────────────────────────────
  // Private Helper: Centralized Scope, Financial & Approval Capability Context
  // ─────────────────────────────────────────────────────────────────────────────
  private async resolveCallerContext(
    actor: AuthenticatedUser,
  ): Promise<CallerContext> {
    const actorId = new Types.ObjectId(actor.userId);
    const scope = await this.dataScopeService.resolveCallerDataScope(actor);

    const [
      hasCostView,
      canApproveQuotes,
      canEditDeals,
      canOverridePrice,
      activeRoles,
    ] = await Promise.all([
      this.authorizationService.hasPermissions(actor.roleIds, [
        PermissionKeys.PRODUCTS_COST_VIEW,
      ]),
      this.authorizationService.hasPermissions(actor.roleIds, [
        PermissionKeys.QUOTES_APPROVE,
      ]),
      this.authorizationService.hasPermissions(actor.roleIds, [
        PermissionKeys.DEALS_EDIT,
      ]),
      this.authorizationService.hasPermissions(actor.roleIds, [
        PermissionKeys.PRODUCTS_PRICE_OVERRIDE,
      ]),
      actor.roleIds?.length
        ? this.roleRepository.findActiveByIds(actor.roleIds)
        : Promise.resolve([]),
    ]);

    const roleKeys = new Set(activeRoles.map((r) => r.key.toLowerCase()));
    const isSuperAdmin = roleKeys.has(SystemRole.SUPER_ADMIN);
    let approvalTierCeiling = 0;
    if (
      roleKeys.has(SystemRole.SUPER_ADMIN) ||
      roleKeys.has(SystemRole.ADMIN) ||
      roleKeys.has(BUSINESS_HEAD_ROLE_KEY)
    ) {
      approvalTierCeiling = ApprovalTierLevel.TIER_3_DIRECTOR;
    } else if (
      roleKeys.has(SystemRole.FINANCE) ||
      roleKeys.has(SystemRole.SALES_HEAD)
    ) {
      approvalTierCeiling = ApprovalTierLevel.TIER_2_VP_FINANCE;
    } else if (roleKeys.has(SystemRole.SALES_MANAGER)) {
      approvalTierCeiling = ApprovalTierLevel.TIER_1_MANAGER;
    }

    return {
      actorId,
      scope,
      canViewCost: hasCostView && scope.canViewFinancial,
      canViewFinancial: scope.canViewFinancial,
      canApproveQuotes,
      canEditDeals,
      canOverridePrice,
      isSuperAdmin,
      approvalTierCeiling,
    };
  }

  private async findScopedQuotationOrFail(
    id: Types.ObjectId,
    scope: DataScope,
    session?: ClientSession,
    notFoundMessage = 'Quotation not found',
  ): Promise<QuotationLean> {
    const quote = await this.quotationRepository.findById(id, scope, session);
    if (!quote) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        notFoundMessage,
        HttpStatus.NOT_FOUND,
      );
    }
    if (!isCrmRecordInScope(quote, scope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You do not have permission to access this quotation outside your authorized scope.',
        HttpStatus.FORBIDDEN,
      );
    }
    return quote;
  }

  private async validateOwnerAssignment(
    requestedOwnerId: string | undefined,
    fallbackOwnerId: Types.ObjectId,
    ctx: CallerContext,
  ): Promise<Types.ObjectId> {
    if (!requestedOwnerId) {
      return fallbackOwnerId;
    }

    const targetOwnerId = new Types.ObjectId(requestedOwnerId);
    if (
      targetOwnerId.equals(ctx.actorId) ||
      targetOwnerId.equals(fallbackOwnerId)
    ) {
      return targetOwnerId;
    }

    if (ctx.scope.scopeLevel === 'SELF') {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You do not have permission to assign quotations to another user.',
        HttpStatus.FORBIDDEN,
      );
    }

    if (!isOwnerIdAllowedInScope(targetOwnerId, ctx.scope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Cannot assign quotation to an owner outside your reporting scope.',
        HttpStatus.FORBIDDEN,
      );
    }

    const targetUser = await this.userRepository.findById(targetOwnerId);
    if (
      !targetUser ||
      targetUser.deletedAt ||
      targetUser.status !== UserStatus.ACTIVE
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Target quotation owner must be an active user.',
        HttpStatus.BAD_REQUEST,
      );
    }

    return targetOwnerId;
  }

  private async validateAndResolveLinkedEntities(
    params: {
      contactId?: string;
      companyId?: string;
      dealId?: string | null;
      leadId?: string | null;
    },
    ctx: CallerContext,
    existingCompanyId: Types.ObjectId | null = null,
  ): Promise<{
    companyId: Types.ObjectId | null;
    contactId?: Types.ObjectId;
    dealId?: Types.ObjectId | null;
    leadId?: Types.ObjectId | null;
  }> {
    let resolvedContactCompanyId: Types.ObjectId | null = null;
    let contactObjectId: Types.ObjectId | undefined;
    if (params.contactId) {
      contactObjectId = new Types.ObjectId(params.contactId);
      const contact = await this.contactRepository.findById(contactObjectId);
      if (!contact) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Associated contact not found',
          HttpStatus.NOT_FOUND,
        );
      }
      if (!isEntityWithinDataScope(contact, ctx.scope)) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Associated contact is outside your authorized scope.',
          HttpStatus.FORBIDDEN,
        );
      }
      resolvedContactCompanyId = contact.companyId ?? null;
    }

    let resolvedDealCompanyId: Types.ObjectId | null = null;
    let dealObjectId: Types.ObjectId | null | undefined = undefined;
    if (params.dealId !== undefined) {
      if (params.dealId === null) {
        dealObjectId = null;
      } else {
        dealObjectId = new Types.ObjectId(params.dealId);
        const deal = await this.dealRepository.findById(dealObjectId);
        if (!deal) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Associated deal not found',
            HttpStatus.NOT_FOUND,
          );
        }
        if (!isEntityWithinDataScope(deal, ctx.scope)) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Associated deal is outside your authorized scope.',
            HttpStatus.FORBIDDEN,
          );
        }
        resolvedDealCompanyId = deal.companyId ?? null;
      }
    }

    let leadObjectId: Types.ObjectId | null | undefined = undefined;
    if (params.leadId !== undefined) {
      if (params.leadId === null) {
        leadObjectId = null;
      } else {
        leadObjectId = new Types.ObjectId(params.leadId);
        const lead = await this.leadRepository.findById(leadObjectId);
        if (!lead) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Associated lead not found',
            HttpStatus.NOT_FOUND,
          );
        }
        if (!isEntityWithinDataScope(lead, ctx.scope)) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Associated lead is outside your authorized scope.',
            HttpStatus.FORBIDDEN,
          );
        }
      }
    }

    let resolvedCompanyId: Types.ObjectId | null =
      resolvedDealCompanyId ??
      resolvedContactCompanyId ??
      existingCompanyId ??
      null;

    if (params.companyId) {
      const explicitCompanyId = new Types.ObjectId(params.companyId);
      const company = await this.companyRepository.findById(explicitCompanyId);
      if (!company) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Associated company not found',
          HttpStatus.NOT_FOUND,
        );
      }
      if (!isEntityWithinDataScope(company, ctx.scope)) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Associated company is outside your authorized scope.',
          HttpStatus.FORBIDDEN,
        );
      }
      if (
        resolvedDealCompanyId &&
        !resolvedDealCompanyId.equals(explicitCompanyId)
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Specified companyId does not match the linked deal company.',
          HttpStatus.BAD_REQUEST,
        );
      }
      resolvedCompanyId = explicitCompanyId;
    }

    return {
      companyId: resolvedCompanyId,
      contactId: contactObjectId,
      dealId: dealObjectId,
      leadId: leadObjectId,
    };
  }

  private async notifyPendingTierApprovers(params: {
    quoteId: Types.ObjectId;
    quoteNumber: string;
    tier: number;
    ownerId: Types.ObjectId;
    actorId: Types.ObjectId;
    title: string;
    message: string;
  }): Promise<void> {
    if (
      !this.crmNotificationsService ||
      typeof this.dataScopeService?.resolveReportingApproverUserIds !==
        'function'
    ) {
      return;
    }

    const preferredRoleKeys: readonly string[] =
      params.tier <= Number(ApprovalTierLevel.TIER_1_MANAGER)
        ? [
            SystemRole.SALES_MANAGER,
            SystemRole.SALES_HEAD,
            SystemRole.BUSINESS_HEAD,
          ]
        : params.tier === Number(ApprovalTierLevel.TIER_2_VP_FINANCE)
          ? [
              SystemRole.SALES_HEAD,
              SystemRole.FINANCE,
              SystemRole.BUSINESS_HEAD,
            ]
          : [
              SystemRole.BUSINESS_HEAD,
              SystemRole.ADMIN,
              SystemRole.SUPER_ADMIN,
            ];

    const approverIds = await this.dataScopeService
      .resolveReportingApproverUserIds(params.ownerId, preferredRoleKeys)
      .catch(() => [] as Types.ObjectId[]);

    for (const approverId of approverIds) {
      await this.crmNotificationsService.notifyUserSafe({
        recipientUserId: approverId,
        actorUserId: params.actorId,
        category: NotificationCategory.QUOTATION_APPROVAL,
        title: params.title,
        message: params.message,
        entityType: 'Quotation',
        entityId: params.quoteId,
      });
    }
  }

  private resolveApprovalStep(quote: QuotationLean): {
    sortedTiers: number[];
    activeTier: number;
    nextTier: number | undefined;
  } {
    const sortedTiers: number[] = (quote.requiredApprovalTiers || [])
      .map((tier) => Number(tier))
      .sort((a, b) => a - b);
    if (sortedTiers.length === 0) {
      const fallbackTier = Number(
        quote.currentApprovalTier || ApprovalTierLevel.TIER_1_MANAGER,
      );
      return {
        sortedTiers: [fallbackTier],
        activeTier: fallbackTier,
        nextTier: undefined,
      };
    }

    const currentTier = Number(quote.currentApprovalTier || sortedTiers[0]);
    const activeTier =
      sortedTiers.find((tier) => tier >= currentTier) ??
      sortedTiers[sortedTiers.length - 1];
    const nextTier = sortedTiers.find((tier) => tier > activeTier);
    return { sortedTiers, activeTier, nextTier };
  }

  private assertApprovalTierAuthority(
    quote: QuotationLean,
    ctx: CallerContext,
  ): { activeTier: number; nextTier: number | undefined } {
    const { activeTier, nextTier } = this.resolveApprovalStep(quote);

    if (ctx.approvalTierCeiling < activeTier) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Quotation requires Tier ${activeTier} management approval.`,
        HttpStatus.FORBIDDEN,
      );
    }

    return { activeTier, nextTier };
  }

  private extractRefObjectId(value: unknown): Types.ObjectId | null {
    if (!value) {
      return null;
    }
    if (value instanceof Types.ObjectId) {
      return value;
    }
    if (typeof value === 'string' && Types.ObjectId.isValid(value)) {
      return new Types.ObjectId(value);
    }
    if (typeof value === 'object' && '_id' in value) {
      return this.extractRefObjectId((value as { _id?: unknown })._id);
    }
    if (
      typeof value === 'object' &&
      'id' in value &&
      typeof (value as { id?: unknown }).id === 'string'
    ) {
      return this.extractRefObjectId((value as { id: string }).id);
    }
    return null;
  }

  private toMinorByCurrency(majorAmount: number, currency: string): number {
    const code = validateCurrency(currency);
    const precision = CURRENCY_PRECISION_MAP[code] ?? 2;
    const normalized = new Decimal(
      Math.max(0, Number.isFinite(majorAmount) ? majorAmount : 0),
    )
      .toDecimalPlaces(precision, Decimal.ROUND_HALF_UP)
      .toFixed(precision);
    return parseDecimalStringToMinor(normalized, code);
  }

  private async validateApprovedDiscountOverride(params: {
    discountApprovalId: string | Types.ObjectId;
    productId: Types.ObjectId;
    productName: string;
    currency: string;
    quantity: number;
    effectiveUnitPrice: number;
    discountPercent: number;
    discountedUnitPrice: number;
    requiresPriceOverrideTier: boolean;
    ctx: CallerContext;
    quoteContext?: {
      allowedQuotationIds?: Types.ObjectId[];
      quoteOwnerId?: Types.ObjectId;
      dealId?: Types.ObjectId | null;
      companyId?: Types.ObjectId | null;
    };
  }): Promise<Types.ObjectId> {
    const rawId =
      params.discountApprovalId instanceof Types.ObjectId
        ? params.discountApprovalId.toString()
        : String(params.discountApprovalId);
    if (!Types.ObjectId.isValid(rawId)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Invalid discountApprovalId format for ${params.productName}.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!this.discountApprovalRepository) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Discount approval verification service is unavailable.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const approvalId = new Types.ObjectId(rawId);
    const approval = await this.discountApprovalRepository.findById(approvalId);
    if (!approval) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Referenced discount approval request (${rawId}) was not found.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (approval.status !== DiscountApprovalRequestStatus.APPROVED) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Discount approval request ${approval.requestNumber} is ${approval.status}; only APPROVED requests can be applied.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      !approval.expiresAt ||
      new Date(approval.expiresAt).getTime() <= Date.now()
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Discount approval request ${approval.requestNumber} has expired.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!approval.productId || !approval.productId.equals(params.productId)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Discount approval request ${approval.requestNumber} belongs to a different product.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      (approval.currency || 'INR').toUpperCase() !==
      params.currency.toUpperCase()
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Discount approval request ${approval.requestNumber} currency (${approval.currency}) does not match quotation currency (${params.currency}).`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      params.discountPercent >
      Number(approval.requestedDiscountPercent ?? 0) + 0.0001
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Requested discount (${params.discountPercent}%) on ${params.productName} exceeds approved discount (${approval.requestedDiscountPercent}%).`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      params.discountedUnitPrice + 0.000001 <
      Number(approval.requestedUnitPrice ?? 0)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Resulting unit price (${params.discountedUnitPrice}) on ${params.productName} is below the approved override unit price (${approval.requestedUnitPrice}).`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (params.requiresPriceOverrideTier) {
      if (approval.requiredTier !== DiscountApprovalTier.PRICE_OVERRIDE) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Discount approval ${approval.requestNumber} (${approval.requiredTier}) does not authorize a PRICE_OVERRIDE below floor/manager limits.`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    const effectiveQuoteOwnerId =
      params.quoteContext?.quoteOwnerId ?? params.ctx.actorId;
    const ownerOrRequesterMatches =
      approval.requestedBy.equals(effectiveQuoteOwnerId) ||
      approval.ownerId.equals(effectiveQuoteOwnerId) ||
      approval.requestedBy.equals(params.ctx.actorId);
    if (!ownerOrRequesterMatches) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Discount approval ${approval.requestNumber} belongs to another sales owner/requester.`,
        HttpStatus.FORBIDDEN,
      );
    }

    if (!isUnrestrictedOrgScope(params.ctx.scope)) {
      const inCallerScope =
        isOwnerIdAllowedInScope(approval.ownerId, params.ctx.scope) ||
        isOwnerIdAllowedInScope(approval.requestedBy, params.ctx.scope);
      if (!inCallerScope) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          `Discount approval ${approval.requestNumber} is outside your authorized DataScope.`,
          HttpStatus.FORBIDDEN,
        );
      }
    }

    const scopedQuotationId = approval.quotationId;
    if (scopedQuotationId) {
      const allowedIds = params.quoteContext?.allowedQuotationIds ?? [];
      const matchesQuotationScope = allowedIds.some((qid) =>
        qid.equals(scopedQuotationId),
      );
      if (!matchesQuotationScope) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Discount approval ${approval.requestNumber} is scoped to a different quotation.`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    if (approval.dealId) {
      if (
        !params.quoteContext?.dealId ||
        !approval.dealId.equals(params.quoteContext.dealId)
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Discount approval ${approval.requestNumber} is scoped to a different deal.`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    if (approval.companyId) {
      if (
        !params.quoteContext?.companyId ||
        !approval.companyId.equals(params.quoteContext.companyId)
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Discount approval ${approval.requestNumber} is scoped to a different company.`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    if (!approval.reviewedBy) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Discount approval ${approval.requestNumber} is missing a verified approver record.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const isSelfApprovedDiscount =
      approval.reviewedBy.equals(approval.requestedBy) ||
      approval.reviewedBy.equals(effectiveQuoteOwnerId);
    if (isSelfApprovedDiscount && !params.ctx.isSuperAdmin) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        `Separation of duties: Self-approved discount request ${approval.requestNumber} cannot be applied to a quotation.`,
        HttpStatus.FORBIDDEN,
      );
    }

    const approverUser = await this.userRepository.findById(
      approval.reviewedBy,
    );
    if (approverUser === null) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Approver account for discount request ${approval.requestNumber} no longer exists.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    if (approverUser !== undefined) {
      if (approverUser.deletedAt || approverUser.status !== UserStatus.ACTIVE) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Approver for discount request ${approval.requestNumber} is inactive or deleted.`,
          HttpStatus.BAD_REQUEST,
        );
      }

      const requiredPerms =
        approval.requiredTier === DiscountApprovalTier.PRICE_OVERRIDE
          ? [
              PermissionKeys.PRODUCTS_DISCOUNT_APPROVE,
              PermissionKeys.PRODUCTS_PRICE_OVERRIDE,
            ]
          : [PermissionKeys.PRODUCTS_DISCOUNT_APPROVE];
      const approverAuthorized = await this.authorizationService.hasPermissions(
        approverUser.roleIds ?? [],
        requiredPerms,
      );
      if (!approverAuthorized) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          `Approver for ${approval.requestNumber} lacks required pricing approval authority.`,
          HttpStatus.FORBIDDEN,
        );
      }
    }

    return approvalId;
  }

  private async buildPricedItemsAndTotals(
    rawItems: ReadonlyArray<{
      _id?: Types.ObjectId;
      productId: string | Types.ObjectId;
      quantity?: number;
      quantityScaled?: number;
      discountPercent?: number;
      discountBasisPoints?: number;
      discountApprovalId?: string | Types.ObjectId | null;
    }>,
    currency: string,
    sellerState: string,
    buyerState: string,
    ctx: CallerContext,
    session?: ClientSession,
    preserveExistingItemIds = false,
    quoteContext?: {
      allowedQuotationIds?: Types.ObjectId[];
      quoteOwnerId?: Types.ObjectId;
      dealId?: Types.ObjectId | null;
      companyId?: Types.ObjectId | null;
    },
  ): Promise<{
    processedItems: QuotationItem[];
    subtotalMinor: number;
    totalDiscountMinor: number;
    taxableAmountMinor: number;
    cgstAmountMinor: number;
    sgstAmountMinor: number;
    igstAmountMinor: number;
    totalTaxAmountMinor: number;
    grandTotalMinor: number;
    totalMrrMinor: number;
    totalArrMinor: number;
    isInterState: boolean;
    requiresProductManagerApproval: boolean;
    appliedDiscountApprovalIds: string[];
  }> {
    const code = validateCurrency(currency);
    const precision = CURRENCY_PRECISION_MAP[code] ?? 2;
    const sState = sellerState.trim().toUpperCase();
    const bState = buyerState.trim().toUpperCase();
    const isInterState = sState !== bState;
    const isManagerOrAdmin =
      ctx.approvalTierCeiling >= Number(ApprovalTierLevel.TIER_1_MANAGER) ||
      ctx.canApproveQuotes;

    const processedItems: QuotationItem[] = [];
    const appliedDiscountApprovalIds: string[] = [];
    let subtotalMinor = 0;
    let totalDiscountMinor = 0;
    let taxableAmountMinor = 0;
    let cgstAmountMinor = 0;
    let sgstAmountMinor = 0;
    let igstAmountMinor = 0;
    let totalTaxAmountMinor = 0;
    let grandTotalMinor = 0;
    let totalMrrMinor = 0;
    let totalArrMinor = 0;
    let requiresProductManagerApproval = false;

    for (const itemDto of rawItems) {
      const productId = new Types.ObjectId(itemDto.productId);
      const product = await this.productRepository.findById(productId, session);
      if (!product) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          `Product not found: ${itemDto.productId.toString()}`,
          HttpStatus.NOT_FOUND,
        );
      }

      const qty =
        itemDto.quantity !== undefined
          ? Number(itemDto.quantity)
          : itemDto.quantityScaled !== undefined
            ? Number(itemDto.quantityScaled / QUANTITY_SCALE)
            : 1;
      const discountPercent =
        itemDto.discountPercent !== undefined
          ? Number(itemDto.discountPercent)
          : itemDto.discountBasisPoints !== undefined
            ? Number(itemDto.discountBasisPoints / 100)
            : 0;

      const effectiveUnitPrice =
        this.priceCalculatorService.resolveEffectiveUnitPrice(
          {
            unitPrice: Number(product.unitPrice || 0),
            pricingTiers: product.pricingTiers,
          },
          qty,
          precision,
        );

      const guardrail = this.priceCalculatorService.evaluateDiscountGuardrail(
        {
          floorPrice: Number(product.floorPrice ?? 0),
          repMaxDiscountPercent: Number(
            product.repMaxDiscountPercent ??
              DEFAULT_APPROVAL_THRESHOLDS.repMaxDiscountPercent,
          ),
          managerMaxDiscountPercent: Number(
            product.managerMaxDiscountPercent ??
              DEFAULT_APPROVAL_THRESHOLDS.managerMaxDiscountPercent,
          ),
        },
        discountPercent,
        effectiveUnitPrice,
        isManagerOrAdmin,
        precision,
      );

      let validatedDiscountApprovalId: Types.ObjectId | null = null;
      if (itemDto.discountApprovalId) {
        validatedDiscountApprovalId =
          await this.validateApprovedDiscountOverride({
            discountApprovalId: itemDto.discountApprovalId,
            productId,
            productName: product.name,
            currency: code,
            quantity: qty,
            effectiveUnitPrice,
            discountPercent,
            discountedUnitPrice: guardrail.unitPriceAfterDiscount,
            requiresPriceOverrideTier:
              guardrail.status === DiscountApprovalStatus.REJECTED_FLOOR_BREACH,
            ctx,
            quoteContext,
          });
        appliedDiscountApprovalIds.push(validatedDiscountApprovalId.toString());
      } else {
        if (guardrail.status === DiscountApprovalStatus.REJECTED_FLOOR_BREACH) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            guardrail.reason ||
              `Requested discount (${discountPercent}%) on ${product.name} violates pricing guardrails. An approved PRICE_OVERRIDE request is required.`,
            HttpStatus.BAD_REQUEST,
          );
        }
        if (
          guardrail.status === DiscountApprovalStatus.MANAGER_APPROVAL_REQUIRED
        ) {
          requiresProductManagerApproval = true;
        }
      }

      const unitPriceMinor = this.toMinorByCurrency(effectiveUnitPrice, code);
      const costPriceMinor = this.toMinorByCurrency(
        Number(product.costPrice || 0),
        code,
      );
      const quantityScaled = scaleQuantity(qty);
      const discountBasisPoints = Math.round(discountPercent * 100);
      const taxRatePercent = Number(product.taxRate ?? 18);
      const taxBasisPoints = Math.round(taxRatePercent * 100);
      const isTaxInclusive = Boolean(product.isTaxInclusive);

      const lineSubtotalMinor = new Decimal(unitPriceMinor)
        .times(quantityScaled)
        .dividedBy(QUANTITY_SCALE)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber();
      const discountMinor = new Decimal(lineSubtotalMinor)
        .times(discountBasisPoints)
        .dividedBy(10000)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber();
      const postDiscountMinor = Math.max(0, lineSubtotalMinor - discountMinor);

      const gst = this.priceCalculatorService.computeGstSplit(
        fromMinorUnits(postDiscountMinor, code),
        taxRatePercent,
        isTaxInclusive,
        sState,
        bState,
        precision,
      );

      const totalTaxMinor = this.toMinorByCurrency(gst.totalTax, code);
      let netLineTotalMinor: number;
      let lineGrandTotalMinor: number;
      if (isTaxInclusive) {
        lineGrandTotalMinor = postDiscountMinor;
        netLineTotalMinor = Math.max(0, lineGrandTotalMinor - totalTaxMinor);
      } else {
        netLineTotalMinor = postDiscountMinor;
        lineGrandTotalMinor = netLineTotalMinor + totalTaxMinor;
      }

      let cgstMinor = 0;
      let sgstMinor = 0;
      let igstMinor = 0;
      if (isInterState) {
        igstMinor = totalTaxMinor;
      } else {
        cgstMinor = this.toMinorByCurrency(gst.cgstAmount, code);
        sgstMinor = Math.max(0, totalTaxMinor - cgstMinor);
      }

      processedItems.push({
        _id:
          preserveExistingItemIds && itemDto._id
            ? itemDto._id
            : new Types.ObjectId(),
        productId,
        name: product.name,
        sku: product.sku,
        hsnSacCode: product.hsnSacCode ?? null,
        type: product.type || 'PRODUCT',
        quantityScaled,
        unitPriceMinor,
        costPriceMinor,
        discountBasisPoints,
        discountMinor,
        netLineTotalMinor,
        taxBasisPoints,
        cgstMinor,
        sgstMinor,
        igstMinor,
        totalTaxMinor,
        lineGrandTotalMinor,
        discountApprovalId: validatedDiscountApprovalId,
      });

      subtotalMinor += lineSubtotalMinor;
      totalDiscountMinor += discountMinor;
      taxableAmountMinor += netLineTotalMinor;
      cgstAmountMinor += cgstMinor;
      sgstAmountMinor += sgstMinor;
      igstAmountMinor += igstMinor;
      totalTaxAmountMinor += totalTaxMinor;
      grandTotalMinor += lineGrandTotalMinor;

      const rawCycle =
        product.billingCycle?.toUpperCase() || BillingCycle.ONE_OFF;
      const normalizedCycle =
        rawCycle === 'ANNUAL' || rawCycle === 'YEARLY'
          ? BillingCycle.ANNUALLY
          : (rawCycle as BillingCycle);
      const pricingType =
        product.pricingType ??
        (normalizedCycle !== BillingCycle.ONE_OFF
          ? PricingType.RECURRING
          : PricingType.ONE_TIME);
      const rec = this.priceCalculatorService.calculateRecurringRevenue(
        fromMinorUnits(netLineTotalMinor, code),
        pricingType,
        normalizedCycle,
        precision,
      );
      totalMrrMinor += this.toMinorByCurrency(rec.mrr, code);
      totalArrMinor += this.toMinorByCurrency(rec.arr, code);
    }

    return {
      processedItems,
      subtotalMinor,
      totalDiscountMinor,
      taxableAmountMinor,
      cgstAmountMinor,
      sgstAmountMinor,
      igstAmountMinor,
      totalTaxAmountMinor,
      grandTotalMinor,
      totalMrrMinor,
      totalArrMinor,
      isInterState,
      requiresProductManagerApproval,
      appliedDiscountApprovalIds,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 1. Create Quotation (Draft v1)
  // ─────────────────────────────────────────────────────────────────────────────
  async create(
    dto: CreateQuotationDto,
    actor: AuthenticatedUser,
    metadata?: ClientMetadata,
  ): Promise<QuotationResponse> {
    const ctx = await this.resolveCallerContext(actor);

    const currency = validateCurrency(dto.currency || 'INR');
    const quoteDate = new Date();
    const expiryDate = new Date(dto.expiryDate);

    if (expiryDate <= quoteDate) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Expiry date must be in the future',
        HttpStatus.BAD_REQUEST,
      );
    }

    const sellerState = (dto.sellerState || 'DL').trim().toUpperCase();
    const buyerState = dto.buyerState.trim().toUpperCase();

    const linked = await this.validateAndResolveLinkedEntities(
      {
        contactId: dto.contactId,
        companyId: dto.companyId,
        dealId: dto.dealId,
        leadId: dto.leadId,
      },
      ctx,
    );

    const resolvedOwnerId = await this.validateOwnerAssignment(
      dto.ownerId,
      ctx.actorId,
      ctx,
    );

    // Process line items & CPQ calculations
    const {
      processedItems,
      subtotalMinor,
      totalDiscountMinor,
      taxableAmountMinor,
      cgstAmountMinor,
      sgstAmountMinor,
      igstAmountMinor,
      totalTaxAmountMinor,
      grandTotalMinor,
      totalMrrMinor,
      totalArrMinor,
      isInterState,
      requiresProductManagerApproval,
      appliedDiscountApprovalIds,
    } = await this.buildPricedItemsAndTotals(
      dto.items,
      currency,
      sellerState,
      buyerState,
      ctx,
      undefined,
      false,
      {
        allowedQuotationIds: [],
        quoteOwnerId: resolvedOwnerId,
        dealId: linked.dealId ?? null,
        companyId: linked.companyId ?? null,
      },
    );

    const requiredApprovalTiers = this.determineApprovalTiers(
      totalDiscountMinor,
      subtotalMinor,
      grandTotalMinor,
      requiresProductManagerApproval,
    );

    const quoteNumber =
      await this.quotationSequenceRepository.getNextSequence();
    const quoteId = new Types.ObjectId();

    const portalTokenRaw = randomBytes(32).toString('hex');
    const portalTokenHash = createHash('sha256')
      .update(portalTokenRaw)
      .digest('hex');

    const quoteDoc = {
      _id: quoteId,
      quoteNumber,
      title: dto.title || `Quotation ${quoteNumber}`,
      parentQuoteId: null,
      rootQuoteId: quoteId,
      revisionNumber: 1,
      isLatestRevision: true,
      companyId: linked.companyId,
      contactId: new Types.ObjectId(dto.contactId),
      ownerId: resolvedOwnerId,
      dealId: linked.dealId ?? null,
      leadId: linked.leadId ?? null,
      status: QuotationStatus.DRAFT,
      approvalStatus:
        requiredApprovalTiers.length > 0
          ? QuotationApprovalStatus.NOT_SUBMITTED
          : QuotationApprovalStatus.NOT_REQUIRED,
      requiredApprovalTiers,
      currentApprovalTier:
        requiredApprovalTiers.length > 0 ? requiredApprovalTiers[0] : 1,
      quoteDate,
      expiryDate,
      items: processedItems,
      subtotalMinor,
      totalDiscountMinor,
      taxableAmountMinor,
      cgstAmountMinor,
      sgstAmountMinor,
      igstAmountMinor,
      totalTaxAmountMinor,
      grandTotalMinor,
      currency,
      sellerState,
      buyerState,
      isInterState,
      totalMrrMinor,
      totalArrMinor,
      portalTokenHash,
      portalTokenExpiresAt: expiryDate,
      portalTokenUsed: false,
      portalTokenRevoked: false,
      termsAndConditions: dto.termsAndConditions || null,
      notes: dto.notes || null,
      createdBy: ctx.actorId,
      updatedBy: ctx.actorId,
    };

    const created = await this.quotationRepository.create(quoteDoc);

    await this.activityLogRepository.logActivity(
      linked.companyId,
      quoteId,
      'CREATED',
      'Quotation draft created',
      ctx.actorId,
      { quoteNumber, grandTotalMinor, itemsCount: processedItems.length },
    );

    await this.auditLogsService.createAuditLog({
      actorId: ctx.actorId,
      action: AuditAction.QUOTATION_CREATED,
      targetId: quoteId,
      targetModel: AuditTargetModel.QUOTATION,
      details: {
        quoteNumber,
        grandTotalMinor,
        currency,
        ...(appliedDiscountApprovalIds.length > 0
          ? { appliedDiscountApprovalIds }
          : {}),
      },
      ipAddress: metadata?.ipAddress ?? null,
      userAgent: metadata?.userAgent ?? null,
    });

    const populated = await this.quotationRepository.findById(
      quoteId,
      ctx.scope,
    );
    return QuotationMapper.toResponse(
      populated || created,
      ctx.canViewCost,
      ctx.canViewFinancial,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 2. Find All Quotations (Paginated & DataScoped)
  // ─────────────────────────────────────────────────────────────────────────────
  async findAll(query: ListQuotationsQueryDto, actor: AuthenticatedUser) {
    const ctx = await this.resolveCallerContext(actor);

    if (
      query.ownerId &&
      !isOwnerIdAllowedInScope(new Types.ObjectId(query.ownerId), ctx.scope)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Cannot query quotations owned by users outside your scope.',
        HttpStatus.FORBIDDEN,
      );
    }

    const result = await this.quotationRepository.findAllWithPagination(
      ctx.scope,
      query,
    );
    return {
      data: QuotationMapper.toResponseList(
        result.data,
        ctx.canViewCost,
        ctx.canViewFinancial,
      ),
      meta: result.meta,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 3. Find Expired Quotations
  // ─────────────────────────────────────────────────────────────────────────────
  async findExpired(query: ListQuotationsQueryDto, actor: AuthenticatedUser) {
    const ctx = await this.resolveCallerContext(actor);
    const result = await this.quotationRepository.findExpired(ctx.scope, query);
    return {
      data: QuotationMapper.toResponseList(
        result.data,
        ctx.canViewCost,
        ctx.canViewFinancial,
      ),
      meta: result.meta,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 4. Find Summary Dashboard Metrics ($facet, DataScoped + Financial Redaction)
  // ─────────────────────────────────────────────────────────────────────────────
  async findSummary(actor: AuthenticatedUser) {
    const ctx = await this.resolveCallerContext(actor);
    const summary = await this.quotationRepository.getSummary(ctx.scope);

    if (ctx.canViewFinancial) {
      return summary;
    }

    return {
      byStatus: summary.byStatus.map((entry) => ({
        _id: entry._id,
        count: entry.count,
        totalValueMinor: 0,
      })),
      byApprovalStatus: summary.byApprovalStatus,
      pipelineMetrics: summary.pipelineMetrics.map((m) => ({
        _id: m._id,
        totalQuotations: m.totalQuotations,
        totalPipelineMinor: 0,
        averageDiscountMinor: null,
      })),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 5. Find Single Quotation by ID
  // ─────────────────────────────────────────────────────────────────────────────
  async findById(
    id: Types.ObjectId,
    actor: AuthenticatedUser,
  ): Promise<QuotationResponse> {
    const ctx = await this.resolveCallerContext(actor);
    const quote = await this.findScopedQuotationOrFail(id, ctx.scope);
    return QuotationMapper.toResponse(
      quote,
      ctx.canViewCost,
      ctx.canViewFinancial,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 6. Update Quotation
  // ─────────────────────────────────────────────────────────────────────────────
  async update(
    id: Types.ObjectId,
    dto: UpdateQuotationDto,
    actor: AuthenticatedUser,
    metadata?: ClientMetadata,
  ): Promise<QuotationResponse> {
    const ctx = await this.resolveCallerContext(actor);
    const quote = await this.findScopedQuotationOrFail(id, ctx.scope);

    if (
      quote.status !== QuotationStatus.DRAFT &&
      quote.status !== QuotationStatus.PENDING_APPROVAL
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot edit quotation in ${quote.status} status. Spawn a revision instead.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const updateData: Record<string, unknown> = {
      updatedBy: ctx.actorId,
    };

    if (dto.title !== undefined) updateData.title = dto.title;

    if (
      dto.contactId !== undefined ||
      dto.dealId !== undefined ||
      dto.leadId !== undefined
    ) {
      const linked = await this.validateAndResolveLinkedEntities(
        {
          contactId: dto.contactId,
          dealId: dto.dealId === undefined ? undefined : dto.dealId || null,
          leadId: dto.leadId === undefined ? undefined : dto.leadId || null,
        },
        ctx,
        quote.companyId ?? null,
      );
      if (linked.contactId !== undefined) {
        updateData.contactId = linked.contactId;
      }
      if (linked.dealId !== undefined) {
        updateData.dealId = linked.dealId;
      }
      if (linked.leadId !== undefined) {
        updateData.leadId = linked.leadId;
      }
      updateData.companyId = linked.companyId;
    }

    if (dto.ownerId !== undefined) {
      updateData.ownerId = await this.validateOwnerAssignment(
        dto.ownerId,
        quote.ownerId,
        ctx,
      );
    }

    if (dto.termsAndConditions !== undefined)
      updateData.termsAndConditions = dto.termsAndConditions;
    if (dto.notes !== undefined) updateData.notes = dto.notes;

    if (dto.expiryDate !== undefined) {
      const newExpiry = new Date(dto.expiryDate);
      if (newExpiry <= new Date()) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Expiry date must be in the future',
          HttpStatus.BAD_REQUEST,
        );
      }
      updateData.expiryDate = newExpiry;
      updateData.portalTokenExpiresAt = newExpiry;
    }

    let appliedDiscountApprovalIds: string[] = [];
    if (dto.items || dto.buyerState || dto.sellerState || dto.currency) {
      const currency = validateCurrency(
        dto.currency || quote.currency || 'INR',
      );
      const sellerState = (dto.sellerState || quote.sellerState || 'DL')
        .trim()
        .toUpperCase();
      const buyerState = (dto.buyerState || quote.buyerState)
        .trim()
        .toUpperCase();

      const itemsToProcess = dto.items || quote.items;
      const effectiveOwnerId =
        (updateData.ownerId as Types.ObjectId | undefined) ?? quote.ownerId;
      const effectiveDealId =
        updateData.dealId !== undefined
          ? (updateData.dealId as Types.ObjectId | null)
          : (this.extractRefObjectId(quote.dealId) ?? null);
      const effectiveCompanyId =
        updateData.companyId !== undefined
          ? (updateData.companyId as Types.ObjectId | null)
          : (this.extractRefObjectId(quote.companyId) ?? null);
      const {
        processedItems,
        subtotalMinor,
        totalDiscountMinor,
        taxableAmountMinor,
        cgstAmountMinor,
        sgstAmountMinor,
        igstAmountMinor,
        totalTaxAmountMinor,
        grandTotalMinor,
        totalMrrMinor,
        totalArrMinor,
        isInterState,
        requiresProductManagerApproval,
        appliedDiscountApprovalIds: resolvedApprovalIds,
      } = await this.buildPricedItemsAndTotals(
        itemsToProcess,
        currency,
        sellerState,
        buyerState,
        ctx,
        undefined,
        !dto.items,
        {
          allowedQuotationIds: [quote._id],
          quoteOwnerId: effectiveOwnerId,
          dealId: effectiveDealId,
          companyId: effectiveCompanyId,
        },
      );
      appliedDiscountApprovalIds = resolvedApprovalIds;

      updateData.currency = currency;
      updateData.sellerState = sellerState;
      updateData.buyerState = buyerState;
      updateData.isInterState = isInterState;
      updateData.items = processedItems;
      updateData.subtotalMinor = subtotalMinor;
      updateData.totalDiscountMinor = totalDiscountMinor;
      updateData.taxableAmountMinor = taxableAmountMinor;
      updateData.cgstAmountMinor = cgstAmountMinor;
      updateData.sgstAmountMinor = sgstAmountMinor;
      updateData.igstAmountMinor = igstAmountMinor;
      updateData.totalTaxAmountMinor = totalTaxAmountMinor;
      updateData.grandTotalMinor = grandTotalMinor;
      updateData.totalMrrMinor = totalMrrMinor;
      updateData.totalArrMinor = totalArrMinor;

      const requiredApprovalTiers = this.determineApprovalTiers(
        totalDiscountMinor,
        subtotalMinor,
        grandTotalMinor,
        requiresProductManagerApproval,
      );
      updateData.requiredApprovalTiers = requiredApprovalTiers;
      updateData.currentApprovalTier =
        requiredApprovalTiers.length > 0 ? requiredApprovalTiers[0] : 1;
      updateData.approvalStatus =
        requiredApprovalTiers.length > 0
          ? QuotationApprovalStatus.NOT_SUBMITTED
          : QuotationApprovalStatus.NOT_REQUIRED;
      if (quote.status === QuotationStatus.PENDING_APPROVAL) {
        updateData.status = QuotationStatus.DRAFT;
      }
    }

    const updated = await this.quotationRepository.updateById(
      id,
      ctx.scope,
      updateData,
    );
    if (!updated) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Quotation update conflict or version mismatch. Please retry.',
        HttpStatus.CONFLICT,
      );
    }

    await this.activityLogRepository.logActivity(
      updated.companyId ?? null,
      id,
      'UPDATED',
      'Quotation updated',
      ctx.actorId,
      { grandTotalMinor: updated.grandTotalMinor },
    );

    await this.auditLogsService.createAuditLog({
      actorId: ctx.actorId,
      action: AuditAction.QUOTATION_UPDATED,
      targetId: id,
      targetModel: AuditTargetModel.QUOTATION,
      details:
        appliedDiscountApprovalIds.length > 0
          ? { appliedDiscountApprovalIds }
          : undefined,
      ipAddress: metadata?.ipAddress ?? null,
      userAgent: metadata?.userAgent ?? null,
    });

    return QuotationMapper.toResponse(
      updated,
      ctx.canViewCost,
      ctx.canViewFinancial,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 7. Update Quotation Status
  // ─────────────────────────────────────────────────────────────────────────────
  async updateStatus(
    id: Types.ObjectId,
    dto: UpdateQuotationStatusDto,
    actor: AuthenticatedUser,
    metadata?: ClientMetadata,
  ): Promise<QuotationResponse> {
    const ctx = await this.resolveCallerContext(actor);
    const quote = await this.findScopedQuotationOrFail(id, ctx.scope);

    const currentStatus = quote.status;
    const targetStatus = dto.status;

    const validTransitions: Record<QuotationStatus, QuotationStatus[]> = {
      [QuotationStatus.DRAFT]: [
        QuotationStatus.PENDING_APPROVAL,
        QuotationStatus.SENT,
        QuotationStatus.CANCELLED,
      ],
      [QuotationStatus.PENDING_APPROVAL]: [
        QuotationStatus.APPROVED,
        QuotationStatus.REJECTED,
        QuotationStatus.CANCELLED,
      ],
      [QuotationStatus.APPROVED]: [
        QuotationStatus.SENT,
        QuotationStatus.CANCELLED,
      ],
      [QuotationStatus.SENT]: [
        QuotationStatus.VIEWED,
        QuotationStatus.ACCEPTED,
        QuotationStatus.REJECTED,
        QuotationStatus.EXPIRED,
        QuotationStatus.CANCELLED,
      ],
      [QuotationStatus.VIEWED]: [
        QuotationStatus.ACCEPTED,
        QuotationStatus.REJECTED,
        QuotationStatus.EXPIRED,
        QuotationStatus.CANCELLED,
      ],
      [QuotationStatus.ACCEPTED]: [QuotationStatus.CANCELLED],
      [QuotationStatus.REJECTED]: [],
      [QuotationStatus.EXPIRED]: [QuotationStatus.SENT],
      [QuotationStatus.SUPERSEDED]: [],
      [QuotationStatus.CANCELLED]: [],
    };

    const allowed = validTransitions[currentStatus] || [];
    if (!allowed.includes(targetStatus)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Invalid status transition from ${currentStatus} to ${targetStatus}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const requiresApproval = (quote.requiredApprovalTiers?.length ?? 0) > 0;
    const updateData: Record<string, unknown> = {
      status: targetStatus,
      updatedBy: ctx.actorId,
    };

    if (targetStatus === QuotationStatus.CANCELLED && quote.convertedToOrder) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot cancel a quotation that has already been converted to a Sales Order.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      currentStatus === QuotationStatus.EXPIRED &&
      targetStatus === QuotationStatus.SENT &&
      quote.expiryDate &&
      new Date() > new Date(quote.expiryDate)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Quotation validity has expired. Extend validity before resending.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (targetStatus === QuotationStatus.APPROVED) {
      if (!ctx.canApproveQuotes) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'QUOTES_APPROVE permission is required to approve quotations.',
          HttpStatus.FORBIDDEN,
        );
      }
      if (
        quote.ownerId &&
        quote.ownerId.toString() === ctx.actorId.toString()
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Self-approval prohibition: You cannot approve your own quotation.',
          HttpStatus.FORBIDDEN,
        );
      }
      const { nextTier } = this.assertApprovalTierAuthority(quote, ctx);
      if (nextTier !== undefined) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          `Sequential tier approval required: final APPROVED status cannot be skipped before Tier ${nextTier} review.`,
          HttpStatus.FORBIDDEN,
        );
      }
      updateData.approvalStatus = QuotationApprovalStatus.APPROVED;
    }

    if (
      (targetStatus === QuotationStatus.SENT ||
        targetStatus === QuotationStatus.ACCEPTED) &&
      ((requiresApproval &&
        quote.approvalStatus !== QuotationApprovalStatus.APPROVED) ||
        quote.approvalStatus === QuotationApprovalStatus.PENDING_APPROVAL ||
        quote.approvalStatus === QuotationApprovalStatus.NOT_SUBMITTED ||
        quote.approvalStatus === QuotationApprovalStatus.REJECTED ||
        quote.status === QuotationStatus.PENDING_APPROVAL)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Quotation requires management approval before it can be sent or accepted.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (targetStatus === QuotationStatus.ACCEPTED) {
      if (quote.dealId && !ctx.canEditDeals) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'DEALS_EDIT permission is required to accept a deal-linked quotation and close the deal.',
          HttpStatus.FORBIDDEN,
        );
      }
      updateData.acceptedAt = new Date();
    } else if (targetStatus === QuotationStatus.REJECTED) {
      updateData.rejectedAt = new Date();
      if (dto.rejectionReason) updateData.rejectionReason = dto.rejectionReason;
    } else if (
      targetStatus === QuotationStatus.CANCELLED ||
      targetStatus === QuotationStatus.EXPIRED
    ) {
      updateData.portalTokenRevoked = true;
    }

    let updated: QuotationLean | null = null;
    if (
      targetStatus === QuotationStatus.ACCEPTED &&
      quote.dealId &&
      typeof this.connection?.startSession === 'function'
    ) {
      const session = await this.connection.startSession();
      try {
        await session.withTransaction(async (txSession: ClientSession) => {
          updated = await this.quotationRepository.updateById(
            id,
            ctx.scope,
            updateData,
            txSession,
          );
          if (!updated) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              'Failed to update status due to concurrency conflict.',
              HttpStatus.CONFLICT,
            );
          }
          await this.dealServiceCloseDealWon(
            quote.dealId!,
            ctx.actorId,
            quote._id,
            txSession,
            ctx.scope,
          );
        });
      } finally {
        await session.endSession();
      }
      await this.invalidateDealCachesSafe(quote.dealId.toString());
    } else {
      updated = await this.quotationRepository.updateById(
        id,
        ctx.scope,
        updateData,
      );
      if (!updated) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Failed to update status due to concurrency conflict.',
          HttpStatus.CONFLICT,
        );
      }

      if (targetStatus === QuotationStatus.ACCEPTED && quote.dealId) {
        await this.dealServiceCloseDealWon(
          quote.dealId,
          ctx.actorId,
          quote._id,
          undefined,
          ctx.scope,
        );
        await this.invalidateDealCachesSafe(quote.dealId.toString());
      }
    }

    if (!updated) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Failed to load updated quotation.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    await this.activityLogRepository.logActivity(
      updated.companyId ?? null,
      id,
      'STATUS_CHANGED',
      `Status changed from ${currentStatus} to ${targetStatus}`,
      ctx.actorId,
      { from: currentStatus, to: targetStatus, reason: dto.rejectionReason },
    );

    await this.auditLogsService.createAuditLog({
      actorId: ctx.actorId,
      action: AuditAction.QUOTATION_STATUS_CHANGED,
      targetId: id,
      targetModel: AuditTargetModel.QUOTATION,
      details: { from: currentStatus, to: targetStatus },
      ipAddress: metadata?.ipAddress ?? null,
      userAgent: metadata?.userAgent ?? null,
    });

    return QuotationMapper.toResponse(
      updated,
      ctx.canViewCost,
      ctx.canViewFinancial,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 8. Generate PDF & Upload to S3
  // ─────────────────────────────────────────────────────────────────────────────
  async generatePdf(
    id: Types.ObjectId,
    actor: AuthenticatedUser,
  ): Promise<Buffer> {
    const ctx = await this.resolveCallerContext(actor);
    const quote = await this.findScopedQuotationOrFail(id, ctx.scope);

    const pdfBuffer = await this.pdfGeneratorService.generatePdfBuffer(
      quote,
      'Enterprise CRM',
      { canViewFinancial: ctx.canViewFinancial },
    );

    let pdfKey: string | undefined;
    if (ctx.canViewFinancial) {
      try {
        const folder = `quotations/${quote.ownerId.toString()}`;
        const uploadResult = await this.storageService.uploadFile(
          {
            buffer: pdfBuffer,
            mimetype: 'application/pdf',
            originalname: `${quote.quoteNumber}.pdf`,
            size: pdfBuffer.length,
          } as unknown as Express.Multer.File,
          folder,
          ['application/pdf'],
        );
        pdfKey = uploadResult.key;
      } catch (err: unknown) {
        const errMsg = this.getErrorMessage(err);
        this.logger.warn(
          `Storage upload warning for quote PDF ${id.toString()}: ${errMsg || 'Unknown error'}. Retaining in-memory buffer.`,
        );
      }

      if (pdfKey) {
        await this.quotationRepository.updateById(id, ctx.scope, { pdfKey });
      }
    }

    await this.activityLogRepository.logActivity(
      quote.companyId ?? null,
      id,
      'PDF_GENERATED',
      `PDF generated for quotation #${quote.quoteNumber}`,
      ctx.actorId,
    );

    return pdfBuffer;
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 9. Download PDF
  // ─────────────────────────────────────────────────────────────────────────────
  async downloadPdf(
    id: Types.ObjectId,
    actor: AuthenticatedUser,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const ctx = await this.resolveCallerContext(actor);
    const quote = await this.findScopedQuotationOrFail(id, ctx.scope);

    const buffer = await this.pdfGeneratorService.generatePdfBuffer(
      quote,
      'Enterprise CRM',
      { canViewFinancial: ctx.canViewFinancial },
    );
    return {
      buffer,
      filename: `${quote.quoteNumber}.pdf`,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 10. Send Email (Outbox Pattern + XSS Sanitization + Approval Gate)
  // ─────────────────────────────────────────────────────────────────────────────
  async sendEmail(
    id: Types.ObjectId,
    dto: SendQuotationEmailDto,
    actor: AuthenticatedUser,
    metadata?: ClientMetadata,
  ): Promise<{ message: string; outboxId: string }> {
    const ctx = await this.resolveCallerContext(actor);
    const quote = await this.findScopedQuotationOrFail(id, ctx.scope);

    if (
      quote.status === QuotationStatus.EXPIRED ||
      quote.status === QuotationStatus.SUPERSEDED ||
      quote.status === QuotationStatus.CANCELLED ||
      quote.status === QuotationStatus.REJECTED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot send email for ${quote.status} quotation.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      quote.status === QuotationStatus.PENDING_APPROVAL ||
      quote.approvalStatus === QuotationApprovalStatus.PENDING_APPROVAL ||
      quote.approvalStatus === QuotationApprovalStatus.NOT_SUBMITTED ||
      quote.approvalStatus === QuotationApprovalStatus.REJECTED ||
      ((quote.requiredApprovalTiers?.length ?? 0) > 0 &&
        quote.approvalStatus !== QuotationApprovalStatus.APPROVED)
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Quotation requires management approval before dispatching to customer.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const portalTokenRaw = randomBytes(32).toString('hex');
    const portalTokenHash = createHash('sha256')
      .update(portalTokenRaw)
      .digest('hex');

    await this.quotationRepository.updateById(id, ctx.scope, {
      status:
        quote.status === QuotationStatus.DRAFT ||
        quote.status === QuotationStatus.APPROVED
          ? QuotationStatus.SENT
          : quote.status,
      portalTokenHash,
      portalTokenExpiresAt: quote.expiryDate,
      portalTokenRevoked: false,
      updatedBy: ctx.actorId,
    });

    const recipientEmail =
      dto.recipientEmail ||
      (quote.contactId &&
      typeof quote.contactId === 'object' &&
      'email' in quote.contactId
        ? (quote.contactId as { email?: string }).email
        : undefined) ||
      '';

    if (!recipientEmail) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'No valid recipient email provided or linked to contact.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const idempotencyKey = `quote-send-${id.toString()}-${Date.now()}`;
    const subject =
      dto.subject?.replace(/[\r\n]+/g, ' ').trim() ||
      `Quotation #${quote.quoteNumber} from Enterprise CRM`;
    const configuredPortalBase =
      process.env.FRONTEND_URL?.trim() || process.env.APP_BASE_URL?.trim();
    if (!configuredPortalBase && process.env.NODE_ENV === 'production') {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Portal base URL configuration (FRONTEND_URL or APP_BASE_URL) is required in production.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    const basePortalUrl = (
      configuredPortalBase || 'http://localhost:3000'
    ).replace(/\/+$/, '');
    const portalLink = `${basePortalUrl}/portal/quotes/${portalTokenRaw}`;

    const safeQuoteNumber = escapeHtml(quote.quoteNumber);
    const safeExpiry = escapeHtml(quote.expiryDate.toISOString().split('T')[0]);
    const safeMessageHtml = sanitizePlainTextToSafeHtml(
      dto.customMessage || dto.message,
    );

    const defaultHtml = `
      <p>Dear Customer,</p>
      <p>Please find attached quotation <strong>#${safeQuoteNumber}</strong>.</p>
      <p>You can also review, accept, or reject this quotation online using the secure portal link below:</p>
      <p><a href="${escapeHtml(portalLink)}" style="padding: 10px 18px; background: #2563EB; color: #fff; text-decoration: none; border-radius: 4px;">View Quotation Online</a></p>
      <p>Valid until: <strong>${safeExpiry}</strong></p>
    `;

    const quoteCompanyId = this.extractRefObjectId(quote.companyId);
    const outboxRecord = await this.emailOutboxRepository.createOutboxRecord({
      companyId: quoteCompanyId,
      quotationId: id,
      recipientEmail,
      subject,
      htmlBody: safeMessageHtml
        ? `<p>${safeMessageHtml}</p>${defaultHtml}`
        : defaultHtml,
      idempotencyKey,
      status: EmailDeliveryStatus.PENDING,
      retryCount: 0,
      nextRetryAt: new Date(),
      sentBy: ctx.actorId,
    });

    setImmediate(() => {
      this.emailOutboxProcessorService
        .processPendingOutbox()
        .catch((e: unknown) => {
          this.logger.error(
            `Immediate outbox processing error: ${this.getErrorMessage(e)}`,
          );
        });
    });

    await this.activityLogRepository.logActivity(
      quoteCompanyId,
      id,
      'EMAIL_SENT',
      `Quotation sent to ${recipientEmail}`,
      ctx.actorId,
      { recipientEmail, subject, outboxId: outboxRecord._id.toString() },
    );

    await this.auditLogsService.createAuditLog({
      actorId: ctx.actorId,
      action: AuditAction.QUOTATION_SENT,
      targetId: id,
      targetModel: AuditTargetModel.QUOTATION,
      details: { recipientEmail },
      ipAddress: metadata?.ipAddress ?? null,
      userAgent: metadata?.userAgent ?? null,
    });

    return {
      message: 'Quotation email enqueued successfully',
      outboxId: outboxRecord._id.toString(),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 11. Resend Email
  // ─────────────────────────────────────────────────────────────────────────────
  async resendEmail(
    id: Types.ObjectId,
    actor: AuthenticatedUser,
    metadata?: ClientMetadata,
  ): Promise<{ message: string; outboxId: string }> {
    return this.sendEmail(id, {}, actor, metadata);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 12. Duplicate Quotation (Clone into fresh draft)
  // ─────────────────────────────────────────────────────────────────────────────
  async duplicate(
    id: Types.ObjectId,
    actor: AuthenticatedUser,
  ): Promise<QuotationResponse> {
    const ctx = await this.resolveCallerContext(actor);
    const original = await this.findScopedQuotationOrFail(
      id,
      ctx.scope,
      undefined,
      'Original quotation not found',
    );

    const originalCompanyId = this.extractRefObjectId(original.companyId);
    const originalContactId = this.extractRefObjectId(original.contactId);
    const originalDealId = this.extractRefObjectId(original.dealId);
    const originalLeadId = this.extractRefObjectId(original.leadId);
    const priced = await this.buildPricedItemsAndTotals(
      original.items,
      original.currency || 'INR',
      original.sellerState || 'DL',
      original.buyerState || original.sellerState || 'DL',
      ctx,
      undefined,
      false,
      {
        allowedQuotationIds: [],
        quoteOwnerId: ctx.actorId,
        dealId: originalDealId,
        companyId: originalCompanyId,
      },
    );
    const requiredTiers = this.determineApprovalTiers(
      priced.totalDiscountMinor,
      priced.subtotalMinor,
      priced.grandTotalMinor,
      priced.requiresProductManagerApproval,
    );

    const quoteNumber =
      await this.quotationSequenceRepository.getNextSequence();
    const newId = new Types.ObjectId();
    const expiryDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    const portalTokenRaw = randomBytes(32).toString('hex');
    const portalTokenHash = createHash('sha256')
      .update(portalTokenRaw)
      .digest('hex');

    const clonedDoc = {
      _id: newId,
      quoteNumber,
      title: `${original.title || 'Quotation'} (Copy)`,
      parentQuoteId: null,
      rootQuoteId: newId,
      revisionNumber: 1,
      isLatestRevision: true,
      companyId: originalCompanyId,
      contactId: originalContactId ?? original.contactId,
      ownerId: ctx.actorId,
      dealId: originalDealId,
      leadId: originalLeadId,
      status: QuotationStatus.DRAFT,
      approvalStatus:
        requiredTiers.length > 0
          ? QuotationApprovalStatus.NOT_SUBMITTED
          : QuotationApprovalStatus.NOT_REQUIRED,
      requiredApprovalTiers: requiredTiers,
      currentApprovalTier: requiredTiers.length > 0 ? requiredTiers[0] : 1,
      quoteDate: new Date(),
      expiryDate,
      items: priced.processedItems,
      subtotalMinor: priced.subtotalMinor,
      totalDiscountMinor: priced.totalDiscountMinor,
      taxableAmountMinor: priced.taxableAmountMinor,
      cgstAmountMinor: priced.cgstAmountMinor,
      sgstAmountMinor: priced.sgstAmountMinor,
      igstAmountMinor: priced.igstAmountMinor,
      totalTaxAmountMinor: priced.totalTaxAmountMinor,
      grandTotalMinor: priced.grandTotalMinor,
      currency: original.currency,
      sellerState: original.sellerState,
      buyerState: original.buyerState,
      isInterState: priced.isInterState,
      totalMrrMinor: priced.totalMrrMinor,
      totalArrMinor: priced.totalArrMinor,
      portalTokenHash,
      portalTokenExpiresAt: expiryDate,
      portalTokenUsed: false,
      portalTokenRevoked: false,
      termsAndConditions: original.termsAndConditions,
      notes: original.notes,
      createdBy: ctx.actorId,
      updatedBy: ctx.actorId,
    };

    const created = await this.quotationRepository.create(clonedDoc);

    await this.activityLogRepository.logActivity(
      original.companyId ?? null,
      newId,
      'CREATED',
      `Cloned from ${original.quoteNumber}`,
      ctx.actorId,
      { sourceQuoteNumber: original.quoteNumber },
    );

    await this.auditLogsService.createAuditLog({
      actorId: ctx.actorId,
      action: AuditAction.QUOTATION_CREATED,
      targetId: newId,
      targetModel: AuditTargetModel.QUOTATION,
      details: {
        quoteNumber,
        clonedFrom: id.toString(),
        grandTotalMinor: priced.grandTotalMinor,
        ...(priced.appliedDiscountApprovalIds.length > 0
          ? { appliedDiscountApprovalIds: priced.appliedDiscountApprovalIds }
          : {}),
      },
      ipAddress: null,
      userAgent: null,
    });

    return QuotationMapper.toResponse(
      created,
      ctx.canViewCost,
      ctx.canViewFinancial,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 13. Find Revision Chain
  // ─────────────────────────────────────────────────────────────────────────────
  async findRevisions(
    id: Types.ObjectId,
    actor: AuthenticatedUser,
  ): Promise<QuotationResponse[]> {
    const ctx = await this.resolveCallerContext(actor);
    const quote = await this.findScopedQuotationOrFail(id, ctx.scope);

    const revisions = await this.quotationRepository.findRevisionsByRootId(
      quote.rootQuoteId,
      ctx.scope,
    );
    return QuotationMapper.toResponseList(
      revisions,
      ctx.canViewCost,
      ctx.canViewFinancial,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 14. Spawn Revision (v(n+1) Immutable Version Control)
  // ─────────────────────────────────────────────────────────────────────────────
  async spawnRevision(
    id: Types.ObjectId,
    dto: SpawnRevisionDto,
    actor: AuthenticatedUser,
    metadata?: ClientMetadata,
  ): Promise<QuotationResponse> {
    const ctx = await this.resolveCallerContext(actor);
    const session = await this.connection.startSession();
    let createdRevision: QuotationLean | null = null;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const current = await this.findScopedQuotationOrFail(id, ctx.scope, s);

        if (current.status === QuotationStatus.SUPERSEDED) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Cannot revise a superseded quotation. Revise the latest revision instead.',
            HttpStatus.BAD_REQUEST,
          );
        }

        const revCompanyId = this.extractRefObjectId(current.companyId);
        const revContactId = this.extractRefObjectId(current.contactId);
        const revOwnerId = this.extractRefObjectId(current.ownerId);
        const revDealId = this.extractRefObjectId(current.dealId);
        const revLeadId = this.extractRefObjectId(current.leadId);
        const revRootQuoteId = this.extractRefObjectId(current.rootQuoteId);

        const revisionSourceItems =
          dto.items && dto.items.length > 0 ? dto.items : current.items;
        const priced = await this.buildPricedItemsAndTotals(
          revisionSourceItems,
          current.currency || 'INR',
          current.sellerState || 'DL',
          current.buyerState || current.sellerState || 'DL',
          ctx,
          s,
          false,
          {
            allowedQuotationIds: [
              current._id,
              ...(revRootQuoteId ? [revRootQuoteId] : []),
            ],
            quoteOwnerId: revOwnerId ?? ctx.actorId,
            dealId: revDealId,
            companyId: revCompanyId,
          },
        );

        await this.quotationRepository.updateById(
          id,
          ctx.scope,
          {
            isLatestRevision: false,
            status: QuotationStatus.SUPERSEDED,
            portalTokenRevoked: true,
            updatedBy: ctx.actorId,
          },
          s,
        );

        const nextRevisionNumber = current.revisionNumber + 1;
        const newQuoteId = new Types.ObjectId();
        const portalTokenRaw = randomBytes(32).toString('hex');
        const portalTokenHash = createHash('sha256')
          .update(portalTokenRaw)
          .digest('hex');
        const expiryDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

        const finalItems = priced.processedItems;
        const subtotalMinor = priced.subtotalMinor;
        const totalDiscountMinor = priced.totalDiscountMinor;
        const taxableAmountMinor = priced.taxableAmountMinor;
        const cgstAmountMinor = priced.cgstAmountMinor;
        const sgstAmountMinor = priced.sgstAmountMinor;
        const igstAmountMinor = priced.igstAmountMinor;
        const totalTaxAmountMinor = priced.totalTaxAmountMinor;
        const grandTotalMinor = priced.grandTotalMinor;
        const totalMrrMinor = priced.totalMrrMinor;
        const totalArrMinor = priced.totalArrMinor;
        const requiresProductManagerApproval =
          priced.requiresProductManagerApproval;

        const requiredApprovalTiers = this.determineApprovalTiers(
          totalDiscountMinor,
          subtotalMinor,
          grandTotalMinor,
          requiresProductManagerApproval,
        );

        const reasonText = dto.revisionReason || dto.reason || 'None provided';

        const newRevisionDoc = {
          _id: newQuoteId,
          quoteNumber: current.quoteNumber,
          title: current.title,
          parentQuoteId: current._id,
          rootQuoteId: current.rootQuoteId,
          revisionNumber: nextRevisionNumber,
          isLatestRevision: true,
          companyId: revCompanyId,
          contactId: revContactId ?? current.contactId,
          ownerId: revOwnerId ?? current.ownerId,
          dealId: revDealId,
          leadId: revLeadId,
          status: QuotationStatus.DRAFT,
          approvalStatus:
            requiredApprovalTiers.length > 0
              ? QuotationApprovalStatus.NOT_SUBMITTED
              : QuotationApprovalStatus.NOT_REQUIRED,
          requiredApprovalTiers,
          currentApprovalTier:
            requiredApprovalTiers.length > 0 ? requiredApprovalTiers[0] : 1,
          quoteDate: new Date(),
          expiryDate,
          items: finalItems,
          subtotalMinor,
          totalDiscountMinor,
          taxableAmountMinor,
          cgstAmountMinor,
          sgstAmountMinor,
          igstAmountMinor,
          totalTaxAmountMinor,
          grandTotalMinor,
          currency: current.currency,
          sellerState: current.sellerState,
          buyerState: current.buyerState,
          isInterState: current.isInterState,
          totalMrrMinor,
          totalArrMinor,
          portalTokenHash,
          portalTokenExpiresAt: expiryDate,
          portalTokenUsed: false,
          portalTokenRevoked: false,
          termsAndConditions: current.termsAndConditions,
          notes: dto.notes !== undefined ? dto.notes : current.notes,
          createdBy: ctx.actorId,
          updatedBy: ctx.actorId,
        };

        createdRevision = await this.quotationRepository.create(
          newRevisionDoc,
          s,
        );

        await this.activityLogRepository.logActivity(
          current.companyId ?? null,
          newQuoteId,
          'REVISED',
          `Revision v${nextRevisionNumber} spawned from v${current.revisionNumber}. Reason: ${reasonText}`,
          ctx.actorId,
          { parentQuoteId: current._id.toString(), reason: reasonText },
          s,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId: ctx.actorId,
            action: AuditAction.QUOTATION_REVISED,
            targetId: newQuoteId,
            targetModel: AuditTargetModel.QUOTATION,
            details: { revisionNumber: nextRevisionNumber, reason: reasonText },
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    return QuotationMapper.toResponse(
      createdRevision!,
      ctx.canViewCost,
      ctx.canViewFinancial,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 15. Extend Validity
  // ─────────────────────────────────────────────────────────────────────────────
  async extendValidity(
    id: Types.ObjectId,
    dto: ExtendValidityDto,
    actor: AuthenticatedUser,
  ): Promise<QuotationResponse> {
    const ctx = await this.resolveCallerContext(actor);
    const quote = await this.findScopedQuotationOrFail(id, ctx.scope);

    if (
      quote.status === QuotationStatus.SUPERSEDED ||
      quote.status === QuotationStatus.CANCELLED ||
      quote.status === QuotationStatus.ACCEPTED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot extend validity of a ${quote.status} quotation.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const newExpiry = new Date(dto.newExpiryDate);
    if (newExpiry <= new Date()) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'New expiry date must be strictly in the future.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const updateData: Record<string, unknown> = {
      expiryDate: newExpiry,
      portalTokenExpiresAt: newExpiry,
      updatedBy: ctx.actorId,
    };

    if (quote.status === QuotationStatus.EXPIRED) {
      updateData.status = QuotationStatus.SENT;
      updateData.portalTokenRevoked = false;
    }

    const updated = await this.quotationRepository.updateById(
      id,
      ctx.scope,
      updateData,
    );

    await this.activityLogRepository.logActivity(
      quote.companyId ?? null,
      id,
      'VALIDITY_EXTENDED',
      `Validity extended to ${newExpiry.toISOString().split('T')[0]}. Reason: ${dto.reason || 'None provided'}`,
      ctx.actorId,
      { newExpiryDate: newExpiry, reason: dto.reason },
    );

    return QuotationMapper.toResponse(
      updated!,
      ctx.canViewCost,
      ctx.canViewFinancial,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 16. Submit for Multi-Tier Approval
  // ─────────────────────────────────────────────────────────────────────────────
  async submitApproval(
    id: Types.ObjectId,
    dto: SubmitApprovalDto,
    actor: AuthenticatedUser,
  ): Promise<QuotationResponse> {
    const ctx = await this.resolveCallerContext(actor);
    const quote = await this.findScopedQuotationOrFail(id, ctx.scope);

    if (
      quote.approvalStatus === QuotationApprovalStatus.APPROVED ||
      quote.status === QuotationStatus.ACCEPTED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Quotation is already approved or accepted.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (quote.status !== QuotationStatus.DRAFT) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Only DRAFT quotations can be submitted for approval (current status: ${quote.status}).`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      (quote.requiredApprovalTiers?.length ?? 0) === 0 ||
      quote.approvalStatus === QuotationApprovalStatus.NOT_REQUIRED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Quotation does not require approval.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const requestNote = dto.requestNote || dto.notes || null;

    const updated = await this.quotationRepository.updateById(id, ctx.scope, {
      status: QuotationStatus.PENDING_APPROVAL,
      approvalStatus: QuotationApprovalStatus.PENDING_APPROVAL,
      approvalRequestedBy: ctx.actorId,
      approvalRequestedAt: new Date(),
      approvalRequestNote: requestNote,
      updatedBy: ctx.actorId,
    });

    await this.activityLogRepository.logActivity(
      quote.companyId ?? null,
      id,
      'APPROVAL_REQUESTED',
      `Quotation submitted for tier-${quote.currentApprovalTier} approval`,
      ctx.actorId,
      { tier: quote.currentApprovalTier, notes: requestNote },
    );

    await this.notifyPendingTierApprovers({
      quoteId: id,
      quoteNumber: quote.quoteNumber,
      tier: Number(
        updated?.currentApprovalTier ??
          quote.currentApprovalTier ??
          ApprovalTierLevel.TIER_1_MANAGER,
      ),
      ownerId: quote.ownerId ?? quote.createdBy ?? ctx.actorId,
      actorId: ctx.actorId,
      title: `Quotation ${quote.quoteNumber} Approval Required`,
      message: `Quotation submitted for tier-${quote.currentApprovalTier} approval.`,
    });

    return QuotationMapper.toResponse(
      updated!,
      ctx.canViewCost,
      ctx.canViewFinancial,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 17. Review Approval (Approve / Reject + Tier + Non-Self Enforcement)
  // ─────────────────────────────────────────────────────────────────────────────
  async reviewApproval(
    id: Types.ObjectId,
    dto: ReviewApprovalDto,
    actor: AuthenticatedUser,
    metadata?: ClientMetadata,
  ): Promise<QuotationResponse> {
    const ctx = await this.resolveCallerContext(actor);
    const quote = await this.findScopedQuotationOrFail(id, ctx.scope);

    if (quote.ownerId && quote.ownerId.toString() === ctx.actorId.toString()) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Self-approval prohibition: You cannot approve or review your own quotation.',
        HttpStatus.FORBIDDEN,
      );
    }

    if (quote.approvalStatus !== QuotationApprovalStatus.PENDING_APPROVAL) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Quotation is not pending approval (current status: ${quote.approvalStatus})`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const { activeTier, nextTier } = this.assertApprovalTierAuthority(
      quote,
      ctx,
    );

    const action = dto.action.toUpperCase();
    const updateData: Record<string, unknown> = {
      updatedBy: ctx.actorId,
    };

    let activityAction = 'REJECTED';
    let activityDescription = 'Quotation rejected by manager';
    let auditAction = AuditAction.QUOTATION_APPROVAL_REJECTED;

    if (action === 'APPROVE') {
      if (nextTier !== undefined) {
        updateData.approvalStatus = QuotationApprovalStatus.PENDING_APPROVAL;
        updateData.status = QuotationStatus.PENDING_APPROVAL;
        updateData.currentApprovalTier = nextTier;
        activityAction = 'APPROVAL_TIER_APPROVED';
        activityDescription = `Quotation approved at tier ${activeTier}; awaiting tier ${nextTier} approval`;
      } else {
        updateData.approvalStatus = QuotationApprovalStatus.APPROVED;
        updateData.status = QuotationStatus.APPROVED;
        activityAction = 'APPROVED';
        activityDescription =
          quote.requiredApprovalTiers && quote.requiredApprovalTiers.length > 1
            ? `Quotation final tier ${activeTier} approved by manager`
            : 'Quotation approved by manager';
      }
      auditAction = AuditAction.QUOTATION_APPROVAL_APPROVED;
    } else if (action === 'REJECT') {
      updateData.approvalStatus = QuotationApprovalStatus.REJECTED;
      updateData.status = QuotationStatus.REJECTED;
      updateData.rejectionReason = dto.rejectionReason || null;
      updateData.portalTokenRevoked = true;
    } else {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Invalid review action: ${dto.action}. Must be APPROVE or REJECT.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const updated = await this.quotationRepository.updateById(
      id,
      ctx.scope,
      updateData,
    );

    await this.activityLogRepository.logActivity(
      quote.companyId ?? null,
      id,
      activityAction,
      activityDescription,
      ctx.actorId,
      {
        action,
        tierLevel: activeTier,
        comment: dto.notes ?? undefined,
        rejectionReason: dto.rejectionReason,
      },
    );

    await this.auditLogsService.createAuditLog({
      actorId: ctx.actorId,
      action: auditAction,
      targetId: id,
      targetModel: AuditTargetModel.QUOTATION,
      details: {
        action,
        approvedTier: action === 'APPROVE' ? activeTier : null,
        rejectedTier: action === 'REJECT' ? activeTier : null,
        nextApprovalTier: action === 'APPROVE' ? (nextTier ?? null) : null,
        rejectionReason: dto.rejectionReason || null,
      },
      ipAddress: metadata?.ipAddress ?? null,
      userAgent: metadata?.userAgent ?? null,
    });

    await this.crmNotificationsService?.notifyUserSafe({
      recipientUserId: quote.ownerId ?? quote.createdBy,
      actorUserId: ctx.actorId,
      category: NotificationCategory.QUOTATION_APPROVAL,
      title: `Quotation ${quote.quoteNumber} ${action === 'APPROVE' ? 'Approved' : 'Rejected'}`,
      message: activityDescription,
      entityType: 'Quotation',
      entityId: id,
    });

    if (action === 'APPROVE' && nextTier !== undefined) {
      await this.notifyPendingTierApprovers({
        quoteId: id,
        quoteNumber: quote.quoteNumber,
        tier: nextTier,
        ownerId: quote.ownerId ?? quote.createdBy ?? ctx.actorId,
        actorId: ctx.actorId,
        title: `Quotation ${quote.quoteNumber} Escalated (Tier ${nextTier})`,
        message: `Tier ${activeTier} approved; awaiting tier ${nextTier} approval.`,
      });
    }

    return QuotationMapper.toResponse(
      updated!,
      ctx.canViewCost,
      ctx.canViewFinancial,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 18. Customer Portal: View Quotation by Token (Public + Strict Status Checks)
  // ─────────────────────────────────────────────────────────────────────────────
  async getPortalView(token: string): Promise<PublicPortalQuotationResponse> {
    const hash = createHash('sha256').update(token).digest('hex');
    const quote = await this.quotationRepository.findByPortalTokenHash(hash);

    if (!quote) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Quotation not found or link is invalid.',
        HttpStatus.NOT_FOUND,
      );
    }

    if (
      quote.portalTokenRevoked ||
      quote.status === QuotationStatus.SUPERSEDED ||
      quote.status === QuotationStatus.CANCELLED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'This proposal link is no longer active or has been superseded.',
        HttpStatus.GONE,
      );
    }

    if (
      quote.status === QuotationStatus.EXPIRED ||
      new Date() > quote.portalTokenExpiresAt
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'This quotation proposal link has expired.',
        HttpStatus.GONE,
      );
    }

    if (!quote.clientViewedAt) {
      await this.quotationRepository.updatePortalByIdAndTokenHash(
        quote._id,
        hash,
        {
          clientViewedAt: new Date(),
          status:
            quote.status === QuotationStatus.SENT
              ? QuotationStatus.VIEWED
              : quote.status,
        },
        { requireUnusedAndUnrevoked: true },
      );

      await this.activityLogRepository.logActivity(
        quote.companyId ?? null,
        quote._id,
        'CLIENT_VIEWED',
        'Quotation viewed by customer via secure portal',
        null,
      );
    }

    return QuotationMapper.toPortalResponse(quote);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 19. Customer Portal: Accept or Reject Quotation (Public + Atomic CAS)
  // ─────────────────────────────────────────────────────────────────────────────
  async respondPortal(
    token: string,
    dto: CustomerResponseDto,
    clientIp?: string,
  ): Promise<{
    success: boolean;
    message: string;
    quoteNumber: string;
    status: string;
  }> {
    const hash = createHash('sha256').update(token).digest('hex');
    const quote = await this.quotationRepository.findByPortalTokenHash(hash);

    if (!quote) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Invalid or expired portal token.',
        HttpStatus.NOT_FOUND,
      );
    }

    if (
      quote.portalTokenRevoked ||
      quote.status === QuotationStatus.SUPERSEDED ||
      quote.status === QuotationStatus.CANCELLED ||
      quote.status === QuotationStatus.EXPIRED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'This proposal link has been revoked, superseded, cancelled, or expired.',
        HttpStatus.GONE,
      );
    }

    if (
      quote.portalTokenUsed ||
      quote.status === QuotationStatus.ACCEPTED ||
      quote.status === QuotationStatus.REJECTED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'This quotation has already received a customer response and cannot be modified.',
        HttpStatus.CONFLICT,
      );
    }

    if (
      quote.status !== QuotationStatus.SENT &&
      quote.status !== QuotationStatus.VIEWED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Quotation cannot be responded to in ${quote.status} status.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      (quote.requiredApprovalTiers?.length ?? 0) > 0 &&
      quote.approvalStatus !== QuotationApprovalStatus.APPROVED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Quotation has not completed internal approval and cannot be accepted.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (new Date() > quote.portalTokenExpiresAt) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'This quotation proposal has expired.',
        HttpStatus.GONE,
      );
    }

    const action = dto.action.toUpperCase() as CustomerResponseAction;
    const updateData: Record<string, unknown> = {
      portalTokenUsed: true,
      digitalSignatureIp: clientIp || null,
    };
    if (dto.customerName !== undefined && dto.customerName.trim()) {
      updateData.customerName = dto.customerName.trim();
    } else if (dto.digitalSignatureName?.trim()) {
      updateData.customerName = dto.digitalSignatureName.trim();
    }
    if (dto.customerEmail !== undefined && dto.customerEmail.trim()) {
      updateData.customerEmail = dto.customerEmail.trim().toLowerCase();
    }

    const reason = dto.rejectionReason || dto.customerFeedback || null;

    if (action === CustomerResponseAction.ACCEPT) {
      if (
        !dto.digitalSignatureName ||
        dto.digitalSignatureName.trim().length < 2
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'A valid digitalSignatureName is mandatory when accepting a quotation proposal.',
          HttpStatus.BAD_REQUEST,
        );
      }
      updateData.status = QuotationStatus.ACCEPTED;
      updateData.acceptedAt = new Date();
      updateData.digitalSignatureName = dto.digitalSignatureName.trim();
    } else if (action === CustomerResponseAction.REJECT) {
      updateData.status = QuotationStatus.REJECTED;
      updateData.rejectedAt = new Date();
      updateData.rejectionReason = reason;
    } else {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Invalid customer action: ${dto.action}. Must be ACCEPT or REJECT.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    let updated: QuotationLean | null = null;
    const quoteOwnerScope: DataScope = {
      scopeLevel: 'SELF',
      ownerIds: [quote.ownerId],
      callerUserId: quote.ownerId,
      canViewFinancial: true,
      canAccessHRData: false,
    };

    if (
      action === CustomerResponseAction.ACCEPT &&
      quote.dealId &&
      typeof this.connection?.startSession === 'function'
    ) {
      const session = await this.connection.startSession();
      try {
        await session.withTransaction(async (txSession: ClientSession) => {
          updated = await this.quotationRepository.updatePortalByIdAndTokenHash(
            quote._id,
            hash,
            updateData,
            {
              requireUnusedAndUnrevoked: true,
              allowedStatuses: [QuotationStatus.SENT, QuotationStatus.VIEWED],
            },
            txSession,
          );
          if (!updated) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              'Quotation response already submitted or portal token invalid.',
              HttpStatus.CONFLICT,
            );
          }
          await this.dealServiceCloseDealWon(
            quote.dealId!,
            quote.ownerId,
            quote._id,
            txSession,
            quoteOwnerScope,
            { bypassDealOwnerScopeForLinkedQuote: true },
          );
        });
      } finally {
        await session.endSession();
      }
      await this.invalidateDealCachesSafe(quote.dealId.toString());
    } else {
      updated = await this.quotationRepository.updatePortalByIdAndTokenHash(
        quote._id,
        hash,
        updateData,
        {
          requireUnusedAndUnrevoked: true,
          allowedStatuses: [QuotationStatus.SENT, QuotationStatus.VIEWED],
        },
      );
      if (!updated) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Quotation response already submitted or portal token invalid.',
          HttpStatus.CONFLICT,
        );
      }
      if (action === CustomerResponseAction.ACCEPT && quote.dealId) {
        await this.dealServiceCloseDealWon(
          quote.dealId,
          quote.ownerId,
          quote._id,
          undefined,
          quoteOwnerScope,
          { bypassDealOwnerScopeForLinkedQuote: true },
        );
        await this.invalidateDealCachesSafe(quote.dealId.toString());
      }
    }

    const finalizedQuote = updated;
    if (!finalizedQuote) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Failed to finalize portal quotation response.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    await this.activityLogRepository.logActivity(
      quote.companyId ?? null,
      quote._id,
      action === CustomerResponseAction.ACCEPT ? 'ACCEPTED' : 'REJECTED',
      `Customer ${action === CustomerResponseAction.ACCEPT ? 'accepted' : 'rejected'} proposal via portal`,
      null,
      {
        action,
        customerName:
          dto.customerName?.trim() || dto.digitalSignatureName?.trim() || null,
        customerEmail: dto.customerEmail?.trim().toLowerCase() || null,
        signerName: dto.digitalSignatureName,
        rejectionReason: reason,
        clientIp,
      },
    );

    return {
      success: true,
      message: `Quotation ${quote.quoteNumber} has been successfully ${action === CustomerResponseAction.ACCEPT ? 'accepted' : 'rejected'}.`,
      quoteNumber: quote.quoteNumber,
      status: finalizedQuote.status,
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 20. Order-to-Cash (O2C): Convert Accepted Quotation to Sales Order
  // ─────────────────────────────────────────────────────────────────────────────
  async convertToOrder(
    id: Types.ObjectId,
    dto: ConvertToOrderDto,
    actor: AuthenticatedUser,
    metadata?: ClientMetadata,
  ): Promise<{ salesOrder: SalesOrderResponse; quotation: QuotationResponse }> {
    const ctx = await this.resolveCallerContext(actor);
    const session = await this.connection.startSession();
    const txState: {
      createdOrder: SalesOrderLean | null;
      updatedQuote: QuotationLean | null;
    } = {
      createdOrder: null,
      updatedQuote: null,
    };

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const quote = await this.findScopedQuotationOrFail(id, ctx.scope, s);

        if (quote.status !== QuotationStatus.ACCEPTED) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            `Only ACCEPTED quotations can be converted to Sales Orders. Current status: ${quote.status}`,
            HttpStatus.BAD_REQUEST,
          );
        }

        if (quote.convertedToOrder) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Quotation has already been converted to a Sales Order.',
            HttpStatus.CONFLICT,
          );
        }

        const orderNumber =
          await this.salesOrderSequenceRepository.getNextSequence(s);
        const orderId = new Types.ObjectId();

        const casResult = await this.quotationRepository.markConvertedToOrder(
          id,
          ctx.scope,
          orderId,
          ctx.actorId,
          s,
        );

        if (!casResult) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Quotation was concurrently converted to an order or modified. Aborting.',
            HttpStatus.CONFLICT,
          );
        }
        txState.updatedQuote = casResult;

        const orderCompanyId = this.extractRefObjectId(quote.companyId);
        const orderContactId = this.extractRefObjectId(quote.contactId);
        const orderDealId = this.extractRefObjectId(quote.dealId);
        const orderOwnerId = this.extractRefObjectId(quote.ownerId);

        txState.createdOrder = await this.salesOrderRepository.createSalesOrder(
          {
            _id: orderId,
            orderNumber,
            quotationId: id,
            companyId: orderCompanyId,
            contactId: orderContactId ?? quote.contactId,
            dealId: orderDealId,
            ownerId: orderOwnerId ?? quote.ownerId,
            status: SalesOrderStatus.CONFIRMED,
            items: quote.items,
            subtotalMinor: quote.subtotalMinor,
            totalDiscountMinor: quote.totalDiscountMinor,
            taxableAmountMinor: quote.taxableAmountMinor,
            cgstAmountMinor: quote.cgstAmountMinor,
            sgstAmountMinor: quote.sgstAmountMinor,
            igstAmountMinor: quote.igstAmountMinor,
            totalTaxAmountMinor: quote.totalTaxAmountMinor,
            grandTotalMinor: quote.grandTotalMinor,
            currency: quote.currency,
            billingAddress: dto.billingAddress,
            shippingAddress: dto.shippingAddress,
            expectedDeliveryDate: dto.expectedDeliveryDate
              ? new Date(dto.expectedDeliveryDate)
              : null,
            orderNotes: dto.orderNotes?.trim() || null,
            notes: dto.notes?.trim() || quote.notes || null,
            createdBy: ctx.actorId,
          },
          s,
        );

        await this.activityLogRepository.logActivity(
          orderCompanyId,
          id,
          'CONVERTED_TO_ORDER',
          `Quotation converted to Sales Order #${orderNumber}`,
          ctx.actorId,
          { orderId: orderId.toString(), orderNumber },
          s,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId: ctx.actorId,
            action: AuditAction.SALES_ORDER_CREATED,
            targetId: orderId,
            targetModel: AuditTargetModel.SALES_ORDER,
            details: { orderNumber, quotationId: id.toString() },
            ipAddress: metadata?.ipAddress ?? null,
            userAgent: metadata?.userAgent ?? null,
          },
          s,
        );
      });
    } finally {
      await session.endSession();
    }

    const savedOrder = txState.createdOrder!;
    const savedQuote = txState.updatedQuote!;

    await this.crmNotificationsService?.notifyUserSafe({
      recipientUserId:
        this.extractRefObjectId(savedQuote.ownerId) ??
        this.extractRefObjectId(savedQuote.createdBy) ??
        ctx.actorId,
      actorUserId: ctx.actorId,
      category: NotificationCategory.SALES_ORDER_UPDATED,
      title: `Sales Order Created: ${savedOrder.orderNumber}`,
      message: `Quotation ${savedQuote.quoteNumber} was converted to Sales Order ${savedOrder.orderNumber}.`,
      entityType: 'SalesOrder',
      entityId: savedOrder._id,
    });

    return {
      salesOrder: QuotationMapper.toSalesOrderResponse(
        savedOrder,
        ctx.canViewCost,
        ctx.canViewFinancial,
      ),
      quotation: QuotationMapper.toResponse(
        savedQuote,
        ctx.canViewCost,
        ctx.canViewFinancial,
      ),
    };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 21. Email & Activity History (Scoped)
  // ─────────────────────────────────────────────────────────────────────────────
  async getEmailHistory(id: Types.ObjectId, actor: AuthenticatedUser) {
    const ctx = await this.resolveCallerContext(actor);
    await this.findScopedQuotationOrFail(id, ctx.scope);
    return this.emailOutboxRepository.findByQuotationId(id);
  }

  async getActivityHistory(id: Types.ObjectId, actor: AuthenticatedUser) {
    const ctx = await this.resolveCallerContext(actor);
    await this.findScopedQuotationOrFail(id, ctx.scope);
    return this.activityLogRepository.findByQuotationId(id);
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 22. Soft Delete Quotation
  // ─────────────────────────────────────────────────────────────────────────────
  async softDelete(
    id: Types.ObjectId,
    actor: AuthenticatedUser,
    metadata?: ClientMetadata,
  ): Promise<{ message: string }> {
    const ctx = await this.resolveCallerContext(actor);
    const quote = await this.findScopedQuotationOrFail(id, ctx.scope);

    if (quote.status === QuotationStatus.ACCEPTED || quote.convertedToOrder) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot delete an accepted or converted quotation.',
        HttpStatus.BAD_REQUEST,
      );
    }

    await this.quotationRepository.softDelete(id, ctx.scope, ctx.actorId);

    await this.activityLogRepository.logActivity(
      quote.companyId ?? null,
      id,
      'STATUS_CHANGED',
      'Quotation soft-deleted',
      ctx.actorId,
    );

    await this.auditLogsService.createAuditLog({
      actorId: ctx.actorId,
      action: AuditAction.QUOTATION_DELETED,
      targetId: id,
      targetModel: AuditTargetModel.QUOTATION,
      ipAddress: metadata?.ipAddress ?? null,
      userAgent: metadata?.userAgent ?? null,
    });

    return { message: 'Quotation deleted successfully' };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 23. Webhook: Email Delivery Events (HMAC-SHA256 + Replay Protection)
  // ─────────────────────────────────────────────────────────────────────────────
  async handleEmailWebhook(
    payload: EmailWebhookDto,
    signature?: string,
    timestamp?: string,
  ): Promise<{ success: boolean }> {
    const verifiedByGuard = VERIFIED_WEBHOOK_PAYLOADS.delete(payload);
    if (!verifiedByGuard) {
      const secret = process.env.EMAIL_WEBHOOK_SECRET;
      if (!secret || secret.trim().length < 16) {
        this.logger.warn(
          'Email webhook rejected: EMAIL_WEBHOOK_SECRET is not configured.',
        );
        throw new AppError(
          ErrorCode.UNAUTHORIZED,
          'Webhook verification unavailable.',
          HttpStatus.UNAUTHORIZED,
        );
      }

      if (!signature || !timestamp) {
        throw new AppError(
          ErrorCode.UNAUTHORIZED,
          'Missing required webhook authentication headers.',
          HttpStatus.UNAUTHORIZED,
        );
      }

      const tsNum = Number(timestamp);
      const tsMs = tsNum < 1e12 ? tsNum * 1000 : tsNum;
      if (
        !Number.isFinite(tsMs) ||
        Math.abs(Date.now() - tsMs) > WEBHOOK_MAX_AGE_SECONDS * 1000
      ) {
        throw new AppError(
          ErrorCode.UNAUTHORIZED,
          'Webhook timestamp expired or invalid.',
          HttpStatus.UNAUTHORIZED,
        );
      }

      const expectedHex = createHmac('sha256', secret)
        .update(`${timestamp}.${JSON.stringify(payload)}`)
        .digest('hex');

      const normalizedSig = signature.startsWith('sha256=')
        ? signature.slice('sha256='.length)
        : signature;

      const sigBuf = Buffer.from(normalizedSig, 'utf8');
      const expBuf = Buffer.from(expectedHex, 'utf8');
      if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
        throw new AppError(
          ErrorCode.UNAUTHORIZED,
          'Invalid webhook signature.',
          HttpStatus.UNAUTHORIZED,
        );
      }
    }

    const { messageId, event } = payload;
    if (!messageId) return { success: true };

    let status = EmailDeliveryStatus.DELIVERED;
    if (event === 'delivered') status = EmailDeliveryStatus.DELIVERED;
    else if (event === 'opened') status = EmailDeliveryStatus.OPENED;
    else if (event === 'clicked') status = EmailDeliveryStatus.CLICKED;
    else if (event === 'bounced') status = EmailDeliveryStatus.BOUNCED;
    else if (event === 'failed') status = EmailDeliveryStatus.FAILED;

    await this.emailOutboxRepository.updateDeliveryStatusByMessageId(
      messageId,
      status,
    );
    return { success: true };
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Private Helper: Approval Tier Calculation
  // ─────────────────────────────────────────────────────────────────────────────
  private determineApprovalTiers(
    totalDiscountMinor: number,
    subtotalMinor: number,
    grandTotalMinor: number,
    requiresProductManagerApproval = false,
  ): ApprovalTierLevel[] {
    const tiers: ApprovalTierLevel[] = [];
    const discountPercent =
      subtotalMinor > 0 ? (totalDiscountMinor / subtotalMinor) * 100 : 0;

    if (discountPercent > 30 || grandTotalMinor > 500000000) {
      tiers.push(ApprovalTierLevel.TIER_3_DIRECTOR);
    }
    if (discountPercent > 20 || grandTotalMinor > 100000000) {
      tiers.push(ApprovalTierLevel.TIER_2_VP_FINANCE);
    }
    if (
      requiresProductManagerApproval ||
      discountPercent > 10 ||
      grandTotalMinor > 25000000
    ) {
      tiers.push(ApprovalTierLevel.TIER_1_MANAGER);
    }

    return Array.from(new Set(tiers)).sort((a, b) => a - b);
  }

  private getErrorMessage(err: unknown): string | undefined {
    if (err instanceof Error) return err.message;
    if (typeof err === 'object' && err !== null && 'message' in err) {
      return typeof err.message === 'string' ? err.message : undefined;
    }
    return undefined;
  }

  private async invalidateDealCachesSafe(dealIdStr: string): Promise<void> {
    try {
      await this.redisService.del(DEAL_CACHE_KEYS.DETAIL(dealIdStr));
    } catch {
      // Cache deletion is best-effort
    }
    if (this.dashboardCacheService) {
      await this.dashboardCacheService.bumpDealsEpoch();
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // Private Helper: Auto Close Deal Won (Scoped & Approval-Safe)
  // ─────────────────────────────────────────────────────────────────────────────
  private async dealServiceCloseDealWon(
    dealId: Types.ObjectId,
    actorId: Types.ObjectId,
    quotationId: Types.ObjectId | undefined,
    session: ClientSession | undefined,
    scope: DataScope,
    options?: { bypassDealOwnerScopeForLinkedQuote?: boolean },
  ): Promise<void> {
    const existingDeal = await this.dealRepository.findById(dealId, session);
    if (!existingDeal) {
      this.logger.warn(
        `Linked deal ${dealId.toString()} not found when accepting quotation`,
      );
      return;
    }

    if (
      !options?.bypassDealOwnerScopeForLinkedQuote &&
      !isEntityWithinDataScope(existingDeal, scope)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Linked deal is outside authorized ownership scope.',
        HttpStatus.FORBIDDEN,
      );
    }

    if (
      existingDeal.approvalStatus === DealApprovalStatus.PENDING_APPROVAL ||
      existingDeal.approvalStatus === DealApprovalStatus.REJECTED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot auto-close deal as WON because deal approval status is ${existingDeal.approvalStatus}.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      existingDeal.status === DealStatus.WON &&
      existingDeal.stage === DealStage.CLOSED_WON
    ) {
      return;
    }

    const salesCycleDays = existingDeal.createdAt
      ? Math.max(
          0,
          Math.round(
            (Date.now() - new Date(existingDeal.createdAt).getTime()) /
              86400000,
          ),
        )
      : null;

    let closed: unknown = null;
    if (typeof this.dealRepository.closeDeal === 'function') {
      closed = await this.dealRepository.closeDeal(
        dealId,
        DealStage.CLOSED_WON,
        DealStatus.WON,
        null,
        null,
        actorId,
        session,
        {
          closingQuotationId: quotationId ?? null,
          salesCycleDays,
          previousStage: existingDeal.stage,
          previousProbability: existingDeal.probability,
        },
      );
    } else {
      closed = await this.dealRepository.updateStage(
        dealId,
        DealStage.CLOSED_WON,
        100,
        actorId,
        session,
      );
    }

    if (closed) {
      await this.auditLogsService.createAuditLog(
        {
          actorId,
          action: AuditAction.DEAL_CLOSED_WON,
          targetId: dealId,
          targetModel: AuditTargetModel.DEAL,
          details: {
            stage: DealStage.CLOSED_WON,
            status: DealStatus.WON,
            closedVia: 'QUOTATION_ACCEPTED',
            closingQuotationId: quotationId?.toString() ?? null,
            amount: existingDeal.amount,
            currency: existingDeal.currency,
          },
          ipAddress: null,
          userAgent: null,
        },
        session,
      );
    }
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // 24. Standalone Sales Orders Management (Scoped)
  // ─────────────────────────────────────────────────────────────────────────────
  private assertRequestedOwnerInScope(
    ownerIdStr: string | undefined,
    scope: DataScope,
  ): void {
    if (!ownerIdStr) return;
    if (!Types.ObjectId.isValid(ownerIdStr)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid ownerId filter.',
        HttpStatus.BAD_REQUEST,
      );
    }
    const requested = new Types.ObjectId(ownerIdStr);
    const allowed = isOwnerIdAllowedInScope(requested, scope);
    if (!allowed) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Requested ownerId is outside your authorized DataScope.',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private escapeCsvCell(value: unknown): string {
    if (value === null || value === undefined) return '';
    let str =
      typeof value === 'string'
        ? value
        : value instanceof Date
          ? value.toISOString()
          : typeof value === 'number' || typeof value === 'boolean'
            ? String(value)
            : '';
    if (/^[=+\-@\t\r]/.test(str)) {
      str = `'${str}`;
    }
    if (/[",\n\r]/.test(str)) {
      str = `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  async listSalesOrders(
    query: ListSalesOrdersQueryDto,
    actor: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCallerContext(actor);
    this.assertRequestedOwnerInScope(query.ownerId, ctx.scope);

    const result = await this.salesOrderRepository.findList(ctx.scope, query);
    return {
      data: result.data.map((order) =>
        QuotationMapper.toSalesOrderResponse(
          order,
          ctx.canViewCost,
          ctx.canViewFinancial,
        ),
      ),
      meta: result.meta,
    };
  }

  async getSalesOrderById(
    id: Types.ObjectId,
    actor: AuthenticatedUser,
  ): Promise<SalesOrderResponse> {
    const ctx = await this.resolveCallerContext(actor);
    const order = await this.salesOrderRepository.findScopedById(id, ctx.scope);
    if (!order) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Sales Order not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return QuotationMapper.toSalesOrderResponse(
      order,
      ctx.canViewCost,
      ctx.canViewFinancial,
    );
  }

  async updateSalesOrderStatus(
    id: Types.ObjectId,
    dto: UpdateSalesOrderStatusDto,
    actor: AuthenticatedUser,
    metadata?: { ipAddress?: string | null; userAgent?: string | null },
  ): Promise<SalesOrderResponse> {
    const ctx = await this.resolveCallerContext(actor);
    const existing = await this.salesOrderRepository.findScopedById(
      id,
      ctx.scope,
    );
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Sales Order not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (String(existing.status) !== String(dto.status)) {
      const allowedNext = SALES_ORDER_STATUS_TRANSITIONS[existing.status] ?? [];
      if (!allowedNext.includes(dto.status)) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          `Invalid Sales Order status transition from ${existing.status} to ${dto.status}`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    const updateData: Record<string, unknown> = {
      status: dto.status,
      updatedBy: ctx.actorId,
    };
    if (dto.orderNotes !== undefined) {
      updateData.orderNotes = dto.orderNotes.trim() || null;
    }

    const updated = await this.salesOrderRepository.updateStatus(
      id,
      ctx.scope,
      updateData,
    );
    if (!updated) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Sales Order not found or outside authorized scope',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.auditLogsService.createAuditLog({
      actorId: ctx.actorId,
      action: AuditAction.SALES_ORDER_STATUS_CHANGED,
      targetId: id,
      targetModel: AuditTargetModel.SALES_ORDER,
      details: {
        orderNumber: existing.orderNumber,
        fromStatus: existing.status,
        toStatus: dto.status,
      },
      ipAddress: metadata?.ipAddress ?? null,
      userAgent: metadata?.userAgent ?? null,
    });

    await this.crmNotificationsService?.notifyUserSafe({
      recipientUserId: existing.ownerId ?? existing.createdBy,
      actorUserId: ctx.actorId,
      category: NotificationCategory.SALES_ORDER_UPDATED,
      title: `Sales Order ${existing.orderNumber}: ${dto.status}`,
      message: `Sales order status changed from ${existing.status} to ${dto.status}.`,
      entityType: 'SalesOrder',
      entityId: id,
    });

    const reloaded =
      (await this.salesOrderRepository.findScopedById(id, ctx.scope)) ??
      updated;
    return QuotationMapper.toSalesOrderResponse(
      reloaded,
      ctx.canViewCost,
      ctx.canViewFinancial,
    );
  }

  async exportSalesOrdersCsv(
    query: ListSalesOrdersQueryDto,
    actor: AuthenticatedUser,
    metadata?: { ipAddress?: string | null; userAgent?: string | null },
  ): Promise<string> {
    const ctx = await this.resolveCallerContext(actor);
    this.assertRequestedOwnerInScope(query.ownerId, ctx.scope);

    const rows = await this.salesOrderRepository.findForExport(
      ctx.scope,
      query,
      2000,
    );
    const mapped = rows.map((row) =>
      QuotationMapper.toSalesOrderResponse(
        row,
        ctx.canViewCost,
        ctx.canViewFinancial,
      ),
    );

    const headers = [
      'Order Number',
      'Quotation Number',
      'Status',
      'Company',
      'Contact',
      'Deal',
      'Owner',
      'Currency',
      ...(ctx.canViewFinancial
        ? ['Subtotal', 'Discount', 'Tax', 'Grand Total']
        : []),
      'Created At',
    ];

    const lines = [headers.map((h) => this.escapeCsvCell(h)).join(',')];
    for (const order of mapped) {
      const contactName = order.contact
        ? `${order.contact.firstName ?? ''} ${order.contact.lastName ?? ''}`.trim()
        : '';
      const ownerLabel = order.owner
        ? `${order.owner.firstName ?? ''} ${order.owner.lastName ?? ''}`.trim() ||
          order.owner.email ||
          order.ownerId
        : order.ownerId;
      const rowCells: unknown[] = [
        order.orderNumber,
        order.quoteNumber ?? '',
        order.status,
        order.company?.name ?? '',
        contactName,
        order.deal?.title ?? '',
        ownerLabel,
        order.currency,
        ...(ctx.canViewFinancial
          ? [
              order.subtotalAmount ?? '',
              order.totalDiscountAmount ?? '',
              order.totalTaxAmount ?? '',
              order.grandTotal ?? '',
            ]
          : []),
        order.createdAt ?? '',
      ];
      lines.push(rowCells.map((cell) => this.escapeCsvCell(cell)).join(','));
    }

    await this.auditLogsService.createAuditLog({
      actorId: ctx.actorId,
      action: AuditAction.SALES_ORDER_EXPORTED,
      targetId: null,
      targetModel: AuditTargetModel.SALES_ORDER,
      details: {
        exportedCount: mapped.length,
        financialIncluded: ctx.canViewFinancial,
        statusFilter: query.status ?? null,
        ownerFilter: query.ownerId ?? null,
      },
      ipAddress: metadata?.ipAddress ?? null,
      userAgent: metadata?.userAgent ?? null,
    });

    return lines.join('\r\n');
  }
}
