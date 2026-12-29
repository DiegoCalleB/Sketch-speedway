import React, { Suspense, lazy, useState, useCallback } from 'react';
import { GamePhase, Track, Player, CarType, CarStats, AIArchetype, RaceResultItem } from '../types';
import { motion } from 'motion/react';
import { Trophy, Users, Cpu, Sliders, Volume2, VolumeX, Play, RotateCcw, HelpCircle, Check, Flag, Car, Zap, Sparkles, Activity, Video, Globe, Swords, Copy, Wifi, WifiOff, Share2, Flame, Calendar, ChevronLeft, ChevronRight, Pencil, Sun, Sunset, Moon, CloudRain, CloudOff, Star } from 'lucide-react';
import { audio } from '../utils/audio';
import { useGameStore, CAR_LIVERY_PALETTE } from '../store/gameStore';
import { PWAInstallButton } from './PWAControls';

// Code-splitting (Fase 6): neither the online hub nor the telemetry lab is
// needed for the first race, so both load on demand.
// - TelemetryLab only renders inside the results screen's telemetry tab:
//   a plain lazy + Suspense is enough.
// - OnlineHubModal must STAY MOUNTED once it has loaded: while closed it
//   holds the onlineClient subscription that starts room races. So it is
//   mounted lazily on first open and never unmounted afterwards
//   ("lazy-once") — identical behaviour, just not in the initial bundle.
const TelemetryLab = lazy(() =>
  import('./TelemetryLab').then((m) => ({ default: m.TelemetryLab }))
);
const OnlineHubModal = lazy(() =>
  import('./OnlineHubModal').then((m) => ({ default: m.OnlineHubModal }))
);
import {
  LeaderboardEntry,
  OnlineRoomState,
  getRegionByCode,
  onlineClient,
  submitLeaderboardRecord
} from '../utils/onlineMultiplayer';
import { computeTelemetryEvaluation, getPerfectLapGuide, getDefaultTrack } from '../utils/tracks';
import { canOfferSameLineRematch, isSnapshotValidFor } from '../utils/rematch';
import { AI_ARCHETYPES, aiArchetypeInfo, buildAiRival, resolveAiArchetype } from '../utils/aiArchetypes';
import {
  loadStars,
  saveStars,
  totalStars,
  saveLastTrackId,
  loadSetup,
  saveSetup,
  computeStars,
  starIcons,
  starProgress,
  type StarProgress,
  loadGhosts,
  saveGhost,
  loadRecords,
  saveRecords,
  recordIfBetter,
  type LocalGhost
} from '../utils/progress';
import { PRIMARY_CTA_CLASS } from '../utils/uiTheme';
import {
  buildChallengeUrl,
  parseChallengeFromHash,
  buildShareText,
  generateResultCardPng,
  formatTimeEs,
  getDailyChallenge,
  loadDailyStreak,
  recordDailyPlay,
  dateKeyOf,
  type ChallengePayload,
  type DailyStreak
} from '../utils/viral';
import { drawingProgressText, parseRoomInviteFromHash } from '../utils/onlineUi';

interface GameUIProps {
  phase: GamePhase;
  tracks: Track[];
  selectedTrack: Track;
  players: Player[];
  carStats: Record<CarType, CarStats>;
  activePlayerIndex: number;
  gameMode: 'solo' | 'ai' | 'multiplayer';
  onSelectTrack: (track: Track) => void;
  onSetGameMode: (mode: 'solo' | 'ai' | 'multiplayer') => void;
  onSetupPlayers: (
    playersSetup: {
      name: string;
      carType: CarType;
      color?: string;
      isAI: boolean;
      aiArchetype?: AIArchetype;
    }[]
  ) => void;
  onStartDrawing: () => void;
  onStartRace: () => void;
  raceResults: RaceResultItem[] | null;
  onRestart: () => void;
}

