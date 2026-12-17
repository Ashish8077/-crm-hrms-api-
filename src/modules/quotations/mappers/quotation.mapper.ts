import { Types } from 'mongoose';
import { QuotationLean } from '../repositories/quotation.repository';
import { SalesOrderLean } from '../repositories/sales-order.repository';
import {
  fromMinorUnits,
  unscaleQuantity,
} from '../constants/quotation-financial.constant';

export interface QuotationItemResponse {
  id?: string;
  productId: string;
  name: string;
  sku: string;
  hsnSacCode?: string | null;
  type: string;
  quantity: number;
  unitPrice?: number;
  costPrice?: number;
  discountPercent: number;
  discountAmount?: number;
  netLineTotal?: number;
  taxRate: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  totalTaxAmount?: number;
  lineGrandTotal?: number;
  discountApprovalId?: string | null;
}

export interface QuotationResponse {
  id: string;
  quoteNumber: string;
  title?: string | null;
  parentQuoteId?: string | null;
  rootQuoteId: string;
  revisionNumber: number;
  isLatestRevision: boolean;
  companyId: string | null;
  company?: { id: string; name?: string } | null;
  contactId: string;
  contact?: {
    id: string;
    firstName: string;
    lastName: string;
    email?: string;
    phone?: string;
  } | null;
  ownerId: string;
  owner?: {
    id: string;
    email?: string;
    firstName?: string;
    lastName?: string;
  } | null;
  dealId?: string | null;
  deal?: { id: string; title: string; stage?: string } | null;
  leadId?: string | null;
  status: string;
  approvalStatus: string;
  requiredApprovalTiers: number[];
  currentApprovalTier: number;
  approvalRequestedAt?: Date | null;
  approvalRequestNote?: string | null;
  quoteDate: Date;
  expiryDate: Date;
  items: QuotationItemResponse[];
  subtotalAmount?: number;
  totalDiscountAmount?: number;
  taxableAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  totalTaxAmount?: number;
  grandTotal?: number;
  currency: string;
  sellerState: string;
  buyerState: string;
  isInterState: boolean;
  totalMrr?: number;
  totalArr?: number;
  clientViewedAt?: Date | null;
  customerName?: string | null;
  customerEmail?: string | null;
  digitalSignatureName?: string | null;
  acceptedAt?: Date | null;
  rejectedAt?: Date | null;
  rejectionReason?: string | null;
  convertedToOrder: boolean;
  salesOrderId?: string | null;
  convertedAt?: Date | null;
  termsAndConditions?: string | null;
  notes?: string | null;
  pdfKey?: string | null;
  version: number;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface SalesOrderItemResponse {
  id?: string;
  productId: string;
  name: string;
  sku: string;
  hsnSacCode?: string | null;
  type: string;
  quantity: number;
  unitPrice?: number;
  costPrice?: number;
  discountPercent: number;
  discountAmount?: number;
  netLineTotal?: number;
  taxRate: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  totalTaxAmount?: number;
  lineGrandTotal?: number;
  discountApprovalId?: string | null;
}

export interface SalesOrderResponse {
  id: string;
  orderNumber: string;
  quotationId: string | null;
  quoteNumber?: string | null;
  companyId: string | null;
  company?: { id: string; name?: string } | null;
  contactId: string;
  contact?: {
    id: string;
    firstName?: string;
    lastName?: string;
    email?: string;
  } | null;
  dealId?: string | null;
  deal?: { id: string; title?: string; stage?: string } | null;
  ownerId: string;
  owner?: {
    id: string;
    email?: string;
    firstName?: string;
    lastName?: string;
  } | null;
  status: string;
  items: SalesOrderItemResponse[];
  subtotalAmount?: number;
  totalDiscountAmount?: number;
  taxableAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  totalTaxAmount?: number;
  grandTotal?: number;
  currency: string;
  billingAddress?: unknown;
  shippingAddress?: unknown;
  expectedDeliveryDate?: Date | null;
  notes?: string | null;
  orderNotes?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface PublicPortalQuotationResponse {
  quoteNumber: string;
  title?: string | null;
  revisionNumber: number;
  quoteDate: Date;
  expiryDate: Date;
  items: Array<{
    name: string;
    sku: string;
    quantity: number;
    unitPrice: number;
    discountPercent: number;
    discountAmount: number;
    netLineTotal: number;
    taxRate: number;
    cgstAmount: number;
    sgstAmount: number;
    igstAmount: number;
    totalTaxAmount: number;
    lineGrandTotal: number;
  }>;
  subtotalAmount: number;
  totalDiscountAmount: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  totalTaxAmount: number;
  grandTotal: number;
  currency: string;
  sellerState: string;
  buyerState: string;
  isInterState: boolean;
  status: string;
  customerName?: string | null;
  customerEmail?: string | null;
  digitalSignatureName?: string | null;
  termsAndConditions?: string | null;
  notes?: string | null;
}

function extractId(val: unknown): string | null {
  if (!val) return null;
  if (typeof val === 'object' && '_id' in val) {
    return (val as { _id: Types.ObjectId | string })._id.toString();
  }
  if (typeof val === 'string') return val;
  if (val instanceof Types.ObjectId) return val.toString();
  return (val as { toString(): string }).toString();
}

export class QuotationMapper {
  static toResponse(
    quote: QuotationLean,
    canViewCost = false,
    canViewFinancial = true,
  ): QuotationResponse {
    const currency = quote.currency || 'INR';
    const showCost = canViewCost && canViewFinancial;

    const items: QuotationItemResponse[] = (quote.items || []).map((item) => {
      const resp: QuotationItemResponse = {
        id: item._id ? item._id.toString() : undefined,
        productId: item.productId ? item.productId.toString() : '',
        name: item.name,
        sku: item.sku,
        hsnSacCode: item.hsnSacCode ?? null,
        type: item.type,
        quantity: unscaleQuantity(item.quantityScaled),
        discountPercent: Number((item.discountBasisPoints / 100).toFixed(2)),
        taxRate: Number((item.taxBasisPoints / 100).toFixed(2)),
        discountApprovalId: item.discountApprovalId
          ? item.discountApprovalId.toString()
          : null,
      };

      if (canViewFinancial) {
        resp.unitPrice = fromMinorUnits(item.unitPriceMinor, currency);
        resp.discountAmount = fromMinorUnits(item.discountMinor, currency);
        resp.netLineTotal = fromMinorUnits(item.netLineTotalMinor, currency);
        resp.cgstAmount = fromMinorUnits(item.cgstMinor, currency);
        resp.sgstAmount = fromMinorUnits(item.sgstMinor, currency);
        resp.igstAmount = fromMinorUnits(item.igstMinor, currency);
        resp.totalTaxAmount = fromMinorUnits(item.totalTaxMinor, currency);
        resp.lineGrandTotal = fromMinorUnits(
          item.lineGrandTotalMinor,
          currency,
        );
      }

      if (showCost && item.costPriceMinor !== undefined) {
        resp.costPrice = fromMinorUnits(item.costPriceMinor, currency);
      }

      return resp;
    });

    let companySummary: QuotationResponse['company'] = null;
    if (
      quote.companyId &&
      typeof quote.companyId === 'object' &&
      'name' in quote.companyId
    ) {
      const co = quote.companyId as unknown as {
        _id: Types.ObjectId | string;
        name?: string;
      };
      companySummary = { id: co._id.toString(), name: co.name };
    }

    let contactSummary: QuotationResponse['contact'] = null;
    if (
      quote.contactId &&
      typeof quote.contactId === 'object' &&
      'firstName' in quote.contactId
    ) {
      const c = quote.contactId as unknown as {
        _id: Types.ObjectId | string;
        firstName: string;
        lastName: string;
        email?: string;
        phone?: string;
      };
      contactSummary = {
        id: c._id.toString(),
        firstName: c.firstName,
        lastName: c.lastName,
        email: c.email,
        phone: c.phone,
      };
    }

    let dealSummary: QuotationResponse['deal'] = null;
    if (
      quote.dealId &&
      typeof quote.dealId === 'object' &&
      'title' in quote.dealId
    ) {
      const d = quote.dealId as unknown as {
        _id: Types.ObjectId | string;
        title: string;
        stage?: string;
      };
      dealSummary = {
        id: d._id.toString(),
        title: d.title,
        stage: d.stage,
      };
    }

    let ownerSummary: QuotationResponse['owner'] = null;
    if (
      quote.ownerId &&
      typeof quote.ownerId === 'object' &&
      'email' in quote.ownerId
    ) {
      const u = quote.ownerId as unknown as {
        _id: Types.ObjectId | string;
        email?: string;
        firstName?: string;
        lastName?: string;
      };
      ownerSummary = {
        id: u._id.toString(),
        email: u.email,
        firstName: u.firstName,
        lastName: u.lastName,
      };
    }

    const base: QuotationResponse = {
      id: quote._id.toString(),
      quoteNumber: quote.quoteNumber,
      title: quote.title ?? null,
      parentQuoteId: extractId(quote.parentQuoteId),
      rootQuoteId: extractId(quote.rootQuoteId) || quote._id.toString(),
      revisionNumber: quote.revisionNumber,
      isLatestRevision: quote.isLatestRevision,
      companyId: extractId(quote.companyId),
      company: companySummary,
      contactId: extractId(quote.contactId) || '',
      contact: contactSummary,
      ownerId: extractId(quote.ownerId) || '',
      owner: ownerSummary,
      dealId: extractId(quote.dealId),
      deal: dealSummary,
      leadId: extractId(quote.leadId),
      status: quote.status,
      approvalStatus: quote.approvalStatus,
      requiredApprovalTiers: quote.requiredApprovalTiers || [],
      currentApprovalTier: quote.currentApprovalTier || 1,
      approvalRequestedAt: quote.approvalRequestedAt ?? null,
      approvalRequestNote: quote.approvalRequestNote ?? null,
      quoteDate: quote.quoteDate,
      expiryDate: quote.expiryDate,
      items,
      currency,
      sellerState: quote.sellerState,
      buyerState: quote.buyerState,
      isInterState: quote.isInterState,
      clientViewedAt: quote.clientViewedAt ?? null,
      customerName: quote.customerName ?? null,
      customerEmail: quote.customerEmail ?? null,
      digitalSignatureName: quote.digitalSignatureName ?? null,
      acceptedAt: quote.acceptedAt ?? null,
      rejectedAt: quote.rejectedAt ?? null,
      rejectionReason: quote.rejectionReason ?? null,
      convertedToOrder: quote.convertedToOrder || false,
      salesOrderId: extractId(quote.salesOrderId),
      convertedAt: quote.convertedAt ?? null,
      termsAndConditions: quote.termsAndConditions ?? null,
      notes: quote.notes ?? null,
      pdfKey: quote.pdfKey ?? null,
      version: quote.version,
      createdAt: quote.createdAt,
      updatedAt: quote.updatedAt,
    };

    if (canViewFinancial) {
      base.subtotalAmount = fromMinorUnits(quote.subtotalMinor, currency);
      base.totalDiscountAmount = fromMinorUnits(
        quote.totalDiscountMinor,
        currency,
      );
      base.taxableAmount = fromMinorUnits(quote.taxableAmountMinor, currency);
      base.cgstAmount = fromMinorUnits(quote.cgstAmountMinor, currency);
      base.sgstAmount = fromMinorUnits(quote.sgstAmountMinor, currency);
      base.igstAmount = fromMinorUnits(quote.igstAmountMinor, currency);
      base.totalTaxAmount = fromMinorUnits(quote.totalTaxAmountMinor, currency);
      base.grandTotal = fromMinorUnits(quote.grandTotalMinor, currency);
      base.totalMrr = fromMinorUnits(quote.totalMrrMinor || 0, currency);
      base.totalArr = fromMinorUnits(quote.totalArrMinor || 0, currency);
    }

    return base;
  }

