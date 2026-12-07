import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { chunk, deadTokens, PUSH_BATCH, type PushMessage, type PushTicket } from './push-pure.js';

export type PushKind = 'overdue' | 'shared' | 'support';

const DEFAULT_URL = 'https://exp.host/--/api/v2/push/send';

// Sends notifications through Expo's push service (which hands them to the phone's own push service). A notification is never
// worth failing the real action for: every problem here is logged and swallowed. Never logs a token or a message.
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  get enabled(): boolean {
    return this.config.get<string>('PUSH_ENABLED') !== 'false';
  }

  /** Tells every phone of one person that has this kind switched on. Returns how many messages were handed over. */
  async sendToUser(userId: string, kind: PushKind, message: { title: string; body: string; href: string }): Promise<number> {
    if (!this.enabled) return 0;
    try {
      const devices = await this.prisma.deviceToken.findMany({ where: { userId, ...(kind === 'overdue' ? { notifyOverdue: true } : kind === 'shared' ? { notifyShared: true } : {}) }, select: { token: true } });
      const messages: PushMessage[] = devices.map((d) => ({ to: d.token, title: message.title, body: message.body, data: { href: message.href }, sound: 'default', channelId: 'default' }));
      await this.deliver(messages);
      return messages.length;
    } catch {
      this.logger.warn('A notification could not be sent');
      return 0;
    }
  }

  private async deliver(messages: PushMessage[]): Promise<void> {
    const url = this.config.get<string>('PUSH_URL') ?? DEFAULT_URL;
    const access = this.config.get<string>('EXPO_ACCESS_TOKEN');
    for (const batch of chunk(messages, PUSH_BATCH)) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(access ? { Authorization: `Bearer ${access}` } : {}) },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.logger.warn(`The push service answered ${res.status}`);
        continue;
      }
      const body = (await res.json()) as { data?: PushTicket[] };
      const dead = deadTokens(batch, body.data ?? []);
      if (dead.length > 0) await this.prisma.deviceToken.deleteMany({ where: { token: { in: dead } } });
    }
  }
}
