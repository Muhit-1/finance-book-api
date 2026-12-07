import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

// Every response carries X-Request-Id, and every error body carries the same id (`requestId`), so a person can
// quote it and a log line can be found. A client may send its own (letters, digits, - and _, up to 64).
const SAFE = /^[A-Za-z0-9_-]{8,64}$/;

export type RequestWithId = Request & { id?: string };

export function requestId(req: RequestWithId, res: Response, next: NextFunction) {
  const given = req.headers['x-request-id'];
  const id = typeof given === 'string' && SAFE.test(given) ? given : randomUUID();
  req.id = id;
  res.setHeader('X-Request-Id', id);
  next();
}
