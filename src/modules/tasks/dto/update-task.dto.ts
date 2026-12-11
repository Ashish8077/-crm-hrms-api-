import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { CreateTaskDto } from './create-task.dto';

export class UpdateTaskDto extends PartialType(
  OmitType(CreateTaskDto, ['assignedTo'] as const),
) {
  @ApiPropertyOptional({ example: 'Finalized client walkthrough notes' })
  @IsString()
  @IsOptional()
  @MaxLength(2000)
  completionNotes?: string;
}
