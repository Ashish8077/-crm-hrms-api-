import { Types } from 'mongoose';
import { Lead } from '../schemas/lead.schema';
import { CreateLeadDto } from '../dto/create-lead.dto';
import { UpdateLeadDto } from '../dto/update-lead.dto';
import { LeadSource } from '../constants/lead-source.constant';
import { LeadStatus } from '../constants/lead-status.constant';
import { LeadPriority } from '../constants/lead.constant';
import { CompanyIndustry } from '../../companies/constants/company-industry.constant';
import { AddressDto } from '../../companies/dto/create-company.dto';

export type LeadMapperInput = Lead & { _id: Types.ObjectId };

export interface LeadAddressResponse {
  street?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
}

export interface LeadNoteResponse {
  id: string;
  content: string;
  createdBy: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface LeadFollowUpResponse {
  id: string;
  scheduledAt: Date;
  assignedTo: string;
  status: string;
  notes?: string | null;
  createdBy: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface LeadDocumentResponse {
  id: string;
  fileName: string;
  fileUrl: string;
  fileType?: string | null;
  fileSize?: number;
  uploadedBy: string;
  uploadedAt: Date;
}

export interface LeadResponse {
  id: string;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  alternatePhone?: string | null;
  companyName?: string | null;
  jobTitle?: string | null;
  industry?: CompanyIndustry | string | null;
  source: string;
  websiteUrl?: string | null;
  linkedinUrl?: string | null;
  status: string;
  priority: LeadPriority | string;
  estimatedValue?: number | null;
  address?: LeadAddressResponse | null;
  nextFollowUpDate?: Date | null;
  description?: string | null;
  score: number;
  tags: string[];
  ownerId: string | null;
  notes: LeadNoteResponse[];
  followUps: LeadFollowUpResponse[];
  documents: LeadDocumentResponse[];
  convertedAt?: Date | null;
  convertedCompanyId?: string | null;
  convertedContactId?: string | null;
  convertedDealId?: string | null;
  deletedAt?: Date | null;
  deletedBy?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

function normalizeAddress(
  addr?: AddressDto | null,
): LeadAddressResponse | null {
  if (!addr) return null;
  const normalized: LeadAddressResponse = {
    street: addr.street?.trim() || null,
    city: addr.city?.trim() || null,
    state: addr.state?.trim() || null,
    postalCode: addr.postalCode?.trim() || null,
    country: addr.country?.trim() || null,
  };
  const hasValue = Object.values(normalized).some((v) => v !== null);
  return hasValue ? normalized : null;
}

export class LeadMapper {
  static toResponse(
    lead: LeadMapperInput,
    options?: { canViewFinancial?: boolean },
  ): LeadResponse {
    const canViewFinancial = options?.canViewFinancial ?? true;
    const activeNotes = (lead.notes || []).filter((n) => !n.deletedAt);
    const activeDocuments = (lead.documents || []).filter((d) => !d.deletedAt);
    const followUps = lead.followUps || [];

    return {
      id: lead._id.toString(),
      firstName: lead.firstName ?? null,
      lastName: lead.lastName ?? null,
      email: lead.email ?? null,
      phone: lead.phone ?? null,
      alternatePhone: lead.alternatePhone ?? null,
      companyName: lead.companyName ?? null,
      jobTitle: lead.jobTitle ?? null,
      industry: lead.industry ?? null,
      source: lead.source,
      websiteUrl: lead.websiteUrl ?? null,
      linkedinUrl: lead.linkedinUrl ?? null,
      status: lead.status,
      priority: lead.priority ?? LeadPriority.MEDIUM,
      estimatedValue: canViewFinancial ? (lead.estimatedValue ?? null) : null,
      address: lead.address
        ? {
            street: lead.address.street ?? null,
            city: lead.address.city ?? null,
            state: lead.address.state ?? null,
            postalCode: lead.address.postalCode ?? null,
            country: lead.address.country ?? null,
          }
        : null,
      nextFollowUpDate: lead.nextFollowUpDate ?? null,
      description: lead.description ?? null,
      score: lead.score ?? 0,
      tags: lead.tags ?? [],
      ownerId: lead.ownerId ? lead.ownerId.toString() : null,
      notes: activeNotes.map((note) => ({
        id: note._id.toString(),
        content: note.content,
        createdBy: note.createdBy.toString(),
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
      })),
      followUps: followUps.map((fu) => ({
        id: fu._id.toString(),
        scheduledAt: fu.scheduledAt,
        assignedTo: fu.assignedTo.toString(),
        status: fu.status,
        notes: fu.notes ?? null,
        createdBy: fu.createdBy.toString(),
        createdAt: fu.createdAt,
        updatedAt: fu.updatedAt,
      })),
      documents: activeDocuments.map((doc) => ({
        id: doc._id.toString(),
        fileName: doc.fileName,
        fileUrl: doc.fileUrl,
        fileType: doc.fileType ?? null,
        fileSize: doc.fileSize ?? 0,
        uploadedBy: doc.uploadedBy.toString(),
        uploadedAt: doc.uploadedAt,
      })),
      convertedAt: lead.convertedAt ?? null,
      convertedCompanyId: lead.convertedCompanyId
        ? lead.convertedCompanyId.toString()
        : null,
      convertedContactId: lead.convertedContactId
        ? lead.convertedContactId.toString()
        : null,
      convertedDealId: lead.convertedDealId
        ? lead.convertedDealId.toString()
        : null,
      deletedAt: lead.deletedAt ?? null,
      deletedBy: lead.deletedBy ? lead.deletedBy.toString() : null,
      createdAt: lead.createdAt,
      updatedAt: lead.updatedAt,
    };
  }

  static toCreateData(
    dto: CreateLeadDto,
    createdBy?: Types.ObjectId,
  ): Partial<Lead> {
    const cleanTags = dto.tags
      ? Array.from(new Set(dto.tags.map((t) => t.trim()))).filter(Boolean)
      : [];
    const cleanDescription = dto.description?.trim() || null;

    return {
      firstName: dto.firstName?.trim() || null,
      lastName: dto.lastName?.trim() || null,
      email: dto.email?.trim().toLowerCase() || null,
      phone: dto.phone?.trim() || null,
      alternatePhone: dto.alternatePhone?.trim() || null,
      companyName: dto.companyName?.trim() || null,
      jobTitle: dto.jobTitle?.trim() || null,
      industry: dto.industry ?? null,
      source: dto.source ?? LeadSource.OTHER,
      websiteUrl: dto.websiteUrl?.trim() || null,
      linkedinUrl: dto.linkedinUrl?.trim() || null,
      status: dto.status ?? LeadStatus.NEW,
      priority: dto.priority ?? LeadPriority.MEDIUM,
      estimatedValue: dto.estimatedValue ?? null,
      address: normalizeAddress(dto.address),
      nextFollowUpDate: dto.nextFollowUpDate ?? null,
      description: cleanDescription,
      score: dto.score ?? 0,
      tags: cleanTags,
      ownerId: dto.ownerId ? new Types.ObjectId(dto.ownerId) : null,
      notes:
        cleanDescription && createdBy
          ? [
              {
                _id: new Types.ObjectId(),
                content: cleanDescription,
                createdBy,
                deletedAt: null,
                deletedBy: null,
              },
            ]
          : [],
      followUps: [],
      documents: [],
      createdBy: createdBy ?? null,
      updatedBy: createdBy ?? null,
    };
  }

  static toUpdateData(
    dto: UpdateLeadDto,
    updatedBy?: Types.ObjectId,
  ): Record<string, any> {
    const data: Record<string, any> = {};

    if (dto.firstName !== undefined)
      data.firstName = dto.firstName?.trim() || null;
    if (dto.lastName !== undefined)
      data.lastName = dto.lastName?.trim() || null;
    if (dto.email !== undefined)
      data.email = dto.email?.trim().toLowerCase() || null;
    if (dto.phone !== undefined) data.phone = dto.phone?.trim() || null;
    if (dto.alternatePhone !== undefined)
      data.alternatePhone = dto.alternatePhone
        ? dto.alternatePhone.trim()
        : null;
    if (dto.companyName !== undefined)
      data.companyName = dto.companyName ? dto.companyName.trim() : null;
    if (dto.jobTitle !== undefined)
      data.jobTitle = dto.jobTitle ? dto.jobTitle.trim() : null;
    if (dto.industry !== undefined) data.industry = dto.industry ?? null;
    if (dto.source !== undefined) data.source = dto.source;
    if (dto.websiteUrl !== undefined)
      data.websiteUrl = dto.websiteUrl?.trim() || null;
    if (dto.linkedinUrl !== undefined)
      data.linkedinUrl = dto.linkedinUrl?.trim() || null;
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.priority !== undefined) data.priority = dto.priority;
    if (dto.estimatedValue !== undefined)
      data.estimatedValue = dto.estimatedValue ?? null;
    if (dto.address !== undefined) {
      data.address = normalizeAddress(dto.address);
    }
    if (dto.nextFollowUpDate !== undefined)
      data.nextFollowUpDate = dto.nextFollowUpDate ?? null;
    if (dto.description !== undefined)
      data.description = dto.description ? dto.description.trim() : null;
    if (dto.score !== undefined) data.score = dto.score;
    if (dto.tags !== undefined) {
      data.tags = Array.from(new Set(dto.tags.map((t) => t.trim()))).filter(
        Boolean,
      );
    }
    if (dto.ownerId !== undefined) {
      data.ownerId = dto.ownerId ? new Types.ObjectId(dto.ownerId) : null;
    }
    if (updatedBy) {
      data.updatedBy = updatedBy;
    }

    return data;
  }

  static toUpdateAuditDetails(
    before: LeadMapperInput,
    after: LeadMapperInput,
  ): Record<string, any> {
    const changes: Record<string, { from: any; to: any }> = {};

    const checkField = (field: keyof LeadMapperInput) => {
      const beforeVal = before[field];
      const afterVal = after[field];
      const strBefore =
        beforeVal instanceof Types.ObjectId ? beforeVal.toString() : beforeVal;
      const strAfter =
        afterVal instanceof Types.ObjectId ? afterVal.toString() : afterVal;

      if (JSON.stringify(strBefore) !== JSON.stringify(strAfter)) {
        changes[field as string] = { from: beforeVal, to: afterVal };
      }
    };

    checkField('firstName');
    checkField('lastName');
    checkField('email');
    checkField('phone');
    checkField('alternatePhone');
    checkField('companyName');
    checkField('jobTitle');
    checkField('industry');
    checkField('source');
    checkField('websiteUrl');
    checkField('linkedinUrl');
    checkField('status');
    checkField('priority');
    checkField('estimatedValue');
    checkField('address');
    checkField('nextFollowUpDate');
    checkField('description');
    checkField('score');
    checkField('ownerId');

    return { changes };
  }
}
