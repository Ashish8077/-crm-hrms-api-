import { SUPPORTED_PAYROLL_CURRENCIES } from '../../payroll-configuration/constants/payroll-configuration.constant';

export enum ExpenseStatus {
  PENDING_MANAGER_APPROVAL = 'PENDING_MANAGER_APPROVAL',
  PENDING_HR_APPROVAL = 'PENDING_HR_APPROVAL',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
  PAID = 'PAID',
}

export enum ExpenseCategory {
  TRAVEL = 'TRAVEL',
  ACCOMMODATION = 'ACCOMMODATION',
  MEALS = 'MEALS',
  TRANSPORT = 'TRANSPORT',
  OFFICE_SUPPLIES = 'OFFICE_SUPPLIES',
  COMMUNICATION = 'COMMUNICATION',
  TRAINING = 'TRAINING',
  MEDICAL = 'MEDICAL',
  OTHER = 'OTHER',
}

export enum ExpenseApprovalDecision {
  APPROVE = 'APPROVE',
  REJECT = 'REJECT',
}

export const EXPENSE_SORT_FIELDS = [
  'createdAt',
  'expenseDate',
  'amount',
  'status',
  'title',
  'category',
] as const;

export type ExpenseSortField = (typeof EXPENSE_SORT_FIELDS)[number];

export const EXPENSE_SORT_ORDERS = ['asc', 'desc'] as const;

export type ExpenseSortOrder = (typeof EXPENSE_SORT_ORDERS)[number];

export const EXPENSE_CONSTANTS = {
  TITLE_MIN_LENGTH: 3,
  TITLE_MAX_LENGTH: 150,
  DESCRIPTION_MAX_LENGTH: 1000,
  REASON_MIN_LENGTH: 5,
  REASON_MAX_LENGTH: 500,
  REMARKS_MAX_LENGTH: 500,
  PAYMENT_REFERENCE_MAX_LENGTH: 100,
  MIN_AMOUNT: 0.01,
  MAX_AMOUNT: 10_000_000,
  MAX_SUBMISSION_AGE_DAYS: 90,
  DEFAULT_CURRENCY: 'INR',
  SUPPORTED_CURRENCIES: SUPPORTED_PAYROLL_CURRENCIES,
  MAX_RECEIPT_SIZE_BYTES: 5 * 1024 * 1024, // 5 MB
  ALLOWED_RECEIPT_MIME_TYPES: [
    'application/pdf',
    'image/jpeg',
    'image/png',
  ] as const,
  RECEIPT_STORAGE_PREFIX: 'hrms/employees',
  DEFAULT_PAGE: 1,
  DEFAULT_LIMIT: 20,
  MAX_PAGE_LIMIT: 100,
} as const;

export const ALLOWED_EXPENSE_TRANSITIONS: Record<
  ExpenseStatus,
  readonly ExpenseStatus[]
> = {
  [ExpenseStatus.PENDING_MANAGER_APPROVAL]: [
    ExpenseStatus.PENDING_HR_APPROVAL,
    ExpenseStatus.REJECTED,
  ],
  [ExpenseStatus.PENDING_HR_APPROVAL]: [
    ExpenseStatus.APPROVED,
    ExpenseStatus.REJECTED,
  ],
  [ExpenseStatus.APPROVED]: [ExpenseStatus.PAID],
  [ExpenseStatus.REJECTED]: [],
  [ExpenseStatus.PAID]: [],
};
