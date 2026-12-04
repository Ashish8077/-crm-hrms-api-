import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsEnum,
  IsMongoId,
  IsDateString,
  IsArray,
  IsInt,
  Min,
  Max,
  ValidateNested,
} from 'class-validator';
import { TaskPriority } from '../constants/task-priority.constant';
import { TaskType } from '../constants/task.constant';
import { TaskRelatedEntityType } from '../schemas/task.schema';
import {
  ChecklistItemInputDto,
  TaskRecurrenceDto,
} from './task-enterprise.dto';

export class CreateTaskDto {
  @ApiProperty({ example: 'Follow up on Q4 Proposal' })
  @IsString()
  @IsNotEmpty()
  title!: string;

  @ApiPropertyOptional({
    example: 'Reach out to Acme Corp about pricing tier discounts.',
  })
  @IsString()
  @IsOptional()
  description?: string;

  @ApiPropertyOptional({ enum: TaskPriority, default: TaskPriority.MEDIUM })
  @IsEnum(TaskPriority)
  @IsOptional()
  priority?: TaskPriority;

  @ApiProperty({
    example: '507f1f77bcf86cd799439011',
    description: 'Assigned user ID',
  })
  @IsMongoId()
  @IsNotEmpty()
  assignedTo!: string;

  @ApiPropertyOptional({ example: '2026-11-01T09:00:00.000Z' })
  @IsDateString()
  @IsOptional()
  startDate?: string;

  @ApiProperty({ example: '2026-11-05T17:00:00.000Z' })
  @IsDateString()
  @IsNotEmpty()
  dueDate!: string;

  @ApiPropertyOptional({
    enum: TaskRelatedEntityType,
    example: TaskRelatedEntityType.DEAL,
  })
  @IsEnum(TaskRelatedEntityType)
  @IsOptional()
  relatedToType?: TaskRelatedEntityType;

  @ApiPropertyOptional({ example: '507f1f77bcf86cd799439012' })
  @IsMongoId()
  @IsOptional()
  relatedToId?: string;

  @ApiPropertyOptional({ example: '2026-11-05T09:00:00.000Z' })
  @IsDateString()
  @IsOptional()
  reminderAt?: string;

  @ApiPropertyOptional({ example: ['proposal', 'q4'] })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  tags?: string[];

  @ApiPropertyOptional({ enum: TaskType, default: TaskType.GENERAL })
  @IsEnum(TaskType)
  @IsOptional()
  taskType?: TaskType;

  @ApiPropertyOptional({ example: '14:30' })
  @IsString()
  @IsOptional()
  dueTime?: string;

  @ApiPropertyOptional({ example: 30, minimum: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1440)
  @IsOptional()
  estimatedDurationMinutes?: number;

  @ApiPropertyOptional({ example: 15, minimum: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10080)
  @IsOptional()
  reminderOffsetMinutes?: number;

  @ApiPropertyOptional({ example: ['IN_APP'] })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  reminderChannels?: string[];

  @ApiPropertyOptional({ type: [ChecklistItemInputDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ChecklistItemInputDto)
  @IsOptional()
  checklist?: ChecklistItemInputDto[];

  @ApiPropertyOptional({ type: [String] })
  @IsArray()
  @IsMongoId({ each: true })
  @IsOptional()
  followerIds?: string[];

  @ApiPropertyOptional({ example: '507f1f77bcf86cd799439015' })
  @IsMongoId()
  @IsOptional()
  parentTaskId?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsArray()
  @IsMongoId({ each: true })
  @IsOptional()
  dependsOnTaskIds?: string[];

  @ApiPropertyOptional({ type: TaskRecurrenceDto })
  @ValidateNested()
  @Type(() => TaskRecurrenceDto)
  @IsOptional()
  recurrence?: TaskRecurrenceDto;

  @ApiPropertyOptional({ example: '507f1f77bcf86cd799439016' })
  @IsMongoId()
  @IsOptional()
  templateId?: string;
}
