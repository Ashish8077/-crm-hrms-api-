export enum PermissionAction {
  VIEW = 'view',
  CREATE = 'create',
  EDIT = 'edit',
  DELETE = 'delete',
  EXPORT = 'export',
  APPROVE = 'approve',
  ASSIGN = 'assign',
  REJECT = 'reject',
  APPLY = 'apply',
  ALLOCATE = 'allocate',
  ADJUST = 'adjust',
  CARRY_FORWARD = 'carry_forward',
  CLAIM = 'claim',
  REVIEW = 'review',
  CANCEL_OWN = 'cancel_own',
  VIEW_OWN = 'view_own',
  VIEW_TEAM = 'view_team',
  VIEW_ORGANIZATION = 'view_organization',
  VIEW_PENDING_APPROVALS = 'view_pending_approvals',
  VIEW_OWN_TRANSACTIONS = 'view_own_transactions',
  VIEW_TEAM_TRANSACTIONS = 'view_team_transactions',
  MANAGER_APPROVE = 'manager_approve',
  HR_APPROVE = 'hr_approve',
  REIMBURSE = 'reimburse',
  /** Transfer lead/record ownership with audit trail (distinct from ASSIGN) */
  TRANSFER = 'transfer',
  /** Bulk-assign multiple records to an owner at once */
  BULK_ASSIGN = 'bulk_assign',
  /** Restore a soft-deleted record */
  RESTORE = 'restore',
  /** Import records from an external source */
  IMPORT = 'import',
  /** Manage team/department targets or configurations */
  MANAGE = 'manage',
  /** Override guarded pricing limits (floor / maximum discount thresholds) */
  OVERRIDE = 'override',
  /** Resolve attendance records across all branches (organization-wide HR authority) */
  RESOLVE_ALL = 'resolve_all',
  /** Recruitment & workflow granular actions */
  UPDATE = 'update',
  REASSIGN = 'reassign',
  CANCEL = 'cancel',
  MONITOR = 'monitor',
  CLOSE = 'close',
  BULK = 'bulk',
  SUBMIT = 'submit',
  UPLOAD = 'upload',
  DOWNLOAD = 'download',
  FEEDBACK = 'feedback',
  COMPLETE = 'complete',
  RESPOND = 'respond',
  REOPEN = 'reopen',
}

export enum PermissionModule {
  // Core
  USERS = 'users',
  ROLES = 'roles',
  PERMISSIONS = 'permissions',

  // Organization
  DEPARTMENTS = 'departments',
  TEAMS = 'teams',
  DESIGNATIONS = 'designations',
  BRANCHES = 'branches',
  WORK_SCHEDULES = 'work_schedules',

  // CRM
  LEADS = 'leads',
  CONTACTS = 'contacts',
  COMPANIES = 'companies',
  DEALS = 'deals',
  TASKS = 'tasks',
  ACTIVITIES = 'activities',
  PRODUCTS = 'products',
  PRODUCTS_COST = 'products.cost',
  PRODUCTS_MARGIN = 'products.margin',
  PRODUCTS_FLOOR_PRICE = 'products.floor_price',
  PRODUCTS_PRICING = 'products.pricing',
  PRODUCTS_DISCOUNT = 'products.discount',
  PRODUCTS_ANALYTICS = 'products.analytics',
  PRODUCTS_PRICE = 'products.price',
  QUOTATIONS = 'quotations',
  SALES_ORDERS = 'sales_orders',
  SALES_REPORTS = 'sales.reports',
  SALES_PERFORMANCE = 'sales.performance',
  SALES_TARGETS = 'sales.targets',

  // HR
  EMPLOYEES = 'employees',
  ATTENDANCE = 'attendance',
  LEAVES = 'leaves',
  LEAVE_TYPES = 'leave_types',
  HOLIDAYS = 'holidays',
  LEAVE_BALANCES = 'leave_balances',
  LEAVE_REQUESTS = 'leave_requests',
  LEAVE_CALENDAR = 'leave_calendar',
  COMP_OFF = 'comp_off',
  COMP_OFF_CONFIG = 'comp_off.config',
  PERFORMANCE = 'performance',
  EXPENSES = 'expenses',
  TRAVEL = 'travel',

  // Payroll / Tax
  SALARY = 'salary',
  SALARY_COMPONENTS = 'salary.components',
  SALARY_STRUCTURES = 'salary.structures',
  EMPLOYEE_SALARIES = 'employee.salaries',
  PAYROLL = 'payroll',
  PAYROLL_SETTINGS = 'payroll.settings',
  PAYROLL_CALCULATIONS = 'payroll.calculations',
  PAYROLL_HISTORY = 'payroll.history',
  PAYROLL_REPORTS = 'payroll.reports',
  PAYSLIPS = 'payslips',
  TAX = 'tax',

  // Recruitment / HR Operations
  RECRUITMENT = 'recruitment',
  RECRUITMENT_TASKS = 'recruitment.tasks',
  RECRUITMENT_CLIENTS = 'recruitment.clients',
  RECRUITMENT_JOBS = 'recruitment.jobs',
  RECRUITMENT_CANDIDATES = 'recruitment.candidates',
  RECRUITMENT_ASSIGNMENTS = 'recruitment.assignments',
  RECRUITMENT_CALLING = 'recruitment.calling',
  RECRUITMENT_SCREENING = 'recruitment.screening',
  RECRUITMENT_RESUME = 'recruitment.resume',
  RECRUITMENT_INTERVIEWS = 'recruitment.interviews',
  RECRUITMENT_FOLLOWUPS = 'recruitment.followups',
  RECRUITMENT_INTERNAL_FOLLOWUPS = 'recruitment.internal-followups',
  RECRUITMENT_REPORTS = 'recruitment.reports',
  RECRUITMENT_AUDIT = 'recruitment.audit',
  RECRUITMENT_SETTINGS = 'recruitment.settings',
  ONBOARDING = 'onboarding',
  OFFBOARDING = 'offboarding',
  ASSETS = 'assets',
  HELPDESK = 'helpdesk',
  TRAINING = 'training',