export const GameUI: React.FC<GameUIProps> = ({
  phase,
  tracks,
  selectedTrack,
  players,
  carStats,
  activePlayerIndex,
  gameMode,
  onSelectTrack,
  onSetGameMode,
  onSetupPlayers,
  onStartDrawing,
  onStartRace,
  raceResults,
  onRestart,
}) => {
  const totalLaps = useGameStore((s) => s.totalLaps);
  const setTotalLaps = useGameStore((s) => s.setTotalLaps);
  const lightingPreset = useGameStore((s) => s.lightingPreset);
  const setLightingPreset = useGameStore((s) => s.setLightingPreset);
  const weather = useGameStore((s) => s.weather);
  const setWeather = useGameStore((s) => s.setWeather);
  const savedRaceLine = useGameStore((s) => s.savedRaceLine);
  // «OTRA VEZ» con la misma trazada solo aparece si la carrera terminada
  // dejó una trazada completa guardada y válida para esta configuración
  // (sin trazada guardada no hay revancha directa: se redibuja, como antes).
  const canRematchSameLine =
    phase === 'results' &&
    isSnapshotValidFor(savedRaceLine, {
      trackId: selectedTrack.id,
      gameMode,
      totalLaps
    }) &&
    canOfferSameLineRematch({ players, totalLaps, isReplaying: false });
  const [isMuted, setIsMuted] = useState(audio.getMuted());
  const [selectedAiArchetype, setSelectedAiArchetype] = useState<AIArchetype>(() =>
    resolveAiArchetype(loadSetup().aiArchetype)
  );
  const [resultsTab, setResultsTab] = useState<'podium' | 'telemetry'>('podium');

  // Menu wizard (Circuito → Modo → Carrera). The old single-column menu was
  // ~1.500 px tall on a phone and relied on document scroll, which failed
  // Diego in his webview (2026-12-27). Each step now fits one viewport and
  // lives inside its own touch scroller (see .scroll-touch in index.css).
  const [menuStep, setMenuStep] = useState<1 | 2 | 3>(1);
  React.useEffect(() => {
    if (phase === 'menu') setMenuStep(1);
  }, [phase]);

  // Online Hub Modal & Regional Profile State
  const [onlineHubOpen, setOnlineHubOpen] = useState(false);
  const [onlineHubEverOpened, setOnlineHubEverOpened] = useState(false);
  React.useEffect(() => {
    if (onlineHubOpen) setOnlineHubEverOpened(true);
  }, [onlineHubOpen]);
  const [onlineHubTab, setOnlineHubTab] = useState<'leaderboard' | 'multiplayer'>('leaderboard');
  const [playerRegion, setPlayerRegion] = useState<string>(() => {
    try {
      return localStorage.getItem('drawrace_f1_region_v1') || 'ES-MD';
    } catch {
      return 'ES-MD';
    }
  });
  const [activeChallengeEntry, setActiveChallengeEntry] = useState<LeaderboardEntry | null>(null);

  // Viral loop: incoming link challenge, its outcome, "so close" hook, daily challenge
  const [incomingChallenge, setIncomingChallenge] = useState<ChallengePayload | null>(null);
  const activeLinkChallengeRef = React.useRef<ChallengePayload | null>(null);
  const [linkOutcome, setLinkOutcome] = useState<{
    beaten: boolean;
    myTimeMs: number;
    challenge: ChallengePayload;
  } | null>(null);
  const [almostMessage, setAlmostMessage] = useState<string | null>(null);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const activeDailyKeyRef = React.useRef<string | null>(null);
  const [dailyStreak, setDailyStreak] = useState<DailyStreak>(() => loadDailyStreak());
  const [dailyDoneToday, setDailyDoneToday] = useState(false);
  const dailyChallenge = getDailyChallenge();

  // A shared link (#r=...) lands straight on its track in challenge mode.
  React.useEffect(() => {
    const parsed = parseChallengeFromHash(window.location.hash);
    if (parsed) {
      setIncomingChallenge(parsed);
      const target = tracks.find((t) => t.id === parsed.trackId);
      if (target) onSelectTrack(target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A room invite link (#sala=XXXX) opens the online hub on the rooms tab
  // with the code already filled in, ready to join in one tap.
  const [pendingInviteCode, setPendingInviteCode] = useState<string | null>(null);
  React.useEffect(() => {
    const code = parseRoomInviteFromHash(window.location.hash);
    if (code) {
      setPendingInviteCode(code);
      setOnlineHubTab('multiplayer');
      setOnlineHubOpen(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Remember the track actually being played, so the next visit (and
  // «¡JUGAR YA!») resumes there instead of always landing on Óvalo.
  React.useEffect(() => {
    if (phase === 'drawing') {
      saveLastTrackId(selectedTrack.id);
    }
  }, [phase, selectedTrack.id]);
  const [publishedEntry, setPublishedEntry] = useState<LeaderboardEntry | null>(null);
  const [publishFailed, setPublishFailed] = useState(false);
  const [publishRetrying, setPublishRetrying] = useState(false);
  const lastRecordPayloadRef = React.useRef<Parameters<typeof submitLeaderboardRecord>[0] | null>(
    null
  );

  const handleRetryPublishRecord = () => {
    const payload = lastRecordPayloadRef.current;
    if (!payload || publishRetrying) return;
    setPublishRetrying(true);
    submitLeaderboardRecord(payload).then((saved) => {
      setPublishRetrying(false);
      if (saved) {
        setPublishedEntry(saved);
        setPublishFailed(false);
      }
    });
  };
  const [copiedChallenge, setCopiedChallenge] = useState(false);
  const [activeOnlineRoom, setActiveOnlineRoom] = useState<OnlineRoomState | null>(null);

  // Official Track Records (best single lap time in ms per trackId, persisted in localStorage)
  const [trackRecords, setTrackRecords] = useState<Record<string, number>>(() => loadRecords());
  const [newRecordPlayerId, setNewRecordPlayerId] = useState<string | null>(null);

  // Local progression: stars per track (medals, never locks) + local ghost rivals
  const [trackStars, setTrackStars] = useState<Record<string, number>>(() => loadStars());
  const [lastRaceStars, setLastRaceStars] = useState<number | null>(null);
  const [lastRaceProgress, setLastRaceProgress] = useState<StarProgress | null>(null);
  const [localGhosts, setLocalGhosts] = useState<Record<string, LocalGhost>>(() => loadGhosts());

  // Local state for player registration form (each slot has a guaranteed unique high-contrast livery color!)
  const [playersForm, setPlayersForm] = useState<{
    [key: number]: { name: string; carType: CarType; color: string };
  }>(() => {
    let savedName = 'Piloto F1';
    try {
      savedName = localStorage.getItem('drawrace_f1_pilot_name_v1') || 'Piloto F1';
    } catch {
      // ignore
    }
    return {
      0: { name: savedName, carType: 'balanced', color: CAR_LIVERY_PALETTE[0].hex },
      1: { name: 'Jugador 2', carType: 'drifter', color: CAR_LIVERY_PALETTE[1].hex },
      2: { name: 'Jugador 3', carType: 'speedster', color: CAR_LIVERY_PALETTE[2].hex },
      3: { name: 'Jugador 4', carType: 'balanced', color: CAR_LIVERY_PALETTE[3].hex }
    };
  });
  const [aiColor, setAiColor] = useState<string>(CAR_LIVERY_PALETTE[1].hex);

  const [numPlayers, setNumPlayers] = useState(() => loadSetup().numPlayers ?? 2); // for multiplayer local

  // Persist the last used setup so the wizard and «¡JUGAR YA!» resume it on
  // the next visit (same pattern as drawrace_f1_last_track_v1).
  React.useEffect(() => {
    saveSetup({
      gameMode,
      totalLaps,
      lightingPreset,
      weather,
      numPlayers,
      aiArchetype: selectedAiArchetype
    });
  }, [gameMode, totalLaps, lightingPreset, weather, numPlayers, selectedAiArchetype]);

  React.useEffect(() => {
    if (phase === 'results' && raceResults && raceResults.length > 0) {
      const validHumanResults = raceResults.filter((r) => {
        const pl = players.find((p) => p.id === r.playerId);
        const lapMetric = r.bestLap || r.time;
        return (
          pl &&
          !pl.isAI &&
          !pl.id.startsWith('ghost-rival') &&
          !pl.id.startsWith('remote-') &&
          r.finished &&
          !r.disqualified &&
          lapMetric > 1000 &&
          lapMetric < 900000
        );
      });
      if (validHumanResults.length > 0) {
        const bestHuman = validHumanResults.reduce((best, curr) =>
          (curr.bestLap || curr.time) < (best.bestLap || best.time) ? curr : best
        );
        const bestHumanLap = bestHuman.bestLap || bestHuman.time;
        const prevBest = trackRecords[selectedTrack.id];
        const recordResult = recordIfBetter(trackRecords, selectedTrack.id, bestHumanLap);
        if (recordResult.isRecord) {
          setTrackRecords(recordResult.records);
          setNewRecordPlayerId(bestHuman.playerId);
          saveRecords(recordResult.records);
        } else {
          setNewRecordPlayerId(null);
        }

        // Automatically publish best human lap & ghost trajectory to Global & Regional Ranking!
        const humanPlayer = players.find((p) => p.id === bestHuman.playerId);
        if (humanPlayer) {
          const evalMetrics = computeTelemetryEvaluation(humanPlayer.drawnPath, selectedTrack);
          const regInfo = getRegionByCode(playerRegion);
          const recordPayload = {
            trackId: selectedTrack.id,
            driverName: humanPlayer.name,
            regionCode: regInfo.code,
            regionName: regInfo.name,
            carType: humanPlayer.carType,
            carColor: humanPlayer.color,
            lapTimeMs: Math.round(bestHumanLap),
            apexScore: evalMetrics.apexScore,
            smoothnessScore: evalMetrics.smoothnessScore,
            topSpeedKmh: Math.min(368, Math.round(evalMetrics.maxSpeed * 46)),
            weather,
            ghostPath: humanPlayer.drawnPath
          };
          lastRecordPayloadRef.current = recordPayload;
          setPublishFailed(false);
          submitLeaderboardRecord(recordPayload).then((saved) => {
            if (saved) {
              setPublishedEntry(saved);
              setPublishFailed(false);
            } else {
              // Honest failure (C3): no server, no silent loss — the player
              // is told and can retry; the local record is already saved.
              setPublishFailed(true);
            }
          });

          // Stars for this track (calibrated vs the game's perfect-lap guide,
          // with a crash penalty from the chassis health at the finish).
          const guide = getPerfectLapGuide(
            selectedTrack,
            carStats[humanPlayer.carType]?.grip || 0.08,
            0
          );
          const optimalMs = guide.optimalLapTimeSeconds
            ? guide.optimalLapTimeSeconds * 1000
            : null;
          const earned = computeStars(bestHumanLap, optimalMs, bestHuman.chassisHealth);
          setLastRaceStars(earned);
          setLastRaceProgress(starProgress(bestHumanLap, optimalMs, bestHuman.chassisHealth));
          setTrackStars((prev) => {
            if (earned > (prev[selectedTrack.id] || 0)) {
              const next = { ...prev, [selectedTrack.id]: earned };
              saveStars(next);
              return next;
            }
            return prev;
          });

          // Local ghost: keep the traced path of your best lap per track.
          const existingGhost = loadGhosts()[selectedTrack.id];
          if (
            humanPlayer.drawnPath &&
            humanPlayer.drawnPath.length > 5 &&
            (!existingGhost || bestHumanLap < existingGhost.lapTimeMs)
          ) {
            saveGhost(selectedTrack.id, {
              path: humanPlayer.drawnPath,
              lapTimeMs: Math.round(bestHumanLap),
              carType: humanPlayer.carType,
              color: humanPlayer.color
            });
            setLocalGhosts(loadGhosts());
          }

          // --- Viral hooks -------------------------------------------------
          // "So close" message: next star, standing record or link challenge
          // missed by <5% or <1s — shown right above OTRA VEZ.
          const almostCandidates: string[] = [];
          if (optimalMs) {
            const nextTarget =
              earned === 2 ? optimalMs * 1.28 : earned === 1 ? optimalMs * 1.6 : null;
            if (nextTarget && bestHumanLap > nextTarget) {
              const gap = bestHumanLap - nextTarget;
              if (gap < 1000 || gap < nextTarget * 0.05) {
                almostCandidates.push(
                  `¡Por ${formatTimeEs(gap).replace(' s', '')} s no fueron ${earned + 1} estrellas! Una vuelta más limpia y son tuyas.`
                );
              }
            }
          }
          if (prevBest && bestHumanLap > prevBest) {
            const gap = bestHumanLap - prevBest;
            if (gap < 1000 || gap < prevBest * 0.05) {
              almostCandidates.push(
                `¡Por ${formatTimeEs(gap).replace(' s', '')} s no batiste tu récord de este circuito!`
              );
            }
          }
          const linkChallenge = activeLinkChallengeRef.current;
          if (linkChallenge && linkChallenge.trackId === selectedTrack.id) {
            const beaten = bestHumanLap < linkChallenge.timeMs;
            setLinkOutcome({
              beaten,
              myTimeMs: Math.round(bestHumanLap),
              challenge: linkChallenge
            });
            if (!beaten) {
              const gap = bestHumanLap - linkChallenge.timeMs;
              if (gap < 1000 || gap < linkChallenge.timeMs * 0.05) {
                almostCandidates.unshift(
                  `¡Por ${formatTimeEs(gap).replace(' s', '')} s no superaste el reto! La revancha está a un toque.`
                );
              }
            }
          }
          setAlmostMessage(almostCandidates[0] || null);

          // Daily challenge: finishing today's seeded race feeds the streak.
          if (activeDailyKeyRef.current && activeDailyKeyRef.current === dateKeyOf(new Date())) {
            const updatedStreak = recordDailyPlay(activeDailyKeyRef.current);
            setDailyStreak(updatedStreak);
            setDailyDoneToday(true);
          }
        }
      }
    } else if (phase !== 'results') {
      setNewRecordPlayerId(null);
      setPublishedEntry(null);
      setLastRaceStars(null);
      setLastRaceProgress(null);
      setLinkOutcome(null);
      setAlmostMessage(null);
      setShareFeedback(null);
    }
  }, [phase, raceResults, selectedTrack.id]);

  // Subscribe to online room updates when playing in a Cross-Device Online Multiplayer Room
  const handleOnlineRoomDrawingStart = useCallback(
    (room: OnlineRoomState, localClientId: string) => {
      const targetTrack = tracks.find((t) => t.id === room.trackId) || selectedTrack;
      onSelectTrack(targetTrack);
      setTotalLaps(room.totalLaps);
      setLightingPreset(room.lightingPreset);
      setWeather(room.weather);
      setActiveOnlineRoom(room);
      setActiveChallengeEntry(null);
      setOnlineHubOpen(false);

      const me = room.players.find((p) => p.id === localClientId) || room.players[0];
      useGameStore.setState({
        selectedTrack: targetTrack,
        totalLaps: room.totalLaps,
        lightingPreset: room.lightingPreset,
        weather: room.weather,
        players: [
          {
            id: `local-${localClientId}`,
            name: me ? me.name : playersForm[0].name || 'Piloto Online',
            color: me ? me.color : playersForm[0].color,
            carType: me ? me.carType : playersForm[0].carType,
            drawnPath: [],
            lapPaths: [],
            isAI: false,
            isReady: false,
            raceTime: 0,
            finished: false,
            currentLap: 1,
            disqualified: false
          }
        ],
        activePlayerIndex: 0,
        phase: 'drawing',
        raceResults: null,
        telemetries: {},
        isReplaying: false
      });
    },
    [tracks, selectedTrack, onSelectTrack, setTotalLaps, setLightingPreset, setWeather, playersForm]
  );

  const handleOnlineRoomRaceStart = useCallback(
    (room: OnlineRoomState, localClientId: string) => {
      const targetTrack = tracks.find((t) => t.id === room.trackId) || selectedTrack;
      setActiveOnlineRoom(room);
      setOnlineHubOpen(false);

      const racePlayers: Player[] = room.players.map((rp) => {
        const isMe = rp.id === localClientId;
        const path =
          rp.drawnPath && rp.drawnPath.length > 2
            ? rp.drawnPath
            : getPerfectLapGuide(targetTrack, carStats[rp.carType].grip, 0).perfectPath;
        const lapPaths = Array.from({ length: Math.max(1, room.totalLaps) }, () => path);
        return {
          id: isMe ? `local-${rp.id}` : `remote-${rp.id}`,
          name: rp.name,
          color: rp.color,
          carType: rp.carType,
          drawnPath: path,
          lapPaths,
          isAI: false,
          isReady: true,
          raceTime: 0,
          finished: false,
          currentLap: 1,
          disqualified: false
        };
      });

      // If only 1 human in the online room, add an AI challenger so it's still an exciting duel
      if (racePlayers.length === 1) {
        racePlayers.push({
          id: `ai-online-duel`,
          name: 'Apex Master IA',
          color: '#10b981',
          carType: 'balanced',
          drawnPath: [],
          lapPaths: [],
          isAI: true,
          aiArchetype: 'apex_master',
          isReady: true,
          raceTime: 0,
          finished: false,
          currentLap: 1,
          disqualified: false
        });
      }

      useGameStore.setState({
        selectedTrack: targetTrack,
        totalLaps: room.totalLaps,
        players: racePlayers,
        activePlayerIndex: 0,
        phase: 'racing',
        raceResults: null
      });
    },
    [tracks, selectedTrack, carStats]
  );

  // Keep activeOnlineRoom synced during drawing phase and automatically submit local path when ready
  React.useEffect(() => {
    const unsub = onlineClient.subscribe((evt) => {
      if (evt.type === 'room:state') {
        const nextRoom = evt.room || null;
        setActiveOnlineRoom(nextRoom);
        if (nextRoom && nextRoom.status === 'racing' && phase === 'drawing') {
          handleOnlineRoomRaceStart(nextRoom, onlineClient.clientId);
        }
      }
    });
    return unsub;
  }, [phase, handleOnlineRoomRaceStart]);

  const localOnlinePlayer =
    activeOnlineRoom && players.length > 0 ? players[0] : null;
  React.useEffect(() => {
    if (
      activeOnlineRoom &&
      activeOnlineRoom.status === 'drawing' &&
      localOnlinePlayer &&
      localOnlinePlayer.isReady &&
      localOnlinePlayer.drawnPath.length > 4
    ) {
      const myRoomEntry = activeOnlineRoom.players.find((p) => p.id === onlineClient.clientId);
      if (myRoomEntry && !myRoomEntry.pathSubmitted) {
        onlineClient.submitOnlinePath(localOnlinePlayer.drawnPath);
      }
    }
  }, [activeOnlineRoom, localOnlinePlayer?.isReady, localOnlinePlayer?.drawnPath]);

  // Start a Direct Ghost Challenge against any World/Regional Leaderboard entry
  const handleStartGhostChallenge = useCallback(
    (entry: LeaderboardEntry, targetTrack: Track, lapsOverride?: number) => {
      onSelectTrack(targetTrack);
      setActiveChallengeEntry(entry);
      setActiveOnlineRoom(null);
      setOnlineHubOpen(false);

      const humanColor = playersForm[0].color;
      const ghostColor =
        entry.carColor.toLowerCase() === humanColor.toLowerCase() ? '#f43f5e' : entry.carColor;

      const ghostTrajectory =
        entry.ghostPath && entry.ghostPath.length > 5
          ? entry.ghostPath
          : getPerfectLapGuide(targetTrack, carStats[entry.carType]?.grip || 0.08, 1).perfectPath;

      const requiredLaps = Math.max(1, lapsOverride ?? totalLaps);
      const ghostLapPaths = Array.from({ length: requiredLaps }, () => ghostTrajectory);

      const challengePlayers: Player[] = [
        {
          id: `p-0-${Date.now()}`,
          name: playersForm[0].name || 'Piloto 1',
          color: humanColor,
          carType: playersForm[0].carType,
          drawnPath: [],
          lapPaths: [],
          isAI: false,
          isReady: false,
          raceTime: 0,
          finished: false,
          currentLap: 1,
          disqualified: false
        },
        {
          id: `ghost-rival-${entry.id}`,
          name: `🔥 ${entry.driverName} (${(entry.lapTimeMs / 1000).toFixed(2)}s)`,
          color: ghostColor,
          carType: entry.carType,
          drawnPath: ghostTrajectory,
          lapPaths: ghostLapPaths,
          isAI: false,
          isReady: true,
          raceTime: 0,
          finished: false,
          currentLap: 1,
          disqualified: false
        }
      ];

      useGameStore.setState({
        selectedTrack: targetTrack,
        totalLaps: requiredLaps,
        players: challengePlayers,
        activePlayerIndex: 0,
        phase: 'drawing',
        raceResults: null,
        telemetries: {},
        isReplaying: false
      });
    },
    [onSelectTrack, playersForm, carStats, totalLaps]
  );

  const resolvedAiColor =
    aiColor.toLowerCase() === playersForm[0].color.toLowerCase()
      ? CAR_LIVERY_PALETTE.find(
          (c) => c.hex.toLowerCase() !== playersForm[0].color.toLowerCase()
        )?.hex || CAR_LIVERY_PALETTE[1].hex
      : aiColor;

  const handleMuteToggle = () => {
    const nextMute = audio.toggleMute();
    setIsMuted(nextMute);
  };

  const handleFormChange = (idx: number, field: 'name' | 'carType', value: string) => {
    if (idx === 0 && field === 'name') {
      try {
        localStorage.setItem('drawrace_f1_pilot_name_v1', value);
      } catch {
        // ignore
      }
    }
    setPlayersForm((prev) => ({
      ...prev,
      [idx]: {
        ...prev[idx],
        [field]: value
      }
    }));
  };

  const handlePlayerColorChange = (idx: number, newHex: string) => {
    setPlayersForm((prev) => {
      const oldHex = prev[idx].color;
      if (oldHex.toLowerCase() === newHex.toLowerCase()) return prev;
      const next = { ...prev };
      // If another pilot currently owns this color, swap cleanly so every car stays 100% unique
      Object.keys(next).forEach((k) => {
        const otherIdx = Number(k);
        if (otherIdx !== idx && next[otherIdx].color.toLowerCase() === newHex.toLowerCase()) {
          next[otherIdx] = { ...next[otherIdx], color: oldHex };
        }
      });
      next[idx] = { ...next[idx], color: newHex };
      return next;
    });

    if (idx === 0 && aiColor.toLowerCase() === newHex.toLowerCase()) {
      const fallbackAi =
        CAR_LIVERY_PALETTE.find((c) => c.hex.toLowerCase() !== newHex.toLowerCase())?.hex ||
        CAR_LIVERY_PALETTE[1].hex;
      setAiColor(fallbackAi);
    }
    audio.playBeep(520, 0.05, 'sine');
  };

  // Instant play with the CURRENT/LAST setup: selected track (Óvalo only
  // on the very first run, the last one played after that), the mode, laps,
  // light and weather as configured in the wizard — straight into drawing
  // (<10 s to play). Never force Óvalo or Vs IA again — those were the
  // "always the same circuit" bugs Diego reported. handleStartSetup builds
  // the player list from the live configuration and clears any pending
  // challenge context.
  const handleQuickPlay = () => {
    handleStartSetup();
  };

  // Race against your own best traced lap on this track (fully offline).
  const handleStartLocalGhost = () => {
    const ghost = localGhosts[selectedTrack.id];
    if (!ghost) return;
    activeLinkChallengeRef.current = null;
    activeDailyKeyRef.current = null;
    setDailyDoneToday(false);
    const entry: LeaderboardEntry = {
      id: `local-${selectedTrack.id}`,
      trackId: selectedTrack.id,
      driverName: `Tu fantasma`,
      regionCode: playerRegion,
      regionName: 'Local',
      carType: ghost.carType,
      carColor: ghost.color,
      lapTimeMs: ghost.lapTimeMs,
      apexScore: 0,
      smoothnessScore: 0,
      topSpeedKmh: 0,
      weather,
      createdAt: Date.now(),
      challengeCode: 'LOCAL',
      ghostPath: ghost.path
    };
    handleStartGhostChallenge(entry, selectedTrack);
  };

  // Accept a challenge that arrived via a shared link (#r=...): straight into
  // that track, 1 lap, against the challenger's ghost/mark.
  const handleAcceptLinkChallenge = () => {
    const challenge = incomingChallenge;
    if (!challenge) return;
    const targetTrack = tracks.find((t) => t.id === challenge.trackId) || selectedTrack;
    activeLinkChallengeRef.current = challenge;
    activeDailyKeyRef.current = null;
    setDailyDoneToday(false);
    const entry: LeaderboardEntry = {
      id: `link-${challenge.trackId}-${challenge.timeMs}`,
      trackId: challenge.trackId,
      driverName: challenge.driverName || 'Un amigo',
      regionCode: playerRegion,
      regionName: 'Reto por enlace',
      carType: challenge.carType || 'balanced',
      carColor: challenge.carColor || '#f43f5e',
      lapTimeMs: challenge.timeMs,
      apexScore: 0,
      smoothnessScore: 0,
      topSpeedKmh: 0,
      weather,
      createdAt: Date.now(),
      challengeCode: 'LINK',
      ghostPath: challenge.ghostPath
    };
    setIncomingChallenge(null);
    handleStartGhostChallenge(entry, targetTrack, 1);
    audio.playBeep(520, 0.1, 'sine');
  };

  // Daily challenge: today's seeded track + weather + light, solo, 1 lap.
  const handleStartDailyChallenge = () => {
    const daily = getDailyChallenge();
    const targetTrack = tracks.find((t) => t.id === daily.trackId) || getDefaultTrack();
    activeDailyKeyRef.current = daily.dateKey;
    activeLinkChallengeRef.current = null;
    setActiveChallengeEntry(null);
    setActiveOnlineRoom(null);
    onSelectTrack(targetTrack);
    onSetGameMode('solo');
    setTotalLaps(1);
    setLightingPreset(daily.lighting);
    setWeather(daily.weather);
    useGameStore.setState({
      selectedTrack: targetTrack,
      gameMode: 'solo',
      totalLaps: 1,
      lightingPreset: daily.lighting,
      weather: daily.weather
    });
    onSetupPlayers([
      {
        name: playersForm[0].name || 'Piloto Solo',
        carType: playersForm[0].carType,
        color: playersForm[0].color,
        isAI: false
      }
    ]);
    audio.playBeep(500, 0.1, 'sine');
  };

  // Share this race as a challenge: Web Share API (with PNG card when the
  // platform accepts files), clipboard fallback with visual confirmation.
  const handleShareChallenge = async (myTimeMs: number, isRecord: boolean) => {
    const ghost = loadGhosts()[selectedTrack.id];
    const payload: ChallengePayload = {
      trackId: selectedTrack.id,
      timeMs: myTimeMs,
      stars: lastRaceStars || 0,
      driverName: playersForm[0].name,
      carType: playersForm[0].carType,
      carColor: playersForm[0].color,
      ghostPath: ghost?.path
    };
    const url = buildChallengeUrl(payload);
    const text = buildShareText(payload, selectedTrack.name, isRecord);
    try {
      const nav = navigator as Navigator & {
        canShare?: (data: ShareData) => boolean;
      };
      if (typeof navigator.share === 'function') {
        const png = await generateResultCardPng({
          trackName: selectedTrack.name,
          timeMs: myTimeMs,
          stars: lastRaceStars || 0,
          isRecord
        });
        if (png && nav.canShare) {
          const file = new File([png], 'draw-race-resultado.png', { type: 'image/png' });
          if (nav.canShare({ files: [file] })) {
            await navigator.share({ title: 'Draw Race — ¿Lo superas?', text, url, files: [file] });
            setShareFeedback('¡Reto compartido!');
            return;
          }
        }
        await navigator.share({ title: 'Draw Race — ¿Lo superas?', text, url });
        setShareFeedback('¡Reto compartido!');
        return;
      }
      throw new Error('share unavailable');
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return; // user cancelled
      try {
        await navigator.clipboard.writeText(`${text} ${url}`);
        setShareFeedback('¡Enlace de reto copiado! Pégalo donde quieras.');
        audio.playBeep(660, 0.06, 'sine');
      } catch {
        setShareFeedback('No se pudo compartir en este dispositivo.');
      }
    }
  };

  const handleStartSetup = () => {
    activeLinkChallengeRef.current = null;
    activeDailyKeyRef.current = null;
    setDailyDoneToday(false);
    setActiveChallengeEntry(null);
    setActiveOnlineRoom(null);
    const list: {
      name: string;
      carType: CarType;
      color?: string;
      isAI: boolean;
      aiArchetype?: AIArchetype;
    }[] = [];

    if (gameMode === 'solo') {
      list.push({
        name: playersForm[0].name || 'Piloto Solo',
        carType: playersForm[0].carType,
        color: playersForm[0].color,
        isAI: false
      });
    } else if (gameMode === 'ai') {
      list.push({
        name: playersForm[0].name || 'Jugador',
        carType: playersForm[0].carType,
        color: playersForm[0].color,
        isAI: false
      });
      // The bot races with EXACTLY the archetype picked in the wizard
      // (Paso 2 selector) or remembered from the saved setup — no surprises.
      list.push(buildAiRival(selectedAiArchetype, resolvedAiColor));
    } else {
      for (let i = 0; i < numPlayers; i++) {
        list.push({
          name: playersForm[i].name || `Jugador ${i + 1}`,
          carType: playersForm[i].carType,
          color: playersForm[i].color,
          isAI: false
        });
      }
    }

    onSetupPlayers(list);
    audio.playBeep(440, 0.1, 'sine');
  };

  const inShell = phase === 'menu' || phase === 'car_selection';

  return (
    <div
      className={`w-full flex flex-col gap-2 sm:gap-3 ${inShell ? 'flex-1 min-h-0' : ''}`}
      id="game-dashboard-ui"
    >
      {/* ONLINE RANKING, GHOST CHALLENGES & MULTIPLAYER ROOMS MODAL */}
      {onlineHubEverOpened && (
        <Suspense fallback={null}>
          <OnlineHubModal
            isOpen={onlineHubOpen}
        initialTab={onlineHubTab}
        tracks={tracks}
        selectedTrack={selectedTrack}
        playerName={playersForm[0].name}
        playerRegion={playerRegion}
        playerCarType={playersForm[0].carType}
        playerColor={playersForm[0].color}
        totalLaps={totalLaps}
        lightingPreset={lightingPreset}
        weather={weather}
        onUpdateProfile={({ name, regionCode, carType, color }) => {
          handleFormChange(0, 'name', name);
          handleFormChange(0, 'carType', carType);
          handlePlayerColorChange(0, color);
          setPlayerRegion(regionCode);
          try {
            localStorage.setItem('drawrace_f1_region_v1', regionCode);
          } catch {
            // ignore
          }
        }}
        onClose={() => setOnlineHubOpen(false)}
        initialJoinCode={pendingInviteCode}
        onInviteConsumed={() => setPendingInviteCode(null)}
        onStartGhostChallenge={handleStartGhostChallenge}
        onOnlineRoomDrawingStart={handleOnlineRoomDrawingStart}
        onOnlineRoomRaceStart={handleOnlineRoomRaceStart}
          />
        </Suspense>
      )}

      {/* COMPACT HEADER / NAV PANEL */}
      <div className="flex flex-wrap items-center justify-between bg-slate-900 border border-slate-800 rounded-xl shadow-md px-3 py-2 sm:px-4 sm:py-2.5 gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="p-1.5 bg-gradient-to-br from-amber-400 to-rose-500 rounded-lg text-slate-950 shrink-0">
            <Flag className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h1 className="font-sans font-extrabold text-sm sm:text-lg tracking-tight text-white flex items-center gap-2 truncate">
              <span>DRAW RACE</span>
              <span className="text-slate-400 text-xs font-normal hidden md:inline">
                · Campeonato F1 3D
              </span>
            </h1>
          </div>
        </div>

        {/* Ranking Mundial/Regional, Salas Online, Audio & Quick Play controls */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            onClick={() => {
              setOnlineHubTab('leaderboard');
              setOnlineHubOpen(true);
              audio.playBeep(520, 0.06, 'sine');
            }}
            className="flex items-center gap-1.5 px-2.5 py-1.5 min-h-[40px] min-w-[40px] justify-center rounded-lg bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/50 text-amber-300 font-extrabold text-xs transition-all cursor-pointer whitespace-nowrap"
            title="Clasificación Mundial y Regional y Retos Fantasma"
            aria-label="Ranking y Retos"
          >
            <Trophy className="w-4 h-4 text-amber-400" />
            <span className="hidden md:inline">Ranking & Retos</span>
          </button>

          <button
            onClick={() => {
              setOnlineHubTab('multiplayer');
              setOnlineHubOpen(true);
              audio.playBeep(560, 0.06, 'sine');
            }}
            className="flex items-center gap-1.5 px-2.5 py-1.5 min-h-[40px] min-w-[40px] justify-center rounded-lg bg-cyan-400/15 hover:bg-cyan-400/25 border border-cyan-400/50 text-cyan-300 font-extrabold text-xs transition-all cursor-pointer whitespace-nowrap"
            title="Jugar Online con amigos desde distintos dispositivos"
            aria-label="Salas Online"
          >
            <Globe className="w-4 h-4 text-cyan-400" />
            <span className="hidden md:inline">Salas Online</span>
          </button>

          {phase === 'menu' && (
            <button
              onClick={handleQuickPlay}
              className={`flex items-center gap-1.5 px-3 py-1.5 min-h-[38px] rounded-lg ${PRIMARY_CTA_CLASS} active:scale-95 font-extrabold text-xs shadow-md transition-all cursor-pointer whitespace-nowrap`}
            >
              <Play className="w-3.5 h-3.5 fill-slate-950" />
              <span>¡JUGAR YA!</span>
            </button>
          )}
          <PWAInstallButton />
          <button
            onClick={handleMuteToggle}
            className="flex items-center gap-1.5 px-2.5 py-1.5 min-h-[38px] rounded-lg border border-slate-800 hover:bg-slate-800 active:scale-95 text-slate-300 transition-all cursor-pointer"
          >
            {isMuted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4 text-emerald-400" />}
            <span className="text-[11px] font-mono font-bold hidden sm:inline">{isMuted ? 'MUTE' : 'SONIDO'}</span>
          </button>
        </div>
      </div>

      {/* INCOMING LINK CHALLENGE BANNER */}
      {phase === 'menu' && incomingChallenge && (
        <div className="flex flex-wrap items-center justify-between gap-2 bg-gradient-to-r from-rose-500/25 via-slate-900 to-amber-500/25 border border-rose-400/60 rounded-xl px-3 py-2.5 shadow-lg animate-fadeIn">
          <div className="flex items-center gap-2 min-w-0">
            <Swords className="w-5 h-5 text-rose-400 shrink-0" />
            <p className="text-xs sm:text-sm text-white font-bold">
              ¡Te han retado{incomingChallenge.driverName ? ` ${incomingChallenge.driverName}` : ''}!
              Bate{' '}
              <span className="text-amber-300 font-mono">{formatTimeEs(incomingChallenge.timeMs)}</span>{' '}
              en{' '}
              <span className="text-amber-300">
                {tracks.find((t) => t.id === incomingChallenge.trackId)?.name || 'este circuito'}
              </span>
              {incomingChallenge.ghostPath ? ' — su fantasma corre contigo 👻' : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleAcceptLinkChallenge}
              className="px-3.5 py-2 min-h-[40px] rounded-xl bg-rose-500 hover:bg-rose-400 active:scale-95 text-white font-extrabold text-xs shadow-md transition-all cursor-pointer whitespace-nowrap"
            >
              ACEPTAR RETO
            </button>
            <button
              type="button"
              onClick={() => setIncomingChallenge(null)}
              className="px-2.5 py-2 min-h-[40px] rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs transition-all cursor-pointer"
            >
              Ahora no
            </button>
          </div>
        </div>
      )}

      {/* DAILY CHALLENGE STRIP — compact, fixed under the header */}
      {phase === 'menu' && (
        <div className="flex items-center justify-between gap-2 bg-slate-900 border border-cyan-400/40 rounded-xl px-3 py-2 shadow-md shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Calendar className="w-4 h-4 text-cyan-300 shrink-0" />
            <p className="text-[11px] sm:text-xs text-slate-200 truncate">
              <span className="font-extrabold text-cyan-300">RETO DE HOY:</span>{' '}
              <span className="font-bold text-white">
                {tracks.find((t) => t.id === dailyChallenge.trackId)?.name}
              </span>{' '}
              ·{' '}
              {dailyChallenge.weather === 'rain' ? (
                <span className="inline-flex items-center gap-1"><CloudRain className="w-3.5 h-3.5 inline" /> Lluvia</span>
              ) : (
                <span className="inline-flex items-center gap-1"><Sun className="w-3.5 h-3.5 inline" /> Seco</span>
              )}{' '}
              ·{' '}
              {dailyChallenge.lighting === 'day'
                ? 'Día'
                : dailyChallenge.lighting === 'sunset'
                  ? 'Atardecer'
                  : 'Noche'}
              {dailyStreak.streak > 0 && (
                <span className="text-amber-300 font-bold">
                  {' '}
                  · <Flame className="w-3 h-3 inline -mt-0.5" /> {dailyStreak.streak}
                </span>
              )}
              {dailyStreak.lastPlayedDate === dailyChallenge.dateKey && (
                <span className="text-emerald-300 font-bold"> · ✔ Hecho</span>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={handleStartDailyChallenge}
            className="px-3 py-2 min-h-[40px] rounded-lg bg-cyan-500 hover:bg-cyan-400 active:scale-95 text-slate-950 font-extrabold text-[11px] shadow-md transition-all cursor-pointer whitespace-nowrap shrink-0"
          >
            JUGAR RETO
          </button>
        </div>
      )}

      {/* MENU WIZARD — 3 steps (Circuito → Modo → Carrera), one viewport
          each, inside its own touch scroller. Replaces the old single
          ~1.500 px column that depended on document scroll. */}
      {phase === 'menu' && (
        <div className="flex flex-col gap-2 flex-1 min-h-0 animate-fadeIn">
          {/* Step indicator — also a direct jump control */}
          <div className="flex items-center gap-1.5 shrink-0" aria-label="Pasos de configuración">
            {[
              { n: 1 as const, label: 'Circuito' },
              { n: 2 as const, label: 'Modo' },
              { n: 3 as const, label: 'Carrera' }
            ].map((s) => {
              const state =
                menuStep === s.n ? 'active' : menuStep > s.n ? 'done' : 'todo';
              return (
                <button
                  key={s.n}
                  type="button"
                  onClick={() => {
                    setMenuStep(s.n);
                    audio.playBeep(300, 0.05, 'sine');
                  }}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg border text-[11px] font-extrabold transition-all cursor-pointer min-h-[40px] ${
                    state === 'active'
                      ? 'bg-amber-400/15 border-amber-400 text-amber-300'
                      : state === 'done'
                        ? 'bg-emerald-500/10 border-emerald-500/50 text-emerald-300'
                        : 'bg-slate-900 border-slate-800 text-slate-400'
                  }`}
                >
                  {state === 'done' ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <span>{s.n}</span>
                  )}
                  <span>{s.label}</span>
                </button>
              );
            })}
          </div>

          {/* Scrollable step content (internal touch scroll, see .scroll-touch) */}
          <div className="scroll-touch flex-1 min-h-0">
            {menuStep === 1 && (
              <div className="bg-slate-900 border border-slate-800 p-3 rounded-xl shadow-md flex flex-col gap-2">
                <div className="flex items-center justify-between border-b border-slate-800 pb-1.5">
                  <h3 className="font-sans font-bold text-white text-xs sm:text-sm flex items-center gap-1.5">
                    <Sliders className="w-4 h-4 text-amber-400" />
                    Paso 1 · Elige el Circuito
                  </h3>
                  <span
                    className="text-[11px] text-amber-300 font-mono font-bold"
                    title="Estrellas totales ganadas"
                  >
                    <Star className="w-3.5 h-3.5 inline -mt-0.5 fill-amber-300 text-amber-300" /> {totalStars(trackStars)}/18 · {selectedTrack.difficulty}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  {tracks.map((tk) => {
                    // All tracks playable from the start — stars are medals, not locks.
                    const isSelected = tk.id === selectedTrack.id;
                    const diffText =
                      tk.difficulty === 'Fácil'
                        ? 'text-emerald-400'
                        : tk.difficulty === 'Medio'
                          ? 'text-amber-400'
                          : 'text-rose-400';
                    const centerlinePts = tk.outerBoundary
                      .filter((_, i) => i % 2 === 0)
                      .map((oPt, idx) => {
                        const iPt = tk.innerBoundary[idx * 2] || oPt;
                        return `${((oPt.x + iPt.x) * 0.5).toFixed(0)},${((oPt.y + iPt.y) * 0.5).toFixed(0)}`;
                      })
                      .join(' ');
                    const isRealGp =
                      tk.id === 'jarama' || tk.id === 'madring' || tk.id === 'monaco';
                    const shortName = tk.name.split('–')[0].trim();

                    return (
                      <button
                        key={tk.id}
                        type="button"
                        onClick={() => {
                          onSelectTrack(tk);
                          audio.playBeep(330, 0.08, 'sine');
                        }}
                        className={`relative flex flex-col gap-1.5 text-left p-2.5 rounded-xl border transition-all duration-150 min-h-[100px] cursor-pointer ${
                          isSelected
                            ? 'bg-slate-800/95 border-amber-400 shadow-sm'
                            : 'bg-slate-950/55 border-slate-800 hover:border-slate-700 hover:bg-slate-800/40'
                        }`}
                      >
                        <div
                          className={`w-full h-9 rounded-lg flex items-center justify-center border ${
                            isSelected
                              ? 'bg-slate-950 border-amber-400/50'
                              : 'bg-slate-900/90 border-slate-800'
                          }`}
                        >
                          <svg viewBox="40 20 720 460" className="w-16 h-8 overflow-visible">
                            <polygon
                              points={centerlinePts}
                              fill="none"
                              stroke="#0f172a"
                              strokeWidth="34"
                              strokeLinejoin="round"
                              strokeLinecap="round"
                            />
                            <polygon
                              points={centerlinePts}
                              fill="none"
                              stroke={isSelected ? '#fbbf24' : isRealGp ? '#38bdf8' : '#94a3b8'}
                              strokeWidth="18"
                              strokeLinejoin="round"
                              strokeLinecap="round"
                            />
                            <line
                              x1={tk.startLine.p1.x}
                              y1={tk.startLine.p1.y}
                              x2={tk.startLine.p2.x}
                              y2={tk.startLine.p2.y}
                              stroke="#ef4444"
                              strokeWidth="22"
                              strokeLinecap="round"
                            />
                          </svg>
                        </div>

                        <span className="font-bold text-white text-[11px] font-sans leading-tight line-clamp-2">
                          {shortName}
                        </span>
                        <span className="flex items-center gap-1.5 flex-wrap text-[10px] font-mono font-bold">
                          <span className={diffText}>{tk.difficulty}</span>
                          <span className="text-amber-300">
                            {starIcons(trackStars[tk.id] || 0)}
                          </span>
                          {trackRecords[tk.id] && (
                            <span className="text-cyan-400 tabular-nums">
                              {(trackRecords[tk.id] / 1000).toFixed(2)}s
                            </span>
                          )}
                        </span>
                        {isSelected && (
                          <span className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-amber-400 border border-amber-300 text-slate-950 flex items-center justify-center">
                            <Check className="w-3 h-3 stroke-[3]" />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {menuStep === 2 && (
              <div className="bg-slate-900 border border-slate-800 p-3 rounded-xl shadow-md flex flex-col gap-2">
                <h3 className="font-sans font-bold text-white text-xs sm:text-sm flex items-center gap-1.5 border-b border-slate-800 pb-1.5">
                  <Users className="w-4 h-4 text-amber-400" />
                  Paso 2 · Modo de Juego
                </h3>

                <div className="flex flex-col gap-2">
                  {[
                    {
                      id: 'solo' as const,
                      title: 'Solo · Contrarreloj',
                      sub: 'Tú contra el crono y tu mejor vuelta',
                      icon: Trophy,
                      accent: 'text-indigo-400'
                    },
                    {
                      id: 'ai' as const,
                      title: 'Vs IA · Duelo GP',
                      sub: 'Un rival de IA corre contra tu trazada',
                      icon: Cpu,
                      accent: 'text-cyan-400'
                    },
                    {
                      id: 'multiplayer' as const,
                      title: '2–4 Local · Por turnos',
                      sub: 'Varios pilotos en este mismo dispositivo',
                      icon: Users,
                      accent: 'text-emerald-400'
                    }
                  ].map((m) => {
                    const Icon = m.icon;
                    const active = gameMode === m.id && !activeOnlineRoom;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          onSetGameMode(m.id);
                          audio.playBeep(330, 0.08, 'sine');
                        }}
                        className={`flex items-center gap-3 text-left p-3 min-h-[64px] rounded-xl border transition-all cursor-pointer ${
                          active
                            ? 'bg-slate-800 border-amber-400 shadow-sm'
                            : 'bg-slate-950/50 border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        <Icon
                          className={`w-6 h-6 shrink-0 ${active ? 'text-amber-400' : m.accent}`}
                        />
                        <span className="flex-1 min-w-0">
                          <span className="block font-bold text-white text-sm">{m.title}</span>
                          <span className="block text-[11px] text-slate-400">{m.sub}</span>
                        </span>
                        <span
                          className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border ${
                            active
                              ? 'bg-amber-400 border-amber-300 text-slate-950'
                              : 'border-slate-700 text-transparent'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5 stroke-[3]" />
                        </span>
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    onClick={() => {
                      audio.playBeep(560, 0.08, 'sine');
                      setOnlineHubTab('multiplayer');
                      setOnlineHubOpen(true);
                    }}
                    className={`flex items-center gap-3 text-left p-3 min-h-[64px] rounded-xl border transition-all cursor-pointer ${
                      activeOnlineRoom
                        ? 'bg-emerald-500/20 border-emerald-400 shadow-sm'
                        : 'bg-slate-950/50 border-emerald-500/40 hover:border-emerald-400 hover:bg-emerald-500/10'
                    }`}
                  >
                    <Wifi className="w-6 h-6 shrink-0 text-emerald-400" />
                    <span className="flex-1 min-w-0">
                      <span className="block font-bold text-white text-sm">
                        Online · Multidispositivo
                      </span>
                      <span className="block text-[11px] text-emerald-300">
                        {activeOnlineRoom
                          ? `Sala ${activeOnlineRoom.code} en curso`
                          : 'Salas con amigos desde otros dispositivos'}
                      </span>
                    </span>
                  </button>

                  {/* Local ghost challenge for the selected track (offline) */}
                  {localGhosts[selectedTrack.id] && (
                    <button
                      type="button"
                      onClick={handleStartLocalGhost}
                      className="flex items-center gap-3 text-left p-3 min-h-[56px] rounded-xl bg-violet-500/15 hover:bg-violet-500/25 border border-violet-400/60 text-violet-200 font-extrabold text-xs cursor-pointer transition-all"
                      title="Corre contra la trazada de tu mejor vuelta en este circuito, sin conexión"
                    >
                      <span className="text-xl shrink-0">👻</span>
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm">Corre contra tu fantasma</span>
                        <span className="block text-[11px] font-bold text-violet-300">
                          {selectedTrack.name} ·{' '}
                          {(localGhosts[selectedTrack.id].lapTimeMs / 1000).toFixed(2)}s
                        </span>
                      </span>
                    </button>
                  )}
                </div>

                {/* AI rival selector — only in «Vs IA»: the archetype used to
                    be pickable solely on car_selection, which the wizard and
                    «¡JUGAR YA!» skip, so the bot raced with an unseen default.
                    The pick is the same state persisted in drawrace_f1_setup_v1
                    and consumed by handleStartSetup via buildAiRival. */}
                {gameMode === 'ai' && !activeOnlineRoom && (
                  <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-bold text-white flex items-center gap-1.5 px-0.5">
                      <Cpu className="w-3.5 h-3.5 text-cyan-400" />
                      Tu rival de IA
                    </span>
                    <div className="flex flex-col gap-1.5">
                      {AI_ARCHETYPES.map((arch) => {
                        const active = selectedAiArchetype === arch.id;
                        return (
                          <button
                            key={arch.id}
                            type="button"
                            onClick={() => {
                              setSelectedAiArchetype(arch.id);
                              audio.playBeep(392, 0.08, 'sine');
                            }}
                            className={`flex items-center gap-3 text-left p-3 min-h-[52px] rounded-xl border transition-all cursor-pointer ${
                              active
                                ? 'bg-slate-800 border-amber-400 shadow-sm'
                                : 'bg-slate-950/50 border-slate-800 hover:border-slate-700'
                            }`}
                          >
                            <span className="flex-1 min-w-0">
                              <span className="block font-bold text-white text-sm">{arch.name}</span>
                              <span className="block text-[11px] text-slate-400">{arch.trait}</span>
                            </span>
                            <span
                              className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border ${
                                active
                                  ? 'bg-amber-400 border-amber-300 text-slate-950'
                                  : 'border-slate-700 text-transparent'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5 stroke-[3]" />
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {gameMode === 'multiplayer' && (
                  <div className="flex items-center justify-between bg-slate-950/50 border border-slate-800 rounded-xl px-3 py-2">
                    <span className="text-xs font-bold text-white">Jugadores locales</span>
                    <div className="flex gap-1.5">
                      {[2, 3, 4].map((num) => (
                        <button
                          key={num}
                          type="button"
                          onClick={() => {
                            setNumPlayers(num);
                            audio.playBeep(261.63, 0.05, 'sine');
                          }}
                          className={`w-10 h-10 rounded-lg font-mono font-bold text-sm flex items-center justify-center border transition-all cursor-pointer ${
                            numPlayers === num
                              ? 'bg-amber-400 text-slate-950 border-amber-400'
                              : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700'
                          }`}
                        >
                          {num}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {menuStep === 3 && (
              <div className="flex flex-col gap-2.5">
                {/* Summary of the full selection */}
                <div className="bg-slate-900 border border-amber-400/40 rounded-xl px-3 py-2.5 shadow-md flex items-center gap-2.5">
                  <Flag className="w-4 h-4 text-amber-400 shrink-0" />
                  <p className="text-xs sm:text-sm text-slate-200 min-w-0">
                    <span className="font-extrabold text-white">{selectedTrack.name}</span>
                    {' · '}
                    {gameMode === 'solo'
                      ? 'Contrarreloj'
                      : gameMode === 'ai'
                        ? `Vs IA · ${aiArchetypeInfo(selectedAiArchetype).name}`
                        : `${numPlayers} Local`}
                    {' · '}
                    {totalLaps === 1 ? '1 vuelta' : `${totalLaps} vueltas`}
                    {' · '}
                    {lightingPreset === 'day' ? (
                      <span className="inline-flex items-center gap-1"><Sun className="w-3.5 h-3.5 inline" /> Día</span>
                    ) : lightingPreset === 'sunset' ? (
                      <span className="inline-flex items-center gap-1"><Sunset className="w-3.5 h-3.5 inline" /> Atardecer</span>
                    ) : (
                      <span className="inline-flex items-center gap-1"><Moon className="w-3.5 h-3.5 inline" /> Noche</span>
                    )}
                    {' · '}
                    {weather === 'rain' ? (
                      <span className="inline-flex items-center gap-1"><CloudRain className="w-3.5 h-3.5 inline" /> Lluvia</span>
                    ) : (
                      <span className="inline-flex items-center gap-1"><CloudOff className="w-3.5 h-3.5 inline" /> Seco</span>
                    )}
                  </p>
                </div>

                {/* Lap count */}
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 flex flex-col gap-1.5 shadow-md">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white flex items-center gap-1.5">
                      <Flag className="w-3.5 h-3.5 text-amber-400" />
                      Vueltas
                    </span>
                    <span className="text-[10px] font-mono text-amber-400 font-bold">
                      {totalLaps === 1 ? 'Sprint 1 Vuelta' : `${totalLaps} Vueltas · Trazadas + DRS`}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {[
                      { laps: 1, label: '1V', sub: 'Sprint' },
                      { laps: 2, label: '2V', sub: 'Duelo' },
                      { laps: 3, label: '3V', sub: 'GP F1' },
                      { laps: 5, label: '5V', sub: 'Endurance' }
                    ].map((opt) => (
                      <button
                        key={opt.laps}
                        type="button"
                        onClick={() => {
                          setTotalLaps(opt.laps);
                          audio.playBeep(360 + opt.laps * 40, 0.06, 'sine');
                        }}
                        className={`flex flex-col items-center justify-center py-1.5 px-1 min-h-[44px] rounded-lg border text-center transition-all cursor-pointer ${
                          totalLaps === opt.laps
                            ? 'bg-amber-400 text-slate-950 border-amber-300 font-extrabold shadow-sm'
                            : 'bg-slate-950/60 text-slate-300 border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        <span className="text-xs font-mono font-bold tabular-nums">{opt.label}</span>
                        <span
                          className={`text-[9px] font-mono ${
                            totalLaps === opt.laps ? 'text-slate-900 font-bold' : 'text-slate-400'
                          }`}
                        >
                          {opt.sub}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Atmosphere: time of day & weather */}
                <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 flex flex-col gap-1.5 shadow-md">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
                      Condiciones y Atmósfera 3D
                    </span>
                    <span className="text-[10px] font-mono text-cyan-400 font-bold">
                      {weather === 'rain' ? 'Asfalto Mojado PBR + Spray' : 'Asfalto Seco PBR 60 FPS'}
                    </span>
                  </div>
                  <div className="grid grid-cols-5 gap-1.5">
                    {[
                      { id: 'day' as const, label: 'Día', sub: 'Sol GP', Icon: Sun },
                      { id: 'sunset' as const, label: 'Ocaso', sub: 'Dorado', Icon: Sunset },
                      { id: 'night' as const, label: 'Noche', sub: 'Focos', Icon: Moon }
                    ].map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setLightingPreset(preset.id);
                          audio.playBeep(420, 0.05, 'sine');
                        }}
                        className={`flex flex-col items-center justify-center py-1.5 px-1 min-h-[44px] rounded-lg border text-center transition-all cursor-pointer ${
                          lightingPreset === preset.id
                            ? 'bg-slate-800 text-amber-300 border-amber-400 font-bold shadow-sm'
                            : 'bg-slate-950/60 text-slate-300 border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        <preset.Icon className="w-4 h-4" />
                        <span className="text-[11px] font-bold whitespace-nowrap">{preset.label}</span>
                        <span className="text-[9.5px] font-mono text-slate-400">{preset.sub}</span>
                      </button>
                    ))}
                    {[
                      { id: 'dry' as const, label: 'Seco', sub: 'Slicks', Icon: CloudOff },
                      { id: 'rain' as const, label: 'Lluvia', sub: 'Wet GP', Icon: CloudRain }
                    ].map((wOpt) => (
                      <button
                        key={wOpt.id}
                        type="button"
                        onClick={() => {
                          setWeather(wOpt.id);
                          audio.playBeep(wOpt.id === 'rain' ? 310 : 490, 0.06, 'sine');
                        }}
                        className={`flex flex-col items-center justify-center py-1.5 px-1 min-h-[44px] rounded-lg border text-center transition-all cursor-pointer ${
                          weather === wOpt.id
                            ? wOpt.id === 'rain'
                              ? 'bg-cyan-500/20 text-cyan-300 border-cyan-400 font-extrabold shadow-sm'
                              : 'bg-emerald-500/20 text-emerald-300 border-emerald-400 font-extrabold shadow-sm'
                            : 'bg-slate-950/60 text-slate-300 border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        <wOpt.Icon className="w-4 h-4" />
                        <span className="text-[11px] font-bold whitespace-nowrap">{wOpt.label}</span>
                        <span className="text-[9.5px] font-mono text-slate-400">{wOpt.sub}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    audio.playBeep(440, 0.1, 'sine');
                    onRestart(); // Open Pilot & Car customization screen
                  }}
                  className="w-full min-h-[48px] px-3.5 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 active:scale-[0.99] text-slate-100 font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                >
                  <Car className="w-4 h-4 text-amber-400" />
                  <span>Pilotos y Coches — nombre, color y chasis</span>
                </button>
              </div>
            )}
          </div>

          {/* Bottom step navigation — sibling of the scroller, always visible */}
          <div className="bg-slate-900/95 border border-slate-800 p-2.5 rounded-xl shadow-2xl flex items-center gap-2 shrink-0">
            {menuStep === 1 ? (
              <button
                type="button"
                onClick={() => {
                  audio.playBeep(440, 0.1, 'sine');
                  onRestart(); // Open Pilot & Car customization screen
                }}
                className="min-h-[48px] px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 active:scale-[0.98] text-slate-100 font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shrink-0 whitespace-nowrap"
              >
                <Car className="w-4 h-4 text-amber-400" />
                <span>Pilotos y Coches</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setMenuStep((s) => (s === 3 ? 2 : 1));
                  audio.playBeep(300, 0.06, 'sine');
                }}
                className="min-h-[48px] px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 active:scale-[0.98] text-slate-100 font-bold text-xs flex items-center justify-center gap-1 transition-all cursor-pointer shrink-0 whitespace-nowrap"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Atrás</span>
              </button>
            )}

            {menuStep < 3 ? (
              <button
                type="button"
                onClick={() => {
                  setMenuStep((s) => (s === 1 ? 2 : 3));
                  audio.playBeep(380, 0.06, 'sine');
                }}
                className={`flex-1 min-h-[48px] flex items-center justify-center gap-2 ${PRIMARY_CTA_CLASS} active:scale-[0.98] font-extrabold py-2.5 px-5 rounded-xl shadow-lg transition-all text-sm cursor-pointer whitespace-nowrap`}
              >
                <span>Siguiente</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStartSetup}
                className={`flex-1 min-h-[48px] flex items-center justify-center gap-2 ${PRIMARY_CTA_CLASS} active:scale-[0.98] font-extrabold py-2.5 px-5 rounded-xl shadow-lg transition-all text-sm cursor-pointer whitespace-nowrap`}
              >
                <span>¡A CORRER!</span>
                <Play className="w-4 h-4 fill-slate-950" />
              </button>
            )}
          </div>
        </div>
      )}
      {/* PHASE 2: COMPACT CAR SELECTION & PLAYER REGISTRATION WITH STICKY PLAY BUTTON */}
      {phase === 'car_selection' && (
        <div className="flex flex-col gap-2.5 sm:gap-3 flex-1 min-h-0 animate-fadeIn">
          <div className="scroll-touch flex-1 min-h-0">
          <div className="flex flex-col gap-3 bg-slate-900 border border-slate-800 p-3 sm:p-4 rounded-xl shadow-md">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
              <div className="flex items-center gap-2">
                <Car className="w-4 h-4 text-amber-400" />
                <h3 className="font-sans font-bold text-white text-sm sm:text-base">
                  Configuración de Pilotos y Vehículos
                </h3>
              </div>

              {gameMode === 'multiplayer' && (
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-bold text-slate-300">Jugadores:</span>
                  <div className="flex gap-1">
                    {[2, 3, 4].map((num) => (
                      <button
                        key={num}
                        type="button"
                        onClick={() => {
                          setNumPlayers(num);
                          audio.playBeep(261.63, 0.05, 'sine');
                        }}
                        className={`w-8 h-8 rounded-lg font-mono font-bold text-xs flex items-center justify-center border transition-all cursor-pointer ${
                          numPlayers === num
                            ? 'bg-amber-400 text-slate-950 border-amber-400'
                            : 'bg-slate-950 text-slate-400 border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        {num}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Compact Player & AI Cards Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 sm:gap-3">
              {Array.from({
                length: gameMode === 'solo' ? 1 : gameMode === 'ai' ? 1 : numPlayers
              }).map((_, idx) => {
                const currentCar = carStats[playersForm[idx].carType];
                return (
                  <div
                    key={idx}
                    className="flex flex-col gap-2.5 bg-slate-950/50 border border-slate-800/90 p-3 rounded-xl"
                  >
                    {/* Row 1: Pilot Label + Inline Name Input */}
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-extrabold text-amber-400 font-mono shrink-0">
                        #{idx + 1}
                      </span>
                      <input
                        type="text"
                        maxLength={14}
                        value={playersForm[idx].name}
                        onChange={(e) => handleFormChange(idx, 'name', e.target.value)}
                        aria-label={`Nombre Piloto ${idx + 1}`}
                        className="flex-1 min-w-0 bg-slate-900 border border-slate-800 text-white rounded-lg px-2.5 py-1.5 text-base sm:text-xs font-bold focus:outline-none focus:border-amber-400/60"
                      />
                      <span className="text-[10px] text-slate-400 font-mono shrink-0 hidden sm:inline">
                        {CAR_LIVERY_PALETTE.find((c) => c.hex === playersForm[idx].color)?.name}
                      </span>
                    </div>

                    {/* Row 2: Unique Car Livery Color Swatches */}
                    <div className="grid grid-cols-6 gap-1.5">
                      {CAR_LIVERY_PALETTE.map((swatch) => {
                        const isPicked =
                          playersForm[idx].color.toLowerCase() === swatch.hex.toLowerCase();
                        const activeSlotsCount = gameMode === 'multiplayer' ? numPlayers : 1;
                        const usedByOther = Array.from({ length: activeSlotsCount }).some(
                          (_, otherIdx) =>
                            otherIdx !== idx &&
                            playersForm[otherIdx].color.toLowerCase() === swatch.hex.toLowerCase()
                        );
                        return (
                          <button
                            key={swatch.id}
                            type="button"
                            onClick={() => handlePlayerColorChange(idx, swatch.hex)}
                            title={
                              usedByOther
                                ? `${swatch.name} (intercambiar con otro piloto)`
                                : swatch.name
                            }
                            className={`relative h-8 rounded-lg border flex items-center justify-center transition-all cursor-pointer ${
                              isPicked
                                ? 'border-white ring-2 ring-amber-400/80 scale-105'
                                : usedByOther
                                  ? 'border-slate-700 opacity-45 hover:opacity-90'
                                  : 'border-slate-800 hover:border-slate-500'
                            }`}
                            style={{ backgroundColor: swatch.hex }}
                          >
                            {isPicked && <Check className="w-3.5 h-3.5 text-slate-950 stroke-[3]" />}
                          </button>
                        );
                      })}
                    </div>

                    {/* Row 3: Chassis Type Selector + Inline Compact Stat Bars */}
                    <div className="grid grid-cols-3 gap-1.5">
                      {(Object.keys(carStats) as CarType[]).map((type) => {
                        const car = carStats[type];
                        const isSelected = playersForm[idx].carType === type;
                        return (
                          <button
                            key={type}
                            type="button"
                            onClick={() => {
                              handleFormChange(idx, 'carType', type);
                              audio.playBeep(
                                260 + (type === 'speedster' ? 150 : type === 'drifter' ? -50 : 0),
                                0.08,
                                'sine'
                              );
                            }}
                            className={`py-2 px-1.5 min-h-[38px] rounded-lg border transition-all text-center cursor-pointer ${
                              isSelected
                                ? 'bg-slate-800 border-amber-400 text-white font-bold'
                                : 'bg-slate-900/60 border-slate-800 text-slate-300 hover:border-slate-700'
                            }`}
                          >
                            <span className="text-[11px] capitalize whitespace-nowrap">
                              {car.name}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Compact 1-Line 3-Metric Bar (Velocidad / Acel / Giro) */}
                    <div className="grid grid-cols-3 gap-2 bg-slate-900/60 px-2.5 py-1.5 rounded-lg border border-slate-800/60">
                      <div className="flex flex-col gap-1">
                        <span className="text-[9px] font-mono text-slate-400">Velocidad</span>
                        <div className="h-1.5 bg-slate-950 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-rose-500 rounded-full"
                            style={{
                              width: `${Math.min(100, (currentCar.maxSpeed / 9.0) * 100)}%`
                            }}
                          />
                        </div>
                      </div>
                      <div className="flex flex-col gap-1">
                        <span className="text-[9px] font-mono text-slate-400">Aceleración</span>
                        <div className="h-1.5 bg-slate-950 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-amber-400 rounded-full"
                            style={{
                              width: `${Math.min(100, (currentCar.acceleration / 0.25) * 100)}%`
                            }}
                          />
                        </div>
                      </div>
                      <div className="flex flex-col gap-1">
                        <span className="text-[9px] font-mono text-slate-400">Agarre</span>
                        <div className="h-1.5 bg-slate-950 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-emerald-400 rounded-full"
                            style={{
                              width: `${Math.min(100, (currentCar.grip / 0.12) * 100)}%`
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Compact AI Opponent Configuration Card */}
              {gameMode === 'ai' && (
                <div className="flex flex-col justify-between gap-2.5 bg-slate-950/50 border border-slate-800/90 p-3 rounded-xl">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Cpu className="w-4 h-4 text-cyan-400" />
                      <span className="text-xs font-bold text-white font-mono">
                        Piloto IA Rival
                      </span>
                    </div>
                    <span className="text-[10px] font-mono font-bold text-cyan-400">
                      {CAR_LIVERY_PALETTE.find((c) => c.hex === resolvedAiColor)?.name || 'IA'}
                    </span>
                  </div>

                  {/* AI Color Swatch Picker */}
                  <div className="grid grid-cols-6 gap-1.5">
                    {CAR_LIVERY_PALETTE.map((swatch) => {
                      const isTakenByHuman =
                        playersForm[0].color.toLowerCase() === swatch.hex.toLowerCase();
                      const isPicked =
                        resolvedAiColor.toLowerCase() === swatch.hex.toLowerCase();
                      return (
                        <button
                          key={`ai-${swatch.id}`}
                          type="button"
                          disabled={isTakenByHuman}
                          onClick={() => {
                            setAiColor(swatch.hex);
                            audio.playBeep(520, 0.05, 'sine');
                          }}
                          className={`relative h-8 rounded-lg border flex items-center justify-center transition-all ${
                            isTakenByHuman
                              ? 'border-slate-800 opacity-20 cursor-not-allowed'
                              : isPicked
                                ? 'border-white ring-2 ring-cyan-400/80 scale-105 cursor-pointer'
                                : 'border-slate-800 hover:border-slate-500 cursor-pointer'
                          }`}
                          style={{ backgroundColor: swatch.hex }}
                        >
                          {isPicked && <Check className="w-3.5 h-3.5 text-slate-950 stroke-[3]" />}
                        </button>
                      );
                    })}
                  </div>

                  {/* AI Driving Style 3-Col Selector */}
                  <div className="grid grid-cols-3 gap-1.5">
                    {[
                      {
                        id: 'apex_master' as AIArchetype,
                        title: 'Apex Master',
                        sub: 'Trazada fina',
                        color: 'border-cyan-400 text-cyan-300'
                      },
                      {
                        id: 'aggressive' as AIArchetype,
                        title: 'Predator',
                        sub: 'Ataque total',
                        color: 'border-rose-400 text-rose-300'
                      },
                      {
                        id: 'defensive' as AIArchetype,
                        title: 'Guardian',
                        sub: 'Constante',
                        color: 'border-emerald-400 text-emerald-300'
                      }
                    ].map((arch) => (
                      <button
                        key={arch.id}
                        type="button"
                        onClick={() => setSelectedAiArchetype(arch.id)}
                        className={`p-2 min-h-[48px] rounded-lg border text-center transition-all cursor-pointer flex flex-col items-center justify-center ${
                          selectedAiArchetype === arch.id
                            ? `bg-slate-800 ${arch.color}`
                            : 'bg-slate-900/60 border-slate-800 text-slate-400 hover:text-white'
                        }`}
                      >
                        <span className="text-[11px] font-bold whitespace-nowrap">{arch.title}</span>
                        <span className="text-[9.5px] text-slate-400 whitespace-nowrap">{arch.sub}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          </div>

          {/* BOTTOM BAR FOR CAR SELECTION — sibling of the scroller, always reachable */}
          <div className="bg-slate-900/95 border border-slate-800 p-2.5 sm:p-3 rounded-xl shadow-2xl flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onRestart()}
              className="min-h-[46px] px-4 py-2.5 rounded-xl border border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700 active:scale-[0.98] text-xs font-bold cursor-pointer shrink-0"
            >
              Atrás
            </button>
            <button
              type="button"
              onClick={handleStartSetup}
              className={`flex-1 min-h-[46px] flex items-center justify-center gap-2 ${PRIMARY_CTA_CLASS} active:scale-[0.98] font-extrabold py-2.5 px-6 rounded-xl shadow-lg transition-all text-xs sm:text-sm cursor-pointer whitespace-nowrap`}
            >
              <span>¡SALIR A PISTA Y TRAZAR!</span>
              <Play className="w-4 h-4 fill-slate-950" />
            </button>
          </div>
        </div>
      )}

      {/* PHASE 3: COMPACT DRAWING STATE HUD */}
      {phase === 'drawing' && (
        <div className="flex flex-col gap-2 bg-slate-900 border border-slate-800 px-3 py-2 sm:px-4 sm:py-2.5 rounded-xl shadow-md animate-fadeIn">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-sans font-bold text-white text-xs sm:text-sm flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              <span>
                Fase de Trazado ({totalLaps} {totalLaps === 1 ? 'Vuelta' : 'Vueltas'})
              </span>
            </h3>

            {/* If all players have completed all their lap paths, show prominent start button right in header too */}
            {players.every((p) => p.isAI || (p.lapPaths?.length || 0) >= totalLaps) && (
              <button
                onClick={() => {
                  audio.playBeep(880, 0.15, 'sine');
                  onStartRace();
                }}
                className={`flex items-center gap-1.5 ${PRIMARY_CTA_CLASS} font-extrabold py-1.5 px-4 min-h-[38px] rounded-xl shadow-lg transition-all text-xs cursor-pointer`}
              >
                <span>¡COMENZAR LA CARRERA!</span>
                <Play className="w-3.5 h-3.5 fill-white" />
              </button>
            )}
          </div>

          {/* Active Online Room or Ghost Challenge Status Banner during Drawing */}
          {(activeOnlineRoom || activeChallengeEntry) && (
            <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-950/80 border border-slate-800 px-2.5 py-1.5 rounded-lg text-[11px]">
              {activeOnlineRoom ? (
                <>
                  <div className="flex items-center gap-1.5 text-emerald-300 font-bold">
                    <Wifi className="w-3.5 h-3.5 text-emerald-400 animate-pulse" />
                    <span>Sala Online {activeOnlineRoom.code} · Trazado simultáneo en vivo</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {activeOnlineRoom.players.map((rp) => {
                      const isDone = rp.pathSubmitted || rp.ready;
                      return (
                        <span
                          key={rp.id}
                          className={`font-mono text-[10px] px-2 py-0.5 rounded border ${
                            isDone
                              ? 'bg-emerald-500/15 border-emerald-400/50 text-emerald-300 font-bold'
                              : 'bg-slate-900 border-slate-800 text-slate-400'
                          }`}
                        >
                          {rp.name}: {isDone ? '✅ Listo' : '✏️ Trazando...'}
                        </span>
                      );
                    })}
                  </div>
                  <div className="w-full text-[11px] font-bold text-slate-300">
                    {drawingProgressText(
                      activeOnlineRoom.players.filter((rp) => rp.pathSubmitted || rp.ready).length,
                      activeOnlineRoom.players.length
                    )}
                  </div>
                </>
              ) : activeChallengeEntry ? (
                <div className="flex items-center justify-between w-full gap-2">
                  <div className="flex items-center gap-1.5 text-amber-300 font-bold">
                    <Swords className="w-3.5 h-3.5 text-amber-400" />
                    <span>
                      Reto Fantasma vs {activeChallengeEntry.driverName} ({activeChallengeEntry.challengeCode})
                    </span>
                  </div>
                  <span className="font-mono text-amber-400 font-bold">
                    Objetivo: {(activeChallengeEntry.lapTimeMs / 1000).toFixed(2)}s
                  </span>
                </div>
              ) : null}
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
            {players.map((p, idx) => {
              const isCurrent = idx === activePlayerIndex;
              const savedCount = p.isAI ? totalLaps : (p.lapPaths?.length || 0);
              const hasDrawnAll = p.isAI || savedCount >= totalLaps;
              const stats = carStats[p.carType];

              return (
                <div
                  key={p.id}
                  className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg border transition-all ${
                    isCurrent && !hasDrawnAll
                      ? 'bg-amber-400/10 border-amber-400/60'
                      : hasDrawnAll
                        ? 'bg-slate-950/50 border-slate-800/80'
                        : 'bg-slate-950/20 border-slate-900 opacity-50'
                  }`}
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: p.color || stats.color }}
                  />
                  <div className="flex-1 min-w-0 flex items-center justify-between gap-1">
                    <span className="text-[10px] sm:text-xs font-bold text-white truncate">
                      {p.name}
                    </span>
                    <span className="text-[9.5px] font-mono text-slate-400 shrink-0">
                      {hasDrawnAll
                        ? `Listo`
                        : isCurrent
                          ? `V${Math.min(totalLaps, savedCount + 1)}/${totalLaps}`
                          : 'Espera'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* PHASE 4: RACE RESULTS & ACADEMIC TELEMETRY LAB */}
      {phase === 'results' && raceResults && (
        resultsTab === 'telemetry' ? (
          <Suspense
            fallback={
              <div className="flex flex-col items-center justify-center gap-2 bg-slate-900 border border-slate-800 p-6 rounded-xl text-slate-400 text-sm">
                Cargando el laboratorio de telemetría…
              </div>
            }
          >
            <TelemetryLab
              track={selectedTrack}
              players={players}
              results={raceResults}
              telemetries={useGameStore.getState().telemetries}
              onClose={() => setResultsTab('podium')}
            />
          </Suspense>
        ) : (
          <div className="flex flex-col gap-3 animate-fadeIn">
            <div className="flex flex-col gap-3 bg-slate-900 border border-slate-800 p-3.5 sm:p-4 rounded-xl shadow-lg">
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-800 pb-2.5">
                <div className="flex items-center gap-2.5">
                  <Trophy className="w-6 h-6 text-amber-400 shrink-0" />
                  <div>
                    <h3 className="font-sans font-extrabold text-white text-sm sm:text-lg">
                      Resultados del Gran Premio ({totalLaps} {totalLaps === 1 ? 'Vuelta' : 'Vueltas'})
                    </h3>
                    <p className="text-slate-400 text-[11px]">
                      Clasificación oficial, tiempos totales y vuelta rápida
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    audio.playBeep(520, 0.07, 'sine');
                    setOnlineHubTab('leaderboard');
                    setOnlineHubOpen(true);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/50 text-amber-300 font-extrabold text-xs flex items-center gap-1.5 cursor-pointer transition-all"
                >
                  <Globe className="w-3.5 h-3.5 text-amber-400" />
                  <span>Ver Ranking Mundial / Regional</span>
                </button>
              </div>

              {/* Stars earned this race */}
              {lastRaceStars !== null && (
                <div className="max-w-2xl mx-auto w-full bg-amber-400/10 border border-amber-400/40 rounded-xl p-3 flex flex-col gap-2">
                  <div className="flex items-center justify-center gap-3">
                    <span className="text-2xl sm:text-3xl tracking-widest text-amber-300 font-black">
                      {starIcons(lastRaceStars)}
                    </span>
                    <span className="text-xs sm:text-sm text-amber-200 font-bold">
                      {lastRaceStars === 3
                        ? '¡Carrera perfecta! 3 estrellas'
                        : lastRaceStars === 2
                          ? '¡Muy buena! 2 estrellas — la tercera pide vuelta más rápida y sin golpes'
                          : lastRaceStars === 1
                              ? '1 estrella por terminar — baja tu mejor vuelta para ganar más'
                              : 'Sin estrellas: termina la carrera para ganar la primera'}
                    </span>
                  </div>
                  {lastRaceProgress?.nextStars && (
                    <div className="flex flex-col gap-1">
                      <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-amber-400 transition-all"
                          style={{ width: `${lastRaceProgress.pct}%` }}
                        />
                      </div>
                      <span className="text-[11px] sm:text-xs text-amber-200/90 font-semibold text-center">
                        {lastRaceProgress.cappedByHealth
                          ? `Vas al ${lastRaceProgress.pct} % del camino hacia la ${lastRaceProgress.nextStars}ª estrella — pero esta vez el tope es el coche: llega más entero y es tuya`
                          : `Vas al ${lastRaceProgress.pct} % del camino hacia la ${lastRaceProgress.nextStars}ª estrella`}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Link challenge outcome */}
              {linkOutcome && (
                <div
                  className={`max-w-2xl mx-auto w-full border rounded-xl p-3 flex items-center justify-center gap-2 text-center ${
                    linkOutcome.beaten
                      ? 'bg-emerald-500/15 border-emerald-400/50'
                      : 'bg-rose-500/15 border-rose-400/50'
                  }`}
                >
                  <span className="text-xs sm:text-sm font-extrabold text-white">
                    {linkOutcome.beaten
                      ? `🏆 ¡RETO SUPERADO! Tu ${formatTimeEs(linkOutcome.myTimeMs)} bate los ${formatTimeEs(linkOutcome.challenge.timeMs)} del reto. ¡Devuélvelo con tu enlace de revancha!`
                      : `Reto no superado: tu ${formatTimeEs(linkOutcome.myTimeMs)} contra los ${formatTimeEs(linkOutcome.challenge.timeMs)} del reto. La revancha es OTRA VEZ.`}
                  </span>
                </div>
              )}

              {/* Daily challenge completed */}
              {dailyDoneToday && (
                <div className="max-w-2xl mx-auto w-full bg-cyan-500/15 border border-cyan-400/50 rounded-xl p-2.5 flex items-center justify-center gap-2">
                  <span className="text-xs sm:text-sm font-extrabold text-cyan-200">
                    📅 RETO DE HOY completado
                    {dailyStreak.streak > 0 &&
                      ` · 🔥 Racha de ${dailyStreak.streak} ${dailyStreak.streak === 1 ? 'día' : 'días'}`}
                  </span>
                </div>
              )}

              {/* "So close" hook — right before the OTRA VEZ decision */}
              {almostMessage && (
                <div className="max-w-2xl mx-auto w-full bg-rose-500/10 border border-rose-400/40 rounded-xl p-2.5 flex items-center justify-center">
                  <span className="text-xs sm:text-sm font-bold text-rose-200 text-center">
                    {almostMessage}
                  </span>
                </div>
              )}

              {/* Global & Regional Ranking Publication + Shareable Challenge Code Banner */}
              {publishedEntry && (
                <div className="max-w-2xl mx-auto w-full bg-gradient-to-r from-amber-500/15 via-slate-950 to-emerald-500/15 border border-amber-400/40 rounded-xl p-2.5 sm:p-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Swords className="w-4 h-4 text-amber-400 shrink-0" />
                    <div>
                      <div className="text-xs font-extrabold text-white flex items-center gap-1.5">
                        <span>Tiempo registrado en el Ranking Mundial y Regional ({publishedEntry.regionName})</span>
                      </div>
                      <p className="text-[10.5px] text-slate-300">
                        Comparte tu código de reto para que tus amigos compitan contra tu Ghost 3D:
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-extrabold text-xs sm:text-sm text-amber-300 bg-slate-950 border border-amber-400/50 px-2.5 py-1 rounded-lg">
                      {publishedEntry.challengeCode}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(publishedEntry.challengeCode);
                        setCopiedChallenge(true);
                        audio.playBeep(660, 0.06, 'sine');
                        setTimeout(() => setCopiedChallenge(false), 2500);
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold text-[11px] cursor-pointer transition-all"
                    >
                      {copiedChallenge ? '¡Copiado!' : 'Copiar Reto'}
                    </button>
                  </div>
                </div>
              )}

              {/* Honest publish failure: the time exists locally, the ranking never saw it */}
              {!publishedEntry && publishFailed && (
                <div className="max-w-2xl mx-auto w-full bg-rose-500/10 border border-rose-500/40 rounded-xl p-2.5 sm:p-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <WifiOff className="w-4 h-4 text-rose-300 shrink-0" />
                    <p className="text-xs font-bold text-rose-100">
                      Sin conexión: tu tiempo no se ha publicado en el ranking mundial. Tu récord
                      queda guardado en este dispositivo.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleRetryPublishRecord}
                    disabled={publishRetrying}
                    className={`px-3 py-1.5 rounded-lg bg-rose-500 text-white font-extrabold text-[11px] ${
                      publishRetrying ? 'opacity-50 cursor-wait' : 'hover:bg-rose-400 cursor-pointer'
                    }`}
                  >
                    {publishRetrying ? 'Reintentando…' : 'Reintentar'}
                  </button>
                </div>
              )}

              <div className="flex flex-col gap-2 max-w-2xl mx-auto w-full">
                {(() => {
                  const overallFastestLap = Math.min(
                    ...raceResults
                      .filter((r) => !r.disqualified && (r.bestLap || r.time) > 1000)
                      .map((r) => r.bestLap || r.time)
                  );

                  return [...raceResults]
                    .sort((a, b) => {
                      if (a.disqualified) return 1;
                      if (b.disqualified) return -1;
                      return a.time - b.time;
                    })
                    .map((res, idx) => {
                      const player = players.find((p) => p.id === res.playerId)!;
                      const stats = carStats[player.carType];
                      const displayTime = res.disqualified
                        ? 'DESCALIFICADO'
                        : `${(res.time / 1000).toFixed(2)}s`;
                      const bestLapMs = res.bestLap || res.time;
                      const hasFastestLap =
                        !res.disqualified &&
                        raceResults.length > 1 &&
                        Math.abs(bestLapMs - overallFastestLap) < 5;

                      const medalBg =
                        idx === 0
                          ? 'bg-amber-400 text-slate-950 font-extrabold'
                          : idx === 1
                            ? 'bg-slate-300 text-slate-950 font-bold'
                            : idx === 2
                              ? 'bg-amber-700 text-white font-bold'
                              : 'bg-slate-800 text-slate-400';

                      return (
                        <div
                          key={res.playerId}
                          className="flex flex-col gap-1.5 p-2.5 sm:p-3 bg-slate-950/60 border border-slate-800 rounded-xl"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <div
                                className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-mono ${medalBg}`}
                              >
                                {idx + 1}
                              </div>
                              <span
                                className="w-3 h-3 rounded-full shrink-0"
                                style={{ backgroundColor: player.color || stats.color }}
                              />
                              <span className="font-bold text-white text-xs sm:text-sm">
                                {player.name}
                              </span>
                              {player.isAI && (
                                <span className="text-[10px] text-cyan-400 font-mono">
                                  · IA
                                </span>
                              )}
                              {hasFastestLap && (
                                <span className="text-[10px] font-mono font-bold text-purple-300">
                                  · VR {(bestLapMs / 1000).toFixed(2)}s
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-2 sm:gap-3">
                              {newRecordPlayerId === res.playerId && (
                                <span className="text-[10px] font-mono font-extrabold text-amber-300">
                                  ¡RÉCORD!
                                </span>
                              )}
                              {res.performanceScore !== undefined && (
                                <span className="text-[10px] font-mono text-emerald-400 hidden sm:inline">
                                  Precisión {res.performanceScore}%
                                </span>
                              )}
                              <span
                                className={`font-mono text-xs sm:text-sm font-bold tabular-nums ${
                                  idx === 0 && !res.disqualified
                                    ? 'text-amber-400'
                                    : res.disqualified
                                      ? 'text-rose-500'
                                      : 'text-slate-200'
                                }`}
                              >
                                {displayTime}
                              </span>
                            </div>
                          </div>

                          {/* Individual Lap Split Times when multi-lap race */}
                          {res.lapTimes && res.lapTimes.length > 1 && (
                            <div className="flex flex-wrap items-center gap-2 pl-8 text-[10px] font-mono text-slate-400">
                              <span className="text-slate-500">Vueltas:</span>
                              {res.lapTimes.map((lt, lIdx) => {
                                const isPersonalBest = Math.abs(lt - bestLapMs) < 5;
                                return (
                                  <span
                                    key={`lap-split-${lIdx}`}
                                    className={`tabular-nums ${
                                      isPersonalBest
                                        ? 'text-emerald-300 font-bold'
                                        : 'text-slate-300'
                                    }`}
                                  >
                                    V{lIdx + 1} {(lt / 1000).toFixed(2)}s
                                    {lIdx < (res.lapTimes?.length || 0) - 1 ? ' ·' : ''}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    });
                })()}
              </div>
            </div>

            {/* VIRAL SHARE PANEL — turn this result into a challenge */}
            {(() => {
              const validHuman = raceResults.filter((r) => {
                const pl = players.find((p) => p.id === r.playerId);
                return (
                  pl &&
                  !pl.isAI &&
                  !pl.id.startsWith('ghost-rival') &&
                  !pl.id.startsWith('remote-') &&
                  r.finished &&
                  !r.disqualified &&
                  (r.bestLap || r.time) > 1000
                );
              });
              if (validHuman.length === 0) return null;
              const best = validHuman.reduce((b, c) =>
                (c.bestLap || c.time) < (b.bestLap || b.time) ? c : b
              );
              const myTimeMs = Math.round(best.bestLap || best.time);
              const isRecord = newRecordPlayerId === best.playerId;
              return (
                <div className="bg-gradient-to-r from-rose-500/20 via-slate-900 to-amber-500/20 border border-rose-400/50 rounded-xl p-3 flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleShareChallenge(myTimeMs, isRecord)}
                    className="min-h-[46px] flex items-center justify-center gap-2 bg-gradient-to-r from-rose-500 to-amber-500 hover:from-rose-400 hover:to-amber-400 active:scale-[0.98] text-white text-sm font-extrabold py-2.5 px-6 rounded-xl cursor-pointer shadow-lg transition-all"
                  >
                    <Share2 className="w-4 h-4" />
                    <span>
                      {linkOutcome
                        ? 'REVANCHA: DESAFÍA CON TU TIEMPO'
                        : isRecord
                          ? '🏆 ¡RÉCORD! DESAFIAR A UN AMIGO'
                          : 'DESAFIAR A UN AMIGO'}
                    </span>
                  </button>
                  <p className="text-[11px] text-slate-300 text-center">
                    Genera un enlace con tu tiempo
                    {lastRaceStars ? (
                      <>
                        {' '}y tus {lastRaceStars}{' '}
                        <Star className="w-3 h-3 inline -mt-0.5 fill-amber-300 text-amber-300" />
                      </>
                    ) : (
                      ''
                    )}{' '}
                    en {selectedTrack.name}:
                    quien lo abra juega tu reto directo, con tu fantasma si cabe.
                  </p>
                  {shareFeedback && (
                    <p className="text-[11px] font-bold text-emerald-300">{shareFeedback}</p>
                  )}
                </div>
              );
            })()}

            {/* STICKY BOTTOM BAR FOR RESULTS — ALWAYS VISIBLE */}
            <div className="sticky bottom-2 z-30 bg-slate-900/95 border border-slate-800 p-2.5 sm:p-3 rounded-xl shadow-2xl grid grid-cols-2 sm:flex sm:flex-wrap items-center justify-center gap-2">
              {canRematchSameLine ? (
                <>
                  <button
                    onClick={() => {
                      audio.playBeep(440, 0.1, 'sine');
                      useGameStore.getState().restartWithSameLine();
                    }}
                    className={`min-h-[44px] flex items-center justify-center gap-1.5 ${PRIMARY_CTA_CLASS} active:scale-[0.98] text-xs font-extrabold py-2 px-4 rounded-xl cursor-pointer shadow-md transition-all text-center leading-tight`}
                  >
                    <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                    <span>OTRA VEZ · MISMA TRAZADA</span>
                  </button>

                  <button
                    onClick={() => {
                      audio.playBeep(392, 0.1, 'sine');
                      onRestart();
                    }}
                    className="min-h-[44px] flex items-center justify-center gap-1.5 bg-slate-800 hover:bg-slate-700 active:scale-[0.98] text-emerald-300 border border-emerald-500/40 text-xs font-extrabold py-2 px-4 rounded-xl cursor-pointer transition-all text-center leading-tight"
                  >
                    <Pencil className="w-3.5 h-3.5 shrink-0" />
                    <span>REDIBUJAR TRAZADA</span>
                  </button>
                </>
              ) : (
                <button
                  onClick={() => {
                    audio.playBeep(440, 0.1, 'sine');
                    onRestart();
                  }}
                  className={`min-h-[44px] flex items-center justify-center gap-1.5 ${PRIMARY_CTA_CLASS} active:scale-[0.98] text-xs font-extrabold py-2 px-4 rounded-xl cursor-pointer shadow-md transition-all whitespace-nowrap`}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>OTRA VEZ</span>
                </button>
              )}

              <button
                onClick={() => {
                  audio.playBeep(392, 0.1, 'sine');
                  useGameStore.getState().goToMenu();
                }}
                className="min-h-[44px] flex items-center justify-center gap-1.5 bg-slate-800 hover:bg-slate-700 active:scale-[0.98] text-cyan-300 border border-cyan-500/40 text-xs font-extrabold py-2 px-4 rounded-xl cursor-pointer transition-all whitespace-nowrap"
              >
                <Flag className="w-3.5 h-3.5" />
                <span>CAMBIAR CIRCUITO</span>
              </button>

              <button
                onClick={() => {
                  audio.playBeep(740, 0.1, 'sine');
                  useGameStore.getState().startReplay();
                }}
                className="min-h-[44px] flex items-center justify-center gap-1.5 bg-gradient-to-r from-rose-500 to-amber-500 hover:from-rose-400 hover:to-amber-400 active:scale-[0.98] text-slate-950 text-xs font-extrabold py-2 px-4 rounded-xl cursor-pointer shadow-md transition-all whitespace-nowrap"
              >
                <Video className="w-3.5 h-3.5" />
                <span>Repetición 3D</span>
              </button>

              <button
                onClick={() => {
                  audio.playBeep(600, 0.1, 'sine');
                  setResultsTab('telemetry');
                }}
                className="min-h-[44px] flex items-center justify-center gap-1.5 bg-cyan-600 hover:bg-cyan-500 active:scale-[0.98] text-white text-xs font-bold py-2 px-4 rounded-xl cursor-pointer shadow-md transition-all whitespace-nowrap"
              >
                <Activity className="w-3.5 h-3.5" />
                <span>Telemetría F1</span>
              </button>
            </div>
          </div>
        )
      )}
    </div>
  );
};

