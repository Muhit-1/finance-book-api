import { Body, Controller, Get, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser, type AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { RateLimit } from '../common/rate-limit.guard.js';
import { platformOf } from '../platform/ip.js';
import { CreateTicketDto, RatingDto, ReplyDto } from './dto/support.dto.js';
import { SupportService } from './support.service.js';

// A person's own help requests. Always filtered by the signed-in person; staff-only notes never come back from here.
@UseGuards(JwtAuthGuard)
@Controller('support')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get('tickets')
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.support.listMine(user.id);
  }

  // Declared before the ticket id routes so it is not read as an id.
  @Get('unread')
  unread(@CurrentUser() user: AuthenticatedUser) {
    return this.support.unread(user.id);
  }

  @RateLimit({ limit: 5, windowMs: 60 * 60_000 })
  @Post('tickets')
  create(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateTicketDto, @Headers('x-platform') platform?: string, @Headers('x-app-version') appVersion?: string) {
    return this.support.create(user.id, dto, { platform: platformOf(platform), appVersion });
  }

  @Get('tickets/:id')
  get(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.support.getMine(user.id, id);
  }

  @RateLimit({ limit: 30, windowMs: 60_000 })
  @Post('tickets/:id/messages')
  reply(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: ReplyDto) {
    return this.support.replyMine(user.id, id, dto.body);
  }

  @HttpCode(200)
  @Post('tickets/:id/close')
  close(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.support.closeMine(user.id, id);
  }

  @HttpCode(200)
  @Post('tickets/:id/rating')
  rate(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string, @Body() dto: RatingDto) {
    return this.support.rateMine(user.id, id, dto.rating);
  }
}
