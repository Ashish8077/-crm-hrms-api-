import { Types } from 'mongoose';
import { User } from '../schemas/user.schema';
import { UserStatus } from '../constants/user-status.constant';
import type { UserLinkedEmployeeSummaryDto } from '../../employees/dto/employee-lookup-response.dto';

export type UserMapperInput = User & {
  _id: Types.ObjectId | string;
};

export interface UserResponse {
  id: string;
  email: string;
  status: UserStatus;
  roleIds: string[];
  lastLoginAt: Date | null;
  employee?: UserLinkedEmployeeSummaryDto | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export class UserMapper {
  static toUpdateAuditDetails(before: UserMapperInput, after: UserMapperInput) {
    return {
      changes: {
        ...(before.email !== after.email && {
          email: { from: before.email, to: after.email },
        }),
      },
    };
  }

  static toResponse(
    user: UserMapperInput,
    employee?: UserLinkedEmployeeSummaryDto | null,
  ): UserResponse {
    return {
      id: user._id.toString(),
      email: user.email,
      status: user.status,
      roleIds: (user.roleIds ?? []).map((id) => id.toString()),
      lastLoginAt: user.lastLoginAt ?? null,
      ...(employee !== undefined ? { employee } : {}),
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }
}
