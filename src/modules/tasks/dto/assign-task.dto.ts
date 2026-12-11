import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsMongoId, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class AssignTaskDto {
  @ApiProperty({
    example: '507f1f77bcf86cd799439011',
    description: 'User ID of the new assignee',
  })
  @IsMongoId()
  @IsNotEmpty()
  assignedTo!: string;

  @ApiPropertyOptional({ example: 'Balancing workload across sales pod' })
  @IsString()
  @IsOptional()
  reason?: string;
}
