import { ForbiddenException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Response } from 'express';
import { SalesDashboardAnalyticsService } from '../services/sales-dashboard-analytics.service';
import { ProductAnalyticsService } from '../services/product-analytics.service';
import { ContactCompanyAnalyticsService } from '../services/contact-company-analytics.service';
import { DataScopeService } from '../services/data-scope.service';
import { DashboardController } from '../dashboard.controller';
import { DashboardService } from '../dashboard.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AuditAction } from '../../audit-logs/constants/audit-log.constant';
import { Deal } from '../../deals/schemas/deal.schema';
import { DealStage } from '../../deals/constants/deal-stage.constant';
import { DealStatus } from '../../deals/constants/deal-status.constant';
import { Quotation } from '../../quotations/schemas/quotation.schema';
import { Task } from '../../tasks/schemas/task.schema';
import { CrmActivity } from '../../../common/schemas/crm-activity.schema';
import { SalesQuota } from '../schemas/sales-quota.schema';
import { User } from '../../users/schemas/user.schema';
import { Employee } from '../../employees/schemas/employee.schema';
import { Role } from '../../roles/schemas/role.schema';
import { Product } from '../../products/schemas/product.schema';
import { ProductCategory } from '../../products/schemas/product-category.schema';
import { DiscountApproval } from '../../products/schemas/discount-approval.schema';
import { Permission } from '../../permissions/schemas/permission.schema';
import { Company } from '../../companies/schemas/company.schema';
import { Contact } from '../../contacts/schemas/contact.schema';
import { Lead } from '../../leads/schemas/lead.schema';
import { SystemRole } from '../../roles/constants/role.constant';
import { DataScope } from '../types/data-scope.types';
import type { AuthenticatedRequest } from '../../auth/types/auth-request.type';

const makeFindChain = (rows: unknown[]) => ({
  select: jest.fn().mockReturnThis(),
  sort: jest.fn().mockReturnThis(),
  limit: jest.fn().mockReturnThis(),
  lean: jest.fn().mockReturnThis(),
  exec: jest.fn().mockResolvedValue(rows),
});

