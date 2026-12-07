import { Body, Controller, Delete, Get, HttpCode, Param, Post, Headers, NotFoundException, Req, UnauthorizedException, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ConfigService } from '@nestjs/config';
import { RateLimit } from '../common/rate-limit.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthService } from './auth.service.js';
import { CurrentUser, type AuthenticatedUser } from './decorators/current-user.decorator.js';
import { MobileLoginDto, MobileRegisterDto, RefreshDto } from './dto/mobile-auth.dto.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { RefreshTokenService } from './refresh-token.service.js';

// Sign-in for native apps: a short access token (default 15 minutes) and a long refresh token that is swapped
// for a new pair on every use. The web uses auth/login (one longer token).
@Controller('auth')
export class MobileAuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private get accessTtl(): string {
    const ttl = this.config.get<string>('MOBILE_ACCESS_TOKEN_TTL') ?? '15m';
    return /^\d{1,3}m$/.test(ttl) ? ttl : '15m';
  }

  private pair(user: { id: string; email: string }, refresh: { refreshToken: string; expiresAt: Date }) {
    return { accessToken: this.auth.issueAccessToken(user, this.accessTtl, 'app'), refreshToken: refresh.refreshToken, refreshExpiresAt: refresh.expiresAt };
  }

  // The same password rules as the web (including the per-account lockout); the answer carries a refresh token.
  @RateLimit({ limit: 5, windowMs: 60_000 })
  @Post('mobile/register')
  async register(@Body() dto: MobileRegisterDto, @Req() req: Request, @Headers('x-platform') platform?: string) {
    const user = await this.auth.createAccount(dto, 'app', { ip: req.ip, userAgent: req.headers['user-agent'] });
    return this.startSession(user, dto.deviceName, platform);
  }

  @RateLimit({ limit: 5, windowMs: 60_000 })
  @Post('mobile/login')
  async login(@Body() dto: MobileLoginDto, @Req() req: Request, @Headers('x-platform') platform?: string) {
    const user = await this.auth.checkCredentials(dto, 'app', { ip: req.ip, userAgent: req.headers['user-agent'] });
    return this.startSession(user, dto.deviceName, platform);
  }

  private async startSession(user: { id: string; email: string; name: string }, deviceName?: string, platform?: string) {
    const refresh = await this.refreshTokens.issue(user.id, { deviceName, platform });
    return { ...this.pair(user, refresh), user: { id: user.id, email: user.email, name: user.name } };
  }

  @RateLimit({ limit: 30, windowMs: 60_000 })
  @HttpCode(200)
  @Post('refresh')
  async refresh(@Body() dto: RefreshDto) {
    const rotated = await this.refreshTokens.rotate(dto.refreshToken);
    // the person must still exist (there is no user deletion yet, but a token must not outlive its user)
    const user = await this.prisma.user.findUnique({ where: { id: rotated.userId }, select: { id: true, email: true, disabledAt: true } });
    if (!user) throw new NotFoundException('Account not found');
    if (user.disabledAt) {
      await this.refreshTokens.revokeAll(user.id);
      throw new UnauthorizedException({ code: 'account_disabled', message: 'This account has been deactivated.' });
    }
    return this.pair(user, rotated);
  }

  @RateLimit({ limit: 30, windowMs: 60_000 })
  @HttpCode(200)
  @Post('logout')
  async logout(@Body() dto: RefreshDto) {
    await this.refreshTokens.revokeByToken(dto.refreshToken);
    return { ok: true };
  }

  @UseGuards(JwtAuthGuard)
  @Get('sessions')
  sessions(@CurrentUser() user: AuthenticatedUser) {
    return this.refreshTokens.sessions(user.id);
  }

  @UseGuards(JwtAuthGuard)
  @Delete('sessions/:id')
  async endSession(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    if (!(await this.refreshTokens.revokeSession(user.id, id))) throw new NotFoundException('Session not found');
    return { id };
  }
}
