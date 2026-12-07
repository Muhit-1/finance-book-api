import { describe, expect, it, vi } from 'vitest';
import type { StaffActor } from '../admin/admin-users.service.js';
import { SupportService } from './support.service.js';

const staff: StaffActor = { id: 'a1', email: 'admin@example.com', role: 'ADMIN' };

function setup(ticket: Record<string, unknown> | null = { id: 't1', number: 7, userId: 'u1', userEmail: 'pat@example.com', status: 'OPEN', assignedToId: null, firstResponseAt: null, rating: null, userUnread: false, staffUnread: true }, counts = { lastHour: 0, open: 0 }) {
  const prisma = {
    user: {
      findUnique: vi.fn(async (..._a: any[]) => ({ id: 'u1', email: 'pat@example.com', name: 'Pat', role: 'ADMIN', disabledAt: null })),
      findMany: vi.fn(async (..._a: any[]) => [{ id: 'a1' }]),
    },
    supportTicket: {
      count: vi.fn(async ({ where }: { where: { createdAt?: unknown } }) => (where.createdAt ? counts.lastHour : counts.open)),
      aggregate: vi.fn(async (..._a: any[]) => ({ _max: { number: 6 } })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'new', number: data.number, status: 'OPEN' })),
      findFirst: vi.fn(async (..._a: any[]) => ticket),
      findUnique: vi.fn(async (..._a: any[]) => ticket),
      findMany: vi.fn(async (..._a: any[]) => []),
      update: vi.fn(async (..._a: any[]) => ({})),
    },
    supportMessage: { findMany: vi.fn(async (..._a: any[]) => []), create: vi.fn(async (..._a: any[]) => ({})), createMany: vi.fn(async (..._a: any[]) => ({})) },
    cannedReply: { create: vi.fn(async (..._a: any[]) => ({})), deleteMany: vi.fn(async (..._a: any[]) => ({ count: 1 })), findMany: vi.fn(async (..._a: any[]) => []) },
    $transaction: vi.fn(async (arg: unknown) => (typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : arg)),
  };
  const push = { sendToUser: vi.fn(async (..._a: any[]) => 1) };
  const activity = { record: vi.fn(async (..._a: any[]) => undefined) };
  const audit = { record: vi.fn(async (..._a: any[]) => undefined) };
  return { service: new SupportService(prisma as never, push as never, activity as never, audit as never), prisma, push, activity, audit };
}

describe("a person's tickets", () => {
  it('creates a ticket with the person\'s details, number 7, and a first message', async () => {
    const { service, prisma, activity } = setup(null);
    const out = await service.create('u1', { subject: '  Cannot log in ', category: 'ACCOUNT', message: 'Help please' }, { platform: 'app', appVersion: '1.0.0' });
    expect(out.number).toBe(7);
    const data = (prisma.supportTicket.create.mock.calls[0][0] as { data: Record<string, any> }).data;
    expect(data).toMatchObject({ userId: 'u1', userEmail: 'pat@example.com', subject: 'Cannot log in', platform: 'app', appVersion: '1.0.0' });
    expect(data.messages.create).toMatchObject({ authorKind: 'USER', body: 'Help please' });
    expect(activity.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'ticket.create' }));
  });

  it('retries with the next number when two people sent a ticket at the same moment', async () => {
    const { service, prisma } = setup(null);
    prisma.supportTicket.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'P2002' }));
    prisma.supportTicket.aggregate.mockResolvedValueOnce({ _max: { number: 6 } } as never).mockResolvedValueOnce({ _max: { number: 7 } } as never);
    expect((await service.create('u1', { subject: 'Hello there', category: 'OTHER', message: 'x' }, { platform: 'web' })).number).toBe(8);
  });

  it('stops spam: five in an hour, and ten open at once', async () => {
    await expect(setup(null, { lastHour: 5, open: 0 }).service.create('u1', { subject: 'Hello there', category: 'OTHER', message: 'x' }, { platform: 'web' })).rejects.toMatchObject({ response: { code: 'ticket_rate' } });
    await expect(setup(null, { lastHour: 0, open: 10 }).service.create('u1', { subject: 'Hello there', category: 'OTHER', message: 'x' }, { platform: 'web' })).rejects.toMatchObject({ response: { code: 'too_many_open' } });
  });

  it('only ever looks up a ticket together with the signed-in person (nobody reads another person\'s ticket)', async () => {
    const { service, prisma } = setup(null);
    await expect(service.getMine('u2', 't1')).rejects.toBeDefined();
    expect(prisma.supportTicket.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 't1', userId: 'u2' } }));
    await expect(service.replyMine('u2', 't1', 'hi')).rejects.toBeDefined();
    await expect(service.closeMine('u2', 't1')).rejects.toBeDefined();
    await expect(service.rateMine('u2', 't1', 5)).rejects.toBeDefined();
  });

  it('never returns a staff-only note, and never the staff-only columns', async () => {
    const { service, prisma } = setup({ id: 't1', number: 7, status: 'OPEN', userUnread: true, assignedToId: 'a1' });
    const out = await service.getMine('u1', 't1');
    expect(prisma.supportMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ticketId: 't1', internal: false } }));
    expect(Object.keys(out)).not.toContain('assignedToId');
    expect(prisma.supportTicket.update).toHaveBeenCalledWith({ where: { id: 't1' }, data: { userUnread: false } });
  });

  it('puts the ticket back in front of staff after the person answers, and tells the assigned admin', async () => {
    const { service, prisma, push } = setup({ id: 't1', number: 7, status: 'WAITING_USER', assignedToId: 'a1' });
    await service.replyMine('u1', 't1', 'More details');
    expect((prisma.supportTicket.update.mock.calls[0][0] as { data: Record<string, unknown> }).data).toMatchObject({ status: 'IN_PROGRESS', lastMessageBy: 'USER', staffUnread: true });
    await Promise.resolve();
    expect(push.sendToUser).toHaveBeenCalledWith('a1', 'support', expect.objectContaining({ body: 'Ticket T-0007 has a new message.' }));
  });

  it('takes no answer on a closed ticket and an empty answer is refused', async () => {
    await expect(setup({ id: 't1', number: 7, status: 'CLOSED', assignedToId: null }).service.replyMine('u1', 't1', 'hello')).rejects.toMatchObject({ response: { code: 'ticket_closed' } });
    await expect(setup({ id: 't1', number: 7, status: 'OPEN', assignedToId: null }).service.replyMine('u1', 't1', ' \u0000 ')).rejects.toMatchObject({ response: { code: 'empty_text' } });
  });

  it('lets a person rate once, and only a finished ticket', async () => {
    await expect(setup({ id: 't1', status: 'OPEN', rating: null }).service.rateMine('u1', 't1', 5)).rejects.toMatchObject({ response: { code: 'not_resolved' } });
    await expect(setup({ id: 't1', status: 'RESOLVED', rating: 4 }).service.rateMine('u1', 't1', 5)).rejects.toMatchObject({ response: { code: 'already_rated' } });
    const ok = setup({ id: 't1', status: 'RESOLVED', rating: null });
    await ok.service.rateMine('u1', 't1', 5);
    expect(ok.prisma.supportTicket.update).toHaveBeenCalledWith({ where: { id: 't1' }, data: { rating: 5 } });
  });
});

