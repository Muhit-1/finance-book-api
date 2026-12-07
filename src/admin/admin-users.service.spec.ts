import { describe, expect, it, vi } from 'vitest';
import { AdminUsersService, statusOf, USER_LIST_SELECT, type StaffActor } from './admin-users.service.js';

type Role = 'USER' | 'ADMIN' | 'SUPER_ADMIN';

function setup(target: { role: Role; disabledAt?: Date | null; email?: string } = { role: 'USER' }) {
  const row = { id: 't1', email: target.email ?? 'target@example.com', name: 'Target', role: target.role, disabledAt: target.disabledAt ?? null };
  const prisma = {
    user: { findUnique: vi.fn(async (..._a: any[]) => row), update: vi.fn(async (..._a: any[]) => row) },
    refreshToken: { updateMany: vi.fn(async (..._a: any[]) => ({ count: 2 })), findFirst: vi.fn(async (..._a: any[]) => ({ familyId: 'f1' })) },
    deviceToken: { deleteMany: vi.fn(async (..._a: any[]) => ({ count: 1 })) },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const audit = { record: vi.fn(async (..._a: any[]) => undefined) };
  const removal = { remove: vi.fn(async (..._a: any[]) => ({ deleted: true as const, businesses: 1 })), impact: vi.fn(async (..._a: any[]) => ({ businesses: 1 })) };
  const activity = { record: vi.fn(async (..._a: any[]) => undefined) };
  const service = new AdminUsersService(prisma as never, audit as never, removal as never, activity as never);
  return { service, prisma, audit, removal, activity };
}

const admin: StaffActor = { id: 'a1', email: 'admin@example.com', role: 'ADMIN' };
const superAdmin: StaffActor = { id: 's1', email: 'super@example.com', role: 'SUPER_ADMIN' };

describe('deactivating a person', () => {
  it('signs them out everywhere, stops their pushes, keeps their data, and writes it to the staff log', async () => {
    const { service, prisma, audit } = setup();
    await service.disable(admin, 't1', 'Spam');
    const data = (prisma.user.update.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(data).toMatchObject({ disabledReason: 'Spam', disabledById: 'a1' });
    expect(data.disabledAt).toBeInstanceOf(Date);
    expect(data.tokensValidAfter).toBeInstanceOf(Date);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: 't1', revokedAt: null } }));
    expect(prisma.deviceToken.deleteMany).toHaveBeenCalledWith({ where: { userId: 't1' } });
    expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({ action: 'user.disable', reason: 'Spam' }));
  });

  it('does nothing the second time', async () => {
    const { service, prisma, audit } = setup({ role: 'USER', disabledAt: new Date() });
    await service.disable(admin, 't1', 'Again');
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('is refused for yourself, for another admin (when you are an admin) and for any super admin', async () => {
    await expect(setup().service.disable(admin, 'a1', 'x y z')).rejects.toMatchObject({ response: { code: 'cannot_target_self' } });
    await expect(setup({ role: 'ADMIN' }).service.disable(admin, 't1', 'x y z')).rejects.toMatchObject({ response: { code: 'not_allowed' } });
    await expect(setup({ role: 'SUPER_ADMIN' }).service.disable(admin, 't1', 'x y z')).rejects.toMatchObject({ response: { code: 'super_admin_protected' } });
    await expect(setup({ role: 'SUPER_ADMIN' }).service.disable(superAdmin, 't1', 'x y z')).rejects.toMatchObject({ response: { code: 'super_admin_protected' } });
  });

  it('lets a super admin deactivate an admin', async () => {
    const { service, prisma } = setup({ role: 'ADMIN' });
    await service.disable(superAdmin, 't1', 'Left the team');
    expect(prisma.user.update).toHaveBeenCalled();
  });

  it('reactivates, and refuses the same protected targets', async () => {
    const ok = setup({ role: 'USER', disabledAt: new Date() });
    await ok.service.enable(admin, 't1');
    expect((ok.prisma.user.update.mock.calls[0][0] as { data: Record<string, unknown> }).data).toMatchObject({ disabledAt: null, disabledReason: null });
    await expect(setup({ role: 'ADMIN', disabledAt: new Date() }).service.enable(admin, 't1')).rejects.toBeDefined();
  });
});

describe('signing a person out everywhere', () => {
  it('ends every session, makes current tokens stop working, and says how many', async () => {
    const { service, prisma } = setup();
    expect(await service.logoutAll(admin, 't1')).toEqual({ id: 't1', sessionsEnded: 2 });
    expect((prisma.user.update.mock.calls[0][0] as { data: { tokensValidAfter: Date } }).data.tokensValidAfter).toBeInstanceOf(Date);
  });
});

describe('removing a person', () => {
  it('needs the account deactivated first', async () => {
    const { service, removal } = setup({ role: 'USER' });
    await expect(service.remove(admin, 't1', 'target@example.com')).rejects.toMatchObject({ response: { code: 'disable_first' } });
    expect(removal.remove).not.toHaveBeenCalled();
  });

  it('needs the email typed again', async () => {
    const { service, removal } = setup({ role: 'USER', disabledAt: new Date() });
    await expect(service.remove(admin, 't1', 'other@example.com')).rejects.toMatchObject({ response: { code: 'confirm_email_mismatch' } });
    expect(removal.remove).not.toHaveBeenCalled();
  });

  it('writes the staff log first, then uses the same removal as a person deleting their own account', async () => {
    const { service, removal, audit, activity } = setup({ role: 'USER', disabledAt: new Date() });
    const order: string[] = [];
    audit.record.mockImplementation(async () => void order.push('audit'));
    removal.remove.mockImplementation(async () => (order.push('remove'), { deleted: true as const, businesses: 1 }));
    expect(await service.remove(admin, 't1', ' Target@Example.com ')).toEqual({ deleted: true, businesses: 1 });
    expect(order).toEqual(['audit', 'remove']);
    expect(activity.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'account.delete' }));
  });

  it('can never remove a super admin, an admin (as an admin), or yourself', async () => {
    await expect(setup({ role: 'SUPER_ADMIN', disabledAt: new Date() }).service.remove(superAdmin, 't1', 'target@example.com')).rejects.toMatchObject({ response: { code: 'super_admin_protected' } });
    await expect(setup({ role: 'ADMIN', disabledAt: new Date() }).service.remove(admin, 't1', 'target@example.com')).rejects.toMatchObject({ response: { code: 'not_allowed' } });
    await expect(setup().service.remove(admin, 'a1', 'x@x.com')).rejects.toMatchObject({ response: { code: 'cannot_target_self' } });
  });

  it('previews what would be lost, but only for people the staff member may manage', async () => {
    const { service } = setup();
    expect(await service.deletePreview(admin, 't1')).toMatchObject({ businesses: 1, email: 'target@example.com' });
    await expect(setup({ role: 'SUPER_ADMIN' }).service.deletePreview(admin, 't1')).rejects.toBeDefined();
  });
});

describe('what the admin panel may read of a person', () => {
  it('never selects the password hash or anything else secret', () => {
    const keys = Object.keys(USER_LIST_SELECT);
    for (const forbidden of ['passwordHash', 'tokensValidAfter']) expect(keys).not.toContain(forbidden);
  });

  it('knows active and deactivated people apart', () => {
    expect(statusOf({ disabledAt: null })).toBe('active');
    expect(statusOf({ disabledAt: new Date() })).toBe('disabled');
  });
});
