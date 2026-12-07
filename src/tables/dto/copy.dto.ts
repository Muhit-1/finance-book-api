import { IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { SUPPORTED_CURRENCIES } from '../../business/dto/create-business.dto.js';

export class CreateFromBusinessTemplateDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @IsOptional()
  @IsIn(SUPPORTED_CURRENCIES)
  currency?: string;

  @IsOptional()
  @Matches(/^[A-Z]{2}$/, { message: 'country must be a two-letter code such as BD' })
  country?: string | null;
}

export class CopyBusinessDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  // copy the rows of the tables too (Cash book entries are never copied; rows that post are posted again)
  @IsOptional()
  @IsBoolean()
  withRows?: boolean;
}

export class DuplicateTableDto {
  @IsOptional()
  @IsBoolean()
  withRows?: boolean;
}
