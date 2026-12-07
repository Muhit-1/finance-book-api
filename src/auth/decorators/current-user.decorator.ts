import { createParamDecorator, ExecutionContext } from '@nestjs/common';

import type { UserRole } from '../../generated/prisma/client.js';

export interface AuthenticatedUser {
  id: string;
  email: string;
  // read from the database on every request (never from the token)
  role?: UserRole;
  // where the token was issued: the web sign-in or the phone app (admin routes accept only the web)
  client?: 'web' | 'app';
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedUser => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);
