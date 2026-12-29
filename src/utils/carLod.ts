// Car LOD selection (Puerto A del plan §36.5, adaptado de la referencia de
// AI Studio v2 — su selectCarLod con histéresis, reescalado al mundo real).
//
// The real Car3D is NOT a fused model: it is 102 runtime meshes per car
// (63 `<mesh>` JSX elements; the wheel assembly renders ×4 and several
// details are .map-expanded — the "126" of earlier audits was a grep of
// `<mesh` that also counted meshStandardMaterial/meshPhysicalMaterial).
// It has deep per-part animation (steering, spinning wheels, brake glow,
// DRS flap, vertex-dent damage on shared geometries, suspension springs).
// Replacing it with the reconstruction's fused car would have meant
// rewriting all of that, so the port keeps the real car and culls DETAIL
// by camera distance instead: meshes carry a `lod-micro` / `lod-mid` name
// and Car3D toggles their visibility from the level this module selects.
// Named-mesh census (runtime, per car — see Car3D.tsx):
//   - micro detail (hidden from LOD 1): diffuser strakes ×4, pitot mast,
//     nose camera pods ×2, engine louvers ×2, nose pin-stripe, bargeboard
//     assemblies ×4, suspension arms ×4, T-cam pod ×2  → 20 meshes
//   - mid detail (hidden at LOD 2): per wheel — brake scoop, caliper,
//     sidewall disc, rim, centre nut, spokes ×3 (8 × 4 wheels = 32) —
//     plus wing mirrors ×4, halo pylon, exhaust collar → 38 meshes
// LOD 0 shows everything (close chase/onboard cameras), LOD 1 hides the
// micro set, LOD 2 also hides the mid set: 102 → 82 → 44 visible meshes.
// The silhouette (monocoque, sidepods, wings, tyres, halo, helmet) is never
// culled, and visibility toggles do not disturb any animated ref.
//
// Thresholds are WORLD units of this game (circuit 800×500): the top-down
// drawing camera sits ~500 away, the circuit/broadcast racing camera
// ~400–700, the chase camera ~25–60 and onboard ~5. So distant views land
// in LOD 2, mid shots in LOD 1 and close-ups in LOD 0, with hysteresis
// bands so a camera hovering near a boundary cannot make detail pop.

import type { QualityLevel } from './qualityGovernor';

export type CarLodLevel = 0 | 1 | 2;

export interface CarLodThresholds {
  highToMed: number;
  medToHigh: number;
  medToLow: number;
  lowToMed: number;
}

export const DEFAULT_CAR_LOD_THRESHOLDS: CarLodThresholds = {
  highToMed: 150,
  medToHigh: 120,
  medToLow: 350,
  lowToMed: 300
};

/** Runtime meshes per car in the real Car3D (verified census, §39). */
export const CAR_MESHES_PER_CAR = 102;
/** Meshes culled at each LOD (cumulative): LOD 1 hides micro, LOD 2 micro+mid. */
export const CAR_LOD_CULLED: Record<CarLodLevel, number> = { 0: 0, 1: 20, 2: 58 };

export function visibleCarMeshes(lod: CarLodLevel): number {
  return CAR_MESHES_PER_CAR - CAR_LOD_CULLED[lod];
}

export function estimateVisibleCarMeshes(lods: readonly CarLodLevel[]): number {
  let total = 0;
  for (let i = 0; i < lods.length; i++) total += visibleCarMeshes(lods[i]);
  return total;
}

/** Governor quality → coarsest LOD allowed (the governor can only coarsen). */
export function lodCapForQuality(level: QualityLevel): CarLodLevel {
  if (level === 'medium') return 1;
  if (level === 'low') return 2;
  return 0;
}

export interface CarLodOptions {
  thresholds?: CarLodThresholds;
  forcedLod?: CarLodLevel | null;
  /** Coarsest LOD allowed (e.g. from the quality governor). */
  qualityCap?: CarLodLevel;
}

/**
 * Pure LOD selector with distance hysteresis: inside a band the current
 * level sticks, so detail never pops frame-to-frame near a boundary.
 */
export function selectCarLod(
  distance: number,
  currentLod: CarLodLevel,
  options: CarLodOptions = {}
): CarLodLevel {
  const { thresholds = DEFAULT_CAR_LOD_THRESHOLDS, forcedLod = null, qualityCap = 0 } = options;

  if (forcedLod !== null && forcedLod !== undefined) return forcedLod;

  const d = Number.isFinite(distance) ? Math.max(0, distance) : thresholds.medToLow + 1;
  let next: CarLodLevel = currentLod;

  if (currentLod === 0) {
    if (d > thresholds.medToLow) next = 2;
    else if (d > thresholds.highToMed) next = 1;
  } else if (currentLod === 1) {
    if (d < thresholds.medToHigh) next = 0;
    else if (d > thresholds.medToLow) next = 2;
  } else {
    if (d < thresholds.medToHigh) next = 0;
    else if (d < thresholds.lowToMed) next = 1;
  }

  return (next < qualityCap ? qualityCap : next) as CarLodLevel;
}
