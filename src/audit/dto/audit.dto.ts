import { IsOptional, IsString, MaxLength } from 'class-validator';

export class AuditQuery {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tableId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  rowId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(6)
  limit?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  before?: string;
}

export class ChangesQuery {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  since?: string;
}
