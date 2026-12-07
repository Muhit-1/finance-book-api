import { JwtService } from '@nestjs/jwt';
import { describe, expect, it } from 'vitest';
import { AuthService } from './auth.service.js';

const jwt = new JwtService({ secret: 'a'.repeat(40), signOptions: { algorithm: 'HS256', expiresIn: '1d' } });
const service = new AuthService({} as never, jwt, {} as never);
const decode = (token: string) => jwt.decode<{ sub: string; cl: string; iat: number; exp: number }>(token);
const hours = (t: { iat: number; exp: number }) => (t.exp - t.iat) / 3600;

describe('access tokens say where they were issued, and staff tokens are shorter', () => {
  const person = { id: 'u1', email: 'pat@example.com' };

  it('marks a web token and keeps its normal one-day life for a plain user', () => {
    const t = decode(service.issueAccessToken({ ...person, role: 'USER' }));
    expect(t.cl).toBe('web');
    expect(hours(t)).toBe(24);
  });

  it('gives an admin or super admin on the web 8 hours', () => {
    expect(hours(decode(service.issueAccessToken({ ...person, role: 'ADMIN' })))).toBe(8);
    expect(hours(decode(service.issueAccessToken({ ...person, role: 'SUPER_ADMIN' })))).toBe(8);
  });

  it('marks an app token, and keeps the short life the phone asked for, whoever the person is', () => {
    const t = decode(service.issueAccessToken({ ...person, role: 'SUPER_ADMIN' }, '15m', 'app'));
    expect(t.cl).toBe('app');
    expect(t.exp - t.iat).toBe(15 * 60);
  });
});
