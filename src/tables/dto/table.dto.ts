import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

// Loosely typed JSON bodies (cell values, per-type settings, filters) are checked
// field by field by the services, with plain-words messages; the DTOs only pin
// down which keys exist and cap their size.

export class CreateTableDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  columns?: number;
}

export class UpdateTableDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @Matches(/^#[0-9a-fA-F]{6}$/)
  color?: string | null;

  @IsOptional()
  @IsArray()
  fnRows?: unknown[];
}

export class ReorderTablesDto {
  @IsArray()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  ids: string[];
}

export class CreateFieldDto {
  @IsString()
  @MaxLength(60)
  name: string;

  @IsString()
  @MaxLength(20)
  type: string;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

export class UpdateFieldDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  name?: string;

  // Change the type of a typed column (Text, Number, Money, Date, Choice, Tick box). With dryRun nothing is
  // changed: the answer says what would convert. Values that cannot convert are only dropped with allowLoss.
  @IsOptional()
  @IsString()
  @MaxLength(20)
  type?: string;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @IsOptional()
  @IsBoolean()
  allowLoss?: boolean;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  position?: number;
}

export class CreateViewDto {
  @IsString()
  @MaxLength(60)
  name: string;

  @IsOptional()
  @IsBoolean()
  shared?: boolean;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

export class UpdateViewDto {
  @IsOptional()
  @IsString()
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

export class CreateRowDto {
  @IsOptional()
  @IsObject()
  values?: Record<string, unknown>;

  // Insert next to an existing row instead of at the bottom (if both are sent, beforeRowId wins).
  @IsOptional()
  @IsString()
  @MaxLength(64)
  beforeRowId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  afterRowId?: string;
}

export class BulkUpdateRowsDto {
  // [{ id, values, version? }]: each row is checked field by field by the service
  @IsArray()
  rows: unknown[];
}

export class DeleteRowsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  ids: string[];
}

export class UpdateRowDto {
  @IsOptional()
  @IsObject()
  values?: Record<string, unknown>;

  @IsOptional()
  @IsInt()
  @Min(1)
  version?: number;
}

export class BulkRowsDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  importBatchId?: string;

  @IsArray()
  rows: unknown[];
}

export class ListRowsQuery {
  @IsOptional() @Matches(/^\d{1,5}$/) limit?: string;
  @IsOptional() @Matches(/^\d{1,9}$/) offset?: string;
  @IsOptional() @IsString() @MaxLength(64) sort?: string;
  @IsOptional() @Matches(/^(asc|desc)$/) dir?: string;
  @IsOptional() @IsString() @MaxLength(200) q?: string;
  @IsOptional() @IsString() @MaxLength(64) viewId?: string;
  @IsOptional() @IsString() @MaxLength(3000) filters?: string;
}

export class FormulaPreviewDto {
  @IsString()
  @MaxLength(2000)
  formula: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  fieldId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  rowId?: string;

  @IsOptional()
  @Matches(/^(row|column)$/)
  mode?: string;
}

export class RuleDto {
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class FromTemplateDto {
  @IsString()
  @MaxLength(40)
  key: string;
}

export class ImportDto {
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  importBatchId?: string;

  @IsArray()
  tables: unknown[];
}

export class SearchQuery {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @Matches(/^\d{1,2}$/) limit?: string;
}
