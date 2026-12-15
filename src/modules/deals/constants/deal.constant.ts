import { DealStage } from './deal-stage.constant';

export const DEFAULT_PIPELINE = 'STANDARD';
export const DEFAULT_CURRENCY = 'USD';
export const DEAL_MAX_NOTES = 100;
export const DEAL_MAX_DOCUMENTS = 50;
export const DEAL_HIGH_VALUE_APPROVAL_THRESHOLD = 100000;

export const DEAL_APPROVAL_LIMITS = {
  TIER_1_MANAGER_MAX: 500_000,
  TIER_2_HEAD_FINANCE_MAX: 2_500_000,
} as const;

export enum DealPriority {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
  URGENT = 'URGENT',
}

export enum ForecastCategory {
  PIPELINE = 'PIPELINE',
  BEST_CASE = 'BEST_CASE',
  COMMIT = 'COMMIT',
  CLOSED_WON = 'CLOSED_WON',
  CLOSED_LOST = 'CLOSED_LOST',
}

export enum DealApprovalStatus {
  NOT_REQUIRED = 'NOT_REQUIRED',
  PENDING_APPROVAL = 'PENDING_APPROVAL',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

export enum DealSource {
  INBOUND = 'INBOUND',
  OUTBOUND = 'OUTBOUND',
  REFERRAL = 'REFERRAL',
  PARTNER = 'PARTNER',
  LEAD_CONVERSION = 'LEAD_CONVERSION',
  EXISTING_CUSTOMER = 'EXISTING_CUSTOMER',
  EVENT = 'EVENT',
  OTHER = 'OTHER',
}

export enum DealRiskLevel {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
}

export enum DealLossReasonCategory {
  PRICE_BUDGET = 'PRICE_BUDGET',
  COMPETITOR = 'COMPETITOR',
  TIMING = 'TIMING',
  PRODUCT_FIT = 'PRODUCT_FIT',
  NO_DECISION = 'NO_DECISION',
  CHAMPION_LEFT = 'CHAMPION_LEFT',
  OTHER = 'OTHER',
}

export const DEFAULT_STAGE_FORECAST_MAP: Record<DealStage, ForecastCategory> = {
  [DealStage.NEW]: ForecastCategory.PIPELINE,
  [DealStage.QUALIFIED]: ForecastCategory.PIPELINE,
  [DealStage.DEMO_MEETING]: ForecastCategory.BEST_CASE,
  [DealStage.PROPOSAL_SENT]: ForecastCategory.BEST_CASE,
  [DealStage.NEGOTIATION]: ForecastCategory.COMMIT,
  [DealStage.CLOSED_WON]: ForecastCategory.CLOSED_WON,
  [DealStage.CLOSED_LOST]: ForecastCategory.CLOSED_LOST,
};

export const CURRENCY_PRECISION_MAP: Record<string, number> = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  INR: 2,
  CAD: 2,
  AUD: 2,
  JPY: 0,
  KRW: 0,
  VND: 0,
  KWD: 3,
  BHD: 3,
  OMR: 3,
};

export function getCurrencyPrecision(currency: string): number {
  return CURRENCY_PRECISION_MAP[currency.toUpperCase()] ?? 2;
}

export function getCurrencyMultiplier(currency: string): number {
  const precision = getCurrencyPrecision(currency);
  return Math.pow(10, precision);
}

export function toMinorUnits(amount: number, currency: string): number {
  const multiplier = getCurrencyMultiplier(currency);
  return Math.round(amount * multiplier);
}

export function fromMinorUnits(minorUnits: number, currency: string): number {
  const multiplier = getCurrencyMultiplier(currency);
  return Number(
    (minorUnits / multiplier).toFixed(getCurrencyPrecision(currency)),
  );
}

export const DEAL_CACHE_KEYS = {
  DETAIL: (id: string) => `crm:deals:detail:${id}`,
  PIPELINE: (pipeline: string, ownerId?: string) =>
    `crm:deals:pipeline:${pipeline}:${ownerId ?? 'all'}`,
};
