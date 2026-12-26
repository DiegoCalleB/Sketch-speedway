import type { CarType, LightingPreset, Point, WeatherCondition } from '../types';
import { TRACKS } from './tracks';

// ---------------------------------------------------------------------------
// Viral loop for Draw Race — 100% client-side, no server, no accounts.
//  1. Challenge links: a finished race becomes a URL anyone can open; the
//     game lands straight on that track in "beat this time" mode, with the
//     challenger's ghost trajectory embedded when it fits.
//  2. Daily challenge: same track + weather + light for everyone each day
//     (date-seeded), with a local play streak.
// The public web today runs `main`; these links degrade gracefully there
// (the game just opens) and become active once this branch is deployed.
// ---------------------------------------------------------------------------

export const PUBLIC_WEB_URL = 'https://draw-race.up.railway.app/';
export const STREAK_KEY = 'drawrace_f1_daily_streak_v1';
const MAX_URL_LENGTH = 1900;
const GHOST_POINTS = 100;

export interface ChallengePayload {
  trackId: string;
  timeMs: number;
  stars: number;
  driverName?: string;
  carType?: CarType;
  carColor?: string;
  ghostPath?: Point[];
}

// --- base64url helpers (UTF-8 safe) -----------------------------------------

function encodeBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(data: string): string {
  const b64 = data.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// --- Ghost path compaction ----------------------------------------------------
// Points are decimated to <= GHOST_POINTS and stored as integer deltas
// [x, y, speed*10] (first point absolute) to keep the URL short.

function compactGhost(path: Point[]): number[][] {
  const step = Math.max(1, Math.floor(path.length / GHOST_POINTS));
  const sampled = path.filter((_, i) => i % step === 0);
  const out: number[][] = [];
  let prevX = 0;
  let prevY = 0;
  sampled.forEach((p, idx) => {
    const x = Math.round(p.x);
    const y = Math.round(p.y);
    const s = Math.max(0, Math.round((p.speed || 0) * 10));
    out.push(idx === 0 ? [x, y, s] : [x - prevX, y - prevY, s]);
    prevX = x;
    prevY = y;
  });
  return out;
}

function expandGhost(compact: number[][]): Point[] {
  const out: Point[] = [];
  let x = 0;
  let y = 0;
  let t = 0;
  compact.forEach((triple, idx) => {
    const [a, b, s10] = triple;
    if (idx === 0) {
      x = a;
      y = b;
    } else {
      x += a;
      y += b;
    }
    const speed = (s10 || 0) / 10;
    if (idx > 0) {
      const prev = out[idx - 1];
      const dist = Math.hypot(x - prev.x, y - prev.y);
      t += Math.max(16, dist * 2);
    }
    out.push({ x, y, t, speed });
  });
  return out;
}

// --- Challenge link build / parse ---------------------------------------------

interface CompactChallenge {
  v: 1;
  t: string; // trackId
  ms: number; // time to beat (best lap, ms)
  s: number; // stars 0-3
  n?: string; // driver name
  c?: CarType;
  col?: string;
  g?: number[][]; // compact ghost
}

export function buildChallengeUrl(challenge: ChallengePayload): string {
  const compact: CompactChallenge = {
    v: 1,
    t: challenge.trackId,
    ms: Math.round(challenge.timeMs),
    s: Math.max(0, Math.min(3, challenge.stars || 0)),
    n: challenge.driverName ? challenge.driverName.slice(0, 16) : undefined,
    c: challenge.carType,
    col: challenge.carColor
  };
  if (challenge.ghostPath && challenge.ghostPath.length > 5) {
    compact.g = compactGhost(challenge.ghostPath);
  }
  let url = `${PUBLIC_WEB_URL}#r=${encodeBase64Url(JSON.stringify(compact))}`;
  if (url.length > MAX_URL_LENGTH && compact.g) {
    // Too long: drop the ghost, keep track + time + stars.
    delete compact.g;
    url = `${PUBLIC_WEB_URL}#r=${encodeBase64Url(JSON.stringify(compact))}`;
  }
  return url;
}

export function parseChallengeFromHash(hash: string): ChallengePayload | null {
  try {
    if (!hash || !hash.startsWith('#r=')) return null;
    const raw = decodeBase64Url(hash.slice(3));
    const data = JSON.parse(raw) as CompactChallenge;
    if (!data || data.v !== 1 || typeof data.ms !== 'number' || data.ms <= 0) return null;
    if (!TRACKS.some((t) => t.id === data.t)) return null;
    return {
      trackId: data.t,
      timeMs: data.ms,
      stars: Math.max(0, Math.min(3, data.s || 0)),
      driverName: typeof data.n === 'string' ? data.n : undefined,
      carType: data.c,
      carColor: typeof data.col === 'string' ? data.col : undefined,
      ghostPath:
        Array.isArray(data.g) && data.g.length > 5 ? expandGhost(data.g) : undefined
    };
  } catch {
    return null;
  }
}

/** Spanish-style lap time for share texts: 12,34 s */
export function formatTimeEs(ms: number): string {
  return `${(ms / 1000).toFixed(2).replace('.', ',')} s`;
}

export function buildShareText(challenge: ChallengePayload, trackName: string, isRecord: boolean): string {
  const stars = '⭐'.repeat(Math.max(0, Math.min(3, challenge.stars || 0)));
  const recordTag = isRecord ? ' ¡RÉCORD! 🏆' : '';
  return `🏎️ Hice ${formatTimeEs(challenge.timeMs)}${stars ? ` y ${stars}` : ''} en ${trackName} de Draw Race.${recordTag} Dibujas la trazada con el dedo y el coche la corre. ¿Lo superas? 👉`;
}

// --- Shareable result card (PNG via canvas) ------------------------------------

export function generateResultCardPng(opts: {
  trackName: string;
  timeMs: number;
  stars: number;
  isRecord: boolean;
}): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 630;
      const ctx = canvas.getContext('2d');
      if (!ctx) return resolve(null);

      const grad = ctx.createLinearGradient(0, 0, 1200, 630);
      grad.addColorStop(0, '#0f172a');
      grad.addColorStop(0.6, '#1e293b');
      grad.addColorStop(1, '#7f1d1d');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 1200, 630);

      ctx.fillStyle = '#fbbf24';
      ctx.fillRect(0, 0, 1200, 14);
      ctx.fillRect(0, 616, 1200, 14);

      ctx.textAlign = 'center';
      ctx.fillStyle = '#fbbf24';
      ctx.font = '900 64px system-ui, sans-serif';
      ctx.fillText('🏎️ DRAW RACE', 600, 120);

      ctx.fillStyle = '#e2e8f0';
      ctx.font = '700 44px system-ui, sans-serif';
      ctx.fillText(opts.trackName, 600, 200);

      ctx.fillStyle = '#ffffff';
      ctx.font = '900 170px system-ui, sans-serif';
      ctx.fillText(formatTimeEs(opts.timeMs), 600, 390);

      ctx.font = '80px system-ui, sans-serif';
      ctx.fillText('⭐'.repeat(Math.max(0, Math.min(3, opts.stars))) || '·', 600, 490);

      ctx.fillStyle = opts.isRecord ? '#fbbf24' : '#94a3b8';
      ctx.font = '800 40px system-ui, sans-serif';
      ctx.fillText(
        opts.isRecord ? '¡RÉCORD! ¿Lo superas?' : 'Dibuja la trazada con el dedo. ¿Lo superas?',
        600,
        570
      );

      canvas.toBlob((blob) => resolve(blob), 'image/png');
    } catch {
      resolve(null);
    }
  });
}

