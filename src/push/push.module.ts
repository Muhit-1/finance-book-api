import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DevicesController } from './devices.controller.js';
import { DevicesService } from './devices.service.js';
import { OverdueJobService } from './overdue-job.service.js';
import { PushService } from './push.service.js';

@Module({
  imports: [AuthModule],
  controllers: [DevicesController],
  providers: [PushService, DevicesService, OverdueJobService],
  exports: [PushService],
})
export class PushModule {}
