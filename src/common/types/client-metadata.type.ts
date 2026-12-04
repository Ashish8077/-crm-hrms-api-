import type { Types } from 'mongoose';

export interface ClientMetadata {
  ipAddress: string | null;
  userAgent: string | null;
  requestId?: string | null;
  actorRoleIds?: Types.ObjectId[];
}
