import { Particle } from '../types';

/**
 * Finish-line confetti — purely cosmetic celebration burst.
 *
 * Adapted from the AI Studio v2 reference (TrackParticles) to this game's
 * existing particle architecture: particles live in the shared Particle[]
 * pool simulated by GameCanvas, and SmokeParticles renders each kind.
 * Dust and sparks from that same reference already exist here in richer
 * form (off-track gravel dust §5, skid-block sparks §4 of the race loop),
 * so only the confetti burst — the one piece the game lacked — is ported.
 *
 * Budget: a single burst of at most CONFETTI_MAX_BURST pieces, scaled by
 * the adaptive quality scale the governor already maintains, rendered as
 * ONE extra InstancedMesh draw call. Zero per-frame allocation beyond the
 * burst itself.
 */

// Festive palette anchored on the game's own identity (amber → emerald CTA).
export const CONFETTI_COLORS = [
  '#f59e0b',
  '#10b981',
  '#ef4444',
  '#38bdf8',
  '#f8fafc',
  '#fbbf24'
] as const;

export const CONFETTI_MAX_BURST = 64;
export const CONFETTI_MIN_BURST = 24;
// Pool cap in the renderer; bursts are also capped by the burst count.
export const CONFETTI_POOL = 128;

// Paper terminal fall speed in the sim's z units (vz is integrated with a
// 0.25 factor in the particle loop, so this is a gentle flutter, not a drop).
const CONFETTI_TERMINAL_VZ = -0.55;
const CONFETTI_GRAVITY = 0.055;
const CONFETTI_FLOOR_Z = 0.12;

/** Number of confetti pieces for a burst, scaled by the adaptive quality scale. */
export const confettiBurstCount = (qualityScale: number): number => {
  if (!Number.isFinite(qualityScale)) return CONFETTI_MIN_BURST;
  const scaled = Math.round(CONFETTI_MAX_BURST * qualityScale);
  return Math.max(CONFETTI_MIN_BURST, Math.min(CONFETTI_MAX_BURST, scaled));
};

/**
 * Build the burst particles at a track-plane position (the finish line,
 * where the focused car just crossed). Pure apart from the injectable RNG
 * so tests can drive it deterministically.
 */
export const createConfettiBurst = (
  x: number,
  y: number,
  qualityScale: number,
  rng: () => number = Math.random
): Particle[] => {
  const count = confettiBurstCount(qualityScale);
  const out: Particle[] = [];
  for (let i = 0; i < count; i++) {
    const angle = rng() * Math.PI * 2;
    const spread = 1.2 + rng() * 4.2;
    out.push({
      x: x + (rng() - 0.5) * 7,
      y: y + (rng() - 0.5) * 7,
      z: 1.6 + rng() * 2.6,
      vx: Math.cos(angle) * spread,
      vy: Math.sin(angle) * spread,
      vz: 2.3 + rng() * 2.1,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      size: 1.15 + rng() * 0.8,
      alpha: 1.0,
      life: 0,
      maxLife: 115 + rng() * 55,
      kind: 'confetti',
      rotX: rng() * Math.PI,
      rotY: rng() * Math.PI,
      rotZ: rng() * Math.PI,
      vRotX: (rng() - 0.5) * 0.55,
      vRotY: (rng() - 0.5) * 0.55,
      vRotZ: (rng() - 0.5) * 0.55
    });
  }
  return out;
};

/**
 * One flutter step for a confetti piece. The shared particle loop has
 * already integrated x/y with the current velocity; this step applies
 * horizontal drag, the soft gravity towards a paper-like terminal fall
 * speed, the tumble rotation, and the floor rest (paper lands, no bounce).
 * Mutates and returns the particle, matching the loop's style.
 */
export const stepConfettiParticle = (p: Particle, dtFactor: number): Particle => {
  const drag = Math.pow(0.985, dtFactor);
  p.vx *= drag;
  p.vy *= drag;

  p.vz = Math.max(
    CONFETTI_TERMINAL_VZ,
    (p.vz ?? 0) - CONFETTI_GRAVITY * dtFactor
  );
  p.z = (p.z ?? 1.0) + (p.vz ?? 0) * dtFactor * 0.25;

  if (p.z <= CONFETTI_FLOOR_Z) {
    // Landed: settle flat and stop tumbling.
    p.z = CONFETTI_FLOOR_Z;
    p.vz = 0;
    p.vRotX = 0;
    p.vRotY = 0;
    p.vRotZ = 0;
  } else {
    p.rotX = (p.rotX ?? 0) + (p.vRotX ?? 0) * dtFactor;
    p.rotY = (p.rotY ?? 0) + (p.vRotY ?? 0) * dtFactor;
    p.rotZ = (p.rotZ ?? 0) + (p.vRotZ ?? 0) * dtFactor;
  }
  return p;
};
