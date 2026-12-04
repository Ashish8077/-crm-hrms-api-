import { Controller, Get, Query, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import { PermissionKeys } from './constants/permission.constant';
import { GetPermissionsQueryDto } from './dto/get-permissions-query.dto';
import { PermissionsService } from './permissions.service';

@ApiTags('Permissions')
@ApiBearerAuth()
@Controller({
  path: 'permissions',
  version: '1',
})
export class PermissionsController {
  constructor(private readonly permissionsService: PermissionsService) {}

  @Get()
  @ApiOperation({
    summary: 'List permission catalog entries (active by default)',
  })
  @ApiOkResponse({ description: 'Permission catalog retrieved successfully.' })
  @RequirePermissions(PermissionKeys.ROLES_VIEW)
  async list(
    @Query() query: GetPermissionsQueryDto,
    @Req() request: AuthenticatedRequest,
  ) {
    const result = await this.permissionsService.list(
      query,
      request.user.roleIds,
    );
    return {
      success: true,
      data: result.data,
      meta: result.meta,
    };
  }
}