  // Shared Core
  NOTIFICATIONS = 'notifications',
  INBOX = 'inbox',
  FILES = 'files',
  AUDIT_LOGS = 'audit_logs',
  REPORTS = 'reports',
}

/**
 * Modules strictly categorized under the CRM suite.
 * Permissions in these modules grant CRM dashboard access.
 */
export const CRM_MODULES: ReadonlySet<string> = new Set<string>([
  PermissionModule.LEADS,
  PermissionModule.CONTACTS,
  PermissionModule.COMPANIES,
  PermissionModule.DEALS,
  PermissionModule.TASKS,
  PermissionModule.ACTIVITIES,
  PermissionModule.PRODUCTS,
  PermissionModule.PRODUCTS_COST,
  PermissionModule.PRODUCTS_MARGIN,
  PermissionModule.PRODUCTS_FLOOR_PRICE,
  PermissionModule.PRODUCTS_PRICING,
  PermissionModule.PRODUCTS_DISCOUNT,
  PermissionModule.PRODUCTS_ANALYTICS,
  PermissionModule.PRODUCTS_PRICE,
  PermissionModule.QUOTATIONS,
  PermissionModule.SALES_ORDERS,
  PermissionModule.SALES_REPORTS,
  PermissionModule.SALES_PERFORMANCE,
  PermissionModule.SALES_TARGETS,
]);

/**
 * Modules strictly categorized under the HRMS suite.
 * Permissions in these modules grant HRMS dashboard access.
 * Shared organization modules (departments, teams, branches, etc.) are excluded here
 * so shared org access alone does not grant HRMS dashboard access.
 */
export const HRMS_MODULES: ReadonlySet<string> = new Set<string>([
  PermissionModule.EMPLOYEES,
  PermissionModule.ATTENDANCE,
  PermissionModule.LEAVES,
  PermissionModule.LEAVE_TYPES,
  PermissionModule.HOLIDAYS,
  PermissionModule.LEAVE_BALANCES,
  PermissionModule.LEAVE_REQUESTS,
  PermissionModule.LEAVE_CALENDAR,
  PermissionModule.COMP_OFF,
  PermissionModule.COMP_OFF_CONFIG,
  PermissionModule.PERFORMANCE,
  PermissionModule.EXPENSES,
  PermissionModule.TRAVEL,
  PermissionModule.SALARY,
  PermissionModule.SALARY_COMPONENTS,
  PermissionModule.SALARY_STRUCTURES,
  PermissionModule.EMPLOYEE_SALARIES,
  PermissionModule.PAYROLL,
  PermissionModule.PAYROLL_SETTINGS,
  PermissionModule.PAYROLL_CALCULATIONS,
  PermissionModule.PAYROLL_HISTORY,
  PermissionModule.PAYROLL_REPORTS,
  PermissionModule.PAYSLIPS,
  PermissionModule.TAX,
  PermissionModule.RECRUITMENT,
  PermissionModule.RECRUITMENT_TASKS,
  PermissionModule.RECRUITMENT_CLIENTS,
  PermissionModule.RECRUITMENT_JOBS,
  PermissionModule.RECRUITMENT_CANDIDATES,
  PermissionModule.RECRUITMENT_ASSIGNMENTS,
  PermissionModule.RECRUITMENT_CALLING,
  PermissionModule.RECRUITMENT_SCREENING,
  PermissionModule.RECRUITMENT_RESUME,
  PermissionModule.RECRUITMENT_INTERVIEWS,
  PermissionModule.RECRUITMENT_FOLLOWUPS,
  PermissionModule.RECRUITMENT_INTERNAL_FOLLOWUPS,
  PermissionModule.RECRUITMENT_REPORTS,
  PermissionModule.RECRUITMENT_AUDIT,
  PermissionModule.RECRUITMENT_SETTINGS,
  PermissionModule.ONBOARDING,
  PermissionModule.OFFBOARDING,
  PermissionModule.ASSETS,
  PermissionModule.HELPDESK,
  PermissionModule.TRAINING,
]);

/**
 * Modules evaluated during employee offboarding role cleanup.
 * Includes both HRMS operational modules and employee-scoped org structures.
 */
export const HRMS_OFFBOARDING_MODULES: ReadonlySet<string> = new Set<string>([
  ...HRMS_MODULES,
  PermissionModule.DEPARTMENTS,
  PermissionModule.TEAMS,
  PermissionModule.DESIGNATIONS,
  PermissionModule.BRANCHES,
  PermissionModule.WORK_SCHEDULES,
]);

export const PermissionKey = {
  of: (module: PermissionModule, action: PermissionAction): string =>
    `${module}.${action}`,
} as const;

