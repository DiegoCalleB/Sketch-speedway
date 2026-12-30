import { beforeEach, describe, expect, it } from 'vitest';
import {
  CAR_LIVERY_PALETTE,
  CAR_STATS,
  pickDistinctLiveryColor,
  useGameStore
} from './gameStore';
import { getTrackById } from '../utils/tracks';
import type { Point, RaceResultItem } from '../types';

// The store is the game's critical state machine (turn rotation in local
// multiplayer, lap-path bookkeeping, rematch snapshot lifecycle, resets).
// It had no unit tests; this suite pins the transitions the UI relies on.
// Boot config depends on localStorage, so every test drives the store from
// an explicit baseline instead of assuming boot values.

const initialState = useGameStore.getState();

beforeEach(() => {
  useGameStore.setState(initialState, true);
});

const pt = (x: number, y: number): Point => ({ x, y, t: 0, speed: 1 });
const line = (n = 3): Point[] =>
  Array.from({ length: n }, (_, i) => pt(i * 10, i * 5));

const setupTwoHumans = (laps: number) => {
  useGameStore.getState().setupPlayers([
    { name: 'Ana', carType: 'balanced', isAI: false },
    { name: 'Berto', carType: 'speedster', isAI: false }
  ]);
  useGameStore.getState().setTotalLaps(laps);
  const [a, b] = useGameStore.getState().players;
  return { a, b };
};

describe('pickDistinctLiveryColor', () => {
  it('returns the preferred color when it is free (case-insensitive check)', () => {
    expect(pickDistinctLiveryColor('#ABCDEF', new Set())).toBe('#ABCDEF');
    expect(pickDistinctLiveryColor('#abcdef', new Set(['#FACC15']))).toBe('#abcdef');
  });

  it('falls back to the first free palette color when the preferred one is taken', () => {
    const used = new Set([CAR_LIVERY_PALETTE[0].hex.toLowerCase()]);
    expect(pickDistinctLiveryColor(CAR_LIVERY_PALETTE[0].hex, used)).toBe(
      CAR_LIVERY_PALETTE[1].hex
    );
    expect(pickDistinctLiveryColor(undefined, used)).toBe(CAR_LIVERY_PALETTE[1].hex);
  });

  it('stays deterministic when the whole palette is used', () => {
    const used = new Set(CAR_LIVERY_PALETTE.map((c) => c.hex.toLowerCase()));
    const picked = pickDistinctLiveryColor(undefined, used);
    expect(CAR_LIVERY_PALETTE.some((c) => c.hex === picked)).toBe(true);
    expect(pickDistinctLiveryColor(undefined, used)).toBe(picked);
  });
});

describe('setupPlayers', () => {
  it('enters the drawing phase with humans pending and AI ready', () => {
    useGameStore.getState().setupPlayers([
      { name: 'Ana', carType: 'balanced', isAI: false },
      { name: 'Bot', carType: 'drifter', isAI: true }
    ]);
    const s = useGameStore.getState();
    expect(s.phase).toBe('drawing');
    expect(s.activePlayerIndex).toBe(0);
    expect(s.players).toHaveLength(2);
    expect(s.players[0].isReady).toBe(false);
    expect(s.players[1].isReady).toBe(true);
    expect(s.players[0].lapPaths).toEqual([]);
    expect(s.raceResults).toBeNull();
    expect(s.savedRaceLine).toBeNull();
  });

  it('never assigns the same color twice, even with identical requests', () => {
    useGameStore.getState().setupPlayers([
      { name: 'A', carType: 'speedster', color: '#ef4444', isAI: false },
      { name: 'B', carType: 'speedster', color: '#ef4444', isAI: false },
      { name: 'C', carType: 'speedster', isAI: true }
    ]);
    const colors = useGameStore
      .getState()
      .players.map((p) => p.color.toLowerCase());
    expect(new Set(colors).size).toBe(3);
  });

  it('gives the first player its car class color by default', () => {
    useGameStore.getState().setupPlayers([
      { name: 'A', carType: 'drifter', isAI: false }
    ]);
    expect(useGameStore.getState().players[0].color).toBe(CAR_STATS.drifter.color);
  });

  it('alternates default AI archetypes when none is specified', () => {
    useGameStore.getState().setupPlayers([
      { name: 'A', carType: 'balanced', isAI: true },
      { name: 'B', carType: 'balanced', isAI: true }
    ]);
    const [a, b] = useGameStore.getState().players;
    expect(a.aiArchetype).toBe('apex_master');
    expect(b.aiArchetype).toBe('aggressive');
  });
});

