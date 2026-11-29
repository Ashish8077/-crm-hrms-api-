import { ApiProperty } from '@nestjs/swagger';

export class UserAccessDto {
  @ApiProperty({
    description: 'Whether user has access to CRM module',
    example: true,
  })
  hasCrmAccess!: boolean;

  @ApiProperty({
    description: 'Whether user has access to HRMS module',
    example: true,
  })
  hasHrmsAccess!: boolean;

  @ApiProperty({
    description: 'Recommended landing route based on module access',
    example: null,
    nullable: true,
    enum: ['/crm', '/hrms', null],
  })
  defaultRoute!: '/crm' | '/hrms' | null;
}