describe('the staff inbox', () => {
  it('answers: the first admin to reply takes the ticket, the person is told, the first answer time is stamped', async () => {
    const { service, prisma, push, audit } = setup();
    await service.reply(staff, 't1', 'We are on it', false);
    const data = (prisma.supportTicket.update.mock.calls[0][0] as { data: Record<string, any> }).data;
    expect(data).toMatchObject({ status: 'WAITING_USER', lastMessageBy: 'STAFF', userUnread: true, assignedToId: 'a1' });
    expect(data.firstResponseAt).toBeInstanceOf(Date);
    expect(audit.record).toHaveBeenCalledWith(prisma, expect.objectContaining({ action: 'ticket.reply' }));
    expect(push.sendToUser).toHaveBeenCalledWith('u1', 'support', expect.objectContaining({ title: 'New reply from support' }));
  });

  it('keeps an internal note away from the person: no push, no status change, flagged internal', async () => {
    const { service, prisma, push } = setup();
    await service.reply(staff, 't1', 'Looks like the cache', true);
    expect(prisma.supportMessage.create).toHaveBeenCalledWith({ data: expect.objectContaining({ internal: true }) });
    expect(prisma.supportTicket.update).not.toHaveBeenCalled();
    expect(push.sendToUser).not.toHaveBeenCalled();
  });

  it('only gives a ticket to a working admin', async () => {
    const { service, prisma } = setup();
    // the first look-up is the staff member's own name, the second the person the ticket would go to
    prisma.user.findUnique.mockResolvedValueOnce({ name: 'Admin', email: 'a@x.com' } as never).mockResolvedValueOnce({ id: 'u5', email: 'u5@x.com', name: 'U', role: 'USER', disabledAt: null } as never);
    await expect(service.update(staff, 't1', { assignedToId: 'u5' })).rejects.toMatchObject({ response: { code: 'not_staff' } });
  });

  it('records status and priority changes as internal system notes and tells the person when it is resolved', async () => {
    const { service, prisma, push } = setup();
    await service.update(staff, 't1', { status: 'RESOLVED', priority: 'HIGH' });
    const notes = (prisma.supportMessage.createMany.mock.calls[0][0] as { data: { body: string; internal: boolean; authorKind: string }[] }).data;
    expect(notes).toHaveLength(2);
    expect(notes.every((n) => n.internal && n.authorKind === 'SYSTEM')).toBe(true);
    expect(push.sendToUser).toHaveBeenCalledWith('u1', 'support', expect.objectContaining({ title: 'Your ticket was resolved' }));
  });

  it('changes nothing when nothing changed', async () => {
    const { service, prisma } = setup();
    await service.update(staff, 't1', { status: 'OPEN' });
    expect(prisma.supportTicket.update).not.toHaveBeenCalled();
  });

  it('lists what still waits oldest first, and finds a ticket by its number', async () => {
    const { service, prisma } = setup();
    await service.listAll(staff, { status: 'ACTIVE', search: 'T-0007' });
    const args = prisma.supportTicket.findMany.mock.calls[0][0] as { orderBy: { lastMessageAt: string }[]; where: { AND: unknown[] } };
    expect(args.orderBy[0]).toEqual({ lastMessageAt: 'asc' });
    expect(JSON.stringify(args.where)).toContain('"number":7');
  });
});
