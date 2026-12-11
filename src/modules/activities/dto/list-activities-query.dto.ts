import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/dto/pagination-query.dto';
import {
  ActivityEntityType,
  ActivityOutcome,
  ActivityType,
  CallDirection,
  CallStatus,
  FollowUpStatus,
  MeetingStatus,
  MeetingType,
} from '../../../common/schemas/crm-activity.schema';
import { ACTIVITY_SORTABLE_FIELDS } from '../activities.constants';

export class ListActivitiesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Search term matching subject or description',
  })
  @IsString()
  @IsOptional()
  search?: string;

  @ApiPropertyOptional({ enum: ActivityEntityType })
  @IsEnum(ActivityEntityType)
  @IsOptional()
  entityType?: ActivityEntityType;

  @ApiPropertyOptional({ description: 'Target entity ID' })
  @IsMongoId()
  @IsOptional()
  entityId?: string;

  @ApiPropertyOptional({ enum: ActivityType })
  @IsEnum(ActivityType)
  @IsOptional()
  type?: ActivityType;

  @ApiPropertyOptional({ enum: ActivityOutcome })
  @IsEnum(ActivityOutcome)
  @IsOptional()
  outcome?: ActivityOutcome;

  @ApiPropertyOptional({
    description: 'User ID of person who performed activity',
  })
  @IsMongoId()
  @IsOptional()
  performedBy?: string;

  @ApiPropertyOptional({ description: 'Filter activities on or after date' })
  @IsDateString()
  @IsOptional()
  dateFrom?: string;

  @ApiPropertyOptional({ description: 'Filter activities on or before date' })
  @IsDateString()
  @IsOptional()
  dateTo?: string;

  @ApiPropertyOptional({ enum: CallDirection })
  @IsEnum(CallDirection)
  @IsOptional()
  callDirection?: CallDirection;

  @ApiPropertyOptional({ enum: CallStatus })
  @IsEnum(CallStatus)
  @IsOptional()
  callStatus?: CallStatus;

  @ApiPropertyOptional({ enum: MeetingType })
  @IsEnum(MeetingType)
  @IsOptional()
  meetingType?: MeetingType;

  @ApiPropertyOptional({ enum: MeetingStatus })
  @IsEnum(MeetingStatus)
  @IsOptional()
  meetingStatus?: MeetingStatus;

  @ApiPropertyOptional({ enum: FollowUpStatus })
  @IsEnum(FollowUpStatus)
  @IsOptional()
  followUpStatus?: FollowUpStatus;

  @ApiPropertyOptional({
    enum: [
      'ALL',
      'UPCOMING',
      'COMPLETED',
      'OVERDUE',
      'FOLLOW_UPS',
      'MISSED_CALLS',
    ],
  })
  @IsIn([
    'ALL',
    'UPCOMING',
    'COMPLETED',
    'OVERDUE',
    'FOLLOW_UPS',
    'MISSED_CALLS',
  ])
  @IsOptional()
  queue?:
    | 'ALL'
    | 'UPCOMING'
    | 'COMPLETED'
    | 'OVERDUE'
    | 'FOLLOW_UPS'
    | 'MISSED_CALLS';

  @ApiPropertyOptional({
    description: 'Field to sort by',
    enum: ACTIVITY_SORTABLE_FIELDS,
    default: 'activityDate',
  })
  @IsIn(ACTIVITY_SORTABLE_FIELDS)
  @IsOptional()
  sortField?: (typeof ACTIVITY_SORTABLE_FIELDS)[number] = 'activityDate';

  @ApiPropertyOptional({
    description: 'Sort direction',
    enum: ['asc', 'desc'],
    default: 'desc',
  })
  @IsIn(['asc', 'desc'])
  @IsOptional()
  sortOrder?: 'asc' | 'desc' = 'desc';
}
