import { describe, expect, it, vi } from 'vitest';
import { MeService } from './me.service.js';

function setup(role: 'USER' | 'ADMIN' | 'SUPER_ADMIN' = 'USER') {
  const prisma = { user: { findUnique: vi.fn(async () => ({ id: 'u1', email: 'Owner@Example.com', role })) } };
  const removal = { remove: vi.fn(async () => ({ deleted: true as const, businesses: 2 })) };
  const activity = { record: vi.fn(async () => undefined) };
  return { service: new MeService(prisma as never, removal as never, activity as never), removal, activity };
}

describe('MeService.deleteAccount', () => {
  it('asks the person to type their own email, and deletes nothing otherwise', async () => {
    const { service, removal } = setup();
    await expect(service.deleteAccount('u1', 'someone@else.com')).rejects.toMatchObject({ response: { code: 'confirm_email_mismatch' } });
    expect(removal.remove).not.toHaveBeenCalled();
  });

  it('removes the account when the email matches, and writes it to the activity feed', async () => {
    const { service, removal, activity } = setup();
    expect(await service.deleteAccount('u1', '  owner@example.com ')).toEqual({ deleted: true, businesses: 2 });
    expect(removal.remove).toHaveBeenCalledWith('u1');
    expect(activity.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'account.delete' }));
  });

  it('never deletes a super admin (they are made and removed only from the server terminal)', async () => {
    const { service, removal } = setup('SUPER_ADMIN');
    await expect(service.deleteAccount('u1', 'owner@example.com')).rejects.toMatchObject({ response: { code: 'super_admin_protected' } });
    expect(removal.remove).not.toHaveBeenCalled();
  });

  it('lets an admin delete their own account', async () => {
    const { service, removal } = setup('ADMIN');
    await service.deleteAccount('u1', 'owner@example.com');
    expect(removal.remove).toHaveBeenCalled();
  });
});
