import { describe, it, expect } from 'vitest';
import {
  CONFETTI_COLORS,
  CONFETTI_MAX_BURST,
  CONFETTI_MIN_BURST,
  confettiBurstCount,
  createConfettiBurst,
  stepConfettiParticle
} from './confetti';
import { Particle } from '../types';

// Deterministic RNG (mulberry32) so burst shape assertions are stable.
const seededRng = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

describe('confettiBurstCount — presupuesto por escala de calidad', () => {
  it('a calidad plena lanza el máximo del presupuesto', () => {
    expect(confettiBurstCount(1)).toBe(CONFETTI_MAX_BURST);
  });

  it('escala linealmente con la calidad adaptativa', () => {
    expect(confettiBurstCount(0.5)).toBe(32);
    expect(confettiBurstCount(0.75)).toBe(48);
  });

  it('nunca baja del mínimo ni sube del máximo', () => {
    expect(confettiBurstCount(0)).toBe(CONFETTI_MIN_BURST);
    expect(confettiBurstCount(0.1)).toBe(CONFETTI_MIN_BURST);
    expect(confettiBurstCount(2)).toBe(CONFETTI_MAX_BURST);
  });

  it('una escala rota (NaN) cae al mínimo seguro', () => {
    expect(confettiBurstCount(NaN)).toBe(CONFETTI_MIN_BURST);
  });
});

describe('createConfettiBurst — la ráfaga de meta', () => {
  it('crea exactamente el número presupuestado de piezas, todas confeti', () => {
    const burst = createConfettiBurst(100, 200, 1, seededRng(7));
    expect(burst).toHaveLength(CONFETTI_MAX_BURST);
    expect(burst.every((p) => p.kind === 'confetti')).toBe(true);
    expect(burst.every((p) => p.life === 0 && p.alpha === 1)).toBe(true);
  });

  it('respeta el presupuesto reducido a media calidad', () => {
    const burst = createConfettiBurst(0, 0, 0.5, seededRng(3));
    expect(burst).toHaveLength(32);
  });

  it('nace alrededor del punto de meta, en el aire y subiendo', () => {
    const burst = createConfettiBurst(100, 200, 1, seededRng(11));
    for (const p of burst) {
      expect(Math.abs(p.x - 100)).toBeLessThanOrEqual(3.5);
      expect(Math.abs(p.y - 200)).toBeLessThanOrEqual(3.5);
      expect(p.z).toBeGreaterThanOrEqual(1.6);
      expect(p.z).toBeLessThanOrEqual(4.2);
      expect(p.vz).toBeGreaterThanOrEqual(2.3);
      expect(p.vz).toBeLessThanOrEqual(4.4);
    }
  });

  it('usa solo colores de la paleta y vidas de celebración (no destellos)', () => {
    const burst = createConfettiBurst(0, 0, 1, seededRng(21));
    for (const p of burst) {
      expect(CONFETTI_COLORS).toContain(p.color);
      expect(p.maxLife).toBeGreaterThanOrEqual(115);
      expect(p.maxLife).toBeLessThanOrEqual(170);
      expect(p.size).toBeGreaterThanOrEqual(1.15);
      expect(p.size).toBeLessThanOrEqual(1.95);
    }
  });

  it('reparte los colores de la paleta en rotación', () => {
    const burst = createConfettiBurst(0, 0, 1, seededRng(5));
    const used = new Set(burst.map((p) => p.color));
    expect(used.size).toBe(CONFETTI_COLORS.length);
  });
});

describe('stepConfettiParticle — aleteo del papel', () => {
  const base = (): Particle => ({
    x: 0,
    y: 0,
    z: 4,
    vx: 4,
    vy: -2,
    vz: 3,
    color: '#f59e0b',
    size: 1.5,
    alpha: 1,
    life: 0,
    maxLife: 140,
    kind: 'confetti',
    rotX: 0,
    rotY: 0,
    rotZ: 0,
    vRotX: 0.3,
    vRotY: -0.2,
    vRotZ: 0.1
  });

  it('la gravedad suave frena la subida y acaba en caída terminal de papel', () => {
    const p = base();
    // ~65 pasos para llegar a la terminal desde vz=3; a los 90 sigue en el aire.
    for (let i = 0; i < 90; i++) stepConfettiParticle(p, 1);
    expect(p.vz).toBeCloseTo(-0.55, 5);
    expect(p.z).toBeGreaterThan(1);
  });

  it('nunca cae más rápido que la velocidad terminal', () => {
    const p = base();
    p.vz = -9;
    stepConfettiParticle(p, 1);
    expect(p.vz).toBe(-0.55);
  });

  it('el arrastre horizontal reduce la velocidad sin invertirla', () => {
    const p = base();
    const vx0 = p.vx;
    stepConfettiParticle(p, 1);
    expect(p.vx).toBeLessThan(vx0);
    expect(p.vx).toBeGreaterThan(0);
  });

  it('aletea: la rotación avanza mientras está en el aire', () => {
    const p = base();
    stepConfettiParticle(p, 1);
    expect(p.rotX).toBeCloseTo(0.3, 5);
    expect(p.rotY).toBeCloseTo(-0.2, 5);
  });

  it('al tocar el suelo se posa: sin rebote y sin seguir girando', () => {
    const p = base();
    p.z = 0.13;
    p.vz = -0.55;
    stepConfettiParticle(p, 1);
    expect(p.z).toBe(0.12);
    expect(p.vz).toBe(0);
    const rotX = p.rotX;
    stepConfettiParticle(p, 1);
    expect(p.z).toBe(0.12);
    expect(p.rotX).toBe(rotX);
  });

  it('con dtFactor grande no atraviesa el suelo ni se desboca', () => {
    const p = base();
    p.z = 0.4;
    p.vz = -0.55;
    stepConfettiParticle(p, 4);
    expect(p.z).toBe(0.12);
    expect(Number.isFinite(p.vx)).toBe(true);
  });
});
