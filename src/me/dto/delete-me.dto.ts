import { IsString, MaxLength, MinLength } from 'class-validator';

export class DeleteMeDto {
  // the person types their own email again; a stolen phone with a signed-in app cannot end the account by accident
  @IsString()
  @MinLength(3)
  @MaxLength(254)
  confirmEmail: string;
}
