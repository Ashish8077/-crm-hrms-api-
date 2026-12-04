/* eslint-disable @typescript-eslint/unbound-method */
import { Reflector } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { REQUIRE_PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import {
  PermissionAction,
  PermissionKeys,
} from './constants/permission.constant';
import { PermissionsController } from './permissions.controller';
import { PermissionsService } from './permissions.service';

describe('PermissionsController', () => {
  let controller: PermissionsController;
  let permissionsService: jest.Mocked<PermissionsService>;

  const userId = new Types.ObjectId();
  const roleId = new Types.ObjectId();
  const mockRequest = {
    user: { userId, sessionId: new Types.ObjectId(), roleIds: [roleId] },
  } as unknown as AuthenticatedRequest;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PermissionsController],
      providers: [
        {
          provide: PermissionsService,
          useValue: {
            list: jest.fn().mockResolvedValue({
              data: [
                {
                  _id: new Types.ObjectId().toString(),
                  key: 'employees.view',
                  module: 'employees',
                  action: PermissionAction.VIEW,
                  description: 'View employees',
                  isActive: true,
                },
              ],
              meta: {
                total: 1,
                page: 1,
                limit: 20,
                totalPages: 1,
                hasNextPage: false,
                hasPreviousPage: false,
              },
            }),
          },
        },
      ],
    }).compile();

    controller = module.get<PermissionsController>(PermissionsController);
    permissionsService = module.get(PermissionsService);
  });

  it('requires roles.view permission metadata on list endpoint', () => {
    const reflector = new Reflector();
    const listDescriptor = Object.getOwnPropertyDescriptor(
      PermissionsController.prototype,
      'list',
    )?.value as ((...args: unknown[]) => unknown) | undefined;
    expect(listDescriptor).toBeDefined();
    const required = reflector.get<string[]>(
      REQUIRE_PERMISSIONS_KEY,
      listDescriptor!,
    );

    expect(required).toEqual([PermissionKeys.ROLES_VIEW]);
  });

  it('lists active permissions via PermissionsService with actor roleIds', async () => {
    const result = await controller.list({ page: 1, limit: 20 }, mockRequest);

    expect(result.success).toBe(true);
    expect(result.data).toHaveLength(1);
    expect(result.meta.total).toBe(1);
    expect(permissionsService.list).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, limit: 20 }),
      [roleId],
    );
  });
});
