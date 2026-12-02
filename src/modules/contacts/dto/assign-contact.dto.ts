import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsMongoId, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class AssignContactDto {
  @ApiProperty({
    example: '507f1f77bcf86cd799439011',
    description: 'Assigned sales rep user ID',
  })
  @IsMongoId()
  @IsNotEmpty()
  ownerId!: string;

  @ApiPropertyOptional({
    example: 'Account reassigned within territory',
    description: 'Optional reason for ownership assignment or transfer',
  })
  @IsString()
  @IsOptional()
  reason?: string;
}
