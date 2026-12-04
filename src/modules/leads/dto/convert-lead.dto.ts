import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsMongoId,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import {
  DealStage,
  OPEN_STAGES,
} from '../../deals/constants/deal-stage.constant';
import { DealPriority } from '../../deals/constants/deal.constant';

export class ConvertLeadDto {
  @ApiPropertyOptional({
    enum: ['CREATE', 'LINK', 'NONE'],
    default: 'CREATE',
    description: 'How to link or create a Company during lead conversion',
  })
  @IsIn(['CREATE', 'LINK', 'NONE'])
  @IsOptional()
  companyMode?: 'CREATE' | 'LINK' | 'NONE' = 'CREATE';

  @ApiPropertyOptional({
    description: 'Existing Company ID when companyMode=LINK',
  })
  @IsMongoId()
  @IsOptional()
  existingCompanyId?: string;

  @ApiPropertyOptional({
    description: 'Override company name when creating Company',
  })
  @IsString()
  @IsOptional()
  @MaxLength(200)
  companyName?: string;

  @ApiPropertyOptional({
    description: 'Optional company domain for duplicate prevention',
  })
  @IsString()
  @IsOptional()
  @MaxLength(200)
  companyDomain?: string;

  @ApiPropertyOptional({
    default: true,
    description: 'Whether to create/link Contact',
  })
  @IsBoolean()
  @IsOptional()
  createContact?: boolean = true;

  @ApiPropertyOptional({
    description: 'Link existing Contact ID instead of creating',
  })
  @IsMongoId()
  @IsOptional()
  existingContactId?: string;

  @ApiPropertyOptional({
    default: false,
    description: 'Optionally create a Deal during conversion (never forced)',
  })
  @IsBoolean()
  @IsOptional()
  createDeal?: boolean = false;

  @ApiPropertyOptional({ description: 'Deal title when createDeal=true' })
  @IsString()
  @IsOptional()
  @MaxLength(200)
  dealTitle?: string;

  @ApiPropertyOptional({
    minimum: 0,
    description: 'Deal amount when createDeal=true',
  })
  @IsNumber()
  @Min(0)
  @IsOptional()
  dealAmount?: number;

  @ApiPropertyOptional({ default: 'USD' })
  @IsString()
  @IsOptional()
  currency?: string;

  @ApiPropertyOptional({ enum: OPEN_STAGES, default: DealStage.QUALIFIED })
  @IsEnum(OPEN_STAGES)
  @IsOptional()
  stage?: DealStage;

  @ApiPropertyOptional({ description: 'Expected deal close date' })
  @IsDateString()
  @IsOptional()
  expectedCloseDate?: string;

  @ApiPropertyOptional({ enum: DealPriority, default: DealPriority.MEDIUM })
  @IsEnum(DealPriority)
  @IsOptional()
  priority?: DealPriority;

  @ApiPropertyOptional({
    description: 'Initial concrete next step for the created deal',
  })
  @IsString()
  @IsOptional()
  @MaxLength(500)
  nextStep?: string;
}
