import {
  SETUP_KEY,
  loadRecords,
  loadSetup,
  loadStars,
  resolveInitialTrackId,
  totalStars,
  tutorialSeen,
  type SavedSetup
} from './progress';
import type { LightingPreset, WeatherCondition } from '../types';

// ---------------------------------------------------------------------------
// Fase 2 del plan (b) — «Primera partida guiada» (2026-12-27).
//
// Two pieces of pure, testable logic:
//
// 1) NOVICE DETECTION + BOOT DEFAULTS. A player is a novice only on the very
//    first run of their life: no saved setup (drawrace_f1_setup_v1), no track
//    records, no stars and the guided-tutorial flag not seen. A novice boots
//    into the gentle version of the game — contrarreloj (solo), 1 lap, Óvalo —
//    instead of the factory defaults (Vs IA, 3 laps). The moment they save a
//    setup or finish their first race, records/stars/setup exist and the
//    normal "remembered setup" behaviour takes over. A veteran's saved setup
//    is NEVER overridden: resolveBootConfig returns it verbatim.
//
// 2) GUIDED TUTORIAL STATE MACHINE (2 short steps during the first drawing
//    phase). Final semantics of the existing flag drawrace_f1_tutorial_seen_v1:
//    it is marked seen ONLY when the player completes their first lap or
//    explicitly skips the tutorial. Starting a stroke no longer marks it
//    (that was the old one-line behaviour: the help vanished forever at the
//    first valid stroke). If the first stroke is erased by an error, the
//    help comes back to step 1 — it is not lost.
// ---------------------------------------------------------------------------

export interface PlayerHistory {
  hasSavedSetup: boolean;
  hasRecords: boolean;
  hasStars: boolean;
  tutorialSeen: boolean;
}

export function isNovicePlayer(history: PlayerHistory): boolean {
  return !history.hasSavedSetup && !history.hasRecords && !history.hasStars && !history.tutorialSeen;
}

export const NOVICE_TRACK_ID = 'oval';

export interface BootConfig {
  gameMode: 'solo' | 'ai' | 'multiplayer';
  totalLaps: number;
  lightingPreset: LightingPreset;
  weather: WeatherCondition;
  trackId: string;
  isNovice: boolean;
}

/**
 * Resolve the configuration the game boots with.
 * - Novice: solo / 1 lap / Óvalo (light & weather stay at the defaults,
 *   because by definition there is no saved setup to resume).
 * - Veteran: EXACTLY the saved setup (or the old factory defaults when a
 *   field was never saved) and the last played track — unchanged behaviour.
 */
export function resolveBootConfig(
  history: PlayerHistory,
  savedSetup: SavedSetup,
  lastTrackId: string | null | undefined,
  validTrackIds: readonly string[]
): BootConfig {
  const lightingPreset = savedSetup.lightingPreset ?? 'day';
  const weather = savedSetup.weather ?? 'dry';
  if (isNovicePlayer(history)) {
    return {
      gameMode: 'solo',
      totalLaps: 1,
      lightingPreset,
      weather,
      trackId: NOVICE_TRACK_ID,
      isNovice: true
    };
  }
  return {
    gameMode: savedSetup.gameMode ?? 'ai',
    totalLaps: savedSetup.totalLaps ?? 3,
    lightingPreset,
    weather,
    trackId: resolveInitialTrackId(lastTrackId, validTrackIds),
    isNovice: false
  };
}

/** Raw presence of a saved setup blob (an empty/corrupt blob is not a setup). */
export function hasSavedSetupStored(): boolean {
  try {
    const raw = localStorage.getItem(SETUP_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as unknown;
    return !!parsed && typeof parsed === 'object' && Object.keys(parsed as object).length > 0;
  } catch {
    return false;
  }
}

/** Snapshot of everything that proves the player has played before. */
export function loadPlayerHistory(): PlayerHistory {
  return {
    hasSavedSetup: hasSavedSetupStored(),
    hasRecords: Object.keys(loadRecords()).length > 0,
    hasStars: totalStars(loadStars()) > 0,
    // tutorialSeen() already fails safe (true) when storage is unavailable,
    // so a storage-less boot behaves like a veteran's, never nagging.
    tutorialSeen: tutorialSeen()
  };
}

// --- Guided tutorial (2 steps) ----------------------------------------------

export type GuidedTutorialStep = 'speed' | 'sectors' | 'done';
export type GuidedTutorialEvent = 'strokeStarted' | 'strokeErased' | 'lapCompleted' | 'skipped';

export function initialGuidedStep(seen: boolean): GuidedTutorialStep {
  return seen ? 'done' : 'speed';
}

/**
 * Step transitions:
 * - strokeStarted: step 1 (finger speed = car speed) → step 2 (sectors/meta).
 *   Does NOT mark the tutorial seen.
 * - strokeErased: the stroke was wiped by an error before any lap was saved →
 *   back to step 1, still not seen. The help reappears instead of being lost.
 * - lapCompleted: first lap saved → done, mark seen.
 * - skipped: explicit skip → done, mark seen.
 */
export function advanceGuidedTutorial(
  step: GuidedTutorialStep,
  event: GuidedTutorialEvent
): { step: GuidedTutorialStep; markSeen: boolean } {
  if (step === 'done') return { step: 'done', markSeen: false };
  switch (event) {
    case 'strokeStarted':
      return { step: step === 'speed' ? 'sectors' : step, markSeen: false };
    case 'strokeErased':
      return { step: 'speed', markSeen: false };
    case 'lapCompleted':
    case 'skipped':
      return { step: 'done', markSeen: true };
  }
}

// Re-exported so the store can resolve its boot config from one module.
export { loadSetup };
