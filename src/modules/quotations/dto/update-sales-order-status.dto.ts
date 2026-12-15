import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { SalesOrderStatus } from '../constants/quotation-status.constant';

export class UpdateSalesOrderStatusDto {
  @ApiProperty({ enum: Object.values(SalesOrderStatus) })
  @IsEnum(SalesOrderStatus)
  status!: SalesOrderStatus;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsString()
  @IsOptional()
  @MaxLength(500)
  orderNotes?: string;
}
