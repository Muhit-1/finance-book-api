import { CallHandler, ExecutionContext, HttpException } from '@nestjs/common';
import { lastValueFrom, Observable, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client.js';
import { IDEMPOTENCY_STALE_MS, IdempotencyInterceptor } from './idempotency.interceptor.js';

interface Row {
  id: string;
  userId: string;
  key: string;
  fingerprint: string;
  state: string;
  statusCode: number | null;
  response: unknown;
  createdAt: Date;
}

// a tiny in-memory stand-in for the one table the interceptor uses
function fakePrisma() {
  const rows: Row[] = [];
  let n = 0;
  const idempotencyKey = {
    create: vi.fn(async ({ data }: { data: Pick<Row, 'userId' | 'key' | 'fingerprint' | 'state'> }) => {
      if (rows.some((r) => r.userId === data.userId && r.key === data.key)) {
        throw new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'test' });
      }
      const row: Row = { id: `i${++n}`, ...data, statusCode: null, response: null, createdAt: new Date() };
      rows.push(row);
      return row;
    }),
    findUnique: vi.fn(async ({ where }: { where: { userId_key: { userId: string; key: string } } }) => rows.find((r) => r.userId === where.userId_key.userId && r.key === where.userId_key.key) ?? null),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => Object.assign(rows.find((r) => r.id === where.id)!, data)),
    deleteMany: vi.fn(async ({ where }: { where: { id?: string } }) => {
      if (where.id) {
        const at = rows.findIndex((r) => r.id === where.id);
        if (at >= 0) rows.splice(at, 1);
      }
      return { count: 0 };
    }),
  };
  return { rows, prisma: { idempotencyKey } as never };
}

function context(opts: { key?: string; body?: unknown; user?: boolean; method?: string; contentType?: string }) {
  const headers: Record<string, string> = {};
  if (opts.key !== undefined) headers['idempotency-key'] = opts.key;
  if (opts.contentType) headers['content-type'] = opts.contentType;
  const res = { setHeader: vi.fn(), status: vi.fn() };
  const req = { method: opts.method ?? 'POST', headers, originalUrl: '/v1/businesses/b1/transactions', body: opts.body ?? { amount: 5 }, user: opts.user === false ? undefined : { id: 'u1' } };
  const ctx = { getType: () => 'http', switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }), getHandler: () => function handler() {} } as unknown as ExecutionContext;
  return { ctx, res };
}

const handler = (value: unknown): CallHandler => ({ handle: () => of(value) });

describe('IdempotencyInterceptor', () => {
  it('lets a request without a key, a get, a stranger and a file upload straight through', async () => {
    const { prisma, rows } = fakePrisma();
    const interceptor = new IdempotencyInterceptor(prisma);
    for (const c of [context({}), context({ key: 'abcdefgh1', method: 'GET' }), context({ key: 'abcdefgh1', user: false }), context({ key: 'abcdefgh1', contentType: 'multipart/form-data; boundary=x' })]) {
      expect(await lastValueFrom(interceptor.intercept(c.ctx, handler('ok')))).toBe('ok');
    }
    expect(rows).toHaveLength(0);
  });

  it('refuses a key that is not plain', () => {
    const { prisma } = fakePrisma();
    expect(() => new IdempotencyInterceptor(prisma).intercept(context({ key: 'short' }).ctx, handler(1))).toThrow(/Idempotency-Key/);
    expect(() => new IdempotencyInterceptor(prisma).intercept(context({ key: 'has space in it!' }).ctx, handler(1))).toThrow(/Idempotency-Key/);
  });

  it('runs the first request once and replays its answer for a repeat', async () => {
    const { prisma, rows } = fakePrisma();
    const interceptor = new IdempotencyInterceptor(prisma);
    const run = vi.fn().mockReturnValue(of({ id: 't1', amount: 5 }));
    expect(await lastValueFrom(interceptor.intercept(context({ key: 'key-0001-a' }).ctx, { handle: run }))).toEqual({ id: 't1', amount: 5 });
    const again = context({ key: 'key-0001-a' });
    expect(await lastValueFrom(interceptor.intercept(again.ctx, { handle: run }))).toEqual({ id: 't1', amount: 5 });
    expect(run).toHaveBeenCalledTimes(1);
    expect(again.res.setHeader).toHaveBeenCalledWith('Idempotent-Replay', 'true');
    expect(again.res.status).toHaveBeenCalledWith(201);
    expect(rows).toHaveLength(1);
  });

  it('does not keep bank numbers in the stored answer', async () => {
    const { prisma, rows } = fakePrisma();
    const interceptor = new IdempotencyInterceptor(prisma);
    const answer = { id: 'b1', name: 'Shop', bankAccountNumber: '123456789', nested: { bankSwiftCode: 'ABCDBDDH', bankRoutingNumber: '0011' } };
    await lastValueFrom(interceptor.intercept(context({ key: 'key-0009-a' }).ctx, handler(answer)));
    expect(JSON.stringify(rows)).not.toContain('123456789');
    expect(JSON.stringify(rows)).not.toContain('ABCDBDDH');
    expect(JSON.stringify(rows)).not.toContain('0011');
    expect(JSON.stringify(rows)).toContain('Shop');
  });

  it('refuses the same key for a different request', async () => {
    const { prisma } = fakePrisma();
    const interceptor = new IdempotencyInterceptor(prisma);
    await lastValueFrom(interceptor.intercept(context({ key: 'key-0002-a' }).ctx, handler({ ok: 1 })));
    await expect(lastValueFrom(interceptor.intercept(context({ key: 'key-0002-a', body: { amount: 6 } }).ctx, handler({ ok: 2 })))).rejects.toMatchObject({ status: 422 });
  });

  it('answers 409 while the first request is still running, and lets a stale one be retried', async () => {
    const { prisma, rows } = fakePrisma();
    const interceptor = new IdempotencyInterceptor(prisma);
    let release: () => void = () => undefined;
    const slow: CallHandler = {
      handle: () =>
        new Observable<unknown>((subscriber) => {
          release = () => {
            subscriber.next({ late: true });
            subscriber.complete();
          };
        }),
    };
    const first = lastValueFrom(interceptor.intercept(context({ key: 'key-0003-a' }).ctx, slow));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await expect(lastValueFrom(interceptor.intercept(context({ key: 'key-0003-a' }).ctx, handler('x')))).rejects.toMatchObject({ status: 409 });
    release();
    expect(await first).toEqual({ late: true });
    rows[0].state = 'PENDING';
    rows[0].createdAt = new Date(Date.now() - IDEMPOTENCY_STALE_MS - 1000);
    expect(await lastValueFrom(interceptor.intercept(context({ key: 'key-0003-a' }).ctx, handler('retry')))).toBe('retry');
  });

  it('forgets the key when the request fails, so the retry runs again', async () => {
    const { prisma, rows } = fakePrisma();
    const interceptor = new IdempotencyInterceptor(prisma);
    const failing: CallHandler = { handle: () => throwError(() => new HttpException('The books are closed', 409)) };
    await expect(lastValueFrom(interceptor.intercept(context({ key: 'key-0004-a' }).ctx, failing))).rejects.toMatchObject({ status: 409 });
    expect(rows).toHaveLength(0);
    expect(await lastValueFrom(interceptor.intercept(context({ key: 'key-0004-a' }).ctx, handler('fine')))).toBe('fine');
  });
});
