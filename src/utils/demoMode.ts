import { NOVICE_TRACK_ID } from './firstRun';
import { DEFAULT_AI_ARCHETYPE } from './aiArchetypes';
import type { AIArchetype, CarType, LightingPreset, WeatherCondition } from '../types';

// ---------------------------------------------------------------------------
// Modo demo (?demo=1) — aprobado por Diego el 2026-12-30 («Haz lo que creas
// mejor» sobre la propuesta de la §42.5).
//
// Pensado para la demo incrustada del portfolio: quien abre la URL con
// ?demo=1 entra DIRECTO a la fase de dibujo, sin pasar por el menú, con la
// configuración de la primera partida guiada (1 vuelta, Óvalo, día seco) y
// el piloto por defecto del asistente. Cero toques hasta dibujar.
//
// Desde el 2026-12-30 (petición expresa de Diego, 23:58: «La demo de Draw
// Speed tiene que ser la carrera contra la IA») la carrera del demo es
// CONTRA LA IA, no en solitario: el rival es el arquetipo equilibrado por
// defecto del modo Vs IA (Apex Master, DEFAULT_AI_ARCHETYPE), el mismo que
// el asistente preselecciona. La demo enseña así la pieza central del
// juego: dibujar tu trazada y correrla contra un rival con presencia real
// en pista, en el HUD de posiciones y en la clasificación final.
// La salida es la habitual: el botón MENÚ del lienzo (handleExitToMenu →
// goToMenu) lleva al menú completo, y desde ahí el juego es el de siempre.
//
// Sin el parámetro NO se ejecuta nada de esto: la entrada es exactamente la
// de siempre (boot config de firstRun + menú). La resolución es
// determinista — no lee el setup guardado ni el último circuito — para que
// la demo del portfolio enseñe siempre la misma primera partida, la vea
// quien la vea.
// ---------------------------------------------------------------------------

/** True solo cuando la query trae exactamente demo=1. Nunca lanza. */
export function isDemoMode(search: string): boolean {
  if (!search) return false;
  try {
    return new URLSearchParams(search).get('demo') === '1';
  } catch {
    return false;
  }
}

export interface DemoEntryConfig {
  trackId: string;
  gameMode: 'ai';
  /** El rival del demo: el arquetipo equilibrado por defecto de Vs IA. */
  aiArchetype: AIArchetype;
  totalLaps: number;
  lightingPreset: LightingPreset;
  weather: WeatherCondition;
  playerName: string;
  playerCarType: CarType;
  playerColor: string;
}

/**
 * La entrada demo: los valores de novato de firstRun (1 vuelta / Óvalo)
 * en modo Vs IA contra el arquetipo equilibrado por defecto, con luz y
 * clima de fábrica (día, seco) y el piloto por defecto del Paso 3 del
 * asistente (nombre «Piloto F1», coche equilibrado, azul eléctrico de la
 * paleta).
 */
export function resolveDemoEntry(): DemoEntryConfig {
  return {
    trackId: NOVICE_TRACK_ID,
    gameMode: 'ai',
    aiArchetype: DEFAULT_AI_ARCHETYPE,
    totalLaps: 1,
    lightingPreset: 'day',
    weather: 'dry',
    playerName: 'Piloto F1',
    playerCarType: 'balanced',
    playerColor: '#0ea5e9'
  };
}
