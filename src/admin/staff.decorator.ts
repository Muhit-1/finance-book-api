import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/decorators/current-user.decorator.js';
import type { StaffActor } from './admin-users.service.js';

/** The signed-in staff member (id, email, role from the database) and where the request came from. Use after StaffGuard. */
export const Staff = createParamDecorator((_data: unknown, ctx: ExecutionContext): StaffActor => {
  const request = ctx.switchToHttp().getRequest<Request & { user: AuthenticatedUser }>();
  const user = request.user;
  return { id: user.id, email: user.email, role: user.role!, ip: request.ip };
});
