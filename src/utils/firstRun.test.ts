import { beforeEach, describe, expect, it } from 'vitest';
import {
  advanceGuidedTutorial,
  hasSavedSetupStored,
  initialGuidedStep,
  isNovicePlayer,
  loadPlayerHistory,
  resolveBootConfig,
  type PlayerHistory
} from './firstRun';
import { RECORDS_KEY, SETUP_KEY, STARS_KEY, TUTORIAL_KEY } from './progress';
import { TRACKS } from './tracks';

const TRACK_IDS = TRACKS.map((t) => t.id);
const EMPTY: PlayerHistory = {
  hasSavedSetup: false,
  hasRecords: false,
  hasStars: false,
  tutorialSeen: false
};

beforeEach(() => {
  localStorage.clear();
});

// --- Novice detection --------------------------------------------------------

describe('isNovicePlayer', () => {
  it('a player with no trace of previous play is a novice', () => {
    expect(isNovicePlayer(EMPTY)).toBe(true);
  });

  it('a saved setup means NOT a novice', () => {
    expect(isNovicePlayer({ ...EMPTY, hasSavedSetup: true })).toBe(false);
  });

  it('track records mean NOT a novice', () => {
    expect(isNovicePlayer({ ...EMPTY, hasRecords: true })).toBe(false);
  });

  it('earned stars mean NOT a novice', () => {
    expect(isNovicePlayer({ ...EMPTY, hasStars: true })).toBe(false);
  });

  it('a seen tutorial means NOT a novice', () => {
    expect(isNovicePlayer({ ...EMPTY, tutorialSeen: true })).toBe(false);
  });
});

// --- Boot configuration ------------------------------------------------------

describe('resolveBootConfig', () => {
  it('novice boots into solo, 1 lap, Óvalo', () => {
    const cfg = resolveBootConfig(EMPTY, {}, null, TRACK_IDS);
    expect(cfg.isNovice).toBe(true);
    expect(cfg.gameMode).toBe('solo');
    expect(cfg.totalLaps).toBe(1);
    expect(cfg.trackId).toBe('oval');
  });

  it('novice defaults win even over a stray last-track id', () => {
    const cfg = resolveBootConfig(EMPTY, {}, 'monaco', TRACK_IDS);
    expect(cfg.trackId).toBe('oval');
    expect(cfg.gameMode).toBe('solo');
    expect(cfg.totalLaps).toBe(1);
  });

  it("a veteran's saved setup is returned verbatim, never overridden", () => {
    const cfg = resolveBootConfig(
      { ...EMPTY, hasSavedSetup: true },
      { gameMode: 'ai', totalLaps: 5, lightingPreset: 'night', weather: 'rain' },
      'monaco',
      TRACK_IDS
    );
    expect(cfg.isNovice).toBe(false);
    expect(cfg.gameMode).toBe('ai');
    expect(cfg.totalLaps).toBe(5);
    expect(cfg.lightingPreset).toBe('night');
    expect(cfg.weather).toBe('rain');
    expect(cfg.trackId).toBe('monaco');
  });

  it('a veteran with records but no setup keeps the old factory defaults (Vs IA, 3 laps)', () => {
    const cfg = resolveBootConfig({ ...EMPTY, hasRecords: true }, {}, 'jarama', TRACK_IDS);
    expect(cfg.isNovice).toBe(false);
    expect(cfg.gameMode).toBe('ai');
    expect(cfg.totalLaps).toBe(3);
    expect(cfg.trackId).toBe('jarama');
  });

  it('a veteran with an unknown last track falls back to Óvalo but keeps their mode/laps', () => {
    const cfg = resolveBootConfig(
      { ...EMPTY, hasStars: true },
      { gameMode: 'multiplayer', totalLaps: 2 },
      'no-existe',
      TRACK_IDS
    );
    expect(cfg.trackId).toBe('oval');
    expect(cfg.gameMode).toBe('multiplayer');
    expect(cfg.totalLaps).toBe(2);
  });
});

// --- Storage adapters --------------------------------------------------------

