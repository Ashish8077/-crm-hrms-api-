import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import ExcelJS from 'exceljs';
import { Model, Types } from 'mongoose';
import 'multer';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { ClientMetadata } from '../../../common/types/client-metadata.type';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { AuthenticatedUser } from '../../auth/types/auth-request.type';
import {
  ApplicationStage,
  CandidateSource,
  ELIGIBLE_APPLICATION_JOB_STATUSES,
  RecruitmentClientStatus,
} from '../constants/recruitment.constant';
import { ExecuteImportDto } from '../dto/recruitment-pipeline.dto';
import {
  CandidateApplication,
  CandidateApplicationDocument,
} from '../schemas/candidate-application.schema';
import {
  CandidateMaster,
  CandidateMasterDocument,
} from '../schemas/candidate-master.schema';
import {
  RecruitmentClient,
  RecruitmentClientDocument,
} from '../schemas/recruitment-client.schema';
import {
  RecruitmentImportBatch,
  RecruitmentImportBatchDocument,
  RecruitmentImportRowResult,
} from '../schemas/recruitment-import-batch.schema';
import {
  RecruitmentJob,
  RecruitmentJobDocument,
} from '../schemas/recruitment-job.schema';
import {
  RecruitmentTask,
  RecruitmentTaskDocument,
} from '../schemas/recruitment-task.schema';
import { RecruitmentScopeService } from './recruitment-scope.service';

export const RECRUITMENT_IMPORT_COLUMNS = [
  'Candidate Name',
  'Mobile',
  'Email',
  'Location',
  'Qualification',
  'Total Experience',
  'Relevant Experience',
  'Current Company',
  'Designation',
  'Skills',
  'Current CTC',
  'Expected CTC',
  'Notice Period',
  'Preferred Location',
] as const;

export interface ParsedImportPreview {
  headers: string[];
  rows: Array<Record<string, string>>;
  totalRows: number;
}

@Injectable()
export class RecruitmentImportService {
  constructor(
    private readonly scopeService: RecruitmentScopeService,
    private readonly auditLogsService: AuditLogsService,
    @InjectModel(RecruitmentClient.name)
    private readonly clientModel: Model<RecruitmentClientDocument>,
    @InjectModel(RecruitmentJob.name)
    private readonly jobModel: Model<RecruitmentJobDocument>,
    @InjectModel(RecruitmentTask.name)
    private readonly taskModel: Model<RecruitmentTaskDocument>,
    @InjectModel(CandidateMaster.name)
    private readonly candidateModel: Model<CandidateMasterDocument>,
    @InjectModel(CandidateApplication.name)
    private readonly applicationModel: Model<CandidateApplicationDocument>,
    @InjectModel(RecruitmentImportBatch.name)
    private readonly importBatchModel: Model<RecruitmentImportBatchDocument>,
  ) {}

