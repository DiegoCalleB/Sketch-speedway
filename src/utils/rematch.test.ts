import { describe, expect, it } from 'vitest';
import {
  applyRaceLine,
  canOfferSameLineRematch,
  hasCompleteLapPaths,
  isRematchExcludedPlayer,
  isSnapshotValidFor,
  snapshotRaceLine
} from './rematch';
import type { Player, Point } from '../types';

const lap = (seed: number, points = 5): Point[] =>
  Array.from({ length: points }, (_, i) => ({
    x: seed * 100 + i * 10,
    y: seed * 50 + i * 5,
    t: i * 100,
    speed: 3 + i * 0.1
  }));

const makePlayer = (overrides: Partial<Player> = {}): Player => ({
  id: 'p-0-1',
  name: 'Piloto 1',
  color: '#ef4444',
  carType: 'balanced',
  drawnPath: lap(1),
  lapPaths: [lap(1), lap(2)],
  isAI: false,
  isReady: true,
  raceTime: 0,
  finished: false,
  currentLap: 1,
  disqualified: false,
  ...overrides
});

const CONFIG = { trackId: 'oval', gameMode: 'ai' as const, totalLaps: 2 };

describe('hasCompleteLapPaths', () => {
  it('acepta un jugador con todas las vueltas trazadas', () => {
    expect(hasCompleteLapPaths(makePlayer(), 2)).toBe(true);
  });

  it('rechaza si falta una vuelta', () => {
    expect(hasCompleteLapPaths(makePlayer({ lapPaths: [lap(1)] }), 2)).toBe(false);
  });

  it('rechaza una vuelta con un solo punto', () => {
    expect(
      hasCompleteLapPaths(makePlayer({ lapPaths: [lap(1), lap(2, 1)] }), 2)
    ).toBe(false);
  });

  it('rechaza sin trazadas', () => {
    expect(hasCompleteLapPaths(makePlayer({ lapPaths: [] }), 2)).toBe(false);
  });
});

describe('canOfferSameLineRematch', () => {
  it('ofrece revancha en solo / vs IA / local con trazadas completas', () => {
    const human = makePlayer();
    const bot = makePlayer({ id: 'p-1-2', isAI: true, name: 'Apex Master IA' });
    expect(
      canOfferSameLineRematch({ players: [human, bot], totalLaps: 2, isReplaying: false })
    ).toBe(true);
  });

  it('sin trazada guardada completa no hay revancha directa', () => {
    const human = makePlayer({ lapPaths: [lap(1)] });
    expect(
      canOfferSameLineRematch({ players: [human], totalLaps: 2, isReplaying: false })
    ).toBe(false);
  });

  it('no ofrece revancha durante la repetición TV', () => {
    expect(
      canOfferSameLineRematch({ players: [makePlayer()], totalLaps: 2, isReplaying: true })
    ).toBe(false);
  });

  it('no ofrece revancha en reto fantasma ni en sala online', () => {
    const human = makePlayer();
    const ghost = makePlayer({ id: 'ghost-rival-abc' });
    const remote = makePlayer({ id: 'remote-xyz' });
    const localOnline = makePlayer({ id: 'local-xyz' });
    const onlineBot = makePlayer({ id: 'ai-online-duel', isAI: true });
    for (const rival of [ghost, remote, localOnline, onlineBot]) {
      expect(
        canOfferSameLineRematch({
          players: [human, rival],
          totalLaps: 2,
          isReplaying: false
        })
      ).toBe(false);
      expect(isRematchExcludedPlayer(rival)).toBe(true);
    }
    expect(isRematchExcludedPlayer(human)).toBe(false);
  });

  it('sin jugadores no hay revancha', () => {
    expect(
      canOfferSameLineRematch({ players: [], totalLaps: 2, isReplaying: false })
    ).toBe(false);
  });
});

