import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { RateLimit } from '../common/rate-limit.guard.js';
import { CannedDto, StaffReplyDto, TicketsQueryDto, UpdateTicketDto } from '../support/dto/support.dto.js';
import { SupportService } from '../support/support.service.js';
import type { StaffActor } from './admin-users.service.js';
import { Staff } from './staff.decorator.js';
import { StaffGuard } from './staff.guard.js';

const READ = { limit: 120, windowMs: 60_000 };
const WRITE = { limit: 60, windowMs: 60_000 };

// The staff inbox. Staff see the ticket, never the person's books.
@ApiExcludeController()
@UseGuards(JwtAuthGuard, StaffGuard)
@Controller('admin/support')
export class AdminSupportController {
  constructor(private readonly support: SupportService) {}

  @RateLimit(READ)
  @Get('tickets')
  list(@Staff() actor: StaffActor, @Query() q: TicketsQueryDto) {
    return this.support.listAll(actor, q);
  }

  // Declared before the ticket id routes so it is not read as an id.
  @RateLimit(READ)
  @Get('unread')
  unread() {
    return this.support.staffUnread();
  }

  @RateLimit(READ)
  @Get('canned')
  canned() {
    return this.support.listCanned();
  }

  @RateLimit(WRITE)
  @Post('canned')
  createCanned(@Staff() actor: StaffActor, @Body() dto: CannedDto) {
    return this.support.createCanned(actor, dto.title, dto.body);
  }

  @RateLimit(WRITE)
  @Delete('canned/:id')
  deleteCanned(@Staff() actor: StaffActor, @Param('id') id: string) {
    return this.support.deleteCanned(actor, id);
  }

  @RateLimit(READ)
  @Get('tickets/:id')
  get(@Param('id') id: string) {
    return this.support.getForStaff(id);
  }

  @RateLimit(WRITE)
  @Patch('tickets/:id')
  update(@Staff() actor: StaffActor, @Param('id') id: string, @Body() dto: UpdateTicketDto) {
    return this.support.update(actor, id, dto);
  }

  @RateLimit(WRITE)
  @HttpCode(200)
  @Post('tickets/:id/messages')
  reply(@Staff() actor: StaffActor, @Param('id') id: string, @Body() dto: StaffReplyDto) {
    return this.support.reply(actor, id, dto.body, dto.internal ?? false);
  }
}
