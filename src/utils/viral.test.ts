import { beforeEach, describe, expect, it } from 'vitest';
import type { Point } from '../types';
import { TRACKS } from './tracks';
import {
  STREAK_KEY,
  buildChallengeUrl,
  dateKeyOf,
  formatTimeEs,
  getDailyChallenge,
  loadDailyStreak,
  parseChallengeFromHash,
  recordDailyPlay
} from './viral';

function hashOf(url: string): string {
  return url.slice(url.indexOf('#'));
}

function fakePath(points: number, spread = 900): Point[] {
  return Array.from({ length: points }, (_, i) => ({
    x: (i * 37) % spread,
    y: (i * 91) % spread,
    t: i * 100,
    speed: 20 + (i % 30)
  }));
}

beforeEach(() => {
  localStorage.clear();
});

// --- Challenge links -----------------------------------------------------------

describe('challenge links — round trip', () => {
  it('preserves track, time and stars', () => {
    const url = buildChallengeUrl({ trackId: 'monaco', timeMs: 83_250, stars: 2 });
    const parsed = parseChallengeFromHash(hashOf(url));
    expect(parsed).not.toBeNull();
    expect(parsed!.trackId).toBe('monaco');
    expect(parsed!.timeMs).toBe(83_250);
    expect(parsed!.stars).toBe(2);
  });

  it('rounds the time to whole milliseconds', () => {
    const url = buildChallengeUrl({ trackId: 'oval', timeMs: 41_234.7, stars: 1 });
    expect(parseChallengeFromHash(hashOf(url))!.timeMs).toBe(41_235);
  });

  it('clamps stars into 0..3 and truncates the driver name to 16 chars', () => {
    const url = buildChallengeUrl({
      trackId: 'jarama',
      timeMs: 60_000,
      stars: 7,
      driverName: 'A'.repeat(40)
    });
    const parsed = parseChallengeFromHash(hashOf(url))!;
    expect(parsed.stars).toBe(3);
    expect(parsed.driverName).toHaveLength(16);
  });

  it('carries a ghost path that expands back to roughly the same shape', () => {
    // A realistic racing line: small step-to-step deltas (the compact
    // encoding stores deltas, so a jagged random path would blow the URL cap).
    const path: Point[] = Array.from({ length: 300 }, (_, i) => ({
      x: 100 + i * 7,
      y: 400 + Math.round(150 * Math.sin(i / 10)),
      t: i * 100,
      speed: 20 + (i % 30)
    }));
    const url = buildChallengeUrl({ trackId: 'forest', timeMs: 70_000, stars: 3, ghostPath: path });
    const parsed = parseChallengeFromHash(hashOf(url))!;
    expect(parsed.ghostPath).toBeDefined();
    // Decimated to ~100 points, never more than the original.
    expect(parsed.ghostPath!.length).toBeGreaterThan(50);
    expect(parsed.ghostPath!.length).toBeLessThanOrEqual(101);
    // First point survives (rounded) and speeds stay in range.
    expect(Math.abs(parsed.ghostPath![0].x - path[0].x)).toBeLessThanOrEqual(1);
    expect(Math.abs(parsed.ghostPath![0].y - path[0].y)).toBeLessThanOrEqual(1);
    for (const p of parsed.ghostPath!) {
      expect(p.speed).toBeGreaterThanOrEqual(0);
      expect(p.speed).toBeLessThanOrEqual(50);
    }
  });

  it('omits the ghost when the path is too short to be worth sharing', () => {
    const url = buildChallengeUrl({
      trackId: 'oval',
      timeMs: 40_000,
      stars: 1,
      ghostPath: fakePath(4)
    });
    expect(parseChallengeFromHash(hashOf(url))!.ghostPath).toBeUndefined();
  });

  it('drops the ghost instead of ever exceeding the URL length cap', () => {
    // A long, high-entropy path is the worst case for the compact encoding.
    const wild = fakePath(3_000, 100_000);
    const url = buildChallengeUrl({ trackId: 'madring', timeMs: 95_000, stars: 2, ghostPath: wild });
    expect(url.length).toBeLessThanOrEqual(1900);
    const parsed = parseChallengeFromHash(hashOf(url))!;
    expect(parsed.trackId).toBe('madring');
    expect(parsed.timeMs).toBe(95_000);
  });
});

