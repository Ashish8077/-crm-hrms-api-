import { Controller, Get } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { PermissionRepository } from './repositories/permission.repository';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from './constants/permission.constant';

@ApiTags('Permissions')
@ApiBearerAuth()
@Controller({
  path: 'permissions',
  version: '1',
})
export class PermissionsController {
  constructor(private readonly permissionRepository: PermissionRepository) {}

  @Get()
  @ApiOperation({ summary: 'List all active permissions in the catalog' })
  @ApiOkResponse({ description: 'Permissions retrieved successfully' })
  @RequirePermissions(PermissionKeys.ROLES_VIEW)
  async findAll() {
    const permissions = await this.permissionRepository.findAllActive();
    return {
      success: true,
      data: permissions,
    };
  }
}
