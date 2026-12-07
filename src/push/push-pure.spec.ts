import { describe, expect, it } from 'vitest';
import { chunk, deadTokens, groupOverdue, isPushToken, overdueMessage, sharedMessage, startOfUtcDay } from './push-pure.js';

describe('isPushToken', () => {
  it('accepts an Expo push token and nothing else', () => {
    expect(isPushToken('ExponentPushToken[abcDEF123_-xyz]')).toBe(true);
    expect(isPushToken('ExpoPushToken[abcDEF123_-xyz]')).toBe(true);
    for (const bad of ['', 'abc', 'ExponentPushToken[]', 'ExponentPushToken[short]', 'https://evil.example', 42, null, 'ExponentPushToken[abc def 12345]']) expect(isPushToken(bad)).toBe(false);
  });
});

describe('chunk', () => {
  it('splits into batches of the given size', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 100)).toEqual([]);
  });
});

describe('messages', () => {
  it('says one invoice or many, and where a tap goes', () => {
    expect(overdueMessage(1, 'Linen Shop')).toEqual({ title: 'An invoice is overdue', body: 'Linen Shop: one invoice has passed the due date and is not paid yet.', href: '/invoices' });
    expect(overdueMessage(3, 'Shop')).toMatchObject({ title: '3 invoices are overdue', body: 'Shop: 3 invoices have passed the due date and are not paid yet.' });
  });

  it('says what was shared and what the person may do', () => {
    expect(sharedMessage({ ownerName: 'Dana', businessName: 'Shop', tableName: null, canEdit: false })).toEqual({ title: 'Dana shared a business with you', body: 'You can look at Shop.', href: '/business/switch' });
    expect(sharedMessage({ ownerName: 'Dana', businessName: 'Shop', tableName: 'Orders', canEdit: true })).toMatchObject({ title: 'Dana shared a table with you', body: 'You can look at and change the table “Orders” in Shop.' });
  });
});

describe('deadTokens', () => {
  it('names the tokens the push service says are gone, and keeps the rest', () => {
    const messages = [{ to: 'a' }, { to: 'b' }, { to: 'c' }];
    const tickets = [{ status: 'ok' as const }, { status: 'error' as const, details: { error: 'DeviceNotRegistered' } }, { status: 'error' as const, details: { error: 'MessageRateExceeded' } }];
    expect(deadTokens(messages, tickets)).toEqual(['b']);
  });
});

describe('groupOverdue', () => {
  it('makes one message per owner and business', () => {
    const list = [
      { id: 'i1', businessId: 'b1', businessName: 'A', ownerId: 'u1' },
      { id: 'i2', businessId: 'b1', businessName: 'A', ownerId: 'u1' },
      { id: 'i3', businessId: 'b2', businessName: 'B', ownerId: 'u1' },
    ];
    expect(groupOverdue(list)).toEqual([
      { ownerId: 'u1', businessId: 'b1', businessName: 'A', invoiceIds: ['i1', 'i2'] },
      { ownerId: 'u1', businessId: 'b2', businessName: 'B', invoiceIds: ['i3'] },
    ]);
  });
});

describe('startOfUtcDay', () => {
  it('is midnight UTC of that day', () => {
    expect(startOfUtcDay(new Date('2026-10-26T23:59:59Z')).toISOString()).toBe('2026-10-26T00:00:00.000Z');
  });
});
