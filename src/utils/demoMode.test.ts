import { describe, expect, it } from 'vitest';
import { isDemoMode, resolveDemoEntry } from './demoMode';
import { DEFAULT_AI_ARCHETYPE, aiBotName } from './aiArchetypes';
import { NOVICE_TRACK_ID } from './firstRun';
import { getTrackById } from './tracks';

// Modo demo (?demo=1): la detección del parámetro y la resolución de la
// entrada son la lógica crítica del aterrizaje directo a dibujo — un falso
// positivo cambiaría la entrada normal del juego y un falso negativo
// dejaría la demo del portfolio en el menú.

describe('isDemoMode', () => {
  it('accepts exactly demo=1', () => {
    expect(isDemoMode('?demo=1')).toBe(true);
    expect(isDemoMode('demo=1')).toBe(true);
    expect(isDemoMode('?foo=bar&demo=1')).toBe(true);
    expect(isDemoMode('?demo=1&foo=bar')).toBe(true);
  });

  it('rejects any other value or absence', () => {
    expect(isDemoMode('')).toBe(false);
    expect(isDemoMode('?')).toBe(false);
    expect(isDemoMode('?demo=0')).toBe(false);
    expect(isDemoMode('?demo=true')).toBe(false);
    expect(isDemoMode('?demo=')).toBe(false);
    expect(isDemoMode('?demo=01')).toBe(false);
    expect(isDemoMode('?demo=2')).toBe(false);
    expect(isDemoMode('?foo=1')).toBe(false);
    expect(isDemoMode('?demoo=1')).toBe(false);
  });

  it('never throws on malformed input', () => {
    expect(isDemoMode('%')).toBe(false);
    expect(isDemoMode('?demo=%')).toBe(false);
  });
});

describe('resolveDemoEntry', () => {
  it('resolves the guided first-race values: vs IA, 1 lap, Óvalo', () => {
    const entry = resolveDemoEntry();
    expect(entry.trackId).toBe(NOVICE_TRACK_ID);
    expect(entry.trackId).toBe('oval');
    expect(entry.gameMode).toBe('ai');
    expect(entry.totalLaps).toBe(1);
    expect(entry.lightingPreset).toBe('day');
    expect(entry.weather).toBe('dry');
  });

  it('the demo race is against the balanced default AI archetype', () => {
    // Petición de Diego (2026-12-30): la demo es la carrera contra la IA.
    // El rival es el equilibrado que el asistente preselecciona en Vs IA.
    const entry = resolveDemoEntry();
    expect(entry.aiArchetype).toBe(DEFAULT_AI_ARCHETYPE);
    expect(entry.aiArchetype).toBe('apex_master');
    expect(aiBotName(entry.aiArchetype)).toBe('Apex Master IA');
  });

  it('points at a track that exists in the catalogue', () => {
    expect(getTrackById(resolveDemoEntry().trackId)).toBeDefined();
  });

  it('uses the wizard default pilot (balanced car, human)', () => {
    const entry = resolveDemoEntry();
    expect(entry.playerName).toBe('Piloto F1');
    expect(entry.playerCarType).toBe('balanced');
    expect(entry.playerColor).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('is deterministic: same entry on every call', () => {
    expect(resolveDemoEntry()).toEqual(resolveDemoEntry());
  });
});
