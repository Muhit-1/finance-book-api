import { IsOptional, IsString, MaxLength } from 'class-validator';

export class OpenedDto {
  // the table the person had open (it is only remembered when they may see it)
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tableId?: string;
}
