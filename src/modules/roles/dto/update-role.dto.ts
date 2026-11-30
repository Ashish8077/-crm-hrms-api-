import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { TrimString } from '../../../common/decorators/trim-string.decorator.js';

export class UpdateRoleDto {
  @ApiPropertyOptional({
    example: 'HR Manager',
    description: 'The name of the role',
  })
  @IsString()
  @TrimString()
  @IsOptional()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({
    example: 'Manages HR operations',
    description: 'Optional description of the role',
  })
  @IsString()
  @TrimString()
  @IsOptional()
  @MaxLength(255)
  description?: string;

  @ApiPropertyOptional({
    example: true,
    description:
      'Whether this role is the default role assigned to employees during invitation acceptance',
  })
  @IsBoolean()
  @IsOptional()
  isDefault?: boolean;
}
