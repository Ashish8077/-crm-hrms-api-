export enum SystemRole {
  SUPER_ADMIN = 'super-admin',
  ADMIN = 'admin',
  HR = 'hr',
  HR_MANAGER = 'hr-manager',
  HR_EXECUTIVE = 'hr-executive',
  FINANCE = 'finance',
  /** Sales role hierarchy — Business Head > Sales Head > Manager > Executive */
  BUSINESS_HEAD = 'business-head',
  SALES_HEAD = 'sales-head',
  SALES_MANAGER = 'sales-manager',
  SALES_EXECUTIVE = 'sales-executive',
  EMPLOYEE = 'employee',
}

/**
 * Governance/privilege-escalation permission prefixes reserved for Super Admin delegation.
 * Non-Super Admin role managers cannot assign these to custom roles or modify roles holding them.
 */
export const PROTECTED_ROLE_PERMISSION_PREFIXES: readonly string[] = [
  'roles.',
  'permissions.',
  'users.',
  'audit_logs.',
];

/**
 * Specific non-prefix permissions that grant organization-wide privileged authority
 * and must also remain restricted exclusively to Super Admin delegation.
 */
export const PROTECTED_ROLE_PERMISSION_KEYS: readonly string[] = [
  'attendance.resolve_all',
];

export function isProtectedRolePermissionKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  return (
    PROTECTED_ROLE_PERMISSION_PREFIXES.some((prefix) =>
      normalized.startsWith(prefix),
    ) || PROTECTED_ROLE_PERMISSION_KEYS.includes(normalized)
  );
}
