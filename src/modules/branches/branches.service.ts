import { Injectable, HttpStatus, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { BranchRepository } from './repositories/branch.repository';
import { EmployeeRepository } from '../employees/repositories/employee.repository';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  AuditAction,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant';
import { CreateBranchDto } from './dto/create-branch.dto';
import { UpdateBranchDto } from './dto/update-branch.dto';
import { UpdateBranchStatusDto } from './dto/update-branch-status.dto';
import { ListBranchesQueryDto } from './dto/list-branches-query.dto';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { ClientMetadata } from '../../common/types/client-metadata.type';
import { PaginatedResult } from '../../common/pagination/types/pagination.types';
import { getChangedFields } from '../../common/utils/change-detection.util';
import { assertNoActiveEmployeesInOrgUnit } from '../../common/utils/org-reference-guard.util';
import {
  BranchMapper,
  BranchResponse,
  BranchDocument,
} from './mappers/branch.mapper';
import {
  BRANCH_VERIFICATION_CONSTANTS,
  hasValidBranchCoordinates,
  OfficeVerificationMode,
  resolveBranchVerificationMode,
} from './constants/branch.constant';

@Injectable()
export class BranchesService {
  constructor(
    private readonly branchRepository: BranchRepository,
    private readonly auditLogsService: AuditLogsService,
    @InjectConnection() private readonly connection: Connection,
    @Optional() private readonly employeeRepository?: EmployeeRepository,
  ) { }

  async create(
    dto: CreateBranchDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<BranchResponse> {
    this.validateVerificationConfigOnCreate(dto);

    const existing = await this.branchRepository.findByName(dto.name);
    if (existing) {
      throw new AppError(
        ErrorCode.RESOURCE_ALREADY_EXISTS,
        'Branch with this name already exists',
        HttpStatus.CONFLICT,
      );
    }

    const session = await this.connection.startSession();
    try {
      let createdBranch: BranchDocument;

      await session.withTransaction(async () => {
        const branchData = BranchMapper.toCreateData(dto);

        createdBranch = (await this.branchRepository.create(
          {
            ...branchData,
            createdBy: actorId,
          },
          session,
        )) as BranchDocument;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.BRANCH_CREATED,
            targetId: createdBranch._id,
            targetModel: AuditTargetModel.BRANCH,
            details: { name: createdBranch.name },
            ipAddress: clientMetadata.ipAddress,
            userAgent: clientMetadata.userAgent,
          },
          session,
        );
      });

      return BranchMapper.toResponse(createdBranch!);
    } finally {
      await session.endSession();
    }
  }

  async list(
    query: ListBranchesQueryDto,
  ): Promise<PaginatedResult<BranchResponse>> {
    const result = await this.branchRepository.findList(query);
    return {
      ...result,
      data: result.data.map((b) =>
        BranchMapper.toResponse(b as BranchDocument),
      ),
    };
  }

  async getById(id: Types.ObjectId): Promise<BranchResponse> {
    const branch = await this.branchRepository.findById(id);
    if (!branch) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Branch not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return BranchMapper.toResponse(branch as BranchDocument);
  }

  async update(
    id: Types.ObjectId,
    dto: UpdateBranchDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<BranchResponse> {
    if (dto.name !== undefined) {
      const existing = await this.branchRepository.findByName(dto.name, id);
      if (existing) {
        throw new AppError(
          ErrorCode.RESOURCE_ALREADY_EXISTS,
          'Branch with this name already exists',
          HttpStatus.CONFLICT,
        );
      }
    }

    const session = await this.connection.startSession();
    try {
      let updatedBranch: BranchDocument | null = null;

      await session.withTransaction(async () => {
        const branchBefore = await this.branchRepository.findById(id, session);
        if (!branchBefore) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Branch not found',
            HttpStatus.NOT_FOUND,
          );
        }

        const updateData = BranchMapper.toUpdateData(dto);
        this.validateVerificationConfigOnUpdate(
          branchBefore as BranchDocument,
          dto,
        );

        const changedFields = getChangedFields(
          updateData,
          branchBefore as unknown as Record<string, unknown>,
        );

        if (Object.keys(changedFields).length === 0) {
          updatedBranch = branchBefore as BranchDocument;
          return;
        }

        updatedBranch = (await this.branchRepository.updateById(
          id,
          {
            ...changedFields,
            updatedBy: actorId,
          },
          session,
        )) as BranchDocument;

        if (!updatedBranch) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Branch not found',
            HttpStatus.NOT_FOUND,
          );
        }

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.BRANCH_UPDATED,
            targetId: id,
            targetModel: AuditTargetModel.BRANCH,
            details: BranchMapper.toUpdateAuditDetails(
              branchBefore as BranchDocument,
              updatedBranch,
            ),
            ipAddress: clientMetadata.ipAddress,
            userAgent: clientMetadata.userAgent,
          },
          session,
        );
      });

      return BranchMapper.toResponse(updatedBranch!);
    } finally {
      await session.endSession();
    }
  }

  async updateStatus(
    id: Types.ObjectId,
    dto: UpdateBranchStatusDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<BranchResponse> {
    const session = await this.connection.startSession();
    try {
      let updatedBranch: BranchDocument | null;

      await session.withTransaction(async () => {
        const branch = await this.branchRepository.findById(id, session);
        if (!branch) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Branch not found',
            HttpStatus.NOT_FOUND,
          );
        }

        if (branch.isActive === dto.isActive) {
          updatedBranch = branch as BranchDocument;
          return;
        }

        if (!dto.isActive) {
          await assertNoActiveEmployeesInOrgUnit(
            this.connection,
            'branchId',
            id,
            'Branch',
            session,
          );
        }

        updatedBranch = (await this.branchRepository.updateStatus(
          id,
          dto.isActive,
          session,
        )) as BranchDocument;

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.BRANCH_STATUS_CHANGED,
            targetId: id,
            targetModel: AuditTargetModel.BRANCH,
            details: { oldStatus: branch.isActive, newStatus: dto.isActive },
            ipAddress: clientMetadata.ipAddress,
            userAgent: clientMetadata.userAgent,
          },
          session,
        );
      });

      return BranchMapper.toResponse(updatedBranch!);
    } finally {
      await session.endSession();
    }
  }

  private validateCoordinatePairing(
    latitude: number | null | undefined,
    longitude: number | null | undefined,
  ): void {
    const hasLat = latitude !== undefined && latitude !== null;
    const hasLng = longitude !== undefined && longitude !== null;
    if (hasLat !== hasLng) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'Both latitude and longitude must be provided together.',
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  private validateVerificationConfigOnCreate(dto: CreateBranchDto): void {
    this.validateCoordinatePairing(dto.latitude, dto.longitude);

    // Preserve backwards-compatible minimal branch creation (e.g. { name }) when verificationMode is omitted
    if (dto.verificationMode === undefined) {
      return;
    }

    if (dto.verificationMode === OfficeVerificationMode.IP_ONLY) {
      if (!dto.allowedIps || dto.allowedIps.length === 0) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'At least one allowed public IP or CIDR range is required for IP_ONLY verification mode.',
          HttpStatus.BAD_REQUEST,
        );
      }
      return;
    }

    if (dto.verificationMode === OfficeVerificationMode.GPS_ONLY) {
      if (
        !hasValidBranchCoordinates({
          latitude: dto.latitude,
          longitude: dto.longitude,
        })
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Valid latitude and longitude are required for GPS_ONLY verification mode.',
          HttpStatus.BAD_REQUEST,
        );
      }
    }
  }

  private validateVerificationConfigOnUpdate(
    branchBefore: BranchDocument,
    dto: UpdateBranchDto,
  ): void {
    const effectiveLat =
      dto.latitude !== undefined ? dto.latitude : branchBefore.latitude;
    const effectiveLng =
      dto.longitude !== undefined ? dto.longitude : branchBefore.longitude;
    this.validateCoordinatePairing(effectiveLat, effectiveLng);

    const effectiveMode =
      dto.verificationMode ?? resolveBranchVerificationMode(branchBefore);

    if (effectiveMode === OfficeVerificationMode.GPS_ONLY) {
      const effectiveRadius =
        dto.radiusMeters ??
        branchBefore.radiusMeters ??
        BRANCH_VERIFICATION_CONSTANTS.DEFAULT_RADIUS_METERS;
      if (
        !hasValidBranchCoordinates({
          latitude: effectiveLat,
          longitude: effectiveLng,
        }) ||
        effectiveRadius < BRANCH_VERIFICATION_CONSTANTS.MIN_RADIUS_METERS ||
        effectiveRadius > BRANCH_VERIFICATION_CONSTANTS.MAX_RADIUS_METERS
      ) {
        throw new AppError(
          ErrorCode.VALIDATION_ERROR,
          'Valid latitude, longitude, and radiusMeters are required when verificationMode is GPS_ONLY.',
          HttpStatus.BAD_REQUEST,
        );
      }
      return;
    }

    const effectiveIps =
      dto.allowedIps !== undefined
        ? dto.allowedIps
        : (branchBefore.allowedIps ?? []);
    const isModifyingIpPolicy =
      dto.verificationMode === OfficeVerificationMode.IP_ONLY ||
      dto.allowedIps !== undefined;

    if (isModifyingIpPolicy && effectiveIps.length === 0) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        'At least one allowed public IP or CIDR range is required when verificationMode is IP_ONLY.',
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  async delete(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ): Promise<void> {
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        const branch = await this.branchRepository.findById(id, session);
        if (!branch) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Branch not found',
            HttpStatus.NOT_FOUND,
          );
        }

        if (this.employeeRepository) {
          const hasActiveEmployees =
            await this.employeeRepository.existsActiveReference(
              'branchId',
              id,
              session,
            );
          if (hasActiveEmployees) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              'Cannot delete branch because it is currently assigned to active employees',
              HttpStatus.CONFLICT,
            );
          }
        }

        await this.branchRepository.softDelete(id, actorId, session);

        await this.auditLogsService.createAuditLog(
          {
            actorId,
            action: AuditAction.BRANCH_DELETED,
            targetId: id,
            targetModel: AuditTargetModel.BRANCH,
            details: { name: branch.name },
            ipAddress: clientMetadata.ipAddress,
            userAgent: clientMetadata.userAgent,
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }
  }
}