// --- Daily challenge -------------------------------------------------------------

export interface DailyChallenge {
  dateKey: string; // YYYY-MM-DD (local)
  trackId: string;
  weather: WeatherCondition;
  lighting: LightingPreset;
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function dateKeyOf(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Same seed for everyone on the same calendar day: track + weather + light. */
export function getDailyChallenge(date: Date = new Date()): DailyChallenge {
  const dateKey = dateKeyOf(date);
  const rand = mulberry32(hashString(`drawrace-daily-${dateKey}`));
  const track = TRACKS[Math.floor(rand() * TRACKS.length)];
  const weather: WeatherCondition = rand() < 0.3 ? 'rain' : 'dry';
  const lightingOptions: LightingPreset[] = ['day', 'sunset', 'night'];
  const lighting = lightingOptions[Math.floor(rand() * lightingOptions.length)];
  return { dateKey, trackId: track.id, weather, lighting };
}

export interface DailyStreak {
  lastPlayedDate: string | null;
  streak: number;
  totalDays: number;
}

export function loadDailyStreak(): DailyStreak {
  try {
    const saved = localStorage.getItem(STREAK_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as DailyStreak;
      return {
        lastPlayedDate: parsed.lastPlayedDate ?? null,
        streak: parsed.streak || 0,
        totalDays: parsed.totalDays || 0
      };
    }
  } catch {
    // ignore
  }
  return { lastPlayedDate: null, streak: 0, totalDays: 0 };
}

/** Call when today's daily challenge race is finished. Returns the new streak. */
export function recordDailyPlay(todayKey: string): DailyStreak {
  const current = loadDailyStreak();
  if (current.lastPlayedDate === todayKey) return current;
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = dateKeyOf(yesterday);
  const next: DailyStreak = {
    lastPlayedDate: todayKey,
    streak: current.lastPlayedDate === yesterdayKey ? current.streak + 1 : 1,
    totalDays: current.totalDays + 1
  };
  try {
    localStorage.setItem(STREAK_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}
