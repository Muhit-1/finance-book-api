import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import { isStaff } from '../common/roles.js';
import type { UserRole } from '../generated/prisma/client.js';

export const STAFF_ROLES_KEY = 'staffRoles';
/** Narrows a route to some staff roles (by default any staff role may use an admin route). */
export const Roles = (...roles: UserRole[]) => SetMetadata(STAFF_ROLES_KEY, roles);

// Goes after JwtAuthGuard on every /admin route. The role comes from the database (JwtStrategy reads it on every
// request), never from the token, so a demoted admin is cut off at once. The token must have been issued by the WEB
// sign-in: an admin who signs in on the phone gets the normal app and an app token, which these routes refuse.
@Injectable()
export class StaffGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    const user = request.user;
    if (!user) throw new UnauthorizedException();
    if (!isStaff(user.role)) throw new ForbiddenException({ code: 'forbidden', message: 'You do not have access to this.' });
    // a native client always sends X-Platform; the token claim is the real check, this one catches mistakes
    if (user.client !== 'web' || request.headers['x-platform']) {
      throw new ForbiddenException({ code: 'admin_web_only', message: 'The admin panel is only available on the web.' });
    }
    const allowed = (this.config.get<string>('ADMIN_ALLOWED_IPS') ?? '').split(',').map((ip) => ip.trim()).filter(Boolean);
    if (allowed.length > 0 && !allowed.includes(request.ip ?? '')) {
      throw new ForbiddenException({ code: 'admin_ip_not_allowed', message: 'The admin panel cannot be opened from this network.' });
    }
    const roles = this.reflector.getAllAndOverride<UserRole[] | undefined>(STAFF_ROLES_KEY, [context.getHandler(), context.getClass()]);
    if (roles && roles.length > 0 && !roles.includes(user.role as UserRole)) {
      throw new ForbiddenException({ code: 'super_admin_only', message: 'Only a super admin can do this.' });
    }
    return true;
  }
}
