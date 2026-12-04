import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/dto/pagination-query.dto';
import { TrimString } from '../../../common/decorators/trim-string.decorator.js';

export class GetPermissionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Filter by module name (case-insensitive exact match)',
    example: 'employees',
  })
  @IsOptional()
  @IsString()
  @TrimString()
  @MaxLength(100)
  module?: string;

  @ApiPropertyOptional({
    description: 'Search term across key, module, or description',
    example: 'roles',
  })
  @IsOptional()
  @IsString()
  @TrimString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    description:
      'Include inactive permissions (restricted strictly to Super Admin)',
    example: false,
    type: Boolean,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return value;
  })
  @IsBoolean()
  includeInactive?: boolean;
}
