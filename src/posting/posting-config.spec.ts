import { BadRequestException } from '@nestjs/common';
import { InvoiceStatus } from '../generated/prisma/client.js';
import { DEFAULT_POSTING_CONFIG, invoicePosts, readPostingConfig, validatePostingConfig } from './posting-config.js';

const valid = () => ({ invoices: { on: false, when: ['PAID'] } });

describe('readPostingConfig', () => {
  it('gives the defaults to a business that never set one: invoices off, posting when paid', () => {
    expect(readPostingConfig(null)).toEqual(DEFAULT_POSTING_CONFIG);
    expect(readPostingConfig(undefined)).toEqual(DEFAULT_POSTING_CONFIG);
    expect(DEFAULT_POSTING_CONFIG).toEqual(valid());
  });

  it('never hands out the shared default object', () => {
    const config = readPostingConfig(null);
    config.invoices.when.push(InvoiceStatus.SENT);
    expect(readPostingConfig(null).invoices.when).toEqual([InvoiceStatus.PAID]);
  });

  it('reads garbage in the database as the defaults instead of breaking posting', () => {
    expect(readPostingConfig('nonsense')).toEqual(DEFAULT_POSTING_CONFIG);
    expect(readPostingConfig({ invoices: 1 })).toEqual(DEFAULT_POSTING_CONFIG);
    expect(readPostingConfig({ invoices: { on: true, when: ['DRAFT'] } })).toEqual(DEFAULT_POSTING_CONFIG);
  });

  it('reads a saved config, and ignores the orders and costs parts an older business still has saved', () => {
    const saved = { invoices: { on: true, when: ['SENT', 'PAID'] } };
    expect(readPostingConfig(saved)).toEqual(saved);
    expect(readPostingConfig({ orders: { on: true, when: ['DELIVERED'] }, costs: { on: true }, ...saved })).toEqual(saved);
  });
});

describe('validatePostingConfig', () => {
  it('accepts a complete, valid config and returns it clean (de-duplicated)', () => {
    expect(validatePostingConfig(valid())).toEqual(valid());
    expect(validatePostingConfig({ invoices: { on: true, when: ['PAID', 'PAID', 'SENT'] } }).invoices.when).toEqual(['PAID', 'SENT']);
  });

  it.each([
    ['not an object', 'x'],
    ['an array', []],
    ['null', null],
    ['a missing part', {}],
    ['an unknown part', { ...valid(), orders: { on: true, when: ['DELIVERED'] } }],
    ['an unknown setting', { invoices: { on: true, when: ['PAID'], extra: 1 } }],
    ['an "on" that is not a boolean', { invoices: { on: 'yes', when: ['PAID'] } }],
    ['when that is not a list', { invoices: { on: true, when: 'PAID' } }],
    ['an unknown status', { invoices: { on: true, when: ['PENDING'] } }],
    ['a lower-case status', { invoices: { on: true, when: ['paid'] } }],
    ['a non-string status', { invoices: { on: true, when: [1] } }],
  ])('refuses %s', (_name, input) => {
    expect(() => validatePostingConfig(input)).toThrow(BadRequestException);
  });

  it('a draft or cancelled invoice cannot post', () => {
    for (const status of ['DRAFT', 'CANCELLED']) {
      expect(() => validatePostingConfig({ invoices: { on: true, when: [status] } })).toThrow(/only sent, overdue and paid/);
    }
  });

  it('a switched-on config needs a status to post on; a switched-off one may have none', () => {
    expect(() => validatePostingConfig({ invoices: { on: true, when: [] } })).toThrow(/at least one invoice status/);
    expect(validatePostingConfig({ invoices: { on: false, when: [] } }).invoices).toEqual({ on: false, when: [] });
  });
});

describe('what posts', () => {
  it('an invoice posts only when invoices are on and its status is chosen', () => {
    const off = readPostingConfig(null);
    expect(invoicePosts(off, InvoiceStatus.PAID)).toBe(false);
    const on = validatePostingConfig({ invoices: { on: true, when: ['PAID'] } });
    expect(invoicePosts(on, InvoiceStatus.PAID)).toBe(true);
    expect(invoicePosts(on, InvoiceStatus.SENT)).toBe(false);
    expect(invoicePosts(on, InvoiceStatus.CANCELLED)).toBe(false);
  });
});
