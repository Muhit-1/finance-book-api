import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { BusinessController } from './business.controller.js';
import { BusinessService } from './business.service.js';
import { BusinessSummaryService } from './business-summary.service.js';

@Module({
  imports: [AuthModule],
  controllers: [BusinessController],
  providers: [BusinessService, BusinessSummaryService],
  exports: [BusinessService, BusinessSummaryService],
})
export class BusinessModule {}
