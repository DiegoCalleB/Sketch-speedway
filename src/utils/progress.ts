import type { CarType, Point } from '../types';

// ---------------------------------------------------------------------------
// Local progression for Draw Race (solo-first): stars per track, unlocks,
// first-run tutorial flag and local ghost rivals. Everything lives in
// localStorage — no server, no account, works fully offline / in Capacitor.
// ---------------------------------------------------------------------------

export const STARS_KEY = 'drawrace_f1_stars_v1';
export const TUTORIAL_KEY = 'drawrace_f1_tutorial_seen_v1';
export const GHOSTS_KEY = 'drawrace_f1_ghosts_v1';

/**
 * Unlock order (by total stars earned across all tracks):
 * Óvalo and Forestal are open from the start (learning + first fun),
 * Jarama asks for a little practice, Monza rewards consistency and the two
 * hard street circuits are the endgame.
 */
export const TRACK_UNLOCK_STARS: Record<string, number> = {
  oval: 0,
  forest: 0,
  jarama: 3,
  grandprix: 6,
  monaco: 9,
  madring: 9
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
  return totalStars(stars) >= starsRequired(trackId);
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
