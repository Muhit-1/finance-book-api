import { Global, Module } from '@nestjs/common';
import { ActivityService } from './activity.service.js';
import { AdminAuditService } from './admin-audit.service.js';
import { MaintenanceJobService } from './maintenance-job.service.js';
import { PlatformSettingsService } from './settings.service.js';
import { UsageInterceptor } from './usage.interceptor.js';
import { UsageService } from './usage.service.js';

// Shared by sign-in, the business screens, the admin panel and support: the activity feed, the staff audit log, the
// small platform switches and the usage counters. Global, like PrismaModule, so a feature can write an event without wiring.
@Global()
@Module({
  providers: [ActivityService, AdminAuditService, PlatformSettingsService, UsageService, UsageInterceptor, MaintenanceJobService],
  exports: [ActivityService, AdminAuditService, PlatformSettingsService, UsageService, UsageInterceptor],
})
export class PlatformModule {}