export const PermissionKeys = {
  // Users
  USERS_ASSIGN: PermissionKey.of(
    PermissionModule.USERS,
    PermissionAction.ASSIGN,
  ),
  USERS_VIEW: PermissionKey.of(PermissionModule.USERS, PermissionAction.VIEW),
  USERS_CREATE: PermissionKey.of(
    PermissionModule.USERS,
    PermissionAction.CREATE,
  ),
  USERS_EDIT: PermissionKey.of(PermissionModule.USERS, PermissionAction.EDIT),
  USERS_DELETE: PermissionKey.of(
    PermissionModule.USERS,
    PermissionAction.DELETE,
  ),

  // Roles
  ROLES_VIEW: PermissionKey.of(PermissionModule.ROLES, PermissionAction.VIEW),
  ROLES_CREATE: PermissionKey.of(
    PermissionModule.ROLES,
    PermissionAction.CREATE,
  ),
  ROLES_EDIT: PermissionKey.of(PermissionModule.ROLES, PermissionAction.EDIT),
  ROLES_DELETE: PermissionKey.of(
    PermissionModule.ROLES,
    PermissionAction.DELETE,
  ),
  PERMISSIONS_VIEW: PermissionKey.of(
    PermissionModule.PERMISSIONS,
    PermissionAction.VIEW,
  ),

  // Employees
  EMPLOYEES_VIEW: PermissionKey.of(
    PermissionModule.EMPLOYEES,
    PermissionAction.VIEW,
  ),
  EMPLOYEES_CREATE: PermissionKey.of(
    PermissionModule.EMPLOYEES,
    PermissionAction.CREATE,
  ),
  EMPLOYEES_EDIT: PermissionKey.of(
    PermissionModule.EMPLOYEES,
    PermissionAction.EDIT,
  ),
  EMPLOYEES_DELETE: PermissionKey.of(
    PermissionModule.EMPLOYEES,
    PermissionAction.DELETE,
  ),

  // Work Schedules
  WORK_SCHEDULES_VIEW: PermissionKey.of(
    PermissionModule.WORK_SCHEDULES,
    PermissionAction.VIEW,
  ),
  WORK_SCHEDULES_CREATE: PermissionKey.of(
    PermissionModule.WORK_SCHEDULES,
    PermissionAction.CREATE,
  ),
  WORK_SCHEDULES_EDIT: PermissionKey.of(
    PermissionModule.WORK_SCHEDULES,
    PermissionAction.EDIT,
  ),
  WORK_SCHEDULES_DELETE: PermissionKey.of(
    PermissionModule.WORK_SCHEDULES,
    PermissionAction.DELETE,
  ),

  // Attendance
  ATTENDANCE_VIEW: PermissionKey.of(
    PermissionModule.ATTENDANCE,
    PermissionAction.VIEW,
  ),
  ATTENDANCE_CREATE: PermissionKey.of(
    PermissionModule.ATTENDANCE,
    PermissionAction.CREATE,
  ),
  ATTENDANCE_EDIT: PermissionKey.of(
    PermissionModule.ATTENDANCE,
    PermissionAction.EDIT,
  ),
  ATTENDANCE_DELETE: PermissionKey.of(
    PermissionModule.ATTENDANCE,
    PermissionAction.DELETE,
  ),
  ATTENDANCE_APPROVE: PermissionKey.of(
    PermissionModule.ATTENDANCE,
    PermissionAction.APPROVE,
  ),
  ATTENDANCE_EXPORT: PermissionKey.of(
    PermissionModule.ATTENDANCE,
    PermissionAction.EXPORT,
  ),
  ATTENDANCE_RESOLVE_ALL: PermissionKey.of(
    PermissionModule.ATTENDANCE,
    PermissionAction.RESOLVE_ALL,
  ),

  // Leaves (Legacy / Broad)
  LEAVES_VIEW: PermissionKey.of(PermissionModule.LEAVES, PermissionAction.VIEW),
  LEAVES_CREATE: PermissionKey.of(
    PermissionModule.LEAVES,
    PermissionAction.CREATE,
  ),
  LEAVES_EDIT: PermissionKey.of(PermissionModule.LEAVES, PermissionAction.EDIT),
  LEAVES_DELETE: PermissionKey.of(
    PermissionModule.LEAVES,
    PermissionAction.DELETE,
  ),
  LEAVES_APPROVE: PermissionKey.of(
    PermissionModule.LEAVES,
    PermissionAction.APPROVE,
  ),
  LEAVES_EXPORT: PermissionKey.of(
    PermissionModule.LEAVES,
    PermissionAction.EXPORT,
  ),

  // Granular Leave Types
  LEAVE_TYPES_CREATE: PermissionKey.of(
    PermissionModule.LEAVE_TYPES,
    PermissionAction.CREATE,
  ),
  LEAVE_TYPES_VIEW: PermissionKey.of(
    PermissionModule.LEAVE_TYPES,
    PermissionAction.VIEW,
  ),
  LEAVE_TYPES_EDIT: PermissionKey.of(
    PermissionModule.LEAVE_TYPES,
    PermissionAction.EDIT,
  ),
  LEAVE_TYPES_DELETE: PermissionKey.of(
    PermissionModule.LEAVE_TYPES,
    PermissionAction.DELETE,
  ),

  // Granular Holidays
  HOLIDAYS_CREATE: PermissionKey.of(
    PermissionModule.HOLIDAYS,
    PermissionAction.CREATE,
  ),
  HOLIDAYS_VIEW: PermissionKey.of(
    PermissionModule.HOLIDAYS,
    PermissionAction.VIEW,
  ),
  HOLIDAYS_EDIT: PermissionKey.of(
    PermissionModule.HOLIDAYS,
    PermissionAction.EDIT,
  ),
  HOLIDAYS_DELETE: PermissionKey.of(
    PermissionModule.HOLIDAYS,
    PermissionAction.DELETE,
  ),

  // Granular Leave Balances & Ledger
  LEAVE_BALANCES_VIEW_OWN: PermissionKey.of(
    PermissionModule.LEAVE_BALANCES,
    PermissionAction.VIEW_OWN,
  ),
  LEAVE_BALANCES_VIEW_TEAM: PermissionKey.of(
    PermissionModule.LEAVE_BALANCES,
    PermissionAction.VIEW_TEAM,
  ),
  LEAVE_BALANCES_ALLOCATE: PermissionKey.of(
    PermissionModule.LEAVE_BALANCES,
    PermissionAction.ALLOCATE,
  ),
  LEAVE_BALANCES_ADJUST: PermissionKey.of(
    PermissionModule.LEAVE_BALANCES,
    PermissionAction.ADJUST,
  ),
  LEAVE_BALANCES_CARRY_FORWARD: PermissionKey.of(
    PermissionModule.LEAVE_BALANCES,
    PermissionAction.CARRY_FORWARD,
  ),
  LEAVE_BALANCES_VIEW_OWN_TRANSACTIONS: PermissionKey.of(
    PermissionModule.LEAVE_BALANCES,
    PermissionAction.VIEW_OWN_TRANSACTIONS,
  ),
  LEAVE_BALANCES_VIEW_TEAM_TRANSACTIONS: PermissionKey.of(
    PermissionModule.LEAVE_BALANCES,
    PermissionAction.VIEW_TEAM_TRANSACTIONS,
  ),

  // Granular Leave Requests & Approvals
  LEAVE_REQUESTS_APPLY: PermissionKey.of(
    PermissionModule.LEAVE_REQUESTS,
    PermissionAction.APPLY,
  ),
  LEAVE_REQUESTS_VIEW_OWN: PermissionKey.of(
    PermissionModule.LEAVE_REQUESTS,
    PermissionAction.VIEW_OWN,
  ),
  LEAVE_REQUESTS_VIEW_PENDING_APPROVALS: PermissionKey.of(
    PermissionModule.LEAVE_REQUESTS,
    PermissionAction.VIEW_PENDING_APPROVALS,
  ),
  LEAVE_REQUESTS_VIEW_TEAM: PermissionKey.of(
    PermissionModule.LEAVE_REQUESTS,
    PermissionAction.VIEW_TEAM,
  ),
  LEAVE_REQUESTS_VIEW: PermissionKey.of(
    PermissionModule.LEAVE_REQUESTS,
    PermissionAction.VIEW,
  ),
  LEAVE_REQUESTS_APPROVE: PermissionKey.of(
    PermissionModule.LEAVE_REQUESTS,
    PermissionAction.APPROVE,
  ),
  LEAVE_REQUESTS_REJECT: PermissionKey.of(
    PermissionModule.LEAVE_REQUESTS,
    PermissionAction.REJECT,
  ),
  LEAVE_REQUESTS_CANCEL_OWN: PermissionKey.of(
    PermissionModule.LEAVE_REQUESTS,
    PermissionAction.CANCEL_OWN,
  ),
  LEAVE_REQUESTS_EDIT: PermissionKey.of(
    PermissionModule.LEAVE_REQUESTS,
    PermissionAction.EDIT,
  ),

  // Granular Leave Calendar
  LEAVE_CALENDAR_VIEW_OWN: PermissionKey.of(
    PermissionModule.LEAVE_CALENDAR,
    PermissionAction.VIEW_OWN,
  ),
  LEAVE_CALENDAR_VIEW_TEAM: PermissionKey.of(
    PermissionModule.LEAVE_CALENDAR,
    PermissionAction.VIEW_TEAM,
  ),
  LEAVE_CALENDAR_VIEW_ORGANIZATION: PermissionKey.of(
    PermissionModule.LEAVE_CALENDAR,
    PermissionAction.VIEW_ORGANIZATION,
  ),

  // Granular Compensatory Off (Comp-Off)
  COMP_OFF_CLAIM: PermissionKey.of(
    PermissionModule.COMP_OFF,
    PermissionAction.CLAIM,
  ),
  COMP_OFF_VIEW_OWN: PermissionKey.of(
    PermissionModule.COMP_OFF,
    PermissionAction.VIEW_OWN,
  ),
  COMP_OFF_VIEW_TEAM: PermissionKey.of(
    PermissionModule.COMP_OFF,
    PermissionAction.VIEW_TEAM,
  ),
  COMP_OFF_VIEW: PermissionKey.of(
    PermissionModule.COMP_OFF,
    PermissionAction.VIEW,
  ),
  COMP_OFF_REVIEW: PermissionKey.of(
    PermissionModule.COMP_OFF,
    PermissionAction.REVIEW,
  ),
  COMP_OFF_CONFIG_VIEW: PermissionKey.of(
    PermissionModule.COMP_OFF_CONFIG,
    PermissionAction.VIEW,
  ),
  COMP_OFF_CONFIG_EDIT: PermissionKey.of(
    PermissionModule.COMP_OFF_CONFIG,
    PermissionAction.EDIT,
  ),

  EMPLOYEES_ASSIGN: PermissionKey.of(
    PermissionModule.EMPLOYEES,
    PermissionAction.ASSIGN,
  ),
  EMPLOYEES_TRANSFER: PermissionKey.of(
    PermissionModule.EMPLOYEES,
    PermissionAction.TRANSFER,
  ),

  // Leads
  LEADS_VIEW: PermissionKey.of(PermissionModule.LEADS, PermissionAction.VIEW),
  LEADS_CREATE: PermissionKey.of(
    PermissionModule.LEADS,
    PermissionAction.CREATE,
  ),
  LEADS_EDIT: PermissionKey.of(PermissionModule.LEADS, PermissionAction.EDIT),
  LEADS_DELETE: PermissionKey.of(
    PermissionModule.LEADS,
    PermissionAction.DELETE,
  ),
  LEADS_ASSIGN: PermissionKey.of(
    PermissionModule.LEADS,
    PermissionAction.ASSIGN,
  ),
  LEADS_TRANSFER: PermissionKey.of(
    PermissionModule.LEADS,
    PermissionAction.TRANSFER,
  ),
  LEADS_BULK_ASSIGN: PermissionKey.of(
    PermissionModule.LEADS,
    PermissionAction.BULK_ASSIGN,
  ),
  LEADS_IMPORT: PermissionKey.of(
    PermissionModule.LEADS,
    PermissionAction.IMPORT,
  ),
  LEADS_EXPORT: PermissionKey.of(
    PermissionModule.LEADS,
    PermissionAction.EXPORT,
  ),
  LEADS_RESTORE: PermissionKey.of(
    PermissionModule.LEADS,
    PermissionAction.RESTORE,
  ),

  // Sales Reports, Performance & Targets
  SALES_REPORTS_VIEW: PermissionKey.of(
    PermissionModule.SALES_REPORTS,
    PermissionAction.VIEW,
  ),
  SALES_PERFORMANCE_VIEW: PermissionKey.of(
    PermissionModule.SALES_PERFORMANCE,
    PermissionAction.VIEW,
  ),
  SALES_TARGETS_VIEW: PermissionKey.of(
    PermissionModule.SALES_TARGETS,
    PermissionAction.VIEW,
  ),
  SALES_TARGETS_MANAGE: PermissionKey.of(
    PermissionModule.SALES_TARGETS,
    PermissionAction.MANAGE,
  ),

  // Audit & Permissions Governance
  AUDIT_LOGS_VIEW: PermissionKey.of(
    PermissionModule.AUDIT_LOGS,
    PermissionAction.VIEW,
  ),
  AUDIT_LOGS_EXPORT: PermissionKey.of(
    PermissionModule.AUDIT_LOGS,
    PermissionAction.EXPORT,
  ),

  // Companies
  COMPANIES_VIEW: PermissionKey.of(
    PermissionModule.COMPANIES,
    PermissionAction.VIEW,
  ),
  COMPANIES_CREATE: PermissionKey.of(
    PermissionModule.COMPANIES,
    PermissionAction.CREATE,
  ),
  COMPANIES_EDIT: PermissionKey.of(
    PermissionModule.COMPANIES,
    PermissionAction.EDIT,
  ),
  COMPANIES_DELETE: PermissionKey.of(
    PermissionModule.COMPANIES,
    PermissionAction.DELETE,
  ),
  COMPANIES_ASSIGN: PermissionKey.of(
    PermissionModule.COMPANIES,
    PermissionAction.ASSIGN,
  ),
  COMPANIES_EXPORT: PermissionKey.of(
    PermissionModule.COMPANIES,
    PermissionAction.EXPORT,
  ),

  // Contacts
  CONTACTS_VIEW: PermissionKey.of(
    PermissionModule.CONTACTS,
    PermissionAction.VIEW,
  ),
  CONTACTS_CREATE: PermissionKey.of(
    PermissionModule.CONTACTS,
    PermissionAction.CREATE,
  ),
  CONTACTS_EDIT: PermissionKey.of(
    PermissionModule.CONTACTS,
    PermissionAction.EDIT,
  ),
  CONTACTS_DELETE: PermissionKey.of(
    PermissionModule.CONTACTS,
    PermissionAction.DELETE,
  ),
  CONTACTS_ASSIGN: PermissionKey.of(
    PermissionModule.CONTACTS,
    PermissionAction.ASSIGN,
  ),
  CONTACTS_EXPORT: PermissionKey.of(
    PermissionModule.CONTACTS,
    PermissionAction.EXPORT,
  ),

  // Deals
  DEALS_VIEW: PermissionKey.of(PermissionModule.DEALS, PermissionAction.VIEW),
  DEALS_CREATE: PermissionKey.of(
    PermissionModule.DEALS,
    PermissionAction.CREATE,
  ),
  DEALS_EDIT: PermissionKey.of(PermissionModule.DEALS, PermissionAction.EDIT),
  DEALS_DELETE: PermissionKey.of(
    PermissionModule.DEALS,
    PermissionAction.DELETE,
  ),
  DEALS_ASSIGN: PermissionKey.of(
    PermissionModule.DEALS,
    PermissionAction.ASSIGN,
  ),
  DEALS_APPROVE: PermissionKey.of(
    PermissionModule.DEALS,
    PermissionAction.APPROVE,
  ),
  DEALS_EXPORT: PermissionKey.of(
    PermissionModule.DEALS,
    PermissionAction.EXPORT,
  ),

  // Tasks
  TASKS_VIEW: PermissionKey.of(PermissionModule.TASKS, PermissionAction.VIEW),
  TASKS_CREATE: PermissionKey.of(
    PermissionModule.TASKS,
    PermissionAction.CREATE,
  ),
  TASKS_EDIT: PermissionKey.of(PermissionModule.TASKS, PermissionAction.EDIT),
  TASKS_DELETE: PermissionKey.of(
    PermissionModule.TASKS,
    PermissionAction.DELETE,
  ),
  TASKS_ASSIGN: PermissionKey.of(
    PermissionModule.TASKS,
    PermissionAction.ASSIGN,
  ),
  TASKS_EXPORT: PermissionKey.of(
    PermissionModule.TASKS,
    PermissionAction.EXPORT,
  ),
  TASKS_MANAGE: PermissionKey.of(
    PermissionModule.TASKS,
    PermissionAction.MANAGE,
  ),

  // Activities
  ACTIVITIES_VIEW: PermissionKey.of(
    PermissionModule.ACTIVITIES,
    PermissionAction.VIEW,
  ),
  ACTIVITIES_CREATE: PermissionKey.of(
    PermissionModule.ACTIVITIES,
    PermissionAction.CREATE,
  ),
  ACTIVITIES_EDIT: PermissionKey.of(
    PermissionModule.ACTIVITIES,
    PermissionAction.EDIT,
  ),
  ACTIVITIES_DELETE: PermissionKey.of(
    PermissionModule.ACTIVITIES,
    PermissionAction.DELETE,
  ),
  ACTIVITIES_EXPORT: PermissionKey.of(
    PermissionModule.ACTIVITIES,
    PermissionAction.EXPORT,
  ),

  // Products & Services
  PRODUCTS_VIEW: PermissionKey.of(
    PermissionModule.PRODUCTS,
    PermissionAction.VIEW,
  ),
  PRODUCTS_CREATE: PermissionKey.of(
    PermissionModule.PRODUCTS,
    PermissionAction.CREATE,
  ),
  PRODUCTS_EDIT: PermissionKey.of(
    PermissionModule.PRODUCTS,
    PermissionAction.EDIT,
  ),
  PRODUCTS_DELETE: PermissionKey.of(
    PermissionModule.PRODUCTS,
    PermissionAction.DELETE,
  ),
  PRODUCTS_EXPORT: PermissionKey.of(
    PermissionModule.PRODUCTS,
    PermissionAction.EXPORT,
  ),
  PRODUCTS_COST_VIEW: PermissionKey.of(
    PermissionModule.PRODUCTS_COST,
    PermissionAction.VIEW,
  ),
  PRODUCTS_MARGIN_VIEW: PermissionKey.of(
    PermissionModule.PRODUCTS_MARGIN,
    PermissionAction.VIEW,
  ),
  PRODUCTS_FLOOR_PRICE_VIEW: PermissionKey.of(
    PermissionModule.PRODUCTS_FLOOR_PRICE,
    PermissionAction.VIEW,
  ),
  PRODUCTS_PRICING_MANAGE: PermissionKey.of(
    PermissionModule.PRODUCTS_PRICING,
    PermissionAction.MANAGE,
  ),
  PRODUCTS_DISCOUNT_APPROVE: PermissionKey.of(
    PermissionModule.PRODUCTS_DISCOUNT,
    PermissionAction.APPROVE,
  ),
  PRODUCTS_PRICE_OVERRIDE: PermissionKey.of(
    PermissionModule.PRODUCTS_PRICE,
    PermissionAction.OVERRIDE,
  ),
  PRODUCTS_ANALYTICS_VIEW: PermissionKey.of(
    PermissionModule.PRODUCTS_ANALYTICS,
    PermissionAction.VIEW,
  ),

  // Quotations
  QUOTES_VIEW: PermissionKey.of(
    PermissionModule.QUOTATIONS,
    PermissionAction.VIEW,
  ),
  QUOTES_CREATE: PermissionKey.of(
    PermissionModule.QUOTATIONS,
    PermissionAction.CREATE,
  ),
  QUOTES_EDIT: PermissionKey.of(
    PermissionModule.QUOTATIONS,
    PermissionAction.EDIT,
  ),
  QUOTES_DELETE: PermissionKey.of(
    PermissionModule.QUOTATIONS,
    PermissionAction.DELETE,
  ),
  QUOTES_APPROVE: PermissionKey.of(
    PermissionModule.QUOTATIONS,
    PermissionAction.APPROVE,
  ),
  QUOTES_EXPORT: PermissionKey.of(
    PermissionModule.QUOTATIONS,
    PermissionAction.EXPORT,
  ),

  // Sales Orders
  SALES_ORDERS_VIEW: PermissionKey.of(
    PermissionModule.SALES_ORDERS,
    PermissionAction.VIEW,
  ),
  SALES_ORDERS_EDIT: PermissionKey.of(
    PermissionModule.SALES_ORDERS,
    PermissionAction.EDIT,
  ),
  SALES_ORDERS_EXPORT: PermissionKey.of(
    PermissionModule.SALES_ORDERS,
    PermissionAction.EXPORT,
  ),

  // Reports
  REPORTS_VIEW: PermissionKey.of(
    PermissionModule.REPORTS,
    PermissionAction.VIEW,
  ),
  REPORTS_EXPORT: PermissionKey.of(
    PermissionModule.REPORTS,
    PermissionAction.EXPORT,
  ),

  // Salary Components
  SALARY_COMPONENTS_VIEW: PermissionKey.of(
    PermissionModule.SALARY_COMPONENTS,
    PermissionAction.VIEW,
  ),
  SALARY_COMPONENTS_CREATE: PermissionKey.of(
    PermissionModule.SALARY_COMPONENTS,
    PermissionAction.CREATE,
  ),
  SALARY_COMPONENTS_EDIT: PermissionKey.of(
    PermissionModule.SALARY_COMPONENTS,
    PermissionAction.EDIT,
  ),
  SALARY_COMPONENTS_DELETE: PermissionKey.of(
    PermissionModule.SALARY_COMPONENTS,
    PermissionAction.DELETE,
  ),

  // Salary Structures
  SALARY_STRUCTURES_VIEW: PermissionKey.of(
    PermissionModule.SALARY_STRUCTURES,
    PermissionAction.VIEW,
  ),
  SALARY_STRUCTURES_CREATE: PermissionKey.of(
    PermissionModule.SALARY_STRUCTURES,
    PermissionAction.CREATE,
  ),
  SALARY_STRUCTURES_EDIT: PermissionKey.of(
    PermissionModule.SALARY_STRUCTURES,
    PermissionAction.EDIT,
  ),
  SALARY_STRUCTURES_DELETE: PermissionKey.of(
    PermissionModule.SALARY_STRUCTURES,
    PermissionAction.DELETE,
  ),

  // Employee Salaries
  EMPLOYEE_SALARIES_VIEW: PermissionKey.of(
    PermissionModule.EMPLOYEE_SALARIES,
    PermissionAction.VIEW,
  ),
  EMPLOYEE_SALARIES_ASSIGN: PermissionKey.of(
    PermissionModule.EMPLOYEE_SALARIES,
    PermissionAction.ASSIGN,
  ),

  // Payroll Configuration
  PAYROLL_SETTINGS_VIEW: PermissionKey.of(
    PermissionModule.PAYROLL_SETTINGS,
    PermissionAction.VIEW,
  ),
  PAYROLL_SETTINGS_EDIT: PermissionKey.of(
    PermissionModule.PAYROLL_SETTINGS,
    PermissionAction.EDIT,
  ),

  // Payroll Periods
  PAYROLL_PERIODS_VIEW: PermissionKey.of(
    PermissionModule.PAYROLL,
    PermissionAction.VIEW,
  ),
  PAYROLL_PERIODS_CREATE: PermissionKey.of(
    PermissionModule.PAYROLL,
    PermissionAction.CREATE,
  ),
  PAYROLL_PERIODS_EDIT: PermissionKey.of(
    PermissionModule.PAYROLL,
    PermissionAction.EDIT,
  ),
  PAYROLL_PERIODS_APPROVE: PermissionKey.of(
    PermissionModule.PAYROLL,
    PermissionAction.APPROVE,
  ),

  // Payroll Calculations
  PAYROLL_CALCULATIONS_VIEW: PermissionKey.of(
    PermissionModule.PAYROLL_CALCULATIONS,
    PermissionAction.VIEW,
  ),
  PAYROLL_CALCULATIONS_CREATE: PermissionKey.of(
    PermissionModule.PAYROLL_CALCULATIONS,
    PermissionAction.CREATE,
  ),

  // Payslips
  PAYSLIPS_VIEW: PermissionKey.of(
    PermissionModule.PAYSLIPS,
    PermissionAction.VIEW,
  ),
  PAYSLIPS_VIEW_OWN: PermissionKey.of(
    PermissionModule.PAYSLIPS,
    PermissionAction.VIEW_OWN,
  ),
  PAYSLIPS_CREATE: PermissionKey.of(
    PermissionModule.PAYSLIPS,
    PermissionAction.CREATE,
  ),
  PAYSLIPS_EXPORT: PermissionKey.of(
    PermissionModule.PAYSLIPS,
    PermissionAction.EXPORT,
  ),

  // Payroll History & Reports
  PAYROLL_HISTORY_VIEW: PermissionKey.of(
    PermissionModule.PAYROLL_HISTORY,
    PermissionAction.VIEW,
  ),
  PAYROLL_HISTORY_VIEW_OWN: PermissionKey.of(
    PermissionModule.PAYROLL_HISTORY,
    PermissionAction.VIEW_OWN,
  ),
  PAYROLL_REPORTS_VIEW: PermissionKey.of(
    PermissionModule.PAYROLL_REPORTS,
    PermissionAction.VIEW,
  ),
  PAYROLL_REPORTS_EXPORT: PermissionKey.of(
    PermissionModule.PAYROLL_REPORTS,
    PermissionAction.EXPORT,
  ),

  // Expenses
  EXPENSES_VIEW: PermissionKey.of(
    PermissionModule.EXPENSES,
    PermissionAction.VIEW,
  ),
  EXPENSES_VIEW_OWN: PermissionKey.of(
    PermissionModule.EXPENSES,
    PermissionAction.VIEW_OWN,
  ),
  EXPENSES_CREATE: PermissionKey.of(
    PermissionModule.EXPENSES,
    PermissionAction.CREATE,
  ),
  EXPENSES_EDIT: PermissionKey.of(
    PermissionModule.EXPENSES,
    PermissionAction.EDIT,
  ),
  EXPENSES_DELETE: PermissionKey.of(
    PermissionModule.EXPENSES,
    PermissionAction.DELETE,
  ),
  EXPENSES_MANAGER_APPROVE: PermissionKey.of(
    PermissionModule.EXPENSES,
    PermissionAction.MANAGER_APPROVE,
  ),
  EXPENSES_HR_APPROVE: PermissionKey.of(
    PermissionModule.EXPENSES,
    PermissionAction.HR_APPROVE,
  ),
  EXPENSES_REIMBURSE: PermissionKey.of(
    PermissionModule.EXPENSES,
    PermissionAction.REIMBURSE,
  ),

  // Recruitment Management System (RMS)
  RECRUITMENT_TASKS_VIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_TASKS,
    PermissionAction.VIEW,
  ),
  RECRUITMENT_TASKS_CREATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_TASKS,
    PermissionAction.CREATE,
  ),
  RECRUITMENT_TASKS_UPDATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_TASKS,
    PermissionAction.UPDATE,
  ),
  RECRUITMENT_TASKS_ASSIGN: PermissionKey.of(
    PermissionModule.RECRUITMENT_TASKS,
    PermissionAction.ASSIGN,
  ),
  RECRUITMENT_TASKS_REASSIGN: PermissionKey.of(
    PermissionModule.RECRUITMENT_TASKS,
    PermissionAction.REASSIGN,
  ),
  RECRUITMENT_TASKS_CANCEL: PermissionKey.of(
    PermissionModule.RECRUITMENT_TASKS,
    PermissionAction.CANCEL,
  ),
  RECRUITMENT_TASKS_MONITOR: PermissionKey.of(
    PermissionModule.RECRUITMENT_TASKS,
    PermissionAction.MONITOR,
  ),
  RECRUITMENT_CLIENTS_VIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_CLIENTS,
    PermissionAction.VIEW,
  ),
  RECRUITMENT_CLIENTS_CREATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_CLIENTS,
    PermissionAction.CREATE,
  ),
  RECRUITMENT_CLIENTS_UPDATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_CLIENTS,
    PermissionAction.UPDATE,
  ),
  RECRUITMENT_CLIENTS_MANAGE: PermissionKey.of(
    PermissionModule.RECRUITMENT_CLIENTS,
    PermissionAction.MANAGE,
  ),
  RECRUITMENT_JOBS_VIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_JOBS,
    PermissionAction.VIEW,
  ),
  RECRUITMENT_JOBS_CREATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_JOBS,
    PermissionAction.CREATE,
  ),
  RECRUITMENT_JOBS_UPDATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_JOBS,
    PermissionAction.UPDATE,
  ),
  RECRUITMENT_JOBS_CLOSE: PermissionKey.of(
    PermissionModule.RECRUITMENT_JOBS,
    PermissionAction.CLOSE,
  ),
  RECRUITMENT_CANDIDATES_VIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_CANDIDATES,
    PermissionAction.VIEW,
  ),
  RECRUITMENT_CANDIDATES_CREATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_CANDIDATES,
    PermissionAction.CREATE,
  ),
  RECRUITMENT_CANDIDATES_UPDATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_CANDIDATES,
    PermissionAction.UPDATE,
  ),
  RECRUITMENT_CANDIDATES_IMPORT: PermissionKey.of(
    PermissionModule.RECRUITMENT_CANDIDATES,
    PermissionAction.IMPORT,
  ),
  RECRUITMENT_CANDIDATES_EXPORT: PermissionKey.of(
    PermissionModule.RECRUITMENT_CANDIDATES,
    PermissionAction.EXPORT,
  ),
  RECRUITMENT_ASSIGNMENTS_VIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_ASSIGNMENTS,
    PermissionAction.VIEW,
  ),
  RECRUITMENT_ASSIGNMENTS_CREATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_ASSIGNMENTS,
    PermissionAction.CREATE,
  ),
  RECRUITMENT_ASSIGNMENTS_BULK: PermissionKey.of(
    PermissionModule.RECRUITMENT_ASSIGNMENTS,
    PermissionAction.BULK,
  ),
  RECRUITMENT_ASSIGNMENTS_REASSIGN: PermissionKey.of(
    PermissionModule.RECRUITMENT_ASSIGNMENTS,
    PermissionAction.REASSIGN,
  ),
  RECRUITMENT_CALLING_VIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_CALLING,
    PermissionAction.VIEW,
  ),
  RECRUITMENT_CALLING_SUBMIT: PermissionKey.of(
    PermissionModule.RECRUITMENT_CALLING,
    PermissionAction.SUBMIT,
  ),
  RECRUITMENT_SCREENING_VIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_SCREENING,
    PermissionAction.VIEW,
  ),
  RECRUITMENT_SCREENING_CREATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_SCREENING,
    PermissionAction.CREATE,
  ),
  RECRUITMENT_SCREENING_UPDATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_SCREENING,
    PermissionAction.UPDATE,
  ),
  RECRUITMENT_SCREENING_REVIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_SCREENING,
    PermissionAction.REVIEW,
  ),
  RECRUITMENT_RESUME_VIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_RESUME,
    PermissionAction.VIEW,
  ),
  RECRUITMENT_RESUME_UPLOAD: PermissionKey.of(
    PermissionModule.RECRUITMENT_RESUME,
    PermissionAction.UPLOAD,
  ),
  RECRUITMENT_RESUME_DOWNLOAD: PermissionKey.of(
    PermissionModule.RECRUITMENT_RESUME,
    PermissionAction.DOWNLOAD,
  ),
  RECRUITMENT_INTERVIEWS_VIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_INTERVIEWS,
    PermissionAction.VIEW,
  ),
  RECRUITMENT_INTERVIEWS_CREATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_INTERVIEWS,
    PermissionAction.CREATE,
  ),
  RECRUITMENT_INTERVIEWS_UPDATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_INTERVIEWS,
    PermissionAction.UPDATE,
  ),
  RECRUITMENT_INTERVIEWS_FEEDBACK: PermissionKey.of(
    PermissionModule.RECRUITMENT_INTERVIEWS,
    PermissionAction.FEEDBACK,
  ),
  RECRUITMENT_FOLLOWUPS_VIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_FOLLOWUPS,
    PermissionAction.VIEW,
  ),
  RECRUITMENT_FOLLOWUPS_CREATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_FOLLOWUPS,
    PermissionAction.CREATE,
  ),
  RECRUITMENT_FOLLOWUPS_UPDATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_FOLLOWUPS,
    PermissionAction.UPDATE,
  ),
  RECRUITMENT_FOLLOWUPS_ASSIGN: PermissionKey.of(
    PermissionModule.RECRUITMENT_FOLLOWUPS,
    PermissionAction.ASSIGN,
  ),
  RECRUITMENT_FOLLOWUPS_COMPLETE: PermissionKey.of(
    PermissionModule.RECRUITMENT_FOLLOWUPS,
    PermissionAction.COMPLETE,
  ),
  RECRUITMENT_FOLLOWUPS_REASSIGN: PermissionKey.of(
    PermissionModule.RECRUITMENT_FOLLOWUPS,
    PermissionAction.REASSIGN,
  ),
  RECRUITMENT_INTERNAL_FOLLOWUPS_VIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_INTERNAL_FOLLOWUPS,
    PermissionAction.VIEW,
  ),
  RECRUITMENT_INTERNAL_FOLLOWUPS_CREATE: PermissionKey.of(
    PermissionModule.RECRUITMENT_INTERNAL_FOLLOWUPS,
    PermissionAction.CREATE,
  ),
  RECRUITMENT_INTERNAL_FOLLOWUPS_RESPOND: PermissionKey.of(
    PermissionModule.RECRUITMENT_INTERNAL_FOLLOWUPS,
    PermissionAction.RESPOND,
  ),
  RECRUITMENT_INTERNAL_FOLLOWUPS_REASSIGN: PermissionKey.of(
    PermissionModule.RECRUITMENT_INTERNAL_FOLLOWUPS,
    PermissionAction.REASSIGN,
  ),
  RECRUITMENT_INTERNAL_FOLLOWUPS_CLOSE: PermissionKey.of(
    PermissionModule.RECRUITMENT_INTERNAL_FOLLOWUPS,
    PermissionAction.CLOSE,
  ),
  RECRUITMENT_INTERNAL_FOLLOWUPS_REOPEN: PermissionKey.of(
    PermissionModule.RECRUITMENT_INTERNAL_FOLLOWUPS,
    PermissionAction.REOPEN,
  ),
  RECRUITMENT_REPORTS_VIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_REPORTS,
    PermissionAction.VIEW,
  ),
  RECRUITMENT_AUDIT_VIEW: PermissionKey.of(
    PermissionModule.RECRUITMENT_AUDIT,
    PermissionAction.VIEW,
  ),
  RECRUITMENT_SETTINGS_MANAGE: PermissionKey.of(
    PermissionModule.RECRUITMENT_SETTINGS,
    PermissionAction.MANAGE,
  ),
} as const;

/**
 * Individual permissions outside `CRM_MODULES` that explicitly grant CRM suite access.
 * Generic shared-core keys (`reports.view`, `reports.export`) are intentionally excluded
 * so holding generic reports alone never unlocks the CRM workspace; CRM users receive
 * `hasCrmAccess` via explicit CRM modules (`leads`, `deals`, `sales.reports`, etc.).
 */
export const CRM_PERMISSION_KEYS: ReadonlySet<string> = new Set<string>([]);

/**
 * Canonical catalog descriptions for security-sensitive permissions seeded into MongoDB.
 */
export const PERMISSION_DESCRIPTIONS: Readonly<Record<string, string>> = {
  'attendance.resolve_all':
    'Resolve eligible attendance records across all organization branches (protected: Super Admin delegation only)',
};
