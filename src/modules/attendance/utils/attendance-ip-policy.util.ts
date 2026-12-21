import { HttpStatus } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error';
import { ErrorCode } from '../../../common/errors/error-codes';
import { normalizeClientIp } from '../../../common/utils/ip-validation.util';
import {
  OfficeVerificationMode,
  resolveBranchVerificationMode,
} from '../../branches/constants/branch.constant';
import { Branch } from '../../branches/schemas/branch.schema';
import { WorkMode } from '../constants/attendance.constant';
import { AttendanceCalculationUtil } from './attendance-calculation.util';

export type EmployeeAttendanceIpAction =
  'check-in' | 'check-out' | 'break-start' | 'break-end';

export const ATTENDANCE_IP_POLICY_MESSAGES = {
  UNAUTHORIZED_NETWORK:
    'Attendance action is restricted to your authorized office network. Please connect to the approved office Wi-Fi and try again.',
  IP_CONFIG_MISSING:
    'Attendance action is restricted to your authorized office network. Please contact HR to verify office network configuration.',
  BRANCH_MISSING: 'No office branch assigned to this employee.',
} as const;

export interface AttendanceIpResolution {
  verificationIp: string | null;
  actualClientIp: string | null;
  isSimulated: boolean;
  simulatedIp: string | null;
}

export interface EvaluateOfficeAttendanceIpParams {
  action: EmployeeAttendanceIpAction;
  workMode: WorkMode;
  branch: Branch | null;
  ipResolution: AttendanceIpResolution;
}

export interface OfficeAttendanceIpDecision {
  isBypassedRemote: boolean;
  isIpEnforced: boolean;
  verificationMode: OfficeVerificationMode | null;
  isIpVerified: boolean;
  isSimulatedIp?: boolean;
  simulatedIp?: string;
  ipVerificationAudit?: Record<string, unknown>;
}

/**
 * Centralized office IP authorization policy shared by employee-initiated
 * check-in, check-out, break-start, and break-end attendance actions.
 *
 * Security invariants:
 * - Approved remote work modes (WFH / ON_DUTY) determined from trusted server
 *   records bypass office IP enforcement.
 * - Normal OFFICE attendance on branches resolved to IP_ONLY (enforceIpCheck enabled)
 *   must match the current request IP against branch.allowedIps; empty configs,
 *   missing IPs, or malformed IPs fail closed with 403 Forbidden.
 * - Missing or soft-deleted branch assignments fail closed on OFFICE actions.
 * - Employee-facing errors never expose raw IPs or branch IP configuration.
 */
export function evaluateOfficeAttendanceIpPolicy(
  params: EvaluateOfficeAttendanceIpParams,
): OfficeAttendanceIpDecision {
  const { workMode, branch, ipResolution } = params;

  if (workMode !== WorkMode.OFFICE) {
    return {
      isBypassedRemote: true,
      isIpEnforced: false,
      verificationMode: branch ? resolveBranchVerificationMode(branch) : null,
      isIpVerified: false,
    };
  }

  if (!branch) {
    throw new AppError(
      ErrorCode.RESOURCE_NOT_FOUND,
      ATTENDANCE_IP_POLICY_MESSAGES.BRANCH_MISSING,
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }

  const verificationMode = resolveBranchVerificationMode(branch);
  if (verificationMode !== OfficeVerificationMode.IP_ONLY) {
    return {
      isBypassedRemote: false,
      isIpEnforced: false,
      verificationMode,
      isIpVerified: false,
    };
  }

  const branchAllowedIps = (branch.allowedIps ?? [])
    .map((ip) => ip.trim())
    .filter(Boolean);

  if (branchAllowedIps.length === 0) {
    throw new AppError(
      ErrorCode.FORBIDDEN,
      ATTENDANCE_IP_POLICY_MESSAGES.IP_CONFIG_MISSING,
      HttpStatus.FORBIDDEN,
    );
  }

  const candidateIp = normalizeClientIp(ipResolution.verificationIp);
  const isIpMatched = AttendanceCalculationUtil.isIpAllowed(
    candidateIp,
    branchAllowedIps,
  );

  if (!isIpMatched) {
    throw new AppError(
      ErrorCode.FORBIDDEN,
      ATTENDANCE_IP_POLICY_MESSAGES.UNAUTHORIZED_NETWORK,
      HttpStatus.FORBIDDEN,
    );
  }

  const simulatedFields =
    ipResolution.isSimulated && ipResolution.simulatedIp
      ? {
          isSimulatedIp: true,
          simulatedIp: ipResolution.simulatedIp,
          ipVerificationAudit: {
            ipVerificationMode: 'DEVELOPMENT_SIMULATED',
            actualClientIp: ipResolution.actualClientIp,
            simulatedOfficeIp: ipResolution.simulatedIp,
          },
        }
      : {};

  return {
    isBypassedRemote: false,
    isIpEnforced: true,
    verificationMode: OfficeVerificationMode.IP_ONLY,
    isIpVerified: true,
    ...simulatedFields,
  };
}
