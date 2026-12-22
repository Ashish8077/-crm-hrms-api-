import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { randomUUID } from 'crypto';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import { AuthorizationService } from '../../authorization/authorization.service';
import { PermissionKeys } from '../../permissions/constants/permission.constant';
import { SystemRole } from '../../roles/constants/role.constant';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { UserStatus } from '../../users/constants/user-status.constant';
import {
  Employee,
  EmployeeDocument,
} from '../../employees/schemas/employee.schema';
import { ActiveEmploymentStatuses } from '../../employees/constants/employee.constant';
import { Role, RoleDocument } from '../../roles/schemas/role.schema';
import {
  RecruitmentClient,
  RecruitmentClientDocument,
  RecruitmentClientLean,
} from '../schemas/recruitment-client.schema';
import { RecruitmentTaskLean } from '../schemas/recruitment-task.schema';
import { CandidateApplicationLean } from '../schemas/candidate-application.schema';
import { InternalFollowupRequestLean } from '../schemas/internal-followup-request.schema';
import { ManagerFollowupAssignmentLean } from '../schemas/manager-followup-assignment.schema';

export type RecruitmentScopeLevel =
  'ORGANIZATION' | 'MANAGER_TEAM' | 'EXECUTIVE';

export interface RecruitmentAccessScope {
  actorId: Types.ObjectId;
  actorName: string;
  actorEmail: string;
  roleKeys: Set<string>;
  permissions: Set<string>;
  isSuperAdmin: boolean;
  isManagerScope: boolean;
  level: RecruitmentScopeLevel;
  teamUserIds: Types.ObjectId[];
  teamUserIdStrings: Set<string>;
  authorizedClientIds: Types.ObjectId[];
  authorizedClientIdStrings: Set<string>;
}

export interface RecruitmentUserSummary {
  id: string;
  name: string;
  email: string;
  roleKeys: string[];
  reportingManagerUserId: string | null;
}

