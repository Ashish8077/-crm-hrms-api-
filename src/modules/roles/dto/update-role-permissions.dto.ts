import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMinSize, IsArray, IsMongoId, IsOptional } from 'class-validator';
import { Types } from 'mongoose';

export class UpdateRolePermissionsDto {
  @ApiPropertyOptional({
    type: [String],
    example: ['60d5ec49f1b2c8a2b4b8b4a2', '60d5ec49f1b2c8a2b4b8b4a3'],
    description:
      'Active permission ObjectIds to add to the role while preserving all existing permissions without duplicates',
  })
  @IsArray()
  @IsOptional()
  @IsMongoId({ each: true })
  @ArrayMinSize(1)
  addPermissionIds?: Types.ObjectId[];

  @ApiPropertyOptional({
    type: [String],
    example: ['60d5ec49f1b2c8a2b4b8b4a4'],
    description:
      'Existing permission ObjectIds to selectively remove from the role while preserving all other permissions',
  })
  @IsArray()
  @IsOptional()
  @IsMongoId({ each: true })
  @ArrayMinSize(1)
  removePermissionIds?: Types.ObjectId[];
}
