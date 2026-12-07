import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants.js';
import { RATE_LIMIT_KEY } from '../common/rate-limit.guard.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { AdminSupportController } from './admin-support.controller.js';
import { AdminController } from './admin.controller.js';
import { StaffGuard } from './staff.guard.js';
import { SupportController } from '../support/support.controller.js';
import { UpdateSettingsDto } from './dto/admin.dto.js';
import { ValidationPipe } from '@nestjs/common';

// A structural safety net: a new admin route cannot be added without the guards and the rate limit.
const controllers = [AdminController, AdminSupportController];

function routes(controller: { prototype: object }) {
  const proto = controller.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor' && typeof proto[name] === 'function')
    .map((name) => ({ name, handler: proto[name] as object }))
    .filter(({ handler }) => Reflect.getMetadata(METHOD_METADATA, handler) !== undefined);
}

describe('every admin route', () => {
  it.each(controllers.map((c) => [c.name, c]))('%s is behind the sign-in guard and the staff guard', (_name, controller) => {
    const guards = Reflect.getMetadata('__guards__', controller as object) as unknown[];
    expect(guards).toEqual([JwtAuthGuard, StaffGuard]);
  });

  it.each(controllers.map((c) => [c.name, c]))('%s has a rate limit on every route', (_name, controller) => {
    const list = routes(controller as { prototype: object });
    expect(list.length).toBeGreaterThan(5);
    for (const { name, handler } of list) {
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, handler), `${name} has no @RateLimit`).toBeDefined();
    }
  });

  it('lives under /admin', () => {
    expect(Reflect.getMetadata(PATH_METADATA, AdminController)).toBe('admin');
    expect(Reflect.getMetadata(PATH_METADATA, AdminSupportController)).toBe('admin/support');
  });
});

describe("a person's own support routes", () => {
  it('need a signed-in person, and creating a ticket is rate limited', () => {
    expect(Reflect.getMetadata('__guards__', SupportController)).toEqual([JwtAuthGuard]);
    expect(Reflect.getMetadata(RATE_LIMIT_KEY, SupportController.prototype.create)).toMatchObject({ limit: 5 });
  });
});

describe('admin input', () => {
  const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
  const run = (value: object) => pipe.transform(value, { type: 'body', metatype: UpdateSettingsDto });

  it('rejects a field it does not know (so a role can never be slipped into a settings call)', async () => {
    await expect(run({ role: 'SUPER_ADMIN' })).rejects.toBeDefined();
  });
  it('accepts the real switches, and null to put one back to its default', async () => {
    await expect(run({ signupsEnabled: false, supportEmail: null, maintenanceMessage: null, announcement: null })).resolves.toBeDefined();
  });
  it('rejects text that is too long', async () => {
    await expect(run({ maintenanceMessage: 'x'.repeat(201) })).rejects.toBeDefined();
  });
});
