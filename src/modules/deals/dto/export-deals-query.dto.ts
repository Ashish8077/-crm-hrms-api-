import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { ListDealsQueryDto } from './list-deals-query.dto';

export class ExportDealsQueryDto extends ListDealsQueryDto {
  @ApiPropertyOptional({ enum: ['json', 'csv'], default: 'json' })
  @IsIn(['json', 'csv'])
  @IsOptional()
  format?: 'json' | 'csv' = 'json';
}
