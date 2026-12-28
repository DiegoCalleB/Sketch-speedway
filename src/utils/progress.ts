import type { AIArchetype, CarType, LightingPreset, Point, WeatherCondition } from '../types';

// ---------------------------------------------------------------------------
// Local progression for Draw Race (solo-first): stars per track (medals,
// never locks), first-run tutorial flag and local ghost rivals. Everything lives in
// localStorage — no server, no account, works fully offline / in Capacitor.
// ---------------------------------------------------------------------------

export const STARS_KEY = 'drawrace_f1_stars_v1';
export const TUTORIAL_KEY = 'drawrace_f1_tutorial_seen_v1';
export const GHOSTS_KEY = 'drawrace_f1_ghosts_v1';
export const LAST_TRACK_KEY = 'drawrace_f1_last_track_v1';

/**
 * Product decision (2026-12-26): ALL tracks are playable from the start.
 * Star locks made a new player see only Óvalo/Forestal and feel the game
 * had a single circuit. Stars are now pure mastery/medals per track —
 * they never gate content. Kept at 0 so any legacy check stays open.
 */
export const TRACK_UNLOCK_STARS: Record<string, number> = {
  oval: 0,
  forest: 0,
  jarama: 0,
  grandprix: 0,
  monaco: 0,
  madring: 0
};

