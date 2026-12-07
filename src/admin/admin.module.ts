import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { MeModule } from '../me/me.module.js';
import { SupportModule } from '../support/support.module.js';
import { AdminSupportController } from './admin-support.controller.js';
import { AdminStatsService } from './admin-stats.service.js';
import { AdminSystemService } from './admin-system.service.js';
import { AdminTeamService } from './admin-team.service.js';
import { AdminUsersService } from './admin-users.service.js';
import { AdminController } from './admin.controller.js';
import { StaffGuard } from './staff.guard.js';

// The admin panel (web only). See other/guide/PLAN-ADMIN-SUPPORT.md.
@Module({
  imports: [AuthModule, MeModule, SupportModule],
  controllers: [AdminController, AdminSupportController],
  providers: [AdminUsersService, AdminStatsService, AdminTeamService, AdminSystemService, StaffGuard],
})
export class AdminModule {}
