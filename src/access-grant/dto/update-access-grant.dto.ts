import { IsDateString, IsEnum, IsOptional } from 'class-validator';
import { AccessPermission } from '../../generated/prisma/client.js';

// Changes a sharing in place (like Sheets): who it is for and what it covers stay as they were.
export class UpdateAccessGrantDto {
  @IsOptional()
  @IsEnum(AccessPermission)
  permission?: AccessPermission;

  @IsOptional()
  @IsDateString()
  expiresAt?: string;
}
