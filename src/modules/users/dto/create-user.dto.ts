import {
  IsArray,
  IsEmail,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Types } from 'mongoose';
import { IsStrongPassword } from '../../../common/decorators/is-strong-password.decorator.js';
import { TrimString } from '../../../common/decorators/trim-string.decorator.js';

export class CreateUserDto {
  @ApiProperty({
    description: 'Email address of the user',
    example: 'john.doe@example.com',
  })
  @IsEmail()
  @TrimString()
  @IsNotEmpty()
  email!: string;

  @ApiProperty({
    description: 'Password for the user',
    example: 'StrongP@ssw0rd!',
    minLength: 8,
  })
  @IsString()
  @IsNotEmpty()
  @IsStrongPassword()
  password!: string;

  @ApiPropertyOptional({
    description: 'Optional initial role IDs to assign (Super Admin only)',
    type: [String],
    example: ['65b1c9e8d4a3e2f1a8b9c0d1'],
  })
  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  roleIds?: Types.ObjectId[];
}
