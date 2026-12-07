import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { describe, expect, it } from 'vitest';
import { RateLimit, RateLimitGuard } from './rate-limit.guard.js';

class Handlers {
  @RateLimit({ limit: 2, windowMs: 60_000 })
  small() {}
}

function context(ip: string, authorization?: string): ExecutionContext {
  const request = { ip, headers: authorization ? { authorization } : {} };
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => Handlers.prototype.small,
    getClass: () => Handlers,
  } as unknown as ExecutionContext;
}

const jwt = new JwtService({ secret: 'x'.repeat(40), signOptions: { algorithm: 'HS256' } });

describe('RateLimitGuard', () => {
  it('counts a signed-in person by account, wherever the request comes from', () => {
    const guard = new RateLimitGuard(new Reflector(), jwt);
    const token = jwt.sign({ sub: 'u1' });
    expect(guard.canActivate(context('1.1.1.1', `Bearer ${token}`))).toBe(true);
    expect(guard.canActivate(context('2.2.2.2', `Bearer ${token}`))).toBe(true);
    expect(() => guard.canActivate(context('3.3.3.3', `Bearer ${token}`))).toThrow(HttpException);
  });

  it('gives another account its own allowance, even from the same address', () => {
    const guard = new RateLimitGuard(new Reflector(), jwt);
    const a = jwt.sign({ sub: 'a' });
    const b = jwt.sign({ sub: 'b' });
    guard.canActivate(context('9.9.9.9', `Bearer ${a}`));
    guard.canActivate(context('9.9.9.9', `Bearer ${a}`));
    expect(guard.canActivate(context('9.9.9.9', `Bearer ${b}`))).toBe(true);
  });

  it('does not let a forged token pick its own bucket: it is counted by address', () => {
    const guard = new RateLimitGuard(new Reflector(), jwt);
    const forged = new JwtService({ secret: 'y'.repeat(40), signOptions: { algorithm: 'HS256' } }).sign({ sub: 'victim' });
    guard.canActivate(context('5.5.5.5', `Bearer ${forged}`));
    guard.canActivate(context('5.5.5.5', 'Bearer nonsense'));
    expect(() => guard.canActivate(context('5.5.5.5'))).toThrow(HttpException);
  });
});
