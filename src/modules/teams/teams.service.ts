import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';
import { TeamRepository } from './repositories/team.repository';
import { EmployeeRepository } from '../employees/repositories/employee.repository';
import { DepartmentRepository } from '../departments/repositories/department.repository';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { CreateTeamDto } from './dto/create-team.dto';
import { UpdateTeamDto } from './dto/update-team.dto';
import { UpdateTeamStatusDto } from './dto/update-team-status.dto';
import { ListTeamsQueryDto } from './dto/list-teams-query.dto';
import { DepartmentsService } from '../departments/departments.service';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  AuditAction,
  AuditTargetModel,
} from '../audit-logs/constants/audit-log.constant';
import { TeamMapper, TeamResponse } from './mappers/team.mapper';
import { PaginatedResult } from '../../common/pagination/types/pagination.types';
import { ClientMetadata } from '../../common/types/client-metadata.type';
import { getChangedFields } from '../../common/utils/change-detection.util';
import { assertNoActiveEmployeesInOrgUnit } from '../../common/utils/org-reference-guard.util';

@Injectable()
export class TeamsService {
  constructor(
    private readonly teamRepository: TeamRepository,
    private readonly departmentsService: DepartmentsService,
    private readonly auditLogsService: AuditLogsService,
    @InjectConnection() private readonly connection: Connection,
    @Optional() private readonly employeeRepository?: EmployeeRepository,
    @Optional() private readonly departmentRepository?: DepartmentRepository,
  ) {}

  private async lockActiveDepartment(
    departmentId: Types.ObjectId,
    inactiveMessage: string,
    session: ClientSession,
  ): Promise<void> {
    if (this.departmentRepository) {
      const locked = await this.departmentRepository.lockActiveById(
        departmentId,
        session,
      );
      if (locked) {
        return;
      }

      const existing = await this.departmentRepository.findById(
        departmentId,
        session,
      );
      if (!existing) {
        throw new AppError(
          ErrorCode.RESOURCE_NOT_FOUND,
          'Department not found',
          HttpStatus.NOT_FOUND,
        );
      }

      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        inactiveMessage,
        HttpStatus.BAD_REQUEST,
      );
    }

    const department = await this.departmentsService.getById(departmentId);
    if (!department.isActive) {
      throw new AppError(
        ErrorCode.VALIDATION_ERROR,
        inactiveMessage,
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  async create(
    dto: CreateTeamDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ) {
    const session = await this.connection.startSession();
    let teamId: Types.ObjectId | undefined;

    try {
      const team = await session.withTransaction(async (ts) => {
        // Atomically verify & lock parent Department inside transaction to prevent deletion race
        await this.lockActiveDepartment(
          new Types.ObjectId(dto.departmentId),
          'Cannot assign team to an inactive department',
          ts,
        );

        // Check for duplicate name in same department
        const existing = await this.teamRepository.findByNameAndDepartment(
          dto.name,
          dto.departmentId,
          undefined,
          ts,
        );
        if (existing) {
          throw new AppError(
            ErrorCode.RESOURCE_ALREADY_EXISTS,
            'A team with this name already exists in the selected department',
            HttpStatus.CONFLICT,
          );
        }

        const createData = TeamMapper.toCreateData(dto);

        const newTeam = await this.teamRepository.create(
          {
            ...createData,
            createdBy: actorId,
          },
          ts,
        );

        teamId = newTeam._id;

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.TEAM_CREATED,
            actorId,
            targetId: teamId,
            targetModel: AuditTargetModel.TEAM,
            details: { name: newTeam.name },
            ipAddress: clientMetadata.ipAddress,
            userAgent: clientMetadata.userAgent,
          },
          ts,
        );

        return TeamMapper.toResponse(newTeam);
      });

      return team;
    } finally {
      await session.endSession();
    }
  }

  async list(query: ListTeamsQueryDto): Promise<PaginatedResult<TeamResponse>> {
    const result = await this.teamRepository.findList(query);
    return {
      data: result.data.map((team) => TeamMapper.toResponse(team)),
      meta: result.meta,
    };
  }

  async getById(id: Types.ObjectId): Promise<TeamResponse> {
    const team = await this.teamRepository.findById(id);
    if (!team) {
      throw new AppError(
        ErrorCode.RESOURCE_NOT_FOUND,
        'Team not found',
        HttpStatus.NOT_FOUND,
      );
    }
    return TeamMapper.toResponse(team);
  }

