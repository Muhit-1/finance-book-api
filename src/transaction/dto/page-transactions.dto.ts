import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class PageTransactionsQuery {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  accountId?: string;

  // 1 to 100, default 30
  @IsOptional()
  @Matches(/^\d{1,3}$/, { message: 'limit must be a number from 1 to 100' })
  limit?: string;

  // what the previous page answered in `nextCursor`
  @IsOptional()
  @Matches(/^\d{1,7}$/, { message: 'cursor is not valid' })
  cursor?: string;

  // searches the description, who it was with and the category
  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;

  @IsOptional()
  @Matches(/^(INCOME|EXPENSE)$/, { message: 'type must be INCOME or EXPENSE' })
  type?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  categoryId?: string;
}
