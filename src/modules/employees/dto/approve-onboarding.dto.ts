import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { TrimString } from '../../../common/decorators/trim-string.decorator';
import { EmploymentStatus } from '../constants/employee.constant';

export const AllowedOnboardingApprovalStatus = {
  ACTIVE: EmploymentStatus.ACTIVE,
  PROBATION: EmploymentStatus.PROBATION,
} as const;

export type AllowedOnboardingApprovalStatus =
  (typeof AllowedOnboardingApprovalStatus)[keyof typeof AllowedOnboardingApprovalStatus];

export class ApproveOnboardingDto {
  @ApiProperty({
    enum: [EmploymentStatus.ACTIVE, EmploymentStatus.PROBATION],
    description: 'Employment status upon approval (ACTIVE or PROBATION only)',
    example: EmploymentStatus.PROBATION,
  })
  @IsNotEmpty({ message: 'employmentStatus is required' })
  @IsIn([EmploymentStatus.ACTIVE, EmploymentStatus.PROBATION], {
    message: 'employmentStatus must be either active or probation',
  })
  employmentStatus!: AllowedOnboardingApprovalStatus;

  @ApiPropertyOptional({
    description: 'Optional verification remarks from HR',
    example: 'Documents verified and onboarding approved.',
    maxLength: 500,
  })
  @IsOptional()
  @IsString()
  @TrimString()
  @MaxLength(500)
  remarks?: string;
}
