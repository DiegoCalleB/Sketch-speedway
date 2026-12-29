import { describe, expect, it } from 'vitest';
import {
  BAD_FRAME_MS,
  CHANGE_COOLDOWN_MS,
  DOWNGRADE_AFTER_MS,
  GOOD_FRAME_MS,
  UPGRADE_AFTER_MS,
  DRAW_DPR_CAP,
  createGovernorState,
  effectiveDpr,
  effectivePhaseDpr,
  phaseRenderProfile,
  qualityForLevel,
  stepGovernor,
  updateFrameEma,
  type GovernorState
} from './qualityGovernor';

/** Feed the governor a constant EMA in 500 ms steps and return the end state. */
const feed = (state: GovernorState, emaMs: number, fromMs: number, toMs: number): GovernorState => {
  let s = state;
  for (let t = fromMs; t <= toMs; t += 500) {
    s = stepGovernor(s, emaMs, t);
  }
  return s;
};

describe('qualityForLevel / effectiveDpr', () => {
  it('mobile starts from a prudent budget: DPR cap 1.5 at high', () => {
    expect(qualityForLevel('high', 'mobile').dprCap).toBe(1.5);
    expect(effectiveDpr('high', 'mobile', 3)).toBe(1.5);
    expect(effectiveDpr('high', 'mobile', 2)).toBe(1.5);
  });

  it('desktop keeps DPR cap 2 at high and never exceeds the device ratio', () => {
    expect(qualityForLevel('high', 'desktop').dprCap).toBe(2);
    expect(effectiveDpr('high', 'desktop', 2)).toBe(2);
    expect(effectiveDpr('high', 'desktop', 1.25)).toBe(1.25);
  });

  it('each step down lowers the DPR cap on both devices', () => {
    for (const device of ['mobile', 'desktop'] as const) {
      const caps = (['high', 'medium', 'low'] as const).map(
        (l) => qualityForLevel(l, device).dprCap
      );
      expect(caps[0]).toBeGreaterThan(caps[1]);
      expect(caps[1]).toBeGreaterThanOrEqual(caps[2]);
      expect(caps[2]).toBeGreaterThanOrEqual(1);
    }
    expect(effectiveDpr('low', 'mobile', 3)).toBe(1);
    expect(effectiveDpr('medium', 'mobile', 3)).toBe(1.25);
    expect(effectiveDpr('medium', 'desktop', 3)).toBe(1.5);
    expect(effectiveDpr('low', 'desktop', 3)).toBe(1.25);
  });

  it('post tiers degrade full → reduced → direct', () => {
    expect(qualityForLevel('high', 'mobile').postTier).toBe('full');
    expect(qualityForLevel('high', 'desktop').postTier).toBe('full');
    expect(qualityForLevel('medium', 'mobile').postTier).toBe('reduced');
    expect(qualityForLevel('medium', 'desktop').postTier).toBe('reduced');
    expect(qualityForLevel('low', 'mobile').postTier).toBe('direct');
    expect(qualityForLevel('low', 'desktop').postTier).toBe('direct');
  });

  it('effectiveDpr guards against broken device ratios', () => {
    expect(effectiveDpr('high', 'desktop', 0)).toBe(1);
    expect(effectiveDpr('high', 'desktop', Number.NaN)).toBe(1);
  });
});

describe('phaseRenderProfile (Puerto C: perfil de fase de dibujo)', () => {
  it('racing is exactly the governor profile, shadow map live', () => {
    for (const level of ['high', 'medium', 'low'] as const) {
      for (const device of ['mobile', 'desktop'] as const) {
        const p = phaseRenderProfile(level, device, 'racing');
        expect(p.dprCap).toBe(qualityForLevel(level, device).dprCap);
        expect(p.postTier).toBe(qualityForLevel(level, device).postTier);
        expect(p.freezeShadowMap).toBe(false);
      }
    }
  });

  it('drawing caps DPR at DRAW_DPR_CAP and never raises a lower racing cap', () => {
    expect(phaseRenderProfile('high', 'mobile', 'drawing').dprCap).toBe(DRAW_DPR_CAP);
    expect(phaseRenderProfile('high', 'desktop', 'drawing').dprCap).toBe(DRAW_DPR_CAP);
    expect(phaseRenderProfile('medium', 'desktop', 'drawing').dprCap).toBe(DRAW_DPR_CAP);
    // 'low' mobile already caps at 1: drawing must not raise it back up.
    expect(phaseRenderProfile('low', 'mobile', 'drawing').dprCap).toBe(1);
    expect(phaseRenderProfile('low', 'desktop', 'drawing').dprCap).toBe(DRAW_DPR_CAP);
  });

  it('drawing forces the direct post tier and freezes the shadow map at every level', () => {
    for (const level of ['high', 'medium', 'low'] as const) {
      for (const device of ['mobile', 'desktop'] as const) {
        const p = phaseRenderProfile(level, device, 'drawing');
        expect(p.postTier).toBe('direct');
        expect(p.freezeShadowMap).toBe(true);
      }
    }
  });

  it('effectivePhaseDpr clamps by the phase cap and guards broken ratios', () => {
    expect(effectivePhaseDpr('high', 'mobile', 'drawing', 3)).toBe(DRAW_DPR_CAP);
    expect(effectivePhaseDpr('high', 'mobile', 'racing', 3)).toBe(1.5);
    expect(effectivePhaseDpr('high', 'desktop', 'drawing', 1.1)).toBe(1.1);
    expect(effectivePhaseDpr('low', 'mobile', 'drawing', 3)).toBe(1);
    expect(effectivePhaseDpr('high', 'desktop', 'drawing', 0)).toBe(1);
    expect(effectivePhaseDpr('high', 'desktop', 'drawing', Number.NaN)).toBe(1);
  });
});

