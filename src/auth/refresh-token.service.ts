import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';

export interface DeviceInfo {
  deviceName?: string | null;
  platform?: string | null;
}

export interface IssuedRefreshToken {
  refreshToken: string;
  expiresAt: Date;
}

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

// Long-lived sign-in for native apps. Only a hash is stored. Every use swaps the token for a new one in the
// same family; a token that is used a second time means it was copied, so the whole family is ended.
@Injectable()
export class RefreshTokenService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private get days(): number {
    const n = Number(this.config.get<string>('REFRESH_TOKEN_DAYS') ?? 60);
    return Number.isFinite(n) && n >= 1 && n <= 365 ? Math.floor(n) : 60;
  }

  private newToken(): string {
    return `rt_${randomBytes(32).toString('base64url')}`;
  }

  async issue(userId: string, device: DeviceInfo, familyId: string = randomUUID()): Promise<IssuedRefreshToken & { id: string }> {
    const refreshToken = this.newToken();
    const expiresAt = new Date(Date.now() + this.days * 86_400_000);
    const row = await this.prisma.refreshToken.create({
      data: {
        userId,
        tokenHash: hash(refreshToken),
        familyId,
        deviceName: device.deviceName?.slice(0, 80) || null,
        platform: device.platform?.slice(0, 20) || null,
        expiresAt,
      },
    });
    return { id: row.id, refreshToken, expiresAt };
  }

  /** Swaps a refresh token for a new one. Throws 401 for anything that is not a live, unused token. */
  async rotate(token: string): Promise<{ userId: string } & IssuedRefreshToken> {
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: hash(token) } });
    if (!row) throw new UnauthorizedException({ code: 'refresh_invalid', message: 'Please sign in again.' });
    if (row.revokedAt) {
      // used before: someone has a copy. End every session of this family.
      await this.prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
      throw new UnauthorizedException({ code: 'refresh_reused', message: 'Please sign in again.' });
    }
    if (row.expiresAt.getTime() <= Date.now()) throw new UnauthorizedException({ code: 'refresh_expired', message: 'Please sign in again.' });
    const next = await this.issue(row.userId, { deviceName: row.deviceName, platform: row.platform }, row.familyId);
    // Claim the old token with one conditional write: of two requests that arrive together with the same token,
    // only one can change it from "unused" to "used"; the other is a repeat and ends the family like any reuse.
    const claimed = await this.prisma.refreshToken.updateMany({
      where: { id: row.id, revokedAt: null },
      data: { revokedAt: new Date(), lastUsedAt: new Date(), replacedById: next.id },
    });
    if (claimed.count !== 1) {
      await this.prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
      throw new UnauthorizedException({ code: 'refresh_reused', message: 'Please sign in again.' });
    }
    return { userId: row.userId, refreshToken: next.refreshToken, expiresAt: next.expiresAt };
  }

  /** Signing out: ends this token's whole family. Unknown tokens are ignored. */
  async revokeByToken(token: string): Promise<void> {
    const row = await this.prisma.refreshToken.findUnique({ where: { tokenHash: hash(token) } });
    if (row) await this.prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  /** The signed-in devices of a person: one line per family that is still live. */
  async sessions(userId: string) {
    const rows = await this.prisma.refreshToken.findMany({ where: { userId, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } });
    return rows.map((r) => ({ id: r.id, deviceName: r.deviceName, platform: r.platform, signedInAt: r.createdAt, lastUsedAt: r.lastUsedAt, expiresAt: r.expiresAt }));
  }

  /** "Sign out this device" from the devices list. Only the person's own sessions. */
  async revokeSession(userId: string, id: string): Promise<boolean> {
    const row = await this.prisma.refreshToken.findFirst({ where: { id, userId } });
    if (!row) return false;
    await this.prisma.refreshToken.updateMany({ where: { familyId: row.familyId, userId, revokedAt: null }, data: { revokedAt: new Date() } });
    return true;
  }

  async revokeAll(userId: string): Promise<void> {
    await this.prisma.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
  }
}
