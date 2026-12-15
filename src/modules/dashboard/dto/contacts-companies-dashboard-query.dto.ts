import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsMongoId, IsOptional } from 'class-validator';

export class ContactsCompaniesDashboardQueryDto {
  @ApiPropertyOptional({
    description:
      'Optional owner userId filter within the caller authorized DataScope',
  })
  @IsMongoId()
  @IsOptional()
  ownerId?: string;

  @ApiPropertyOptional({
    enum: ['SELF', 'SUBTREE'],
    default: 'SUBTREE',
    description:
      'When ownerId is provided, SUBTREE includes authorized reporting subordinates and SELF scopes strictly to ownerId',
  })
  @IsIn(['SELF', 'SUBTREE'])
  @IsOptional()
  scopeMode?: 'SELF' | 'SUBTREE';
}
