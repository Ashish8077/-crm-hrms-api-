import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Types, ClientSession, Model } from 'mongoose';
import type { Response } from 'express';
import { ContactRepository } from './repositories/contact.repository';
import {
  ContactLean,
  ContactMapper,
  ContactResponse,
  ContactCompanyRef,
} from './mappers/contact.mapper';
import { CompanyRepository } from '../companies/repositories/company.repository';
import { COMPANY_CACHE_KEYS } from '../companies/constants/company.constant';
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
import { CreateContactDto } from './dto/create-contact.dto';
import { UpdateContactDto } from './dto/update-contact.dto';
import { ListContactsQueryDto } from './dto/list-contacts-query.dto';
import { ExportContactsQueryDto } from './dto/export-contacts-query.dto';
import { LinkCompanyDto } from './dto/link-company.dto';
import { AssignContactDto } from './dto/assign-contact.dto';
import { AddContactNoteDto } from './dto/add-contact-note.dto';
import { LogContactActivityDto } from './dto/log-contact-activity.dto';
import { UpdateContactActivityDto } from './dto/update-contact-activity.dto';
import { UploadContactDocumentDto } from './dto/upload-contact-document.dto';
import { CheckDuplicateContactDto } from './dto/check-duplicate-contact.dto';
import {
  CONTACT_MAX_DOCUMENTS,
  CONTACT_MAX_NOTES,
  CONTACT_CACHE_KEYS,
} from './constants/contact.constant';
import {
  CrmActivityRepository,
  CrmActivityLean,
} from '../../common/repositories/crm-activity.repository';
import {
  ActivityEntityType,
  CrmActivity,
} from '../../common/schemas/crm-activity.schema';
import { normalizeEmail } from '../../common/utils/string-normalization.util';
import { PaginationQueryDto } from '../../common/pagination/dto/pagination-query.dto';
import { RoleRepository } from '../roles/repositories/role.repository';
import { SystemRole } from '../roles/constants/role.constant';
import { buildCsvDocument } from '../../common/utils/csv-export.util';
import { escapeRegExp } from '../../common/utils/regex.util';
import { Lead, LeadDocumentType } from '../leads/schemas/lead.schema';
import { Deal, DealDocumentType } from '../deals/schemas/deal.schema';
import {
  assertValidCrmUploadFile,
  CRM_DOCUMENT_MAX_BYTES,
  CRM_DOCUMENT_MIME_TYPES,
} from '../../common/utils/crm-document-upload.util';

const MAX_PRIMARY_CONTACT_TX_RETRIES = 3;

interface CachedContactDetail {
  _v: 2;
  contact: ContactLean;
  company:
    | (ContactCompanyRef & {
        ownerId?: string | null;
        createdBy?: string | null;
      })
    | null;
  owner: { id: string; email?: string } | null;
}

export interface ContactRelatedSummary {
  company: ContactResponse['company'];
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
  financialDataHidden: boolean;
}

@Injectable()
export class ContactsService {
  private readonly logger = new Logger(ContactsService.name);

