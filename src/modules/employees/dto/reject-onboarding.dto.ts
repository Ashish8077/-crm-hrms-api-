import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { TrimString } from '../../../common/decorators/trim-string.decorator';

export class RejectOnboardingDto {
  @ApiProperty({
    description: 'Mandatory reason for rejecting onboarding submission',
    example:
      'Bank account details are incorrect. Please submit the correct details.',
    maxLength: 500,
  })
  @IsNotEmpty({ message: 'Rejection reason is required and cannot be empty' })
  @IsString()
  @TrimString()
  @MaxLength(500)
  reason!: string;
}