describe('addLapPath and turn rotation (local multiplayer)', () => {
  it('keeps the turn until the active human completes all laps, then advances', () => {
    const { a, b } = setupTwoHumans(2);
    const { addLapPath } = useGameStore.getState();

    addLapPath(a.id, line());
    let s = useGameStore.getState();
    expect(s.players[0].isReady).toBe(false);
    expect(s.activePlayerIndex).toBe(0);

    addLapPath(a.id, line());
    s = useGameStore.getState();
    expect(s.players[0].isReady).toBe(true);
    expect(s.activePlayerIndex).toBe(1);

    addLapPath(b.id, line());
    addLapPath(b.id, line());
    s = useGameStore.getState();
    expect(s.players[1].isReady).toBe(true);
    expect(s.activePlayerIndex).toBe(1);
  });

  it('replaces the last lap instead of growing past the lap count', () => {
    const { a } = setupTwoHumans(1);
    const first = line(3);
    const second = line(4);
    useGameStore.getState().addLapPath(a.id, first);
    useGameStore.getState().addLapPath(a.id, second);
    const player = useGameStore.getState().players[0];
    expect(player.lapPaths).toHaveLength(1);
    expect(player.lapPaths[0]).toBe(second);
    expect(player.drawnPath).toBe(second);
  });

  it('setDrawnPath behaves exactly like addLapPath', () => {
    const { a } = setupTwoHumans(1);
    useGameStore.getState().setDrawnPath(a.id, line());
    const player = useGameStore.getState().players[0];
    expect(player.lapPaths).toHaveLength(1);
    expect(player.isReady).toBe(true);
  });
});

describe('setTotalLaps', () => {
  it('clamps to at least one lap', () => {
    useGameStore.getState().setTotalLaps(0);
    expect(useGameStore.getState().totalLaps).toBe(1);
  });

  it('trims stored laps, recomputes readiness and clears the rematch snapshot', () => {
    const { a, b } = setupTwoHumans(3);
    const { addLapPath, setTotalLaps } = useGameStore.getState();
    addLapPath(a.id, line());
    addLapPath(a.id, line());
    addLapPath(a.id, line());
    addLapPath(b.id, line());
    useGameStore.setState({
      savedRaceLine: {
        trackId: 'oval',
        gameMode: 'multiplayer',
        totalLaps: 3,
        lines: {}
      }
    });

    setTotalLaps(2);
    const s = useGameStore.getState();
    expect(s.players[0].lapPaths).toHaveLength(2);
    expect(s.players[0].isReady).toBe(true);
    expect(s.players[0].drawnPath).toBe(s.players[0].lapPaths[0]);
    expect(s.players[1].isReady).toBe(false);
    expect(s.savedRaceLine).toBeNull();
    // First incomplete human (Berto, index 1) becomes the active player.
    expect(s.activePlayerIndex).toBe(1);
  });
});

