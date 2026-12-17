import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import { Types } from 'mongoose';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import {
  buildPaginationMeta,
  calculateSkip,
} from '../../../common/pagination/pagination.util';
import { PaginatedResult } from '../../../common/pagination/types/pagination.types';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { DashboardCacheService } from '../../dashboard/services/dashboard-cache.service';
import { DataScopeService } from '../../dashboard/services/data-scope.service';
import { CrmNotificationsService } from '../../dashboard/services/crm-notifications.service';
import { NotificationCategory } from '../../tasks/schemas/activity-notification.schema';
import { isUnrestrictedOrgScope } from '../../dashboard/types/data-scope.types';
import { SystemRole } from '../../roles/constants/role.constant';
import { RoleRepository } from '../../roles/repositories/role.repository';
import { UserRepository } from '../../users/repositories/user.repository';
import { UserStatus } from '../../users/constants/user-status.constant';
import { DiscountApprovalStatus } from '../constants/product.constant';
import {
  CreateDiscountApprovalDto,
  EscalateDiscountApprovalDto,
  ListDiscountApprovalsQueryDto,
  ReviewDiscountAction,
  ReviewDiscountApprovalDto,
} from '../dto/discount-approval.dto';
import { ProductVisibilityContext } from '../mappers/product.mapper';
import { DiscountApprovalRepository } from '../repositories/discount-approval.repository';
import { ProductRepository } from '../repositories/product.repository';
import {
  DiscountApprovalLean,
  DiscountApprovalRequestStatus,
  DiscountApprovalTier,
} from '../schemas/discount-approval.schema';
import {
  PriceCalculatorService,
  roundCurrency,
} from './price-calculator.service';

export interface DiscountApprovalResponse {
  id: string;
  requestNumber: string;
  productId: string;
  productName: string;
  productSku: string;
  dealId?: string | null;
  quotationId?: string | null;
  companyId?: string | null;
  quantity: number;
  currency: string;
  baseUnitPrice: number;
  effectiveUnitPrice: number;
  requestedDiscountPercent: number;
  requestedUnitPrice: number;
  discountAmountPerUnit: number;
  commercialImpact: number;
  floorPriceSnapshot?: number;
  repMaxDiscountSnapshot: number;
  managerMaxDiscountSnapshot: number;
  requiredTier: DiscountApprovalTier;
  assignedApproverId?: string | null;
  requestReason: string;
  status: DiscountApprovalRequestStatus;
  requestedBy: string;
  ownerId: string;
  expiresAt: Date;
  reviewedBy?: string | null;
  reviewedAt?: Date | null;
  reviewComment?: string | null;
  escalatedTo?: string | null;
  escalatedAt?: Date | null;
  approvalHistory: Array<{
    action: string;
    actorId: string;
    comment?: string | null;
    previousStatus?: string | null;
    newStatus: string;
    timestamp: Date;
  }>;
  createdAt?: Date;
  updatedAt?: Date;
}

@Injectable()
export class DiscountApprovalsService {
  private readonly logger = new Logger(DiscountApprovalsService.name);

  constructor(
    private readonly discountApprovalRepository: DiscountApprovalRepository,
    private readonly productRepository: ProductRepository,
    private readonly priceCalculatorService: PriceCalculatorService,
    private readonly roleRepository: RoleRepository,
    private readonly auditLogsService: AuditLogsService,
    @Optional() private readonly dataScopeService?: DataScopeService,
    @Optional() private readonly dashboardCacheService?: DashboardCacheService,
    @Optional() private readonly userRepository?: UserRepository,
    @Optional()
    private readonly crmNotificationsService?: CrmNotificationsService,
  ) {}

