import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  registerDecorator,
  ValidationOptions,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TrimString } from '../../../common/decorators/trim-string.decorator.js';
import { IsIanaTimezone } from '../../../common/validation/decorators/is-iana-timezone.decorator';
import { isValidIpOrCidr } from '../../../common/utils/ip-validation.util';
import {
  BRANCH_VERIFICATION_CONSTANTS,
  OfficeVerificationMode,
} from '../constants/branch.constant';

export function IsIpOrCidrList(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isIpOrCidrList',
      target: object.constructor,
      propertyName,
      options: {
        message:
          'allowedIps must contain valid IPv4, IPv6, or CIDR addresses (e.g. 203.0.113.10 or 203.0.113.0/24)',
        ...validationOptions,
      },
      validator: {
        validate(value: unknown): boolean {
          if (!Array.isArray(value)) return false;
          return value.every(
            (item) => typeof item === 'string' && isValidIpOrCidr(item),
          );
        },
      },
    });
  };
}

export class CreateBranchDto {
  @ApiProperty({
    description: 'Name of the branch or location',
    example: 'Headquarters',
  })
  @IsNotEmpty()
  @TrimString()
  @IsString()
  @MaxLength(100)
  name!: string;

  @ApiPropertyOptional({
    description: 'Physical address of the branch',
    example: '123 Main St, New York, NY 10001',
  })
  @IsOptional()
  @TrimString()
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional({
    description: 'Local IANA timezone of the branch (e.g. Asia/Kolkata)',
    example: 'Asia/Kolkata',
  })
  @IsOptional()
  @TrimString()
  @IsString()
  @MaxLength(50)
  @IsIanaTimezone()
  timezone?: string;

  @ApiPropertyOptional({
    description: 'Office GPS latitude (-90 to 90)',
    example: 12.9716,
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  @ApiPropertyOptional({
    description: 'Office GPS longitude (-180 to 180)',
    example: 77.5946,
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  longitude?: number | null;

  @ApiPropertyOptional({
    description: 'Geofence radius in metres (defaults to 60m)',
    example: 60,
    minimum: BRANCH_VERIFICATION_CONSTANTS.MIN_RADIUS_METERS,
    maximum: BRANCH_VERIFICATION_CONSTANTS.MAX_RADIUS_METERS,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(BRANCH_VERIFICATION_CONSTANTS.MIN_RADIUS_METERS)
  @Max(BRANCH_VERIFICATION_CONSTANTS.MAX_RADIUS_METERS)
  radiusMeters?: number;

  @ApiPropertyOptional({
    description: 'Allowed public static IPs or CIDR subnets for IP_ONLY mode',
    example: ['203.0.113.10', '203.0.113.0/24'],
    type: [String],
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (!Array.isArray(value)) return value;
    const rawItems: unknown[] = value;
    const cleaned: unknown[] = rawItems
      .map((item: unknown): unknown =>
        typeof item === 'string' ? item.trim() : item,
      )
      .filter((item: unknown) => item !== '');
    return Array.from(new Set(cleaned));
  })
  @IsArray()
  @ArrayMaxSize(BRANCH_VERIFICATION_CONSTANTS.MAX_ALLOWED_IPS)
  @IsString({ each: true })
  @IsIpOrCidrList()
  allowedIps?: string[];

  @ApiPropertyOptional({
    description: 'Office attendance verification policy (IP_ONLY or GPS_ONLY)',
    enum: OfficeVerificationMode,
    default: OfficeVerificationMode.IP_ONLY,
  })
  @IsOptional()
  @IsEnum(OfficeVerificationMode)
  verificationMode?: OfficeVerificationMode;
}
