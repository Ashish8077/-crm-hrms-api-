export enum OfficeVerificationMode {
  IP_ONLY = 'IP_ONLY',
  GPS_ONLY = 'GPS_ONLY',
}

export const BRANCH_VERIFICATION_CONSTANTS = {
  DEFAULT_RADIUS_METERS: 60,
  MIN_RADIUS_METERS: 10,
  MAX_RADIUS_METERS: 5000,
  MAX_ALLOWED_IPS: 100,
} as const;

export interface BranchVerificationShape {
  verificationMode?: OfficeVerificationMode | null;
  enforceIpCheck?: boolean | null;
  allowedIps?: string[] | null;
  latitude?: number | null;
  longitude?: number | null;
  radiusMeters?: number | null;
}

/**
 * Resolves the authoritative office verification mode for a branch,
 * preserving backwards compatibility with legacy branches that only set `enforceIpCheck`.
 */
export function resolveBranchVerificationMode(
  branch?: BranchVerificationShape | null,
): OfficeVerificationMode {
  if (
    branch?.verificationMode === OfficeVerificationMode.IP_ONLY ||
    branch?.verificationMode === OfficeVerificationMode.GPS_ONLY
  ) {
    return branch.verificationMode;
  }
  return branch?.enforceIpCheck === false
    ? OfficeVerificationMode.GPS_ONLY
    : OfficeVerificationMode.IP_ONLY;
}

export function hasValidBranchCoordinates(
  branch?: BranchVerificationShape | null,
): boolean {
  const lat = branch?.latitude;
  const lng = branch?.longitude;
  return (
    typeof lat === 'number' &&
    Number.isFinite(lat) &&
    lat >= -90 &&
    lat <= 90 &&
    typeof lng === 'number' &&
    Number.isFinite(lng) &&
    lng >= -180 &&
    lng <= 180
  );
}

export function isBranchVerificationConfigValid(
  branch?: BranchVerificationShape | null,
): boolean {
  if (!branch) return false;
  const mode = resolveBranchVerificationMode(branch);
  if (mode === OfficeVerificationMode.IP_ONLY) {
    const ips = (branch.allowedIps ?? [])
      .map((ip) => (typeof ip === 'string' ? ip.trim() : ''))
      .filter(Boolean);
    return ips.length > 0;
  }
  const radius =
    branch.radiusMeters ?? BRANCH_VERIFICATION_CONSTANTS.DEFAULT_RADIUS_METERS;
  return (
    hasValidBranchCoordinates(branch) &&
    typeof radius === 'number' &&
    Number.isFinite(radius) &&
    radius >= BRANCH_VERIFICATION_CONSTANTS.MIN_RADIUS_METERS &&
    radius <= BRANCH_VERIFICATION_CONSTANTS.MAX_RADIUS_METERS
  );
}