  static toResponseList(
    quotes: QuotationLean[],
    canViewCost = false,
    canViewFinancial = true,
  ): QuotationResponse[] {
    return quotes.map((q) => this.toResponse(q, canViewCost, canViewFinancial));
  }

  static toPortalResponse(quote: QuotationLean): PublicPortalQuotationResponse {
    const currency = quote.currency || 'INR';

    return {
      quoteNumber: quote.quoteNumber,
      title: quote.title ?? null,
      revisionNumber: quote.revisionNumber,
      quoteDate: quote.quoteDate,
      expiryDate: quote.expiryDate,
      items: (quote.items || []).map((item) => ({
        name: item.name,
        sku: item.sku,
        quantity: unscaleQuantity(item.quantityScaled),
        unitPrice: fromMinorUnits(item.unitPriceMinor, currency),
        discountPercent: Number((item.discountBasisPoints / 100).toFixed(2)),
        discountAmount: fromMinorUnits(item.discountMinor, currency),
        netLineTotal: fromMinorUnits(item.netLineTotalMinor, currency),
        taxRate: Number((item.taxBasisPoints / 100).toFixed(2)),
        cgstAmount: fromMinorUnits(item.cgstMinor, currency),
        sgstAmount: fromMinorUnits(item.sgstMinor, currency),
        igstAmount: fromMinorUnits(item.igstMinor, currency),
        totalTaxAmount: fromMinorUnits(item.totalTaxMinor, currency),
        lineGrandTotal: fromMinorUnits(item.lineGrandTotalMinor, currency),
      })),
      subtotalAmount: fromMinorUnits(quote.subtotalMinor, currency),
      totalDiscountAmount: fromMinorUnits(quote.totalDiscountMinor, currency),
      taxableAmount: fromMinorUnits(quote.taxableAmountMinor, currency),
      cgstAmount: fromMinorUnits(quote.cgstAmountMinor, currency),
      sgstAmount: fromMinorUnits(quote.sgstAmountMinor, currency),
      igstAmount: fromMinorUnits(quote.igstAmountMinor, currency),
      totalTaxAmount: fromMinorUnits(quote.totalTaxAmountMinor, currency),
      grandTotal: fromMinorUnits(quote.grandTotalMinor, currency),
      currency,
      sellerState: quote.sellerState,
      buyerState: quote.buyerState,
      isInterState: quote.isInterState,
      status: quote.status,
      customerName: quote.customerName ?? null,
      customerEmail: quote.customerEmail ?? null,
      digitalSignatureName: quote.digitalSignatureName ?? null,
      termsAndConditions: quote.termsAndConditions ?? null,
      notes: quote.notes ?? null,
    };
  }

