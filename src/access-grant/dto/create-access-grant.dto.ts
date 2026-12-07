import { IsDateString, IsEmail, IsEnum, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';
import { AccessPermission, AccessScope } from '../../generated/prisma/client.js';

// BUSINESS = the whole business. TABLE = one of the owner's tables (`tableId`): VIEW lets the person read
// its rows, EDIT lets them add, change and delete rows (see BusinessService.assertTableAccess).
export class CreateAccessGrantDto {
  @IsEmail()
  granteeEmail: string;

  @IsEnum(AccessScope)
  scope: AccessScope;

  @ValidateIf((o: CreateAccessGrantDto) => o.scope === AccessScope.TABLE)
  @IsString()
  @MaxLength(64)
  tableId?: string;

  // Older clients sent a fixed table name here; it grants nothing and is ignored.
  @IsOptional()
  @IsString()
  @MaxLength(60)
  tableName?: string;

  @IsEnum(AccessPermission)
  permission: AccessPermission;

  @IsDateString()
  expiresAt: string;
}
