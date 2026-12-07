import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { BusinessModule } from '../business/business.module.js';
import { TrustController } from './trust.controller.js';
import { TrustService } from './trust.service.js';

@Module({
  imports: [AuthModule, BusinessModule, AuditModule],
  controllers: [TrustController],
  providers: [TrustService],
})
export class TrustModule {}
