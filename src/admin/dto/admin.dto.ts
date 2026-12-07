import { Type } from 'class-transformer';
import { IsBoolean, IsEmail, IsIn, IsInt, IsISO8601, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';

export class DisableUserDto {
  // why, for the other staff (never shown to the person)
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  reason: string;
}

export class DeleteUserDto {
  @IsString()
  @MinLength(3)
  @MaxLength(254)
  confirmEmail: string;
}

export class CreateAdminDto {
  @IsEmail()
  @MaxLength(254)
  email: string;
}

export class UsersQueryDto {
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsIn(['USER', 'ADMIN', 'SUPER_ADMIN']) role?: 'USER' | 'ADMIN' | 'SUPER_ADMIN';
  @IsOptional() @IsIn(['active', 'disabled']) status?: 'active' | 'disabled';
  @IsOptional() @IsIn(['web', 'app']) platform?: 'web' | 'app';
  // seen in the last N days (1, 7, 30), or never
  @IsOptional() @IsIn(['1', '7', '30', 'never']) seen?: '1' | '7' | '30' | 'never';
  @IsOptional() @IsIn(['newest', 'seen', 'name']) sort?: 'newest' | 'seen' | 'name';
  @IsOptional() @IsString() @MaxLength(191) cursor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
}

export class UsageQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(7) @Max(90) days?: number;
}

export class ActivityQueryDto {
  @IsOptional() @IsString() @MaxLength(40) type?: string;
  @IsOptional() @IsString() @MaxLength(191) userId?: string;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
  @IsOptional() @IsString() @MaxLength(191) cursor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class AuditQueryDto {
  @IsOptional() @IsString() @MaxLength(191) actorId?: string;
  @IsOptional() @IsString() @MaxLength(191) targetUserId?: string;
  @IsOptional() @IsString() @MaxLength(40) action?: string;
  @IsOptional() @IsString() @MaxLength(191) cursor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}

export class AnnouncementDto {
  @IsString() @MinLength(1) @MaxLength(200) text: string;
  @IsIn(['info', 'warning', 'critical']) level: 'info' | 'warning' | 'critical';
  @IsOptional() @IsISO8601() until?: string | null;
}

export class UpdateSettingsDto {
  @IsOptional() @IsBoolean() signupsEnabled?: boolean;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsString() @MaxLength(200) maintenanceMessage?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @IsEmail() @MaxLength(120) supportEmail?: string | null;
  @IsOptional() @ValidateIf((_o, v) => v !== null) @ValidateNested() @Type(() => AnnouncementDto) announcement?: AnnouncementDto | null;
}
