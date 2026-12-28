import { describe, expect, it } from 'vitest';
import { DEFAULT_TRACK_ID, TRACKS, getDefaultTrack, getTrackById } from './tracks';

// TRACKS is ordered by difficulty for display (wizard Step 1): the Óvalo —
// the initiation circuit — comes first. These tests pin that contract and
// the rule that specific tracks are picked by id, never by position.

const RANK: Record<string, number> = { Fácil: 0, Medio: 1, Difícil: 2 };

describe('TRACKS — orden por dificultad (Paso 1 del wizard)', () => {
  it('el Óvalo es el primer circuito de la lista', () => {
    expect(TRACKS[0].id).toBe('oval');
    expect(TRACKS[0].difficulty).toBe('Fácil');
  });

  it('la dificultad nunca baja al recorrer la lista', () => {
    const ranks = TRACKS.map((t) => RANK[t.difficulty]);
    const sorted = [...ranks].sort((a, b) => a - b);
    expect(ranks).toEqual(sorted);
  });

  it('los 6 circuitos siguen presentes, sin duplicados', () => {
    expect(TRACKS).toHaveLength(6);
    expect(new Set(TRACKS.map((t) => t.id)).size).toBe(6);
    expect(TRACKS.map((t) => t.id)).toEqual(
      expect.arrayContaining(['oval', 'jarama', 'forest', 'madring', 'monaco', 'grandprix'])
    );
  });
});

describe('getTrackById / getDefaultTrack — selección por id, nunca posicional', () => {
  it('encuentra cada circuito por su id', () => {
    for (const t of TRACKS) {
      expect(getTrackById(t.id)).toBe(t);
    }
  });

  it('id desconocido, vacío o nulo devuelve undefined', () => {
    expect(getTrackById('no-existe')).toBeUndefined();
    expect(getTrackById('')).toBeUndefined();
    expect(getTrackById(null)).toBeUndefined();
    expect(getTrackById(undefined)).toBeUndefined();
  });

  it('el circuito por defecto es el Óvalo', () => {
    expect(DEFAULT_TRACK_ID).toBe('oval');
    expect(getDefaultTrack().id).toBe('oval');
    expect(getDefaultTrack()).toBe(getTrackById('oval'));
  });
});
