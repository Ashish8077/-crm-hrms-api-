import { ExecutionContext, VERSION_NEUTRAL } from '@nestjs/common';
import { validateAndNormalizeTestMongoUri } from '../../payroll-periods/testing/payroll-attendance-real-db.factory';
import { PATH_METADATA, VERSION_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Types } from 'mongoose';
import { DealsController } from '../../deals/deals.controller';
import { TasksController } from '../../tasks/tasks.controller';
import { ActivitiesController } from '../../activities/activities.controller';
import { ProductsController } from '../../products/products.controller';
import { QuotationsController } from '../../quotations/quotations.controller';
import { SalesOrdersController } from '../../quotations/sales-orders.controller';
import { RolesService } from '../../roles/roles.service';
import { RoleRepository } from '../../roles/repositories/role.repository';
import { PermissionRepository } from '../../permissions/repositories/permission.repository';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { DASHBOARD_DEALS_EPOCH_KEY } from '../constants/dashboard-cache.constant';
import { HrmsAccessGuard } from '../../employees/guards/hrms-access.guard';
import { EmployeeRepository } from '../../employees/repositories/employee.repository';
import { EmploymentStatus } from '../../employees/constants/employee.constant';
import { DataScopeService } from '../services/data-scope.service';
import { SystemRole } from '../../roles/constants/role.constant';

