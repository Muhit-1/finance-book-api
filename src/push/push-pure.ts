// The parts of notifications that need no network: which tokens are real, what the messages say, how they are
// grouped for the push service, and what to do with its answers.

/** Expo push tokens look like ExponentPushToken[xxxxxxxx] (or ExpoPushToken[...]). Anything else is refused. */
export const EXPO_TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,120}\]$/;

export const isPushToken = (value: unknown): value is string => typeof value === 'string' && EXPO_TOKEN.test(value);

/** The push service takes at most 100 messages in one request. */
export const PUSH_BATCH = 100;

export interface PushMessage {
  to: string;
  title: string;
  body: string;
  /** what the app does when the notification is tapped: { href: '/invoices' } */
  data?: Record<string, string>;
  sound?: 'default';
  channelId?: string;
}

export function chunk<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

// ---------- what the messages say ----------

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export function overdueMessage(count: number, businessName: string): { title: string; body: string; href: string } {
  return {
    title: plural(count, 'An invoice is overdue', `${count} invoices are overdue`),
    body: `${businessName}: ${plural(count, 'one invoice has', `${count} invoices have`)} passed the due date and ${plural(count, 'is', 'are')} not paid yet.`,
    href: '/invoices',
  };
}

export function sharedMessage(opts: { ownerName: string; businessName: string; tableName: string | null; canEdit: boolean }): { title: string; body: string; href: string } {
  const what = opts.tableName ? `the table “${opts.tableName}” in ${opts.businessName}` : opts.businessName;
  return {
    title: `${opts.ownerName} shared ${opts.tableName ? 'a table' : 'a business'} with you`,
    body: `You can ${opts.canEdit ? 'look at and change' : 'look at'} ${what}.`,
    href: '/business/switch',
  };
}

// ---------- the push service's answers ----------

export interface PushTicket {
  status: 'ok' | 'error';
  id?: string;
  message?: string;
  details?: { error?: string };
}

/** The tokens the push service says no longer exist (the app was removed), to be forgotten. */
export function deadTokens(messages: Pick<PushMessage, 'to'>[], tickets: PushTicket[]): string[] {
  const dead: string[] = [];
  tickets.forEach((ticket, i) => {
    if (ticket.status === 'error' && ticket.details?.error === 'DeviceNotRegistered' && messages[i]) dead.push(messages[i].to);
  });
  return dead;
}

// ---------- overdue invoices ----------

export interface OverdueInvoice {
  id: string;
  businessId: string;
  businessName: string;
  ownerId: string;
}

/** One message per owner and business, however many invoices became overdue. */
export function groupOverdue(invoices: OverdueInvoice[]): { ownerId: string; businessId: string; businessName: string; invoiceIds: string[] }[] {
  const groups = new Map<string, { ownerId: string; businessId: string; businessName: string; invoiceIds: string[] }>();
  for (const inv of invoices) {
    const key = `${inv.ownerId}|${inv.businessId}`;
    const g = groups.get(key) ?? { ownerId: inv.ownerId, businessId: inv.businessId, businessName: inv.businessName, invoiceIds: [] };
    g.invoiceIds.push(inv.id);
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** the start of today in UTC: an invoice is overdue once its due day is before it (due dates are UTC days) */
export function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
