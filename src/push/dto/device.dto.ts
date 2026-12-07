import { IsBoolean, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class RegisterDeviceDto {
  @IsString()
  @MinLength(20)
  @MaxLength(200)
  token: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  platform?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  deviceName?: string;
}

export class UpdateDeviceDto {
  @IsOptional()
  @IsBoolean()
  notifyOverdue?: boolean;

  @IsOptional()
  @IsBoolean()
  notifyShared?: boolean;
}

export class RemoveDeviceDto {
  @IsString()
  @MinLength(20)
  @MaxLength(200)
  token: string;
}
