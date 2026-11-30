import { ApiProperty } from '@nestjs/swagger';
import { EmployeeDocumentCategory } from '../constants/employee-document.constant';

export class EmployeeDocumentResponseDto {
  @ApiProperty({ example: '60d5ec49f1b2c82d8c8e4111' })
  id!: string;

  @ApiProperty({ example: '60d5ec49f1b2c82d8c8e4222' })
  employeeId!: string;

  @ApiProperty({
    enum: EmployeeDocumentCategory,
    example: EmployeeDocumentCategory.CONTRACT,
  })
  category!: EmployeeDocumentCategory;

  @ApiProperty({ example: 'employment_contract.pdf' })
  originalFileName!: string;

  @ApiProperty({ example: 'application/pdf' })
  mimeType!: string;

  @ApiProperty({ example: 1048576 })
  fileSize!: number;

  @ApiProperty({ example: '60d5ec49f1b2c82d8c8e4000' })
  uploadedBy!: string;

  @ApiProperty({ example: '2026-01-15T10:00:00.000Z' })
  createdAt!: Date;
}
