import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsISO8601,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class TransferEmployeeDto {
  @ApiPropertyOptional({
    description: 'Target department ID',
    example: '65f1a2b3c4d5e6f7a8b9c0d1',
  })
  @IsOptional()
  @IsMongoId()
  toDepartmentId?: string;

  @ApiPropertyOptional({
    description: 'Target team ID or null to unassign from team',
    nullable: true,
    example: '65f1a2b3c4d5e6f7a8b9c0d2',
  })
  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsMongoId()
  toTeamId?: string | null;

  @ApiPropertyOptional({
    description: 'Target branch ID',
    example: '65f1a2b3c4d5e6f7a8b9c0d3',
  })
  @IsOptional()
  @IsMongoId()
  toBranchId?: string;

  @ApiPropertyOptional({
    description: 'Target designation ID',
    example: '65f1a2b3c4d5e6f7a8b9c0d4',
  })
  @IsOptional()
  @IsMongoId()
  toDesignationId?: string;

  @ApiPropertyOptional({
    description:
      'Target reporting manager employee ID, or null for top-level roles',
    nullable: true,
    example: '65f1a2b3c4d5e6f7a8b9c0d5',
  })
  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsMongoId()
  toReportingManagerId?: string | null;

  @ApiPropertyOptional({
    description: 'Updated role IDs for the linked user account',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsMongoId({ each: true })
  toRoleIds?: string[];

  @ApiPropertyOptional({
    description: 'Effective date of the transfer (ISO 8601)',
    example: '2026-12-10T00:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601()
  effectiveDate?: string;

  @ApiProperty({
    description: 'Audit reason for transfer',
    example: 'Promoted to Sales Manager under West Region Sales Head',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({
    description:
      'Whether existing historical CRM record ownership should remain attributed to the employee (default true)',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  preserveHistoricalOwnership?: boolean;
}
