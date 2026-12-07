import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { RateLimit } from '../common/rate-limit.guard.js';
import { ActivityService } from '../platform/activity.service.js';
import { AdminAuditService } from '../platform/admin-audit.service.js';
import { PlatformSettingsService } from '../platform/settings.service.js';
import { AdminStatsService } from './admin-stats.service.js';
import { AdminSystemService } from './admin-system.service.js';
import { AdminTeamService } from './admin-team.service.js';
import { AdminUsersService, type StaffActor } from './admin-users.service.js';
import { ActivityQueryDto, AuditQueryDto, CreateAdminDto, DeleteUserDto, DisableUserDto, UpdateSettingsDto, UsageQueryDto, UsersQueryDto } from './dto/admin.dto.js';
import { Staff } from './staff.decorator.js';
import { Roles, StaffGuard } from './staff.guard.js';

const READ = { limit: 120, windowMs: 60_000 };
const WRITE = { limit: 30, windowMs: 60_000 };

// The admin panel's API. Web only (StaffGuard), left out of the public API description, and every route is rate limited.
// Anything that changes something is written to the staff audit log by the service, inside the same transaction.
@ApiExcludeController()
@UseGuards(JwtAuthGuard, StaffGuard)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly users: AdminUsersService,
    private readonly stats: AdminStatsService,
    private readonly team: AdminTeamService,
    private readonly system: AdminSystemService,
    private readonly activity: ActivityService,
    private readonly audit: AdminAuditService,
    private readonly settings: PlatformSettingsService,
  ) {}

  // ---- dashboard ----
  @RateLimit(READ)
  @Get('stats/overview')
  overview() {
    return this.stats.overview();
  }

  @RateLimit(READ)
  @Get('stats/usage')
  usage(@Query() q: UsageQueryDto) {
    return this.stats.series(q.days ?? 30);
  }

  // ---- people ----
  @RateLimit(READ)
  @Get('users')
  list(@Query() q: UsersQueryDto) {
    return this.users.list(q);
  }

  @RateLimit(READ)
  @Get('users/:id')
  detail(@Param('id') id: string) {
    return this.users.detail(id);
  }

  @RateLimit(WRITE)
  @HttpCode(200)
  @Post('users/:id/disable')
  disable(@Staff() actor: StaffActor, @Param('id') id: string, @Body() dto: DisableUserDto) {
    return this.users.disable(actor, id, dto.reason);
  }

  @RateLimit(WRITE)
  @HttpCode(200)
  @Post('users/:id/enable')
  enable(@Staff() actor: StaffActor, @Param('id') id: string) {
    return this.users.enable(actor, id);
  }

  @RateLimit(WRITE)
  @HttpCode(200)
  @Post('users/:id/logout-all')
  logoutAll(@Staff() actor: StaffActor, @Param('id') id: string) {
    return this.users.logoutAll(actor, id);
  }

  @RateLimit(WRITE)
  @Delete('users/:id/sessions/:sessionId')
  revokeSession(@Staff() actor: StaffActor, @Param('id') id: string, @Param('sessionId') sessionId: string) {
    return this.users.revokeSession(actor, id, sessionId);
  }

  @RateLimit(READ)
  @Get('users/:id/delete-preview')
  deletePreview(@Staff() actor: StaffActor, @Param('id') id: string) {
    return this.users.deletePreview(actor, id);
  }

  // DELETE with a body is allowed by the CORS list and by every client we use (the same as DELETE /me).
  @RateLimit({ limit: 5, windowMs: 60_000 })
  @HttpCode(200)
  @Delete('users/:id')
  remove(@Staff() actor: StaffActor, @Param('id') id: string, @Body() dto: DeleteUserDto) {
    return this.users.remove(actor, id, dto.confirmEmail);
  }

  // ---- logs ----
  @RateLimit(READ)
  @Get('activity')
  activityFeed(@Query() q: ActivityQueryDto) {
    return this.activity.list({ ...q, from: q.from ? new Date(q.from) : undefined, to: q.to ? new Date(q.to) : undefined });
  }

  @RateLimit(READ)
  @Get('audit')
  auditLog(@Query() q: AuditQueryDto) {
    return this.audit.list(q);
  }

  // ---- team (every staff member may look; only a super admin may change) ----
  @RateLimit(READ)
  @Get('team')
  teamList() {
    return this.team.list();
  }

  @Roles('SUPER_ADMIN')
  @RateLimit({ limit: 10, windowMs: 60_000 })
  @Post('team/admins')
  createAdmin(@Staff() actor: StaffActor, @Body() dto: CreateAdminDto) {
    return this.team.createAdmin(actor, dto.email);
  }

  @Roles('SUPER_ADMIN')
  @RateLimit({ limit: 10, windowMs: 60_000 })
  @Delete('team/admins/:id')
  removeAdmin(@Staff() actor: StaffActor, @Param('id') id: string) {
    return this.team.removeAdmin(actor, id);
  }

  // ---- settings and system ----
  @RateLimit(READ)
  @Get('settings')
  getSettings() {
    return this.settings.all();
  }

  @RateLimit(WRITE)
  @Patch('settings')
  async updateSettings(@Staff() actor: StaffActor, @Body() dto: UpdateSettingsDto) {
    const announcement = dto.announcement === undefined ? undefined : dto.announcement ? { text: dto.announcement.text, level: dto.announcement.level, until: dto.announcement.until ?? null } : null;
    const result = await this.settings.update({ ...dto, announcement }, actor.id);
    await this.audit.log({ actor, via: 'web', action: 'settings.update', detail: { keys: Object.keys(dto).join(',') }, ip: actor.ip });
    return result;
  }

  @RateLimit({ limit: 30, windowMs: 60_000 })
  @Get('system')
  systemStatus() {
    return this.system.status();
  }
}
