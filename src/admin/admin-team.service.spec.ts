import { describe, expect, it, vi } from 'vitest';
import { AdminTeamService } from './admin-team.service.js';
import type { StaffActor } from './admin-users.service.js';

type Role = 'USER' | 'ADMIN' | 'SUPER_ADMIN';
const superAdmin: StaffActor = { id: 's1', email: 'super@example.com', role: 'SUPER_ADMIN' };
const admin: StaffActor = { id: 'a1', email: 'admin@example.com', role: 'ADMIN' };

function setup(existing: { role: Role; disabledAt?: Date | null } | null) {
  const row = existing ? { id: 'u9', email: 'new@example.com', name: 'New', disabledAt: null, ...existing } : null;
  const prisma = {
    user: {
      findUnique: vi.fn(async (..._a: any[]) => row),
      update: vi.fn(async (..._a: any[]) => ({ id: 'u9', email: 'new@example.com', name: 'New' })),
    },
    supportTicket: { updateMany: vi.fn(async (..._a: any[]) => ({ count: 0 })) },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const audit = { record: vi.fn(async (..._a: any[]) => undefined) };
  return { service: new AdminTeamService(prisma as never, audit as never), prisma, audit };
}

describe('creating an admin', () => {
  it('is for a super admin only', async () => {
    const { service, prisma } = setup({ role: 'USER' });
    await expect(service.createAdmin(admin, 'new@example.com')).rejects.toMatchObject({ response: { code: 'super_admin_only' } });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('gives the role to a person who already has an account, and logs it', async () => {
    const { service, prisma, audit } = setup({ role: 'USER' });
    expect(await service.createAdmin(superAdmin, ' New@Example.com ')).toMatchObject({ role: 'ADMIN' });
    expect((prisma.user.update.mock.calls[0][0] as { data: { role: string } }).data.role).toBe('ADMIN');
    expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({ action: 'admin.create' }));
  });

  it('refuses an address nobody has signed up with', async () => {
    const { service, prisma } = setup(null);
    await expect(service.createAdmin(superAdmin, 'new@example.com')).rejects.toMatchObject({ response: { code: 'no_account' } });
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('refuses a super admin, an existing admin and a deactivated account', async () => {
    await expect(setup({ role: 'SUPER_ADMIN' }).service.createAdmin(superAdmin, 'x@x.com')).rejects.toMatchObject({ response: { code: 'super_admin_protected' } });
    await expect(setup({ role: 'ADMIN' }).service.createAdmin(superAdmin, 'x@x.com')).rejects.toMatchObject({ response: { code: 'already_admin' } });
    await expect(setup({ role: 'USER', disabledAt: new Date() }).service.createAdmin(superAdmin, 'x@x.com')).rejects.toMatchObject({ response: { code: 'account_disabled' } });
  });
});

describe('removing an admin', () => {
  it('is for a super admin only', async () => {
    await expect(setup({ role: 'ADMIN' }).service.removeAdmin(admin, 'u9')).rejects.toMatchObject({ response: { code: 'super_admin_only' } });
  });

  it('takes the role away, keeps the person and hands their tickets back to the inbox', async () => {
    const { service, prisma } = setup({ role: 'ADMIN' });
    await service.removeAdmin(superAdmin, 'u9');
    expect((prisma.user.update.mock.calls[0][0] as { data: { role: string } }).data.role).toBe('USER');
    expect(prisma.supportTicket.updateMany).toHaveBeenCalledWith({ where: { assignedToId: 'u9' }, data: { assignedToId: null, assignedToName: null } });
  });

  it('can never touch a super admin, and answers clearly for someone who is not an admin', async () => {
    await expect(setup({ role: 'SUPER_ADMIN' }).service.removeAdmin(superAdmin, 'u9')).rejects.toMatchObject({ response: { code: 'super_admin_protected' } });
    await expect(setup({ role: 'USER' }).service.removeAdmin(superAdmin, 'u9')).rejects.toMatchObject({ response: { code: 'not_admin' } });
  });
});
