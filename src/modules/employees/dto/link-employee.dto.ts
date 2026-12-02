import { IsBoolean, IsMongoId, IsNotEmpty, IsOptional } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class LinkEmployeeDto {
  @ApiProperty({
    description: 'The ID of the user to link to this employee',
    example: '65b1c9e8d4a3e2f1a8b9c0d1',
  })
  @IsNotEmpty()
  @IsMongoId()
  userId!: string;

  @ApiPropertyOptional({
    description:
      'Whether to allow reassigning if the employee or user is already linked',
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  reassign?: boolean;
}
