import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../../prisma/prisma.service.js';

interface JwtPayload {
  sub: string;
  email: string;
  // where it was issued: 'web' or 'app'
  cl?: string;
  iat?: number;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      // Pin the algorithm so a token can't pick its own (e.g. "none").
      algorithms: ['HS256'],
      secretOrKey: configService.get<string>('JWT_SECRET')!,
    });
  }

  // Re-check the user still exists, so a token issued to a since-deleted
  // account stops working instead of staying valid until it expires. The same read tells whether the account was
  // deactivated, whether the person was signed out everywhere after this token was made, and what their role is now.
  async validate(payload: JwtPayload) {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, role: true, disabledAt: true, tokensValidAfter: true },
    });
    if (!user) {
      throw new UnauthorizedException();
    }
    if (user.disabledAt) {
      throw new UnauthorizedException({ code: 'account_disabled', message: 'This account has been deactivated.' });
    }
    // seconds, like the token's own clock: a token made in the same second as the sign-out still counts
    if (user.tokensValidAfter && (payload.iat ?? 0) < Math.floor(user.tokensValidAfter.getTime() / 1000)) {
      throw new UnauthorizedException({ code: 'session_ended', message: 'Please sign in again.' });
    }
    return { id: user.id, email: user.email, role: user.role, client: payload.cl === 'app' ? ('app' as const) : payload.cl === 'web' ? ('web' as const) : undefined };
  }
}
