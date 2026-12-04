import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ReviewCompOffDto {
  @ApiProperty({
    description: 'Review decision (APPROVED or REJECTED)',
    enum: ['APPROVED', 'REJECTED'],
    example: 'APPROVED',
  })
  @IsNotEmpty({ message: 'status is required' })
  @IsIn(['APPROVED', 'REJECTED'], {
    message: 'status must be either APPROVED or REJECTED',
  })
  status!: 'APPROVED' | 'REJECTED';

  @ApiPropertyOptional({
    description:
      'Granted comp-off days credit (0.5 for half day, 1 for full day). When omitted, preserves the claimed record earnedDays.',
    enum: [0.5, 1],
    example: 0.5,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    const parsed = Number(value);
    return Number.isNaN(parsed) ? value : parsed;
  })
  @IsIn([0.5, 1], {
    message: 'earnedDays must be either 0.5 or 1',
  })
  earnedDays?: 0.5 | 1;

  @ApiPropertyOptional({
    description: 'Review remarks or rejection reason',
    example: 'Verified against server maintenance logs.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string'
      ? value
          .replace(/<[^>]*>/g, '')
          .trim()
          .slice(0, 500)
      : undefined,
  )
  remarks?: string;
}
