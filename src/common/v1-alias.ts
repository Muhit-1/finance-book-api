import type { NextFunction, Request, Response } from 'express';

// `/v1/...` is the stable address for native clients; it is the same API as the un-prefixed paths the web app
// uses. The prefix is stripped before routing, so there is one set of routes and nothing can drift.
export function v1Alias(req: Request, _res: Response, next: NextFunction) {
  if (req.url === '/v1' || req.url.startsWith('/v1/') || req.url.startsWith('/v1?')) {
    const rest = req.url.slice(3);
    req.url = rest.startsWith('/') ? rest : `/${rest}`;
  }
  next();
}