  private mapToResponse(
    doc: DiscountApprovalLean,
    visibility: ProductVisibilityContext,
  ): DiscountApprovalResponse {
    return {
      id: doc._id.toString(),
      requestNumber: doc.requestNumber,
      productId: doc.productId.toString(),
      productName: doc.productName,
      productSku: doc.productSku,
      dealId: doc.dealId ? doc.dealId.toString() : null,
      quotationId: doc.quotationId ? doc.quotationId.toString() : null,
      companyId: doc.companyId ? doc.companyId.toString() : null,
      quantity: doc.quantity,
      currency: doc.currency,
      baseUnitPrice: doc.baseUnitPrice,
      effectiveUnitPrice: doc.effectiveUnitPrice,
      requestedDiscountPercent: doc.requestedDiscountPercent,
      requestedUnitPrice: doc.requestedUnitPrice,
      discountAmountPerUnit: doc.discountAmountPerUnit,
      commercialImpact: doc.commercialImpact,
      floorPriceSnapshot: visibility.canViewFloorPrice
        ? doc.floorPriceSnapshot
        : undefined,
      repMaxDiscountSnapshot: doc.repMaxDiscountSnapshot,
      managerMaxDiscountSnapshot: doc.managerMaxDiscountSnapshot,
      requiredTier: doc.requiredTier,
      assignedApproverId: doc.assignedApproverId
        ? doc.assignedApproverId.toString()
        : null,
      requestReason: doc.requestReason,
      status: doc.status,
      requestedBy: doc.requestedBy.toString(),
      ownerId: doc.ownerId.toString(),
      expiresAt: doc.expiresAt,
      reviewedBy: doc.reviewedBy ? doc.reviewedBy.toString() : null,
      reviewedAt: doc.reviewedAt ?? null,
      reviewComment: doc.reviewComment ?? null,
      escalatedTo: doc.escalatedTo ? doc.escalatedTo.toString() : null,
      escalatedAt: doc.escalatedAt ?? null,
      approvalHistory: (doc.approvalHistory || []).map((h) => ({
        action: h.action,
        actorId: h.actorId.toString(),
        comment: h.comment ?? null,
        previousStatus: h.previousStatus ?? null,
        newStatus: h.newStatus,
        timestamp: h.timestamp,
      })),
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  }

  private async resolveAllowedOwnerIds(caller: AuthenticatedUser): Promise<{
    scopeLevel: string;
    isOrganizationUnrestricted: boolean;
    ownerIds: Types.ObjectId[];
    callerId: Types.ObjectId;
  }> {
    const callerId = new Types.ObjectId(caller.userId);
    if (!this.dataScopeService) {
      return {
        scopeLevel: 'SELF',
        isOrganizationUnrestricted: false,
        ownerIds: [callerId],
        callerId,
      };
    }
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);
    return {
      scopeLevel: scope.scopeLevel,
      isOrganizationUnrestricted: isUnrestrictedOrgScope(scope),
      ownerIds: scope.ownerIds,
      callerId,
    };
  }

