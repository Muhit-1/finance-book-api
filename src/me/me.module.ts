import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { BusinessModule } from '../business/business.module.js';
import { AccountRemovalService } from './account-removal.service.js';
import { MeController } from './me.controller.js';
import { MeService } from './me.service.js';

@Module({
  imports: [AuthModule, BusinessModule],
  controllers: [MeController],
  providers: [MeService, AccountRemovalService],
  exports: [AccountRemovalService],
})
export class MeModule {}