  constructor(
    private readonly contactRepository: ContactRepository,
    private readonly companyRepository: CompanyRepository,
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

  private assertContactAccess(
    contact: {
      ownerId?: Types.ObjectId | string | null;
      createdBy?: Types.ObjectId | string | null;
    },
    scope: DataScope,
  ): void {
    if (!this.isRecordWithinScope(contact, scope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You do not have access to this contact within your data scope',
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

    if (requestedOwnerId === undefined || requestedOwnerId === '') {
      if (isCreate && scope.scopeLevel === 'SELF') {
        return new Types.ObjectId(caller.userId);
      }
      return requestedOwnerId === '' ? null : undefined;
    }

    if (requestedOwnerId === null) {
      const canAssign = await this.authorizationService.hasPermission(
        caller.roleIds,
        PermissionKeys.CONTACTS_ASSIGN,
      );
      if (!canAssign && scope.scopeLevel === 'SELF') {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permission. Unassigning contact ownership requires contacts.assign',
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
        PermissionKeys.CONTACTS_ASSIGN,
      );
      if (!canAssign) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'Insufficient permission. Assigning contacts to another user requires contacts.assign',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    await this.assertTargetOwnerAuthorized(targetOwnerId, scope);
    return targetOwnerId;
  }

  private async validateCompany(
    companyId: Types.ObjectId,
    scope?: DataScope,
    session?: ClientSession,
  ): Promise<void> {
    const company = await this.companyRepository.findById(companyId, session);
    if (!company) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot link contact to a non-existent or deleted company',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (scope && !this.isRecordWithinScope(company, scope)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'You do not have access to the target company within your data scope',
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private isRetryablePrimaryContactError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const mongoErr = error as {
      code?: number;
      message?: string;
      hasErrorLabel?: (label: string) => boolean;
      errorLabels?: string[];
    };
    if (
      mongoErr.code === 112 ||
      mongoErr.hasErrorLabel?.('TransientTransactionError') ||
      mongoErr.errorLabels?.includes('TransientTransactionError')
    ) {
      return true;
    }
    if (
      mongoErr.code === 11000 &&
      mongoErr.message?.includes('uniq_company_active_primary_contact')
    ) {
      return true;
    }
    return false;
  }

  private async runWithPrimaryContactRetry<T>(
    operation: (session: ClientSession) => Promise<T>,
  ): Promise<T> {
    for (
      let attempt = 1;
      attempt <= MAX_PRIMARY_CONTACT_TX_RETRIES;
      attempt++
    ) {
      const session = await this.connection.startSession();
      try {
        let output!: T;
        await session.withTransaction(async (txSession: ClientSession) => {
          output = await operation(txSession);
        });
        return output;
      } catch (err: unknown) {
        if (this.isRetryablePrimaryContactError(err)) {
          if (attempt < MAX_PRIMARY_CONTACT_TX_RETRIES) {
            this.logger.warn(
              `Concurrent primary contact conflict on attempt ${attempt}, retrying...`,
            );
            continue;
          }
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Concurrent primary contact update detected for this company. Please retry.',
            HttpStatus.CONFLICT,
          );
        }
        throw err;
      } finally {
        await session.endSession();
      }
    }

    throw new AppError(
      ErrorCode.RESOURCE_ALREADY_EXISTS,
      'Concurrent primary contact update detected for this company. Please retry.',
      HttpStatus.CONFLICT,
    );
  }

  private async invalidateContactAndCompanyCaches(
    contactId: Types.ObjectId,
    companyIds: Array<Types.ObjectId | string | null | undefined>,
  ): Promise<void> {
    const keys = new Set<string>([
      CONTACT_CACHE_KEYS.DETAIL(contactId.toString()),
    ]);
    for (const cid of companyIds) {
      if (cid) {
        const cidStr = cid.toString();
        keys.add(COMPANY_CACHE_KEYS.CONTACTS(cidStr));
        keys.add(COMPANY_CACHE_KEYS.DETAIL(cidStr));
      }
    }
    await Promise.all(Array.from(keys).map((k) => this.redisService.del(k)));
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

  async checkDuplicate(
    dto: CheckDuplicateContactDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<{
    exists: boolean;
    duplicateId?: string;
    outsideScope?: boolean;
  }> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const duplicate = await this.contactRepository.checkDuplicate(
      dto.email,
      dto.phone,
    );
    if (!duplicate) {
      return { exists: false };
    }

    if (!this.isRecordWithinScope(duplicate, scope)) {
      return {
        exists: true,
        outsideScope: true,
      };
    }

    return { exists: true, duplicateId: duplicate._id.toString() };
  }

  async create(
    dto: CreateContactDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<ContactResponse> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const normalizedEmail = normalizeEmail(dto.email)!;
    const allEmails = [normalizedEmail];
    if (dto.alternateEmail) allEmails.push(dto.alternateEmail);
    if (dto.additionalEmails) {
      allEmails.push(...dto.additionalEmails.map((e) => e.value));
    }

    const collision =
      await this.contactRepository.checkEmailCollision(allEmails);
    if (collision) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        'Contact with this email address already exists',
        HttpStatus.CONFLICT,
      );
    }

    if (dto.phone) {
      const phoneDup = await this.contactRepository.checkDuplicate(
        null,
        dto.phone,
      );
      if (phoneDup) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Contact with this phone number already exists',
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
    const normalizedDto: CreateContactDto =
      resolvedOwnerId !== undefined
        ? {
            ...dto,
            ownerId: resolvedOwnerId ? resolvedOwnerId.toString() : undefined,
          }
        : dto;

    const targetCompanyId = normalizedDto.companyId
      ? new Types.ObjectId(normalizedDto.companyId)
      : null;

    if (targetCompanyId) {
      await this.validateCompany(targetCompanyId, scope);
    }

    const result = await this.runWithPrimaryContactRetry(
      async (txSession: ClientSession) => {
        if (targetCompanyId) {
          await this.validateCompany(targetCompanyId, scope, txSession);
          // Bug 1 fix: Correctly unset previous active primary contact inside transaction
          // before creating the new primary contact.
          if (normalizedDto.isPrimaryContact) {
            await this.contactRepository.unsetPrimaryContactForCompany(
              targetCompanyId,
              actorId,
              txSession,
            );
          }
        }

        const createData = ContactMapper.toCreateData(normalizedDto, actorId);
        const created = await this.contactRepository.create(
          createData,
          txSession,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.CONTACT_CREATED,
            targetId: created._id,
            targetModel: AuditTargetModel.CONTACT,
            details: {
              name: `${created.firstName} ${created.lastName}`,
              email: created.email,
              companyId: created.companyId?.toString() ?? null,
              isPrimaryContact: created.isPrimaryContact,
              ownerId: created.ownerId?.toString() ?? null,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );

        return created;
      },
    );

    await this.invalidateContactAndCompanyCaches(
      result._id,
      targetCompanyId ? [targetCompanyId] : [],
    );

    return ContactMapper.toResponse(result);
  }

  async list(
    queryDto: ListContactsQueryDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<PaginatedResult<ContactResponse>> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);
    const paginated = await this.contactRepository.findList(queryDto, scope);

    // Enrich company display safely with batch lookup (avoids N+1 queries)
    const companyIds = Array.from(
      new Set(
        paginated.data
          .map((c) => c.companyId?.toString())
          .filter((cid): cid is string => Boolean(cid)),
      ),
    ).map((cid) => new Types.ObjectId(cid));

    const companyMap = new Map<string, ContactCompanyRef>();
    if (companyIds.length > 0 && this.companyRepository.findByIds) {
      const companies = await this.companyRepository.findByIds(companyIds);
      for (const comp of companies) {
        if (this.isRecordWithinScope(comp, scope)) {
          companyMap.set(comp._id.toString(), {
            _id: comp._id,
            name: comp.name,
            domain: comp.domain ?? null,
            deletedAt: comp.deletedAt ?? null,
          });
        }
      }
    }

    return {
      data: paginated.data.map((contact) => {
        const compRef = contact.companyId
          ? (companyMap.get(contact.companyId.toString()) ?? null)
          : null;
        return ContactMapper.toResponse(contact, compRef);
      }),
      meta: paginated.meta,
    };
  }

  private isCanonicalCompanyVisible(
    company: {
      deletedAt?: Date | null;
      ownerId?: Types.ObjectId | string | null;
      createdBy?: Types.ObjectId | string | null;
    } | null,
    scope: DataScope,
  ): boolean {
    if (!company) return false;
    if (company.deletedAt && !company.ownerId && !company.createdBy) {
      return true;
    }
    return this.isRecordWithinScope(company, scope);
  }

  private async resolveCanonicalCompanyForCache(
    companyId: Types.ObjectId,
  ): Promise<{
    companyRef: ContactCompanyRef;
    companyOwnerId: string | null;
    companyCreatedBy: string | null;
  }> {
    const activeCompany = await this.companyRepository.findById(companyId);
    const companyDoc =
      activeCompany ??
      (this.companyRepository.findByIdIncludingDeleted
        ? await this.companyRepository.findByIdIncludingDeleted(companyId)
        : null);

    if (!companyDoc) {
      return {
        companyRef: {
          _id: companyId,
          name: '[Archived Company]',
          domain: null,
          deletedAt: new Date(),
        },
        companyOwnerId: null,
        companyCreatedBy: null,
      };
    }

    return {
      companyRef: {
        _id: companyDoc._id,
        name: companyDoc.name,
        domain: companyDoc.domain ?? null,
        deletedAt: companyDoc.deletedAt ?? null,
      },
      companyOwnerId: companyDoc.ownerId ? companyDoc.ownerId.toString() : null,
      companyCreatedBy: companyDoc.createdBy
        ? companyDoc.createdBy.toString()
        : null,
    };
  }

  async getById(
    id: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<ContactResponse> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const cachedRaw = await this.redisService.get(
      CONTACT_CACHE_KEYS.DETAIL(id.toString()),
    );
    if (cachedRaw) {
      try {
        const parsed = JSON.parse(cachedRaw) as
          CachedContactDetail | ContactResponse;
        if ('_v' in parsed && parsed._v === 2 && parsed.contact) {
          this.assertContactAccess(parsed.contact, scope);
          const visibleCompany = this.isCanonicalCompanyVisible(
            parsed.company,
            scope,
          )
            ? parsed.company
            : null;
          return ContactMapper.toResponse(
            parsed.contact,
            visibleCompany,
            parsed.owner,
          );
        } else {
          const legacy = parsed as ContactResponse;
          this.assertContactAccess(
            {
              ownerId: legacy.ownerId ?? null,
              createdBy: legacy.createdBy ?? null,
            },
            scope,
          );
          return {
            ...legacy,
            company:
              scope.scopeLevel === 'ORGANIZATION' ? legacy.company : null,
          };
        }
      } catch (err) {
        if (err instanceof AppError) {
          throw err;
        }
        // Invalid JSON -> fall through to DB
      }
    }

    const contact = await this.contactRepository.findById(id);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }

    this.assertContactAccess(contact, scope);

    let canonicalCompany: {
      companyRef: ContactCompanyRef | null;
      companyOwnerId: string | null;
      companyCreatedBy: string | null;
    } = {
      companyRef: null,
      companyOwnerId: null,
      companyCreatedBy: null,
    };

    if (contact.companyId) {
      canonicalCompany = await this.resolveCanonicalCompanyForCache(
        contact.companyId,
      );
    }

    const ownerDoc = contact.ownerId
      ? await this.userRepository.findById(contact.ownerId)
      : null;
    const ownerRef = ownerDoc
      ? { id: ownerDoc._id.toString(), email: ownerDoc.email }
      : null;

    const cachePayload: CachedContactDetail = {
      _v: 2,
      contact,
      company: canonicalCompany.companyRef
        ? {
            ...canonicalCompany.companyRef,
            ownerId: canonicalCompany.companyOwnerId,
            createdBy: canonicalCompany.companyCreatedBy,
          }
        : null,
      owner: ownerRef,
    };

    await this.redisService.set(
      CONTACT_CACHE_KEYS.DETAIL(id.toString()),
      JSON.stringify(cachePayload),
      3600,
    );

    const visibleCompany = this.isCanonicalCompanyVisible(
      cachePayload.company,
      scope,
    )
      ? canonicalCompany.companyRef
      : null;

    return ContactMapper.toResponse(contact, visibleCompany, ownerRef);
  }

  async getRelatedSummary(
    contactId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<ContactRelatedSummary> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(contactId);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    const [canLeads, canDeals] = await Promise.all([
      this.authorizationService.hasPermission(
        caller.roleIds,
        PermissionKeys.LEADS_VIEW,
      ),
      this.authorizationService.hasPermission(
        caller.roleIds,
        PermissionKeys.DEALS_VIEW,
      ),
    ]);

    let visibleCompanyRef: ContactCompanyRef | null = null;
    if (contact.companyId) {
      const canonical = await this.resolveCanonicalCompanyForCache(
        contact.companyId,
      );
      if (
        this.isCanonicalCompanyVisible(
          {
            deletedAt: canonical.companyRef.deletedAt ?? null,
            ownerId: canonical.companyOwnerId,
            createdBy: canonical.companyCreatedBy,
          },
          scope,
        )
      ) {
        visibleCompanyRef = canonical.companyRef;
      }
    }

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

    const leadOrConditions: Array<Record<string, unknown>> = [];
    if (contact.leadId) {
      leadOrConditions.push({ _id: contact.leadId });
    }
    if (contact.email) {
      leadOrConditions.push({
        email: new RegExp(`^${escapeRegExp(contact.email)}$`, 'i'),
      });
    }

    const [leads, deals] = await Promise.all([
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
            .limit(20)
            .lean()
            .exec()
        : Promise.resolve([]),
      canDeals
        ? this.dealModel
            .find({
              $and: [{ deletedAt: null }, ownerScopeMatch, { contactId }],
            })
            .select(
              '_id title stage status amount currency probability expectedCloseDate ownerId createdAt',
            )
            .sort({ createdAt: -1 })
            .limit(50)
            .lean()
            .exec()
        : Promise.resolve([]),
    ]);

    return {
      company: visibleCompanyRef
        ? {
            id: visibleCompanyRef._id.toString(),
            name: visibleCompanyRef.name,
            domain: visibleCompanyRef.domain ?? null,
            isDeleted: !!visibleCompanyRef.deletedAt,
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
      financialDataHidden: !scope.canViewFinancial,
    };
  }

  async getAuditHistory(
    contactId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(contactId);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    const logs = await this.auditLogsService.findByTarget(
      AuditTargetModel.CONTACT,
      contactId,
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
    dto: UpdateContactDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<ContactResponse> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.contactRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(existing, scope);

    if (dto.email || dto.alternateEmail || dto.additionalEmails) {
      const allEmails: string[] = [];
      if (dto.email) allEmails.push(dto.email);
      if (dto.alternateEmail) allEmails.push(dto.alternateEmail);
      if (dto.additionalEmails)
        allEmails.push(...dto.additionalEmails.map((e) => e.value));

      const collision = await this.contactRepository.checkEmailCollision(
        allEmails,
        id,
      );
      if (collision) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Another contact with this email address already exists',
          HttpStatus.CONFLICT,
        );
      }
    }

    if (dto.phone) {
      const phoneDup = await this.contactRepository.checkDuplicate(
        null,
        dto.phone,
        id,
      );
      if (phoneDup) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Another contact with this phone number already exists',
          HttpStatus.CONFLICT,
        );
      }
    }

    if (
      dto.ownerId !== undefined &&
      dto.ownerId !== (existing.ownerId?.toString() ?? '')
    ) {
      await this.resolveOwnerForCreateOrUpdate(
        dto.ownerId,
        caller,
        scope,
        false,
      );
    }

    const effectiveCompanyId =
      dto.companyId !== undefined
        ? dto.companyId
          ? new Types.ObjectId(dto.companyId)
          : null
        : (existing.companyId ?? null);

    if (dto.companyId) {
      await this.validateCompany(new Types.ObjectId(dto.companyId), scope);
    } else if (dto.isPrimaryContact && effectiveCompanyId) {
      // Bug 6: Reject setting primary contact on a soft-deleted company
      await this.validateCompany(effectiveCompanyId, scope);
    }

    const result = await this.runWithPrimaryContactRetry(
      async (txSession: ClientSession) => {
        if (
          effectiveCompanyId &&
          (dto.isPrimaryContact === true ||
            (dto.companyId && existing.isPrimaryContact))
        ) {
          await this.contactRepository.unsetPrimaryContactForCompany(
            effectiveCompanyId,
            actorId,
            txSession,
            id,
          );
        }

        const updateData = ContactMapper.toUpdateData(dto, actorId);
        if (dto.companyId === null || dto.companyId === '') {
          updateData.isPrimaryContact = false;
        }

        const updated = await this.contactRepository.updateById(
          id,
          updateData,
          txSession,
        );
        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Contact not found',
            HttpStatus.NOT_FOUND,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.CONTACT_UPDATED,
            targetId: id,
            targetModel: AuditTargetModel.CONTACT,
            details: {
              updatedFields: Object.keys(dto),
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );

        return updated;
      },
    );

    await this.invalidateContactAndCompanyCaches(id, [
      existing.companyId,
      effectiveCompanyId,
    ]);

    return ContactMapper.toResponse(result);
  }

