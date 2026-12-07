import { IsOptional, Matches } from 'class-validator';

export class SetLockDto {
  // 2026-10-01 closes everything dated before 1 Oct 2026; null opens the books again
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'lockedBefore must look like 2026-10-01' })
  lockedBefore?: string | null;
}
