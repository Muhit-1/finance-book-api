import { describe, expect, it } from 'vitest';
import { averageResponseMinutes, fillDays } from './admin-stats.service.js';

describe('fillDays', () => {
  it('gives one point for every day, with zero for the quiet ones', () => {
    const now = new Date('2026-11-17T08:00:00Z');
    const out = fillDays([{ day: '2026-11-15', count: 4 }], 4, now, { count: 0 });
    expect(out).toEqual([
      { day: '2026-11-14', count: 0 },
      { day: '2026-11-15', count: 4 },
      { day: '2026-11-16', count: 0 },
      { day: '2026-11-17', count: 0 },
    ]);
  });
});

describe('averageResponseMinutes', () => {
  const at = (iso: string) => new Date(iso);
  it('averages only the tickets that were answered', () => {
    expect(
      averageResponseMinutes([
        { createdAt: at('2026-11-01T10:00:00Z'), firstResponseAt: at('2026-11-01T10:30:00Z') },
        { createdAt: at('2026-11-01T10:00:00Z'), firstResponseAt: at('2026-11-01T12:30:00Z') },
        { createdAt: at('2026-11-01T10:00:00Z'), firstResponseAt: null },
      ]),
    ).toBe(90);
  });
  it('is null when nothing was answered', () => expect(averageResponseMinutes([{ createdAt: new Date(), firstResponseAt: null }])).toBeNull());
});