export function loadStars(): Record<string, number> {
  try {
    const saved = localStorage.getItem(STARS_KEY);
    return saved ? (JSON.parse(saved) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function saveStars(stars: Record<string, number>): void {
  try {
    localStorage.setItem(STARS_KEY, JSON.stringify(stars));
  } catch {
    // ignore storage errors
  }
}

export function totalStars(stars: Record<string, number>): number {
  return Object.values(stars).reduce((acc, v) => acc + (v || 0), 0);
}

export function starsRequired(trackId: string): number {
  return TRACK_UNLOCK_STARS[trackId] ?? 0;
}

export function isTrackUnlocked(trackId: string, stars: Record<string, number>): boolean {
  // All tracks are always unlocked (see TRACK_UNLOCK_STARS note above).
  void trackId;
  void stars;
  return true;
}

// --- Last played track (so «¡JUGAR YA!» doesn't always land on Óvalo) ------

export function loadLastTrackId(): string | null {
  try {
    return localStorage.getItem(LAST_TRACK_KEY);
  } catch {
    return null;
  }
}

export function saveLastTrackId(trackId: string): void {
  try {
    localStorage.setItem(LAST_TRACK_KEY, trackId);
  } catch {
    // ignore storage errors
  }
}

// --- Last used race setup (mode / laps / light / weather / players) ---------
// Same pattern as the last-track memory: the wizard and «¡JUGAR YA!» resume
// the configuration the player actually used last time instead of factory
// defaults. Written by GameUI whenever a value changes; read by the store
// at boot and by GameUI for the local-only fields (numPlayers, AI style).

export const SETUP_KEY = 'drawrace_f1_setup_v1';

export interface SavedSetup {
  gameMode?: 'solo' | 'ai' | 'multiplayer';
  totalLaps?: number;
  lightingPreset?: LightingPreset;
  weather?: WeatherCondition;
  numPlayers?: number;
  aiArchetype?: AIArchetype;
}

export function loadSetup(): SavedSetup {
  try {
    const saved = localStorage.getItem(SETUP_KEY);
    if (!saved) return {};
    const parsed = JSON.parse(saved) as SavedSetup;
    // Validate defensively — a corrupt blob must never break the boot.
    const out: SavedSetup = {};
    if (parsed.gameMode === 'solo' || parsed.gameMode === 'ai' || parsed.gameMode === 'multiplayer') {
      out.gameMode = parsed.gameMode;
    }
    if (typeof parsed.totalLaps === 'number' && parsed.totalLaps >= 1 && parsed.totalLaps <= 10) {
      out.totalLaps = Math.round(parsed.totalLaps);
    }
    if (parsed.lightingPreset === 'day' || parsed.lightingPreset === 'sunset' || parsed.lightingPreset === 'night') {
      out.lightingPreset = parsed.lightingPreset;
    }
    if (parsed.weather === 'dry' || parsed.weather === 'rain') {
      out.weather = parsed.weather;
    }
    if (typeof parsed.numPlayers === 'number' && parsed.numPlayers >= 2 && parsed.numPlayers <= 4) {
      out.numPlayers = Math.round(parsed.numPlayers);
    }
    if (
      parsed.aiArchetype === 'apex_master' ||
      parsed.aiArchetype === 'aggressive' ||
      parsed.aiArchetype === 'defensive'
    ) {
      out.aiArchetype = parsed.aiArchetype;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveSetup(setup: SavedSetup): void {
  try {
    localStorage.setItem(SETUP_KEY, JSON.stringify(setup));
  } catch {
    // ignore storage errors
  }
}

/**
 * Which track the game opens on: the last one actually played when it is
 * still a valid track id, otherwise Óvalo (the tutorial track).
 */
export function resolveInitialTrackId(
  lastTrackId: string | null | undefined,
  validTrackIds: readonly string[]
): string {
  if (lastTrackId && validTrackIds.includes(lastTrackId)) return lastTrackId;
  return 'oval';
}

// --- Official track records (best single lap per track) ----------------------

export const RECORDS_KEY = 'drawrace_f1_records_v1';

export function loadRecords(): Record<string, number> {
  try {
    const saved = localStorage.getItem(RECORDS_KEY);
    return saved ? (JSON.parse(saved) as Record<string, number>) : {};
  } catch {
    return {};
  }
}

export function saveRecords(records: Record<string, number>): void {
  try {
    localStorage.setItem(RECORDS_KEY, JSON.stringify(records));
  } catch {
    // ignore storage errors
  }
}

/**
 * Pure records update: a lap only replaces the stored record when it is
 * strictly faster. Returns the (possibly unchanged) map and whether the
 * lap was a new record.
 */
export function recordIfBetter(
  records: Record<string, number>,
  trackId: string,
  lapMs: number
): { records: Record<string, number>; isRecord: boolean } {
  const prevBest = records[trackId];
  if (!prevBest || lapMs < prevBest) {
    return { records: { ...records, [trackId]: lapMs }, isRecord: true };
  }
  return { records, isRecord: false };
}

/**
 * Star rating for a finished race, calibrated against the game's own
 * "perfect lap" evaluator (getPerfectLapGuide):
 *  - 1 star: finish the race.
 *  - 2 stars: best lap within 160% of the perfect lap.
 *  - 3 stars: best lap within 128% of the perfect lap.
 * Crash penalty via chassis health at the finish: a wrecked car cannot
 * take 3 stars (health < 70 caps at 2, health < 45 caps at 1).
 */
export function computeStars(
  bestLapMs: number,
  optimalLapMs: number | null | undefined,
  chassisHealth?: number
): number {
  if (!bestLapMs || bestLapMs <= 0) return 0;
  let stars = 1;
  if (optimalLapMs && optimalLapMs > 0) {
    if (bestLapMs <= optimalLapMs * 1.6) stars = 2;
    if (bestLapMs <= optimalLapMs * 1.28) stars = 3;
  }
  if (chassisHealth !== undefined && chassisHealth !== null) {
    if (chassisHealth < 45) stars = Math.min(stars, 1);
    else if (chassisHealth < 70) stars = Math.min(stars, 2);
  }
  return stars;
}

export function starIcons(filled: number): string {
  const n = Math.max(0, Math.min(3, filled));
  return '★'.repeat(n) + '☆'.repeat(3 - n);
}

export interface StarProgress {
  /** Stars actually earned (same value computeStars returns). */
  stars: number;
  /** Star being chased next (2 or 3); null when already at 3 or unrated. */
  nextStars: number | null;
  /** 0–100: how far along the road to `nextStars` this lap already is. */
  pct: number;
  /**
   * True when the chassis-health cap — not lap time — is what blocks the
   * next star: driving faster would not earn it, arriving whole would.
   */
  cappedByHealth: boolean;
}

/**
 * Progress toward the next star, for the results screen ("vas al 64 % del
 * camino hacia la 2ª estrella"). Time progress is measured on the
 * bestLap/optimal ratio scale: toward 2★ the scale runs 3.00× (0 %) →
 * 1.60× (100 %) — the floor is deliberately generous because the guide's
 * optimal is a physics-perfect lap and a genuine first lap can sit well
 * above 2×; a flat "0 %" for a player who just earned their first star
 * would read as broken. Toward 3★ the scale runs 1.60× (0 %) → 1.28×
 * (100 %), the band every 2★ player actually lives in. Pure and
 * deterministic — same inputs as computeStars.
 */
export function starProgress(
  bestLapMs: number,
  optimalLapMs: number | null | undefined,
  chassisHealth?: number
): StarProgress {
  const stars = computeStars(bestLapMs, optimalLapMs, chassisHealth);
  if (!bestLapMs || bestLapMs <= 0 || !optimalLapMs || optimalLapMs <= 0 || stars >= 3) {
    return { stars, nextStars: null, pct: stars >= 3 ? 100 : 0, cappedByHealth: false };
  }
  const ratio = bestLapMs / optimalLapMs;
  let pct: number;
  if (stars <= 1) {
    pct = ((3.0 - ratio) / (3.0 - 1.6)) * 100;
  } else {
    pct = ((1.6 - ratio) / (1.6 - 1.28)) * 100;
  }
  pct = Math.max(0, Math.min(100, Math.round(pct)));
  const timeOnlyStars = computeStars(bestLapMs, optimalLapMs, undefined);
  return {
    stars,
    nextStars: stars + 1,
    pct,
    cappedByHealth: timeOnlyStars > stars
  };
}

// --- First-run tutorial flag ------------------------------------------------

export function tutorialSeen(): boolean {
  try {
    return localStorage.getItem(TUTORIAL_KEY) === '1';
  } catch {
    return true; // if storage is unavailable, never nag
  }
}

export function markTutorialSeen(): void {
  try {
    localStorage.setItem(TUTORIAL_KEY, '1');
  } catch {
    // ignore
  }
}

// --- Local ghost rivals ------------------------------------------------------

export interface LocalGhost {
  path: Point[];
  lapTimeMs: number;
  carType: CarType;
  color: string;
}

export function loadGhosts(): Record<string, LocalGhost> {
  try {
    const saved = localStorage.getItem(GHOSTS_KEY);
    return saved ? (JSON.parse(saved) as Record<string, LocalGhost>) : {};
  } catch {
    return {};
  }
}

/** Keep the ghost path bounded (same 260-point cap the online ranking uses). */
export function saveGhost(trackId: string, ghost: LocalGhost): void {
  try {
    const ghosts = loadGhosts();
    const step = Math.max(1, Math.floor(ghost.path.length / 260));
    const trimmed =
      ghost.path.length > 260 ? ghost.path.filter((_, i) => i % step === 0) : ghost.path;
    ghosts[trackId] = { ...ghost, path: trimmed };
    localStorage.setItem(GHOSTS_KEY, JSON.stringify(ghosts));
  } catch {
    // ignore storage errors
  }
}
