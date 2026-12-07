import { describe, expect, it } from 'vitest';
import { platformOf, truncateIp } from './ip.js';

describe('truncateIp', () => {
  it('cuts the last number of an IPv4 address', () => expect(truncateIp('203.0.113.57')).toBe('203.0.113.0'));
  it('reads an IPv4 address inside an IPv6 one', () => expect(truncateIp('::ffff:203.0.113.57')).toBe('203.0.113.0'));
  it('keeps the first three groups of an IPv6 address', () => expect(truncateIp('2001:db8:85a3:8d3:1319:8a2e:370:7348')).toBe('2001:db8:85a3::'));
  it('keeps nothing from rubbish or nothing', () => {
    expect(truncateIp('not an ip')).toBeNull();
    expect(truncateIp(undefined)).toBeNull();
    expect(truncateIp('')).toBeNull();
  });
});

describe('platformOf', () => {
  it('is the app when the native header is there, the web otherwise', () => {
    expect(platformOf('android')).toBe('app');
    expect(platformOf(undefined)).toBe('web');
    expect(platformOf('  ')).toBe('web');
  });
});
