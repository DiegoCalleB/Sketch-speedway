import type { Player, Point } from '../types';

/**
 * «Correr con la misma trazada» — revancha sin redibujar (Fase 1 del plan (b)).
 *
 * When a race finishes, the complete racing lines of every player
 * (`lapPaths`, one path per lap) are snapshotted. The results screen can
 * then relaunch the exact same race — same track, mode and lap count —
 * without going back to the drawing phase.
 *
 * Mode decisions (deliberately the simplest coherent behaviour):
 * - Vs IA: the bot re-runs the EXACT lap paths it raced with. Those paths
 *   are generated once by `startRaceCountdown` and stored on the player, so
 *   a rematch is a true re-run against the same rival line — the AI path is
 *   NOT regenerated (a regenerated bot would be a different rival).
 * - Local multiplayer (por turnos): the snapshot covers every player's
 *   lines, so everyone re-runs their own drawn line.
 * - Ghost challenges and online room races are EXCLUDED: their players are
 *   built by GameUI with special ids (`ghost-rival-*`, `remote-*`,
 *   `local-*`, `ai-online-duel`) and relaunching them locally would either
 *   skip the human's drawing turn (ghost) or desync the room (online).
 *   In those cases the option simply does not appear and «OTRA VEZ» keeps
 *   its previous behaviour (back to drawing).
 * - TV replay (`isReplaying`) never offers the rematch.
 */

export type RematchGameMode = 'solo' | 'ai' | 'multiplayer';

export interface RaceLineConfig {
  trackId: string;
  gameMode: RematchGameMode;
  totalLaps: number;
}

export interface RaceLineSnapshot extends RaceLineConfig {
  /** playerId → one drawn path per lap (deep copy, points included). */
  lines: Record<string, Point[][]>;
}

const EXCLUDED_ID_PREFIXES = ['ghost-rival', 'remote-', 'local-'] as const;
const EXCLUDED_IDS = new Set(['ai-online-duel']);

/** Players whose races must not be relaunched locally (ghost / online). */
export function isRematchExcludedPlayer(player: Pick<Player, 'id'>): boolean {
  if (EXCLUDED_IDS.has(player.id)) return true;
  return EXCLUDED_ID_PREFIXES.some((prefix) => player.id.startsWith(prefix));
}

/** A player has a complete line when every lap has a real path (>1 point). */
export function hasCompleteLapPaths(
  player: Pick<Player, 'lapPaths'>,
  totalLaps: number
): boolean {
  const required = Math.max(1, totalLaps);
  const laps = player.lapPaths || [];
  if (laps.length < required) return false;
  for (let i = 0; i < required; i++) {
    if (!laps[i] || laps[i].length < 2) return false;
  }
  return true;
}

export interface SameLineEligibility {
  players: Pick<Player, 'id' | 'lapPaths'>[];
  totalLaps: number;
  isReplaying: boolean;
}

/** True when a same-line rematch can be offered for the given players. */
export function canOfferSameLineRematch({
  players,
  totalLaps,
  isReplaying
}: SameLineEligibility): boolean {
  if (isReplaying) return false;
  if (!players || players.length === 0) return false;
  return players.every(
    (p) => !isRematchExcludedPlayer(p) && hasCompleteLapPaths(p, totalLaps)
  );
}

const copyLapPaths = (laps: Point[][]): Point[][] =>
  laps.map((lap) => lap.map((pt) => ({ ...pt })));

/**
 * Snapshot the complete lines of a finished race. Returns null when the
 * race is not eligible (incomplete lines, ghost/online players, replay).
 */
export function snapshotRaceLine(
  players: Player[],
  config: RaceLineConfig,
  isReplaying = false
): RaceLineSnapshot | null {
  if (
    !canOfferSameLineRematch({ players, totalLaps: config.totalLaps, isReplaying })
  ) {
    return null;
  }
  const required = Math.max(1, config.totalLaps);
  const lines: Record<string, Point[][]> = {};
  for (const p of players) {
    lines[p.id] = copyLapPaths((p.lapPaths || []).slice(0, required));
  }
  return { ...config, totalLaps: required, lines };
}

/**
 * A snapshot is only valid for the exact configuration it was taken under:
 * changing track, mode or lap count invalidates it.
 */
export function isSnapshotValidFor(
  snapshot: RaceLineSnapshot | null | undefined,
  config: RaceLineConfig
): boolean {
  if (!snapshot) return false;
  return (
    snapshot.trackId === config.trackId &&
    snapshot.gameMode === config.gameMode &&
    snapshot.totalLaps === Math.max(1, config.totalLaps)
  );
}

/**
 * Restore the snapshotted lines onto the players and reset their race
 * state, ready to race again. Players missing from the snapshot keep their
 * own complete lines (defensive fallback; eligibility already ran).
 */
export function applyRaceLine(players: Player[], snapshot: RaceLineSnapshot): Player[] {
  return players.map((p) => {
    const laps = snapshot.lines[p.id]
      ? copyLapPaths(snapshot.lines[p.id])
      : copyLapPaths(p.lapPaths || []);
    return {
      ...p,
      lapPaths: laps,
      drawnPath: laps[0] ? laps[0].map((pt) => ({ ...pt })) : [],
      isReady: true,
      finished: false,
      raceTime: 0,
      currentLap: 1,
      disqualified: false
    };
  });
}
