import { ApiProperty } from '@nestjs/swagger';
import {
  InvitationTokenStatus,
  OnboardingStatus,
} from '../constants/onboarding.constant';

export class InviteEmployeeResponseDto {
  @ApiProperty({
    description: 'Employee ID',
    example: '60d0fe4f5311236168a109ca',
  })
  employeeId!: string;

  @ApiProperty({
    description: 'Work email address of the employee',
    example: 'employee@example.com',
  })
  email!: string;

  @ApiProperty({
    description: 'Updated onboarding status of the employee',
    enum: OnboardingStatus,
    example: OnboardingStatus.INVITED,
  })
  onboardingStatus!: OnboardingStatus;

  @ApiProperty({
    description: 'Status of the created invitation token',
    enum: InvitationTokenStatus,
    example: InvitationTokenStatus.PENDING,
  })
  invitationStatus!: InvitationTokenStatus;

  @ApiProperty({ description: 'Expiration timestamp of the invitation token' })
  expiresAt!: Date;

  @ApiProperty({
    description: 'Whether the invitation email was successfully delivered',
  })
  emailSent!: boolean;

  @ApiProperty({ description: 'Status description message' })
  message!: string;
}

export class RevokeInviteResponseDto {
  @ApiProperty({
    description: 'Employee ID',
    example: '60d0fe4f5311236168a109ca',
  })
  employeeId!: string;

  @ApiProperty({
    description: 'Updated onboarding status of the employee',
    enum: OnboardingStatus,
    example: OnboardingStatus.PENDING_INVITE,
  })
  onboardingStatus!: OnboardingStatus;

  @ApiProperty({
    description: 'Resulting invitation token status',
    enum: InvitationTokenStatus,
    example: InvitationTokenStatus.REVOKED,
  })
  invitationStatus!: InvitationTokenStatus;

  @ApiProperty({ description: 'Status description message' })
  message!: string;
}
