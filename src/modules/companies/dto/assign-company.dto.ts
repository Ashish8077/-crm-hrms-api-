import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsMongoId, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class AssignCompanyDto {
  @ApiProperty({
    example: '507f1f77bcf86cd799439011',
    description: 'Assigned account manager user ID',
  })
  @IsMongoId()
  @IsNotEmpty()
  ownerId!: string;

  @ApiPropertyOptional({
    example: 'Rebalancing regional territory coverage',
    description: 'Optional reason for ownership assignment or transfer',
  })
  @IsString()
  @IsOptional()
  reason?: string;
}