describe('stepGovernor', () => {
  it('healthy frames keep the starting level (powerful desktop never drops)', () => {
    const s = feed(createGovernorState(0), 12, 0, 60000);
    expect(s.level).toBe('high');
  });

  it('a brief bad spike does not drop the level', () => {
    // Bad for only 1.5 s (< DOWNGRADE_AFTER_MS), then healthy again.
    let s = feed(createGovernorState(0), BAD_FRAME_MS + 6, 0, 1500);
    s = feed(s, 12, 2000, 20000);
    expect(s.level).toBe('high');
  });

  it('sustained bad frames drop exactly one step after the dwell + cooldown', () => {
    const s = feed(createGovernorState(0), BAD_FRAME_MS + 6, 0, CHANGE_COOLDOWN_MS + DOWNGRADE_AFTER_MS);
    expect(s.level).toBe('medium');
  });

  it('continued bad frames keep dropping, one step at a time, down to low and no further', () => {
    const s = feed(createGovernorState(0), 40, 0, 120000);
    expect(s.level).toBe('low');
  });

  it('respects the cooldown: two drops cannot happen back to back', () => {
    // The first drop lands as soon as cooldown (4 s from creation) and the
    // bad-dwell (2.5 s) are both satisfied: t = 4000.
    const s = feed(createGovernorState(0), 40, 0, CHANGE_COOLDOWN_MS);
    expect(s.level).toBe('medium');
    // Frames stay terrible and the bad-dwell is met again at t = 7000, but
    // the cooldown from the t=4000 change blocks any second drop until 8000.
    const s2 = feed(s, 40, CHANGE_COOLDOWN_MS + 500, CHANGE_COOLDOWN_MS * 2 - 500);
    expect(s2.level).toBe('medium');
  });

  it('does not oscillate: dead-zone frames reset both timers and never change the level', () => {
    const midMs = (BAD_FRAME_MS + GOOD_FRAME_MS) / 2;
    let s = feed(createGovernorState(0), 40, 0, CHANGE_COOLDOWN_MS + DOWNGRADE_AFTER_MS);
    expect(s.level).toBe('medium');
    // Alternate dead-zone and good frames for a long time: no upgrade,
    // because "good" never persists for UPGRADE_AFTER_MS continuously.
    for (let t = 10000; t <= 70000; t += 1000) {
      s = stepGovernor(s, t % 2000 === 0 ? 12 : midMs, t);
    }
    expect(s.level).toBe('medium');
  });

  it('a short good spell after a drop does not bounce back up', () => {
    let s = feed(createGovernorState(0), 40, 0, CHANGE_COOLDOWN_MS + DOWNGRADE_AFTER_MS);
    expect(s.level).toBe('medium');
    // 5 s of great frames (< UPGRADE_AFTER_MS): still medium.
    s = feed(s, 10, 10000, 15000);
    expect(s.level).toBe('medium');
  });

  it('sustained good frames recover one step, never above the starting level', () => {
    let s = feed(createGovernorState(0), 40, 0, 30000);
    expect(s.level).toBe('low');
    s = feed(s, 10, 30500, 30500 + UPGRADE_AFTER_MS + CHANGE_COOLDOWN_MS + 1000);
    expect(s.level).toBe('medium');
    s = feed(s, 10, 60000, 60000 + UPGRADE_AFTER_MS + CHANGE_COOLDOWN_MS + 1000);
    expect(s.level).toBe('high');
    // And it can never go above the initial level no matter how good it gets.
    s = feed(s, 8, 90000, 180000);
    expect(s.level).toBe('high');
  });

  it('returns the same state object when nothing changed', () => {
    const s0 = createGovernorState(0);
    const s1 = stepGovernor(s0, 16.7, 100);
    expect(s1).toBe(s0);
  });
});

describe('updateFrameEma', () => {
  it('moves the average toward the sample', () => {
    const ema = updateFrameEma(16.67, 33.34);
    expect(ema).toBeGreaterThan(16.67);
    expect(ema).toBeLessThan(33.34);
  });

  it('ignores out-of-range samples (tab switches, timer noise)', () => {
    expect(updateFrameEma(16.67, 4)).toBe(16.67);
    expect(updateFrameEma(16.67, 120)).toBe(16.67);
    expect(updateFrameEma(16.67, 500)).toBe(16.67);
    expect(updateFrameEma(16.67, 0)).toBe(16.67);
  });
});