describe('CRM Production Hardening — Versioning Compatibility, Epoch Invalidation & Role Boundaries', () => {
  it('Phase 4A: exposes dual VERSION_NEUTRAL + v1 routes across Deals, Tasks, Activities, Products, Quotes, and Sales Orders', () => {
    const controllers: Array<{ ctrl: object; expectedPath: string }> = [
      { ctrl: DealsController, expectedPath: 'deals' },
      { ctrl: TasksController, expectedPath: 'tasks' },
      { ctrl: ActivitiesController, expectedPath: 'activities' },
      { ctrl: ProductsController, expectedPath: 'products' },
      { ctrl: QuotationsController, expectedPath: 'quotes' },
      { ctrl: SalesOrdersController, expectedPath: 'sales-orders' },
    ];

    for (const { ctrl, expectedPath } of controllers) {
      expect(Reflect.getMetadata(PATH_METADATA, ctrl)).toBe(expectedPath);
      expect(Reflect.getMetadata(VERSION_METADATA, ctrl)).toEqual([
        VERSION_NEUTRAL,
        '1',
      ]);
    }
  });

  it('Phase 2E: RolesService mutations bump DASHBOARD_DEALS_EPOCH_KEY safely', async () => {
    const customRoleId = new Types.ObjectId();
    const actorId = new Types.ObjectId();
    const superAdminRoleId = new Types.ObjectId();
    const roleDoc = {
      _id: customRoleId,
      key: 'custom-sales-auditor',
      name: 'Custom Sales Auditor',
      isSystemRole: false,
      isActive: true,
      permissionIds: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const roleRepo = {
      findById: jest.fn().mockResolvedValue(roleDoc),
      findActiveByIds: jest.fn().mockResolvedValue([
        {
          _id: superAdminRoleId,
          key: SystemRole.SUPER_ADMIN,
          isActive: true,
          permissionIds: [],
        },
      ]),
      updateStatus: jest
        .fn()
        .mockResolvedValue({ ...roleDoc, isActive: false }),
    } as unknown as RoleRepository;
    const permRepo = {} as PermissionRepository;
    const auditLogs = {
      createAuditLog: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditLogsService;
    const connection = {
      transaction: jest
        .fn()
        .mockImplementation((cb: (s: unknown) => Promise<unknown>) => cb({})),
    };
    const redisIncr = jest.fn().mockResolvedValue(2);

    const rolesService = new RolesService(
      roleRepo,
      permRepo,
      auditLogs,
      connection as never,
      undefined,
      { incr: redisIncr } as never,
    );

    await rolesService.updateStatus(
      customRoleId,
      { isActive: false },
      actorId,
      {
        ipAddress: '127.0.0.1',
        userAgent: 'Jest',
        actorRoleIds: [superAdminRoleId],
      },
    );

    expect(redisIncr).toHaveBeenCalledWith(DASHBOARD_DEALS_EPOCH_KEY);
  });

  it('Phase 6: preserves HRMS vs CRM boundaries across offboarded employees and CRM-only sales roles', async () => {
    const reflector = {
      getAllAndOverride: jest.fn(),
    } as unknown as Reflector;
    const findByUserId = jest.fn();
    const employeeRepo = {
      findByUserId,
      findSoftDeletedByUserId: jest.fn().mockResolvedValue(null),
    } as unknown as EmployeeRepository;

    const guard = new HrmsAccessGuard(reflector, employeeRepo);
    const makeCtx = (userId: Types.ObjectId) =>
      ({
        getHandler: jest.fn(),
        getClass: jest.fn(),
        switchToHttp: () => ({
          getRequest: () => ({ user: { userId, roleIds: [] } }),
        }),
      }) as unknown as ExecutionContext;

    const crmUserId = new Types.ObjectId();
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValueOnce(['deals.view', 'quotations.view'])
      .mockReturnValueOnce(undefined);
    expect(await guard.canActivate(makeCtx(crmUserId))).toBe(true);
    expect(findByUserId).not.toHaveBeenCalled();

    const resignedUserId = new Types.ObjectId();
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValueOnce(['attendance.view'])
      .mockReturnValueOnce(undefined);
    findByUserId.mockResolvedValueOnce({
      _id: new Types.ObjectId(),
      userId: resignedUserId,
      employmentStatus: EmploymentStatus.RESIGNED,
    });
    await expect(guard.canActivate(makeCtx(resignedUserId))).rejects.toThrow();
  });

  it('Phase 6: enforces distinct DataScope boundaries between Business Head and Super Admin', async () => {
    const makeQuery = <T>(rows: T) => ({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(rows),
        }),
      }),
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(rows),
      }),
    });
    const superAdminId = new Types.ObjectId();
    const superRoleId = new Types.ObjectId();
    const bhId = new Types.ObjectId();
    const bhRoleId = new Types.ObjectId();

    const roleFind = jest
      .fn()
      .mockReturnValueOnce(
        makeQuery([{ _id: superRoleId, key: SystemRole.SUPER_ADMIN }]),
      )
      .mockReturnValueOnce(
        makeQuery([{ _id: bhRoleId, key: SystemRole.BUSINESS_HEAD }]),
      );
    const userFind = jest
      .fn()
      .mockReturnValueOnce(makeQuery([{ _id: superAdminId }]))
      .mockReturnValueOnce(makeQuery([{ _id: bhId }]));
    const empFindOne = jest.fn().mockReturnValue(makeQuery(null));
    const empFind = jest.fn().mockReturnValue(makeQuery([]));

    const scopeService = new DataScopeService(
      { find: roleFind } as never,
      { find: userFind } as never,
      { findOne: empFindOne, find: empFind } as never,
      { find: jest.fn().mockReturnValue(makeQuery([])) } as never,
    );

    const saScope = await scopeService.resolveCallerDataScope({
      userId: superAdminId,
      roleIds: [superRoleId],
      sessionId: new Types.ObjectId(),
    });
    const bhScope = await scopeService.resolveCallerDataScope({
      userId: bhId,
      roleIds: [bhRoleId],
      sessionId: new Types.ObjectId(),
    });

    expect(saScope.scopeLevel).toBe('ORGANIZATION');
    expect(bhScope.scopeLevel).toBe('SALES_ORGANIZATION');
  });

  it('Phase 6: verifies 6-role DataScope isolation across Sales Head 1/2, Sales Manager, Sales Executive, and Employee', async () => {
    const makeQuery = <T>(rows: T) => ({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest.fn().mockResolvedValue(rows),
        }),
      }),
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(rows),
      }),
    });

    const sh1Id = new Types.ObjectId();
    const sh2Id = new Types.ObjectId();
    const mgrId = new Types.ObjectId();
    const execId = new Types.ObjectId();
    const empUserId = new Types.ObjectId();

    const shRoleId = new Types.ObjectId();
    const mgrRoleId = new Types.ObjectId();
    const execRoleId = new Types.ObjectId();
    const empRoleId = new Types.ObjectId();

    const sh1EmpId = new Types.ObjectId();
    const mgrEmpId = new Types.ObjectId();

    const roleFind = jest
      .fn()
      .mockReturnValueOnce(
        makeQuery([{ _id: shRoleId, key: SystemRole.SALES_HEAD }]),
      )
      .mockReturnValueOnce(
        makeQuery([{ _id: mgrRoleId, key: SystemRole.SALES_MANAGER }]),
      )
      .mockReturnValueOnce(
        makeQuery([{ _id: execRoleId, key: SystemRole.SALES_EXECUTIVE }]),
      )
      .mockReturnValueOnce(
        makeQuery([{ _id: empRoleId, key: SystemRole.EMPLOYEE }]),
      );

    const userFind = jest
      .fn()
      .mockReturnValueOnce(makeQuery([{ _id: sh1Id }]))
      .mockReturnValueOnce(
        makeQuery([{ _id: sh1Id }, { _id: mgrId }, { _id: execId }]),
      )
      .mockReturnValueOnce(makeQuery([{ _id: mgrId }]))
      .mockReturnValueOnce(makeQuery([{ _id: mgrId }, { _id: execId }]))
      .mockReturnValueOnce(makeQuery([{ _id: execId }]))
      .mockReturnValueOnce(makeQuery([{ _id: empUserId }]));

    const empFindOne = jest
      .fn()
      .mockReturnValueOnce(makeQuery({ _id: sh1EmpId }))
      .mockReturnValueOnce(makeQuery({ _id: mgrEmpId }));

    const empFind = jest
      .fn()
      .mockReturnValueOnce(makeQuery([{ _id: mgrEmpId, userId: mgrId }]))
      .mockReturnValueOnce(
        makeQuery([{ _id: new Types.ObjectId(), userId: execId }]),
      )
      .mockReturnValueOnce(makeQuery([]))
      .mockReturnValueOnce(
        makeQuery([{ _id: new Types.ObjectId(), userId: execId }]),
      )
      .mockReturnValueOnce(makeQuery([]));

    const scopeService = new DataScopeService(
      { find: roleFind } as never,
      { find: userFind } as never,
      { findOne: empFindOne, find: empFind } as never,
      { find: jest.fn().mockReturnValue(makeQuery([])) } as never,
    );

    const sh1Scope = await scopeService.resolveCallerDataScope({
      userId: sh1Id,
      roleIds: [shRoleId],
      sessionId: new Types.ObjectId(),
    });
    expect(sh1Scope.scopeLevel).toBe('SALES_DEPARTMENT');
    expect(sh1Scope.ownerIds.map((id) => id.toString())).toEqual([
      sh1Id.toString(),
      mgrId.toString(),
      execId.toString(),
    ]);
    expect(sh1Scope.ownerIds.map((id) => id.toString())).not.toContain(
      sh2Id.toString(),
    );

    const mgrScope = await scopeService.resolveCallerDataScope({
      userId: mgrId,
      roleIds: [mgrRoleId],
      sessionId: new Types.ObjectId(),
    });
    expect(mgrScope.scopeLevel).toBe('TEAM');
    expect(mgrScope.ownerIds.map((id) => id.toString())).toEqual([
      mgrId.toString(),
      execId.toString(),
    ]);

    const execScope = await scopeService.resolveCallerDataScope({
      userId: execId,
      roleIds: [execRoleId],
      sessionId: new Types.ObjectId(),
    });
    expect(execScope.scopeLevel).toBe('SELF');
    expect(execScope.ownerIds.map((id) => id.toString())).toEqual([
      execId.toString(),
    ]);

    const empScope = await scopeService.resolveCallerDataScope({
      userId: empUserId,
      roleIds: [empRoleId],
      sessionId: new Types.ObjectId(),
    });
    expect(empScope.scopeLevel).toBe('SELF');
    expect(empScope.canViewFinancial).toBe(false);
    expect(empScope.ownerIds.map((id) => id.toString())).toEqual([
      empUserId.toString(),
    ]);
  });

  it('Section 4A: validateAndNormalizeTestMongoUri normalizes double-slash crm_hrms_test path while rejecting non-test databases', () => {
    const normalized = validateAndNormalizeTestMongoUri(
      'mongodb+srv://testuser:testpass@cluster.example.net//crm_hrms_test?retryWrites=true',
    );
    expect(normalized).toBe(
      'mongodb+srv://testuser:testpass@cluster.example.net/crm_hrms_test?retryWrites=true',
    );
    expect(() =>
      validateAndNormalizeTestMongoUri(
        'mongodb+srv://testuser:testpass@cluster.example.net/crm_hrms_prod',
      ),
    ).toThrow(
      'Unsafe test database "crm_hrms_prod". Expected "crm_hrms_test".',
    );
    expect(() =>
      validateAndNormalizeTestMongoUri(
        'mongodb+srv://testuser:testpass@cluster.example.net/crm_hrms_test/extra',
      ),
    ).toThrow(
      'Unsafe test database "crm_hrms_test/extra". Expected "crm_hrms_test".',
    );
  });
});
