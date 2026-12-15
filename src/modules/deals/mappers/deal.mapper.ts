import { Types } from 'mongoose';
import { Deal } from '../schemas/deal.schema';
import { DealProduct } from '../schemas/deal-product.schema';
import { DealProductDto } from '../dto/create-deal.dto';
import {
  DEFAULT_STAGE_FORECAST_MAP,
  DealApprovalStatus,
  DealRiskLevel,
  ForecastCategory,
  fromMinorUnits,
  toMinorUnits,
} from '../constants/deal.constant';
import { DealStatus } from '../constants/deal-status.constant';

export type DealLean = Deal & { _id: Types.ObjectId };

export interface DealProductResponse {
  id?: string;
  productId?: string | null;
  name: string;
  sku?: string | null;
  quantity: number;
  unitPrice: number | null;
  discount?: number;
  total: number | null;
  description?: string | null;
}

export interface DealNoteResponse {
  id: string;
  content: string;
  createdBy: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface DealDocumentResponse {
  id: string;
  fileName: string;
  fileKey: string;
  fileType?: string | null;
  fileSize?: number;
  uploadedBy: string;
  uploadedAt: Date;
}

export interface DealStageHistoryResponse {
  id: string;
  previousStage?: string | null;
  newStage: string;
  previousProbability?: number | null;
  newProbability: number;
  changedBy: string;
  changedAt: Date;
  reason?: string | null;
}

export interface ClosureHistoryResponse {
  id: string;
  closedAt: Date;
  closedBy: string;
  closedStatus: string;
  closedStage: string;
  lostReason?: string | null;
  lostCompetitor?: string | null;
  closingQuotationId?: string | null;
  reopenedAt?: Date | null;
  reopenedBy?: string | null;
  reopenReason?: string | null;
}

export interface DealResponse {
  id: string;
  title: string;
  description?: string | null;
  pipeline: string;
  stage: string;
  status: string;
  amount: number | null;
  currency: string;
  probability: number;
  weightedAmount: number | null;
  financialDataHidden?: boolean;
  expectedCloseDate?: Date | null;
  actualCloseDate?: Date | null;
  companyId?: string | null;
  company?: { id: string; name: string } | null;
  contactId?: string | null;
  contact?: {
    id: string;
    firstName: string;
    lastName: string;
    email?: string;
    phone?: string;
  } | null;
  ownerId?: string | null;
  owner?: { id: string; email?: string } | null;
  leadId?: string | null;
  products: DealProductResponse[];
  notesCount: number;
  notes?: DealNoteResponse[];
  documentsCount: number;
  documents?: DealDocumentResponse[];
  closureHistory: ClosureHistoryResponse[];
  stageHistory: DealStageHistoryResponse[];
  lostReason?: string | null;
  lostCompetitor?: string | null;
  lossReasonCategory?: string | null;
  competitor?: string | null;
  nextStep?: string | null;
  forecastCategory: ForecastCategory;
  lastActivityAt?: Date | null;
  lastStageChangedAt?: Date | null;
  source?: string | null;
  approvalStatus: DealApprovalStatus;
  approvedBy?: string | null;
  approvedAt?: Date | null;
  approvalNote?: string | null;
  closingQuotationId?: string | null;
  strategicAccount: boolean;
  salesCycleDays?: number | null;
  dealAgeDays: number;
  daysInCurrentStage: number;
  isOverdue: boolean;
  riskLevel: DealRiskLevel;
  riskReasons: string[];
  tags: string[];
  priority: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export class DealMapper {
  static calculateProductTotals(
    products: DealProductDto[],
    currency: string,
  ): DealProduct[] {
    return products.map((p) => {
      const unitPriceMinor = toMinorUnits(p.unitPrice, currency);
      const discount = p.discount ?? 0;
      const factor = (100 - discount) / 100;
      const itemTotalMinor = Math.round(p.quantity * unitPriceMinor * factor);
      const total = fromMinorUnits(itemTotalMinor, currency);

      return {
        _id: new Types.ObjectId(),
        productId: p.productId ? new Types.ObjectId(p.productId) : null,
        name: p.name.trim(),
        sku: p.sku ? p.sku.trim() : null,
        quantity: p.quantity,
        unitPrice: p.unitPrice,
        discount,
        total,
        description: p.description ? p.description.trim() : null,
      };
    });
  }

  static computeRiskAssessment(deal: DealLean): {
    dealAgeDays: number;
    daysInCurrentStage: number;
    isOverdue: boolean;
    riskLevel: DealRiskLevel;
    riskReasons: string[];
  } {
    const now = Date.now();
    const createdTime = deal.createdAt
      ? new Date(deal.createdAt).getTime()
      : now;
    const stageChangedTime = deal.lastStageChangedAt
      ? new Date(deal.lastStageChangedAt).getTime()
      : deal.updatedAt
        ? new Date(deal.updatedAt).getTime()
        : createdTime;
    const lastActivityTime = deal.lastActivityAt
      ? new Date(deal.lastActivityAt).getTime()
      : deal.updatedAt
        ? new Date(deal.updatedAt).getTime()
        : createdTime;

    const dealAgeDays = Math.max(0, Math.floor((now - createdTime) / 86400000));
    const daysInCurrentStage = Math.max(
      0,
      Math.floor((now - stageChangedTime) / 86400000),
    );
    const daysSinceActivity = Math.max(
      0,
      Math.floor((now - lastActivityTime) / 86400000),
    );

    if (deal.status !== DealStatus.OPEN) {
      return {
        dealAgeDays,
        daysInCurrentStage,
        isOverdue: false,
        riskLevel: DealRiskLevel.LOW,
        riskReasons: [],
      };
    }

    const riskReasons: string[] = [];
    let isOverdue = false;
    if (deal.expectedCloseDate) {
      const expectedTime = new Date(deal.expectedCloseDate).getTime();
      if (expectedTime < now) {
        isOverdue = true;
        riskReasons.push('Expected close date has passed');
      }
    }
    if (daysSinceActivity >= 14) {
      riskReasons.push(`No recorded activity in ${daysSinceActivity} days`);
    }
    if (daysInCurrentStage >= 21) {
      riskReasons.push(
        `Stuck in stage ${deal.stage} for ${daysInCurrentStage} days`,
      );
    }
    if (!deal.nextStep || !deal.nextStep.trim()) {
      riskReasons.push('Missing concrete next step');
    }
    if (!deal.companyId && !deal.contactId) {
      riskReasons.push('Missing linked company or primary contact');
    }

    let riskLevel = DealRiskLevel.LOW;
    if (isOverdue || daysSinceActivity >= 14 || riskReasons.length >= 3) {
      riskLevel = DealRiskLevel.HIGH;
    } else if (riskReasons.length >= 1) {
      riskLevel = DealRiskLevel.MEDIUM;
    }

    return {
      dealAgeDays,
      daysInCurrentStage,
      isOverdue,
      riskLevel,
      riskReasons,
    };
  }

  static calculateWeightedAmount(
    amount: number,
    probability: number,
    currency: string,
  ): number {
    const amountMinor = toMinorUnits(amount, currency);
    const weightedMinor = Math.round(amountMinor * (probability / 100));
    return fromMinorUnits(weightedMinor, currency);
  }

  static toResponse(
    deal: DealLean,
    options?: {
      includeNotes?: boolean;
      includeDocuments?: boolean;
      canViewFinancial?: boolean;
    },
  ): DealResponse {
    const canViewFinancial = options?.canViewFinancial !== false;
    const dealId = deal._id ? deal._id.toString() : '';
    const currency = deal.currency ?? 'USD';
    const probability = deal.probability ?? 0;
    const rawAmount = deal.amount ?? 0;
    const amount = canViewFinancial ? rawAmount : null;
    const weightedAmount = canViewFinancial
      ? this.calculateWeightedAmount(rawAmount, probability, currency)
      : null;

    const activeNotes = (deal.notes ?? []).filter((n) => !n.deletedAt);
    const activeDocuments = (deal.documents ?? []).filter((d) => !d.deletedAt);

    // Support populated references if available
    let companySummary: { id: string; name: string } | null = null;
    if (
      deal.companyId &&
      typeof deal.companyId === 'object' &&
      'name' in deal.companyId
    ) {
      const comp = deal.companyId as unknown as {
        _id: Types.ObjectId;
        name: string;
      };
      companySummary = { id: comp._id.toString(), name: comp.name };
    }

    let contactSummary: {
      id: string;
      firstName: string;
      lastName: string;
      email?: string;
      phone?: string;
    } | null = null;
    if (
      deal.contactId &&
      typeof deal.contactId === 'object' &&
      'firstName' in deal.contactId
    ) {
      const cont = deal.contactId as unknown as {
        _id: Types.ObjectId;
        firstName: string;
        lastName: string;
        email?: string;
        phone?: string;
      };
      contactSummary = {
        id: cont._id.toString(),
        firstName: cont.firstName,
        lastName: cont.lastName,
        email: cont.email,
        phone: cont.phone,
      };
    }

    let ownerSummary: { id: string; email?: string } | null = null;
    if (
      deal.ownerId &&
      typeof deal.ownerId === 'object' &&
      'email' in deal.ownerId
    ) {
      const usr = deal.ownerId as unknown as {
        _id: Types.ObjectId;
        email?: string;
      };
      ownerSummary = { id: usr._id.toString(), email: usr.email };
    }

    const extractId = (val: unknown): string | null => {
      if (!val) return null;
      if (typeof val === 'object' && '_id' in val) {
        const objWithId = val as { _id: Types.ObjectId };
        return objWithId._id.toString();
      }
      return (val as Types.ObjectId).toString();
    };

    const companyIdStr = extractId(deal.companyId);
    const contactIdStr = extractId(deal.contactId);
    const ownerIdStr = extractId(deal.ownerId);
    const leadIdStr = extractId(deal.leadId);
    const approvedByStr = extractId(deal.approvedBy);
    const closingQuotationIdStr = extractId(deal.closingQuotationId);

    const riskAssessment = this.computeRiskAssessment(deal);
    const stageEnum = deal.stage;
    const forecastCategory =
      deal.forecastCategory ||
      DEFAULT_STAGE_FORECAST_MAP[stageEnum] ||
      ForecastCategory.PIPELINE;

    const response: DealResponse = {
      id: dealId,
      title: deal.title,
      description: deal.description ?? null,
      pipeline: deal.pipeline,
      stage: deal.stage,
      status: deal.status,
      amount,
      currency,
      probability,
      weightedAmount,
      ...(canViewFinancial ? {} : { financialDataHidden: true }),
      expectedCloseDate: deal.expectedCloseDate ?? null,
      actualCloseDate: deal.actualCloseDate ?? null,
      companyId: companyIdStr,
      company: companySummary,
      contactId: contactIdStr,
      contact: contactSummary,
      ownerId: ownerIdStr,
      owner: ownerSummary,
      leadId: leadIdStr,
      products: (deal.products ?? []).map((p) => ({
        id: p._id ? p._id.toString() : undefined,
        productId: p.productId ? p.productId.toString() : null,
        name: p.name,
        sku: p.sku ?? null,
        quantity: p.quantity,
        unitPrice: canViewFinancial ? p.unitPrice : null,
        discount: canViewFinancial ? (p.discount ?? 0) : 0,
        total: canViewFinancial ? p.total : null,
        description: p.description ?? null,
      })),
      notesCount: activeNotes.length,
      documentsCount: activeDocuments.length,
      closureHistory: (deal.closureHistory ?? []).map((ch) => ({
        id: ch._id ? ch._id.toString() : '',
        closedAt: ch.closedAt,
        closedBy: ch.closedBy ? ch.closedBy.toString() : '',
        closedStatus: ch.closedStatus,
        closedStage: ch.closedStage,
        lostReason: ch.lostReason ?? null,
        lostCompetitor: ch.lostCompetitor ?? null,
        closingQuotationId: ch.closingQuotationId
          ? ch.closingQuotationId.toString()
          : null,
        reopenedAt: ch.reopenedAt ?? null,
        reopenedBy: ch.reopenedBy ? ch.reopenedBy.toString() : null,
        reopenReason: ch.reopenReason ?? null,
      })),
      stageHistory: (deal.stageHistory ?? []).map((sh) => ({
        id: sh._id ? sh._id.toString() : '',
        previousStage: sh.previousStage ?? null,
        newStage: sh.newStage,
        previousProbability: sh.previousProbability ?? null,
        newProbability: sh.newProbability,
        changedBy: sh.changedBy ? sh.changedBy.toString() : '',
        changedAt: sh.changedAt,
        reason: sh.reason ?? null,
      })),
      lostReason: deal.lostReason ?? null,
      lostCompetitor: deal.lostCompetitor ?? null,
      lossReasonCategory: deal.lossReasonCategory ?? null,
      competitor: deal.competitor ?? deal.lostCompetitor ?? null,
      nextStep: deal.nextStep ?? null,
      forecastCategory,
      lastActivityAt: deal.lastActivityAt ?? null,
      lastStageChangedAt: deal.lastStageChangedAt ?? null,
      source: deal.source ?? null,
      approvalStatus: deal.approvalStatus ?? DealApprovalStatus.NOT_REQUIRED,
      approvedBy: approvedByStr,
      approvedAt: deal.approvedAt ?? null,
      approvalNote: deal.approvalNote ?? null,
      closingQuotationId: closingQuotationIdStr,
      strategicAccount: Boolean(deal.strategicAccount),
      salesCycleDays: deal.salesCycleDays ?? null,
      dealAgeDays: riskAssessment.dealAgeDays,
      daysInCurrentStage: riskAssessment.daysInCurrentStage,
      isOverdue: riskAssessment.isOverdue,
      riskLevel: riskAssessment.riskLevel,
      riskReasons: riskAssessment.riskReasons,
      tags: deal.tags ?? [],
      priority: deal.priority,
      createdAt: deal.createdAt,
      updatedAt: deal.updatedAt,
    };

    if (options?.includeNotes) {
      response.notes = activeNotes.map((n) => ({
        id: n._id ? n._id.toString() : '',
        content: n.content,
        createdBy: n.createdBy ? n.createdBy.toString() : '',
        createdAt: n.createdAt,
        updatedAt: n.updatedAt,
      }));
    }

    if (options?.includeDocuments) {
      response.documents = activeDocuments.map((d) => ({
        id: d._id ? d._id.toString() : '',
        fileName: d.fileName,
        fileKey: d.fileKey,
        fileType: d.fileType ?? null,
        fileSize: d.fileSize ?? 0,
        uploadedBy: d.uploadedBy ? d.uploadedBy.toString() : '',
        uploadedAt: d.uploadedAt,
      }));
    }

    return response;
  }

  static toResponseList(
    deals: DealLean[],
    options?: {
      includeNotes?: boolean;
      includeDocuments?: boolean;
      canViewFinancial?: boolean;
    },
  ): DealResponse[] {
    return deals.map((d) => this.toResponse(d, options));
  }
}
