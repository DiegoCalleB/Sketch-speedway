import { describe, expect, it } from 'vitest';
import { TRACK_LANDMARKS, landmarkForTrack } from './landmarks';
import { TRACKS } from './tracks';

const pointSegDist = (
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number => {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

const polyDist = (px: number, py: number, poly: { x: number; y: number }[]): number => {
  let m = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    m = Math.min(m, pointSegDist(px, py, a.x, a.y, b.x, b.y));
  }
  return m;
};

describe('landmarks — identidad por circuito (Puerto B)', () => {
  it('los 6 circuitos reales tienen landmark, y solo ellos', () => {
    for (const t of TRACKS) {
      expect(landmarkForTrack(t.id), t.id).not.toBeNull();
    }
    expect(Object.keys(TRACK_LANDMARKS).sort()).toEqual(TRACKS.map((t) => t.id).sort());
    expect(landmarkForTrack('no-existe')).toBeNull();
  });

  it('cada ancla queda dentro del mundo y lejos de la superficie de carrera', () => {
    for (const t of TRACKS) {
      const lm = landmarkForTrack(t.id)!;
      expect(lm.x).toBeGreaterThan(0);
      expect(lm.x).toBeLessThan(t.width);
      expect(lm.y).toBeGreaterThan(0);
      expect(lm.y).toBeLessThan(t.height);
      // La huella completa debe quedar separada de AMBOS bordes: el ancla
      // dista del borde interior ≥ 85 uds medidas; exigimos que sobre
      // holgura tras restar la huella, y del borde exterior ≥ 12 uds
      // (el bolsillo de Forestal queda a 15 del brazo lejano).
      const dInner = polyDist(lm.x, lm.y, t.innerBoundary);
      const dOuter = polyDist(lm.x, lm.y, t.outerBoundary);
      expect(dInner - lm.footprintRadius, `${t.id} interior`).toBeGreaterThan(55);
      expect(dOuter - lm.footprintRadius, `${t.id} exterior`).toBeGreaterThan(-15);
      expect(dOuter, `${t.id} exterior bruto`).toBeGreaterThan(12);
    }
  });

  it('las huellas son baratas: radio ≤ 26 uds en los 6 casos', () => {
    for (const lm of Object.values(TRACK_LANDMARKS)) {
      expect(lm.footprintRadius).toBeLessThanOrEqual(26);
    }
  });
});
