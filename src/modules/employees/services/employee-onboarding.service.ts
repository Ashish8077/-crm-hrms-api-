import { Injectable, HttpStatus, Logger } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Types, Connection, ClientSession } from 'mongoose';
import 'multer';
import {
  EmployeeRepository,
  EmployeeLean,
} from '../repositories/employee.repository';
import {
  EmployeeDocumentRepository,
  EmployeeDocumentLean,
} from '../repositories/employee-document.repository';
import { StorageService } from '../../storage/storage.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../../audit-logs/constants/audit-log.constant';
import { AuthorizationService } from '../../authorization/authorization.service';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { ClientMetadata } from '../../../common/types/client-metadata.type';
import { EmploymentStatus } from '../constants/employee.constant';
import {
  OnboardingStatus,
  ONBOARDING_DOCUMENT_CATEGORIES,
} from '../constants/onboarding.constant';
import {
  ALLOWED_EMPLOYEE_DOCUMENT_MIME_TYPES,
  EmployeeDocumentCategory,
  MAX_DOCUMENT_FILE_SIZE,
  buildEmployeeDocumentsStorageFolder,
} from '../constants/employee-document.constant';
import {
  validateFileContent,
  getTrustedExtension,
} from '../../../common/utils/file-signature.util';
import { maskAccountNumber } from '../../../common/utils/masking.util';
import {
  normalizeBankDetailsInput,
  toMaskedBankDetailsResponse,
} from '../utils/bank-details.util';
import { CompleteEmployeeProfileDto } from '../dto/complete-employee-profile.dto';
import { SubmitBankDetailsDto } from '../dto/submit-bank-details.dto';
import { UploadOnboardingDocumentDto } from '../dto/upload-onboarding-document.dto';
import {
  OnboardingDetailsResponseDto,
  OnboardingChecklistResponseDto,
  OnboardingProfileResponseDto,
  MaskedBankDetailsResponseDto,
  OnboardingDocumentMetadataResponseDto,
} from '../dto/onboarding-details-response.dto';
import { EmployeeOnboardingChecklist } from '../schemas/employee.schema';
import { EmployeeStatusHistoryRepository } from '../repositories/employee-status-history.repository';
import { UserRepository } from '../../users/repositories/user.repository';
import { UserStatus } from '../../users/constants/user-status.constant';
import { ApproveOnboardingDto } from '../dto/approve-onboarding.dto';
import { RejectOnboardingDto } from '../dto/reject-onboarding.dto';
import { EmployeeMapper, EmployeeResponse } from '../mappers/employee.mapper';

@Injectable()
export class EmployeeOnboardingService {
  private readonly logger = new Logger(EmployeeOnboardingService.name);

