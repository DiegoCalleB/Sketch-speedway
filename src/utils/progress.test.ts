import { beforeEach, describe, expect, it } from 'vitest';
import {
  RECORDS_KEY,
  SETUP_KEY,
  STARS_KEY,
  TRACK_UNLOCK_STARS,
  computeStars,
  starProgress,
  isTrackUnlocked,
  loadLastTrackId,
  loadRecords,
  loadSetup,
  loadStars,
  recordIfBetter,
  resolveInitialTrackId,
  saveLastTrackId,
  saveRecords,
  saveSetup,
  saveStars,
  starIcons,
  starsRequired,
  totalStars
} from './progress';
import { TRACKS } from './tracks';

const TRACK_IDS = TRACKS.map((t) => t.id);
const PERFECT = 60_000; // a 60 s "perfect lap" to calibrate against

beforeEach(() => {
  localStorage.clear();
});

// --- Stars -------------------------------------------------------------------

describe('computeStars — thresholds against the perfect lap', () => {
  it('finishing at all is worth 1 star, however slow', () => {
    expect(computeStars(300_000, PERFECT)).toBe(1);
  });

  it('a lap at the perfect time is 3 stars', () => {
    expect(computeStars(PERFECT, PERFECT)).toBe(3);
  });

  it('3 stars hold up to exactly 128% of the perfect lap', () => {
    expect(computeStars(PERFECT * 1.28, PERFECT)).toBe(3);
    expect(computeStars(PERFECT * 1.28 + 1, PERFECT)).toBe(2);
  });

  it('2 stars hold up to exactly 160% of the perfect lap', () => {
    expect(computeStars(PERFECT * 1.6, PERFECT)).toBe(2);
    expect(computeStars(PERFECT * 1.6 + 1, PERFECT)).toBe(1);
  });

  it('no valid lap time means no stars', () => {
    expect(computeStars(0, PERFECT)).toBe(0);
    expect(computeStars(-5_000, PERFECT)).toBe(0);
  });

  it('without a perfect-lap reference, finishing is 1 star and never more', () => {
    expect(computeStars(PERFECT, null)).toBe(1);
    expect(computeStars(PERFECT, undefined)).toBe(1);
    expect(computeStars(PERFECT, 0)).toBe(1);
  });
});

describe('starProgress — camino hacia la siguiente estrella', () => {
  it('con 3 estrellas no hay siguiente: progreso completo', () => {
    const p = starProgress(PERFECT, PERFECT);
    expect(p.stars).toBe(3);
    expect(p.nextStars).toBeNull();
    expect(p.pct).toBe(100);
    expect(p.cappedByHealth).toBe(false);
  });

  it('hacia la 2ª: la escala va de 3,00× (0 %) a 1,60× (100 %)', () => {
    expect(starProgress(PERFECT * 3.0, PERFECT).pct).toBe(0);
    expect(starProgress(PERFECT * 4.0, PERFECT).pct).toBe(0);
    expect(starProgress(PERFECT * 2.3, PERFECT).pct).toBe(50);
    expect(starProgress(PERFECT * 2.0, PERFECT).pct).toBe(71);
    expect(starProgress(PERFECT * 1.61, PERFECT).pct).toBe(99);
    const p = starProgress(PERFECT * 1.8, PERFECT);
    expect(p.stars).toBe(1);
    expect(p.nextStars).toBe(2);
  });

  it('hacia la 3ª: la escala va de 1,60× (0 %) a 1,28× (100 %)', () => {
    expect(starProgress(PERFECT * 1.6, PERFECT).pct).toBe(0);
    expect(starProgress(PERFECT * 1.44, PERFECT).pct).toBe(50);
    const p = starProgress(PERFECT * 1.44, PERFECT);
    expect(p.stars).toBe(2);
    expect(p.nextStars).toBe(3);
  });

  it('sin referencia de vuelta perfecta no hay progreso que mostrar', () => {
    const p = starProgress(PERFECT, null);
    expect(p.nextStars).toBeNull();
    expect(p.pct).toBe(0);
  });

  it('si el tope es la salud del chasis, cappedByHealth lo dice', () => {
    // Tiempo de 3 estrellas pero coche destrozado: se queda en 1.
    const p = starProgress(PERFECT, PERFECT, 30);
    expect(p.stars).toBe(1);
    expect(p.nextStars).toBe(2);
    expect(p.cappedByHealth).toBe(true);
    // Mismo tiempo con el coche entero: sin tope.
    expect(starProgress(PERFECT, PERFECT, 100).cappedByHealth).toBe(false);
    // Tiempo de 1 estrella y coche entero: el tope es el tiempo, no la salud.
    expect(starProgress(PERFECT * 1.9, PERFECT, 100).cappedByHealth).toBe(false);
  });

  it('las estrellas de starProgress coinciden siempre con computeStars', () => {
    for (const ratio of [0.9, 1.28, 1.4, 1.6, 1.9, 2.5]) {
      for (const health of [undefined, 30, 60, 100]) {
        expect(starProgress(PERFECT * ratio, PERFECT, health).stars).toBe(
          computeStars(PERFECT * ratio, PERFECT, health)
        );
      }
    }
  });
});