describe('replaceLapPath / removeLastLapPath / setPlayerLapPaths', () => {
  it('replaceLapPath only counts real paths (>1 point) towards readiness', () => {
    const { a } = setupTwoHumans(2);
    const { replaceLapPath } = useGameStore.getState();
    replaceLapPath(a.id, 0, line(3));
    replaceLapPath(a.id, 1, [pt(0, 0)]);
    expect(useGameStore.getState().players[0].isReady).toBe(false);
    replaceLapPath(a.id, 1, line(3));
    expect(useGameStore.getState().players[0].isReady).toBe(true);
  });

  it('removeLastLapPath pops the lap and hands the turn back to that player', () => {
    const { a, b } = setupTwoHumans(2);
    const { addLapPath, removeLastLapPath } = useGameStore.getState();
    addLapPath(a.id, line());
    addLapPath(a.id, line());
    addLapPath(b.id, line());
    expect(useGameStore.getState().activePlayerIndex).toBe(1);

    removeLastLapPath(a.id);
    const s = useGameStore.getState();
    expect(s.players[0].lapPaths).toHaveLength(1);
    expect(s.players[0].isReady).toBe(false);
    expect(s.activePlayerIndex).toBe(0);
  });

  it('setPlayerLapPaths replaces the whole line and readiness', () => {
    const { a } = setupTwoHumans(2);
    const paths = [line(3), line(5)];
    useGameStore.getState().setPlayerLapPaths(a.id, paths);
    const player = useGameStore.getState().players[0];
    expect(player.lapPaths).toBe(paths);
    expect(player.drawnPath).toBe(paths[0]);
    expect(player.isReady).toBe(true);
  });
});

describe('same-line rematch snapshot lifecycle', () => {
  const finishSoloRace = () => {
    useGameStore.getState().setupPlayers([
      { name: 'Ana', carType: 'balanced', isAI: false }
    ]);
    useGameStore.getState().setTotalLaps(1);
    const player = useGameStore.getState().players[0];
    const path = line(4);
    useGameStore.getState().addLapPath(player.id, path);
    const result: RaceResultItem = {
      playerId: player.id,
      finished: true,
      time: 12345,
      disqualified: false
    };
    useGameStore.getState().setRaceResults([result]);
    return { player, path };
  };

  it('setRaceResults snapshots a deep copy of the finished lines', () => {
    const { player, path } = finishSoloRace();
    const snap = useGameStore.getState().savedRaceLine;
    expect(snap).not.toBeNull();
    expect(snap?.lines[player.id]).toHaveLength(1);
    expect(snap?.lines[player.id][0]).toEqual(path);
    expect(snap?.lines[player.id][0]).not.toBe(path);
    expect(snap?.lines[player.id][0][0]).not.toBe(path[0]);
  });

  it('does not snapshot ghost/online players or during a TV replay', () => {
    useGameStore.getState().setupPlayers([
      { name: 'Ana', carType: 'balanced', isAI: false }
    ]);
    const ghost = {
      ...useGameStore.getState().players[0],
      id: 'ghost-rival-1',
      lapPaths: [line(4)],
      isReady: true
    };
    useGameStore.setState({ players: [ghost], totalLaps: 1 });
    useGameStore.getState().setRaceResults([
      { playerId: ghost.id, finished: true, time: 1, disqualified: false }
    ]);
    expect(useGameStore.getState().savedRaceLine).toBeNull();

    const { player } = finishSoloRace();
    useGameStore.setState({ isReplaying: true, savedRaceLine: null });
    useGameStore.getState().setRaceResults([
      { playerId: player.id, finished: true, time: 1, disqualified: false }
    ]);
    expect(useGameStore.getState().savedRaceLine).toBeNull();
  });

  it('restartWithSameLine relaunches the race with the snapshot lines', () => {
    const { path } = finishSoloRace();
    useGameStore.getState().restartWithSameLine();
    const s = useGameStore.getState();
    expect(s.phase).toBe('racing');
    expect(s.raceResults).toBeNull();
    expect(s.players[0].lapPaths[0]).toEqual(path);
  });

  it('restartWithSameLine is a no-op without complete lines', () => {
    useGameStore.getState().setupPlayers([
      { name: 'Ana', carType: 'balanced', isAI: false }
    ]);
    const before = useGameStore.getState();
    before.restartWithSameLine();
    expect(useGameStore.getState().phase).toBe('drawing');
    expect(useGameStore.getState().players).toBe(before.players);
  });

  it('changing track or mode invalidates the snapshot', () => {
    finishSoloRace();
    expect(useGameStore.getState().savedRaceLine).not.toBeNull();
    const jarama = getTrackById('jarama');
    expect(jarama).toBeDefined();
    useGameStore.getState().setSelectedTrack(jarama!);
    expect(useGameStore.getState().savedRaceLine).toBeNull();

    finishSoloRace();
    useGameStore.getState().setGameMode('ai');
    expect(useGameStore.getState().savedRaceLine).toBeNull();
  });
});

