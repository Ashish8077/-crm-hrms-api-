import { Types } from 'mongoose';

export interface UserAccessSummary {
  hasCrmAccess: boolean;
  hasHrmsAccess: boolean;
  defaultRoute: '/crm' | '/hrms' | null;
}

/** Result of a successful login operation. */
export interface LoginResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: {
    id: string;
    email: string;
  };
  access: UserAccessSummary;
}

/** Client metadata required for audit and security tracking. */

/** Result of a successful refresh operation. */
export interface RefreshResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: {
    id: string;
    email: string;
  };
}

export interface LogoutData {
  userId: Types.ObjectId;
  sessionId: Types.ObjectId;
  ipAddress: string | null;
  userAgent: string | null;
}
