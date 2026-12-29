// Frame-budget quality governor (Fase 6 del plan (b): presupuesto de frame móvil).
//
// Pure logic, no React/three imports: given a rolling frame-time EMA it
// decides a quality LEVEL (high → medium → low) with hysteresis, and maps
// each level to the two expensive knobs the old governor never touched:
//   - the effective Canvas DPR cap (fill-rate: the dominant mobile cost)
//   - the post-processing tier (full composer → reduced → direct render)
//
// Design decisions (documented in the audit, §26):
// - The governor only ever produces a TARGET level. GameCanvas applies a
//   pending target at safe moments only (loading gate up, phase change,
//   lap boundary, stroke end) so a DPR realloc or a composer rebuild never
//   lands mid-curve or mid-stroke.
// - Hysteresis: a dead zone between GOOD_FRAME_MS and BAD_FRAME_MS where
//   nothing accumulates, a long sustained-good requirement before going UP
//   (10 s) vs a shorter sustained-bad one before going DOWN (2.5 s), one
//   step at a time, and a cooldown between changes. A level can therefore
//   never oscillate frame-to-frame or bounce on a single spike.
// - It never rises above the level the session started at: on a powerful
//   desktop with healthy frames the level simply stays at 'high' forever.
// - Mobile starts from a prudent budget: DPR cap 1.5 even at 'high'
//   (a DPR-2 phone renders 4x the CSS pixels for the same scene).

export type QualityDevice = 'mobile' | 'desktop';
export type QualityLevel = 'high' | 'medium' | 'low';
export type PostTier = 'full' | 'reduced' | 'direct';

export const QUALITY_LEVELS: readonly QualityLevel[] = ['high', 'medium', 'low'];

/** EMA above this (ms) counts as "the frame budget is blown". */
export const BAD_FRAME_MS = 24;
/** EMA below this (ms) counts as "plenty of headroom". Between the two: dead zone. */
export const GOOD_FRAME_MS = 15;
/** Bad frames must persist this long before stepping down. */
export const DOWNGRADE_AFTER_MS = 2500;
/** Good frames must persist this long before stepping back up. */
export const UPGRADE_AFTER_MS = 10000;
/** Minimum time between two level changes. */
export const CHANGE_COOLDOWN_MS = 4000;
/** EMA smoothing factor, mirrors the pre-existing particle governor. */
export const EMA_ALPHA = 0.08;

export interface QualityProfile {
  /** Cap applied over the device pixel ratio for this level/device. */
  dprCap: number;
  /** Post-processing passes that survive at this level. */
  postTier: PostTier;
}

const PROFILES: Record<QualityLevel, Record<QualityDevice, QualityProfile>> = {
  high: {
    mobile: { dprCap: 1.5, postTier: 'full' },
    desktop: { dprCap: 2, postTier: 'full' }
  },
  medium: {
    mobile: { dprCap: 1.25, postTier: 'reduced' },
    desktop: { dprCap: 1.5, postTier: 'reduced' }
  },
  low: {
    mobile: { dprCap: 1, postTier: 'direct' },
    desktop: { dprCap: 1.25, postTier: 'direct' }
  }
};

export function qualityForLevel(level: QualityLevel, device: QualityDevice): QualityProfile {
  return PROFILES[level][device];
}

// ---------------------------------------------------------------------------
// Phase render profile (Puerto C del plan §36.5, referencia: el
// getRenderProfile por fase de la reconstrucción de AI Studio v2).
//
// The top-down DRAWING view is the most expensive frame in the game (§20.1.1):
// it frames the whole circuit with the full racing pipeline, yet the scene
// there is essentially static — cars sit on the grid, the sun does not move,
// and the only motion is the camera follow and the stroke being drawn. The
// racing profile therefore wastes three things in that phase:
//   - fill rate: it renders at the racing DPR cap (1.5 mobile / 2 desktop);
//   - a full shadow-map depth pass of the whole ±475-extent scene per frame;
//   - the post-processing composer (bloom/CAS) where the governor allows it.
// The drawing profile caps DPR at DRAW_DPR_CAP, forces the direct post tier
// (the two-layer direct render, no composer) and FREEZES the shadow map:
// GameCanvas renders it once (needsUpdate) and stops re-rendering it while
// drawing. A frozen map is visually exact here — static light, static cars —
// and it avoids the material recompiles a castShadow toggle would cause at
// every phase flip. Racing keeps the governor's own profile untouched.
// Frameloop 'demand' was considered and deliberately NOT adopted: the drawing
// camera follows the stroke tip with smoothed motion and weather/particles
// animate continuously, so demand rendering would freeze visible animation
// unless every consumer invalidated — parked in the audit (§39) instead.
// ---------------------------------------------------------------------------

export type GamePhaseKind = 'drawing' | 'racing';

