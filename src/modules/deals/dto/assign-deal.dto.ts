import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class AssignDealDto {
  @ApiProperty({
    example: '507f1f77bcf86cd799439011',
    description: 'New owner user ID',
  })
  @IsMongoId()
  @IsNotEmpty()
  ownerId!: string;

  @ApiPropertyOptional({
    example: 'Territory rebalance to regional sales executive',
    description: 'Optional reason for ownership assignment or transfer',
  })
  @IsString()
  @IsOptional()
  @MaxLength(500)
  reason?: string;
}
