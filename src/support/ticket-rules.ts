import type { TicketStatus } from '../generated/prisma/client.js';

// The rules of a ticket's life, kept apart from the database so every one of them is a plain test.

/** Plain text only: no NUL or other control characters (line breaks and tabs stay), trimmed. */
export function cleanText(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\r\n/g, '\n').trim();
}

export const MAX_TICKETS_PER_HOUR = 5;
export const MAX_OPEN_TICKETS = 10;

/** A closed ticket takes no more replies; the person opens a new one. */
export const canUserReply = (status: TicketStatus): boolean => status !== 'CLOSED';

/** A reply from the person puts the ticket back in front of staff (assigned = still being worked on by someone). */
export function statusAfterUserReply(status: TicketStatus, assigned: boolean): TicketStatus {
  if (status === 'CLOSED') return status;
  return assigned ? 'IN_PROGRESS' : 'OPEN';
}

/** A public staff reply waits for the person, unless staff already chose another state for it. */
export function statusAfterStaffReply(status: TicketStatus): TicketStatus {
  return status === 'OPEN' || status === 'IN_PROGRESS' ? 'WAITING_USER' : status;
}

/** Statuses that count as "still needing attention" for the person's own limit of open tickets. */
export const ACTIVE_STATUSES: TicketStatus[] = ['OPEN', 'IN_PROGRESS', 'WAITING_USER'];

/** What a push notification may say: short, and never the message itself. */
export function pushText(kind: 'reply' | 'new' | 'message' | 'resolved', number: number): { title: string; body: string } {
  const ref = `T-${String(number).padStart(4, '0')}`;
  if (kind === 'reply') return { title: 'New reply from support', body: `Ticket ${ref} has a new reply.` };
  if (kind === 'resolved') return { title: 'Your ticket was resolved', body: `Ticket ${ref} was marked resolved.` };
  if (kind === 'message') return { title: 'Support ticket', body: `Ticket ${ref} has a new message.` };
  return { title: 'Support ticket', body: `Ticket ${ref} needs attention.` };
}
