import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { isPushToken } from './push-pure.js';

export const MAX_DEVICES = 10;

const SELECT = { id: true, platform: true, deviceName: true, notifyOverdue: true, notifyShared: true, createdAt: true, lastSeenAt: true } as const;

// The phones of one person that may be sent notifications, and the two switches each phone has.
@Injectable()
export class DevicesService {
  constructor(private readonly prisma: PrismaService) {}

  /** Registers (or refreshes) a phone. A token that belonged to someone else moves to this person. */
  async register(userId: string, input: { token: string; platform?: string; deviceName?: string }) {
    if (!isPushToken(input.token)) throw new BadRequestException({ code: 'push_token_invalid', message: 'That is not a notification address.' });
    const data = { userId, platform: input.platform?.slice(0, 20) || null, deviceName: input.deviceName?.slice(0, 80) || null, lastSeenAt: new Date() };
    const existing = await this.prisma.deviceToken.findUnique({ where: { token: input.token }, select: { id: true, userId: true } });
    if (existing) {
      // someone else's phone now signed in as this person: the old owner's switches do not carry over
      return this.prisma.deviceToken.update({ where: { id: existing.id }, data: existing.userId === userId ? data : { ...data, notifyOverdue: true, notifyShared: true }, select: SELECT });
    }
    const count = await this.prisma.deviceToken.count({ where: { userId } });
    if (count >= MAX_DEVICES) {
      const oldest = await this.prisma.deviceToken.findFirst({ where: { userId }, orderBy: { lastSeenAt: 'asc' }, select: { id: true } });
      if (oldest) await this.prisma.deviceToken.delete({ where: { id: oldest.id } });
    }
    return this.prisma.deviceToken.create({ data: { ...data, token: input.token }, select: SELECT });
  }

  list(userId: string) {
    return this.prisma.deviceToken.findMany({ where: { userId }, orderBy: { lastSeenAt: 'desc' }, select: SELECT });
  }

  async update(userId: string, id: string, input: { notifyOverdue?: boolean; notifyShared?: boolean }) {
    const row = await this.prisma.deviceToken.findFirst({ where: { id, userId }, select: { id: true } });
    if (!row) throw new NotFoundException('Device not found');
    return this.prisma.deviceToken.update({ where: { id }, data: { notifyOverdue: input.notifyOverdue, notifyShared: input.notifyShared }, select: SELECT });
  }

  /** Stops notifications to this phone (signing out). Only the person's own token; an unknown one is fine. */
  async removeByToken(userId: string, token: string) {
    const { count } = await this.prisma.deviceToken.deleteMany({ where: { userId, token } });
    return { removed: count };
  }
}
