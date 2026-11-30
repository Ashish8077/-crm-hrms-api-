import { Types } from 'mongoose';
import { Role } from '../schemas/role.schema';

export interface CreateCustomRoleData {
  key: string;
  name: string;
  description?: string;
  permissionIds: Types.ObjectId[];
  isSystemRole: boolean;
  isActive: boolean;
  isDefault?: boolean;
}

export interface UpdateCustomRoleData {
  name?: string;
  description?: string;
  permissionIds?: Types.ObjectId[];
  isDefault?: boolean;
}

export type RoleLean = Role & {
  _id: Types.ObjectId;
};
