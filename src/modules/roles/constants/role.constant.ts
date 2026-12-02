export enum SystemRole {
  SUPER_ADMIN = 'super-admin',
  ADMIN = 'admin',
  HR = 'hr',
  HR_MANAGER = 'hr-manager',
  FINANCE = 'finance',
  /** Sales role hierarchy — Head > Manager > Executive */
  SALES_HEAD = 'sales-head',
  SALES_MANAGER = 'sales-manager',
  SALES_EXECUTIVE = 'sales-executive',
  EMPLOYEE = 'employee',
}
