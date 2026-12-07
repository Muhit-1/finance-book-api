import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { RateLimit } from '../common/rate-limit.guard.js';
import { RegisterDeviceDto, RemoveDeviceDto, UpdateDeviceDto } from './dto/device.dto.js';
import { DevicesService } from './devices.service.js';

@UseGuards(JwtAuthGuard)
@Controller('devices')
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @RateLimit({ limit: 20, windowMs: 60_000 })
  @Post()
  register(@CurrentUser() user: AuthenticatedUser, @Body() dto: RegisterDeviceDto) {
    return this.devices.register(user.id, dto);
  }

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.devices.list(user.id);
  }

  // the two switches of one phone
  @Patch(':id')
  update(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: UpdateDeviceDto) {
    return this.devices.update(user.id, id, dto);
  }

  // Signing out: stop notifications to this phone. DELETE with a body is allowed by the CORS list and by every client we use.
  @RateLimit({ limit: 20, windowMs: 60_000 })
  @HttpCode(200)
  @Delete()
  remove(@CurrentUser() user: AuthenticatedUser, @Body() dto: RemoveDeviceDto) {
    return this.devices.removeByToken(user.id, dto.token);
  }
}
