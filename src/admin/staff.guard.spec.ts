import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { Roles, StaffGuard } from './staff.guard.js';

function run(user: Record<string, unknown> | undefined, opts: { headers?: Record<string, string>; ip?: string; env?: Record<string, string>; roles?: ('ADMIN' | 'SUPER_ADMIN')[] } = {}) {
  const guard = new StaffGuard(new Reflector(), { get: (k: string) => opts.env?.[k] } as never);
  class Handlers {
    @Roles(...(opts.roles ?? []))
    any() {}
  }
  const handler = opts.roles ? Handlers.prototype.any : () => undefined;
  const context = {
    switchToHttp: () => ({ getRequest: () => ({ user, headers: opts.headers ?? {}, ip: opts.ip ?? '1.2.3.4' }) }),
    getHandler: () => handler,
    getClass: () => Handlers,
  };
  return () => guard.canActivate(context as never);
}

const web = { id: 'a1', email: 'a@x.com', client: 'web' };

describe('StaffGuard', () => {
  it('lets an admin and a super admin in with a web token', () => {
    expect(run({ ...web, role: 'ADMIN' })()).toBe(true);
    expect(run({ ...web, role: 'SUPER_ADMIN' })()).toBe(true);
  });

  it('refuses a plain user', () => {
    expect(run({ ...web, role: 'USER' })).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'forbidden' }) }));
  });

  it('refuses a token that was issued to the phone app, even for a super admin', () => {
    expect(run({ ...web, role: 'SUPER_ADMIN', client: 'app' })).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'admin_web_only' }) }));
  });

  it('refuses an older token with no mark of where it came from', () => {
    expect(run({ id: 'a1', email: 'a@x.com', role: 'ADMIN' })).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'admin_web_only' }) }));
  });

  it('refuses a request that carries the native X-Platform header', () => {
    expect(run({ ...web, role: 'ADMIN' }, { headers: { 'x-platform': 'android' } })).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'admin_web_only' }) }));
  });

  it('refuses a request with no signed-in person', () => {
    expect(run(undefined)).toThrow();
  });

  it('keeps a route for super admins away from an admin', () => {
    expect(run({ ...web, role: 'ADMIN' }, { roles: ['SUPER_ADMIN'] })).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'super_admin_only' }) }));
    expect(run({ ...web, role: 'SUPER_ADMIN' }, { roles: ['SUPER_ADMIN'] })()).toBe(true);
  });

  it('can be limited to some networks', () => {
    const env = { ADMIN_ALLOWED_IPS: '9.9.9.9, 8.8.8.8' };
    expect(run({ ...web, role: 'ADMIN' }, { env, ip: '1.2.3.4' })).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'admin_ip_not_allowed' }) }));
    expect(run({ ...web, role: 'ADMIN' }, { env, ip: '8.8.8.8' })()).toBe(true);
  });
});
