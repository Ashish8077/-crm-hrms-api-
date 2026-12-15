import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  forwardRef,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Types, ClientSession, Model } from 'mongoose';
import type { Response } from 'express';
import { CompanyRepository } from './repositories/company.repository';
import {
  CompanyLean,
  CompanyMapper,
  CompanyResponse,
} from './mappers/company.mapper';
import {
  ContactRepository,
  ContactLean,
} from '../contacts/repositories/contact.repository';
import {
  ContactMapper,
  ContactResponse,
} from '../contacts/mappers/contact.mapper';
import { UserRepository } from '../users/repositories/user.repository';
import { UserStatus } from '../users/constants/user-status.constant';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant';
import { StorageService } from '../storage/storage.service';
import {
  FailedStorageOperation,
  FailedStorageOperationDocument,
  FailedStorageStatus,
  StorageOperationType,
} from '../storage/schemas/failed-storage-operation.schema';
import { DataScopeService } from '../dashboard/services/data-scope.service';
import { DataScope } from '../dashboard/types/data-scope.types';
import { DASHBOARD_DEALS_EPOCH_KEY } from '../dashboard/constants/dashboard-cache.constant';
import { AuthorizationService } from '../authorization/authorization.service';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import type { AuthenticatedUser } from '../auth/types/auth-request.type';
import { RedisService } from '../../common/redis/redis.service';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { ClientMetadata } from '../../common/types/client-metadata.type';
import { PaginatedResult } from '../../common/pagination/types/pagination.types';
import { CreateCompanyDto } from './dto/create-company.dto';
import { UpdateCompanyDto } from './dto/update-company.dto';
import { ListCompaniesQueryDto } from './dto/list-companies-query.dto';
import { ExportCompaniesQueryDto } from './dto/export-companies-query.dto';
import { AssignCompanyDto } from './dto/assign-company.dto';
import { AddCompanyNoteDto } from './dto/add-company-note.dto';
import { LogCompanyActivityDto } from './dto/log-company-activity.dto';
import { UpdateCompanyActivityDto } from './dto/update-company-activity.dto';
import { UploadCompanyDocumentDto } from './dto/upload-company-document.dto';
import { CheckDuplicateCompanyDto } from './dto/check-duplicate-company.dto';
import {
  COMPANY_MAX_DOCUMENTS,
  COMPANY_MAX_NOTES,
  COMPANY_CACHE_KEYS,
} from './constants/company.constant';
import { CONTACT_CACHE_KEYS } from '../contacts/constants/contact.constant';
import {
  CrmActivityRepository,
  CrmActivityLean,
} from '../../common/repositories/crm-activity.repository';
import {
  ActivityEntityType,
  CrmActivity,
} from '../../common/schemas/crm-activity.schema';
import { PaginationQueryDto } from '../../common/pagination/dto/pagination-query.dto';
import { RoleRepository } from '../roles/repositories/role.repository';
import { SystemRole } from '../roles/constants/role.constant';
import { buildCsvDocument } from '../../common/utils/csv-export.util';
import { escapeRegExp } from '../../common/utils/regex.util';
import { Lead, LeadDocumentType } from '../leads/schemas/lead.schema';
import { Deal, DealDocumentType } from '../deals/schemas/deal.schema';
import {
  Quotation,
  QuotationDocument,
} from '../quotations/schemas/quotation.schema';
import {
  assertValidCrmUploadFile,
  CRM_DOCUMENT_MAX_BYTES,
  CRM_DOCUMENT_MIME_TYPES,
} from '../../common/utils/crm-document-upload.util';

interface CachedCompanyDetail {
  _v: 2;
  company: CompanyLean;
  owner: { id: string; email?: string } | null;
  parentCompany: {
    id: string;
    name: string;
    ownerId: string | null;
    createdBy: string | null;
  } | null;
}

export interface CompanyRelatedSummary {
  contacts: ContactResponse[];
  primaryContact: CompanyResponse['primaryContact'];
  leads: Array<{
    id: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    status: string;
    source: string;
    priority?: string;
    companyName?: string | null;
    estimatedValue?: number | null;
    ownerId: string | null;
    createdAt?: Date;
  }>;
  deals: Array<{
    id: string;
    title: string;
    stage: string;
    status: string;
    amount: number | null;
    currency: string;
    probability: number;
    expectedCloseDate?: Date | null;
    ownerId: string | null;
    createdAt?: Date;
  }>;
  quotations: Array<{
    id: string;
    quoteNumber: string;
    title?: string | null;
    status: string;
    approvalStatus: string;
    grandTotal: number | null;
    currency: string;
    expiryDate?: Date;
    ownerId: string | null;
    createdAt?: Date;
  }>;
  financialDataHidden: boolean;
}

@Injectable()
export class CompaniesService {
  private readonly logger = new Logger(CompaniesService.name);

