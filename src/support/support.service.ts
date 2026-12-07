import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type TicketPriority, type TicketStatus } from '../generated/prisma/client.js';
import { ActivityService } from '../platform/activity.service.js';
import { AdminAuditService } from '../platform/admin-audit.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PushService } from '../push/push.service.js';
import { isStaff } from '../common/roles.js';
import type { StaffActor } from '../admin/admin-users.service.js';
import type { CreateTicketDto, TicketsQueryDto, UpdateTicketDto } from './dto/support.dto.js';
import { ACTIVE_STATUSES, canUserReply, cleanText, MAX_OPEN_TICKETS, MAX_TICKETS_PER_HOUR, pushText, statusAfterStaffReply, statusAfterUserReply } from './ticket-rules.js';

export const ticketRef = (n: number) => `T-${String(n).padStart(4, '0')}`;

// Everything a person may see of a ticket. Staff-only columns (assignee id, internal notes) never go in here.
const MINE_SELECT = {
  id: true,
  number: true,
  subject: true,
  category: true,
  status: true,
  priority: true,
  lastMessageAt: true,
  lastMessageBy: true,
  userUnread: true,
  rating: true,
  createdAt: true,
  closedAt: true,
} satisfies Prisma.SupportTicketSelect;

@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
    private readonly activity: ActivityService,
    private readonly audit: AdminAuditService,
  ) {}

  // ---- the person's side --------------------------------------------------------------------------------------

  async create(userId: string, dto: CreateTicketDto, client: { platform: 'web' | 'app'; appVersion?: string }) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, name: true } });
    if (!user) throw new NotFoundException('Account not found');
    const hourAgo = new Date(Date.now() - 3_600_000);
    const [lastHour, open] = await Promise.all([
      this.prisma.supportTicket.count({ where: { userId, createdAt: { gte: hourAgo } } }),
      this.prisma.supportTicket.count({ where: { userId, status: { in: ACTIVE_STATUSES } } }),
    ]);
    if (lastHour >= MAX_TICKETS_PER_HOUR) throw new HttpException({ code: 'ticket_rate', message: 'You have sent several requests in the last hour. Please wait a little.' }, HttpStatus.TOO_MANY_REQUESTS);
    if (open >= MAX_OPEN_TICKETS) throw new ConflictException({ code: 'too_many_open', message: 'You already have many open requests. Please wait for an answer, or close one you no longer need.' });

    const subject = cleanText(dto.subject);
    const message = cleanText(dto.message);
    if (subject.length < 3 || !message) throw new BadRequestException({ code: 'empty_text', message: 'Please write a subject and a message.' });

    // The number is the highest one + 1; two requests at the same moment can pick the same, so the second tries again.
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const last = await this.prisma.supportTicket.aggregate({ _max: { number: true } });
        const number = (last._max.number ?? 0) + 1;
        const ticket = await this.prisma.supportTicket.create({
          data: {
            number,
            userId: user.id,
            userEmail: user.email,
            userName: user.name.slice(0, 120),
            subject,
            category: dto.category,
            platform: client.platform,
            appVersion: (dto.appVersion ?? client.appVersion)?.slice(0, 20) || null,
            requestId: dto.requestId ?? null,
            messages: { create: { authorId: user.id, authorName: user.name.slice(0, 120), authorKind: 'USER', body: message } },
          },
          select: MINE_SELECT,
        });
        void this.activity.record({ type: 'ticket.create', user, platform: client.platform, detail: { number, category: dto.category } });
        void this.notifyStaff(null, pushText('new', number));
        return ticket;
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2002' || attempt === 3) throw err;
      }
    }
    throw new ConflictException('Please try again.');
  }

  listMine(userId: string) {
    return this.prisma.supportTicket.findMany({ where: { userId }, select: MINE_SELECT, orderBy: { lastMessageAt: 'desc' }, take: 100 });
  }

  async unread(userId: string) {
    return { count: await this.prisma.supportTicket.count({ where: { userId, userUnread: true } }) };
  }

  private async mineOrThrow(userId: string, id: string) {
    const ticket = await this.prisma.supportTicket.findFirst({ where: { id, userId }, select: { ...MINE_SELECT, assignedToId: true } });
    if (!ticket) throw new NotFoundException('Request not found');
    return ticket;
  }

  /** One ticket with its public messages (internal notes are filtered in the query, never in the client). */
  async getMine(userId: string, id: string) {
    const ticket = await this.mineOrThrow(userId, id);
    const messages = await this.prisma.supportMessage.findMany({
      where: { ticketId: id, internal: false },
      orderBy: { createdAt: 'asc' },
      select: { id: true, authorName: true, authorKind: true, body: true, createdAt: true },
      take: 500,
    });
    if (ticket.userUnread) await this.prisma.supportTicket.update({ where: { id }, data: { userUnread: false } });
    const { assignedToId: _assigned, ...visible } = ticket;
    return { ...visible, userUnread: false, messages };
  }

  async replyMine(userId: string, id: string, body: string) {
    const ticket = await this.mineOrThrow(userId, id);
    if (!canUserReply(ticket.status)) throw new ConflictException({ code: 'ticket_closed', message: 'This request is closed. Please open a new one.' });
    const text = cleanText(body);
    if (!text) throw new BadRequestException({ code: 'empty_text', message: 'Please write a message.' });
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.supportMessage.create({ data: { ticketId: id, authorId: userId, authorName: (user?.name ?? 'Person').slice(0, 120), authorKind: 'USER', body: text } }),
      this.prisma.supportTicket.update({
        where: { id },
        data: { status: statusAfterUserReply(ticket.status, Boolean(ticket.assignedToId)), lastMessageAt: now, lastMessageBy: 'USER', staffUnread: true, closedAt: null },
      }),
    ]);
    void this.notifyStaff(ticket.assignedToId, pushText('message', ticket.number));
    return { ok: true };
  }

  async closeMine(userId: string, id: string) {
    const ticket = await this.mineOrThrow(userId, id);
    if (ticket.status === 'CLOSED') return { ok: true };
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.supportTicket.update({ where: { id }, data: { status: 'CLOSED', closedAt: now } }),
      this.prisma.supportMessage.create({ data: { ticketId: id, authorName: 'System', authorKind: 'SYSTEM', body: 'Closed by the person who sent it.' } }),
    ]);
    return { ok: true };
  }

  async rateMine(userId: string, id: string, rating: number) {
    const ticket = await this.mineOrThrow(userId, id);
    if (ticket.status !== 'RESOLVED' && ticket.status !== 'CLOSED') throw new ConflictException({ code: 'not_resolved', message: 'You can rate a request once it is resolved.' });
    if (ticket.rating !== null) throw new ConflictException({ code: 'already_rated', message: 'You already rated this request.' });
    await this.prisma.supportTicket.update({ where: { id }, data: { rating } });
    return { ok: true };
  }

  // ---- staff side ---------------------------------------------------------------------------------------------

  async listAll(actor: StaffActor, q: TicketsQueryDto) {
    const take = Math.min(Math.max(q.limit ?? 25, 1), 50);
    const and: Prisma.SupportTicketWhereInput[] = [];
    if (q.status === 'ACTIVE') and.push({ status: { in: ACTIVE_STATUSES } });
    else if (q.status) and.push({ status: q.status });
    if (q.priority) and.push({ priority: q.priority });
    if (q.category) and.push({ category: q.category });
    if (q.assigned === 'me') and.push({ assignedToId: actor.id });
    else if (q.assigned === 'none') and.push({ assignedToId: null });
    else if (q.assigned) and.push({ assignedToId: q.assigned });
    if (q.search?.trim()) {
      const s = q.search.trim();
      const n = /^t?-?0*(\d{1,9})$/i.exec(s);
      and.push({ OR: [{ subject: { contains: s } }, { userEmail: { contains: s } }, { userName: { contains: s } }, ...(n ? [{ number: Number(n[1]) }] : [])] });
    }
    // what still waits goes oldest first (the one waiting longest is on top); finished ones newest first
    const waiting = q.status === 'ACTIVE' || q.status === 'OPEN' || q.status === 'IN_PROGRESS' || q.status === 'WAITING_USER';
    const rows = await this.prisma.supportTicket.findMany({
      where: and.length ? { AND: and } : {},
      orderBy: [{ lastMessageAt: waiting ? 'asc' : 'desc' }, { id: 'asc' }],
      take: take + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, take);
    return { items: page, nextCursor: rows.length > take ? page[page.length - 1].id : null };
  }

  async staffUnread() {
    return { count: await this.prisma.supportTicket.count({ where: { staffUnread: true, status: { in: ['OPEN', 'IN_PROGRESS', 'WAITING_USER'] } } }) };
  }

  async getForStaff(id: string) {
    const ticket = await this.prisma.supportTicket.findUnique({ where: { id } });
    if (!ticket) throw new NotFoundException('Request not found');
    const messages = await this.prisma.supportMessage.findMany({ where: { ticketId: id }, orderBy: { createdAt: 'asc' }, take: 500 });
    if (ticket.staffUnread) await this.prisma.supportTicket.update({ where: { id }, data: { staffUnread: false } });
    return { ...ticket, staffUnread: false, messages };
  }

  private async nameOf(actor: StaffActor): Promise<string> {
    const u = await this.prisma.user.findUnique({ where: { id: actor.id }, select: { name: true, email: true } });
    return (u?.name || u?.email || actor.email).slice(0, 120);
  }

  /** A staff reply (shown to the person) or an internal note (shown to staff only). */
  async reply(actor: StaffActor, id: string, body: string, internal: boolean) {
    const ticket = await this.prisma.supportTicket.findUnique({ where: { id } });
    if (!ticket) throw new NotFoundException('Request not found');
    const text = cleanText(body);
    if (!text) throw new BadRequestException({ code: 'empty_text', message: 'Please write a message.' });
    const name = await this.nameOf(actor);
    const now = new Date();
    if (internal) {
      await this.prisma.supportMessage.create({ data: { ticketId: id, authorId: actor.id, authorName: name, authorKind: 'STAFF', body: text, internal: true } });
      return { ok: true };
    }
    if (ticket.status === 'CLOSED') throw new ConflictException({ code: 'ticket_closed', message: 'This request is closed.' });
    await this.prisma.$transaction(async (tx) => {
      await tx.supportMessage.create({ data: { ticketId: id, authorId: actor.id, authorName: name, authorKind: 'STAFF', body: text } });
      await tx.supportTicket.update({
        where: { id },
        data: {
          status: statusAfterStaffReply(ticket.status),
          lastMessageAt: now,
          lastMessageBy: 'STAFF',
          userUnread: true,
          staffUnread: false,
          firstResponseAt: ticket.firstResponseAt ?? now,
          // the first person to answer takes it
          ...(ticket.assignedToId ? {} : { assignedToId: actor.id, assignedToName: name }),
        },
      });
      await this.audit.record(tx, { actor, via: 'web', action: 'ticket.reply', detail: { ticket: ticket.number }, ip: actor.ip, target: ticket.userId ? { id: ticket.userId, email: ticket.userEmail } : null });
    });
    if (ticket.userId) void this.push.sendToUser(ticket.userId, 'support', { ...pushText('reply', ticket.number), href: '/support' }).catch(() => undefined);
    return { ok: true };
  }

  async update(actor: StaffActor, id: string, dto: UpdateTicketDto) {
    const ticket = await this.prisma.supportTicket.findUnique({ where: { id } });
    if (!ticket) throw new NotFoundException('Request not found');
    const name = await this.nameOf(actor);
    const data: Prisma.SupportTicketUpdateInput = {};
    const notes: string[] = [];

    if (dto.status && dto.status !== ticket.status) {
      data.status = dto.status as TicketStatus;
      data.closedAt = dto.status === 'CLOSED' || dto.status === 'RESOLVED' ? new Date() : null;
      if (dto.status === 'RESOLVED' || dto.status === 'CLOSED') data.userUnread = true;
      notes.push(`Status changed to ${dto.status.replace('_', ' ').toLowerCase()} by ${name}.`);
    }
    if (dto.priority && dto.priority !== ticket.priority) {
      data.priority = dto.priority as TicketPriority;
      notes.push(`Priority set to ${dto.priority.toLowerCase()} by ${name}.`);
    }
    if (dto.assignedToId !== undefined && dto.assignedToId !== ticket.assignedToId) {
      if (dto.assignedToId === null) {
        data.assignedToId = null;
        data.assignedToName = null;
        notes.push(`Put back in the inbox by ${name}.`);
      } else {
        const assignee = await this.prisma.user.findUnique({ where: { id: dto.assignedToId }, select: { id: true, name: true, email: true, role: true, disabledAt: true } });
        if (!assignee || !isStaff(assignee.role) || assignee.disabledAt) throw new BadRequestException({ code: 'not_staff', message: 'A request can only be given to an admin.' });
        data.assignedToId = assignee.id;
        data.assignedToName = (assignee.name || assignee.email).slice(0, 120);
        notes.push(`Assigned to ${data.assignedToName} by ${name}.`);
      }
    }
    if (notes.length === 0) return { ok: true };

    await this.prisma.$transaction(async (tx) => {
      await tx.supportTicket.update({ where: { id }, data });
      // internal: the person sees the new status, not the staff bookkeeping
      await tx.supportMessage.createMany({ data: notes.map((body) => ({ ticketId: id, authorName: 'System', authorKind: 'SYSTEM' as const, body, internal: true })) });
      await this.audit.record(tx, { actor, via: 'web', action: 'ticket.update', detail: { ticket: ticket.number, status: dto.status ?? '', priority: dto.priority ?? '' }, ip: actor.ip });
    });
    if (dto.status === 'RESOLVED' && ticket.userId) void this.push.sendToUser(ticket.userId, 'support', { ...pushText('resolved', ticket.number), href: '/support' }).catch(() => undefined);
    return { ok: true };
  }

  // ---- canned replies -----------------------------------------------------------------------------------------

  listCanned() {
    return this.prisma.cannedReply.findMany({ orderBy: { title: 'asc' }, take: 200 });
  }

  async createCanned(actor: StaffActor, title: string, body: string) {
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.cannedReply.create({ data: { title: cleanText(title), body: cleanText(body), createdById: actor.id } });
      await this.audit.record(tx, { actor, via: 'web', action: 'canned.create', ip: actor.ip });
      return created;
    });
    return row;
  }

  async deleteCanned(actor: StaffActor, id: string) {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.cannedReply.deleteMany({ where: { id } });
      if (count === 0) throw new NotFoundException('Reply not found');
      await this.audit.record(tx, { actor, via: 'web', action: 'canned.delete', ip: actor.ip });
    });
    return { id };
  }

  // ---- push ---------------------------------------------------------------------------------------------------

  /** Tells the assigned admin, or every active admin when nobody has the ticket. Never throws. */
  private async notifyStaff(assignedToId: string | null, text: { title: string; body: string }): Promise<void> {
    try {
      const ids = assignedToId
        ? [assignedToId]
        : (await this.prisma.user.findMany({ where: { role: { in: ['ADMIN', 'SUPER_ADMIN'] }, disabledAt: null }, select: { id: true }, take: 20 })).map((u) => u.id);
      for (const id of ids) await this.push.sendToUser(id, 'support', { ...text, href: '/support' });
    } catch {
      // a missing notification must never fail the ticket
    }
  }
}

/** A person's own tickets never include these staff-only fields; exported for the test that checks it. */
export const STAFF_ONLY_FIELDS = ['assignedToId', 'assignedToName', 'staffUnread', 'userEmail', 'requestId', 'businessId'] as const;
