import { create } from 'zustand';
import { GamePhase, Track, Player, CarType, CarStats, Point, AIArchetype, RaceResultItem, PlayerTelemetry, LightingPreset, WeatherCondition } from '../types';
import { TRACKS, getDefaultTrack, getTrackById } from '../utils/tracks';
import { loadLastTrackId, loadSetup } from '../utils/progress';
import { loadPlayerHistory, resolveBootConfig } from '../utils/firstRun';
import { resolveDemoEntry } from '../utils/demoMode';
import { buildAiRival } from '../utils/aiArchetypes';
import {
  applyRaceLine,
  canOfferSameLineRematch,
  isSnapshotValidFor,
  snapshotRaceLine,
  type RaceLineSnapshot
} from '../utils/rematch';

export interface CarLiveryOption {
  id: string;
  name: string;
  hex: string;
}

export const CAR_LIVERY_PALETTE: CarLiveryOption[] = [
  { id: 'electric-blue', name: 'Azul F1', hex: '#0ea5e9' },
  { id: 'scuderia-red', name: 'Rojo GP', hex: '#ef4444' },
  { id: 'gp-yellow', name: 'Amarillo', hex: '#facc15' },
  { id: 'neon-purple', name: 'Púrpura', hex: '#a855f7' },
  { id: 'papaya-orange', name: 'Papaya', hex: '#f97316' },
  { id: 'racing-green', name: 'Esmeralda', hex: '#10b981' }
];

export const pickDistinctLiveryColor = (
  preferredHex: string | undefined,
  usedColors: Set<string>
): string => {
  if (preferredHex && !usedColors.has(preferredHex.toLowerCase())) {
    return preferredHex;
  }
  const available = CAR_LIVERY_PALETTE.find((opt) => !usedColors.has(opt.hex.toLowerCase()));
  if (available) return available.hex;
  // Fallback deterministic distinct HSL hue if ever > 6 cars
  return CAR_LIVERY_PALETTE[usedColors.size % CAR_LIVERY_PALETTE.length].hex;
};

export const CAR_STATS: Record<CarType, CarStats> = {
  speedster: {
    name: 'Rayo Veloz',
    color: '#ef4444', // Scuderia Red
    maxSpeed: 8.6,
    acceleration: 0.16,
    grip: 0.045, // slides super easily!
    driftRecovery: 0.15,
    description: 'Máxima velocidad punta (360+ km/h). Brutal en las rectas, pero exige frenar a tiempo en curvas cerradas.'
  },
  drifter: {
    name: 'Derrape Pro',
    color: '#10b981', // Emerald Green
    maxSpeed: 7.4,
    acceleration: 0.25,
    grip: 0.115, // stable and recovers slides instantly
    driftRecovery: 0.75,
    description: 'El rey del paso por curva (315 km/h). Gran apoyo aerodinámico y tracción inmediata al salir de horquillas.'
  },
  balanced: {
    name: 'Grip F1',
    color: '#0ea5e9', // Electric F1 Racing Blue
    maxSpeed: 8.1,
    acceleration: 0.20,
    grip: 0.08,
    driftRecovery: 0.45,
    description: 'Monoplaza F1 equilibrado (345 km/h). Comportamiento predecible y rapidísimo tanto en rectas como en curvas.'
  }
};

interface GameState {
  phase: GamePhase;
  selectedTrack: Track;
  gameMode: 'solo' | 'ai' | 'multiplayer';
  totalLaps: number;
  lightingPreset: LightingPreset;
  weather: WeatherCondition;
  players: Player[];
  activePlayerIndex: number;
  raceResults: RaceResultItem[] | null;
  telemetries: Record<string, PlayerTelemetry>;
  isReplaying: boolean;
  /** Complete lines of the last finished race (Fase 1: misma trazada). */
  savedRaceLine: RaceLineSnapshot | null;
  
