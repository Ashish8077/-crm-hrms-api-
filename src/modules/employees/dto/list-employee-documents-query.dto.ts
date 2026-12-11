import { IsEnum, IsOptional } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationQueryDto } from '../../../common/pagination/dto/pagination-query.dto';
import { EmployeeDocumentCategory } from '../constants/employee-document.constant';

export class ListEmployeeDocumentsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    enum: EmployeeDocumentCategory,
    description: 'Filter documents by category',
    example: EmployeeDocumentCategory.CONTRACT,
  })
  @IsOptional()
  @IsEnum(EmployeeDocumentCategory)
  category?: EmployeeDocumentCategory;
}
