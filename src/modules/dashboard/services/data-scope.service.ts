import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { Role, RoleDocument } from '../../roles/schemas/role.schema';
import { SystemRole } from '../../roles/constants/role.constant';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { UserStatus } from '../../users/constants/user-status.constant';
import {
  Employee,
  EmployeeDocument,
} from '../../employees/schemas/employee.schema';
import { EmploymentStatus } from '../../employees/constants/employee.constant';
import { AuthorizationService } from '../../authorization/authorization.service';
import { DataScope } from '../types/data-scope.types';

export interface ResolveCallerDataScopeOptions {
  /**
   * When true, ORGANIZATION callers populate `ownerIds` with all active user IDs.
   * Keep false/omitted for read/analytics queries that do not enumerate reps.
   */
  includeOrgOwnerIds?: boolean;
}

@Injectable()
export class DataScopeService {
  private readonly logger = new Logger(DataScopeService.name);

  constructor(
    @InjectModel(Role.name)
    private readonly roleModel: Model<RoleDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Employee.name)
    private readonly employeeModel: Model<EmployeeDocument>,
    @Optional()
    private readonly authorizationService?: AuthorizationService,
  ) {}

  private async resolveActiveRoleKeys(
    roleIds: Types.ObjectId[],
  ): Promise<Set<string>> {
    if (!roleIds || roleIds.length === 0) {
      return new Set<string>();
    }

    if (this.authorizationService) {
      const ctx =
        await this.authorizationService.resolveUserAuthContext(roleIds);
      return new Set<string>(ctx.roles.map((r) => r.key));
    }

    const activeRoles = await this.roleModel
      .find({
        _id: { $in: roleIds },
        isActive: true,
      })
      .lean()
      .exec();

    return new Set<string>(activeRoles.map((r) => r.key));
  }

  private async buildOrganizationScope(
    callerUserId: Types.ObjectId,
    canViewFinancial: boolean,
    canAccessHRData: boolean,
    options?: ResolveCallerDataScopeOptions,
  ): Promise<DataScope> {
    if (!options?.includeOrgOwnerIds) {
      return {
        scopeLevel: 'ORGANIZATION',
        ownerIds: [],
        isOrganizationUnrestricted: true,
        callerUserId,
        canViewFinancial,
        canAccessHRData,
      };
    }

    const allActiveUsers = await this.userModel
      .find({
        status: UserStatus.ACTIVE,
        deletedAt: null,
      })
      .select('_id')
      .lean()
      .exec();

    const allUserIds = allActiveUsers.map((u) => new Types.ObjectId(u._id));

    return {
      scopeLevel: 'ORGANIZATION',
      ownerIds: allUserIds,
      isOrganizationUnrestricted: allUserIds.length > 0,
      callerUserId,
      canViewFinancial,
      canAccessHRData,
    };
  }

  /**
   * Resolves the caller's RBAC scope and allowed user/owner IDs.
   * CRITICAL GUARANTEE: An empty ownerIds list without `isOrganizationUnrestricted: true`
   * will NEVER result in unrestricted access.
   */
  async resolveCallerDataScope(
    caller: AuthenticatedUser,
    options?: ResolveCallerDataScopeOptions,
  ): Promise<DataScope> {
    const callerUserId = new Types.ObjectId(caller.userId);

    // 1. Resolve caller roles (reuses per-request auth context when available)
    const roleKeys = await this.resolveActiveRoleKeys(caller.roleIds);

    const isSuperAdmin = roleKeys.has(SystemRole.SUPER_ADMIN);
    const isAdmin = roleKeys.has(SystemRole.ADMIN);
    const isSalesHead = roleKeys.has(SystemRole.SALES_HEAD);
    const isSalesManager = roleKeys.has(SystemRole.SALES_MANAGER);
    const isSalesExecutive = roleKeys.has(SystemRole.SALES_EXECUTIVE);
    const isFinance = roleKeys.has(SystemRole.FINANCE);
    const isHr =
      roleKeys.has(SystemRole.HR) || roleKeys.has(SystemRole.HR_MANAGER);

    // 2. Full Organization Scope: Super Admin, Admin, Finance
    if (isSuperAdmin || isAdmin || isFinance) {
      return this.buildOrganizationScope(callerUserId, true, true, options);
    }

    // 3a. Sales Department Scope: Sales Head
    // Evaluated BEFORE pure-HR fallback so multi-role HR + Sales Head retains
    // SALES_DEPARTMENT CRM scope and Sales Head financial visibility without leaking
    // organization-wide CRM records.
    if (isSalesHead) {
      const salesDeptUserIds =
        await this.resolveSalesDepartmentUserIds(callerUserId);

      return {
        scopeLevel: 'SALES_DEPARTMENT',
        ownerIds: salesDeptUserIds,
        callerUserId,
        canViewFinancial: true,
        canAccessHRData: isHr,
      };
    }

    // 3b. Team Scope: Sales Manager
    if (isSalesManager) {
      const subordinateIds = await this.resolveSubordinates(callerUserId, 3);
      const teamUserIds = Array.from(
        new Set([
          callerUserId.toString(),
          ...subordinateIds.map((id) => id.toString()),
        ]),
      ).map((id) => new Types.ObjectId(id));

      return {
        scopeLevel: 'TEAM',
        ownerIds: teamUserIds,
        callerUserId,
        canViewFinancial: true,
        canAccessHRData: isHr,
      };
    }

    // 3c. Explicit Sales Executive (including HR + Sales Executive):
    // CRM scope must remain TEAM/SELF rather than escalating to HR's ORGANIZATION scope.
    if (isSalesExecutive) {
      const subordinateIds = await this.resolveSubordinates(callerUserId, 3);
      if (subordinateIds.length > 0) {
        const teamUserIds = Array.from(
          new Set([
            callerUserId.toString(),
            ...subordinateIds.map((id) => id.toString()),
          ]),
        ).map((id) => new Types.ObjectId(id));

        return {
          scopeLevel: 'TEAM',
          ownerIds: teamUserIds,
          callerUserId,
          canViewFinancial: true,
          canAccessHRData: isHr,
        };
      }

      return {
        scopeLevel: 'SELF',
        ownerIds: [callerUserId],
        callerUserId,
        canViewFinancial: true,
        canAccessHRData: isHr,
      };
    }

    // 4. Pure HR / HR Manager (no Super Admin / Admin / Finance / Sales hierarchy role)
    if (isHr) {
      return this.buildOrganizationScope(
        callerUserId,
        false, // HR has CRM financial amounts hidden
        true,
        options,
      );
    }

    // 5. Manager with active reporting subordinates (even without Sales Manager role)
    const potentialSubordinates = await this.resolveSubordinates(
      callerUserId,
      3,
    );
    if (potentialSubordinates.length > 0) {
      const teamUserIds = Array.from(
        new Set([
          callerUserId.toString(),
          ...potentialSubordinates.map((id) => id.toString()),
        ]),
      ).map((id) => new Types.ObjectId(id));

      return {
        scopeLevel: 'TEAM',
        ownerIds: teamUserIds,
        callerUserId,
        canViewFinancial: true,
        canAccessHRData: false,
      };
    }

    // 6. Self Scope: General Employee / fallback
    return {
      scopeLevel: 'SELF',
      ownerIds: [callerUserId],
      callerUserId,
      canViewFinancial: true,
      canAccessHRData: false,
    };
  }

  /**
   * Resolves all active userIds belonging to the Sales Head's department and reporting tree.
   * Cross-department isolation guarantee: non-sales departments (e.g. Engineering, HR)
   * are excluded when resolving department members.
   */
  private async resolveSalesDepartmentUserIds(
    salesHeadUserId: Types.ObjectId,
  ): Promise<Types.ObjectId[]> {
    const idSet = new Set<string>([salesHeadUserId.toString()]);

    const [headEmp, subordinateIds] = await Promise.all([
      this.employeeModel
        .findOne({
          userId: salesHeadUserId,
          employmentStatus: { $ne: EmploymentStatus.TERMINATED },
          deletedAt: null,
        })
        .select('_id departmentId')
        .lean()
        .exec(),
      this.resolveSubordinates(salesHeadUserId, 5),
    ]);

    for (const subId of subordinateIds) {
      idSet.add(subId.toString());
    }

    if (headEmp?.departmentId) {
      const deptEmployees = await this.employeeModel
        .find({
          departmentId: headEmp.departmentId,
          userId: { $ne: null },
          employmentStatus: { $ne: EmploymentStatus.TERMINATED },
          deletedAt: null,
        })
        .select('userId')
        .lean()
        .exec();

      for (const emp of deptEmployees) {
        if (emp.userId) {
          idSet.add(emp.userId.toString());
        }
      }
    } else {
      // Fallback when Sales Head user has no linked Employee department profile:
      // scope strictly to users holding canonical Sales hierarchy roles.
      const salesRoles = await this.roleModel
        .find({
          key: {
            $in: [
              SystemRole.SALES_HEAD,
              SystemRole.SALES_MANAGER,
              SystemRole.SALES_EXECUTIVE,
            ],
          },
          isActive: true,
        })
        .select('_id')
        .lean()
        .exec();

      if (salesRoles.length > 0) {
        const salesRoleIds = salesRoles.map((r) => r._id);
        const salesUsers = await this.userModel
          .find({
            roleIds: { $in: salesRoleIds },
            status: UserStatus.ACTIVE,
            deletedAt: null,
          })
          .select('_id')
          .lean()
          .exec();

        for (const user of salesUsers) {
          idSet.add(user._id.toString());
        }
      }
    }

    return Array.from(idSet).map((id) => new Types.ObjectId(id));
  }

  /**
   * Traverses reporting hierarchy via Employee.reportingManagerId using BFS.
   * Guarded with maxDepth (default: 3) and visited Set to prevent circular loops.
   */
  async resolveSubordinates(
    managerUserId: Types.ObjectId,
    maxDepth: number = 3,
  ): Promise<Types.ObjectId[]> {
    const managerEmp = await this.employeeModel
      .findOne({
        userId: managerUserId,
        employmentStatus: { $ne: EmploymentStatus.TERMINATED },
        deletedAt: null,
      })
      .select('_id')
      .lean()
      .exec();

    if (!managerEmp) {
      return [];
    }

    const visited = new Set<string>();
    const subordinateUserIds: Types.ObjectId[] = [];
    const queue: Array<{ employeeId: Types.ObjectId; depth: number }> = [
      { employeeId: managerEmp._id, depth: 0 },
    ];

    while (queue.length > 0) {
      const { employeeId, depth } = queue.shift()!;
      const empIdStr = employeeId.toString();

      if (visited.has(empIdStr)) continue;
      visited.add(empIdStr);

      if (depth >= maxDepth) continue;

      const directSubs = await this.employeeModel
        .find({
          reportingManagerId: employeeId,
          employmentStatus: { $ne: EmploymentStatus.TERMINATED },
          deletedAt: null,
        })
        .select('_id userId')
        .lean()
        .exec();

      for (const sub of directSubs) {
        if (sub.userId) {
          subordinateUserIds.push(new Types.ObjectId(sub.userId));
        }
        queue.push({ employeeId: sub._id, depth: depth + 1 });
      }
    }

    return subordinateUserIds;
  }

  /**
   * Returns active users within the caller's resolved data scope for CRM assignee pickers.
   * Excludes confidential HR/compensation attributes while exposing display name & email.
   */
  async resolveScopedAssigneeSummaries(caller: AuthenticatedUser): Promise<
    Array<{
      id: string;
      email: string;
      name: string;
      employeeCode: string | null;
      roles: Array<{ key: string; name: string }>;
    }>
  > {
    const scope = await this.resolveCallerDataScope(caller, {
      includeOrgOwnerIds: true,
    });
    if (scope.ownerIds.length === 0) {
      return [];
    }

    const [users, employees, roles] = await Promise.all([
      this.userModel
        .find({
          _id: { $in: scope.ownerIds },
          status: UserStatus.ACTIVE,
          deletedAt: null,
        })
        .select('_id email roleIds')
        .lean()
        .exec(),
      this.employeeModel
        .find({
          userId: { $in: scope.ownerIds },
          employmentStatus: { $ne: EmploymentStatus.TERMINATED },
          deletedAt: null,
        })
        .select('userId firstName lastName employeeCode')
        .lean()
        .exec(),
      this.roleModel
        .find({ isActive: true })
        .select('_id key name')
        .lean()
        .exec(),
    ]);

    const empMap = new Map<
      string,
      { firstName: string; lastName: string; employeeCode: string }
    >();
    for (const emp of employees) {
      if (emp.userId) {
        empMap.set(emp.userId.toString(), {
          firstName: emp.firstName,
          lastName: emp.lastName,
          employeeCode: emp.employeeCode,
        });
      }
    }

    const roleMap = new Map<string, { key: string; name: string }>();
    for (const role of roles) {
      roleMap.set(role._id.toString(), { key: role.key, name: role.name });
    }

    return users
      .map((u) => {
        const uid = u._id.toString();
        const emp = empMap.get(uid);
        const fullName = emp
          ? `${emp.firstName} ${emp.lastName}`.trim()
          : u.email.split('@')[0];
        const userRoles = (u.roleIds || [])
          .map((rid) => roleMap.get(rid.toString()))
          .filter((r): r is { key: string; name: string } => Boolean(r));

        return {
          id: uid,
          email: u.email,
          name: fullName,
          employeeCode: emp?.employeeCode ?? null,
          roles: userRoles,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }
}
