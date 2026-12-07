import { createHash } from 'node:crypto';
import { BadRequestException, CallHandler, ExecutionContext, HttpException, Injectable, NestInterceptor, StreamableFile } from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants.js';
import { Prisma } from '../generated/prisma/client.js';
import type { Request, Response } from 'express';
import { catchError, from, mergeMap, Observable, of, throwError } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service.js';

// A request that carries `Idempotency-Key` is done at most once per person: the first answer is kept for a day and
// replayed for a repeat of the same request (a phone that lost its connection mid-save sends it again). Only
// creates (POST) of a signed-in person; file uploads are left out (their body is not read yet here, and sending
// the same file again just replaces it).
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
// a first request that never finished (the process died) stops blocking its retries after this long
export const IDEMPOTENCY_STALE_MS = 60_000;
const KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,100}$/;

function fingerprintOf(req: Request): string {
  const path = (req.originalUrl ?? req.url).replace(/^\/v1(?=\/|$)/, '');
  return createHash('sha256').update(`${req.method} ${path}\n${JSON.stringify(req.body ?? {})}`).digest('hex');
}

const SECRET_KEYS = new Set(['bankAccountNumber', 'bankRoutingNumber', 'bankSwiftCode']);
export function withoutSecrets(key: string, value: unknown): unknown {
  return SECRET_KEYS.has(key) ? null : value;
}

// Only plain JSON answers are kept; a file or a stream is not.
function storable(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'object' && !Buffer.isBuffer(value) && !(value instanceof StreamableFile));
}

type Start = { kind: 'run'; id: string } | { kind: 'replay'; statusCode: number; response: unknown };

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request & { user?: { id: string } }>();
    const res = context.switchToHttp().getResponse<Response>();
    const header = req.headers['idempotency-key'];
    if (req.method !== 'POST' || header === undefined || !req.user?.id) return next.handle();
    if (String(req.headers['content-type'] ?? '').startsWith('multipart/')) return next.handle();
    if (typeof header !== 'string' || !KEY_PATTERN.test(header)) {
      throw new BadRequestException({ code: 'idempotency_key_invalid', message: 'Idempotency-Key must be 8 to 100 letters, digits or - _ . :' });
    }
    const userId = req.user.id;
    const handlerStatus = Reflect.getMetadata(HTTP_CODE_METADATA, context.getHandler()) as number | undefined;

    return from(this.start(userId, header, fingerprintOf(req))).pipe(
      mergeMap((start) => {
        if (start.kind === 'replay') {
          res.setHeader('Idempotent-Replay', 'true');
          res.status(start.statusCode);
          return of(start.response);
        }
        return next.handle().pipe(
          mergeMap((value) => from(this.finish(start.id, handlerStatus ?? 201, value)).pipe(mergeMap(() => of(value)))),
          catchError((error) =>
            // a refused or failed request leaves nothing behind: the retry runs again
            from(this.prisma.idempotencyKey.deleteMany({ where: { id: start.id } }).catch(() => undefined)).pipe(mergeMap(() => throwError(() => error))),
          ),
        );
      }),
    );
  }

  private async start(userId: string, key: string, fingerprint: string): Promise<Start> {
    if (Math.random() < 0.01) {
      await this.prisma.idempotencyKey.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - IDEMPOTENCY_TTL_MS) } } }).catch(() => undefined);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const row = await this.prisma.idempotencyKey.create({ data: { userId, key, fingerprint, state: 'PENDING' } });
        return { kind: 'run', id: row.id };
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      }
      const existing = await this.prisma.idempotencyKey.findUnique({ where: { userId_key: { userId, key } } });
      if (!existing) continue;
      const age = Date.now() - existing.createdAt.getTime();
      if (age > IDEMPOTENCY_TTL_MS || (existing.state === 'PENDING' && age > IDEMPOTENCY_STALE_MS)) {
        await this.prisma.idempotencyKey.deleteMany({ where: { id: existing.id } });
        continue;
      }
      if (existing.fingerprint !== fingerprint) {
        throw new HttpException({ code: 'idempotency_key_reused', message: 'This Idempotency-Key was already used for a different request.' }, 422);
      }
      if (existing.state === 'DONE') {
        return { kind: 'replay', statusCode: existing.statusCode ?? 201, response: existing.response ?? undefined };
      }
      throw new HttpException({ code: 'idempotency_in_progress', message: 'The same request is still being processed. Try again in a moment.' }, 409);
    }
    throw new HttpException({ code: 'idempotency_in_progress', message: 'The same request is still being processed. Try again in a moment.' }, 409);
  }

  private async finish(id: string, statusCode: number, value: unknown): Promise<void> {
    if (!storable(value)) {
      await this.prisma.idempotencyKey.deleteMany({ where: { id } });
      return;
    }
    // The kept answer sits in the database for a day, outside the encryption of the business row: the bank numbers a
    // business create/update answer carries must not be copied there in clear text (a replay shows them as null).
    const response = value === undefined || value === null ? Prisma.DbNull : (JSON.parse(JSON.stringify(value, withoutSecrets)) as Prisma.InputJsonValue);
    await this.prisma.idempotencyKey.update({ where: { id }, data: { state: 'DONE', statusCode, response } });
  }
}
