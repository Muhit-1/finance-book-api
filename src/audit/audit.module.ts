import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { BusinessModule } from '../business/business.module.js';
import { AuditController, ChangesController } from './audit.controller.js';
import { AuditService } from './audit.service.js';

@Module({
  imports: [AuthModule, BusinessModule],
  controllers: [AuditController, ChangesController],
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
