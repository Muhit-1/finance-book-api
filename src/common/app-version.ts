import type { NextFunction, Request, Response } from 'express';

// "1.4.2" -> [1, 4, 2]; anything that is not dotted numbers is not a version.
export function parseVersion(value: string | undefined): number[] | null {
  if (typeof value !== 'string' || !/^\d{1,5}(\.\d{1,5}){0,3}$/.test(value.trim())) return null;
  return value.trim().split('.').map(Number);
}

/** negative when a is older than b */
export function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

const OPEN_PATHS = /^\/(v1\/)?(meta|health)?$/;

// An old app talking to a newer API can break in ways nobody can explain. A native app sends X-Platform and
// X-App-Version; below APP_MIN_VERSION it gets 426 and the app shows "please update". The web sends neither, so
// it is never affected. A missing or unreadable version is let through (a broken header must not lock people out).
export function appVersionGate(minVersion: string | undefined) {
  const min = parseVersion(minVersion);
  return (req: Request, res: Response, next: NextFunction) => {
    if (!min || !req.headers['x-platform'] || OPEN_PATHS.test(req.path)) return next();
    const sent = parseVersion(req.headers['x-app-version'] as string | undefined);
    if (sent && compareVersions(sent, min) < 0) {
      res.status(426).json({
        statusCode: 426,
        error: 'Upgrade Required',
        code: 'app_update_required',
        message: 'Please update the app to keep using it.',
        minAppVersion: min.join('.'),
        requestId: (req as Request & { id?: string }).id,
      });
      return;
    }
    next();
  };
}