@Injectable()
export class RecruitmentScopeService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Employee.name)
    private readonly employeeModel: Model<EmployeeDocument>,
    @InjectModel(Role.name) private readonly roleModel: Model<RoleDocument>,
    @InjectModel(RecruitmentClient.name)
    private readonly clientModel: Model<RecruitmentClientDocument>,
    @Optional() private readonly authorizationService?: AuthorizationService,
  ) {}

  generateCode(prefix: string): string {
    const ts = Date.now().toString(36).toUpperCase().slice(-5);
    const rand = randomUUID().replace(/-/g, '').slice(0, 5).toUpperCase();
    return `${prefix}-${ts}${rand}`;
  }

  async runInTransaction<T>(
    work: (session?: ClientSession) => Promise<T>,
  ): Promise<T> {
    let session: ClientSession | undefined;
    try {
      session = await this.connection.startSession();
      let result!: T;
      await session.withTransaction(async () => {
        result = await work(session);
      });
      return result;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        msg.includes('Transaction numbers are only allowed on a replica set') ||
        msg.includes('does not support transactions')
      ) {
        return work(undefined);
      }
      throw err;
    } finally {
      if (session) {
        await session.endSession().catch(() => undefined);
      }
    }
  }

  async resolveScope(
    caller: AuthenticatedUser,
  ): Promise<RecruitmentAccessScope> {
    const actorId = new Types.ObjectId(caller.userId);
    const [actorUser, actorEmployee] = await Promise.all([
      this.userModel
        .findOne({ _id: actorId, deletedAt: null })
        .select('email status roleIds')
        .lean()
        .exec(),
      this.employeeModel
        .findOne({ userId: actorId, deletedAt: null })
        .select('firstName lastName')
        .lean()
        .exec(),
    ]);

    if (!actorUser || actorUser.status !== UserStatus.ACTIVE) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Active user account required for recruitment access',
        HttpStatus.FORBIDDEN,
      );
    }

    const effectiveRoleIds = caller.roleIds?.length
      ? caller.roleIds
      : (actorUser.roleIds ?? []);
    let roleKeys = new Set<string>();
    let permissions = new Set<string>();

    if (this.authorizationService) {
      const ctx =
        await this.authorizationService.resolveUserAuthContext(
          effectiveRoleIds,
        );
      roleKeys = new Set(ctx.roles.map((r) => r.key.toLowerCase()));
      permissions = new Set(ctx.permissions);
    } else if (effectiveRoleIds.length > 0) {
      const roles = await this.roleModel
        .find({ _id: { $in: effectiveRoleIds }, isActive: true })
        .select('key')
        .lean()
        .exec();
      roleKeys = new Set(roles.map((r) => r.key.toLowerCase()));
    }

    const isSuperAdmin =
      permissions.has('*') ||
      roleKeys.has(SystemRole.SUPER_ADMIN) ||
      roleKeys.has(SystemRole.ADMIN);

    const hasManagerPerms =
      permissions.has(PermissionKeys.RECRUITMENT_CLIENTS_MANAGE) ||
      permissions.has(PermissionKeys.RECRUITMENT_CLIENTS_CREATE) ||
      permissions.has(PermissionKeys.RECRUITMENT_JOBS_CREATE) ||
      permissions.has(PermissionKeys.RECRUITMENT_TASKS_CREATE) ||
      permissions.has(PermissionKeys.RECRUITMENT_ASSIGNMENTS_CREATE) ||
      permissions.has(PermissionKeys.RECRUITMENT_SCREENING_REVIEW) ||
      permissions.has(PermissionKeys.RECRUITMENT_INTERNAL_FOLLOWUPS_RESPOND) ||
      permissions.has(PermissionKeys.RECRUITMENT_FOLLOWUPS_ASSIGN) ||
      permissions.has(PermissionKeys.RECRUITMENT_REPORTS_VIEW);

    const isHrExecutiveOnly =
      roleKeys.has(SystemRole.HR_EXECUTIVE) &&
      !roleKeys.has(SystemRole.HR_MANAGER) &&
      !roleKeys.has(SystemRole.HR) &&
      !hasManagerPerms;

    const isManagerScope =
      !isSuperAdmin &&
      !isHrExecutiveOnly &&
      (roleKeys.has(SystemRole.HR_MANAGER) ||
        roleKeys.has(SystemRole.HR) ||
        hasManagerPerms);

    const actorName = actorEmployee
      ? `${actorEmployee.firstName ?? ''} ${actorEmployee.lastName ?? ''}`.trim() ||
        actorUser.email
      : actorUser.email;

    if (isSuperAdmin) {
      return {
        actorId,
        actorName,
        actorEmail: actorUser.email,
        roleKeys,
        permissions,
        isSuperAdmin: true,
        isManagerScope: true,
        level: 'ORGANIZATION',
        teamUserIds: [actorId],
        teamUserIdStrings: new Set([actorId.toString()]),
        authorizedClientIds: [],
        authorizedClientIdStrings: new Set(),
      };
    }

    if (isManagerScope) {
      const teamUserIds = await this.resolveSubtreeUserIds(actorId);
      const teamUserIdStrings = new Set(teamUserIds.map((id) => id.toString()));
      const authorizedClients = await this.clientModel
        .find({
          deletedAt: null,
          $or: [
            { ownerHrManagerId: { $in: teamUserIds } },
            { teamUserIds: { $in: teamUserIds } },
            { createdBy: { $in: teamUserIds } },
          ],
        })
        .select('_id')
        .lean()
        .exec();
      const authorizedClientIds = authorizedClients.map((c) => c._id);
      const authorizedClientIdStrings = new Set(
        authorizedClientIds.map((id) => id.toString()),
      );

      return {
        actorId,
        actorName,
        actorEmail: actorUser.email,
        roleKeys,
        permissions,
        isSuperAdmin: false,
        isManagerScope: true,
        level: 'MANAGER_TEAM',
        teamUserIds,
        teamUserIdStrings,
        authorizedClientIds,
        authorizedClientIdStrings,
      };
    }

    return {
      actorId,
      actorName,
      actorEmail: actorUser.email,
      roleKeys,
      permissions,
      isSuperAdmin: false,
      isManagerScope: false,
      level: 'EXECUTIVE',
      teamUserIds: [actorId],
      teamUserIdStrings: new Set([actorId.toString()]),
      authorizedClientIds: [],
      authorizedClientIdStrings: new Set(),
    };
  }

  private async resolveSubtreeUserIds(
    rootUserId: Types.ObjectId,
  ): Promise<Types.ObjectId[]> {
    const activeEmployees = await this.employeeModel
      .find({
        deletedAt: null,
        employmentStatus: { $in: ActiveEmploymentStatuses },
      })
      .select('_id userId reportingManagerId')
      .lean()
      .exec();

    const empIdToUserId = new Map<string, Types.ObjectId>();
    const userIdToEmpId = new Map<string, string>();
    const reportsByManagerEmpId = new Map<string, string[]>();

    for (const emp of activeEmployees) {
      if (emp.userId) {
        empIdToUserId.set(emp._id.toString(), emp.userId);
        userIdToEmpId.set(emp.userId.toString(), emp._id.toString());
      }
      if (emp.reportingManagerId) {
        const mgrKey = emp.reportingManagerId.toString();
        const existing = reportsByManagerEmpId.get(mgrKey) ?? [];
        existing.push(emp._id.toString());
        reportsByManagerEmpId.set(mgrKey, existing);
      }
    }

    const resultMap = new Map<string, Types.ObjectId>([
      [rootUserId.toString(), rootUserId],
    ]);
    const rootEmpId = userIdToEmpId.get(rootUserId.toString());
    if (!rootEmpId) {
      return [rootUserId];
    }

    const queue: string[] = [rootEmpId];
    const visitedEmp = new Set<string>([rootEmpId]);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      const reports = reportsByManagerEmpId.get(curr) ?? [];
      for (const repEmpId of reports) {
        if (visitedEmp.has(repEmpId)) continue;
        visitedEmp.add(repEmpId);
        queue.push(repEmpId);
        const repUserId = empIdToUserId.get(repEmpId);
        if (repUserId) {
          resultMap.set(repUserId.toString(), repUserId);
        }
      }
    }

    const resolvedIds = Array.from(resultMap.values());
    const activeUsers = await this.userModel
      .find({
        _id: { $in: resolvedIds },
        status: UserStatus.ACTIVE,
        deletedAt: null,
      })
      .select('_id')
      .lean()
      .exec();

    const finalIds = activeUsers.map((u) => u._id);
    if (!finalIds.some((id) => id.equals(rootUserId))) {
      finalIds.unshift(rootUserId);
    }
    return finalIds;
  }

  async resolveManagerUserForExecutive(
    executiveUserId: Types.ObjectId,
  ): Promise<Types.ObjectId | null> {
    const execEmp = await this.employeeModel
      .findOne({ userId: executiveUserId, deletedAt: null })
      .select('reportingManagerId')
      .lean()
      .exec();
    if (!execEmp?.reportingManagerId) return null;

    const mgrEmp = await this.employeeModel
      .findOne({ _id: execEmp.reportingManagerId, deletedAt: null })
      .select('userId')
      .lean()
      .exec();
    return mgrEmp?.userId ?? null;
  }

  async validateActiveUser(userId: Types.ObjectId): Promise<{
    _id: Types.ObjectId;
    name: string;
    email: string;
  }> {
    const [user, employee] = await Promise.all([
      this.userModel
        .findOne({ _id: userId, status: UserStatus.ACTIVE, deletedAt: null })
        .select('email')
        .lean()
        .exec(),
      this.employeeModel
        .findOne({ userId, deletedAt: null })
        .select('firstName lastName')
        .lean()
        .exec(),
    ]);
    if (!user) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Target user does not exist or is inactive',
        HttpStatus.BAD_REQUEST,
      );
    }
    const name = employee
      ? `${employee.firstName ?? ''} ${employee.lastName ?? ''}`.trim()
      : '';
    return {
      _id: user._id,
      name: name || user.email,
      email: user.email,
    };
  }

  async resolveUserDisplayNames(
    userIds: Types.ObjectId[],
  ): Promise<Map<string, string>> {
    const unique = Array.from(new Set(userIds.map((id) => id.toString()))).map(
      (id) => new Types.ObjectId(id),
    );
    if (unique.length === 0) return new Map();

    const [users, employees] = await Promise.all([
      this.userModel
        .find({ _id: { $in: unique } })
        .select('_id email')
        .lean()
        .exec(),
      this.employeeModel
        .find({ userId: { $in: unique }, deletedAt: null })
        .select('userId firstName lastName')
        .lean()
        .exec(),
    ]);

    const nameMap = new Map<string, string>();
    for (const u of users) {
      nameMap.set(u._id.toString(), u.email);
    }
    for (const e of employees) {
      if (!e.userId) continue;
      const full = `${e.firstName ?? ''} ${e.lastName ?? ''}`.trim();
      if (full) {
        nameMap.set(e.userId.toString(), full);
      }
    }
    return nameMap;
  }

  assertUserInTeamScope(
    targetUserId: Types.ObjectId,
    scope: RecruitmentAccessScope,
    message = 'Target user is outside your authorized recruitment team scope',
  ): void {
    if (scope.isSuperAdmin) return;
    if (!scope.teamUserIdStrings.has(targetUserId.toString())) {
      throw new AppError(ErrorCode.FORBIDDEN, message, HttpStatus.FORBIDDEN);
    }
  }

  assertClientAccess(
    client: RecruitmentClientLean,
    scope: RecruitmentAccessScope,
  ): void {
    if (scope.isSuperAdmin) return;
    if (scope.level === 'MANAGER_TEAM') {
      const allowed =
        scope.authorizedClientIdStrings.has(client._id.toString()) ||
        scope.teamUserIdStrings.has(client.ownerHrManagerId.toString()) ||
        scope.teamUserIdStrings.has(client.createdBy.toString()) ||
        client.teamUserIds.some((uid) =>
          scope.teamUserIdStrings.has(uid.toString()),
        );
      if (!allowed) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Client is outside your authorized recruitment scope',
          HttpStatus.FORBIDDEN,
        );
      }
      return;
    }
    // Executive cannot manage unauthorized clients directly
    if (!client.teamUserIds.some((u) => u.equals(scope.actorId))) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Client is outside your assigned recruitment scope',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  assertTaskAccess(
    task: RecruitmentTaskLean,
    scope: RecruitmentAccessScope,
  ): void {
    if (scope.isSuperAdmin) return;
    if (scope.level === 'MANAGER_TEAM') {
      const allowed =
        scope.teamUserIdStrings.has(task.hrManagerId.toString()) ||
        scope.teamUserIdStrings.has(task.createdBy.toString()) ||
        scope.authorizedClientIdStrings.has(task.clientId.toString()) ||
        task.assignedExecutiveIds.some((uid) =>
          scope.teamUserIdStrings.has(uid.toString()),
        );
      if (!allowed) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Recruitment task is outside your authorized team scope',
          HttpStatus.FORBIDDEN,
        );
      }
      return;
    }
    const isAssignedExec = task.assignedExecutiveIds.some((uid) =>
      uid.equals(scope.actorId),
    );
    if (!isAssignedExec) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You do not have access to this recruitment task',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  assertApplicationAccess(
    app: CandidateApplicationLean,
    scope: RecruitmentAccessScope,
  ): void {
    if (scope.isSuperAdmin) return;
    if (scope.level === 'MANAGER_TEAM') {
      const allowed =
        scope.teamUserIdStrings.has(app.assignedHrManagerId.toString()) ||
        scope.teamUserIdStrings.has(app.createdBy.toString()) ||
        (app.assignedExecutiveId &&
          scope.teamUserIdStrings.has(app.assignedExecutiveId.toString())) ||
        scope.authorizedClientIdStrings.has(app.clientId.toString());
      if (!allowed) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Candidate application is outside your authorized team/client scope',
          HttpStatus.FORBIDDEN,
        );
      }
      return;
    }

    const isAssignedOrCreator =
      Boolean(app.assignedExecutiveId?.equals(scope.actorId)) ||
      app.createdBy.equals(scope.actorId);
    if (!isAssignedOrCreator) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You do not have access to this candidate application',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  assertInternalRequestAccess(
    req: InternalFollowupRequestLean,
    scope: RecruitmentAccessScope,
  ): void {
    if (scope.isSuperAdmin) return;
    if (scope.level === 'MANAGER_TEAM') {
      const allowed =
        scope.teamUserIdStrings.has(req.assignedHrManagerId.toString()) ||
        scope.teamUserIdStrings.has(req.requestedByExecutiveId.toString()) ||
        scope.authorizedClientIdStrings.has(req.clientId.toString());
      if (!allowed) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Internal follow-up request is outside your authorized team/client scope',
          HttpStatus.FORBIDDEN,
        );
      }
      return;
    }

    if (!req.requestedByExecutiveId.equals(scope.actorId)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You can only access your own internal follow-up requests',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  assertManagerFollowupAccess(
    assign: ManagerFollowupAssignmentLean,
    scope: RecruitmentAccessScope,
  ): void {
    if (scope.isSuperAdmin) return;
    if (scope.level === 'MANAGER_TEAM') {
      const allowed =
        scope.teamUserIdStrings.has(assign.assignedByManagerId.toString()) ||
        scope.teamUserIdStrings.has(assign.assignedExecutiveId.toString());
      if (!allowed) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Follow-up assignment is outside your authorized team scope',
          HttpStatus.FORBIDDEN,
        );
      }
      return;
    }

    if (!assign.assignedExecutiveId.equals(scope.actorId)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You can only access follow-up assignments assigned to you',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  async listAuthorizedRecruiters(
    scope: RecruitmentAccessScope,
  ): Promise<RecruitmentUserSummary[]> {
    const recruitmentRoles = await this.roleModel
      .find({
        key: {
          $in: [
            SystemRole.SUPER_ADMIN,
            SystemRole.ADMIN,
            SystemRole.HR,
            SystemRole.HR_MANAGER,
            SystemRole.HR_EXECUTIVE,
          ],
        },
        isActive: true,
      })
      .select('_id key')
      .lean()
      .exec();

    const roleIdToKey = new Map(
      recruitmentRoles.map((r) => [r._id.toString(), r.key]),
    );
    const recruitmentRoleIds = recruitmentRoles.map((r) => r._id);

    const userFilter: Record<string, unknown> = {
      status: UserStatus.ACTIVE,
      deletedAt: null,
    };
    if (!scope.isSuperAdmin) {
      userFilter._id = { $in: scope.teamUserIds };
    } else if (recruitmentRoleIds.length > 0) {
      userFilter.roleIds = { $in: recruitmentRoleIds };
    }

    const users = await this.userModel
      .find(userFilter)
      .select('_id email roleIds')
      .sort({ email: 1 })
      .limit(200)
      .lean()
      .exec();

    const empRecords = await this.employeeModel
      .find({
        userId: { $in: users.map((u) => u._id) },
        deletedAt: null,
      })
      .select('userId reportingManagerId firstName lastName')
      .lean()
      .exec();

    const userIdToName = new Map(
      empRecords
        .filter((e) => e.userId)
        .map((e) => [
          e.userId!.toString(),
          `${e.firstName ?? ''} ${e.lastName ?? ''}`.trim(),
        ]),
    );

    const mgrEmpIds = empRecords
      .map((e) => e.reportingManagerId)
      .filter((id): id is Types.ObjectId => Boolean(id));
    const mgrEmps =
      mgrEmpIds.length > 0
        ? await this.employeeModel
            .find({ _id: { $in: mgrEmpIds }, deletedAt: null })
            .select('_id userId')
            .lean()
            .exec()
        : [];
    const mgrEmpToUserId = new Map(
      mgrEmps.map((m) => [
        m._id.toString(),
        m.userId ? m.userId.toString() : null,
      ]),
    );
    const userToMgrUserId = new Map(
      empRecords.map((e) => [
        e.userId?.toString() ?? '',
        e.reportingManagerId
          ? (mgrEmpToUserId.get(e.reportingManagerId.toString()) ?? null)
          : null,
      ]),
    );

    return users.map((u) => ({
      id: u._id.toString(),
      name: userIdToName.get(u._id.toString()) || u.email,
      email: u.email,
      roleKeys: (u.roleIds ?? [])
        .map((rid) => roleIdToKey.get(rid.toString()))
        .filter((k): k is string => Boolean(k)),
      reportingManagerUserId: userToMgrUserId.get(u._id.toString()) ?? null,
    }));
  }
}
