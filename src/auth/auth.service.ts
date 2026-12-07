import { ConflictException, ForbiddenException, Injectable, Logger, Optional, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcrypt';
import { claimPendingShares } from '../access-grant/pending-share.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ActivityService } from '../platform/activity.service.js';
import { PlatformSettingsService } from '../platform/settings.service.js';
import { RegisterDto } from './dto/register.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { LoginLockoutService } from './login-lockout.service.js';
import { isStaff, STAFF_TOKEN_TTL } from '../common/roles.js';
import type { User, UserRole } from '../generated/prisma/client.js';

const SALT_ROUNDS = 12;

// Compared against when the email is unknown so a login for a missing user
// takes as long as one for a real user — otherwise response time reveals
// which emails are registered.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', SALT_ROUNDS);

export type SignInPlatform = 'web' | 'app';

// Who is signing in, for the activity feed only (the address is shortened before it is kept).
export interface ClientInfo {
  ip?: string;
  userAgent?: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly loginLockout: LoginLockoutService,
    @Optional() private readonly activity?: ActivityService,
    @Optional() private readonly settings?: PlatformSettingsService,
  ) {}

  async register(dto: RegisterDto, client: ClientInfo = {}) {
    return this.buildAuthResponse(await this.createAccount(dto, 'web', client));
  }

  async login(dto: LoginDto, client: ClientInfo = {}) {
    return this.buildAuthResponse(await this.checkCredentials(dto, 'web', client));
  }

  // The web and the app share these two; each then issues its own kind of token.
  async createAccount(dto: RegisterDto, platform: SignInPlatform, client: ClientInfo = {}): Promise<User> {
    if (this.settings && !(await this.settings.signupsEnabled())) {
      await this.activity?.record({ type: 'auth.login_failed', user: null, email: dto.email, platform, ip: client.ip, userAgent: client.userAgent, detail: { reason: 'signup_closed' } });
      throw new ForbiddenException({ code: 'signup_closed', message: 'New accounts are not being accepted right now.' });
    }
    const existing = await this.prisma.user.findUnique({ where: { email: dto.email } });
    if (existing) {
      throw new ConflictException('An account with this email already exists');
    }

    const passwordHash = await bcrypt.hash(dto.password, SALT_ROUNDS);
    const user = await this.prisma.user.create({
      data: { email: dto.email, passwordHash, name: dto.name },
    });
    await this.afterSignIn(user, 'auth.signup', platform, client);
    return user;
  }

  async checkCredentials(dto: LoginDto, platform: SignInPlatform, client: ClientInfo = {}): Promise<User> {
    // Before the (slow) password check, and for unknown emails too, so a lock
    // reveals nothing about which accounts exist.
    this.loginLockout.assertNotLocked(dto.email);
    const user = await this.prisma.user.findUnique({ where: { email: dto.email } });
    const passwordMatches = await bcrypt.compare(dto.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !passwordMatches) {
      this.loginLockout.recordFailure(dto.email);
      throw new UnauthorizedException('Invalid email or password');
    }

    if (user.disabledAt) {
      await this.activity?.record({ type: 'auth.login_failed', user, email: user.email, platform, ip: client.ip, userAgent: client.userAgent, detail: { reason: 'account_disabled' } });
      throw new UnauthorizedException({ code: 'account_disabled', message: 'This account has been deactivated.' });
    }
    this.loginLockout.recordSuccess(dto.email);
    await this.afterSignIn(user, 'auth.login', platform, client);
    return user;
  }

  async getProfile(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    return { id: user.id, email: user.email, name: user.name, role: user.role };
  }

  // `expiresIn` is only given for native clients (short-lived, refreshed with a refresh token); the web keeps the default.
  // `client` says where it is issued ('web' by default); the admin routes accept web tokens only. A staff token on
  // the web is valid for 8 hours instead of the usual day.
  issueAccessToken(user: { id: string; email: string; role?: UserRole }, expiresIn?: string, client: SignInPlatform = 'web'): string {
    const payload = { sub: user.id, email: user.email, cl: client };
    const ttl = expiresIn ?? (client === 'web' && isStaff(user.role) ? STAFF_TOKEN_TTL : undefined);
    return ttl ? this.jwtService.sign(payload, { expiresIn: ttl as `${number}m` }) : this.jwtService.sign(payload);
  }

  // Picks up shares made to this address before it had an account and remembers the sign-in. Never stops a sign-in.
  private async afterSignIn(user: User, type: 'auth.signup' | 'auth.login', platform: SignInPlatform, client: ClientInfo): Promise<void> {
    try {
      await claimPendingShares(this.prisma, user);
      await this.prisma.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date(), ...(user.signupPlatform ? {} : { signupPlatform: platform }) },
      });
      await this.activity?.record({ type, user, platform, ip: client.ip, userAgent: client.userAgent });
    } catch {
      this.logger.warn('The sign-in could not be written to the activity feed');
    }
  }

  private buildAuthResponse(user: { id: string; email: string; name: string; role?: UserRole }) {
    const accessToken = this.issueAccessToken(user);
    return {
      accessToken,
      user: { id: user.id, email: user.email, name: user.name },
    };
  }
}
