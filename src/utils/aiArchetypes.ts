import type { AIArchetype, CarType } from '../types';

// ---------------------------------------------------------------------------
// The 3 AI rivals of «Vs IA» mode. Until now the archetype could only be
// picked on the car_selection screen, which the wizard and «¡JUGAR YA!» skip:
// the bot silently raced with the last saved style (or the factory default).
// This module is the single source the wizard selector, the saved setup
// (drawrace_f1_setup_v1, see progress.ts) and the bot creation all read from.
//
// The numbers are NOT a new balance: they mirror generateAIPath() in
// tracks.ts (top speed and corner caution per archetype). If the balance
// there changes, update these display values — the traits shown to the
// player are derived from them.
// ---------------------------------------------------------------------------

export interface AIArchetypeInfo {
  id: AIArchetype;
  /** Display name shown to the player (Apex Master / Predator / Guardian). */
  name: string;
  /** One-line trait, written from the real numbers below. */
  trait: string;
  /** Top speed in generateAIPath (tracks.ts): Predator 5.8 > Apex 5.6 > Guardian 5.1. */
  topSpeed: number;
  /** Corner caution factor in generateAIPath (tracks.ts): higher = braver. */
  cautionFactor: number;
}

export const AI_ARCHETYPES: AIArchetypeInfo[] = [
  {
    id: 'apex_master',
    name: 'Apex Master',
    trait: 'Equilibrado: rápido y preciso en cada curva',
    topSpeed: 5.6,
    cautionFactor: 0.96
  },
  {
    id: 'aggressive',
    name: 'Predator',
    trait: 'El más rápido y agresivo: ataca cada curva',
    topSpeed: 5.8,
    cautionFactor: 1.06
  },
  {
    id: 'defensive',
    name: 'Guardian',
    trait: 'Más lento, pero seguro y constante',
    topSpeed: 5.1,
    cautionFactor: 0.88
  }
];

/** Factory default when nothing valid was ever saved (historical behaviour). */
export const DEFAULT_AI_ARCHETYPE: AIArchetype = 'apex_master';

export function isAIArchetype(value: unknown): value is AIArchetype {
  return value === 'apex_master' || value === 'aggressive' || value === 'defensive';
}

/**
 * The archetype a new bot must race with: the player's saved/selected value
 * when it is a real archetype, the factory default otherwise. Anything else
 * (corrupt storage, an unknown string) falls back instead of leaking into
 * the race.
 */
export function resolveAiArchetype(value: unknown): AIArchetype {
  return isAIArchetype(value) ? value : DEFAULT_AI_ARCHETYPE;
}

export function aiArchetypeInfo(archetype: AIArchetype): AIArchetypeInfo {
  return AI_ARCHETYPES.find((a) => a.id === archetype) ?? AI_ARCHETYPES[0];
}

/** Bot display name, exactly as races have always named it («Predator IA»…). */
export function aiBotName(archetype: AIArchetype): string {
  return `${aiArchetypeInfo(archetype).name} IA`;
}

export interface AiRivalSetup {
  name: string;
  carType: CarType;
  color?: string;
  isAI: true;
  aiArchetype: AIArchetype;
}

/**
 * The player-list entry for the «Vs IA» bot. Pure so the guarantee «the bot
 * races with exactly the archetype the player picked in the wizard» is
 * testable without rendering the UI.
 */
export function buildAiRival(archetype: AIArchetype, color: string): AiRivalSetup {
  return {
    name: aiBotName(archetype),
    carType: 'balanced',
    color,
    isAI: true,
    aiArchetype: resolveAiArchetype(archetype)
  };
}
