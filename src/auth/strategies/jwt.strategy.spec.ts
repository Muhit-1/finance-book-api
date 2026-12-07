import { describe, expect, it, vi } from 'vitest';
import { JwtStrategy } from './jwt.strategy.js';

function setup(user: Record<string, unknown> | null) {
  const prisma = { user: { findUnique: vi.fn(async () => user) } };
  const strategy = new JwtStrategy({ get: () => 'a'.repeat(40) } as never, prisma as never);
  return { strategy, prisma };
}

const live = { id: 'u1', email: 'pat@example.com', role: 'USER', disabledAt: null, tokensValidAfter: null };
const nowSec = () => Math.floor(Date.now() / 1000);

describe('JwtStrategy', () => {
  it('returns the person with the role the database says now, and where the token was made', async () => {
    const { strategy } = setup({ ...live, role: 'ADMIN' });
    expect(await strategy.validate({ sub: 'u1', email: 'x', cl: 'web', iat: nowSec() })).toEqual({ id: 'u1', email: 'pat@example.com', role: 'ADMIN', client: 'web' });
    expect((await strategy.validate({ sub: 'u1', email: 'x', cl: 'app', iat: nowSec() })).client).toBe('app');
  });

  it('does not trust a mark it does not know', async () => {
    const { strategy } = setup(live);
    expect((await strategy.validate({ sub: 'u1', email: 'x', cl: 'admin', iat: nowSec() })).client).toBeUndefined();
  });

  it('stops a token of a person who no longer exists', async () => {
    await expect(setup(null).strategy.validate({ sub: 'gone', email: 'x', iat: nowSec() })).rejects.toBeDefined();
  });

  it('stops a deactivated account at once, with a code the clients can read', async () => {
    const { strategy } = setup({ ...live, disabledAt: new Date() });
    await expect(strategy.validate({ sub: 'u1', email: 'x', iat: nowSec() })).rejects.toMatchObject({ response: { code: 'account_disabled' } });
  });

  it('stops a token made before the person was signed out everywhere, and accepts one made after', async () => {
    const cut = new Date();
    const { strategy } = setup({ ...live, tokensValidAfter: cut });
    await expect(strategy.validate({ sub: 'u1', email: 'x', iat: Math.floor(cut.getTime() / 1000) - 60 })).rejects.toMatchObject({ response: { code: 'session_ended' } });
    await expect(strategy.validate({ sub: 'u1', email: 'x', iat: Math.floor(cut.getTime() / 1000) + 1 })).resolves.toBeDefined();
  });
});
