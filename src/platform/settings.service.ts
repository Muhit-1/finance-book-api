import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';

export type AnnouncementLevel = 'info' | 'warning' | 'critical';
export interface Announcement {
  text: string;
  level: AnnouncementLevel;
  /** ISO time after which the banner is no longer shown; null = until it is removed */
  until: string | null;
}

export interface PlatformSettings {
  signupsEnabled: boolean;
  maintenanceMessage: string | null;
  announcement: Announcement | null;
  supportEmail: string | null;
}

export type SettingsPatch = Partial<PlatformSettings>;

const KEYS = {
  signupsEnabled: 'signups_enabled',
  maintenanceMessage: 'maintenance_message',
  announcement: 'announcement',
  supportEmail: 'support_email',
} as const;

const CACHE_MS = 30_000;

export const DEFAULT_SETTINGS: PlatformSettings = { signupsEnabled: true, maintenanceMessage: null, announcement: null, supportEmail: null };

/** What a stored value is worth: a bad or old value falls back to the default instead of breaking the page. */
export function readSettings(rows: { key: string; value: unknown }[]): PlatformSettings {
  const out: PlatformSettings = { ...DEFAULT_SETTINGS };
  for (const { key, value } of rows) {
    if (key === KEYS.signupsEnabled && typeof value === 'boolean') out.signupsEnabled = value;
    else if (key === KEYS.maintenanceMessage && typeof value === 'string') out.maintenanceMessage = value.slice(0, 200);
    else if (key === KEYS.supportEmail && typeof value === 'string') out.supportEmail = value.slice(0, 120);
    else if (key === KEYS.announcement && value && typeof value === 'object') {
      const a = value as Partial<Announcement>;
      if (typeof a.text === 'string' && a.text && (a.level === 'info' || a.level === 'warning' || a.level === 'critical')) {
        out.announcement = { text: a.text.slice(0, 200), level: a.level, until: typeof a.until === 'string' ? a.until : null };
      }
    }
  }
  return out;
}

/** The part everyone may see (the app and the web read it): a banner that has not run out, and a maintenance message. */
export function publicNotice(settings: PlatformSettings, now: Date = new Date()) {
  const a = settings.announcement;
  const live = a && (!a.until || new Date(a.until).getTime() > now.getTime());
  // the support address is public too: a person who cannot sign in (a deactivated account) needs it
  return { announcement: live ? { text: a.text, level: a.level } : null, maintenance: settings.maintenanceMessage, supportEmail: settings.supportEmail };
}

// Small switches the admin panel can change without a deploy. Kept one row per switch; a switch with no value is the default.
@Injectable()
export class PlatformSettingsService {
  private cache: { at: number; value: PlatformSettings } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async all(): Promise<PlatformSettings> {
    const now = Date.now();
    if (this.cache && now - this.cache.at < CACHE_MS) return this.cache.value;
    try {
      const rows = await this.prisma.platformSetting.findMany();
      this.cache = { at: now, value: readSettings(rows) };
    } catch {
      // the switches must never take the sign-in down: with no answer, everything stays as by default
      return this.cache?.value ?? DEFAULT_SETTINGS;
    }
    return this.cache.value;
  }

  async signupsEnabled(): Promise<boolean> {
    return (await this.all()).signupsEnabled;
  }

  async notice() {
    return publicNotice(await this.all());
  }

  /** Applies the given switches (a null value puts a switch back to its default). Returns the new values. */
  async update(patch: SettingsPatch, updatedById: string | null): Promise<PlatformSettings> {
    const ops: Prisma.PrismaPromise<unknown>[] = [];
    for (const [name, key] of Object.entries(KEYS) as [keyof PlatformSettings, string][]) {
      if (!(name in patch)) continue;
      const value = patch[name];
      if (value === null || value === undefined) ops.push(this.prisma.platformSetting.deleteMany({ where: { key } }));
      else ops.push(this.prisma.platformSetting.upsert({ where: { key }, create: { key, value: value as Prisma.InputJsonValue, updatedById }, update: { value: value as Prisma.InputJsonValue, updatedById } }));
    }
    if (ops.length) await this.prisma.$transaction(ops);
    this.cache = null;
    return this.all();
  }
}