describe('challenge links — corrupt input is rejected, never thrown', () => {
  it('rejects empty and foreign hashes', () => {
    expect(parseChallengeFromHash('')).toBeNull();
    expect(parseChallengeFromHash('#')).toBeNull();
    expect(parseChallengeFromHash('#foo=bar')).toBeNull();
  });

  it('rejects non-base64 and non-JSON payloads', () => {
    expect(parseChallengeFromHash('#r=!!!not-base64!!!')).toBeNull();
    expect(parseChallengeFromHash('#r=aGVsbG8gd29ybGQ')).toBeNull(); // "hello world"
  });

  it('rejects a truncated link', () => {
    const url = buildChallengeUrl({ trackId: 'monaco', timeMs: 83_250, stars: 2 });
    const hash = hashOf(url);
    expect(parseChallengeFromHash(hash.slice(0, Math.floor(hash.length / 2)))).toBeNull();
  });

  it('rejects unknown tracks and non-positive times inside valid envelopes', () => {
    const encode = (obj: unknown) =>
      '#r=' +
      btoa(JSON.stringify(obj))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
    expect(parseChallengeFromHash(encode({ v: 1, t: 'silverstone', ms: 5_000, s: 1 }))).toBeNull();
    expect(parseChallengeFromHash(encode({ v: 1, t: 'oval', ms: 0, s: 1 }))).toBeNull();
    expect(parseChallengeFromHash(encode({ v: 1, t: 'oval', ms: -3, s: 1 }))).toBeNull();
    expect(parseChallengeFromHash(encode({ v: 2, t: 'oval', ms: 5_000, s: 1 }))).toBeNull();
  });
});

// --- Share text helpers ---------------------------------------------------------

describe('formatTimeEs', () => {
  it('formats milliseconds as Spanish seconds with a comma', () => {
    expect(formatTimeEs(83_250)).toBe('83,25 s');
    expect(formatTimeEs(5_000)).toBe('5,00 s');
  });
});

// --- Daily challenge ---------------------------------------------------------------

describe('daily challenge determinism', () => {
  it('the same date always yields the same challenge', () => {
    const d = new Date(2026, 11, 26, 18, 30);
    expect(getDailyChallenge(d)).toEqual(getDailyChallenge(new Date(2026, 11, 26, 1, 5)));
    expect(getDailyChallenge(d).dateKey).toBe('2026-12-26');
  });

  it('every result is a real track with a valid weather and lighting', () => {
    const ids = TRACKS.map((t) => t.id);
    for (let i = 0; i < 31; i++) {
      const c = getDailyChallenge(new Date(2027, 0, 1 + i));
      expect(ids).toContain(c.trackId);
      expect(['dry', 'rain']).toContain(c.weather);
      expect(['day', 'sunset', 'night']).toContain(c.lighting);
    }
  });

  it('varies across days: all 6 tracks show up within 60 days', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 60; i++) {
      seen.add(getDailyChallenge(new Date(2026, 0, 1 + i)).trackId);
    }
    expect(seen.size).toBe(6);
  });

  it('dateKeyOf zero-pads month and day', () => {
    expect(dateKeyOf(new Date(2027, 0, 5))).toBe('2027-01-05');
    expect(dateKeyOf(new Date(2027, 10, 25))).toBe('2027-11-25');
  });
});

// --- Daily streak ----------------------------------------------------------------------

describe('daily streak', () => {
  const todayKey = () => dateKeyOf(new Date());
  const keyDaysAgo = (n: number) => {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return dateKeyOf(d);
  };
  const seed = (s: unknown) => localStorage.setItem(STREAK_KEY, JSON.stringify(s));

  it('starts at zero with nothing stored, and tolerates corrupt data', () => {
    expect(loadDailyStreak()).toEqual({ lastPlayedDate: null, streak: 0, totalDays: 0 });
    localStorage.setItem(STREAK_KEY, '{broken');
    expect(loadDailyStreak()).toEqual({ lastPlayedDate: null, streak: 0, totalDays: 0 });
  });

  it('the first play starts a streak of 1', () => {
    const s = recordDailyPlay(todayKey());
    expect(s).toEqual({ lastPlayedDate: todayKey(), streak: 1, totalDays: 1 });
    expect(loadDailyStreak()).toEqual(s);
  });

  it('playing again the same day does not double-count', () => {
    recordDailyPlay(todayKey());
    const again = recordDailyPlay(todayKey());
    expect(again.streak).toBe(1);
    expect(again.totalDays).toBe(1);
  });

  it('playing the day after yesterday extends the streak', () => {
    seed({ lastPlayedDate: keyDaysAgo(1), streak: 4, totalDays: 9 });
    const s = recordDailyPlay(todayKey());
    expect(s.streak).toBe(5);
    expect(s.totalDays).toBe(10);
    expect(s.lastPlayedDate).toBe(todayKey());
  });

  it('a gap of two or more days breaks the streak back to 1', () => {
    seed({ lastPlayedDate: keyDaysAgo(3), streak: 7, totalDays: 12 });
    const s = recordDailyPlay(todayKey());
    expect(s.streak).toBe(1);
    expect(s.totalDays).toBe(13);
  });
});
