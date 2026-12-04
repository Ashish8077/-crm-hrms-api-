import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class UploadDealDocumentDto {
  @ApiPropertyOptional({ example: 'MSA & Order Form v2.pdf' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  fileName?: string;
}
