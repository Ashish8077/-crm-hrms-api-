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
  MANDATORY_ONBOARDING_DOCUMENT_CATEGORIES,
} from '../constants/onboarding.constant';
import {
  ALLOWED_EMPLOYEE_DOCUMENT_MIME_TYPES,
  MAX_DOCUMENT_FILE_SIZE,
  buildEmployeeDocumentsStorageFolder,
} from '../constants/employee-document.constant';
import {
  validateFileContent,
  getTrustedExtension,
} from '../../../common/utils/file-signature.util';
import { maskAccountNumber } from '../../../common/utils/masking.util';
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

@Injectable()
export class EmployeeOnboardingService {
  private readonly logger = new Logger(EmployeeOnboardingService.name);

  constructor(
    private readonly employeeRepository: EmployeeRepository,
    private readonly employeeDocumentRepository: EmployeeDocumentRepository,
    private readonly storageService: StorageService,
    private readonly auditLogsService: AuditLogsService,
    private readonly authorizationService: AuthorizationService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  /**
   * Asserts that the authenticated user has HRMS access and resolves their linked employee record.
   * Validates that the employee exists, is not soft-deleted, and is not offboarded (RESIGNED/TERMINATED).
   */
  async validateSelfServiceAccess(
    userId: Types.ObjectId,
    roleIds: Types.ObjectId[],
  ): Promise<EmployeeLean> {
    const access =
      await this.authorizationService.resolveUserModuleAccess(roleIds);

    if (!access.hasHrmsAccess) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'HRMS access required for employee onboarding',
        HttpStatus.FORBIDDEN,
      );
    }

    const employee = await this.employeeRepository.findByUserId(userId);

    if (!employee || employee.deletedAt) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'No linked employee record found for authenticated user',
        HttpStatus.NOT_FOUND,
      );
    }

    if (
      employee.employmentStatus === EmploymentStatus.RESIGNED ||
      employee.employmentStatus === EmploymentStatus.TERMINATED
    ) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'Resigned or terminated employees cannot access or update onboarding',
        HttpStatus.FORBIDDEN,
      );
    }

    return employee;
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
      employee.bankDetails
        ? {
            accountHolderName: employee.bankDetails.accountHolderName,
            bankName: employee.bankDetails.bankName,
            ifscCode: employee.bankDetails.ifscCode,
            branchName: employee.bankDetails.branchName,
            accountNumber: maskAccountNumber(
              employee.bankDetails.accountNumber,
            ),
          }
        : null;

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
  private evaluateOnboardingStatus(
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

    const bankDetails = {
      accountHolderName: dto.accountHolderName.trim(),
      accountNumber: dto.accountNumber.trim(),
      ifscCode: dto.ifscCode.trim().toUpperCase(),
      bankName: dto.bankName.trim(),
      branchName: dto.branchName?.trim() || undefined,
    };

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

        const uploadedCategories = new Set(
          activeDocuments.map((doc) => doc.category),
        );

        const hasAllMandatory = MANDATORY_ONBOARDING_DOCUMENT_CATEGORIES.every(
          (cat) => uploadedCategories.has(cat),
        );

        const currentChecklist = employee.onboardingChecklist ?? {};
        const updatedChecklist = {
          ...currentChecklist,
          documentsSubmitted: hasAllMandatory,
        };

        const newStatus = this.evaluateOnboardingStatus(
          updatedChecklist,
          employee.onboardingStatus,
        );

        const employeeUpdates: Record<string, unknown> = {
          updatedBy: userId,
        };

        if (hasAllMandatory) {
          employeeUpdates['onboardingChecklist.documentsSubmitted'] = true;
        }

        if (newStatus === OnboardingStatus.COMPLETED) {
          employeeUpdates.onboardingStatus = OnboardingStatus.COMPLETED;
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
              hasAllMandatoryDocuments: hasAllMandatory,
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
}
