import { Types } from 'mongoose';
import { Department } from '../schemas/department.schema';
import { CreateDepartmentDto } from '../dto/create-department.dto';
import { UpdateDepartmentDto } from '../dto/update-department.dto';

export type DepartmentMapperInput = Department & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
};

export interface DepartmentResponse {
  id: string;
  name: string;
  code?: string;
  description?: string;
  isActive: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}

export class DepartmentMapper {
  static toCreateData(dto: CreateDepartmentDto) {
    return {
      name: dto.name,
      ...(dto.code !== undefined && { code: dto.code }),
      description: dto.description,
    };
  }

  static toUpdateData(dto: UpdateDepartmentDto) {
    return {
      ...(dto.name !== undefined && { name: dto.name }),
      ...(dto.code !== undefined && { code: dto.code }),
      ...(dto.description !== undefined && { description: dto.description }),
    };
  }

  static toUpdateAuditDetails(
    before: DepartmentMapperInput,
    after: DepartmentMapperInput,
  ) {
    return {
      changes: {
        ...(before.name !== after.name && {
          name: { from: before.name, to: after.name },
        }),
        ...((before as any).code !== (after as any).code && {
          code: { from: (before as any).code, to: (after as any).code },
        }),
        ...(before.description !== after.description && {
          description: { from: before.description, to: after.description },
        }),
      },
    };
  }

  static toResponse(department: DepartmentMapperInput): DepartmentResponse {
    return {
      id: department._id.toString(),
      name: department.name,
      code: (department as any).code || undefined,
      description: department.description,
      isActive: department.isActive,
      createdAt: department.createdAt,
      updatedAt: department.updatedAt,
    };
  }
}