describe('resets', () => {
  it('restartToDrawing keeps the grid and clears every line', () => {
    const { a } = setupTwoHumans(1);
    useGameStore.getState().addLapPath(a.id, line());
    useGameStore.getState().restartToDrawing();
    const s = useGameStore.getState();
    expect(s.phase).toBe('drawing');
    expect(s.players).toHaveLength(2);
    expect(s.players.every((p) => p.lapPaths.length === 0)).toBe(true);
    expect(s.activePlayerIndex).toBe(0);
    expect(s.savedRaceLine).toBeNull();
  });

  it('restartGame from results redraws with the same players; from elsewhere goes to menu', () => {
    const { a } = setupTwoHumans(1);
    useGameStore.getState().addLapPath(a.id, line());
    useGameStore.setState({ phase: 'results' });
    useGameStore.getState().restartGame();
    let s = useGameStore.getState();
    expect(s.phase).toBe('drawing');
    expect(s.players).toHaveLength(2);

    useGameStore.getState().restartGame();
    s = useGameStore.getState();
    expect(s.phase).toBe('menu');
    expect(s.players).toEqual([]);
  });

  it('goToMenu clears players, results and the snapshot', () => {
    setupTwoHumans(1);
    useGameStore.setState({
      raceResults: [{ playerId: 'x', finished: true, time: 1, disqualified: false }],
      savedRaceLine: { trackId: 'oval', gameMode: 'solo', totalLaps: 1, lines: {} }
    });
    useGameStore.getState().goToMenu();
    const s = useGameStore.getState();
    expect(s.phase).toBe('menu');
    expect(s.players).toEqual([]);
    expect(s.raceResults).toBeNull();
    expect(s.savedRaceLine).toBeNull();
    expect(s.activePlayerIndex).toBe(0);
  });

  it('enterDemoMode lands straight in drawing: Óvalo, vs IA, 1 lap, human + Apex Master IA', () => {
    // Even from a dirty veteran-like state, the demo entry is deterministic.
    // La carrera del demo es contra la IA (petición de Diego, 2026-12-30):
    // el piloto humano y el rival equilibrado por defecto, listos en pista.
    useGameStore.setState({
      gameMode: 'solo',
      totalLaps: 3,
      savedRaceLine: { trackId: 'oval', gameMode: 'solo', totalLaps: 1, lines: {} }
    });
    useGameStore.getState().enterDemoMode();
    const s = useGameStore.getState();
    expect(s.phase).toBe('drawing');
    expect(s.selectedTrack.id).toBe('oval');
    expect(s.gameMode).toBe('ai');
    expect(s.totalLaps).toBe(1);
    expect(s.lightingPreset).toBe('day');
    expect(s.weather).toBe('dry');
    expect(s.savedRaceLine).toBeNull();
    expect(s.players).toHaveLength(2);
    expect(s.players[0].isAI).toBe(false);
    expect(s.players[0].name).toBe('Piloto F1');
    expect(s.players[0].carType).toBe('balanced');
    expect(s.players[0].isReady).toBe(false);
    expect(s.players[1].isAI).toBe(true);
    expect(s.players[1].name).toBe('Apex Master IA');
    expect(s.players[1].aiArchetype).toBe('apex_master');
    expect(s.players[1].carType).toBe('balanced');
    expect(s.players[1].isReady).toBe(true);
    expect(s.players[1].color).not.toBe(s.players[0].color);
    expect(s.activePlayerIndex).toBe(0);
  });
});