  private async assertWithinScope(
    doc: DiscountApprovalLean,
    caller: AuthenticatedUser,
  ): Promise<{
    scopeLevel: string;
    isOrganizationUnrestricted: boolean;
    ownerIds: Types.ObjectId[];
    callerId: Types.ObjectId;
  }> {
    const resolved = await this.resolveAllowedOwnerIds(caller);
    if (resolved.isOrganizationUnrestricted) {
      return resolved;
    }

    const ownerMatch = resolved.ownerIds.some(
      (id) => id.equals(doc.ownerId) || id.equals(doc.requestedBy),
    );
    const assigneeMatch =
      doc.assignedApproverId?.equals(resolved.callerId) ||
      doc.escalatedTo?.equals(resolved.callerId);

    if (!ownerMatch && !assigneeMatch) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Discount approval request is outside your authorized data scope',
        HttpStatus.FORBIDDEN,
      );
    }

    return resolved;
  }

  private determineTier(
    requestedDiscountPercent: number,
    repMax: number,
    managerMax: number,
    floorBreached: boolean,
  ): DiscountApprovalTier {
    if (floorBreached || requestedDiscountPercent > managerMax) {
      return DiscountApprovalTier.PRICE_OVERRIDE;
    }
    const managerMidpoint = roundCurrency(repMax + (managerMax - repMax) * 0.5);
    if (requestedDiscountPercent > managerMidpoint) {
      return DiscountApprovalTier.SALES_HEAD;
    }
    return DiscountApprovalTier.SALES_MANAGER;
  }

  async createRequest(
    dto: CreateDiscountApprovalDto,
    caller: AuthenticatedUser,
    visibility: ProductVisibilityContext,
  ): Promise<DiscountApprovalResponse> {
    const actorId = new Types.ObjectId(caller.userId);
    const productId = new Types.ObjectId(dto.productId);
    const product = await this.productRepository.findById(productId);
    if (!product || !product.isActive) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Active product not found for discount request',
        HttpStatus.NOT_FOUND,
      );
    }

    const dealId = dto.dealId ? new Types.ObjectId(dto.dealId) : null;
    const quotationId = dto.quotationId
      ? new Types.ObjectId(dto.quotationId)
      : null;

    await this.discountApprovalRepository.markExpiredPending();

    // Prevent duplicate concurrent pending requests for the same scope
    const duplicate =
      await this.discountApprovalRepository.findDuplicatePending(
        productId,
        actorId,
        dealId,
        quotationId,
      );
    if (duplicate) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        `Active discount approval request (${duplicate.requestNumber}) already exists for this product context`,
        HttpStatus.CONFLICT,
      );
    }

    const effectiveUnitPrice =
      this.priceCalculatorService.resolveEffectiveUnitPrice(
        product,
        dto.quantity,
      );
    const guardrail = this.priceCalculatorService.evaluateDiscountGuardrail(
      product,
      dto.requestedDiscountPercent,
      effectiveUnitPrice,
      false, // Evaluate relative to standard rep quota
    );

    if (guardrail.status === DiscountApprovalStatus.APPROVED) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Discount (${dto.requestedDiscountPercent}%) is already within your permitted quota (${product.repMaxDiscountPercent}%) and does not require approval`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const floorBreached =
      product.floorPrice > 0 &&
      guardrail.unitPriceAfterDiscount < product.floorPrice;
    const exceedsManagerMax =
      dto.requestedDiscountPercent > product.managerMaxDiscountPercent;

    if (
      (floorBreached || exceedsManagerMax) &&
      !visibility.canOverridePrice &&
      !visibility.isSuperAdmin
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        guardrail.reason ||
          'Requested discount breaches floor price or maximum allowable limit',
        HttpStatus.BAD_REQUEST,
      );
    }

    const requiredTier = this.determineTier(
      dto.requestedDiscountPercent,
      product.repMaxDiscountPercent,
      product.managerMaxDiscountPercent,
      floorBreached || exceedsManagerMax,
    );

    const expiryDays = dto.expiryDays ?? 7;
    const expiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000);
    const commercialImpact = roundCurrency(
      guardrail.discountPerUnit * dto.quantity,
    );
    const requestNumber = `DSC-${new Date().getFullYear()}-${crypto
      .randomBytes(3)
      .toString('hex')
      .toUpperCase()}`;

    const created = await this.discountApprovalRepository.create({
      requestNumber,
      productId,
      productName: product.name,
      productSku: product.sku,
      dealId,
      quotationId,
      companyId: dto.companyId ? new Types.ObjectId(dto.companyId) : null,
      quantity: dto.quantity,
      currency: product.currency,
      baseUnitPrice: product.unitPrice,
      effectiveUnitPrice,
      requestedDiscountPercent: dto.requestedDiscountPercent,
      requestedUnitPrice: guardrail.unitPriceAfterDiscount,
      discountAmountPerUnit: guardrail.discountPerUnit,
      commercialImpact,
      floorPriceSnapshot: product.floorPrice,
      repMaxDiscountSnapshot: product.repMaxDiscountPercent,
      managerMaxDiscountSnapshot: product.managerMaxDiscountPercent,
      requiredTier,
      assignedApproverId: dto.assignedApproverId
        ? new Types.ObjectId(dto.assignedApproverId)
        : null,
      requestReason: dto.requestReason.trim(),
      status: DiscountApprovalRequestStatus.PENDING,
      requestedBy: actorId,
      ownerId: actorId,
      expiresAt,
      approvalHistory: [
        {
          action: 'REQUESTED',
          actorId,
          comment: dto.requestReason.trim(),
          previousStatus: null,
          newStatus: DiscountApprovalRequestStatus.PENDING,
          timestamp: new Date(),
        },
      ],
    });

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.DISCOUNT_APPROVAL_REQUESTED,
      targetId: created._id,
      targetModel: AuditTargetModel.DISCOUNT_APPROVAL,
      details: {
        requestNumber: created.requestNumber,
        productId: product._id.toString(),
        productSku: product.sku,
        requestedDiscountPercent: dto.requestedDiscountPercent,
        requiredTier,
        dealId: dto.dealId ?? null,
        quotationId: dto.quotationId ?? null,
      },
      ipAddress: null,
      userAgent: null,
    });

    await this.dashboardCacheService?.bumpDealsEpoch();
    if (created.assignedApproverId) {
      await this.crmNotificationsService?.notifyUserSafe({
        recipientUserId: created.assignedApproverId,
        actorUserId: actorId,
        category: NotificationCategory.DISCOUNT_APPROVAL,
        title: `Discount Approval Requested: ${created.requestNumber}`,
        message: `${product.name} (${dto.requestedDiscountPercent}% discount) awaits your approval.`,
        entityType: 'DiscountApproval',
        entityId: created._id,
      });
    }
    return this.mapToResponse(created, visibility);
  }

  async listRequests(
    query: ListDiscountApprovalsQueryDto,
    caller: AuthenticatedUser,
    visibility: ProductVisibilityContext,
  ): Promise<PaginatedResult<DiscountApprovalResponse>> {
    await this.discountApprovalRepository.markExpiredPending();
    const { isOrganizationUnrestricted, ownerIds, callerId } =
      await this.resolveAllowedOwnerIds(caller);

    const filter: Record<string, unknown> = {};
    if (!isOrganizationUnrestricted) {
      filter.$or = [
        { ownerId: { $in: ownerIds } },
        { requestedBy: { $in: ownerIds } },
        { assignedApproverId: callerId },
        { escalatedTo: callerId },
      ];
    }

    if (query.status) filter.status = query.status;
    if (query.productId) filter.productId = new Types.ObjectId(query.productId);
    if (query.dealId) filter.dealId = new Types.ObjectId(query.dealId);
    if (query.quotationId) {
      filter.quotationId = new Types.ObjectId(query.quotationId);
    }

    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = calculateSkip(page, limit);

    const [items, total] = await Promise.all([
      this.discountApprovalRepository.findAll(filter, skip, limit),
      this.discountApprovalRepository.count(filter),
    ]);

    return {
      data: items.map((doc) => this.mapToResponse(doc, visibility)),
      meta: buildPaginationMeta(total, page, limit),
    };
  }

  async getRequestById(
    id: Types.ObjectId,
    caller: AuthenticatedUser,
    visibility: ProductVisibilityContext,
  ): Promise<DiscountApprovalResponse> {
    await this.discountApprovalRepository.markExpiredPending();
    const doc = await this.discountApprovalRepository.findById(id);
    if (!doc) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Discount approval request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.assertWithinScope(doc, caller);
    return this.mapToResponse(doc, visibility);
  }

  async reviewRequest(
    id: Types.ObjectId,
    dto: ReviewDiscountApprovalDto,
    caller: AuthenticatedUser,
    visibility: ProductVisibilityContext,
  ): Promise<DiscountApprovalResponse> {
    await this.discountApprovalRepository.markExpiredPending();
    const doc = await this.discountApprovalRepository.findById(id);
    if (!doc) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Discount approval request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const { callerId } = await this.assertWithinScope(doc, caller);

    // Separation of duties: prevent self-approval unless Super Admin
    if (doc.requestedBy.equals(callerId) && !visibility.isSuperAdmin) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Separation of duties: You cannot approve or reject your own discount request',
        HttpStatus.FORBIDDEN,
      );
    }

    // Role tier check for SALES_HEAD / PRICE_OVERRIDE tiers
    const roles = await this.roleRepository.findActiveByIds(caller.roleIds);
    const roleKeys = new Set(roles.map((r) => r.key));
    const isSalesHeadOrAdmin =
      visibility.isSuperAdmin ||
      roleKeys.has(SystemRole.ADMIN) ||
      roleKeys.has('business-head') ||
      roleKeys.has(SystemRole.SALES_HEAD) ||
      roleKeys.has(SystemRole.FINANCE);

    if (
      doc.assignedApproverId &&
      !doc.assignedApproverId.equals(callerId) &&
      !isSalesHeadOrAdmin
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only the assigned approver or higher department leadership can review this request',
        HttpStatus.FORBIDDEN,
      );
    }

    if (
      doc.status !== DiscountApprovalRequestStatus.PENDING &&
      doc.status !== DiscountApprovalRequestStatus.ESCALATED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Request cannot be reviewed from status '${doc.status}'`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (dto.action === ReviewDiscountAction.APPROVE) {
      // Revalidate live product limits before final approval
      const product = await this.productRepository.findById(doc.productId);
      if (!product || !product.isActive) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Underlying catalog product is missing or inactive',
          HttpStatus.BAD_REQUEST,
        );
      }

      const liveUnitPrice =
        this.priceCalculatorService.resolveEffectiveUnitPrice(
          product,
          doc.quantity,
        );
      const discountedLive = roundCurrency(
        liveUnitPrice * (1 - doc.requestedDiscountPercent / 100),
      );
      const liveFloorBreached =
        product.floorPrice > 0 && discountedLive < product.floorPrice;
      const liveExceedsMgrMax =
        doc.requestedDiscountPercent > product.managerMaxDiscountPercent;

      if (
        (liveFloorBreached || liveExceedsMgrMax) &&
        !visibility.canOverridePrice &&
        !visibility.isSuperAdmin
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Approval blocked: Discount breaches product floor price or maximum limit without override permission',
          HttpStatus.FORBIDDEN,
        );
      }

      if (
        doc.requiredTier === DiscountApprovalTier.PRICE_OVERRIDE &&
        !visibility.canOverridePrice &&
        !visibility.isSuperAdmin
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'This discount tier requires price override permission',
          HttpStatus.FORBIDDEN,
        );
      }

      if (
        doc.requiredTier === DiscountApprovalTier.SALES_HEAD &&
        !isSalesHeadOrAdmin
      ) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'This discount tier requires Sales Head, Business Head, Finance, or Admin authority',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    const nextStatus =
      dto.action === ReviewDiscountAction.APPROVE
        ? DiscountApprovalRequestStatus.APPROVED
        : DiscountApprovalRequestStatus.REJECTED;

    const updated = await this.discountApprovalRepository.updateById(id, {
      $set: {
        status: nextStatus,
        reviewedBy: callerId,
        reviewedAt: new Date(),
        reviewComment: dto.comment?.trim() || null,
      },
      $push: {
        approvalHistory: {
          action: dto.action,
          actorId: callerId,
          comment: dto.comment?.trim() || null,
          previousStatus: doc.status,
          newStatus: nextStatus,
          timestamp: new Date(),
        },
      },
    });

    await this.auditLogsService.createAuditLog({
      actorId: callerId,
      action:
        dto.action === ReviewDiscountAction.APPROVE
          ? AuditAction.DISCOUNT_APPROVAL_APPROVED
          : AuditAction.DISCOUNT_APPROVAL_REJECTED,
      targetId: id,
      targetModel: AuditTargetModel.DISCOUNT_APPROVAL,
      details: {
        requestNumber: doc.requestNumber,
        comment: dto.comment?.trim() || null,
      },
      ipAddress: null,
      userAgent: null,
    });

    await this.dashboardCacheService?.bumpDealsEpoch();
    await this.crmNotificationsService?.notifyUserSafe({
      recipientUserId: doc.requestedBy,
      actorUserId: callerId,
      category: NotificationCategory.DISCOUNT_APPROVAL,
      title: `Discount Request ${nextStatus}: ${doc.requestNumber}`,
      message: dto.comment?.trim()
        ? `${nextStatus}: ${dto.comment.trim()}`
        : `Your discount request for ${doc.productName} was ${nextStatus.toLowerCase()}.`,
      entityType: 'DiscountApproval',
      entityId: id,
    });
    return this.mapToResponse(updated || doc, visibility);
  }

  async escalateRequest(
    id: Types.ObjectId,
    dto: EscalateDiscountApprovalDto,
    caller: AuthenticatedUser,
    visibility: ProductVisibilityContext,
  ): Promise<DiscountApprovalResponse> {
    await this.discountApprovalRepository.markExpiredPending();
    const doc = await this.discountApprovalRepository.findById(id);
    if (!doc) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Discount approval request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const { callerId } = await this.assertWithinScope(doc, caller);
    if (
      doc.status !== DiscountApprovalRequestStatus.PENDING &&
      doc.status !== DiscountApprovalRequestStatus.ESCALATED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot escalate request in status '${doc.status}'`,
        HttpStatus.BAD_REQUEST,
      );
    }

    let escalatedTo: Types.ObjectId | null = null;
    if (dto.escalateToUserId) {
      escalatedTo = new Types.ObjectId(dto.escalateToUserId);
      if (this.userRepository) {
        const targetUser = await this.userRepository.findById(escalatedTo);
        if (
          !targetUser ||
          targetUser.deletedAt ||
          targetUser.status !== UserStatus.ACTIVE
        ) {
          throw new AppError(
            ErrorCode.VALIDATION_ERROR,
            'Escalation target user must exist and be active',
            HttpStatus.BAD_REQUEST,
          );
        }
        const targetRoles = targetUser.roleIds?.length
          ? await this.roleRepository.findActiveByIds(targetUser.roleIds)
          : [];
        const allowedApproverRoles = new Set<string>([
          SystemRole.SUPER_ADMIN,
          SystemRole.ADMIN,
          'business-head',
          SystemRole.SALES_HEAD,
          SystemRole.FINANCE,
        ]);
        if (!targetRoles.some((r) => allowedApproverRoles.has(r.key))) {
          throw new AppError(
            ErrorCode.FORBIDDEN,
            'Escalation target user does not hold senior discount approval leadership role',
            HttpStatus.FORBIDDEN,
          );
        }
      }
    }

    const nextRequiredTier =
      doc.requiredTier === DiscountApprovalTier.PRICE_OVERRIDE
        ? DiscountApprovalTier.PRICE_OVERRIDE
        : DiscountApprovalTier.SALES_HEAD;

    const updated = await this.discountApprovalRepository.updateById(id, {
      $set: {
        status: DiscountApprovalRequestStatus.ESCALATED,
        requiredTier: nextRequiredTier,
        escalatedTo,
        escalatedAt: new Date(),
      },
      $push: {
        approvalHistory: {
          action: 'ESCALATED',
          actorId: callerId,
          comment: dto.reason.trim(),
          previousStatus: doc.status,
          newStatus: DiscountApprovalRequestStatus.ESCALATED,
          timestamp: new Date(),
        },
      },
    });

    await this.auditLogsService.createAuditLog({
      actorId: callerId,
      action: AuditAction.DISCOUNT_APPROVAL_ESCALATED,
      targetId: id,
      targetModel: AuditTargetModel.DISCOUNT_APPROVAL,
      details: {
        requestNumber: doc.requestNumber,
        escalatedTo: dto.escalateToUserId ?? null,
        reason: dto.reason.trim(),
      },
      ipAddress: null,
      userAgent: null,
    });

    await this.dashboardCacheService?.bumpDealsEpoch();
    if (escalatedTo) {
      await this.crmNotificationsService?.notifyUserSafe({
        recipientUserId: escalatedTo,
        actorUserId: callerId,
        category: NotificationCategory.DISCOUNT_APPROVAL,
        title: `Escalated Discount Approval: ${doc.requestNumber}`,
        message: `Escalated for your review (${dto.reason.trim()}).`,
        entityType: 'DiscountApproval',
        entityId: id,
      });
    }
    return this.mapToResponse(updated || doc, visibility);
  }

  async cancelRequest(
    id: Types.ObjectId,
    caller: AuthenticatedUser,
    visibility: ProductVisibilityContext,
  ): Promise<DiscountApprovalResponse> {
    const doc = await this.discountApprovalRepository.findById(id);
    if (!doc) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Discount approval request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const { callerId } = await this.assertWithinScope(doc, caller);
    if (!doc.requestedBy.equals(callerId) && !visibility.isSuperAdmin) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Only the requester or Super Admin can cancel this pending request',
        HttpStatus.FORBIDDEN,
      );
    }

    if (
      doc.status !== DiscountApprovalRequestStatus.PENDING &&
      doc.status !== DiscountApprovalRequestStatus.ESCALATED
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot cancel request in status '${doc.status}'`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const updated = await this.discountApprovalRepository.updateById(id, {
      $set: { status: DiscountApprovalRequestStatus.CANCELLED },
      $push: {
        approvalHistory: {
          action: 'CANCELLED',
          actorId: callerId,
          comment: 'Cancelled by requester',
          previousStatus: doc.status,
          newStatus: DiscountApprovalRequestStatus.CANCELLED,
          timestamp: new Date(),
        },
      },
    });

    await this.auditLogsService.createAuditLog({
      actorId: callerId,
      action: AuditAction.DISCOUNT_APPROVAL_CANCELLED,
      targetId: id,
      targetModel: AuditTargetModel.DISCOUNT_APPROVAL,
      details: { requestNumber: doc.requestNumber },
      ipAddress: null,
      userAgent: null,
    });

    await this.dashboardCacheService?.bumpDealsEpoch();
    return this.mapToResponse(updated || doc, visibility);
  }

  async revalidateRequest(
    id: Types.ObjectId,
    caller: AuthenticatedUser,
    visibility: ProductVisibilityContext,
  ): Promise<{
    request: DiscountApprovalResponse;
    valid: boolean;
    liveUnitPrice: number;
    liveDiscountedPrice: number;
    liveGuardrailStatus: DiscountApprovalStatus;
    message?: string;
  }> {
    const doc = await this.discountApprovalRepository.findById(id);
    if (!doc) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Discount approval request not found',
        HttpStatus.NOT_FOUND,
      );
    }

    await this.assertWithinScope(doc, caller);
    const product = await this.productRepository.findById(doc.productId);
    if (!product || !product.isActive) {
      return {
        request: this.mapToResponse(doc, visibility),
        valid: false,
        liveUnitPrice: doc.effectiveUnitPrice,
        liveDiscountedPrice: doc.requestedUnitPrice,
        liveGuardrailStatus: DiscountApprovalStatus.REJECTED_FLOOR_BREACH,
        message: 'Catalog product is deleted or inactive',
      };
    }

    const liveUnitPrice = this.priceCalculatorService.resolveEffectiveUnitPrice(
      product,
      doc.quantity,
    );
    const guardrail = this.priceCalculatorService.evaluateDiscountGuardrail(
      product,
      doc.requestedDiscountPercent,
      liveUnitPrice,
      visibility.canApproveDiscount || visibility.isSuperAdmin,
    );

    return {
      request: this.mapToResponse(doc, visibility),
      valid:
        guardrail.status !== DiscountApprovalStatus.REJECTED_FLOOR_BREACH ||
        visibility.canOverridePrice ||
        visibility.isSuperAdmin,
      liveUnitPrice,
      liveDiscountedPrice: guardrail.unitPriceAfterDiscount,
      liveGuardrailStatus: guardrail.status,
      message: guardrail.reason,
    };
  }

  async listEscalationTargets(caller: AuthenticatedUser): Promise<
    Array<{
      id: string;
      email: string;
      name: string;
      roleKeys: string[];
    }>
  > {
    const allowedKeys = new Set<string>([
      SystemRole.SUPER_ADMIN,
      SystemRole.ADMIN,
      'business-head',
      SystemRole.SALES_HEAD,
      SystemRole.FINANCE,
    ]);
    const allRoles = await this.roleRepository.findAll({ isActive: true });
    const seniorRoles = allRoles.filter((r) => allowedKeys.has(r.key));
    if (seniorRoles.length === 0 || !this.userRepository) {
      return [];
    }
    const roleKeyById = new Map<string, string>(
      seniorRoles.map((r) => [r._id.toString(), r.key]),
    );
    const users = await this.userRepository.findByRoleIds(
      seniorRoles.map((r) => r._id),
    );
    return users
      .filter(
        (u) =>
          !u.deletedAt &&
          u.status === UserStatus.ACTIVE &&
          u._id.toString() !== caller.userId.toString(),
      )
      .map((u) => {
        const uRecord = u as unknown as {
          _id: Types.ObjectId;
          email?: string;
          firstName?: string;
          lastName?: string;
          roleIds?: Types.ObjectId[];
        };
        const fullName =
          `${uRecord.firstName ?? ''} ${uRecord.lastName ?? ''}`.trim() ||
          uRecord.email ||
          uRecord._id.toString();
        return {
          id: uRecord._id.toString(),
          email: uRecord.email ?? '',
          name: fullName,
          roleKeys: (uRecord.roleIds ?? [])
            .map((rid) => roleKeyById.get(rid.toString()))
            .filter((k): k is string => Boolean(k)),
        };
      });
  }
}
