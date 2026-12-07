import { BadRequestException, ConflictException, HttpException } from '@nestjs/common';
import { ApiExceptionFilter, codeFor } from './api-exception.filter.js';
import { appVersionGate, compareVersions, parseVersion } from './app-version.js';
import { requestId } from './request-id.js';
import { v1Alias } from './v1-alias.js';

function res() {
  const r = { statusCode: 200, body: undefined as unknown, headers: {} as Record<string, string> } as {
    statusCode: number;
    body: unknown;
    headers: Record<string, string>;
    status: (n: number) => typeof r;
    json: (b: unknown) => typeof r;
    setHeader: (k: string, v: string) => void;
  };
  r.status = (n) => ((r.statusCode = n), r);
  r.json = (b) => ((r.body = b), r);
  r.setHeader = (k, v) => void (r.headers[k] = v);
  return r;
}

describe('the /v1 prefix', () => {
  const run = (url: string) => {
    const req = { url } as never;
    v1Alias(req, {} as never, () => undefined);
    return (req as { url: string }).url;
  };
  it('is the same API: the prefix is removed before routing', () => {
    expect(run('/v1/businesses/b1/home')).toBe('/businesses/b1/home');
    expect(run('/v1/openapi.json')).toBe('/openapi.json');
    expect(run('/v1')).toBe('/');
    expect(run('/v1?x=1')).toBe('/?x=1');
  });
  it('leaves everything else alone', () => {
    expect(run('/businesses/b1')).toBe('/businesses/b1');
    expect(run('/v10/x')).toBe('/v10/x');
    expect(run('/v1x')).toBe('/v1x');
  });
});

describe('request ids', () => {
  it('gives every request one, and keeps a sensible one the client sent', () => {
    const r = res();
    const req = { headers: {} } as { headers: Record<string, string>; id?: string };
    requestId(req as never, r as never, () => undefined);
    expect(req.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.headers['X-Request-Id']).toBe(req.id);

    const r2 = res();
    const req2 = { headers: { 'x-request-id': 'app-1234abcd' } } as { headers: Record<string, string>; id?: string };
    requestId(req2 as never, r2 as never, () => undefined);
    expect(req2.id).toBe('app-1234abcd');

    const req3 = { headers: { 'x-request-id': 'bad id with spaces\nand a newline' } } as { headers: Record<string, string>; id?: string };
    requestId(req3 as never, res() as never, () => undefined);
    expect(req3.id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('versions', () => {
  it('reads dotted numbers only', () => {
    expect(parseVersion('1.2.3')).toEqual([1, 2, 3]);
    expect(parseVersion('2')).toEqual([2]);
    expect(parseVersion('1.2.x')).toBeNull();
    expect(parseVersion('')).toBeNull();
    expect(parseVersion(undefined)).toBeNull();
  });
  it('compares them', () => {
    expect(compareVersions([1, 2, 0], [1, 10, 0])).toBeLessThan(0);
    expect(compareVersions([2], [1, 9, 9])).toBeGreaterThan(0);
    expect(compareVersions([1, 2], [1, 2, 0])).toBe(0);
  });
});

describe('the minimum app version', () => {
  const call = (min: string | undefined, headers: Record<string, string>, path = '/businesses') => {
    const r = res();
    let passed = false;
    appVersionGate(min)({ headers, path } as never, r as never, () => (passed = true));
    return { passed, r };
  };
  it('turns away an app that is too old, with a code the app understands', () => {
    const { passed, r } = call('1.2.0', { 'x-platform': 'android', 'x-app-version': '1.1.9' });
    expect(passed).toBe(false);
    expect(r.statusCode).toBe(426);
    expect(r.body).toMatchObject({ code: 'app_update_required', minAppVersion: '1.2.0' });
  });
  it('lets a current app through, and never touches the web (no platform header)', () => {
    expect(call('1.2.0', { 'x-platform': 'android', 'x-app-version': '1.2.0' }).passed).toBe(true);
    expect(call('1.2.0', {}).passed).toBe(true);
  });
  it('lets through a missing or unreadable version, and the pages an old app needs to learn it must update', () => {
    expect(call('1.2.0', { 'x-platform': 'android' }).passed).toBe(true);
    expect(call('1.2.0', { 'x-platform': 'android', 'x-app-version': 'beta' }).passed).toBe(true);
    for (const path of ['/meta', '/v1/meta', '/health']) {
      expect(call('1.2.0', { 'x-platform': 'android', 'x-app-version': '0.1.0' }, path).passed).toBe(true);
    }
  });
  it('does nothing when no minimum is set', () => {
    expect(call(undefined, { 'x-platform': 'android', 'x-app-version': '0.0.1' }).passed).toBe(true);
  });
});

describe('the error shape', () => {
  function run(exception: unknown, id: string | undefined = 'req-12345678') {
    const r = res();
    const host = { switchToHttp: () => ({ getResponse: () => r, getRequest: () => ({ id }) }) };
    new ApiExceptionFilter().catch(exception, host as never);
    return r;
  }
  it('keeps what the route said and adds a code and the request id', () => {
    const r = run(new ConflictException('This entry comes from a table. Change the row there instead.'));
    expect(r.statusCode).toBe(409);
    expect(r.body).toMatchObject({ statusCode: 409, message: 'This entry comes from a table. Change the row there instead.', code: 'conflict', requestId: 'req-12345678' });
  });
  it('keeps a list of validation messages and any extra fields (a bulk import’s rows)', () => {
    const r = run(new BadRequestException({ statusCode: 400, error: 'Bad Request', message: '2 of 5 rows have a problem.', errors: [{ index: 1 }] }));
    expect(r.body).toMatchObject({ code: 'bad_request', errors: [{ index: 1 }], message: '2 of 5 rows have a problem.' });
    expect((run(new BadRequestException(['name must be a string'])).body as { message: unknown }).message).toEqual(['name must be a string']);
  });
  it('keeps a code the route chose', () => {
    const r = run(new HttpException({ code: 'refresh_reused', message: 'Please sign in again.' }, 401));
    expect(r.body).toMatchObject({ code: 'refresh_reused', statusCode: 401, message: 'Please sign in again.' });
    expect(r.statusCode).toBe(401);
  });
  it('never shows what went wrong inside an unexpected error', () => {
    const r = run(new Error('connect ECONNREFUSED 10.0.0.5:3306 password=hunter2'));
    expect(r.statusCode).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain('hunter2');
    expect(r.body).toMatchObject({ code: 'internal_error', message: 'Something went wrong. Please try again.', requestId: 'req-12345678' });
  });
  it('answers a request the HTTP layer refused (too large, unreadable) in plain words', () => {
    const r = run(Object.assign(new Error('request entity too large at /var/app/node_modules/x'), { status: 413 }));
    expect(r.statusCode).toBe(413);
    expect(r.body).toMatchObject({ code: 'payload_too_large', message: 'That request is too large.' });
  });
  it('maps status codes to short codes', () => {
    expect([401, 403, 404, 429, 500, 418].map(codeFor)).toEqual(['unauthorized', 'forbidden', 'not_found', 'too_many_requests', 'internal_error', 'http_418']);
  });
});
