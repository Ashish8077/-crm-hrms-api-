import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { TaskPriority } from '../constants/task-priority.constant';
import {
  RecurrenceEndType,
  RecurrenceFrequency,
  TaskType,
} from '../constants/task.constant';
import { TaskTemplateScope } from '../schemas/task-template.schema';
import {
  EscalationTargetRole,
  WorkflowTriggerEvent,
} from '../schemas/activity-workflow-rule.schema';

export class ChecklistItemInputDto {
  @ApiProperty({ example: 'Prepare pricing annexure' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ default: false })
  @IsBoolean()
  @IsOptional()
  isCompleted?: boolean;
}

export class TaskRecurrenceDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({
    enum: RecurrenceFrequency,
    example: RecurrenceFrequency.WEEKLY,
  })
  @IsEnum(RecurrenceFrequency)
  frequency!: RecurrenceFrequency;

  @ApiPropertyOptional({ example: 1, minimum: 1, maximum: 90 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  @IsOptional()
  interval?: number;

  @ApiPropertyOptional({
    enum: RecurrenceEndType,
    default: RecurrenceEndType.AFTER_OCCURRENCES,
  })
  @IsEnum(RecurrenceEndType)
  @IsOptional()
  endType?: RecurrenceEndType;

  @ApiPropertyOptional({ example: '2027-01-31T00:00:00.000Z' })
  @IsDateString()
  @IsOptional()
  endDate?: string;

  @ApiPropertyOptional({ example: 5, minimum: 1, maximum: 52 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(52)
  @IsOptional()
  maxOccurrences?: number;
}

export class CompleteTaskDto {
  @ApiPropertyOptional({
    example: 'Sent final signed deck to procurement lead',
  })
  @IsString()
  @IsOptional()
  @MaxLength(2000)
  completionNotes?: string;
}

export class ToggleChecklistItemDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  isCompleted!: boolean;
}

export class AddTaskCommentDto {
  @ApiProperty({ example: 'Following up with VP Finance today @Rahul' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  body!: string;

  @ApiPropertyOptional({ type: [String] })
  @IsArray()
  @IsMongoId({ each: true })
  @IsOptional()
  mentions?: string[];
}

export class AddTaskAttachmentDto {
  @ApiProperty({ example: 'proposal-v2.pdf' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fileName!: string;

  @ApiProperty({ example: 'https://storage.internal/files/proposal-v2.pdf' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  fileUrl!: string;

  @ApiPropertyOptional({ example: 'application/pdf' })
  @IsString()
  @IsOptional()
  mimeType?: string;

  @ApiPropertyOptional({ example: 102400 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @IsOptional()
  fileSize?: number;
}

export class UpdateTaskFollowersDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsMongoId({ each: true })
  followerIds!: string[];
}

export class UpdateTaskDependenciesDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsMongoId({ each: true })
  dependsOnTaskIds!: string[];
}

export class CreateTaskTemplateDto {
  @ApiProperty({ example: 'Proposal Follow-Up Cadence' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name!: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ enum: TaskType, default: TaskType.FOLLOW_UP })
  @IsEnum(TaskType)
  @IsOptional()
  taskType?: TaskType;

  @ApiPropertyOptional({ enum: TaskPriority, default: TaskPriority.HIGH })
  @IsEnum(TaskPriority)
  @IsOptional()
  defaultPriority?: TaskPriority;

  @ApiPropertyOptional({ example: 2, minimum: 0, maximum: 365 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  @IsOptional()
  dueInDays?: number;

  @ApiPropertyOptional({ example: '11:00' })
  @IsString()
  @IsOptional()
  defaultDueTime?: string;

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

  @ApiPropertyOptional({ type: [String] })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  defaultTags?: string[];

  @ApiPropertyOptional({ type: [ChecklistItemInputDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ChecklistItemInputDto)
  @IsOptional()
  checklistItems?: ChecklistItemInputDto[];

  @ApiPropertyOptional({
    enum: TaskTemplateScope,
    default: TaskTemplateScope.ORGANIZATION,
  })
  @IsEnum(TaskTemplateScope)
  @IsOptional()
  scope?: TaskTemplateScope;
}

export class UpdateTaskTemplateDto {
  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  @MaxLength(150)
  name?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ enum: TaskType })
  @IsEnum(TaskType)
  @IsOptional()
  taskType?: TaskType;

  @ApiPropertyOptional({ enum: TaskPriority })
  @IsEnum(TaskPriority)
  @IsOptional()
  defaultPriority?: TaskPriority;

  @ApiPropertyOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(365)
  @IsOptional()
  dueInDays?: number;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  defaultDueTime?: string;

  @ApiPropertyOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1440)
  @IsOptional()
  estimatedDurationMinutes?: number;

  @ApiPropertyOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10080)
  @IsOptional()
  reminderOffsetMinutes?: number;

  @ApiPropertyOptional({ type: [String] })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  defaultTags?: string[];

  @ApiPropertyOptional({ type: [ChecklistItemInputDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ChecklistItemInputDto)
  @IsOptional()
  checklistItems?: ChecklistItemInputDto[];

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;
}

export class CreateWorkflowRuleDto {
  @ApiProperty({ example: 'Auto follow-up when Deal hits Proposal Sent' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name!: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @ApiProperty({ enum: WorkflowTriggerEvent })
  @IsEnum(WorkflowTriggerEvent)
  triggerEvent!: WorkflowTriggerEvent;

  @ApiPropertyOptional({ default: true })
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  stageFilter?: string;

  @ApiPropertyOptional({ default: 2 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(90)
  @IsOptional()
  dueInDays?: number;

  @ApiPropertyOptional({ default: 24 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  @IsOptional()
  escalateAfterHours?: number;

  @ApiPropertyOptional({ default: 5 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  @IsOptional()
  inactivityDays?: number;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  @MaxLength(200)
  taskTitleTemplate?: string;

  @ApiPropertyOptional({ enum: TaskType })
  @IsEnum(TaskType)
  @IsOptional()
  taskType?: TaskType;

  @ApiPropertyOptional({ enum: TaskPriority })
  @IsEnum(TaskPriority)
  @IsOptional()
  taskPriority?: TaskPriority;

  @ApiPropertyOptional({ enum: EscalationTargetRole })
  @IsEnum(EscalationTargetRole)
  @IsOptional()
  escalateToRole?: EscalationTargetRole;

  @ApiPropertyOptional({ default: true })
  @IsBoolean()
  @IsOptional()
  notifyInApp?: boolean;
}

export class UpdateWorkflowRuleDto {
  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  isActive?: boolean;

  @ApiPropertyOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(90)
  @IsOptional()
  dueInDays?: number;

  @ApiPropertyOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  @IsOptional()
  escalateAfterHours?: number;

  @ApiPropertyOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  @IsOptional()
  inactivityDays?: number;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  @MaxLength(200)
  taskTitleTemplate?: string;

  @ApiPropertyOptional({ enum: TaskPriority })
  @IsEnum(TaskPriority)
  @IsOptional()
  taskPriority?: TaskPriority;

  @ApiPropertyOptional({ enum: EscalationTargetRole })
  @IsEnum(EscalationTargetRole)
  @IsOptional()
  escalateToRole?: EscalationTargetRole;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  notifyInApp?: boolean;
}

export class UpdateNotificationPreferenceDto {
  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  inAppEnabled?: boolean;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  emailEnabled?: boolean;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  pushEnabled?: boolean;

  @ApiPropertyOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10080)
  @IsOptional()
  defaultReminderOffsetMinutes?: number;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  overdueDigestEnabled?: boolean;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  assignmentAlertsEnabled?: boolean;

  @ApiPropertyOptional()
  @IsBoolean()
  @IsOptional()
  escalationAlertsEnabled?: boolean;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  @MaxLength(64)
  timezone?: string;
}
