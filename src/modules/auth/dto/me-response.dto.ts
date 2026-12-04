import { ApiProperty } from '@nestjs/swagger';
import { UserStatus } from '../../users/constants/user-status.constant.js';
import { UserAccessDto } from './user-access.dto.js';

export class MeRoleDto {
  @ApiProperty({
    description: 'Role ID',
    example: '60d5ecb8b392d7001f3e9a5b',
  })
  id!: string;

  @ApiProperty({
    description: 'Role key',
    example: 'sales-executive',
  })
  key!: string;

  @ApiProperty({
    description: 'Role display name',
    example: 'Sales Executive',
  })
  name!: string;
}

export class MeResponseDto {
  @ApiProperty({
    description: 'User ID',
    example: '60d5ecb8b392d7001f3e9a5a',
  })
  id!: string;

  @ApiProperty({
    description: 'User email address',
    example: 'user@example.com',
  })
  email!: string;

  @ApiProperty({
    description: 'User account status',
    enum: UserStatus,
    example: UserStatus.ACTIVE,
  })
  status!: UserStatus;

  @ApiProperty({
    description: 'Active roles assigned to the user',
    type: [MeRoleDto],
  })
  roles!: MeRoleDto[];

  @ApiProperty({
    description:
      'Effective active permission keys granted to the user (["*"] for Super Admin)',
    type: [String],
    example: ['leads.view', 'deals.view'],
  })
  permissions!: string[];

  @ApiProperty({
    description: 'User module access summary for frontend routing',
    type: UserAccessDto,
  })
  access!: UserAccessDto;
}
