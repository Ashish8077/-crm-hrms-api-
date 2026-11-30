import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { TrimString } from '../../../common/decorators/trim-string.decorator.js';

export class AcceptInviteDto {
  @ApiProperty({
    description: 'Plaintext invitation token received in the invitation email',
    example: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
  })
  @IsString()
  @TrimString()
  @IsNotEmpty()
  token!: string;

  @ApiProperty({
    description:
      'User password (must meet complexity policy for new accounts; verified as credentials for existing accounts)',
    example: 'StrongP@ssw0rd!',
    maxLength: 128,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  password!: string;
}
