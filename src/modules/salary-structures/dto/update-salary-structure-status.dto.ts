import { IsBoolean, IsNotEmpty } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class UpdateSalaryStructureStatusDto {
  @ApiProperty({
    description: 'Active status for the salary structure',
    example: false,
  })
  @IsNotEmpty()
  @IsBoolean()
  isActive!: boolean;
}