  constructor(
    private readonly companyRepository: CompanyRepository,
    @Inject(forwardRef(() => ContactRepository))
    private readonly contactRepository: ContactRepository,
    private readonly userRepository: UserRepository,
    private readonly roleRepository: RoleRepository,
    private readonly auditLogsService: AuditLogsService,
    private readonly storageService: StorageService,
    private readonly redisService: RedisService,
    private readonly crmActivityRepository: CrmActivityRepository,
    private readonly dataScopeService: DataScopeService,
    private readonly authorizationService: AuthorizationService,
    @InjectModel(FailedStorageOperation.name)
    private readonly failedStorageModel: Model<FailedStorageOperationDocument>,
    @InjectModel(Lead.name)
    private readonly leadModel: Model<LeadDocumentType>,
    @InjectModel(Deal.name)
    private readonly dealModel: Model<DealDocumentType>,
    @InjectModel(Quotation.name)
    private readonly quotationModel: Model<QuotationDocument>,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  private async normalizeCaller(
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<{ actorId: Types.ObjectId; caller: AuthenticatedUser }> {
    if (actorOrCaller instanceof Types.ObjectId) {
      const user = await this.userRepository.findById(actorOrCaller);
      return {
        actorId: actorOrCaller,
        caller: {
          userId: actorOrCaller,
          roleIds: user?.roleIds ?? [],
          sessionId: new Types.ObjectId(),
        },
      };
    }
    return {
      actorId: new Types.ObjectId(actorOrCaller.userId),
      caller: actorOrCaller,
    };
  }

  private async isUserAdmin(userId: Types.ObjectId): Promise<boolean> {
    const user = await this.userRepository.findById(userId);
    if (!user || !user.roleIds?.length) return false;
    const activeRoles = await this.roleRepository.findActiveByIds(user.roleIds);
    return activeRoles.some(
      (r) =>
        r.key === (SystemRole.SUPER_ADMIN as string) ||
        r.key === (SystemRole.ADMIN as string),
    );
  }

  private async validateOwnerUser(
    ownerId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<void> {
    const user = await this.userRepository.findById(ownerId, session);
    if (!user) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Assigned owner user not found',
        HttpStatus.NOT_FOUND,
      );
    }
    if (user.status !== UserStatus.ACTIVE) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Assigned owner user is not active',
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  private isRecordWithinScope(
    record: {
      ownerId?: Types.ObjectId | string | null;
      createdBy?: Types.ObjectId | string | null;
    },
    scope: DataScope,
  ): boolean {
    if (scope.ownerIds.length === 0) {
      return false;
    }

    const ownerStr = record.ownerId ? record.ownerId.toString() : null;
    const createdByStr = record.createdBy ? record.createdBy.toString() : null;

    if (scope.scopeLevel === 'ORGANIZATION') {
      return true;
    }

    if (ownerStr) {
      return scope.ownerIds.some((id) => id.toString() === ownerStr);
    }

    return Boolean(
      createdByStr &&
      scope.ownerIds.some((id) => id.toString() === createdByStr),
    );
  }

  private assertCompanyAccess(
    company: {
      ownerId?: Types.ObjectId | string | null;
      createdBy?: Types.ObjectId | string | null;
    },
    scope: DataScope,
  ): void {
    if (!this.isRecordWithinScope(company, scope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You do not have access to this company within your data scope',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private async assertTargetOwnerAuthorized(
    targetOwnerId: Types.ObjectId,
    scope: DataScope,
  ): Promise<void> {
    await this.validateOwnerUser(targetOwnerId);

    if (scope.ownerIds.length === 0) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'No active users available in your authorized scope',
        HttpStatus.FORBIDDEN,
      );
    }

    const isAllowed = scope.ownerIds.some(
      (id) => id.toString() === targetOwnerId.toString(),
    );

    if (!isAllowed) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Target user is outside of your authorized team or department scope',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private async resolveOwnerForCreateOrUpdate(
    requestedOwnerId: string | null | undefined,
    caller: AuthenticatedUser,
    scope: DataScope,
    isCreate: boolean,
  ): Promise<Types.ObjectId | null | undefined> {
    const callerIdStr = caller.userId.toString();

    if (requestedOwnerId === undefined) {
      if (isCreate && scope.scopeLevel === 'SELF') {
        return new Types.ObjectId(caller.userId);
      }
      return undefined;
    }

    if (requestedOwnerId === null || requestedOwnerId === '') {
      if (isCreate && requestedOwnerId === '' && scope.scopeLevel === 'SELF') {
        return new Types.ObjectId(caller.userId);
      }
      const canAssign = await this.authorizationService.hasPermission(
        caller.roleIds,
        PermissionKeys.COMPANIES_ASSIGN,
      );
      if (!canAssign || scope.scopeLevel === 'SELF') {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permission. Unassigning company ownership requires companies.assign and non-SELF scope',
          HttpStatus.FORBIDDEN,
        );
      }
      return null;
    }

    const targetOwnerId = new Types.ObjectId(requestedOwnerId);
    const isAssigningToOther = targetOwnerId.toString() !== callerIdStr;

    if (isAssigningToOther) {
      const canAssign = await this.authorizationService.hasPermission(
        caller.roleIds,
        PermissionKeys.COMPANIES_ASSIGN,
      );
      if (!canAssign) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permission. Assigning companies to another user requires companies.assign',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    await this.assertTargetOwnerAuthorized(targetOwnerId, scope);
    return targetOwnerId;
  }

  private async invalidateCompanyCaches(
    companyId: Types.ObjectId,
    linkedContactIds: Types.ObjectId[] = [],
  ): Promise<void> {
    const keys = [
      COMPANY_CACHE_KEYS.DETAIL(companyId.toString()),
      COMPANY_CACHE_KEYS.CONTACTS(companyId.toString()),
      ...linkedContactIds.map((cid) =>
        CONTACT_CACHE_KEYS.DETAIL(cid.toString()),
      ),
    ];
    await Promise.all(keys.map((k) => this.redisService.del(k)));
    if (typeof this.redisService?.incr === 'function') {
      await this.redisService
        .incr(DASHBOARD_DEALS_EPOCH_KEY)
        .catch(() => undefined);
    }
  }

  async getAssignableOwners(actorOrCaller: AuthenticatedUser | Types.ObjectId) {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    return this.dataScopeService.resolveScopedAssigneeSummaries(caller);
  }

  async validateCompanyHierarchy(
    companyId: Types.ObjectId,
    proposedParentId?: Types.ObjectId | null,
    session?: ClientSession,
    scope?: DataScope,
  ): Promise<void> {
    if (!proposedParentId) return;

    if (companyId.equals(proposedParentId)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'A company cannot be its own parent',
        HttpStatus.BAD_REQUEST,
      );
    }

    const parent = await this.companyRepository.findById(
      proposedParentId,
      session,
    );
    if (!parent) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Parent company not found or is deleted',
        HttpStatus.NOT_FOUND,
      );
    }

