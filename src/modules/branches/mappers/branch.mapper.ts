import { Types } from 'mongoose';
import { CreateBranchDto } from '../dto/create-branch.dto';
import { UpdateBranchDto } from '../dto/update-branch.dto';
import { Branch } from '../schemas/branch.schema';
import {
  BRANCH_VERIFICATION_CONSTANTS,
  isBranchVerificationConfigValid,
  OfficeVerificationMode,
  resolveBranchVerificationMode,
} from '../constants/branch.constant';

export const DEFAULT_BRANCH_TIMEZONE = 'Asia/Kolkata';

export interface BranchResponse {
  id: string;
  name: string;
  address?: string;
  latitude: number | null;
  longitude: number | null;
  radiusMeters: number;
  allowedIps: string[];
  verificationMode: OfficeVerificationMode;
  isVerificationConfigValid: boolean;
  timezone: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type BranchDocument = Branch & {
  _id: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export class BranchMapper {
  static toCreateData(dto: CreateBranchDto): Partial<Branch> {
    const mode = dto.verificationMode ?? OfficeVerificationMode.IP_ONLY;
    return {
      name: dto.name,
      address: dto.address,
      ...(dto.timezone ? { timezone: dto.timezone } : {}),
      ...(dto.latitude !== undefined ? { latitude: dto.latitude } : {}),
      ...(dto.longitude !== undefined ? { longitude: dto.longitude } : {}),
      radiusMeters:
        dto.radiusMeters ?? BRANCH_VERIFICATION_CONSTANTS.DEFAULT_RADIUS_METERS,
      allowedIps: dto.allowedIps ?? [],
      verificationMode: mode,
      enforceIpCheck: mode === OfficeVerificationMode.IP_ONLY,
    };
  }

  static toUpdateData(dto: UpdateBranchDto): Partial<Branch> {
    return {
      ...(dto.name !== undefined && { name: dto.name }),
      ...(dto.address !== undefined && { address: dto.address }),
      ...(dto.timezone !== undefined && {
        timezone: dto.timezone || DEFAULT_BRANCH_TIMEZONE,
      }),
      ...(dto.latitude !== undefined && { latitude: dto.latitude }),
      ...(dto.longitude !== undefined && { longitude: dto.longitude }),
      ...(dto.radiusMeters !== undefined && {
        radiusMeters: dto.radiusMeters,
      }),
      ...(dto.allowedIps !== undefined && { allowedIps: dto.allowedIps }),
      ...(dto.verificationMode !== undefined && {
        verificationMode: dto.verificationMode,
        enforceIpCheck: dto.verificationMode === OfficeVerificationMode.IP_ONLY,
      }),
    };
  }

  static toUpdateAuditDetails(before: BranchDocument, after: BranchDocument) {
    const beforeIps = before.allowedIps ?? [];
    const afterIps = after.allowedIps ?? [];
    const ipsChanged =
      beforeIps.length !== afterIps.length ||
      beforeIps.some((ip, idx) => ip !== afterIps[idx]);

    const beforeMode = resolveBranchVerificationMode(before);
    const afterMode = resolveBranchVerificationMode(after);

    return {
      changes: {
        ...(before.name !== after.name && {
          name: {
            from: before.name,
            to: after.name,
          },
        }),
        ...(before.address !== after.address && {
          address: {
            from: before.address,
            to: after.address,
          },
        }),
        ...(before.timezone !== after.timezone && {
          timezone: {
            from: before.timezone,
            to: after.timezone,
          },
        }),
        ...(before.latitude !== after.latitude && {
          latitude: {
            from: before.latitude ?? null,
            to: after.latitude ?? null,
          },
        }),
        ...(before.longitude !== after.longitude && {
          longitude: {
            from: before.longitude ?? null,
            to: after.longitude ?? null,
          },
        }),
        ...(before.radiusMeters !== after.radiusMeters && {
          radiusMeters: {
            from: before.radiusMeters,
            to: after.radiusMeters,
          },
        }),
        ...(ipsChanged && {
          allowedIps: {
            from: beforeIps,
            to: afterIps,
          },
        }),
        ...(beforeMode !== afterMode && {
          verificationMode: {
            from: beforeMode,
            to: afterMode,
          },
        }),
      },
    };
  }

  static toResponse(branch: BranchDocument): BranchResponse {
    const verificationMode = resolveBranchVerificationMode(branch);
    return {
      id: branch._id.toString(),
      name: branch.name,
      address: branch.address,
      latitude: branch.latitude ?? null,
      longitude: branch.longitude ?? null,
      radiusMeters:
        branch.radiusMeters ??
        BRANCH_VERIFICATION_CONSTANTS.DEFAULT_RADIUS_METERS,
      allowedIps: branch.allowedIps ?? [],
      verificationMode,
      isVerificationConfigValid: isBranchVerificationConfigValid(branch),
      timezone: branch.timezone || DEFAULT_BRANCH_TIMEZONE,
      isActive: branch.isActive,
      createdAt: branch.createdAt,
      updatedAt: branch.updatedAt,
    };
  }
}
