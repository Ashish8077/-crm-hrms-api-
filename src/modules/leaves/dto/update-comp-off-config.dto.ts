import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { LEAVES_CONSTANTS } from '../constants/leaves.constant';

export class UpdateCompOffConfigDto {
  @ApiPropertyOptional({
    description:
      'Number of calendar days a Comp-Off credit remains valid from attendanceDate',
    minimum: LEAVES_CONSTANTS.COMP_OFF_VALIDITY_DAYS_MIN,
    maximum: LEAVES_CONSTANTS.COMP_OFF_VALIDITY_DAYS_MAX,
    example: LEAVES_CONSTANTS.DEFAULT_COMP_OFF_VALIDITY_DAYS,
  })
  @IsOptional()
  @IsInt({ message: 'validityDays must be a whole integer' })
  @Min(LEAVES_CONSTANTS.COMP_OFF_VALIDITY_DAYS_MIN, {
    message: `validityDays must be at least ${LEAVES_CONSTANTS.COMP_OFF_VALIDITY_DAYS_MIN}`,
  })
  @Max(LEAVES_CONSTANTS.COMP_OFF_VALIDITY_DAYS_MAX, {
    message: `validityDays cannot exceed ${LEAVES_CONSTANTS.COMP_OFF_VALIDITY_DAYS_MAX}`,
  })
  validityDays?: number;

  @ApiPropertyOptional({
    description:
      'Minimum qualifying overtime (normal day) or working minutes (off-day) required to earn half-day Comp-Off',
    minimum: LEAVES_CONSTANTS.COMP_OFF_MINUTES_MIN,
    maximum: LEAVES_CONSTANTS.COMP_OFF_MINUTES_MAX,
    example: LEAVES_CONSTANTS.DEFAULT_COMP_OFF_MIN_QUALIFYING_MINUTES,
  })
  @IsOptional()
  @IsInt({ message: 'minimumQualifyingMinutes must be a whole integer' })
  @Min(LEAVES_CONSTANTS.COMP_OFF_MINUTES_MIN, {
    message: `minimumQualifyingMinutes must be at least ${LEAVES_CONSTANTS.COMP_OFF_MINUTES_MIN}`,
  })
  @Max(LEAVES_CONSTANTS.COMP_OFF_MINUTES_MAX, {
    message: `minimumQualifyingMinutes cannot exceed ${LEAVES_CONSTANTS.COMP_OFF_MINUTES_MAX}`,
  })
  minimumQualifyingMinutes?: number;

  @ApiPropertyOptional({
    description:
      'Minimum qualifying minutes required to earn 1 full Comp-Off day',
    minimum: LEAVES_CONSTANTS.COMP_OFF_MINUTES_MIN,
    maximum: LEAVES_CONSTANTS.COMP_OFF_MINUTES_MAX,
    example: LEAVES_CONSTANTS.DEFAULT_COMP_OFF_FULL_DAY_THRESHOLD_MINUTES,
  })
  @IsOptional()
  @IsInt({ message: 'fullDayThresholdMinutes must be a whole integer' })
  @Min(LEAVES_CONSTANTS.COMP_OFF_MINUTES_MIN, {
    message: `fullDayThresholdMinutes must be at least ${LEAVES_CONSTANTS.COMP_OFF_MINUTES_MIN}`,
  })
  @Max(LEAVES_CONSTANTS.COMP_OFF_MINUTES_MAX, {
    message: `fullDayThresholdMinutes cannot exceed ${LEAVES_CONSTANTS.COMP_OFF_MINUTES_MAX}`,
  })
  fullDayThresholdMinutes?: number;
}