describe('loadPlayerHistory / hasSavedSetupStored', () => {
  it('empty storage reads as a full novice history', () => {
    expect(loadPlayerHistory()).toEqual(EMPTY);
    expect(hasSavedSetupStored()).toBe(false);
  });

  it('a persisted setup blob counts as a saved setup', () => {
    localStorage.setItem(SETUP_KEY, JSON.stringify({ gameMode: 'ai', totalLaps: 3 }));
    expect(hasSavedSetupStored()).toBe(true);
    expect(loadPlayerHistory().hasSavedSetup).toBe(true);
    expect(isNovicePlayer(loadPlayerHistory())).toBe(false);
  });

  it('an empty-object setup blob does NOT count as a saved setup', () => {
    localStorage.setItem(SETUP_KEY, '{}');
    expect(hasSavedSetupStored()).toBe(false);
  });

  it('records, stars and the tutorial flag are each detected from storage', () => {
    localStorage.setItem(RECORDS_KEY, JSON.stringify({ oval: 42000 }));
    expect(loadPlayerHistory().hasRecords).toBe(true);

    localStorage.clear();
    localStorage.setItem(STARS_KEY, JSON.stringify({ oval: 2 }));
    expect(loadPlayerHistory().hasStars).toBe(true);

    localStorage.clear();
    localStorage.setItem(TUTORIAL_KEY, '1');
    expect(loadPlayerHistory().tutorialSeen).toBe(true);
  });

  it('stars saved as all-zero do not count as having played', () => {
    localStorage.setItem(STARS_KEY, JSON.stringify({ oval: 0 }));
    expect(loadPlayerHistory().hasStars).toBe(false);
  });
});

// --- Guided tutorial state machine -------------------------------------------
// Flag semantics: drawrace_f1_tutorial_seen_v1 is marked ONLY on lap
// completion or explicit skip — never on the first stroke, and an erased
// first stroke brings the help back to step 1.

describe('guided tutorial steps', () => {
  it('starts on the speed step when unseen, done when already seen', () => {
    expect(initialGuidedStep(false)).toBe('speed');
    expect(initialGuidedStep(true)).toBe('done');
  });

  it('first stroke advances speed → sectors WITHOUT marking seen', () => {
    const next = advanceGuidedTutorial('speed', 'strokeStarted');
    expect(next).toEqual({ step: 'sectors', markSeen: false });
  });

  it('an erased first stroke returns to step 1, still unseen (help reappears)', () => {
    const next = advanceGuidedTutorial('sectors', 'strokeErased');
    expect(next).toEqual({ step: 'speed', markSeen: false });
  });

  it('erasing while still on step 1 stays on step 1, unseen', () => {
    expect(advanceGuidedTutorial('speed', 'strokeErased')).toEqual({
      step: 'speed',
      markSeen: false
    });
  });

  it('completing the first lap finishes the tutorial and marks it seen', () => {
    expect(advanceGuidedTutorial('sectors', 'lapCompleted')).toEqual({
      step: 'done',
      markSeen: true
    });
    expect(advanceGuidedTutorial('speed', 'lapCompleted')).toEqual({
      step: 'done',
      markSeen: true
    });
  });

  it('explicitly skipping finishes the tutorial and marks it seen, from either step', () => {
    expect(advanceGuidedTutorial('speed', 'skipped')).toEqual({ step: 'done', markSeen: true });
    expect(advanceGuidedTutorial('sectors', 'skipped')).toEqual({ step: 'done', markSeen: true });
  });

  it('once done, no event revives the tutorial or re-marks it', () => {
    for (const ev of ['strokeStarted', 'strokeErased', 'lapCompleted', 'skipped'] as const) {
      expect(advanceGuidedTutorial('done', ev)).toEqual({ step: 'done', markSeen: false });
    }
  });

  it('full novice journey: stroke → erased → stroke → lap = seen only at the lap', () => {
    let step = initialGuidedStep(false);
    let seen = false;
    const run = (ev: Parameters<typeof advanceGuidedTutorial>[1]) => {
      const r = advanceGuidedTutorial(step, ev);
      step = r.step;
      if (r.markSeen) seen = true;
    };
    run('strokeStarted');
    expect(step).toBe('sectors');
    run('strokeErased');
    expect(step).toBe('speed');
    expect(seen).toBe(false);
    run('strokeStarted');
    run('lapCompleted');
    expect(step).toBe('done');
    expect(seen).toBe(true);
  });
});