describe('computeStars — crash penalty via chassis health', () => {
  it('a wrecked car (health < 45) is capped at 1 star even with a 3-star time', () => {
    expect(computeStars(PERFECT, PERFECT, 44)).toBe(1);
    expect(computeStars(PERFECT, PERFECT, 0)).toBe(1);
  });

  it('a damaged car (45 <= health < 70) is capped at 2 stars', () => {
    expect(computeStars(PERFECT, PERFECT, 45)).toBe(2);
    expect(computeStars(PERFECT, PERFECT, 69)).toBe(2);
  });

  it('health >= 70 does not cap the rating', () => {
    expect(computeStars(PERFECT, PERFECT, 70)).toBe(3);
    expect(computeStars(PERFECT, PERFECT, 100)).toBe(3);
  });

  it('the cap never raises a rating earned on time alone', () => {
    expect(computeStars(300_000, PERFECT, 50)).toBe(1);
  });
});

describe('starIcons', () => {
  it('renders filled and empty stars and clamps to 0..3', () => {
    expect(starIcons(0)).toBe('☆☆☆');
    expect(starIcons(2)).toBe('★★☆');
    expect(starIcons(3)).toBe('★★★');
    expect(starIcons(9)).toBe('★★★');
    expect(starIcons(-1)).toBe('☆☆☆');
  });
});

// --- No locks: the «siempre el Óvalo» regression guard -------------------------

describe('tracks are never locked by stars', () => {
  it('every track requires 0 stars', () => {
    for (const id of TRACK_IDS) {
      expect(TRACK_UNLOCK_STARS[id]).toBe(0);
      expect(starsRequired(id)).toBe(0);
    }
    expect(starsRequired('no-such-track')).toBe(0);
  });

  it('isTrackUnlocked is true for every track even with zero stars earned', () => {
    for (const id of TRACK_IDS) {
      expect(isTrackUnlocked(id, {})).toBe(true);
      expect(isTrackUnlocked(id, { oval: 3 })).toBe(true);
    }
  });

  it('the game ships exactly 6 tracks, so a full medal set is 18 stars', () => {
    expect(TRACK_IDS).toHaveLength(6);
    const full: Record<string, number> = {};
    for (const id of TRACK_IDS) full[id] = 3;
    expect(totalStars(full)).toBe(18);
  });

  it('totalStars sums medals and tolerates gaps', () => {
    expect(totalStars({})).toBe(0);
    expect(totalStars({ oval: 3, monaco: 2 })).toBe(5);
  });
});

// --- Stars persistence ---------------------------------------------------------

describe('stars persistence', () => {
  it('round-trips through localStorage', () => {
    saveStars({ monaco: 3, oval: 1 });
    expect(loadStars()).toEqual({ monaco: 3, oval: 1 });
    expect(localStorage.getItem(STARS_KEY)).toContain('monaco');
  });

  it('corrupt stored JSON loads as no stars instead of throwing', () => {
    localStorage.setItem(STARS_KEY, '{not json');
    expect(loadStars()).toEqual({});
  });
});

// --- Last played track -----------------------------------------------------------