  async buildTemplateWorkbook(): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Candidates Template');
    sheet.addRow([...RECRUITMENT_IMPORT_COLUMNS]);
    sheet.addRow([
      'Rahul Verma',
      '+919876543210',
      'rahul.verma@example.com',
      'Noida',
      'B.Tech CS',
      '4.5',
      '4',
      'Tech Solutions Pvt Ltd',
      'Senior Java Developer',
      'Java, Spring Boot, Microservices, SQL',
      '8.5',
      '11',
      '30',
      'Noida / NCR',
    ]);
    sheet.getRow(1).font = { bold: true };
    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }

  buildTemplateCsv(): string {
    const header = RECRUITMENT_IMPORT_COLUMNS.join(',');
    const sample =
      '"Rahul Verma","+919876543210","rahul.verma@example.com","Noida","B.Tech CS","4.5","4","Tech Solutions Pvt Ltd","Senior Java Developer","Java, Spring Boot, Microservices, SQL","8.5","11","30","Noida / NCR"';
    return `${header}\n${sample}\n`;
  }

  async parseUploadedFile(
    file: Express.Multer.File,
    caller: AuthenticatedUser,
  ): Promise<ParsedImportPreview> {
    await this.scopeService.resolveScope(caller);
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Uploaded import file is empty',
        HttpStatus.BAD_REQUEST,
      );
    }

    const lowerName = (file.originalname || '').toLowerCase();
    if (lowerName.endsWith('.csv') || file.mimetype === 'text/csv') {
      return this.parseCsvBuffer(file.buffer);
    }

    if (
      lowerName.endsWith('.xlsx') ||
      file.mimetype ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ) {
      const workbook = new ExcelJS.Workbook();
      const uint8 = new Uint8Array(file.buffer);
      await workbook.xlsx.load(uint8 as unknown as ExcelJS.Buffer);
      const sheet = workbook.worksheets[0];
      if (!sheet) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Workbook contains no sheets',
          HttpStatus.BAD_REQUEST,
        );
      }

      const headers: string[] = [];
      const rows: Array<Record<string, string>> = [];
      sheet.eachRow((row, rowNumber) => {
        const formatCell = (raw: unknown): string => {
          if (raw === null || raw === undefined) return '';
          if (typeof raw === 'string') return raw.trim();
          if (typeof raw === 'number' || typeof raw === 'boolean') {
            return String(raw).trim();
          }
          if (raw instanceof Date) return raw.toISOString();
          return '';
        };
        const values = (row.values as Array<unknown>).slice(1).map((cell) => {
          if (cell === null || cell === undefined) return '';
          if (typeof cell === 'object' && 'text' in cell) {
            return formatCell(cell.text);
          }
          if (typeof cell === 'object' && 'result' in cell) {
            return formatCell(cell.result);
          }
          return formatCell(cell);
        });

        if (rowNumber === 1) {
          values.forEach((v, idx) => headers.push(v || `Column ${idx + 1}`));
          return;
        }
        if (values.every((v) => v === '')) return;
        const record: Record<string, string> = {};
        headers.forEach((h, idx) => {
          record[h] = values[idx] ?? '';
        });
        rows.push(record);
      });

      return { headers, rows, totalRows: rows.length };
    }

    throw new AppError(
      ErrorCode.VALIDATION_ERROR,
      'Unsupported file format. Upload .xlsx or .csv',
      HttpStatus.BAD_REQUEST,
    );
  }

  private parseCsvBuffer(buf: Buffer): ParsedImportPreview {
    const text = buf.toString('utf8').replace(/\r\n/g, '\n');
    const lines = text.split('\n').filter((l) => l.trim().length > 0);
    if (lines.length === 0) {
      return { headers: [], rows: [], totalRows: 0 };
    }

    const splitLine = (line: string): string[] => {
      const cells: string[] = [];
      let curr = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"' && inQuotes && line[i + 1] === '"') {
          curr += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = !inQuotes;
        } else if (ch === ',' && !inQuotes) {
          cells.push(curr.trim());
          curr = '';
        } else {
          curr += ch;
        }
      }
      cells.push(curr.trim());
      return cells;
    };

    const headers = splitLine(lines[0]);
    const rows: Array<Record<string, string>> = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = splitLine(lines[i]);
      if (cols.every((c) => c === '')) continue;
      const obj: Record<string, string> = {};
      headers.forEach((h, idx) => {
        obj[h] = cols[idx] ?? '';
      });
      rows.push(obj);
    }
    return { headers, rows, totalRows: rows.length };
  }

  async executeImport(
    dto: ExecuteImportDto,
    caller: AuthenticatedUser,
    meta?: ClientMetadata,
  ) {
    const scope = await this.scopeService.resolveScope(caller);

    if (dto.idempotencyKey) {
      const existingBatch = await this.importBatchModel
        .findOne({
          createdBy: scope.actorId,
          idempotencyKey: dto.idempotencyKey,
        })
        .lean()
        .exec();
      if (existingBatch) {
        return existingBatch;
      }
    }

    const client = await this.clientModel
      .findOne({ _id: new Types.ObjectId(dto.clientId), deletedAt: null })
      .lean()
      .exec();
    if (!client) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment client not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.scopeService.assertClientAccess(client, scope);
    if (
      client.status === RecruitmentClientStatus.INACTIVE ||
      client.status === RecruitmentClientStatus.DRAFT
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot import candidate applications into an ${client.status.toLowerCase()} client`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const job = await this.jobModel
      .findOne({
        _id: new Types.ObjectId(dto.jobId),
        clientId: client._id,
        deletedAt: null,
      })
      .lean()
      .exec();
    if (!job) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Recruitment job not found for the selected client',
        HttpStatus.NOT_FOUND,
      );
    }
    if (!job.status || !ELIGIBLE_APPLICATION_JOB_STATUSES.has(job.status)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot import candidate applications into a ${(job.status ?? 'non-active').toLowerCase().replace(/_/g, ' ')} job requirement`,
        HttpStatus.BAD_REQUEST,
      );
    }

    let taskId: Types.ObjectId | null = null;
    if (dto.taskId) {
      const task = await this.taskModel
        .findOne({
          _id: new Types.ObjectId(dto.taskId),
          jobId: job._id,
          deletedAt: null,
        })
        .lean()
        .exec();
      if (!task) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Recruitment task not found for job',
          HttpStatus.NOT_FOUND,
        );
      }
      taskId = task._id;
    }

    let assignExecId: Types.ObjectId | null = null;
    if (dto.assignToExecutiveId) {
      assignExecId = new Types.ObjectId(dto.assignToExecutiveId);
      await this.scopeService.validateActiveUser(assignExecId);
      if (!scope.isSuperAdmin) {
        this.scopeService.assertUserInTeamScope(assignExecId, scope);
      }
    }

    const now = new Date();
    const batchDoc = await this.importBatchModel.create({
      batchCode: this.scopeService.generateCode('IMP'),
      fileName: dto.fileName.trim(),
      fileType: dto.fileType,
      clientId: client._id,
      jobId: job._id,
      taskId,
      assignToExecutiveId: assignExecId,
      ...(dto.idempotencyKey ? { idempotencyKey: dto.idempotencyKey } : {}),
      totalRows: dto.rows.length,
      createdBy: scope.actorId,
      submittedAt: now,
    });

    const rowResults: RecruitmentImportRowResult[] = [];
    const seenMobiles = new Set<string>();
    const seenEmails = new Set<string>();
    let validRows = 0;
    let importedCount = 0;
    let duplicateCount = 0;
    let failedCount = 0;

    for (let i = 0; i < dto.rows.length; i++) {
      const rowNum = i + 1;
      const row = dto.rows[i];
      const name = (row.name || '').trim();
      const mobile = (row.mobile || '').replace(/\s+/g, '');
      const email = row.email ? row.email.trim().toLowerCase() : null;

      if (name.length < 2 || mobile.length < 7) {
        failedCount += 1;
        rowResults.push({
          rowNumber: rowNum,
          status: 'FAILED',
          candidateName: name || null,
          mobile: mobile || null,
          email,
          errorReason:
            'Valid Candidate Name (>= 2 chars) and Mobile (>= 7 digits) are required',
        });
        continue;
      }

      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        failedCount += 1;
        rowResults.push({
          rowNumber: rowNum,
          status: 'FAILED',
          candidateName: name,
          mobile,
          email,
          errorReason: 'Invalid email format',
        });
        continue;
      }

      if (seenMobiles.has(mobile) || (email && seenEmails.has(email))) {
        duplicateCount += 1;
        rowResults.push({
          rowNumber: rowNum,
          status: 'DUPLICATE',
          candidateName: name,
          mobile,
          email,
          errorReason: 'Duplicate mobile or email within import file',
        });
        continue;
      }

      validRows += 1;

      try {
        // Check existing Candidate Master (never silently overwrite audit fields or call history!)
        let candidate = await this.candidateModel
          .findOne({
            deletedAt: null,
            $or: [{ mobile }, ...(email ? [{ email }] : [])],
          })
          .lean()
          .exec();

        if (!candidate) {
          const createdCandidate = await this.candidateModel.create({
            candidateCode: this.scopeService.generateCode('CND'),
            name,
            mobile,
            email,
            location: row.location ?? null,
            preferredLocation: row.preferredLocation ?? null,
            qualification: row.qualification ?? null,
            totalExperience: row.totalExperience ?? null,
            relevantExperience: row.relevantExperience ?? null,
            currentCompany: row.currentCompany ?? null,
            currentDesignation: row.currentDesignation ?? null,
            skills: row.skills
              ? row.skills
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
              : [],
            sourceFirstAcquired: CandidateSource.MANAGER_UPLOAD,
            // Audit fields strictly server-generated:
            latestContactedAt: null,
            createdBy: scope.actorId,
            updatedBy: scope.actorId,
          });
          candidate = createdCandidate.toObject();
        }

        // Prevent silent merge if an active application already exists for (candidate, job)
        const existingApp = await this.applicationModel
          .findOne({
            candidateId: candidate._id,
            jobId: job._id,
            deletedAt: null,
          })
          .lean()
          .exec();

        if (existingApp) {
          duplicateCount += 1;
          rowResults.push({
            rowNumber: rowNum,
            status: 'DUPLICATE',
            candidateName: name,
            mobile,
            email,
            errorReason: `Candidate already has an active application (${existingApp.applicationCode}) for this job`,
            candidateId: candidate._id,
            applicationId: existingApp._id,
          });
          seenMobiles.add(mobile);
          if (email) seenEmails.add(email);
          continue;
        }

        const initialStage = assignExecId
          ? ApplicationStage.ASSIGNED
          : ApplicationStage.NEW;
        const appTimestamp = new Date();
        const createdApp = await this.applicationModel.create({
          applicationCode: this.scopeService.generateCode('APP'),
          candidateId: candidate._id,
          clientId: client._id,
          jobId: job._id,
          taskId,
          assignedHrManagerId: job.assignedHrManagerId,
          assignedExecutiveId: assignExecId,
          source: CandidateSource.MANAGER_UPLOAD,
          importBatchId: batchDoc._id,
          stage: initialStage,
          currentCtc: row.currentCtc ?? null,
          expectedCtc: row.expectedCtc ?? null,
          noticePeriodDays: row.noticePeriodDays ?? null,
          lastContactedAt: null,
          callAttemptsCount: 0,
          assignmentHistory: assignExecId
            ? [
                {
                  fromExecutiveId: null,
                  toExecutiveId: assignExecId,
                  assignedBy: scope.actorId,
                  assignedAt: appTimestamp,
                  reason: `Assigned during Manager Upload (${batchDoc.batchCode})`,
                },
              ]
            : [],
          stageHistory: [
            {
              fromStage: null,
              toStage: initialStage,
              changedBy: scope.actorId,
              changedAt: appTimestamp,
              remarks: 'Imported via Excel/CSV upload',
            },
          ],
          submittedAt: appTimestamp,
          timestamp: appTimestamp,
          createdBy: scope.actorId,
          updatedBy: scope.actorId,
        });

        importedCount += 1;
        seenMobiles.add(mobile);
        if (email) seenEmails.add(email);

        rowResults.push({
          rowNumber: rowNum,
          status: 'IMPORTED',
          candidateName: name,
          mobile,
          email,
          candidateId: candidate._id,
          applicationId: createdApp._id,
        });
      } catch (err) {
        failedCount += 1;
        rowResults.push({
          rowNumber: rowNum,
          status: 'FAILED',
          candidateName: name,
          mobile,
          email,
          errorReason:
            err instanceof Error ? err.message : 'Unexpected row import error',
        });
      }
    }

    const updatedBatch = await this.importBatchModel
      .findByIdAndUpdate(
        batchDoc._id,
        {
          $set: {
            validRows,
            importedCount,
            duplicateCount,
            failedCount,
            rowResults,
          },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();

    await this.auditLogsService.createAuditLog({
      action: AuditAction.RECRUITMENT_CANDIDATES_IMPORTED,
      targetModel: AuditTargetModel.RECRUITMENT_IMPORT_BATCH,
      targetId: batchDoc._id,
      actorId: scope.actorId,
      details: {
        batchCode: batchDoc.batchCode,
        totalRows: dto.rows.length,
        importedCount,
        duplicateCount,
        failedCount,
      },
      ipAddress: meta?.ipAddress ?? null,
      userAgent: meta?.userAgent ?? null,
    });

    return updatedBatch;
  }

  async listImportBatches(caller: AuthenticatedUser) {
    const scope = await this.scopeService.resolveScope(caller);
    const filter: Record<string, unknown> = {};
    if (!scope.isSuperAdmin) {
      filter.$or = [
        { createdBy: { $in: scope.teamUserIds } },
        { clientId: { $in: scope.authorizedClientIds } },
      ];
    }
    return this.importBatchModel
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(50)
      .lean()
      .exec();
  }
}
