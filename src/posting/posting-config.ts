import { BadRequestException } from '@nestjs/common';
import { InvoiceStatus } from '../generated/prisma/client.js';

// What the Invoices page posts to the Cash book. Stored as JSON on the business and validated here,
// strictly: only the known switch and only known status words are accepted, so a hand-made request
// cannot invent a rule. (Other tables post through their own "Posts to Cash book" rules.)
//
//   invoices: a row posts while its status is in `when` (never DRAFT / CANCELLED)
//
// Older businesses may still have `orders` / `costs` parts saved; they are ignored when reading.
// The web app mirrors the shape and the defaults (finance-books-web/src/lib/posting-config.ts).
export interface PostingConfig {
  invoices: { on: boolean; when: InvoiceStatus[] };
}

// A draft invoice is not issued yet and a cancelled one is withdrawn.
export const POSTABLE_INVOICE_STATUSES: readonly InvoiceStatus[] = [InvoiceStatus.SENT, InvoiceStatus.OVERDUE, InvoiceStatus.PAID];

export const DEFAULT_POSTING_CONFIG: PostingConfig = {
  invoices: { on: false, when: [InvoiceStatus.PAID] },
};

function clone(config: PostingConfig): PostingConfig {
  return { invoices: { ...config.invoices, when: [...config.invoices.when] } };
}

// The saved config, or the defaults for a business that never set one. Lenient: a stored value that
// is not valid reads as the defaults rather than breaking posting.
export function readPostingConfig(raw: unknown): PostingConfig {
  if (raw === null || raw === undefined) return clone(DEFAULT_POSTING_CONFIG);
  try {
    // an older value has orders and costs next to invoices: only invoices is kept
    if (isRecord(raw) && isRecord(raw.invoices)) return validatePostingConfig({ invoices: raw.invoices });
    return clone(DEFAULT_POSTING_CONFIG);
  } catch {
    return clone(DEFAULT_POSTING_CONFIG);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, allowed: string[], where: string) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new BadRequestException(`${where} has an unknown setting \u201c${key}\u201d`);
  }
}

// Strict check for what a client sends. Returns the clean, complete config.
export function validatePostingConfig(input: unknown): PostingConfig {
  if (!isRecord(input)) throw new BadRequestException('The posting settings must be an object');
  onlyKeys(input, ['invoices'], 'The posting settings');
  const { invoices } = input;
  if (!isRecord(invoices)) throw new BadRequestException('The posting settings need invoices');
  onlyKeys(invoices, ['on', 'when'], 'invoices');
  if (typeof invoices.on !== 'boolean') throw new BadRequestException('invoices.on must be true or false');
  const list = invoices.when;
  if (!Array.isArray(list)) throw new BadRequestException('invoices.when must be a list of statuses');
  const when: InvoiceStatus[] = [];
  for (const status of list) {
    if (typeof status !== 'string' || !(POSTABLE_INVOICE_STATUSES as readonly string[]).includes(status)) {
      throw new BadRequestException(`invoices.when: \u201c${String(status)}\u201d cannot post (only sent, overdue and paid invoices can)`);
    }
    if (!when.includes(status as InvoiceStatus)) when.push(status as InvoiceStatus);
  }
  if (invoices.on && when.length === 0) throw new BadRequestException('Choose at least one invoice status to post, or turn invoices off');
  return { invoices: { on: invoices.on, when } };
}

export function invoicePosts(config: PostingConfig, status: InvoiceStatus): boolean {
  return config.invoices.on && config.invoices.when.includes(status);
}
