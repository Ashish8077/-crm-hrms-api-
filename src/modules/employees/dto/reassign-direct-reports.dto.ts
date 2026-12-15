import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class ReassignDirectReportsDto {
  @ApiProperty({
    description: 'Employee ID of the replacement reporting manager',
    example: '65f1a2b3c4d5e6f7a8b9c0d9',
  })
  @IsMongoId()
  targetManagerId!: string;

  @ApiPropertyOptional({
    description:
      'Optional subset of active direct report employee IDs to reassign; omits to reassign all active direct reports',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  employeeIds?: string[];

  @ApiPropertyOptional({
    description: 'Optional audit reason for reporting handover',
    example: 'Manager offboarding handover',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