  static toSalesOrderResponse(
    order: SalesOrderLean,
    canViewCost = false,
    canViewFinancial = true,
  ): SalesOrderResponse {
    const currency = order.currency || 'INR';
    const showCost = canViewCost && canViewFinancial;

    const items: SalesOrderItemResponse[] = (order.items || []).map((item) => {
      const mapped: SalesOrderItemResponse = {
        id: item._id ? item._id.toString() : undefined,
        productId: item.productId ? item.productId.toString() : '',
        name: item.name,
        sku: item.sku,
        hsnSacCode: item.hsnSacCode ?? null,
        type: item.type,
        quantity: unscaleQuantity(item.quantityScaled),
        discountPercent: Number((item.discountBasisPoints / 100).toFixed(2)),
        taxRate: Number((item.taxBasisPoints / 100).toFixed(2)),
        discountApprovalId: item.discountApprovalId
          ? item.discountApprovalId.toString()
          : null,
      };
      if (canViewFinancial) {
        mapped.unitPrice = fromMinorUnits(item.unitPriceMinor, currency);
        mapped.discountAmount = fromMinorUnits(item.discountMinor, currency);
        mapped.netLineTotal = fromMinorUnits(item.netLineTotalMinor, currency);
        mapped.cgstAmount = fromMinorUnits(item.cgstMinor, currency);
        mapped.sgstAmount = fromMinorUnits(item.sgstMinor, currency);
        mapped.igstAmount = fromMinorUnits(item.igstMinor, currency);
        mapped.totalTaxAmount = fromMinorUnits(item.totalTaxMinor, currency);
        mapped.lineGrandTotal = fromMinorUnits(
          item.lineGrandTotalMinor,
          currency,
        );
      }
      if (showCost && item.costPriceMinor !== undefined) {
        mapped.costPrice = fromMinorUnits(item.costPriceMinor, currency);
      }
      return mapped;
    });

    const quoteRef =
      order.quotationId &&
      typeof order.quotationId === 'object' &&
      'quoteNumber' in order.quotationId
        ? ((order.quotationId as { quoteNumber?: string }).quoteNumber ?? null)
        : null;

    const companySummary =
      order.companyId &&
      typeof order.companyId === 'object' &&
      'name' in order.companyId
        ? {
            id: extractId(order.companyId) || '',
            name: (order.companyId as { name?: string }).name,
          }
        : null;

    const contactSummary =
      order.contactId &&
      typeof order.contactId === 'object' &&
      'firstName' in order.contactId
        ? {
            id: extractId(order.contactId) || '',
            firstName: (order.contactId as { firstName?: string }).firstName,
            lastName: (order.contactId as { lastName?: string }).lastName,
            email: (order.contactId as { email?: string }).email,
          }
        : null;

    const dealSummary =
      order.dealId &&
      typeof order.dealId === 'object' &&
      'title' in order.dealId
        ? {
            id: extractId(order.dealId) || '',
            title: (order.dealId as { title?: string }).title,
            stage: (order.dealId as { stage?: string }).stage,
          }
        : null;

    const ownerSummary =
      order.ownerId &&
      typeof order.ownerId === 'object' &&
      'email' in order.ownerId
        ? {
            id: extractId(order.ownerId) || '',
            email: (order.ownerId as { email?: string }).email,
            firstName: (order.ownerId as { firstName?: string }).firstName,
            lastName: (order.ownerId as { lastName?: string }).lastName,
          }
        : null;

    const resp: SalesOrderResponse = {
      id: order._id.toString(),
      orderNumber: order.orderNumber,
      quotationId: extractId(order.quotationId),
      quoteNumber: quoteRef,
      companyId: extractId(order.companyId),
      company: companySummary,
      contactId: extractId(order.contactId) || '',
      contact: contactSummary,
      dealId: extractId(order.dealId),
      deal: dealSummary,
      ownerId: extractId(order.ownerId) || '',
      owner: ownerSummary,
      status: order.status,
      items,
      currency,
      billingAddress: order.billingAddress ?? null,
      shippingAddress: order.shippingAddress ?? null,
      expectedDeliveryDate: order.expectedDeliveryDate ?? null,
      notes: order.notes ?? null,
      orderNotes: order.orderNotes ?? null,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
    };

    if (canViewFinancial) {
      resp.subtotalAmount = fromMinorUnits(order.subtotalMinor || 0, currency);
      resp.totalDiscountAmount = fromMinorUnits(
        order.totalDiscountMinor || 0,
        currency,
      );
      resp.taxableAmount = fromMinorUnits(
        order.taxableAmountMinor || 0,
        currency,
      );
      resp.cgstAmount = fromMinorUnits(order.cgstAmountMinor || 0, currency);
      resp.sgstAmount = fromMinorUnits(order.sgstAmountMinor || 0, currency);
      resp.igstAmount = fromMinorUnits(order.igstAmountMinor || 0, currency);
      resp.totalTaxAmount = fromMinorUnits(
        order.totalTaxAmountMinor || 0,
        currency,
      );
      resp.grandTotal = fromMinorUnits(order.grandTotalMinor, currency);
    }

    return resp;
  }
}
