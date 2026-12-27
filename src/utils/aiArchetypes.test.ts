import { beforeEach, describe, expect, it } from 'vitest';
import {
  AI_ARCHETYPES,
  DEFAULT_AI_ARCHETYPE,
  aiArchetypeInfo,
  aiBotName,
  buildAiRival,
  isAIArchetype,
  resolveAiArchetype
} from './aiArchetypes';
import { SETUP_KEY, loadSetup, saveSetup } from './progress';
import type { AIArchetype } from '../types';

beforeEach(() => {
  localStorage.clear();
});

describe('AI archetype catalog (wizard selector)', () => {
  it('offers exactly the 3 rivals, in Apex / Predator / Guardian order', () => {
    expect(AI_ARCHETYPES.map((a) => a.id)).toEqual(['apex_master', 'aggressive', 'defensive']);
    expect(AI_ARCHETYPES.map((a) => a.name)).toEqual(['Apex Master', 'Predator', 'Guardian']);
    for (const a of AI_ARCHETYPES) {
      expect(a.trait.length).toBeGreaterThan(0);
    }
  });

  it('mirrors the real balance in tracks.ts: Predator fastest and least cautious, Guardian slowest and safest', () => {
    const byId = Object.fromEntries(AI_ARCHETYPES.map((a) => [a.id, a]));
    // Top speeds from generateAIPath: aggressive 5.8 > apex_master 5.6 > defensive 5.1
    expect(byId.aggressive.topSpeed).toBe(5.8);
    expect(byId.apex_master.topSpeed).toBe(5.6);
    expect(byId.defensive.topSpeed).toBe(5.1);
    expect(byId.aggressive.topSpeed).toBeGreaterThan(byId.apex_master.topSpeed);
    expect(byId.apex_master.topSpeed).toBeGreaterThan(byId.defensive.topSpeed);
    // Caution factors: aggressive 1.06 > apex_master 0.96 > defensive 0.88
    expect(byId.aggressive.cautionFactor).toBe(1.06);
    expect(byId.apex_master.cautionFactor).toBe(0.96);
    expect(byId.defensive.cautionFactor).toBe(0.88);
  });
});

describe('resolveAiArchetype', () => {
  it('defaults to Apex Master when nothing was ever chosen', () => {
    expect(DEFAULT_AI_ARCHETYPE).toBe('apex_master');
    expect(resolveAiArchetype(undefined)).toBe('apex_master');
    expect(resolveAiArchetype(loadSetup().aiArchetype)).toBe('apex_master');
  });

  it('keeps every valid archetype untouched', () => {
    const all: AIArchetype[] = ['apex_master', 'aggressive', 'defensive'];
    for (const a of all) {
      expect(isAIArchetype(a)).toBe(true);
      expect(resolveAiArchetype(a)).toBe(a);
    }
  });

  it('discards invalid values back to the default', () => {
    for (const bad of ['kamikaze', '', null, 42, {}, ['aggressive']]) {
      expect(isAIArchetype(bad)).toBe(false);
      expect(resolveAiArchetype(bad)).toBe('apex_master');
    }
  });
});

describe('archetype round-trip through the saved setup (drawrace_f1_setup_v1)', () => {
  it('the wizard choice survives save → load → resolve for all 3 archetypes', () => {
    const all: AIArchetype[] = ['apex_master', 'aggressive', 'defensive'];
    for (const a of all) {
      saveSetup({ gameMode: 'ai', aiArchetype: a });
      expect(loadSetup().aiArchetype).toBe(a);
      expect(resolveAiArchetype(loadSetup().aiArchetype)).toBe(a);
    }
  });

  it('an invalid archetype stored by hand never reaches the race', () => {
    localStorage.setItem(SETUP_KEY, JSON.stringify({ gameMode: 'ai', aiArchetype: 'kamikaze' }));
    expect(loadSetup().aiArchetype).toBeUndefined();
    expect(resolveAiArchetype(loadSetup().aiArchetype)).toBe('apex_master');
  });
});

describe('buildAiRival — the bot races with exactly the chosen archetype', () => {
  it('builds one AI entry per archetype with its display name', () => {
    expect(buildAiRival('apex_master', '#111111')).toEqual({
      name: 'Apex Master IA',
      carType: 'balanced',
      color: '#111111',
      isAI: true,
      aiArchetype: 'apex_master'
    });
    expect(buildAiRival('aggressive', '#222222').name).toBe('Predator IA');
    expect(buildAiRival('aggressive', '#222222').aiArchetype).toBe('aggressive');
    expect(buildAiRival('defensive', '#333333').name).toBe('Guardian IA');
    expect(buildAiRival('defensive', '#333333').aiArchetype).toBe('defensive');
  });

  it('names and info agree with the catalog the selector renders', () => {
    for (const info of AI_ARCHETYPES) {
      expect(aiArchetypeInfo(info.id)).toBe(info);
      expect(aiBotName(info.id)).toBe(`${info.name} IA`);
    }
  });
});