  // Actions
  setPhase: (phase: GamePhase) => void;
  setSelectedTrack: (track: Track) => void;
  setGameMode: (mode: 'solo' | 'ai' | 'multiplayer') => void;
  setTotalLaps: (laps: number) => void;
  setLightingPreset: (preset: LightingPreset) => void;
  setWeather: (weather: WeatherCondition) => void;
  setupPlayers: (
    playersSetup: {
      name: string;
      carType: CarType;
      color?: string;
      isAI: boolean;
      aiArchetype?: AIArchetype;
    }[]
  ) => void;
  enterDemoMode: () => void;
  setDrawnPath: (playerId: string, path: Point[]) => void;
  addLapPath: (playerId: string, path: Point[]) => void;
  replaceLapPath: (playerId: string, lapIndex: number, path: Point[]) => void;
  removeLastLapPath: (playerId: string) => void;
  setPlayerLapPaths: (playerId: string, paths: Point[][]) => void;
  setActivePlayerIndex: (idx: number) => void;
  setRaceResults: (results: RaceResultItem[] | null) => void;
  setTelemetries: (telemetries: Record<string, PlayerTelemetry>) => void;
  startReplay: () => void;
  stopReplay: () => void;
  clearDrawnPaths: () => void;
  restartGame: () => void;
  restartToDrawing: () => void;
  restartWithSameLine: () => void;
  goToMenu: () => void;
}

// Boot configuration (Fase 2 — primera partida guiada): a first-ever player
// (no saved setup, no records/stars, tutorial not seen) starts with the
// novice defaults — solo, 1 lap, Óvalo. Everyone else resumes the last
// configuration they actually used (mode, laps, light, weather), persisted
// by GameUI under drawrace_f1_setup_v1, and the last track played. A
// veteran's saved setup is never overridden.
const savedSetup = loadSetup();
const bootConfig = resolveBootConfig(
  loadPlayerHistory(),
  savedSetup,
  loadLastTrackId(),
  TRACKS.map((t) => t.id)
);

