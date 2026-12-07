import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, PlatformSettingsService, publicNotice, readSettings } from './settings.service.js';

describe('readSettings', () => {
  it('uses the default for what is missing', () => expect(readSettings([])).toEqual(DEFAULT_SETTINGS));
  it('reads each switch', () => {
    const out = readSettings([
      { key: 'signups_enabled', value: false },
      { key: 'maintenance_message', value: 'Back at 10' },
      { key: 'support_email', value: 'help@example.com' },
      { key: 'announcement', value: { text: 'New!', level: 'info', until: null } },
    ]);
    expect(out).toEqual({ signupsEnabled: false, maintenanceMessage: 'Back at 10', supportEmail: 'help@example.com', announcement: { text: 'New!', level: 'info', until: null } });
  });
  it('ignores a value of the wrong kind instead of breaking', () => {
    expect(readSettings([{ key: 'signups_enabled', value: 'no' }, { key: 'announcement', value: { text: 5 } }])).toEqual(DEFAULT_SETTINGS);
  });
});

describe('publicNotice', () => {
  it('hides a banner that has run out and shows the maintenance message', () => {
    const settings = { ...DEFAULT_SETTINGS, maintenanceMessage: 'Soon', announcement: { text: 'Hi', level: 'warning' as const, until: '2026-01-01T00:00:00Z' } };
    expect(publicNotice(settings, new Date('2026-11-17'))).toEqual({ announcement: null, maintenance: 'Soon', supportEmail: null });
    expect(publicNotice({ ...settings, announcement: { ...settings.announcement, until: '2027-01-01T00:00:00Z' } }, new Date('2026-11-17')).announcement).toEqual({ text: 'Hi', level: 'warning' });
  });
});

describe('PlatformSettingsService', () => {
  it('falls back to the defaults when the database cannot answer, so sign-in never breaks', async () => {
    const prisma = { platformSetting: { findMany: vi.fn().mockRejectedValue(new Error('down')) } };
    expect(await new PlatformSettingsService(prisma as never).signupsEnabled()).toBe(true);
  });

  it('writes a switch, puts one back to its default with null, and forgets what it remembered', async () => {
    const prisma = {
      platformSetting: { findMany: vi.fn().mockResolvedValue([]), upsert: vi.fn(), deleteMany: vi.fn() },
      $transaction: vi.fn(async () => []),
    };
    const service = new PlatformSettingsService(prisma as never);
    await service.all();
    await service.update({ signupsEnabled: false, supportEmail: null }, 'u1');
    expect(prisma.platformSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { key: 'signups_enabled' } }));
    expect(prisma.platformSetting.deleteMany).toHaveBeenCalledWith({ where: { key: 'support_email' } });
    await service.all();
    expect(prisma.platformSetting.findMany).toHaveBeenCalledTimes(2);
  });
});
