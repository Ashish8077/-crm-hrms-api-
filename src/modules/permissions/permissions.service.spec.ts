/* eslint-disable @typescript-eslint/unbound-method */
import { HttpStatus } from '@nestjs/common';
import { Types } from 'mongoose';
import { AppError } from '../../common/errors/app-error';
import { ErrorCode } from '../../common/errors/error-codes';
import { PermissionAction } from './constants/permission.constant';
import { PermissionRepository } from './repositories/permission.repository';
import { PermissionsService } from './permissions.service';
import { SystemRole } from '../roles/constants/role.constant';

describe('PermissionsService', () => {
  let permissionRepository: jest.Mocked<PermissionRepository>;
  let findRoleOne: jest.Mock;
  let service: PermissionsService;

  const samplePermId = new Types.ObjectId();
  const actorRoleId = new Types.ObjectId();

  beforeEach(() => {
    permissionRepository = {
      findByIds: jest.fn(),
      findActiveByIds: jest.fn(),
      findActiveByKey: jest.fn(),
      findActiveByKeys: jest.fn(),
      findAllActive: jest.fn(),
      findPaginated: jest.fn().mockResolvedValue({
        permissions: [
          {
            _id: samplePermId,
            key: 'employees.view',
            module: 'employees',
            action: PermissionAction.VIEW,
            description: 'View employees',
            isActive: true,
          },
        ],
        total: 1,
      }),
    } as unknown as jest.Mocked<PermissionRepository>;

    findRoleOne = jest.fn().mockResolvedValue(null);
    const mockConnection = {
      collection: jest.fn().mockReturnValue({ findOne: findRoleOne }),
    };

    service = new PermissionsService(
      permissionRepository,
      mockConnection as never,
    );
  });

  it('returns only active permissions by default with projected DTO fields and pagination meta', async () => {
    const res = await service.list(
      { page: 1, limit: 50, module: 'EMPLOYEES', search: 'view' },
      [actorRoleId],
    );

    expect(permissionRepository.findPaginated).toHaveBeenCalledWith(0, 50, {
      isActive: true,
      module: 'employees',
      $or: [
        { key: { $regex: 'view', $options: 'i' } },
        { module: { $regex: 'view', $options: 'i' } },
        { description: { $regex: 'view', $options: 'i' } },
      ],
    });
    expect(res.data).toEqual([
      {
        _id: samplePermId.toString(),
        key: 'employees.view',
        module: 'employees',
        action: PermissionAction.VIEW,
        description: 'View employees',
        isActive: true,
      },
    ]);
    expect(res.meta).toEqual({
      total: 1,
      page: 1,
      limit: 50,
      totalPages: 1,
      hasNextPage: false,
      hasPreviousPage: false,
    });
  });

  it('rejects includeInactive=true for non-Super Admin actors with 403 FORBIDDEN', async () => {
    findRoleOne.mockResolvedValueOnce(null);

    await expect(
      service.list({ page: 1, limit: 20, includeInactive: true }, [
        actorRoleId,
      ]),
    ).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
      statusCode: HttpStatus.FORBIDDEN,
    });
    expect(permissionRepository.findPaginated).not.toHaveBeenCalled();
  });

  it('allows includeInactive=true strictly for active Super Admin actors', async () => {
    findRoleOne.mockResolvedValueOnce({
      _id: actorRoleId,
      key: SystemRole.SUPER_ADMIN,
      isActive: true,
    });

    await service.list({ page: 1, limit: 20, includeInactive: true }, [
      actorRoleId,
    ]);

    expect(findRoleOne).toHaveBeenCalledWith({
      _id: { $in: [actorRoleId] },
      key: SystemRole.SUPER_ADMIN,
      isActive: true,
    });
    expect(permissionRepository.findPaginated).toHaveBeenCalledWith(0, 20, {});
  });

  it('rejects missing actorRoleIds when includeInactive=true', async () => {
    await expect(
      service.list({ page: 1, limit: 20, includeInactive: true }, []),
    ).rejects.toThrow(AppError);
  });
});