describe('last played track', () => {
  it('round-trips through localStorage', () => {
    saveLastTrackId('monaco');
    expect(loadLastTrackId()).toBe('monaco');
  });

  it('is null before anything was played', () => {
    expect(loadLastTrackId()).toBeNull();
  });

  it('the initial track is the last played one when it is a real track', () => {
    expect(resolveInitialTrackId('jarama', TRACK_IDS)).toBe('jarama');
    expect(resolveInitialTrackId('forest', TRACK_IDS)).toBe('forest');
  });

  it('falls back to Óvalo when there is no saved track', () => {
    expect(resolveInitialTrackId(null, TRACK_IDS)).toBe('oval');
    expect(resolveInitialTrackId(undefined, TRACK_IDS)).toBe('oval');
    expect(resolveInitialTrackId('', TRACK_IDS)).toBe('oval');
  });

  it('falls back to Óvalo when the saved value is not a real track', () => {
    expect(resolveInitialTrackId('silverstone', TRACK_IDS)).toBe('oval');
    expect(resolveInitialTrackId('{"x":1}', TRACK_IDS)).toBe('oval');
  });
});

// --- Records ---------------------------------------------------------------------

describe('track records', () => {
  it('loads empty when nothing is stored', () => {
    expect(loadRecords()).toEqual({});
  });

  it('corrupt stored JSON loads as no records instead of throwing', () => {
    localStorage.setItem(RECORDS_KEY, '##broken##');
    expect(loadRecords()).toEqual({});
  });

  it('the first lap on a track is always a record', () => {
    const { records, isRecord } = recordIfBetter({}, 'monaco', 83_000);
    expect(isRecord).toBe(true);
    expect(records).toEqual({ monaco: 83_000 });
  });

  it('a slower lap does not touch the record', () => {
    const before = { monaco: 83_000 };
    const { records, isRecord } = recordIfBetter(before, 'monaco', 90_000);
    expect(isRecord).toBe(false);
    expect(records).toEqual({ monaco: 83_000 });
  });

  it('an equal lap is not a new record (strictly faster only)', () => {
    const { isRecord } = recordIfBetter({ monaco: 83_000 }, 'monaco', 83_000);
    expect(isRecord).toBe(false);
  });

  it('a faster lap replaces the record and keeps the other tracks', () => {
    const { records, isRecord } = recordIfBetter(
      { monaco: 83_000, oval: 40_000 },
      'monaco',
      79_500
    );
    expect(isRecord).toBe(true);
    expect(records).toEqual({ monaco: 79_500, oval: 40_000 });
  });

  it('records persist through localStorage', () => {
    const { records } = recordIfBetter(loadRecords(), 'jarama', 61_250);
    saveRecords(records);
    expect(loadRecords()).toEqual({ jarama: 61_250 });
  });
});

// --- Saved race setup (ported from the menu-wizard PR's standalone asserts) --
// The wizard and «¡JUGAR YA!» resume the last used configuration from
// drawrace_f1_setup_v1; a corrupt or out-of-range blob must never break boot.

describe('saved race setup', () => {
  it('empty storage yields no overrides', () => {
    const setup = loadSetup();
    expect(setup.gameMode).toBeUndefined();
    expect(setup.totalLaps).toBeUndefined();
    expect(setup.numPlayers).toBeUndefined();
  });

  it('round-trips a full setup through localStorage', () => {
    saveSetup({
      gameMode: 'multiplayer',
      totalLaps: 5,
      lightingPreset: 'night',
      weather: 'rain',
      numPlayers: 4,
      aiArchetype: 'aggressive'
    });
    const loaded = loadSetup();
    expect(loaded.gameMode).toBe('multiplayer');
    expect(loaded.totalLaps).toBe(5);
    expect(loaded.lightingPreset).toBe('night');
    expect(loaded.weather).toBe('rain');
    expect(loaded.numPlayers).toBe(4);
    expect(loaded.aiArchetype).toBe('aggressive');
    expect(localStorage.getItem(SETUP_KEY)).toContain('multiplayer');
  });

  it('drops every invalid field instead of trusting the blob', () => {
    localStorage.setItem(
      SETUP_KEY,
      JSON.stringify({
        gameMode: 'online', // not a local mode
        totalLaps: 99, // out of range
        lightingPreset: 'dawn', // unknown preset
        weather: 'snow', // unknown weather
        numPlayers: 9, // out of range
        aiArchetype: 'kamikaze' // unknown archetype
      })
    );
    expect(loadSetup()).toEqual({});
  });

  it('corrupt stored JSON loads as no setup instead of throwing', () => {
    localStorage.setItem(SETUP_KEY, '{not json');
    expect(loadSetup()).toEqual({});
  });
});