  async softDelete(
    id: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<void> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const existing = await this.contactRepository.findById(id);
    if (!existing) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(existing, scope);

    const session = await this.connection.startSession();

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        await this.contactRepository.softDelete(id, actorId, txSession);

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.CONTACT_DELETED,
            targetId: id,
            targetModel: AuditTargetModel.CONTACT,
            details: {
              name: `${existing.firstName} ${existing.lastName}`,
              email: existing.email,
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

    await this.invalidateContactAndCompanyCaches(id, [existing.companyId]);
  }

  async linkCompany(
    contactId: Types.ObjectId,
    dto: LinkCompanyDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<ContactResponse> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(contactId);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    const targetCompanyId = new Types.ObjectId(dto.companyId);
    await this.validateCompany(targetCompanyId, scope);

    const oldCompanyId = contact.companyId;
    const isPrimary = dto.isPrimaryContact ?? false;

    const result = await this.runWithPrimaryContactRetry(
      async (txSession: ClientSession) => {
        const updated = await this.contactRepository.transferCompanyAndPrimary(
          contactId,
          targetCompanyId,
          isPrimary,
          dto.jobTitle,
          dto.department,
          actorId,
          txSession,
        );

        if (!updated) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Contact transfer failed',
            HttpStatus.NOT_FOUND,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.CONTACT_COMPANY_LINKED,
            targetId: contactId,
            targetModel: AuditTargetModel.CONTACT,
            details: {
              previousCompanyId: oldCompanyId?.toString() ?? null,
              newCompanyId: targetCompanyId.toString(),
              isPrimaryContact: isPrimary,
              scopeLevel: scope.scopeLevel,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          txSession,
        );

        return updated;
      },
    );

    await this.invalidateContactAndCompanyCaches(contactId, [
      oldCompanyId,
      targetCompanyId,
    ]);

    return ContactMapper.toResponse(result);
  }

  async unlinkCompany(
    contactId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<ContactResponse> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(contactId);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    const oldCompanyId = contact.companyId;

    const session = await this.connection.startSession();
    let result: ContactLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const updated = await this.contactRepository.unlinkCompany(
          contactId,
          actorId,
          txSession,
        );
        result = updated!;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.CONTACT_COMPANY_UNLINKED,
            targetId: contactId,
            targetModel: AuditTargetModel.CONTACT,
            details: {
              previousCompanyId: oldCompanyId?.toString() ?? null,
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

    await this.invalidateContactAndCompanyCaches(contactId, [oldCompanyId]);

    return ContactMapper.toResponse(result!);
  }

  async assignOwner(
    id: Types.ObjectId,
    dto: AssignContactDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<ContactResponse> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(id);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    const newOwnerId = new Types.ObjectId(dto.ownerId);
    await this.assertTargetOwnerAuthorized(newOwnerId, scope);

    const session = await this.connection.startSession();
    let result: ContactLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        const updated = await this.contactRepository.updateOwner(
          id,
          newOwnerId,
          actorId,
          txSession,
        );
        result = updated!;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.CONTACT_ASSIGNED,
            targetId: id,
            targetModel: AuditTargetModel.CONTACT,
            details: {
              previousOwnerId: contact.ownerId?.toString() ?? null,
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

    await this.invalidateContactAndCompanyCaches(id, [contact.companyId]);

    return ContactMapper.toResponse(result!);
  }

  async exportContacts(
    query: ExportContactsQueryDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
    res?: Response,
  ): Promise<ContactResponse[] | void> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contacts = await this.contactRepository.findForExport(query, scope);

    await this.auditLogsService.createAuditLog({
      actorId,
      action: AuditAction.CONTACT_EXPORTED,
      targetModel: AuditTargetModel.CONTACT,
      targetId: null,
      details: {
        exportedCount: contacts.length,
        format: query.format ?? 'csv',
        scopeLevel: scope.scopeLevel,
        statusFilter: query.status ?? null,
        decisionRoleFilter: query.decisionRole ?? null,
        companyFilter: query.companyId ?? null,
      },
      ipAddress: metadata.ipAddress,
      userAgent: metadata.userAgent,
    });

    if (query.format === 'json' || !res) {
      return contacts.map((c) => ContactMapper.toResponse(c));
    }

    const headers: Array<{ key: string; label: string }> = [
      { key: 'id', label: 'ID' },
      { key: 'firstName', label: 'First Name' },
      { key: 'lastName', label: 'Last Name' },
      { key: 'email', label: 'Email' },
      { key: 'phone', label: 'Phone' },
      { key: 'mobilePhone', label: 'Mobile Phone' },
      { key: 'workPhone', label: 'Work Phone' },
      { key: 'jobTitle', label: 'Job Title' },
      { key: 'department', label: 'Department' },
      { key: 'decisionRole', label: 'Decision Role' },
      { key: 'isPrimaryContact', label: 'Primary Contact' },
      { key: 'status', label: 'Status' },
      { key: 'companyId', label: 'Company ID' },
      { key: 'ownerId', label: 'Owner ID' },
      { key: 'city', label: 'City' },
      { key: 'state', label: 'State' },
      { key: 'country', label: 'Country' },
      { key: 'tags', label: 'Tags' },
      { key: 'createdAt', label: 'Created At' },
    ];

    const rows: Array<Record<string, unknown>> = contacts.map((c) => {
      const addr = (c.address || {}) as {
        city?: string;
        state?: string;
        country?: string;
      };
      return {
        id: c._id.toString(),
        firstName: c.firstName,
        lastName: c.lastName,
        email: c.email,
        phone: c.phone,
        mobilePhone: c.mobilePhone ?? '',
        workPhone: c.workPhone ?? '',
        jobTitle: c.jobTitle ?? '',
        department: c.department ?? '',
        decisionRole: c.decisionRole,
        isPrimaryContact: Boolean(c.isPrimaryContact),
        status: c.status,
        companyId: c.companyId ? c.companyId.toString() : '',
        ownerId: c.ownerId ? c.ownerId.toString() : '',
        city: addr.city ?? '',
        state: addr.state ?? '',
        country: addr.country ?? '',
        tags: c.tags || [],
        createdAt: c.createdAt ?? '',
      };
    });

    const csv = buildCsvDocument(headers, rows);
    const filename = `contacts-export-${new Date().toISOString().slice(0, 10)}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Row-Count', rows.length.toString());
    res.send(csv);
  }

  async addNote(
    contactId: Types.ObjectId,
    dto: AddContactNoteDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<ContactResponse> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(contactId);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    // Bug 2 fix: Count only active (non-soft-deleted) notes
    const activeNotesCount = (contact.notes || []).filter(
      (n) => !n.deletedAt,
    ).length;
    if (activeNotesCount >= CONTACT_MAX_NOTES) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Maximum limit of ${CONTACT_MAX_NOTES} notes reached for this contact.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const session = await this.connection.startSession();
    let result: ContactLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        result = (await this.contactRepository.addNote(
          contactId,
          { content: dto.content, createdBy: actorId },
          txSession,
        ))!;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.CONTACT_NOTE_ADDED,
            targetId: contactId,
            targetModel: AuditTargetModel.CONTACT,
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

    await this.invalidateContactAndCompanyCaches(contactId, []);
    return ContactMapper.toResponse(result!);
  }

  async deleteNote(
    contactId: Types.ObjectId,
    noteId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<void> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(contactId);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    const note = (contact.notes || []).find(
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
        await this.contactRepository.softDeleteNote(
          contactId,
          noteId,
          actorId,
          txSession,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.CONTACT_NOTE_DELETED,
            targetId: contactId,
            targetModel: AuditTargetModel.CONTACT,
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

    await this.invalidateContactAndCompanyCaches(contactId, []);
  }

  async uploadDocument(
    contactId: Types.ObjectId,
    file: Express.Multer.File,
    dto: UploadContactDocumentDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<ContactResponse> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(contactId);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    // Bug 2 fix: Count only active (non-soft-deleted) documents
    const activeDocumentsCount = (contact.documents || []).filter(
      (d) => !d.deletedAt,
    ).length;
    if (activeDocumentsCount >= CONTACT_MAX_DOCUMENTS) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Maximum limit of ${CONTACT_MAX_DOCUMENTS} documents reached for this contact.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const trustedExtension = assertValidCrmUploadFile(file);

    const { key: fileKey } = await this.storageService.uploadFile(
      file,
      `crm/contacts/${contactId.toString()}`,
      [...CRM_DOCUMENT_MIME_TYPES],
      CRM_DOCUMENT_MAX_BYTES,
      trustedExtension,
    );

    const session = await this.connection.startSession();
    let result: ContactLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        result = (await this.contactRepository.addDocument(
          contactId,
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
            action: AuditAction.CONTACT_DOCUMENT_UPLOADED,
            targetId: contactId,
            targetModel: AuditTargetModel.CONTACT,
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

    await this.invalidateContactAndCompanyCaches(contactId, []);
    return ContactMapper.toResponse(result!);
  }

  async getDocumentDownloadUrl(
    contactId: Types.ObjectId,
    docId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<{ downloadUrl: string; expiresIn: number }> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(contactId);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    const doc = await this.contactRepository.findDocumentById(contactId, docId);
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
    contactId: Types.ObjectId,
    docId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<void> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(contactId);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    const doc = await this.contactRepository.findDocumentById(contactId, docId);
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
        await this.contactRepository.softDeleteDocument(
          contactId,
          docId,
          actorId,
          txSession,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.CONTACT_DOCUMENT_DELETED,
            targetId: contactId,
            targetModel: AuditTargetModel.CONTACT,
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

    await this.invalidateContactAndCompanyCaches(contactId, []);
  }

  async logActivity(
    contactId: Types.ObjectId,
    dto: LogContactActivityDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<CrmActivityLean> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(contactId);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    const session = await this.connection.startSession();
    let activity: CrmActivityLean;

    try {
      await session.withTransaction(async (txSession: ClientSession) => {
        activity = await this.crmActivityRepository.create(
          {
            entityType: ActivityEntityType.CONTACT,
            entityId: contactId,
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
            action: AuditAction.CONTACT_ACTIVITY_LOGGED,
            targetId: contactId,
            targetModel: AuditTargetModel.CONTACT,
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
    contactId: Types.ObjectId,
    queryDto: PaginationQueryDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<PaginatedResult<CrmActivityLean>> {
    const { caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(contactId);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    return this.crmActivityRepository.findTimeline(
      ActivityEntityType.CONTACT,
      contactId,
      queryDto,
    );
  }

  async updateActivity(
    contactId: Types.ObjectId,
    activityId: Types.ObjectId,
    dto: UpdateContactActivityDto,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<CrmActivityLean> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(contactId);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    const activity = await this.crmActivityRepository.findById(activityId);
    if (!activity || !activity.entityId.equals(contactId)) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Activity not found for this contact',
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
    contactId: Types.ObjectId,
    activityId: Types.ObjectId,
    actorOrCaller: AuthenticatedUser | Types.ObjectId,
  ): Promise<void> {
    const { actorId, caller } = await this.normalizeCaller(actorOrCaller);
    const scope = await this.dataScopeService.resolveCallerDataScope(caller);

    const contact = await this.contactRepository.findById(contactId);
    if (!contact) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Contact not found',
        HttpStatus.NOT_FOUND,
      );
    }
    this.assertContactAccess(contact, scope);

    const activity = await this.crmActivityRepository.findById(activityId);
    if (!activity || !activity.entityId.equals(contactId)) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Activity not found for this contact',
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
