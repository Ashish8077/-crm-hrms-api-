import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import * as fs from 'fs';
import * as path from 'path';
import { Connection, Model, Types } from 'mongoose';
import { AppModule } from '../../app.module';
import {
  Deal,
  DealDocumentType,
} from '../../modules/deals/schemas/deal.schema';
import { DealStage } from '../../modules/deals/constants/deal-stage.constant';
import { DealStatus } from '../../modules/deals/constants/deal-status.constant';
import {
  DEFAULT_STAGE_FORECAST_MAP,
  DealApprovalStatus,
  ForecastCategory,
} from '../../modules/deals/constants/deal.constant';
import {
  Quotation,
  QuotationDocument,
} from '../../modules/quotations/schemas/quotation.schema';
import { QuotationStatus } from '../../modules/quotations/constants/quotation-status.constant';
import {
  Contact,
  ContactDocumentType,
} from '../../modules/contacts/schemas/contact.schema';
import { User, UserDocument } from '../../modules/users/schemas/user.schema';
import {
  Employee,
  EmployeeDocument,
} from '../../modules/employees/schemas/employee.schema';
import { Role, RoleDocument } from '../../modules/roles/schemas/role.schema';
import {
  SalesQuota,
  SalesQuotaDocument,
} from '../../modules/dashboard/schemas/sales-quota.schema';

export interface DealConsistencyDiagnosticReport {
  mode: 'DRY_RUN' | 'APPLIED';
  executedAt: string;
  totals: {
    activeDeals: number;
    softDeletedDeals: number;
    dealLinkedQuotations: number;
    acceptedDealLinkedQuotations: number;
    activeUsers: number;
    activeSalesQuotas: number;
  };
  anomalies: {
    closedStageStatusMismatch: Array<{
      dealId: string;
      title: string;
      stage: string;
      status: string;
      probability: number;
      actualCloseDate: Date | null;
      suggestedStatus: string;
    }>;
    acceptedQuotationWithOpenDeal: Array<{
      quotationId: string;
      quoteNumber: string;
      acceptedAt: Date | null;
      dealId: string;
      dealStage: string;
      dealStatus: string;
    }>;
    missingForecastCategory: string[];
    missingStageHistory: string[];
    contactCompanyMismatch: Array<{
      dealId: string;
      dealCompanyId: string | null;
      contactId: string;
      contactCompanyId: string | null;
    }>;
    highValuePendingOrUnsetApproval: Array<{
      dealId: string;
      title: string;
      amount: number;
      approvalStatus: string;
    }>;
    hierarchyAndRoleFindings: Array<{
      userId: string;
      email: string;
      issue: string;
      details: string;
    }>;
    orphanOrZeroRoleUsers: Array<{
      userId: string;
      email: string;
      roleCount: number;
    }>;
    orphanSalesQuotas: Array<{
      quotaId: string;
      userId: string;
      year: number;
      quotaAmount: number;
    }>;
  };
  appliedRepairs: {
    backupFile: string | null;
    dealsUpdatedCount: number;
    repairedDealIds: string[];
  };
}

export class AuditAndRepairDealsConsistencyMigration {
  private readonly logger = new Logger(
    AuditAndRepairDealsConsistencyMigration.name,
  );

  constructor(
    private readonly connection: Connection,
    private readonly dealModel: Model<DealDocumentType>,
    private readonly quotationModel: Model<QuotationDocument>,
    private readonly contactModel: Model<ContactDocumentType>,
    private readonly userModel: Model<UserDocument>,
    private readonly employeeModel: Model<EmployeeDocument>,
    private readonly roleModel: Model<RoleDocument>,
    private readonly salesQuotaModel: Model<SalesQuotaDocument>,
  ) {}

