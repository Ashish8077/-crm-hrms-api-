import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { IsValidCalendarDate } from '../../../common/validation/decorators/is-valid-calendar-date.decorator';
import {
  EXPENSE_CONSTANTS,
  EXPENSE_SORT_FIELDS,
  EXPENSE_SORT_ORDERS,
  ExpenseApprovalDecision,
  ExpenseCategory,
  ExpenseStatus,
  type ExpenseSortField,
  type ExpenseSortOrder,
} from '../constants/expense.constant';

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class CreateExpenseDto {
  @ApiProperty({
    example: 'Client Lunch Meeting',
    minLength: 3,
    maxLength: 150,
  })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MinLength(EXPENSE_CONSTANTS.TITLE_MIN_LENGTH)
  @MaxLength(EXPENSE_CONSTANTS.TITLE_MAX_LENGTH)
  title!: string;

  @ApiProperty({ enum: ExpenseCategory, example: ExpenseCategory.MEALS })
  @IsEnum(ExpenseCategory)
  category!: ExpenseCategory;

  @ApiProperty({ example: 1250.5, minimum: 0.01 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(EXPENSE_CONSTANTS.MIN_AMOUNT)
  @Max(EXPENSE_CONSTANTS.MAX_AMOUNT)
  amount!: number;

  @ApiPropertyOptional({
    enum: EXPENSE_CONSTANTS.SUPPORTED_CURRENCIES,
    example: 'INR',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsIn(EXPENSE_CONSTANTS.SUPPORTED_CURRENCIES)
  currency?: string;

  @ApiProperty({
    description: 'Expense date (strict YYYY-MM-DD calendar date)',
    example: '2026-11-25',
  })
  @IsValidCalendarDate()
  expenseDate!: string;

  @ApiPropertyOptional({
    example: 'Lunch with enterprise client team',
    maxLength: 1000,
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(EXPENSE_CONSTANTS.DESCRIPTION_MAX_LENGTH)
  description?: string;

  @ApiPropertyOptional({
    type: 'string',
    format: 'binary',
    description: 'Optional receipt attachment (PDF, JPEG, or PNG, max 5MB)',
  })
  @IsOptional()
  receipt?: Express.Multer.File;
}

export class UpdateExpenseDto {
  @ApiPropertyOptional({ example: 'Updated Client Lunch Meeting' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MinLength(EXPENSE_CONSTANTS.TITLE_MIN_LENGTH)
  @MaxLength(EXPENSE_CONSTANTS.TITLE_MAX_LENGTH)
  title?: string;

  @ApiPropertyOptional({ enum: ExpenseCategory })
  @IsOptional()
  @IsEnum(ExpenseCategory)
  category?: ExpenseCategory;

  @ApiPropertyOptional({ example: 1400.0, minimum: 0.01 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(EXPENSE_CONSTANTS.MIN_AMOUNT)
  @Max(EXPENSE_CONSTANTS.MAX_AMOUNT)
  amount?: number;

  @ApiPropertyOptional({ enum: EXPENSE_CONSTANTS.SUPPORTED_CURRENCIES })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsIn(EXPENSE_CONSTANTS.SUPPORTED_CURRENCIES)
  currency?: string;

  @ApiPropertyOptional({
    description: 'Expense date (strict YYYY-MM-DD calendar date)',
    example: '2026-11-25',
  })
  @IsOptional()
  @IsValidCalendarDate()
  expenseDate?: string;

  @ApiPropertyOptional({ maxLength: 1000 })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(EXPENSE_CONSTANTS.DESCRIPTION_MAX_LENGTH)
  description?: string;

  @ApiPropertyOptional({
    type: 'string',
    format: 'binary',
    description:
      'Optional replacement receipt attachment (PDF, JPEG, or PNG, max 5MB)',
  })
  @IsOptional()
  receipt?: Express.Multer.File;
}

export class ExpenseApprovalDecisionDto {
  @ApiProperty({
    enum: ExpenseApprovalDecision,
    example: ExpenseApprovalDecision.APPROVE,
  })
  @IsEnum(ExpenseApprovalDecision)
  decision!: ExpenseApprovalDecision;

  @ApiPropertyOptional({
    description: 'Mandatory when decision is REJECT (5-500 characters)',
    example: 'Receipt amount does not match invoice.',
  })
  @ValidateIf(
    (dto: ExpenseApprovalDecisionDto) =>
      dto.decision === ExpenseApprovalDecision.REJECT ||
      dto.reason !== undefined,
  )
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MinLength(EXPENSE_CONSTANTS.REASON_MIN_LENGTH)
  @MaxLength(EXPENSE_CONSTANTS.REASON_MAX_LENGTH)
  reason?: string;

  @ApiPropertyOptional({
    description: 'Optional approval remarks',
    maxLength: 500,
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(EXPENSE_CONSTANTS.REMARKS_MAX_LENGTH)
  remarks?: string;
}

export class ReimburseExpenseDto {
  @ApiProperty({
    description:
      'Paid reimbursement amount (must exactly equal approved claim amount; partial reimbursement is not supported)',
    example: 1250.5,
  })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(EXPENSE_CONSTANTS.MIN_AMOUNT)
  @Max(EXPENSE_CONSTANTS.MAX_AMOUNT)
  paidAmount!: number;

  @ApiProperty({
    description: 'Reimbursement payment date (YYYY-MM-DD or ISO-8601)',
    example: '2026-11-28',
  })
  @IsDateString()
  reimbursementDate!: string;

  @ApiProperty({
    description: 'Payment transaction or UTR reference',
    example: 'NEFT-20261128-9941',
    maxLength: 100,
  })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty()
  @MaxLength(EXPENSE_CONSTANTS.PAYMENT_REFERENCE_MAX_LENGTH)
  paymentReference!: string;

  @ApiPropertyOptional({ example: 'Settled via bank transfer' })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(EXPENSE_CONSTANTS.REMARKS_MAX_LENGTH)
  remarks?: string;
}

export class BaseExpenseListQueryDto {
  @ApiPropertyOptional({ example: 1, minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ example: 20, minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(EXPENSE_CONSTANTS.MAX_PAGE_LIMIT)
  limit?: number;

  @ApiPropertyOptional({ enum: ExpenseCategory })
  @IsOptional()
  @IsEnum(ExpenseCategory)
  category?: ExpenseCategory;

  @ApiPropertyOptional({ example: '2026-11-01' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ example: '2026-11-30' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({
    description:
      'Search by claim title, description, employee name, or employee code',
    maxLength: 100,
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    enum: EXPENSE_SORT_FIELDS,
    description: 'Server-side sort field (defaults to createdAt)',
    example: 'createdAt',
  })
  @IsOptional()
  @IsIn(EXPENSE_SORT_FIELDS)
  sortBy?: ExpenseSortField;

  @ApiPropertyOptional({
    enum: EXPENSE_SORT_ORDERS,
    description: 'Server-side sort direction (defaults to desc)',
    example: 'desc',
  })
  @IsOptional()
  @IsIn(EXPENSE_SORT_ORDERS)
  sortOrder?: ExpenseSortOrder;
}

export class ListMyExpensesQueryDto extends BaseExpenseListQueryDto {
  @ApiPropertyOptional({ enum: ExpenseStatus })
  @IsOptional()
  @IsEnum(ExpenseStatus)
  status?: ExpenseStatus;
}

export class ListManagerPendingExpensesQueryDto extends BaseExpenseListQueryDto {
  @ApiPropertyOptional({ description: 'Filter by direct report employee ID' })
  @IsOptional()
  @IsMongoId()
  employeeId?: string;
}

export class ListHrPendingExpensesQueryDto extends BaseExpenseListQueryDto {
  @ApiPropertyOptional({ description: 'Filter by employee ID' })
  @IsOptional()
  @IsMongoId()
  employeeId?: string;
}

export class ListExpensesQueryDto extends BaseExpenseListQueryDto {
  @ApiPropertyOptional({ enum: ExpenseStatus })
  @IsOptional()
  @IsEnum(ExpenseStatus)
  status?: ExpenseStatus;

  @ApiPropertyOptional({ description: 'Filter by employee ID' })
  @IsOptional()
  @IsMongoId()
  employeeId?: string;
}

export class ExpenseReceiptResponseDto {
  @ApiProperty()
  fileName!: string;

  @ApiProperty()
  mimeType!: string;

  @ApiProperty()
  fileSize!: number;

  @ApiProperty()
  uploadedAt!: string;
}

export class ExpenseStageApprovalResponseDto {
  @ApiProperty()
  actionBy!: string;

  @ApiProperty()
  actionAt!: string;

  @ApiProperty({ nullable: true })
  remarks!: string | null;
}

export class ExpenseRejectionResponseDto {
  @ApiProperty()
  rejectedBy!: string;

  @ApiProperty()
  rejectedAt!: string;

  @ApiProperty({ enum: ['MANAGER', 'HR'] })
  stage!: 'MANAGER' | 'HR';

  @ApiProperty()
  reason!: string;
}

export class ExpenseReimbursementResponseDto {
  @ApiProperty()
  reimbursedBy!: string;

  @ApiProperty()
  reimbursedAt!: string;

  @ApiProperty()
  reimbursementDate!: string;

  @ApiProperty({ example: '1250.50' })
  paidAmount!: string;

  @ApiProperty({ nullable: true })
  paymentReference!: string | null;

  @ApiProperty({ nullable: true })
  remarks!: string | null;
}

export class ExpenseResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  employeeId!: string;

  @ApiPropertyOptional({ nullable: true })
  employeeCode?: string | null;

  @ApiPropertyOptional({ nullable: true })
  employeeName?: string | null;

  @ApiPropertyOptional({ nullable: true })
  branchId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  branchName?: string | null;

  @ApiProperty({ nullable: true })
  reportingManagerId!: string | null;

  @ApiProperty()
  title!: string;

  @ApiProperty({ enum: ExpenseCategory })
  category!: ExpenseCategory;

  @ApiProperty({ nullable: true })
  description!: string | null;

  @ApiProperty({ example: '1250.50' })
  amount!: string;

  @ApiProperty({ example: 'INR' })
  currency!: string;

  @ApiProperty({ example: '2026-11-25' })
  expenseDate!: string;

  @ApiProperty({ type: ExpenseReceiptResponseDto, nullable: true })
  receipt!: ExpenseReceiptResponseDto | null;

  @ApiProperty({ enum: ExpenseStatus })
  status!: ExpenseStatus;

  @ApiProperty({ type: ExpenseStageApprovalResponseDto, nullable: true })
  managerApproval!: ExpenseStageApprovalResponseDto | null;

  @ApiProperty({ type: ExpenseStageApprovalResponseDto, nullable: true })
  hrApproval!: ExpenseStageApprovalResponseDto | null;

  @ApiProperty({ type: ExpenseRejectionResponseDto, nullable: true })
  rejection!: ExpenseRejectionResponseDto | null;

  @ApiProperty({ type: ExpenseReimbursementResponseDto, nullable: true })
  reimbursement!: ExpenseReimbursementResponseDto | null;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;

  @ApiProperty()
  version!: number;
}
