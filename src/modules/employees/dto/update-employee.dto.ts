import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { IsMongoId, IsOptional, ValidateIf } from 'class-validator';
import { CreateEmployeeDto } from './create-employee.dto';

export class UpdateEmployeeDto extends PartialType(
  OmitType(CreateEmployeeDto, [
    'teamId',
    'reportingManagerId',
    'employeeCode',
  ] as const),
) {
  @ApiPropertyOptional({
    description: 'Team ID (pass null to clear assignment)',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsMongoId()
  teamId?: string | null;

  @ApiPropertyOptional({
    description: 'Reporting Manager (Employee ID, pass null to clear)',
    nullable: true,
    type: String,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsMongoId()
  reportingManagerId?: string | null;
}
