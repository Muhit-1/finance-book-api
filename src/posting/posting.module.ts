import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { BusinessModule } from '../business/business.module.js';
import { InvoiceModule } from '../invoice/invoice.module.js';
import { PostingController } from './posting.controller.js';
import { PostingService } from './posting.service.js';

@Module({
  imports: [AuthModule, BusinessModule, InvoiceModule],
  controllers: [PostingController],
  providers: [PostingService],
})
export class PostingModule {}
