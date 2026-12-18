import { IsEmail, IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';

function EmptyToUndefined() {
  return Transform(({ value }: { value: unknown }) => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    return value;
  });
}

export class CheckDuplicateDto {
  @ApiPropertyOptional({
    description: 'Email to check for duplicate',
    example: 'lead@example.com',
  })
  @IsOptional()
  @EmptyToUndefined()
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({
    description: 'Phone number to check for duplicate',
    example: '+1234567890',
  })
  @IsOptional()
  @EmptyToUndefined()
  @IsString()
  phone?: string;
}
