import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Observable } from 'rxjs';
import { platformOf } from './ip.js';
import { UsageService } from './usage.service.js';

// Counts a signed-in person's activity for the admin panel (see UsageService). Global interceptors run after the route's
// guards, so `request.user` is already set; requests without a signed-in person are skipped. Memory only: this never
// waits for, or fails because of, the database.
@Injectable()
export class UsageInterceptor implements NestInterceptor {
  constructor(private readonly usage: UsageService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const request = context.switchToHttp().getRequest<{ user?: { id?: string }; headers: Record<string, string | string[] | undefined> }>();
      const id = request.user?.id;
      if (id) this.usage.touch(id, platformOf(request.headers['x-platform']));
    }
    return next.handle();
  }
}
