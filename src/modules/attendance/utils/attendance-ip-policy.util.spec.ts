import { HttpStatus } from '@nestjs/common';
import { Types } from 'mongoose';
import { ErrorCode } from '../../../common/errors/error-codes';
import { OfficeVerificationMode } from '../../branches/constants/branch.constant';
import { Branch } from '../../branches/schemas/branch.schema';
import { WorkMode } from '../constants/attendance.constant';
import {
  ATTENDANCE_IP_POLICY_MESSAGES,
  EmployeeAttendanceIpAction,
  evaluateOfficeAttendanceIpPolicy,
} from './attendance-ip-policy.util';

describe('evaluateOfficeAttendanceIpPolicy', () => {
  const ipBranch = (overrides: Partial<Branch> = {}): Branch =>
    ({
      _id: new Types.ObjectId(),
      name: 'Noida HQ',
      verificationMode: OfficeVerificationMode.IP_ONLY,
      enforceIpCheck: true,
      allowedIps: ['122.161.64.85', '192.168.10.0/24', '2001:db8::/32'],
      isActive: true,
      deletedAt: null,
      ...overrides,
    }) as unknown as Branch;

  const actions: EmployeeAttendanceIpAction[] = [
    'check-in',
    'check-out',
    'break-start',
    'break-end',
  ];

  it.each(actions)(
    'allows authorized office IP for %s and marks isIpVerified=true',
    (action) => {
      const decision = evaluateOfficeAttendanceIpPolicy({
        action,
        workMode: WorkMode.OFFICE,
        branch: ipBranch(),
        ipResolution: {
          verificationIp: '::ffff:122.161.64.85',
          actualClientIp: '122.161.64.85',
          isSimulated: false,
          simulatedIp: null,
        },
      });

      expect(decision).toEqual({
        isBypassedRemote: false,
        isIpEnforced: true,
        verificationMode: OfficeVerificationMode.IP_ONLY,
        isIpVerified: true,
      });
    },
  );

  it.each(actions)(
    'rejects unauthorized, missing, and malformed IPs with 403 and safe non-leaky message for %s',
    (action) => {
      for (const badIp of [
        '203.0.113.55',
        null,
        '',
        'not-an-ip',
        '999.1.1.1',
      ]) {
        try {
          evaluateOfficeAttendanceIpPolicy({
            action,
            workMode: WorkMode.OFFICE,
            branch: ipBranch(),
            ipResolution: {
              verificationIp: badIp,
              actualClientIp: badIp,
              isSimulated: false,
              simulatedIp: null,
            },
          });
          throw new Error(
            `Expected ${action} with IP ${String(badIp)} to throw`,
          );
        } catch (err) {
          expect(err).toMatchObject({
            code: ErrorCode.FORBIDDEN,
            statusCode: HttpStatus.FORBIDDEN,
            message: ATTENDANCE_IP_POLICY_MESSAGES.UNAUTHORIZED_NETWORK,
          });
          const msg = (err as Error).message;
          expect(msg).not.toContain('122.161.64.85');
          expect(msg).not.toContain('203.0.113.55');
        }
      }
    },
  );

  it('supports multiple allowed IPs and CIDR matches cleanly while rejecting other branch IPs', () => {
    const branch = ipBranch();
    expect(
      evaluateOfficeAttendanceIpPolicy({
        action: 'break-start',
        workMode: WorkMode.OFFICE,
        branch,
        ipResolution: {
          verificationIp: '192.168.10.42',
          actualClientIp: '192.168.10.42',
          isSimulated: false,
          simulatedIp: null,
        },
      }).isIpVerified,
    ).toBe(true);

    expect(() =>
      evaluateOfficeAttendanceIpPolicy({
        action: 'break-end',
        workMode: WorkMode.OFFICE,
        branch,
        ipResolution: {
          verificationIp: '192.168.11.42',
          actualClientIp: '192.168.11.42',
          isSimulated: false,
          simulatedIp: null,
        },
      }),
    ).toThrow(ATTENDANCE_IP_POLICY_MESSAGES.UNAUTHORIZED_NETWORK);
  });

  it('fails closed on empty allowedIps or missing/deleted branch for OFFICE attendance', () => {
    expect(() =>
      evaluateOfficeAttendanceIpPolicy({
        action: 'check-out',
        workMode: WorkMode.OFFICE,
        branch: ipBranch({ allowedIps: [] }),
        ipResolution: {
          verificationIp: '122.161.64.85',
          actualClientIp: '122.161.64.85',
          isSimulated: false,
          simulatedIp: null,
        },
      }),
    ).toThrow(ATTENDANCE_IP_POLICY_MESSAGES.IP_CONFIG_MISSING);

    expect(() =>
      evaluateOfficeAttendanceIpPolicy({
        action: 'break-start',
        workMode: WorkMode.OFFICE,
        branch: null,
        ipResolution: {
          verificationIp: '122.161.64.85',
          actualClientIp: '122.161.64.85',
          isSimulated: false,
          simulatedIp: null,
        },
      }),
    ).toThrow(ATTENDANCE_IP_POLICY_MESSAGES.BRANCH_MISSING);
  });

  it('skips IP enforcement for GPS_ONLY / enforceIpCheck=false and for approved remote work modes', () => {
    const gpsBranch = ipBranch({
      verificationMode: OfficeVerificationMode.GPS_ONLY,
      enforceIpCheck: false,
    });
    expect(
      evaluateOfficeAttendanceIpPolicy({
        action: 'check-out',
        workMode: WorkMode.OFFICE,
        branch: gpsBranch,
        ipResolution: {
          verificationIp: '203.0.113.55',
          actualClientIp: '203.0.113.55',
          isSimulated: false,
          simulatedIp: null,
        },
      }),
    ).toEqual({
      isBypassedRemote: false,
      isIpEnforced: false,
      verificationMode: OfficeVerificationMode.GPS_ONLY,
      isIpVerified: false,
    });

    for (const remoteMode of [WorkMode.WORK_FROM_HOME, WorkMode.ON_DUTY]) {
      for (const action of actions) {
        const decision = evaluateOfficeAttendanceIpPolicy({
          action,
          workMode: remoteMode,
          branch: ipBranch(),
          ipResolution: {
            verificationIp: '203.0.113.55',
            actualClientIp: '203.0.113.55',
            isSimulated: false,
            simulatedIp: null,
          },
        });
        expect(decision.isBypassedRemote).toBe(true);
        expect(decision.isIpEnforced).toBe(false);
      }
    }
  });
});
