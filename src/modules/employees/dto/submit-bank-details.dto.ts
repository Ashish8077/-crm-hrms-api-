import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { TrimString } from '../../../common/decorators/trim-string.decorator';

export class SubmitBankDetailsDto {
  @ApiProperty({
    description: 'Name of the bank account holder as printed on bank records',
    example: 'John Doe',
    minLength: 2,
    maxLength: 100,
  })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  @MinLength(2)
  @MaxLength(100)
  accountHolderName!: string;

  @ApiProperty({
    description: 'Bank account number (9 to 18 digits)',
    example: '123456789012',
    minLength: 9,
    maxLength: 18,
  })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  @Matches(/^\d{9,18}$/, {
    message: 'Account number must contain between 9 and 18 digits',
  })
  accountNumber!: string;

  @ApiProperty({
    description: '11-character Indian Financial System Code (IFSC)',
    example: 'HDFC0001234',
  })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  @Matches(/^[A-Z]{4}0[A-Z0-9]{6}$/i, {
    message:
      'Invalid IFSC code format. Expected 11 characters, e.g. HDFC0001234',
  })
  ifscCode!: string;

  @ApiProperty({
    description: 'Name of the bank',
    example: 'HDFC Bank',
    minLength: 2,
    maxLength: 100,
  })
  @IsNotEmpty()
  @IsString()
  @TrimString()
  @MinLength(2)
  @MaxLength(100)
  bankName!: string;

  @ApiPropertyOptional({
    description: 'Bank branch name or location',
    example: 'Koramangala Branch',
    maxLength: 100,
  })
  @IsOptional()
  @IsString()
  @TrimString()
  @MaxLength(100)
  branchName?: string;
}
