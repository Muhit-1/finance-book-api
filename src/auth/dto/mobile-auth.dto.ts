import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { LoginDto } from './login.dto.js';
import { RegisterDto } from './register.dto.js';

// deviceName: "Pixel 7" and the like, shown in the list of signed-in devices.
export class MobileLoginDto extends LoginDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  deviceName?: string;
}

export class MobileRegisterDto extends RegisterDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  deviceName?: string;
}

export class RefreshDto {
  @IsString()
  @MinLength(10)
  @MaxLength(200)
  refreshToken: string;
}