  constructor(
    private readonly employeeRepository: EmployeeRepository,
    private readonly employeeDocumentRepository: EmployeeDocumentRepository,
    private readonly employeeStatusHistoryRepository: EmployeeStatusHistoryRepository,
    private readonly userRepository: UserRepository,
    private readonly storageService: StorageService,
    private readonly auditLogsService: AuditLogsService,
    private readonly authorizationService: AuthorizationService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  /**
   * Resolves the authenticated user's linked employee record and enforces self-service onboarding access.
   * Permits employees with HRMS module access OR linked employees in `pending_approval` status
   * (who must complete mandatory ESS onboarding before HR activates operational HRMS access).
   * Rejects soft-deleted/unlinked users, CRM-only users without pending onboarding, and offboarded employees.
   */
  async validateSelfServiceAccess(
    userId: Types.ObjectId,
    roleIds: Types.ObjectId[],
  ): Promise<EmployeeLean> {
    const [access, employee] = await Promise.all([
      this.authorizationService.resolveUserModuleAccess(roleIds),
      this.employeeRepository.findByUserId(userId),
    ]);

    const linkedEmployee = employee && !employee.deletedAt ? employee : null;

    if (
      linkedEmployee &&
      (linkedEmployee.employmentStatus === EmploymentStatus.RESIGNED ||
        linkedEmployee.employmentStatus === EmploymentStatus.TERMINATED)
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Resigned or terminated employees cannot access or update onboarding',
        HttpStatus.FORBIDDEN,
      );
    }

    const canAccessPendingOnboarding =
      linkedEmployee?.employmentStatus === EmploymentStatus.PENDING_APPROVAL;

    if (!access.hasHrmsAccess && !canAccessPendingOnboarding) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'HRMS access required for employee onboarding',
        HttpStatus.FORBIDDEN,
      );
    }

    if (!linkedEmployee) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'No linked employee record found for authenticated user',
        HttpStatus.NOT_FOUND,
      );
    }

    return linkedEmployee;
  }

  /**
   * Calculates which required onboarding milestones remain incomplete.
   */
  private computeIncompleteSections(
    checklist?: EmployeeOnboardingChecklist,
  ): string[] {
    const incomplete: string[] = [];
    if (!checklist?.profileCompleted) {
      incomplete.push('profile');
    }
    if (!checklist?.bankDetailsSubmitted) {
      incomplete.push('bank_details');
    }
    if (!checklist?.documentsSubmitted) {
      incomplete.push('documents');
    }
    return incomplete;
  }

  /**
   * Transforms an Employee document and their active uploaded documents into the safe, masked API response DTO.
   */
  private buildOnboardingResponse(
    employee: EmployeeLean,
    documents: EmployeeDocumentLean[],
  ): OnboardingDetailsResponseDto {
    const checklist: OnboardingChecklistResponseDto = {
      accountActivated: Boolean(employee.onboardingChecklist?.accountActivated),
      profileCompleted: Boolean(employee.onboardingChecklist?.profileCompleted),
      bankDetailsSubmitted: Boolean(
        employee.onboardingChecklist?.bankDetailsSubmitted,
      ),
      documentsSubmitted: Boolean(
        employee.onboardingChecklist?.documentsSubmitted,
      ),
      verifiedAt: employee.onboardingChecklist?.verifiedAt ?? null,
      verifiedBy: employee.onboardingChecklist?.verifiedBy?.toString() ?? null,
      remarks: employee.onboardingChecklist?.remarks ?? null,
      rejectedAt: employee.onboardingChecklist?.rejectedAt ?? null,
      rejectedBy: employee.onboardingChecklist?.rejectedBy?.toString() ?? null,
      rejectionReason: employee.onboardingChecklist?.rejectionReason ?? null,
      resubmittedAt: employee.onboardingChecklist?.resubmittedAt ?? null,
    };

    const incompleteSections = this.computeIncompleteSections(
      employee.onboardingChecklist,
    );

    const profile: OnboardingProfileResponseDto = {
      dateOfBirth: employee.dateOfBirth,
      gender: employee.gender,
      phoneNumber: employee.phoneNumber,
      address: employee.address,
      dateOfJoining: employee.dateOfJoining,
      departmentId: employee.departmentId.toString(),
      designationId: employee.designationId.toString(),
      branchId: employee.branchId.toString(),
      emergencyContact: employee.emergencyContact
        ? {
            name: employee.emergencyContact.name,
            relationship: employee.emergencyContact.relationship,
            phoneNumber: employee.emergencyContact.phoneNumber,
          }
        : null,
      skills: employee.skills ?? [],
      certifications: employee.certifications ?? [],
    };

    const bankDetails: MaskedBankDetailsResponseDto | null =
      toMaskedBankDetailsResponse(employee.bankDetails);

    const formattedDocs: OnboardingDocumentMetadataResponseDto[] =
      documents.map((doc) => ({
        id: doc._id.toString(),
        category: doc.category,
        originalFileName: doc.originalFileName,
        mimeType: doc.mimeType,
        fileSize: doc.fileSize,
        createdAt: doc.createdAt,
      }));

    return {
      employeeId: employee._id.toString(),
      employeeCode: employee.employeeCode,
      firstName: employee.firstName,
      lastName: employee.lastName,
      workEmail: employee.workEmail,
      onboardingStatus:
        employee.onboardingStatus ?? OnboardingStatus.PENDING_INVITE,
      onboardingChecklist: checklist,
      incompleteSections,
      profile,
      bankDetails,
      documents: formattedDocs,
    };
  }

  /**
   * Evaluates if all required onboarding milestones are fulfilled and returns the appropriate OnboardingStatus.
   */
  evaluateOnboardingStatus(
    checklist: {
      accountActivated?: boolean;
      profileCompleted?: boolean;
      bankDetailsSubmitted?: boolean;
      documentsSubmitted?: boolean;
    },
    currentStatus?: OnboardingStatus,
  ): OnboardingStatus {
    const isComplete =
      Boolean(checklist.accountActivated) &&
      Boolean(checklist.profileCompleted) &&
      Boolean(checklist.bankDetailsSubmitted) &&
      Boolean(checklist.documentsSubmitted);

    if (isComplete) {
      return OnboardingStatus.COMPLETED;
    }

    if (currentStatus === OnboardingStatus.COMPLETED) {
      return OnboardingStatus.IN_PROGRESS;
    }

    return currentStatus ?? OnboardingStatus.IN_PROGRESS;
  }

  /**
   * GET /api/v1/employees/me/onboarding
   * Resolves onboarding details for the authenticated employee.
   */
  async getMyOnboardingDetails(
    userId: Types.ObjectId,
    roleIds: Types.ObjectId[],
  ): Promise<OnboardingDetailsResponseDto> {
    const employee = await this.validateSelfServiceAccess(userId, roleIds);
    const documents =
      await this.employeeDocumentRepository.findActiveByEmployeeId(
        employee._id,
      );
    return this.buildOnboardingResponse(employee, documents);
  }

  /**
   * PATCH /api/v1/employees/me/onboarding/profile
   * Submits self-service profile details (DOB, gender, phone, address).
   */
  async completeProfile(
    userId: Types.ObjectId,
    roleIds: Types.ObjectId[],
    dto: CompleteEmployeeProfileDto,
    metadata: ClientMetadata,
  ): Promise<OnboardingDetailsResponseDto> {
    const employee = await this.validateSelfServiceAccess(userId, roleIds);

    const dob = new Date(dto.dateOfBirth);
    if (isNaN(dob.getTime())) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Invalid date of birth format',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (dob >= new Date()) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Date of birth must be a past date',
        HttpStatus.BAD_REQUEST,
      );
    }

    const currentChecklist = employee.onboardingChecklist ?? {};
    const updatedChecklist = {
      ...currentChecklist,
      profileCompleted: true,
    };

    const newStatus = this.evaluateOnboardingStatus(
      updatedChecklist,
      employee.onboardingStatus,
    );

    const updateData: Record<string, unknown> = {
      dateOfBirth: dob,
      gender: dto.gender,
      phoneNumber: dto.phoneNumber.trim(),
      address: dto.address.trim(),
      'onboardingChecklist.profileCompleted': true,
      updatedBy: userId,
    };

    if (employee.onboardingChecklist?.rejectedAt) {
      updateData['onboardingChecklist.resubmittedAt'] = new Date();
    }

    const fieldsUpdated = ['dateOfBirth', 'gender', 'phoneNumber', 'address'];

    if (dto.emergencyContact) {
      updateData.emergencyContact = {
        name: dto.emergencyContact.name.trim(),
        relationship: dto.emergencyContact.relationship.trim(),
        phoneNumber: dto.emergencyContact.phoneNumber.trim(),
      };
      fieldsUpdated.push('emergencyContact');
    }

    if (dto.skills !== undefined) {
      updateData.skills = dto.skills;
      fieldsUpdated.push('skills');
    }

    if (dto.certifications !== undefined) {
      updateData.certifications = dto.certifications;
      fieldsUpdated.push('certifications');
    }

    if (newStatus === OnboardingStatus.COMPLETED) {
      updateData.onboardingStatus = OnboardingStatus.COMPLETED;
    }

    const updatedEmployee = await this.employeeRepository.updateById(
      employee._id,
      updateData,
    );

    if (!updatedEmployee) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Failed to update employee profile',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    await this.auditLogsService.createAuditLog({
      actorId: userId,
      action: AuditAction.EMPLOYEE_UPDATED,
      targetModel: AuditTargetModel.EMPLOYEE,
      targetId: employee._id,
      details: {
        reason: 'ONBOARDING_PROFILE_COMPLETED',
        fieldsUpdated,
        onboardingStatus: updatedEmployee.onboardingStatus,
      },
      ipAddress: metadata.ipAddress,
      userAgent: metadata.userAgent,
    });

    const documents =
      await this.employeeDocumentRepository.findActiveByEmployeeId(
        employee._id,
      );

    return this.buildOnboardingResponse(updatedEmployee, documents);
  }

  /**
   * PATCH /api/v1/employees/me/onboarding/bank-details
   * Submits self-service bank details (account holder name, account number, IFSC, bank name, branch).
   */
  async submitBankDetails(
    userId: Types.ObjectId,
    roleIds: Types.ObjectId[],
    dto: SubmitBankDetailsDto,
    metadata: ClientMetadata,
  ): Promise<OnboardingDetailsResponseDto> {
    const employee = await this.validateSelfServiceAccess(userId, roleIds);

    const bankDetails = normalizeBankDetailsInput(dto);

    const currentChecklist = employee.onboardingChecklist ?? {};
    const updatedChecklist = {
      ...currentChecklist,
      bankDetailsSubmitted: true,
    };

    const newStatus = this.evaluateOnboardingStatus(
      updatedChecklist,
      employee.onboardingStatus,
    );

    const updateData: Record<string, unknown> = {
      bankDetails,
      'onboardingChecklist.bankDetailsSubmitted': true,
      updatedBy: userId,
    };

    if (employee.onboardingChecklist?.rejectedAt) {
      updateData['onboardingChecklist.resubmittedAt'] = new Date();
    }

    if (newStatus === OnboardingStatus.COMPLETED) {
      updateData.onboardingStatus = OnboardingStatus.COMPLETED;
    }

    const updatedEmployee = await this.employeeRepository.updateById(
      employee._id,
      updateData,
    );

    if (!updatedEmployee) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Failed to submit employee bank details',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    await this.auditLogsService.createAuditLog({
      actorId: userId,
      action: AuditAction.EMPLOYEE_UPDATED,
      targetModel: AuditTargetModel.EMPLOYEE,
      targetId: employee._id,
      details: {
        reason: 'ONBOARDING_BANK_DETAILS_SUBMITTED',
        bankName: bankDetails.bankName,
        maskedAccountNumber: maskAccountNumber(bankDetails.accountNumber),
        onboardingStatus: updatedEmployee.onboardingStatus,
      },
      ipAddress: metadata.ipAddress,
      userAgent: metadata.userAgent,
    });

    const documents =
      await this.employeeDocumentRepository.findActiveByEmployeeId(
        employee._id,
      );

    return this.buildOnboardingResponse(updatedEmployee, documents);
  }

  /**
   * POST /api/v1/employees/me/onboarding/documents
   * Uploads a mandatory onboarding document (ID_PROOF or RESUME).
   * Safely replaces any previously uploaded document of the same category.
   */
  async uploadOnboardingDocument(
    userId: Types.ObjectId,
    roleIds: Types.ObjectId[],
    file: Express.Multer.File,
    dto: UploadOnboardingDocumentDto,
    metadata: ClientMetadata,
  ): Promise<OnboardingDetailsResponseDto> {
    const employee = await this.validateSelfServiceAccess(userId, roleIds);

    if (!ONBOARDING_DOCUMENT_CATEGORIES.includes(dto.category)) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Invalid document category for onboarding. Allowed categories: ${ONBOARDING_DOCUMENT_CATEGORIES.join(', ')}`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'File buffer is required and cannot be empty',
        HttpStatus.BAD_REQUEST,
      );
    }

    const fileSize = file.buffer.length;
    if (fileSize > MAX_DOCUMENT_FILE_SIZE) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `File size exceeds maximum limit of ${MAX_DOCUMENT_FILE_SIZE / (1024 * 1024)}MB`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // Step 1: Deep magic-bytes validation
    const contentValidation = validateFileContent(
      file.buffer,
      file.mimetype,
      ALLOWED_EMPLOYEE_DOCUMENT_MIME_TYPES,
    );

    if (!contentValidation.isValid) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        contentValidation.error ?? 'File content verification failed',
        HttpStatus.BAD_REQUEST,
      );
    }

    const verifiedMimeType = contentValidation.detectedMime!;
    const trustedExtension = getTrustedExtension(verifiedMimeType);

    // Step 2: Upload file to storage with trusted folder & extension
    let storageKey: string | undefined;
    try {
      const uploaded = await this.storageService.uploadFile(
        file,
        buildEmployeeDocumentsStorageFolder(employee._id.toString()),
        [...ALLOWED_EMPLOYEE_DOCUMENT_MIME_TYPES],
        MAX_DOCUMENT_FILE_SIZE,
        trustedExtension,
      );
      storageKey = uploaded.key;
    } catch (storageError) {
      if (storageError instanceof AppError) {
        throw storageError;
      }
      this.logger.error(
        `Failed to upload onboarding document to storage: ${storageError}`,
      );
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Failed to upload file to storage',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    // Step 3: Transactional replacement & milestone evaluation
    const session = await this.connection.startSession();
    let updatedEmployeeDoc: EmployeeLean | null = null;
    let activeDocuments: EmployeeDocumentLean[] = [];
    const replacedStorageKeys: string[] = [];

    try {
      await session.withTransaction(async (s: ClientSession) => {
        // Collect storage key(s) of previous active document(s) for post-commit cleanup
        const previousDocs =
          await this.employeeDocumentRepository.findActiveByCategory(
            employee._id,
            dto.category,
            s,
          );
        for (const prevDoc of previousDocs) {
          if (prevDoc.storageKey) {
            replacedStorageKeys.push(prevDoc.storageKey);
          }
        }

        // Soft delete any existing active document of the same category for this employee (safe replacement)
        await this.employeeDocumentRepository.softDeleteByCategory(
          employee._id,
          dto.category,
          userId,
          s,
        );

        // Create new document metadata
        await this.employeeDocumentRepository.create(
          {
            employeeId: employee._id,
            category: dto.category,
            originalFileName: file.originalname,
            storageKey: storageKey,
            mimeType: verifiedMimeType,
            fileSize,
            uploadedBy: userId,
          },
          s,
        );

        // Fetch active documents within transaction to check milestone completion
        activeDocuments =
          await this.employeeDocumentRepository.findActiveByEmployeeId(
            employee._id,
            s,
          );

        const hasActiveIdProof = activeDocuments.some(
          (doc) => doc.category === EmployeeDocumentCategory.ID_PROOF,
        );

        const currentChecklist = employee.onboardingChecklist ?? {};
        const updatedChecklist = {
          ...currentChecklist,
          documentsSubmitted: hasActiveIdProof,
        };

        const newStatus = this.evaluateOnboardingStatus(
          updatedChecklist,
          employee.onboardingStatus,
        );

        const employeeUpdates: Record<string, unknown> = {
          updatedBy: userId,
          'onboardingChecklist.documentsSubmitted': hasActiveIdProof,
        };

        if (employee.onboardingChecklist?.rejectedAt) {
          employeeUpdates['onboardingChecklist.resubmittedAt'] = new Date();
        }

        if (newStatus !== employee.onboardingStatus) {
          employeeUpdates.onboardingStatus = newStatus;
        }

        updatedEmployeeDoc = await this.employeeRepository.updateById(
          employee._id,
          employeeUpdates,
          s,
        );

        await this.auditLogsService.createAuditLog(
          {
            actorId: userId,
            action: AuditAction.DOCUMENT_UPLOADED,
            targetModel: AuditTargetModel.EMPLOYEE_DOCUMENT,
            targetId: employee._id,
            details: {
              category: dto.category,
              originalFileName: file.originalname,
              fileSize,
              mimeType: verifiedMimeType,
              hasActiveIdProof,
              onboardingStatus: updatedEmployeeDoc?.onboardingStatus,
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );
      });
    } catch (txError) {
      // Compensating action: Clean up physical storage if transaction failed
      if (storageKey) {
        try {
          await this.storageService.deleteFile(storageKey);
        } catch (cleanupErr) {
          this.logger.error(
            `Failed to clean up storage object ${storageKey} after transaction abort: ${cleanupErr}`,
          );
        }
      }

      if (txError instanceof AppError) {
        throw txError;
      }

      this.logger.error(
        `Failed to complete onboarding document transaction: ${txError}`,
      );
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Failed to save onboarding document',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    } finally {
      await session.endSession();
    }

    // Post-commit cleanup: remove replaced physical S3 objects now that DB transaction has safely committed
    for (const oldKey of replacedStorageKeys) {
      try {
        await this.storageService.deleteFile(oldKey);
      } catch (cleanupErr) {
        this.logger.warn(
          `Failed to clean up replaced storage object ${oldKey} after commit: ${cleanupErr}`,
        );
      }
    }

    return this.buildOnboardingResponse(
      updatedEmployeeDoc ?? employee,
      activeDocuments,
    );
  }

  /**
   * GET /api/v1/employees/me/onboarding/documents/:documentId/download
   * Resolves a pre-signed S3 download URL for an onboarding document uploaded by the authenticated employee.
   * Enforces strict ownership: document must belong to the authenticated employee, exist, and not be soft-deleted.
   */
  async getOnboardingDocumentDownloadUrl(
    userId: Types.ObjectId,
    roleIds: Types.ObjectId[],
    documentId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<{ url: string }> {
    const employee = await this.validateSelfServiceAccess(userId, roleIds);

    const doc = await this.employeeDocumentRepository.findById(documentId);

    if (
      !doc ||
      doc.deletedAt ||
      doc.employeeId.toString() !== employee._id.toString() ||
      !ONBOARDING_DOCUMENT_CATEGORIES.includes(doc.category)
    ) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Document not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const url = await this.storageService.getSignedDownloadUrl(
      doc.storageKey,
      300,
      null,
      {
        originalFileName: doc.originalFileName,
        disposition: 'attachment',
      },
    );

    await this.auditLogsService.createAuditLog({
      actorId: userId,
      action: AuditAction.DOCUMENT_DOWNLOADED,
      targetModel: AuditTargetModel.EMPLOYEE_DOCUMENT,
      targetId: doc._id,
      details: {
        employeeId: employee._id.toString(),
        category: doc.category,
        originalFileName: doc.originalFileName,
        isSelfService: true,
      },
      ipAddress: metadata.ipAddress,
      userAgent: metadata.userAgent,
    });

    return { url };
  }

  /**
   * Recalculates and synchronizes the onboarding document submission milestone and onboarding status.
   * Checks if at least one active ID_PROOF document exists for the employee (deletedAt: null).
   * Safe to call from both employee self-service and HR document management flows (upload and delete).
   */
  async syncDocumentSubmissionStatus(
    employeeId: Types.ObjectId,
    session?: ClientSession,
    actorId?: Types.ObjectId,
  ): Promise<EmployeeLean | null> {
    const employee = await this.employeeRepository.findById(
      employeeId,
      session,
    );
    if (!employee || employee.deletedAt) {
      return null;
    }

    const activeDocuments =
      await this.employeeDocumentRepository.findActiveByEmployeeId(
        employeeId,
        session,
      );

    const hasActiveIdProof = activeDocuments.some(
      (doc) => doc.category === EmployeeDocumentCategory.ID_PROOF,
    );

    const currentChecklist = employee.onboardingChecklist ?? {};
    const updatedChecklist = {
      ...currentChecklist,
      documentsSubmitted: hasActiveIdProof,
    };

    const newStatus = this.evaluateOnboardingStatus(
      updatedChecklist,
      employee.onboardingStatus,
    );

    const currentDocumentsSubmitted = Boolean(
      currentChecklist.documentsSubmitted,
    );
    const currentOnboardingStatus = employee.onboardingStatus;

    if (
      currentDocumentsSubmitted === hasActiveIdProof &&
      currentOnboardingStatus === newStatus
    ) {
      return employee;
    }

    const updates: Record<string, unknown> = {
      'onboardingChecklist.documentsSubmitted': hasActiveIdProof,
    };

    if (newStatus !== currentOnboardingStatus) {
      updates.onboardingStatus = newStatus;
    }

    if (actorId) {
      updates.updatedBy = actorId;
    }

    return this.employeeRepository.updateById(employeeId, updates, session);
  }

  /**
   * GET /api/v1/employees/:id/onboarding
   * Admin / HR visibility: returns onboarding details and masked bank details for a specified employee.
   */
  async getAdminEmployeeOnboarding(
    employeeId: Types.ObjectId,
  ): Promise<OnboardingDetailsResponseDto> {
    const employee = await this.employeeRepository.findById(employeeId);

    if (!employee || employee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    const documents =
      await this.employeeDocumentRepository.findActiveByEmployeeId(
        employee._id,
      );

    return this.buildOnboardingResponse(employee, documents);
  }

  /**
   * PATCH /api/v1/employees/:id/onboarding/approve
   * Approves and verifies employee onboarding.
   * Transitions employmentStatus from PENDING_APPROVAL to ACTIVE or PROBATION,
   * sets verification metadata (verifiedAt, verifiedBy, remarks), and atomically creates status history + audit log.
   */
  async approveOnboarding(
    employeeId: Types.ObjectId,
    dto: ApproveOnboardingDto,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<EmployeeResponse> {
    const employee = await this.employeeRepository.findById(employeeId);
    if (!employee || employee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (employee.onboardingChecklist?.verifiedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        'Employee onboarding has already been approved and verified',
        HttpStatus.CONFLICT,
      );
    }

    if (employee.employmentStatus !== EmploymentStatus.PENDING_APPROVAL) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot approve onboarding: employee is currently in '${employee.employmentStatus}' status. Expected '${EmploymentStatus.PENDING_APPROVAL}'.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (employee.onboardingStatus !== OnboardingStatus.COMPLETED) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot approve onboarding: onboardingStatus is '${employee.onboardingStatus}'. Expected '${OnboardingStatus.COMPLETED}'.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const checklist = employee.onboardingChecklist ?? {};
    if (
      !checklist.accountActivated ||
      !checklist.profileCompleted ||
      !checklist.bankDetailsSubmitted ||
      !checklist.documentsSubmitted
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot approve onboarding: all mandatory onboarding milestones (accountActivated, profileCompleted, bankDetailsSubmitted, documentsSubmitted) must be completed.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (
      checklist.rejectedAt &&
      (!checklist.resubmittedAt ||
        new Date(checklist.resubmittedAt).getTime() <=
          new Date(checklist.rejectedAt).getTime())
    ) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot approve onboarding: submission was rejected and employee has not yet resubmitted corrected information.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (!employee.userId) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot approve onboarding: employee has no linked user account.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const linkedUser = await this.userRepository.findById(employee.userId);
    if (!linkedUser || linkedUser.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Linked user account not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (linkedUser.status !== UserStatus.ACTIVE) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot approve onboarding: linked user account is not active.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const session = await this.connection.startSession();
    let result: EmployeeResponse;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const updatedEmployee = await this.employeeRepository.approveOnboarding(
          employeeId,
          dto.employmentStatus,
          actorId,
          dto.remarks?.trim() || null,
          s,
        );

        if (!updatedEmployee) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Employee onboarding was modified or approved concurrently by another user',
            HttpStatus.CONFLICT,
          );
        }

        await this.employeeStatusHistoryRepository.create(
          {
            employeeId: updatedEmployee._id,
            previousStatus: EmploymentStatus.PENDING_APPROVAL,
            newStatus: dto.employmentStatus,
            reason: dto.remarks?.trim() || 'Onboarding approved by HR',
            changedBy: actorId,
            changedAt: new Date(),
          },
          s,
        );

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.EMPLOYEE_STATUS_CHANGED,
            targetModel: AuditTargetModel.EMPLOYEE,
            targetId: updatedEmployee._id,
            actorId,
            details: {
              reason: 'ONBOARDING_APPROVED',
              from: EmploymentStatus.PENDING_APPROVAL,
              to: dto.employmentStatus,
              remarks: dto.remarks?.trim() || null,
              verifiedAt: updatedEmployee.onboardingChecklist?.verifiedAt,
              verifiedBy: actorId.toString(),
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );

        result = EmployeeMapper.toResponse(updatedEmployee);
      });
    } finally {
      await session.endSession();
    }

    return result!;
  }

  /**
   * PATCH /api/v1/employees/:id/onboarding/reject
   * Rejects employee onboarding submission with a mandatory reason.
   * Keeps employmentStatus as PENDING_APPROVAL and records rejection metadata.
   */
  async rejectOnboarding(
    employeeId: Types.ObjectId,
    dto: RejectOnboardingDto,
    actorId: Types.ObjectId,
    metadata: ClientMetadata,
  ): Promise<EmployeeResponse> {
    const employee = await this.employeeRepository.findById(employeeId);
    if (!employee || employee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Employee not found',
        HttpStatus.NOT_FOUND,
      );
    }

    if (employee.onboardingChecklist?.verifiedAt) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Cannot reject onboarding: employee has already been approved and verified.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (employee.employmentStatus !== EmploymentStatus.PENDING_APPROVAL) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot reject onboarding: employee is currently in '${employee.employmentStatus}' status. Expected '${EmploymentStatus.PENDING_APPROVAL}'.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    if (employee.onboardingStatus !== OnboardingStatus.COMPLETED) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        `Cannot reject onboarding: onboardingStatus is '${employee.onboardingStatus}'. Expected '${OnboardingStatus.COMPLETED}'.`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const reason = dto.reason?.trim();
    if (!reason) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Rejection reason is required and cannot be empty.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const session = await this.connection.startSession();
    let result: EmployeeResponse;

    try {
      await session.withTransaction(async (s: ClientSession) => {
        const updatedEmployee = await this.employeeRepository.rejectOnboarding(
          employeeId,
          actorId,
          reason,
          s,
        );

        if (!updatedEmployee) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'Employee onboarding was modified or approved concurrently by another user',
            HttpStatus.CONFLICT,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.EMPLOYEE_UPDATED,
            targetModel: AuditTargetModel.EMPLOYEE,
            targetId: updatedEmployee._id,
            actorId,
            details: {
              reason: 'ONBOARDING_REJECTED',
              rejectionReason: reason,
              rejectedAt: updatedEmployee.onboardingChecklist?.rejectedAt,
              rejectedBy: actorId.toString(),
            },
            ipAddress: metadata.ipAddress,
            userAgent: metadata.userAgent,
          },
          s,
        );

        result = EmployeeMapper.toResponse(updatedEmployee);
      });
    } finally {
      await session.endSession();
    }

    return result!;
  }
}