    if (scope) {
      this.assertCompanyAccess(parent, scope);
    }

    let currentAncestorId: Types.ObjectId | null | undefined =
      parent.parentCompanyId;
    let depth = 0;
    while (currentAncestorId && depth < 5) {
      if (currentAncestorId.equals(companyId)) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Circular hierarchy detected: Company is an ancestor of the proposed parent',
          HttpStatus.BAD_REQUEST,
        );
      }
      const ancestor = await this.companyRepository.findById(
        currentAncestorId,
        session,
      );
      currentAncestorId = ancestor?.parentCompanyId;
      depth++;
    }
  }

  async checkDuplicate(
    dto: CheckDuplicateCompanyDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<{
    exists: boolean;
    duplicateId?: string;
    outsideScope?: boolean;
  }> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const reg = dto.registrationNumber || dto.taxId;
    const duplicate = await this.companyRepository.checkDuplicate(
      reg,
      dto.domain,
      dto.email,
    );
    if (!duplicate) {
      return { exists: false };
    }

    // Security requirement: never disclose private record IDs outside caller scope
    if (!this.isRecordWithinScope(duplicate, scope)) {
      return {
        exists: true,
        outsideScope: true,
      };
    }

    return { exists: true, duplicateId: duplicate._id.toString() };
  }

  async create(
    dto: CreateCompanyDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<CompanyResponse> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const regNumberToCheck = dto.registrationNumber || dto.taxId;
    if (regNumberToCheck) {
      const duplicate = await this.companyRepository.checkDuplicate(
        regNumberToCheck,
        null,
        null,
      );
      if (duplicate) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Company with this registration number or tax ID already exists',
          HttpStatus.CONFLICT,
        );
      }
    }

    const resolvedOwnerId = await this.resolveOwnerForCreateOrUpdate(
      dto.ownerId,
      caller,
      scope,
      true,
    );
    const normalizedDto: CreateCompanyDto =
      resolvedOwnerId !== undefined
        ? {
            ...dto,
            ownerId: resolvedOwnerId ? resolvedOwnerId.toString() : undefined,
          }
        : dto;

    if (normalizedDto.parentCompanyId) {
      const parent = await this.companyRepository.findById(
        new Types.ObjectId(normalizedDto.parentCompanyId),
      );
      if (!parent) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Parent company not found',
          HttpStatus.NOT_FOUND,
        );
      }
      this.assertCompanyAccess(parent, scope);
    }

    const session = await this.connection.startSession();
    let result: CompanyLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const createData = CompanyMapper.toCreateData(normalizedDto, actorId);
        result = await this.companyRepository.create(createData, txSession);

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.COMPANY_CREATED,
            targetId: result._id,
            targetModel: AuditTargetModel.COMPANY,
            details: {
              name: result.name,
              registrationNumber: result.registrationNumber,
              industry: result.industry,
              type: result.type,
              ownerId: result.ownerId?.toString() ?? null,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.invalidateCompanyCaches(result!._id);

    return CompanyMapper.toResponse(result!);
  }

  async list(
    queryDto: ListCompaniesQueryDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<PaginatedResult<CompanyResponse>> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);
    const paginated = await this.companyRepository.findList(queryDto, scope);

    return {
      data: paginated.data.map((company) =>
        CompanyMapper.toResponse(company, null, null, null, {
          canViewFinancial: scope.canViewFinancial,
        }),
      ),
      meta: paginated.meta,
    };
  }

  async getById(
    id: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<CompanyResponse> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const cachedRaw = await this.redisService.get(
      COMPANY_CACHE_KEYS.DETAIL(id.toString()),
    );
    let response: CompanyResponse | null = null;

    if (cachedRaw) {
      try {
        const parsed = JSON.parse(cachedRaw) as
          CachedCompanyDetail | CompanyResponse;
        if ('_v' in parsed && parsed._v === 2 && parsed.company) {
          this.assertCompanyAccess(parsed.company, scope);

          const allowedParent =
            parsed.parentCompany &&
            this.isRecordWithinScope(parsed.parentCompany, scope)
              ? {
                  _id: new Types.ObjectId(parsed.parentCompany.id),
                  name: parsed.parentCompany.name,
                }
              : null;

          response = CompanyMapper.toResponse(
            parsed.company,
            null,
            parsed.owner,
            allowedParent,
            { canViewFinancial: scope.canViewFinancial },
          );
        } else {
          const legacy = parsed as CompanyResponse;
          this.assertCompanyAccess(
            {
              ownerId: legacy.ownerId ?? null,
              createdBy: legacy.createdBy ?? null,
            },
            scope,
          );
          response = {
            ...legacy,
            annualRevenue: scope.canViewFinancial ? legacy.annualRevenue : null,
            parentCompany:
              scope.scopeLevel === 'ORGANIZATION' ? legacy.parentCompany : null,
          };
        }
      } catch (err) {
        if (err instanceof AppError) {
          throw err;
        }
        // Invalid JSON in cache -> fall through to DB
      }
    }

    if (!response) {
      const company = await this.companyRepository.findById(id);
      if (!company) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Company not found',
          HttpStatus.NOT_FOUND,
        );
      }

      this.assertCompanyAccess(company, scope);

      const ownerDoc = company.ownerId
        ? await this.userRepository.findById(company.ownerId)
        : null;
      const ownerRef = ownerDoc
        ? { id: ownerDoc._id.toString(), email: ownerDoc.email }
        : null;

      const parentDoc = company.parentCompanyId
        ? await this.companyRepository.findById(company.parentCompanyId)
        : null;

      const payloadToCache: CachedCompanyDetail = {
        _v: 2,
        company,
        owner: ownerRef,
        parentCompany: parentDoc
          ? {
              id: parentDoc._id.toString(),
              name: parentDoc.name,
              ownerId: parentDoc.ownerId ? parentDoc.ownerId.toString() : null,
              createdBy: parentDoc.createdBy
                ? parentDoc.createdBy.toString()
                : null,
            }
          : null,
      };

      await this.redisService.set(
        COMPANY_CACHE_KEYS.DETAIL(id.toString()),
        JSON.stringify(payloadToCache),
        3600,
      );

      const visibleParent =
        parentDoc && this.isRecordWithinScope(parentDoc, scope)
          ? parentDoc
          : null;

      response = CompanyMapper.toResponse(
        company,
        null,
        ownerRef,
        visibleParent,
        { canViewFinancial: scope.canViewFinancial },
      );
    }

    // Attach scoped primary contact cleanly
    const primaryContact =
      await this.contactRepository.findPrimaryContactByCompanyId(id);
    if (primaryContact && this.isRecordWithinScope(primaryContact, scope)) {
      response.primaryContact = {
        id: primaryContact._id.toString(),
        firstName: primaryContact.firstName,
        lastName: primaryContact.lastName,
        email: primaryContact.email,
        phone: primaryContact.phone,
        jobTitle: primaryContact.jobTitle ?? null,
      };
    } else {
      response.primaryContact = null;
    }

    return response;
  }

  async getCompanyContacts(
    companyId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<ContactResponse[]> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const company = await this.companyRepository.findById(companyId);
    if (!company) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(company, scope);

    const contacts: ContactLean[] =
      await this.contactRepository.findByCompanyId(companyId, scope);
    return contacts.map((c) => ContactMapper.toResponse(c));
  }

  async getRelatedSummary(
    companyId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<CompanyRelatedSummary> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const company = await this.companyRepository.findById(companyId);
    if (!company) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(company, scope);

    const [canLeads, canDeals, canQuotes] = await Promise.all([
      this.authorizationService.hasPermission(
        caller.roleIds,
        PermissionKeys.LEADS_VIEW,
      ),
      this.authorizationService.hasPermission(
        caller.roleIds,
        PermissionKeys.DEALS_VIEW,
      ),
      this.authorizationService.hasPermission(
        caller.roleIds,
        PermissionKeys.QUOTES_VIEW,
      ),
    ]);

    const scopedContacts = await this.contactRepository.findByCompanyId(
      companyId,
      scope,
    );
    const primary = scopedContacts.find((c) => c.isPrimaryContact) ?? null;

    const ownerScopeMatch =
      scope.ownerIds.length === 0
        ? { ownerId: { $in: [] } }
        : scope.scopeLevel === 'ORGANIZATION'
          ? {}
          : {
              $or: [
                { ownerId: { $in: scope.ownerIds } },
                { ownerId: null, createdBy: { $in: scope.ownerIds } },
              ],
            };

    const contactLeadIds = scopedContacts
      .map((c) => c.leadId)
      .filter((lid): lid is Types.ObjectId => Boolean(lid));

    const leadOrConditions: Array<Record<string, unknown>> = [];
    if (contactLeadIds.length > 0) {
      leadOrConditions.push({ _id: { $in: contactLeadIds } });
    }
    if (company.name) {
      leadOrConditions.push({
        companyName: new RegExp(`^${escapeRegExp(company.name)}$`, 'i'),
      });
    }

    const [leads, deals, quotations] = await Promise.all([
      canLeads && leadOrConditions.length > 0
        ? this.leadModel
            .find({
              $and: [
                { deletedAt: null },
                ownerScopeMatch,
                { $or: leadOrConditions },
              ],
            })
            .select(
              '_id firstName lastName email phone status source priority companyName estimatedValue ownerId createdAt',
            )
            .sort({ createdAt: -1 })
            .limit(50)
            .lean()
            .exec()
        : Promise.resolve([]),
      canDeals
        ? this.dealModel
            .find({
              $and: [{ deletedAt: null }, ownerScopeMatch, { companyId }],
            })
            .select(
              '_id title stage status amount currency probability expectedCloseDate ownerId createdAt',
            )
            .sort({ createdAt: -1 })
            .limit(50)
            .lean()
            .exec()
        : Promise.resolve([]),
      canQuotes
        ? this.quotationModel
            .find({
              $and: [{ deletedAt: null }, ownerScopeMatch, { companyId }],
            })
            .select(
              '_id quoteNumber title status approvalStatus grandTotalMinor currency expiryDate ownerId createdAt',
            )
            .sort({ createdAt: -1 })
            .limit(50)
            .lean()
            .exec()
        : Promise.resolve([]),
    ]);

    return {
      contacts: scopedContacts.map((c) => ContactMapper.toResponse(c)),
      primaryContact: primary
        ? {
            id: primary._id.toString(),
            firstName: primary.firstName,
            lastName: primary.lastName,
            email: primary.email,
            phone: primary.phone,
            jobTitle: primary.jobTitle ?? null,
          }
        : null,
      leads: leads.map((l) => ({
        id: l._id.toString(),
        firstName: l.firstName,
        lastName: l.lastName,
        email: l.email,
        phone: l.phone,
        status: l.status,
        source: l.source,
        priority: l.priority,
        companyName: l.companyName ?? null,
        estimatedValue: scope.canViewFinancial
          ? (l.estimatedValue ?? null)
          : null,
        ownerId: l.ownerId ? l.ownerId.toString() : null,
        createdAt: l.createdAt,
      })),
      deals: deals.map((d) => ({
        id: d._id.toString(),
        title: d.title,
        stage: d.stage,
        status: d.status,
        amount: scope.canViewFinancial ? d.amount : null,
        currency: d.currency,
        probability: d.probability,
        expectedCloseDate: d.expectedCloseDate ?? null,
        ownerId: d.ownerId ? d.ownerId.toString() : null,
        createdAt: d.createdAt,
      })),
      quotations: quotations.map((q) => ({
        id: q._id.toString(),
        quoteNumber: q.quoteNumber,
        title: q.title ?? null,
        status: q.status,
        approvalStatus: q.approvalStatus,
        grandTotal: scope.canViewFinancial
          ? Number(((q.grandTotalMinor ?? 0) / 100).toFixed(2))
          : null,
        currency: q.currency,
        expiryDate: q.expiryDate,
        ownerId: q.ownerId ? q.ownerId.toString() : null,
        createdAt: q.createdAt,
      })),
      financialDataHidden: !scope.canViewFinancial,
    };
  }

  async getAuditHistory(
    companyId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const company = await this.companyRepository.findById(companyId);
    if (!company) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(company, scope);

    const logs = await this.auditLogsService.findByTarget(
      AuditTargetModel.COMPANY,
      companyId,
    );

    return logs.map((log) => {
      const record = log as unknown as {
        _id: Types.ObjectId;
        action: string;
        targetId?: Types.ObjectId | null;
        targetModel?: string | null;
        actorId?: Types.ObjectId | null;
        details?: Record<string, unknown>;
        createdAt?: Date;
      };
      return {
        id: record._id.toString(),
        action: record.action,
        targetId: record.targetId ? record.targetId.toString() : null,
        targetModel: record.targetModel ?? null,
        actorId: record.actorId ? record.actorId.toString() : null,
        details: record.details || {},
        createdAt: record.createdAt,
      };
    });
  }

  async update(
    id: Types.ObjectId,
    dto: UpdateCompanyDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<CompanyResponse> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.companyRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(existing, scope);

    const regCheck = dto.registrationNumber ?? dto.taxId;
    if (regCheck) {
      const duplicate = await this.companyRepository.checkDuplicate(
        regCheck,
        null,
        null,
        id,
      );
      if (duplicate) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Company with this registration number already exists',
          HttpStatus.CONFLICT,
        );
      }
    }

    let resolvedOwnerId: Types.ObjectId | null | undefined;
    if (
      dto.ownerId !== undefined &&
      dto.ownerId !== (existing.ownerId?.toString() ?? '')
    ) {
      resolvedOwnerId = await this.resolveOwnerForCreateOrUpdate(
        dto.ownerId,
        caller,
        scope,
        false,
      );
    }

    if (dto.parentCompanyId) {
      await this.validateCompanyHierarchy(
        id,
        new Types.ObjectId(dto.parentCompanyId),
        undefined,
        scope,
      );
    }

    const session = await this.connection.startSession();
    let result: CompanyLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const updateData = CompanyMapper.toUpdateData(dto, actorId);
        if (resolvedOwnerId !== undefined) {
          updateData.ownerId = resolvedOwnerId;
        }
        const updated = await this.companyRepository.updateById(
          id,
          updateData,
          txSession,
        );
        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Company not found',
            HttpStatus.NOT_FOUND,
          );
        }
        result = updated;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.COMPANY_UPDATED,
            targetId: id,
            targetModel: AuditTargetModel.COMPANY,
            details: {
              updatedFields: Object.keys(dto),
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    const linkedContactIds =
      await this.contactRepository.findIdsByCompanyId(id);
    const childCompanyIds =
      dto.name !== undefined &&
      dto.name !== existing.name &&
      typeof this.companyRepository.findIdsByParentCompanyId === 'function'
        ? await this.companyRepository.findIdsByParentCompanyId(id)
        : [];
    await this.invalidateCompanyCaches(id, linkedContactIds);
    if (childCompanyIds.length > 0) {
      await Promise.all(
        childCompanyIds.map((childId) =>
          this.redisService.del(COMPANY_CACHE_KEYS.DETAIL(childId.toString())),
        ),
      );
    }

    return CompanyMapper.toResponse(result!, null, null, null, {
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async softDelete(
    id: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<void> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.companyRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(existing, scope);

    const linkedContactIds =
      await this.contactRepository.findIdsByCompanyId(id);

    const session = await this.connection.startSession();

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        await this.companyRepository.softDelete(id, actorId, txSession);

        // Bug 6 policy: Preserve historical contact records & companyId link reference
        // while clearing active primary-contact flags and auditing the relationship transition.
        const clearedPrimaryCount =
          await this.contactRepository.clearPrimaryForCompanyContacts(
            id,
            actorId,
            txSession,
          );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.COMPANY_DELETED,
            targetId: id,
            targetModel: AuditTargetModel.COMPANY,
            details: {
              name: existing.name,
              linkedContactsCount: linkedContactIds.length,
              clearedPrimaryContactsCount: clearedPrimaryCount,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );

        if (linkedContactIds.length > 0) {
          await this.auditLogsService.createAuditLog(
            {
              actorId,
              action: AuditAction.COMPANY_CONTACTS_UPDATED,
              targetId: id,
              targetModel: AuditTargetModel.COMPANY,
              details: {
                reason:
                  'Company soft-deleted; primary contact flags cleared while preserving historical contact links',
                linkedContactIds: linkedContactIds.map((cid) => cid.toString()),
                clearedPrimaryContactsCount: clearedPrimaryCount,
              },
              ipAddress: metadata.ipAddress,
              userAgent: metadata.userAgent,
            },
            txSession,
          );
        }
      });
    } finally {
      await session.endSession();
    }

    await this.invalidateCompanyCaches(id, linkedContactIds);
  }

  async assignOwner(
    id: Types.ObjectId,
    dto: AssignCompanyDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<CompanyResponse> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.companyRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(existing, scope);

    const newOwnerId = new Types.ObjectId(dto.ownerId);
    await this.assertTargetOwnerAuthorized(newOwnerId, scope);

    const session = await this.connection.startSession();
    let result: CompanyLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const updated = await this.companyRepository.updateOwner(
          id,
          newOwnerId,
          actorId,
          txSession,
        );
        result = updated!;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.COMPANY_ASSIGNED,
            targetId: id,
            targetModel: AuditTargetModel.COMPANY,
            details: {
              previousOwnerId: existing.ownerId?.toString() ?? null,
              newOwnerId: newOwnerId.toString(),
              reason: dto.reason ?? null,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    const linkedContactIds =
      await this.contactRepository.findIdsByCompanyId(id);
    await this.invalidateCompanyCaches(id, linkedContactIds);

    return CompanyMapper.toResponse(result!, null, null, null, {
      canViewFinancial: scope.canViewFinancial,
    });
  }

  async exportCompanies(
    query: ExportCompaniesQueryDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
    res?: Response,
  ): Promise<CompanyResponse[] | void> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const companies = await this.companyRepository.findForExport(query, scope);

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.COMPANY_EXPORTED,
      targetModel: AuditTargetModel.COMPANY,
      targetId: null,
      details: {
        exportedCount: companies.length,
        format: query.format ?? 'csv',
        scopeLevel: scope.scopeLevel,
        statusFilter: query.status ?? null,
        industryFilter: query.industry ?? null,
        typeFilter: query.type ?? null,
        tierFilter: query.tier ?? null,
      },
      ipAddress: metadata.ipAddress,
      userAgent: metadata.userAgent,
    });

    if (query.format === 'json' || !res) {
      return companies.map((c) => {
        const mapped = CompanyMapper.toResponse(c);
        if (!scope.canViewFinancial) {
          return { ...mapped, annualRevenue: 0 };
        }
        return mapped;
      });
    }

    const headers: Array<{ key: string; label: string }> = [
      { key: 'id', label: 'ID' },
      { key: 'name', label: 'Company Name' },
      { key: 'legalName', label: 'Legal Name' },
      { key: 'registrationNumber', label: 'Registration Number' },
      { key: 'taxId', label: 'Tax ID' },
      { key: 'status', label: 'Status' },
      { key: 'industry', label: 'Industry' },
      { key: 'type', label: 'Type' },
      { key: 'tier', label: 'Tier' },
      { key: 'domain', label: 'Domain' },
      { key: 'website', label: 'Website' },
      { key: 'email', label: 'Email' },
      { key: 'phone', label: 'Phone' },
      { key: 'employeeCountRange', label: 'Employee Range' },
      ...(scope.canViewFinancial
        ? [
            { key: 'annualRevenue', label: 'Annual Revenue' },
            { key: 'currency', label: 'Currency' },
          ]
        : []),
      { key: 'city', label: 'City' },
      { key: 'state', label: 'State' },
      { key: 'country', label: 'Country' },
      { key: 'ownerId', label: 'Owner ID' },
      { key: 'tags', label: 'Tags' },
      { key: 'createdAt', label: 'Created At' },
    ];

    const rows: Array<Record<string, unknown>> = companies.map((c) => {
      const addr = (c.address || {}) as {
        city?: string;
        state?: string;
        country?: string;
      };
      return {
        id: c._id.toString(),
        name: c.name,
        legalName: c.legalName ?? '',
        registrationNumber: c.registrationNumber ?? '',
        taxId: c.taxId ?? '',
        status: c.status,
        industry: c.industry,
        type: c.type,
        tier: c.tier,
        domain: c.domain ?? '',
        website: c.website ?? '',
        email: c.email ?? '',
        phone: c.phone ?? '',
        employeeCountRange: c.employeeCountRange ?? '',
        annualRevenue: scope.canViewFinancial ? (c.annualRevenue ?? 0) : '',
        currency: c.currency ?? 'USD',
        city: addr.city ?? '',
        state: addr.state ?? '',
        country: addr.country ?? '',
        ownerId: c.ownerId ? c.ownerId.toString() : '',
        tags: c.tags || [],
        createdAt: c.createdAt ?? '',
      };
    });

    const csv = buildCsvDocument(headers, rows);
    const filename = `companies-export-${new Date().toISOString().slice(0, 10)}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Row-Count', rows.length.toString());
    res.send(csv);
  }

  async addNote(
    companyId: Types.ObjectId,
    dto: AddCompanyNoteDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<CompanyResponse> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const company = await this.companyRepository.findById(companyId);
    if (!company) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(company, scope);

    // Bug 2 fix: Count only active (non-soft-deleted) notes
    const activeNotesCount = (company.notes || []).filter(
      (n) => !n.deletedAt,
    ).length;
    if (activeNotesCount >= COMPANY_MAX_NOTES) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Maximum limit of ${COMPANY_MAX_NOTES} notes reached for this company.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const session = await this.connection.startSession();
    let result: CompanyLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        result = (await this.companyRepository.addNote(
          companyId,
          { content: dto.content, createdBy: actorId },
          txSession,
        ))!;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.COMPANY_NOTE_ADDED,
            targetId: companyId,
            targetModel: AuditTargetModel.COMPANY,
            details: {
              contentPreview: dto.content.slice(0, 50),
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.invalidateCompanyCaches(companyId);

    return CompanyMapper.toResponse(result!);
  }

  async deleteNote(
    companyId: Types.ObjectId,
    noteId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<void> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const company = await this.companyRepository.findById(companyId);
    if (!company) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(company, scope);

    const note = (company.notes || []).find(
      (n) => n._id.equals(noteId) && !n.deletedAt,
    );
    if (!note) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Note not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        await this.companyRepository.softDeleteNote(
          companyId,
          noteId,
          actorId,
          txSession,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.COMPANY_NOTE_DELETED,
            targetId: companyId,
            targetModel: AuditTargetModel.COMPANY,
            details: {
              noteId: noteId.toString(),
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    await this.invalidateCompanyCaches(companyId);
  }

  async uploadDocument(
    companyId: Types.ObjectId,
    file: Express.Multer.File,
    dto: UploadCompanyDocumentDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<CompanyResponse> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const company = await this.companyRepository.findById(companyId);
    if (!company) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(company, scope);

    // Bug 2 fix: Count only active (non-soft-deleted) documents
    const activeDocumentsCount = (company.documents || []).filter(
      (d) => !d.deletedAt,
    ).length;
    if (activeDocumentsCount >= COMPANY_MAX_DOCUMENTS) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Maximum limit of ${COMPANY_MAX_DOCUMENTS} documents reached for this company.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const trustedExtension = assertValidCrmUploadFile(file);

    const { key: fileKey } = await this.storageService.uploadFile(
      file,
      `crm/companies/${companyId.toString()}`,
      [...CRM_DOCUMENT_MIME_TYPES],
      CRM_DOCUMENT_MAX_BYTES,
      trustedExtension,
    );

    const session = await this.connection.startSession();
    let result: CompanyLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        result = (await this.companyRepository.addDocument(
          companyId,
          {
            fileName: dto.fileName || file.originalname,
            fileKey,
            fileType: file.mimetype,
            fileSize: file.size,
            uploadedBy: actorId,
          },
          txSession,
        ))!;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.COMPANY_DOCUMENT_UPLOADED,
            targetId: companyId,
            targetModel: AuditTargetModel.COMPANY,
            details: {
              fileName: dto.fileName || file.originalname,
              fileKey,
              fileSize: file.size,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } catch (error) {
      try {
        await this.storageService.deleteFile(fileKey);
      } catch (s3Error) {
        await this.failedStorageModel.create({
          fileKey,
          operation: StorageOperationType.DELETE,
          status: FailedStorageStatus.PENDING,
          lastError: (s3Error as Error).message,
          nextRetryAt: new Date(Date.now() + 60000),
        });
        this.logger.error(`S3 orphan queued to outbox for ${fileKey}`);
      }
      throw error;
    } finally {
      await session.endSession();
    }

    await this.invalidateCompanyCaches(companyId);

    return CompanyMapper.toResponse(result!);
  }

  async getDocumentDownloadUrl(
    companyId: Types.ObjectId,
    docId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<{ downloadUrl: string; expiresIn: number }> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const company = await this.companyRepository.findById(companyId);
    if (!company) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(company, scope);

    const doc = await this.companyRepository.findDocumentById(companyId, docId);
    if (!doc) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Document not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const downloadUrl = await this.storageService.getSignedDownloadUrl(
      doc.fileKey,
      3600,
      undefined,
      { originalFileName: doc.fileName, disposition: 'attachment' },
    );
    return { downloadUrl, expiresIn: 3600 };
  }

  async deleteDocument(
    companyId: Types.ObjectId,
    docId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<void> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const company = await this.companyRepository.findById(companyId);
    if (!company) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(company, scope);

    const doc = await this.companyRepository.findDocumentById(companyId, docId);
    if (!doc) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Document not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        await this.companyRepository.softDeleteDocument(
          companyId,
          docId,
          actorId,
          txSession,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.COMPANY_DOCUMENT_DELETED,
            targetId: companyId,
            targetModel: AuditTargetModel.COMPANY,
            details: {
              docId: docId.toString(),
              fileKey: doc.fileKey,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    try {
      await this.storageService.deleteFile(doc.fileKey);
    } catch (s3Error) {
      await this.failedStorageModel.create({
        fileKey: doc.fileKey,
        operation: StorageOperationType.DELETE,
        status: FailedStorageStatus.PENDING,
        lastError: (s3Error as Error).message,
        nextRetryAt: new Date(Date.now() + 60000),
      });
      this.logger.warn(
        `S3 physical deletion failed for ${doc.fileKey}, queued to outbox.`,
      );
    }

    await this.invalidateCompanyCaches(companyId);
  }

  async logActivity(
    companyId: Types.ObjectId,
    dto: LogCompanyActivityDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<CrmActivityLean> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const company = await this.companyRepository.findById(companyId);
    if (!company) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(company, scope);

    const session = await this.connection.startSession();
    let activity: CrmActivityLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        activity = await this.crmActivityRepository.create(
          {
            entityType: ActivityEntityType.COMPANY,
            entityId: companyId,
            type: dto.type,
            subject: dto.subject.trim(),
            description: dto.description ? dto.description.trim() : null,
            activityDate:
              dto.activityDate || dto.performedAt
                ? new Date(dto.activityDate || dto.performedAt!)
                : new Date(),
            durationMinutes: dto.durationMinutes ?? 0,
            outcome: dto.outcome ?? null,
            performedBy: actorId,
            deletedAt: null,
          },
          txSession,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.COMPANY_ACTIVITY_LOGGED,
            targetId: companyId,
            targetModel: AuditTargetModel.COMPANY,
            details: {
              activityId: activity._id.toString(),
              type: activity.type,
              subject: activity.subject,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );
      });
    } finally {
      await session.endSession();
    }

    return activity!;
  }

  async getActivities(
    companyId: Types.ObjectId,
    queryDto: PaginationQueryDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<PaginatedResult<CrmActivityLean>> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const company = await this.companyRepository.findById(companyId);
    if (!company) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(company, scope);

    return this.crmActivityRepository.findTimeline(
      ActivityEntityType.COMPANY,
      companyId,
      queryDto,
    );
  }

  async updateActivity(
    companyId: Types.ObjectId,
    activityId: Types.ObjectId,
    dto: UpdateCompanyActivityDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<CrmActivityLean> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const company = await this.companyRepository.findById(companyId);
    if (!company) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(company, scope);

    const activity = await this.crmActivityRepository.findById(activityId);
    if (!activity || !activity.entityId.equals(companyId)) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Activity not found for this company',
        HttpStatus.NOT_FOUND,
      );
    }

    const isAdmin = await this.isUserAdmin(actorId);
    if (!isAdmin && !activity.performedBy.equals(actorId)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You can only edit activities logged by yourself',
        HttpStatus.FORBIDDEN,
      );
    }

    const updateData: Partial<CrmActivity> = {};
    if (dto.subject !== undefined) updateData.subject = dto.subject.trim();
    if (dto.description !== undefined)
      updateData.description = dto.description ? dto.description.trim() : null;
    if (dto.durationMinutes !== undefined)
      updateData.durationMinutes = dto.durationMinutes;
    if (dto.outcome !== undefined) updateData.outcome = dto.outcome;
    const dateToUpdate = dto.activityDate || dto.performedAt;
    if (dateToUpdate !== undefined)
      updateData.activityDate = new Date(dateToUpdate);

    const updated = await this.crmActivityRepository.updateById(
      activityId,
      updateData,
    );
    return updated!;
  }

  async deleteActivity(
    companyId: Types.ObjectId,
    activityId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<void> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const company = await this.companyRepository.findById(companyId);
    if (!company) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Company not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertCompanyAccess(company, scope);

    const activity = await this.crmActivityRepository.findById(activityId);
    if (!activity || !activity.entityId.equals(companyId)) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Activity not found for this company',
        HttpStatus.NOT_FOUND,
      );
    }

    const isAdmin = await this.isUserAdmin(actorId);
    if (!isAdmin && !activity.performedBy.equals(actorId)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You can only delete activities logged by yourself',
        HttpStatus.FORBIDDEN,
      );
    }

    await this.crmActivityRepository.softDelete(activityId, actorId);
  }
}
