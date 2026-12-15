import { HttpStatus } from '@nestjs/common';
import { ClientSession, Connection, Types } from 'mongoose';
import { AppError } from '../errors/app-error';
import { ErrorCode } from '../errors/error-codes';

/**
 * Verifies no non-offboarded (active, probation, notice_period, or pending_approval)
 * employees remain linked to an organizational unit before deactivating or deleting it.
 */
export async function assertNoActiveEmployeesInOrgUnit(
  connection: Connection | undefined,
  fieldName: 'departmentId' | 'teamId' | 'designationId' | 'branchId',
  entityId: Types.ObjectId,
  entityLabel: string,
  session?: ClientSession,
): Promise<void> {
  const employeeModel = connection?.models?.Employee;
  if (!employeeModel || typeof employeeModel.countDocuments !== 'function') {
    return;
  }

  const query = employeeModel.countDocuments({
    [fieldName]: entityId,
    deletedAt: null,
    employmentStatus: { $nin: ['resigned', 'terminated'] },
  });

  if (session && typeof query.session === 'function') {
    query.session(session);
  }

  const count = await query.exec();
  if (count > 0) {
    throw new AppError(
      ErrorCode.CONCURRENT_MODIFICATION,
      `Cannot deactivate or delete ${entityLabel} while ${count} active or pending employee(s) remain assigned.`,
      HttpStatus.CONFLICT,
    );
  }
}

export async function assertNoActiveTeamsInDepartment(
  connection: Connection | undefined,
  departmentId: Types.ObjectId,
  session?: ClientSession,
): Promise<void> {
  const teamModel = connection?.models?.Team;
  if (!teamModel || typeof teamModel.countDocuments !== 'function') {
    return;
  }

  const query = teamModel.countDocuments({
    departmentId,
    deletedAt: null,
    isActive: true,
  });

  if (session && typeof query.session === 'function') {
    query.session(session);
  }

  const count = await query.exec();
  if (count > 0) {
    throw new AppError(
      ErrorCode.CONCURRENT_MODIFICATION,
      `Cannot deactivate or delete Department while ${count} active team(s) belong to it.`,
      HttpStatus.CONFLICT,
    );
  }
}