/** DPR cap while drawing: below every racing cap except 'low' mobile (1). */
export const DRAW_DPR_CAP = 1.25;

export interface PhaseRenderProfile {
  /** DPR cap for the phase (before clamping by the device ratio). */
  dprCap: number;
  /** Post-processing tier for the phase. */
  postTier: PostTier;
  /** True while drawing: render the shadow map once and freeze it. */
  freezeShadowMap: boolean;
}

export function phaseRenderProfile(
  level: QualityLevel,
  device: QualityDevice,
  phase: GamePhaseKind
): PhaseRenderProfile {
  const base = qualityForLevel(level, device);
  if (phase === 'racing') {
    return { dprCap: base.dprCap, postTier: base.postTier, freezeShadowMap: false };
  }
  return {
    dprCap: Math.min(base.dprCap, DRAW_DPR_CAP),
    postTier: 'direct',
    freezeShadowMap: true
  };
}

/** Effective Canvas DPR for a phase: device ratio clamped by the phase cap. */
export function effectivePhaseDpr(
  level: QualityLevel,
  device: QualityDevice,
  phase: GamePhaseKind,
  devicePixelRatio: number
): number {
  const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.max(1, Math.min(ratio, phaseRenderProfile(level, device, phase).dprCap));
}

/** Effective Canvas DPR: the device ratio clamped by the level's cap, never below 1. */
export function effectiveDpr(
  level: QualityLevel,
  device: QualityDevice,
  devicePixelRatio: number
): number {
  const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return Math.max(1, Math.min(ratio, qualityForLevel(level, device).dprCap));
}

export interface GovernorState {
  /** Current target level. */
  level: QualityLevel;
  /** Level the session started at: the governor never rises above it. */
  initialLevel: QualityLevel;
  /** Timestamp since when frames have been continuously bad (null = not bad now). */
  badSince: number | null;
  /** Timestamp since when frames have been continuously good (null = not good now). */
  goodSince: number | null;
  /** Timestamp of the last level change (cooldown anchor). */
  lastChangeAt: number;
}

export function createGovernorState(now: number): GovernorState {
  return {
    level: 'high',
    initialLevel: 'high',
    badSince: null,
    goodSince: null,
    // Anchor the cooldown at creation so a level change can never happen in
    // the first CHANGE_COOLDOWN_MS of a session (the warmup gate is up then
    // anyway, and early frames are compile spikes, not steady state).
    lastChangeAt: now
  };
}

/**
 * One governor step. `emaMs` is the rolling frame-time average and `now` a
 * monotonic timestamp (performance.now). Returns a NEW state when anything
 * changed and the SAME state object when nothing did, so callers can cheaply
 * detect a new target level.
 */
export function stepGovernor(state: GovernorState, emaMs: number, now: number): GovernorState {
  let { level, badSince, goodSince, lastChangeAt } = state;

  if (emaMs > BAD_FRAME_MS) {
    if (badSince === null) badSince = now;
    goodSince = null;
  } else if (emaMs < GOOD_FRAME_MS) {
    if (goodSince === null) goodSince = now;
    badSince = null;
  } else {
    // Dead zone: neither bad nor good — timers reset, level untouched.
    badSince = null;
    goodSince = null;
  }

  const cooldownOver = now - lastChangeAt >= CHANGE_COOLDOWN_MS;
  const idx = QUALITY_LEVELS.indexOf(level);

  if (
    cooldownOver &&
    badSince !== null &&
    now - badSince >= DOWNGRADE_AFTER_MS &&
    idx < QUALITY_LEVELS.length - 1
  ) {
    level = QUALITY_LEVELS[idx + 1];
    lastChangeAt = now;
    badSince = null;
    goodSince = null;
  } else if (
    cooldownOver &&
    goodSince !== null &&
    now - goodSince >= UPGRADE_AFTER_MS &&
    idx > QUALITY_LEVELS.indexOf(state.initialLevel)
  ) {
    level = QUALITY_LEVELS[idx - 1];
    lastChangeAt = now;
    badSince = null;
    goodSince = null;
  }

  if (
    level === state.level &&
    badSince === state.badSince &&
    goodSince === state.goodSince &&
    lastChangeAt === state.lastChangeAt
  ) {
    return state;
  }
  return { ...state, level, badSince, goodSince, lastChangeAt };
}

/**
 * Rolling frame-time EMA with the same sample filter as the pre-existing
 * particle governor: samples outside (4 ms, 120 ms) are ignored — they are
 * tab-switch gaps or timer noise, not rendering cost.
 */
export function updateFrameEma(prevEma: number, dtMs: number): number {
  if (!(dtMs > 4 && dtMs < 120)) return prevEma;
  return prevEma * (1 - EMA_ALPHA) + dtMs * EMA_ALPHA;
}
