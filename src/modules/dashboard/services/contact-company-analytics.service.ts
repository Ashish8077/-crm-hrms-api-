import { ForbiddenException, Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { DataScopeService } from './data-scope.service';
import { ContactsCompaniesDashboardQueryDto } from '../dto/contacts-companies-dashboard-query.dto';
import {
  Company,
  CompanyDocumentType,
} from '../../companies/schemas/company.schema';
import {
  Contact,
  ContactDocumentType,
} from '../../contacts/schemas/contact.schema';
import { CompanyStatus } from '../../companies/constants/company-status.constant';
import { CompanyType } from '../../companies/constants/company-type.constant';
import { CompanyTier } from '../../companies/constants/company-tier.constant';
import { ContactStatus } from '../../contacts/constants/contact-status.constant';
import { DecisionRole } from '../../contacts/constants/decision-role.constant';
import {
  CrmActivity,
  CrmActivityDocument,
  ActivityEntityType,
} from '../../../common/schemas/crm-activity.schema';
import {
  Task,
  TaskDocument,
  TaskRelatedEntityType,
} from '../../tasks/schemas/task.schema';
import { TERMINAL_TASK_STATUSES } from '../../tasks/constants/task-status.constant';
import { Lead, LeadDocumentType } from '../../leads/schemas/lead.schema';
import { FollowUpStatus } from '../../leads/constants/lead.constant';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { UserStatus } from '../../users/constants/user-status.constant';
import {
  Employee,
  EmployeeDocument,
} from '../../employees/schemas/employee.schema';
import { Role, RoleDocument } from '../../roles/schemas/role.schema';
import { SystemRole } from '../../roles/constants/role.constant';
import { DataScope, ScopeLevel } from '../types/data-scope.types';

export interface DistributionBucket {
  label: string;
  count: number;
}

export interface MonthlyTrendBucket {
  month: string; // YYYY-MM
  count: number;
}

export interface RepDistributionRow {
  userId: string;
  name: string;
  email: string;
  contactsCount: number;
  activeContactsCount: number;
  companiesCount: number;
  activeCustomersCount: number;
  activitiesCount: number;
}

export interface DuplicateAlertItem {
  matchType: 'email' | 'phone' | 'domain' | 'registrationNumber';
  matchValue: string;
  count: number;
  recordIds: string[];
  names: string[];
}

export interface FollowUpItem {
  id: string;
  sourceType: 'task' | 'activity' | 'lead_followup';
  title: string;
  entityType: string;
  entityId: string;
  dueAt: Date;
  ownerId: string | null;
  status: string;
  isOverdue: boolean;
}

export type ContactsCompaniesRoleView =
  | 'PERSONAL'
  | 'TEAM'
  | 'DEPARTMENT'
  | 'BUSINESS_HEAD'
  | 'ORGANIZATION'
  | 'RESTRICTED';

export interface ContactsCompaniesDashboardResponse {
  scopeLevel: ScopeLevel;
  roleView?: ContactsCompaniesRoleView;
  financialDataHidden: boolean;
  drillDownContext?: {
    targetUserId: string;
    targetName: string;
    targetEmail: string;
    scopeMode: 'SELF' | 'SUBTREE';
    effectiveOwnerIdsCount: number;
  };
  kpis: {
    totalContacts: number;
    totalCompanies: number;
    activeContacts: number;
    inactiveContacts: number;
    prospectiveCompanies: number;
    activeCustomers: number;
    totalDecisionMakers: number;
    totalStrategicAccounts?: number;
    unassignedContactsCount?: number;
    unassignedCompaniesCount?: number;
    companiesWithoutContactsCount: number;
    companiesWithoutPrimaryContactsCount: number;
    contactsWithoutCompanyCount: number;
    upcomingFollowUpsCount: number;
    overdueFollowUpsCount: number;
  };
  charts: {
    contactsByStatus: DistributionBucket[];
    companiesByIndustry: DistributionBucket[];
    companiesByType: DistributionBucket[];
    companiesByTier?: DistributionBucket[];
    companiesByLocation?: DistributionBucket[];
    monthlyContactCreation: MonthlyTrendBucket[];
    monthlyCompanyCreation: MonthlyTrendBucket[];
    decisionRoleDistribution: DistributionBucket[];
    contactsByExecutive?: Array<{
      userId: string;
      name: string;
      count: number;
    }>;
    companiesByExecutive?: Array<{
      userId: string;
      name: string;
      count: number;
    }>;
    contactsByManager?: Array<{ userId: string; name: string; count: number }>;
    companiesByManager?: Array<{ userId: string; name: string; count: number }>;
    activityDistribution?: DistributionBucket[];
    activityTrends?: Array<{ month: string; count: number }>;
  };
  lists: {
    recentContacts: Array<{
      id: string;
      firstName: string;
      lastName: string;
      email: string;
      status: string;
      decisionRole: string;
      companyId: string | null;
      ownerId: string | null;
      createdAt?: Date;
    }>;
    recentlyAddedCompanies: Array<{
      id: string;
      name: string;
      industry: string;
      type: string;
      tier: string;
      status: string;
      annualRevenue: number | null;
      ownerId: string | null;
      createdAt?: Date;
    }>;
    recentActivities: Array<{
      id: string;
      entityType: string;
      entityId: string;
      type: string;
      subject: string;
      activityDate: Date;
      outcome?: string | null;
      performedBy: string;
    }>;
    upcomingFollowUps: FollowUpItem[];
    overdueFollowUps: FollowUpItem[];
    companiesWithoutContacts: Array<{
      id: string;
      name: string;
      industry: string;
      type: string;
      ownerId: string | null;
    }>;
    contactsWithoutCompany: Array<{
      id: string;
      firstName: string;
      lastName: string;
      email: string;
      decisionRole: string;
      ownerId: string | null;
    }>;
    unassignedContacts?: Array<{
      id: string;
      firstName: string;
      lastName: string;
      email: string;
      createdBy: string | null;
      createdAt?: Date;
    }>;
    unassignedCompanies?: Array<{
      id: string;
      name: string;
      industry: string;
      type: string;
      createdBy: string | null;
      createdAt?: Date;
    }>;
    companiesWithoutPrimaryContacts?: Array<{
      id: string;
      name: string;
      industry: string;
      type: string;
      ownerId: string | null;
    }>;
    highValueCompanies?: Array<{
      id: string;
      name: string;
      industry: string;
      tier: string;
      annualRevenue: number | null;
      currency: string;
      ownerId: string | null;
    }>;
    duplicateContactAlerts?: DuplicateAlertItem[];
    duplicateCompanyAlerts?: DuplicateAlertItem[];
    executivePerformance?: RepDistributionRow[];
    teamActivitySummary?: {
      totalActivities: number;
      byType: DistributionBucket[];
      byOutcome: DistributionBucket[];
    };
  };
}

@Injectable()
export class ContactCompanyAnalyticsService {
  constructor(
    @InjectModel(Company.name)
    private readonly companyModel: Model<CompanyDocumentType>,
    @InjectModel(Contact.name)
    private readonly contactModel: Model<ContactDocumentType>,
    @InjectModel(CrmActivity.name)
    private readonly activityModel: Model<CrmActivityDocument>,
    @InjectModel(Task.name)
    private readonly taskModel: Model<TaskDocument>,
    @InjectModel(Lead.name)
    private readonly leadModel: Model<LeadDocumentType>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Employee.name)
    private readonly employeeModel: Model<EmployeeDocument>,
    @InjectModel(Role.name)
    private readonly roleModel: Model<RoleDocument>,
    @Optional()
    private readonly dataScopeService?: DataScopeService,
  ) {}

  private resolveRoleView(scope: DataScope): ContactsCompaniesRoleView {
    if (!scope.canViewFinancial) return 'RESTRICTED';
    switch (scope.scopeLevel) {
      case 'SELF':
        return 'PERSONAL';
      case 'TEAM':
        return 'TEAM';
      case 'SALES_DEPARTMENT':
        return 'DEPARTMENT';
      case 'SALES_ORGANIZATION':
        return 'BUSINESS_HEAD';
      case 'ORGANIZATION':
        return 'ORGANIZATION';
      default:
        return 'PERSONAL';
    }
  }

  private buildScopeMatch(
    scope: DataScope,
    effectiveOwnerIds: Types.ObjectId[] = scope.ownerIds,
    hasExplicitOwnerFilter = false,
  ): Record<string, unknown> {
    if (effectiveOwnerIds.length === 0) {
      return { ownerId: { $in: [] } };
    }
    if (scope.scopeLevel === 'ORGANIZATION' && !hasExplicitOwnerFilter) {
      return {};
    }
    if (scope.scopeLevel === 'SELF' || hasExplicitOwnerFilter) {
      return {
        $or: [
          { ownerId: { $in: effectiveOwnerIds } },
          { ownerId: null, createdBy: { $in: effectiveOwnerIds } },
        ],
      };
    }
    return {
      $or: [
        { ownerId: { $in: effectiveOwnerIds } },
        { ownerId: null, createdBy: { $in: effectiveOwnerIds } },
      ],
    };
  }

  private buildMonthlyBuckets(months = 6): string[] {
    const result: string[] = [];
    const now = new Date();
    for (let i = months - 1; i >= 0; i--) {
      const d = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1),
      );
      result.push(d.toISOString().slice(0, 7));
    }
    return result;
  }

  private normalizeMonthlySeries(
    aggRows: Array<{ _id: string; count: number }>,
    months = 6,
  ): MonthlyTrendBucket[] {
    const labels = this.buildMonthlyBuckets(months);
    const map = new Map<string, number>(aggRows.map((r) => [r._id, r.count]));
    return labels.map((month) => ({
      month,
      count: map.get(month) ?? 0,
    }));
  }

  async getDashboard(
    scope: DataScope,
    query?: ContactsCompaniesDashboardQueryDto,
  ): Promise<ContactsCompaniesDashboardResponse> {
    const isSelfOnly = scope.scopeLevel === 'SELF';
    const isHeadOrOrg =
      scope.scopeLevel === 'SALES_DEPARTMENT' ||
      scope.scopeLevel === 'SALES_ORGANIZATION' ||
      scope.scopeLevel === 'ORGANIZATION';
    const scopeMode: 'SELF' | 'SUBTREE' = query?.scopeMode ?? 'SUBTREE';

    let requestedOwner: Types.ObjectId | null = null;
    let effectiveOwnerIds = scope.ownerIds;
    if (query?.ownerId) {
      const targetOwnerId = new Types.ObjectId(query.ownerId);
      requestedOwner = targetOwnerId;
      if (!scope.ownerIds.some((id) => id.equals(targetOwnerId))) {
        throw new ForbiddenException(
          'Requested ownerId is outside your authorized data scope.',
        );
      }
      if (scopeMode === 'SUBTREE' && this.dataScopeService) {
        const subtreeIds =
          await this.dataScopeService.resolveAuthorizedSubtreeForTarget(
            scope,
            targetOwnerId,
          );
        effectiveOwnerIds =
          subtreeIds.length > 0 ? subtreeIds : [targetOwnerId];
      } else {
        effectiveOwnerIds = [targetOwnerId];
      }
    }

    if (effectiveOwnerIds.length === 0) {
      return this.emptyResponse(scope);
    }

    const scopeMatch = this.buildScopeMatch(
      scope,
      effectiveOwnerIds,
      Boolean(requestedOwner),
    );
    const baseContactMatch: Record<string, unknown> = {
      $and: [{ deletedAt: null }, scopeMatch],
    };
    const baseCompanyMatch: Record<string, unknown> = {
      $and: [{ deletedAt: null }, scopeMatch],
    };

    const sixMonthsAgo = new Date();
    sixMonthsAgo.setUTCMonth(sixMonthsAgo.getUTCMonth() - 5);
    sixMonthsAgo.setUTCDate(1);
    sixMonthsAgo.setUTCHours(0, 0, 0, 0);

    const now = new Date();
    const upcomingHorizon = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

    // 1. Run core facet aggregations concurrently
    const [
      contactFacets,
      companyFacets,
      companiesWithoutContactsAgg,
      companiesWithoutPrimaryAgg,
      recentContacts,
      recentCompanies,
      contactsWithoutCompanyDocs,
      recentActivities,
      scopedTasks,
      scopedScheduledActivities,
      scopedLeadFollowUps,
    ] = await Promise.all([
      this.contactModel
        .aggregate<{
          totals: Array<{ count: number }>;
          byStatus: Array<{ _id: string; count: number }>;
          byDecisionRole: Array<{ _id: string; count: number }>;
          monthly: Array<{ _id: string; count: number }>;
          byOwner: Array<{
            _id: Types.ObjectId | null;
            total: number;
            active: number;
          }>;
          unassignedCount: Array<{ count: number }>;
          withoutCompanyCount: Array<{ count: number }>;
        }>([
          { $match: baseContactMatch },
          {
            $facet: {
              totals: [{ $count: 'count' }],
              byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
              byDecisionRole: [
                { $group: { _id: '$decisionRole', count: { $sum: 1 } } },
              ],
              monthly: [
                { $match: { createdAt: { $gte: sixMonthsAgo } } },
                {
                  $group: {
                    _id: {
                      $dateToString: { format: '%Y-%m', date: '$createdAt' },
                    },
                    count: { $sum: 1 },
                  },
                },
                { $sort: { _id: 1 } },
              ],
              byOwner: [
                {
                  $group: {
                    _id: '$ownerId',
                    total: { $sum: 1 },
                    active: {
                      $sum: {
                        $cond: [
                          { $eq: ['$status', ContactStatus.ACTIVE] },
                          1,
                          0,
                        ],
                      },
                    },
                  },
                },
              ],
              unassignedCount: [
                { $match: { ownerId: null } },
                { $count: 'count' },
              ],
              withoutCompanyCount: [
                { $match: { companyId: null } },
                { $count: 'count' },
              ],
            },
          },
        ])
        .exec(),
      this.companyModel
        .aggregate<{
          totals: Array<{ count: number }>;
          byIndustry: Array<{ _id: string; count: number }>;
          byType: Array<{ _id: string; count: number }>;
          byTier: Array<{ _id: string; count: number }>;
          byLocation: Array<{ _id: string; count: number }>;
          monthly: Array<{ _id: string; count: number }>;
          byOwner: Array<{
            _id: Types.ObjectId | null;
            total: number;
            customers: number;
          }>;
          prospectiveCount: Array<{ count: number }>;
          activeCustomersCount: Array<{ count: number }>;
          strategicCount: Array<{ count: number }>;
          unassignedCount: Array<{ count: number }>;
        }>([
          { $match: baseCompanyMatch },
          {
            $facet: {
              totals: [{ $count: 'count' }],
              byIndustry: [
                { $group: { _id: '$industry', count: { $sum: 1 } } },
                { $sort: { count: -1 } },
              ],
              byType: [
                { $group: { _id: '$type', count: { $sum: 1 } } },
                { $sort: { count: -1 } },
              ],
              byTier: [
                { $group: { _id: '$tier', count: { $sum: 1 } } },
                { $sort: { count: -1 } },
              ],
              byLocation: [
                {
                  $group: {
                    _id: {
                      $ifNull: [
                        '$address.country',
                        { $ifNull: ['$address.city', 'Unspecified'] },
                      ],
                    },
                    count: { $sum: 1 },
                  },
                },
                { $sort: { count: -1 } },
                { $limit: 12 },
              ],
              monthly: [
                { $match: { createdAt: { $gte: sixMonthsAgo } } },
                {
                  $group: {
                    _id: {
                      $dateToString: { format: '%Y-%m', date: '$createdAt' },
                    },
                    count: { $sum: 1 },
                  },
                },
                { $sort: { _id: 1 } },
              ],
              byOwner: [
                {
                  $group: {
                    _id: '$ownerId',
                    total: { $sum: 1 },
                    customers: {
                      $sum: {
                        $cond: [
                          {
                            $and: [
                              { $eq: ['$type', CompanyType.CUSTOMER] },
                              { $eq: ['$status', CompanyStatus.ACTIVE] },
                            ],
                          },
                          1,
                          0,
                        ],
                      },
                    },
                  },
                },
              ],
              prospectiveCount: [
                {
                  $match: {
                    $or: [
                      { type: CompanyType.PROSPECT },
                      { status: CompanyStatus.PROSPECT },
                    ],
                  },
                },
                { $count: 'count' },
              ],
              activeCustomersCount: [
                {
                  $match: {
                    type: CompanyType.CUSTOMER,
                    status: CompanyStatus.ACTIVE,
                  },
                },
                { $count: 'count' },
              ],
              strategicCount: [
                {
                  $match: {
                    tier: {
                      $in: [
                        CompanyTier.TIER_1,
                        CompanyTier.ENTERPRISE,
                        CompanyTier.PLATINUM,
                      ],
                    },
                  },
                },
                { $count: 'count' },
              ],
              unassignedCount: [
                { $match: { ownerId: null } },
                { $count: 'count' },
              ],
            },
          },
        ])
        .exec(),
      // Companies without any active contacts
      this.companyModel
        .aggregate<{
          _id: Types.ObjectId;
          name: string;
          industry: string;
          type: string;
          ownerId: Types.ObjectId | null;
        }>([
          { $match: baseCompanyMatch },
          {
            $lookup: {
              from: 'contacts',
              let: { compId: '$_id' },
              pipeline: [
                {
                  $match: {
                    $expr: {
                      $and: [
                        { $eq: ['$companyId', '$$compId'] },
                        { $eq: ['$deletedAt', null] },
                      ],
                    },
                  },
                },
                { $limit: 1 },
                { $project: { _id: 1 } },
              ],
              as: 'activeContacts',
            },
          },
          { $match: { 'activeContacts.0': { $exists: false } } },
          { $sort: { createdAt: -1 } },
          {
            $project: {
              _id: 1,
              name: 1,
              industry: 1,
              type: 1,
              ownerId: 1,
            },
          },
        ])
        .exec(),
      // Companies without a primary contact
      this.companyModel
        .aggregate<{
          _id: Types.ObjectId;
          name: string;
          industry: string;
          type: string;
          ownerId: Types.ObjectId | null;
        }>([
          { $match: baseCompanyMatch },
          {
            $lookup: {
              from: 'contacts',
              let: { compId: '$_id' },
              pipeline: [
                {
                  $match: {
                    $expr: {
                      $and: [
                        { $eq: ['$companyId', '$$compId'] },
                        { $eq: ['$isPrimaryContact', true] },
                        { $eq: ['$deletedAt', null] },
                      ],
                    },
                  },
                },
                { $limit: 1 },
                { $project: { _id: 1 } },
              ],
              as: 'primaryContacts',
            },
          },
          { $match: { 'primaryContacts.0': { $exists: false } } },
          { $sort: { createdAt: -1 } },
          {
            $project: {
              _id: 1,
              name: 1,
              industry: 1,
              type: 1,
              ownerId: 1,
            },
          },
        ])
        .exec(),
      this.contactModel
        .find(baseContactMatch)
        .select(
          '_id firstName lastName email status decisionRole companyId ownerId createdAt',
        )
        .sort({ createdAt: -1 })
        .limit(8)
        .lean()
        .exec(),
      this.companyModel
        .find(baseCompanyMatch)
        .select(
          scope.canViewFinancial
            ? '_id name industry type tier status annualRevenue ownerId createdAt'
            : '_id name industry type tier status ownerId createdAt',
        )
        .sort({ createdAt: -1 })
        .limit(8)
        .lean()
        .exec(),
      this.contactModel
        .find({
          $and: [{ deletedAt: null }, scopeMatch, { companyId: null }],
        })
        .select('_id firstName lastName email decisionRole ownerId')
        .sort({ createdAt: -1 })
        .limit(10)
        .lean()
        .exec(),
      this.activityModel
        .find({
          deletedAt: null,
          performedBy: { $in: effectiveOwnerIds },
          entityType: {
            $in: [ActivityEntityType.CONTACT, ActivityEntityType.COMPANY],
          },
        })
        .select(
          '_id entityType entityId type subject activityDate outcome performedBy',
        )
        .sort({ activityDate: -1 })
        .limit(10)
        .lean()
        .exec(),
      // Follow-up Tasks scoped to ownerIds and Contact/Company entities
      this.taskModel
        .find({
          deletedAt: null,
          assignedTo: { $in: effectiveOwnerIds },
          relatedToType: {
            $in: [TaskRelatedEntityType.CONTACT, TaskRelatedEntityType.COMPANY],
          },
          status: { $nin: TERMINAL_TASK_STATUSES },
          dueDate: { $lte: upcomingHorizon },
        })
        .select('_id title relatedToType relatedToId dueDate assignedTo status')
        .sort({ dueDate: 1 })
        .limit(20)
        .lean()
        .exec(),
      // Future scheduled activities on Contact/Company
      this.activityModel
        .find({
          deletedAt: null,
          performedBy: { $in: effectiveOwnerIds },
          entityType: {
            $in: [ActivityEntityType.CONTACT, ActivityEntityType.COMPANY],
          },
          activityDate: { $gte: now, $lte: upcomingHorizon },
        })
        .select('_id subject entityType entityId activityDate performedBy type')
        .sort({ activityDate: 1 })
        .limit(15)
        .lean()
        .exec(),
      // Scoped Lead Follow-ups for completeness
      this.leadModel
        .aggregate<{
          _id: Types.ObjectId;
          leadName: string;
          followUpId: Types.ObjectId;
          scheduledAt: Date;
          assignedTo: Types.ObjectId;
          status: string;
        }>([
          {
            $match: {
              deletedAt: null,
              ownerId: { $in: effectiveOwnerIds },
              'followUps.0': { $exists: true },
            },
          },
          { $unwind: '$followUps' },
          {
            $match: {
              'followUps.status': FollowUpStatus.PENDING,
              'followUps.scheduledAt': { $lte: upcomingHorizon },
            },
          },
          { $sort: { 'followUps.scheduledAt': 1 } },
          { $limit: 15 },
          {
            $project: {
              _id: 1,
              leadName: { $concat: ['$firstName', ' ', '$lastName'] },
              followUpId: '$followUps._id',
              scheduledAt: '$followUps.scheduledAt',
              assignedTo: '$followUps.assignedTo',
              status: '$followUps.status',
            },
          },
        ])
        .exec(),
    ]);

    const cFacet = contactFacets[0];
    const coFacet = companyFacets[0];

    const totalContacts = cFacet?.totals[0]?.count ?? 0;
    const totalCompanies = coFacet?.totals[0]?.count ?? 0;

    const statusMap = new Map(
      (cFacet?.byStatus || []).map((r) => [r._id, r.count]),
    );
    const activeContacts = statusMap.get(ContactStatus.ACTIVE) ?? 0;
    const inactiveContacts = Math.max(0, totalContacts - activeContacts);

    const decisionRoleMap = new Map(
      (cFacet?.byDecisionRole || []).map((r) => [r._id, r.count]),
    );
    const totalDecisionMakers =
      decisionRoleMap.get(DecisionRole.DECISION_MAKER) ?? 0;

    const prospectiveCompanies = coFacet?.prospectiveCount[0]?.count ?? 0;
    const activeCustomers = coFacet?.activeCustomersCount[0]?.count ?? 0;
    const totalStrategicAccounts = coFacet?.strategicCount[0]?.count ?? 0;
    const unassignedContactsCount = cFacet?.unassignedCount[0]?.count ?? 0;
    const unassignedCompaniesCount = coFacet?.unassignedCount[0]?.count ?? 0;
    const contactsWithoutCompanyCount =
      cFacet?.withoutCompanyCount[0]?.count ?? 0;

    // Combine Follow-Ups
    const allFollowUps: FollowUpItem[] = [
      ...scopedTasks.map((t) => ({
        id: t._id.toString(),
        sourceType: 'task' as const,
        title: t.title,
        entityType: t.relatedToType ?? 'Contact',
        entityId: t.relatedToId ? t.relatedToId.toString() : '',
        dueAt: new Date(t.dueDate),
        ownerId: t.assignedTo ? t.assignedTo.toString() : null,
        status: t.status,
        isOverdue: new Date(t.dueDate) < now,
      })),
      ...scopedScheduledActivities.map((a) => ({
        id: a._id.toString(),
        sourceType: 'activity' as const,
        title: `${a.type}: ${a.subject}`,
        entityType: a.entityType,
        entityId: a.entityId.toString(),
        dueAt: new Date(a.activityDate),
        ownerId: a.performedBy ? a.performedBy.toString() : null,
        status: 'SCHEDULED',
        isOverdue: false,
      })),
      ...scopedLeadFollowUps.map((f) => ({
        id: f.followUpId.toString(),
        sourceType: 'lead_followup' as const,
        title: `Follow-up: ${f.leadName}`,
        entityType: 'Lead',
        entityId: f._id.toString(),
        dueAt: new Date(f.scheduledAt),
        ownerId: f.assignedTo ? f.assignedTo.toString() : null,
        status: f.status,
        isOverdue: new Date(f.scheduledAt) < now,
      })),
    ].sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());

    const overdueFollowUps = allFollowUps.filter((f) => f.isOverdue);
    const upcomingFollowUps = allFollowUps.filter((f) => !f.isOverdue);

    const baseResponse: ContactsCompaniesDashboardResponse = {
      scopeLevel: scope.scopeLevel,
      roleView: this.resolveRoleView(scope),
      financialDataHidden: !scope.canViewFinancial,
      kpis: {
        totalContacts,
        totalCompanies,
        activeContacts,
        inactiveContacts,
        prospectiveCompanies,
        activeCustomers,
        totalDecisionMakers,
        companiesWithoutContactsCount: companiesWithoutContactsAgg.length,
        companiesWithoutPrimaryContactsCount: companiesWithoutPrimaryAgg.length,
        contactsWithoutCompanyCount,
        upcomingFollowUpsCount: upcomingFollowUps.length,
        overdueFollowUpsCount: overdueFollowUps.length,
      },
      charts: {
        contactsByStatus: (cFacet?.byStatus || []).map((r) => ({
          label: r._id || 'UNKNOWN',
          count: r.count,
        })),
        companiesByIndustry: (coFacet?.byIndustry || []).map((r) => ({
          label: r._id || 'OTHER',
          count: r.count,
        })),
        companiesByType: (coFacet?.byType || []).map((r) => ({
          label: r._id || 'OTHER',
          count: r.count,
        })),
        monthlyContactCreation: this.normalizeMonthlySeries(
          cFacet?.monthly || [],
          6,
        ),
        monthlyCompanyCreation: this.normalizeMonthlySeries(
          coFacet?.monthly || [],
          6,
        ),
        decisionRoleDistribution: (cFacet?.byDecisionRole || []).map((r) => ({
          label: r._id || 'OTHER',
          count: r.count,
        })),
      },
      lists: {
        recentContacts: recentContacts.map((c) => ({
          id: c._id.toString(),
          firstName: c.firstName,
          lastName: c.lastName,
          email: c.email,
          status: c.status,
          decisionRole: c.decisionRole,
          companyId: c.companyId ? c.companyId.toString() : null,
          ownerId: c.ownerId ? c.ownerId.toString() : null,
          createdAt: c.createdAt,
        })),
        recentlyAddedCompanies: recentCompanies.map((c) => ({
          id: c._id.toString(),
          name: c.name,
          industry: c.industry,
          type: c.type,
          tier: c.tier,
          status: c.status,
          annualRevenue: scope.canViewFinancial ? (c.annualRevenue ?? 0) : null,
          ownerId: c.ownerId ? c.ownerId.toString() : null,
          createdAt: c.createdAt,
        })),
        recentActivities: recentActivities.map((a) => ({
          id: a._id.toString(),
          entityType: a.entityType,
          entityId: a.entityId.toString(),
          type: a.type,
          subject: a.subject,
          activityDate: a.activityDate,
          outcome: a.outcome ?? null,
          performedBy: a.performedBy.toString(),
        })),
        upcomingFollowUps: upcomingFollowUps.slice(0, 10),
        overdueFollowUps: overdueFollowUps.slice(0, 10),
        companiesWithoutContacts: companiesWithoutContactsAgg
          .slice(0, 10)
          .map((c) => ({
            id: c._id.toString(),
            name: c.name,
            industry: c.industry,
            type: c.type,
            ownerId: c.ownerId ? c.ownerId.toString() : null,
          })),
        contactsWithoutCompany: contactsWithoutCompanyDocs.map((c) => ({
          id: c._id.toString(),
          firstName: c.firstName,
          lastName: c.lastName,
          email: c.email,
          decisionRole: c.decisionRole,
          ownerId: c.ownerId ? c.ownerId.toString() : null,
        })),
      },
    };

    // SELF-scoped Sales Executives do NOT receive team, unassigned, duplicate, or department analytics
    if (isSelfOnly) {
      return baseResponse;
    }

    // 2. Team / Department / Organization Analytics
    baseResponse.kpis.unassignedContactsCount = unassignedContactsCount;
    baseResponse.kpis.unassignedCompaniesCount = unassignedCompaniesCount;
    if (isHeadOrOrg) {
      baseResponse.kpis.totalStrategicAccounts = totalStrategicAccounts;
      baseResponse.charts.companiesByTier = (coFacet?.byTier || []).map(
        (r) => ({
          label: r._id || 'STANDARD',
          count: r.count,
        }),
      );
      baseResponse.charts.companiesByLocation = (coFacet?.byLocation || []).map(
        (r) => ({
          label: r._id || 'Unspecified',
          count: r.count,
        }),
      );
    }

    const [
      unassignedContacts,
      unassignedCompanies,
      highValueCompanies,
      dupContactEmails,
      dupCompanyDomains,
      activitySummaryAgg,
      activityTrendsAgg,
      activitiesByPerformerAgg,
      users,
      employees,
      roles,
    ] = await Promise.all([
      this.contactModel
        .find({
          $and: [{ deletedAt: null }, scopeMatch, { ownerId: null }],
        })
        .select('_id firstName lastName email createdBy createdAt')
        .sort({ createdAt: -1 })
        .limit(10)
        .lean()
        .exec(),
      this.companyModel
        .find({
          $and: [{ deletedAt: null }, scopeMatch, { ownerId: null }],
        })
        .select('_id name industry type createdBy createdAt')
        .sort({ createdAt: -1 })
        .limit(10)
        .lean()
        .exec(),
      this.companyModel
        .find(baseCompanyMatch)
        .select(
          scope.canViewFinancial
            ? '_id name industry tier annualRevenue currency ownerId'
            : '_id name industry tier currency ownerId createdAt',
        )
        .sort(
          scope.canViewFinancial
            ? { annualRevenue: -1 }
            : { tier: 1, createdAt: -1 },
        )
        .limit(10)
        .lean()
        .exec(),
      // Duplicate contact email/phone groups strictly within caller's scope
      this.contactModel
        .aggregate<{
          _id: string;
          count: number;
          ids: Types.ObjectId[];
          names: string[];
        }>([
          { $match: baseContactMatch },
          {
            $group: {
              _id: '$email',
              count: { $sum: 1 },
              ids: { $push: '$_id' },
              names: { $push: { $concat: ['$firstName', ' ', '$lastName'] } },
            },
          },
          { $match: { count: { $gt: 1 } } },
          { $limit: 10 },
        ])
        .exec(),
      // Duplicate company domain/reg groups strictly within caller's scope
      this.companyModel
        .aggregate<{
          _id: string;
          count: number;
          ids: Types.ObjectId[];
          names: string[];
        }>([
          {
            $match: {
              $and: [baseCompanyMatch, { domain: { $nin: [null, ''] } }],
            },
          },
          {
            $group: {
              _id: '$domain',
              count: { $sum: 1 },
              ids: { $push: '$_id' },
              names: { $push: '$name' },
            },
          },
          { $match: { count: { $gt: 1 } } },
          { $limit: 10 },
        ])
        .exec(),
      this.activityModel
        .aggregate<{
          byType: Array<{ _id: string; count: number }>;
          byOutcome: Array<{ _id: string | null; count: number }>;
        }>([
          {
            $match: {
              deletedAt: null,
              performedBy: { $in: effectiveOwnerIds },
              entityType: {
                $in: [ActivityEntityType.CONTACT, ActivityEntityType.COMPANY],
              },
            },
          },
          {
            $facet: {
              byType: [{ $group: { _id: '$type', count: { $sum: 1 } } }],
              byOutcome: [
                { $match: { outcome: { $ne: null } } },
                { $group: { _id: '$outcome', count: { $sum: 1 } } },
              ],
            },
          },
        ])
        .exec(),
      this.activityModel
        .aggregate<{ _id: string; count: number }>([
          {
            $match: {
              deletedAt: null,
              performedBy: { $in: effectiveOwnerIds },
              entityType: {
                $in: [ActivityEntityType.CONTACT, ActivityEntityType.COMPANY],
              },
              activityDate: { $gte: sixMonthsAgo },
            },
          },
          {
            $group: {
              _id: {
                $dateToString: { format: '%Y-%m', date: '$activityDate' },
              },
              count: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
        ])
        .exec(),
      this.activityModel
        .aggregate<{ _id: Types.ObjectId; count: number }>([
          {
            $match: {
              deletedAt: null,
              performedBy: { $in: effectiveOwnerIds },
              entityType: {
                $in: [ActivityEntityType.CONTACT, ActivityEntityType.COMPANY],
              },
            },
          },
          { $group: { _id: '$performedBy', count: { $sum: 1 } } },
        ])
        .exec(),
      this.userModel
        .find({
          _id: { $in: effectiveOwnerIds },
          status: UserStatus.ACTIVE,
          deletedAt: null,
        })
        .select('_id email roleIds')
        .lean()
        .exec(),
      this.employeeModel
        .find({
          userId: { $in: effectiveOwnerIds },
          deletedAt: null,
        })
        .select('_id userId firstName lastName reportingManagerId')
        .lean()
        .exec(),
      this.roleModel.find({ isActive: true }).select('_id key').lean().exec(),
    ]);

    const roleKeyById = new Map<string, string>(
      roles.map((r) => [r._id.toString(), r.key]),
    );
    const empByUserId = new Map(
      employees.filter((e) => e.userId).map((e) => [e.userId!.toString(), e]),
    );
    const empById = new Map(employees.map((e) => [e._id.toString(), e]));

    const userDisplayMap = new Map<
      string,
      { name: string; email: string; roleKeys: string[] }
    >();
    for (const u of users) {
      const uid = u._id.toString();
      const emp = empByUserId.get(uid);
      const name = emp
        ? `${emp.firstName} ${emp.lastName}`.trim()
        : u.email.split('@')[0];
      const roleKeys = (u.roleIds || [])
        .map((rid) => roleKeyById.get(rid.toString()))
        .filter((k): k is string => Boolean(k));
      userDisplayMap.set(uid, { name, email: u.email, roleKeys });
    }

    const contactOwnerMap = new Map<
      string,
      { total: number; active: number }
    >();
    for (const r of cFacet?.byOwner || []) {
      if (r._id) {
        contactOwnerMap.set(r._id.toString(), {
          total: r.total,
          active: r.active,
        });
      }
    }

    const companyOwnerMap = new Map<
      string,
      { total: number; customers: number }
    >();
    for (const r of coFacet?.byOwner || []) {
      if (r._id) {
        companyOwnerMap.set(r._id.toString(), {
          total: r.total,
          customers: r.customers,
        });
      }
    }

    const activityOwnerMap = new Map<string, number>();
    for (const r of activitiesByPerformerAgg) {
      if (r._id) {
        activityOwnerMap.set(r._id.toString(), r.count);
      }
    }

    const executivePerformance: RepDistributionRow[] = effectiveOwnerIds.map(
      (uid) => {
        const uidStr = uid.toString();
        const info = userDisplayMap.get(uidStr);
        const cStats = contactOwnerMap.get(uidStr) ?? { total: 0, active: 0 };
        const coStats = companyOwnerMap.get(uidStr) ?? {
          total: 0,
          customers: 0,
        };
        return {
          userId: uidStr,
          name: info?.name ?? `User ${uidStr.slice(-6)}`,
          email: info?.email ?? '',
          contactsCount: cStats.total,
          activeContactsCount: cStats.active,
          companiesCount: coStats.total,
          activeCustomersCount: coStats.customers,
          activitiesCount: activityOwnerMap.get(uidStr) ?? 0,
        };
      },
    );

    baseResponse.charts.contactsByExecutive = executivePerformance.map((r) => ({
      userId: r.userId,
      name: r.name,
      count: r.contactsCount,
    }));
    baseResponse.charts.companiesByExecutive = executivePerformance.map(
      (r) => ({
        userId: r.userId,
        name: r.name,
        count: r.companiesCount,
      }),
    );

    if (isHeadOrOrg) {
      // Roll up manager-wise distribution via Employee.reportingManagerId + SALES_MANAGER role
      const managerContacts = new Map<
        string,
        { name: string; count: number }
      >();
      const managerCompanies = new Map<
        string,
        { name: string; count: number }
      >();

      for (const row of executivePerformance) {
        let managerUserId = row.userId;
        const userMeta = userDisplayMap.get(row.userId);
        if (!userMeta?.roleKeys.includes(SystemRole.SALES_MANAGER)) {
          let cursorEmp = empByUserId.get(row.userId);
          const visited = new Set<string>([row.userId]);
          while (cursorEmp?.reportingManagerId) {
            const mgrEmp = empById.get(cursorEmp.reportingManagerId.toString());
            if (!mgrEmp?.userId) break;
            const mUid = mgrEmp.userId.toString();
            if (visited.has(mUid)) break;
            visited.add(mUid);
            const mgrMeta = userDisplayMap.get(mUid);
            if (
              mgrMeta?.roleKeys.includes(SystemRole.SALES_MANAGER) ||
              mgrMeta?.roleKeys.includes(SystemRole.SALES_HEAD)
            ) {
              managerUserId = mUid;
              break;
            }
            cursorEmp = mgrEmp;
          }
        }

        const mgrInfo = userDisplayMap.get(managerUserId);
        const mgrName = mgrInfo?.name ?? row.name;

        const cEntry = managerContacts.get(managerUserId) ?? {
          name: mgrName,
          count: 0,
        };
        cEntry.count += row.contactsCount;
        managerContacts.set(managerUserId, cEntry);

        const coEntry = managerCompanies.get(managerUserId) ?? {
          name: mgrName,
          count: 0,
        };
        coEntry.count += row.companiesCount;
        managerCompanies.set(managerUserId, coEntry);
      }

      baseResponse.charts.contactsByManager = Array.from(
        managerContacts.entries(),
      ).map(([userId, val]) => ({ userId, name: val.name, count: val.count }));
      baseResponse.charts.companiesByManager = Array.from(
        managerCompanies.entries(),
      ).map(([userId, val]) => ({ userId, name: val.name, count: val.count }));

      baseResponse.charts.activityTrends = this.normalizeMonthlySeries(
        activityTrendsAgg,
        6,
      );
    }

    const actByType = (activitySummaryAgg[0]?.byType || []).map((r) => ({
      label: r._id || 'OTHER',
      count: r.count,
    }));
    const actByOutcome = (activitySummaryAgg[0]?.byOutcome || []).map((r) => ({
      label: r._id || 'NONE',
      count: r.count,
    }));
    baseResponse.charts.activityDistribution = actByType;

    baseResponse.lists.unassignedContacts = unassignedContacts.map((c) => ({
      id: c._id.toString(),
      firstName: c.firstName,
      lastName: c.lastName,
      email: c.email,
      createdBy: c.createdBy ? c.createdBy.toString() : null,
      createdAt: c.createdAt,
    }));
    baseResponse.lists.unassignedCompanies = unassignedCompanies.map((c) => ({
      id: c._id.toString(),
      name: c.name,
      industry: c.industry,
      type: c.type,
      createdBy: c.createdBy ? c.createdBy.toString() : null,
      createdAt: c.createdAt,
    }));
    baseResponse.lists.companiesWithoutPrimaryContacts =
      companiesWithoutPrimaryAgg.slice(0, 10).map((c) => ({
        id: c._id.toString(),
        name: c.name,
        industry: c.industry,
        type: c.type,
        ownerId: c.ownerId ? c.ownerId.toString() : null,
      }));
    baseResponse.lists.highValueCompanies = highValueCompanies.map((c) => ({
      id: c._id.toString(),
      name: c.name,
      industry: c.industry,
      tier: c.tier,
      annualRevenue: scope.canViewFinancial ? (c.annualRevenue ?? 0) : null,
      currency: c.currency || 'USD',
      ownerId: c.ownerId ? c.ownerId.toString() : null,
    }));
    baseResponse.lists.duplicateContactAlerts = dupContactEmails.map((d) => ({
      matchType: 'email' as const,
      matchValue: d._id,
      count: d.count,
      recordIds: d.ids.map((id) => id.toString()),
      names: d.names,
    }));
    baseResponse.lists.duplicateCompanyAlerts = dupCompanyDomains.map((d) => ({
      matchType: 'domain' as const,
      matchValue: d._id,
      count: d.count,
      recordIds: d.ids.map((id) => id.toString()),
      names: d.names,
    }));
    baseResponse.lists.executivePerformance = executivePerformance;
    baseResponse.lists.teamActivitySummary = {
      totalActivities: actByType.reduce((acc, r) => acc + r.count, 0),
      byType: actByType,
      byOutcome: actByOutcome,
    };

    if (requestedOwner) {
      const targetStr = requestedOwner.toString();
      const targetMeta = userDisplayMap.get(targetStr);
      baseResponse.drillDownContext = {
        targetUserId: targetStr,
        targetName: targetMeta?.name ?? `User ${targetStr.slice(-6)}`,
        targetEmail: targetMeta?.email ?? '',
        scopeMode,
        effectiveOwnerIdsCount: effectiveOwnerIds.length,
      };
    }

    return baseResponse;
  }

  private emptyResponse(scope: DataScope): ContactsCompaniesDashboardResponse {
    return {
      scopeLevel: scope.scopeLevel,
      roleView: this.resolveRoleView(scope),
      financialDataHidden: !scope.canViewFinancial,
      kpis: {
        totalContacts: 0,
        totalCompanies: 0,
        activeContacts: 0,
        inactiveContacts: 0,
        prospectiveCompanies: 0,
        activeCustomers: 0,
        totalDecisionMakers: 0,
        companiesWithoutContactsCount: 0,
        companiesWithoutPrimaryContactsCount: 0,
        contactsWithoutCompanyCount: 0,
        upcomingFollowUpsCount: 0,
        overdueFollowUpsCount: 0,
      },
      charts: {
        contactsByStatus: [],
        companiesByIndustry: [],
        companiesByType: [],
        monthlyContactCreation: this.normalizeMonthlySeries([], 6),
        monthlyCompanyCreation: this.normalizeMonthlySeries([], 6),
        decisionRoleDistribution: [],
      },
      lists: {
        recentContacts: [],
        recentlyAddedCompanies: [],
        recentActivities: [],
        upcomingFollowUps: [],
        overdueFollowUps: [],
        companiesWithoutContacts: [],
        contactsWithoutCompany: [],
      },
    };
  }
}