describe('Phase 3 & 4 — Hierarchy Drill-Down, BUSINESS_HEAD View, Multi-Currency & Audit Trail', () => {
  const bhUserId = new Types.ObjectId();
  const sh1UserId = new Types.ObjectId();
  const sh2UserId = new Types.ObjectId();
  const mgr1UserId = new Types.ObjectId();
  const exec1UserId = new Types.ObjectId();
  const exec2UserId = new Types.ObjectId();

  const bhEmpId = new Types.ObjectId();
  const sh1EmpId = new Types.ObjectId();
  const mgr1EmpId = new Types.ObjectId();
  const exec1EmpId = new Types.ObjectId();

  const bhRoleId = new Types.ObjectId();
  const shRoleId = new Types.ObjectId();
  const mgrRoleId = new Types.ObjectId();
  const execRoleId = new Types.ObjectId();

  const bhScope: DataScope = {
    callerUserId: bhUserId,
    scopeLevel: 'SALES_ORGANIZATION',
    ownerIds: [bhUserId, sh1UserId, mgr1UserId, exec1UserId],
    canViewFinancial: true,
    canAccessHRData: false,
  };

  describe('SalesDashboardAnalyticsService', () => {
    let service: SalesDashboardAnalyticsService;
    let mockDealModel: { find: jest.Mock; countDocuments: jest.Mock };
    let mockQuotaModel: { find: jest.Mock };
    let mockUserModel: { find: jest.Mock };
    let mockEmployeeModel: { find: jest.Mock };
    let mockRoleModel: { find: jest.Mock };
    let mockDataScopeService: { resolveAuthorizedSubtreeForTarget: jest.Mock };

    beforeEach(async () => {
      jest.resetAllMocks();

      mockDealModel = {
        find: jest.fn(),
        countDocuments: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(0),
        }),
      };
      mockQuotaModel = { find: jest.fn() };
      mockUserModel = { find: jest.fn() };
      mockEmployeeModel = { find: jest.fn() };
      mockRoleModel = {
        find: jest.fn().mockReturnValue(
          makeFindChain([
            { _id: bhRoleId, key: SystemRole.BUSINESS_HEAD },
            { _id: shRoleId, key: SystemRole.SALES_HEAD },
            { _id: mgrRoleId, key: SystemRole.SALES_MANAGER },
            { _id: execRoleId, key: SystemRole.SALES_EXECUTIVE },
          ]),
        ),
      };
      mockDataScopeService = {
        resolveAuthorizedSubtreeForTarget: jest.fn(),
      };

      const module: TestingModule = await Test.createTestingModule({
        providers: [
          SalesDashboardAnalyticsService,
          { provide: getModelToken(Deal.name), useValue: mockDealModel },
          {
            provide: getModelToken(Quotation.name),
            useValue: { find: jest.fn().mockReturnValue(makeFindChain([])) },
          },
          {
            provide: getModelToken(Task.name),
            useValue: {
              countDocuments: jest
                .fn()
                .mockReturnValue({ exec: jest.fn().mockResolvedValue(0) }),
            },
          },
          {
            provide: getModelToken(CrmActivity.name),
            useValue: {
              find: jest.fn().mockReturnValue(makeFindChain([])),
              aggregate: jest
                .fn()
                .mockReturnValue({ exec: jest.fn().mockResolvedValue([]) }),
            },
          },
          { provide: getModelToken(SalesQuota.name), useValue: mockQuotaModel },
          { provide: getModelToken(User.name), useValue: mockUserModel },
          {
            provide: getModelToken(Employee.name),
            useValue: mockEmployeeModel,
          },
          { provide: getModelToken(Role.name), useValue: mockRoleModel },
          { provide: DataScopeService, useValue: mockDataScopeService },
        ],
      }).compile();

      service = module.get(SalesDashboardAnalyticsService);
    });

    it('renders BUSINESS_HEAD roleView, separates multi-currency totals, prefers monthly quota over annual without double counting, and resolves SUBTREE drill-down', async () => {
      mockDataScopeService.resolveAuthorizedSubtreeForTarget.mockResolvedValue([
        sh1UserId,
        mgr1UserId,
        exec1UserId,
      ]);

      mockDealModel.find.mockReturnValue(
        makeFindChain([
          {
            _id: new Types.ObjectId(),
            title: 'INR Deal Won',
            stage: DealStage.CLOSED_WON,
            status: DealStatus.WON,
            amount: 100000,
            currency: 'INR',
            probability: 100,
            ownerId: exec1UserId,
            createdAt: new Date('2026-12-01'),
            actualCloseDate: new Date('2026-12-05'),
          },
          {
            _id: new Types.ObjectId(),
            title: 'USD Secondary Deal',
            stage: DealStage.CLOSED_WON,
            status: DealStatus.WON,
            amount: 5000,
            currency: 'USD',
            probability: 100,
            ownerId: mgr1UserId,
            createdAt: new Date('2026-12-02'),
            actualCloseDate: new Date('2026-12-06'),
          },
        ]),
      );

      const currentMonth = new Date().getUTCMonth() + 1;
      // Contains BOTH monthly AND annual INR quotas plus a USD quota — must ONLY use monthly INR without summing!
      mockQuotaModel.find.mockReturnValue(
        makeFindChain([
          {
            userId: exec1UserId,
            quotaAmount: 200000,
            currency: 'INR',
            month: currentMonth,
          },
          {
            userId: exec1UserId,
            quotaAmount: 2400000,
            currency: 'INR',
            month: null,
          },
          {
            userId: exec1UserId,
            quotaAmount: 9999,
            currency: 'USD',
            month: currentMonth,
          },
        ]),
      );

      mockUserModel.find.mockReturnValue(
        makeFindChain([
          { _id: bhUserId, email: 'bh@corp.com', roleIds: [bhRoleId] },
          { _id: sh1UserId, email: 'sh1@corp.com', roleIds: [shRoleId] },
          { _id: mgr1UserId, email: 'mgr1@corp.com', roleIds: [mgrRoleId] },
          { _id: exec1UserId, email: 'exec1@corp.com', roleIds: [execRoleId] },
        ]),
      );

      mockEmployeeModel.find.mockReturnValue(
        makeFindChain([
          {
            _id: bhEmpId,
            userId: bhUserId,
            firstName: 'Chief',
            lastName: 'BH',
            reportingManagerId: null,
          },
          {
            _id: sh1EmpId,
            userId: sh1UserId,
            firstName: 'West',
            lastName: 'Head',
            reportingManagerId: bhEmpId,
          },
          {
            _id: mgr1EmpId,
            userId: mgr1UserId,
            firstName: 'Area',
            lastName: 'Mgr',
            reportingManagerId: sh1EmpId,
          },
          {
            _id: exec1EmpId,
            userId: exec1UserId,
            firstName: 'Top',
            lastName: 'Exec',
            reportingManagerId: mgr1EmpId,
          },
        ]),
      );

      const resDefault = await service.getSalesDashboard(bhScope, {
        period: 'month',
        ownerId: sh1UserId.toString(),
        scopeMode: 'SUBTREE',
      });

      expect(resDefault.roleView).toBe('BUSINESS_HEAD');
      expect(resDefault.period.currency).toBe('USD');
      // Default currency (USD) KPI does not mix INR 100000 into USD 5000!
      expect(resDefault.kpis.closedWonRevenue).toBe(5000);
      expect(resDefault.currencyBreakdown).toHaveLength(2);

      const res = await service.getSalesDashboard(bhScope, {
        period: 'month',
        currency: 'INR',
        ownerId: sh1UserId.toString(),
        scopeMode: 'SUBTREE',
      });

      expect(res.roleView).toBe('BUSINESS_HEAD');
      expect(res.period.currency).toBe('INR');
      expect(res.kpis.closedWonRevenue).toBe(100000);
      expect(res.kpis.wonDeals).toBe(1);
      // Monthly quota preferred over annual -> 200000 (50% attainment), not 2600000!
      expect(res.kpis.quotaTarget).toBe(200000);
      expect(res.kpis.quotaAttainmentPercent).toBe(50);

      // Drill-down context includes complete upward path
      expect(res.drillDownContext).toMatchObject({
        targetUserId: sh1UserId.toString(),
        scopeMode: 'SUBTREE',
        effectiveOwnerIdsCount: 3,
      });
      expect(res.drillDownContext?.hierarchyPath.map((n) => n.userId)).toEqual([
        bhUserId.toString(),
        sh1UserId.toString(),
      ]);

      expect(res.salesHeadComparison).toHaveLength(1);
      expect(res.salesHeadComparison?.[0]).toMatchObject({
        salesHeadId: sh1UserId.toString(),
        managersCount: 1,
        teamSize: 3,
        closedWonRevenue: 100000,
      });
    });

    it('blocks drilling into peer Sales Head outside authorized scope', async () => {
      const peerScope: DataScope = {
        callerUserId: sh1UserId,
        scopeLevel: 'SALES_DEPARTMENT',
        ownerIds: [sh1UserId, mgr1UserId, exec1UserId],
        canViewFinancial: true,
        canAccessHRData: false,
      };

      await expect(
        service.getSalesDashboard(peerScope, {
          ownerId: sh2UserId.toString(),
          scopeMode: 'SUBTREE',
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('ProductAnalyticsService & ContactCompanyAnalyticsService Drill-Down Security', () => {
    it('ProductAnalyticsService rejects inactive/out-of-scope ownerId even under ORGANIZATION scope and supports BUSINESS_HEAD view', async () => {
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          ProductAnalyticsService,
          {
            provide: getModelToken(Product.name),
            useValue: { find: jest.fn().mockReturnValue(makeFindChain([])) },
          },
          {
            provide: getModelToken(ProductCategory.name),
            useValue: { find: jest.fn().mockReturnValue(makeFindChain([])) },
          },
          {
            provide: getModelToken(DiscountApproval.name),
            useValue: { find: jest.fn().mockReturnValue(makeFindChain([])) },
          },
          {
            provide: getModelToken(Deal.name),
            useValue: { find: jest.fn().mockReturnValue(makeFindChain([])) },
          },
          {
            provide: getModelToken(Quotation.name),
            useValue: { find: jest.fn().mockReturnValue(makeFindChain([])) },
          },
          {
            provide: getModelToken(User.name),
            useValue: { find: jest.fn().mockReturnValue(makeFindChain([])) },
          },
          {
            provide: getModelToken(Employee.name),
            useValue: { find: jest.fn().mockReturnValue(makeFindChain([])) },
          },
          {
            provide: getModelToken(Role.name),
            useValue: { find: jest.fn().mockReturnValue(makeFindChain([])) },
          },
          {
            provide: getModelToken(Permission.name),
            useValue: { find: jest.fn().mockReturnValue(makeFindChain([])) },
          },
          {
            provide: DataScopeService,
            useValue: {
              resolveAuthorizedSubtreeForTarget: jest
                .fn()
                .mockResolvedValue([sh1UserId, exec1UserId]),
            },
          },
        ],
      }).compile();

      const productAnalytics = module.get(ProductAnalyticsService);
      const orgScopeWithOnlyActiveUsers: DataScope = {
        callerUserId: bhUserId,
        scopeLevel: 'ORGANIZATION',
        ownerIds: [bhUserId, sh1UserId, exec1UserId],
        canViewFinancial: true,
        canAccessHRData: false,
      };

      await expect(
        productAnalytics.getProductsDashboard(
          orgScopeWithOnlyActiveUsers,
          { ownerId: exec2UserId.toString() },
          {
            canViewCost: true,
            canViewMargin: true,
            canViewFloorPrice: true,
            canApproveDiscount: true,
          },
        ),
      ).rejects.toThrow(ForbiddenException);

      const bhResult = await productAnalytics.getProductsDashboard(
        bhScope,
        { ownerId: sh1UserId.toString(), scopeMode: 'SUBTREE' },
        {
          canViewCost: false,
          canViewMargin: false,
          canViewFloorPrice: false,
          canApproveDiscount: true,
        },
      );
      expect(bhResult.roleView).toBe('BUSINESS_HEAD');
      expect(bhResult.drillDownContext?.effectiveOwnerIdsCount).toBe(2);
    });

    it('ContactCompanyAnalyticsService blocks unauthorized ownerId drill-down', async () => {
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          ContactCompanyAnalyticsService,
          { provide: getModelToken(Company.name), useValue: {} },
          { provide: getModelToken(Contact.name), useValue: {} },
          { provide: getModelToken(CrmActivity.name), useValue: {} },
          { provide: getModelToken(Task.name), useValue: {} },
          { provide: getModelToken(Lead.name), useValue: {} },
          { provide: getModelToken(User.name), useValue: {} },
          { provide: getModelToken(Employee.name), useValue: {} },
          { provide: getModelToken(Role.name), useValue: {} },
          {
            provide: DataScopeService,
            useValue: { resolveAuthorizedSubtreeForTarget: jest.fn() },
          },
        ],
      }).compile();

      const contactAnalytics = module.get(ContactCompanyAnalyticsService);
      await expect(
        contactAnalytics.getDashboard(bhScope, {
          ownerId: exec2UserId.toString(),
          scopeMode: 'SUBTREE',
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('DashboardController Audit Logging', () => {
    it('audits hierarchy drill-down, CSV export, and sales quota updates without blocking responses', async () => {
      const mockAuditLogsService = {
        createAuditLog: jest.fn().mockResolvedValue({}),
      };
      const mockDashboardService = {
        getSalesDashboard: jest
          .fn()
          .mockResolvedValue({ roleView: 'BUSINESS_HEAD' }),
        exportProductsDashboardCsv: jest.fn().mockResolvedValue(undefined),
        setQuota: jest.fn().mockResolvedValue({ quotaAmount: 500000 }),
      };

      const module: TestingModule = await Test.createTestingModule({
        controllers: [DashboardController],
        providers: [
          {
            provide: DataScopeService,
            useValue: {
              resolveCallerDataScope: jest.fn().mockResolvedValue(bhScope),
            },
          },
          { provide: DashboardService, useValue: mockDashboardService },
          {
            provide: ProductAnalyticsService,
            useValue: {
              resolveFieldPermissions: jest.fn().mockResolvedValue({
                canViewCost: false,
                canViewMargin: false,
                canViewFloorPrice: false,
                canApproveDiscount: false,
              }),
            },
          },
          { provide: AuditLogsService, useValue: mockAuditLogsService },
        ],
      }).compile();

      const controller = module.get(DashboardController);
      const req = {
        user: {
          userId: bhUserId,
          roleIds: [bhRoleId],
          sessionId: new Types.ObjectId(),
        },
        ip: '127.0.0.1',
        headers: { 'user-agent': 'jest' },
      } as unknown as AuthenticatedRequest;

      await controller.getSalesDashboard(
        { ownerId: sh1UserId.toString(), scopeMode: 'SUBTREE' },
        req,
      );
      const calls = mockAuditLogsService.createAuditLog.mock.calls as Array<
        [{ action: AuditAction; details: Record<string, unknown> }]
      >;
      expect(calls[0]?.[0]).toMatchObject({
        action: AuditAction.DASHBOARD_DRILLDOWN_ACCESSED,
        details: {
          view: 'sales-dashboard',
          targetUserId: sh1UserId.toString(),
        },
      });

      await controller.exportProductsDashboardCsv({}, req, {} as Response);
      expect(calls[1]?.[0]).toMatchObject({
        action: AuditAction.DASHBOARD_REPORT_EXPORTED,
        details: {
          exportType: 'products-dashboard-csv',
        },
      });

      await controller.setQuota(
        {
          userId: exec1UserId.toString(),
          year: 2026,
          quotaAmount: 500000,
          currency: 'INR',
        },
        req,
      );
      expect(calls[2]?.[0]).toMatchObject({
        action: AuditAction.SALES_QUOTA_UPDATED,
        details: {
          targetUserId: exec1UserId.toString(),
          quotaAmount: 500000,
        },
      });
    });
  });
});