export const useGameStore = create<GameState>((set, get) => ({
  phase: 'menu',
  selectedTrack: getTrackById(bootConfig.trackId) ?? getDefaultTrack(),
  gameMode: bootConfig.gameMode,
  totalLaps: bootConfig.totalLaps,
  lightingPreset: bootConfig.lightingPreset,
  weather: bootConfig.weather,
  players: [],
  activePlayerIndex: 0,
  raceResults: null,
  telemetries: {},
  isReplaying: false,
  savedRaceLine: null,

  setPhase: (phase) => set({ phase }),
  // Changing track or mode invalidates the saved same-line rematch.
  setSelectedTrack: (selectedTrack) => set({ selectedTrack, savedRaceLine: null }),
  setGameMode: (gameMode) => set({ gameMode, savedRaceLine: null }),
  setLightingPreset: (lightingPreset) => set({ lightingPreset }),
  setWeather: (weather) => set({ weather }),
  setTotalLaps: (totalLaps) =>
    set((state) => {
      const clampedLaps = Math.max(1, totalLaps);
      const updatedPlayers = state.players.map((p) => {
        const trimmed = (p.lapPaths || []).slice(0, clampedLaps);
        return {
          ...p,
          lapPaths: trimmed,
          drawnPath: trimmed[0] || [],
          isReady: p.isAI || trimmed.length >= clampedLaps
        };
      });
      const firstIncompleteIdx = updatedPlayers.findIndex(
        (p) => !p.isAI && (p.lapPaths?.length || 0) < clampedLaps
      );
      return {
        totalLaps: clampedLaps,
        players: updatedPlayers,
        savedRaceLine: null,
        activePlayerIndex:
          firstIncompleteIdx !== -1 ? firstIncompleteIdx : state.activePlayerIndex
      };
    }),
  
  setupPlayers: (playersSetup) => {
    const usedColors = new Set<string>();
    const list: Player[] = playersSetup.map((p, idx) => {
      const preferred = p.color || (idx === 0 ? CAR_STATS[p.carType].color : undefined);
      const fallbackClassColor = CAR_STATS[p.carType].color;
      let chosenColor: string;

      if (preferred && !usedColors.has(preferred.toLowerCase())) {
        chosenColor = preferred;
      } else if (!usedColors.has(fallbackClassColor.toLowerCase())) {
        chosenColor = fallbackClassColor;
      } else {
        chosenColor = pickDistinctLiveryColor(undefined, usedColors);
      }

      usedColors.add(chosenColor.toLowerCase());

      return {
        id: `p-${idx}-${Date.now()}`,
        name: p.name,
        color: chosenColor,
        carType: p.carType,
        drawnPath: [],
        lapPaths: [],
        isAI: p.isAI,
        aiArchetype: p.aiArchetype || (idx % 2 === 0 ? 'apex_master' : 'aggressive'),
        isReady: p.isAI, // AI is always ready
        raceTime: 0,
        finished: false,
        currentLap: 1,
        disqualified: false
      };
    });

    set({
      players: list,
      activePlayerIndex: 0,
      phase: 'drawing',
      raceResults: null,
      telemetries: {},
      isReplaying: false,
      savedRaceLine: null
    });
  },

  // Modo demo (?demo=1): entrada directa a dibujo con la configuración de
  // la primera partida guiada, sin pasar por el menú. Solo se invoca desde
  // App cuando la URL trae el parámetro; sin parámetro esta acción nunca
  // corre y el arranque es el de siempre. La salida es la habitual
  // (goToMenu desde el botón MENÚ del lienzo).
  // La carrera del demo es contra la IA (petición de Diego, 2026-12-30):
  // el rival se construye con el mismo buildAiRival del asistente, con el
  // arquetipo de la entrada demo y el color por defecto del bot en el
  // asistente (CAR_LIVERY_PALETTE[1], «Rojo GP»); setupPlayers garantiza
  // que nunca coincida con el color del piloto.
  enterDemoMode: () => {
    const entry = resolveDemoEntry();
    set({
      selectedTrack: getTrackById(entry.trackId) ?? getDefaultTrack(),
      gameMode: entry.gameMode,
      totalLaps: entry.totalLaps,
      lightingPreset: entry.lightingPreset,
      weather: entry.weather,
      savedRaceLine: null
    });
    get().setupPlayers([
      {
        name: entry.playerName,
        carType: entry.playerCarType,
        color: entry.playerColor,
        isAI: false
      },
      buildAiRival(entry.aiArchetype, CAR_LIVERY_PALETTE[1].hex)
    ]);
  },

  setDrawnPath: (playerId, path) => {
    get().addLapPath(playerId, path);
  },

  addLapPath: (playerId, path) => {
    set((state) => {
      const requiredLaps = Math.max(1, state.totalLaps);
      const updatedPlayers = state.players.map((p) => {
        if (p.id === playerId) {
          const existing = p.lapPaths || [];
          const nextLaps =
            existing.length < requiredLaps
              ? [...existing, path]
              : [...existing.slice(0, requiredLaps - 1), path];
          return {
            ...p,
            lapPaths: nextLaps,
            drawnPath: nextLaps[0] || path,
            isReady: nextLaps.length >= requiredLaps
          };
        }
        return p;
      });

      const currentPlayer = updatedPlayers.find((p) => p.id === playerId);
      const currentDone = !currentPlayer || currentPlayer.isReady;

      if (!currentDone) {
        return { players: updatedPlayers };
      }

      // Advance to the next human player who hasn't completed all laps yet
      const nextIdx = updatedPlayers.findIndex(
        (p, idx) => idx > state.activePlayerIndex && !p.isAI && (p.lapPaths?.length || 0) < requiredLaps
      );
      const fallbackIdx =
        nextIdx !== -1
          ? nextIdx
          : updatedPlayers.findIndex((p) => !p.isAI && (p.lapPaths?.length || 0) < requiredLaps);

      if (fallbackIdx !== -1) {
        return {
          players: updatedPlayers,
          activePlayerIndex: fallbackIdx
        };
      }
      return { players: updatedPlayers };
    });
  },

  replaceLapPath: (playerId, lapIndex, path) => {
    set((state) => {
      const requiredLaps = Math.max(1, state.totalLaps);
      const updatedPlayers = state.players.map((p) => {
        if (p.id !== playerId) return p;
        const nextLaps = [...(p.lapPaths || [])];
        nextLaps[lapIndex] = path;
        return {
          ...p,
          lapPaths: nextLaps,
          drawnPath: nextLaps[0] || [],
          isReady: nextLaps.filter((lp) => lp && lp.length > 1).length >= requiredLaps
        };
      });
      return { players: updatedPlayers };
    });
  },

  removeLastLapPath: (playerId) => {
    set((state) => {
      const requiredLaps = Math.max(1, state.totalLaps);
      const targetIdx = state.players.findIndex((p) => p.id === playerId);
      const updatedPlayers = state.players.map((p) => {
        if (p.id !== playerId) return p;
        const nextLaps = (p.lapPaths || []).slice(0, -1);
        return {
          ...p,
          lapPaths: nextLaps,
          drawnPath: nextLaps[0] || [],
          isReady: p.isAI || nextLaps.length >= requiredLaps
        };
      });
      return {
        players: updatedPlayers,
        activePlayerIndex: targetIdx !== -1 ? targetIdx : state.activePlayerIndex
      };
    });
  },

  setPlayerLapPaths: (playerId, paths) => {
    set((state) => {
      const requiredLaps = Math.max(1, state.totalLaps);
      const updatedPlayers = state.players.map((p) => {
        if (p.id !== playerId) return p;
        return {
          ...p,
          lapPaths: paths,
          drawnPath: paths[0] || [],
          isReady: p.isAI || paths.length >= requiredLaps
        };
      });
      return { players: updatedPlayers };
    });
  },

  setActivePlayerIndex: (activePlayerIndex) => set({ activePlayerIndex }),
  setRaceResults: (raceResults) =>
    set((state) => {
      if (!raceResults) return { raceResults };
      // A race just finished: snapshot every player's complete lines so the
      // results screen can offer «OTRA VEZ» with the same trazada. In Vs IA
      // the bot's lines are the ones it actually raced (generated once at
      // countdown and stored on the player), so the rematch re-runs the
      // exact same rival — they are NOT regenerated.
      const snap = snapshotRaceLine(
        state.players,
        {
          trackId: state.selectedTrack.id,
          gameMode: state.gameMode,
          totalLaps: state.totalLaps
        },
        state.isReplaying
      );
      return snap ? { raceResults, savedRaceLine: snap } : { raceResults };
    }),
  setTelemetries: (telemetries) => set({ telemetries }),

  startReplay: () => {
    set({
      isReplaying: true,
      phase: 'racing'
    });
  },

  stopReplay: () => {
    set({
      isReplaying: false,
      phase: 'results'
    });
  },

  goToMenu: () => {
    set({
      phase: 'menu',
      players: [],
      raceResults: null,
      telemetries: {},
      activePlayerIndex: 0,
      isReplaying: false,
      savedRaceLine: null
    });
  },

  clearDrawnPaths: () => {
    set((state) => ({
      players: state.players.map((p) => ({
        ...p,
        drawnPath: [],
        lapPaths: [],
        isReady: p.isAI,
        finished: false,
        raceTime: 0,
        disqualified: false
      })),
      raceResults: null,
      telemetries: {},
      activePlayerIndex: 0,
      isReplaying: false,
      savedRaceLine: null,
      phase: 'drawing'
    }));
  },

  restartToDrawing: () => {
    // Instant rematch: same track/mode/laps/players, straight back to drawing.
    // Redrawing invalidates the saved same-line snapshot.
    set((state) => ({
      players: state.players.map((p) => ({
        ...p,
        drawnPath: [],
        lapPaths: [],
        isReady: p.isAI,
        finished: false,
        raceTime: 0,
        disqualified: false
      })),
      raceResults: null,
      telemetries: {},
      activePlayerIndex: 0,
      isReplaying: false,
      savedRaceLine: null,
      phase: 'drawing'
    }));
  },

  restartWithSameLine: () => {
    // «Correr con la misma trazada»: relaunch the race with the exact lines
    // of the last finished race (or of the race in progress, from pause),
    // without passing through the drawing phase. No-op when not eligible
    // (incomplete lines, ghost/online players, TV replay).
    const state = get();
    const config = {
      trackId: state.selectedTrack.id,
      gameMode: state.gameMode,
      totalLaps: state.totalLaps
    };
    let nextPlayers: Player[] | null = null;
    if (state.savedRaceLine && isSnapshotValidFor(state.savedRaceLine, config)) {
      nextPlayers = applyRaceLine(state.players, state.savedRaceLine);
    } else if (
      canOfferSameLineRematch({
        players: state.players,
        totalLaps: state.totalLaps,
        isReplaying: state.isReplaying
      })
    ) {
      const snap = snapshotRaceLine(state.players, config, state.isReplaying);
      if (snap) nextPlayers = applyRaceLine(state.players, snap);
    }
    if (!nextPlayers) return;
    set({
      players: nextPlayers,
      raceResults: null,
      telemetries: {},
      activePlayerIndex: 0,
      isReplaying: false,
      phase: 'racing'
    });
  },

  restartGame: () => {
    const { phase } = get();
    if (phase === 'results') {
      // Re-setup with same players but clear drawings
      set((state) => ({
        players: state.players.map((p) => ({
          ...p,
          drawnPath: [],
          lapPaths: [],
          isReady: p.isAI,
          finished: false,
          raceTime: 0,
          disqualified: false
        })),
        raceResults: null,
        telemetries: {},
        activePlayerIndex: 0,
        isReplaying: false,
        savedRaceLine: null,
        phase: 'drawing'
      }));
    } else {
      // Return to main configuration menu
      set({
        players: [],
        raceResults: null,
        telemetries: {},
        activePlayerIndex: 0,
        isReplaying: false,
        savedRaceLine: null,
        phase: 'menu'
      });
    }
  }
}));

