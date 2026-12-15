import { Types } from 'mongoose';
import type { Response } from 'express';
import { AuditLogsController } from './audit-logs.controller';
import { AuditLogsService } from './audit-logs.service';
import { AuditLogRepository } from './repositories/audit-log.repository';
import { REQUIRE_PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import {
  AuditAction,
  AuditLogFailureReason,
  AuditTargetModel,
} from './constants/audit-log.constant';

describe('AuditLogsController & AuditLogsService (P3.11)', () => {
  let controller: AuditLogsController;
  let service: AuditLogsService;
  let findPaginatedMock: jest.Mock;
  let findForExportMock: jest.Mock;

  const sampleObjectId = new Types.ObjectId();
  const actorId = new Types.ObjectId();
  const targetId = new Types.ObjectId();

  beforeEach(() => {
    findPaginatedMock = jest.fn().mockResolvedValue({
      logs: [
        {
          _id: sampleObjectId,
          actorId,
          action: AuditAction.ROLE_UPDATED,
          targetId,
          targetModel: AuditTargetModel.ROLE,
          details: { note: '=cmd|"/C calc"!A0' },
          ipAddress: '127.0.0.1',
          createdAt: new Date('2026-12-10T10:00:00.000Z'),
        },
      ],
      total: 1,
    });

    findForExportMock = jest.fn().mockResolvedValue([
      {
        _id: sampleObjectId,
        actorId,
        action: AuditAction.QUOTATION_APPROVAL_APPROVED,
        targetId,
        targetModel: AuditTargetModel.QUOTATION,
        details: { summary: '=HYPERLINK("http://evil.test","click")' },
        ipAddress: '=1+1',
        createdAt: new Date('2026-12-10T10:00:00.000Z'),
      },
    ]);

    const repository = {
      create: jest.fn(),
      createMany: jest.fn(),
      findByTarget: jest.fn(),
      findPaginated: findPaginatedMock,
      findForExport: findForExportMock,
    } as unknown as AuditLogRepository;

    service = new AuditLogsService(repository);
    controller = new AuditLogsController(service);
  });

  it('requires AUDIT_LOGS_VIEW on list and AUDIT_LOGS_EXPORT on exportCsv', () => {
    const listDescriptor = Object.getOwnPropertyDescriptor(
      AuditLogsController.prototype,
      'list',
    )?.value as object;
    const exportDescriptor = Object.getOwnPropertyDescriptor(
      AuditLogsController.prototype,
      'exportCsv',
    )?.value as object;

    const listPerms = Reflect.getMetadata(
      REQUIRE_PERMISSIONS_KEY,
      listDescriptor,
    ) as string[];
    const exportPerms = Reflect.getMetadata(
      REQUIRE_PERMISSIONS_KEY,
      exportDescriptor,
    ) as string[];

    expect(listPerms).toEqual([PermissionKeys.AUDIT_LOGS_VIEW]);
    expect(exportPerms).toEqual([PermissionKeys.AUDIT_LOGS_EXPORT]);
  });

  it('parses filter params and returns paginated audit logs', async () => {
    const res = await controller.list(
      'Role,Quotation',
      targetId.toHexString(),
      actorId.toHexString(),
      AuditAction.ROLE_UPDATED,
      '1',
      '25',
    );

    expect(findPaginatedMock).toHaveBeenCalledWith(
      expect.objectContaining({
        targetModels: ['Role', 'Quotation'],
        targetId,
        actorId,
        action: AuditAction.ROLE_UPDATED,
      }),
      0,
      25,
    );
    expect(res.success).toBe(true);
    expect(res.data).toHaveLength(1);
    expect(res.meta.total).toBe(1);
  });

  it('exports formula-safe CSV with expected attachment headers', async () => {
    const headers: Record<string, string> = {};
    let sentBody = '';
    const mockRes = {
      setHeader: jest.fn((k: string, v: string) => {
        headers[k] = v;
      }),
      send: jest.fn((body: string) => {
        sentBody = body;
      }),
    } as unknown as Response;

    await controller.exportCsv(
      mockRes,
      'Quotation',
      targetId.toHexString(),
      actorId.toHexString(),
      AuditAction.QUOTATION_APPROVAL_APPROVED,
    );

    expect(findForExportMock).toHaveBeenCalledWith(
      expect.objectContaining({
        targetModels: ['Quotation'],
        targetId,
        actorId,
        action: AuditAction.QUOTATION_APPROVAL_APPROVED,
      }),
      5000,
    );
    expect(headers['Content-Type']).toBe('text/csv; charset=utf-8');
    expect(headers['Content-Disposition']).toMatch(
      /^attachment; filename="audit-logs-export-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    expect(headers['X-Row-Count']).toBe('1');
    // Formula prefix in ipAddress (=1+1) must be neutralized with leading single quote
    expect(sentBody).toContain("'=1+1");
  });

  it('rejects malformed ObjectIds and non-integer pagination with BadRequestException, while sanitizing NaN inside service.listLogs', async () => {
    await expect(
      controller.list(undefined, 'not-an-objectid'),
    ).rejects.toThrow();
    await expect(
      controller.list(undefined, undefined, 'invalid-actor'),
    ).rejects.toThrow();
    await expect(
      controller.list(undefined, undefined, undefined, undefined, 'abc'),
    ).rejects.toThrow();
    await expect(
      controller.list(undefined, undefined, undefined, undefined, '1', '-5'),
    ).rejects.toThrow();

    await service.listLogs({ page: Number.NaN, limit: Number.NaN });
    expect(findPaginatedMock).toHaveBeenCalledWith(expect.anything(), 0, 30);
  });

  it('surfaces email, reason, userAgent, and batch-resolved actor identity without extra modules', async () => {
    findPaginatedMock.mockResolvedValueOnce({
      logs: [
        {
          _id: sampleObjectId,
          actorId,
          action: AuditAction.LOGIN_FAILURE,
          targetId: actorId,
          targetModel: AuditTargetModel.USER,
          email: 'rep@company.test',
          reason: AuditLogFailureReason.INVALID_CREDENTIALS,
          ipAddress: '10.0.0.5',
          userAgent: 'Mozilla/5.0',
          details: {},
          createdAt: new Date('2026-12-10T10:00:00.000Z'),
        },
      ],
      total: 1,
    });

    const mockConn = {
      collection: jest.fn().mockReturnValue({
        find: jest.fn().mockReturnValue({
          project: jest.fn().mockReturnValue({
            toArray: jest.fn().mockResolvedValue([
              {
                _id: actorId,
                firstName: 'Aarav',
                lastName: 'Sharma',
                email: 'aarav@company.test',
              },
            ]),
          }),
        }),
      }),
    };
    const svcWithConn = new AuditLogsService(
      { findPaginated: findPaginatedMock } as unknown as AuditLogRepository,
      mockConn as never,
    );
    const out = await svcWithConn.listLogs({ page: 1, limit: 10 });
    expect(out.data[0]).toEqual(
      expect.objectContaining({
        actorName: 'Aarav Sharma',
        actorEmail: 'aarav@company.test',
        email: 'rep@company.test',
        reason: 'invalid_credentials',
        userAgent: 'Mozilla/5.0',
      }),
    );
  });
});
