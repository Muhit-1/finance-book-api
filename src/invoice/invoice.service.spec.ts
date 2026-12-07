import { BadRequestException, ConflictException } from '@nestjs/common';
import { InvoiceService } from './invoice.service.js';
import { AccessPermission, InvoiceStatus, Prisma } from '../generated/prisma/client.js';

const STAGED = { stagedPath: '/data/invoices/biz1/inv1.pdf.abc.tmp', finalPath: '/data/invoices/biz1/inv1.pdf' };

// Records the order in which the collaborators are called, because the whole
// point of InvoiceService.update is "render and stage first, commit the
// database second, move the file last".
function setup() {
  const calls: string[] = [];

  const existing = {
    id: 'inv1',
    businessId: 'biz1',
    clientId: 'client1',
    number: '100',
    status: InvoiceStatus.DRAFT as InvoiceStatus,
    issueDate: new Date('2026-08-01'),
    terms: 'Due end of month',
    dueDate: new Date('2026-08-31'),
    subTotal: 50,
    total: 50,
    fileReference: STAGED.finalPath,
    client: { id: 'client1', name: 'Acme', address: 'Somewhere' },
    items: [{ description: 'Old work', quantity: 1, rate: 50, amount: 50 }],
  };

  const tx = {
    invoiceItem: { deleteMany: vi.fn() },
    invoice: {
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data, items: [] })),
      delete: vi.fn(),
    },
    transaction: {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'tx1', ...data })),
      update: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    account: { findFirst: vi.fn().mockResolvedValue({ id: 'cash' }) },
    category: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn(async () => ({ id: 'cat-inv' })), update: vi.fn() },
  };
  const prisma = {
    invoice: {
      findUnique: vi.fn().mockResolvedValue(existing),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...existing, ...data, total: 50, subTotal: 50 })),
      delete: vi.fn(),
    },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => {
      calls.push('db');
      return fn(tx);
    }),
  };
  const businessService = { assertAccess: vi.fn().mockResolvedValue({ name: 'Test Co', currency: 'BDT', postingConfig: null as unknown }) };
  const clientService = { findOneForBusiness: vi.fn() };
  const pdfService = {
    render: vi.fn(async () => {
      calls.push('render');
      return Buffer.from('pdf');
    }),
  };
  const storageService = {
    remove: vi.fn(),
    stage: vi.fn(async () => {
      calls.push('stage');
      return STAGED;
    }),
    commit: vi.fn(async () => {
      calls.push('commit');
    }),
    discard: vi.fn(async () => {
      calls.push('discard');
    }),
  };

  const service = new InvoiceService(
    prisma as never,
    businessService as never,
    clientService as never,
    pdfService as never,
    storageService as never,
  );
  return { service, calls, prisma, tx, businessService, pdfService, storageService, existing };
}

const dto = { items: [{ description: 'New work', quantity: 2, rate: 30 }] };

describe('InvoiceService.update', () => {
  it('renders and stages the PDF before the database write, and moves the file last', async () => {
    const { service, calls, tx } = setup();

    const result = await service.update('user1', 'biz1', 'inv1', dto as never);

    expect(calls).toEqual(['render', 'stage', 'db', 'commit']);
    expect(tx.invoice.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ total: 60, fileReference: STAGED.finalPath }) }),
    );
    expect(result.total).toBe(60);
  });

  it('requires EDIT access to the business', async () => {
    const { service, businessService } = setup();

    await service.update('user1', 'biz1', 'inv1', dto as never);

    expect(businessService.assertAccess).toHaveBeenCalledWith('user1', 'biz1', AccessPermission.EDIT);
  });

  it('leaves the database and the old PDF untouched when rendering fails', async () => {
    const { service, prisma, pdfService, storageService } = setup();
    pdfService.render.mockRejectedValueOnce(new Error('Chromium crashed'));

    await expect(service.update('user1', 'biz1', 'inv1', dto as never)).rejects.toThrow('Chromium crashed');

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(storageService.stage).not.toHaveBeenCalled();
    expect(storageService.commit).not.toHaveBeenCalled();
  });

  it('discards the staged file and keeps the old PDF when the database rejects the update', async () => {
    const { service, calls, prisma, storageService } = setup();
    prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' }),
    );

    await expect(service.update('user1', 'biz1', 'inv1', { number: '200' } as never)).rejects.toThrow(
      ConflictException,
    );

    expect(calls).toEqual(['render', 'stage', 'discard']);
    expect(storageService.commit).not.toHaveBeenCalled();
  });

  it('restores the previous content if moving the file into place fails', async () => {
    const { service, prisma, tx, storageService } = setup();
    storageService.commit.mockRejectedValueOnce(new Error('disk full'));

    await expect(service.update('user1', 'biz1', 'inv1', dto as never)).rejects.toThrow('disk full');

    // One transaction for the new content, a second one putting the old back.
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(tx.invoice.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ number: '100', total: 50 }) }),
    );
    expect(storageService.discard).toHaveBeenCalled();
  });
});