describe('snapshotRaceLine', () => {
  it('guarda la trazada completa al finalizar la carrera', () => {
    const human = makePlayer();
    const snap = snapshotRaceLine([human], CONFIG);
    expect(snap).not.toBeNull();
    expect(snap!.trackId).toBe('oval');
    expect(snap!.lines[human.id]).toHaveLength(2);
    expect(snap!.lines[human.id][0]).toEqual(human.lapPaths[0]);
  });

  it('la copia es profunda: mutar el original no toca la guardada', () => {
    const human = makePlayer();
    const snap = snapshotRaceLine([human], CONFIG)!;
    human.lapPaths[0][0].x = -999;
    expect(snap.lines[human.id][0][0].x).not.toBe(-999);
  });

  it('devuelve null si algún jugador no tiene la trazada completa', () => {
    const bot = makePlayer({ id: 'p-1-2', isAI: true, lapPaths: [] });
    expect(snapshotRaceLine([makePlayer(), bot], CONFIG)).toBeNull();
  });

  it('devuelve null en repetición TV', () => {
    expect(snapshotRaceLine([makePlayer()], CONFIG, true)).toBeNull();
  });
});

describe('isSnapshotValidFor', () => {
  it('es válida para la misma configuración', () => {
    const snap = snapshotRaceLine([makePlayer()], CONFIG)!;
    expect(isSnapshotValidFor(snap, CONFIG)).toBe(true);
  });

  it('cambiar de circuito invalida la guardada', () => {
    const snap = snapshotRaceLine([makePlayer()], CONFIG)!;
    expect(isSnapshotValidFor(snap, { ...CONFIG, trackId: 'monaco' })).toBe(false);
  });

  it('cambiar de modo invalida la guardada', () => {
    const snap = snapshotRaceLine([makePlayer()], CONFIG)!;
    expect(isSnapshotValidFor(snap, { ...CONFIG, gameMode: 'solo' })).toBe(false);
  });

  it('cambiar el número de vueltas invalida la guardada', () => {
    const snap = snapshotRaceLine([makePlayer()], CONFIG)!;
    expect(isSnapshotValidFor(snap, { ...CONFIG, totalLaps: 3 })).toBe(false);
  });

  it('sin snapshot nunca es válida', () => {
    expect(isSnapshotValidFor(null, CONFIG)).toBe(false);
    expect(isSnapshotValidFor(undefined, CONFIG)).toBe(false);
  });
});

describe('applyRaceLine', () => {
  it('restaura la trazada idéntica y resetea el estado de carrera', () => {
    const human = makePlayer({ finished: true, raceTime: 12345, currentLap: 2, disqualified: true });
    const snap = snapshotRaceLine([makePlayer()], CONFIG)!;
    const [restored] = applyRaceLine([human], snap);
    expect(restored.lapPaths).toEqual(snap.lines[human.id]);
    expect(restored.drawnPath).toEqual(snap.lines[human.id][0]);
    expect(restored.isReady).toBe(true);
    expect(restored.finished).toBe(false);
    expect(restored.raceTime).toBe(0);
    expect(restored.currentLap).toBe(1);
    expect(restored.disqualified).toBe(false);
  });

  it('lo restaurado es una copia: mutarlo no contamina la guardada', () => {
    const human = makePlayer();
    const snap = snapshotRaceLine([human], CONFIG)!;
    const [restored] = applyRaceLine([human], snap);
    restored.lapPaths[0][0].x = -555;
    expect(snap.lines[human.id][0][0].x).not.toBe(-555);
  });

  it('en local por turnos restaura las trazadas de todos los jugadores', () => {
    const p1 = makePlayer({ id: 'p-0-1' });
    const p2 = makePlayer({ id: 'p-1-2', lapPaths: [lap(7), lap(8)] });
    const snap = snapshotRaceLine([p1, p2], { ...CONFIG, gameMode: 'multiplayer' })!;
    const restored = applyRaceLine(
      [makePlayer({ id: 'p-0-1', lapPaths: [] }), makePlayer({ id: 'p-1-2', lapPaths: [] })],
      snap
    );
    expect(restored[0].lapPaths).toEqual(p1.lapPaths);
    expect(restored[1].lapPaths).toEqual(p2.lapPaths);
  });
});