  async run(
    options: { apply?: boolean } = {},
  ): Promise<DealConsistencyDiagnosticReport> {
    const apply = Boolean(options.apply);
    const mode = apply ? 'APPLIED' : 'DRY_RUN';
    this.logger.log(
      `Running Deals & Sales Consistency Audit (mode=${mode})...`,
    );

    const [
      allActiveDeals,
      softDeletedDealsCount,
      dealLinkedQuotes,
      contacts,
      users,
      employees,
      roles,
      quotas,
    ] = await Promise.all([
      this.dealModel.find({ deletedAt: null }).lean().exec(),
      this.dealModel.countDocuments({ deletedAt: { $ne: null } }).exec(),
      this.quotationModel
        .find({ deletedAt: null, dealId: { $ne: null } })
        .select('_id quoteNumber dealId status acceptedAt updatedAt ownerId')
        .lean()
        .exec(),
      this.contactModel
        .find({ deletedAt: null })
        .select('_id companyId')
        .lean()
        .exec(),
      this.userModel
        .find({ deletedAt: null })
        .select('_id email roleIds status')
        .lean()
        .exec(),
      this.employeeModel
        .find({ deletedAt: null })
        .select(
          '_id userId employeeCode firstName lastName reportingManagerId departmentId',
        )
        .lean()
        .exec(),
      this.roleModel.find({}).select('_id key name isActive').lean().exec(),
      this.salesQuotaModel.find({ deletedAt: null }).lean().exec(),
    ]);

    const roleById = new Map(roles.map((r) => [r._id.toString(), r]));
    const contactCompanyMap = new Map(
      contacts.map((c) => [
        c._id.toString(),
        c.companyId ? c.companyId.toString() : null,
      ]),
    );
    const dealById = new Map(allActiveDeals.map((d) => [d._id.toString(), d]));
    const userById = new Map(users.map((u) => [u._id.toString(), u]));
    const empByUserId = new Map(
      employees.filter((e) => e.userId).map((e) => [e.userId!.toString(), e]),
    );

    const closedStageStatusMismatch: DealConsistencyDiagnosticReport['anomalies']['closedStageStatusMismatch'] =
      [];
    const missingForecastCategory: string[] = [];
    const missingStageHistory: string[] = [];
    const contactCompanyMismatch: DealConsistencyDiagnosticReport['anomalies']['contactCompanyMismatch'] =
      [];
    const highValuePendingOrUnsetApproval: DealConsistencyDiagnosticReport['anomalies']['highValuePendingOrUnsetApproval'] =
      [];

    for (const deal of allActiveDeals) {
      const idStr = deal._id.toString();
      if (
        deal.stage === DealStage.CLOSED_WON &&
        deal.status !== DealStatus.WON
      ) {
        closedStageStatusMismatch.push({
          dealId: idStr,
          title: deal.title,
          stage: deal.stage,
          status: deal.status,
          probability: deal.probability,
          actualCloseDate: deal.actualCloseDate ?? null,
          suggestedStatus: DealStatus.WON,
        });
      } else if (
        deal.stage === DealStage.CLOSED_LOST &&
        deal.status !== DealStatus.LOST
      ) {
        closedStageStatusMismatch.push({
          dealId: idStr,
          title: deal.title,
          stage: deal.stage,
          status: deal.status,
          probability: deal.probability,
          actualCloseDate: deal.actualCloseDate ?? null,
          suggestedStatus: DealStatus.LOST,
        });
      }

      if (!deal.forecastCategory) {
        missingForecastCategory.push(idStr);
      }
      if (!Array.isArray(deal.stageHistory) || deal.stageHistory.length === 0) {
        missingStageHistory.push(idStr);
      }
      if (deal.contactId && deal.companyId) {
        const contactCoId =
          contactCompanyMap.get(deal.contactId.toString()) ?? null;
        if (contactCoId && contactCoId !== deal.companyId.toString()) {
          contactCompanyMismatch.push({
            dealId: idStr,
            dealCompanyId: deal.companyId.toString(),
            contactId: deal.contactId.toString(),
            contactCompanyId: contactCoId,
          });
        }
      }
      if (
        (deal.amount || 0) >= 100000 &&
        (!deal.approvalStatus ||
          deal.approvalStatus === DealApprovalStatus.NOT_REQUIRED)
      ) {
        highValuePendingOrUnsetApproval.push({
          dealId: idStr,
          title: deal.title,
          amount: deal.amount,
          approvalStatus: deal.approvalStatus || 'UNSET',
        });
      }
    }

    const acceptedQuotes = dealLinkedQuotes.filter(
      (q) => q.status === QuotationStatus.ACCEPTED,
    );
    const acceptedQuotationWithOpenDeal: DealConsistencyDiagnosticReport['anomalies']['acceptedQuotationWithOpenDeal'] =
      [];
    for (const q of acceptedQuotes) {
      if (!q.dealId) continue;
      const linkedDeal = dealById.get(q.dealId.toString());
      if (linkedDeal && linkedDeal.status !== DealStatus.WON) {
        acceptedQuotationWithOpenDeal.push({
          quotationId: q._id.toString(),
          quoteNumber: q.quoteNumber,
          acceptedAt: q.acceptedAt ?? null,
          dealId: linkedDeal._id.toString(),
          dealStage: linkedDeal.stage,
          dealStatus: linkedDeal.status,
        });
      }
    }

    const hierarchyAndRoleFindings: DealConsistencyDiagnosticReport['anomalies']['hierarchyAndRoleFindings'] =
      [];
    const orphanOrZeroRoleUsers: DealConsistencyDiagnosticReport['anomalies']['orphanOrZeroRoleUsers'] =
      [];

    for (const u of users) {
      const uid = u._id.toString();
      const roleKeys = (u.roleIds || [])
        .map((rid) => roleById.get(rid.toString())?.key)
        .filter((k): k is string => Boolean(k));
      const missingRoleRefs = (u.roleIds || []).filter(
        (rid) => !roleById.has(rid.toString()),
      );

      if ((u.roleIds || []).length === 0 || missingRoleRefs.length > 0) {
        orphanOrZeroRoleUsers.push({
          userId: uid,
          email: u.email,
          roleCount: (u.roleIds || []).length,
        });
      }

      const emp = empByUserId.get(uid);
      if (
        roleKeys.includes('sales-manager') &&
        emp &&
        !emp.reportingManagerId
      ) {
        hierarchyAndRoleFindings.push({
          userId: uid,
          email: u.email,
          issue: 'SALES_MANAGER_WITHOUT_REPORTING_MANAGER',
          details: `Employee ${emp.employeeCode} has sales-manager role with reportingManagerId=null`,
        });
      }
      if (
        roleKeys.includes('sales-executive') &&
        emp &&
        !emp.reportingManagerId
      ) {
        hierarchyAndRoleFindings.push({
          userId: uid,
          email: u.email,
          issue: 'SALES_EXECUTIVE_WITHOUT_MANAGER',
          details: `Employee ${emp.employeeCode} has sales-executive role with reportingManagerId=null`,
        });
      }
    }

    const orphanSalesQuotas: DealConsistencyDiagnosticReport['anomalies']['orphanSalesQuotas'] =
      [];
    for (const q of quotas) {
      const targetUser = userById.get(q.userId.toString());
      if (!targetUser || !targetUser.roleIds?.length) {
        orphanSalesQuotas.push({
          quotaId: q._id.toString(),
          userId: q.userId.toString(),
          year: q.year,
          quotaAmount: q.quotaAmount,
        });
      }
    }

    let backupFile: string | null = null;
    const repairedDealIds: string[] = [];

    if (apply) {
      const dealsToRepair = allActiveDeals.filter((d) => {
        const mismatch =
          (d.stage === DealStage.CLOSED_WON && d.status !== DealStatus.WON) ||
          (d.stage === DealStage.CLOSED_LOST && d.status !== DealStatus.LOST);
        const needsForecast = !d.forecastCategory;
        const needsHistory =
          !Array.isArray(d.stageHistory) || d.stageHistory.length === 0;
        const acceptedQuoteMismatch = acceptedQuotationWithOpenDeal.some(
          (item) => item.dealId === d._id.toString(),
        );
        return (
          mismatch || needsForecast || needsHistory || acceptedQuoteMismatch
        );
      });

      if (dealsToRepair.length > 0) {
        const backupDir = path.resolve(process.cwd(), 'logs');
        if (!fs.existsSync(backupDir)) {
          fs.mkdirSync(backupDir, { recursive: true });
        }
        backupFile = path.join(
          backupDir,
          `deals-consistency-backup-${Date.now()}.json`,
        );
        fs.writeFileSync(
          backupFile,
          JSON.stringify(dealsToRepair, null, 2),
          'utf8',
        );

        const session = await this.connection.startSession();
        try {
          await session.withTransaction(async (txSession) => {
            for (const deal of dealsToRepair) {
              const idStr = deal._id.toString();
              const linkedAcceptedQuote = acceptedQuotes.find(
                (q) => q.dealId && q.dealId.toString() === idStr,
              );
              const patch: Record<string, unknown> = {};

              if (deal.stage === DealStage.CLOSED_WON || linkedAcceptedQuote) {
                if (
                  deal.status !== DealStatus.WON ||
                  deal.stage !== DealStage.CLOSED_WON
                ) {
                  const closedAt =
                    deal.actualCloseDate ??
                    linkedAcceptedQuote?.acceptedAt ??
                    deal.updatedAt ??
                    new Date();
                  patch.stage = DealStage.CLOSED_WON;
                  patch.status = DealStatus.WON;
                  patch.probability = 100;
                  patch.actualCloseDate = closedAt;
                  patch.forecastCategory = ForecastCategory.CLOSED_WON;
                  if (linkedAcceptedQuote) {
                    patch.closingQuotationId = linkedAcceptedQuote._id;
                  }
                }
              } else if (
                deal.stage === DealStage.CLOSED_LOST &&
                deal.status !== DealStatus.LOST
              ) {
                patch.status = DealStatus.LOST;
                patch.probability = 0;
                patch.actualCloseDate =
                  deal.actualCloseDate ?? deal.updatedAt ?? new Date();
                patch.forecastCategory = ForecastCategory.CLOSED_LOST;
              }

              if (!deal.forecastCategory && !patch.forecastCategory) {
                patch.forecastCategory =
                  DEFAULT_STAGE_FORECAST_MAP[deal.stage] ??
                  ForecastCategory.PIPELINE;
              }

              if (
                !Array.isArray(deal.stageHistory) ||
                deal.stageHistory.length === 0
              ) {
                patch.stageHistory = [
                  {
                    _id: new Types.ObjectId(),
                    previousStage: null,
                    newStage: (patch.stage as DealStage) || deal.stage,
                    previousProbability: null,
                    newProbability:
                      typeof patch.probability === 'number'
                        ? patch.probability
                        : deal.probability,
                    changedBy: deal.updatedBy ?? deal.createdBy ?? deal.ownerId,
                    changedAt: deal.createdAt ?? new Date(),
                    reason:
                      'Backfilled initial stage history during consistency migration',
                  },
                ];
              }

              if (Object.keys(patch).length > 0) {
                await this.dealModel
                  .updateOne(
                    { _id: deal._id },
                    { $set: patch },
                    { session: txSession },
                  )
                  .exec();
                repairedDealIds.push(idStr);
              }
            }
          });
        } finally {
          await session.endSession();
        }
      }
    }

    return {
      mode,
      executedAt: new Date().toISOString(),
      totals: {
        activeDeals: allActiveDeals.length,
        softDeletedDeals: softDeletedDealsCount,
        dealLinkedQuotations: dealLinkedQuotes.length,
        acceptedDealLinkedQuotations: acceptedQuotes.length,
        activeUsers: users.length,
        activeSalesQuotas: quotas.length,
      },
      anomalies: {
        closedStageStatusMismatch,
        acceptedQuotationWithOpenDeal,
        missingForecastCategory,
        missingStageHistory,
        contactCompanyMismatch,
        highValuePendingOrUnsetApproval,
        hierarchyAndRoleFindings,
        orphanOrZeroRoleUsers,
        orphanSalesQuotas,
      },
      appliedRepairs: {
        backupFile,
        dealsUpdatedCount: repairedDealIds.length,
        repairedDealIds,
      },
    };
  }
}

async function bootstrap() {
  const logger = new Logger('DealsConsistencyMigrationRunner');
  const apply = process.argv.includes('--apply');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });

  try {
    const migration = new AuditAndRepairDealsConsistencyMigration(
      app.get<Connection>(getConnectionToken()),
      app.get<Model<DealDocumentType>>(getModelToken(Deal.name)),
      app.get<Model<QuotationDocument>>(getModelToken(Quotation.name)),
      app.get<Model<ContactDocumentType>>(getModelToken(Contact.name)),
      app.get<Model<UserDocument>>(getModelToken(User.name)),
      app.get<Model<EmployeeDocument>>(getModelToken(Employee.name)),
      app.get<Model<RoleDocument>>(getModelToken(Role.name)),
      app.get<Model<SalesQuotaDocument>>(getModelToken(SalesQuota.name)),
    );
    const report = await migration.run({ apply });
    console.log(JSON.stringify(report, null, 2));
    await app.close();
    process.exit(0);
  } catch (error) {
    logger.error('Deals consistency audit failed', error);
    await app.close();
    process.exit(1);
  }
}

if (require.main === module) {
  bootstrap().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