describe('InvoiceService.update — locking and dates', () => {
  it.each([InvoiceStatus.SENT, InvoiceStatus.PAID, InvoiceStatus.OVERDUE, InvoiceStatus.CANCELLED])(
    'refuses to edit a %s invoice and leaves its PDF alone',
    async (status) => {
      const { service, existing, pdfService, storageService } = setup();
      existing.status = status;

      await expect(service.update('user1', 'biz1', 'inv1', dto as never)).rejects.toThrow(ConflictException);

      expect(pdfService.render).not.toHaveBeenCalled();
      expect(storageService.stage).not.toHaveBeenCalled();
    },
  );

  it('rejects a due date before the issue date', async () => {
    const { service } = setup();

    await expect(
      service.update('user1', 'biz1', 'inv1', { dueDate: '2026-07-01' } as never),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('InvoiceService.updateStatus', () => {
  it('allows a normal step forward', async () => {
    const { service, tx } = setup();

    await service.updateStatus('user1', 'biz1', 'inv1', InvoiceStatus.SENT);

    expect(tx.invoice.update).toHaveBeenCalledWith({ where: { id: 'inv1' }, data: { status: InvoiceStatus.SENT, paidAt: null } });
  });

  it.each([
    [InvoiceStatus.DRAFT, InvoiceStatus.PAID],
    [InvoiceStatus.CANCELLED, InvoiceStatus.PAID],
    [InvoiceStatus.CANCELLED, InvoiceStatus.DRAFT],
    [InvoiceStatus.PAID, InvoiceStatus.CANCELLED],
  ])('rejects %s -> %s', async (from, to) => {
    const { service, existing, tx } = setup();
    existing.status = from;

    await expect(service.updateStatus('user1', 'biz1', 'inv1', to)).rejects.toThrow(ConflictException);

    expect(tx.invoice.update).not.toHaveBeenCalled();
  });

  it('lets a paid invoice go back to sent to undo a mis-click', async () => {
    const { service, existing } = setup();
    existing.status = InvoiceStatus.PAID;

    await expect(service.updateStatus('user1', 'biz1', 'inv1', InvoiceStatus.SENT)).resolves.toBeDefined();
  });
});

describe('InvoiceService.remove', () => {
  it.each([InvoiceStatus.DRAFT, InvoiceStatus.CANCELLED])('deletes a %s invoice and its file', async (status) => {
    const { service, existing, tx, storageService } = setup();
    existing.status = status;

    await service.remove('user1', 'biz1', 'inv1');

    expect(storageService.remove).toHaveBeenCalledWith(STAGED.finalPath);
    expect(tx.invoice.delete).toHaveBeenCalledWith({ where: { id: 'inv1' } });
    expect(tx.transaction.deleteMany).toHaveBeenCalledWith({ where: { invoiceId: 'inv1' } });
  });

  it.each([InvoiceStatus.SENT, InvoiceStatus.PAID, InvoiceStatus.OVERDUE])(
    'refuses to delete a %s invoice',
    async (status) => {
      const { service, existing, tx, storageService } = setup();
      existing.status = status;

      await expect(service.remove('user1', 'biz1', 'inv1')).rejects.toThrow(ConflictException);

      expect(storageService.remove).not.toHaveBeenCalled();
      expect(tx.invoice.delete).not.toHaveBeenCalled();
    },
  );
});


describe('InvoiceService.updateStatus: paidAt and the Cash book entry', () => {
  const ON = { orders: { on: true, when: ['DELIVERED'] }, costs: { on: true }, invoices: { on: true, when: ['PAID'] } };

  it('stamps paidAt when an invoice becomes PAID and clears it when it leaves PAID', async () => {
    const { service, existing, tx } = setup();
    existing.status = InvoiceStatus.OVERDUE;
    await service.updateStatus('user1', 'biz1', 'inv1', InvoiceStatus.PAID);
    const paid = tx.invoice.update.mock.calls[0][0].data as { status: string; paidAt: Date };
    expect(paid.status).toBe(InvoiceStatus.PAID);
    expect(paid.paidAt).toBeInstanceOf(Date);

    existing.status = InvoiceStatus.PAID;
    await service.updateStatus('user1', 'biz1', 'inv1', InvoiceStatus.SENT);
    expect(tx.invoice.update.mock.calls[1][0].data).toEqual({ status: InvoiceStatus.SENT, paidAt: null });
  });

  it('posts nothing while invoices are off (the default), even when paid', async () => {
    const { service, existing, tx } = setup();
    existing.status = InvoiceStatus.SENT;
    await service.updateStatus('user1', 'biz1', 'inv1', InvoiceStatus.PAID);
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });

  it('a paid invoice posts one money-in entry when invoices are on, dated the day it was paid', async () => {
    const { service, existing, tx, businessService } = setup();
    businessService.assertAccess.mockResolvedValue({ name: 'Test Co', postingConfig: ON });
    existing.status = InvoiceStatus.SENT;
    await service.updateStatus('user1', 'biz1', 'inv1', InvoiceStatus.PAID);
    expect(tx.transaction.create).toHaveBeenCalledTimes(1);
    const data = tx.transaction.create.mock.calls[0][0].data as Record<string, any>;
    expect(data).toMatchObject({ businessId: 'biz1', accountId: 'cash', invoiceId: 'inv1', memo: 'Invoice 100 · Acme', counterparty: 'Acme' });
    expect(data.lines.create).toMatchObject({ amount: 50, categoryId: 'cat-inv' });
    expect(data.date.toISOString().slice(0, 10)).toBe(new Date().toISOString().slice(0, 10));
    expect(tx.category.create).toHaveBeenCalledWith({ data: expect.objectContaining({ name: 'Invoices (auto)', systemKey: 'INVOICES' }) });
  });

  it('stepping back to sent takes the entry away again', async () => {
    const { service, existing, tx, businessService } = setup();
    businessService.assertAccess.mockResolvedValue({ name: 'Test Co', postingConfig: ON });
    existing.status = InvoiceStatus.PAID;
    tx.transaction.findUnique.mockResolvedValue({ id: 'tx1', lines: [{ id: 'l1' }] });
    await service.updateStatus('user1', 'biz1', 'inv1', InvoiceStatus.SENT);
    expect(tx.transaction.delete).toHaveBeenCalledWith({ where: { id: 'tx1' } });
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });

  it('the status words the business chose decide: sent posts when sent is chosen', async () => {
    const { service, existing, tx, businessService } = setup();
    businessService.assertAccess.mockResolvedValue({ name: 'Test Co', postingConfig: { ...ON, invoices: { on: true, when: ['SENT', 'PAID'] } } });
    existing.status = InvoiceStatus.DRAFT;
    await service.updateStatus('user1', 'biz1', 'inv1', InvoiceStatus.SENT);
    const data = tx.transaction.create.mock.calls[0][0].data as Record<string, any>;
    expect(data.date).toEqual(existing.issueDate);
  });

  it('a cancelled invoice never posts', async () => {
    const { service, existing, tx, businessService } = setup();
    businessService.assertAccess.mockResolvedValue({ name: 'Test Co', postingConfig: ON });
    existing.status = InvoiceStatus.SENT;
    await service.updateStatus('user1', 'biz1', 'inv1', InvoiceStatus.CANCELLED);
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });
});

describe('InvoiceService.resyncEntries', () => {
  function db(invoices: Record<string, unknown>[]) {
    return {
      invoice: { findMany: vi.fn().mockResolvedValue(invoices) },
      transaction: {
        deleteMany: vi.fn(),
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'new', ...data })),
      },
      account: { findFirst: vi.fn().mockResolvedValue({ id: 'cash' }) },
      category: { findFirst: vi.fn().mockResolvedValue({ id: 'cat-inv', systemKey: 'INVOICES' }), create: vi.fn(), update: vi.fn() },
    };
  }
  const inv = (id: string, status: InvoiceStatus, posted: boolean) => ({
    id,
    number: id,
    status,
    total: 100,
    issueDate: new Date('2026-08-01'),
    paidAt: new Date('2026-08-05'),
    client: { name: 'Acme' },
    transaction: posted ? { id: `t-${id}` } : null,
  });
  const config = (on: boolean) => ({ orders: { on: true, when: ['DELIVERED'] }, costs: { on: true }, invoices: { on, when: ['PAID'] } });

  it('adds what newly posts and removes what no longer should, touching nothing else', async () => {
    const { service } = setup();
    const database = db([inv('a', InvoiceStatus.PAID, false), inv('b', InvoiceStatus.PAID, true), inv('c', InvoiceStatus.SENT, true), inv('d', InvoiceStatus.DRAFT, false)]);
    const result = await service.resyncEntries(database as never, 'biz1', config(true) as never);
    expect(result).toEqual({ posted: 1, removed: 1 });
    expect(database.transaction.deleteMany).toHaveBeenCalledWith({ where: { invoiceId: { in: ['c'] } } });
    expect(database.transaction.create).toHaveBeenCalledTimes(1);
    expect((database.transaction.create.mock.calls[0][0].data as { invoiceId: string }).invoiceId).toBe('a');
  });

  it('switching invoices off removes every posted one', async () => {
    const { service } = setup();
    const database = db([inv('a', InvoiceStatus.PAID, true), inv('b', InvoiceStatus.PAID, true)]);
    const result = await service.resyncEntries(database as never, 'biz1', config(false) as never);
    expect(result).toEqual({ posted: 0, removed: 2 });
    expect(database.transaction.create).not.toHaveBeenCalled();
  });
});