  async update(
    id: Types.ObjectId,
    dto: UpdateTeamDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ) {
    const session = await this.connection.startSession();
    try {
      return await session.withTransaction(async (ts) => {
        const team = await this.teamRepository.findById(id, ts);
        if (!team) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Team not found',
            HttpStatus.NOT_FOUND,
          );
        }

        // Validate & lock department change if present
        let targetDepartmentId = team.departmentId;
        if (
          dto.departmentId &&
          dto.departmentId !== team.departmentId.toString()
        ) {
          await this.lockActiveDepartment(
            new Types.ObjectId(dto.departmentId),
            'Cannot move team to an inactive department',
            ts,
          );
          targetDepartmentId = new Types.ObjectId(dto.departmentId);
        }

        if (dto.name !== undefined || dto.departmentId !== undefined) {
          const targetName = dto.name !== undefined ? dto.name : team.name;
          const existing = await this.teamRepository.findByNameAndDepartment(
            targetName,
            targetDepartmentId,
            id,
            ts,
          );
          if (existing) {
            throw new AppError(
              ErrorCode.RESOURCE_ALREADY_EXISTS,
              'A team with this name already exists in the target department',
              HttpStatus.CONFLICT,
            );
          }
        }

        const updateData = TeamMapper.toUpdateData(dto);
        const changedFields = getChangedFields(
          updateData,
          team as unknown as Record<string, unknown>,
        );

        if (Object.keys(changedFields).length === 0) {
          return TeamMapper.toResponse(team);
        }

        const updated = await this.teamRepository.updateById(
          id,
          {
            ...changedFields,
            updatedBy: actorId,
          },
          ts,
        );

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.TEAM_UPDATED,
            actorId,
            targetId: id,
            targetModel: AuditTargetModel.TEAM,
            details: TeamMapper.toUpdateAuditDetails(team, updated!),
            ipAddress: clientMetadata.ipAddress,
            userAgent: clientMetadata.userAgent,
          },
          ts,
        );

        return TeamMapper.toResponse(updated!);
      });
    } finally {
      await session.endSession();
    }
  }

  async updateStatus(
    id: Types.ObjectId,
    dto: UpdateTeamStatusDto,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ) {
    const session = await this.connection.startSession();
    try {
      return await session.withTransaction(async (ts) => {
        const team = await this.teamRepository.findById(id, ts);
        if (!team) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Team not found',
            HttpStatus.NOT_FOUND,
          );
        }

        if (team.isActive === dto.isActive) {
          return TeamMapper.toResponse(team);
        }

        if (dto.isActive) {
          // Atomically verify & lock department is active before activating team
          await this.lockActiveDepartment(
            team.departmentId,
            'Cannot activate team while its department is inactive',
            ts,
          );
        } else {
          await assertNoActiveEmployeesInOrgUnit(
            this.connection,
            'teamId',
            id,
            'Team',
            ts,
          );
        }

        const updated = await this.teamRepository.updateStatus(
          id,
          dto.isActive,
          ts,
        );

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.TEAM_STATUS_CHANGED,
            actorId,
            targetId: id,
            targetModel: AuditTargetModel.TEAM,
            details: {
              oldValues: { isActive: team.isActive },
              newValues: { isActive: dto.isActive },
            },
            ipAddress: clientMetadata.ipAddress,
            userAgent: clientMetadata.userAgent,
          },
          ts,
        );

        return TeamMapper.toResponse(updated!);
      });
    } finally {
      await session.endSession();
    }
  }

  async delete(
    id: Types.ObjectId,
    actorId: Types.ObjectId,
    clientMetadata: ClientMetadata,
  ) {
    const session = await this.connection.startSession();
    try {
      return await session.withTransaction(async (ts) => {
        const team = await this.teamRepository.findById(id, ts);
        if (!team) {
          throw new AppError(
            ErrorCode.RESOURCE_NOT_FOUND,
            'Team not found',
            HttpStatus.NOT_FOUND,
          );
        }

        if (this.employeeRepository) {
          const hasActiveEmployees =
            await this.employeeRepository.existsActiveReference(
              'teamId',
              id,
              ts,
            );
          if (hasActiveEmployees) {
            throw new AppError(
              ErrorCode.VALIDATION_ERROR,
              'Cannot delete team while active employees are assigned',
              HttpStatus.CONFLICT,
            );
          }
        }

        await assertNoActiveEmployeesInOrgUnit(
          this.connection,
          'teamId',
          id,
          'Team',
          ts,
        );

        const deleted = await this.teamRepository.softDelete(id, actorId, ts);

        await this.auditLogsService.createAuditLog(
          {
            action: AuditAction.TEAM_DELETED,
            actorId,
            targetId: id,
            targetModel: AuditTargetModel.TEAM,
            details: {
              oldValues: {
                name: team.name,
                isActive: team.isActive,
              },
            },
            ipAddress: clientMetadata.ipAddress,
            userAgent: clientMetadata.userAgent,
          },
          ts,
        );

        return deleted;
      });
    } finally {
      await session.endSession();
    }
  }
}
