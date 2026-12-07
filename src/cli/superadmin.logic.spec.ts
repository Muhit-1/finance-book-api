import { describe, expect, it, vi } from 'vitest';
import { parseArgs, runSuperAdmin } from './superadmin.logic.js';

type Row = { id: string; email: string; role: 'USER' | 'ADMIN' | 'SUPER_ADMIN'; disabledAt: Date | null; createdAt: Date };

function setup(rows: Partial<Row>[] = []) {
  const users: Row[] = rows.map((r, i) => ({ id: `u${i}`, email: `user${i}@example.com`, role: 'USER', disabledAt: null, createdAt: new Date(), ...r }));
  const audit: unknown[] = [];
  const prisma = {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { email: string } }) => users.find((u) => u.email === where.email) ?? null),
      findMany: vi.fn(async ({ where }: { where: { role: string } }) => users.filter((u) => u.role === where.role)),
      count: vi.fn(async ({ where }: { where: { role: string } }) => users.filter((u) => u.role === where.role).length),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => Object.assign(users.find((u) => u.id === where.id)!, data)),
    },
    adminAuditEvent: { create: vi.fn(async ({ data }: { data: unknown }) => void audit.push(data)) },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const out: string[] = [];
  const run = (...argv: string[]) => runSuperAdmin(prisma as never, argv, (l) => out.push(l));
  return { run, users, audit, out };
}

describe('parseArgs', () => {
  it('reads a command and an email in any case', () => {
    expect(parseArgs(['promote', '--email', ' Me@Example.COM '])).toEqual({ command: 'promote', email: 'me@example.com', yes: false });
  });
  it('shows help for nothing, for an unknown command and for a missing or bad email', () => {
    expect(parseArgs([]).command).toBe('help');
    expect(parseArgs(['hack']).error).toBeDefined();
    expect(parseArgs(['promote']).error).toBeDefined();
    expect(parseArgs(['promote', '--email', 'nope']).error).toBeDefined();
    expect(parseArgs(['promote', '--email', 'a@b.co', '--force']).error).toBeDefined();
  });
});

describe('promote', () => {
  it('makes an existing person a super admin and writes it to the staff log as the terminal', async () => {
    const { run, users, audit } = setup([{ email: 'owner@example.com' }]);
    expect(await run('promote', '--email', 'owner@example.com')).toBe(0);
    expect(users[0].role).toBe('SUPER_ADMIN');
    expect(audit[0]).toMatchObject({ via: 'cli', action: 'superadmin.promote', actorEmail: 'terminal', targetEmail: 'owner@example.com' });
  });

  it('asks for the account to exist first', async () => {
    const { run, users, out } = setup([]);
    expect(await run('promote', '--email', 'new@example.com')).toBe(1);
    expect(users).toHaveLength(0);
    expect(out.join(' ')).toContain('Sign up in the web app first');
  });

  it('does nothing when they already are one, and refuses a deactivated account', async () => {
    const already = setup([{ email: 'owner@example.com', role: 'SUPER_ADMIN' }]);
    expect(await already.run('promote', '--email', 'owner@example.com')).toBe(0);
    expect(already.audit).toHaveLength(0);
    const off = setup([{ email: 'owner@example.com', disabledAt: new Date() }]);
    expect(await off.run('promote', '--email', 'owner@example.com')).toBe(1);
    expect(off.users[0].role).toBe('USER');
  });
});

describe('demote', () => {
  it('asks for --yes', async () => {
    const { run, users } = setup([{ email: 'a@example.com', role: 'SUPER_ADMIN' }, { email: 'b@example.com', role: 'SUPER_ADMIN' }]);
    expect(await run('demote', '--email', 'a@example.com')).toBe(1);
    expect(users[0].role).toBe('SUPER_ADMIN');
  });

  it('removes the rights of one of two super admins', async () => {
    const { run, users, audit } = setup([{ email: 'a@example.com', role: 'SUPER_ADMIN' }, { email: 'b@example.com', role: 'SUPER_ADMIN' }]);
    expect(await run('demote', '--email', 'a@example.com', '--yes')).toBe(0);
    expect(users[0].role).toBe('USER');
    expect(audit[0]).toMatchObject({ action: 'superadmin.demote' });
  });

  it('refuses to remove the last super admin', async () => {
    const { run, users } = setup([{ email: 'a@example.com', role: 'SUPER_ADMIN' }]);
    expect(await run('demote', '--email', 'a@example.com', '--yes')).toBe(1);
    expect(users[0].role).toBe('SUPER_ADMIN');
  });
});

describe('list', () => {
  it('lists the super admins, or says there is none', async () => {
    const some = setup([{ email: 'a@example.com', role: 'SUPER_ADMIN' }, { email: 'b@example.com' }]);
    await some.run('list');
    expect(some.out).toEqual(['a@example.com  active']);
    const none = setup([]);
    await none.run('list');
    expect(none.out[0]).toContain('No super admin yet');
  });
});
