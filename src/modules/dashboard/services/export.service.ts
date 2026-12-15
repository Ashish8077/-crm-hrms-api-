import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Response } from 'express';
import ExcelJS from 'exceljs';
import { Lead, LeadDocumentType } from '../../leads/schemas/lead.schema';
import { Deal, DealDocumentType } from '../../deals/schemas/deal.schema';
import {
  CrmActivity,
  CrmActivityDocument,
} from '../../../common/schemas/crm-activity.schema';
import { Task, TaskDocument } from '../../tasks/schemas/task.schema';
import {
  ALLOWED_FIELDS,
  FINANCIAL_FIELDS,
  AllowedEntity,
} from '../constants/dashboard-allowlist.constant';
import { DataScope, buildOwnerIdScopeFilter } from '../types/data-scope.types';
import { ExportQueryDto } from '../dto/export-query.dto';

@Injectable()
export class ExportService {
  constructor(
    @InjectModel(Lead.name)
    private readonly leadModel: Model<LeadDocumentType>,
    @InjectModel(Deal.name)
    private readonly dealModel: Model<DealDocumentType>,
    @InjectModel(CrmActivity.name)
    private readonly activityModel: Model<CrmActivityDocument>,
    @InjectModel(Task.name)
    private readonly taskModel: Model<TaskDocument>,
  ) { }

  /**
   * Sanitizes string values to prevent formula injection in CSV/Excel.
   * If value starts with '=', '+', '-', '@', prefixes with a tab '\t'.
   */
  private sanitizeValue(val: unknown): string {
    if (val === null || val === undefined) return '';
    let str: string;
    if (
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean' ||
      typeof val === 'bigint' ||
      typeof val === 'symbol'
    ) {
      str = String(val);
    } else if (val instanceof Date || val instanceof Types.ObjectId) {
      str = val.toString();
    } else if (
      typeof val === 'object' &&
      'toHexString' in val &&
      typeof val.toHexString === 'function'
    ) {
      str = (val as { toHexString(): string }).toHexString();
    } else if (Array.isArray(val)) {
      str = (val as unknown[]).join(',');
    } else {
      str = Object.prototype.toString.call(val);
    }
    if (/^[=+\-@\t\r]/.test(str)) {
      str = `\t${str}`;
    }
    return str;
  }

  private escapeCsvCell(val: string): string {
    return `"${val.replace(/"/g, '""')}"`;
  }

  async exportReport(
    scope: DataScope,
    dto: ExportQueryDto,
    res: Response,
  ): Promise<void> {
    const entity = dto.entity as AllowedEntity;
    const allowed = ALLOWED_FIELDS[entity];
    let selectedFields: string[] =
      dto.fields && dto.fields.length > 0
        ? dto.fields.filter((f: string) => allowed.includes(f))
        : [...allowed];

    // Redact financial fields if caller has no financial permission
    if (!scope.canViewFinancial) {
      selectedFields = selectedFields.filter(
        (f: string) => !FINANCIAL_FIELDS.has(f),
      );
    }

    if (selectedFields.length === 0) {
      throw new BadRequestException('No permitted fields selected for export.');
    }

    // Build query filter
    const filter: Record<string, unknown> = { deletedAt: null };
    if (scope.ownerIds.length === 0) {
      filter.ownerId = { $in: [] };
    } else if (scope.scopeLevel !== 'ORGANIZATION') {
      if (entity === 'leads' || entity === 'deals') {
        filter.ownerId = { $in: scope.ownerIds };
      } else if (entity === 'activities') {
        filter.performedBy = { $in: scope.ownerIds };
      } else if (entity === 'tasks') {
        filter.assignedTo = { $in: scope.ownerIds };
      }
    }

    if (dto.startDate || dto.endDate) {
      const dateField = entity === 'activities' ? 'activityDate' : 'createdAt';
      const range: Record<string, Date> = {};
      if (dto.startDate) range.$gte = new Date(dto.startDate);
      if (dto.endDate) {
        const end = new Date(dto.endDate);
        end.setUTCHours(23, 59, 59, 999);
        range.$lte = end;
      }
      filter[dateField] = range;
    }

    // Maximum export safety limit
    const MAX_EXPORT_ROWS = 10000;

    type ExportableModel = {
      find: (query: Record<string, unknown>) => {
        select: (fields: string) => {
          limit: (n: number) => {
            lean: () => {
              cursor: () => AsyncIterable<Record<string, unknown>>;
            };
          };
        };
      };
      countDocuments?: (query: Record<string, unknown>) => {
        exec: () => Promise<number>;
      };
    };

    const getModel = (): ExportableModel => {
      if (entity === 'leads') {
        return this.leadModel;
      }
      if (entity === 'deals') {
        return this.dealModel;
      }
      if (entity === 'activities') {
        return this.activityModel;
      }
      return this.taskModel;
    };
    const targetModel = getModel();

    let estimatedRowCount: number | null = null;
    if (typeof targetModel.countDocuments === 'function') {
      estimatedRowCount = Math.min(
        MAX_EXPORT_ROWS,
        await targetModel.countDocuments(filter).exec(),
      );
    }

    const cursor = targetModel
      .find(filter)
      .select(selectedFields.join(' '))
      .limit(MAX_EXPORT_ROWS)
      .lean()
      .cursor();

    const timestamp = new Date().toISOString().slice(0, 10);
    const filename = `crm-${entity}-export-${timestamp}`;

    if (dto.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename}.csv"`,
      );
      if (estimatedRowCount !== null && !res.headersSent) {
        res.setHeader('X-Row-Count', estimatedRowCount.toString());
      }
      // BOM for Excel compatibility
      res.write('\uFEFF');
      res.write(
        selectedFields.map((f: string) => this.escapeCsvCell(f)).join(',') +
        '\r\n',
      );

      for await (const row of cursor) {
        const line = selectedFields
          .map((f: string) => this.escapeCsvCell(this.sanitizeValue(row[f])))
          .join(',');
        res.write(line + '\r\n');
      }

      res.end();
    } else {
      // XLSX streaming export via exceljs
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename}.xlsx"`,
      );
      if (estimatedRowCount !== null && !res.headersSent) {
        res.setHeader('X-Row-Count', estimatedRowCount.toString());
      }

      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
        stream: res,
        useStyles: true,
      });

      const worksheet = workbook.addWorksheet(`${entity.toUpperCase()}`);
      worksheet.addRow(selectedFields).commit();

      for await (const row of cursor) {
        const rowValues = selectedFields.map((f: string) =>
          this.sanitizeValue(row[f]),
        );
        worksheet.addRow(rowValues).commit();
      }

      worksheet.commit();
      await workbook.commit();
    }
  }
}
