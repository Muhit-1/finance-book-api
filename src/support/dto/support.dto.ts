import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

export const CATEGORIES = ['BUG', 'ACCOUNT', 'QUESTION', 'FEATURE', 'OTHER'] as const;
export const STATUSES = ['OPEN', 'IN_PROGRESS', 'WAITING_USER', 'RESOLVED', 'CLOSED'] as const;
export const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;

export class CreateTicketDto {
  @IsString() @MinLength(3) @MaxLength(120) subject: string;
  @IsIn(CATEGORIES) category: (typeof CATEGORIES)[number];
  @IsString() @MinLength(1) @MaxLength(5000) message: string;
  // the request id the person saw in an error message, so staff can find the server log line
  @IsOptional() @IsString() @MaxLength(64) @Matches(/^[A-Za-z0-9_-]+$/) requestId?: string;
  @IsOptional() @IsString() @MaxLength(20) appVersion?: string;
}

export class ReplyDto {
  @IsString() @MinLength(1) @MaxLength(5000) body: string;
}

export class RatingDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(5) rating: number;
}

export class StaffReplyDto {
  @IsString() @MinLength(1) @MaxLength(5000) body: string;
  // a note for the other staff: the person never sees it
  @IsOptional() @IsBoolean() internal?: boolean;
}

export class UpdateTicketDto {
  @IsOptional() @IsIn(STATUSES) status?: (typeof STATUSES)[number];
  @IsOptional() @IsIn(PRIORITIES) priority?: (typeof PRIORITIES)[number];
  // a staff member's id, or null to put the ticket back in the inbox
  @IsOptional() @IsString() @MaxLength(191) assignedToId?: string | null;
}

export class TicketsQueryDto {
  @IsOptional() @IsIn([...STATUSES, 'ACTIVE']) status?: (typeof STATUSES)[number] | 'ACTIVE';
  @IsOptional() @IsIn(PRIORITIES) priority?: (typeof PRIORITIES)[number];
  @IsOptional() @IsIn(CATEGORIES) category?: (typeof CATEGORIES)[number];
  // 'me', 'none' (the inbox) or a staff id
  @IsOptional() @IsString() @MaxLength(191) assigned?: string;
  @IsOptional() @IsString() @MaxLength(100) search?: string;
  @IsOptional() @IsString() @MaxLength(191) cursor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
}

export class CannedDto {
  @IsString() @MinLength(1) @MaxLength(60) title: string;
  @IsString() @MinLength(1) @MaxLength(2000) body: string;
}
